import { type IDisposable, Scene } from "../scene.pure";
import { type Nullable } from "../types";
import { type Observer, EventState, Observable } from "../Misc/observable";
import { type PointerInfoPre, PointerInfo, PointerEventTypes } from "../Events/pointerEvents";
import { PickingInfo } from "../Collisions/pickingInfo";
import { type AbstractMesh } from "../Meshes/abstractMesh";
import { EngineStore } from "../Engines/engineStore";
import { HemisphericLight } from "../Lights/hemisphericLight.pure";
import { Vector3 } from "../Maths/math.vector.pure";
import { type Camera } from "../Cameras/camera";
import { Color3 } from "../Maths/math.color.pure";
import { type IPointerEvent } from "../Events/deviceInputEvents";

function NotifyObservableWithState<T>(observable: Observable<T>, eventData: T, mask: number, state: EventState): boolean {
    state.lastReturnValue = eventData;
    for (const obs of observable.observers) {
        if (obs._willBeUnregistered) {
            continue;
        }
        if (obs.mask & mask) {
            if (obs.unregisterOnNextCall) {
                observable._deferUnregister(obs);
            }
            if (obs.scope) {
                state.lastReturnValue = obs.callback.apply(obs.scope, [eventData, state]);
            } else {
                state.lastReturnValue = obs.callback(eventData, state);
            }
        }
        if (state.skipNextObservers) {
            return false;
        }
    }
    return true;
}

/**
 * Observable for UtilityLayerRenderer.onPointerOutObservable that reuses synchronous EventState instances by active
 * notification depth (avoiding per-frame allocations while keeping nested dispatches isolated) and leaves `_eventState`
 * separate for asynchronous Promise-based notifications.
 */
class PointerOutObservable extends Observable<number> {
    private _syncEventStates: EventState[] = [];
    private _syncNotificationDepth = 0;
    private _hasNotifiedPointerOut = false;
    private _lastNotifiedPointerOut?: number;
    private _pendingSimulatedPointerId: Nullable<number> = null;
    private _pendingSimulatedTarget: Nullable<UtilityLayerRenderer> = null;

    /** @internal */
    public _notifySimulatedPointerOut(pointerId: number, target: UtilityLayerRenderer): boolean {
        this._pendingSimulatedPointerId = pointerId;
        this._pendingSimulatedTarget = target;
        try {
            return this.notifyObservers(pointerId, -1, target);
        } finally {
            this._pendingSimulatedPointerId = null;
            this._pendingSimulatedTarget = null;
        }
    }

    /**
     * Create a new Observer with the specified callback.
     * @param callback the callback that will be executed for that Observer
     * @param mask the mask used to filter observers
     * @param insertFirst if true the callback will be inserted at the first position
     * @param scope optional scope for the callback to be called from
     * @param unregisterOnFirstCall defines if the observer has to be unregistered after the next notification
     * @returns the new observer created for the callback
     */
    public override add(callback?: null, mask?: number, insertFirst?: boolean, scope?: any, unregisterOnFirstCall?: boolean): null;
    public override add(
        callback: (eventData: number, eventState: EventState) => void,
        mask?: number,
        insertFirst?: boolean,
        scope?: any,
        unregisterOnFirstCall?: boolean
    ): Observer<number>;
    public override add(
        callback?: ((eventData: number, eventState: EventState) => void) | null,
        mask?: number,
        insertFirst?: boolean,
        scope?: any,
        unregisterOnFirstCall?: boolean
    ): Nullable<Observer<number>>;
    public override add(
        callback?: ((eventData: number, eventState: EventState) => void) | null,
        mask: number = -1,
        insertFirst = false,
        scope: any = null,
        unregisterOnFirstCall = false
    ): Nullable<Observer<number>> {
        const observer = super.add(callback, mask, insertFirst, scope, unregisterOnFirstCall);
        if (observer && this._hasNotifiedPointerOut && this.notifyIfTriggered) {
            this.notifyObserver(observer, this._lastNotifiedPointerOut as number);
        }
        return observer;
    }

    /**
     * Clean the last notified state.
     */
    public override cleanLastNotifiedState(): void {
        this._hasNotifiedPointerOut = false;
        this._lastNotifiedPointerOut = undefined;
        super.cleanLastNotifiedState();
    }

    /**
     * Notify all observers using a depth-reused synchronous EventState separate from `_eventState`.
     * @param eventData defines the pointer ID to send to observers
     * @param mask defines the mask of the current notification
     * @param target defines the original target of the state
     * @param currentTarget defines the current target of the state
     * @param userInfo defines any user info to send to observers
     * @returns false if an observer set skipNextObservers to true
     */
    public override notifyObservers(eventData: number, mask: number = -1, target?: any, currentTarget?: any, userInfo?: any): boolean {
        const simulatedTarget =
            this._pendingSimulatedTarget !== null && eventData === this._pendingSimulatedPointerId && target === this._pendingSimulatedTarget && userInfo === undefined
                ? this._pendingSimulatedTarget
                : null;
        this._pendingSimulatedPointerId = null;
        this._pendingSimulatedTarget = null;
        if (this.notifyIfTriggered) {
            this._hasNotifiedPointerOut = true;
            this._lastNotifiedPointerOut = eventData;
        }
        if (!this.observers.length) {
            return true;
        }
        const depth = this._syncNotificationDepth++;
        let state = this._syncEventStates[depth];
        if (!state) {
            state = new EventState(0);
            this._syncEventStates[depth] = state;
        }
        state.initialize(mask, false, target, currentTarget);
        state.userInfo = userInfo;
        if (simulatedTarget) {
            simulatedTarget._markSimulatedPointerOutState(state);
        }
        try {
            return NotifyObservableWithState(this, eventData, mask, state);
        } finally {
            if (simulatedTarget) {
                simulatedTarget._unmarkSimulatedPointerOutState(state);
            }
            state.initialize(0);
            state.lastReturnValue = undefined;
            state.userInfo = undefined;
            this._syncNotificationDepth--;
        }
    }

