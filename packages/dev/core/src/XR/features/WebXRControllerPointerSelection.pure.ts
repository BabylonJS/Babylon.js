/** This file must only contain pure code and pure imports */

import { WebXRFeatureName, WebXRFeaturesManager } from "../webXRFeaturesManager";
import { type WebXRSessionManager } from "../webXRSessionManager";
import { type AbstractMesh } from "../../Meshes/abstractMesh.pure";
import { type Observable, type Observer } from "../../Misc/observable.pure";
import { type WebXRInput } from "../webXRInput";
import { type WebXRInputSource } from "../webXRInputSource";
import { type Scene } from "../../scene.pure";
import { type WebXRControllerComponent } from "../motionController/webXRControllerComponent";
import { type Nullable } from "../../types";
import { Matrix, Vector3 } from "../../Maths/math.vector.pure";
import { Color3 } from "../../Maths/math.color.pure";
import { Axis } from "../../Maths/math.axis";
import { StandardMaterial } from "../../Materials/standardMaterial.pure";
import { CreateCylinder } from "../../Meshes/Builders/cylinderBuilder.pure";
import { CreateTorus } from "../../Meshes/Builders/torusBuilder.pure";
import { Ray, RegisterRay } from "../../Culling/ray.pure";
import { PickingInfo } from "../../Collisions/pickingInfo";
import { PointerEventTypes } from "../../Events/pointerEvents";
import { WebXRAbstractFeature } from "./WebXRAbstractFeature";
import { UtilityLayerRenderer } from "../../Rendering/utilityLayerRenderer";
import { type WebXRAbstractMotionController } from "../motionController/webXRAbstractMotionController";
import { type WebXRCamera } from "../webXRCamera";
import { type Node } from "../../node";
import { Viewport } from "../../Maths/math.viewport";
import { type Mesh } from "../../Meshes/mesh.pure";
import { Logger } from "../../Misc/logger";

/**
 * Options interface for the pointer selection module
 */
export interface IWebXRControllerPointerSelectionOptions {
    /**
     * if provided, this scene will be used to render meshes.
     */
    customUtilityLayerScene?: Scene;
    /**
     * Disable the pointer up event when the xr controller in screen and gaze mode is disposed (meaning - when the user removed the finger from the screen)
     * If not disabled, the last picked point will be used to execute a pointer up event
     * If disabled, pointer up event will be triggered right after the pointer down event.
     * Used in screen and gaze target ray mode only
     */
    disablePointerUpOnTouchOut: boolean;
    /**
     * For gaze mode for tracked-pointer / controllers (time to select instead of button press)
     */
    forceGazeMode: boolean;
    /**
     * Factor to be applied to the pointer-moved function in the gaze mode. How sensitive should the gaze mode be when checking if the pointer moved
     * to start a new countdown to the pointer down event.
     * Defaults to 1.
     */
    gazeModePointerMovedFactor?: number;
    /**
     * Different button type to use instead of the main component
     */
    overrideButtonId?: string;
    /**
     *  use this rendering group id for the meshes (optional)
     */
    renderingGroupId?: number;
    /**
     * The amount of time in milliseconds it takes between pick found something to a pointer down event.
     * Used in gaze modes. Tracked pointer uses the trigger, screen uses touch events
     * 3000 means 3 seconds between pointing at something and selecting it
     */
    timeToSelect?: number;
    /**
     * Should meshes created here be added to a utility layer or the main scene
     */
    useUtilityLayer?: boolean;
    /**
     * Optional WebXR camera to be used for gaze selection
     */
    gazeCamera?: WebXRCamera;
    /**
     * the xr input to use with this pointer selection
     */
    xrInput: WebXRInput;

    /**
     * Should the scene pointerX and pointerY update be disabled
     * This is required for fullscreen AR GUI, but might slow down other experiences.
     * Disable in VR, if not needed.
     * The first rig camera (left eye) will be used to calculate the projection
     */
    disableScenePointerVectorUpdate: boolean;

    /**
     * Enable pointer selection on all controllers instead of switching between them
     */
    enablePointerSelectionOnAllControllers?: boolean;

    /**
     * The preferred hand to give the pointer selection to. This will be prioritized when the controller initialize.
     * If switch is enabled, it will still allow the user to switch between the different controllers
     */
    preferredHandedness?: XRHandedness;

    /**
     * Disable switching the pointer selection from one controller to the other.
     * If the preferred hand is set it will be fixed on this hand, and if not it will be fixed on the first controller added to the scene
     */
    disableSwitchOnClick?: boolean;

    /**
     * The maximum distance of the pointer selection feature. Defaults to 100.
     */
    maxPointerDistance?: number;

    /**
     * A function that will be called when a new selection mesh is generated.
     * This function should return a mesh that will be used as the selection mesh.
     * The default is a torus with a 0.01 diameter and 0.0075 thickness .
     */
    customSelectionMeshGenerator?: () => Mesh;

    /**
     * A function that will be called when a new laser pointer mesh is generated.
     * This function should return a mesh that will be used as the laser pointer mesh.
     * The height (y) of the mesh must be 1.
     */
    customLasterPointerMeshGenerator?: () => AbstractMesh;

    /**
     * Use the grip space instead of the pointer space for selection, if available.
     */
    forceGripIfAvailable?: boolean;

    /**
     * If set to true, the hand rays will be disabled and the user will be able to look and pick objects.
     * This requires system support (like in the vision OS) and will not work in all systems.
     * @experimental - this is an experimental feature and might change int he future
     */
    lookAndPickMode?: boolean;
}

/**
 * A module that will enable pointer selection for motion controllers of XR Input Sources
 */
export class WebXRControllerPointerSelection extends WebXRAbstractFeature {
    private _attachController = (xrController: WebXRInputSource) => {
        const existingControllerData = this._controllers[xrController.uniqueId];
        if (existingControllerData && !existingControllerData.detached) {
            // already attached. A detached record whose meshes are waiting for the next frame is replaced: its teardown only
            // removes the record it was scheduled for.
            return;
        }
        if (xrController._disposed) {
            // The input still lists a source that is being disposed, or was (an observer of that disposal, e.g. of the
            // pointer up it cancels, attached this feature). Its disposal no longer notifies anyone who subscribes now, so a
            // record for it would never be detached.
            return;
        }

        const { laserPointer, selectionMesh } = this._generateNewMeshPair(this._options.forceGripIfAvailable && xrController.grip ? xrController.grip : xrController.pointer);

        // get two new meshes
        const controllerData: (typeof this._controllers)[string] = {
            xrController,
            laserPointer,
            selectionMesh,
            meshUnderPointer: null,
            pick: null,
            tmpRay: new Ray(new Vector3(), new Vector3()),
            disabledByNearInteraction: false,
            id: 0,
        };
        controllerData.id = this._xrSessionManager._allocatePointerId(controllerData);
        this._controllers[xrController.uniqueId] = controllerData;

        if (this._attachedController) {
            if (
                !this._options.enablePointerSelectionOnAllControllers &&
                this._options.preferredHandedness &&
                xrController.inputSource.handedness === this._options.preferredHandedness
            ) {
                this._attachedController = xrController.uniqueId;
            }
        } else {
            if (!this._options.enablePointerSelectionOnAllControllers) {
                this._attachedController = xrController.uniqueId;
            }
        }

        switch (xrController.inputSource.targetRayMode) {
            case "tracked-pointer":
                this._attachTrackedPointerRayMode(xrController);
                break;
            case "gaze":
                this._attachGazeMode(xrController);
                break;
            case "screen":
            case "transient-pointer":
                this._attachScreenRayMode(xrController);
                break;
        }

        // An input source that is disposed without its removal being reported first (XR torn down, or the application
        // disposed it) is gone all the same: its controller is detached, which ends a held press. Only a release the input
        // already made (see releasedByInput) completes it. A removal detaches the controller first, which removes this.
        controllerData.sourceDisposeObserver = xrController._onDisposedObservable.addOnce(() => {
            controllerData.sourceDisposeObserver = null;
            this._detachController(xrController.uniqueId);
        });
    };

