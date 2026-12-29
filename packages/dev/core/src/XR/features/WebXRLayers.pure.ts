/** This file must only contain pure code and pure imports */

import { WebXRFeatureName, WebXRFeaturesManager } from "../webXRFeaturesManager";
import { type WebXRSessionManager } from "../webXRSessionManager";
import { WebXRAbstractFeature } from "./WebXRAbstractFeature";
import { type WebXRLayerWrapper, type WebXRSupportedLayerType } from "../webXRLayerWrapper";
import { type WebXRLayerRenderTargetTextureProvider } from "../webXRRenderTargetTextureProvider";
import { WebXRWebGLLayerWrapper } from "../webXRWebGLLayer";
import { WebXRProjectionLayerWrapper, DefaultXRProjectionLayerInit } from "./Layers/WebXRProjectionLayer";
import {
    WebXRCompositionLayerRenderTargetTextureProvider,
    WebXRCompositionLayerWrapper,
    WebXRCubeLayerWrapper,
    WebXRMediaLayerWrapper,
    WebXRSpatialLayerWrapper,
    type WebXRSpatialLayer,
    type WebXRSpatialLayerType,
} from "./Layers/WebXRCompositionLayer";
import { WebXRWebGPUProjectionLayerWrapper, CreateDefaultXRGPUProjectionLayerInit } from "./Layers/WebXRWebGPUProjectionLayer";
import { WebXRWebGPUCompositionLayerRenderTargetTextureProvider } from "./Layers/WebXRWebGPUCompositionLayer";
import { IsWebGPUXRSupported, WebXRGraphicsBindingType } from "../webXRGraphicsBinding";
import { type ThinTexture } from "../../Materials/Textures/thinTexture";
import { type RenderTargetTexture } from "../../Materials/Textures/renderTargetTexture.pure";
import { type DynamicTexture } from "../../Materials/Textures/dynamicTexture.pure";
import { Color4 } from "../../Maths/math.color.pure";
import { type LensFlareSystem } from "../../LensFlares/lensFlareSystem";
import { Logger } from "../../Misc/logger";
import { type Nullable } from "../../types";
import { type Observer } from "../../Misc/observable.pure";
import { type Scene } from "../../scene.pure";
import { TransformNode } from "../../Meshes/transformNode.pure";
import { Quaternion } from "../../Maths/math.vector.pure";
import { type BaseTexture } from "../../Materials/Textures/baseTexture";
import { TextureUsage } from "../../Engines/WebGPU/webgpuConstants";
import { type WebXRFallbackLayerWrapper, type IWebXRFallbackLayerDimensions } from "./Layers/WebXRFallbackLayer";

export { WebXRCompositionLayerWrapper, WebXRCubeLayerWrapper, WebXRMediaLayerWrapper, WebXRSpatialLayerWrapper } from "./Layers/WebXRCompositionLayer";
export type { WebXRSpatialLayer, WebXRSpatialLayerType } from "./Layers/WebXRCompositionLayer";
export type { IWebXRFallbackLayerDimensions, WebXRFallbackLayerWrapper } from "./Layers/WebXRFallbackLayer";

const DefaultXRWebGLLayerInit: XRWebGLLayerInit = {};
const WebGPUQuadLayerCreateWarning =
    "WebGPU XR quad layers are unavailable because XRGPUBinding.createQuadLayer is not supported; the requested quad layer was skipped and projection rendering remains active.";
const WebGPUQuadLayerSubImageWarning =
    "WebGPU XR quad layers are unavailable because XRGPUBinding.getSubImage is not supported; the requested quad layer was skipped and projection rendering remains active.";

type WebXRGraphicsLayerInit = XRLayerInit & { textureType?: XRTextureType };
type WebXRGPUGraphicsLayerInit = XRGPULayerInit;

function GetRenderableLayerTextureUsage(textureUsage: GPUTextureUsageFlags | undefined): GPUTextureUsageFlags {
    // Match Web IDL's [EnforceRange] unsigned long conversion before combining the flags.
    const usage = Math.trunc(textureUsage ?? 0);
    if (!Number.isFinite(usage) || usage < 0 || usage > 0xffffffff) {
        throw new TypeError("WebXR textureUsage must be within the unsigned 32-bit range.");
    }
    return (usage | TextureUsage.RenderAttachment) >>> 0;
}

/**
 * Configuration options of the layers feature
 */
export interface IWebXRLayersOptions {
    /**
     * Whether to try initializing the base projection layer as a multiview render target, if multiview is supported.
     * Defaults to false.
     */
    preferMultiviewOnInit?: boolean;

    /**
     * Optional configuration for the base projection layer. On WebGPU, textureUsage adds usages
     * (for example GPUTextureUsage.TEXTURE_BINDING) to GPUTextureUsage.RENDER_ATTACHMENT, which is always
     * kept because Babylon renders into the layer. Both the color and depth/stencil formats must support
     * the requested usages; for example, depth24plus-stencil8 does not support STORAGE_BINDING.
     */
    projectionLayerInit?: Partial<XRProjectionLayerInit> & Pick<XRGPUProjectionLayerInit, "textureUsage">;
}

/**
 * Common options for creating a graphics-backed WebXR composition layer.
 * @typeParam TWebGLInit the WebGL layer initialization dictionary
 * @typeParam TWebGPUInit the WebGPU layer initialization dictionary
 */
export interface IWebXRCompositionLayerCreationOptions<TWebGLInit, TWebGPUInit> {
    /**
     * Initialization values shared with the WebGL Layers API.
     * Babylon supplies the current reference space and projection-layer pixel dimensions when omitted.
     */
    layerInit?: Partial<TWebGLInit>;
    /**
     * WebGPU-specific initialization overrides.
     * Shared spatial and layout values are copied from `layerInit` before these overrides are applied.
     * Babylon adds GPUTextureUsage.RENDER_ATTACHMENT for layers it renders into. For cube layers, the caller
     * populates the faces and an explicit `textureUsage` is passed through (for example, COPY_DST for uploads).
     */
    gpuLayerInit?: Partial<TWebGPUInit>;
    /**
     * A Babylon node whose world position and rotation will be synchronized with the layer.
     * Babylon creates and owns a node when this is omitted.
     */
    transformNode?: TransformNode;
    /**
     * Uses a Babylon mesh when the requested native layer factory is unavailable.
     * Import `@babylonjs/core/XR/features/WebXRLayersFallback` to enable this optional fallback.
     * Fallback is disabled by default.
     */
    fallbackMode?: "none" | "mesh";
    /**
     * A texture to display on the fallback mesh.
     * Required when `fallbackMode` is `"mesh"`.
     */
    fallbackTexture?: BaseTexture;
}

/**
 * Common options for creating an XRMediaBinding layer.
 * @typeParam InitT the media layer initialization dictionary
 */
export interface IWebXRMediaLayerCreationOptions<InitT> {
    /**
     * Initialization values for the media layer.
     * Babylon supplies the current reference space when omitted.
     */
    layerInit?: Partial<InitT>;
    /**
     * A Babylon node whose world position and rotation will be synchronized with the layer.
     * Babylon creates and owns a node when this is omitted.
     */
    transformNode?: TransformNode;
    /**
     * Uses a Babylon mesh and VideoTexture when XRMediaBinding is unavailable.
     * Import `@babylonjs/core/XR/features/WebXRLayersFallback` to enable this optional fallback.
     * Fallback is disabled by default.
     */
    fallbackMode?: "none" | "mesh";
}

/**
 * Selects whether a layer is created from a graphics binding or directly from a media element.
 */
export type WebXRLayerSource = "graphics" | "media";

/**
 * The result of creating a spatial WebXR layer.
 * Native wrappers expose an XR composition layer, while fallback wrappers expose a Babylon mesh.
 * @typeParam LayerT the native layer type
 */
export type WebXRLayerCreationResult<LayerT extends WebXRSpatialLayer, LayerTypeT extends WebXRSpatialLayerType = WebXRSpatialLayerType> =
    WebXRSpatialLayerWrapper<LayerT, LayerTypeT> | WebXRFallbackLayerWrapper;

/**
 * Data supplied to an optional WebXR mesh-fallback implementation.
 * @internal
 */
export interface IWebXRFallbackLayerCreationContext {
    scene: WebXRSessionManager["scene"];
    isWebGPU: boolean;
    layerType: WebXRSpatialLayerType;
    transformNode: TransformNode;
    ownsTransformNode: boolean;
    dimensions: IWebXRFallbackLayerDimensions;
    worldScalingFactor: number;
    texture?: BaseTexture;
    video?: HTMLVideoElement;
}

let _FallbackLayerFactory: Nullable<(context: IWebXRFallbackLayerCreationContext) => Nullable<WebXRFallbackLayerWrapper>> = null;

/**
 * Registers the optional mesh-fallback implementation without making its rendering dependencies part of projection-only bundles.
 * @param factory creates a fallback wrapper
 * @internal
 */
export function _RegisterWebXRFallbackLayerFactory(factory: (context: IWebXRFallbackLayerCreationContext) => Nullable<WebXRFallbackLayerWrapper>): void {
    _FallbackLayerFactory = factory;
}

/**
 * Exposes the WebXR Layers API.
 */
export class WebXRLayers extends WebXRAbstractFeature {
    /**
     * The module's name
     */
    public static readonly Name = WebXRFeatureName.LAYERS;
    /**
     * The (Babylon) version of this module.
     * This is an integer representing the implementation version.
     * This number does not correspond to the WebXR specs version
     */
    public static readonly Version = 1;
    /**
     * Already-created layers
     */
    private _existingLayers: WebXRLayerWrapper<WebXRSupportedLayerType>[] = [];
    private _fallbackLayers: WebXRFallbackLayerWrapper[] = [];

