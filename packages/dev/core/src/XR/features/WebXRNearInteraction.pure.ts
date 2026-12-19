/** This file must only contain pure code and pure imports */

import { WebXRFeatureName, WebXRFeaturesManager } from "../webXRFeaturesManager";
import { type WebXRControllerPointerSelection } from "./WebXRControllerPointerSelection.pure";
import { type WebXRSessionManager } from "../webXRSessionManager";
import { type AbstractMesh } from "../../Meshes/abstractMesh.pure";
import { CreateSphere } from "../../Meshes/Builders/sphereBuilder.pure";
import { type Observer } from "../../Misc/observable.pure";
import { type WebXRInput } from "../webXRInput";
import { type WebXRInputSource } from "../webXRInputSource";
import { type Scene } from "../../scene.pure";
import { type WebXRControllerComponent } from "../motionController/webXRControllerComponent";
import { type IndicesArray, type Nullable } from "../../types";
import { Vector3, Quaternion, TmpVectors } from "../../Maths/math.vector.pure";
import { Ray } from "../../Culling/ray.pure";
import { PickingInfo } from "../../Collisions/pickingInfo";
import { PointerEventTypes } from "../../Events/pointerEvents";
import { WebXRAbstractFeature } from "./WebXRAbstractFeature";
import { UtilityLayerRenderer } from "../../Rendering/utilityLayerRenderer";
import { type WebXRAbstractMotionController } from "../motionController/webXRAbstractMotionController";
import { BoundingSphere } from "../../Culling/boundingSphere";
import { type TransformNode } from "../../Meshes/transformNode.pure";
import { StandardMaterial } from "../../Materials/standardMaterial.pure";
import { Color3 } from "../../Maths/math.color.pure";
import { type NodeMaterial, NodeMaterialParseFromFileAsync, NodeMaterialParseFromSnippetAsync } from "../../Materials/Node/nodeMaterial.pure";
import { type Material } from "../../Materials/material.pure";
import { Animation } from "../../Animations/animation.pure";
import { QuadraticEase, EasingFunction } from "../../Animations/easing";
import { Logger } from "core/Misc/logger";

// side effects

type ControllerData = {
    xrController?: WebXRInputSource;
    squeezeComponent?: WebXRControllerComponent;
    selectionComponent?: WebXRControllerComponent;
    onButtonChangedObserver?: Nullable<Observer<WebXRControllerComponent>>;
    onSqueezeButtonChangedObserver?: Nullable<Observer<WebXRControllerComponent>>;
    onFrameObserver?: Nullable<Observer<XRFrame>>;
    meshUnderPointer: Nullable<AbstractMesh>;
    nearInteractionTargetMesh: Nullable<AbstractMesh>;
    pick: Nullable<PickingInfo>;
    stalePick: Nullable<PickingInfo>;
    id: number;
    touchCollisionMesh: AbstractMesh;
    touchCollisionMeshFunction: (isTouch: boolean) => void;
    hydrateCollisionMeshFunction: (isHydration: boolean) => void;
    currentAnimationState: ControllerOrbAnimationState;
    grabRay: Ray;
    nearInteraction: boolean;
    hoverInteraction: boolean;
    hoverPointerActive: boolean;
    grabInteraction: boolean;
    downTriggered: boolean;
    // The press token recorded by InputManager when this controller started its current press
    activePress: Nullable<object>;
    // true while this near controller has disabled matching far pointer selection
    disabledFarSelection?: boolean;
    // Set when the controller is detached: code run by a pointer event it sends can detach it
    detached: boolean;
    // The number of pointer events of the controller being sent: a detach meanwhile sends its release once they return
    dispatching: number;
    // event support
    eventListeners?: { [event in XREventType]?: (event: XRInputSourceEvent) => void };
    pickedPointVisualCue: AbstractMesh;
    _worldScaleObserver?: Nullable<Observer<{ previousScaleFactor: number; newScaleFactor: number }>>;
};

// Tracks the interaction animation state when using a motion controller with a near interaction orb
enum ControllerOrbAnimationState {
    /**
     * Orb is invisible
     */
    DEHYDRATED,
    /**
     * Orb is visible and inside the hover range
     */
    HOVER,
    /**
     * Orb is visible and touching a near interaction target
     */
    TOUCH,
}

/**
 * Where should the near interaction mesh be attached to when using a motion controller for near interaction
 */
export const enum WebXRNearControllerMode {
    /**
     * Motion controllers will not support near interaction
     */
    DISABLED = 0,
    /**
     * The interaction point for motion controllers will be inside of them
     */
    CENTERED_ON_CONTROLLER = 1,
    /**
     * The interaction point for motion controllers will be in front of the controller
     */
    CENTERED_IN_FRONT = 2,
}

/**
 * Options interface for the near interaction module
 */
export interface IWebXRNearInteractionOptions {
    /**
     * If provided, this scene will be used to render meshes.
     */
    customUtilityLayerScene?: Scene;
    /**
     * Should meshes created here be added to a utility layer or the main scene
     */
    useUtilityLayer?: boolean;
    /**
     * The xr input to use with this near interaction
     */
    xrInput: WebXRInput;
    /**
     * Enable near interaction on all controllers instead of switching between them
     */
    enableNearInteractionOnAllControllers?: boolean;
    /**
     * The preferred hand to give the near interaction to. This will be prioritized when the controller initialize.
     * If switch is enabled, it will still allow the user to switch between the different controllers
     */
    preferredHandedness?: XRHandedness;
    /**
     * Disable switching the near interaction from one controller to the other.
     * If the preferred hand is set it will be fixed on this hand, and if not it will be fixed on the first controller added to the scene
     */
    disableSwitchOnClick?: boolean;

    /**
     * Far interaction feature to toggle when near interaction takes precedence
     */
    farInteractionFeature?: WebXRControllerPointerSelection;

    /**
     * Near interaction mode for motion controllers
     */
    nearInteractionControllerMode?: WebXRNearControllerMode;

    /**
     * Optional material for the motion controller orb, if enabled
     */
    motionControllerOrbMaterial?: Material;

    /**
     * If provided, this URL will be used by Node Material to generate the material for the motion controller orb
     * If not provided, a snippet will be downloaded from the Babylon.js snippet server CDN.
     * The NME JSON file can be found here - https://github.com/BabylonJS/Assets/blob/master/nme/nearInteractionTouchMaterial.json
     */
    motionControllerTouchMaterialSnippetUrl?: string;
}

const LocalTempVectors = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];

/**
 * A module that will enable near interaction near interaction for hands and motion controllers of XR Input Sources
 */
export class WebXRNearInteraction extends WebXRAbstractFeature {
    private _tmpRay: Ray = new Ray(new Vector3(), new Vector3());

