import { type Nullable } from "../types";
import { type IColor4Like } from "../Maths/math.like";
import { type InternalTexture } from "../Materials/Textures/internalTexture";
import { type WebGLRenderTargetWrapper } from "./WebGL/webGLRenderTargetWrapper";

declare module "./thinEngine.pure" {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    export interface ThinEngine {
        /** @internal Whether the rasterizer is disabled (setRasterizerState): draws and clears then write nothing */
        _rasterizerDiscard: boolean;
        /**
         * @internal
         * The texture bound to each target of each unit (index: unit * 4 + target: TEXTURE_2D, TEXTURE_CUBE_MAP, TEXTURE_2D_ARRAY,
         * TEXTURE_3D). WebGL keeps a binding per unit and target (OpenGL ES 3.0, 3.8.1): binding a texture to one target of a unit
         * leaves the textures of its other targets bound, while _boundTexturesCache keeps the last one bound to the unit. Allocated
         * once, at the first bind, and written only when a texture is bound.
         */
        _boundTexturesByTarget: Nullable<InternalTexture>[];
        /** @internal The framebuffer of the target of the recorded clear (see lazyClear) */
        _lazyClearFramebuffer: Nullable<WebGLFramebuffer>;
        /** @internal The write masks a clear issued when the recorded one was recorded would use */
        _lazyClearDepthMask: boolean;
        /** @internal */
        _lazyClearColorWrite: boolean;
        /** @internal */
        _lazyClearStencilMask: number;

        /**
         * @internal
         * Clears the bound framebuffer at once: the clear of ThinEngine, which the lazy clear records instead when it can
         * @param color defines the color to use
         * @param backBuffer defines if the back buffer must be cleared
         * @param depth defines if the depth buffer must be cleared
         * @param stencil defines if the stencil buffer must be cleared
         * @param stencilClearValue defines the value to use to clear the stencil buffer
         */
        _clearNow(color: Nullable<IColor4Like>, backBuffer: boolean, depth: boolean, stencil: boolean, stencilClearValue: number): void;

        /**
         * @internal
         * Issues the recorded clear before a draw that writes its target, or that samples one of its attachments: a texture can stay
         * bound to the unit of a sampler from an earlier draw, without the engine binding it again
         */
        _lazyClearBeforeDraw(): void;

        /**
         * @internal
         * Updates whether the framebuffer of the recorded clear is the bound one: for what binds a framebuffer without
         * _bindUnboundFramebuffer. To be called while a clear is recorded (_lazyClearPending).
         */
        _updateLazyClearArmed(): void;

        /**
         * @internal
         * Issues the recorded clear before the blit that resolves a multisampled render target, if the clear writes a buffer the blit
         * reads or writes: the blit copies only the buffers its mask names (OpenGL ES 3.0, 4.3.3), from the multisampled framebuffer of
         * the render target into its textures. To be called while a clear is recorded for a render target (_lazyClearTarget).
         * @param rtWrapper the render target resolved
         * @param bufferBits the buffers the blit copies
         */
        _flushLazyClearOfResolve(rtWrapper: WebGLRenderTargetWrapper, bufferBits: number): void;
    }
}
