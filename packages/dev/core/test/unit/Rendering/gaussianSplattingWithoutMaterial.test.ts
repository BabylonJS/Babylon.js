import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import "core/Rendering/depthRendererSceneComponent";
import { _IblShadowsVoxelRenderer } from "core/Rendering/IBLShadows/iblShadowsVoxelRenderer";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Gaussian splat mesh whose material is disposed after it was drawn", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: GaussianSplattingMesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        mesh = new GaussianSplattingMesh("splats", null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(new ArrayBuffer(32));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("is not drawn by the depth renderer", async () => {
        const depthRenderer = scene.enableDepthRenderer();
        depthRenderer.forceDepthWriteTransparentMeshes = true;
        const depthMap = depthRenderer.getDepthMap();
        await scene.whenReadyAsync();
        scene.render();
        const render = vi.spyOn(mesh, "render");
        depthMap.render();
        expect(render).toHaveBeenCalledTimes(1);

        mesh.material!.dispose();
        depthMap.render();
        expect(render).toHaveBeenCalledTimes(1);
    });

    it("is not voxelized for IBL shadows", () => {
        const renderer = Object.create(_IblShadowsVoxelRenderer.prototype) as _IblShadowsVoxelRenderer;
        renderer["_scene"] = scene;
        renderer["_engine"] = engine;
        renderer["_maxDrawBuffers"] = 8;
        renderer["_gsVoxelMaterialCache"] = new Map();
        const target = new RenderTargetTexture("voxels", 8, scene);
        target.renderList = [];
        renderer["_addGsMeshToVoxelRT"](target, mesh);
        expect(target.renderList).toHaveLength(1);

        mesh.material!.dispose();
        target.renderList = [];
        renderer["_addGsMeshToVoxelRT"](target, mesh);
        expect(target.renderList).toHaveLength(0);
    });
});