    private _attachController = (xrController: WebXRInputSource) => {
        if (this._controllers[xrController.uniqueId]) {
            // already attached
            return;
        }
        // get two new meshes
        const { touchCollisionMesh, touchCollisionMeshFunction, hydrateCollisionMeshFunction } = this._generateNewTouchPointMesh();
        const selectionMesh = this._generateVisualCue();

        const controllerData: ControllerData = {
            xrController,
            meshUnderPointer: null,
            nearInteractionTargetMesh: null,
            pick: null,
            stalePick: null,
            touchCollisionMesh,
            touchCollisionMeshFunction: touchCollisionMeshFunction,
            hydrateCollisionMeshFunction: hydrateCollisionMeshFunction,
            currentAnimationState: ControllerOrbAnimationState.DEHYDRATED,
            grabRay: new Ray(new Vector3(), new Vector3()),
            hoverInteraction: false,
            hoverPointerActive: false,
            detached: false,
            dispatching: 0,
            nearInteraction: false,
            grabInteraction: false,
            downTriggered: false,
            activePress: null,
            id: 0,
            pickedPointVisualCue: selectionMesh,
        };
        controllerData.id = this._xrSessionManager._allocatePointerId(controllerData);
        this._controllers[xrController.uniqueId] = controllerData;

        this._controllers[xrController.uniqueId]._worldScaleObserver =
            this._controllers[xrController.uniqueId]._worldScaleObserver ||
            this._xrSessionManager.onWorldScaleFactorChangedObservable.add((values) => {
                if (values.newScaleFactor !== values.previousScaleFactor) {
                    this._controllers[xrController.uniqueId].touchCollisionMesh.dispose();
                    this._controllers[xrController.uniqueId].pickedPointVisualCue.dispose();

                    const { touchCollisionMesh, touchCollisionMeshFunction, hydrateCollisionMeshFunction } = this._generateNewTouchPointMesh();
                    this._controllers[xrController.uniqueId].touchCollisionMesh = touchCollisionMesh;
                    this._controllers[xrController.uniqueId].touchCollisionMeshFunction = touchCollisionMeshFunction;
                    this._controllers[xrController.uniqueId].hydrateCollisionMeshFunction = hydrateCollisionMeshFunction;
                    this._controllers[xrController.uniqueId].pickedPointVisualCue = this._generateVisualCue();
                }
            });

        if (this._attachedController) {
            if (
                !this._options.enableNearInteractionOnAllControllers &&
                this._options.preferredHandedness &&
                xrController.inputSource.handedness === this._options.preferredHandedness
            ) {
                this._attachedController = xrController.uniqueId;
            }
        } else {
            if (!this._options.enableNearInteractionOnAllControllers) {
                this._attachedController = xrController.uniqueId;
            }
        }
        switch (xrController.inputSource.targetRayMode) {
            case "tracked-pointer":
                return this._attachNearInteractionMode(xrController);
            case "gaze":
                return null;
            case "screen":
                return null;
        }
    };

    private _controllers: {
        [controllerUniqueId: string]: ControllerData;
    } = {};
    private _retiringControllersByPointerId = new Map<number, WebXRInputSource>();
    private _scene: Scene;

    private _attachedController: string;

    private _farInteractionFeature: Nullable<WebXRControllerPointerSelection> = null;

    /**
     * The module's name
     */
    public static readonly Name = WebXRFeatureName.NEAR_INTERACTION;
    /**
     * The (Babylon) version of this module.
     * This is an integer representing the implementation version.
     * This number does not correspond to the WebXR specs version
     */
    public static readonly Version = 1;

    /**
     * default color of the selection ring
     */
    public selectionMeshDefaultColor: Color3 = new Color3(0.8, 0.8, 0.8);
    /**
     * This color will be applied to the selection ring when selection is triggered
     */
    public selectionMeshPickedColor: Color3 = new Color3(0.3, 0.3, 1.0);

    /**
     * If set to true, the selection mesh will always be hidden. Otherwise it will be shown only when needed
     */
    public alwaysHideSelectionMesh: boolean = false;

    /**
     * constructs a new background remover module
     * @param _xrSessionManager the session manager for this module
     * @param _options read-only options to be used in this module
     */
    constructor(
        _xrSessionManager: WebXRSessionManager,
        private readonly _options: IWebXRNearInteractionOptions
    ) {
        super(_xrSessionManager);
        this._scene = this._xrSessionManager.scene;
        if (this._options.nearInteractionControllerMode === undefined) {
            this._options.nearInteractionControllerMode = WebXRNearControllerMode.CENTERED_IN_FRONT;
        }

        if (this._options.farInteractionFeature) {
            this._farInteractionFeature = this._options.farInteractionFeature;
        }
    }

    /**
     * Attach this feature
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
        this._addNewAttachObserver(this._options.xrInput.onControllerAddedObservable, this._attachController);
        this._addNewAttachObserver(this._options.xrInput.onControllerRemovedObservable, (controller) => {
            // REMOVE the controller
            this._detachControllers([controller.uniqueId]);
        });

        this._scene.constantlyUpdateMeshUnderPointer = true;
        return true;
    }

    /**
     * Detach this feature.
     * Will usually be called by the features manager
     *
     * @returns true if successful.
     */
    public override detach(): boolean {
        if (!super.detach()) {
            return false;
        }

        this._detachControllers(Object.keys(this._controllers));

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
        return this._retiringControllersByPointerId.get(id) || null;
    }

    /**
     * This function sets webXRControllerPointerSelection feature that will be disabled when
     * the hover range is reached for a mesh and will be reattached when not in hover range.
     * This is used to remove the selection rays when moving.
     * @param farInteractionFeature the feature to disable when finger is in hover range for a mesh
     */
    public setFarInteractionFeature(farInteractionFeature: Nullable<WebXRControllerPointerSelection>) {
        this._farInteractionFeature = farInteractionFeature;
    }

    /**
     * Filter used for near interaction pick and hover
     * @param mesh the mesh candidate to be pick-filtered
     * @returns if the mesh should be included in the list of candidate meshes for near interaction
     */
    private _nearPickPredicate(mesh: AbstractMesh): boolean {
        return mesh.isEnabled() && mesh.isVisible && mesh.isPickable && mesh.isNearPickable;
    }

    /**
     * Filter used for near interaction grab
     * @param mesh the mesh candidate to be pick-filtered
     * @returns if the mesh should be included in the list of candidate meshes for near interaction
     */
    private _nearGrabPredicate(mesh: AbstractMesh): boolean {
        return mesh.isEnabled() && mesh.isVisible && mesh.isPickable && mesh.isNearGrabbable;
    }

    /**
     * Filter used for any near interaction
     * @param mesh the mesh candidate to be pick-filtered
     * @returns if the mesh should be included in the list of candidate meshes for near interaction
     */
    private _nearInteractionPredicate(mesh: AbstractMesh): boolean {
        return mesh.isEnabled() && mesh.isVisible && mesh.isPickable && (mesh.isNearPickable || mesh.isNearGrabbable);
    }

    private _controllerAvailablePredicate(mesh: AbstractMesh, controllerId: string): boolean {
        let parent: TransformNode = mesh;

        while (parent) {
            if (parent.reservedDataStore && parent.reservedDataStore.nearInteraction && parent.reservedDataStore.nearInteraction.excludedControllerId === controllerId) {
                return false;
            }
            parent = parent.parent as TransformNode;
        }

        return true;
    }

