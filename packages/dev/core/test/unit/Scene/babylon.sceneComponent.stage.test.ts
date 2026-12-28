import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { Effect } from "core/Materials/effect";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { NullEngine } from "core/Engines/nullEngine";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Vector3 } from "core/Maths/math.vector";
import { Stage, type ISceneComponent } from "core/sceneComponent";

describe("Stage and Scene stage iteration", () => {
    it("creates real JSArray instances with Array species semantics and ordered step dispatch", () => {
        const stage = Stage.Create<() => string>();

        expect(Array.isArray(stage)).toBe(true);
        expect(stage).toBeInstanceOf(Stage);
        expect(stage).toBeInstanceOf(Array);
        expect(stage.length).toBe(0);

        const compA: ISceneComponent = {
            name: "CompA",
            scene: null as unknown as Scene,
            register: () => {},
            rebuild: () => {},
            dispose: () => {},
        };
        const compB: ISceneComponent = {
            name: "CompB",
            scene: null as unknown as Scene,
            register: () => {},
            rebuild: () => {},
            dispose: () => {},
        };

        stage.registerStep(10, compB, function (this: ISceneComponent) {
            return `${this.name}:10`;
        });
        stage.registerStep(2, compA, function (this: ISceneComponent) {
            return `${this.name}:2`;
        });
        stage.registerStep(10, compA, function (this: ISceneComponent) {
            return `${this.name}:10b`;
        });

        expect(stage.length).toBe(3);
        expect(stage.map((step) => step.action())).toEqual(["CompA:2", "CompB:10", "CompA:10b"]);

        const sliced = stage.slice(0, 2);
        expect(Array.isArray(sliced)).toBe(true);
        expect(sliced).not.toBeInstanceOf(Stage);
        expect(sliced.length).toBe(2);

        stage.clear();
        expect(stage.length).toBe(0);
    });

    it("executes render and pointer stages without invoking Symbol.iterator on Stage instances", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const camera = new FreeCamera("cam", new Vector3(0, 0, -5), scene);
        scene.activeCamera = camera;
        Effect.ShadersStore["testStageVertexShader"] = "void main(void) { gl_Position = vec4(0.0); }";
        Effect.ShadersStore["testStageFragmentShader"] = "void main(void) { gl_FragColor = vec4(1.0); }";
        const box = MeshBuilder.CreateBox("box", { size: 1 }, scene);
        box.material = new ShaderMaterial("mat", scene, { vertex: "testStage", fragment: "testStage" }, { attributes: ["position"] });

        const callOrder: string[] = [];
        const dummyComponent: ISceneComponent = {
            name: "TestStageComp",
            scene,
            register: () => {},
            rebuild: () => {},
            dispose: () => {},
        };
        scene._beforeEvaluateActiveMeshStage.registerStep(0, dummyComponent, () => callOrder.push("beforeEval"));
        scene._preActiveMeshStage.registerStep(0, dummyComponent, (mesh) => {
            if (mesh === box) {
                callOrder.push("preActive");
            }
        });
        scene._beforeRenderingMeshStage.registerStep(0, dummyComponent, (mesh) => {
            if (mesh === box) {
                callOrder.push("beforeMesh");
            }
        });
        scene._afterRenderingMeshStage.registerStep(0, dummyComponent, (mesh) => {
            if (mesh === box) {
                callOrder.push("afterMesh");
            }
        });
        scene._pointerMoveStage.registerStep(0, dummyComponent, (_x, _y, pickResult) => {
            callOrder.push("pointerMove");
            return pickResult;
        });

        const prevPointerEvent = globalThis.PointerEvent;
        if (!prevPointerEvent) {
            (globalThis as { PointerEvent?: unknown }).PointerEvent = class FakePointerEvent {
                public type: string;
                constructor(type: string, init?: Record<string, unknown>) {
                    this.type = type;
                    Object.assign(this, init);
                }
            };
        }
        const iteratorSpy = vi.spyOn(Stage.prototype, Symbol.iterator);
        try {
            scene.render();
            scene.simulatePointerMove(new PickingInfo());
            expect(iteratorSpy).not.toHaveBeenCalled();
            expect(callOrder).toEqual(["beforeEval", "preActive", "beforeMesh", "afterMesh", "pointerMove"]);
        } finally {
            iteratorSpy.mockRestore();
            if (!prevPointerEvent) {
                delete (globalThis as { PointerEvent?: unknown }).PointerEvent;
            }
            scene.dispose();
            engine.dispose();
        }
    });

    it("preserves Stage.prototype methods and Array.isArray when transpiled to ES5 (babylon.es5.js / Babylon Native)", () => {
        const sourcePath = path.resolve(__dirname, "../../../src/sceneComponent.ts");
        const sourceText = fs.readFileSync(sourcePath, "utf8");
        const transpiled = ts.transpileModule(sourceText, {
            compilerOptions: {
                target: ts.ScriptTarget.ES5,
                module: ts.ModuleKind.CommonJS,
                downlevelIteration: true,
            },
        }).outputText;

        const cjsExports: { Stage?: typeof Stage } = {};
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        new Function("exports", transpiled)(cjsExports);
        const Es5Stage = cjsExports.Stage!;
        expect(Es5Stage).toBeDefined();

        const stage = Es5Stage.Create<() => string>();
        expect(Array.isArray(stage)).toBe(true);
        expect(stage).toBeInstanceOf(Es5Stage);
        expect(stage).toBeInstanceOf(Array);
        expect(typeof stage.registerStep).toBe("function");
        expect(typeof stage.clear).toBe("function");

        const comp: ISceneComponent = {
            name: "Es5Comp",
            scene: null as unknown as Scene,
            register: () => {},
            rebuild: () => {},
            dispose: () => {},
        };
        stage.registerStep(5, comp, function (this: ISceneComponent) {
            return `${this.name}:5`;
        });
        stage.registerStep(1, comp, function (this: ISceneComponent) {
            return `${this.name}:1`;
        });

        expect(stage.map((s) => s.action())).toEqual(["Es5Comp:1", "Es5Comp:5"]);
        const sliced = stage.slice(0, 1);
        expect(Array.isArray(sliced)).toBe(true);
        expect(sliced).not.toBeInstanceOf(Es5Stage);

        stage.clear();
        expect(stage.length).toBe(0);
    });
});
