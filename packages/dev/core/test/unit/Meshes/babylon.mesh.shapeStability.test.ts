import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { DeepCopier } from "core/Misc/deepCopier";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { StandardMaterial } from "core/Materials/standardMaterial";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";

describe("Babylon Mesh shape stability", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("does not add own properties to Mesh when enabling optional instancing, thin-instance, pivot, or onBeforeDraw features", () => {
        const baseline = MeshBuilder.CreateBox("baseline", {}, scene);
        const baselineKeys = Object.keys(baseline);

        const instancedSource = MeshBuilder.CreateBox("instancedSource", {}, scene);
        instancedSource.registerInstancedBuffer("customColor", 4);
        instancedSource.edgesShareWithInstances = true;
        expect(Object.keys(instancedSource)).toEqual(baselineKeys);
        expect(instancedSource.instancedBuffers).toBeDefined();
        expect(instancedSource._userInstancedBuffersStorage).toBeDefined();
        expect(instancedSource.edgesShareWithInstances).toBe(true);

        const pivoted = MeshBuilder.CreateBox("pivoted", {}, scene);
        pivoted.setPivotMatrix(Matrix.Translation(1, 2, 3));
        expect(Object.keys(pivoted)).toEqual(baselineKeys);

        const withCallback = MeshBuilder.CreateBox("withCallback", {}, scene);
        withCallback.onBeforeDraw = () => {};
        expect(Object.keys(withCallback)).toEqual(baselineKeys);
        expect(withCallback.onBeforeDrawObservable.hasObservers()).toBe(true);

        const thinInstanced = MeshBuilder.CreateBox("thinInstanced", {}, scene);
        thinInstanced.thinInstanceSetBuffer("matrix", new Float32Array(16), 16, true);
        thinInstanced.thinInstanceSetBuffer("customAttr", new Float32Array(4), 4, true);
        thinInstanced.thinInstanceEnablePicking = true;
        thinInstanced.thinInstanceAllowAutomaticStaticBufferRecreation = true;
        expect(Object.keys(thinInstanced)).toEqual(baselineKeys);
        expect(thinInstanced._userThinInstanceBuffersStorage).toBeDefined();
        expect(thinInstanced.thinInstanceEnablePicking).toBe(true);
        expect(thinInstanced.thinInstanceAllowAutomaticStaticBufferRecreation).toBe(true);
    });

    it("preserves Mesh own-property layout and does not attach a spurious onBeforeDraw observer when cloning", () => {
        const source = MeshBuilder.CreateBox("source", {}, scene);
        const sourceKeys = Object.keys(source);

        const cloned = source.clone("cloned");
        expect(cloned).not.toBeNull();
        expect(Object.keys(cloned!)).toEqual(sourceKeys);
        expect(cloned!.onBeforeDrawObservable.hasObservers()).toBe(false);
    });

    it("does not add own properties to InstancedMesh during getLOD or parent registerInstancedBuffer", () => {
        const source = MeshBuilder.CreateBox("source", {}, scene);
        const instance = source.createInstance("instance");
        const initialKeys = Object.keys(instance);

        instance.getLOD(camera);
        source.registerInstancedBuffer("customColor", 4);
        const secondInstance = source.createInstance("secondInstance");

        expect(Object.keys(instance)).toEqual(initialKeys);
        expect(Object.keys(secondInstance)).toEqual(initialKeys);
        expect(instance.instancedBuffers).toBeDefined();
        expect(secondInstance.instancedBuffers).toBeDefined();
    });

    it("preserves generic DeepCopier semantics for explicit undefined keys and write-only destination accessors", () => {
        const target: Record<string, unknown> = {};
        DeepCopier.DeepCopy({ value: undefined }, target);
        expect(Object.prototype.hasOwnProperty.call(target, "value")).toBe(true);
        expect(target.value).toBeUndefined();

        let setterCalls = 0;
        let receivedValue: unknown = "unset";
        const dest: Record<string, unknown> = {};
        Object.defineProperty(dest, "writeOnly", {
            get() {
                throw new Error("getter must not be invoked");
            },
            set(v: unknown) {
                setterCalls++;
                receivedValue = v;
            },
            enumerable: true,
            configurable: true,
        });
        expect(() => DeepCopier.DeepCopy({ writeOnly: undefined }, dest)).not.toThrow();
        expect(setterCalls).toBe(1);
        expect(receivedValue).toBeUndefined();
    });

    it("culls Mesh subclasses whose overridden layerMask getter returns 0 despite a nonzero stored mask", () => {
        class ComputedMaskMesh extends Mesh {
            public computedMask = 0;
            public override get layerMask(): number {
                return this.computedMask;
            }
            public override set layerMask(value: number) {
                super.layerMask = value;
            }
        }

        const mesh = new ComputedMaskMesh("computedMaskMesh", scene);
        mesh.layerMask = 0x0fffffff;
        mesh.alwaysSelectAsActiveMesh = true;
        mesh.material = new StandardMaterial("computedMaskMat", scene);
        scene.activeCamera = camera;

        scene.render();
        expect(scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length)).not.toContain(mesh);

        mesh.computedMask = 0x0fffffff;
        scene.render();
        expect(scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length)).toContain(mesh);
    });

    it("reads the live camera layerMask after customLODSelector mutates it during active mesh evaluation", () => {
        const mesh = MeshBuilder.CreateBox("lodMaskMesh", {}, scene);
        mesh.layerMask = 2;
        mesh.alwaysSelectAsActiveMesh = true;
        mesh.material = new StandardMaterial("lodMaskMat", scene);

        camera.layerMask = 1;
        scene.activeCamera = camera;
        scene.customLODSelector = (m, cam) => {
            if (m === mesh) {
                cam.layerMask = 2;
            }
            return m;
        };

        scene.render();
        expect(scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length)).toContain(mesh);
    });

    it("allows a Scene.addMesh override to configure instanced and thin-instance flags synchronously during Mesh construction", () => {
        class ConfiguringScene extends Scene {
            public override addMesh(newMesh: any, recursive?: boolean): void {
                super.addMesh(newMesh, recursive);
                if (newMesh instanceof Mesh) {
                    newMesh.thinInstanceEnablePicking = true;
                    newMesh.thinInstanceAllowAutomaticStaticBufferRecreation = true;
                    newMesh.edgesShareWithInstances = true;
                    newMesh.instancedBuffers = { tag: 1 };
                }
            }
        }

        const customScene = new ConfiguringScene(engine);
        try {
            const configured = new Mesh("configured", customScene);
            const baseline = new Mesh("baseline", scene);
            expect(configured.thinInstanceEnablePicking).toBe(true);
            expect(configured.thinInstanceAllowAutomaticStaticBufferRecreation).toBe(true);
            expect(configured.edgesShareWithInstances).toBe(true);
            expect(configured.instancedBuffers).toEqual({ tag: 1 });
            expect(Object.keys(configured)).toEqual(Object.keys(baseline));
        } finally {
            customScene.dispose();
        }
    });

    it("backs instanced and thin-instance flags with storage even when written before lazy module registration", async () => {
        vi.resetModules();
        const { NullEngine: FreshNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: FreshScene } = await import("core/scene.pure");
        const { Mesh: FreshMesh } = await import("core/Meshes/mesh.pure");

        const freshEngine = new FreshNullEngine();
        const freshScene = new FreshScene(freshEngine);
        try {
            const baseline = new FreshMesh("baselinePreReg", freshScene);
            const baselineKeys = Object.keys(baseline);

            const preReg = new FreshMesh("preReg", freshScene);
            preReg.thinInstanceEnablePicking = true;
            preReg.thinInstanceAllowAutomaticStaticBufferRecreation = true;
            preReg.edgesShareWithInstances = true;
            preReg.instancedBuffers = { custom: 42 };

            expect(Object.prototype.hasOwnProperty.call(preReg, "thinInstanceEnablePicking")).toBe(false);
            expect(Object.prototype.hasOwnProperty.call(preReg, "thinInstanceAllowAutomaticStaticBufferRecreation")).toBe(false);
            expect(Object.prototype.hasOwnProperty.call(preReg, "edgesShareWithInstances")).toBe(false);
            expect(Object.prototype.hasOwnProperty.call(preReg, "instancedBuffers")).toBe(false);
            expect(Object.keys(preReg)).toEqual(baselineKeys);

            // Importing the side-effect wrappers later must preserve values with no own-key shadowing.
            await import("core/Meshes/instancedMesh");
            await import("core/Meshes/thinInstanceMesh");

            expect(preReg.thinInstanceEnablePicking).toBe(true);
            expect(preReg.thinInstanceAllowAutomaticStaticBufferRecreation).toBe(true);
            expect(preReg.edgesShareWithInstances).toBe(true);
            expect(preReg.instancedBuffers).toEqual({ custom: 42 });
            expect(Object.prototype.hasOwnProperty.call(preReg, "thinInstanceEnablePicking")).toBe(false);
            expect(Object.keys(preReg)).toEqual(baselineKeys);
        } finally {
            freshScene.dispose();
            freshEngine.dispose();
        }
    });

    it("reads _userInstancedBuffersStorage at most once in _bindDirect when instanced rendering is allowed and zero times when disallowed", () => {
        const mesh = MeshBuilder.CreateBox("bindStoreMesh", {}, scene);
        mesh.registerInstancedBuffer("customA", 4);
        mesh.registerInstancedBuffer("customB", 4);
        (mesh as any)._instanceDataStorage.useMonoDataStorageRenderPass = false;
        const passId = engine.currentRenderPassId;
        mesh._userInstancedBuffersStorage.renderPasses = {
            [passId]: {
                customA: mesh._userInstancedBuffersStorage.vertexBuffers["customA"],
                customB: mesh._userInstancedBuffersStorage.vertexBuffers["customB"],
            },
        };

        const protoDescriptor = Object.getOwnPropertyDescriptor(Mesh.prototype, "_userInstancedBuffersStorage")!;
        let getterReads = 0;
        const origGet = protoDescriptor.get!;
        const spy = vi.spyOn(mesh, "_userInstancedBuffersStorage", "get").mockImplementation(() => {
            getterReads++;
            return origGet.call(mesh);
        });
        const geomBindSpy = vi.spyOn(mesh.geometry!, "_bind").mockImplementation(() => {});

        try {
            getterReads = 0;
            mesh._bindDirect({} as any, null, false);
            expect(getterReads).toBe(0);

            getterReads = 0;
            mesh._bindDirect({} as any, null, true);
            expect(getterReads).toBe(1);
            expect(geomBindSpy).toHaveBeenCalledTimes(2);
        } finally {
            spy.mockRestore();
            geomBindSpy.mockRestore();
        }
    });

    it("allows subclasses to declare moved mesh flags and instancedBuffers as class fields (no TS2610)", () => {
        class PickingMesh extends Mesh {
            public override edgesShareWithInstances = true;
            public override thinInstanceEnablePicking = true;
            public override thinInstanceAllowAutomaticStaticBufferRecreation = true;
            public override instancedBuffers: { [key: string]: any } = { custom: 1 };
        }

        const mesh = new PickingMesh("picking", scene);
        expect(mesh.edgesShareWithInstances).toBe(true);
        expect(mesh.thinInstanceEnablePicking).toBe(true);
        expect(mesh.thinInstanceAllowAutomaticStaticBufferRecreation).toBe(true);
        expect(mesh.instancedBuffers).toEqual({ custom: 1 });
        expect(mesh._internalAbstractMeshDataInfo._edgesShareWithInstances).toBe(true);
        expect(mesh._internalAbstractMeshDataInfo._thinInstanceEnablePicking).toBe(true);
        expect(mesh._internalAbstractMeshDataInfo._thinInstanceAllowAutomaticStaticBufferRecreation).toBe(true);
        expect(mesh._internalAbstractMeshDataInfo._instancedBuffers).toEqual({ custom: 1 });
    });

    it("type-checks subclass field declarations for moved mesh flags and instancedBuffers without TS2610", () => {
        const coreDir = path.resolve(__dirname, "../../..");
        const configPath = path.join(coreDir, "tsconfig.build.json");
        const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
        expect(configFile.error).toBeUndefined();
        const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, coreDir);
        const options: ts.CompilerOptions = {
            ...parsed.options,
            noEmit: true,
            composite: false,
            incremental: false,
            declaration: false,
            skipLibCheck: true,
            skipDefaultLibCheck: true,
            types: [],
        };

        const fixturePath = path.join(coreDir, "src", "__subclassFieldCompatibilityFixture.ts");
        const fixtureSource = `
            import { AbstractMesh } from "core/Meshes/abstractMesh.pure";
            import { Mesh } from "core/Meshes/mesh";
            import "core/Meshes/instancedMesh";
            import "core/Meshes/thinInstanceMesh";

            export abstract class CustomAbstractMesh extends AbstractMesh {
                public override instancedBuffers: { [key: string]: any } = {};
            }

            export class CustomPickingMesh extends Mesh {
                public override edgesShareWithInstances = true;
                public override thinInstanceEnablePicking = true;
                public override thinInstanceAllowAutomaticStaticBufferRecreation = true;
                public override instancedBuffers: { [key: string]: any } = { custom: 1 };
                public override _userInstancedBuffersStorage: Mesh["_userInstancedBuffersStorage"] = undefined as any;
                public override _userThinInstanceBuffersStorage: Mesh["_userThinInstanceBuffersStorage"] = undefined as any;
            }
        `;

        const host = ts.createCompilerHost(options);
        const origGetSourceFile = host.getSourceFile;
        host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
            if (path.resolve(fileName) === fixturePath) {
                return ts.createSourceFile(fileName, fixtureSource, languageVersion, true);
            }
            return origGetSourceFile.call(host, fileName, languageVersion, onError, shouldCreate);
        };
        const origFileExists = host.fileExists;
        host.fileExists = (fileName) => path.resolve(fileName) === fixturePath || origFileExists.call(host, fileName);

        const program = ts.createProgram([fixturePath], options, host);
        const fixtureFile = program.getSourceFile(fixturePath);
        expect(fixtureFile).toBeDefined();
        const diagnostics = ts.getPreEmitDiagnostics(program, fixtureFile).map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
        expect(diagnostics).toEqual([]);
    }, 30_000);

    it("copies unset registered optional properties like renderOutline during clone while still skipping missing-feature stubs", async () => {
        // 1. Registered accessor (outlineRenderer imported in the same fresh module graph):
        // unset source.renderOutline must clear an outline enabled on the clone by Scene.addMesh.
        vi.resetModules();
        const { NullEngine: RegNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: RegScene } = await import("core/scene");
        const { Mesh: RegMesh } = await import("core/Meshes/mesh");
        const { MeshBuilder: RegMeshBuilder } = await import("core/Meshes/meshBuilder");
        const { _IsSideEffectImplemented: RegIsSideEffectImplemented } = await import("core/Misc/devTools");
        await import("core/Rendering/outlineRenderer");

        const regDesc = Object.getOwnPropertyDescriptor(RegMesh.prototype, "renderOutline");
        expect(regDesc?.set).toBeDefined();
        expect(RegIsSideEffectImplemented(regDesc!.set)).toBe(true);

        class OutlineDefaultScene extends RegScene {
            public enableOutlineOnAdd = false;
            public override addMesh(newMesh: any, recursive?: boolean): void {
                super.addMesh(newMesh, recursive);
                if (this.enableOutlineOnAdd && newMesh instanceof RegMesh) {
                    newMesh.renderOutline = true;
                }
            }
        }

        const regEngine = new RegNullEngine();
        const customScene = new OutlineDefaultScene(regEngine);
        try {
            const source = RegMeshBuilder.CreateBox("outlineSource", {}, customScene);
            expect(source.renderOutline).toBeUndefined();

            customScene.enableOutlineOnAdd = true;
            const clone = source.clone("outlineClone");
            expect(clone).not.toBeNull();
            expect(clone!.renderOutline).toBeFalsy();
        } finally {
            customScene.dispose();
            regEngine.dispose();
        }

        // 2. Unregistered stub (.pure import without outlineRenderer): clone must skip stub setter and add no own property.
        vi.resetModules();
        const { NullEngine: FreshNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: FreshScene } = await import("core/scene.pure");
        const { AbstractMesh: FreshAbstractMesh } = await import("core/Meshes/abstractMesh.pure");
        const { Mesh: FreshMesh } = await import("core/Meshes/mesh.pure");
        const { _IsSideEffectImplemented: FreshIsSideEffectImplemented } = await import("core/Misc/devTools");

        expect(Object.getOwnPropertyDescriptor(FreshMesh.prototype, "renderOutline")).toBeUndefined();
        const stubDesc = Object.getOwnPropertyDescriptor(FreshAbstractMesh.prototype, "renderOutline");
        expect(stubDesc?.set).toBeDefined();
        expect(FreshIsSideEffectImplemented(stubDesc!.set)).toBe(false);

        const freshEngine = new FreshNullEngine();
        const freshScene = new FreshScene(freshEngine);
        try {
            const pureSource = new FreshMesh("pureOutlineSource", freshScene);
            const pureClone = pureSource.clone("pureOutlineClone");
            expect(pureClone).not.toBeNull();
            expect(Object.prototype.hasOwnProperty.call(pureClone, "renderOutline")).toBe(false);
        } finally {
            freshScene.dispose();
            freshEngine.dispose();
        }
    });

    it("evaluates a stateful optional-property getter on source only once during clone", async () => {
        vi.resetModules();
        const { NullEngine: RegNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: RegScene } = await import("core/scene");
        const { Mesh: RegMesh } = await import("core/Meshes/mesh");
        const { _IsSideEffectImplemented: RegIsSideEffectImplemented } = await import("core/Misc/devTools");
        await import("core/Rendering/outlineRenderer");

        const regDesc = Object.getOwnPropertyDescriptor(RegMesh.prototype, "renderOutline");
        expect(regDesc?.set).toBeDefined();
        expect(RegIsSideEffectImplemented(regDesc!.set)).toBe(true);

        const regEngine = new RegNullEngine();
        const regScene = new RegScene(regEngine);
        try {
            let getterCalls = 0;
            class StatefulOutlineMesh extends RegMesh {
                public override get renderOutline(): boolean {
                    getterCalls++;
                    return (getterCalls === 1 ? undefined : true) as unknown as boolean;
                }
                public override set renderOutline(value: boolean) {
                    super.renderOutline = value;
                }
            }

            const source = new StatefulOutlineMesh("statefulSource", regScene);
            const clone = source.clone("statefulClone");
            expect(clone).not.toBeNull();
            expect(getterCalls).toBe(1);
            expect(clone!.renderOutline).toBeUndefined();
        } finally {
            regScene.dispose();
            regEngine.dispose();
        }
    });

    it("evaluates optional-property stub checks in copy order when an earlier getter registers an optional feature during clone", async () => {
        vi.resetModules();
        const { NullEngine: PureNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: PureScene } = await import("core/scene.pure");
        const { AbstractMesh: PureAbstractMesh } = await import("core/Meshes/abstractMesh.pure");
        const { Mesh: PureMesh } = await import("core/Meshes/mesh.pure");
        const { RegisterOutlineRenderer } = await import("core/Rendering/outlineRenderer.pure");
        const { _IsSideEffectImplemented: PureIsSideEffectImplemented } = await import("core/Misc/devTools");

        // Before cloning, outlineRenderer is NOT registered: AbstractMesh.prototype.renderOutline is still a stub.
        expect(Object.getOwnPropertyDescriptor(PureMesh.prototype, "renderOutline")).toBeUndefined();
        const initialStub = Object.getOwnPropertyDescriptor(PureAbstractMesh.prototype, "renderOutline");
        expect(initialStub?.set).toBeDefined();
        expect(PureIsSideEffectImplemented(initialStub!.set)).toBe(false);

        const pureEngine = new PureNullEngine();
        const pureScene = new PureScene(pureEngine);
        try {
            let registeredDuringClone = false;
            class RegisteringOutlineMesh extends PureMesh {
                public override get showBoundingBox(): boolean {
                    if (!registeredDuringClone) {
                        registeredDuringClone = true;
                        RegisterOutlineRenderer();
                        this.renderOutline = true;
                    }
                    return false;
                }
                public override set showBoundingBox(_value: boolean) {
                    // no-op
                }
            }

            const source = new RegisteringOutlineMesh("regDuringCloneSource", pureScene);
            const clone = source.clone("regDuringCloneTarget");
            expect(clone).not.toBeNull();
            expect(registeredDuringClone).toBe(true);
            const installedDesc = Object.getOwnPropertyDescriptor(PureMesh.prototype, "renderOutline");
            expect(installedDesc?.set).toBeDefined();
            expect(PureIsSideEffectImplemented(installedDesc!.set)).toBe(true);
            expect(clone!.renderOutline).toBe(true);
        } finally {
            pureScene.dispose();
            pureEngine.dispose();
        }
    });

    it("reads the live scene.activeCamera when visibility or frustum hooks switch cameras during active mesh evaluation", () => {
        const camA = new FreeCamera("camA", new Vector3(0, 0, -10), scene);
        const camB = new FreeCamera("camB", new Vector3(0, 0, -10), scene);
        const camC = new FreeCamera("camC", new Vector3(0, 0, -10), scene);
        camA.layerMask = 0x1;
        camB.layerMask = 0x2;
        camC.layerMask = 0x2;

        class CameraSwitchingMesh extends Mesh {
            public override get visibility(): number {
                scene.activeCamera = camB;
                return super.visibility;
            }
            public override isInFrustum(): boolean {
                scene.activeCamera = camC;
                return true;
            }
        }

        const mesh = new CameraSwitchingMesh("camSwitchMesh", scene);
        mesh.layerMask = 0x2;
        mesh.alwaysSelectAsActiveMesh = false;
        mesh.material = new StandardMaterial("camSwitchMat", scene);

        scene.activeCamera = camA;
        scene.render();

        expect(scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length)).toContain(mesh);
        expect(camC._activeMeshes.data.slice(0, camC._activeMeshes.length)).toContain(mesh);
        expect(camB._activeMeshes.data.slice(0, camB._activeMeshes.length)).not.toContain(mesh);
        expect(camA._activeMeshes.data.slice(0, camA._activeMeshes.length)).not.toContain(mesh);
    });

    it("installs prototype descriptors on AbstractMesh and Mesh before exposing classes so sealing prototypes before construction works", async () => {
        vi.resetModules();
        const { NullEngine: FreshNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: FreshScene } = await import("core/scene.pure");
        const { AbstractMesh: FreshAbstractMesh } = await import("core/Meshes/abstractMesh.pure");
        const { Mesh: FreshMesh } = await import("core/Meshes/mesh.pure");

        expect(Object.getOwnPropertyDescriptor(FreshAbstractMesh.prototype, "instancedBuffers")).toBeDefined();
        expect(Object.getOwnPropertyDescriptor(FreshMesh.prototype, "edgesShareWithInstances")).toBeDefined();
        expect(Object.getOwnPropertyDescriptor(FreshMesh.prototype, "thinInstanceEnablePicking")).toBeDefined();
        expect(Object.getOwnPropertyDescriptor(FreshMesh.prototype, "thinInstanceAllowAutomaticStaticBufferRecreation")).toBeDefined();
        expect(Object.getOwnPropertyDescriptor(FreshMesh.prototype, "_userInstancedBuffersStorage")).toBeDefined();
        expect(Object.getOwnPropertyDescriptor(FreshMesh.prototype, "_userThinInstanceBuffersStorage")).toBeDefined();

        Object.seal(FreshAbstractMesh.prototype);
        Object.seal(FreshMesh.prototype);

        const freshEngine = new FreshNullEngine();
        const freshScene = new FreshScene(freshEngine);
        try {
            const baseline = new FreshMesh("sealedBaseline", freshScene);
            const sealedMesh = new FreshMesh("sealedMesh", freshScene);
            sealedMesh.instancedBuffers = { tag: 1 };
            sealedMesh.edgesShareWithInstances = true;
            sealedMesh.thinInstanceEnablePicking = true;
            sealedMesh.thinInstanceAllowAutomaticStaticBufferRecreation = true;

            expect(sealedMesh.instancedBuffers).toEqual({ tag: 1 });
            expect(sealedMesh.edgesShareWithInstances).toBe(true);
            expect(sealedMesh.thinInstanceEnablePicking).toBe(true);
            expect(sealedMesh.thinInstanceAllowAutomaticStaticBufferRecreation).toBe(true);
            expect(Object.keys(sealedMesh)).toEqual(Object.keys(baseline));
        } finally {
            freshScene.dispose();
            freshEngine.dispose();
        }
    });

    it("keeps Mesh, InstancedMesh, and TransformNode own-property shapes invariant across optional side-effect features and InstancedMesh.clone()", async () => {
        vi.resetModules();
        const { NullEngine: PureNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: PureScene } = await import("core/scene.pure");
        const { Mesh: PureMesh } = await import("core/Meshes/mesh.pure");
        const { RegisterInstancedMesh } = await import("core/Meshes/instancedMesh.pure");
        RegisterInstancedMesh();

        // 1. Without optional side-effect modules registered, InstancedMesh.clone() must skip stubs and leak zero own properties.
        const pureEngine = new PureNullEngine();
        const pureScene = new PureScene(pureEngine);
        try {
            const src = new PureMesh("pureInstSrc", pureScene);
            const inst = src.createInstance("pureInst");
            const clonedInst = inst.clone("pureInstClone");
            expect(Object.getOwnPropertyNames(clonedInst)).toEqual(Object.getOwnPropertyNames(inst));
        } finally {
            pureScene.dispose();
            pureEngine.dispose();
        }

        // 2. With all optional side-effect modules registered, setting them or cloning adds zero own properties on Mesh, InstancedMesh, or TransformNode.
        vi.resetModules();
        const { NullEngine: RegNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: RegScene } = await import("core/scene");
        const { Mesh: RegMesh } = await import("core/Meshes/mesh");
        const { TransformNode: RegTransformNode } = await import("core/Meshes/transformNode");
        await import("core/Meshes/instancedMesh");
        await import("core/Rendering/outlineRenderer");
        await import("core/Rendering/boundingBoxRenderer");
        const { _OcclusionDataStorage: RegOcclusionDataStorage } = await import("core/Engines/AbstractEngine/abstractEngine.query");
        await import("core/Meshes/abstractMesh.decalMap");
        await import("core/Physics/v1/physicsEngineComponent");
        await import("core/Physics/v2/physicsEngineComponent");

        const regEngine = new RegNullEngine();
        const regScene = new RegScene(regEngine);
        try {
            const baseMesh = new RegMesh("baseMesh", regScene);
            expect(baseMesh.__occlusionDataStorage).toBeUndefined();
            expect(baseMesh.decalMap).toBeUndefined();
            expect(baseMesh.physicsImpostor).toBeUndefined();
            expect(baseMesh.physicsBody).toBeUndefined();

            const featureMesh = new RegMesh("featureMesh", regScene);
            featureMesh.renderOutline = true;
            featureMesh.renderOverlay = true;
            featureMesh.showBoundingBox = true;
            featureMesh.occlusionType = 1;
            featureMesh.decalMap = null;
            featureMesh.physicsImpostor = null;
            featureMesh.physicsBody = null;
            const clonedMesh = featureMesh.clone("clonedFeatureMesh");

            const baseMeshKeys = Object.getOwnPropertyNames(baseMesh);
            expect(Object.getOwnPropertyNames(featureMesh)).toEqual(baseMeshKeys);
            expect(clonedMesh).not.toBeNull();
            expect(Object.getOwnPropertyNames(clonedMesh)).toEqual(baseMeshKeys);
            expect(featureMesh._renderOutline).toBe(true);
            expect(featureMesh._renderOverlay).toBe(true);
            expect(featureMesh._showBoundingBox).toBe(true);
            expect(featureMesh.__occlusionDataStorage).toBeInstanceOf(RegOcclusionDataStorage);
            expect(featureMesh.__occlusionDataStorage).toBe(featureMesh._occlusionDataStorage);
            expect(clonedMesh!.renderOutline).toBe(true);
            expect(clonedMesh!.renderOverlay).toBe(true);
            expect(clonedMesh!.showBoundingBox).toBe(true);
            expect(clonedMesh!.occlusionType).toBe(1);
            expect(clonedMesh!.__occlusionDataStorage).toBeInstanceOf(RegOcclusionDataStorage);
            expect(clonedMesh!.__occlusionDataStorage).toBe(clonedMesh!._occlusionDataStorage);

            const baseInst = baseMesh.createInstance("baseInst");
            const featureInst = baseMesh.createInstance("featureInst");
            featureInst.renderOutline = true;
            featureInst.renderOverlay = true;
            featureInst.showBoundingBox = true;
            featureInst.occlusionType = 1;
            featureInst.decalMap = null;
            featureInst.physicsImpostor = null;
            featureInst.physicsBody = null;
            const clonedInst = featureInst.clone("clonedFeatureInst");

            const baseInstKeys = Object.getOwnPropertyNames(baseInst);
            expect(Object.getOwnPropertyNames(featureInst)).toEqual(baseInstKeys);
            expect(Object.getOwnPropertyNames(clonedInst)).toEqual(baseInstKeys);
            expect(featureInst.renderOutline).toBe(true);
            expect(featureInst.renderOverlay).toBe(true);
            expect(featureInst.showBoundingBox).toBe(true);
            expect(featureInst.__occlusionDataStorage).toBeInstanceOf(RegOcclusionDataStorage);
            expect(featureInst.__occlusionDataStorage).toBe(featureInst._occlusionDataStorage);
            expect(clonedInst.renderOutline).toBe(true);
            expect(clonedInst.renderOverlay).toBe(true);
            expect(clonedInst.showBoundingBox).toBe(true);
            expect(clonedInst.occlusionType).toBe(1);
            expect(clonedInst.__occlusionDataStorage).toBeInstanceOf(RegOcclusionDataStorage);
            expect(clonedInst.__occlusionDataStorage).toBe(clonedInst._occlusionDataStorage);

            // V1 physicsImpostor attachment/removal/dispose observer lifecycle with zero own properties added.
            const v1Mesh = new RegMesh("v1PhysMesh", regScene);
            const impostor1 = { dispose: vi.fn() } as any;
            const impostor2 = { dispose: vi.fn() } as any;
            v1Mesh.physicsImpostor = impostor1;
            expect(Object.getOwnPropertyNames(v1Mesh)).toEqual(baseMeshKeys);
            expect(v1Mesh.physicsImpostor).toBe(impostor1);
            v1Mesh.physicsImpostor = null;
            expect(Object.getOwnPropertyNames(v1Mesh)).toEqual(baseMeshKeys);
            expect(v1Mesh.physicsImpostor).toBeNull();
            v1Mesh.physicsImpostor = impostor2;
            expect(Object.getOwnPropertyNames(v1Mesh)).toEqual(baseMeshKeys);
            v1Mesh.dispose();
            expect(impostor1.dispose).not.toHaveBeenCalled();
            expect(impostor2.dispose).toHaveBeenCalledTimes(1);
            expect(v1Mesh.physicsImpostor).toBeNull();

            // V2 physicsBody attachment/removal/dispose observer lifecycle with zero own properties added.
            const baseNode = new RegTransformNode("baseNode", regScene);
            const physNode = new RegTransformNode("physNode", regScene);
            const body1 = { dispose: vi.fn() } as any;
            const body2 = { dispose: vi.fn() } as any;
            physNode.physicsBody = body1;
            expect(Object.getOwnPropertyNames(physNode)).toEqual(Object.getOwnPropertyNames(baseNode));
            physNode.physicsBody = null;
            expect(Object.getOwnPropertyNames(physNode)).toEqual(Object.getOwnPropertyNames(baseNode));
            physNode.physicsBody = body2;
            expect(Object.getOwnPropertyNames(physNode)).toEqual(Object.getOwnPropertyNames(baseNode));
            physNode.dispose();
            expect(body1.dispose).not.toHaveBeenCalled();
            expect(body2.dispose).toHaveBeenCalledTimes(1);
            expect(physNode.physicsBody).toBeNull();
        } finally {
            regScene.dispose();
            regEngine.dispose();
        }
    });

    it("does not lazily create scene._outlineRenderer when only an InstancedMesh sets renderOutline or renderOverlay", async () => {
        vi.resetModules();
        const { NullEngine: RegNullEngine } = await import("core/Engines/nullEngine");
        const { Scene: RegScene } = await import("core/scene");
        const { Mesh: RegMesh } = await import("core/Meshes/mesh");
        await import("core/Meshes/instancedMesh");
        await import("core/Rendering/outlineRenderer");

        const regEngine = new RegNullEngine();
        const outlineScene = new RegScene(regEngine);
        const overlayScene = new RegScene(regEngine);
        try {
            const mesh = new RegMesh("outlineSourceMesh", outlineScene);
            const baseInst = mesh.createInstance("outlineBaseInst");
            const inst = mesh.createInstance("outlineInst");
            expect(outlineScene._outlineRenderer).toBeUndefined();

            inst.renderOutline = true;
            expect(inst.renderOutline).toBe(true);
            expect(inst._renderOutline).toBe(true);
            expect(outlineScene._outlineRenderer).toBeUndefined();
            expect(Object.getOwnPropertyNames(inst)).toEqual(Object.getOwnPropertyNames(baseInst));

            inst.renderOverlay = true;
            expect(inst.renderOverlay).toBe(true);
            expect(inst._renderOverlay).toBe(true);
            expect(outlineScene._outlineRenderer).toBeUndefined();
            expect(Object.getOwnPropertyNames(inst)).toEqual(Object.getOwnPropertyNames(baseInst));

            const clonedInst = inst.clone("outlineInstClone");
            expect(clonedInst.renderOutline).toBe(true);
            expect(clonedInst.renderOverlay).toBe(true);
            expect(outlineScene._outlineRenderer).toBeUndefined();
            expect(Object.getOwnPropertyNames(clonedInst)).toEqual(Object.getOwnPropertyNames(baseInst));

            // Setting renderOutline on a Mesh still lazily creates the scene outline renderer.
            mesh.renderOutline = true;
            expect(outlineScene._outlineRenderer).toBeDefined();

            // Setting renderOverlay on a Mesh also lazily creates the scene outline renderer.
            const overlayMesh = new RegMesh("overlaySourceMesh", overlayScene);
            expect(overlayScene._outlineRenderer).toBeUndefined();
            overlayMesh.renderOverlay = true;
            expect(overlayScene._outlineRenderer).toBeDefined();
        } finally {
            overlayScene.dispose();
            outlineScene.dispose();
            regEngine.dispose();
        }
    });
});
