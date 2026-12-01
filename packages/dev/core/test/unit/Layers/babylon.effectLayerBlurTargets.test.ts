import { describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Scene } from "core/scene";
import "core/Layers/effectLayerSceneComponent";

describe("Effect layer blur targets", () => {
    it.each([
        { layerType: GlowLayer, blurNames: ["GlowLayerBlurRTT", "GlowLayerBlurRTT2"] },
        { layerType: HighlightLayer, blurNames: ["HighlightLayerBlurRTT"] },
    ])("allocates depth for the scene but not the fullscreen blur: $blurNames", async ({ layerType, blurNames }) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const layer = new layerType("layer", scene);
            expect(layer.mainTexture.renderTargetOptions.generateDepthBuffer).toBe(true);
            for (const name of blurNames) {
                const target = scene.getTextureByName(name) as RenderTargetTexture;
                expect(target.renderTarget?._generateDepthBuffer).toBe(false);
                target.resize(32);
                expect(target.renderTarget?._generateDepthBuffer).toBe(false);
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });
});
