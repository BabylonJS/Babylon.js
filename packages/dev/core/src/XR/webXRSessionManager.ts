import { Logger } from "../Misc/logger";
import { EventState, Observer, Observable } from "../Misc/observable";
import { type Nullable } from "../types";
import { type IDisposable, type Scene } from "../scene";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture";
import { type WebXRRenderTarget } from "./webXRTypes";
import { WebXRManagedOutputCanvas, WebXRManagedOutputCanvasOptions } from "./webXRManagedOutputCanvas";
import { type IWebXRRenderTargetTextureProvider, type WebXRLayerRenderTargetTextureProvider } from "./webXRRenderTargetTextureProvider";
import { type Viewport } from "../Maths/math.viewport";
import { type WebXRLayerWrapper, type WebXRSupportedLayerType } from "./webXRLayerWrapper";
import { NativeXRLayerWrapper, NativeXRRenderTarget } from "./native/nativeXRRenderTarget";
import { WebXRWebGLLayerWrapper } from "./webXRWebGLLayer";
import {
    IsWebGPUXREngineCompatible,
    IsWebGPUXRSupported,
    type WebXRGraphicsBinding,
    WebGPUXREngineNotCompatibleErrorMessage,
    WebGPUXRNotSupportedErrorMessage,
    WebGPUXRSessionNotSupportedErrorMessage,
    WebXRWebGLGraphicsBinding,
    WebXRWebGPUGraphicsBinding,
} from "./webXRGraphicsBinding";
import { type AbstractEngine } from "../Engines/abstractEngine";

// Notifies every observer of an observable in order while preserving Observable.notifyObservers dispatch semantics
// (notifyIfTriggered, scope, mask, unregisterOnNextCall, skipNextObservers) and continuing past a throwing observer;
// returns the first error thrown, if any.
function NotifyEveryObserver<T>(observable: Observable<T>, eventData: T, mandatoryObservers?: WeakSet<Observer<any>>, mask: number = -1): Nullable<{ error: unknown }> {
    if (observable.notifyIfTriggered) {
        // Record triggered state on the observable before dispatching observers (matching Observable.notifyObservers),
        // using notifyObserver with an already-unregistered marker so no callback runs here and late subscribers still see the event.
        const marker = new Observer<T>(() => {}, 0);
        marker._willBeUnregistered = true;
        observable.notifyObserver(marker, eventData, mask);
    }
    let failure: Nullable<{ error: unknown }> = null;
    if (!observable.hasObservers()) {
        return null;
    }
    const state = new EventState(mask);
    state.lastReturnValue = eventData;
    let skipped = false;
    for (const observer of observable.observers.slice()) {
        if (observer._willBeUnregistered) {
            continue;
        }
        const isMandatory = !!mandatoryObservers?.has(observer);
        if (skipped && !isMandatory) {
            continue;
        }
        if (observer.mask & mask) {
            if (observer.unregisterOnNextCall) {
                observable.remove(observer);
            }
            if (isMandatory) {
                state.skipNextObservers = false;
            }
            try {
                if (observer.scope) {
                    state.lastReturnValue = observer.callback.apply(observer.scope, [eventData, state]);
                } else {
                    state.lastReturnValue = observer.callback(eventData, state);
                }
            } catch (error) {
                failure ||= { error };
            }
        }
        if (!isMandatory && state.skipNextObservers) {
            skipped = true;
        }
    }
    return failure;
}

// XRSession.updateRenderState returns nothing per the WebXR spec; some runtimes return a promise.
function IsPromiseLike(value: unknown): value is PromiseLike<void> {
    return typeof value === "object" && value !== null && typeof Reflect.get(value, "then") === "function";
}
/**
 * Manages an XRSession to work with Babylon's engine
 * @see https://doc.babylonjs.com/features/featuresDeepDive/webXR/webXRSessionManagers
 */
export class WebXRSessionManager implements IDisposable, IWebXRRenderTargetTextureProvider {
    private _engine: Nullable<AbstractEngine>;
    private _referenceSpace: XRReferenceSpace;
    private _baseLayerWrapper: Nullable<WebXRLayerWrapper>;
    private _baseLayerRTTProvider: Nullable<WebXRLayerRenderTargetTextureProvider>;
    private readonly _plainLayerProviders = new Map<XRWebGLLayer, WebXRLayerRenderTargetTextureProvider>();
    private _graphicsBinding: Nullable<WebXRGraphicsBinding> = null;
    private _xrNavigator: any;
    private _sessionMode: XRSessionMode;
    private _onEngineDisposedObserver: Nullable<Observer<AbstractEngine>>;
    private _sessionCleanup: Nullable<() => void> = null;
    private _sessionId = 0;
    private _referenceSpaceInitialized = false;
    private readonly _mandatorySessionEndedObservers = new WeakSet<Observer<any>>();
    /**
     * The render state requests that set layers in the current session, see {@link _requestRenderState}.
     */
    private _layerRequests: Nullable<{
        session: XRSession;
        /** The layers of the last accepted request, or null until a request is accepted. */
        accepted: Nullable<XRLayer[]>;
        /** Every layer of a request accepted in this session, see {@link _isLayerInUse}. */
        everAccepted: WeakSet<XRLayer>;
        acceptedId: number;
        nextId: number;
        /** The layers of each request that the session has neither accepted nor rejected yet, oldest first. */
        pending: Array<{ layers: XRLayer[]; id: number }>;
        /** Settles once every pending request has settled. */
        settled: Nullable<Promise<void>>;
        /**
         * Layer edits waiting for the pending requests to settle, oldest first, with the layer each can add (recorded when it
         * is queued, so that checking a layer in an XR frame replays no edit, see {@link _isLayerInUse}).
         */
        queued: Array<{
            edit: (layers: readonly XRLayer[]) => Nullable<XRLayer[]>;
            onSettled?: (accepted: boolean) => void;
            adds: Nullable<XRLayer>;
            stillAdds?: () => boolean;
        }>;
    }> = null;
    /**
     * The base layer to switch to once the render state that holds it is in effect, with the XR frame (and its timestamp)
     * in which the session accepted that render state. See {@link _useBaseLayerWrapperWhenInEffect}.
     */
    private _pendingBaseLayer: Nullable<{ wrappedLayer: Nullable<WebXRLayerWrapper>; frame: Nullable<XRFrame>; timestamp: number }> = null;
    /**
     * Whether the render state in effect in the current XR frame holds another layer in place of the base layer (the app
     * set layers of its own): the session does not compose the base layer, and the runtime rejects a request for its
     * sub-images. Updated when an XR frame starts, see {@link _applyPendingBaseLayer}.
     */
    private _baseLayerNotInEffect = false;
    /**
     * Layer wrappers to dispose once the session no longer uses their layers, with the last XR frame (and its timestamp)
     * in which the session could still use them. The session manager owns them, so they outlive the feature that retired
     * them (detached, disposed or replaced by a new instance).
     */
    private _retiredLayers: Array<{ wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>; frame: Nullable<XRFrame>; timestamp: number }> = [];
    private _removeRetirementObservers: Nullable<() => void> = null;
    private _retirementFrameObserver: Nullable<Observer<XRFrame>> = null;
    private _retirementSessionEndedObserver: Nullable<Observer<any>> = null;
    private _retirementCleanupObserver: Nullable<Observer<void>> = null;
    /**
     * Whether the session manager confirmed that the session it cleaned up has ended. It is false while cleaning up after
     * `session.end()` failed, when the runtime may still be running the session.
     * @internal
     */
    public _sessionEndConfirmed = true;
    /**
     * Notified synchronously once {@link initializeSessionAsync} publishes a newly acquired native session,
     * before {@link onXRSessionInit} observers run, so callers can record ownership even if init fails.
     * @internal
     */
    public _onSessionAcquired: Nullable<(session: XRSession) => void> = null;

