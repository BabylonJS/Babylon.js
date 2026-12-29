/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines";
import { WebGLHardwareTexture } from "core/Engines/WebGL/webGLHardwareTexture";
import { WebGLRenderTargetWrapper } from "core/Engines/WebGL/webGLRenderTargetWrapper";
import { WebXRLayerRenderTargetTextureProvider as BaseProvider } from "core/XR/webXRRenderTargetTextureProvider";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type Viewport } from "core/Maths/math.viewport";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";
import { type WebXRLayerWrapper } from "core/XR/webXRLayerWrapper";
import { WebXRLayerRenderTargetTextureProvider } from "core/XR/webXRRenderTargetTextureProvider";
import { WebXRWebGLLayerRenderTargetTextureProvider, type WebXRWebGLLayerWrapper } from "core/XR/webXRWebGLLayer";
import { WebXRWebGLRenderTargetTextureProvider } from "core/XR/webXRWebGLRenderTargetTextureProvider";
import { WebXRProjectionLayerWrapper } from "core/XR/features/Layers/WebXRProjectionLayer";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Minimal concrete provider that exposes the protected API-agnostic hook for testing.
class TestRenderTargetTextureProvider extends WebXRLayerRenderTargetTextureProvider {
    public trySetViewportForView(_viewport: Viewport, _view: XRView): boolean {
        return false;
    }
    public getRenderTargetTextureForEye(_eye: XREye): Nullable<RenderTargetTexture> {
        return null;
    }
    public getRenderTargetTextureForView(_view: XRView): Nullable<RenderTargetTexture> {
        return null;
    }
    public createInternal(multiview: boolean): RenderTargetTexture {
        return this._createRenderTargetTextureInternal(1, 1, null, null, multiview);
    }
}

describe("WebXRLayerRenderTargetTextureProvider", () => {
    let engine: NullEngine;
    let scene: Scene;
    let provider: TestRenderTargetTextureProvider;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        provider = new TestRenderTargetTextureProvider(scene, {} as WebXRLayerWrapper);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe("_createRenderTargetTextureInternal", () => {
        it("throws for multiview render targets", () => {
            // The multiview array path is not wired on the API-agnostic hook; it is owned by the WebGL provider.
            expect(() => provider.createInternal(true)).toThrow(/Multiview render targets are not yet supported/);
        });

        it("does not attach a clear observer (the per-eye clear is WebGPU-only)", () => {
            // The right-eye clear observer is attached only by the WebGPU provider. Render targets built via
            // the shared API-agnostic hook (used by the WebGL path) must not get it, so WebGL2 stays unchanged.
            const rtt = provider.createInternal(false);
            expect(rtt.onClearObservable.hasObservers()).toBe(false);
        });
    });
});

/**
 * A WebGL provider whose render target shell carries the GPU objects a real WebGL engine allocates for it
 * (NullEngine allocates none): a framebuffer and, for multiview, a color and a depth/stencil texture array.
 */
class TestWebGLRenderTargetTextureProvider extends WebXRWebGLRenderTargetTextureProvider {
    public readonly shellFramebuffer = { name: "shell framebuffer" } as WebGLFramebuffer;
    public readonly shellColorTexture = { name: "shell color texture" } as WebGLTexture;
    public readonly shellColorTextureArray = { name: "shell color array" } as WebGLTexture;
    public readonly shellDepthStencilTextureArray = { name: "shell depth/stencil array" } as WebGLTexture;

