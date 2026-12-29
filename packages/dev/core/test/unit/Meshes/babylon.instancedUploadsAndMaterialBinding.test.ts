import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Vector3 } from "core/Maths/math.vector";
import { Color4 } from "core/Maths/math.color";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { TrailMesh } from "core/Meshes/trailMesh";
import { TransformNode } from "core/Meshes/transformNode";
import { StandardMaterial, StandardMaterialDefines } from "core/Materials/standardMaterial";
import { PBRMaterialDefines } from "core/Materials/PBR/pbrBaseMaterial";
import { MaterialDrawBindFlags } from "core/Materials/materialDefines";
import { BindLights, BindLogDepth } from "core/Materials/materialHelper.functions";
import { MaterialHelper } from "core/Materials/materialHelper";
import { type Effect } from "core/Materials/effect";
import { PointLight } from "core/Lights/pointLight";
import "core/Meshes/instancedMesh";
import "core/Shaders/default.vertex";
import "core/Shaders/default.fragment";

describe("Instanced uploads, material binding, and TrailMesh bounds", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        engine.getCaps().instancedArrays = true;
        scene = new Scene(engine);
        camera = new FreeCamera("cam", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("skips redundant dynamic buffer uploads across unchanged frames/eyes for unfrozen InstancedMesh matrices and custom instancedBuffers, and uploads on mutation", async () => {
        const box = MeshBuilder.CreateBox("source", { size: 1 }, scene);
        const mat = new StandardMaterial("instMat", scene);
        box.material = mat;
        box.registerInstancedBuffer("color", 4);
        box.instancedBuffers.color = new Color4(1, 0, 0, 1);

        const inst1 = box.createInstance("i1");
        inst1.position.set(2, 0, 0);
        inst1.instancedBuffers.color = new Color4(0, 1, 0, 1);

        const inst2 = box.createInstance("i2");
        inst2.position.set(-2, 0, 0);
        inst2.instancedBuffers.color = new Color4(0, 0, 1, 1);

        scene.render();
        await scene.whenReadyAsync();
        const renderSpy = vi.spyOn(box, "_renderWithInstances");
        scene.render();
        expect(renderSpy).toHaveBeenCalledTimes(1);

        const updateSpy = vi.spyOn(engine, "updateDynamicVertexBuffer");
        try {
            // Unchanged frame (or second eye in stereo XR): neither world matrices nor custom instancedBuffers should re-upload
            scene.render();
            expect(updateSpy).not.toHaveBeenCalled();

            // Mutating one instance's position triggers exactly one world-matrix buffer upload
            inst1.position.x = 4;
            scene.render();
            expect(updateSpy).toHaveBeenCalledTimes(1);

            updateSpy.mockClear();
            scene.render();
            expect(updateSpy).not.toHaveBeenCalled();

            // Mutating a custom instancedBuffers entry in place triggers exactly one custom buffer upload
            inst2.instancedBuffers.color.r = 0.5;
            scene.render();
            expect(updateSpy).toHaveBeenCalledTimes(1);

            // forceWorldMatrixInstancedBufferUpdate overrides elision
            updateSpy.mockClear();
            box.forceWorldMatrixInstancedBufferUpdate = true;
            scene.render();
            expect(updateSpy).toHaveBeenCalledTimes(1);

            // Re-registering an instanced buffer resets its cached version so the new VBO is populated cleanly
            box.forceWorldMatrixInstancedBufferUpdate = false;
            box.registerInstancedBuffer("color", 4);
            box.instancedBuffers.color = new Color4(1, 1, 0, 1);
            inst1.instancedBuffers.color = new Color4(0, 1, 1, 1);
            inst2.instancedBuffers.color = new Color4(1, 0, 1, 1);
            scene.render();
            updateSpy.mockClear();
            scene.render();
            expect(updateSpy).not.toHaveBeenCalled();

            // Disposing the material clears any cached UBO buffer reference
            (mat as any)._lastCameraInfoUboBuffer = {};
            mat.dispose();
            expect((mat as any)._lastCameraInfoUboBuffer).toBeNull();
        } finally {
            updateSpy.mockRestore();
        }
    });

    it("keeps shared custom attributes readable after rendering and mutation", async () => {
        const box = MeshBuilder.CreateBox("source", {}, scene);
        box.material = new StandardMaterial("instMat", scene);
        box.registerInstancedBuffer("weight", 1);
        box.instancedBuffers.weight = 1;
        const instance = box.createInstance("instance");
        instance.instancedBuffers.weight = 2;
        scene.render();
        await scene.whenReadyAsync();
        scene.render();
        expect(Array.from(box.getVerticesData("weight")!).slice(0, 2)).toEqual([1, 2]);
        const upload = vi.spyOn(engine, "updateDynamicVertexBuffer");
        instance.instancedBuffers.weight = 3;
        scene.render();
        expect(upload).toHaveBeenCalledOnce();
        expect(Array.from(box.getVerticesData("weight")!).slice(0, 2)).toEqual([1, 3]);
        scene.render();
        expect(upload).toHaveBeenCalledOnce();
    });

    it("only uploads frozen manual matrices when forced and repacks when returning to automatic updates", async () => {
        const box = MeshBuilder.CreateBox("source", {}, scene);
        box.material = new StandardMaterial("instMat", scene);
        box.createInstance("instance").position.x = 2;
        scene.render();
        await scene.whenReadyAsync();
        scene.render();
        box._freeze();
        box.manualUpdateOfWorldMatrixInstancedBuffer = true;
        box.worldMatrixInstancedBuffer[12] = 5;
        const upload = vi.spyOn(engine, "updateDynamicVertexBuffer");
        scene.render();
        scene.render();
        expect(upload).not.toHaveBeenCalled();
        box.forceWorldMatrixInstancedBufferUpdate = true;
        scene.render();
        expect(upload).toHaveBeenCalledOnce();
        box.forceWorldMatrixInstancedBufferUpdate = false;
        scene.render();
        expect(upload).toHaveBeenCalledOnce();
        box._unFreeze();
        scene.render();
        expect(upload).toHaveBeenCalledTimes(2);
        box.manualUpdateOfWorldMatrixInstancedBuffer = false;
        scene.render();
        expect(box.worldMatrixInstancedBuffer[12]).toBe(0);
        expect(upload).toHaveBeenCalledTimes(3);
        scene.render();
        expect(upload).toHaveBeenCalledTimes(3);
    });

    it("binds logarithmic depth for exact entries in public define arrays", () => {
        const setFloat = vi.fn();
        const effect = { setFloat } as unknown as Effect;
        MaterialHelper.BindLogDepth(["OTHER", "NOT_LOGARITHMICDEPTH"], effect, scene);
        expect(setFloat).not.toHaveBeenCalled();
        MaterialHelper.BindLogDepth(["OTHER", "LOGARITHMICDEPTH"], effect, scene);
        expect(setFloat).toHaveBeenCalledWith("logarithmicDepthConstant", 2 / (Math.log(camera.maxZ + 1) / Math.LN2));
    });

    it("packs and invalidates MaterialDefines._drawBindFlags without probing undefined prototype properties in BindLogDepth or BindLights", () => {
        const pbrDefines = new PBRMaterialDefines();
        pbrDefines.markAsProcessed();

        let indexOfLookups = 0;
        Object.defineProperty(Object.prototype, "indexOf", {
            configurable: true,
            get() {
                indexOfLookups++;
                return undefined;
            },
        });
        const mockEffect = {
            setFloat: vi.fn(),
        } as any;
        try {
            const flags0 = pbrDefines._getDrawBindFlags();
            expect((flags0 & MaterialDrawBindFlags.Initialized) !== 0).toBe(true);
            expect((flags0 & MaterialDrawBindFlags.LogarithmicDepth) !== 0).toBe(false);

            BindLogDepth(pbrDefines, mockEffect, scene);
            expect(indexOfLookups).toBe(0);
            expect(mockEffect.setFloat).not.toHaveBeenCalled();

            pbrDefines.markAsMiscDirty();
            expect(pbrDefines._drawBindFlags).toBe(0);
            pbrDefines.LOGARITHMICDEPTH = true;
            pbrDefines.markAsProcessed();

            BindLogDepth(pbrDefines, mockEffect, scene);
            expect(indexOfLookups).toBe(0);
            expect(mockEffect.setFloat).toHaveBeenCalledWith("logarithmicDepthConstant", expect.any(Number));
        } finally {
            Reflect.deleteProperty(Object.prototype, "indexOf");
        }

        const light = new PointLight("pt", new Vector3(0, 5, 0), scene);
        const litBox = MeshBuilder.CreateBox("lit", { size: 1 }, scene);
        litBox._resyncLightSources();
        const stdDefines = new StandardMaterialDefines();
        stdDefines.SPECULARTERM = true;
        stdDefines.markAsProcessed();
        stdDefines._getDrawBindFlags();

        const transferSpy = vi.spyOn(light, "transferToEffect").mockReturnValue(light);
        const uboSpy = vi.spyOn(light._uniformBuffer, "bindToEffect").mockImplementation(() => {});
        vi.spyOn(light._uniformBuffer, "updateColor4").mockImplementation(() => {});
        vi.spyOn(light._uniformBuffer, "update").mockImplementation(() => {});
        BindLights(scene, litBox, { _bonesComputationForcedToCPU: false, setColor4: vi.fn() } as any, (stdDefines._drawBindFlags & MaterialDrawBindFlags.SpecularTerm) !== 0, 4);
        expect(transferSpy).toHaveBeenCalledOnce();
        expect(uboSpy).toHaveBeenCalledOnce();
    });

    it("honors doNotSyncBoundingInfo in TrailMesh.update while keeping vertex positions and normals updated", () => {
        const generator = new TransformNode("gen", scene);
        const trail = new TrailMesh("trail", generator, scene, { diameter: 0.2, length: 4, segments: 2, sections: 3, autoStart: false });
        const initialMaxX = trail.getBoundingInfo().boundingBox.maximum.x;

        trail.doNotSyncBoundingInfo = true;
        generator.position.set(10, 2, 3);
        generator.computeWorldMatrix(true);
        trail.update();
        expect(trail.getBoundingInfo().boundingBox.maximum.x).toBe(initialMaxX);
        const updatedPositions = trail.getVerticesData("position")!;
        expect(Math.max(...Array.from(updatedPositions))).toBeGreaterThan(9);

        trail.doNotSyncBoundingInfo = false;
        generator.position.set(20, 5, 6);
        generator.computeWorldMatrix(true);
        trail.update();
        expect(trail.getBoundingInfo().boundingBox.maximum.x).toBeGreaterThan(19);
    });
});