    /**
     * The base reference space from which the session started. good if you want to reset your
     * reference space
     */
    public baseReferenceSpace: XRReferenceSpace;
    /**
     * Current XR frame
     */
    public currentFrame: Nullable<XRFrame>;
    private _currentFrameViewCountFrame: Nullable<XRFrame> = null;
    private _currentFrameViewCount: number | undefined;
    /** WebXR timestamp updated every frame */
    public currentTimestamp: number = -1;
    /**
     * Used just in case of a failure to initialize an immersive session.
     * The viewer reference space is compensated using this height, creating a kind of "viewer-floor" reference space
     */
    public defaultHeightCompensation = 1.7;
    /**
     * Fires every time a new xrFrame arrives which can be used to update the camera
     */
    public onXRFrameObservable: Observable<XRFrame> = new Observable<XRFrame>();
    /**
     * Fires when the reference space changed
     */
    public onXRReferenceSpaceChanged: Observable<XRReferenceSpace> = new Observable();
    /**
     * Fires when the xr session is ended either by the device or manually done
     */
    public onXRSessionEnded: Observable<any> = new Observable<any>();
    /**
     * Notified once the session has ended, after {@link onXRSessionEnded}, whether the session's end event or the
     * manager's own cleanup ended it. Unlike the public observables, {@link dispose} does not clear it: dispose() starts an
     * asynchronous exit and clears those before it completes. Observers release what they hold for the session; every
     * observer is notified even if an earlier one throws.
     * @internal
     */
    public readonly _onSessionCleanupObservable = new Observable<void>();
    // The pointer ids given to the controllers of the XR features (see _allocatePointerId)
    private static _NextPointerId = 200;
    private static readonly _DefaultPointerOwner = {};
    // Pointer ids used during the current XR session, keyed by controller owner so near and far features
    // sharing a numeric id do not unregister each other's session-end hover sweep entry.
    private readonly _sessionPointerIds = new Map<number, Set<object>>();
    // The frame observers of the runInXRFrame callbacks the current session queued (see runInXRFrame), in their places among
    // the other frame observers: the session's end removes those that have not run, so that none reaches a frame of a later
    // session. Weak: an observer that has run is removed from the frame observable, and from here with it.
    private readonly _sessionFrameCallbacks = new WeakSet<Observer<XRFrame>>();
    private _hasSessionFrameCallbacks = false;
    /**
     * Fires when the xr session is initialized: right after requestSession was called and returned with a successful result
     */
    public onXRSessionInit: Observable<XRSession> = new Observable<XRSession>();

    /**
     * Fires when the xr reference space has been initialized
     */
    public onXRReferenceSpaceInitialized: Observable<XRReferenceSpace> = new Observable<XRReferenceSpace>();

    /**
     * Fires when the session manager is rendering the first frame
     */
    public onXRReady: Observable<WebXRSessionManager> = new Observable<WebXRSessionManager>();
    /**
     * Underlying xr session
     */
    public session: XRSession;
    /**
     * The viewer (head position) reference space. This can be used to get the XR world coordinates
     * or get the offset the player is currently at.
     */
    public viewerReferenceSpace: XRReferenceSpace;
    /**
     * Are we currently in the XR loop?
     */
    public inXRFrameLoop: boolean = false;
    /**
     * Are we in an XR session?
     */
    public inXRSession: boolean = false;

    private _worldScalingFactor: number = 1;

    /**
     * Observable raised when the world scale has changed
     */
    public onWorldScaleFactorChangedObservable: Observable<{
        previousScaleFactor: number;
        newScaleFactor: number;
    }> = new Observable(undefined, true);

    /**
     * Scale factor to apply to all XR-related elements (camera, controllers)
     */
    public get worldScalingFactor(): number {
        return this._worldScalingFactor;
    }

    public set worldScalingFactor(value: number) {
        const oldValue = this._worldScalingFactor;
        this._worldScalingFactor = value;
        this.onWorldScaleFactorChangedObservable.notifyObservers({
            previousScaleFactor: oldValue,
            newScaleFactor: value,
        });
    }

    /**
     * @internal
     * Registers a mandatory session-end teardown observer on {@link onXRSessionEnded} that still runs during session
     * teardown even if an earlier public observer sets `eventState.skipNextObservers = true`.
     */
    public _addMandatorySessionEndedObserver(
        callback: (eventData: any, eventState: EventState) => void,
        mask?: number,
        insertFirst?: boolean,
        scope?: any,
        unregisterOnFirstCall?: boolean
    ): Observer<any> {
        const observer = this.onXRSessionEnded._addWithoutNotifyIfTriggered(callback, mask, insertFirst, scope, unregisterOnFirstCall);
        this._mandatorySessionEndedObservers.add(observer);
        return observer;
    }

    /**
     * Constructs a WebXRSessionManager, this must be initialized within a user action before usage
     * @param scene The scene which the session should be created for
     */
    constructor(
        /** The scene which the session should be created for */
        public scene: Scene
    ) {
        this._engine = scene.getEngine();
        this._onEngineDisposedObserver = this._engine.onDisposeObservable.addOnce(() => {
            this._engine = null;
        });
        scene.onDisposeObservable.addOnce(() => {
            this.dispose();
        });

        this._addMandatorySessionEndedObserver(() => {
            // Set the scene's pointer camera to null to stop the XR camera being used for picking.
            scene.cameraToUseForPointers = null;
        });
        // Don't keep the ended session and its layers alive until the next one.
        this._onSessionCleanupObservable.add(() => {
            this._layerRequests = null;
            this._pendingBaseLayer = null;
            this._baseLayerNotInEffect = false;
        });
    }

    /**
     * The current reference space used in this session. This reference space can constantly change!
     * It is mainly used to offset the camera's position.
     */
    public get referenceSpace(): XRReferenceSpace {
        return this._referenceSpace;
    }

    /**
     * Set a new reference space and triggers the observable
     */
    public set referenceSpace(newReferenceSpace: XRReferenceSpace) {
        this._referenceSpace = newReferenceSpace;
        this._referenceSpaceInitialized = true;
        this.onXRReferenceSpaceChanged.notifyObservers(this._referenceSpace);
    }

    /**
     * The mode for the managed XR session
     */
    public get sessionMode(): XRSessionMode {
        return this._sessionMode;
    }

    /**
     * Disposes of the session manager
     * This should be called explicitly by the dev, if required.
     */
    public dispose() {
        // disposing without leaving XR? Exit XR first
        if (this.inXRSession) {
            // eslint-disable-next-line @typescript-eslint/no-floating-promises
            this.exitXRAsync();
        }
        this.onXRReady.clear();
        this.onXRFrameObservable.clear();
        this.onXRSessionEnded.clear();
        this.onXRReferenceSpaceChanged.clear();
        this.onXRReferenceSpaceInitialized.clear();
        this.onXRSessionInit.clear();
        this.onWorldScaleFactorChangedObservable.clear();
        this._engine?.onDisposeObservable.remove(this._onEngineDisposedObserver);
        this._engine = null;
    }

    /**
     * Stops the xrSession and restores the render loop
     * @returns Promise which resolves after it exits XR
     */
    public async exitXRAsync() {
        if (this.session && this.inXRSession) {
            const session = this.session;
            const sessionCleanup = this._sessionCleanup;
            try {
                await session.end();
            } catch {
                Logger.Warn("Could not end XR session.");
                if (this.session === session && this._sessionCleanup === sessionCleanup) {
                    this._sessionEndConfirmed = false;
                }
            }
            if (sessionCleanup && this._sessionCleanup === sessionCleanup) {
                try {
                    sessionCleanup();
                } catch {
                    Logger.Warn("Could not fully clean up XR state after the session ended.");
                }
            }
        }
    }

    /**
     * Attempts to set the framebuffer-size-normalized viewport to be rendered this frame for this view.
     * In the event of a failure, the supplied viewport is not updated.
     * @param viewport the viewport to which the view will be rendered
     * @param view the view for which to set the viewport
     * @returns whether the operation was successful
     */
    public trySetViewportForView(viewport: Viewport, view: XRView): boolean {
        return this._eyeRTTProvider?.trySetViewportForView(viewport, view) || false;
    }

    /**
     * Gets the correct render target texture to be rendered this frame for this eye
     * @param eye the eye for which to get the render target
     * @returns the render target for the specified eye or null if not available
     */
    public getRenderTargetTextureForEye(eye: XREye): Nullable<RenderTargetTexture> {
        return this._eyeRTTProvider?.getRenderTargetTextureForEye(eye) || null;
    }

    /**
     * Gets the correct render target texture to be rendered this frame for this view
     * @param view the view for which to get the render target
     * @returns the render target for the specified view or null if not available
     */
    public getRenderTargetTextureForView(view: XRView): Nullable<RenderTargetTexture> {
        return this._eyeRTTProvider?.getRenderTargetTextureForView(view) || null;
    }

