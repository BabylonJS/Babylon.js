import { describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";

describe("ThinGlowLayer._createMergeEffect DISCARD_ZERO_GLOW", () => {
    function captureDefines(alphaBlendingMode: number): string {
        let capturedDefines = "";
        const fakeEngine = {
            createEffect: vi.fn((_baseName, _attribs, _uniforms, _samplers, defines: string) => {
                capturedDefines = defines;
                return {} as any;
            }),
        };
        const layer = Object.create(ThinGlowLayer.prototype) as any;
        layer._engine = fakeEngine;
        layer._options = { ldrMerge: false, alphaBlendingMode };
        layer._shadersLoaded = true;
        layer._shaderLanguage = 0;
        layer._createMergeEffect();
        return capturedDefines;
    }

    it("defines DISCARD_ZERO_GLOW for ALPHA_ADD", () => {
        expect(captureDefines(Constants.ALPHA_ADD)).toContain("#define DISCARD_ZERO_GLOW");
    });

    it("does not define DISCARD_ZERO_GLOW for non-additive blend modes", () => {
        expect(captureDefines(Constants.ALPHA_COMBINE)).not.toContain("DISCARD_ZERO_GLOW");
        expect(captureDefines(Constants.ALPHA_MULTIPLY)).not.toContain("DISCARD_ZERO_GLOW");
    });
});
