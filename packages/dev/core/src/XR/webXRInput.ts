import { type Nullable } from "../types";
import { type Observer, Observable } from "../Misc/observable";
import { type IDisposable } from "../scene";
import { type IWebXRControllerOptions, WebXRInputSource } from "./webXRInputSource";
import { type WebXRSessionManager } from "./webXRSessionManager";
import { type WebXRCamera } from "./webXRCamera";
import { WebXRMotionControllerManager } from "./motionController/webXRMotionControllerManager.pure";

/**
 * The schema for initialization options of the XR Input class
 */
export interface IWebXRInputOptions {
    /**
     * If set to true no model will be automatically loaded
     */
    doNotLoadControllerMeshes?: boolean;

    /**
     * If set, this profile will be used for all controllers loaded (for example "microsoft-mixed-reality")
     * If not found, the xr input profile data will be used.
     * Profiles are defined here - https://github.com/immersive-web/webxr-input-profiles/
     */
    forceInputProfile?: string;

    /**
     * Do not send a request to the controller repository to load the profile.
     *
     * Instead, use the controllers available in babylon itself.
     */
    disableOnlineControllerRepository?: boolean;

    /**
     * A custom URL for the controllers repository
     */
    customControllersRepositoryURL?: string;

    /**
     * Should the controller model's components not move according to the user input
     */
    disableControllerAnimation?: boolean;

    /**
     * Optional options to pass to the controller. Will be overridden by the Input options where applicable
     */
    controllerOptions?: IWebXRControllerOptions;
}
/**
 * XR input used to track XR inputs such as controllers/rays
 */
export class WebXRInput implements IDisposable {
    /**
     * XR controllers being tracked
     */
    public controllers: Array<WebXRInputSource> = [];
    /**
     * Notified each time this input has disposed a controller (one it reported removed, or one it still listed when it
     * was disposed itself), whether or not that disposal threw. For a removal, this is the end of it: every subscriber of
     * onControllerRemovedObservable has been notified. Every observer is notified even if an earlier one throws.
     * @internal
     */
    public readonly _onControllerDisposedObservable = new Observable<WebXRInputSource>();
    /**
     * The controller whose removal this input is reporting, from before onControllerRemovedObservable is notified until
     * the controller has been disposed; _onControllerDisposedObservable is notified with it right after. For a removal
     * reported from inside another one, the outer one. Null when no removal is in progress.
     * @internal
     */
    public _controllerBeingRemoved: Nullable<WebXRInputSource> = null;
    private _frameObserver: Nullable<Observer<any>>;
    private _sessionEndedObserver: Nullable<Observer<any>>;
    private _sessionCleanupObserver: Nullable<Observer<void>>;
    private _sessionInitObserver: Nullable<Observer<any>>;
    private _currentXRSession: Nullable<XRSession> = null;
    /**
     * Event when a controller has been connected/added
     */
    public onControllerAddedObservable = new Observable<WebXRInputSource>();
    /**
     * Event when a controller has been removed/disconnected
     */
    public onControllerRemovedObservable = new Observable<WebXRInputSource>();

    /**
     * Initializes the WebXRInput
     * @param xrSessionManager the xr session manager for this session
     * @param xrCamera the WebXR camera for this session. Mainly used for teleportation
     * @param _options = initialization options for this xr input
     */
    public constructor(
        /**
         * the xr session manager for this session
         */
        public xrSessionManager: WebXRSessionManager,
        /**
         * the WebXR camera for this session. Mainly used for teleportation
         */
        public xrCamera: WebXRCamera,
        private readonly _options: IWebXRInputOptions = {}
    ) {
        // Remove controllers when exiting XR
        const onSessionEnded = () => {
            this._removeAllControllers();
        };
        this._sessionEndedObserver = this.xrSessionManager._addMandatorySessionEndedObserver
            ? this.xrSessionManager._addMandatorySessionEndedObserver(onSessionEnded)
            : this.xrSessionManager.onXRSessionEnded.add(onSessionEnded);
        // The end observer above does not run if an earlier end observer throws (e.g. an application observer of a pointer up
        // that a feature delivers as it is detached). The session's cleanup, which runs whatever an end observer did, then
        // removes and disposes the controllers that are left. Once the end observer has run, there are none.
        this._sessionCleanupObserver = this.xrSessionManager._onSessionCleanupObservable.add(() => {
            if (this.controllers.length || this._currentXRSession) {
                this._removeAllControllers();
            }
        });

        this._sessionInitObserver = this.xrSessionManager.onXRSessionInit.add((session) => {
            this._currentXRSession = session;
            session.addEventListener("inputsourceschange", this._onInputSourcesChange);
        });

        this._frameObserver = this.xrSessionManager.onXRFrameObservable.add((frame) => {
            // Update controller pose info
            for (const controller of this.controllers) {
                controller.updateFromXRFrame(frame, this.xrSessionManager.referenceSpace, this.xrCamera, this.xrSessionManager);
            }
        });

        if (this._options.customControllersRepositoryURL) {
            WebXRMotionControllerManager.BaseRepositoryUrl = this._options.customControllersRepositoryURL;
        }

        WebXRMotionControllerManager.UseOnlineRepository = !this._options.disableOnlineControllerRepository;
        if (WebXRMotionControllerManager.UseOnlineRepository) {
            // pre-load the profiles list to load the controllers quicker afterwards
            try {
                // eslint-disable-next-line github/no-then
                WebXRMotionControllerManager.UpdateProfilesList().catch(() => {
                    WebXRMotionControllerManager.UseOnlineRepository = false;
                });
            } catch (e) {
                WebXRMotionControllerManager.UseOnlineRepository = false;
            }
        }
    }