    /** @internal */
    public _setCurrentFrameViewCount(frame: Nullable<XRFrame>, viewCount: number): void {
        this._currentFrameViewCountFrame = frame;
        this._currentFrameViewCount = viewCount;
    }

    /** @internal */
    public _getCurrentFrameViewCount(): number | undefined {
        const frame = this.currentFrame;
        if (!frame) {
            return undefined;
        }
        if (this._currentFrameViewCountFrame === frame) {
            return this._currentFrameViewCount;
        }
        if (this.referenceSpace && typeof frame.getViewerPose === "function") {
            const pose = frame.getViewerPose(this.referenceSpace);
            if (pose) {
                this._currentFrameViewCountFrame = frame;
                this._currentFrameViewCount = pose.views.length;
                return this._currentFrameViewCount;
            }
        }
        return undefined;
    }

    /**
     * The base layer's render target provider, or null in an XR frame whose render state does not hold the base layer:
     * the camera then has no eye render target, as in a session without a base layer.
     */
    private get _eyeRTTProvider(): Nullable<WebXRLayerRenderTargetTextureProvider> {
        return this._baseLayerNotInEffect ? null : this._baseLayerRTTProvider;
    }

    /**
     * Checks whether the current XR view exposes the dynamic viewport scaling API.
     * API availability does not guarantee that the active XR device will change the viewport dimensions.
     * This method must be called during an active XR frame.
     * @param viewIndex the index of the view in the current viewer pose
     * @returns whether dynamic viewport scaling is exposed for the view
     * @see https://playground.babylonjs.com/#BAGIIM#0
     */
    public isViewportScaleSupported(viewIndex: number): boolean {
        const view = this._getCurrentXRView(viewIndex);
        return "recommendedViewportScale" in view && typeof view.requestViewportScale === "function";
    }

    /**
     * Gets the runtime-recommended viewport scale for the current XR view.
     * A number is returned when the runtime has a recommendation, `null` when the API is supported but
     * the runtime has no recommendation, and `undefined` when the API is not supported.
     * This method must be called during an active XR frame.
     * @param viewIndex the index of the view in the current viewer pose
     * @returns the recommended viewport scale, `null` when no recommendation is available, or `undefined` when unsupported
     * @see https://playground.babylonjs.com/#BAGIIM#0
     */
    public getRecommendedViewportScale(viewIndex: number): Nullable<number> | undefined {
        const view = this._getCurrentXRView(viewIndex);
        if (!("recommendedViewportScale" in view) || typeof view.requestViewportScale !== "function") {
            return undefined;
        }
        return view.recommendedViewportScale ?? null;
    }

    /**
     * Requests a viewport scale for the current XR view.
     * The request is a hint to the runtime. Babylon uses the native viewport returned on subsequent frames
     * and does not derive viewport dimensions from this value. Pass `1` to restore the full viewport scale;
     * `null` follows the native no-op behavior. Native ignored-value, clamping, and exception behavior is preserved.
     * Requests made from an application observer of `onXRFrameObservable` apply to a future frame because
     * Babylon's camera acquires the current frame's viewport before notifying application observers.
     * This method must be called during an active XR frame.
     * @param viewIndex the index of the view in the current viewer pose
     * @param scale the viewport scale requested from the runtime
     * @see https://playground.babylonjs.com/#BAGIIM#0
     */
    public requestViewportScale(viewIndex: number, scale: Nullable<number>): void {
        const view = this._getCurrentXRView(viewIndex);
        if (!("recommendedViewportScale" in view) || typeof view.requestViewportScale !== "function") {
            throw new Error(`Dynamic viewport scaling is not supported for XR view ${viewIndex}.`);
        }
        view.requestViewportScale(scale);
    }

    private _getCurrentXRView(viewIndex: number): XRView {
        if (!this.inXRSession || !this.session) {
            throw new Error("Dynamic viewport scaling requires an active XR session.");
        }
        if (!this.inXRFrameLoop || !this.currentFrame) {
            throw new Error("Dynamic viewport scaling must be used during an active XR frame.");
        }
        if (!this._referenceSpaceInitialized) {
            throw new Error("Dynamic viewport scaling requires an initialized XR reference space.");
        }
        if (!Number.isInteger(viewIndex) || viewIndex < 0) {
            throw new RangeError("The XR view index must be a non-negative integer.");
        }

        const pose = this.currentFrame.getViewerPose(this.referenceSpace);
        if (!pose || viewIndex >= pose.views.length) {
            throw new RangeError(`XR view ${viewIndex} is not available in the current viewer pose.`);
        }
        return pose.views[viewIndex];
    }

    /**
     * Obtains the XR graphics binding for the current session, creating it lazily.
     * This is the API-agnostic seam used by WebGL and WebGPU XR features to share a binding.
     * @returns the XR graphics binding for the current session
     * @internal
     */
    public _getGraphicsBinding(): WebXRGraphicsBinding {
        if (!this._engine) {
            throw new Error("Cannot create the XR graphics binding: the engine has been disposed.");
        }
        if (!this.session) {
            throw new Error("Cannot create the XR graphics binding before the XR session is initialized.");
        }
        if (!this._graphicsBinding) {
            this._graphicsBinding = this._engine.isWebGPU
                ? WebXRWebGPUGraphicsBinding.CreateFromEngine(this.session, this._engine)
                : WebXRWebGLGraphicsBinding.CreateFromEngine(this.session, this._engine);
        }
        return this._graphicsBinding;
    }

    /**
     * Creates a WebXRRenderTarget object for the XR session
     * @param options optional options to provide when creating a new render target
     * @returns a WebXR render target to which the session can render
     */
    public getWebXRRenderTarget(options?: WebXRManagedOutputCanvasOptions): WebXRRenderTarget {
        const engine = this.scene.getEngine();
        if (this._xrNavigator.xr.native) {
            return new NativeXRRenderTarget(this);
        } else {
            options = options || WebXRManagedOutputCanvasOptions.GetDefaults(engine);
            options.canvasElement = options.canvasElement || engine.getRenderingCanvas() || undefined;
            return new WebXRManagedOutputCanvas(this, options);
        }
    }

    /**
     * Initializes the manager
     * After initialization enterXR can be called to start an XR session
     * @returns Promise which resolves after it is initialized
     */
    public async initializeAsync(): Promise<void> {
        // Check if the browser supports webXR
        this._xrNavigator = navigator;
        if (!this._xrNavigator.xr) {
            throw new Error("WebXR not supported on this browser.");
        }
    }

