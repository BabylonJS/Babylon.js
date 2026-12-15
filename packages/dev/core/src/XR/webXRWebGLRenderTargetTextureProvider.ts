import { type ThinEngine } from "../Engines/thinEngine";
import { WebGLHardwareTexture } from "../Engines/WebGL/webGLHardwareTexture";
import { type WebGLRenderTargetWrapper } from "../Engines/WebGL/webGLRenderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "../Materials/Textures/internalTexture";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { type Nullable } from "../types";
import { WebXRLayerRenderTargetTextureProvider } from "./webXRRenderTargetTextureProvider";
import { type WebXRLayerType, type WebXRSupportedLayerType } from "./webXRLayerWrapper";

/**
 * Provides render target textures for WebGL-backed XR layers. Owns all WebGL-specific
 * framebuffer/texture wiring so the base provider can stay graphics-API-agnostic.
 * @internal
 */
export abstract class WebXRWebGLRenderTargetTextureProvider<LayerTypeT extends WebXRSupportedLayerType = WebXRLayerType> extends WebXRLayerRenderTargetTextureProvider<LayerTypeT> {
    /** The internal textures wrapping the XR layer's textures, per render target. */
    private readonly _borrowedTextures = new WeakMap<RenderTargetTexture, { color?: InternalTexture; depthStencil?: InternalTexture }>();

    private _createInternalTexture(textureSize: { width: number; height: number }, texture: WebGLTexture): InternalTexture {
        const gl = (this._engine as ThinEngine)._gl;
        if (!gl) {
            throw new Error("WebXRWebGLRenderTargetTextureProvider requires a WebGL-capable engine.");
        }
        const internalTexture = new InternalTexture(this._engine, InternalTextureSource.Unknown, true);
        internalTexture.width = textureSize.width;
        internalTexture.height = textureSize.height;
        internalTexture._hardwareTexture = new WebGLHardwareTexture(texture, gl, false);
        internalTexture.isReady = true;
        return internalTexture;
    }

    protected _createRenderTargetTexture(
        width: number,
        height: number,
        framebuffer: Nullable<WebGLFramebuffer>,
        colorTexture?: WebGLTexture,
        depthStencilTexture?: WebGLTexture,
        multiview?: boolean
    ): RenderTargetTexture {
        if (!this._engine) {
            throw new Error("Engine is disposed");
        }

        const textureSize = { width, height };

        const renderTargetTexture = this._createRenderTargetTextureShell(width, height, !!multiview);
        const renderTargetWrapper = renderTargetTexture.renderTarget as WebGLRenderTargetWrapper;
        renderTargetWrapper._externalAttachments = { framebuffer, color: multiview ? colorTexture : undefined, depth: multiview ? depthStencilTexture : undefined };
        // The shell comes with GPU objects of its own: a framebuffer and, for multiview, a color and a depth/stencil
        // texture array. Whichever of them is replaced below by the object the XR layer provides is referenced by
        // nothing else afterwards, so it is deleted here. Otherwise it stays allocated until the context is lost.
        const gl = (this._engine as ThinEngine)._gl as Nullable<WebGL2RenderingContext>;
        // Set the framebuffer, make sure it works in all scenarios - emulator, no layers and layers.
        // This must happen before binding any texture, since setTexture binds it to the framebuffer.
        if (framebuffer || !colorTexture) {
            if (gl && renderTargetWrapper._framebuffer && renderTargetWrapper._framebuffer !== framebuffer) {
                gl.deleteFramebuffer(renderTargetWrapper._framebuffer);
            }
            renderTargetWrapper._framebuffer = framebuffer;
        }

        const borrowedTextures: { color?: InternalTexture; depthStencil?: InternalTexture } = {};
        // Create internal texture
        if (colorTexture) {
            if (multiview) {
                if (gl && renderTargetWrapper._colorTextureArray && renderTargetWrapper._colorTextureArray !== colorTexture) {
                    gl.deleteTexture(renderTargetWrapper._colorTextureArray);
                }
                renderTargetWrapper._colorTextureArray = colorTexture;
            } else {
                const internalTexture = this._createInternalTexture(textureSize, colorTexture);
                renderTargetWrapper.setTexture(internalTexture, 0);
                renderTargetTexture._texture = internalTexture;
                borrowedTextures.color = internalTexture;
            }
        }

        if (depthStencilTexture) {
            if (multiview) {
                if (gl && renderTargetWrapper._depthStencilTextureArray && renderTargetWrapper._depthStencilTextureArray !== depthStencilTexture) {
                    gl.deleteTexture(renderTargetWrapper._depthStencilTextureArray);
                }
                renderTargetWrapper._depthStencilTextureArray = depthStencilTexture;
            } else {
                renderTargetWrapper._depthStencilTexture = borrowedTextures.depthStencil = this._createInternalTexture(textureSize, depthStencilTexture);
            }
        }

        this._borrowedTextures.set(renderTargetTexture, borrowedTextures);
        renderTargetTexture.disableRescaling();

        this._renderTargetTextures.push(renderTargetTexture);

        return renderTargetTexture;
    }