    private _handleTransitionAnimation(controllerData: ControllerData, newState: ControllerOrbAnimationState) {
        if (
            controllerData.currentAnimationState === newState ||
            this._options.nearInteractionControllerMode !== WebXRNearControllerMode.CENTERED_IN_FRONT ||
            !!controllerData.xrController?.inputSource.hand
        ) {
            return;
        }

        // Don't always break to allow for animation fallthrough on rare cases of multi-transitions
        if (newState > controllerData.currentAnimationState) {
            switch (controllerData.currentAnimationState) {
                case ControllerOrbAnimationState.DEHYDRATED: {
                    controllerData.hydrateCollisionMeshFunction(true);
                    if (newState === ControllerOrbAnimationState.HOVER) {
                        break;
                    }
                }
                // eslint-disable-next-line no-fallthrough
                case ControllerOrbAnimationState.HOVER: {
                    controllerData.touchCollisionMeshFunction(true);
                    if (newState === ControllerOrbAnimationState.TOUCH) {
                        break;
                    }
                }
            }
        } else {
            switch (controllerData.currentAnimationState) {
                case ControllerOrbAnimationState.TOUCH: {
                    controllerData.touchCollisionMeshFunction(false);
                    if (newState === ControllerOrbAnimationState.HOVER) {
                        break;
                    }
                }
                // eslint-disable-next-line no-fallthrough
                case ControllerOrbAnimationState.HOVER: {
                    controllerData.hydrateCollisionMeshFunction(false);
                    if (newState === ControllerOrbAnimationState.DEHYDRATED) {
                        break;
                    }
                }
            }
        }

        controllerData.currentAnimationState = newState;
    }

    private readonly _hoverRadius = 0.1;
    private readonly _pickRadius = 0.02;
    private readonly _controllerPickRadius = 0.03; // The radius is slightly larger here to make it easier to manipulate since it's not tied to the hand position
    private readonly _nearGrabLengthScale = 5;

    private _processTouchPoint(id: string, position: Vector3, orientation: Quaternion) {
        const controllerData = this._controllers[id];

        // Position and orientation could be temporary values, se we take care of them before calling any functions that use temporary vectors/quaternions
        controllerData.grabRay.origin.copyFrom(position);
        orientation.toEulerAnglesToRef(TmpVectors.Vector3[0]);
        controllerData.grabRay.direction.copyFrom(TmpVectors.Vector3[0]);

        if (this._options.nearInteractionControllerMode === WebXRNearControllerMode.CENTERED_IN_FRONT && !controllerData.xrController?.inputSource.hand) {
            // offset the touch point in the direction the transform is facing
            controllerData.xrController!.getWorldPointerRayToRef(this._tmpRay);
            controllerData.grabRay.origin.addInPlace(this._tmpRay.direction.scale(0.05));
        }

        controllerData.grabRay.length = this._nearGrabLengthScale * this._hoverRadius * this._xrSessionManager.worldScalingFactor;
        controllerData.touchCollisionMesh.position.copyFrom(controllerData.grabRay.origin).scaleInPlace(this._xrSessionManager.worldScalingFactor);
    }