    private _glContext: WebGLRenderingContext | WebGL2RenderingContext;
    private _xrWebGLBinding: XRWebGLBinding;
    private _isWebGPU = false;
    private _xrGPUBinding?: XRGPUBinding;
    private _xrMediaBinding?: XRMediaBinding;
    private _isMultiviewEnabled = false;
    private _projectionLayerInitialized = false;

    private _compositionLayerTextureMapping: WeakMap<XRCompositionLayer, ThinTexture> = new WeakMap();
    private _layerToRTTProviderMapping: WeakMap<XRCompositionLayer, WebXRLayerRenderTargetTextureProvider<WebXRSupportedLayerType>> = new WeakMap();
    private _layerCleanupFunctions = new WeakMap<WebXRLayerWrapper<WebXRSupportedLayerType>, () => void>();
    /**
     * Removals the session has not accepted yet: the layer stays tracked (and rendered, if it was) until it does. A removal is
     * here only while it is the latest edit of its layer: adding the layer again supersedes it, see {@link _pendingAdditions}.
     */
    private _pendingRemovals = new Map<WebXRLayerWrapper<WebXRSupportedLayerType>, { dispose: boolean }>();
    /**
     * The additions the session has not accepted or rejected yet, while each is the latest edit of its layer. The render
     * state edits of a layer apply in order, and each one updates the layer's tracking only while no later edit of the same
     * layer supersedes it: a removal followed by an addition in the same turn leaves the layer tracked, whatever order the
     * session settles them in.
     */
    private _pendingAdditions = new Map<WebXRLayerWrapper<WebXRSupportedLayerType>, object>();
    /**
     * The latest addition of each layer while the session has not settled it, whether or not a removal requested since
     * supersedes it: only that addition arms the layer's entry in {@link _additionsNotInEffect}.
     */
    private _latestAdditions = new Map<WebXRLayerWrapper<WebXRSupportedLayerType>, object>();
    /**
     * Composition layers tracked (and counted) whose addition is not in effect yet, with the XR frame (and its timestamp) in
     * which the session accepted it, or null while the request is queued or pending. The runtime rejects sub-image requests
     * for a layer that the render state in effect does not hold, so frames leave these alone until it does.
     */
    private _additionsNotInEffect = new Map<WebXRLayerWrapper<WebXRSupportedLayerType>, Nullable<{ frame: Nullable<XRFrame>; timestamp: number }>>();
    /** The layers this feature's factories created, which it releases when it is detached unless the app took them over. */
    private _ownedLayers = new WeakSet<WebXRLayerWrapper<WebXRSupportedLayerType>>();
    /**
     * Layers the app took over (the session accepted their removal without disposal, or the feature stopped tracking them
     * without disposing them) and that no addition the session accepted has made this feature's to release again. Kept apart
     * from the pending edits: adding such a layer again tracks it at once, but until the session accepts that addition the
     * layer is still the app's, whatever stops tracking it meanwhile.
     */
    private _keptByApp = new WeakSet<WebXRLayerWrapper<WebXRSupportedLayerType>>();
    /** Counts the detaches: a request made before a detach no longer decides anything about its layer once it settles. */
    private _detachCount = 0;
    /**
     * Owned layers whose addition the session rejected: not among this feature's layers or its layer count, but still
     * released when the feature is detached. Adding one again or removing it takes it out. The app can still put one in the
     * render state through the session manager, so removing or detaching one takes it out of the render state first.
     */
    private _rejectedLayers: WebXRLayerWrapper<WebXRSupportedLayerType>[] = [];

    constructor(
        _xrSessionManager: WebXRSessionManager,
        private readonly _options: IWebXRLayersOptions = {}
    ) {
        super(_xrSessionManager);
        this.xrNativeFeatureName = "layers";
    }

    /**
     * Whether the active XR session exposes its compositor layer limit.
     */
    public get isMaxRenderLayersSupported(): boolean {
        return this.maxRenderLayers !== null;
    }

    /**
     * Gets the maximum number of native layers accepted in the active session's render-state `layers` array.
     * The projection layer counts toward this limit. Fallback mesh layers do not.
     * @returns The native layer limit, or `null` when the runtime does not expose it.
     * @see https://playground.babylonjs.com/#TODARD#0
     */
    public get maxRenderLayers(): Nullable<number> {
        const maxRenderLayers = this._xrSessionManager.session?.maxRenderLayers;
        return typeof maxRenderLayers === "number" ? maxRenderLayers : null;
    }

    /**
     * Attach this feature.
     * Will usually be called by the features manager.
     *
     * @returns true if successful.
     */
    protected override _canAttachWithoutNativeFeatureGrant(): boolean {
        // Runtimes such as visionOS Safari expose XRGPUBinding projection layers without recognizing or
        // listing the "layers" feature descriptor in session.enabledFeatures.
        return Boolean(this._xrSessionManager.scene.getEngine().isWebGPU && IsWebGPUXRSupported());
    }

    public override attach(): boolean {
        if (this.isDisposed || this.attached) {
            return false;
        }
        const engine = this._xrSessionManager.scene.getEngine();
        const isWebGPU = engine.isWebGPU;
        if (
            !this._xrSessionManager.isNative &&
            !this._canAttachWithoutNativeFeatureGrant() &&
            this.xrNativeFeatureName &&
            this._xrSessionManager.enabledFeatures &&
            this._xrSessionManager.enabledFeatures.indexOf(this.xrNativeFeatureName) === -1
        ) {
            return false;
        }

        const webGPUProjectionTextureUsage = isWebGPU ? GetRenderableLayerTextureUsage(this._options.projectionLayerInit?.textureUsage) : undefined;

        if (!super.attach()) {
            return false;
        }

        this._existingLayers.length = 0;
        this._isWebGPU = isWebGPU;

        if (this._isWebGPU) {
            const binding = this._xrSessionManager._getGraphicsBinding();
            if (binding.bindingType !== WebXRGraphicsBindingType.WebGPU) {
                throw new Error("Expected a WebGPU graphics binding for a WebGPU engine.");
            }
            this._xrGPUBinding = binding.binding;
            // Multiview is not yet supported on the WebGPU XR path; force single-view (two sub-images).
            this._isMultiviewEnabled = false;
            this._createWebGPUProjectionLayer(webGPUProjectionTextureUsage);
        } else {
            const binding = this._xrSessionManager._getGraphicsBinding();
            if (binding.bindingType !== WebXRGraphicsBindingType.WebGL) {
                throw new Error("Expected a WebGL graphics binding for a WebGL engine.");
            }
            this._glContext = binding.context;
            this._xrWebGLBinding = binding.binding;

            const projectionLayerInit = { ...DefaultXRProjectionLayerInit, ...this._options.projectionLayerInit };
            delete projectionLayerInit.textureUsage;
            this._isMultiviewEnabled = this._options.preferMultiviewOnInit && engine.getCaps().multiview;
            this.createProjectionLayer(projectionLayerInit /*, projectionLayerMultiview*/);
        }
        this._projectionLayerInitialized = true;
        // The features manager detaches features when the session ends, but its observer is cleared when the session
        // manager is disposed; the session cleanup runs either way.
        this._addNewAttachObserver(this._xrSessionManager._onSessionCleanupObservable, () => this.detach());
        this._addNewAttachObserver(this._xrSessionManager.onXRReferenceSpaceChanged, (referenceSpace) => {
            for (const layer of this._existingLayers) {
                if (layer instanceof WebXRSpatialLayerWrapper && layer.usesSessionReferenceSpace) {
                    layer.layer.space = referenceSpace;
                }
            }
        });

        return true;
    }

    public override detach(): boolean {
        if (!super.detach()) {
            return false;
        }
        if (this._xrSessionManager.inXRSession) {
            // Take the composition layers of this feature out of the render state; the session manager disposes them once
            // the session stops using them. Projection layers stay: the session keeps rendering through them until they
            // are replaced or the session ends.
            // A layer whose addition was rejected is taken out as well: the app can have put it in the render state itself
            // since (the edit leaves the render state alone if none of them is there).
            const retiring: XRLayer[] = [];
            for (const tracked of [this._existingLayers, this._rejectedLayers]) {
                for (const wrappedLayer of tracked) {
                    if (wrappedLayer.layerType !== "XRProjectionLayer") {
                        retiring.push(wrappedLayer.layer);
                    }
                }
            }
            this._editRenderStateLayers((layer) => retiring.includes(layer));
        }
        for (const tracked of [this._existingLayers, this._rejectedLayers]) {
            for (const layer of tracked) {
                // A layer the app asked to remove without disposing it is the app's from now on. So is a layer it took over
                // earlier and added again, while the session has not accepted that addition: the last edit the session
                // accepted decides, unless a removal requested since asks otherwise.
                const pendingRemoval = this._pendingRemovals.get(layer);
                this._releaseLayer(layer, pendingRemoval ? pendingRemoval.dispose : !this._keptByApp.has(layer));
            }
            tracked.length = 0;
        }
        this._detachCount++;
        this._pendingRemovals.clear();
        this._pendingAdditions.clear();
        this._latestAdditions.clear();
        this._additionsNotInEffect.clear();
        for (const layer of this._fallbackLayers) {
            layer.dispose();
        }
        this._fallbackLayers.length = 0;
        this._xrMediaBinding = undefined;
        this._projectionLayerInitialized = false;
        return true;
    }