    private _onInputSourcesChange = (event: XRInputSourceChangeEvent) => {
        this._addAndRemoveControllers(event.added, event.removed);
    };

    /**
     * Disposes a controller, then tells whoever waits for that disposal (see _onControllerDisposedObservable), even if an
     * observer of the disposal threw. The first error surfaces afterwards.
     * @param controller the controller to dispose
     */
    private _disposeController(controller: WebXRInputSource): void {
        let failed = false;
        let firstError: unknown;
        try {
            controller.dispose();
        } catch (error) {
            failed = true;
            firstError = error;
        }
        if (this._controllerBeingRemoved === controller) {
            this._controllerBeingRemoved = null;
        }
        const disposed = this._onControllerDisposedObservable;
        if (disposed.hasObservers()) {
            for (const observer of disposed.observers.slice()) {
                try {
                    disposed.notifyObserver(observer, controller);
                } catch (error) {
                    if (!failed) {
                        failed = true;
                        firstError = error;
                    }
                }
            }
        }
        if (failed) {
            throw firstError;
        }
    }

    private _removeAllControllers() {
        this._currentXRSession?.removeEventListener("inputsourceschange", this._onInputSourcesChange);
        this._currentXRSession = null;
        this._addAndRemoveControllers(
            [],
            this.controllers.map((c) => {
                return c.inputSource;
            })
        );
    }

    private _addAndRemoveControllers(addInputs: readonly XRInputSource[], removeInputs: readonly XRInputSource[]) {
        // Add controllers if they don't already exist
        const sources = this.controllers.map((c) => {
            return c.inputSource;
        });
        for (const input of addInputs) {
            if (sources.indexOf(input) === -1) {
                const controller = new WebXRInputSource(this.xrSessionManager.scene, input, {
                    ...(this._options.controllerOptions || {}),
                    forceControllerProfile: this._options.forceInputProfile,
                    doNotLoadControllerMesh: this._options.doNotLoadControllerMeshes,
                    disableMotionControllerAnimation: this._options.disableControllerAnimation,
                });
                this.controllers.push(controller);
                this.onControllerAddedObservable.notifyObservers(controller);
            }
        }

        // Remove and dispose of controllers to be disposed
        const keepControllers: Array<WebXRInputSource> = [];
        const removedControllers: Array<WebXRInputSource> = [];
        for (const c of this.controllers) {
            if (removeInputs.indexOf(c.inputSource) === -1) {
                keepControllers.push(c);
            } else {
                removedControllers.push(c);
            }
        }
        this.controllers = keepControllers;
        // Every removed controller is reported and disposed, even if an observer of an earlier one throws: the controllers
        // are no longer listed, so nothing would dispose them later. The first error surfaces once they all are.
        let failed = false;
        let firstError: unknown;
        for (const c of removedControllers) {
            // Announced, so that a release this removal causes can wait for its end (see _controllerBeingRemoved).
            this._controllerBeingRemoved = this._controllerBeingRemoved || c;
            try {
                this.onControllerRemovedObservable.notifyObservers(c);
            } catch (error) {
                if (!failed) {
                    failed = true;
                    firstError = error;
                }
            }
            try {
                this._disposeController(c);
            } catch (error) {
                if (!failed) {
                    failed = true;
                    firstError = error;
                }
            }
        }
        if (failed) {
            throw firstError;
        }
    }

    /**
     * Disposes of the object
     */
    public dispose() {
        this._currentXRSession?.removeEventListener("inputsourceschange", this._onInputSourcesChange);
        this._currentXRSession = null;
        // Every controller is disposed and every subscription removed even if an observer of an earlier controller's
        // disposal throws (e.g. an application observer of the canceled pointer up it delivers inside an XR frame). No
        // removal is reported. The first error surfaces once all is done.
        let failed = false;
        let firstError: unknown;
        for (const c of this.controllers) {
            try {
                this._disposeController(c);
            } catch (error) {
                if (!failed) {
                    failed = true;
                    firstError = error;
                }
            }
        }
        this.xrSessionManager.onXRFrameObservable.remove(this._frameObserver);
        this.xrSessionManager.onXRSessionInit.remove(this._sessionInitObserver);
        this.xrSessionManager.onXRSessionEnded.remove(this._sessionEndedObserver);
        this.xrSessionManager._onSessionCleanupObservable.remove(this._sessionCleanupObserver);
        this.onControllerAddedObservable.clear();
        this.onControllerRemovedObservable.clear();

        // clear the controller cache
        WebXRMotionControllerManager.ClearControllerCache();
        if (failed) {
            throw firstError;
        }
    }
}
