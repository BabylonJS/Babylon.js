import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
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
});