    /**
     * Creates a new XRWebGLLayer.
     * @param params an object providing configuration options for the new XRWebGLLayer
     * @returns the XRWebGLLayer
     */
    public createXRWebGLLayer(params = DefaultXRWebGLLayerInit): WebXRWebGLLayerWrapper {
        const layer = new XRWebGLLayer(this._xrSessionManager.session, this._glContext, params);
        return new WebXRWebGLLayerWrapper(layer);
    }

    private _validateLayerInit(params: XRProjectionLayerInit | WebXRGraphicsLayerInit, multiview = this._isMultiviewEnabled, allowTextureArrayWithoutMultiview = false): void {
        // check if we are in session
        if (!this._xrSessionManager.inXRSession) {
            throw new Error("Cannot create a layer outside of a WebXR session. Make sure the session has started before creating layers.");
        }
        if (multiview && params.textureType !== "texture-array") {
            throw new Error("Projection layers can only be made multiview if they use texture arrays. Set the textureType parameter to 'texture-array'.");
        }

        // TODO (rgerd): Support RTT's that are bound to sub-images in the texture array.
        if (!multiview && params.textureType === "texture-array" && !allowTextureArrayWithoutMultiview) {
            throw new Error("We currently only support multiview rendering when the textureType parameter is set to 'texture-array'.");
        }
    }

    private _extendXRLayerInit<T extends XRProjectionLayerInit | WebXRGraphicsLayerInit>(params: T, multiview = this._isMultiviewEnabled): T {
        if (multiview) {
            params.textureType = "texture-array";
        }
        return params;
    }

    private _getProjectionLayerDimensions(): { width: number; height: number } {
        const projectionLayer = this._existingLayers.find((layer) => layer.layerType === "XRProjectionLayer");
        if (!projectionLayer) {
            throw new Error("A projection layer must be created before adding WebXR composition layers.");
        }
        return {
            width: projectionLayer.getWidth(),
            height: projectionLayer.getHeight(),
        };
    }

    private _createTransformNode(
        layerType: WebXRSpatialLayerType,
        transformNode: TransformNode | undefined,
        transform?: XRRigidTransform,
        orientation?: DOMPointReadOnly
    ): { node: TransformNode; ownsNode: boolean } {
        if (transformNode) {
            return { node: transformNode, ownsNode: false };
        }

        const node = new TransformNode(`WebXR ${layerType}`, this._xrSessionManager.scene);
        node.rotationQuaternion = new Quaternion();
        const sourcePosition = transform?.position;
        const sourceOrientation = transform?.orientation ?? orientation;
        if (sourcePosition) {
            const worldScalingFactor = this._xrSessionManager.worldScalingFactor;
            node.position.set(sourcePosition.x * worldScalingFactor, sourcePosition.y * worldScalingFactor, sourcePosition.z * worldScalingFactor);
        }
        if (sourceOrientation) {
            node.rotationQuaternion.set(sourceOrientation.x, sourceOrientation.y, sourceOrientation.z, sourceOrientation.w);
        }
        if (!this._xrSessionManager.scene.useRightHandedSystem) {
            node.position.z *= -1;
            node.rotationQuaternion.z *= -1;
            node.rotationQuaternion.w *= -1;
        }
        return { node, ownsNode: true };
    }

    private _createFallbackLayer(
        layerType: WebXRSpatialLayerType,
        transformNode: TransformNode | undefined,
        transform: XRRigidTransform | undefined,
        orientation: DOMPointReadOnly | undefined,
        dimensions: IWebXRFallbackLayerDimensions,
        texture?: BaseTexture,
        video?: HTMLVideoElement
    ): Nullable<WebXRFallbackLayerWrapper> {
        if (!_FallbackLayerFactory) {
            Logger.Warn("WebXR mesh fallbacks require importing `@babylonjs/core/XR/features/WebXRLayersFallback`.");
            return null;
        }

        const transformInfo = this._createTransformNode(layerType, transformNode, transform, orientation);
        const wrapper = _FallbackLayerFactory({
            scene: this._xrSessionManager.scene,
            isWebGPU: this._isWebGPU,
            layerType,
            transformNode: transformInfo.node,
            ownsTransformNode: transformInfo.ownsNode,
            dimensions,
            worldScalingFactor: this._xrSessionManager.worldScalingFactor,
            texture,
            video,
        });
        if (wrapper) {
            this._fallbackLayers.push(wrapper);
        } else if (transformInfo.ownsNode) {
            transformInfo.node.dispose();
        }
        return wrapper;
    }

    private _createGraphicsLayer<
        LayerT extends WebXRSpatialLayer,
        LayerTypeT extends WebXRSpatialLayerType,
        TWebGLInit extends WebXRGraphicsLayerInit,
        TWebGPUInit extends WebXRGPUGraphicsLayerInit,
    >(
        layerType: LayerTypeT,
        factoryName: string,
        factorySupported: boolean,
        options: IWebXRCompositionLayerCreationOptions<TWebGLInit, TWebGPUInit>,
        createWebGLLayer: (binding: XRWebGLBinding, init: TWebGLInit) => LayerT,
        createWebGPULayer: (binding: XRGPUBinding, init: TWebGPUInit) => LayerT,
        copyWebGPUSpecificInit: (webGLInit: TWebGLInit, webGPUInit: TWebGPUInit) => void
    ): Nullable<WebXRSpatialLayerWrapper<LayerT, LayerTypeT>> {
        if (!this._xrSessionManager.inXRSession) {
            throw new Error("Cannot create a layer outside of a WebXR session. Make sure the session has started before creating layers.");
        }
        if (!factorySupported) {
            if (options.fallbackMode !== "mesh") {
                Logger.Warn(`${layerType} is unavailable because ${factoryName} is not supported; the requested layer was skipped and projection rendering remains active.`);
            }
            return null;
        }
        if (this._isWebGPU && typeof this._xrGPUBinding?.getSubImage !== "function") {
            if (options.fallbackMode !== "mesh") {
                Logger.Warn(
                    `${layerType} is unavailable because XRGPUBinding.getSubImage is not supported; the requested layer was skipped and projection rendering remains active.`
                );
            }
            return null;
        }

        this._validateLayerCount(this._renderStateLayerCount + 1);
        const dimensions = this._getProjectionLayerDimensions();
        const defaultViewPixelWidth = layerType === "XRCubeLayer" ? Math.min(dimensions.width, dimensions.height) : dimensions.width;
        const defaultViewPixelHeight = layerType === "XRCubeLayer" ? defaultViewPixelWidth : dimensions.height;
        const populatedParams = {
            space: this._xrSessionManager.referenceSpace,
            viewPixelWidth: defaultViewPixelWidth,
            viewPixelHeight: defaultViewPixelHeight,
            clearOnAccess: true,
            textureType: "texture",
            layout: "mono",
            ...options.layerInit,
        } as TWebGLInit;
        if (layerType === "XRCubeLayer" && populatedParams.viewPixelWidth !== populatedParams.viewPixelHeight) {
            throw new Error("WebXR cube layer faces must have equal pixel width and height.");
        }
        this._validateLayerInit(populatedParams, false, layerType === "XRCubeLayer");

        let layer: LayerT;
        let effectiveParams: TWebGLInit | TWebGPUInit = populatedParams;
        let depthStencilFormat: GPUTextureFormat | undefined;
        if (this._isWebGPU) {
            const binding = this._xrGPUBinding!;
            const gpuParams = {
                colorFormat: binding.getPreferredColorFormat(),
                textureUsage: TextureUsage.RenderAttachment,
                space: populatedParams.space,
                viewPixelWidth: populatedParams.viewPixelWidth,
                viewPixelHeight: populatedParams.viewPixelHeight,
                layout: populatedParams.layout,
                mipLevels: populatedParams.mipLevels,
                isStatic: populatedParams.isStatic,
            } as TWebGPUInit;
            copyWebGPUSpecificInit(populatedParams, gpuParams);
            Object.assign(gpuParams, options.gpuLayerInit);
            if (layerType !== "XRCubeLayer") {
                gpuParams.textureUsage = GetRenderableLayerTextureUsage(gpuParams.textureUsage);
            }
            if (layerType === "XRCubeLayer" && gpuParams.viewPixelWidth !== gpuParams.viewPixelHeight) {
                throw new Error("WebXR cube layer faces must have equal pixel width and height.");
            }
            effectiveParams = gpuParams;
            depthStencilFormat = gpuParams.depthStencilFormat;
            layer = createWebGPULayer(binding, gpuParams);
        } else {
            layer = createWebGLLayer(this._xrWebGLBinding, populatedParams);
        }

        const transform = "transform" in effectiveParams ? (effectiveParams.transform as XRRigidTransform | undefined) : undefined;
        const orientation = "orientation" in effectiveParams ? (effectiveParams.orientation as DOMPointReadOnly | undefined) : undefined;
        const usesSessionReferenceSpace = options.layerInit?.space === undefined && (!this._isWebGPU || options.gpuLayerInit?.space === undefined);
        const transformInfo = this._createTransformNode(layerType, options.transformNode, transform, orientation);
        let wrapper: WebXRSpatialLayerWrapper<LayerT, LayerTypeT>;
        if (layerType === "XRCubeLayer") {
            wrapper = new WebXRCubeLayerWrapper(
                () => effectiveParams.viewPixelWidth,
                () => effectiveParams.viewPixelHeight,
                layer as XRCubeLayer,
                !!effectiveParams.isStatic,
                usesSessionReferenceSpace,
                this._isWebGPU ? this._xrGPUBinding! : this._xrWebGLBinding,
                transformInfo.node,
                transformInfo.ownsNode
            ) as unknown as WebXRSpatialLayerWrapper<LayerT, LayerTypeT>;
        } else if (this._isWebGPU) {
            const binding = this._xrGPUBinding!;
            wrapper = new WebXRSpatialLayerWrapper(
                () => effectiveParams.viewPixelWidth,
                () => effectiveParams.viewPixelHeight,
                layer,
                layerType,
                false,
                !!effectiveParams.isStatic,
                usesSessionReferenceSpace,
                (sessionManager) => new WebXRWebGPUCompositionLayerRenderTargetTextureProvider(sessionManager, binding, wrapper, depthStencilFormat),
                transformInfo.node,
                transformInfo.ownsNode
            );
        } else {
            wrapper = new WebXRSpatialLayerWrapper(
                () => effectiveParams.viewPixelWidth,
                () => effectiveParams.viewPixelHeight,
                layer,
                layerType,
                false,
                !!effectiveParams.isStatic,
                usesSessionReferenceSpace,
                (sessionManager) => new WebXRCompositionLayerRenderTargetTextureProvider(sessionManager, this._xrWebGLBinding, wrapper),
                transformInfo.node,
                transformInfo.ownsNode
            );
        }

        if (wrapper.usesRenderTargetProvider) {
            const rttProvider = wrapper.createRenderTargetTextureProvider(this._xrSessionManager);
            this._layerToRTTProviderMapping.set(layer, rttProvider);
        }
        this._ownedLayers.add(wrapper);
        this.addXRSessionLayer(wrapper);
        return wrapper;
    }

