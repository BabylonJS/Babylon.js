import { Logger } from "../Misc/logger";
import { EventState, type Observer, Observable } from "../Misc/observable";
import { type Nullable } from "../types";
import { type IDisposable, type Scene } from "../scene";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture";
import { type WebXRRenderTarget } from "./webXRTypes";
import { WebXRManagedOutputCanvas, WebXRManagedOutputCanvasOptions } from "./webXRManagedOutputCanvas";
import { type IWebXRRenderTargetTextureProvider, type WebXRLayerRenderTargetTextureProvider } from "./webXRRenderTargetTextureProvider";
import { type Viewport } from "../Maths/math.viewport";
import { type WebXRLayerWrapper } from "./webXRLayerWrapper";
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
// (scope, mask, unregisterOnNextCall, skipNextObservers) and continuing past a throwing observer; returns the first error thrown, if any.
function NotifyEveryObserver<T>(observable: Observable<T>, eventData: T, mandatoryObservers?: WeakSet<Observer<any>>, mask: number = -1): Nullable<{ error: unknown }> {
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
    private _referenceSpaceInitialized = false;
    private readonly _mandatorySessionEndedObservers = new WeakSet<Observer<any>>();

    /**
     * The base reference space from which the session started. good if you want to reset your
     * reference space
     */
    public baseReferenceSpace: XRReferenceSpace;
    /**
     * Current XR frame
     */
    public currentFrame: Nullable<XRFrame>;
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
        const observer = this.onXRSessionEnded.add(callback, mask, insertFirst, scope, unregisterOnFirstCall);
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
            try {
                await this.session.end();
            } catch {
                Logger.Warn("Could not end XR session.");
            }
            try {
                this._sessionCleanup?.();
            } catch {
                Logger.Warn("Could not fully clean up XR state after the session ended.");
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
        return this._baseLayerRTTProvider?.trySetViewportForView(viewport, view) || false;
    }

    /**
     * Gets the correct render target texture to be rendered this frame for this eye
     * @param eye the eye for which to get the render target
     * @returns the render target for the specified eye or null if not available
     */
    public getRenderTargetTextureForEye(eye: XREye): Nullable<RenderTargetTexture> {
        return this._baseLayerRTTProvider?.getRenderTargetTextureForEye(eye) || null;
    }

    /**
     * Gets the correct render target texture to be rendered this frame for this view
     * @param view the view for which to get the render target
     * @returns the render target for the specified view or null if not available
     */
    public getRenderTargetTextureForView(view: XRView): Nullable<RenderTargetTexture> {
        return this._baseLayerRTTProvider?.getRenderTargetTextureForView(view) || null;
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

        this.session = session;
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
        this.session.addEventListener("end", cleanupSession, { once: true });

        try {
            this.onXRSessionInit.notifyObservers(session);
        } catch (error) {
            let sessionEnded = false;
            try {
                await this.session.end();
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
                    const framebufferDimensionsObject = this._baseLayerRTTProvider?.getFramebufferDimensions() || null;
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
        let referenceSpace: XRReferenceSpace;
        let viewerReferenceSpace: Nullable<XRReferenceSpace> = null;
        try {
            referenceSpace = await this.session.requestReferenceSpace(referenceSpaceType);
        } catch (rejectionReason) {
            Logger.Error("XR.requestReferenceSpace failed for the following reason: ");
            Logger.Error(rejectionReason);
            Logger.Log('Defaulting to universally-supported "viewer" reference space type.');

            try {
                viewerReferenceSpace = (await this.session.requestReferenceSpace("viewer")) as XRReferenceSpace;
                const heightCompensation = new XRRigidTransform({ x: 0, y: -this.defaultHeightCompensation, z: 0 });
                referenceSpace = viewerReferenceSpace.getOffsetReferenceSpace(heightCompensation);
            } catch (rejectionReason) {
                Logger.Error(rejectionReason);
                // eslint-disable-next-line no-throw-literal
                throw 'XR initialization failed: required "viewer" reference space type not supported.';
            }
        }
        // create viewer reference space before setting the first reference space
        this.viewerReferenceSpace = viewerReferenceSpace ?? ((await this.session.requestReferenceSpace("viewer")) as XRReferenceSpace);
        // initialize the base and offset (currently the same)
        this.referenceSpace = this.baseReferenceSpace = referenceSpace;
        this.onXRReferenceSpaceInitialized.notifyObservers(referenceSpace);
        return this.referenceSpace;
    }

    /**
     * Updates the render state of the session.
     * Note that this is deprecated in favor of WebXRSessionManager.updateRenderState().
     * @param state state to set
     * @returns a promise that resolves once the render state has been updated
     * @deprecated Use updateRenderState() instead.
     */
    public async updateRenderStateAsync(state: XRRenderState): Promise<void> {
        return await this.session.updateRenderState(state);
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
        if (state.baseLayer && state.baseLayer !== this._baseLayerWrapper?.layer) {
            this._setBaseLayerWrapper(this.isNative ? new NativeXRLayerWrapper(state.baseLayer) : new WebXRWebGLLayerWrapper(state.baseLayer));
        }

        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        this.session.updateRenderState(state);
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