    /**
     * Notify a specific observer using a depth-reused synchronous EventState separate from `_eventState`.
     * @param observer defines the observer to notify
     * @param eventData defines the pointer ID to send to the observer
     * @param mask defines the mask of the current notification
     */
    public override notifyObserver(observer: Observer<number>, eventData: number, mask: number = -1): void {
        if (this.notifyIfTriggered) {
            this._hasNotifiedPointerOut = true;
            this._lastNotifiedPointerOut = eventData;
        }
        if (observer._willBeUnregistered) {
            return;
        }
        const depth = this._syncNotificationDepth++;
        let state = this._syncEventStates[depth];
        if (!state) {
            state = new EventState(0);
            this._syncEventStates[depth] = state;
        }
        state.initialize(mask);
        state.lastReturnValue = undefined;
        state.userInfo = undefined;
        if (observer.unregisterOnNextCall) {
            this._deferUnregister(observer);
        }
        try {
            observer.callback(eventData, state);
        } finally {
            state.initialize(0);
            state.lastReturnValue = undefined;
            state.userInfo = undefined;
            this._syncNotificationDepth--;
        }
    }

    /**
     * Clone the current observable preserving per-depth synchronous EventState reuse.
     * @returns the new observable
     */
    public override clone(): Observable<number> {
        const result = new PointerOutObservable();
        result.observers.push(...this.observers);
        return result;
    }
}

/**
 * Renders a layer on top of an existing scene
 */
export class UtilityLayerRenderer implements IDisposable {
    private _pointerCaptures: { [pointerId: number]: boolean } = {};
    private _lastPointerEvents: { [pointerId: number]: boolean } = {};
    // The pointers whose press began with a pointer down this layer received as an overlay (see pickUtilitySceneFirst), until
    // their pointer up: only presses that are on
    private _overlayPresses = new Set<number>();
    /** @internal */
    public static _DefaultUtilityLayer: Nullable<UtilityLayerRenderer> = null;
    /** @internal */
    public static _DefaultKeepDepthUtilityLayer: Nullable<UtilityLayerRenderer> = null;
    private _sharedGizmoLight: Nullable<HemisphericLight> = null;

    private _renderCamera: Nullable<Camera> = null;

    /**
     * Gets the camera that is used to render the utility layer (when not set, this will be the last active camera)
     * @param getRigParentIfPossible if the current active camera is a rig camera, should its parent camera be returned
     * @returns the camera that is used when rendering the utility layer
     */
    public getRenderCamera(getRigParentIfPossible?: boolean) {
        if (this._renderCamera) {
            return this._renderCamera;
        } else {
            let activeCam: Camera;
            if (this.originalScene.activeCameras && this.originalScene.activeCameras.length > 1) {
                activeCam = this.originalScene.activeCameras[this.originalScene.activeCameras.length - 1];
            } else {
                activeCam = this.originalScene.activeCamera!;
            }

            if (getRigParentIfPossible && activeCam && activeCam.isRigCamera) {
                return activeCam.rigParent!;
            }
            return activeCam;
        }
    }
    /**
     * Sets the camera that should be used when rendering the utility layer (If set to null the last active camera will be used)
     * @param cam the camera that should be used when rendering the utility layer
     */
    public setRenderCamera(cam: Nullable<Camera>) {
        this._renderCamera = cam;
    }

    /**
     * @internal
     * Light which used by gizmos to get light shading
     */
    public _getSharedGizmoLight(): HemisphericLight {
        if (!this._sharedGizmoLight) {
            this._sharedGizmoLight = new HemisphericLight("shared gizmo light", new Vector3(0, 1, 0), this.utilityLayerScene);
            this._sharedGizmoLight.intensity = 2;
            this._sharedGizmoLight.groundColor = Color3.Gray();
        }
        return this._sharedGizmoLight;
    }

    /**
     * If the picking should be done on the utility layer prior to the actual scene (Default: true)
     */
    public pickUtilitySceneFirst = true;
    /**
     * A shared utility layer that can be used to overlay objects into a scene (Depth map of the previous scene is cleared before drawing on top of it)
     */
    public static get DefaultUtilityLayer(): UtilityLayerRenderer {
        if (UtilityLayerRenderer._DefaultUtilityLayer == null) {
            return UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(EngineStore.LastCreatedScene!);
        }

        return UtilityLayerRenderer._DefaultUtilityLayer;
    }

    /**
     * Creates an utility layer, and set it as a default utility layer
     * @param scene associated scene
     * @internal
     */
    public static _CreateDefaultUtilityLayerFromScene(scene: Scene): UtilityLayerRenderer {
        const layer = new UtilityLayerRenderer(scene);
        // The layer stops being the default when it is disposed (see dispose), which its scene's disposal does
        UtilityLayerRenderer._DefaultUtilityLayer = layer;

        return layer;
    }
    /**
     * A shared utility layer that can be used to embed objects into a scene (Depth map of the previous scene is not cleared before drawing on top of it)
     */
    public static get DefaultKeepDepthUtilityLayer(): UtilityLayerRenderer {
        if (UtilityLayerRenderer._DefaultKeepDepthUtilityLayer == null) {
            return UtilityLayerRenderer._CreateDefaultKeepUtilityLayerFromScene(EngineStore.LastCreatedScene!);
        }
        return UtilityLayerRenderer._DefaultKeepDepthUtilityLayer;
    }