    /**
     * Initializes an xr session
     * @param xrSessionMode mode to initialize
     * @param xrSessionInit defines optional and required values to pass to the session builder
     * @returns a promise which will resolve once the session has been initialized
     */
    public async initializeSessionAsync(xrSessionMode: XRSessionMode = "immersive-vr", xrSessionInit: XRSessionInit = {}): Promise<XRSession> {
        const onSessionAcquired = this._onSessionAcquired;
        this._onSessionAcquired = null;

        const isWebGPU = !!this._engine?.isWebGPU;
        if (isWebGPU && !IsWebGPUXREngineCompatible(this._engine!)) {
            throw new Error(WebGPUXREngineNotCompatibleErrorMessage);
        }
        if (isWebGPU && !WebXRSessionManager.IsWebGPUXRSupported) {
            throw new Error(WebGPUXRNotSupportedErrorMessage);
        }

        // A WebGPU engine requires a WebGPU-compatible XR session (per the WebXR/WebGPU binding spec).
        // The "webgpu" feature descriptor is requested as a *required* feature: a WebGPU engine cannot
        // fall back to a WebGL-compatible session. WebGL engines leave xrSessionInit untouched.
        if (isWebGPU) {
            const requiredFeatures = xrSessionInit.requiredFeatures ? [...xrSessionInit.requiredFeatures] : [];
            if (!requiredFeatures.includes("webgpu")) {
                requiredFeatures.push("webgpu");
            }
            xrSessionInit = { ...xrSessionInit, requiredFeatures };
        }

        let session: XRSession;
        try {
            session = await this._xrNavigator.xr.requestSession(xrSessionMode, xrSessionInit);
        } catch (error) {
            const isNotSupportedError = typeof error === "object" && error !== null && "name" in error && error.name === "NotSupportedError";
            if (isWebGPU && isNotSupportedError) {
                throw new Error(WebGPUXRSessionNotSupportedErrorMessage, { cause: error });
            }
            throw error;
        }

        this._sessionId++;
        this.session = session;
        this._layerRequests = null;
        this._pendingBaseLayer = null;
        this._baseLayerNotInEffect = false;
        // No XR frame of this session has started yet (see _useBaseLayerWrapperWhenInEffect).
        this.currentFrame = null;
        this._currentFrameViewCountFrame = null;
        this._currentFrameViewCount = undefined;
        this._sessionEndConfirmed = true;
        this._referenceSpaceInitialized = false;
        this._sessionMode = xrSessionMode;
        this.inXRSession = true;

        // handle when the session is ended (By calling session.end or device ends its own session eg. pressing home button on phone)
        let sessionCleanupComplete = false;
        const cleanupSession = () => {
            if (sessionCleanupComplete) {
                return;
            }
            sessionCleanupComplete = true;
            this._sessionCleanup = null;
            this._currentFrameViewCountFrame = null;
            this._currentFrameViewCount = undefined;
            this.inXRSession = false;
            this._referenceSpaceInitialized = false;

            // Cache the value of engine in case it is disposed during onXRSessionEnded callbacks
            const engine = this._engine;

            try {
                // Every end observer, then every cleanup observer, runs even after one throws: each releases what it holds
                // for the session (the features manager detaches the features, the input removes its sources), and the ones
                // after it would otherwise hold theirs. The first error surfaces once all have run.
                const endFailure = NotifyEveryObserver(this.onXRSessionEnded, null, this._mandatorySessionEndedObservers);
                const cleanupFailure = NotifyEveryObserver(this._onSessionCleanupObservable, undefined);
                let failure = endFailure || cleanupFailure;
                // No frame follows the end of the session: what waited for its next frame does not wait for a later
                // session's, and a press the session's inputs dispatched whose pointer up was left for that frame (e.g. by a
                // feature detached at the end) is canceled now, once every observer has released its own. Only those presses:
                // an application's own simulated presses go on, whatever their pointer ids, and so do another manager's.
                if (this._hasSessionFrameCallbacks) {
                    this._hasSessionFrameCallbacks = false;
                    for (const observer of this.onXRFrameObservable.observers) {
                        if (this._sessionFrameCallbacks.has(observer)) {
                            this.onXRFrameObservable.remove(observer);
                        }
                    }
                }
                try {
                    this.scene._inputManager._cancelSimulatedPresses(this);
                } catch (error) {
                    failure ||= { error };
                }
                if (this._sessionPointerIds.size > 0) {
                    const sessionPointerIds = Array.from(this._sessionPointerIds.keys());
                    this._sessionPointerIds.clear();
                    for (const pointerId of sessionPointerIds) {
                        try {
                            this.scene._inputManager._simulatePointerOut(pointerId, this);
                        } catch (error) {
                            failure ||= { error };
                        }
                    }
                }
                if (failure) {
                    throw failure.error;
                }
            } finally {
                try {
                    if (engine && !engine.isDisposed) {
                        // make sure dimensions object is restored
                        engine.framebufferDimensionsObject = null;

                        // Restore frame buffer to avoid clear on xr framebuffer after session end
                        engine.restoreDefaultFramebuffer();

                        // Need to restart render loop as after the session is ended the last request for new frame will never call callback
                        engine.customAnimationFrameRequester = null;
                        engine._renderLoop();
                    }
                } finally {
                    this._releaseSessionRenderTargets();
                }
            }
        };
        this._sessionCleanup = cleanupSession;
        onSessionAcquired?.(session);
        session.addEventListener("end", cleanupSession, { once: true });

        try {
            this.onXRSessionInit.notifyObservers(session);
        } catch (error) {
            let sessionEnded = false;
            try {
                await session.end();
                sessionEnded = true;
            } catch {
                Logger.Warn("Could not end XR session after initialization failed.");
            }
            if (sessionEnded) {
                try {
                    cleanupSession();
                } catch {
                    Logger.Warn("Could not fully clean up XR state after initialization failed.");
                }
            }
            throw error;
        }

        return this.session;
    }

    /**
     * Checks if a session would be supported for the creation options specified
     * @param sessionMode session mode to check if supported eg. immersive-vr
     * @returns A Promise that resolves to true if supported and false if not
     */
    public async isSessionSupportedAsync(sessionMode: XRSessionMode): Promise<boolean> {
        return await WebXRSessionManager.IsSessionSupportedAsync(sessionMode);
    }

    /**
     * Resets the reference space to the one started the session
     */
    public resetReferenceSpace() {
        this.referenceSpace = this.baseReferenceSpace;
    }

    /**
     * Starts rendering to the xr layer
     */
    public runXRRenderLoop() {
        if (!this.inXRSession || !this._engine) {
            return;
        }

        // Tell the engine's render loop to be driven by the xr session's refresh rate and provide xr pose information
        this._engine.customAnimationFrameRequester = {
            requestAnimationFrame: (callback: FrameRequestCallback) => this.session.requestAnimationFrame(callback),
            renderFunction: (timestamp: number, xrFrame: Nullable<XRFrame>) => {
                if (!this.inXRSession || !this._engine) {
                    return;
                }
                // Store the XR frame and timestamp in the session manager
                this.currentFrame = xrFrame;
                this.currentTimestamp = timestamp;
                if (xrFrame) {
                    this.inXRFrameLoop = true;
                    // Before reading the base layer's framebuffer dimensions for this frame.
                    this._applyPendingBaseLayer(xrFrame);
                    // The drawing buffer can disappear before webglcontextlost reaches the engine.
                    // Keep the frame loop alive without asking the XR cameras to bind a missing target.
                    const layer = this._baseLayerWrapper;
                    if (layer instanceof WebXRWebGLLayerWrapper && (layer.getWidth() === 0 || layer.getHeight() === 0)) {
                        const engine = this._engine;
                        const skip = engine.skipFrameRender;
                        engine.skipFrameRender = true;
                        try {
                            engine._renderLoop();
                        } finally {
                            engine.skipFrameRender = skip;
                            engine.framebufferDimensionsObject = null;
                            this.inXRFrameLoop = false;
                        }
                        return;
                    }
                    const framebufferDimensionsObject = this._eyeRTTProvider?.getFramebufferDimensions() || null;
                    // equality can be tested as it should be the same object
                    if (this._engine.framebufferDimensionsObject !== framebufferDimensionsObject) {
                        this._engine.framebufferDimensionsObject = framebufferDimensionsObject;
                    }
                    this.onXRFrameObservable.notifyObservers(xrFrame);
                    this._engine._renderLoop();
                    this._engine.framebufferDimensionsObject = null;
                    this.inXRFrameLoop = false;
                }
            },
        };

        this._engine.framebufferDimensionsObject = this._baseLayerRTTProvider?.getFramebufferDimensions() || null;
        this.onXRFrameObservable.addOnce(() => {
            this.onXRReady.notifyObservers(this);
        });

        // Stop window's animation frame and trigger sessions animation frame
        if (typeof window !== "undefined" && window.cancelAnimationFrame) {
            window.cancelAnimationFrame(this._engine._frameHandler);
        }
        this._engine._renderLoop();
    }

    /**
     * Sets the reference space on the xr session
     * @param referenceSpaceType space to set
     * @returns a promise that will resolve once the reference space has been set
     */
    public async setReferenceSpaceTypeAsync(referenceSpaceType: XRReferenceSpaceType = "local-floor"): Promise<XRReferenceSpace> {
        const originatingSession = this.session;
        const originatingSessionId = this._sessionId;
        const ensureOriginatingSessionActive = () => {
            if (!originatingSession || !this.inXRSession || this.session !== originatingSession || this._sessionId !== originatingSessionId) {
                throw new Error("XR session ended before reference space initialization completed.");
            }
        };
        ensureOriginatingSessionActive();

        let referenceSpace: XRReferenceSpace;
        let viewerReferenceSpace: Nullable<XRReferenceSpace> = null;
        try {
            referenceSpace = await originatingSession.requestReferenceSpace(referenceSpaceType);
        } catch (rejectionReason) {
            ensureOriginatingSessionActive();
            Logger.Error("XR.requestReferenceSpace failed for the following reason: ");
            Logger.Error(rejectionReason);
            Logger.Log('Defaulting to universally-supported "viewer" reference space type.');

            try {
                viewerReferenceSpace = (await originatingSession.requestReferenceSpace("viewer")) as XRReferenceSpace;
                ensureOriginatingSessionActive();
                const heightCompensation = new XRRigidTransform({ x: 0, y: -this.defaultHeightCompensation, z: 0 });
                referenceSpace = viewerReferenceSpace.getOffsetReferenceSpace(heightCompensation);
            } catch (rejectionReason) {
                ensureOriginatingSessionActive();
                Logger.Error(rejectionReason);
                // eslint-disable-next-line no-throw-literal
                throw 'XR initialization failed: required "viewer" reference space type not supported.';
            }
        }
        ensureOriginatingSessionActive();
        // create viewer reference space before setting the first reference space
        let resolvedViewerReferenceSpace = viewerReferenceSpace;
        if (!resolvedViewerReferenceSpace) {
            try {
                resolvedViewerReferenceSpace = (await originatingSession.requestReferenceSpace("viewer")) as XRReferenceSpace;
            } catch (rejectionReason) {
                ensureOriginatingSessionActive();
                throw rejectionReason;
            }
            ensureOriginatingSessionActive();
        }
        this.viewerReferenceSpace = resolvedViewerReferenceSpace;
        // initialize the base and offset (currently the same)
        this.referenceSpace = this.baseReferenceSpace = referenceSpace;
        ensureOriginatingSessionActive();
        this.onXRReferenceSpaceInitialized.notifyObservers(referenceSpace);
        return this.referenceSpace;
    }