    private _createMediaLayer<
        LayerT extends XRQuadLayer | XRCylinderLayer | XREquirectLayer,
        LayerTypeT extends Exclude<WebXRSpatialLayerType, "XRCubeLayer">,
        InitT extends XRMediaLayerInit & { transform?: XRRigidTransform },
    >(
        layerType: LayerTypeT,
        factoryName: string,
        video: HTMLVideoElement,
        options: IWebXRMediaLayerCreationOptions<InitT>,
        createLayer: (binding: XRMediaBinding, video: HTMLVideoElement, init: InitT) => LayerT
    ): Nullable<WebXRMediaLayerWrapper<LayerT, LayerTypeT>> {
        if (!this._xrSessionManager.inXRSession) {
            throw new Error("Cannot create a layer outside of a WebXR session. Make sure the session has started before creating layers.");
        }
        if (typeof XRMediaBinding === "undefined") {
            if (options.fallbackMode !== "mesh") {
                Logger.Warn(`${layerType} media layers are unavailable because XRMediaBinding is not supported; the requested layer was skipped.`);
            }
            return null;
        }

        this._xrMediaBinding ??= new XRMediaBinding(this._xrSessionManager.session);
        const mediaBinding = this._xrMediaBinding;
        const factory = mediaBinding[factoryName as "createQuadLayer" | "createCylinderLayer" | "createEquirectLayer"];
        if (typeof factory !== "function") {
            if (options.fallbackMode !== "mesh") {
                Logger.Warn(`${layerType} media layers are unavailable because XRMediaBinding.${factoryName} is not supported; the requested layer was skipped.`);
            }
            return null;
        }

        this._validateLayerCount(this._renderStateLayerCount + 1);
        const populatedParams = {
            space: this._xrSessionManager.referenceSpace,
            layout: "mono",
            ...options.layerInit,
        } as InitT;
        const layer = createLayer(mediaBinding, video, populatedParams);
        const transform = "transform" in populatedParams ? populatedParams.transform : undefined;
        const transformInfo = this._createTransformNode(layerType, options.transformNode, transform);
        const wrapper = new WebXRMediaLayerWrapper(
            () => video.videoWidth,
            () => video.videoHeight,
            layer,
            layerType,
            transformInfo.node,
            transformInfo.ownsNode,
            options.layerInit?.space === undefined
        );
        this._ownedLayers.add(wrapper);
        this.addXRSessionLayer(wrapper);
        return wrapper;
    }

    /**
     * Creates a new XRProjectionLayer.
     * @param params an object providing configuration options for the new XRProjectionLayer.
     * @param multiview whether the projection layer should render with multiview. Will be tru automatically if the extension initialized with multiview.
     * @returns the projection layer
     */
    public createProjectionLayer(params = DefaultXRProjectionLayerInit, multiview = this._isMultiviewEnabled): WebXRProjectionLayerWrapper {
        const extendedParams = this._extendXRLayerInit(params, multiview);
        this._validateLayerInit(extendedParams, multiview);
        this._validateLayerCount(this._renderStateLayerCount + 1);

        const projLayer = this._xrWebGLBinding.createProjectionLayer(extendedParams);
        const effectiveMultiview = multiview && !(typeof projLayer.textureArrayLength === "number" && projLayer.textureArrayLength < 2);
        if (!this._projectionLayerInitialized && !effectiveMultiview) {
            this._isMultiviewEnabled = false;
        }
        const layer = new WebXRProjectionLayerWrapper(projLayer, effectiveMultiview, this._xrWebGLBinding, extendedParams.textureType === "texture-array");
        this._ownedLayers.add(layer);
        // The projection layer of an attach is not returned to anyone: if the session rejects it, release it now.
        this._addXRSessionLayer(layer, !this._projectionLayerInitialized);
        return layer;
    }

    /**
     * Creates the base projection layer for the WebGPU (XRGPUBinding) backend.
     * Single-view only for now (multiview is deferred); the color format is the binding's preferred format.
     * @param textureUsage optional pre-validated texture usage mask for the projection layer
     * @returns the WebGPU projection layer wrapper
     */
    private _createWebGPUProjectionLayer(textureUsage?: GPUTextureUsageFlags): WebXRWebGPUProjectionLayerWrapper {
        if (!this._xrSessionManager.inXRSession) {
            throw new Error("Cannot create a layer outside of a WebXR session. Make sure the session has started before creating layers.");
        }
        this._validateLayerCount(this._renderStateLayerCount + 1);
        const binding = this._xrGPUBinding!;
        const init = CreateDefaultXRGPUProjectionLayerInit(binding.getPreferredColorFormat());
        init.scaleFactor = this._options.projectionLayerInit?.scaleFactor ?? init.scaleFactor;
        init.textureUsage = textureUsage ?? GetRenderableLayerTextureUsage(this._options.projectionLayerInit?.textureUsage);
        const projLayer = binding.createProjectionLayer(init);
        const layer = new WebXRWebGPUProjectionLayerWrapper(projLayer, false, binding, init.depthStencilFormat);
        this._ownedLayers.add(layer);
        this._addXRSessionLayer(layer, !this._projectionLayerInitialized);
        return layer;
    }

    /**
     * Creates a graphics-backed quad layer and adds it to the current XR session.
     * @param options initialization and transform-node options for the layer
     * @returns the created layer wrapper, or `null` when the active graphics binding does not support quad layers
     */
    public createQuadLayer(
        options: IWebXRCompositionLayerCreationOptions<XRQuadLayerInit, XRGPUQuadLayerInit> = {}
    ): Nullable<WebXRLayerCreationResult<XRQuadLayer, "XRQuadLayer">> {
        const factorySupported = this._isWebGPU ? typeof this._xrGPUBinding?.createQuadLayer === "function" : typeof this._xrWebGLBinding.createQuadLayer === "function";
        const factoryName = this._isWebGPU ? "XRGPUBinding.createQuadLayer" : "XRWebGLBinding.createQuadLayer";
        const nativeLayer = this._createGraphicsLayer(
            "XRQuadLayer",
            factoryName,
            factorySupported,
            options,
            (binding, init) => binding.createQuadLayer(init),
            (binding, init) => binding.createQuadLayer(init),
            (webGLInit, webGPUInit) => {
                webGPUInit.transform = webGLInit.transform;
                webGPUInit.width = webGLInit.width;
                webGPUInit.height = webGLInit.height;
            }
        );
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer(
            "XRQuadLayer",
            options.transformNode,
            options.layerInit?.transform,
            undefined,
            { width: options.layerInit?.width, height: options.layerInit?.height },
            options.fallbackTexture
        );
    }

    /**
     * Creates a graphics-backed cylinder layer and adds it to the current XR session.
     * @param options initialization and transform-node options for the layer
     * @returns the created layer wrapper, or `null` when the active graphics binding does not support cylinder layers
     */
    public createCylinderLayer(
        options: IWebXRCompositionLayerCreationOptions<XRCylinderLayerInit, XRGPUCylinderLayerInit> = {}
    ): Nullable<WebXRLayerCreationResult<XRCylinderLayer, "XRCylinderLayer">> {
        const factorySupported = this._isWebGPU ? typeof this._xrGPUBinding?.createCylinderLayer === "function" : typeof this._xrWebGLBinding.createCylinderLayer === "function";
        const factoryName = this._isWebGPU ? "XRGPUBinding.createCylinderLayer" : "XRWebGLBinding.createCylinderLayer";
        const nativeLayer = this._createGraphicsLayer(
            "XRCylinderLayer",
            factoryName,
            factorySupported,
            options,
            (binding, init) => binding.createCylinderLayer(init),
            (binding, init) => binding.createCylinderLayer(init),
            (webGLInit, webGPUInit) => {
                webGPUInit.transform = webGLInit.transform;
                webGPUInit.radius = webGLInit.radius;
                webGPUInit.centralAngle = webGLInit.centralAngle;
                webGPUInit.aspectRatio = webGLInit.aspectRatio;
            }
        );
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer(
            "XRCylinderLayer",
            options.transformNode,
            options.layerInit?.transform,
            undefined,
            {
                radius: options.layerInit?.radius,
                centralAngle: options.layerInit?.centralAngle,
                aspectRatio: options.layerInit?.aspectRatio,
            },
            options.fallbackTexture
        );
    }