    /**
     * Creates an utility layer, and set it as a default utility layer (Depth map of the previous scene is not cleared before drawing on top of it)
     * @param scene associated scene
     * @internal
     */
    public static _CreateDefaultKeepUtilityLayerFromScene(scene: Scene): UtilityLayerRenderer {
        const layer = new UtilityLayerRenderer(scene);
        // The layer stops being the default when it is disposed (see dispose), which its scene's disposal does
        UtilityLayerRenderer._DefaultKeepDepthUtilityLayer = layer;
        layer.utilityLayerScene.autoClearDepthAndStencil = false;

        return layer;
    }

    /**
     * The scene that is rendered on top of the original scene
     */
    public utilityLayerScene: Scene;

    /**
     *  If the utility layer should automatically be rendered on top of existing scene
     */
    public shouldRender: boolean = true;
    /**
     * If set to true, only pointer down onPointerObservable events will be blocked when picking is occluded by original scene
     */
    public onlyCheckPointerDownEvents = true;

    /**
     * If set to false, only pointerUp, pointerDown and pointerMove will be sent to the utilityLayerScene (false by default)
     */
    public processAllEvents = false;

    /**
     * Set to false to disable picking
     */
    public pickingEnabled = true;

    /**
     * Observable raised when the pointer moves from the utility layer scene to the main scene,
     * or leaves the utility layer without a pointer event (e.g. a pickless simulated pointer-out).
     * When raised from a pointer move or pointer up, the event state's userInfo is that event's
     * PointerInfoPre; when raised without a pointer event, userInfo is undefined.
     */
    public onPointerOutObservable: Observable<number> = new PointerOutObservable();

    /**
     * Marks an active EventState as originating from this layer's pickless simulated pointer-out dispatch.
     * @param eventState the active dispatch EventState
     * @internal
     */
    public _markSimulatedPointerOutState(eventState: EventState): void {
        if (!this._activeSimulatedPointerOutStates) {
            this._activeSimulatedPointerOutStates = new Set<EventState>();
        }
        this._activeSimulatedPointerOutStates.add(eventState);
    }

    /**
     * Removes an EventState from this layer's active pickless simulated pointer-out set on unwind.
     * @param eventState the unwinding dispatch EventState
     * @internal
     */
    public _unmarkSimulatedPointerOutState(eventState: EventState): void {
        this._activeSimulatedPointerOutStates?.delete(eventState);
    }

    /**
     * Checks whether the given EventState belongs to an active pickless simulated pointer-out dispatch on this layer.
     * @param eventState the EventState received by an onPointerOutObservable observer
     * @returns true when eventState belongs to an active pickless simulated pointer-out dispatch on this layer
     * @internal
     */
    public _isSimulatedPointerOutEvent(eventState: EventState): boolean {
        return !!this._activeSimulatedPointerOutStates?.has(eventState);
    }

    /**
     * Internal observable raised once on a pickless simulated pointer-out (independent of public `onPointerOutObservable`
     * subscribers throwing or setting `skipNextObservers`) so built-in consumers like `GUI3DManager` always clean up hover.
     * @internal
     */
    public _onSimulatedPointerOutObservable = new Observable<number>();

    /** Gets or sets a predicate that will be used to indicate utility meshes present in the main scene */
    public mainSceneTrackerPredicate: (mesh: Nullable<AbstractMesh>) => boolean;