    private _controllers: {
        [controllerUniqueId: string]: {
            xrController?: WebXRInputSource;
            webXRCamera?: WebXRCamera;
            selectionComponent?: WebXRControllerComponent;
            onButtonChangedObserver?: Nullable<Observer<WebXRControllerComponent>>;
            // waits for the input source's profile to load, then subscribes to its selection button; removed on detach
            motionControllerInitObserver?: Nullable<Observer<WebXRAbstractMotionController>>;
            onFrameObserver?: Nullable<Observer<XRFrame>>;
            laserPointer: AbstractMesh;
            selectionMesh: AbstractMesh;
            meshUnderPointer: Nullable<AbstractMesh>;
            pick: Nullable<PickingInfo>;
            id: number;
            tmpRay: Ray;
            disabledByNearInteraction: boolean;
            // the pointer id near interaction gives this controller's input source (see _setPointerSelectionDisabledByPointerId)
            nearPointerId?: number;
            // event support
            eventListeners?: { [event in XREventType]?: (event: XRInputSourceEvent) => void };
            screenCoordinates?: { x: number; y: number };
            // set from the moment a pointer down is delivered until a pointer up is, so that a teardown releases a held pointer once
            pointerDownTriggered?: boolean;
            // set while the pointer's last move was over something (see _moveOffEverything)
            hovering?: boolean;
            finalPointerUpTriggered?: boolean;
            // set when a switch of selection ended the press, until the input's own release of it or its next press
            pressEndedBySwitch?: boolean;
            // set while the gamepad button is held from a press that began while near interaction owned the pointer: that press
            // delivered no pointer down, so its release delivers no pointer up
            buttonPressedDuringNearInteraction?: boolean;
            // set while that switch's pointer up waits for the pointer event being delivered: 1 releases with an empty pick,
            // 2 ends the press with the last pick and cancels it if the scene did not capture the pointer, 3 completes it with
            // takeoverPick (a press the input released before near interaction took the pointer over)
            switchEndPending?: number;
            takeoverPick?: Nullable<PickingInfo>;
            // set when the input itself released the press (a selectend waiting for a frame, a touch or gaze that ended), so
            // a teardown's release completes the press; otherwise that release cancels it
            releasedByInput?: boolean;
            // set for a touch or a gaze: the removal of its input source while the session runs is the input's release. An input
            // source that is only disposed (XR torn down, the session still shutting down) did not end its press
            pressEndsWithInputSource?: boolean;
            // set for a gaze: a teardown releases its press at once rather than on the next frame
            releaseAtOnce?: boolean;
            // detaches the controller when its input source is disposed; removed when the controller is detached
            sourceDisposeObserver?: Nullable<Observer<WebXRInputSource>>;
            // set when the input source's removal is being reported: the held pointer is released once the source is disposed
            releaseOnSourceDispose?: boolean;
            // that release, waiting for the end of the removal (see _detachControllerNow), and the observable it waits on
            sourceReleaseObserver?: Nullable<Observer<WebXRInputSource>>;
            releaseWaitObservable?: Observable<WebXRInputSource>;
            // set when a detached controller's meshes are disposed right after its queued release, under this id
            disposeAfterRelease?: string;
            // teardown support: set when the controller is detached, so a second detach does not tear it down again
            detached?: boolean;
            teardownObserver?: Nullable<Observer<Scene>>;
            // the same teardown, run when the session ends first: the feature may be detached by then and hear of nothing else
            teardownOnSessionEndObserver?: Nullable<Observer<void>>;
            // select events waiting for the next XR frame, dropped when the controller is detached
            pendingSelectObservers?: Set<Observer<XRFrame>>;
        };
    } = {};
    private _scene: Scene;
    private _tmpVectorForPickCompare = new Vector3();
    // the number of pointer events this feature is delivering and of teardowns it is running, and the releases waiting for
    // the outermost of them to finish
    private _pointerDispatchDepth = 0;
    private _teardownDepth = 0;
    private _deferredReleases: Array<(typeof this._controllers)[string]> = [];
    // detached controllers with no held press whose hover retirement waits only for the current teardown batch to finish
    private _deferredHoverRetirements: Array<(typeof this._controllers)[string]> = [];
    // set while those releases are being delivered: there is one drain of the queue at a time
    private _deliveringDeferredReleases = false;
    private _deliveringHoverRetirements = false;

    private _attachedController: string;

    /**
     * The module's name
     */
    public static readonly Name = WebXRFeatureName.POINTER_SELECTION;
    /**
     * The (Babylon) version of this module.
     * This is an integer representing the implementation version.
     * This number does not correspond to the WebXR specs version
     */
    public static readonly Version = 1;

    /**
     * Disable lighting on the laser pointer (so it will always be visible)
     */
    public disablePointerLighting: boolean = true;
    /**
     * Disable lighting on the selection mesh (so it will always be visible)
     */
    public disableSelectionMeshLighting: boolean = true;
    /**
     * Should the laser pointer be displayed
     */
    public displayLaserPointer: boolean = true;
    /**
     * Should the selection mesh be displayed (The ring at the end of the laser pointer)
     */
    public displaySelectionMesh: boolean = true;
    /**
     * This color will be set to the laser pointer when selection is triggered
     */
    public laserPointerPickedColor: Color3 = new Color3(0.9, 0.9, 0.9);
    /**
     * Default color of the laser pointer
     */
    public laserPointerDefaultColor: Color3 = new Color3(0.7, 0.7, 0.7);
    /**
     * default color of the selection ring
     */
    public selectionMeshDefaultColor: Color3 = new Color3(0.8, 0.8, 0.8);
    /**
     * This color will be applied to the selection ring when selection is triggered
     */
    public selectionMeshPickedColor: Color3 = new Color3(0.3, 0.3, 1.0);

    /**
     * Optional filter to be used for ray selection.  This predicate shares behavior with
     * scene.pointerMovePredicate which takes priority if it is also assigned.
     */
    public raySelectionPredicate: (mesh: AbstractMesh) => boolean;

    /**
     * constructs a new background remover module
     * @param _xrSessionManager the session manager for this module
     * @param _options read-only options to be used in this module
     */
    constructor(
        _xrSessionManager: WebXRSessionManager,
        private readonly _options: IWebXRControllerPointerSelectionOptions
    ) {
        super(_xrSessionManager);
        this._scene = this._xrSessionManager.scene;

        // force look and pick mode if using WebXR on safari, assuming it is vision OS
        // Only if not explicitly set. If set to false, it will not be forced
        if (this._options.lookAndPickMode === undefined && (this._scene.getEngine()._badDesktopOS || this._scene.getEngine()._badOS)) {
            this._options.lookAndPickMode = true;
        }

        // look and pick mode extra state changes
        if (this._options.lookAndPickMode) {
            this._options.enablePointerSelectionOnAllControllers = true;
            this.displayLaserPointer = false;
        }
    }

    /**
     * attach this feature
     * Will usually be called by the features manager
     *
     * @returns true if successful.
     */
    public override attach(): boolean {
        if (!super.attach()) {
            return false;
        }

        for (const controller of this._options.xrInput.controllers) {
            this._attachController(controller);
        }
        this._addNewAttachObserver(this._options.xrInput.onControllerAddedObservable, this._attachController, true);
        this._addNewAttachObserver(
            this._options.xrInput.onControllerRemovedObservable,
            (controller) => {
                // REMOVE the controller
                const controllerData = this._controllers[controller.uniqueId];
                // A touch or a gaze ends when its input source is removed during the session: its release completes the press.
                // A tracked pointer removed with its trigger held (e.g. the controller went away) is canceled.
                if (controllerData && !controllerData.detached && controllerData.pressEndsWithInputSource && this._xrSessionManager.inXRSession) {
                    controllerData.releasedByInput = true;
                }
                // This observer runs first, so a release delivered from it would interrupt the other subscribers of the
                // removal if an observer of that release throws. The release waits for the end of the removal where
                // something is certain to end the wait (see _detachControllerNow).
                if (controllerData && !controllerData.detached) {
                    controllerData.releaseOnSourceDispose = true;
                }
                this._detachController(controller.uniqueId);
            },
            true
        );
        // No input source outlives its session. The session's end observers normally remove them all, which tears their
        // controllers down, and detach this feature. Where they did not (XR was disposed, which clears onXRSessionEnded
        // before the session ends; or an end observer threw, e.g. an application observer of the first pointer up, and so
        // interrupted the others), the session's cleanup tears down every controller that is left: its held pointer is
        // released and its meshes are disposed, one controller after the other (see _tearDown). The feature itself stays
        // attached, with its gaze camera pair if it has one, as it does when nothing detaches it.
        this._addNewAttachObserver(this._xrSessionManager._onSessionCleanupObservable, () => {
            this._tearDown(() => {
                for (const controllerId of Object.keys(this._controllers)) {
                    const controllerData = this._controllers[controllerId];
                    if (controllerData.xrController) {
                        this._detachControllerNow(controllerId, true);
                    } else {
                        this._scheduleRelease(controllerData);
                    }
                }
            });
        });

        this._scene.constantlyUpdateMeshUnderPointer = true;

        if (this._options.gazeCamera) {
            const webXRCamera = this._options.gazeCamera;

            const { laserPointer, selectionMesh } = this._generateNewMeshPair(webXRCamera);

            const gazeControllerData: (typeof this._controllers)[string] = {
                webXRCamera,
                laserPointer,
                selectionMesh,
                meshUnderPointer: null,
                pick: null,
                tmpRay: new Ray(new Vector3(), new Vector3()),
                disabledByNearInteraction: false,
                id: 0,
            };
            gazeControllerData.id = this._xrSessionManager._allocatePointerId(gazeControllerData);
            this._controllers["camera"] = gazeControllerData;
            this._attachGazeMode();
        }

        return true;
    }

    /**
     * detach this feature.
     * Will usually be called by the features manager
     *
     * @returns true if successful.
     */
    public override detach(): boolean {
        if (!super.detach()) {
            return false;
        }
        // Every controller is torn down before any held pointer is released (see _tearDown).
        this._tearDown(() => {
            for (const controllerId of Object.keys(this._controllers)) {
                this._detachControllerNow(controllerId);
            }
        });

        return true;
    }

    /**
     * Will get the mesh under a specific pointer.
     * `scene.meshUnderPointer` will only return one mesh - either left or right.
     * @param controllerId the controllerId to check
     * @returns The mesh under pointer or null if no mesh is under the pointer
     */
    public getMeshUnderPointer(controllerId: string): Nullable<AbstractMesh> {
        if (this._controllers[controllerId]) {
            return this._controllers[controllerId].meshUnderPointer;
        } else {
            return null;
        }
    }

    /**
     * Get the unique id of the currently attached (active) controller for pointer selection.
     * When `enablePointerSelectionOnAllControllers` is true, this value is not meaningful
     * because all controllers are active simultaneously.
     * @returns the unique id of the attached controller, or an empty string if none is attached
     */
    public get attachedControllerId(): string {
        return this._attachedController || "";
    }