    /**
     * The layers of the render state most recently accepted in this session through {@link updateRenderState} or
     * {@link updateRenderStateAsync}. A render state update takes effect when the next XR frame starts, so until then
     * `session.renderState` still holds the previous layers. Rejected and still pending updates are not included.
     * @internal
     */
    public get _requestedRenderStateLayers(): readonly XRLayer[] {
        const requests = this._layerRequests;
        return (requests && requests.session === this.session ? requests.accepted : null) ?? this.session?.renderState?.layers ?? [];
    }

    /**
     * Requests a render state update, and records its layers once the session accepts it: when the call returns, or, for
     * runtimes that return a promise, when that promise resolves (in request order). A rejected update is not recorded.
     * @param state the render state to request
     * @param onSettled for a request that sets layers or a base layer: called once the session accepted the request (true)
     * or rejected it through the returned promise (false). A synchronous rejection throws instead.
     * @returns what `XRSession.updateRenderState` returned
     */
    private _requestRenderState(state: XRRenderStateInit, onSettled?: (accepted: boolean) => void): unknown {
        const layers = state.baseLayer ? [] : state.layers ? [...state.layers] : null;
        // A synchronous rejection throws here, before anything is recorded.
        const result: unknown = this.session.updateRenderState(state);
        if (layers) {
            let requests = this._layerRequests;
            if (!requests || requests.session !== this.session) {
                requests = this._layerRequests = {
                    session: this.session,
                    accepted: null,
                    everAccepted: new WeakSet(),
                    acceptedId: 0,
                    nextId: 0,
                    pending: [],
                    settled: null,
                    queued: [],
                };
            }
            const id = ++requests.nextId;
            if (IsPromiseLike(result)) {
                const pending = { layers, id };
                requests.pending.push(pending);
                requests.settled = this._settleRenderStateRequestAsync(requests, requests.settled, result, pending, onSettled);
            } else {
                WebXRSessionManager._RecordAcceptedLayers(requests, layers);
                if (id > requests.acceptedId) {
                    requests.accepted = layers;
                    requests.acceptedId = id;
                }
                onSettled?.(true);
            }
        }
        return result;
    }

    private async _settleRenderStateRequestAsync(
        requests: NonNullable<WebXRSessionManager["_layerRequests"]>,
        previous: Nullable<Promise<void>>,
        result: PromiseLike<void>,
        pending: { layers: XRLayer[]; id: number },
        onSettled?: (accepted: boolean) => void
    ): Promise<void> {
        // Settle in request order, so that an earlier request never overwrites a later one.
        if (previous) {
            await previous;
        }
        let accepted = true;
        try {
            await result;
        } catch {
            // Rejected: the caller learns of it through the promise it was given.
            accepted = false;
        }
        requests.pending.splice(requests.pending.indexOf(pending), 1);
        if (accepted) {
            WebXRSessionManager._RecordAcceptedLayers(requests, pending.layers);
        }
        if (accepted && pending.id > requests.acceptedId) {
            requests.accepted = pending.layers;
            requests.acceptedId = pending.id;
        }
        if (!requests.pending.length) {
            requests.settled = null;
        }
        // Once the session has ended, nothing the request asked for applies anymore.
        const current = this._layerRequests === requests;
        try {
            onSettled?.(accepted && current);
        } catch (error) {
            // Later requests settle after this one: keep the chain going.
            Logger.Warn(["Could not apply a render state update.", error]);
        }
        if (current && !requests.settled) {
            this._runQueuedLayerEdits(requests);
        }
    }

    /**
     * Edits the layers of the render state: `edit` receives the layers of the last accepted request and returns the new
     * list, or null to leave the render state as it is. While earlier requests are pending, the edit waits until they are
     * accepted or rejected, so that it starts from the render state the session settled on and never overwrites a newer
     * request. A rejected edit is logged; the layers it took out stay in the render state.
     * @param edit computes the new layers from the current ones, or throws if they would be invalid, which rejects the edit; it
     * must not have side effects, see {@link _projectedRenderStateLayers}
     * @param onSettled called with true once the session accepted the edit (or the edit left the render state as it was),
     * or with false once the session rejected it or ended before it applied. Not called outside a session.
     * @param adds the only layer the edit can put in the render state, if any: every other layer of its result is in the
     * layers it receives
     * @param stillAdds whether the edit still adds `adds` when it runs (it can wait for earlier requests to settle)
     * @internal
     */
    public _editRenderStateLayers(
        edit: (layers: readonly XRLayer[]) => Nullable<XRLayer[]>,
        onSettled?: (accepted: boolean) => void,
        adds: Nullable<XRLayer> = null,
        stillAdds?: () => boolean
    ): void {
        if (!this.session || !this.inXRSession) {
            return;
        }
        const requests = this._layerRequests;
        if (requests && requests.session === this.session && (requests.settled || requests.queued.length)) {
            requests.queued.push({ edit, onSettled, adds, stillAdds });
            return;
        }
        this._runLayerEdit(edit, onSettled);
    }

    private _runLayerEdit(edit: (layers: readonly XRLayer[]) => Nullable<XRLayer[]>, onSettled?: (accepted: boolean) => void): void {
        let layers: Nullable<XRLayer[]>;
        try {
            layers = edit(this._requestedRenderStateLayers);
        } catch (error) {
            // The layers the edit computed are invalid (for example, too many): it is rejected without a request.
            Logger.Warn(["Could not apply a render state update.", error]);
            onSettled?.(false);
            return;
        }
        if (!layers) {
            onSettled?.(true);
            return;
        }
        let settled = false;
        try {
            this._requestRenderState({ layers }, (accepted) => {
                settled = true;
                if (!accepted) {
                    Logger.Warn("The XR session rejected a render state update.");
                }
                onSettled?.(accepted);
            });
        } catch (error) {
            if (settled) {
                // Accepted, and applying it threw: like a promise-returning host, don't report it as rejected as well.
                Logger.Warn(["Could not apply a render state update.", error]);
                return;
            }
            Logger.Warn(["The XR session rejected a render state update.", error]);
            onSettled?.(false);
        }
    }

    private _runQueuedLayerEdits(requests: NonNullable<WebXRSessionManager["_layerRequests"]>): void {
        // An edit that makes a request the session answers with a promise waits for it again.
        while (requests.queued.length && !requests.settled && this._layerRequests === requests && this.inXRSession) {
            const queued = requests.queued.shift()!;
            this._runLayerEdit(queued.edit, queued.onSettled);
        }
    }

    /**
     * The layers of the render state once every pending request is accepted and every queued edit applies: what the
     * session will compose if nothing is rejected. Use it to check limits before adding a layer.
     * @internal
     */
    public get _projectedRenderStateLayers(): readonly XRLayer[] {
        let layers = this._requestedRenderStateLayers;
        const requests = this._layerRequests;
        if (requests && requests.session === this.session) {
            const latest = requests.pending.length ? requests.pending[requests.pending.length - 1] : null;
            if (latest && latest.id > requests.acceptedId) {
                layers = latest.layers;
            }
            for (const queued of requests.queued) {
                try {
                    layers = queued.edit(layers) ?? layers;
                } catch {
                    // The edit will be rejected when it runs, leaving the layers as they are.
                }
            }
        }
        return layers;
    }