    private _afterRenderObserver: Nullable<Observer<Camera>>;
    private _sceneDisposeObserver: Nullable<Observer<Scene>>;
    private _originalPointerObserver: Nullable<Observer<PointerInfoPre>>;
    private _simulatedPointerOutObserver: Nullable<Observer<number>> = null;
    private _forwardedHoverPointers = new Map<number, number>();
    private _activeSimulatedPointerOutStates: Nullable<Set<EventState>> = null;
    private _fallbackPointerOutStates: Nullable<EventState[]> = null;
    private _fallbackPointerOutDepth = 0;
    private _disposing = false;
    /**
     * Instantiates a UtilityLayerRenderer
     * @param originalScene the original scene that will be rendered on top of
     * @param handleEvents boolean indicating if the utility layer should handle events
     * @param manualRender boolean indicating if the utility layer should render manually.
     */
    constructor(
        /** the original scene that will be rendered on top of */
        public originalScene: Scene,
        public readonly handleEvents: boolean = true,
        manualRender = false
    ) {
        // Create scene which will be rendered in the foreground and remove it from being referenced by engine to avoid interfering with existing app
        this.utilityLayerScene = new Scene(originalScene.getEngine(), { virtual: true, useFloatingOrigin: originalScene.floatingOriginMode });
        this.utilityLayerScene.useRightHandedSystem = originalScene.useRightHandedSystem;
        this.utilityLayerScene._allowPostProcessClearColor = false;

        // Deactivate post processes
        this.utilityLayerScene.postProcessesEnabled = false;

        // Detach controls on utility scene, events will be fired by logic below to handle picking priority
        this.utilityLayerScene.detachControl();

        if (handleEvents) {
            // A pointer that leaves everything without a pick (see InputManager._simulatePointerOut) is no longer over this
            // layer if this layer forwarded its hover: retire only utility-scene hover owned by this forwarding layer and
            // notify onPointerOutObservable with an absent userInfo (undefined) since there is no pointer event.
            this._simulatedPointerOutObserver = originalScene._inputManager._onSimulatedPointerOutObservable.add((pointerId, eventState) => {
                const maxHoverGeneration = typeof eventState?.userInfo === "number" ? eventState.userInfo : undefined;
                if (maxHoverGeneration !== undefined) {
                    const hoverGeneration = this._forwardedHoverPointers.get(pointerId);
                    if (hoverGeneration !== undefined && hoverGeneration >= maxHoverGeneration) {
                        return;
                    }
                }
                this._retireForwardedHover(pointerId, true);
            });
            this._originalPointerObserver = originalScene.onPrePointerObservable.add((prePointerInfo) => {
                if (!this.utilityLayerScene.activeCamera) {
                    return;
                }
                if (!this.pickingEnabled) {
                    return;
                }

                if (!this.processAllEvents) {
                    if (
                        prePointerInfo.type !== PointerEventTypes.POINTERMOVE &&
                        prePointerInfo.type !== PointerEventTypes.POINTERUP &&
                        prePointerInfo.type !== PointerEventTypes.POINTERDOWN &&
                        prePointerInfo.type !== PointerEventTypes.POINTERDOUBLETAP
                    ) {
                        return;
                    }
                }
                this.utilityLayerScene.pointerX = originalScene.pointerX;
                this.utilityLayerScene.pointerY = originalScene.pointerY;
                const pointerEvent = <IPointerEvent>prePointerInfo.event;
                if (prePointerInfo.type === PointerEventTypes.POINTERMOVE && this._handleSupersededMove(pointerEvent.pointerId)) {
                    return;
                }
                if (originalScene.isPointerCaptured(pointerEvent.pointerId)) {
                    delete this._pointerCaptures[pointerEvent.pointerId];
                    return;
                }

                const getNearPickDataForScene = (scene: Scene) => {
                    let scenePick: Nullable<PickingInfo>;

                    if (prePointerInfo.nearInteractionPickingInfo) {
                        if (prePointerInfo.nearInteractionPickingInfo.pickedMesh!.getScene() == scene) {
                            scenePick = prePointerInfo.nearInteractionPickingInfo;
                        } else {
                            scenePick = new PickingInfo();
                        }
                    } else if (scene !== this.utilityLayerScene && prePointerInfo.originalPickingInfo) {
                        scenePick = prePointerInfo.originalPickingInfo;
                    } else if (pointerEvent._pressCanceled && !prePointerInfo.ray) {
                        // A pointer up that picks nothing (a canceled press, or a release with no target) and has no ray of its
                        // own: nothing is picked for it at the scene's shared screen coordinates either.
                        scenePick = new PickingInfo();
                    } else {
                        let previousActiveCamera: Nullable<Camera> = null;
                        // If a camera is set for rendering with this layer
                        // it will also be used for the ray computation
                        // To preserve back compat and because scene.pick always use activeCamera
                        // it's substituted temporarily and a new scenePick is forced.
                        // otherwise, the ray with previously active camera is always used.
                        // It's set back to previous activeCamera after operation.
                        if (this._renderCamera) {
                            previousActiveCamera = scene._activeCamera;
                            scene._activeCamera = this._renderCamera;
                            prePointerInfo.ray = null;
                        }
                        scenePick = prePointerInfo.ray ? scene.pickWithRay(prePointerInfo.ray) : scene.pick(originalScene.pointerX, originalScene.pointerY);
                        if (previousActiveCamera) {
                            scene._activeCamera = previousActiveCamera;
                        }
                    }

                    return scenePick;
                };

                const utilityScenePick = getNearPickDataForScene(this.utilityLayerScene);

                if (!prePointerInfo.ray && utilityScenePick) {
                    prePointerInfo.ray = utilityScenePick.ray;
                }

                if (prePointerInfo.originalPickingInfo?.aimTransform && utilityScenePick) {
                    utilityScenePick.aimTransform = prePointerInfo.originalPickingInfo.aimTransform;
                    utilityScenePick.gripTransform = prePointerInfo.originalPickingInfo.gripTransform;
                }

                // always fire the prepointer observable; for moves, only enter the forwarded move context when a
                // utility-scene pre-pointer listener can observe (and claim) the move, without allocating a closure.
                let claimedByUtilityPrePointer = false;
                if (prePointerInfo.type === PointerEventTypes.POINTERMOVE) {
                    if (this.utilityLayerScene.onPrePointerObservable.hasObservers()) {
                        claimedByUtilityPrePointer = this.utilityLayerScene._inputManager._notifyForwardedPrePointerMove(pointerEvent.pointerId, this, prePointerInfo);
                        // Recheck outer-move supersession after utility-scene pre-pointer observers run: a lower
                        // overlay's pre-pointer listener can synchronously send a same-ID replacement move even after
                        // an upper overlay consumed this outer move, and resuming must not retire that new hover.
                        if (this._handleSupersededMove(pointerEvent.pointerId)) {
                            return;
                        }
                        if (claimedByUtilityPrePointer) {
                            this._forwardedHoverPointers.set(pointerEvent.pointerId, originalScene._inputManager._advanceHoverGeneration());
                            originalScene._inputManager._claimSimulatedHover(pointerEvent.pointerId);
                        }
                    }
                } else {
                    this.utilityLayerScene.onPrePointerObservable.notifyObservers(prePointerInfo);
                }

                // allow every non pointer down event to flow to the utility layer
                if (this.onlyCheckPointerDownEvents && prePointerInfo.type != PointerEventTypes.POINTERDOWN) {
                    if (prePointerInfo.type === PointerEventTypes.POINTERUP) {
                        this._overlayPresses.delete(pointerEvent.pointerId);
                        delete this._pointerCaptures[pointerEvent.pointerId];
                        if (
                            !utilityScenePick?.hit ||
                            pointerEvent._pressCanceled ||
                            pointerEvent.pointerType === "touch" ||
                            !originalScene._inputManager._hasHoverOwner(pointerEvent.pointerId)
                        ) {
                            this._forwardedHoverPointers.delete(pointerEvent.pointerId);
                            this.utilityLayerScene._inputManager._releaseForwardedHover(pointerEvent.pointerId, this);
                        }
                    }
                    if (!prePointerInfo.skipOnPointerObservable) {
                        if (prePointerInfo.type === PointerEventTypes.POINTERMOVE) {
                            if (utilityScenePick?.hit) {
                                this._forwardedHoverPointers.set(pointerEvent.pointerId, originalScene._inputManager._advanceHoverGeneration());
                                originalScene._inputManager._claimSimulatedHover(pointerEvent.pointerId);
                                this.utilityLayerScene._inputManager._claimForwardedHover(pointerEvent.pointerId, this);
                            } else if (!claimedByUtilityPrePointer) {
                                this._forwardedHoverPointers.delete(pointerEvent.pointerId);
                                this.utilityLayerScene._inputManager._releaseForwardedHover(pointerEvent.pointerId, this);
                            }
                        }
                        this.utilityLayerScene.onPointerObservable.notifyObservers(
                            new PointerInfo(prePointerInfo.type, prePointerInfo.event, utilityScenePick),
                            prePointerInfo.type
                        );
                    } else if (
                        prePointerInfo.type === PointerEventTypes.POINTERMOVE &&
                        !claimedByUtilityPrePointer &&
                        originalScene._inputManager._isActiveMoveAccepted(pointerEvent.pointerId)
                    ) {
                        this._retireForwardedHover(pointerEvent.pointerId, false);
                    }
                    return;
                }

                if (this.utilityLayerScene.autoClearDepthAndStencil || this.pickUtilitySceneFirst) {
                    // If this layer is an overlay, check if this layer was hit and if so, skip pointer events for the main scene
                    const forwarded = !!utilityScenePick && utilityScenePick.hit;
                    // A canceled pointer up (or one with no target) picks nothing: it ends the press of the layer that received
                    // that press's pointer down, there and only there, so that its control is released.
                    const endsLayerPress = !forwarded && !!pointerEvent._pressCanceled && this._overlayPresses.has(pointerEvent.pointerId);
                    // Whether this layer receives the event: an earlier pre-pointer observer may have consumed it.
                    const delivered = (forwarded || endsLayerPress) && !prePointerInfo.skipOnPointerObservable;
                    // The layer holds a press from a pointer down it receives until that pointer's next up or down, whoever
                    // receives that one. Settled before the layer's observers run, so that a press one of them starts is its own.
                    if (prePointerInfo.type === PointerEventTypes.POINTERDOWN && delivered) {
                        this._overlayPresses.add(pointerEvent.pointerId);
                    } else if (prePointerInfo.type === PointerEventTypes.POINTERDOWN || prePointerInfo.type === PointerEventTypes.POINTERUP) {
                        this._overlayPresses.delete(pointerEvent.pointerId);
                        if (
                            prePointerInfo.type === PointerEventTypes.POINTERUP &&
                            (!forwarded ||
                                pointerEvent._pressCanceled ||
                                pointerEvent.pointerType === "touch" ||
                                !originalScene._inputManager._hasHoverOwner(pointerEvent.pointerId))
                        ) {
                            this._forwardedHoverPointers.delete(pointerEvent.pointerId);
                            this.utilityLayerScene._inputManager._releaseForwardedHover(pointerEvent.pointerId, this);
                        }
                    } else if (prePointerInfo.type === PointerEventTypes.POINTERMOVE) {
                        if (delivered && forwarded) {
                            this._forwardedHoverPointers.set(pointerEvent.pointerId, originalScene._inputManager._advanceHoverGeneration());
                            originalScene._inputManager._claimSimulatedHover(pointerEvent.pointerId);
                            this.utilityLayerScene._inputManager._claimForwardedHover(pointerEvent.pointerId, this);
                        } else if (
                            !claimedByUtilityPrePointer &&
                            (!prePointerInfo.skipOnPointerObservable || originalScene._inputManager._isActiveMoveAccepted(pointerEvent.pointerId))
                        ) {
                            // A miss on a hit-only overlay (or a move consumed by another higher hover consumer) does not
                            // notify utilityLayerScene.onPointerObservable, so retire any forwarded hover (e.g. a mesh-bound
                            // 2D ADT) before dropping this layer's provenance.
                            this._retireForwardedHover(pointerEvent.pointerId, false);
                        }
                    }
                    if (forwarded || endsLayerPress) {
                        prePointerInfo.skipOnPointerObservable = true;
                        if (delivered) {
                            this.utilityLayerScene.onPointerObservable.notifyObservers(
                                new PointerInfo(prePointerInfo.type, prePointerInfo.event, utilityScenePick),
                                prePointerInfo.type
                            );
                        }
                    }
                } else {
                    const originalScenePick = getNearPickDataForScene(originalScene);
                    const pointerEvent = <IPointerEvent>prePointerInfo.event;
                    // The pointer of a canceled press leaves the layer with it (Pointer Events: pointercancel, then pointerout):
                    // its hover is retired before the pointer up is delivered, and the layer's consumer hears that it left after.
                    const leavesLayer = prePointerInfo.type === PointerEventTypes.POINTERUP && !!pointerEvent._pressCanceled && !!this._lastPointerEvents[pointerEvent.pointerId];
                    if (leavesLayer) {
                        delete this._lastPointerEvents[pointerEvent.pointerId];
                        this._forwardedHoverPointers.delete(pointerEvent.pointerId);
                        this.utilityLayerScene._inputManager._releaseForwardedHover(pointerEvent.pointerId, this);
                    }

                    // If the layer can be occluded by the original scene, only fire pointer events to the first layer that hit they ray
                    if (originalScenePick && utilityScenePick) {
                        // The pointer up of a canceled press still releases the layer's hold on the pointer if forwarding it
                        // throws (e.g. an observer of the utility scene): the pointer leaves, and the first error surfaces after.
                        let failure: Nullable<{ error: unknown }> = null;
                        try {
                            // No pick in utility scene
                            if (utilityScenePick.distance === 0 && originalScenePick.pickedMesh) {
                                if (this.mainSceneTrackerPredicate && this.mainSceneTrackerPredicate(originalScenePick.pickedMesh)) {
                                    // We touched an utility mesh present in the main scene
                                    this._notifyObservers(prePointerInfo, originalScenePick, pointerEvent, true);
                                    prePointerInfo.skipOnPointerObservable = true;
                                } else if (prePointerInfo.type === PointerEventTypes.POINTERDOWN) {
                                    this._pointerCaptures[pointerEvent.pointerId] = true;
                                    this._notifyObservers(prePointerInfo, originalScenePick, pointerEvent, false);
                                } else if (prePointerInfo.type === PointerEventTypes.POINTERMOVE || prePointerInfo.type === PointerEventTypes.POINTERUP) {
                                    if (this._lastPointerEvents[pointerEvent.pointerId]) {
                                        // We need to send a last pointerup to the utilityLayerScene to make sure animations can complete
                                        delete this._lastPointerEvents[pointerEvent.pointerId];
                                        this.onPointerOutObservable.notifyObservers(pointerEvent.pointerId, -1, undefined, undefined, prePointerInfo);
                                    }
                                    this._notifyObservers(prePointerInfo, originalScenePick, pointerEvent, claimedByUtilityPrePointer);
                                }
                            } else if (
                                !this._pointerCaptures[pointerEvent.pointerId] &&
                                (utilityScenePick.distance < originalScenePick.distance || originalScenePick.distance === 0)
                            ) {
                                // We pick something in utility scene or the pick in utility is closer than the one in main scene
                                this._notifyObservers(prePointerInfo, utilityScenePick, pointerEvent, utilityScenePick.hit || claimedByUtilityPrePointer);
                                // If a previous utility layer set this, do not unset this
                                if (!prePointerInfo.skipOnPointerObservable) {
                                    prePointerInfo.skipOnPointerObservable = utilityScenePick.distance > 0;
                                }
                            } else if (!this._pointerCaptures[pointerEvent.pointerId] && utilityScenePick.distance >= originalScenePick.distance) {
                                // We have a pick in both scenes but main is closer than utility

                                // We touched an utility mesh present in the main scene
                                if (this.mainSceneTrackerPredicate && this.mainSceneTrackerPredicate(originalScenePick.pickedMesh)) {
                                    this._notifyObservers(prePointerInfo, originalScenePick, pointerEvent, true);
                                    prePointerInfo.skipOnPointerObservable = true;
                                } else {
                                    if (prePointerInfo.type === PointerEventTypes.POINTERMOVE || prePointerInfo.type === PointerEventTypes.POINTERUP) {
                                        if (this._lastPointerEvents[pointerEvent.pointerId]) {
                                            // We need to send a last pointerup to the utilityLayerScene to make sure animations can complete
                                            delete this._lastPointerEvents[pointerEvent.pointerId];
                                            this.onPointerOutObservable.notifyObservers(pointerEvent.pointerId, -1, undefined, undefined, prePointerInfo);
                                        }
                                    }
                                    this._notifyObservers(prePointerInfo, utilityScenePick, pointerEvent, utilityScenePick.hit || claimedByUtilityPrePointer);
                                }
                            }
                        } catch (error) {
                            failure = { error };
                        }
                        if (prePointerInfo.type === PointerEventTypes.POINTERUP) {
                            delete this._pointerCaptures[pointerEvent.pointerId];
                            if (pointerEvent._pressCanceled || pointerEvent.pointerType === "touch" || !originalScene._inputManager._hasHoverOwner(pointerEvent.pointerId)) {
                                this._forwardedHoverPointers.delete(pointerEvent.pointerId);
                                this.utilityLayerScene._inputManager._releaseForwardedHover(pointerEvent.pointerId, this);
                            }
                            // Unless an observer of the pointer up moved the pointer onto the layer again: that hover is a new one.
                            // A pointer that is still there enters again with its next move.
                            if (leavesLayer && !this._lastPointerEvents[pointerEvent.pointerId]) {
                                try {
                                    this.onPointerOutObservable.notifyObservers(pointerEvent.pointerId, -1, undefined, undefined, prePointerInfo);
                                } catch (error) {
                                    failure ||= { error };
                                }
                            }
                        }
                        if (failure) {
                            throw failure.error;
                        }
                    }
                }
            });

            // As a newly added utility layer will be rendered over the screen last, it's pointer events should be processed first
            if (this._originalPointerObserver) {
                originalScene.onPrePointerObservable.makeObserverTopPriority(this._originalPointerObserver);
            }
        }

        // Render directly on top of existing scene without clearing
        this.utilityLayerScene.autoClear = false;

        if (!manualRender) {
            this._afterRenderObserver = this.originalScene.onAfterRenderCameraObservable.add((camera) => {
                // Only render when the render camera finishes rendering
                if (this.shouldRender && camera == this.getRenderCamera()) {
                    this.render();
                }
            });
        }

        this._sceneDisposeObserver = this.originalScene.onDisposeObservable.add(() => {
            this.dispose();
        });

        this._updateCamera();
    }