    /**
     * Set the active controller for pointer selection during an XR session.
     * Accepts either an `XRHandedness` value (`"left"`, `"right"`, `"none"`) to select
     * the first matching controller, or a controller unique id string for precise control.
     *
     * When a matching controller is found, any in-progress pointer-down state on the
     * previously active controller is properly resolved (pointer-up is simulated).
     *
     * This also updates the `preferredHandedness` option so that if controllers are
     * re-initialized (e.g. on disconnect/reconnect), the new preference persists.
     *
     * This method is a no-op when `enablePointerSelectionOnAllControllers` is true,
     * since all controllers are active simultaneously in that mode.
     *
     * @param controllerId the XRHandedness (`"left"`, `"right"`, `"none"`) or the unique id of the controller to attach
     * @returns true if the active controller was changed, false otherwise
     */
    public setAttachedController(controllerId: XRHandedness | string): boolean {
        if (this._options.enablePointerSelectionOnAllControllers) {
            return false;
        }

        let targetUniqueId: string | undefined;

        // Check if controllerId matches a known handedness value
        if (controllerId === "left" || controllerId === "right" || controllerId === "none") {
            // Find the first controller that matches the given handedness
            for (const id in this._controllers) {
                const data = this._controllers[id];
                if (data.xrController && data.xrController.inputSource.handedness === controllerId) {
                    targetUniqueId = id;
                    break;
                }
            }
        } else {
            // Treat as a controller unique id
            if (this._controllers[controllerId]) {
                targetUniqueId = controllerId;
            }
        }

        if (!targetUniqueId || targetUniqueId === this._attachedController) {
            return false;
        }

        // Update preferredHandedness only after confirming the switch will happen
        if (controllerId === "left" || controllerId === "right" || controllerId === "none") {
            (this._options as IWebXRControllerPointerSelectionOptions).preferredHandedness = controllerId;
        } else {
            const targetData = this._controllers[targetUniqueId];
            if (targetData.xrController) {
                (this._options as IWebXRControllerPointerSelectionOptions).preferredHandedness = targetData.xrController.inputSource.handedness;
            }
        }

        // Properly finalize pointer state on the previous controller
        const prevControllerData = this._controllers[this._attachedController];
        if (prevControllerData && prevControllerData.pointerDownTriggered && !prevControllerData.finalPointerUpTriggered) {
            const pointerEventInit: PointerEventInit = {
                pointerId: prevControllerData.id,
                pointerType: "xr",
            };
            this._augmentPointerInit(pointerEventInit, prevControllerData.id, prevControllerData.screenCoordinates);
            prevControllerData.finalPointerUpTriggered = true;
            // A pointer that the scene captured is released, as before. The presses this feature delivers are simulated and
            // capture nothing: those got no pointer up here and stayed held. They are canceled, so that nothing is picked
            // or tapped, as before, and nothing stays held. A press the input already released (see releasedByInput) is
            // left to the frame that release waits for.
            this._endPressOnSwitch(prevControllerData, prevControllerData.pick, pointerEventInit, true);
        }

        this._attachedController = targetUniqueId;
        return true;
    }

    /**
     * Get the xr controller that correlates to the pointer id in the pointer event
     *
     * @param id the pointer id to search for
     * @returns the controller that correlates to this id or null if not found
     */
    public getXRControllerByPointerId(id: number): Nullable<WebXRInputSource> {
        const keys = Object.keys(this._controllers);

        for (let i = 0; i < keys.length; ++i) {
            if (this._controllers[keys[i]].id === id) {
                return this._controllers[keys[i]].xrController || null;
            }
        }
        return null;
    }

    /**
     * Whether near interaction owns the pointer of a controller.
     * @param id near interaction's pointer id for the controller: the controller whose input source near interaction gave it
     * (see _setPointerSelectionDisabledByPointerId), or else the one with that pointer id
     * @returns true if it does, or if there is no such controller
     * @internal
     */
    public _getPointerSelectionDisabledByPointerId(id: number): boolean {
        let sameId: Nullable<(typeof this._controllers)[string]> = null;
        for (const key in this._controllers) {
            const controllerData = this._controllers[key];
            if (controllerData.nearPointerId === id) {
                return controllerData.disabledByNearInteraction;
            }
            if (controllerData.id === id && controllerData.nearPointerId === undefined) {
                sameId = controllerData;
            }
        }
        return sameId ? sameId.disabledByNearInteraction : true;
    }

    /**
     * Disables or enables the pointer of a controller while near interaction owns it. Near interaction disables it before it
     * delivers a pointer down of its own for that input: a press this feature still holds on it ends there, so that each press
     * gets its own pointer up and the input does not hold a far press and a near press at once.
     * @param id near interaction's pointer id for the controller
     * @param state whether near interaction owns the pointer
     * @param xrController the controller's input source. Each controller of each feature has a pointer id of its own, so the
     * controller is the one with the same XR input source (WebXR Device API: an XRInputSource is the input's identity), not
     * the one with the same pointer id; without it, the one with the same pointer id.
     * @internal
     */
    public _setPointerSelectionDisabledByPointerId(id: number, state: boolean, xrController?: WebXRInputSource) {
        for (const key in this._controllers) {
            const controllerData = this._controllers[key];
            if (xrController ? controllerData.xrController?.inputSource === xrController.inputSource : controllerData.id === id) {
                if (xrController) {
                    controllerData.nearPointerId = id;
                }
                const takesOver = state && !controllerData.disabledByNearInteraction;
                controllerData.disabledByNearInteraction = state;
                if (takesOver) {
                    // From here on the pointer has no pick of this feature, as from its next frame: a button press or select
                    // until then starts no far press on the pick of the frame before.
                    controllerData.pick = null;
                    if (controllerData.pointerDownTriggered) {
                        this._endPressOnNearTakeover(controllerData);
                    }
                    // Near interaction's pointer is another one: what this pointer hovered hears that it left, before near
                    // interaction's events, whether or not it was pressed.
                    this._moveOffEverything(controllerData);
                }
                return;
            }
        }
    }

    private _identityMatrix = Matrix.Identity();
    private _screenCoordinatesRef = Vector3.Zero();
    private _viewportRef = new Viewport(0, 0, 0, 0);

    protected _onXRFrame(_xrFrame: XRFrame) {
        const keys = Object.keys(this._controllers);
        for (const id of keys) {
            // look and pick mode
            // only do this for the selected pointer
            const controllerData = this._controllers[id];
            if (this._options.lookAndPickMode && controllerData.xrController?.inputSource.targetRayMode !== "transient-pointer") {
                continue;
            }
            if ((!this._options.enablePointerSelectionOnAllControllers && id !== this._attachedController) || controllerData.disabledByNearInteraction) {
                controllerData.selectionMesh.isVisible = false;
                controllerData.laserPointer.isVisible = false;
                controllerData.pick = null;
                // The pointer moves no more: what it hovered hears that it left
                this._moveOffEverything(controllerData);
                continue;
            }

            controllerData.laserPointer.isVisible = this.displayLaserPointer;

            let controllerGlobalPosition: Vector3;

            // Every frame check collisions/input
            if (controllerData.xrController) {
                controllerGlobalPosition =
                    this._options.forceGripIfAvailable && controllerData.xrController.grip
                        ? controllerData.xrController.grip.position
                        : controllerData.xrController.pointer.position;
            } else if (controllerData.webXRCamera) {
                controllerGlobalPosition = controllerData.webXRCamera.position;
            } else {
                continue;
            }

            // update pointerX and pointerY of the scene. Only if the flag is set to true!
            if (!this._options.disableScenePointerVectorUpdate && controllerGlobalPosition) {
                const scene = this._xrSessionManager.scene;
                const camera = this._options.xrInput.xrCamera;
                if (camera) {
                    camera.viewport.toGlobalToRef(scene.getEngine().getRenderWidth() / camera.rigCameras.length, scene.getEngine().getRenderHeight(), this._viewportRef);
                    Vector3.ProjectToRef(controllerGlobalPosition, this._identityMatrix, camera.getTransformationMatrix(), this._viewportRef, this._screenCoordinatesRef);
                    // stay safe: a non-finite value (e.g. -Infinity from hand tracking) would make PointerEvent construction throw
                    if (isFinite(this._screenCoordinatesRef.x) && isFinite(this._screenCoordinatesRef.y)) {
                        scene.pointerX = this._screenCoordinatesRef.x;
                        scene.pointerY = this._screenCoordinatesRef.y;

                        controllerData.screenCoordinates = {
                            x: this._screenCoordinatesRef.x,
                            y: this._screenCoordinatesRef.y,
                        };
                    }
                }
            }

            controllerData.pick = this._pickWithControllerRay(controllerData);

            const pick = controllerData.pick;

            if (pick && pick.pickedPoint && pick.hit) {
                // Update laser state
                this._updatePointerDistance(controllerData.laserPointer, pick.distance);

                // Update cursor state
                controllerData.selectionMesh.position.copyFrom(pick.pickedPoint);
                controllerData.selectionMesh.scaling.x = Math.sqrt(pick.distance);
                controllerData.selectionMesh.scaling.y = Math.sqrt(pick.distance);
                controllerData.selectionMesh.scaling.z = Math.sqrt(pick.distance);

                // To avoid z-fighting
                const pickNormal = this._convertNormalToDirectionOfRay(pick.getNormal(true), controllerData.tmpRay);
                const deltaFighting = 0.001;
                controllerData.selectionMesh.position.copyFrom(pick.pickedPoint);
                if (pickNormal) {
                    const axis1 = Vector3.Cross(Axis.Y, pickNormal);
                    const axis2 = Vector3.Cross(pickNormal, axis1);
                    Vector3.RotationFromAxisToRef(axis2, pickNormal, axis1, controllerData.selectionMesh.rotation);
                    controllerData.selectionMesh.position.addInPlace(pickNormal.scale(deltaFighting));
                }
                controllerData.selectionMesh.isVisible = this.displaySelectionMesh;
                controllerData.meshUnderPointer = pick.pickedMesh;
            } else {
                controllerData.selectionMesh.isVisible = false;
                this._updatePointerDistance(controllerData.laserPointer, 1);
                controllerData.meshUnderPointer = null;
            }
        }
    }