    protected _onXRFrame(_xrFrame: XRFrame) {
        const keys = Object.keys(this._controllers);
        for (const id of keys) {
            // only do this for the selected pointer
            const controllerData = this._controllers[id];
            if (!controllerData) {
                // Detached during this frame, by an observer of a far press that an earlier controller's handoff ended
                continue;
            }
            const handData = controllerData.xrController?.inputSource.hand;
            // If near interaction is not enabled/available for this controller, skip it
            if (
                (!this._options.enableNearInteractionOnAllControllers && id !== this._attachedController) ||
                !controllerData.xrController ||
                (!handData && (!this._options.nearInteractionControllerMode || !controllerData.xrController.inputSource.gamepad))
            ) {
                controllerData.pick = null;
                continue;
            }
            controllerData.hoverInteraction = false;
            controllerData.nearInteraction = false;

            // Every frame check collisions/input
            if (controllerData.xrController) {
                if (handData) {
                    const xrIndexTip = handData.get("index-finger-tip");
                    if (xrIndexTip) {
                        const indexTipPose = _xrFrame.getJointPose!(xrIndexTip, this._xrSessionManager.referenceSpace);
                        if (indexTipPose && indexTipPose.transform) {
                            const axisRHSMultiplier = this._scene.useRightHandedSystem ? 1 : -1;
                            TmpVectors.Vector3[0].set(indexTipPose.transform.position.x, indexTipPose.transform.position.y, indexTipPose.transform.position.z * axisRHSMultiplier);
                            TmpVectors.Quaternion[0].set(
                                indexTipPose.transform.orientation.x,
                                indexTipPose.transform.orientation.y,
                                indexTipPose.transform.orientation.z * axisRHSMultiplier,
                                indexTipPose.transform.orientation.w * axisRHSMultiplier
                            );

                            this._processTouchPoint(id, TmpVectors.Vector3[0], TmpVectors.Quaternion[0]);
                        }
                    }
                } else if (controllerData.xrController.inputSource.gamepad && this._options.nearInteractionControllerMode !== WebXRNearControllerMode.DISABLED) {
                    let controllerPose = controllerData.xrController.pointer;
                    if (controllerData.xrController.grip && this._options.nearInteractionControllerMode === WebXRNearControllerMode.CENTERED_ON_CONTROLLER) {
                        controllerPose = controllerData.xrController.grip;
                    }

                    this._processTouchPoint(id, controllerPose.position, controllerPose.rotationQuaternion!);
                }
            } else {
                continue;
            }

            const accuratePickInfo = (originalScenePick: Nullable<PickingInfo>, utilityScenePick: Nullable<PickingInfo>): Nullable<PickingInfo> => {
                let pick: Nullable<PickingInfo>;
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
                return pick;
            };
            const populateNearInteractionInfo = (nearInteractionInfo: Nullable<PickingInfo>): PickingInfo => {
                let result = new PickingInfo();

                let nearInteractionAtOrigin = false;
                const nearInteraction = nearInteractionInfo && nearInteractionInfo.pickedPoint && nearInteractionInfo.hit;
                if (nearInteractionInfo?.pickedPoint) {
                    nearInteractionAtOrigin = nearInteractionInfo.pickedPoint.x === 0 && nearInteractionInfo.pickedPoint.y === 0 && nearInteractionInfo.pickedPoint.z === 0;
                }
                if (nearInteraction && !nearInteractionAtOrigin) {
                    result = nearInteractionInfo!;
                }
                return result;
            };

            // Don't perform touch logic while grabbing, to prevent triggering touch interactions while in the middle of a grab interaction
            // Dont update cursor logic either - the cursor should already be visible for the grab to be in range,
            // and in order to maintain its position on the target mesh it is parented for the duration of the grab.
            if (!controllerData.grabInteraction) {
                let pick = null;

                // near interaction hover
                let utilitySceneHoverPick = null;
                // Picking should discover utility content, not create a scene to render every frame.
                const utilityScene = this._options.useUtilityLayer ? this._existingUtilityLayerScene : null;
                if (utilityScene) {
                    utilitySceneHoverPick = this._pickWithSphere(
                        controllerData,
                        this._hoverRadius * this._xrSessionManager.worldScalingFactor,
                        utilityScene,
                        (mesh: AbstractMesh) => this._nearInteractionPredicate(mesh)
                    );
                }
                const originalSceneHoverPick = this._pickWithSphere(
                    controllerData,
                    this._hoverRadius * this._xrSessionManager.worldScalingFactor,
                    this._scene,
                    (mesh: AbstractMesh) => this._nearInteractionPredicate(mesh)
                );

                const hoverPickInfo = accuratePickInfo(originalSceneHoverPick, utilitySceneHoverPick);
                if (hoverPickInfo && hoverPickInfo.hit) {
                    pick = populateNearInteractionInfo(hoverPickInfo);
                    if (pick.hit) {
                        controllerData.hoverInteraction = true;
                    }
                }

                // near interaction pick
                let utilitySceneNearPick = null;
                let originalSceneNearPick = null;
                if (controllerData.hoverInteraction) {
                    const radius = (handData ? this._pickRadius : this._controllerPickRadius) * this._xrSessionManager.worldScalingFactor;
                    // Read again: the hover picks can compute world matrices, whose observers can dispose or replace the utility layer
                    const touchUtilityScene = this._options.useUtilityLayer ? this._existingUtilityLayerScene : null;
                    if (touchUtilityScene) {
                        utilitySceneNearPick = this._pickWithSphere(controllerData, radius, touchUtilityScene, (mesh: AbstractMesh) => this._nearPickPredicate(mesh));
                    }
                    originalSceneNearPick = this._pickWithSphere(controllerData, radius, this._scene, (mesh: AbstractMesh) => this._nearPickPredicate(mesh));
                    if (touchUtilityScene && touchUtilityScene.isDisposed) {
                        // Disposed during the picks above: only the scene's pick counts
                        utilitySceneNearPick = null;
                    }
                    const pickInfo = accuratePickInfo(originalSceneNearPick, utilitySceneNearPick);
                    const nearPick = populateNearInteractionInfo(pickInfo);
                    if (nearPick.hit) {
                        // Near pick takes precedence over hover interaction
                        pick = nearPick;
                        controllerData.nearInteraction = true;
                    }
                }

                if (pick && pick.pickedMesh && pick.pickedMesh.isDisposed()) {
                    // Disposed by a later pick of this frame (with its utility layer, for example):
                    // fall back to the hits this frame already found on meshes that are still alive, without picking again
                    const liveNearPick = populateNearInteractionInfo(accuratePickInfo(this._livePick(originalSceneNearPick), this._livePick(utilitySceneNearPick)));
                    const liveHoverPick = populateNearInteractionInfo(accuratePickInfo(this._livePick(originalSceneHoverPick), this._livePick(utilitySceneHoverPick)));
                    controllerData.nearInteraction = liveNearPick.hit;
                    controllerData.hoverInteraction = liveNearPick.hit || liveHoverPick.hit;
                    pick = liveNearPick.hit ? liveNearPick : liveHoverPick.hit ? liveHoverPick : null;
                }

                controllerData.stalePick = controllerData.pick;
                controllerData.pick = pick;

                // Update mesh under pointer
                if (controllerData.pick && controllerData.pick.pickedPoint && controllerData.pick.hit) {
                    controllerData.meshUnderPointer = controllerData.pick.pickedMesh;
                    controllerData.pickedPointVisualCue.position.copyFrom(controllerData.pick.pickedPoint);
                    controllerData.pickedPointVisualCue.isVisible = !this.alwaysHideSelectionMesh;

                    if (this._farInteractionFeature && this._farInteractionFeature.attached) {
                        controllerData.disabledFarSelection = true;
                        this._farInteractionFeature._setPointerSelectionDisabledByPointerId(controllerData.id, true, controllerData.xrController);
                        if (this._controllers[id] !== controllerData) {
                            // An observer of the far press this ended detached the controller (or this feature)
                            continue;
                        }
                    }
                } else {
                    controllerData.meshUnderPointer = null;
                    controllerData.pickedPointVisualCue.isVisible = false;

                    if (this._farInteractionFeature && this._farInteractionFeature.attached) {
                        controllerData.disabledFarSelection = false;
                        this._farInteractionFeature._setPointerSelectionDisabledByPointerId(controllerData.id, false, controllerData.xrController);
                    }
                }
            }

            // Update the interaction animation. Only updates if the visible touch mesh is active
            let state = ControllerOrbAnimationState.DEHYDRATED;
            if (controllerData.grabInteraction || controllerData.nearInteraction) {
                state = ControllerOrbAnimationState.TOUCH;
            } else if (controllerData.hoverInteraction) {
                state = ControllerOrbAnimationState.HOVER;
            }
            this._handleTransitionAnimation(controllerData, state);
        }
    }

    /**
     * A pick of this frame, unless its mesh was disposed since it was made.
     * @param pick the pick to check
     * @returns the pick, or null if its mesh is disposed
     */
    private _livePick(pick: Nullable<PickingInfo>): Nullable<PickingInfo> {
        return pick && pick.pickedMesh && pick.pickedMesh.isDisposed() ? null : pick;
    }

    /** The utility scene to pick in, if there is one: the default layer is not created for picking. */
    private get _existingUtilityLayerScene(): Nullable<Scene> {
        return this._options.customUtilityLayerScene || UtilityLayerRenderer._DefaultUtilityLayer?.utilityLayerScene || null;
    }

    private _generateVisualCue() {
        const sceneToRenderTo = this._options.useUtilityLayer ? this._options.customUtilityLayerScene || UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene : this._scene;
        const selectionMesh = CreateSphere(
            "nearInteraction",
            {
                diameter: 0.0035 * 3 * this._xrSessionManager.worldScalingFactor,
            },
            sceneToRenderTo
        );
        selectionMesh.bakeCurrentTransformIntoVertices();
        selectionMesh.isPickable = false;
        selectionMesh.isVisible = false;
        selectionMesh.rotationQuaternion = Quaternion.Identity();
        const targetMat = new StandardMaterial("targetMat", sceneToRenderTo);
        targetMat.specularColor = Color3.Black();
        targetMat.emissiveColor = this.selectionMeshDefaultColor;
        targetMat.backFaceCulling = false;
        selectionMesh.material = targetMat;

        return selectionMesh;
    }

    private _isControllerReadyForNearInteraction(id: number) {
        if (this._farInteractionFeature) {
            return this._farInteractionFeature._getPointerSelectionDisabledByPointerId(id);
        }

        return true;
    }

