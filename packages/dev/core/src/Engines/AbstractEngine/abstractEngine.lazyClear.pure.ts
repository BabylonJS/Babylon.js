/** This file must only contain pure code and pure imports */

import { type Nullable } from "../../types";
import { type IColor4Like } from "../../Maths/math.like";
import { type InternalTexture } from "../../Materials/Textures/internalTexture";
import { type RenderTargetWrapper } from "../renderTargetWrapper";
import { AbstractEngine } from "../abstractEngine.pure";

let _Registered = false;
/**
 * Registers the lazy clear of the engines (see AbstractEngine.lazyClear): without it, an engine issues every clear at once.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterAbstractEngineLazyClear(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    const proto = AbstractEngine.prototype;
    const endFrame = proto.endFrame;
    const releaseRenderTargetWrapper = proto._releaseRenderTargetWrapper;
    const setSize = proto.setSize;
    const dispose = proto.dispose;

    proto.endFrame = function (): void {
        if (this._lazyClearPending) {
            // the frame is presented with its target cleared
            this._flushLazyClear();
        }
        endFrame.call(this);
    };

    proto._releaseRenderTargetWrapper = function (rtWrapper: RenderTargetWrapper): void {
        if (this._lazyClearTarget === rtWrapper) {
            this._cancelLazyClear();
        }
        releaseRenderTargetWrapper.call(this, rtWrapper);
    };

    proto.setSize = function (width: number, height: number, forceSetSize = false): boolean {
        if (this._lazyClearPending && this._renderingCanvas && (forceSetSize || this._renderingCanvas.width !== (width | 0) || this._renderingCanvas.height !== (height | 0))) {
            // resizing the canvas resets what a clear issued before it cleared
            this._flushLazyClear();
        }
        return setSize.call(this, width, height, forceSetSize);
    };

    proto.dispose = function (): void {
        if (this._lazyClearPending) {
            this._cancelLazyClear();
        }
        dispose.call(this);
    };

    proto._deferClear = function (color: Nullable<IColor4Like>, backBuffer: boolean, depth: boolean, stencil: boolean, stencilClearValue: number): boolean {
        // a hook may read the canvas without the engine (see lazyCanvasClear)
        if (!this.lazyClear || (!this._currentRenderTarget && !this.lazyCanvasClear) || !this._canDeferClear()) {
            return false;
        }
        const hasColor = backBuffer && !!color;
        if (this._lazyClearPending) {
            if (this._lazyClearArmed && this._canMergeLazyClear()) {
                // nothing read or wrote the target since the recorded clear: both clears are issued at once
                if (hasColor) {
                    this._copyLazyClearColor(color);
                }
                if (depth) {
                    this._lazyClearDepth = true;
                    this._lazyClearReverseDepth = this.useReverseDepthBuffer;
                }
                if (stencil) {
                    this._lazyClearStencil = true;
                    this._lazyClearStencilValue = stencilClearValue;
                }
                this._lazyClearRecorded(depth, stencil);
                return true;
            }
            this._flushLazyClear();
        }
        this._lazyClearHasColor = false;
        if (hasColor) {
            this._copyLazyClearColor(color);
        }
        this._lazyClearDepth = depth;
        this._lazyClearReverseDepth = this.useReverseDepthBuffer;
        this._lazyClearStencil = stencil;
        this._lazyClearStencilValue = stencilClearValue;
        const target = this._currentRenderTarget;
        this._lazyClearTarget = target;
        this._lazyClearSubTarget = target ? this._currentSubTarget : 0;
        this._lazyClearColorResource = target?.texture?._hardwareTexture?.underlyingResource ?? null;
        this._lazyClearDepthResource = target?._depthStencilTexture?._hardwareTexture?.underlyingResource ?? null;
        this._lazyClearPending = true;
        this._lazyClearArmed = true;
        this._lazyClearCaptureState();
        this._lazyClearRecorded(depth, stencil);
        return true;
    };

    proto._copyLazyClearColor = function (color: IColor4Like): void {
        // allocated once, by the first clear recorded with a color
        const lazyClearColor = (this._lazyClearColor ||= { r: 0, g: 0, b: 0, a: 1 });
        lazyClearColor.r = color.r;
        lazyClearColor.g = color.g;
        lazyClearColor.b = color.b;
        lazyClearColor.a = color.a;
        this._lazyClearHasColor = true;
    };

    proto._canDeferClear = function (): boolean {
        return false;
    };

    proto._canMergeLazyClear = function (): boolean {
        return true;
    };

    proto._lazyClearCaptureState = function (): void {};

    proto._lazyClearRecorded = function (_depth: boolean, _stencil: boolean): void {};

    proto._flushRecordedLazyClear = function (): void {
        const target = this._lazyClearTarget;
        const bound = this._lazyClearArmed;
        this._lazyClearPending = false;
        this._lazyClearArmed = false;
        this._lazyClearTarget = null;
        this._lazyClearColorResource = null;
        this._lazyClearDepthResource = null;
        const color = this._lazyClearHasColor ? this._lazyClearColor : null;
        const reverseDepth = this.useReverseDepthBuffer;
        if (this._lazyClearDepth && this._lazyClearReverseDepth !== reverseDepth) {
            // the depth is cleared to the value of the convention it was cleared with (a hook changed it since): the depth function
            // the setter changes is left as it is
            const depthFunc = this._depthCullingState.depthFunc;
            this.useReverseDepthBuffer = this._lazyClearReverseDepth;
            this._issueLazyClear(target, bound, color, true, this._lazyClearStencil, this._lazyClearStencilValue);
            this.useReverseDepthBuffer = reverseDepth;
            this._depthCullingState.depthFunc = depthFunc;
        } else {
            this._issueLazyClear(target, bound, color, this._lazyClearDepth, this._lazyClearStencil, this._lazyClearStencilValue);
        }
    };

    proto._issueLazyClear = function (
        _target: Nullable<RenderTargetWrapper>,
        _bound: boolean,
        _color: Nullable<IColor4Like>,
        _depth: boolean,
        _stencil: boolean,
        _stencilClearValue: number
    ): void {};

    proto._cancelLazyClear = function (): void {
        this._lazyClearPending = false;
        this._lazyClearArmed = false;
        this._lazyClearTarget = null;
        this._lazyClearColorResource = null;
        this._lazyClearDepthResource = null;
    };

    proto._flushLazyClearOfRenderTarget = function (renderTarget: RenderTargetWrapper): void {
        if (this._lazyClearTarget === renderTarget) {
            this._flushLazyClear();
        }
    };

    proto._flushLazyClearOfTexture = function (texture: Nullable<InternalTexture>): void {
        if (texture && this._lazyClearUsesTexture(texture)) {
            this._flushLazyClear();
        }
    };

    proto._flushLazyClearOfResource = function (resource: unknown): void {
        if (resource && (resource === this._lazyClearColorResource || resource === this._lazyClearDepthResource)) {
            this._flushLazyClear();
        }
    };

    proto._lazyClearUsesTexture = function (texture: InternalTexture): boolean {
        const target = this._lazyClearTarget;
        if (!target) {
            return false;
        }
        if (target.texture === texture || target._depthStencilTexture === texture) {
            return true;
        }
        const resource = texture._hardwareTexture?.underlyingResource;
        return !!resource && (resource === this._lazyClearColorResource || resource === this._lazyClearDepthResource);
    };

    proto._lazyClearBeforeBind = function (renderTarget: RenderTargetWrapper, subTarget: number): void {
        const target = this._lazyClearTarget;
        if (target === renderTarget) {
            if (subTarget !== this._lazyClearSubTarget) {
                this._flushLazyClear();
            }
        } else if (target && this._lazyClearSharesAttachmentWith(target, renderTarget)) {
            this._flushLazyClear();
        }
    };

    proto._flushLazyClearOfAttachments = function (renderTarget: RenderTargetWrapper): void {
        const target = this._lazyClearTarget;
        if (target === renderTarget || (target && this._lazyClearSharesAttachmentWith(target, renderTarget))) {
            this._flushLazyClear();
        }
    };

    proto._lazyClearSharesAttachmentWith = function (target: RenderTargetWrapper, renderTarget: RenderTargetWrapper): boolean {
        // the attachments are compared by what they wrap: two wrappers can wrap the same texture
        const depthStencilTexture = renderTarget._depthStencilTexture;
        if (depthStencilTexture && this._lazyClearUsesTexture(depthStencilTexture)) {
            return true;
        }
        const textures = renderTarget.textures;
        if (textures) {
            for (let index = 0; index < textures.length; index++) {
                const texture = textures[index];
                if (texture && this._lazyClearUsesTexture(texture)) {
                    return true;
                }
            }
        }
        return this._lazyClearSharesBuffersWith(target, renderTarget);
    };

    proto._lazyClearSharesBuffersWith = function (_target: RenderTargetWrapper, _renderTarget: RenderTargetWrapper): boolean {
        return false;
    };
}
