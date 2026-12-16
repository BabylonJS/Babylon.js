import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { type Viewport } from "core/Maths/math.viewport";
import { Observable } from "core/Misc/observable";
import { type WebXRLayerType, WebXRLayerWrapper, type WebXRSpatialLayerType, type WebXRSupportedLayerType } from "core/XR/webXRLayerWrapper";
import { WebXRLayerRenderTargetTextureProvider } from "core/XR/webXRRenderTargetTextureProvider";
import { WebXRWebGLRenderTargetTextureProvider } from "core/XR/webXRWebGLRenderTargetTextureProvider";
import { type WebXRSessionManager } from "core/XR/webXRSessionManager";
import { type Nullable } from "core/types";
import { Quaternion, Vector3 } from "core/Maths/math.vector.pure";
import { type TransformNode } from "core/Meshes/transformNode.pure";

/**
 * The non-projection composition layers that can be positioned in an XR space.
 */
export type WebXRSpatialLayer = XRQuadLayer | XRCylinderLayer | XREquirectLayer | XRCubeLayer;

export type { WebXRSpatialLayerType } from "core/XR/webXRLayerWrapper";

/**
 * Wraps an XR composition layer and creates its Babylon render target provider.
 * @typeParam LayerT the concrete WebXR composition layer type
 * @see https://playground.babylonjs.com/#TODARD#0
 */
export class WebXRCompositionLayerWrapper<
    LayerT extends XRCompositionLayer = XRCompositionLayer,
    LayerTypeT extends WebXRSupportedLayerType = WebXRLayerType,
> extends WebXRLayerWrapper<LayerTypeT> {
    /**
     * Whether this layer receives its content directly from an HTML media element.
     */
    public readonly isMediaLayer: boolean = false;

    /**
     * Whether Babylon should acquire subimages and expose render target textures for this layer.
     */
    public readonly usesRenderTargetProvider: boolean = true;

    /** Whether {@link dispose} destroyed the native layer: disposing again does not destroy it a second time. */
    private _nativeLayerDestroyed = false;

    /**
     * Whether the native layer exposes compositor opacity control.
     */
    public get isOpacitySupported(): boolean {
        return "opacity" in this.layer;
    }

    /**
     * Gets the compositor opacity applied to this layer.
     * @returns The native opacity in the range 0 to 1.
     * @throws If opacity is not supported by the active XR runtime.
     */
    public get opacity(): number {
        this._assertControlSupported("opacity");
        return this.layer.opacity!;
    }

    /**
     * Sets the compositor opacity applied to this layer.
     * The native runtime clamps the value to the range 0 to 1.
     * @param value The desired opacity.
     * @throws If opacity is not supported by the active XR runtime.
     */
    public set opacity(value: number) {
        this._assertControlSupported("opacity");
        this.layer.opacity = value;
    }

    /**
     * Whether the native layer exposes compositor quality hints.
     */
    public get isQualitySupported(): boolean {
        return "quality" in this.layer;
    }

    /**
     * Gets the compositor quality hint applied to this layer.
     * @returns The current native layer quality hint.
     * @throws If quality hints are not supported by the active XR runtime.
     */
    public get quality(): XRLayerQuality {
        this._assertControlSupported("quality");
        return this.layer.quality!;
    }

    /**
     * Sets the compositor quality hint applied to this layer.
     * @param value The desired quality hint.
     * @throws If quality hints are not supported by the active XR runtime, or the native runtime rejects the value.
     */
    public set quality(value: XRLayerQuality) {
        this._assertControlSupported("quality");
        this.layer.quality = value;
    }

    /**
     * Whether the native layer exposes mono-presentation control.
     */
    public get isForceMonoPresentationSupported(): boolean {
        return "forceMonoPresentation" in this.layer;
    }

    /**
     * Gets whether the compositor presents the left-eye layer configuration to both eyes.
     * @returns Whether mono presentation is forced.
     * @throws If mono presentation control is not supported by the active XR runtime.
     */
    public get forceMonoPresentation(): boolean {
        this._assertControlSupported("forceMonoPresentation");
        return this.layer.forceMonoPresentation!;
    }

    /**
     * Sets whether the compositor presents the left-eye layer configuration to both eyes.
     * Applications should continue rendering both eyes when this is enabled.
     * @param value Whether to force mono presentation.
     * @throws If mono presentation control is not supported by the active XR runtime.
     */
    public set forceMonoPresentation(value: boolean) {
        this._assertControlSupported("forceMonoPresentation");
        this.layer.forceMonoPresentation = value;
    }

    /** @internal */
    public _isTextureArray = false;

    constructor(
        public override getWidth: () => number,
        public override getHeight: () => number,
        public override readonly layer: LayerT,
        public override readonly layerType: LayerTypeT,
        /**
         * Whether the layer renders both views into a texture array.
         */
        public readonly isMultiview: boolean,
        public createRTTProvider: (xrSessionManager: WebXRSessionManager) => WebXRLayerRenderTargetTextureProvider<LayerTypeT>,
        public _originalInternalTexture: Nullable<InternalTexture> = null,
        private readonly _destroyLayerOnDispose = false,
        /**
         * Whether the layer can only be rendered when its native `needsRedraw` flag is set.
         */
        public readonly isStatic = false
    ) {
        super(getWidth, getHeight, layer, layerType, createRTTProvider);
        this._isTextureArray = isMultiview;
    }

    private _assertControlSupported(control: "opacity" | "quality" | "forceMonoPresentation"): void {
        if (!(control in this.layer)) {
            throw new Error(`XRCompositionLayer.${control} is not supported by this XR runtime.`);
        }
    }

    /**
     * Releases the Babylon render-target resources and destroys the native layer when this wrapper owns it.
     * If releasing the render-target resources throws, the native layer is still destroyed and the error is rethrown;
     * disposing again retries only what was not released.
     * @internal
     */
    protected override _disposeResources(): void {
        WebXRLayerWrapper._DisposeInSteps(
            () => super._disposeResources(),
            () => {
                if (this._destroyLayerOnDispose && !this._keepNativeLayerOnDispose && !this._nativeLayerDestroyed) {
                    this.layer.destroy();
                    this._nativeLayerDestroyed = true;
                }
            }
        );
    }
}