    private _attachNearInteractionMode(xrController: WebXRInputSource) {
        const controllerData = this._controllers[xrController.uniqueId];
        const pointerEventInit: PointerEventInit = {
            pointerId: controllerData.id,
            pointerType: "xr-near",
        };
        controllerData.onFrameObserver = this._xrSessionManager.onXRFrameObservable.add(() => {
            if (
                (!this._options.enableNearInteractionOnAllControllers && xrController.uniqueId !== this._attachedController) ||
                !controllerData.xrController ||
                (!controllerData.xrController.inputSource.hand && (!this._options.nearInteractionControllerMode || !controllerData.xrController.inputSource.gamepad))
            ) {
                if (controllerData.hoverPointerActive) {
                    controllerData.hoverPointerActive = false;
                    this._sendPointerOut(controllerData);
                }
                return;
            }
            // The press state is updated before each pointer event is sent: code run by the event can detach the controller,
            // whose detach then sends the pointer up of a press that is still on, and no other, once the event has reached every observer;
            // nothing more is sent once it is detached.
            if (controllerData.nearInteractionTargetMesh && controllerData.nearInteractionTargetMesh.isDisposed()) {
                // The pressed mesh was disposed (with its utility layer, for example): end its press before anything else is sent,
                // so that a mesh under the fingertip now gets its own pointer down instead of staying behind the old press.
                // Like a pointer whose capture target left the document, the press ends on no target: its pointer up picks and clicks
                // nothing, not the mesh the fingertip may have moved onto (which never got a pointer down), nor a sprite or utility mesh.
                controllerData.downTriggered = false;
                controllerData.nearInteractionTargetMesh = null;
                // Code run by the pointer up can detach the controller or dispose what the fingertip is on now
                if (!this._sendPointerEvent(controllerData, PointerEventTypes.POINTERUP, null, pointerEventInit) || controllerData.pick?.pickedMesh?.isDisposed()) {
                    return;
                }
            }
            if (controllerData.pick) {
                controllerData.pick.ray = controllerData.grabRay;
            }

            if (controllerData.pick && this._isControllerReadyForNearInteraction(controllerData.id)) {
                controllerData.hoverPointerActive = true;
                if (!this._sendPointerEvent(controllerData, PointerEventTypes.POINTERMOVE, controllerData.pick, pointerEventInit)) {
                    return;
                }
            }

            // Near pick pointer event
            if (controllerData.nearInteraction && controllerData.pick && controllerData.pick.hit) {
                // Not to a mesh disposed by code run by the events above
                if (!controllerData.nearInteractionTargetMesh && !controllerData.pick.pickedMesh?.isDisposed()) {
                    controllerData.nearInteractionTargetMesh = controllerData.meshUnderPointer;
                    controllerData.downTriggered = true;
                    if (!this._sendPointerEvent(controllerData, PointerEventTypes.POINTERDOWN, controllerData.pick, pointerEventInit)) {
                        return;
                    }
                }
            } else if (controllerData.nearInteractionTargetMesh && controllerData.stalePick) {
                controllerData.downTriggered = false;
                controllerData.nearInteractionTargetMesh = null;
                if (!this._sendPointerEvent(controllerData, PointerEventTypes.POINTERUP, controllerData.stalePick, pointerEventInit)) {
                    return;
                }
            }

            if (
                controllerData.hoverPointerActive &&
                !controllerData.grabInteraction &&
                (!controllerData.pick || !controllerData.pick.hit || !this._isControllerReadyForNearInteraction(controllerData.id))
            ) {
                controllerData.hoverPointerActive = false;
                this._sendPointerOut(controllerData);
            }
        });

        const grabCheck = (pressed: boolean) => {
            if (
                this._options.enableNearInteractionOnAllControllers ||
                (xrController.uniqueId === this._attachedController && this._isControllerReadyForNearInteraction(controllerData.id))
            ) {
                if (controllerData.pick) {
                    controllerData.pick.ray = controllerData.grabRay;
                }
                if (pressed && controllerData.pick && controllerData.meshUnderPointer && this._nearGrabPredicate(controllerData.meshUnderPointer)) {
                    controllerData.grabInteraction = true;
                    controllerData.pickedPointVisualCue.isVisible = false;
                    // Before the event: code it runs can detach the controller, which then sends the matching pointer up
                    controllerData.downTriggered = true;
                    this._sendPointerEvent(controllerData, PointerEventTypes.POINTERDOWN, controllerData.pick, pointerEventInit);
                } else if (!pressed && controllerData.pick && controllerData.grabInteraction) {
                    controllerData.downTriggered = false;
                    controllerData.grabInteraction = false;
                    controllerData.pickedPointVisualCue.isVisible = !this.alwaysHideSelectionMesh;
                    this._sendPointerEvent(controllerData, PointerEventTypes.POINTERUP, controllerData.pick, pointerEventInit);
                }
            } else {
                if (pressed && !this._options.enableNearInteractionOnAllControllers && !this._options.disableSwitchOnClick) {
                    this._attachedController = xrController.uniqueId;
                }
            }
        };

        if (xrController.inputSource.gamepad) {
            const init = (motionController: WebXRAbstractMotionController) => {
                controllerData.squeezeComponent = motionController.getComponent("grasp");
                if (controllerData.squeezeComponent) {
                    controllerData.onSqueezeButtonChangedObserver = controllerData.squeezeComponent.onButtonStateChangedObservable.add((component) => {
                        if (component.changes.pressed) {
                            const pressed = component.changes.pressed.current;
                            grabCheck(pressed);
                        }
                    });
                } else {
                    controllerData.selectionComponent = motionController.getMainComponent();
                    controllerData.onButtonChangedObserver = controllerData.selectionComponent.onButtonStateChangedObservable.add((component) => {
                        if (component.changes.pressed) {
                            const pressed = component.changes.pressed.current;
                            grabCheck(pressed);
                        }
                    });
                }
            };
            if (xrController.motionController) {
                init(xrController.motionController);
            } else {
                xrController.onMotionControllerInitObservable.add(init);
            }
        } else {
            // use the select and squeeze events
            const selectStartListener = (event: XRInputSourceEvent) => {
                if (
                    controllerData.xrController &&
                    event.inputSource === controllerData.xrController.inputSource &&
                    controllerData.pick &&
                    this._isControllerReadyForNearInteraction(controllerData.id) &&
                    controllerData.meshUnderPointer &&
                    this._nearGrabPredicate(controllerData.meshUnderPointer)
                ) {
                    controllerData.grabInteraction = true;
                    controllerData.pickedPointVisualCue.isVisible = false;
                    // Before the event: code it runs can detach the controller, which then sends the matching pointer up
                    controllerData.downTriggered = true;
                    this._sendPointerEvent(controllerData, PointerEventTypes.POINTERDOWN, controllerData.pick, pointerEventInit);
                }
            };

            const selectEndListener = (event: XRInputSourceEvent) => {
                // Ends the grab its select start began, and nothing else: a touch's press ends when the touch does (one pointer up per down)
                if (
                    controllerData.grabInteraction &&
                    controllerData.xrController &&
                    event.inputSource === controllerData.xrController.inputSource &&
                    controllerData.pick &&
                    this._isControllerReadyForNearInteraction(controllerData.id)
                ) {
                    controllerData.grabInteraction = false;
                    controllerData.pickedPointVisualCue.isVisible = !this.alwaysHideSelectionMesh;
                    controllerData.downTriggered = false;
                    this._sendPointerEvent(controllerData, PointerEventTypes.POINTERUP, controllerData.pick, pointerEventInit);
                }
            };

            controllerData.eventListeners = {
                selectend: selectEndListener,
                selectstart: selectStartListener,
            };

            this._xrSessionManager.session.addEventListener("selectstart", selectStartListener);
            this._xrSessionManager.session.addEventListener("selectend", selectEndListener);
        }
    }