    /**
     * Picks along a controller's pointer ray as it is now: the closer hit of the utility scene and the scene.
     * @param controllerData the controller
     * @returns the pick
     */
    private _pickWithControllerRay(controllerData: (typeof this._controllers)[string]): Nullable<PickingInfo> {
        if (controllerData.xrController) {
            controllerData.xrController.getWorldPointerRayToRef(controllerData.tmpRay, this._options.forceGripIfAvailable);
        } else if (controllerData.webXRCamera) {
            controllerData.webXRCamera.getForwardRayToRef(controllerData.tmpRay);
        } else {
            return null;
        }
        if (this._options.maxPointerDistance) {
            controllerData.tmpRay.length = this._options.maxPointerDistance;
        }
        let pick: Nullable<PickingInfo>;
        let utilityScenePick = null;
        // Picking should discover utility content, not create a scene to render every frame.
        // The default layer is shared by every scene: it only counts here while it is the one drawn over this scene.
        let utilityScene = this._options.customUtilityLayerScene;
        if (!utilityScene) {
            const defaultLayer = UtilityLayerRenderer._DefaultUtilityLayer;
            if (defaultLayer && defaultLayer.originalScene === this._scene) {
                utilityScene = defaultLayer.utilityLayerScene;
            }
        }
        if (utilityScene) {
            utilityScenePick = utilityScene.pickWithRay(controllerData.tmpRay, utilityScene.pointerMovePredicate || this.raySelectionPredicate);
        }

        const originalScenePick = this._scene.pickWithRay(controllerData.tmpRay, this._scene.pointerMovePredicate || this.raySelectionPredicate);
        if (!utilityScenePick || !utilityScenePick.hit) {
            // No hit in utility scene
            pick = originalScenePick;
        } else if (!originalScenePick || !originalScenePick.hit) {
            // No hit in original scene
            pick = utilityScenePick;
        } else if (utilityScenePick.distance < originalScenePick.distance) {
            // Hit is closer in utility scene
            pick = utilityScenePick;
        } else {
            // Hit is closer in original scene
            pick = originalScenePick;
        }

        if (pick && controllerData.xrController) {
            pick.aimTransform = controllerData.xrController.pointer;
            pick.gripTransform = controllerData.xrController.grip || null;
            pick.originMesh = controllerData.xrController.pointer;
            controllerData.tmpRay.length = pick.distance;
        }
        return pick;
    }

    private get _utilityLayerScene() {
        return this._options.customUtilityLayerScene || UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene;
    }

    private _attachGazeMode(xrController?: WebXRInputSource) {
        const controllerData = this._controllers[(xrController && xrController.uniqueId) || "camera"];
        // attached when touched, detaches when raised
        const timeToSelect = this._options.timeToSelect || 3000;
        const sceneToRenderTo = this._options.useUtilityLayer ? this._utilityLayerScene : this._scene;
        let oldPick = new PickingInfo();
        const discMesh = CreateTorus(
            "selection",
            {
                diameter: 0.0035 * 15,
                thickness: 0.0025 * 6,
                tessellation: 20,
            },
            sceneToRenderTo
        );
        discMesh.isVisible = false;
        discMesh.isPickable = false;
        discMesh.parent = controllerData.selectionMesh;
        let timer = 0;
        let downTriggered = false;
        const pointerEventInit: PointerEventInit = {
            pointerId: controllerData.id,
            pointerType: "xr",
        };
        controllerData.onFrameObserver = this._xrSessionManager.onXRFrameObservable.add(() => {
            if (!controllerData.pick) {
                return;
            }
            this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
            controllerData.laserPointer.material!.alpha = 0;
            discMesh.isVisible = false;
            if (controllerData.pick.hit) {
                if (!this._pickingMoved(oldPick, controllerData.pick)) {
                    if (timer > timeToSelect / 10) {
                        discMesh.isVisible = true;
                    }

                    timer += this._scene.getEngine().getDeltaTime();
                    if (timer >= timeToSelect) {
                        const pick = controllerData.pick;
                        // The dwell's press is held like any other: a pointer up ends it, and so does a teardown (a detach, the
                        // input source's disposal or the session's end), which cancels it.
                        downTriggered = true;
                        this._pointerDown(controllerData, pick, pointerEventInit);
                        // pointer up right after down, if disable on touch out. A teardown during the down has released the
                        // pointer already.
                        if (this._options.disablePointerUpOnTouchOut && controllerData.pointerDownTriggered) {
                            this._pointerUp(controllerData, pick, pointerEventInit);
                        }
                        discMesh.isVisible = false;
                    } else {
                        const scaleFactor = 1 - timer / timeToSelect;
                        discMesh.scaling.set(scaleFactor, scaleFactor, scaleFactor);
                    }
                } else {
                    if (downTriggered) {
                        downTriggered = false;
                        // Unless a teardown (e.g. the session's end, with the feature still attached) released it already.
                        if (!this._options.disablePointerUpOnTouchOut && controllerData.pointerDownTriggered) {
                            this._pointerUp(controllerData, controllerData.pick, pointerEventInit);
                        }
                    }
                    timer = 0;
                }
            } else {
                // As before, a gaze that leaves every mesh sends no pointer up; its press stays held until the next dwell's
                // pointer down replaces it, or a teardown cancels it.
                downTriggered = false;
                timer = 0;
            }

            if (controllerData.detached) {
                // An observer of the events above disposed the input source or tore the controller down.
                return;
            }
            const pick = controllerData.pick;
            this._pointerMove(controllerData, pick, pointerEventInit);

            oldPick = pick;
        });

        if (this._options.renderingGroupId !== undefined) {
            discMesh.renderingGroupId = this._options.renderingGroupId;
        }
        // As before, a gaze is released at once when it is torn down, not on the next frame. The removal of its input source
        // during the session completes the press; a detach, a disposal without a removal or the session's end cancels it.
        // The disc goes with the selection mesh it is parented to.
        controllerData.releaseAtOnce = true;
        controllerData.pressEndsWithInputSource = !!xrController;
    }

    private _attachScreenRayMode(xrController: WebXRInputSource) {
        const controllerData = this._controllers[xrController.uniqueId];
        let downTriggered = false;
        const pointerEventInit: PointerEventInit = {
            pointerId: controllerData.id,
            pointerType: "xr",
        };
        controllerData.onFrameObserver = this._xrSessionManager.onXRFrameObservable.add(() => {
            this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
            if (!controllerData.pick || (this._options.disablePointerUpOnTouchOut && downTriggered)) {
                return;
            }
            if (!downTriggered) {
                const pick = controllerData.pick;
                downTriggered = true;
                this._pointerDown(controllerData, pick, pointerEventInit);
                // A teardown during the down has released the pointer already.
                if (this._options.disablePointerUpOnTouchOut && controllerData.pointerDownTriggered) {
                    this._pointerUp(controllerData, pick, pointerEventInit);
                }
            } else {
                this._pointerMove(controllerData, controllerData.pick, pointerEventInit);
            }
        });
        // A touch ends when its input source is removed during the session: the release that removal schedules waits for the
        // next frame and completes the press. An input source that is disposed without that (WebXRInput.dispose() when XR
        // is torn down, while the session is still shutting down) did not end its touch: its release cancels the press.
        controllerData.pressEndsWithInputSource = true;
    }