    private _retireForwardedHover(pointerId: number, notifyPublicOut: boolean): void {
        const wasOverUtilityLayer = !!this._lastPointerEvents[pointerId] || this._forwardedHoverPointers.has(pointerId);
        if (!wasOverUtilityLayer) {
            this.utilityLayerScene._inputManager._releaseForwardedHover(pointerId, this);
            return;
        }
        const ownsUtilityHover = this.utilityLayerScene._inputManager._isHoverOwnedBy(pointerId, this);
        delete this._lastPointerEvents[pointerId];
        this._forwardedHoverPointers.delete(pointerId);
        if (!ownsUtilityHover) {
            return;
        }
        // Release this layer's old forwarded hover ownership and capture a generation boundary before any out
        // callback runs so each captured hover (GUI3D, mesh-bound 2D ADTs, etc.) retires independently of
        // layer-wide reentry while any replacement hover established at/after `outGeneration` is preserved.
        this.utilityLayerScene._inputManager._releaseForwardedHover(pointerId, this);
        const outGeneration = this.utilityLayerScene._inputManager._advanceHoverGeneration();
        // Keep utilityLayerScene pointer-out superseding active across BOTH built-in utility-layer consumers
        // (e.g. GUI3DManager) and utility-scene consumers (e.g. mesh-bound 2D ADTs) so direct reentry via
        // utilityLayerScene.simulatePointerMove suppresses public onPointerOutObservable as well.
        const notifyUtilityLayerOut = this._onSimulatedPointerOutObservable.hasObservers()
            ? () => {
                  const state = new EventState(-1);
                  state.userInfo = outGeneration;
                  let failure: Nullable<{ error: unknown }> = null;
                  for (const observer of this._onSimulatedPointerOutObservable.observers.slice()) {
                      if (observer._willBeUnregistered) {
                          continue;
                      }
                      if (observer.unregisterOnNextCall) {
                          this._onSimulatedPointerOutObservable.remove(observer);
                      }
                      try {
                          if (observer.scope) {
                              observer.callback.apply(observer.scope, [pointerId, state]);
                          } else {
                              observer.callback(pointerId, state);
                          }
                      } catch (error) {
                          failure ||= { error };
                      }
                  }
                  if (failure) {
                      throw failure.error;
                  }
              }
            : undefined;
        const notifyPublicLayerOut = notifyPublicOut
            ? () => {
                  if (!this._lastPointerEvents[pointerId] && !this._forwardedHoverPointers.has(pointerId)) {
                      this._notifyPublicSimulatedPointerOut(pointerId);
                  }
              }
            : undefined;
        this.utilityLayerScene._inputManager._retireSimulatedPointerOutObservers(pointerId, outGeneration, notifyUtilityLayerOut, notifyPublicLayerOut);
    }