    /**
     * Sends a pointer event of a controller. A detach of the controller by code the event runs sends the pointer up of a press
     * that is still on once the event has returned from its last observer: an observer after the one that detaches still sees
     * the event before that pointer up.
     * @param controllerData the controller sending the event
     * @param type the pointer event type: POINTERMOVE, POINTERDOWN or POINTERUP
     * @param pick the pick of the event; null for a pointer up that ends the press on no target (nothing picked or clicked)
     * @param pointerEventInit the pointer event state (pointer id and type)
     * @returns false if the controller was detached by the event
     */
    private _sendPointerEvent(controllerData: ControllerData, type: number, pick: Nullable<PickingInfo>, pointerEventInit: PointerEventInit): boolean {
        controllerData.dispatching++;
        let failure: Nullable<{ error: unknown }> = null;
        try {
            if (!pick) {
                controllerData.activePress = null;
                this._scene._inputManager._simulatePointerCancel(new PickingInfo(), pointerEventInit);
            } else if (type === PointerEventTypes.POINTERMOVE) {
                this._scene._inputManager._simulatePointerMove(pick, pointerEventInit, controllerData, this._xrSessionManager);
            } else if (type === PointerEventTypes.POINTERDOWN) {
                // The press belongs to the session: if it ends while the press is held, its cleanup cancels the press, even
                // if a pre-pointer observer (e.g. a GUI control) consumed this pointer down. Record the press token before
                // down callbacks run so a throwing/detaching listener still cancels the new press rather than a prior one.
                let pressRecorded = false;
                const press = this._scene._inputManager._simulatePointerDown(pick, pointerEventInit, this._xrSessionManager, (createdPress) => {
                    controllerData.activePress = createdPress;
                    pressRecorded = true;
                });
                if (!pressRecorded) {
                    controllerData.activePress = press;
                }
            } else {
                controllerData.activePress = null;
                this._scene.simulatePointerUp(pick, pointerEventInit);
            }
        } catch (error) {
            failure = { error };
        } finally {
            controllerData.dispatching--;
            if (controllerData.detached && !controllerData.dispatching) {
                try {
                    this._endDetachedPress(controllerData);
                } catch (error) {
                    failure ||= { error };
                }
            }
        }
        if (failure) {
            throw failure.error;
        }
        return !controllerData.detached;
    }

    /**
     * Retires a near controller's hover without a pick when it pulls away or stops driving near interaction.
     * @param controllerData the controller whose hover ended
     * @returns false if the controller was detached by the pointer-out observers
     */
    private _sendPointerOut(controllerData: ControllerData): boolean {
        controllerData.dispatching++;
        let failure: Nullable<{ error: unknown }> = null;
        try {
            this._scene._inputManager._simulatePointerOut(controllerData.id, controllerData);
        } catch (error) {
            failure = { error };
        } finally {
            controllerData.dispatching--;
            if (controllerData.detached && !controllerData.dispatching) {
                try {
                    this._endDetachedPress(controllerData);
                } catch (error) {
                    failure ||= { error };
                }
            }
        }
        if (failure) {
            throw failure.error;
        }
        return !controllerData.detached;
    }

    /**
     * Ends the press and/or hover of a detached controller, if still active, with a canceled pointer up on no target and/or a
     * direct pointer out. Preserves the first error if both press cancellation and hover retirement throw.
     * @param controllerData the detached controller
     */
    private _endDetachedPress(controllerData: ControllerData) {
        const hadPress = controllerData.downTriggered;
        const hadHover = controllerData.hoverPointerActive;
        if (!hadPress && !hadHover) {
            this._xrSessionManager._unregisterSessionPointerId?.(controllerData.id, controllerData);
            return;
        }
        const press = controllerData.activePress;
        controllerData.downTriggered = false;
        controllerData.activePress = null;
        controllerData.nearInteractionTargetMesh = null;
        controllerData.grabInteraction = false;
        controllerData.hoverPointerActive = false;
        const shouldCancelPress = hadPress && (!press || this._scene._inputManager._isSimulatedPressCurrent(controllerData.id, press));
        if (!shouldCancelPress && !hadHover) {
            this._xrSessionManager._unregisterSessionPointerId?.(controllerData.id, controllerData);
            return;
        }
        if (controllerData.xrController) {
            this._retiringControllersByPointerId.set(controllerData.id, controllerData.xrController);
        }
        let failure: Nullable<{ error: unknown }> = null;
        try {
            if (shouldCancelPress) {
                try {
                    // Fire a pointerup in case controller was detached before a pointerup event was fired
                    this._scene._inputManager._simulatePointerCancel(new PickingInfo(), {
                        pointerId: controllerData.id,
                        pointerType: "xr-near",
                    });
                } catch (error) {
                    failure = { error };
                }
            }
            if (hadHover) {
                try {
                    this._scene._inputManager._simulatePointerOut(controllerData.id, controllerData);
                } catch (error) {
                    failure ||= { error };
                }
            }
        } finally {
            this._retiringControllersByPointerId.delete(controllerData.id);
            this._xrSessionManager._unregisterSessionPointerId?.(controllerData.id, controllerData);
        }
        if (failure) {
            throw failure.error;
        }
    }

    /**
     * Detaches controllers. First every controller is torn down, with no application code running. Then each controller's
     * meshes are disposed and its held press is released, each step even if a listener of an earlier one throws (e.g. a scene
     * onMeshRemovedObservable listener, or an observer of a pointer up). The first error surfaces once all are done.
     * @param xrControllerUniqueIds the controllers' ids
     */
    private _detachControllers(xrControllerUniqueIds: string[]) {
        const detached: ControllerData[] = [];
        for (const xrControllerUniqueId of xrControllerUniqueIds) {
            const controllerData = this._tearDownController(xrControllerUniqueId);
            if (controllerData) {
                detached.push(controllerData);
            }
        }
        let failure: Nullable<{ error: unknown }> = null;
        for (const controllerData of detached) {
            try {
                controllerData.touchCollisionMesh.dispose();
            } catch (error) {
                failure ||= { error };
            }
            try {
                controllerData.pickedPointVisualCue.dispose();
            } catch (error) {
                failure ||= { error };
            }
            try {
                this._releaseDetachedPress(controllerData);
            } catch (error) {
                failure ||= { error };
            }
        }
        if (failure) {
            throw failure.error;
        }
    }