/**
 * Wraps a positionable XR composition layer and synchronizes it with a Babylon transform node.
 * The node's scaling does not affect the physical dimensions of the layer.
 * @typeParam LayerT the concrete positionable WebXR layer type
 */
export class WebXRSpatialLayerWrapper<
    LayerT extends WebXRSpatialLayer = WebXRSpatialLayer,
    LayerTypeT extends WebXRSpatialLayerType = WebXRSpatialLayerType,
> extends WebXRCompositionLayerWrapper<LayerT, LayerTypeT> {
    private readonly _currentPosition = new Vector3();
    private readonly _currentRotation = new Quaternion();
    private readonly _lastPosition = new Vector3(Number.NaN, Number.NaN, Number.NaN);
    private readonly _lastRotation = new Quaternion(Number.NaN, Number.NaN, Number.NaN, Number.NaN);

    constructor(
        getWidth: () => number,
        getHeight: () => number,
        layer: LayerT,
        layerType: LayerTypeT,
        isMultiview: boolean,
        isStatic: boolean,
        /**
         * Whether the layer should follow changes to the session manager's reference space.
         */
        public readonly usesSessionReferenceSpace: boolean,
        createRTTProvider: (xrSessionManager: WebXRSessionManager) => WebXRLayerRenderTargetTextureProvider<LayerTypeT>,
        /**
         * The Babylon node whose world position and rotation are applied to the native layer.
         */
        public readonly transformNode: TransformNode,
        private readonly _ownsTransformNode: boolean
    ) {
        super(getWidth, getHeight, layer, layerType, isMultiview, createRTTProvider, null, true, isStatic);
    }

    /**
     * Synchronizes the native layer with the current world transform of the Babylon node.
     * @param useRightHandedSystem whether the Babylon scene uses right-handed coordinates
     * @param worldScalingFactor the number of Babylon scene units represented by one meter
     */
    public updateFromTransformNode(useRightHandedSystem: boolean, worldScalingFactor: number): void {
        this.transformNode.computeWorldMatrix(true).decompose(undefined, this._currentRotation, this._currentPosition);
        this._currentPosition.scaleInPlace(1 / worldScalingFactor);

        if (!useRightHandedSystem) {
            this._currentPosition.z *= -1;
            this._currentRotation.z *= -1;
            this._currentRotation.w *= -1;
        }

        if (this._currentPosition.equals(this._lastPosition) && this._currentRotation.equals(this._lastRotation)) {
            return;
        }

        this._lastPosition.copyFrom(this._currentPosition);
        this._lastRotation.copyFrom(this._currentRotation);

        const orientation = {
            x: this._currentRotation.x,
            y: this._currentRotation.y,
            z: this._currentRotation.z,
            w: this._currentRotation.w,
        };
        if (this.layerType === "XRCubeLayer") {
            (this.layer as XRCubeLayer).orientation =
                typeof DOMPointReadOnly === "undefined" ? (orientation as DOMPointReadOnly) : new DOMPointReadOnly(orientation.x, orientation.y, orientation.z, orientation.w);
        } else {
            (this.layer as XRQuadLayer | XRCylinderLayer | XREquirectLayer).transform = new XRRigidTransform(
                {
                    x: this._currentPosition.x,
                    y: this._currentPosition.y,
                    z: this._currentPosition.z,
                },
                orientation
            );
        }
    }

    /**
     * Releases the native layer wrapper and its Babylon transform node when the node was created by Babylon.
     * @internal
     */
    protected override _disposeResources(): void {
        WebXRLayerWrapper._DisposeInSteps(
            () => super._disposeResources(),
            () => {
                if (this._ownsTransformNode && !this.transformNode.isDisposed()) {
                    this.transformNode.dispose();
                }
            }
        );
    }
}

