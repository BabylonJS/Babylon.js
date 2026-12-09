import { Logger } from "../Misc/logger";
import { type Nullable } from "../types";
import { type WebXRLayerRenderTargetTextureProvider } from "./webXRRenderTargetTextureProvider";
import { type WebXRSessionManager } from "./webXRSessionManager";

/** Covers all supported subclasses of WebXR's XRCompositionLayer */
export type WebXRCompositionLayerType = "XRProjectionLayer";

/**
 * The quad-layer type name.
 */
export type WebXRQuadLayerType = "XRQuadLayer";

/** Covers all supported subclasses of WebXR's XRLayer */
export type WebXRLayerType = "XRWebGLLayer" | WebXRCompositionLayerType | WebXRQuadLayerType;

/** Covers the spatial composition-layer types supported by WebXRLayers. */
export type WebXRSpatialLayerType = WebXRQuadLayerType | "XRCylinderLayer" | "XREquirectLayer" | "XRCubeLayer";

/** Covers every native layer type supported by Babylon.js. */
export type WebXRSupportedLayerType = WebXRLayerType | WebXRSpatialLayerType;

/**
 * Wrapper over subclasses of XRLayer.
 * @internal
 */
export class WebXRLayerWrapper<LayerTypeT extends WebXRSupportedLayerType = WebXRLayerType> {
    private _rttWrapper: Nullable<WebXRLayerRenderTargetTextureProvider<LayerTypeT>> = null;

    /**
     * The render target provider created for this layer, or `null` until one is created.
     */
    public get renderTargetTextureProvider(): Nullable<WebXRLayerRenderTargetTextureProvider<LayerTypeT>> {
        return this._rttWrapper;
    }
    /**
     * Check if fixed foveation is supported by the wrapped XRWebGLLayer or XRProjectionLayer.
     */
    public get isFixedFoveationSupported(): boolean {
        const isFoveationLayer = this.layerType === "XRWebGLLayer" || this.layerType === "XRProjectionLayer";
        return isFoveationLayer && typeof (this.layer as XRWebGLLayer | XRProjectionLayer).fixedFoveation === "number";
    }

    /**
     * Gets the fixed foveation currently set, as specified by the WebXR specs.
     * @returns The fixed foveation level, or `null` when fixed foveation is not supported.
     */
    public get fixedFoveation(): Nullable<number> {
        if (this.isFixedFoveationSupported) {
            return (this.layer as XRWebGLLayer | XRProjectionLayer).fixedFoveation ?? null;
        }
        return null;
    }

    /**
     * Sets the fixed foveation level, as specified by the WebXR specs.
     * The value is normalized between 0 and 1, where 1 is maximum foveation and 0 is no foveation.
     * Unsupported native layers ignore the assignment, matching the WebXR fixed-foveation contract.
     * @param value The fixed foveation level, or `null` to use no foveation.
     */
    public set fixedFoveation(value: Nullable<number>) {
        if (this.isFixedFoveationSupported) {
            const val = Math.max(0, Math.min(1, value || 0));
            (this.layer as XRWebGLLayer | XRProjectionLayer).fixedFoveation = val;
        }
    }

    /**
     * Create a render target provider for the wrapped layer.
     * @param xrSessionManager The XR Session Manager
     * @returns A new render target texture provider for the wrapped layer.
     */
    public createRenderTargetTextureProvider(xrSessionManager: WebXRSessionManager): WebXRLayerRenderTargetTextureProvider<LayerTypeT> {
        this._rttWrapper = this._createRenderTargetTextureProvider(xrSessionManager);
        return this._rttWrapper;
    }

    /**
     * Whether {@link dispose} must leave the native layer alone, because the runtime may still be using it.
     * @internal
     */
    protected _keepNativeLayerOnDispose = false;

    /**
     * Disposes the Babylon resources of this wrapper without destroying its native layer, for when the runtime may
     * still be composing the layer (for example, after ending the session failed).
     * @internal
     */
    public _disposeKeepingNativeLayer(): void {
        this._keepNativeLayerOnDispose = true;
        this.dispose();
    }

    /**
     * Runs two steps of a disposal in order. Each step releases resources of its own and records only what it released,
     * so that disposing again skips what was released and retries what was not (a wrapper the app disposed itself can
     * still be released by the feature or the session manager that tracks it, and the other way around). A step that
     * throws does not stop the next one, and its error is rethrown once both ran.
     * @param first the first step
     * @param second the second step
     * @internal
     */
    protected static _DisposeInSteps(first: () => void, second: () => void): void {
        try {
            first();
        } catch (error) {
            try {
                second();
            } catch (secondError) {
                Logger.Warn(["Could not dispose an XR layer wrapper.", secondError]);
            }
            throw error;
        }
        second();
    }

    /** Whether {@link dispose} is running: a nested call made by one of its steps returns at once. */
    private _isDisposing = false;

    /**
     * Disposes the render target provider created for this layer.
     * Disposing a wrapper again releases only what a previous disposal could not (for example, because a callback threw).
     * A call made while the wrapper is being disposed (for example, by an observer of a render target or node it
     * releases) returns at once and leaves the disposal in progress to finish.
     */
    public dispose(): void {
        if (this._isDisposing) {
            return;
        }
        this._isDisposing = true;
        try {
            this._disposeResources();
        } finally {
            this._isDisposing = false;
        }
    }

    /**
     * Releases the resources of this wrapper, once per {@link dispose}. Subclasses release their own resources after
     * calling this (see {@link _DisposeInSteps}).
     * @internal
     */
    protected _disposeResources(): void {
        if (this._rttWrapper) {
            this._rttWrapper.dispose();
            this._rttWrapper = null;
        }
    }

    protected constructor(
        /** The width of the layer's framebuffer. */
        public getWidth: () => number,
        /** The height of the layer's framebuffer. */
        public getHeight: () => number,
        /** The XR layer that this WebXRLayerWrapper wraps. */
        public readonly layer: XRLayer,
        /** The type of XR layer that is being wrapped. */
        public readonly layerType: LayerTypeT,
        /** Create a render target provider for the wrapped layer. */
        private _createRenderTargetTextureProvider: (xrSessionManager: WebXRSessionManager) => WebXRLayerRenderTargetTextureProvider<LayerTypeT>
    ) {}
}