    /**
     * Tears a controller down: removes its observers and listeners, and the controller itself. Runs no application code, so
     * that every controller is torn down whatever a listener of its meshes' disposal or of a press's release then does.
     * @param xrControllerUniqueId the controller's id
     * @returns the controller that was torn down, if there was one
     */
    private _tearDownController(xrControllerUniqueId: string): Nullable<ControllerData> {
        const controllerData = this._controllers[xrControllerUniqueId];
        if (!controllerData) {
            return null;
        }
        controllerData.detached = true;
        if (controllerData.squeezeComponent) {
            if (controllerData.onSqueezeButtonChangedObserver) {
                controllerData.squeezeComponent.onButtonStateChangedObservable.remove(controllerData.onSqueezeButtonChangedObserver);
            }
        }
        if (controllerData.selectionComponent) {
            if (controllerData.onButtonChangedObserver) {
                controllerData.selectionComponent.onButtonStateChangedObservable.remove(controllerData.onButtonChangedObserver);
            }
        }
        if (controllerData.onFrameObserver) {
            this._xrSessionManager.onXRFrameObservable.remove(controllerData.onFrameObserver);
        }
        if (controllerData.eventListeners) {
            const keys = Object.keys(controllerData.eventListeners);
            for (const eventName of keys) {
                const func = controllerData.eventListeners && controllerData.eventListeners[eventName as XREventType];
                if (func) {
                    this._xrSessionManager.session.removeEventListener(eventName as XREventType, func as any);
                }
            }
        }
        // remove world scale observer
        if (controllerData._worldScaleObserver) {
            this._xrSessionManager.onWorldScaleFactorChangedObservable.remove(controllerData._worldScaleObserver);
        }

        if (controllerData.disabledFarSelection) {
            controllerData.disabledFarSelection = false;
            this._farInteractionFeature?._setPointerSelectionDisabledByPointerId(controllerData.id, false, controllerData.xrController);
        }

        // remove from the map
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
        return controllerData;
    }

    /**
     * Releases the press of a controller that was torn down, if it is still on, once. In a frame, or with no frame to come (the
     * session's end detaches the features once XR is no longer active), it is released now. Otherwise on the next frame, or at
     * the session's cleanup if the session ends first: no frame follows the end of a session, and the frame observable outlives
     * it. The first of the two releases the press and removes the other.
     * @param controllerData the controller that was torn down
     */
    private _releaseDetachedPress(controllerData: ControllerData) {
        // Detached by code run by one of its pointer events: the event first reaches its remaining observers (see _sendPointerEvent)
        if (controllerData.dispatching) {
            return;
        }
        if (!controllerData.downTriggered && !controllerData.hoverPointerActive) {
            this._xrSessionManager._unregisterSessionPointerId?.(controllerData.id, controllerData);
            return;
        }
        const sessionManager = this._xrSessionManager;
        // Hover-only retirement (no active press) has no pointerup to align with the XR frame loop, so retire it immediately.
        if (!controllerData.downTriggered || sessionManager.inXRFrameLoop || !sessionManager.inXRSession) {
            this._endDetachedPress(controllerData);
            return;
        }
        const cleanupObserver = sessionManager._onSessionCleanupObservable.addOnce(() => {
            sessionManager.onXRFrameObservable.remove(frameObserver);
            this._endDetachedPress(controllerData);
        });
        const frameObserver = sessionManager.onXRFrameObservable.addOnce(() => {
            sessionManager._onSessionCleanupObservable.remove(cleanupObserver);
            this._endDetachedPress(controllerData);
        });
    }

    private _generateNewTouchPointMesh() {
        const worldScale = this._xrSessionManager.worldScalingFactor;
        // populate information for near hover, pick and pinch
        const meshCreationScene = this._options.useUtilityLayer ? this._options.customUtilityLayerScene || UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene : this._scene;

        const touchCollisionMesh = CreateSphere("PickSphere", { diameter: 1 * worldScale }, meshCreationScene);
        touchCollisionMesh.isVisible = false;

        // Generate the material for the touch mesh visuals
        if (this._options.motionControllerOrbMaterial) {
            touchCollisionMesh.material = this._options.motionControllerOrbMaterial;
        } else {
            let parsePromise: Promise<NodeMaterial>;
            if (this._options.motionControllerTouchMaterialSnippetUrl) {
                parsePromise = NodeMaterialParseFromFileAsync("motionControllerTouchMaterial", this._options.motionControllerTouchMaterialSnippetUrl, meshCreationScene);
            } else {
                parsePromise = NodeMaterialParseFromSnippetAsync("8RUNKL#3", meshCreationScene);
            }
            parsePromise
                // eslint-disable-next-line github/no-then
                .then((mat) => {
                    touchCollisionMesh.material = mat;
                })
                // eslint-disable-next-line github/no-then
                .catch((err) => {
                    Logger.Warn(`Error creating touch material in WebXRNearInteraction: ${err}`);
                });
        }

        const easingFunction = new QuadraticEase();
        easingFunction.setEasingMode(EasingFunction.EASINGMODE_EASEINOUT);

        // Adjust the visual size based off of the size of the touch collision orb.
        // Having the size perfectly match for hover gives a more accurate tell for when the user will start interacting with the target
        // Sizes for other states are somewhat arbitrary, as they are based on what feels nice during an interaction
        const hoverSizeVec = new Vector3(this._controllerPickRadius, this._controllerPickRadius, this._controllerPickRadius).scaleInPlace(worldScale);
        const touchSize = this._controllerPickRadius * (4 / 3);
        const touchSizeVec = new Vector3(touchSize, touchSize, touchSize).scaleInPlace(worldScale);
        const hydrateTransitionSize = this._controllerPickRadius * (7 / 6);
        const hydrateTransitionSizeVec = new Vector3(hydrateTransitionSize, hydrateTransitionSize, hydrateTransitionSize).scaleInPlace(worldScale);
        const touchHoverTransitionSize = this._controllerPickRadius * (4 / 5);
        const touchHoverTransitionSizeVec = new Vector3(touchHoverTransitionSize, touchHoverTransitionSize, touchHoverTransitionSize).scaleInPlace(worldScale);
        const hoverTouchTransitionSize = this._controllerPickRadius * (3 / 2);
        const hoverTouchTransitionSizeVec = new Vector3(hoverTouchTransitionSize, hoverTouchTransitionSize, hoverTouchTransitionSize).scaleInPlace(worldScale);

        const touchKeys = [
            { frame: 0, value: hoverSizeVec },
            { frame: 10, value: hoverTouchTransitionSizeVec },
            { frame: 18, value: touchSizeVec },
        ];
        const releaseKeys = [
            { frame: 0, value: touchSizeVec },
            { frame: 10, value: touchHoverTransitionSizeVec },
            { frame: 18, value: hoverSizeVec },
        ];
        const hydrateKeys = [
            { frame: 0, value: Vector3.ZeroReadOnly },
            { frame: 12, value: hydrateTransitionSizeVec },
            { frame: 15, value: hoverSizeVec },
        ];
        const dehydrateKeys = [
            { frame: 0, value: hoverSizeVec },
            { frame: 10, value: Vector3.ZeroReadOnly },
            { frame: 15, value: Vector3.ZeroReadOnly },
        ];

        const touchAction = new Animation("touch", "scaling", 60, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CONSTANT);
        const releaseAction = new Animation("release", "scaling", 60, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CONSTANT);
        const hydrateAction = new Animation("hydrate", "scaling", 60, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CONSTANT);
        const dehydrateAction = new Animation("dehydrate", "scaling", 60, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CONSTANT);

        touchAction.setEasingFunction(easingFunction);
        releaseAction.setEasingFunction(easingFunction);
        hydrateAction.setEasingFunction(easingFunction);
        dehydrateAction.setEasingFunction(easingFunction);

        touchAction.setKeys(touchKeys);
        releaseAction.setKeys(releaseKeys);
        hydrateAction.setKeys(hydrateKeys);
        dehydrateAction.setKeys(dehydrateKeys);

        const touchCollisionMeshFunction = (isTouch: boolean) => {
            const action = isTouch ? touchAction : releaseAction;
            meshCreationScene.beginDirectAnimation(touchCollisionMesh, [action], 0, 18, false, 1);
        };

        const hydrateCollisionMeshFunction = (isHydration: boolean) => {
            const action = isHydration ? hydrateAction : dehydrateAction;
            if (isHydration) {
                touchCollisionMesh.isVisible = true;
            }
            meshCreationScene.beginDirectAnimation(touchCollisionMesh, [action], 0, 15, false, 1, () => {
                if (!isHydration) {
                    touchCollisionMesh.isVisible = false;
                }
            });
        };

        return { touchCollisionMesh, touchCollisionMeshFunction, hydrateCollisionMeshFunction };
    }

