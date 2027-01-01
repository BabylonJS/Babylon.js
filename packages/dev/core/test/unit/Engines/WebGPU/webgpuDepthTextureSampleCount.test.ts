/**
 * @vitest-environment happy-dom
 */

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinWebGPUEngine } from "core/Engines/thinWebGPUEngine";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { RegisterEnginesWebGPUExtensionsEngineMultiRender } from "core/Engines/WebGPU/Extensions/engine.multiRender.pure";
import { RegisterEnginesWebGPUExtensionsEngineRenderTarget } from "core/Engines/WebGPU/Extensions/engine.renderTarget.pure";
import { type WebGPUHardwareTexture } from "core/Engines/WebGPU/webgpuHardwareTexture";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Only the textures are created here, on a device that remembers their descriptors. No GPU is needed for that.
describe("The depth texture of a WebGPU render target when the sample count changes", () => {
    let nullEngine: NullEngine;
    let manager: WebGPUTextureManager;
    const destroyed: string[] = [];

    beforeEach(() => {
        RegisterEnginesWebGPUExtensionsEngineRenderTarget();
        RegisterEnginesWebGPUExtensionsEngineMultiRender();
        vi.stubGlobal("GPUTextureUsage", {});
        vi.spyOn(WebGPUTextureManager.prototype as any, "_getPipeline").mockReturnValue([{}, {}]);
        destroyed.length = 0;
        nullEngine = new NullEngine();
        const device = {
            createSampler: () => ({}),
            createTexture: ({ size, ...descriptor }: any) => ({ ...descriptor, ...size, createView: () => ({}), destroy: () => destroyed.push(descriptor.format) }),
        };
        const engine: any = { _options: {}, getCaps: () => ({ maxMSAASamples: 4 }) };
        manager = engine._textureHelper = new WebGPUTextureManager(engine, device as any, { createBuffer: () => ({ underlyingResource: {} }) } as any, []);
    });

    afterEach(() => {
        nullEngine.dispose();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    const createTexture = (source: InternalTextureSource, format: number, type: number, samples: number) => {
        const texture = new InternalTexture(nullEngine, source, true);
        Object.assign(texture, { width: 64, height: 64, format, type, samples });
        manager.createGPUTextureForInternalTexture(texture);
        return texture;
    };

    const createRenderTarget = (samples: number, format = Constants.TEXTUREFORMAT_DEPTH32_FLOAT) => {
        const color = createTexture(InternalTextureSource.RenderTarget, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, samples);
        const depth = createTexture(InternalTextureSource.Depth, format, Constants.TEXTURETYPE_FLOAT, samples);
        return { target: { texture: color, textures: [color], samples, _samples: samples, _depthStencilTexture: depth } as any, depth };
    };

    const setSamples = (target: any, samples: number, isMulti = false) => {
        const name = isMulti ? "updateMultipleRenderTargetTextureSampleCount" : "updateRenderTargetTextureSampleCount";
        ((isMulti ? WebGPUEngine : ThinWebGPUEngine).prototype as any)[name].call({ _textureHelper: manager, getCaps: () => ({ maxMSAASamples: 4 }) }, target, samples);
        target.samples = samples;
    };

    const gpuFormat = (texture: InternalTexture) => (texture._hardwareTexture as WebGPUHardwareTexture).underlyingResource!.format;

    for (const isMulti of [false, true]) {
        describe(isMulti ? "with several color textures" : "with one color texture", () => {
            it("gets its depth format back when the MSAA it was created with is switched off", () => {
                const { target, depth } = createRenderTarget(4);
                expect(gpuFormat(depth)).toBe("r32float");
                const uniqueId = depth.uniqueId;

                setSamples(target, 1, isMulti);

                expect(depth.samples).toBe(1);
                expect(gpuFormat(depth)).toBe("depth32float");
                // The caches must not use the previous texture, and commands of this frame may still do
                expect(depth.uniqueId).not.toBe(uniqueId);
                expect(destroyed).toEqual([]);
                manager.destroyDeferredTextures();
                expect(destroyed).toEqual(["r32float"]);
            });

            it("keeps its stencil when the MSAA it was created with is switched off", () => {
                const { target, depth } = createRenderTarget(4, Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);
                setSamples(target, 1, isMulti);
                expect(gpuFormat(depth)).toBe("depth24plus-stencil8");
            });

            it("is not created again when it was created without MSAA", () => {
                const { target, depth } = createRenderTarget(1);
                const hardwareTexture = depth._hardwareTexture;
                setSamples(target, 4, isMulti);
                setSamples(target, 1, isMulti);
                expect(depth._hardwareTexture).toBe(hardwareTexture);
                expect(gpuFormat(depth)).toBe("depth32float");
            });
        });
    }
});
