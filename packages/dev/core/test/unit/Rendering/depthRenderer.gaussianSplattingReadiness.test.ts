import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { Scene } from "core/scene";

import "core/Rendering/depthRendererSceneComponent";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import "core/Shaders/gaussianSplatting.fragment";
import "core/Shaders/gaussianSplatting.vertex";
import "core/Shaders/gaussianSplattingDepth.fragment";
import "core/Shaders/gaussianSplattingDepth.vertex";

describe("Scene.isReady with a Gaussian splatting mesh and a depth renderer", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function createMesh() {
        const data = new ArrayBuffer(32);
        new Float32Array(data).set([0, 0, 0, 1, 1, 1]);
        new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
        const mesh = new GaussianSplattingMesh("splats", null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(data);
        return mesh;
    }

    it("only waits for the depth material that draws the splats", async () => {
        const mesh = createMesh();
        const depthRenderer = scene.enableDepthRenderer();
        const createEffect = vi.spyOn(engine, "createEffect");

        await scene.whenReadyAsync();

        // The mesh that draws the splats for the camera
        expect(scene.meshes.some((other) => other.reservedDataStore?._gaussianSplattingSourceMesh === mesh)).toBe(true);
        expect(createEffect.mock.calls.filter(([name]) => name === "depth").length).toBe(0);

        const depthMaterial = mesh.getMaterialForRenderPass(depthRenderer.getDepthMap().renderPassId)!;
        expect(depthMaterial.name).toBe("gaussianSplattingDepthRender");
        vi.spyOn(depthMaterial, "isReadyForSubMesh").mockReturnValue(false);
        expect(scene.isReady()).toBe(false);
    });
});