    private _notifyPublicSimulatedPointerOut(pointerId: number): void {
        const observable = this.onPointerOutObservable;
        if (observable instanceof PointerOutObservable) {
            observable._notifySimulatedPointerOut(pointerId, this);
            return;
        }
        const depth = this._fallbackPointerOutDepth++;
        if (!this._fallbackPointerOutStates) {
            this._fallbackPointerOutStates = [];
        }
        let state = this._fallbackPointerOutStates[depth];
        if (!state) {
            state = new EventState(0);
            this._fallbackPointerOutStates[depth] = state;
        }
        state.initialize(-1, false, this);
        state.userInfo = undefined;
        this._markSimulatedPointerOutState(state);
        try {
            // Supply the depth-pooled marked EventState to the replacement observable's outer notifyObservers call
            // while restoring its original _eventState descriptor immediately on first read (before any observer runs)
            // so notifyIfTriggered and subclass notifyObservers overrides are preserved and nested sync/Promise
            // notifications still receive the replacement observable's separate unmarked _eventState.
            const previousDescriptor = Object.getOwnPropertyDescriptor(observable, "_eventState");
            if (previousDescriptor?.configurable || (!previousDescriptor && Object.isExtensible(observable))) {
                let restored = false;
                const restoreDescriptor = () => {
                    if (!restored) {
                        restored = true;
                        if (previousDescriptor) {
                            Object.defineProperty(observable, "_eventState", previousDescriptor);
                        } else {
                            delete (observable as { _eventState?: EventState })._eventState;
                        }
                    }
                };
                Object.defineProperty(observable, "_eventState", {
                    configurable: true,
                    enumerable: previousDescriptor ? previousDescriptor.enumerable : true,
                    get: () => {
                        restoreDescriptor();
                        return state;
                    },
                    set: (value: EventState) => {
                        restoreDescriptor();
                        observable._eventState = value;
                    },
                });
                try {
                    observable.notifyObservers(pointerId, -1, this);
                } finally {
                    restoreDescriptor();
                }
            } else if (previousDescriptor?.writable) {
                const previousState = observable._eventState;
                observable._eventState = state;
                try {
                    observable.notifyObservers(pointerId, -1, this);
                } finally {
                    observable._eventState = previousState;
                }
            } else {
                observable.notifyObservers(pointerId, -1, this);
            }
        } finally {
            this._unmarkSimulatedPointerOutState(state);
            state.initialize(0);
            state.lastReturnValue = undefined;
            state.userInfo = undefined;
            this._fallbackPointerOutDepth--;
        }
    }