    private _pickWithSphere(controllerData: ControllerData, radius: number, sceneToUse: Scene, predicate: (mesh: AbstractMesh) => boolean): Nullable<PickingInfo> {
        const pickingInfo = new PickingInfo();
        pickingInfo.distance = +Infinity;

        if (controllerData.touchCollisionMesh && controllerData.xrController) {
            const position = controllerData.touchCollisionMesh.position;
            const sphere = BoundingSphere.CreateFromCenterAndRadius(position, radius);

            for (let meshIndex = 0; meshIndex < sceneToUse.meshes.length; meshIndex++) {
                const mesh = sceneToUse.meshes[meshIndex];
                if (!predicate(mesh) || !this._controllerAvailablePredicate(mesh, controllerData.xrController.uniqueId)) {
                    continue;
                }
                const result = WebXRNearInteractionPickMeshWithSphere(mesh, sphere);

                if (result && result.hit && result.distance < pickingInfo.distance) {
                    pickingInfo.hit = result.hit;
                    pickingInfo.pickedMesh = mesh;
                    pickingInfo.pickedPoint = result.pickedPoint;
                    pickingInfo.aimTransform = controllerData.xrController.pointer;
                    pickingInfo.gripTransform = controllerData.xrController.grip || null;
                    pickingInfo.originMesh = controllerData.touchCollisionMesh;
                    pickingInfo.distance = result.distance;
                    pickingInfo.bu = result.bu;
                    pickingInfo.bv = result.bv;
                    pickingInfo.faceId = result.faceId;
                    pickingInfo.subMeshId = result.subMeshId;
                }
            }
        }
        return pickingInfo;
    }
}

/**
 * Picks a mesh with a sphere
 * @param mesh the mesh to pick
 * @param sphere picking sphere in world coordinates
 * @param skipBoundingInfo a boolean indicating if we should skip the bounding info check
 * @returns the picking info
 */
export function WebXRNearInteractionPickMeshWithSphere(mesh: AbstractMesh, sphere: BoundingSphere, skipBoundingInfo = false): PickingInfo {
    const subMeshes = mesh.subMeshes;
    const pi = new PickingInfo();
    const boundingInfo = mesh.getBoundingInfo();

    if (!mesh._generatePointsArray()) {
        return pi;
    }

    if (!mesh.subMeshes || !boundingInfo) {
        return pi;
    }

    if (!skipBoundingInfo && !BoundingSphere.Intersects(boundingInfo.boundingSphere, sphere)) {
        return pi;
    }

    const result = LocalTempVectors[0];
    const tmpVec = LocalTempVectors[1];
    LocalTempVectors[2].setAll(0);
    LocalTempVectors[3].setAll(0);

    const tmpRay = new Ray(LocalTempVectors[2], LocalTempVectors[3], 1);

    let distance = +Infinity;
    let tmp, tmpDistanceSphereToCenter, tmpDistanceSurfaceToCenter, intersectionInfo;
    const center = TmpVectors.Vector3[2];
    const worldToMesh = TmpVectors.Matrix[0];
    worldToMesh.copyFrom(mesh.getWorldMatrix());
    worldToMesh.invert();
    Vector3.TransformCoordinatesToRef(sphere.center, worldToMesh, center);

    for (let index = 0; index < subMeshes.length; index++) {
        const subMesh = subMeshes[index];

        subMesh.projectToRef(center, <Vector3[]>mesh._positions, <IndicesArray>mesh.getIndices(), tmpVec);

        Vector3.TransformCoordinatesToRef(tmpVec, mesh.getWorldMatrix(), tmpVec);
        tmp = Vector3.Distance(tmpVec, sphere.center);

        // Check for finger inside of mesh
        tmpDistanceSurfaceToCenter = Vector3.DistanceSquared(tmpVec, mesh.getAbsolutePosition());
        tmpDistanceSphereToCenter = Vector3.DistanceSquared(sphere.center, mesh.getAbsolutePosition());
        if (tmpDistanceSphereToCenter !== -1 && tmpDistanceSurfaceToCenter !== -1 && tmpDistanceSurfaceToCenter > tmpDistanceSphereToCenter) {
            tmp = 0;
            tmpVec.copyFrom(sphere.center);
        }

        if (tmp !== -1 && tmp < distance) {
            distance = tmp;

            // ray between the sphere center and the point on the mesh
            Ray.CreateFromToToRef(sphere.center, tmpVec, tmpRay);
            tmpRay.length = distance * 2;
            intersectionInfo = tmpRay.intersectsMesh(mesh);

            result.copyFrom(tmpVec);
        }
    }

    if (distance < sphere.radius) {
        pi.hit = true;
        pi.distance = distance;
        pi.pickedMesh = mesh;
        pi.pickedPoint = result.clone();
        if (intersectionInfo && intersectionInfo.bu !== null && intersectionInfo.bv !== null) {
            pi.faceId = intersectionInfo.faceId;
            pi.subMeshId = intersectionInfo.subMeshId;
            pi.bu = intersectionInfo.bu;
            pi.bv = intersectionInfo.bv;
        }
    }

    return pi;
}

let _Registered = false;
/**
 * Register side effects for webXRNearInteraction.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterWebXRNearInteraction(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    WebXRNearInteraction.PickMeshWithSphere = WebXRNearInteractionPickMeshWithSphere;

    //Register the plugin
    WebXRFeaturesManager.AddWebXRFeature(
        WebXRNearInteraction.Name,
        (xrSessionManager, options) => {
            return () => new WebXRNearInteraction(xrSessionManager, options);
        },
        WebXRNearInteraction.Version,
        true
    );
}