    /**
     * Creates a graphics-backed equirectangular layer and adds it to the current XR session.
     * @param options initialization and transform-node options for the layer
     * @returns the created layer wrapper, or `null` when the active graphics binding does not support equirectangular layers
     */
    public createEquirectLayer(
        options: IWebXRCompositionLayerCreationOptions<XREquirectLayerInit, XRGPUEquirectLayerInit> = {}
    ): Nullable<WebXRLayerCreationResult<XREquirectLayer, "XREquirectLayer">> {
        const factorySupported = this._isWebGPU ? typeof this._xrGPUBinding?.createEquirectLayer === "function" : typeof this._xrWebGLBinding.createEquirectLayer === "function";
        const factoryName = this._isWebGPU ? "XRGPUBinding.createEquirectLayer" : "XRWebGLBinding.createEquirectLayer";
        const nativeLayer = this._createGraphicsLayer(
            "XREquirectLayer",
            factoryName,
            factorySupported,
            options,
            (binding, init) => binding.createEquirectLayer(init),
            (binding, init) => binding.createEquirectLayer(init),
            (webGLInit, webGPUInit) => {
                webGPUInit.transform = webGLInit.transform;
                webGPUInit.radius = webGLInit.radius;
                webGPUInit.centralHorizontalAngle = webGLInit.centralHorizontalAngle;
                webGPUInit.upperVerticalAngle = webGLInit.upperVerticalAngle;
                webGPUInit.lowerVerticalAngle = webGLInit.lowerVerticalAngle;
            }
        );
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer(
            "XREquirectLayer",
            options.transformNode,
            options.layerInit?.transform,
            undefined,
            {
                radius: options.layerInit?.radius,
                centralHorizontalAngle: options.layerInit?.centralHorizontalAngle,
                upperVerticalAngle: options.layerInit?.upperVerticalAngle,
                lowerVerticalAngle: options.layerInit?.lowerVerticalAngle,
            },
            options.fallbackTexture
        );
    }

    /**
     * Creates a graphics-backed cube layer and adds it to the current XR session.
     * Cube layers synchronize only the rotation of their transform node because the WebXR API does not support cube-layer translation.
     * @param options initialization and transform-node options for the layer
     * @returns the created layer wrapper, or `null` when the active graphics binding does not support cube layers
     */
    public createCubeLayer(options: IWebXRCompositionLayerCreationOptions<XRCubeLayerInit, XRGPUCubeLayerInit> = {}): Nullable<WebXRCubeLayerWrapper | WebXRFallbackLayerWrapper> {
        const factorySupported = this._isWebGPU ? typeof this._xrGPUBinding?.createCubeLayer === "function" : typeof this._xrWebGLBinding.createCubeLayer === "function";
        const factoryName = this._isWebGPU ? "XRGPUBinding.createCubeLayer" : "XRWebGLBinding.createCubeLayer";
        const nativeLayer = this._createGraphicsLayer(
            "XRCubeLayer",
            factoryName,
            factorySupported,
            options,
            (binding, init) => binding.createCubeLayer(init),
            (binding, init) => binding.createCubeLayer(init),
            (webGLInit, webGPUInit) => {
                webGPUInit.orientation = webGLInit.orientation;
            }
        ) as Nullable<WebXRCubeLayerWrapper>;
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer("XRCubeLayer", options.transformNode, undefined, options.layerInit?.orientation, {}, options.fallbackTexture);
    }

    /**
     * Creates a video-backed quad layer and adds it to the current XR session.
     * @see https://playground.babylonjs.com/#D35HOL#0
     * @param video the video element presented by the XR compositor
     * @param options initialization and transform-node options for the layer
     * @returns the created media layer wrapper, or `null` when XRMediaBinding is unavailable
     */
    public createMediaQuadLayer(
        video: HTMLVideoElement,
        options: IWebXRMediaLayerCreationOptions<XRMediaQuadLayerInit> = {}
    ): Nullable<WebXRLayerCreationResult<XRQuadLayer, "XRQuadLayer">> {
        const nativeLayer = this._createMediaLayer("XRQuadLayer", "createQuadLayer", video, options, (binding, media, init) => binding.createQuadLayer(media, init));
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer(
            "XRQuadLayer",
            options.transformNode,
            options.layerInit?.transform,
            undefined,
            { width: options.layerInit?.width, height: options.layerInit?.height },
            undefined,
            video
        );
    }

    /**
     * Creates a video-backed cylinder layer and adds it to the current XR session.
     * @param video the video element presented by the XR compositor
     * @param options initialization and transform-node options for the layer
     * @returns the created media layer wrapper, or `null` when XRMediaBinding is unavailable
     */
    public createMediaCylinderLayer(
        video: HTMLVideoElement,
        options: IWebXRMediaLayerCreationOptions<XRMediaCylinderLayerInit> = {}
    ): Nullable<WebXRLayerCreationResult<XRCylinderLayer, "XRCylinderLayer">> {
        const nativeLayer = this._createMediaLayer("XRCylinderLayer", "createCylinderLayer", video, options, (binding, media, init) => binding.createCylinderLayer(media, init));
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer(
            "XRCylinderLayer",
            options.transformNode,
            options.layerInit?.transform,
            undefined,
            {
                radius: options.layerInit?.radius,
                centralAngle: options.layerInit?.centralAngle,
                aspectRatio: options.layerInit?.aspectRatio,
            },
            undefined,
            video
        );
    }

    /**
     * Creates a video-backed equirectangular layer and adds it to the current XR session.
     * @param video the video element presented by the XR compositor
     * @param options initialization and transform-node options for the layer
     * @returns the created media layer wrapper, or `null` when XRMediaBinding is unavailable
     */
    public createMediaEquirectLayer(
        video: HTMLVideoElement,
        options: IWebXRMediaLayerCreationOptions<XRMediaEquirectLayerInit> = {}
    ): Nullable<WebXRLayerCreationResult<XREquirectLayer, "XREquirectLayer">> {
        const nativeLayer = this._createMediaLayer("XREquirectLayer", "createEquirectLayer", video, options, (binding, media, init) => binding.createEquirectLayer(media, init));
        if (nativeLayer || options.fallbackMode !== "mesh") {
            return nativeLayer;
        }
        return this._createFallbackLayer(
            "XREquirectLayer",
            options.transformNode,
            options.layerInit?.transform,
            undefined,
            {
                radius: options.layerInit?.radius,
                centralHorizontalAngle: options.layerInit?.centralHorizontalAngle,
                upperVerticalAngle: options.layerInit?.upperVerticalAngle,
                lowerVerticalAngle: options.layerInit?.lowerVerticalAngle,
            },
            undefined,
            video
        );
    }

    private _createQuadLayer(
        options: { params: Partial<XRQuadLayerInit> } = { params: {} },
        babylonTexture?: ThinTexture
    ): Nullable<WebXRSpatialLayerWrapper<XRQuadLayer, "XRQuadLayer">> {
        if (this._isWebGPU) {
            const binding = this._xrGPUBinding!;
            if (typeof binding.createQuadLayer !== "function") {
                Logger.Warn(WebGPUQuadLayerCreateWarning);
                return null;
            }
            if (typeof binding.getSubImage !== "function") {
                Logger.Warn(WebGPUQuadLayerSubImageWarning);
                return null;
            }
        }

        const wrapper = this.createQuadLayer({ layerInit: options.params });
        if (!wrapper || wrapper.layer === null) {
            return null;
        }
        const quadLayer = wrapper.layer;
        quadLayer.width = this._isMultiviewEnabled ? 1 : 2;
        quadLayer.height = 1;

        if (babylonTexture) {
            this._compositionLayerTextureMapping.set(quadLayer, babylonTexture);
        }
        return wrapper;
    }