    private _attachTrackedPointerRayMode(xrController: WebXRInputSource) {
        const controllerData = this._controllers[xrController.uniqueId];
        if (this._options.forceGazeMode) {
            return this._attachGazeMode(xrController);
        }
        const pointerEventInit: PointerEventInit = {
            pointerId: controllerData.id,
            pointerType: "xr",
        };
        controllerData.onFrameObserver = this._xrSessionManager.onXRFrameObservable.add(() => {
            (<StandardMaterial>controllerData.laserPointer.material).disableLighting = this.disablePointerLighting;
            (<StandardMaterial>controllerData.selectionMesh.material).disableLighting = this.disableSelectionMeshLighting;

            if (controllerData.pick) {
                this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                this._pointerMove(controllerData, controllerData.pick, pointerEventInit);
            }
        });
        if (xrController.inputSource.gamepad) {
            const init = (motionController: WebXRAbstractMotionController) => {
                if (this._options.overrideButtonId) {
                    controllerData.selectionComponent = motionController.getComponent(this._options.overrideButtonId);
                }
                if (!controllerData.selectionComponent) {
                    controllerData.selectionComponent = motionController.getMainComponent();
                }

                controllerData.onButtonChangedObserver = controllerData.selectionComponent.onButtonStateChangedObservable.add((component) => {
                    if (component.changes.pressed) {
                        const pressed = component.changes.pressed.current;
                        // The trigger's release of a press that a switch of selection already ended (see _endPressOnSwitch)
                        // is not a second pointer up, wherever selection is by then.
                        const endedBySwitch = !pressed && !!controllerData.pressEndedBySwitch;
                        controllerData.pressEndedBySwitch = false;
                        // Nor is the release of a press that began while near interaction owned the pointer (no pointer down).
                        const pressedDuringNearInteraction = !pressed && !!controllerData.buttonPressedDuringNearInteraction;
                        controllerData.buttonPressedDuringNearInteraction = pressed && controllerData.disabledByNearInteraction;
                        if (controllerData.pick) {
                            if (this._options.enablePointerSelectionOnAllControllers || xrController.uniqueId === this._attachedController) {
                                this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                                if (pressed) {
                                    this._pointerDown(controllerData, controllerData.pick, pointerEventInit);
                                } else if (!endedBySwitch && !pressedDuringNearInteraction) {
                                    this._pointerUp(controllerData, controllerData.pick, pointerEventInit);
                                }
                                this._setSelectionColors(controllerData, pressed);
                            }
                        } else if (!pressed) {
                            // The trigger's release of a press held while the controller has no pick (near interaction took
                            // over): the press is still released, with no target, as a selectend's is.
                            if (!endedBySwitch && controllerData.pointerDownTriggered) {
                                this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                                this._pointerUp(controllerData, null, pointerEventInit);
                            }
                        } else {
                            if (!this._options.enablePointerSelectionOnAllControllers && !this._options.disableSwitchOnClick) {
                                // force a pointer up if switching controllers
                                // get the controller that was attached before
                                const prevController = this._controllers[this._attachedController];
                                if (prevController && prevController.pointerDownTriggered && !prevController.finalPointerUpTriggered) {
                                    this._augmentPointerInit(pointerEventInit, prevController.id, prevController.screenCoordinates);
                                    prevController.finalPointerUpTriggered = true;
                                    this._endPressOnSwitch(prevController, null, {
                                        pointerId: prevController.id,
                                        pointerType: "xr",
                                    });
                                }
                                this._attachedController = xrController.uniqueId;
                            }
                        }
                    }
                });
            };
            if (xrController.motionController) {
                init(xrController.motionController);
            } else {
                // Removed when the controller is detached, so that a record replacing this one (the feature detached and
                // attached again before the profile loads) is the only one to subscribe to the button.
                controllerData.motionControllerInitObserver = xrController.onMotionControllerInitObservable.add(init);
            }
        } else {
            // use the select and squeeze events, applied on the next XR frame
            const pendingSelectObservers = new Set<Observer<XRFrame>>();
            controllerData.pendingSelectObservers = pendingSelectObservers;
            const onNextFrame = (callback: () => void) => {
                const observer = this._xrSessionManager.onXRFrameObservable.addOnce(() => {
                    pendingSelectObservers.delete(observer);
                    callback();
                });
                pendingSelectObservers.add(observer);
            };
            // Every controller's listeners hear every input source's select events; only this controller's wait for a frame.
            // The pick is read in that frame, so the event applies to what the pointer points at then.
            // A press is released by the input once a selectend follows the selectstart that began it, even if that selectend
            // is still waiting for a frame (a teardown drops it): its release then completes the press. A teardown that finds
            // no such selectend (the trigger is still held) cancels the press.
            // Only a primary action that completed releases the press: the input source then sends select before selectend.
            // A selectend without it ends an action that was aborted (e.g. the source went away mid-press), and cancels.
            // Each action's outcome is carried on that action, from its selectstart to its selectend (WebXR Device API, 10.1:
            // selectstart when the primary action begins; select then selectend, in one task, when it ends; selectend alone
            // when it is cancelled). A press is released by the input only when the action it was pressed for completed, so
            // a later action of the same source that completes before the next frame does not release an earlier held press.
            // An action that began while near interaction owned the pointer delivered no pointer down, so its selectend delivers
            // no pointer up either, as for the gamepad button.
            type SelectAction = { completed: boolean; ended: boolean; duringNearInteraction?: boolean };
            let currentAction: Nullable<SelectAction> = null;
            // the action whose pointer down was delivered last; it is held while pointerDownTriggered is set
            let pressedAction: Nullable<SelectAction> = null;
            const selectStartListener = (event: XRInputSourceEvent) => {
                if (event.inputSource !== xrController.inputSource) {
                    return;
                }
                const action: SelectAction = { completed: false, ended: false };
                currentAction = action;
                onNextFrame(() => {
                    if (controllerData.pick) {
                        this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                        controllerData.releasedByInput = action.ended && action.completed;
                        pressedAction = action;
                        this._pointerDown(controllerData, controllerData.pick, pointerEventInit);
                        this._setSelectionColors(controllerData, true);
                    } else {
                        action.duringNearInteraction = controllerData.disabledByNearInteraction;
                    }
                });
            };

            const selectListener = (event: XRInputSourceEvent) => {
                if (event.inputSource === xrController.inputSource) {
                    // A select whose selectstart came before this controller was attached starts no press, as before.
                    (currentAction ||= { completed: false, ended: false }).completed = true;
                }
            };

            const selectEndListener = (event: XRInputSourceEvent) => {
                if (event.inputSource !== xrController.inputSource) {
                    return;
                }
                const action = currentAction || { completed: false, ended: false };
                const completed = action.completed;
                action.ended = true;
                currentAction = null;
                if (completed && controllerData.pointerDownTriggered && pressedAction === action) {
                    controllerData.releasedByInput = true;
                }
                onNextFrame(() => {
                    // As for the gamepad's button: a press that a switch of selection ended is not released again.
                    const endedBySwitch = !!controllerData.pressEndedBySwitch;
                    controllerData.pressEndedBySwitch = false;
                    // The pick of this frame. A controller that selection has switched away from has none: its held press
                    // is still released, with no target (see _dispatchPointerEvent).
                    const pick = controllerData.pick;
                    const held = controllerData.pointerDownTriggered && pressedAction === action;
                    if (!endedBySwitch) {
                        // A completed action releases its own press; with nothing held, it delivers its pointer up on the pick, as before.
                        if (completed && (held || (pick && !controllerData.pointerDownTriggered && !action.duringNearInteraction))) {
                            this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                            this._pointerUp(controllerData, pick, pointerEventInit);
                        } else if (!completed && held) {
                            this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                            controllerData.pointerDownTriggered = false;
                            this._dispatchPointerEvent(PointerEventTypes.POINTERUP, pick, pointerEventInit, true);
                        }
                    }
                    if (pick) {
                        this._setSelectionColors(controllerData, false);
                    }
                });
            };

            controllerData.eventListeners = {
                select: selectListener,
                selectend: selectEndListener,
                selectstart: selectStartListener,
            };

            this._xrSessionManager.session.addEventListener("selectstart", selectStartListener);
            this._xrSessionManager.session.addEventListener("select", selectListener);
            this._xrSessionManager.session.addEventListener("selectend", selectEndListener);
        }
    }

    private _convertNormalToDirectionOfRay(normal: Nullable<Vector3>, ray: Ray) {
        if (normal) {
            const angle = Math.acos(Vector3.Dot(normal, ray.direction));
            if (angle < Math.PI / 2) {
                normal.scaleInPlace(-1);
            }
        }
        return normal;
    }

    private _detachController(xrControllerUniqueId: string) {
        this._tearDown(() => this._detachControllerNow(xrControllerUniqueId));
    }

    /**
     * Runs teardown work, then releases the held pointers it asked to release now and disposes the meshes it asked to
     * dispose now. No application code runs during the work itself, so every controller it tears down is torn down (its
     * observers removed, its meshes' disposal scheduled) whatever an observer of a release then does. Every release and
     * disposal happens even if an observer of an earlier one throws; the first error surfaces once they all have.
     * @param work the teardown work
     */
    private _tearDown(work: () => void): void {
        this._teardownDepth++;
        let failed = false;
        let firstError: unknown;
        try {
            work();
        } catch (error) {
            failed = true;
            firstError = error;
        }
        this._teardownDepth--;
        if (!this._deliveringHoverRetirements && this._teardownDepth === 0 && this._deferredHoverRetirements.length) {
            this._deliveringHoverRetirements = true;
            const hoverRetirements = this._deferredHoverRetirements;
            try {
                while (hoverRetirements.length) {
                    const controllerData = hoverRetirements.shift()!;
                    try {
                        this._retireDetachedHover(controllerData);
                    } catch (error) {
                        if (!failed) {
                            failed = true;
                            firstError = error;
                        }
                    }
                }
            } finally {
                this._deliveringHoverRetirements = false;
            }
        }
        this._deliverDeferredReleases(failed, firstError);
    }