/**
 * Wraps an XRMediaBinding layer.
 * @typeParam LayerT the concrete media layer type
 */
export class WebXRMediaLayerWrapper<
    LayerT extends Exclude<WebXRSpatialLayer, XRCubeLayer> = Exclude<WebXRSpatialLayer, XRCubeLayer>,
    LayerTypeT extends Exclude<WebXRSpatialLayerType, "XRCubeLayer"> = Exclude<WebXRSpatialLayerType, "XRCubeLayer">,
> extends WebXRSpatialLayerWrapper<LayerT, LayerTypeT> {
    /**
     * Media layers receive their contents directly from the user agent.
     */
    public override readonly isMediaLayer: boolean = true;
    /**
     * Media layers are populated directly by the user agent.
     */
    public override readonly usesRenderTargetProvider: boolean = false;

    /**
     * Creates a wrapper for a media-backed spatial layer.
     * @param getWidth returns the current video width
     * @param getHeight returns the current video height
     * @param layer the native media composition layer
     * @param layerType the concrete spatial layer type
     * @param transformNode the Babylon transform synchronized with the native layer
     * @param ownsTransformNode whether the wrapper should dispose the transform node
     * @param usesSessionReferenceSpace whether the layer should follow session reference-space changes
     */
    constructor(
        getWidth: () => number,
        getHeight: () => number,
        layer: LayerT,
        layerType: LayerTypeT,
        transformNode: TransformNode,
        ownsTransformNode: boolean,
        usesSessionReferenceSpace: boolean
    ) {
        super(
            getWidth,
            getHeight,
            layer,
            layerType,
            false,
            false,
            usesSessionReferenceSpace,
            (sessionManager) => new WebXRNoRenderTargetTextureProvider(sessionManager, this),
            transformNode,
            ownsTransformNode
        );
    }
}

/**
 * Wraps a native cube layer and exposes its raw subimage.
 * Cube layers require six face uploads or render passes and therefore do not use Babylon's 2D composition-layer render target provider.
 */
export class WebXRCubeLayerWrapper extends WebXRSpatialLayerWrapper<XRCubeLayer, "XRCubeLayer"> {
    /**
     * Cube layers are populated through raw cubemap or array-layer access.
     */
    public override readonly usesRenderTargetProvider: boolean = false;

