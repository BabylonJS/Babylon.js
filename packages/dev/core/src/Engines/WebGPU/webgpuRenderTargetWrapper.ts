import { type InternalTexture } from "../../Materials/Textures/internalTexture";
import { type TextureSize } from "../../Materials/Textures/textureCreationOptions";
import { type Nullable } from "../../types";
import { RenderTargetWrapper } from "../renderTargetWrapper";
import { WebGPUPerfCounter } from "./webgpuPerfCounter";
import { type ThinWebGPUEngine } from "../thinWebGPUEngine";

/** @internal */
export interface IWebGPUUnresolvedColorSubresource {
    /** @internal */
    faceIndex: number;
    /** @internal */
    lodLevel: number;
    /** @internal */
    layer: number;
    /** @internal */
    texture: Nullable<InternalTexture>;
    /** @internal */
    gpuTexture: Nullable<GPUTexture>;
    /** @internal */
    msaaTexture: Nullable<GPUTexture>;
}

/** @internal */
export interface IWebGPUUnresolvedDepthLayer {
    /** @internal */
    layer: number;
    /** @internal */
    texture: Nullable<InternalTexture>;
    /** @internal */
    gpuTexture: Nullable<GPUTexture>;
    /** @internal */
    msaaTexture: Nullable<GPUTexture>;
}

/**
 * Specialized class used to store a render target of a WebGPU engine
 */
export class WebGPURenderTargetWrapper extends RenderTargetWrapper {
    /** @internal */
    public _defaultAttachments: number[];

    /**
     * When true, the engine skips its render-target Y-flip when drawing into this target: it binds the
     * non-inverting internals UBO (yFactor = +1) and keeps the main-framebuffer front-face winding, exactly
     * as if rendering to the canvas. This is set for XR projection-layer targets, whose textures are handed
     * directly to the XR compositor (top-left origin, presented as-is, never re-sampled by Babylon) and must
     * therefore be rendered upright. Defaults to false so every other render target keeps the standard flip
     * that keeps a later-sampled RTT consistent with the WebGL texture-space convention.
     * @internal
     */
    public _disableEngineYFlip = false;

    /** @internal */
    public _hasBoundSubresource = false;

    /** @internal */
    public _lastBoundFaceIndex = 0;

    /** @internal */
    public _lastBoundLodLevel = 0;

    /** @internal */
    public _lastBoundLayer = 0;

    /** @internal */
    public _lastBoundColorTexture: Nullable<InternalTexture> = null;

    /** @internal */
    public _lastBoundColorGpuTexture: Nullable<GPUTexture> = null;

    /** @internal */
    public _lastBoundDepthTexture: Nullable<InternalTexture> = null;

    /** @internal */
    public _lastBoundDepthGpuTexture: Nullable<GPUTexture> = null;

    /** @internal */
    public _lastRenderedColorFaceIndex = 0;

    /** @internal */
    public _lastRenderedColorLodLevel = 0;

    /** @internal */
    public _lastRenderedColorLayer = 0;

    /** @internal */
    public _lastRenderedColorTexture: Nullable<InternalTexture> = null;

    /** @internal */
    public _lastRenderedColorGpuTexture: Nullable<GPUTexture> = null;

    /** @internal */
    public _lastRenderedColorMsaaTexture: Nullable<GPUTexture> = null;

    /** @internal */
    public _colorResolveInvalidated = false;

    /** @internal */
    public _lastRenderedDepthLayer = 0;

    /** @internal */
    public _lastRenderedDepthTexture: Nullable<InternalTexture> = null;

    /** @internal */
    public _lastRenderedDepthGpuTexture: Nullable<GPUTexture> = null;

    /** @internal */
    public _lastRenderedDepthMsaaTexture: Nullable<GPUTexture> = null;

    /** @internal */
    public _depthResolveInvalidated = false;

    /** @internal */
    public _unresolvedColorSubresources?: IWebGPUUnresolvedColorSubresource[];

    /** @internal */
    public _unresolvedColorSubresourceCount = 0;

    /** @internal */
    public _unresolvedDepthLayers?: IWebGPUUnresolvedDepthLayer[];

    /** @internal */
    public _unresolvedDepthLayerCount = 0;

    /**
     * Gets the GPU time spent rendering this render target in the last frame (in nanoseconds).
     * You have to enable the "timestamp-query" extension in the engine constructor options and set engine.enableGPUTimingMeasurements = true.
     * Unavailable (`undefined`) when the engine was created with `gpuTimingScope: "frame"`.
     */
    public readonly gpuTimeInFrame?: WebGPUPerfCounter;

    /**
     * Initializes the render target wrapper
     * @param isMulti true if the wrapper is a multi render target
     * @param isCube true if the wrapper should render to a cube texture
     * @param size size of the render target (width/height/layers)
     * @param engine engine used to create the render target
     * @param label defines the label to use for the wrapper (for debugging purpose only)
     */
    constructor(isMulti: boolean, isCube: boolean, size: TextureSize, engine: ThinWebGPUEngine, label?: string) {
        super(isMulti, isCube, size, engine, label);

        if (engine._enableGPUPassTimingMeasurements) {
            this.gpuTimeInFrame = new WebGPUPerfCounter();
        }
    }

