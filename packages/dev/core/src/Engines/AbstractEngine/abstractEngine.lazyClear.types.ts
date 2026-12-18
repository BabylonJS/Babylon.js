import { type Nullable } from "../../types";
import { type IColor4Like } from "../../Maths/math.like";
import { type InternalTexture } from "../../Materials/Textures/internalTexture";
import { type RenderTargetWrapper } from "../renderTargetWrapper";

declare module "../../Engines/abstractEngine.pure" {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    export interface AbstractEngine {
        /** @internal The face, lod and layer of the target of the recorded clear (see _GetSubTarget) */
        _lazyClearSubTarget: number;
        /** @internal The parameters of the recorded clear */
        _lazyClearColor: IColor4Like;
        /** @internal */
        _lazyClearHasColor: boolean;
        /** @internal */
        _lazyClearDepth: boolean;
        /** @internal */
        _lazyClearStencil: boolean;
        /** @internal */
        _lazyClearStencilValue: number;
        /** @internal Whether the depth buffer was reversed when the depth clear was recorded: the clear value depends on it */
        _lazyClearReverseDepth: boolean;
        /** @internal The GPU resources of the color and depth attachments of the target of the recorded clear: other wrappers may wrap them */
        _lazyClearColorResource: Nullable<object>;
        /** @internal */
        _lazyClearDepthResource: Nullable<object>;

        /**
         * @internal
         * Copies the color of the recorded clear
         * @param color the clear color
         */
        _copyLazyClearColor(color: IColor4Like): void;

        /**
         * @internal
         * Whether a clear of the bound target can be issued later with the same result (false: the engine issues every clear at once)
         * @returns true if it can
         */
        _canDeferClear(): boolean;

        /**
         * @internal
         * Whether a clear of the bound target, which a clear is recorded for, would be issued with the state the recorded one was recorded with
         * @returns true if it would
         */
        _canMergeLazyClear(): boolean;

        /**
         * @internal
         * Keeps the state a clear issued now would use and that may change before the recorded clear is issued
         */
        _lazyClearCaptureState(): void;

        /**
         * @internal
         * Does what issuing a clear does to the state of the engine, besides clearing
         * @param depth whether the depth is cleared
         * @param stencil whether the stencil is cleared
         */
        _lazyClearRecorded(depth: boolean, stencil: boolean): void;

        /**
         * @internal
         * Issues the recorded clear: to be called while a clear is recorded (see _flushLazyClear)
         */
        _flushRecordedLazyClear(): void;

        /**
         * @internal
         * Issues the recorded clear
         * @param target the target to clear (null: the default framebuffer)
         * @param bound whether the target is the bound one
         * @param color the clear color (null: the color is not cleared)
         * @param depth whether the depth is cleared
         * @param stencil whether the stencil is cleared
         * @param stencilClearValue the value the stencil is cleared with
         */
        _issueLazyClear(target: Nullable<RenderTargetWrapper>, bound: boolean, color: Nullable<IColor4Like>, depth: boolean, stencil: boolean, stencilClearValue: number): void;

        /**
         * @internal
         * Forgets the recorded clear: its target is gone. To be called while a clear is recorded (_lazyClearPending).
         */
        _cancelLazyClear(): void;

        /**
         * @internal
         * Issues the recorded clear if its target is the given one: for what reads or changes a render target without binding it.
         * To be called while a clear is recorded (_lazyClearPending).
         * @param renderTarget the render target read or changed
         */
        _flushLazyClearOfRenderTarget(renderTarget: RenderTargetWrapper): void;

        /**
         * @internal
         * Issues the recorded clear if the given texture is an attachment of its target, or wraps the same GPU resource as one: for what
         * samples, reads or writes a texture. To be called while a clear is recorded for a render target (_lazyClearTarget).
         * @param texture the texture sampled, read or written
         */
        _flushLazyClearOfTexture(texture: Nullable<InternalTexture>): void;

        /**
         * @internal
         * Issues the recorded clear if the given GPU resource (a WebGLTexture, a GPUTexture) is an attachment of its target: for what
         * makes a texture wrap another resource
         * @param resource the resource
         */
        _flushLazyClearOfResource(resource: unknown): void;

        /**
         * @internal
         * Whether a texture is an attachment of the target of the recorded clear, or wraps the same GPU resource as one (two wrappers,
         * or two render targets, can wrap the same texture)
         * @param texture the texture
         * @returns true if it is
         */
        _lazyClearUsesTexture(texture: InternalTexture): boolean;

        /**
         * @internal
         * To be called while a clear is recorded, before a render target is bound: issues the clear if the render target is another part
         * of the target of the clear (the same framebuffer is about to get other attachments), or if it shares an attachment with it
         * (what is drawn into the one is drawn into the other)
         * @param renderTarget the render target about to be bound
         * @param subTarget the face, lod and layer it is bound with
         */
        _lazyClearBeforeBind(renderTarget: RenderTargetWrapper, subTarget: number): void;

        /**
         * @internal
         * Issues the recorded clear if its target is the given render target, or shares an attachment with it: for what reads or writes
         * the attachments of a render target without binding it (a resolve writes its textures). To be called while a clear is recorded
         * (_lazyClearPending).
         * @param renderTarget the render target whose attachments are read or written
         */
        _flushLazyClearOfAttachments(renderTarget: RenderTargetWrapper): void;

        /**
         * @internal
         * Whether a render target shares an attachment with the target of the recorded clear
         * @param target the target of the recorded clear
         * @param renderTarget the other render target
         * @returns true if it does
         */
        _lazyClearSharesAttachmentWith(target: RenderTargetWrapper, renderTarget: RenderTargetWrapper): boolean;

        /**
         * @internal
         * Whether two render targets share a buffer that is not a texture
         * @param target the target of the recorded clear
         * @param renderTarget the render target about to be bound
         * @returns true if they do
         */
        _lazyClearSharesBuffersWith(target: RenderTargetWrapper, renderTarget: RenderTargetWrapper): boolean;
    }
}