    /**
     * Repoints the borrowed color and depth/stencil textures of a render target created by {@link _createRenderTargetTexture}
     * at the textures the XR layer provides this frame, keeping the render target. A runtime can hand out another image of
     * its swapchain on every frame, at the same size. The new textures must have the size of the previous ones, and must
     * replace textures the render target already borrows: a change of size, or a depth/stencil texture that appears or goes
     * away, needs a new render target. An attachment the application replaced (for example with
     * `renderTarget.createDepthStencilTexture()`) is the application's, and is kept.
     * @param renderTargetTexture the render target to update
     * @param colorTexture the color texture (or texture array, for multiview) of this frame
     * @param depthStencilTexture the depth/stencil texture (or texture array, for multiview) of this frame, if any
     * @param multiview whether the render target is a multiview render target
     */
    protected _updateRenderTargetTexture(renderTargetTexture: RenderTargetTexture, colorTexture?: WebGLTexture, depthStencilTexture?: WebGLTexture, multiview?: boolean): void {
        const renderTargetWrapper = renderTargetTexture.renderTarget as WebGLRenderTargetWrapper;
        if (multiview) {
            // The texture arrays are attached to the framebuffer at every bind, and the wrapper must not delete them.
            const externalAttachments = renderTargetWrapper._externalAttachments;
            if (colorTexture && externalAttachments?.color && renderTargetWrapper._colorTextureArray === externalAttachments.color) {
                renderTargetWrapper._colorTextureArray = externalAttachments.color = colorTexture;
            }
            if (depthStencilTexture && externalAttachments?.depth && renderTargetWrapper._depthStencilTextureArray === externalAttachments.depth) {
                renderTargetWrapper._depthStencilTextureArray = externalAttachments.depth = depthStencilTexture;
            }
            return;
        }

        const borrowedTextures = this._borrowedTextures.get(renderTargetTexture);
        const color = renderTargetTexture._texture;
        const colorHardwareTexture = color?._hardwareTexture as Nullable<WebGLHardwareTexture> | undefined;
        if (color && color === borrowedTextures?.color && colorTexture && colorHardwareTexture && colorHardwareTexture.underlyingResource !== colorTexture) {
            colorHardwareTexture.set(colorTexture);
            // The color texture is attached to the framebuffer when it is set, not at every bind.
            renderTargetWrapper.setTexture(color, 0, false);
        }

        // The depth/stencil texture is attached to the framebuffer at every bind.
        const depthStencil = renderTargetWrapper._depthStencilTexture;
        const depthStencilHardwareTexture = depthStencil?._hardwareTexture as Nullable<WebGLHardwareTexture> | undefined;
        if (depthStencilTexture && depthStencil === borrowedTextures?.depthStencil && depthStencilHardwareTexture) {
            depthStencilHardwareTexture.set(depthStencilTexture);
        }
    }
}