    /** @internal */
    public _clearPendingColorResolves(forceInvalidate = false): void {
        const hadRenderedColor = forceInvalidate || this._unresolvedColorSubresourceCount > 0 || !!this._lastRenderedColorTexture;
        if (this._unresolvedColorSubresources) {
            for (let i = 0; i < this._unresolvedColorSubresourceCount; i++) {
                const entry = this._unresolvedColorSubresources[i];
                entry.texture = null;
                entry.gpuTexture = null;
                entry.msaaTexture = null;
            }
        }
        this._unresolvedColorSubresourceCount = 0;
        this._lastBoundColorTexture = null;
        this._lastBoundColorGpuTexture = null;
        this._lastRenderedColorFaceIndex = 0;
        this._lastRenderedColorLodLevel = 0;
        this._lastRenderedColorLayer = 0;
        this._lastRenderedColorTexture = null;
        this._lastRenderedColorGpuTexture = null;
        this._lastRenderedColorMsaaTexture = null;
        if (hadRenderedColor) {
            this._colorResolveInvalidated = true;
        }
    }

    /** @internal */
    public _clearPendingDepthResolves(forceInvalidate = false): void {
        const hadRenderedDepth = forceInvalidate || this._unresolvedDepthLayerCount > 0 || !!this._lastRenderedDepthTexture;
        if (this._unresolvedDepthLayers) {
            for (let i = 0; i < this._unresolvedDepthLayerCount; i++) {
                const entry = this._unresolvedDepthLayers[i];
                entry.texture = null;
                entry.gpuTexture = null;
                entry.msaaTexture = null;
            }
        }
        this._unresolvedDepthLayerCount = 0;
        this._lastBoundDepthTexture = null;
        this._lastBoundDepthGpuTexture = null;
        this._lastRenderedDepthLayer = 0;
        this._lastRenderedDepthTexture = null;
        this._lastRenderedDepthGpuTexture = null;
        this._lastRenderedDepthMsaaTexture = null;
        if (hadRenderedDepth) {
            this._depthResolveInvalidated = true;
        }
    }

    /**
     * Sets the depth/stencil texture
     * @param texture The depth/stencil texture to set
     * @param disposeExisting True to dispose the existing depth/stencil texture (if any) before replacing it (default: true)
     */
    public override setDepthStencilTexture(texture: Nullable<InternalTexture>, disposeExisting = true): void {
        const changed = this._depthStencilTexture !== texture;
        super.setDepthStencilTexture(texture, disposeExisting);
        if (changed) {
            this._clearPendingDepthResolves();
        }
    }

    /**
     * Sets the render target texture(s)
     * @param textures texture(s) to set
     */
    public override setTextures(textures: Nullable<InternalTexture> | Nullable<InternalTexture[]>): void {
        const previousFirstTexture = this.texture;
        super.setTextures(textures);
        if (this.isMulti || this.texture !== previousFirstTexture) {
            this._clearPendingColorResolves();
        }
    }

    /**
     * Set a texture in the textures array
     * @param texture The texture to set
     * @param index The index in the textures array to set
     * @param disposePrevious If this function should dispose the previous texture
     */
    public override setTexture(texture: InternalTexture, index: number = 0, disposePrevious: boolean = true): void {
        const changed = this.textures?.[index] !== texture;
        super.setTexture(texture, index, disposePrevious);
        if (changed) {
            this._clearPendingColorResolves();
        }
    }

    /**
     * Creates the depth/stencil texture
     * @param comparisonFunction Comparison function to use for the texture
     * @param bilinearFiltering true if bilinear filtering should be used when sampling the texture
     * @param generateStencil Not used anymore. "format" will be used to determine if stencil should be created
     * @param samples sample count to use when creating the texture (default: 1)
     * @param format format of the depth texture (default: Constants.TEXTUREFORMAT_DEPTH32_FLOAT)
     * @param label defines the label to use for the texture (for debugging purpose only)
     * @returns the depth/stencil created texture
     */
    public override createDepthStencilTexture(
        comparisonFunction?: number,
        bilinearFiltering?: boolean,
        generateStencil?: boolean,
        samples?: number,
        format?: number,
        label?: string
    ): InternalTexture {
        const texture = super.createDepthStencilTexture(comparisonFunction, bilinearFiltering, generateStencil, samples, format, label);
        this._clearPendingDepthResolves();
        return texture;
    }

    /**
     * Shares the depth buffer of this render target with another render target.
     * @param renderTarget Destination renderTarget
     */
    public override shareDepth(renderTarget: RenderTargetWrapper): void {
        const targetChanged = !!this._depthStencilTexture && renderTarget._depthStencilTexture !== this._depthStencilTexture;
        super.shareDepth(renderTarget);
        if (targetChanged) {
            (renderTarget as WebGPURenderTargetWrapper)._clearPendingDepthResolves?.();
        }
    }

    protected override _swapRenderTargetWrapper(target: RenderTargetWrapper): void {
        super._swapRenderTargetWrapper(target);
        this._clearPendingColorResolves();
        this._clearPendingDepthResolves();
        const webgpuTarget = target as WebGPURenderTargetWrapper;
        webgpuTarget._clearPendingColorResolves?.();
        webgpuTarget._clearPendingDepthResolves?.();
    }

    /** @internal */
    public override _rebuild(): void {
        super._rebuild();
        this._clearPendingColorResolves();
        this._clearPendingDepthResolves();
    }

    /**
     * Releases the internal render textures
     */
    public override releaseTextures(): void {
        super.releaseTextures();
        this._clearPendingColorResolves();
    }

    /**
     * Disposes the whole render target wrapper
     * @param disposeOnlyFramebuffers true if only the frame buffers should be released (used for the WebGL engine). If false, all the textures will also be released
     */
    public override dispose(disposeOnlyFramebuffers = false): void {
        super.dispose(disposeOnlyFramebuffers);
        this._clearPendingColorResolves();
        this._clearPendingDepthResolves();
        this._hasBoundSubresource = false;
        this._lastBoundFaceIndex = 0;
        this._lastBoundLodLevel = 0;
        this._lastBoundLayer = 0;
        this._unresolvedColorSubresources = undefined;
        this._unresolvedDepthLayers = undefined;
    }
}