    public trySetViewportForView(_viewport: Viewport, _view: XRView): boolean {
        return false;
    }
    public getRenderTargetTextureForEye(_eye: XREye): Nullable<RenderTargetTexture> {
        return null;
    }
    public getRenderTargetTextureForView(_view: XRView): Nullable<RenderTargetTexture> {
        return null;
    }
    protected override _createRenderTargetTextureShell(width: number, height: number, multiview: boolean): RenderTargetTexture {
        // NullEngine cannot create a multiview render target, so a plain shell stands in for it.
        const shell = super._createRenderTargetTextureShell(width, height, false);
        const wrapper = shell.renderTarget as any;
        wrapper._framebuffer = this.shellFramebuffer;
        (shell.getInternalTexture()!._hardwareTexture as WebGLHardwareTexture).set(this.shellColorTexture);
        if (multiview) {
            wrapper._colorTextureArray = this.shellColorTextureArray;
            wrapper._depthStencilTextureArray = this.shellDepthStencilTextureArray;
        }
        return shell;
    }
    public create(framebuffer: Nullable<WebGLFramebuffer>, colorTexture?: WebGLTexture, depthStencilTexture?: WebGLTexture, multiview?: boolean): RenderTargetTexture {
        return this._createRenderTargetTexture(4, 4, framebuffer, colorTexture, depthStencilTexture, multiview);
    }
}

