/**
 * @vitest-environment happy-dom
 */

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { WebGPURenderTargetWrapper } from "core/Engines/WebGPU/webgpuRenderTargetWrapper";
import { FreeCamera } from "core/Cameras/freeCamera";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Color4 } from "core/Maths/math.color";
import { Vector3 } from "core/Maths/math.vector";
import { Viewport } from "core/Maths/math.viewport";
import { Scene } from "core/scene";
import { CreateDefaultXRGPUProjectionLayerInit, WebXRWebGPUProjectionLayerWrapper } from "core/XR/features/Layers/WebXRWebGPUProjectionLayer";
import { WebXRLayerRenderTargetTexture } from "core/XR/webXRLayerRenderTargetTexture";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Build a minimal XRGPUSubImage-shaped object. Typed loosely because the WebGPU-XR ambient types are not
// registered as eslint globals in the test environment.
function createSubImage(width: number, height: number, viewport = { x: 0, y: 0, width, height }, baseArrayLayer = 0): any {
    return {
        colorTexture: { width, height },
        depthStencilTexture: { width, height },
        viewport,
        getViewDescriptor: () => ({ baseArrayLayer }),
    };
}

describe("WebXRWebGPUProjectionLayer", () => {
    describe("CreateDefaultXRGPUProjectionLayerInit", () => {
        it("uses the provided color format and sensible defaults", () => {
            const init = CreateDefaultXRGPUProjectionLayerInit("rgba8unorm");
            expect(init.colorFormat).toBe("rgba8unorm");
            expect(init.depthStencilFormat).toBe("depth24plus-stencil8");
            // GPUTextureUsage.RENDER_ATTACHMENT
            expect(init.textureUsage).toBe(0x10);
            expect(init.scaleFactor).toBe(1.0);
        });

        it("allows overriding the depth/stencil format", () => {
            const init = CreateDefaultXRGPUProjectionLayerInit("rgba8unorm", "depth24plus");
            expect(init.depthStencilFormat).toBe("depth24plus");
        });
    });

    describe("WebXRWebGPUProjectionLayerRenderTargetTextureProvider", () => {
        let engine: NullEngine;
        let scene: Scene;
        let wrappedTextures: InternalTexture[];
        let wrapSpy: ReturnType<typeof vi.fn>;
        let updateSpy: ReturnType<typeof vi.fn>;

        function createProvider(subImage: any, sessionMode: "immersive-vr" | "immersive-ar" = "immersive-vr", depthFormat: GPUTextureFormat = "depth24plus-stencil8") {
            const getSubImage = typeof subImage === "function" ? subImage : () => subImage;
            const binding: any = {
                getViewSubImage: vi.fn((_layer: unknown, view: XRView) => getSubImage(view.eye)),
                getSubImage: vi.fn((_layer: unknown, _frame: unknown, eye: XREye) => getSubImage(eye)),
            };
            const layer: any = { textureWidth: 512, textureHeight: 512 };
            const wrapper = new WebXRWebGPUProjectionLayerWrapper(layer, false, binding, depthFormat);
            const sessionManager = { scene, sessionMode } as unknown as WebXRSessionManager;
            return wrapper.createRenderTargetTextureProvider(sessionManager);
        }

        function createStereoCameras(leftRtt: WebXRLayerRenderTargetTexture, rightRtt: WebXRLayerRenderTargetTexture) {
            const xrCamera = new FreeCamera("xr", Vector3.Zero(), scene);
            const leftEye = new FreeCamera("leftEye", Vector3.Zero(), scene);
            leftEye.isRigCamera = true;
            leftEye.rigParent = xrCamera;
            leftEye.outputRenderTarget = leftRtt;
            const rightEye = new FreeCamera("rightEye", Vector3.Zero(), scene);
            rightEye.isRigCamera = true;
            rightEye.rigParent = xrCamera;
            rightEye.outputRenderTarget = rightRtt;
            xrCamera.rigCameras.push(leftEye, rightEye);
            return { xrCamera, leftEye, rightEye };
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
            wrappedTextures = [];
            wrapSpy = vi.fn((texture: { width: number; height: number }) => {
                const internalTexture = new InternalTexture(engine, InternalTextureSource.External, true);
                internalTexture.width = internalTexture.baseWidth = texture.width;
                internalTexture.height = internalTexture.baseHeight = texture.height;
                internalTexture._hardwareTexture = { underlyingResource: texture } as any;
                wrappedTextures.push(internalTexture);
                return internalTexture;
            });
            updateSpy = vi.fn((internalTexture: InternalTexture, texture: unknown) => {
                if (internalTexture._hardwareTexture) {
                    (internalTexture._hardwareTexture as any).underlyingResource = texture;
                }
            });
            (engine as any).wrapWebGPUTexture = wrapSpy;
            (engine as any).updateWrappedWebGPUTexture = updateSpy;
        });

        afterEach(() => {
            scene.dispose();
            engine.dispose();
        });

        it.each(["depth24plus-stencil8", "depth24plus"] as const)("sets the render target stencil aspect from the supplied %s attachment", (format) => {
            const provider = createProvider(createSubImage(512, 512), "immersive-vr", format);
            const target = provider.getRenderTargetTextureForView({ eye: "left" } as XRView)!.renderTarget!;

            expect(target.depthStencilTexture).toBe(wrappedTextures[1]);
            expect(target.depthStencilTextureWithStencil).toBe(format === "depth24plus-stencil8");
        });

        it.each([true, false])("only disposes the shell depth attachment when the sub-image supplies a replacement (%s)", (suppliesDepth) => {
            const shellDepth = new InternalTexture(engine, InternalTextureSource.Depth, true);
            const dispose = vi.spyOn(shellDepth, "dispose");
            const createTarget = engine.createRenderTargetTexture;
            vi.spyOn(engine, "createRenderTargetTexture").mockImplementation((size, options) => {
                const target = createTarget.call(engine, size, options);
                target.setDepthStencilTexture(shellDepth);
                return target;
            });
            const subImage = createSubImage(512, 512);
            if (!suppliesDepth) {
                subImage.depthStencilTexture = null;
            }
            const target = createProvider(subImage).getRenderTargetTextureForView({ eye: "left" } as XRView)!.renderTarget!;

            expect(dispose).toHaveBeenCalledTimes(suppliesDepth ? 1 : 0);
            expect(target.depthStencilTexture).toBe(suppliesDepth ? wrappedTextures[1] : shellDepth);
        });

        it("builds a render target sized from the sub-image color texture and wraps color + depth", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            expect(rtt).not.toBeNull();
            expect(rtt!.getRenderWidth()).toBe(512);
            expect(rtt!.getRenderHeight()).toBe(512);
            // One wrap for color, one for depth.
            expect(wrapSpy).toHaveBeenCalledTimes(2);
            expect(updateSpy).not.toHaveBeenCalled();
        });

        it("sets the correct Babylon depth format on the wrapped depth texture", () => {
            const provider = createProvider(createSubImage(512, 512));
            provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            const depthTexture = wrappedTextures.find((texture) => texture.format === Constants.TEXTUREFORMAT_DEPTH24_STENCIL8);
            expect(depthTexture).toBeDefined();
        });

        it("marks the per-eye render target to skip the engine's render-target Y-flip", () => {
            // XR projection-layer textures are presented directly by the XR compositor (top-left origin, never
            // re-sampled), so the provider opts them out of the WebGPU engine's render-target Y-flip / winding
            // compensation via the _disableEngineYFlip wrapper flag. Non-XR render targets must leave it false.
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            expect(rtt).not.toBeNull();
            expect((rtt!.renderTarget as any)._disableEngineYFlip).toBe(true);

            // Negative control. This asserts against a real WebGPURenderTargetWrapper rather than
            // engine.createRenderTargetTexture(): under NullEngine that returns a base RenderTargetWrapper, which
            // never declares the flag at all, so the assertion would pass vacuously against `undefined`.
            const plainWrapper = new WebGPURenderTargetWrapper(false, false, 256, engine as any);
            expect(plainWrapper._disableEngineYFlip).toBe(false);
        });

        it("repoints the wrapped textures instead of rebuilding when the size is unchanged", () => {
            const provider = createProvider(() => createSubImage(512, 512));
            const first = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            const second = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            // Same RenderTargetTexture identity is preserved across frames.
            expect(second).toBe(first);
            // No additional wrapping happened (still just the initial color + depth).
            expect(wrapSpy).toHaveBeenCalledTimes(2);
            // Color + depth were repointed on the second frame because the swapchain rotated handles.
            expect(updateSpy).toHaveBeenCalledTimes(2);
        });

        it("skips repointing wrapped textures when the sub-image GPUTexture handles are unchanged across frames", () => {
            const persistentSubImage = createSubImage(512, 512);
            const provider = createProvider(persistentSubImage);
            const first = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            const second = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            expect(second).toBe(first);
            expect(wrapSpy).toHaveBeenCalledTimes(2);
            expect(updateSpy).not.toHaveBeenCalled();
        });

        it("repoints only the changed attachment when color rotates while depth is persistent", () => {
            const sharedDepth = { width: 512, height: 512 };
            const frame2Color = { width: 512, height: 512 };
            const subImages = [
                { ...createSubImage(512, 512), depthStencilTexture: sharedDepth },
                { ...createSubImage(512, 512), colorTexture: frame2Color, depthStencilTexture: sharedDepth },
            ];
            let index = 0;
            const provider = createProvider(() => subImages[index++]);

            provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            expect(updateSpy).toHaveBeenCalledTimes(1);
            expect(updateSpy).toHaveBeenCalledWith(wrappedTextures[0], frame2Color);
        });

        it("rebuilds the render target when the sub-image size changes", () => {
            const binding: any = { getViewSubImage: vi.fn() };
            binding.getViewSubImage.mockReturnValueOnce(createSubImage(512, 512)).mockReturnValueOnce(createSubImage(256, 256));
            const layer: any = { textureWidth: 512, textureHeight: 512 };
            const wrapper = new WebXRWebGPUProjectionLayerWrapper(layer, false, binding, "depth24plus-stencil8");
            const provider = wrapper.createRenderTargetTextureProvider({ scene } as unknown as WebXRSessionManager);

            const first = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            const second = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            expect(second).not.toBe(first);
            expect(second!.getRenderWidth()).toBe(256);
            // Two wraps for the first RTT, two more for the rebuilt RTT.
            expect(wrapSpy).toHaveBeenCalledTimes(4);
        });

        it("normalizes the viewport by the sub-image color texture dimensions", () => {
            const provider = createProvider(createSubImage(512, 512, { x: 128, y: 64, width: 256, height: 128 }));
            const viewport = new Viewport(0, 0, 1, 1);
            const result = provider.trySetViewportForView(viewport, { eye: "left" } as XRView);

            expect(result).toBe(true);
            expect(viewport.x).toBeCloseTo(0.25);
            expect(viewport.y).toBeCloseTo(0.125);
            expect(viewport.width).toBeCloseTo(0.5);
            expect(viewport.height).toBeCloseTo(0.25);
        });

        it("routes the per-eye array layer from the sub-image view descriptor into the render target", () => {
            // Projection-layer textures may be a texture array with one layer per eye (left=0, right=1);
            // the provider must read baseArrayLayer from getViewDescriptor() and set it on the RTT so each
            // eye binds its own layer.
            const binding: any = {
                getViewSubImage: vi.fn((_layer: unknown, view: XRView) => createSubImage(512, 512, undefined, view.eye === "right" ? 1 : 0)),
            };
            const layer: any = { textureWidth: 512, textureHeight: 512 };
            const wrapper = new WebXRWebGPUProjectionLayerWrapper(layer, false, binding, "depth24plus-stencil8");
            const provider = wrapper.createRenderTargetTextureProvider({ scene } as unknown as WebXRSessionManager);

            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView);

            expect(leftRtt).not.toBeNull();
            expect(rightRtt).not.toBeNull();
            expect(leftRtt).not.toBe(rightRtt);
            expect((leftRtt as any).layerIndex).toBe(0);
            expect((rightRtt as any).layerIndex).toBe(1);
        });

        it("creates WebXRLayerRenderTargetTexture instances that bind their own array layer", () => {
            // The per-eye array-layer index lives on the XR-area WebXRLayerRenderTargetTexture subclass (not on
            // the general-purpose RenderTargetTexture); its _bindFrameBuffer override binds that layer when the
            // scene binds the target with no explicit layer.
            const provider = createProvider(createSubImage(512, 512, undefined, 1));
            const rtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView);

            expect(rtt).toBeInstanceOf(WebXRLayerRenderTargetTexture);
            expect((rtt as any).layerIndex).toBe(1);

            const bindSpy = vi.spyOn(engine, "bindFramebuffer");
            rtt!._bindFrameBuffer();
            // engine.bindFramebuffer(renderTarget, faceIndex, requiredWidth, requiredHeight, forceFullscreen, lodLevel, layer)
            expect(bindSpy).toHaveBeenCalledTimes(1);
            expect(bindSpy.mock.calls[0][6]).toBe(1);
        });

        it("attaches a clear observer to each created per-eye render target", () => {
            // The scene skips clearing the right eye's framebuffer (Scene._clearFrameBuffer -> !isRightCamera),
            // so each per-eye WebGPU render target carries an onClearObservable observer to clear itself. The
            // scene notifies onClearObservable regardless of isRightCamera, so both eyes are cleared.
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            expect(rtt).not.toBeNull();
            expect(rtt!.onClearObservable.hasObservers()).toBe(true);
        });

        it("the per-eye clear observer clears color, depth and stencil with the scene clear color", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            const clearSpy = vi.spyOn(engine, "clear");
            rtt!.onClearObservable.notifyObservers(engine);

            // color = scene.clearColor (the RTT has no per-target clearColor), plus depth and stencil.
            expect(clearSpy).toHaveBeenCalledWith(scene.clearColor, true, true, true);
        });

        it("the per-eye clear observer honors skipInitialClear", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            rtt!.skipInitialClear = true;

            const clearSpy = vi.spyOn(engine, "clear");
            rtt!.onClearObservable.notifyObservers(engine);

            expect(clearSpy).not.toHaveBeenCalled();
        });

        it("clears depth and stencil without clearing color when scene.autoClear is disabled and autoClearDepthAndStencil is enabled", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            scene.autoClear = false;
            scene.autoClearDepthAndStencil = true;

            const clearSpy = vi.spyOn(engine, "clear");
            rtt!.onClearObservable.notifyObservers(engine);

            expect(clearSpy).toHaveBeenCalledWith(scene.clearColor, false, true, true);
        });

        it("does not clear when both scene.autoClear and scene.autoClearDepthAndStencil are disabled", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            scene.autoClear = false;
            scene.autoClearDepthAndStencil = false;

            const clearSpy = vi.spyOn(engine, "clear");
            rtt!.onClearObservable.notifyObservers(engine);

            expect(clearSpy).not.toHaveBeenCalled();
        });

        it("clears color when scene.autoClear is disabled but forceWireframe is enabled", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            scene.autoClear = false;
            scene.forceWireframe = true;

            const clearSpy = vi.spyOn(engine, "clear");
            rtt!.onClearObservable.notifyObservers(engine);

            expect(clearSpy).toHaveBeenCalledWith(scene.clearColor, true, true, true);
        });

        it("respects a second scene's depth/stencil policy when the owning scene disables autoClear", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView)!;
            scene.autoClear = false;
            scene.autoClearDepthAndStencil = true;

            const xrCamera = new FreeCamera("xr", Vector3.Zero(), scene);
            const eyeCamera = new FreeCamera("eye", Vector3.Zero(), scene);
            eyeCamera.isRigCamera = true;
            eyeCamera.outputRenderTarget = rtt;
            xrCamera.rigCameras.push(eyeCamera);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(eyeCamera);
            expect(clearSpy).toHaveBeenCalledTimes(1);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, false, true, true);

            const utilityScene = new Scene(engine);
            utilityScene.autoClear = false;
            utilityScene.autoClearDepthAndStencil = false;
            (utilityScene as any)._checkCameraRenderTarget(xrCamera);
            (utilityScene as any)._clearFrameBuffer(eyeCamera);
            expect(clearSpy).toHaveBeenCalledTimes(1);

            utilityScene.dispose();
        });

        it("clears immersive AR projection textures to transparent when scene.autoClear is disabled", () => {
            const provider = createProvider(createSubImage(512, 512), "immersive-ar");
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            scene.autoClear = false;

            const clearSpy = vi.spyOn(engine, "clear");
            rtt!.onClearObservable.notifyObservers(engine);

            expect(clearSpy).toHaveBeenCalledWith(new Color4(0, 0, 0, 0), true, true, true);
        });

        it("the per-eye clear observer clears color only once per engine frame", () => {
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            const clearSpy = vi.spyOn(engine, "clear");
            // First notification in the frame: color is cleared.
            rtt!.onClearObservable.notifyObservers(engine);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);
            // Second notification in the same engine frame: color clear is skipped, depth+stencil still cleared.
            rtt!.onClearObservable.notifyObservers(engine);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, false, true, true);
            // Next engine frame: color is cleared again.
            engine.endFrame();
            rtt!.onClearObservable.notifyObservers(engine);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);
        });

        it.each([true, false])("respects the second scene's depth/stencil clear policy (%s) on the same eye", (clearDepthStencil) => {
            // Regression: UtilityLayerRenderer renders a second Scene through the same XR rig cameras within one
            // XR frame. Every Scene.render calls Scene._checkCameraRenderTarget, which resets
            // RenderTargetTexture._cleared for those cameras' targets, so a _cleared-based guard is defeated and
            // the eye is re-cleared AFTER it was drawn - wiping the geometry while the clear color keeps
            // presenting. This drives the real Scene code path rather than simulating the reset.
            const provider = createProvider(createSubImage(512, 512));
            const rtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView)!;

            // Wire the target up the way webXRCamera does: the eye is a rig camera of the XR camera.
            const xrCamera = new FreeCamera("xr", Vector3.Zero(), scene);
            const eyeCamera = new FreeCamera("eye", Vector3.Zero(), scene);
            eyeCamera.isRigCamera = true;
            eyeCamera.outputRenderTarget = rtt;
            xrCamera.rigCameras.push(eyeCamera);

            const clearSpy = vi.spyOn(engine, "clear");

            // The owning scene's pass over this eye: color is cleared, then the geometry is drawn.
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(eyeCamera);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);

            // UtilityLayerRenderer's second scene, same engine frame, same rig cameras.
            const utilityScene = new Scene(engine);
            utilityScene.autoClear = false;
            utilityScene.autoClearDepthAndStencil = clearDepthStencil;
            (utilityScene as any)._checkCameraRenderTarget(xrCamera);
            expect(rtt._cleared).toBe(false); // the _cleared guard really is defeated by the second render

            (utilityScene as any)._clearFrameBuffer(eyeCamera);
            // Color must NOT be cleared again: that is what wiped the frame on device.
            if (clearDepthStencil) {
                expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, false, true, true);
            } else {
                expect(clearSpy).toHaveBeenCalledTimes(1);
            }

            utilityScene.dispose();
        });

        it("disposes the previous per-eye render target on a size change without leaking registry entries", () => {
            const binding: any = { getViewSubImage: vi.fn() };
            binding.getViewSubImage.mockReturnValueOnce(createSubImage(512, 512)).mockReturnValueOnce(createSubImage(256, 256));
            const layer: any = { textureWidth: 512, textureHeight: 512 };
            const wrapper = new WebXRWebGPUProjectionLayerWrapper(layer, false, binding, "depth24plus-stencil8");
            const provider = wrapper.createRenderTargetTextureProvider({ scene } as unknown as WebXRSessionManager);

            const first = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);
            const disposeSpy = vi.spyOn(first!, "dispose");
            const second = provider.getRenderTargetTextureForView({ eye: "left" } as XRView);

            // The stale target is disposed on rebuild...
            expect(disposeSpy).toHaveBeenCalledTimes(1);
            expect(second).not.toBe(first);
            // ...and the owned registry holds exactly the current target (no duplicate / leaked entries).
            const registry = (provider as any)._renderTargetTextures as unknown[];
            expect(registry.length).toBe(1);
            expect(registry[0]).toBe(second);
        });

        it("skips the right-eye clear when both eyes share color and depth at layer 0 and clears again next frame", () => {
            const sharedColor = { width: 1024, height: 512 };
            const sharedDepth = { width: 1024, height: 512 };
            const provider = createProvider((eye: XREye) => ({
                colorTexture: sharedColor,
                depthStencilTexture: sharedDepth,
                viewport: eye === "right" ? { x: 512, y: 0, width: 512, height: 512 } : { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: 0 }),
            }));
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");

            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);
            expect(clearSpy).toHaveBeenCalledTimes(1);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);

            // Next frame: shared attachment clears once again on the left eye and skips the right eye.
            engine.endFrame();
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);
            expect(clearSpy).toHaveBeenCalledTimes(2);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);
        });

        it("loads shared color and still clears independent right-eye depth at layer 0", () => {
            const sharedColor = { width: 1024, height: 512 };
            const leftDepth = { width: 1024, height: 512 };
            const rightDepth = { width: 1024, height: 512 };
            const provider = createProvider((eye: XREye) => ({
                colorTexture: sharedColor,
                depthStencilTexture: eye === "right" ? rightDepth : leftDepth,
                viewport: eye === "right" ? { x: 512, y: 0, width: 512, height: 512 } : { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: 0 }),
            }));
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);

            expect(clearSpy).toHaveBeenCalledTimes(2);
            expect(clearSpy).toHaveBeenNthCalledWith(1, scene.clearColor, true, true, true);
            expect(clearSpy).toHaveBeenNthCalledWith(2, scene.clearColor, false, true, true);
        });

        it("clears both eyes independently when they share a GPUTexture on distinct array layers", () => {
            const arrayColor = { width: 512, height: 512, depthOrArrayLayers: 2 };
            const arrayDepth = { width: 512, height: 512, depthOrArrayLayers: 2 };
            const provider = createProvider((eye: XREye) => ({
                colorTexture: arrayColor,
                depthStencilTexture: arrayDepth,
                viewport: { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: eye === "right" ? 1 : 0 }),
            }));
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);

            expect(clearSpy).toHaveBeenCalledTimes(2);
            expect(clearSpy).toHaveBeenNthCalledWith(1, scene.clearColor, true, true, true);
            expect(clearSpy).toHaveBeenNthCalledWith(2, scene.clearColor, true, true, true);
        });

        it.each([true, false])("respects a second scene's depth/stencil policy (%s) on shared side-by-side attachments", (clearDepthStencil) => {
            const sharedColor = { width: 1024, height: 512 };
            const sharedDepth = { width: 1024, height: 512 };
            const provider = createProvider((eye: XREye) => ({
                colorTexture: sharedColor,
                depthStencilTexture: sharedDepth,
                viewport: eye === "right" ? { x: 512, y: 0, width: 512, height: 512 } : { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: 0 }),
            }));
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);
            expect(clearSpy).toHaveBeenCalledTimes(1);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);

            const utilityScene = new Scene(engine);
            utilityScene.autoClear = false;
            utilityScene.autoClearDepthAndStencil = clearDepthStencil;
            (utilityScene as any)._checkCameraRenderTarget(xrCamera);
            (utilityScene as any)._clearFrameBuffer(leftEye);
            (utilityScene as any)._clearFrameBuffer(rightEye);

            const expectedCalls = clearDepthStencil
                ? [
                      [scene.clearColor, true, true, true],
                      [scene.clearColor, false, true, true],
                  ]
                : [[scene.clearColor, true, true, true]];
            expect(clearSpy.mock.calls).toEqual(expectedCalls);

            utilityScene.dispose();
        });

        it("clears immersive AR transparent color only once on a shared side-by-side color texture", () => {
            const sharedColor = { width: 1024, height: 512 };
            const sharedDepth = { width: 1024, height: 512 };
            const provider = createProvider(
                (eye: XREye) => ({
                    colorTexture: sharedColor,
                    depthStencilTexture: sharedDepth,
                    viewport: eye === "right" ? { x: 512, y: 0, width: 512, height: 512 } : { x: 0, y: 0, width: 512, height: 512 },
                    getViewDescriptor: () => ({ baseArrayLayer: 0 }),
                }),
                "immersive-ar"
            );
            scene.autoClear = false;
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);

            expect(clearSpy).toHaveBeenCalledTimes(1);
            expect(clearSpy).toHaveBeenLastCalledWith(new Color4(0, 0, 0, 0), true, true, true);
        });

        it("loads immersive AR transparent color while clearing independent right-eye depth on a shared color texture", () => {
            const sharedColor = { width: 1024, height: 512 };
            const leftDepth = { width: 1024, height: 512 };
            const rightDepth = { width: 1024, height: 512 };
            const provider = createProvider(
                (eye: XREye) => ({
                    colorTexture: sharedColor,
                    depthStencilTexture: eye === "right" ? rightDepth : leftDepth,
                    viewport: eye === "right" ? { x: 512, y: 0, width: 512, height: 512 } : { x: 0, y: 0, width: 512, height: 512 },
                    getViewDescriptor: () => ({ baseArrayLayer: 0 }),
                }),
                "immersive-ar"
            );
            scene.autoClear = false;
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);

            expect(clearSpy).toHaveBeenCalledTimes(2);
            expect(clearSpy).toHaveBeenNthCalledWith(1, new Color4(0, 0, 0, 0), true, true, true);
            expect(clearSpy).toHaveBeenNthCalledWith(2, new Color4(0, 0, 0, 0), false, true, true);
        });

        it("does not let skipInitialClear on the left eye suppress the right eye's clear on a shared attachment", () => {
            const sharedColor = { width: 1024, height: 512 };
            const sharedDepth = { width: 1024, height: 512 };
            const provider = createProvider((eye: XREye) => ({
                colorTexture: sharedColor,
                depthStencilTexture: sharedDepth,
                viewport: eye === "right" ? { x: 512, y: 0, width: 512, height: 512 } : { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: 0 }),
            }));
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            leftRtt.skipInitialClear = true;
            rightRtt.skipInitialClear = false;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            expect(clearSpy).not.toHaveBeenCalled();

            (scene as any)._clearFrameBuffer(rightEye);
            expect(clearSpy).toHaveBeenCalledTimes(1);
            expect(clearSpy).toHaveBeenLastCalledWith(scene.clearColor, true, true, true);
        });

        it("handles null underlying resources and missing depth safely without cross-eye collisions, and clears tracking on dispose", () => {
            const provider = createProvider(() => ({
                colorTexture: { width: 512, height: 512 },
                depthStencilTexture: null,
                viewport: { x: 0, y: 0, width: 512, height: 512 },
                getViewDescriptor: () => ({ baseArrayLayer: 0 }),
            }));
            const leftRtt = provider.getRenderTargetTextureForView({ eye: "left" } as XRView) as WebXRLayerRenderTargetTexture;
            const rightRtt = provider.getRenderTargetTextureForView({ eye: "right" } as XRView) as WebXRLayerRenderTargetTexture;
            (leftRtt._texture!._hardwareTexture as any).underlyingResource = null;
            (rightRtt._texture!._hardwareTexture as any).underlyingResource = null;
            const { xrCamera, leftEye, rightEye } = createStereoCameras(leftRtt, rightRtt);

            const clearSpy = vi.spyOn(engine, "clear");
            (scene as any)._checkCameraRenderTarget(xrCamera);
            (scene as any)._clearFrameBuffer(leftEye);
            (scene as any)._clearFrameBuffer(rightEye);

            expect(clearSpy).toHaveBeenCalledTimes(2);
            expect(clearSpy).toHaveBeenNthCalledWith(1, scene.clearColor, true, true, true);
            expect(clearSpy).toHaveBeenNthCalledWith(2, scene.clearColor, true, true, true);

            provider.dispose();
            expect((provider as any)._clearedColorAttachments).toHaveLength(0);
            expect((provider as any)._clearedDepthAttachments).toHaveLength(0);
        });
    });
});
