import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { afterEach, describe, expect, it } from "vitest";

describe("InternalTexture after the context is restored", () => {
    let engine: NullEngine;

    const rebuildRenderTarget = (isWebGPU: boolean) => {
        engine = new NullEngine();
        engine["_isWebGPU"] = isWebGPU;
        const texture = new InternalTexture(engine, InternalTextureSource.RenderTarget);
        texture._cachedWrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
        texture._cachedWrapV = Constants.TEXTURE_MIRROR_ADDRESSMODE;
        texture._cachedWrapR = Constants.TEXTURE_CLAMP_ADDRESSMODE;
        texture._cachedAnisotropicFilteringLevel = 4;
        texture._rebuild();
        return [texture._cachedWrapU, texture._cachedWrapV, texture._cachedWrapR, texture._cachedAnisotropicFilteringLevel];
    };

    afterEach(() => {
        engine.dispose();
    });

    it("keeps the sampler of WebGPU", () => {
        expect(rebuildRenderTarget(true)).toEqual([Constants.TEXTURE_CLAMP_ADDRESSMODE, Constants.TEXTURE_MIRROR_ADDRESSMODE, Constants.TEXTURE_CLAMP_ADDRESSMODE, 4]);
    });

    it("forgets the parameters of the lost WebGL texture, so that they are set on the new one", () => {
        expect(rebuildRenderTarget(false)).toEqual([null, null, null, null]);
    });
});