    private _notifyObservers(prePointerInfo: PointerInfoPre, pickInfo: PickingInfo, pointerEvent: IPointerEvent, isUtilityHoverHit = false) {
        if (!prePointerInfo.skipOnPointerObservable) {
            // The pointer up of a canceled press does not mark the pointer as over the layer: the pointer leaves with its press
            if (prePointerInfo.type !== PointerEventTypes.POINTERUP || !pointerEvent._pressCanceled) {
                this._lastPointerEvents[pointerEvent.pointerId] = true;
                if (prePointerInfo.type === PointerEventTypes.POINTERMOVE) {
                    if (isUtilityHoverHit) {
                        this._forwardedHoverPointers.set(pointerEvent.pointerId, this.originalScene._inputManager._advanceHoverGeneration());
                        this.originalScene._inputManager._claimSimulatedHover(pointerEvent.pointerId);
                        this.utilityLayerScene._inputManager._claimForwardedHover(pointerEvent.pointerId, this);
                    } else {
                        this._forwardedHoverPointers.delete(pointerEvent.pointerId);
                        this.utilityLayerScene._inputManager._releaseForwardedHover(pointerEvent.pointerId, this);
                    }
                }
            }
            this.utilityLayerScene.onPointerObservable.notifyObservers(new PointerInfo(prePointerInfo.type, prePointerInfo.event, pickInfo), prePointerInfo.type);
        }
    }

