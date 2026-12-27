import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Scene } from "core/scene";

describe("Scene active-mesh LOD cache and readiness fast paths", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("stores 1-2 camera LOD entries inline without a per-mesh Map and spills cleanly for 3+ cameras", () => {
        const cam0 = new FreeCamera("cam0", new Vector3(0, 0, 0), scene);
        const cam1 = new FreeCamera("cam1", new Vector3(0, 0, -50), scene);
        const cam2 = new FreeCamera("cam2", new Vector3(0, 0, -200), scene);

        const root = MeshBuilder.CreateBox("root", { size: 1 }, scene);
        const lodNear = MeshBuilder.CreateBox("lodNear", { size: 1 }, scene);
        const lodFar = MeshBuilder.CreateBox("lodFar", { size: 1 }, scene);
        root.addLODLevel(30, lodNear);
        root.addLODLevel(100, lodFar);

        expect(root._internalAbstractMeshDataInfo._currentLOD instanceof Map).toBe(false);

        scene.activeCamera = cam0;
        scene.render();
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam0)?.[0]).toBe(root);

        scene.activeCamera = cam1;
        scene.render();
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam0)?.[0]).toBe(root);
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam1)?.[0]).toBe(lodNear);

        // 3rd distinct camera spills to overflow storage while preserving cam0 and cam1 selections
        scene.activeCamera = cam2;
        scene.render();
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam0)?.[0]).toBe(root);
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam1)?.[0]).toBe(lodNear);
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam2)?.[0]).toBe(lodFar);

        // In-place tuple mutation (used by glTF TransmissionHelper) and ObjectRenderer / RTT path
        const entry1 = root._internalAbstractMeshDataInfo._currentLOD.get(cam1)!;
        const saved = entry1[0];
        entry1[0] = null;
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam1)?.[0]).toBeNull();
        entry1[0] = saved;
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam1)?.[0]).toBe(lodNear);

        const rtt = new RenderTargetTexture("rtt", 64, scene, false);
        rtt.activeCamera = cam1;
        rtt.renderList = [root];
        scene.customRenderTargets.push(rtt);
        scene.activeCamera = cam0;
        scene.render();
        expect(root._internalAbstractMeshDataInfo._currentLOD.get(cam1)?.[0]).toBe(lodNear);
    });

    it("skips mesh.isReady dispatch on disabled meshes during active-mesh evaluation while preserving Mesh.isReady contracts", () => {
        new FreeCamera("cam", new Vector3(0, 0, -10), scene);
        const enabledMesh = MeshBuilder.CreateBox("enabled", { size: 1 }, scene);
        const disabledMesh = MeshBuilder.CreateBox("disabled", { size: 1 }, scene);
        disabledMesh.setEnabled(false);

        const enabledSpy = vi.spyOn(enabledMesh, "isReady");
        const disabledSpy = vi.spyOn(disabledMesh, "isReady");

        scene.render();

        expect(enabledSpy).toHaveBeenCalled();
        expect(disabledSpy).not.toHaveBeenCalled();

        expect(enabledMesh.isReady(false)).toBe(true);
        enabledMesh._setReady(false);
        expect(enabledMesh.isReady(false)).toBe(false);
        enabledMesh._setReady(true);
        enabledMesh.delayLoadState = Constants.DELAYLOADSTATE_LOADING;
        expect(enabledMesh.isReady(false)).toBe(false);
        enabledMesh.delayLoadState = Constants.DELAYLOADSTATE_NONE;
        expect(enabledMesh.isReady(false)).toBe(true);
    });
});