    constructor(
        getWidth: () => number,
        getHeight: () => number,
        layer: XRCubeLayer,
        isStatic: boolean,
        usesSessionReferenceSpace: boolean,
        private readonly _binding: XRWebGLBinding | XRGPUBinding,
        transformNode: TransformNode,
        ownsTransformNode: boolean
    ) {
        super(
            getWidth,
            getHeight,
            layer,
            "XRCubeLayer",
            false,
            isStatic,
            usesSessionReferenceSpace,
            (sessionManager) => new WebXRNoRenderTargetTextureProvider(sessionManager, this),
            transformNode,
            ownsTransformNode
        );
    }

    /**
     * Gets the compositor-owned cube subimage for the current frame.
     * WebGL callers must populate all six cubemap faces. WebGPU callers must populate all six consecutive array layers beginning at the descriptor's base array layer, by upload or rendering according to the requested texture usage.
     * @param frame the current XR frame
     * @param eye the eye to retrieve for stereo cube layers
     * @returns the raw WebGL or WebGPU cube subimage
     */
    public getSubImage(frame: XRFrame, eye?: XREye): XRWebGLSubImage | XRGPUSubImage {
        return this._binding.getSubImage(this.layer, frame, eye);
    }
}

/**
 * Composition layers that are populated outside Babylon do not expose render targets.
 * @internal
 */
class WebXRNoRenderTargetTextureProvider<LayerTypeT extends WebXRSupportedLayerType> extends WebXRLayerRenderTargetTextureProvider<LayerTypeT> {
    /**
     * Creates a no-render-target provider.
     * @param sessionManager the current XR session manager
     * @param layerWrapper the composition layer wrapper
     */
    constructor(sessionManager: WebXRSessionManager, layerWrapper: WebXRCompositionLayerWrapper<XRCompositionLayer, LayerTypeT>) {
        super(sessionManager.scene, layerWrapper);
    }

    /**
     * Media layers do not expose a viewport.
     * @param _viewport unused viewport
     * @param _view unused XR view
     * @returns always `false`
     */
    public trySetViewportForView(_viewport: Viewport, _view: XRView): boolean {
        return false;
    }

    /**
     * Media layers do not expose render target textures.
     * @param _eye unused XR eye
     * @returns always `null`
     */
    public getRenderTargetTextureForEye(_eye: XREye): Nullable<RenderTargetTexture> {
        return null;
    }

    /**
     * Media layers do not expose render target textures.
     * @param _view unused XR view
     * @returns always `null`
     */
    public getRenderTargetTextureForView(_view: XRView): Nullable<RenderTargetTexture> {
        return null;
    }
}

/**
 * Provides render target textures and other important rendering information for a given XRCompositionLayer.
 * @internal
 */
export class WebXRCompositionLayerRenderTargetTextureProvider<
    LayerTypeT extends WebXRSupportedLayerType = WebXRLayerType,