    private _detachControllerNow(xrControllerUniqueId: string, sessionCleanup = false) {
        const controllerData = this._controllers[xrControllerUniqueId];
        if (!controllerData) {
            return;
        }
        if (controllerData.detached) {
            // Already detached, e.g. the input source was removed and then the feature was detached before the next frame
            // (both happen when a session ends). Its meshes are waiting for the next frame; once the session is over that
            // frame may never come, so release them right after this teardown instead.
            if (!this._xrSessionManager.inXRSession) {
                this._disposeAfterTeardown(xrControllerUniqueId, controllerData);
                // A release still waiting for the end of a removal keeps waiting when the feature is detached: a
                // subscriber of the removal is detaching it, and a release delivered here would interrupt the subscribers
                // after that one if an observer of the pointer up throws. The input tells of the removal's end whatever
                // its observers do (see WebXRInput._onControllerDisposedObservable), and this record hears it although
                // the feature is detached; the meshes follow the release. The session's cleanup, which is not part of any
                // removal, releases a pointer that is still waiting.
                if (sessionCleanup) {
                    this._releaseAfterSourceDisposal(controllerData);
                }
            }
            return;
        }
        controllerData.detached = true;
        if (controllerData.sourceDisposeObserver) {
            controllerData.xrController?._onDisposedObservable.remove(controllerData.sourceDisposeObserver);
            controllerData.sourceDisposeObserver = null;
        }
        if (controllerData.selectionComponent) {
            if (controllerData.onButtonChangedObserver) {
                controllerData.selectionComponent.onButtonStateChangedObservable.remove(controllerData.onButtonChangedObserver);
            }
        }
        if (controllerData.motionControllerInitObserver) {
            controllerData.xrController?.onMotionControllerInitObservable.remove(controllerData.motionControllerInitObserver);
            controllerData.motionControllerInitObserver = null;
        }
        if (controllerData.onFrameObserver) {
            this._xrSessionManager.onXRFrameObservable.remove(controllerData.onFrameObserver);
        }
        if (controllerData.eventListeners) {
            const keys = Object.keys(controllerData.eventListeners);
            for (const eventName of keys) {
                const func = controllerData.eventListeners && controllerData.eventListeners[eventName as XREventType];
                if (func) {
                    // For future reference - this is an issue in the WebXR typings.
                    this._xrSessionManager.session.removeEventListener(eventName as XREventType, func as any);
                }
            }
        }
        if (controllerData.pendingSelectObservers) {
            // A select received just before the detach would otherwise reach a later frame, possibly of a later session,
            // with this controller's stale pick. The release below is the one pointer up a detached controller sends.
            for (const observer of controllerData.pendingSelectObservers) {
                this._xrSessionManager.onXRFrameObservable.remove(observer);
            }
            controllerData.pendingSelectObservers.clear();
        }

        // Stay safe and release the pointer if it is still down. This covers a press whose down is being delivered right now
        // (an application observer of that pointer down detached the feature) and a release dropped from the queue above.
        // Inside a teardown nothing is released yet: the release is delivered once the teardown has finished, or on the next
        // frame (a gaze's, at once). Either way it comes before the meshes are disposed, so that its observers can still find
        // the controller by its pointer id, and the disposal happens whatever those observers do.
        // While an input source's removal is being reported, the release waits for the end of that removal, so that every
        // subscriber of the removal hears of it whatever an observer of the pointer up does. It waits only for what is
        // certain to come, so that every pointer down gets its one pointer up:
        // - WebXRInput announces the removal it is reporting and tells when it has finished it, whatever threw meanwhile.
        //   Every controller torn down during that removal waits for it: the removed one, and any other (a subscriber of
        //   the removal detached the feature, or disposed another source).
        // - A removal reported by anything else (another input implementation, or an application notifying the observable)
        //   waits for its source's disposal while the session runs: the next frame or the session's cleanup releases the
        //   pointer if no disposal follows (see _disposeDetachedController).
        // - Outside a session nothing more is certain to come for such a removal, so the release is delivered with this
        //   teardown.
        const source = controllerData.xrController;
        const input = this._options.xrInput;
        const beingRemoved = input._controllerBeingRemoved;
        if (!controllerData.pointerDownTriggered) {
            if (controllerData.hovering) {
                this._deferredHoverRetirements.push(controllerData);
            } else {
                this._xrSessionManager._unregisterSessionPointerId?.(controllerData.id, controllerData);
            }
            this._releaseDetachedController(controllerData);
        } else if (beingRemoved) {
            controllerData.releaseWaitObservable = input._onControllerDisposedObservable;
            controllerData.sourceReleaseObserver = input._onControllerDisposedObservable.add((disposed) => {
                if (disposed === beingRemoved) {
                    this._releaseAfterSourceDisposal(controllerData);
                }
            });
        } else if (controllerData.releaseOnSourceDispose && source && this._xrSessionManager.inXRSession) {
            // The source notifies this observer even if an earlier observer of its disposal throws.
            controllerData.releaseWaitObservable = source._onDisposedObservable;
            controllerData.sourceReleaseObserver = source._onDisposedObservable.addOnce(() => this._releaseAfterSourceDisposal(controllerData));
        } else {
            this._releaseDetachedController(controllerData);
        }
        if (this._xrSessionManager.inXRSession) {
            // During a session, dispose the meshes on the next frame rather than in the middle of this one.
            // If the session ends first, no further frame is guaranteed (see below), so the session end runs the teardown.
            // The manager's cleanup observable also runs it when the application disposes XR (which clears onXRSessionEnded
            // before the asynchronous session end) and keeps the scene.
            const teardown = () => this._disposeDetachedController(xrControllerUniqueId, controllerData);
            controllerData.teardownObserver = this._xrSessionManager.scene.onBeforeRenderObservable.addOnce(teardown);
            controllerData.teardownOnSessionEndObserver = this._xrSessionManager._onSessionCleanupObservable.addOnce(teardown);
        } else {
            // Once the session is over, no further frame is guaranteed: an application may stop its render loop on exit
            // while keeping the scene for the next session. Dispose right after this teardown so the meshes and their
            // materials are not held.
            this._disposeAfterTeardown(xrControllerUniqueId, controllerData);
        }
    }

    /**
     * Releases the held pointer of a detached controller whose release was waiting for the end of a removal, and
     * queues the mesh disposal that was waiting for that release, if any. Runs once per wait.
     * @param controllerData the record that was detached
     */
    private _releaseAfterSourceDisposal(controllerData: (typeof this._controllers)[string]): void {
        if (!controllerData.sourceReleaseObserver) {
            return;
        }
        controllerData.releaseWaitObservable?.remove(controllerData.sourceReleaseObserver);
        controllerData.sourceReleaseObserver = null;
        this._tearDown(() => {
            this._releaseDetachedController(controllerData);
            // A disposal that waited for this release (see _disposeAfterTeardown) follows it.
            if (controllerData.disposeAfterRelease !== undefined && this._deferredReleases.indexOf(controllerData) === -1) {
                this._deferredReleases.push(controllerData);
            }
        });
    }

    /**
     * Disposes a detached controller's meshes once the teardown in progress has finished, right after its release if one is
     * queued. Mesh disposal notifies application observers, so it does not run in the middle of the teardown either.
     * @param xrControllerUniqueId the id the record was stored under
     * @param controllerData the record that was detached
     */
    private _disposeAfterTeardown(xrControllerUniqueId: string, controllerData: (typeof this._controllers)[string]): void {
        if (controllerData.disposeAfterRelease === undefined) {
            controllerData.disposeAfterRelease = xrControllerUniqueId;
            // A release waiting for the end of a removal queues the disposal behind it when it comes.
            if (!controllerData.sourceReleaseObserver) {
                this._deferredReleases.push(controllerData);
            }
        }
    }

    /**
     * Releases a detached controller's held pointer: a gaze's at once, as before; any other's when it is safe (see
     * _scheduleRelease).
     * @param controllerData the controller
     */
    private _releaseDetachedController(controllerData: (typeof this._controllers)[string]): void {
        if (controllerData.releaseAtOnce) {
            this._releaseWhenIdle(controllerData);
        } else {
            this._scheduleRelease(controllerData);
        }
    }

    /**
     * Delivers a pointer event to the scene. An application observer of the event can detach or dispose this feature, remove
     * the input source or dispose XR from inside it; a release that teardown asks for waits until the outermost event this
     * feature is delivering has finished, so that it never arrives nested inside another pointer event. If the observer
     * throws, the waiting releases are still delivered and its error surfaces afterwards.
     * A pointer up without a pick has no target (e.g. the controller selection switched away from points at nothing): it
     * is delivered as the scene's unpicked pointer up (see InputManager._simulatePointerCancel), so that nothing is picked
     * for it, neither a mesh nor a sprite at the scene's screen coordinates, and nothing is tapped or clicked.
     * @param type the pointer event type (down, up or move)
     * @param pick the pick to deliver the event with; a pointer down or move always has one
     * @param pointerEventInit the event's init
     * @param canceled for a pointer up: the press was canceled rather than completed, so nothing is picked or clicked
     * @param owner for a pointer move: the controller owner recorded for hover ownership tracking
     */
    private _dispatchPointerEvent(type: number, pick: Nullable<PickingInfo>, pointerEventInit: PointerEventInit, canceled = false, owner?: object): void {
        this._pointerDispatchDepth++;
        let failed = false;
        let firstError: unknown;
        try {
            if (type === PointerEventTypes.POINTERDOWN) {
                // The press belongs to the session: if it ends while the press is held, its cleanup cancels the press, even
                // if a pre-pointer observer (e.g. a GUI control) consumed this pointer down.
                this._scene._inputManager._simulatePointerDown(pick!, pointerEventInit, this._xrSessionManager);
            } else if (type === PointerEventTypes.POINTERUP) {
                if (canceled || !pick) {
                    this._scene._inputManager._simulatePointerCancel(pick || new PickingInfo(), pointerEventInit);
                } else {
                    this._scene.simulatePointerUp(pick, pointerEventInit);
                }
            } else {
                this._scene._inputManager._simulatePointerMove(pick!, pointerEventInit, owner ?? null, this._xrSessionManager);
            }
        } catch (error) {
            failed = true;
            firstError = error;
        }
        this._pointerDispatchDepth--;
        if (failed || this._deferredReleases.length) {
            this._deliverDeferredReleases(failed, firstError);
        }
    }

    /**
     * Delivers the releases waiting for the pointer events and teardowns in progress, once none is: each one even if an
     * observer of an earlier one throws, and each one's deferred mesh disposal right after it. Then rethrows the first error,
     * starting with the one the caller passes.
     * @param failed whether the caller already caught an error
     * @param firstError the error the caller caught
     */
    private _deliverDeferredReleases(failed: boolean, firstError: unknown): void {
        if (!this._deliveringDeferredReleases && this._pointerDispatchDepth === 0 && this._teardownDepth === 0) {
            // One queue and one drain of it at a time, from the front. A release whose observer starts another dispatch or
            // teardown adds to the queue; this drain delivers that after it has finished the controller it is on (its
            // release, then its meshes) and the ones queued before.
            this._deliveringDeferredReleases = true;
            const releases = this._deferredReleases;
            try {
                while (releases.length) {
                    const controllerData = releases.shift()!;
                    try {
                        this._releaseHeldPointer(controllerData);
                    } catch (error) {
                        if (!failed) {
                            failed = true;
                            firstError = error;
                        }
                    }
                    const disposeUnderId = controllerData.disposeAfterRelease;
                    if (disposeUnderId !== undefined) {
                        controllerData.disposeAfterRelease = undefined;
                        try {
                            this._disposeDetachedController(disposeUnderId, controllerData);
                        } catch (error) {
                            if (!failed) {
                                failed = true;
                                firstError = error;
                            }
                        }
                    }
                }
            } finally {
                this._deliveringDeferredReleases = false;
            }
        }
        if (failed) {
            throw firstError;
        }
    }

    /**
     * Delivers a controller's pointer down. The pointer is held from here on, so a teardown during the down releases it.
     * @param controllerData the controller
     * @param pick the pick to deliver the event with
     * @param pointerEventInit the event's init
     */
    private _pointerDown(controllerData: (typeof this._controllers)[string], pick: PickingInfo, pointerEventInit: PointerEventInit): void {
        controllerData.hovering = true;
        controllerData.pointerDownTriggered = true;
        controllerData.finalPointerUpTriggered = false;
        controllerData.pressEndedBySwitch = false;
        this._dispatchPointerEvent(PointerEventTypes.POINTERDOWN, pick, pointerEventInit);
    }

