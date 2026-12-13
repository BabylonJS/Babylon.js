import { describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { GlowLayer } from "core/Layers/glowLayer";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import "core/Layers/effectLayerSceneComponent";

describe("GlowLayer multiview support", () => {
    it("renders both rig eyes into per-eye blur targets and switches to the MULTIVIEW merge effect", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const rigParent = new FreeCamera("rigParent", Vector3.Zero(), scene);
            const leftCam = new FreeCamera("left", new Vector3(-0.032, 0, 0), scene);
            const rightCam = new FreeCamera("right", new Vector3(0.032, 0, 0), scene);
            rigParent._rigCameras = [leftCam, rightCam];
            rigParent.outputRenderTarget = { getViewCount: () => 2 } as unknown as RenderTargetTexture;
            scene.activeCamera = rigParent;

            const layer = new GlowLayer("glow", scene);
            const renderedCameras: Array<unknown> = [];
            vi.spyOn(layer.mainTexture, "render").mockImplementation(() => {
                renderedCameras.push(layer.mainTexture.activeCamera);
            });

            layer._renderMultiviewMainTexture(rigParent);

            expect(renderedCameras).toEqual([leftCam, rightCam]);
            expect(layer.mainTexture.activeCamera).toBeNull();
            expect(scene.getTextureByName("GlowLayerBlurRTT_R")).not.toBeNull();
            expect(scene.getTextureByName("GlowLayerBlurRTT2_R")).not.toBeNull();

            const createEffectSpy = vi.spyOn(engine, "createEffect");
            (layer as any)._thinEffectLayer._internalIsLayerReady();

            const mvCall = createEffectSpy.mock.calls.find((call) => call[0] === "glowMapMerge");
            expect(mvCall).toBeDefined();
            expect(mvCall![3]).toEqual(["textureSampler", "textureSampler2", "textureSamplerR", "textureSampler2R"]);
            expect(mvCall![4]).toContain("#define MULTIVIEW");

            // Switching back to a mono camera uses the single-view merge effect.
            createEffectSpy.mockClear();
            rigParent.outputRenderTarget = null;
            (layer as any)._thinEffectLayer._internalIsLayerReady();

            const monoCall = createEffectSpy.mock.calls.find((call) => call[0] === "glowMapMerge");
            expect(monoCall).toBeDefined();
            expect(monoCall![3]).toEqual(["textureSampler", "textureSampler2"]);
            expect(monoCall![4]).not.toContain("#define MULTIVIEW");

            layer.dispose();
            expect(scene.getTextureByName("GlowLayerBlurRTT_R")).toBeNull();
            expect(scene.getTextureByName("GlowLayerBlurRTT2_R")).toBeNull();
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });
});