    /**
     * @experimental
     * This will support full screen ADT when used with WebXR Layers. This API might change in the future.
     * Note that no interaction will be available with the ADT when using this method
     * @param texture the texture to display in the layer
     * @param options optional parameters for the layer
     * @returns a composition layer containing the texture, or null when WebGPU quad layers are unavailable
     */
    public addFullscreenAdvancedDynamicTexture(
        texture: DynamicTexture,
        options: { distanceFromHeadset: number } = { distanceFromHeadset: 1.5 }
    ): Nullable<WebXRCompositionLayerWrapper> {
        const wrapper = this._createQuadLayer(
            {
                params: {
                    space: this._xrSessionManager.viewerReferenceSpace,
                    textureType: "texture",
                    layout: "mono",
                },
            },
            texture
        );
        if (!wrapper) {
            return null;
        }

        const distance = Math.max(0.1, options.distanceFromHeadset);
        const z = this._xrSessionManager.scene.useRightHandedSystem ? -distance : distance;
        wrapper.transformNode.position.set(0, 0, z * this._xrSessionManager.worldScalingFactor);

        const rttProvider = this._layerToRTTProviderMapping.get(wrapper.layer);
        if (
            !rttProvider ||
            (!(rttProvider instanceof WebXRCompositionLayerRenderTargetTextureProvider) && !(rttProvider instanceof WebXRWebGPUCompositionLayerRenderTargetTextureProvider))
        ) {
            throw new Error("Could not find the RTT provider for the layer");
        }
        const babylonLayer = this._xrSessionManager.scene.layers.find((babylonLayer) => {
            return babylonLayer.texture === texture;
        });
        if (!babylonLayer) {
            throw new Error("Could not find the babylon layer for the texture");
        }
        const previousRenderOnlyInRenderTargetTextures = babylonLayer.renderOnlyInRenderTargetTextures;
        // The provider replaces its render target when the sub-image is resized: the layer renders into the live one only.
        let liveRenderTargetTexture: Nullable<RenderTargetTexture> = null;
        const forgetLiveRenderTargetTexture = () => {
            if (liveRenderTargetTexture) {
                const index = babylonLayer.renderTargetTextures.indexOf(liveRenderTargetTexture);
                if (index !== -1) {
                    babylonLayer.renderTargetTextures.splice(index, 1);
                }
                liveRenderTargetTexture = null;
            }
        };
        let beforeRenderObserver: Nullable<Observer<Scene>> = null;
        let cleanedUp = false;
        const renderTargetCreatedObserver = rttProvider.onRenderTargetTextureCreatedObservable.add((data) => {
            if (data.eye && data.eye === "right") {
                return;
            }
            forgetLiveRenderTargetTexture();
            liveRenderTargetTexture = data.texture;
            data.texture.clearColor = new Color4(0, 0, 0, 0);
            babylonLayer.renderTargetTextures.push(data.texture);
            babylonLayer.renderOnlyInRenderTargetTextures = true;
            // for stereo (not for gui) it should be onBeforeCameraRenderObservable
            beforeRenderObserver ??= this._xrSessionManager.scene.onBeforeRenderObservable.add(() => {
                liveRenderTargetTexture?.render();
            });
        });
        const cleanup = () => {
            if (cleanedUp) {
                return;
            }
            cleanedUp = true;
            rttProvider.onRenderTargetTextureCreatedObservable.remove(renderTargetCreatedObserver);
            this._xrSessionManager.scene.onBeforeRenderObservable.remove(beforeRenderObserver);
            beforeRenderObserver = null;
            forgetLiveRenderTargetTexture();
            babylonLayer.renderOnlyInRenderTargetTextures = previousRenderOnlyInRenderTargetTextures;
            this._layerCleanupFunctions.delete(wrapper);
        };
        this._layerCleanupFunctions.set(wrapper, cleanup);
        try {
            if (this._xrSessionManager._addMandatorySessionEndedObserver) {
                this._xrSessionManager._addMandatorySessionEndedObserver(cleanup, undefined, undefined, undefined, true);
            } else {
                this._xrSessionManager.onXRSessionEnded.addOnce(cleanup);
            }
        } catch (error) {
            cleanup();
            throw error;
        }
        return wrapper;
    }

    /**
     * @experimental
     * This functions allows you to add a lens flare system to the XR scene.
     * Note - this will remove the lens flare system from the scene and add it to the XR scene.
     * This feature is experimental and might change in the future.
     * @param flareSystem the flare system to add
     * @returns a composition layer containing the flare system, or null when WebGPU quad layers are unavailable
     */
    protected _addLensFlareSystem(flareSystem: LensFlareSystem): Nullable<WebXRCompositionLayerWrapper> {
        const wrapper = this._createQuadLayer({
            params: {
                space: this._xrSessionManager.viewerReferenceSpace,
                textureType: "texture",
                layout: "mono",
            },
        });
        if (!wrapper) {
            return null;
        }

        const layer = wrapper.layer;
        layer.width = 2;
        layer.height = 1;
        const distance = 10;
        const z = this._xrSessionManager.scene.useRightHandedSystem ? -distance : distance;
        wrapper.transformNode.position.set(0, 0, z * this._xrSessionManager.worldScalingFactor);

        // get the rtt wrapper
        const rttProvider = this._layerToRTTProviderMapping.get(layer);
        if (
            !rttProvider ||
            (!(rttProvider instanceof WebXRCompositionLayerRenderTargetTextureProvider) && !(rttProvider instanceof WebXRWebGPUCompositionLayerRenderTargetTextureProvider))
        ) {
            throw new Error("Could not find the RTT provider for the layer");
        }
        // render the flare system to the rtt
        let renderTargetCreatedObserver: Nullable<Observer<any>> = null;
        let sessionInitObserver: Nullable<Observer<XRSession>> = null;
        try {
            renderTargetCreatedObserver = rttProvider.onRenderTargetTextureCreatedObservable.add((data) => {
                data.texture.clearColor = new Color4(0, 0, 0, 0);
                data.texture.customRenderFunction = () => {
                    flareSystem.render();
                };

                // add to the scene's render targets
                // this._xrSessionManager.scene.onBeforeCameraRenderObservable.add(() => {
                //     data.texture.render();
                // });
            });
            // remove the lens flare system from the scene
            sessionInitObserver = this._xrSessionManager.onXRSessionInit.add(() => {
                this._xrSessionManager.scene.lensFlareSystems.splice(this._xrSessionManager.scene.lensFlareSystems.indexOf(flareSystem), 1);
            });
            // add it back when the session ends
            const restoreLensFlare = () => {
                this._xrSessionManager.scene.lensFlareSystems.push(flareSystem);
            };
            if (this._xrSessionManager._addMandatorySessionEndedObserver) {
                this._xrSessionManager._addMandatorySessionEndedObserver(restoreLensFlare);
            } else {
                this._xrSessionManager.onXRSessionEnded.add(restoreLensFlare);
            }
        } catch (error) {
            if (sessionInitObserver) {
                this._xrSessionManager.onXRSessionInit.remove(sessionInitObserver);
            }
            if (renderTargetCreatedObserver) {
                rttProvider.onRenderTargetTextureCreatedObservable.remove(renderTargetCreatedObserver);
            }
            throw error;
        }

        return wrapper;
    }

    /**
     * Add a new layer to the already-existing list of layers
     * If the session rejects the render state with the layer (or the layer limit no longer allows it once the render state
     * requests before it settle), the layer is no longer tracked or counted. A layer this feature created stays its own:
     * it is released when the feature is detached, unless it is added again or removed first. Any other layer is the app's
     * to add again or dispose.
     * @param wrappedLayer the new layer to add to the existing ones
     */
    public addXRSessionLayer(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>) {
        this._addXRSessionLayer(wrappedLayer, false);
    }

    /**
     * Adds a layer to the render state. The layer is tracked (counted and rendered into) from now on; if the session rejects
     * the render state with it, it is no longer tracked.
     * @param wrappedLayer the layer to add
     * @param disposeIfRejected whether to dispose the wrapper if the session rejects it (nobody else can release it)
     */
    private _addXRSessionLayer(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>, disposeIfRejected: boolean): void {
        this._validateLayerCount(this._renderStateLayerCount + 1);
        const rejectedIndex = this._rejectedLayers.indexOf(wrappedLayer);
        if (rejectedIndex !== -1) {
            this._rejectedLayers.splice(rejectedIndex, 1);
        }
        // A removal of this layer that the session has not accepted yet still applies first, but no longer stops tracking
        // the layer: this addition, which applies after it, decides.
        this._pendingRemovals.delete(wrappedLayer);
        const addition = {};
        const detachCount = this._detachCount;
        this._pendingAdditions.set(wrappedLayer, addition);
        this._latestAdditions.set(wrappedLayer, addition);
        if (this._existingLayers.indexOf(wrappedLayer) === -1) {
            this._existingLayers.push(wrappedLayer);
        }
        // Edit the render state rather than rebuilding it from this feature's layers, so layers added by the app (or by
        // another feature) stay. A projection layer goes first and replaces a retired one.
        const added = wrappedLayer.layer;
        if (
            wrappedLayer instanceof WebXRCompositionLayerWrapper &&
            wrappedLayer.layerType !== "XRProjectionLayer" &&
            wrappedLayer.usesRenderTargetProvider &&
            wrappedLayer.renderTargetTextureProvider &&
            !this._layerToRTTProviderMapping.has(wrappedLayer.layer)
        ) {
            // Removed earlier without being disposed: rendered into again, through the provider it kept.
            this._layerToRTTProviderMapping.set(wrappedLayer.layer, wrappedLayer.renderTargetTextureProvider);
        }
        const isProjection = wrappedLayer.layerType === "XRProjectionLayer";
        // The first layer of an attach (its projection layer) becomes the base layer, which feeds the WebXR camera.
        const becomesBaseLayer = !this._projectionLayerInitialized && this._existingLayers[0] === wrappedLayer;
        if (!isProjection) {
            // Not rendered into until the render state with it is in effect (projection layers follow the base layer).
            this._additionsNotInEffect.set(wrappedLayer, null);
        }
        this._editRenderStateLayers(
            (layer) => layer === added,
            isProjection,
            added,
            (accepted) => {
                if (accepted && becomesBaseLayer) {
                    // The session composes this projection layer once the render state with it is in effect, in place of
                    // its previous base layer, whether or not this feature still tracks the layer (a detach leaves
                    // projection layers in the render state): the camera switches to it then.
                    this._xrSessionManager._useBaseLayerWrapperWhenInEffect(wrappedLayer as WebXRLayerWrapper);
                }
                if (detachCount !== this._detachCount) {
                    // Detached meanwhile: the layer was released then, and an addition made since settles on its own.
                    return;
                }
                const latest = this._pendingAdditions.get(wrappedLayer) === addition;
                if (latest) {
                    this._pendingAdditions.delete(wrappedLayer);
                }
                const latestAddition = this._latestAdditions.get(wrappedLayer) === addition;
                if (latestAddition) {
                    this._latestAdditions.delete(wrappedLayer);
                }
                if (!accepted) {
                    // A later addition of the layer settles after this one and decides; a later removal has nothing left to
                    // take out (see _untrackRejectedLayer).
                    if (latest || this._pendingRemovals.has(wrappedLayer)) {
                        this._untrackRejectedLayer(wrappedLayer, disposeIfRejected);
                    }
                    return;
                }
                // The session holds the layer through this feature again: the feature releases it like any layer it tracks.
                this._keptByApp.delete(wrappedLayer);
                if (latestAddition && this._additionsNotInEffect.has(wrappedLayer)) {
                    // The render state with it takes effect when a later frame starts (WebXR Device API, updateRenderState():
                    // the pending render state is applied when the next animation frame starts). Only the latest addition of
                    // the layer arms the entry: while a later one is pending, a removal requested in between can replace the
                    // render state of this one, and the runtime rejects a sub-image request for a layer that the render
                    // state in effect does not hold (WebXR Layers, getSubImage() and getViewSubImage(): InvalidStateError).
                    this._additionsNotInEffect.set(wrappedLayer, { frame: this._xrSessionManager.currentFrame, timestamp: this._xrSessionManager.currentTimestamp });
                }
            },
            // A composition layer whose addition is still queued when the feature is detached is not added: the detach
            // released it (and took this feature's composition layers out of the render state), and the session manager
            // may have disposed it since. A projection layer is added still, as a detach leaves projection layers in the
            // render state; the session manager keeps it until then (see WebXRSessionManager._isLayerInUse).
            isProjection ? undefined : () => detachCount === this._detachCount
        );
    }