    /**
     * Delivers a controller's pointer move.
     * @param controllerData the controller
     * @param pick the pick to deliver the event with
     * @param pointerEventInit the event's init
     */
    private _pointerMove(controllerData: (typeof this._controllers)[string], pick: PickingInfo, pointerEventInit: PointerEventInit): void {
        // Do not gate on pick.hit: utility layers (with their own camera) and fullscreen 2D GUI can hover even when the far ray missed.
        if (!controllerData.hovering) {
            this._xrSessionManager._registerSessionPointerId?.(controllerData.id, controllerData);
        }
        controllerData.hovering = true;
        this._dispatchPointerEvent(PointerEventTypes.POINTERMOVE, pick, pointerEventInit, false, controllerData);
    }

    /**
     * Retires hover owned by a detached controller and removes its pointer id registration from the active XR session.
     * @param controllerData the detached controller
     */
    private _retireDetachedHover(controllerData: (typeof this._controllers)[string]): void {
        const wasHovering = !!controllerData.hovering;
        controllerData.hovering = false;
        try {
            if (wasHovering && !this._scene.isDisposed) {
                this._scene._inputManager._simulatePointerOut(controllerData.id, controllerData);
            }
        } finally {
            this._xrSessionManager._unregisterSessionPointerId?.(controllerData.id, controllerData);
        }
    }

    /**
     * Ends the hover of a pointer whose last move was over something, when this feature stops moving it: near interaction
     * takes the input over, or selection switches to another controller. Every hover owner (the scene, utility layers, GUI)
     * hears that the pointer left (Pointer Events: pointerout) directly, with no pick (see InputManager._simulatePointerOut).
     * During a pointer event this feature is delivering, it waits for the next frame.
     * @param controllerData the controller
     */
    private _moveOffEverything(controllerData: (typeof this._controllers)[string]): void {
        if (!controllerData.hovering || controllerData.detached || this._pointerDispatchDepth > 0) {
            return;
        }
        controllerData.hovering = false;
        this._scene._inputManager._simulatePointerOut(controllerData.id, controllerData);
    }

    /**
     * Delivers a controller's pointer up. The pointer is released from here on, so a teardown during the up does not release
     * it again.
     * @param controllerData the controller
     * @param pick the pick to deliver the event with
     * @param pointerEventInit the event's init
     */
    private _pointerUp(controllerData: (typeof this._controllers)[string], pick: Nullable<PickingInfo>, pointerEventInit: PointerEventInit): void {
        controllerData.pointerDownTriggered = false;
        this._dispatchPointerEvent(PointerEventTypes.POINTERUP, pick, pointerEventInit);
    }

    /**
     * Ends the press of the controller that selection switches away from. A tracked pointer's is released, as before. A
     * gaze's dwell press was never released on a switch, so nothing was picked or tapped: it is canceled, so that it is not
     * left held and still picks nothing.
     * A press the input itself already released (a completed select whose selectend is waiting for its frame) is left to
     * that frame, which releases it with the pick of that frame, as it would have without the switch; a teardown before
     * that frame completes it with the last pick. A detached controller's press is left to its teardown's release.
     * During a pointer event this feature is delivering (an observer of it switched selection), the pointer up waits for
     * that event to finish, like any other release: the press may be the one whose pointer down is being delivered.
     * @param controllerData the controller selection switches away from
     * @param pick the pick to deliver the event with; none for a pointer up with no target
     * @param pointerEventInit the event's init
     * @param cancelUncaptured cancels a tracked pointer's press too, unless the scene captured the pointer
     */
    private _endPressOnSwitch(controllerData: (typeof this._controllers)[string], pick: Nullable<PickingInfo>, pointerEventInit: PointerEventInit, cancelUncaptured = false): void {
        if (controllerData.releasedByInput || controllerData.detached) {
            return;
        }
        controllerData.pressEndedBySwitch = true;
        if (this._pointerDispatchDepth > 0) {
            controllerData.switchEndPending = cancelUncaptured ? 2 : 1;
            this._deferredReleases.push(controllerData);
            return;
        }
        controllerData.pointerDownTriggered = false;
        this._dispatchPointerEvent(
            PointerEventTypes.POINTERUP,
            this._switchPick(controllerData, pick, cancelUncaptured),
            pointerEventInit,
            this._switchCancelsPress(controllerData, cancelUncaptured)
        );
    }

    /**
     * Ends the press a controller holds when near interaction takes its pointer over, before near interaction's pointer down:
     * the pointer produces no more events of this feature. A press the input already released (a completed select whose
     * selectend waits for its frame, see releasedByInput) completes now, as that frame would have completed it: with a pick
     * along the pointer's ray as it is now, not the far pointer's last pick, which is the previous frame's when near
     * interaction runs first in the frame (it was attached first, or this feature was attached again later). A press still
     * held, or an aborted one, is canceled, with no target (Pointer Events, pointercancel). The input's later release of it
     * (trigger up or selectend) is not a second pointer up. A detached controller's press is left to its teardown's release.
     * @param controllerData the controller near interaction takes over
     */
    private _endPressOnNearTakeover(controllerData: (typeof this._controllers)[string]): void {
        if (controllerData.detached) {
            return;
        }
        controllerData.pressEndedBySwitch = true;
        const completed = !!controllerData.releasedByInput;
        const pick = completed ? this._pickWithControllerRay(controllerData) : null;
        if (controllerData.detached || !controllerData.pointerDownTriggered) {
            // The pick runs the selection predicate, which can detach this feature or the controller: their teardown released
            // the press, with its one pointer up.
            return;
        }
        if (this._pointerDispatchDepth > 0) {
            controllerData.switchEndPending = completed ? 3 : 1;
            controllerData.takeoverPick = pick;
            this._deferredReleases.push(controllerData);
            return;
        }
        controllerData.pointerDownTriggered = false;
        controllerData.finalPointerUpTriggered = true;
        const pointerEventInit: PointerEventInit = {
            pointerId: controllerData.id,
            pointerType: "xr",
        };
        this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
        this._dispatchPointerEvent(PointerEventTypes.POINTERUP, pick, pointerEventInit, !completed);
    }

    private _switchCancelsPress(controllerData: (typeof this._controllers)[string], cancelUncaptured: boolean): boolean {
        return !!controllerData.releaseAtOnce || (cancelUncaptured && !this._scene.isPointerCaptured(controllerData.id));
    }

    /**
     * The pick a switch's pointer up is delivered with. A pointer the scene captured (setAttachedController releases it) is
     * released as before, on an empty pick if it has none; any other pointer without a pick is released with no target.
     * @param controllerData the controller selection switches away from
     * @param pick its pick
     * @param cancelUncaptured whether the switch is setAttachedController's
     * @returns the pick, or null for a pointer up with no target
     */
    private _switchPick(controllerData: (typeof this._controllers)[string], pick: Nullable<PickingInfo>, cancelUncaptured: boolean): Nullable<PickingInfo> {
        return pick || (cancelUncaptured && !controllerData.releaseAtOnce && this._scene.isPointerCaptured(controllerData.id) ? new PickingInfo() : null);
    }

    private _setSelectionColors(controllerData: (typeof this._controllers)[string], selected: boolean): void {
        if (controllerData.detached) {
            // An observer of the pointer event tore the controller down; its meshes are waiting to be disposed.
            return;
        }
        (<StandardMaterial>controllerData.selectionMesh.material).emissiveColor = selected ? this.selectionMeshPickedColor : this.selectionMeshDefaultColor;
        (<StandardMaterial>controllerData.laserPointer.material).emissiveColor = selected ? this.laserPointerPickedColor : this.laserPointerDefaultColor;
    }