> extends WebXRWebGLRenderTargetTextureProvider<LayerTypeT> {
    protected _lastSubImages = new Map<XREye, XRWebGLSubImage>();
    private readonly _targetsByEye = new Map<XREye, { target: RenderTargetTexture; hasDepthStencil: boolean; isMultiview: boolean; isTextureArray: boolean }>();
    private _compositionLayer: XRCompositionLayer;
    /**
     * Fires every time a new render target texture is created (either for eye, for view, or for the entire frame)
     */
    public onRenderTargetTextureCreatedObservable = new Observable<{ texture: RenderTargetTexture; eye?: XREye }>();

    constructor(
        protected readonly _xrSessionManager: WebXRSessionManager,
        protected readonly _xrWebGLBinding: XRWebGLBinding,
        public override readonly layerWrapper: WebXRCompositionLayerWrapper<XRCompositionLayer, LayerTypeT>
    ) {
        super(_xrSessionManager.scene, layerWrapper);
        this._compositionLayer = layerWrapper.layer;
    }

    protected _getRenderTargetForSubImage(subImage: XRWebGLSubImage, eye: XREye = "none") {
        const current = this._targetsByEye.get(eye);

        const colorTextureWidth = subImage.colorTextureWidth ?? subImage.textureWidth;
        const colorTextureHeight = subImage.colorTextureHeight ?? subImage.textureHeight;

        let depthStencilTexture;
        const depthStencilTextureWidth = subImage.depthStencilTextureWidth ?? colorTextureWidth;
        const depthStencilTextureHeight = subImage.depthStencilTextureHeight ?? colorTextureHeight;
        if (colorTextureWidth === depthStencilTextureWidth || colorTextureHeight === depthStencilTextureHeight) {
            depthStencilTexture = subImage.depthStencilTexture ?? undefined;
        }
        const hasDepthStencil = !!depthStencilTexture;

        const layerArrayLength = (this.layerWrapper.layer as Partial<XRProjectionLayer>).textureArrayLength;
        const hasSingleArrayLayer = typeof layerArrayLength === "number" && layerArrayLength < 2;
        const poseViewCount = this._xrSessionManager._getCurrentFrameViewCount?.();
        const useMultiview = this.layerWrapper.isMultiview && eye !== "none" && !hasSingleArrayLayer && (poseViewCount === undefined || poseViewCount >= 2);
        const isTextureArray =
            !useMultiview && (typeof subImage.imageIndex === "number" || (subImage.imageIndex !== null && (this.layerWrapper.isMultiview || this.layerWrapper._isTextureArray)));
        const layerIndex = typeof subImage.imageIndex === "number" ? subImage.imageIndex : 0;

        let target = current?.target;
        if (
            !current ||
            !target ||
            // The application disposed the target directly.
            !target.renderTarget ||
            target.getRenderWidth() !== colorTextureWidth ||
            target.getRenderHeight() !== colorTextureHeight ||
            current.hasDepthStencil !== hasDepthStencil ||
            current.isMultiview !== useMultiview ||
            current.isTextureArray !== isTextureArray
        ) {
            target = this._createRenderTargetTexture(
                colorTextureWidth,
                colorTextureHeight,
                null,
                subImage.colorTexture,
                depthStencilTexture,
                useMultiview,
                isTextureArray,
                layerIndex
            );

            this._targetsByEye.set(eye, { target, hasDepthStencil, isMultiview: useMultiview, isTextureArray });
            if (current) {
                this._destroyRenderTargetTexture(current.target);
            }
            this._framebufferDimensions = {
                framebufferWidth: colorTextureWidth,
                framebufferHeight: colorTextureHeight,
            };
            this.onRenderTargetTextureCreatedObservable.notifyObservers({ texture: target, eye });
        } else {
            // Same size: the runtime may hand out another image of its swapchain, so the target follows this frame's textures.
            this._updateRenderTargetTexture(target, subImage.colorTexture, depthStencilTexture, useMultiview, isTextureArray, layerIndex);
        }

        this._lastSubImages.set(eye, subImage);
        return target;
    }

    public override dispose(): void {
        this._targetsByEye.clear();
        this._lastSubImages.clear();
        super.dispose();
    }
    private _getSubImageForEye(eye?: XREye): Nullable<XRWebGLSubImage> {
        const currentFrame = this._xrSessionManager.currentFrame;
        if (currentFrame) {
            return this._xrWebGLBinding.getSubImage(this._compositionLayer, currentFrame, eye);
        }
        return null;
    }
    public getRenderTargetTextureForEye(eye?: XREye): Nullable<RenderTargetTexture> {
        const subImage = this._getSubImageForEye(eye);
        if (subImage) {
            return this._getRenderTargetForSubImage(subImage, eye);
        }
        return null;
    }
    public getRenderTargetTextureForView(view?: XRView): Nullable<RenderTargetTexture> {
        return this.getRenderTargetTextureForEye(view?.eye);
    }

    protected _setViewportForSubImage(viewport: Viewport, subImage: XRWebGLSubImage) {
        const textureWidth = subImage.colorTextureWidth ?? subImage.textureWidth;
        const textureHeight = subImage.colorTextureHeight ?? subImage.textureHeight;
        const xrViewport = subImage.viewport;
        viewport.x = xrViewport.x / textureWidth;
        viewport.y = xrViewport.y / textureHeight;
        viewport.width = xrViewport.width / textureWidth;
        viewport.height = xrViewport.height / textureHeight;
    }

    public trySetViewportForView(viewport: Viewport, view: XRView): boolean {
        const subImage = this._lastSubImages.get(view.eye) || this._getSubImageForEye(view.eye);
        if (subImage) {
            this._setViewportForSubImage(viewport, subImage);
            return true;
        }
        return false;
    }
}