    private _untrackRejectedLayer(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>, dispose: boolean): void {
        const index = this._existingLayers.indexOf(wrappedLayer);
        if (index === -1) {
            // Detached (and retired) or removed meanwhile.
            return;
        }
        this._existingLayers.splice(index, 1);
        this._additionsNotInEffect.delete(wrappedLayer);
        // A removal requested meanwhile has nothing left to take out of the render state, but may still ask to dispose.
        const pendingRemoval = this._pendingRemovals.get(wrappedLayer);
        this._pendingRemovals.delete(wrappedLayer);
        if (dispose || pendingRemoval) {
            // Disposed, unless the app removed it without disposing it: then it is the app's now.
            this._releaseLayer(wrappedLayer, dispose || pendingRemoval!.dispose);
        } else if (this._ownedLayers.has(wrappedLayer)) {
            // Out of this feature's layers and the layer count, but still released when the feature is detached.
            this._rejectedLayers.push(wrappedLayer);
        }
    }

    /**
     * Removes a non-projection layer from the current XR session.
     * The removal is requested now; once the session accepts it, the layer is no longer tracked or rendered. If the session
     * rejects it, the layer stays, and removing it can be tried again. When `dispose` is true, the wrapper is disposed (and
     * its native composition layer destroyed) once an XR frame starts with the render state without it, or when the session
     * ends if that comes first: the runtime can still use the layer until then.
     * A layer this feature created whose addition the session rejected is removed the same way: the app can have put it in
     * the render state through the session manager since. A rejected projection layer is released without a request.
     * @param wrappedLayer the layer wrapper to remove
     * @param dispose whether to dispose the wrapper and destroy its native composition layer
     * @returns whether the layer was present and its removal requested
     */
    public removeXRSessionLayer(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>, dispose = true): boolean {
        // A rejected addition is one request: it does not tell whether the layer is in the render state now (the app can
        // have put it there through the session manager), so its removal is requested like any other.
        const rejected = this._rejectedLayers.indexOf(wrappedLayer) !== -1;
        if (!rejected && this._existingLayers.indexOf(wrappedLayer) === -1) {
            return false;
        }
        if (wrappedLayer.layerType === "XRProjectionLayer") {
            if (!rejected) {
                Logger.Warn("The active projection layer cannot be removed from WebXRLayers.");
                return false;
            }
            // A removal never takes a projection layer out of the render state: if the app put this one there, the session
            // renders through it until another replaces it or the session ends, and the wrapper is disposed after that.
            this._pendingRemovals.delete(wrappedLayer);
            this._commitRemoval(wrappedLayer, dispose);
            return true;
        }
        const pendingRemoval = this._pendingRemovals.get(wrappedLayer);
        if (pendingRemoval) {
            pendingRemoval.dispose ||= dispose;
            return true;
        }
        if (!this._xrSessionManager.inXRSession) {
            this._commitRemoval(wrappedLayer, dispose);
            return true;
        }
        const removal = { dispose };
        this._pendingRemovals.set(wrappedLayer, removal);
        // An addition of this layer that the session has not settled yet no longer decides its tracking: this removal does.
        this._pendingAdditions.delete(wrappedLayer);
        const removed = wrappedLayer.layer;
        this._editRenderStateLayers(
            (layer) => layer === removed,
            false,
            undefined,
            (accepted) => {
                if (accepted && !removal.dispose) {
                    // The layer is the app's from now on, even if a later edit of it supersedes this removal: adding it
                    // again does not make it this feature's to release unless the session accepts that addition.
                    this._ownedLayers.delete(wrappedLayer);
                    this._keptByApp.add(wrappedLayer);
                }
                if (this._pendingRemovals.get(wrappedLayer) !== removal) {
                    // Detached, or added again (which supersedes this removal), meanwhile.
                    return;
                }
                this._pendingRemovals.delete(wrappedLayer);
                if (accepted) {
                    this._commitRemoval(wrappedLayer, removal.dispose);
                }
            }
        );
        return true;
    }

    private _commitRemoval(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>, dispose: boolean): void {
        for (const tracked of [this._existingLayers, this._rejectedLayers]) {
            const index = tracked.indexOf(wrappedLayer);
            if (index !== -1) {
                tracked.splice(index, 1);
                this._releaseLayer(wrappedLayer, dispose);
                return;
            }
        }
    }

    /**
     * Releases a layer this feature no longer tracks: every path that stops tracking one ends here.
     * @param wrappedLayer the layer wrapper
     * @param dispose true to dispose the wrapper once the session no longer uses its layer; false to leave it to the app,
     * which owns it from now on even if this feature created it
     */
    private _releaseLayer(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>, dispose: boolean): void {
        this._additionsNotInEffect.delete(wrappedLayer);
        this._latestAdditions.delete(wrappedLayer);
        this._releaseLayerBindings(wrappedLayer);
        this._ownedLayers.delete(wrappedLayer);
        if (dispose) {
            this._xrSessionManager._retireLayerWrapper(wrappedLayer);
        } else {
            this._keptByApp.add(wrappedLayer);
        }
    }

    private _releaseLayerBindings(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>): void {
        this._layerCleanupFunctions.get(wrappedLayer)?.();
        if (wrappedLayer instanceof WebXRCompositionLayerWrapper) {
            this._layerToRTTProviderMapping.delete(wrappedLayer.layer);
            this._compositionLayerTextureMapping.delete(wrappedLayer.layer);
        }
    }

    /**
     * Removes either a native spatial layer or a fallback layer created by this feature.
     * @param wrappedLayer the native or fallback layer wrapper to remove
     * @param dispose whether to dispose resources owned by the wrapper
     * @returns whether the wrapper was present and removed
     */
    public removeLayer(wrappedLayer: WebXRLayerCreationResult<WebXRSpatialLayer>, dispose = true): boolean {
        if (wrappedLayer.layer === null) {
            const index = this._fallbackLayers.indexOf(wrappedLayer);
            if (index === -1) {
                return false;
            }
            this._fallbackLayers.splice(index, 1);
            if (dispose) {
                wrappedLayer.dispose();
            }
            return true;
        }
        return this.removeXRSessionLayer(wrappedLayer, dispose);
    }

    /**
     * Sets the layers to be used by the XR session.
     * Note that you must call this function with any layers you wish to render to
     * since it adds them to the XR session's render state
     * (replacing any layers that were added in a previous call to setXRSessionLayers or updateRenderState).
     * This method also sets up the session manager's render target texture provider
     * as the first layer in the array, which feeds the WebXR camera(s) attached to the session.
     * @param wrappedLayers An array of WebXRLayerWrapper, usually returned from the WebXRLayers createLayer functions.
     */
    public setXRSessionLayers(wrappedLayers: Array<WebXRLayerWrapper<WebXRSupportedLayerType>> = this._existingLayers): void {
        this._validateLayerCount(wrappedLayers.length);
        // this._existingLayers = wrappedLayers;
        const renderStateInit: XRRenderStateInit = { ...this._xrSessionManager.session.renderState };
        // Clear out the layer-related fields.
        renderStateInit.baseLayer = undefined;
        renderStateInit.layers = wrappedLayers.map((wrappedLayer) => wrappedLayer.layer);
        // Before attaching completes, the first layer becomes the base layer once the render state with it is in effect.
        this._xrSessionManager._updateRenderState(
            renderStateInit,
            this._projectionLayerInitialized ? undefined : wrappedLayers.length > 0 ? (wrappedLayers[0] as WebXRLayerWrapper) : null
        );
    }