    /**
     * Releases the pointer a controller holds down, if it still holds it. A release the input made (see releasedByInput)
     * completes the press with the last pick; any other release, e.g. a session that ends with the trigger still held,
     * cancels it: observers hear the pointer up, but nothing is picked or clicked.
     * @param controllerData the controller
     */
    private _releaseHeldPointer(controllerData: (typeof this._controllers)[string]): void {
        const switchEnd = controllerData.switchEndPending;
        const takeoverPick = controllerData.takeoverPick;
        controllerData.switchEndPending = 0;
        controllerData.takeoverPick = null;
        let failed = false;
        let firstError: unknown;
        if (controllerData.pointerDownTriggered) {
            controllerData.finalPointerUpTriggered = true;
            if (this._scene.isDisposed) {
                // An application observer of the session end disposed the scene; there is nothing left to release the pointer in.
                controllerData.pointerDownTriggered = false;
            } else {
                const pointerEventInit: PointerEventInit = {
                    pointerId: controllerData.id,
                    pointerType: "xr",
                };
                this._augmentPointerInit(pointerEventInit, controllerData.id, controllerData.screenCoordinates);
                controllerData.pointerDownTriggered = false;
                try {
                    if (switchEnd === 3) {
                        // The completion of a press near interaction took over, which waited for a pointer event (see _endPressOnNearTakeover).
                        this._dispatchPointerEvent(PointerEventTypes.POINTERUP, takeoverPick || null, pointerEventInit);
                    } else if (switchEnd) {
                        // The pointer up of a switch of selection that waited for a pointer event (see _endPressOnSwitch).
                        const pick = this._switchPick(controllerData, switchEnd === 2 ? controllerData.pick : null, switchEnd === 2);
                        this._dispatchPointerEvent(PointerEventTypes.POINTERUP, pick, pointerEventInit, this._switchCancelsPress(controllerData, switchEnd === 2));
                    } else {
                        this._dispatchPointerEvent(PointerEventTypes.POINTERUP, controllerData.pick, pointerEventInit, !controllerData.releasedByInput);
                    }
                } catch (error) {
                    failed = true;
                    firstError = error;
                }
            }
        }
        if (controllerData.detached) {
            try {
                this._retireDetachedHover(controllerData);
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
     * Releases the pointer a controller holds down, once, as soon as that is safe: after the pointer events and teardowns
     * this feature is running, if any; otherwise right away inside an XR frame or once the session is over (no further frame
     * is guaranteed then); otherwise on the next XR frame, or at the session's cleanup if that comes first. The frame
     * observable outlives the session, so a release left there would otherwise reach the first frame of a later session.
     * @param controllerData the controller
     * @returns true if the release was queued behind the pointer events and teardowns in progress
     */
    private _scheduleRelease(controllerData: (typeof this._controllers)[string]): boolean {
        if (!controllerData.pointerDownTriggered) {
            return false;
        }
        const sessionManager = this._xrSessionManager;
        if (this._pointerDispatchDepth === 0 && sessionManager.inXRSession && !sessionManager.inXRFrameLoop) {
            let frameObserver: Nullable<Observer<XRFrame>> = null;
            let cleanupObserver: Nullable<Observer<void>> = null;
            const release = () => {
                sessionManager.onXRFrameObservable.remove(frameObserver);
                sessionManager._onSessionCleanupObservable.remove(cleanupObserver);
                this._releaseWhenIdle(controllerData);
            };
            frameObserver = sessionManager.onXRFrameObservable.addOnce(release);
            cleanupObserver = sessionManager._onSessionCleanupObservable.addOnce(release);
            return false;
        }
        return this._releaseWhenIdle(controllerData);
    }

    /**
     * Releases the pointer a controller holds down now, or, during a pointer event or teardown this feature is running or
     * while it is delivering earlier releases, right after them.
     * @param controllerData the controller
     * @returns true if the release was queued
     */
    private _releaseWhenIdle(controllerData: (typeof this._controllers)[string]): boolean {
        if (this._pointerDispatchDepth > 0 || this._teardownDepth > 0 || this._deliveringDeferredReleases) {
            this._deferredReleases.push(controllerData);
            return true;
        }
        this._releaseHeldPointer(controllerData);
        return false;
    }

    /**
     * Disposes the meshes of a detached controller. It works on the record that was detached, not on whatever the map
     * holds under that id by now: the gaze pair is always stored under "camera", so detaching and attaching the feature
     * again before the teardown runs puts a new, live pair there.
     * @param xrControllerUniqueId the id the record was stored under
     * @param controllerData the record that was detached
     */
    private _disposeDetachedController(xrControllerUniqueId: string, controllerData: (typeof this._controllers)[string]) {
        let failed = false;
        let firstError: unknown;
        if (controllerData.sourceReleaseObserver) {
            // The input source was reported removed but has not been disposed: its held pointer is released now, before the
            // meshes go, and the meshes go whatever an observer of that release does.
            controllerData.releaseWaitObservable?.remove(controllerData.sourceReleaseObserver);
            controllerData.sourceReleaseObserver = null;
            try {
                this._releaseHeldPointer(controllerData);
            } catch (error) {
                failed = true;
                firstError = error;
            }
        }
        if (controllerData.teardownObserver) {
            this._xrSessionManager.scene.onBeforeRenderObservable.remove(controllerData.teardownObserver);
            controllerData.teardownObserver = null;
        }
        if (controllerData.teardownOnSessionEndObserver) {
            this._xrSessionManager._onSessionCleanupObservable.remove(controllerData.teardownOnSessionEndObserver);
            controllerData.teardownOnSessionEndObserver = null;
        }
        if (this._controllers[xrControllerUniqueId] === controllerData) {
            delete this._controllers[xrControllerUniqueId];
            if (this._attachedController === xrControllerUniqueId) {
                // check for other controllers
                const keys = Object.keys(this._controllers);
                if (keys.length) {
                    this._attachedController = keys[0];
                } else {
                    this._attachedController = "";
                }
            }
        }
        try {
            // An application observer of the session end may have disposed the scene, and the meshes with it, already.
            if (!controllerData.selectionMesh.isDisposed()) {
                controllerData.selectionMesh.dispose();
            }
            if (!controllerData.laserPointer.isDisposed()) {
                controllerData.laserPointer.dispose();
            }
        } catch (e) {
            Logger.Warn("controller already detached.");
        }
        if (failed) {
            throw firstError;
        }
    }

    private _generateNewMeshPair(meshParent: Node) {
        const sceneToRenderTo = this._options.useUtilityLayer ? this._options.customUtilityLayerScene || UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene : this._scene;
        const laserPointer = this._options.customLasterPointerMeshGenerator
            ? this._options.customLasterPointerMeshGenerator()
            : CreateCylinder(
                  "laserPointer",
                  {
                      height: 1,
                      diameterTop: 0.0002,
                      diameterBottom: 0.004,
                      tessellation: 20,
                      subdivisions: 1,
                  },
                  sceneToRenderTo
              );
        laserPointer.parent = meshParent;
        const laserPointerMaterial = new StandardMaterial("laserPointerMat", sceneToRenderTo);
        laserPointerMaterial.emissiveColor = this.laserPointerDefaultColor;
        laserPointerMaterial.alpha = 0.7;
        laserPointer.material = laserPointerMaterial;
        this._disposeMaterialWithMesh(laserPointerMaterial, laserPointer);
        laserPointer.rotation.x = Math.PI / 2;
        this._updatePointerDistance(laserPointer, 1);
        laserPointer.isPickable = false;
        laserPointer.isVisible = false;

        // Create a gaze tracker for the  XR controller
        const selectionMesh = this._options.customSelectionMeshGenerator
            ? this._options.customSelectionMeshGenerator()
            : CreateTorus(
                  "gazeTracker",
                  {
                      diameter: 0.0035 * 3,
                      thickness: 0.0025 * 3,
                      tessellation: 20,
                  },
                  sceneToRenderTo
              );
        selectionMesh.bakeCurrentTransformIntoVertices();
        selectionMesh.isPickable = false;
        selectionMesh.isVisible = false;
        const targetMat = new StandardMaterial("targetMat", sceneToRenderTo);
        targetMat.specularColor = Color3.Black();
        targetMat.emissiveColor = this.selectionMeshDefaultColor;
        targetMat.backFaceCulling = false;
        selectionMesh.material = targetMat;
        this._disposeMaterialWithMesh(targetMat, selectionMesh);

        if (this._options.renderingGroupId !== undefined) {
            laserPointer.renderingGroupId = this._options.renderingGroupId;
            selectionMesh.renderingGroupId = this._options.renderingGroupId;
        }

        return {
            laserPointer,
            selectionMesh,
        };
    }

    /**
     * Disposes a material this feature created when the mesh it was created for is disposed. Disposing a mesh leaves
     * its material in the scene, and input sources come and go many times (e.g. a hand that loses and regains tracking).
     * If the material is disposed first (the scene disposes its materials before its meshes, and a mesh can be disposed
     * together with its material), the mesh no longer disposes it, so it is disposed exactly once.
     * @param material the material this feature created
     * @param mesh the mesh the material was created for
     */
    private _disposeMaterialWithMesh(material: StandardMaterial, mesh: AbstractMesh) {
        const meshDisposedObserver = mesh.onDisposeObservable.addOnce(() => {
            material.dispose();
        });
        material.onDisposeObservable.addOnce(() => {
            mesh.onDisposeObservable.remove(meshDisposedObserver);
        });
    }

    private _pickingMoved(oldPick: PickingInfo, newPick: PickingInfo) {
        if (!oldPick.hit || !newPick.hit) {
            return true;
        }
        if (!oldPick.pickedMesh || !oldPick.pickedPoint || !newPick.pickedMesh || !newPick.pickedPoint) {
            return true;
        }
        if (oldPick.pickedMesh !== newPick.pickedMesh) {
            return true;
        }
        oldPick.pickedPoint?.subtractToRef(newPick.pickedPoint, this._tmpVectorForPickCompare);
        this._tmpVectorForPickCompare.set(Math.abs(this._tmpVectorForPickCompare.x), Math.abs(this._tmpVectorForPickCompare.y), Math.abs(this._tmpVectorForPickCompare.z));
        const delta = (this._options.gazeModePointerMovedFactor || 1) * 0.01 * newPick.distance;
        const length = this._tmpVectorForPickCompare.length();
        if (length > delta) {
            return true;
        }
        return false;
    }

    private _updatePointerDistance(_laserPointer: AbstractMesh, distance: number = 100) {
        _laserPointer.scaling.y = distance;
        // a bit of distance from the controller
        if (this._scene.useRightHandedSystem) {
            distance *= -1;
        }
        _laserPointer.position.z = distance / 2 + 0.05;
    }

    private _augmentPointerInit(pointerEventInit: PointerEventInit, id: number, screenCoordinates?: { x: number; y: number }): void {
        pointerEventInit.pointerId = id;
        pointerEventInit.pointerType = "xr";
        if (screenCoordinates) {
            pointerEventInit.screenX = screenCoordinates.x;
            pointerEventInit.screenY = screenCoordinates.y;
        }
    }

    /** @internal */
    public get lasterPointerDefaultColor(): Color3 {
        // here due to a typo
        return this.laserPointerDefaultColor;
    }
}

let _Registered = false;
/**
 * Register side effects for webXRControllerPointerSelection.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterWebXRControllerPointerSelection(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    RegisterRay();

    //register the plugin
    WebXRFeaturesManager.AddWebXRFeature(
        WebXRControllerPointerSelection.Name,
        (xrSessionManager, options) => {
            return () => new WebXRControllerPointerSelection(xrSessionManager, options);
        },
        WebXRControllerPointerSelection.Version,
        true
    );
}
