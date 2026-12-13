/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines/nullEngine";
import { WebGPUHardwareTexture } from "core/Engines/WebGPU/webgpuHardwareTexture";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { WebGPUEngine } from "core/Engines/webgpuEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Viewport } from "core/Maths/math.viewport";
import { Scene } from "core/scene";
import { WebXRWebGPUCompositionLayerRenderTargetTextureProvider, WebXRWebGPUCompositionLayerWrapper } from "core/XR/features/Layers/WebXRWebGPUCompositionLayer";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CompositionLayer = ConstructorParameters<typeof WebXRWebGPUCompositionLayerWrapper>[2];
type GPUBinding = ConstructorParameters<typeof WebXRWebGPUCompositionLayerRenderTargetTextureProvider>[1];
type GPUSubImage = ReturnType<GPUBinding["getSubImage"]>;
type Eye = NonNullable<Parameters<GPUBinding["getSubImage"]>[2]>;

function createTexture(name: string, width: number, height: number): GPUTexture {
    return { label: name, width, height } as GPUTexture;
}

function createSubImage(
    colorTexture: GPUTexture,
    depthStencilTexture: GPUTexture,
    viewport = { x: 0, y: 0, width: colorTexture.width, height: colorTexture.height },
    baseArrayLayer = 0
): GPUSubImage {
    return {
        colorTexture,
        depthStencilTexture,
        viewport,
        getViewDescriptor: () => ({ baseArrayLayer }),
    } as GPUSubImage;
}