    /**
     * Edits the layers of the render state through the session manager, which orders the edit after pending requests.
     * Besides the layers `remove` selects, the edit takes out retired composition layers that are still there (a removal
     * the session rejected) and, when a projection layer is added, the retired projection layer it replaces. Layers this
     * feature did not create stay.
     * @param remove selects the layers to take out
     * @param replacesProjection whether `add` is a projection layer, which goes first and replaces a retired one
     * @param add a layer to add, if any
     * @param onSettled called once the session accepted or rejected the edit, see WebXRSessionManager._editRenderStateLayers
     * @param stillAdds whether `add` is still to be added when the edit runs (it may wait for earlier requests to settle)
     */
    private _editRenderStateLayers(
        remove: (layer: XRLayer) => boolean,
        replacesProjection = false,
        add?: XRLayer,
        onSettled?: (accepted: boolean) => void,
        stillAdds?: () => boolean
    ): void {
        const sessionManager = this._xrSessionManager;
        const edit = (layers: readonly XRLayer[]): Nullable<XRLayer[]> => {
            let changed = false;
            const kept: XRLayer[] = [];
            for (const layer of layers) {
                const retired = sessionManager._getRetiredLayerWrapper(layer);
                if (remove(layer) || (retired && (replacesProjection || retired.layerType !== "XRProjectionLayer"))) {
                    changed = true;
                } else {
                    kept.push(layer);
                }
            }
            if (add && (!stillAdds || stillAdds())) {
                const added = replacesProjection ? [add, ...kept] : [...kept, add];
                // Checked again against the render state the edit actually applies to: a request before it that would
                // have freed a slot can be rejected. Throwing rejects the edit.
                this._validateLayerCount(added.length);
                return added;
            }
            return changed ? kept : null;
        };
        sessionManager._editRenderStateLayers(edit, onSettled, add ?? null, stillAdds);
    }

    /**
     * The number of layers in the render state once this feature's next edit applies: the layers of the render state once
     * every pending request and queued edit applies (including layers this feature did not create and layers added in
     * the same turn), less the retired layers the edit takes out, and at least this feature's own layers that stay.
     */
    private get _renderStateLayerCount(): number {
        const sessionManager = this._xrSessionManager;
        let count = 0;
        if (sessionManager.session) {
            for (const layer of sessionManager._projectedRenderStateLayers) {
                if (!sessionManager._getRetiredLayerWrapper(layer)) {
                    count++;
                }
            }
        }
        let own = 0;
        for (const wrappedLayer of this._existingLayers) {
            if (!this._pendingRemovals.has(wrappedLayer)) {
                own++;
            }
        }
        return Math.max(count, own);
    }

    private _validateLayerCount(layerCount: number): void {
        const maxRenderLayers = this.maxRenderLayers;
        if (maxRenderLayers !== null && layerCount > maxRenderLayers) {
            const layerLabel = maxRenderLayers === 1 ? "layer" : "layers";
            throw new Error(`The XR session supports at most ${maxRenderLayers} render ${layerLabel}, but ${layerCount} were provided.`);
        }
    }

    /**
     * Checks whether the active runtime exposes the factory needed for a layer type.
     * This is a capability check only; creation can still fail when an initialization dictionary is invalid.
     * @param layerType the concrete WebXR layer type
     * @param source whether to check a graphics-backed or media-backed layer
     * @returns whether the requested factory is available
     */
    public isLayerTypeSupported(layerType: WebXRSpatialLayerType | "XRProjectionLayer", source: WebXRLayerSource = "graphics"): boolean {
        if (source === "media") {
            if (layerType === "XRProjectionLayer" || layerType === "XRCubeLayer" || typeof XRMediaBinding === "undefined") {
                return false;
            }
            switch (layerType) {
                case "XRQuadLayer":
                    return typeof XRMediaBinding.prototype.createQuadLayer === "function";
                case "XRCylinderLayer":
                    return typeof XRMediaBinding.prototype.createCylinderLayer === "function";
                case "XREquirectLayer":
                    return typeof XRMediaBinding.prototype.createEquirectLayer === "function";
            }
        }

        if (this._xrSessionManager.scene.getEngine().isWebGPU) {
            if (typeof XRGPUBinding === "undefined") {
                return false;
            }
            switch (layerType) {
                case "XRProjectionLayer":
                    return typeof XRGPUBinding.prototype.createProjectionLayer === "function";
                case "XRQuadLayer":
                    return typeof XRGPUBinding.prototype.createQuadLayer === "function";
                case "XRCylinderLayer":
                    return typeof XRGPUBinding.prototype.createCylinderLayer === "function";
                case "XREquirectLayer":
                    return typeof XRGPUBinding.prototype.createEquirectLayer === "function";
                case "XRCubeLayer":
                    return typeof XRGPUBinding.prototype.createCubeLayer === "function";
            }
        }

        if (typeof XRWebGLBinding === "undefined") {
            return false;
        }
        switch (layerType) {
            case "XRProjectionLayer":
                return typeof XRWebGLBinding.prototype.createProjectionLayer === "function";
            case "XRQuadLayer":
                return typeof XRWebGLBinding.prototype.createQuadLayer === "function";
            case "XRCylinderLayer":
                return typeof XRWebGLBinding.prototype.createCylinderLayer === "function";
            case "XREquirectLayer":
                return typeof XRWebGLBinding.prototype.createEquirectLayer === "function";
            case "XRCubeLayer":
                return typeof XRWebGLBinding.prototype.createCubeLayer === "function";
        }
    }

    public override isCompatible(): boolean {
        if (this._xrSessionManager.scene.getEngine().isWebGPU) {
            return IsWebGPUXRSupported();
        }
        // Native WebGL continues to use NativeXRRenderTarget instead of WebXR Layers.
        if (this._xrSessionManager.isNative) {
            return false;
        }
        return typeof XRWebGLBinding !== "undefined" && !!XRWebGLBinding.prototype.createProjectionLayer;
    }

    /**
     * Dispose this feature and all of the resources attached.
     */
    public override dispose(): void {
        super.dispose();
    }

    /**
     * Whether a layer whose latest addition was not in effect yet is in effect in the current XR frame.
     * Once the session accepted the latest addition in an earlier frame and the render state in effect holds the layer (see
     * WebXRSessionManager._isLayerInEffect), the layer is rendered like any other from then on.
     * Until then (the addition is queued, pending, or accepted in this frame, or a later edit of the layer is), an earlier
     * addition can be in effect: a runtime that reports the layers it composes (`session.renderState` is the active render
     * state, WebXR Device API, 4.1 "XRSession") tells for this frame. Without that report, the layer waits.
     * @param wrappedLayer a layer whose addition was not in effect yet
     * @returns whether the layer is in effect in this frame
     */
    private _takesEffectInThisFrame(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>): boolean {
        const accepted = this._additionsNotInEffect.get(wrappedLayer);
        const sessionManager = this._xrSessionManager;
        // Some hosts pass the same XRFrame object to every frame callback, so the frame timestamp tells frames apart as well.
        if (accepted && (accepted.frame !== sessionManager.currentFrame || accepted.timestamp !== sessionManager.currentTimestamp)) {
            // _isLayerInEffect already checks the layers the runtime reports, if it reports any.
            if (!sessionManager._isLayerInEffect(wrappedLayer.layer)) {
                return false;
            }
            this._additionsNotInEffect.delete(wrappedLayer);
            return true;
        }
        // In effect in this frame only: a removal still unsettled can take it out from the next frame on.
        return !!sessionManager.session?.renderState?.layers?.includes(wrappedLayer.layer);
    }

    protected _onXRFrame(_xrFrame: XRFrame): void {
        for (let i = 0; i < this._fallbackLayers.length; ++i) {
            this._fallbackLayers[i].updateFromTransformNode(this._xrSessionManager.worldScalingFactor);
        }

        const layers = this._existingLayers;
        const additionsNotInEffect = this._additionsNotInEffect;
        for (let i = 0; i < layers.length; ++i) {
            const layer = layers[i];
            if (additionsNotInEffect.size && additionsNotInEffect.has(layer) && !this._takesEffectInThisFrame(layer)) {
                // Queued, pending, or accepted but not in effect yet: no sub-image, no layer update.
                continue;
            }
            if (layer instanceof WebXRSpatialLayerWrapper) {
                layer.updateFromTransformNode(this._xrSessionManager.scene.useRightHandedSystem, this._xrSessionManager.worldScalingFactor);
            }
            if (layer.layerType === "XRProjectionLayer" || !(layer instanceof WebXRCompositionLayerWrapper) || !layer.usesRenderTargetProvider) {
                continue;
            }
            if (layer.isStatic && !layer.layer.needsRedraw) {
                continue;
            }

            const rttProvider = this._layerToRTTProviderMapping.get(layer.layer);
            if (!rttProvider) {
                continue;
            }
            if (layer.layer.layout === "mono") {
                rttProvider.getRenderTargetTextureForEye("none");
            } else {
                const pose = _xrFrame.getViewerPose(this._xrSessionManager.referenceSpace);
                if (pose) {
                    const views = pose.views;
                    for (let j = 0; j < views.length; ++j) {
                        rttProvider.getRenderTargetTextureForView(views[j]);
                    }
                }
            }
        }
    }
}

let _Registered = false;
/**
 * Register side effects for webXRLayers.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterWebXRLayers(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    //register the plugin
    WebXRFeaturesManager.AddWebXRFeature(
        WebXRLayers.Name,
        (xrSessionManager, options) => {
            return () => new WebXRLayers(xrSessionManager, options);
        },
        WebXRLayers.Version,
        false
    );
}
