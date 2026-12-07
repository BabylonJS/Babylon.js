import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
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
});