    /**
     * Disposes a layer wrapper that the session no longer uses. If a step of its disposal throws, the wrapper still releases
     * what it can (disposing it again retries the rest) and the error is logged, so that the caller goes on releasing the
     * others.
     * @param wrappedLayer the layer wrapper to dispose
     * @param destroyNativeLayer false to leave its native layer alone, because the runtime may still be composing it
     */
    private static _DisposeLayerWrapper(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>, destroyNativeLayer: boolean): void {
        try {
            if (destroyNativeLayer) {
                wrappedLayer.dispose();
            } else {
                wrappedLayer._disposeKeepingNativeLayer();
            }
        } catch (error) {
            Logger.Warn(["Could not dispose an XR layer wrapper.", error]);
        }
    }

    private static _RecordAcceptedLayers(requests: NonNullable<WebXRSessionManager["_layerRequests"]>, layers: readonly XRLayer[]): void {
        for (const layer of layers) {
            requests.everAccepted.add(layer);
        }
    }

    private static async _WarnIfRejectedAsync(result: PromiseLike<void>): Promise<void> {
        try {
            await result;
        } catch {
            Logger.Warn("The XR session rejected a render state update.");
        }
    }

    /**
     * Whether the session may still use a layer: it is the base layer, in the render state in effect, in the last
     * accepted request, in a request the session has not settled yet, or added by an edit waiting for those requests
     * (see {@link _editRenderStateLayers}).
     * A runtime that does not report the layers it composes (no `session.renderState.layers`) may compose a layer that the
     * app put in the render state on the XRSession directly, which cannot be seen. A layer that no request accepted through
     * this session manager in this session included is therefore in use until the session ends; once one did, the last
     * accepted request tells (a later request replaces the whole list).
     * @param wrappedLayer the layer wrapper to check
     * @returns whether the session may still use the layer
     */
    private _isLayerInUse(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>): boolean {
        if (wrappedLayer === this._baseLayerWrapper) {
            return true;
        }
        const layer = wrappedLayer.layer;
        const effective = this.session?.renderState?.layers;
        if ((effective && effective.includes(layer)) || this._requestedRenderStateLayers.includes(layer)) {
            return true;
        }
        const requests = this._layerRequests;
        const recorded = requests && requests.session === this.session ? requests : null;
        if (!effective && !recorded?.everAccepted.has(layer)) {
            return true;
        }
        if (recorded) {
            for (const pending of recorded.pending) {
                if (pending.layers.includes(layer)) {
                    return true;
                }
            }
            // An edit waiting for the pending requests to settle can still put the layer in the render state: destroyed
            // before that, the request would hold a destroyed layer. Each queued edit recorded the layer it can add, so this
            // runs every XR frame without replaying the edits (an edit otherwise only keeps or takes out layers).
            for (const queued of recorded.queued) {
                if (queued.adds === layer && (!queued.stillAdds || queued.stillAdds())) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Disposes a layer wrapper once the session no longer uses its layer.
     * `updateRenderState` takes effect when the next XR frame starts, and destroying a layer that is still in the render
     * state in effect can crash the runtime. During a session, the wrapper is disposed when an XR frame starts after the
     * frame in which the session stopped using it (see {@link _isLayerInUse}), or when the session ends, however it ends.
     * A session that never ends (for example, `session.end()` never settles) is still using its layers, so they stay until
     * it ends. Outside a session, it is disposed now; if ending the session failed, the runtime may still be composing the
     * layer, so only what Babylon owns is released.
     * @param wrappedLayer the layer wrapper to dispose
     * @internal
     */
    public _retireLayerWrapper(wrappedLayer: WebXRLayerWrapper<WebXRSupportedLayerType>): void {
        if (!this.inXRSession) {
            WebXRSessionManager._DisposeLayerWrapper(wrappedLayer, this._sessionEndConfirmed);
            return;
        }
        if (this._isLayerWrapperRetired(wrappedLayer)) {
            return;
        }
        this._retiredLayers.push({ wrappedLayer, frame: this.currentFrame, timestamp: this.currentTimestamp });
        this._observeFrameStarts();
    }

    /**
     * Makes a layer the base layer, whose render target provider feeds the WebXR camera, once the render state that holds
     * it is in effect: a render state update takes effect when the next XR frame starts, and until then the session keeps
     * composing the previous base layer. Call it once the session accepted that render state.
     * An accepted render state is the session's pending render state until an XR animation frame applies it (WebXR Device
     * API, 4.1 "XRSession" and 4.3 "Animation Frames"), so this holds before the first XR frame as well: a base layer that is
     * already registered stays until a frame starts with the new one in effect.
     * @param wrappedLayer the new base layer
     * @internal
     */
    public _useBaseLayerWrapperWhenInEffect(wrappedLayer: Nullable<WebXRLayerWrapper>): void {
        if (!this.inXRSession || (!this.currentFrame && !this._baseLayerWrapper)) {
            // No XR frame of this session has started yet and there is no base layer to keep: the first frame uses the new
            // render state, unless a later update supersedes it before that frame, which the start of every frame checks
            // (see _applyPendingBaseLayer).
            this._pendingBaseLayer = null;
            this._switchBaseLayer(wrappedLayer);
            return;
        }
        this._pendingBaseLayer = { wrappedLayer, frame: this.currentFrame, timestamp: this.currentTimestamp };
        this._observeFrameStarts();
    }

    private _switchBaseLayer(wrappedLayer: Nullable<WebXRLayerWrapper>): void {
        // A retired base layer's wrapper keeps its render target provider, and disposes it once the session no longer
        // renders through it: replacing the base layer must not dispose it now.
        const previous = this._baseLayerWrapper;
        if (previous === wrappedLayer) {
            // Unchanged (the app restored the registered base layer, for example): it keeps its provider, retired or not.
            return;
        }
        if (previous && this._isLayerWrapperRetired(previous) && this._baseLayerRTTProvider === previous.renderTargetTextureProvider) {
            this._baseLayerRTTProvider = null;
        }
        this._setBaseLayerWrapper(wrappedLayer);
    }

    /**
     * Observes the start of every XR frame (first, so that the camera renders through the base layer in effect) and the
     * end of the session, while a base layer switch is pending or a layer is retired.
     */
    private _observeFrameStarts(): void {
        if (this._removeRetirementObservers && this._retirementFrameObserver && this._retirementSessionEndedObserver) {
            return;
        }
        const disposeAll = () => {
            this._pendingBaseLayer = null;
            this._baseLayerNotInEffect = false;
            this._disposeRetiredLayers(null);
        };
        if (!this._removeRetirementObservers) {
            // dispose() clears the public observables before the session it ends has ended; this one survives that.
            // Install guaranteed cleanup and the remover before invoking public observable hooks so retired layers
            // and any already-installed frame observer are still released at session end if a public hook throws.
            this._retirementCleanupObserver = this._onSessionCleanupObservable.add(disposeAll);
            this._removeRetirementObservers = () => {
                this.onXRFrameObservable.remove(this._retirementFrameObserver);
                this.onXRSessionEnded.remove(this._retirementSessionEndedObserver);
                this._onSessionCleanupObservable.remove(this._retirementCleanupObserver);
                this._retirementFrameObserver = null;
                this._retirementSessionEndedObserver = null;
                this._retirementCleanupObserver = null;
            };
        }
        if (!this._retirementFrameObserver) {
            this._retirementFrameObserver = this.onXRFrameObservable.add((frame) => this._onFrameStart(frame), undefined, true);
        }
        if (!this._retirementSessionEndedObserver) {
            this._retirementSessionEndedObserver = this._addMandatorySessionEndedObserver(disposeAll);
        }
    }

    /**
     * @param wrappedLayer a layer wrapper
     * @returns whether the wrapper is waiting to be disposed once the session stops using its layer
     * @internal
     */
    public _isLayerWrapperRetired(wrappedLayer: Nullable<WebXRLayerWrapper<WebXRSupportedLayerType>>): boolean {
        if (wrappedLayer) {
            for (const retired of this._retiredLayers) {
                if (retired.wrappedLayer === wrappedLayer) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * @param layer an XR layer
     * @returns the wrapper of the layer if it is waiting to be disposed once the session stops using it, null otherwise
     * @internal
     */
    public _getRetiredLayerWrapper(layer: XRLayer): Nullable<WebXRLayerWrapper<WebXRSupportedLayerType>> {
        for (const retired of this._retiredLayers) {
            if (retired.wrappedLayer.layer === layer) {
                return retired.wrappedLayer;
            }
        }
        return null;
    }

    private _onFrameStart(frame: XRFrame): void {
        this._applyPendingBaseLayer(frame);
        this._disposeRetiredLayers(frame);
    }

    /**
     * Switches to the pending base layer once a frame after the one in which the session accepted it starts with a render
     * state that holds it (see {@link _isBaseLayerInEffect}). A later accepted update can supersede that render state
     * before it takes effect (the app puts the previous layers back, or sets layers of its own): the camera then stays on
     * the current base layer, and the switch stays pending until the pending layer is in effect, another base layer is
     * requested, the pending layer is disposed or the session ends.
     * The render state in effect may hold neither (the app set a projection layer or a base layer of its own): for as long
     * as it does not hold the current base layer, the camera gets no eye render target, see {@link _eyeRTTProvider}.
     * @param frame the XR frame that is starting
     */
    private _applyPendingBaseLayer(frame: XRFrame): void {
        const pending = this._pendingBaseLayer;
        // Some hosts pass the same XRFrame object to every frame callback, so the frame timestamp tells frames apart as well.
        if (pending && (pending.frame !== frame || pending.timestamp !== this.currentTimestamp) && this._isBaseLayerInEffect(pending.wrappedLayer)) {
            this._pendingBaseLayer = null;
            this._switchBaseLayer(pending.wrappedLayer);
            this._baseLayerNotInEffect = false;
            return;
        }
        // Every update accepted so far was accepted before this frame started.
        this._baseLayerNotInEffect = !!this._baseLayerWrapper && !this._isBaseLayerInEffect(this._baseLayerWrapper);
    }

    /**
     * Whether the render state that makes a layer the base layer is in effect, when a frame starts after the one in which
     * the session accepted it.
     * A runtime that reports the layers it composes (`session.renderState` names a base layer or at least one layer)
     * answers directly: the layer is in effect only if that render state holds it, whatever else was requested since.
     * Otherwise (a runtime without `renderState.layers`, or one that composes nothing at the moment) only timing is left: an
     * accepted render state applies when the next frame starts, unless a later request accepted through this session
     * manager replaced its layers with others. An update made directly on the XRSession cannot be seen in that case.
     * @param wrappedLayer the pending base layer, or null for a render state without layers
     * @returns whether the camera can render through the layer in this frame
     */
    private _isBaseLayerInEffect(wrappedLayer: Nullable<WebXRLayerWrapper>): boolean {
        const layer = wrappedLayer?.layer;
        if (layer) {
            return this._isLayerInEffect(layer);
        }
        // A render state without layers is in effect unless the runtime reports one with layers.
        const renderState = this.session?.renderState;
        return !(renderState && (renderState.baseLayer || renderState.layers?.length));
    }

    /**
     * Whether a layer is in the render state in effect, from a frame after the one in which the session accepted the
     * render state that adds it, with the same rule as {@link _isBaseLayerInEffect}: what the runtime reports if it names a
     * base layer or a layer, otherwise the layers of the last request accepted through this session manager.
     * @param layer the layer to check
     * @returns whether the session composes the layer in this frame
     * @internal
     */
    public _isLayerInEffect(layer: XRLayer): boolean {
        const renderState = this.session?.renderState;
        const effective = renderState?.layers;
        if (renderState && (renderState.baseLayer || (effective && effective.length))) {
            return renderState.baseLayer === layer || !!effective?.includes(layer);
        }
        const requests = this._layerRequests;
        const accepted = requests && requests.session === this.session ? requests.accepted : null;
        // A base layer request records no layers.
        return !accepted || !accepted.length || accepted.includes(layer);
    }

    /**
     * Disposes the retired wrappers that the session can no longer use.
     * @param frame the XR frame that is starting, or null to dispose every retired wrapper (the session ended)
     */
    private _disposeRetiredLayers(frame: Nullable<XRFrame>): void {
        // Some hosts pass the same XRFrame object to every frame callback, so the frame timestamp tells frames apart as well.
        const timestamp = this.currentTimestamp;
        // Runs at the start of every XR frame while anything is retired, so it compacts the queue in place and only
        // allocates when something is released.
        const retiredLayers = this._retiredLayers;
        let ready: Nullable<Array<WebXRLayerWrapper<WebXRSupportedLayerType>>> = null;
        let kept = 0;
        for (let index = 0; index < retiredLayers.length; index++) {
            const retired = retiredLayers[index];
            let keep = false;
            if (frame) {
                if (this._isLayerInUse(retired.wrappedLayer)) {
                    // Still in use in this frame.
                    retired.frame = frame;
                    retired.timestamp = timestamp;
                    keep = true;
                } else if (retired.frame === frame && retired.timestamp === timestamp) {
                    // Left the render state during this frame, so it is still in the render state of this frame.
                    keep = true;
                }
            }
            if (keep) {
                retiredLayers[kept++] = retired;
            } else {
                (ready ??= []).push(retired.wrappedLayer);
            }
        }
        if (ready) {
            retiredLayers.length = kept;
            const pendingBaseLayer = this._pendingBaseLayer?.wrappedLayer;
            if (pendingBaseLayer && ready.includes(pendingBaseLayer)) {
                // Disposed before the render state with it took effect: it never will.
                this._pendingBaseLayer = null;
            }
        }
        if (!kept && !this._pendingBaseLayer && !this._baseLayerNotInEffect && this._removeRetirementObservers) {
            this._removeRetirementObservers();
            this._removeRetirementObservers = null;
        }
        if (!ready) {
            return;
        }
        // If ending the session failed, the runtime may still be composing these layers: release only what Babylon owns.
        const destroyNativeLayers = !!frame || this._sessionEndConfirmed;
        for (const wrappedLayer of ready) {
            if (wrappedLayer === this._baseLayerWrapper && this._baseLayerRTTProvider === wrappedLayer.renderTargetTextureProvider) {
                // The wrapper disposes its provider: the session cleanup must not dispose it a second time.
                this._baseLayerRTTProvider = null;
            }
            WebXRSessionManager._DisposeLayerWrapper(wrappedLayer, destroyNativeLayers);
        }
    }

    /**
     * Updates the render state of the session.
     * Note that this is deprecated in favor of WebXRSessionManager.updateRenderState().
     * @param state state to set
     * @returns a promise that resolves once the render state has been updated
     * @deprecated Use updateRenderState() instead.
     */
    public async updateRenderStateAsync(state: XRRenderState): Promise<void> {
        const baseLayerWrapper = state.baseLayer ? this._wrapBaseLayer(state.baseLayer) : null;
        await this._requestRenderState(
            state,
            baseLayerWrapper
                ? (accepted) => {
                      if (accepted) {
                          this._useBaseLayerWrapperWhenInEffect(baseLayerWrapper);
                      }
                  }
                : undefined
        );
    }

    private _wrapBaseLayer(baseLayer: XRWebGLLayer): WebXRLayerWrapper {
        // Setting the base layer in use again keeps its wrapper, and with it the render target provider of that layer.
        if (this._baseLayerWrapper?.layer === baseLayer) {
            return this._baseLayerWrapper;
        }
        return this.isNative ? new NativeXRLayerWrapper(baseLayer) : new WebXRWebGLLayerWrapper(baseLayer);
    }

    /**
     * Disposes the render target providers the session manager owns at the end of a session, and forgets the layer and
     * graphics binding of the session. Every provider is disposed even if an earlier one throws, so that an observer of
     * an old layer's render target cannot strand the render targets of the others; the first error is thrown afterwards.
     */
    private _releaseSessionRenderTargets(): void {
        // On native, the base layer's provider owns its render targets. In the browser, only the providers created for
        // plain XRWebGLLayers are owned here: composition layer providers belong to the feature that created them.
        const providers = this.isNative ? [this._baseLayerRTTProvider] : Array.from(this._plainLayerProviders.values());
        let firstError: unknown;
        let hasError = false;
        try {
            for (const provider of providers) {
                try {
                    provider?.dispose();
                } catch (error) {
                    if (hasError) {
                        Logger.Error(["Error while disposing an XR render target provider", error]);
                    } else {
                        firstError = error;
                        hasError = true;
                    }
                }
            }
        } finally {
            this._plainLayerProviders.clear();
            this._baseLayerRTTProvider = null;
            this._baseLayerWrapper = null;
            this._graphicsBinding = null;
        }
        if (hasError) {
            throw firstError;
        }
    }

    /**
     * @internal
     */
    public _setBaseLayerWrapper(baseLayerWrapper: Nullable<WebXRLayerWrapper>): void {
        if (this._baseLayerWrapper === baseLayerWrapper) {
            return;
        }
        if (this.isNative) {
            this._baseLayerRTTProvider?.dispose();
        }
        this._baseLayerWrapper = baseLayerWrapper;
        if (!this.isNative && baseLayerWrapper instanceof WebXRWebGLLayerWrapper) {
            const provider = this._plainLayerProviders.get(baseLayerWrapper.layer) ?? baseLayerWrapper.createRenderTargetTextureProvider(this);
            this._plainLayerProviders.set(baseLayerWrapper.layer, provider);
            this._baseLayerRTTProvider = provider;
        } else {
            this._baseLayerRTTProvider = baseLayerWrapper?.createRenderTargetTextureProvider(this) || null;
        }
    }

    /**
     * @internal
     */
    public _getBaseLayerWrapper(): Nullable<WebXRLayerWrapper> {
        return this._baseLayerWrapper;
    }

    /**
     * Updates the render state of the session
     * @param state state to set
     */
    public updateRenderState(state: XRRenderStateInit): void {
        this._updateRenderState(state, state.baseLayer ? this._wrapBaseLayer(state.baseLayer) : undefined);
    }

    /**
     * Updates the render state of the session, and switches the base layer once that render state is in effect (see
     * {@link _useBaseLayerWrapperWhenInEffect}). The camera keeps rendering through the current base layer if the session
     * rejects the update.
     * @param state state to set
     * @param baseLayerWrapper the base layer of that render state, if it changes the base layer
     * @internal
     */
    public _updateRenderState(state: XRRenderStateInit, baseLayerWrapper?: Nullable<WebXRLayerWrapper>): void {
        const result = this._requestRenderState(
            state,
            baseLayerWrapper === undefined
                ? undefined
                : (accepted) => {
                      if (accepted) {
                          this._useBaseLayerWrapperWhenInEffect(baseLayerWrapper);
                      }
                  }
        );
        if (IsPromiseLike(result)) {
            // eslint-disable-next-line @typescript-eslint/no-floating-promises
            WebXRSessionManager._WarnIfRejectedAsync(result);
        }
    }

    /**
     * Returns a promise that resolves with a boolean indicating if the provided session mode is supported by this browser
     * @param sessionMode defines the session to test
     * @returns a promise with boolean as final value
     */
    public static async IsSessionSupportedAsync(sessionMode: XRSessionMode): Promise<boolean> {
        if (!(navigator as any).xr) {
            return false;
        }
        // When the specs are final, remove supportsSession!
        const functionToUse = (navigator as any).xr.isSessionSupported || (navigator as any).xr.supportsSession;
        if (!functionToUse) {
            return false;
        } else {
            try {
                const result = functionToUse.call((navigator as any).xr, sessionMode);
                const returnValue = typeof result === "undefined" ? true : result;
                return returnValue;
            } catch (e: any) {
                Logger.Warn(e);
                return false;
            }
        }
    }

    /**
     * Returns whether the runtime exposes the WebGPU-XR binding APIs required by Babylon.js.
     *
     * This is an advisory check only. XR session negotiation can still fail for the active device,
     * permissions, or adapter. A WebGPU engine intended for XR must also be created with
     * `xrCompatible: true`.
     * @returns whether the required XRGPUBinding projection APIs are exposed
     * @experimental WebGPU-XR support is experimental and may change.
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention
    public static get IsWebGPUXRSupported(): boolean {
        return IsWebGPUXRSupported();
    }

    /**
     * Returns true if Babylon.js is using the BabylonNative backend, otherwise false
     */
    public get isNative(): boolean {
        return this._xrNavigator.xr.native ?? false;
    }

    /**
     * The current frame rate as reported by the device
     */
    public get currentFrameRate(): number | undefined {
        return this.session?.frameRate;
    }

    /**
     * A list of supported frame rates (only available in-session!
     */
    public get supportedFrameRates(): Float32Array | undefined {
        return this.session?.supportedFrameRates;
    }

    /**
     * Set the framerate of the session.
     * @param rate the new framerate. This value needs to be in the supportedFrameRates array
     * @returns a promise that resolves once the framerate has been set
     */
    // eslint-disable-next-line @typescript-eslint/naming-convention
    public async updateTargetFrameRate(rate: number): Promise<void> {
        return await this.session.updateTargetFrameRate(rate);
    }

    /**
     * Run a callback in the xr render loop
     * @param callback the callback to call when in XR Frame
     * @param ignoreIfNotInSession if true (the default), the callback runs in the current session only: it is ignored if no
     * session is running, and dropped if the session ends before its next frame. If false and no session is running, it runs
     * first thing on the next session.
     */
    public runInXRFrame(callback: () => void, ignoreIfNotInSession = true): void {
        if (this.inXRFrameLoop) {
            callback();
        } else if (this.inXRSession || !ignoreIfNotInSession) {
            // In its place among the frame observers, whichever way it is queued
            const observer = this.onXRFrameObservable.addOnce(callback);
            if (this.inXRSession && ignoreIfNotInSession) {
                this._sessionFrameCallbacks.add(observer);
                this._hasSessionFrameCallbacks = true;
            }
        }
    }

    /**
     * Gives a controller of an XR feature the pointer id its simulated pointer events carry. Every controller of every feature
     * gets its own, so that two inputs never share a pointer (Pointer Events: a pointerId identifies one pointer). The presses
     * the features dispatch belong to this manager (see InputManager._simulatePointerDown): when the session ends, those
     * still held are canceled, and no other press is.
     * @param owner optional controller registration owner for per-controller unregistration
     * @returns the pointer id
     * @internal
     */
    public _allocatePointerId(owner?: object): number {
        const id = WebXRSessionManager._NextPointerId++;
        this._registerSessionPointerId(id, owner);
        return id;
    }

    /**
     * Records a feature-allocated pointer id as belonging to the active XR session so its hover is retired when the session ends.
     * @param pointerId the pointer id
     * @param owner optional controller registration owner for per-controller unregistration
     * @internal
     */
    public _registerSessionPointerId(pointerId: number, owner: object = WebXRSessionManager._DefaultPointerOwner): void {
        let owners = this._sessionPointerIds.get(pointerId);
        if (!owners) {
            owners = new Set<object>();
            this._sessionPointerIds.set(pointerId, owners);
        }
        owners.add(owner);
    }

    /**
     * Removes a controller's pointer id registration from the active XR session once its detach cleanup has finished.
     * @param pointerId the pointer id
     * @param owner optional controller registration owner for per-controller unregistration
     * @internal
     */
    public _unregisterSessionPointerId(pointerId: number, owner: object = WebXRSessionManager._DefaultPointerOwner): void {
        const owners = this._sessionPointerIds.get(pointerId);
        if (!owners) {
            return;
        }
        owners.delete(owner);
        if (owners.size === 0) {
            this._sessionPointerIds.delete(pointerId);
        }
    }

    /**
     * Check if fixed foveation is supported on this device
     */
    public get isFixedFoveationSupported(): boolean {
        return this._baseLayerWrapper?.isFixedFoveationSupported || false;
    }

    /**
     * Get the fixed foveation currently set, as specified by the webxr specs
     * If this returns null, then fixed foveation is not supported
     */
    public get fixedFoveation(): Nullable<number> {
        return this._baseLayerWrapper?.fixedFoveation ?? null;
    }

    /**
     * Set the fixed foveation to the specified value, as specified by the webxr specs
     * This value will be normalized to be between 0 and 1, 1 being max foveation, 0 being no foveation
     */
    public set fixedFoveation(value: Nullable<number>) {
        const val = Math.max(0, Math.min(1, value || 0));
        if (this._baseLayerWrapper) {
            this._baseLayerWrapper.fixedFoveation = val;
        }
    }

    /**
     * Get the features enabled on the current session
     * This is only available in-session!
     * @see https://www.w3.org/TR/webxr/#dom-xrsession-enabledfeatures
     */
    public get enabledFeatures(): Nullable<string[]> {
        return this.session?.enabledFeatures ?? null;
    }
}