describe("WebXRWebGLRenderTargetTextureProvider", () => {
    let engine: NullEngine;
    let scene: Scene;
    let gl: { deleteFramebuffer: ReturnType<typeof vi.fn>; deleteTexture: ReturnType<typeof vi.fn>; framebufferTexture2D: ReturnType<typeof vi.fn> };
    // Compared by identity: toHaveBeenCalledWith compares deeply, and every texture NullEngine creates is an empty object.
    const deletedTextures = () => gl.deleteTexture.mock.calls.map((call) => call[0]);

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        gl = { deleteFramebuffer: vi.fn(), deleteTexture: vi.fn(), framebufferTexture2D: vi.fn() };
        Object.assign(gl, { bindFramebuffer: vi.fn() });
        (engine as any)._gl = gl;
        // NullEngine releases nothing: release the hardware textures as a WebGL engine does, so disposal reaches the
        // ownership checks of WebGLHardwareTexture.
        vi.spyOn(engine, "_releaseTexture").mockImplementation((texture) => (texture._hardwareTexture as Nullable<WebGLHardwareTexture>)?.release());
        vi.spyOn(engine, "_createHardwareRenderTargetWrapper").mockImplementation(
            (multi, cube, size) => new WebGLRenderTargetWrapper(multi, cube, size, engine, gl as unknown as WebGLRenderingContext)
        );
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    describe("GPU objects the render target shell allocated", () => {
        let provider: TestWebGLRenderTargetTextureProvider;
        const xrFramebuffer = { name: "XR framebuffer" } as WebGLFramebuffer;
        const xrColorTexture = { name: "XR color array" } as WebGLTexture;
        const xrDepthStencilTexture = { name: "XR depth/stencil array" } as WebGLTexture;

        beforeEach(() => {
            provider = new TestWebGLRenderTargetTextureProvider(scene, {} as WebXRLayerWrapper);
        });

        it("deletes the shell's framebuffer when the XR layer's framebuffer replaces it", () => {
            const wrapper = provider.create(xrFramebuffer).renderTarget as any;

            expect(wrapper._framebuffer).toBe(xrFramebuffer);
            expect(gl.deleteFramebuffer.mock.calls).toEqual([[provider.shellFramebuffer]]);
        });

        it("deletes the shell's framebuffer when the XR layer renders into the default framebuffer", () => {
            const wrapper = provider.create(null).renderTarget as any;

            expect(wrapper._framebuffer).toBeNull();
            expect(gl.deleteFramebuffer.mock.calls).toEqual([[provider.shellFramebuffer]]);
        });

        it("deletes the shell's multiview texture arrays when the XR layer's replace them, and keeps its framebuffer", () => {
            const wrapper = provider.create(null, xrColorTexture, xrDepthStencilTexture, true).renderTarget as any;

            expect(wrapper._framebuffer).toBe(provider.shellFramebuffer);
            expect(wrapper._colorTextureArray).toBe(xrColorTexture);
            expect(wrapper._depthStencilTextureArray).toBe(xrDepthStencilTexture);
            expect(gl.deleteFramebuffer).not.toHaveBeenCalled();
            expect(gl.deleteTexture.mock.calls).toEqual([[provider.shellColorTextureArray], [provider.shellDepthStencilTextureArray]]);
            provider.dispose();
            expect(gl.deleteFramebuffer.mock.calls).toEqual([[provider.shellFramebuffer]]);
            // Disposal releases the shell's own color texture as well, and nothing the XR layer provided.
            expect(deletedTextures()).toEqual([provider.shellColorTextureArray, provider.shellDepthStencilTextureArray, provider.shellColorTexture]);
        });

        it("keeps the shell's depth/stencil array when the XR layer provides none", () => {
            const wrapper = provider.create(null, xrColorTexture, undefined, true).renderTarget as any;

            expect(wrapper._depthStencilTextureArray).toBe(provider.shellDepthStencilTextureArray);
            expect(gl.deleteTexture.mock.calls).toEqual([[provider.shellColorTextureArray]]);
            provider.dispose();
            expect(deletedTextures()).toEqual([provider.shellColorTextureArray, provider.shellDepthStencilTextureArray, provider.shellColorTexture]);
        });

        it("preserves borrowed texture arrays across framebuffer-only disposal and releases their references on full disposal", () => {
            const wrapper = provider.create(null, xrColorTexture, xrDepthStencilTexture, true).renderTarget as WebGLRenderTargetWrapper;
            wrapper.dispose(true);
            expect(wrapper._colorTextureArray).toBe(xrColorTexture);
            expect(wrapper._depthStencilTextureArray).toBe(xrDepthStencilTexture);
            wrapper.dispose(false);
            expect(wrapper._externalAttachments).toBeUndefined();
            expect(deletedTextures()).not.toContain(xrColorTexture);
            expect(deletedTextures()).not.toContain(xrDepthStencilTexture);
        });

        it("releases the textures it owns and leaves the borrowed color and depth/stencil textures to the XR layer", () => {
            const ownedTexture = { name: "owned texture" } as WebGLTexture;
            const xrColor = { name: "XR color" } as WebGLTexture;
            const xrDepthStencil = { name: "XR depth/stencil" } as WebGLTexture;
            const owned = new WebGLHardwareTexture(ownedTexture, gl as unknown as WebGLRenderingContext);
            owned.release();
            expect(deletedTextures()).toContain(ownedTexture);

            const renderTargetTexture = provider.create(null, xrColor, xrDepthStencil);
            const color = renderTargetTexture.getInternalTexture()!._hardwareTexture!;
            const depthStencil = renderTargetTexture.renderTarget!._depthStencilTexture!._hardwareTexture!;
            expect(color.underlyingResource).toBe(xrColor);
            expect(depthStencil.underlyingResource).toBe(xrDepthStencil);
            provider.dispose();

            // Both hardware textures were released, without deleting the textures of the XR layer.
            expect(color.underlyingResource).toBeNull();
            expect(depthStencil.underlyingResource).toBeNull();
            expect(deletedTextures()).not.toContain(xrColor);
            expect(deletedTextures()).not.toContain(xrDepthStencil);
        });
    });

    describe("composition layer targets reused across frames", () => {
        const left = { eye: "left" } as XRView;
        const createProvider = (subImage: object, multiview = false) => {
            const wrapper = new WebXRProjectionLayerWrapper({} as XRProjectionLayer, multiview, { getViewSubImage: () => subImage } as unknown as XRWebGLBinding);
            return wrapper.createRenderTargetTextureProvider({ scene, currentFrame: {} } as unknown as WebXRSessionManager);
        };

        it("repoints a reused target at the color and depth/stencil textures of the current frame", () => {
            const handles = [1, 2].map((frame) => ({ color: { name: `color ${frame}` } as WebGLTexture, depthStencil: { name: `depth/stencil ${frame}` } as WebGLTexture }));
            const subImage = { colorTextureWidth: 4, colorTextureHeight: 4, colorTexture: handles[0].color, depthStencilTexture: handles[0].depthStencil };
            const provider = createProvider(subImage);
            const target = provider.getRenderTargetTextureForView(left)!;
            const color = target.getInternalTexture()!;
            const depthStencil = target.renderTarget!._depthStencilTexture!;

            // Same size, other textures: the runtime hands out the next image of its swapchain.
            subImage.colorTexture = handles[1].color;
            subImage.depthStencilTexture = handles[1].depthStencil;
            gl.framebufferTexture2D.mockClear();
            expect(provider.getRenderTargetTextureForView(left)).toBe(target);

            expect(target.getInternalTexture()).toBe(color);
            expect(color._hardwareTexture!.underlyingResource).toBe(handles[1].color);
            expect(target.renderTarget!._depthStencilTexture).toBe(depthStencil);
            expect(depthStencil._hardwareTexture!.underlyingResource).toBe(handles[1].depthStencil);
            // The color texture is attached to the framebuffer when it is set; the depth/stencil texture at every bind.
            expect(gl.framebufferTexture2D.mock.calls.map((call) => call[3])).toEqual([handles[1].color]);

            provider.dispose();
            for (const { color, depthStencil } of handles) {
                expect(deletedTextures()).not.toContain(color);
                expect(deletedTextures()).not.toContain(depthStencil);
            }
        });

        it("repoints a reused multiview target at the texture arrays of the current frame", () => {
            const shellDepthStencilArray = { name: "shell depth/stencil array" } as WebGLTexture;
            // NullEngine cannot create a multiview render target, so a plain shell stands in for it.
            vi.spyOn(BaseProvider.prototype as any, "_createRenderTargetTextureShell").mockImplementation(function (this: any, width: number, height: number) {
                const shell = new RenderTargetTexture("XR renderTargetTexture", { width, height }, scene);
                (shell.renderTarget as any)._depthStencilTextureArray = shellDepthStencilArray;
                return shell;
            });
            const handles = [1, 2].map((frame) => ({
                color: { name: `color array ${frame}` } as WebGLTexture,
                depthStencil: { name: `depth/stencil array ${frame}` } as WebGLTexture,
            }));
            const subImage = { colorTextureWidth: 4, colorTextureHeight: 4, colorTexture: handles[0].color, depthStencilTexture: handles[0].depthStencil };
            const provider = createProvider(subImage, true);
            const target = provider.getRenderTargetTextureForView(left)!;
            const wrapper = target.renderTarget as WebGLRenderTargetWrapper;

            subImage.colorTexture = handles[1].color;
            subImage.depthStencilTexture = handles[1].depthStencil;
            expect(provider.getRenderTargetTextureForView(left)).toBe(target);

            expect(wrapper._colorTextureArray).toBe(handles[1].color);
            expect(wrapper._depthStencilTextureArray).toBe(handles[1].depthStencil);
            provider.dispose();
            expect(deletedTextures()).toContain(shellDepthStencilArray);
            for (const { color, depthStencil } of handles) {
                expect(deletedTextures()).not.toContain(color);
                expect(deletedTextures()).not.toContain(depthStencil);
            }
        });

        it("keeps a depth/stencil texture the application installed, and never deletes the XR layer's", () => {
            const handles = [1, 2].map((frame) => ({ color: { name: `color ${frame}` } as WebGLTexture, depthStencil: { name: `depth/stencil ${frame}` } as WebGLTexture }));
            const subImage = { colorTextureWidth: 4, colorTextureHeight: 4, colorTexture: handles[0].color, depthStencilTexture: handles[0].depthStencil };
            const provider = createProvider(subImage);
            const target = provider.getRenderTargetTextureForView(left)!;
            const ownedTexture = { name: "application depth/stencil" } as WebGLTexture;
            vi.spyOn(engine, "createDepthStencilTexture").mockImplementation(() => {
                const texture = new InternalTexture(engine, InternalTextureSource.DepthStencil);
                texture._hardwareTexture = new WebGLHardwareTexture(ownedTexture, gl as unknown as WebGLRenderingContext);
                return texture;
            });
            const owned = target.renderTarget!.createDepthStencilTexture();

            subImage.colorTexture = handles[1].color;
            subImage.depthStencilTexture = handles[1].depthStencil;
            expect(provider.getRenderTargetTextureForView(left)).toBe(target);
            expect(target.renderTarget!._depthStencilTexture).toBe(owned);
            expect(owned._hardwareTexture!.underlyingResource).toBe(ownedTexture);

            provider.dispose();
            expect(deletedTextures().filter((texture) => texture === ownedTexture)).toHaveLength(1);
            for (const { color, depthStencil } of handles) {
                expect(deletedTextures()).not.toContain(color);
                expect(deletedTextures()).not.toContain(depthStencil);
            }
        });

        it("replaces a target the application disposed", () => {
            const subImage = { colorTextureWidth: 4, colorTextureHeight: 4, colorTexture: { name: "color" }, depthStencilTexture: { name: "depth/stencil" } };
            const provider = createProvider(subImage);
            const disposed = provider.getRenderTargetTextureForView(left)!;
            disposed.dispose();

            const target = provider.getRenderTargetTextureForView(left)!;
            expect(target).not.toBe(disposed);
            expect(target.renderTarget).not.toBeNull();
            expect(target.getInternalTexture()!._hardwareTexture!.underlyingResource).toBe(subImage.colorTexture);
            expect(target.renderTarget!._depthStencilTexture!._hardwareTexture!.underlyingResource).toBe(subImage.depthStencilTexture);
            expect(provider.getRenderTargetTextureForView(left)).toBe(target);
            provider.dispose();
            expect(deletedTextures()).not.toContain(subImage.colorTexture);
            expect(deletedTextures()).not.toContain(subImage.depthStencilTexture);
        });

        it("rebuilds the target when the depth/stencil texture appears or goes away", () => {
            const subImage: { colorTextureWidth: number; colorTextureHeight: number; colorTexture: object; depthStencilTexture?: object } = {
                colorTextureWidth: 4,
                colorTextureHeight: 4,
                colorTexture: { name: "color" },
            };
            const provider = createProvider(subImage);
            const withoutDepth = provider.getRenderTargetTextureForView(left)!;
            subImage.depthStencilTexture = { name: "depth/stencil" };
            const withDepth = provider.getRenderTargetTextureForView(left)!;
            expect(withDepth).not.toBe(withoutDepth);
            expect(withDepth.renderTarget!._depthStencilTexture!._hardwareTexture!.underlyingResource).toBe(subImage.depthStencilTexture);
            expect(scene.textures).not.toContain(withoutDepth);
            delete subImage.depthStencilTexture;
            const again = provider.getRenderTargetTextureForView(left)!;
            expect(again).not.toBe(withDepth);
            expect(again.renderTarget!._depthStencilTexture).toBeNull();
            provider.dispose();
        });
    });

    describe("WebXRWebGLLayerRenderTargetTextureProvider.dispose", () => {
        it("replaces only the resized eye and reuses targets with colorTextureWidth/Height", () => {
            const subImage = { colorTextureWidth: 4, colorTextureHeight: 4, colorTexture: { name: "XR color" } };
            const wrapper = new WebXRProjectionLayerWrapper({} as XRProjectionLayer, false, { getViewSubImage: () => subImage } as unknown as XRWebGLBinding);
            const provider = wrapper.createRenderTargetTextureProvider({ scene, currentFrame: {} } as unknown as WebXRSessionManager);
            const left = { eye: "left" } as XRView;
            const right = { eye: "right" } as XRView;
            const first = provider.getRenderTargetTextureForView(left);
            const other = provider.getRenderTargetTextureForView(right);
            expect(provider.getRenderTargetTextureForView(left)).toBe(first);
            subImage.colorTextureWidth = 8;
            const replacement = provider.getRenderTargetTextureForView(left);
            expect(replacement).not.toBe(first);
            expect(scene.textures).not.toContain(first);
            expect(scene.textures).toContain(other);
            provider.dispose();
            expect(scene.textures).not.toContain(replacement);
            expect(scene.textures).not.toContain(other);
            expect(deletedTextures()).not.toContain(subImage.colorTexture);
        });

        it("does not allocate a target while the layer has no drawing buffer", () => {
            const layer = { framebufferWidth: 0, framebufferHeight: 0, framebuffer: null, getViewport: () => ({ x: 0, y: 0, width: 4, height: 4 }) } as unknown as XRWebGLLayer;
            const provider = new WebXRWebGLLayerRenderTargetTextureProvider(scene, { layer } as WebXRWebGLLayerWrapper);
            const texturesBefore = scene.textures.length;
            expect(provider.getRenderTargetTextureForEye("left")).toBeNull();
            expect(provider.trySetViewportForView({} as Viewport, {} as XRView)).toBe(false);
            expect(scene.textures).toHaveLength(texturesBefore);

            Object.assign(layer, { framebufferWidth: 4, framebufferHeight: 4 });
            const target = provider.getRenderTargetTextureForEye("left");
            expect(target).not.toBeNull();
            expect(provider.getRenderTargetTextureForEye("right")).toBe(target);
            provider.dispose();
        });

        it.each([null, { name: "XR framebuffer" }])("rebinds the layer after a same-size target rebuild with framebuffer %j", (framebuffer) => {
            const layer = { framebufferWidth: 4, framebufferHeight: 4, framebuffer } as unknown as XRWebGLLayer;
            const provider = new WebXRWebGLLayerRenderTargetTextureProvider(scene, { layer } as WebXRWebGLLayerWrapper);
            const first = provider.getRenderTargetTextureForEye("left")!;
            expect(provider.getRenderTargetTextureForEye("right")).toBe(first);

            // Context restoration rebuilds the wrapper with its own framebuffer. The layer need not change.
            (first.renderTarget as WebGLRenderTargetWrapper)._framebuffer = {} as WebGLFramebuffer;
            const restored = provider.getRenderTargetTextureForEye("left")!;
            expect((restored.renderTarget as WebGLRenderTargetWrapper)._framebuffer).toBe(framebuffer);
            expect(provider.getRenderTargetTextureForEye("right")).toBe(restored);
            expect(scene.textures).not.toContain(first);
            provider.dispose();
            expect(gl.deleteFramebuffer).not.toHaveBeenCalledWith(framebuffer);
        });

        it("removes its render target from the scene without deleting the XRWebGLLayer's framebuffer", () => {
            const xrFramebuffer = { name: "XRWebGLLayer framebuffer" } as WebGLFramebuffer;
            const layer = { framebufferWidth: 4, framebufferHeight: 4, framebuffer: xrFramebuffer } as XRWebGLLayer;
            const provider = new WebXRWebGLLayerRenderTargetTextureProvider(scene, { layer } as WebXRWebGLLayerWrapper);
            const texturesBefore = scene.textures.length;

            const renderTargetTexture = provider.getRenderTargetTextureForEye("left")!;
            const wrapper = renderTargetTexture.renderTarget as any;
            expect(scene.textures).toContain(renderTargetTexture);
            expect(wrapper._framebuffer).toBe(xrFramebuffer);

            // A scene may dispose its RTT before the asynchronous XR end callback runs.
            renderTargetTexture.dispose();
            provider.dispose();
            expect(scene.textures).not.toContain(renderTargetTexture);
            expect(scene.textures.length).toBe(texturesBefore);
            expect(gl.deleteFramebuffer).not.toHaveBeenCalledWith(xrFramebuffer);
        });
    });
});