    /**
     * Renders the utility layers scene on top of the original scene
     */
    public render() {
        this._updateCamera();
        if (this.utilityLayerScene.activeCamera) {
            // Set the camera's scene to utility layers scene
            const oldScene = this.utilityLayerScene.activeCamera.getScene();
            const camera = this.utilityLayerScene.activeCamera;
            camera._scene = this.utilityLayerScene;
            if (camera.leftCamera) {
                camera.leftCamera._scene = this.utilityLayerScene;
            }
            if (camera.rightCamera) {
                camera.rightCamera._scene = this.utilityLayerScene;
            }

            this.utilityLayerScene.render(false);

            // Reset camera's scene back to original
            camera._scene = oldScene;
            if (camera.leftCamera) {
                camera.leftCamera._scene = oldScene;
            }
            if (camera.rightCamera) {
                camera.rightCamera._scene = oldScene;
            }
        }
    }

    /**
     * Disposes of the renderer
     * If it is a default utility layer, it stops being one: the next use of the default layer creates a new one.
     */
    public dispose() {
        if (this._disposing) {
            // Called again from its own teardown (by an observer of the utility scene's disposal, for example)
            return;
        }
        this._disposing = true;
        try {
            this.onPointerOutObservable.clear();
            this._onSimulatedPointerOutObservable.clear();

            if (this._afterRenderObserver) {
                this.originalScene.onAfterRenderCameraObservable.remove(this._afterRenderObserver);
            }
            if (this._sceneDisposeObserver) {
                this.originalScene.onDisposeObservable.remove(this._sceneDisposeObserver);
            }
            if (this._originalPointerObserver) {
                this.originalScene.onPrePointerObservable.remove(this._originalPointerObserver);
            }
            if (this._simulatedPointerOutObserver) {
                this.originalScene._inputManager._onSimulatedPointerOutObservable.remove(this._simulatedPointerOutObserver);
                this._simulatedPointerOutObserver = null;
            }
            this._forwardedHoverPointers.clear();
            this.utilityLayerScene.dispose();
        } finally {
            this._disposing = false;
            // Cleared last: while it is torn down, the layer is still the shared one for code that compares against it
            // (GizmoManager.dispose() disposes the layers it holds that are not the default ones).
            // Only while it is still the default: another scene may have replaced it since
            if (UtilityLayerRenderer._DefaultUtilityLayer === this) {
                UtilityLayerRenderer._DefaultUtilityLayer = null;
            }
            if (UtilityLayerRenderer._DefaultKeepDepthUtilityLayer === this) {
                UtilityLayerRenderer._DefaultKeepDepthUtilityLayer = null;
            }
        }
    }

    private _handleSupersededMove(pointerId: number): boolean {
        const supersededStartGeneration = this.originalScene._inputManager._getSupersededActiveMoveStartGeneration(pointerId);
        if (supersededStartGeneration === -1) {
            return false;
        }
        const hoverGeneration = this._forwardedHoverPointers.get(pointerId);
        if (hoverGeneration !== undefined && hoverGeneration < supersededStartGeneration) {
            const notifyPublicOut = !this.onlyCheckPointerDownEvents && !this.utilityLayerScene.autoClearDepthAndStencil && !this.pickUtilitySceneFirst;
            this._retireForwardedHover(pointerId, notifyPublicOut);
        }
        return true;
    }

    private _updateCamera() {
        this.utilityLayerScene.cameraToUseForPointers = this.getRenderCamera();
        this.utilityLayerScene.activeCamera = this.getRenderCamera();
    }
}