describe("WebXRWebGPUCompositionLayerRenderTargetTextureProvider", () => {
    let engine: NullEngine;
    let scene: Scene;
    let currentFrame: XRFrame;
    let layer: CompositionLayer;
    let binding: { getSubImage: ReturnType<typeof vi.fn> };
    let wrapSpy: ReturnType<typeof vi.fn>;
    let updateSpy: ReturnType<typeof vi.fn>;

    function createRenderTargetProvider(depthStencilFormat?: GPUTextureFormat) {
        const wrapper = new WebXRWebGPUCompositionLayerWrapper(
            () => 2,
            () => 1,
            layer,
            "XRQuadLayer",
            false,
            (sessionManager) => new WebXRWebGPUCompositionLayerRenderTargetTextureProvider(sessionManager, binding as unknown as GPUBinding, wrapper, depthStencilFormat)
        );
        return wrapper.createRenderTargetTextureProvider({ scene, currentFrame } as unknown as WebXRSessionManager);
    }

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        currentFrame = {} as XRFrame;
        layer = { width: 2, height: 1 } as unknown as CompositionLayer;
        binding = { getSubImage: vi.fn() };
        wrapSpy = vi.fn((texture: GPUTexture) => {
            const internalTexture = new InternalTexture(engine, InternalTextureSource.External, true);
            internalTexture.width = internalTexture.baseWidth = texture.width;
            internalTexture.height = internalTexture.baseHeight = texture.height;
            return internalTexture;
        });
        updateSpy = vi.fn();
        (engine as any).wrapWebGPUTexture = wrapSpy;
        (engine as any).updateWrappedWebGPUTexture = updateSpy;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("queries the current frame with the wrapped quad layer and requested eye", () => {
        const subImage = createSubImage(createTexture("color", 512, 256), createTexture("depth", 512, 256));
        binding.getSubImage.mockReturnValue(subImage);
        const provider = createRenderTargetProvider();
        const wrongLayer = {} as CompositionLayer;

        expect(provider.getRenderTargetTextureForView({ eye: "right" } as XRView)).not.toBeNull();

        expect(binding.getSubImage).toHaveBeenCalledExactlyOnceWith(layer, currentFrame, "right");
        expect(binding.getSubImage).not.toHaveBeenCalledWith(wrongLayer, currentFrame, "right");
    });

    it("repoints rotating compositor textures while preserving render target identity", () => {
        const firstColor = createTexture("color-1", 512, 256);
        const firstDepth = createTexture("depth-1", 512, 256);
        const secondColor = createTexture("color-2", 512, 256);
        const secondDepth = createTexture("depth-2", 512, 256);
        binding.getSubImage.mockReturnValueOnce(createSubImage(firstColor, firstDepth)).mockReturnValueOnce(createSubImage(secondColor, secondDepth));
        const provider = createRenderTargetProvider();

        const first = provider.getRenderTargetTextureForEye("left");
        const second = provider.getRenderTargetTextureForEye("left");

        expect(second).toBe(first);
        expect(wrapSpy).toHaveBeenCalledTimes(1);
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(updateSpy.mock.calls[0][1]).toBe(secondColor);
        expect(updateSpy).not.toHaveBeenCalledWith(expect.anything(), firstColor);
        expect(updateSpy).not.toHaveBeenCalledWith(expect.anything(), firstDepth);
        expect(updateSpy).not.toHaveBeenCalledWith(expect.anything(), secondDepth);
    });

    it("disposes and rebuilds the render target when compositor texture size changes", () => {
        binding.getSubImage
            .mockReturnValueOnce(createSubImage(createTexture("color-1", 512, 256), createTexture("depth-1", 512, 256)))
            .mockReturnValueOnce(createSubImage(createTexture("color-2", 256, 128), createTexture("depth-2", 256, 128)));
        const provider = createRenderTargetProvider();

        const first = provider.getRenderTargetTextureForEye("left");
        const disposeSpy = vi.spyOn(first!, "dispose");
        const second = provider.getRenderTargetTextureForEye("left");

        expect(second).not.toBe(first);
        expect(second!.getRenderWidth()).toBe(256);
        expect(second!.getRenderHeight()).toBe(128);
        expect(disposeSpy).toHaveBeenCalledTimes(1);
        expect(wrapSpy).toHaveBeenCalledTimes(2);
        expect((provider as any)._renderTargetTextures).toEqual([second]);
    });

    it("normalizes the quad sub-image viewport by its color texture dimensions", () => {
        const color = createTexture("color", 800, 400);
        binding.getSubImage.mockReturnValue(createSubImage(color, createTexture("depth", 800, 400), { x: 200, y: 100, width: 400, height: 200 }));
        const provider = createRenderTargetProvider();
        const viewport = new Viewport(0, 0, 1, 1);

        expect(provider.trySetViewportForView(viewport, { eye: "left" } as XRView)).toBe(true);
        expect(viewport).toMatchObject({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    });

    it("routes each eye to the array layer from its sub-image descriptor", () => {
        binding.getSubImage.mockImplementation((_layer: CompositionLayer, _frame: XRFrame, eye: Eye) => {
            const arrayLayer = eye === "right" ? 1 : 0;
            return createSubImage(createTexture(`color-${eye}`, 512, 256), createTexture(`depth-${eye}`, 512, 256), undefined, arrayLayer);
        });
        const provider = createRenderTargetProvider();

        const left = provider.getRenderTargetTextureForEye("left");
        const right = provider.getRenderTargetTextureForEye("right");

        expect(left).not.toBe(right);
        expect((left as any).layerIndex).toBe(0);
        expect((right as any).layerIndex).toBe(1);
        expect(binding.getSubImage).toHaveBeenNthCalledWith(1, layer, currentFrame, "left");
        expect(binding.getSubImage).toHaveBeenNthCalledWith(2, layer, currentFrame, "right");
    });

    it("does not query the binding without a current XR frame", () => {
        const wrapper = new WebXRWebGPUCompositionLayerWrapper(
            () => 2,
            () => 1,
            layer,
            "XRQuadLayer",
            false,
            (sessionManager) => new WebXRWebGPUCompositionLayerRenderTargetTextureProvider(sessionManager, binding as unknown as GPUBinding, wrapper)
        );
        const provider = wrapper.createRenderTargetTextureProvider({ scene, currentFrame: null } as unknown as WebXRSessionManager);

        expect(provider.getRenderTargetTextureForEye("left")).toBeNull();
        expect(binding.getSubImage).not.toHaveBeenCalled();
    });

    describe("textures of the XR compositor", () => {
        // A GPUTexture the compositor hands out: only the compositor may destroy it.
        function createCompositorTexture(name: string, width: number, height: number) {
            return { label: name, width, height, format: "rgba8unorm", destroy: vi.fn(), createView: vi.fn(() => ({})) } as unknown as GPUTexture & {
                destroy: ReturnType<typeof vi.fn>;
            };
        }

        beforeEach(() => {
            // Wrap and repoint the textures as the WebGPU engine does, and release the wrapped ones as it does at the end of the
            // frame (the render target shells of NullEngine carry WebGL stand-ins, which it never releases).
            (engine as any).wrapWebGPUTexture = WebGPUEngine.prototype.wrapWebGPUTexture;
            (engine as any).updateWrappedWebGPUTexture = WebGPUEngine.prototype.updateWrappedWebGPUTexture;
            vi.spyOn(engine, "_releaseTexture").mockImplementation((texture) => {
                if (texture._hardwareTexture instanceof WebGPUHardwareTexture) {
                    texture._hardwareTexture.release();
                }
            });
        });

        it("are not destroyed when an eye's render target is replaced after a resize", () => {
            const first = [createCompositorTexture("color-1", 512, 256), createCompositorTexture("depth-1", 512, 256)] as const;
            const resized = [createCompositorTexture("color-2", 256, 128), createCompositorTexture("depth-2", 256, 128)] as const;
            binding.getSubImage.mockReturnValueOnce(createSubImage(...first)).mockReturnValueOnce(createSubImage(...resized));
            const provider = createRenderTargetProvider("depth24plus");

            const target = provider.getRenderTargetTextureForEye("left")!;
            const color = target.getInternalTexture()!._hardwareTexture!;
            const depthStencil = target.renderTarget!._depthStencilTexture!._hardwareTexture!;
            expect(provider.getRenderTargetTextureForEye("left")).not.toBe(target);

            // The replaced target released its wrappers, without destroying the compositor's textures.
            expect(color.underlyingResource).toBeNull();
            expect(depthStencil.underlyingResource).toBeNull();
            for (const texture of first) {
                expect(texture.destroy).not.toHaveBeenCalled();
            }
            provider.dispose();
            for (const texture of resized) {
                expect(texture.destroy).not.toHaveBeenCalled();
            }
        });

        it("are not destroyed when the provider is disposed, after the compositor rotated them", () => {
            const first = [createCompositorTexture("color-1", 512, 256), createCompositorTexture("depth-1", 512, 256)] as const;
            const next = [createCompositorTexture("color-2", 512, 256), createCompositorTexture("depth-2", 512, 256)] as const;
            binding.getSubImage.mockReturnValueOnce(createSubImage(...first)).mockReturnValueOnce(createSubImage(...next));
            const provider = createRenderTargetProvider("depth24plus");

            const target = provider.getRenderTargetTextureForEye("left")!;
            expect(provider.getRenderTargetTextureForEye("left")).toBe(target);
            expect(target.getInternalTexture()!._hardwareTexture!.underlyingResource).toBe(next[0]);
            provider.dispose();

            expect(target.getInternalTexture()).toBeNull();
            for (const texture of [...first, ...next]) {
                expect(texture.destroy).not.toHaveBeenCalled();
            }
        });

        it("keep a borrowed texture alive while the Babylon-owned MSAA texture of the same wrapper is destroyed once", () => {
            const borrowed = createCompositorTexture("color", 512, 256);
            const msaa = createCompositorTexture("color-msaa", 512, 256);
            // The WebGPU engine releases textures at the end of the frame, through its texture manager's deferred queue.
            const textureManager = Object.assign(Object.create(WebGPUTextureManager.prototype), {
                _deferredReleaseTextures: [],
                createMSAATexture: vi.fn(() => msaa),
            }) as WebGPUTextureManager;
            (engine as any)._textureHelper = textureManager;
            vi.spyOn(engine, "_releaseTexture").mockImplementation((texture) => textureManager.releaseTexture(texture));
            const internalTexture = (engine as unknown as WebGPUEngine).wrapWebGPUTexture(borrowed, false);
            const hardwareTexture = internalTexture._hardwareTexture as WebGPUHardwareTexture;
            expect(hardwareTexture.getMSAATexture(4)).toBe(msaa);

            internalTexture.dispose();
            expect(msaa.destroy).not.toHaveBeenCalled();
            textureManager.destroyDeferredTextures();
            textureManager.destroyDeferredTextures();

            expect(borrowed.destroy).not.toHaveBeenCalled();
            expect(msaa.destroy).toHaveBeenCalledOnce();
        });

        it("leaves the engine's own textures destroyed on release", () => {
            const owned = createCompositorTexture("owned", 4, 4);
            const internalTexture = (engine as unknown as WebGPUEngine).wrapWebGPUTexture(owned);
            internalTexture.dispose();
            expect(owned.destroy).toHaveBeenCalledOnce();
        });
    });

    it("falls back to single-view when a multiview-enabled layer receives a mono 1-layer subimage", () => {
        const wrapper = new WebXRWebGPUCompositionLayerWrapper(
            () => 2,
            () => 1,
            layer,
            "XRProjectionLayer",
            true,
            (sessionManager) => new WebXRWebGPUCompositionLayerRenderTargetTextureProvider(sessionManager, binding as unknown as GPUBinding, wrapper, "depth24plus-stencil8")
        );
        const provider = wrapper.createRenderTargetTextureProvider({ scene, currentFrame } as unknown as WebXRSessionManager);
        const monoColor = { label: "mono-color", width: 1170, height: 2532, depthOrArrayLayers: 1, sampleCount: 1 } as GPUTexture;
        const monoDepth = { label: "mono-depth", width: 1170, height: 2532, depthOrArrayLayers: 1, sampleCount: 1 } as GPUTexture;
        binding.getSubImage.mockReturnValue(createSubImage(monoColor, monoDepth));

        const target = provider.getRenderTargetTextureForEye("none")!;

        expect(target.getInternalTexture()!.isMultiview).toBe(false);
    });

    it("falls back to single-view when eye is left/right but subimage colorTexture has only 1 array layer", () => {
        const wrapper = new WebXRWebGPUCompositionLayerWrapper(
            () => 2,
            () => 1,
            layer,
            "XRProjectionLayer",
            true,
            (sessionManager) => new WebXRWebGPUCompositionLayerRenderTargetTextureProvider(sessionManager, binding as unknown as GPUBinding, wrapper, "depth24plus-stencil8")
        );
        const provider = wrapper.createRenderTargetTextureProvider({ scene, currentFrame } as unknown as WebXRSessionManager);
        const monoColor = { label: "mono-color", width: 1170, height: 2532, depthOrArrayLayers: 1, sampleCount: 1 } as GPUTexture;
        const monoDepth = { label: "mono-depth", width: 1170, height: 2532, depthOrArrayLayers: 1, sampleCount: 1 } as GPUTexture;
        binding.getSubImage.mockReturnValue(createSubImage(monoColor, monoDepth));

        const target = provider.getRenderTargetTextureForEye("left")!;

        expect(target.getInternalTexture()!.isMultiview).toBe(false);
    });
});
