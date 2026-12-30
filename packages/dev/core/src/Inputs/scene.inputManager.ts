import { EventState, Observable, type Observer } from "../Misc/observable";
import { PointerInfoPre, PointerInfo, PointerEventTypes } from "../Events/pointerEvents";
import { type Nullable } from "../types";
import { AbstractActionManager } from "../Actions/abstractActionManager";
import { PickingInfo } from "../Collisions/pickingInfo";
import { Vector2, Matrix } from "../Maths/math.vector.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh";
import { Constants } from "../Engines/constants";
import { ActionEvent } from "../Actions/actionEvent";
import { KeyboardEventTypes, KeyboardInfoPre, KeyboardInfo } from "../Events/keyboardEvents";
import { DeviceType, PointerInput } from "../DeviceInput/InputDevices/deviceEnums";
import { type IKeyboardEvent, type IMouseEvent, type IPointerEvent } from "../Events/deviceInputEvents";
import { DeviceSourceManager } from "../DeviceInput/InputDevices/deviceSourceManager";
import { EngineStore } from "../Engines/engineStore";

import { type Scene } from "../scene";
import { _ImportHelper } from "core/import.helper";

/** @internal */
// eslint-disable-next-line @typescript-eslint/naming-convention
class _ClickInfo {
    private _singleClick = false;
    private _doubleClick = false;
    private _hasSwiped = false;
    private _ignore = false;

    public get singleClick(): boolean {
        return this._singleClick;
    }
    public get doubleClick(): boolean {
        return this._doubleClick;
    }
    public get hasSwiped(): boolean {
        return this._hasSwiped;
    }
    public get ignore(): boolean {
        return this._ignore;
    }

    public set singleClick(b: boolean) {
        this._singleClick = b;
    }
    public set doubleClick(b: boolean) {
        this._doubleClick = b;
    }
    public set hasSwiped(b: boolean) {
        this._hasSwiped = b;
    }
    public set ignore(b: boolean) {
        this._ignore = b;
    }
}

/** @internal */
interface _IClickEvent {
    clickInfo: _ClickInfo;
    evt: IPointerEvent;
    timeoutId: number;
}

/**
 * Class used to manage all inputs for the scene.
 */
export class InputManager {
    /** The distance in pixel that you have to move to prevent some events */
    public static DragMovementThreshold = 10; // in pixels
    /** Time in milliseconds to wait to raise long press events if button is still pressed */
    public static LongPressDelay = 500; // in milliseconds
    /** Time in milliseconds with two consecutive clicks will be considered as a double click */
    public static DoubleClickDelay = 300; // in milliseconds
    /**
     * This flag will modify the behavior so that, when true, a click will happen if and only if
     * another click DOES NOT happen within the DoubleClickDelay time frame.  If another click does
     * happen within that time frame, the first click will not fire an event and and a double click will occur.
     */
    public static ExclusiveDoubleClickMode = false;

    /** This is a defensive check to not allow control attachment prior to an already active one. If already attached, previous control is unattached before attaching the new one. */
    private _alreadyAttached = false;
    private _alreadyAttachedTo: Nullable<HTMLElement>;

    // Pointers
    private _onPointerMove: (evt: IMouseEvent) => void;
    private _onPointerDown: (evt: IPointerEvent) => void;
    private _onPointerUp: (evt: IPointerEvent) => void;

    private _initClickEvent: (
        obs1: Observable<PointerInfoPre>,
        obs2: Observable<PointerInfo>,
        evt: IPointerEvent,
        deferPick: boolean,
        cb: (clickInfo: _ClickInfo, pickResult: Nullable<PickingInfo>) => void
    ) => void;
    private _initActionManager: (act: Nullable<AbstractActionManager>, clickInfo: _ClickInfo) => Nullable<AbstractActionManager>;
    private _delayedSimpleClick: (btn: number, clickInfo: _ClickInfo, cb: (clickInfo: _ClickInfo, pickResult: Nullable<PickingInfo>) => void) => void;
    private _meshPickProceed = false;

    private _previousButtonPressed: number;
    private _currentPickResult: Nullable<PickingInfo> = null;
    private _previousPickResult: Nullable<PickingInfo> = null;

    private _activePointerIds: Array<number> = new Array<number>();
    /** Tracks the count of used slots in _activePointerIds for perf */
    private _activePointerIdsCount: number = 0;

    private _doubleClickOccured = false;
    private _isSwiping: boolean = false;
    private _swipeButtonPressed: number = -1;
    private _skipPointerTap: boolean = false;
    private _isMultiTouchGesture: boolean = false;

    private _pointerOverMesh: Nullable<AbstractMesh>;

    private _pickedDownMesh: Nullable<AbstractMesh>;
    private _pickedUpMesh: Nullable<AbstractMesh>;
    // What each simulated press began on, by pointer id, from its simulated pointer down until the simulated pointer up or
    // cancel that ends it: the mesh (null when it began on none) and, for a press that began on a sprite, the sprite's pick.
    // A canceled press notifies what its own pointer pressed, whatever the other pointers pressed before or since.
    private _simulatedPressedMeshes = new Map<number, Nullable<AbstractMesh>>();
    private _simulatedPressedSpritePicks = new Map<number, PickingInfo>();
    // Every simulated press, by pointer id, from its simulated pointer down (whether or not a pre-pointer observer consumes
    // it) until the simulated pointer up or cancel that ends it: its pointer type and its owner, the object that dispatched
    // it, if any (see _simulatePointerDown). The record's identity tells the press apart from a later press of the same pointer.
    private _simulatedPresses = new Map<number, { pointerType: string; owner: Nullable<object> }>();
    // Live owned simulated hover owner and optional session for each pointer id so retiring an XR controller or ending
    // a session only ends hover it still owns. Bounded strictly to live owned hover: unowned moves never create entries
    // and XR owner records are cached per owner object in a WeakMap to avoid per-frame allocations.
    private _simulatedHovers = new Map<number, { owner: Nullable<object>; session: Nullable<object> }>();
    private _hoverOwnerRecords = new WeakMap<object, { owner: Nullable<object>; session: Nullable<object> }>();
    // Reusable depth-indexed LIFO stack of in-flight _simulatePointerOut calls so a synchronous same-ID replacement move
    // inside an OnPointerOutTrigger listener prevents retiring the newly established hover without per-event allocations.
    private _activePointerOuts: Array<{ pointerId: number; superseded: boolean }> = [];
    private _activePointerOutDepth = 0;
    // Reusable depth-indexed LIFO stack of in-flight pointer moves so hover ownership and delivery follow the same
    // pre-pointer acceptance rule across nested same-ID moves without per-move allocations.
    private _activeMoves: Array<{
        pointerId: number;
        owner: Nullable<{ owner: Nullable<object>; session: Nullable<object> }>;
        accepted: boolean;
        superseded: boolean;
        aborted: boolean;
        sceneMeshUpdated: boolean;
        startGeneration: number;
    }> = [];
    private _activeMoveDepth = 0;
    private _activeMovePointerId: Nullable<number> = null;
    private _activeMoveOwner: Nullable<{ owner: Nullable<object>; session: Nullable<object> }> = null;
    private _hoverGeneration = 0;
    private _spriteHoverGeneration = 0;
    private _spriteHoverPointerId: Nullable<number> = null;
    private _spriteHoverMoveOwner: Nullable<{ owner: Nullable<object>; session: Nullable<object> }> = null;

    /**
     * Records a change or accepted renewal of the scene's hovered sprite and captures the active pointer move that established it, if any.
     * @param sprite defines the newly hovered sprite, or null when cleared
     * @internal
     */
    public _onPointerOverSpriteChanged(sprite: Nullable<unknown>): void {
        this._spriteHoverGeneration++;
        if (sprite) {
            this._spriteHoverPointerId = this._activeMovePointerId;
            this._spriteHoverMoveOwner = this._activeMoveOwner;
        } else {
            this._spriteHoverPointerId = null;
            this._spriteHoverMoveOwner = null;
        }
    }
    /**
     * Notified with a pointer id when a simulated pointer leaves whatever it hovers without moving onto anything (see
     * _simulatePointerOut): every hover owner other than the scene (a utility layer, a GUI) forgets that pointer's hover.
     * @internal
     */
    public readonly _onSimulatedPointerOutObservable = new Observable<number>();
    // The meshes the cancels being dispatched began on, outermost first, while their pre-pointer observers run: a mesh
    // removed from the scene meanwhile is dropped here as well (see _invalidateMesh), so its cancel does not notify it.
    private _cancelingPressedMeshes: Array<Nullable<AbstractMesh>> = [];

    private _pointerX: number = 0;
    private _pointerY: number = 0;
    private _unTranslatedPointerX: number;
    private _unTranslatedPointerY: number;
    private _startingPointerPosition = new Vector2(0, 0);
    private _previousStartingPointerPosition = new Vector2(0, 0);
    private _startingPointerTime = 0;
    private _previousStartingPointerTime = 0;
    private _pointerCaptures: { [pointerId: number]: boolean } = {};
    private _meshUnderPointerId: { [pointerId: number]: Nullable<AbstractMesh> } = {};
    private readonly _exitingPointerOverMesh: { [pointerId: number]: AbstractMesh } = {};
    private _movePointerInfo: Nullable<PointerInfo> = null;
    private _latestPointerMoveEvents = new Map<number, { event: IPointerEvent; pointerX: number; pointerY: number; unTranslatedPointerX: number; unTranslatedPointerY: number }>();
    private _cameraObserverCount = 0;
    private _delayedClicks: Array<Nullable<_IClickEvent>> = [null, null, null, null, null];

    // Keyboard
    private _onKeyDown: (evt: IKeyboardEvent) => void;
    private _onKeyUp: (evt: IKeyboardEvent) => void;

    private _scene: Scene;
    private _deviceSourceManager: Nullable<DeviceSourceManager> = null;

    // origin MouseEvent
    _originMouseEvent: IMouseEvent;
    /**
     * Creates a new InputManager
     * @param scene - defines the hosting scene
     */
    constructor(scene?: Scene) {
        this._scene = scene || <Scene>EngineStore.LastCreatedScene;
        if (!this._scene) {
            return;
        }
    }

    /**
     * Gets the mesh that is currently under the pointer
     * @returns Mesh that the pointer is pointer is hovering over
     */
    public get meshUnderPointer(): Nullable<AbstractMesh> {
        if (this._movePointerInfo) {
            // Because _pointerOverMesh is populated as part of _pickMove, we need to force a pick to update it.
            // Calling _pickMove calls _setCursorAndPointerOverMesh which calls setPointerOverMesh
            this._movePointerInfo._generatePickInfo();
            // Once we have what we need, we can clear _movePointerInfo because we don't need it anymore
            this._movePointerInfo = null;
        }
        return this._pointerOverMesh;
    }

    /**
     * When using more than one pointer (for example in XR) you can get the mesh under the specific pointer
     * @param pointerId - the pointer id to use
     * @returns The mesh under this pointer id or null if not found
     */
    public getMeshUnderPointerByPointerId(pointerId: number): Nullable<AbstractMesh> {
        return this._meshUnderPointerId[pointerId] || null;
    }

    /**
     * Gets the pointer coordinates in 2D without any translation (ie. straight out of the pointer event)
     * @returns Vector with X/Y values directly from pointer event
     */
    public get unTranslatedPointer(): Vector2 {
        return new Vector2(this._unTranslatedPointerX, this._unTranslatedPointerY);
    }

    /**
     * Gets or sets the current on-screen X position of the pointer
     * @returns Translated X with respect to screen
     */
    public get pointerX(): number {
        return this._pointerX;
    }

    public set pointerX(value: number) {
        this._pointerX = value;
    }

    /**
     * Gets or sets the current on-screen Y position of the pointer
     * @returns Translated Y with respect to screen
     */
    public get pointerY(): number {
        return this._pointerY;
    }

    public set pointerY(value: number) {
        this._pointerY = value;
    }

    private _updatePointerPosition(evt: IPointerEvent): void {
        const canvasRect = this._scene.getEngine().getInputElementClientRect();

        if (!canvasRect) {
            return;
        }

        this._pointerX = evt.clientX - canvasRect.left;
        this._pointerY = evt.clientY - canvasRect.top;

        this._unTranslatedPointerX = this._pointerX;
        this._unTranslatedPointerY = this._pointerY;
    }

    private _processPointerMove(
        pickResult: Nullable<PickingInfo>,
        evt: IPointerEvent,
        moveOwner: Nullable<{ owner: Nullable<object>; session: Nullable<object> }> = null,
        activeMoveSlot: Nullable<{ superseded: boolean; aborted: boolean }> = null
    ) {
        const scene = this._scene;
        const engine = scene.getEngine();
        const canvas = engine.getInputElement();
        const hadInitialHit = !!(pickResult?.hit || pickResult?.pickedSprite);

        if (canvas) {
            canvas.tabIndex = engine.canvasTabIndex;

            // Restore pointer (an OffscreenCanvas has no style)
            if (!scene.doNotHandleCursors && canvas.style) {
                canvas.style.cursor = scene.defaultCursor;
            }
        }

        const spriteBeforeMeshEnter = pickResult?.pickedMesh && scene._retirePointerOverSprite ? scene.getPointerOverSprite() : null;
        const spriteHoverGenerationBeforeMeshEnter = this._spriteHoverGeneration;
        const spriteHoverPointerIdBeforeMeshEnter = this._spriteHoverPointerId;
        const spriteHoverMoveOwnerBeforeMeshEnter = this._spriteHoverMoveOwner;

        this._setCursorAndPointerOverMesh(pickResult, evt, scene);
        if (activeMoveSlot?.aborted) {
            // Mesh entry would have retired any prior sprite hover in _pointerMoveStage; preserve that cleanup only when
            // this aborting pointer and owner established the sprite hover and it was not replaced or renewed during mesh
            // enter, clearing the hover before notifying its out action so nested moves cannot re-fire out or be clobbered.
            if (
                spriteBeforeMeshEnter &&
                spriteHoverPointerIdBeforeMeshEnter !== null &&
                spriteHoverPointerIdBeforeMeshEnter === evt.pointerId &&
                spriteHoverMoveOwnerBeforeMeshEnter === moveOwner &&
                this._spriteHoverGeneration === spriteHoverGenerationBeforeMeshEnter &&
                scene.getPointerOverSprite?.() === spriteBeforeMeshEnter
            ) {
                scene._retirePointerOverSprite?.(spriteBeforeMeshEnter);
            }
            return;
        }

        for (let stepIndex = 0; stepIndex < scene._pointerMoveStage.length; stepIndex++) {
            const step = scene._pointerMoveStage[stepIndex];
            // If _pointerMoveState is defined, we have an active spriteManager and can't use Lazy Picking
            // Therefore, we need to force a pick to update the pickResult
            pickResult = pickResult || this._pickMove(evt);
            const isMeshPicked = pickResult?.pickedMesh ? true : false;
            const previousActiveMovePointerId = this._activeMovePointerId;
            const previousActiveMoveOwner = this._activeMoveOwner;
            this._activeMovePointerId = evt.pointerId ?? null;
            this._activeMoveOwner = moveOwner;
            try {
                pickResult = step.action(this._unTranslatedPointerX, this._unTranslatedPointerY, pickResult, isMeshPicked, canvas);
            } finally {
                this._activeMovePointerId = previousActiveMovePointerId;
                this._activeMoveOwner = previousActiveMoveOwner;
            }
            if (activeMoveSlot?.aborted) {
                return;
            }
        }

        if (!hadInitialHit && (!activeMoveSlot || (!activeMoveSlot.superseded && !activeMoveSlot.aborted)) && (pickResult?.hit || pickResult?.pickedSprite)) {
            this._markPointerOutSuperseded(evt.pointerId);
            if (moveOwner !== null) {
                this._simulatedHovers.set(evt.pointerId, moveOwner);
            }
        }

        const type = evt.inputIndex >= PointerInput.MouseWheelX && evt.inputIndex <= PointerInput.MouseWheelZ ? PointerEventTypes.POINTERWHEEL : PointerEventTypes.POINTERMOVE;

        if (scene.onPointerMove) {
            // Because of lazy picking, we need to force a pick to update the pickResult
            pickResult = pickResult || this._pickMove(evt);
            scene.onPointerMove(evt, pickResult, type);
        }

        let pointerInfo: PointerInfo;
        if (pickResult) {
            pointerInfo = new PointerInfo(type, evt, pickResult);
            this._setRayOnPointerInfo(pickResult, evt);
        } else {
            pointerInfo = new PointerInfo(type, evt, null, this);
            this._movePointerInfo = pointerInfo;
        }

        if (scene.onPointerObservable.hasObservers()) {
            scene.onPointerObservable.notifyObservers(pointerInfo, type);
        }
    }

    // Pointers handling
    /** @internal */
    public _setRayOnPointerInfo(pickInfo: Nullable<PickingInfo>, event: IMouseEvent) {
        const scene = this._scene;
        if (pickInfo && _ImportHelper._IsPickingAvailable) {
            if (!pickInfo.ray) {
                pickInfo.ray = scene.createPickingRay(event.offsetX, event.offsetY, Matrix.Identity(), scene.activeCamera);
            }
        }
    }

    /** @internal */
    public _addCameraPointerObserver(observer: (p: PointerInfo, s: EventState) => void, mask?: number): Nullable<Observer<PointerInfo>> {
        this._cameraObserverCount++;
        return this._scene.onPointerObservable.add(observer, mask);
    }

    /** @internal */
    public _removeCameraPointerObserver(observer: Observer<PointerInfo>): boolean {
        this._cameraObserverCount--;
        return this._scene.onPointerObservable.remove(observer);
    }

    private _checkForPicking(): boolean {
        return !!(this._scene.onPointerObservable.observers.length > this._cameraObserverCount || this._scene.onPointerPick);
    }

    private _checkPrePointerObservable(pickResult: Nullable<PickingInfo>, evt: IPointerEvent, type: number) {
        const scene = this._scene;
        const pi = new PointerInfoPre(type, evt, this._unTranslatedPointerX, this._unTranslatedPointerY);
        if (pickResult) {
            pi.originalPickingInfo = pickResult;
            pi.ray = pickResult.ray;
            if (evt.pointerType === "xr-near" && pickResult.originMesh) {
                pi.nearInteractionPickingInfo = pickResult;
            }
        }

        scene.onPrePointerObservable.notifyObservers(pi, type);
        if (pi.skipOnPointerObservable) {
            return true;
        } else {
            return false;
        }
    }

    /** @internal */
    public _pickMove(evt: IPointerEvent): PickingInfo {
        const scene = this._scene;
        const pickResult = scene.pick(
            this._unTranslatedPointerX,
            this._unTranslatedPointerY,
            scene.pointerMovePredicate,
            scene.pointerMoveFastCheck,
            scene.cameraToUseForPointers,
            scene.pointerMoveTrianglePredicate
        );

        this._setCursorAndPointerOverMesh(pickResult, evt, scene);

        return pickResult;
    }

    /** @internal */
    public _updateMeshUnderPointer(): void {
        const scene = this._scene;
        if (
            !scene.constantlyUpdateMeshUnderPointer ||
            this._latestPointerMoveEvents.size === 0 ||
            scene.skipPointerMovePicking ||
            (!scene.cameraToUseForPointers && !scene.activeCamera)
        ) {
            return;
        }
        this._ensurePointerMovePredicate();
        const pointerX = this._pointerX;
        const pointerY = this._pointerY;
        const unTranslatedPointerX = this._unTranslatedPointerX;
        const unTranslatedPointerY = this._unTranslatedPointerY;
        for (const pointer of this._latestPointerMoveEvents.values()) {
            this._pointerX = pointer.pointerX;
            this._pointerY = pointer.pointerY;
            this._unTranslatedPointerX = pointer.unTranslatedPointerX;
            this._unTranslatedPointerY = pointer.unTranslatedPointerY;
            this._pickMove(pointer.event);
        }
        this._pointerX = pointerX;
        this._pointerY = pointerY;
        this._unTranslatedPointerX = unTranslatedPointerX;
        this._unTranslatedPointerY = unTranslatedPointerY;
    }

    private _ensurePointerMovePredicate(): void {
        const scene = this._scene;
        if (!scene.pointerMovePredicate) {
            scene.pointerMovePredicate = (mesh: AbstractMesh): boolean =>
                (mesh._isPointerMovePickable ?? mesh.isPickable) &&
                mesh.isVisible &&
                mesh.isReady() &&
                mesh.isEnabled() &&
                (mesh.enablePointerMoveEvents || scene.constantlyUpdateMeshUnderPointer || mesh._getActionManagerForTrigger() !== null) &&
                (!scene.cameraToUseForPointers || (scene.cameraToUseForPointers.layerMask & mesh.layerMask) !== 0);
        }
    }

    private _setCursorAndPointerOverMesh(pickResult: Nullable<PickingInfo>, evt: IPointerEvent, scene: Scene) {
        const engine = scene.getEngine();
        const canvas = engine.getInputElement();

        if (pickResult?.pickedMesh) {
            this.setPointerOverMesh(pickResult.pickedMesh, evt.pointerId, pickResult, evt);

            if (!scene.doNotHandleCursors && canvas?.style && this._pointerOverMesh) {
                const actionManager = this._pointerOverMesh._getActionManagerForTrigger();
                if (actionManager && actionManager.hasPointerTriggers) {
                    canvas.style.cursor = actionManager.hoverCursor || scene.hoverCursor;
                }
            }
        } else {
            this.setPointerOverMesh(null, evt.pointerId, pickResult, evt);
        }
    }

    /**
     * Use this method to simulate a pointer move on a mesh
     * The pickResult parameter can be obtained from a scene.pick or scene.pickWithRay
     * @param pickResult - pickingInfo of the object wished to simulate pointer event on
     * @param pointerEventInit - pointer event state to be used when simulating the pointer event (eg. pointer id for multitouch)
     */
    public simulatePointerMove(pickResult: PickingInfo, pointerEventInit?: PointerEventInit): void {
        this._simulatePointerMove(pickResult, pointerEventInit, null, null);
    }

    private _getHoverOwnerRecord(owner: Nullable<object>, session: Nullable<object>): Nullable<{ owner: Nullable<object>; session: Nullable<object> }> {
        if (owner !== null) {
            let record = this._hoverOwnerRecords.get(owner);
            if (!record || record.session !== session) {
                record = { owner, session };
                this._hoverOwnerRecords.set(owner, record);
            }
            return record;
        }
        if (session !== null) {
            let record = this._hoverOwnerRecords.get(session);
            if (!record || record.owner !== null) {
                record = { owner: null, session };
                this._hoverOwnerRecords.set(session, record);
            }
            return record;
        }
        return null;
    }

    private _markPointerOutSuperseded(pointerId: number): void {
        for (let i = 0; i < this._activePointerOutDepth; i++) {
            if (this._activePointerOuts[i].pointerId === pointerId) {
                this._activePointerOuts[i].superseded = true;
            }
        }
    }

    private _pushActiveMove(pointerId: number, owner: Nullable<{ owner: Nullable<object>; session: Nullable<object> }>): number {
        const depth = this._activeMoveDepth++;
        const startGeneration = this._advanceHoverGeneration();
        let slot = this._activeMoves[depth];
        if (!slot) {
            slot = { pointerId, owner, accepted: false, superseded: false, aborted: false, sceneMeshUpdated: false, startGeneration };
            this._activeMoves[depth] = slot;
        } else {
            slot.pointerId = pointerId;
            slot.owner = owner;
            slot.accepted = false;
            slot.superseded = false;
            slot.aborted = false;
            slot.sceneMeshUpdated = false;
            slot.startGeneration = startGeneration;
        }
        return depth;
    }

    private _popActiveMove(depth: number): void {
        const slot = this._activeMoves[depth];
        if (slot) {
            slot.owner = null;
        }
        this._activeMoveDepth = depth;
    }

    private _markOuterActiveMovesSuperseded(pointerId: number, exclusiveEndDepth: number, sceneMeshUpdated = false, matchOwner?: object): void {
        for (let i = 0; i < exclusiveEndDepth; i++) {
            const slot = this._activeMoves[i];
            if (slot.pointerId === pointerId) {
                if (matchOwner !== undefined) {
                    const slotOwner = slot.owner;
                    if (!slotOwner || (slotOwner.owner !== matchOwner && slotOwner.session !== matchOwner)) {
                        continue;
                    }
                }
                slot.superseded = true;
                if (sceneMeshUpdated) {
                    slot.sceneMeshUpdated = true;
                }
            }
        }
    }

    private _markOuterActiveMovesAborted(pointerId: number, exclusiveEndDepth: number, matchOwner?: object): void {
        for (let i = 0; i < exclusiveEndDepth; i++) {
            const slot = this._activeMoves[i];
            if (slot.pointerId === pointerId) {
                if (matchOwner !== undefined) {
                    const slotOwner = slot.owner;
                    if (!slotOwner || (slotOwner.owner !== matchOwner && slotOwner.session !== matchOwner)) {
                        continue;
                    }
                }
                slot.aborted = true;
            }
        }
    }

    private _markActiveMovesSceneMeshUpdated(pointerId: number): void {
        for (let i = 0; i < this._activeMoveDepth; i++) {
            const slot = this._activeMoves[i];
            if (slot.pointerId === pointerId) {
                slot.sceneMeshUpdated = true;
            }
        }
    }

    /**
     * Advances and returns the monotonic hover-generation counter for this InputManager so hover consumers
     * can distinguish hovers captured before a simulated pointer-out from hovers established by synchronous reentry.
     * @returns the new hover generation
     * @internal
     */
    public _advanceHoverGeneration(): number {
        return ++this._hoverGeneration;
    }

    /**
     * Reports whether the innermost in-flight move for `pointerId` has already been accepted by a pre-pointer hover consumer.
     * @param pointerId the pointer
     * @returns true if the current in-flight move for `pointerId` was accepted
     * @internal
     */
    public _isActiveMoveAccepted(pointerId: number): boolean {
        for (let i = this._activeMoveDepth - 1; i >= 0; i--) {
            const slot = this._activeMoves[i];
            if (slot.pointerId === pointerId) {
                return slot.accepted;
            }
        }
        return false;
    }

    /**
     * Reports whether the innermost in-flight move for `pointerId` has already been superseded by an accepted
     * nested same-ID move, returning that move's starting hover generation (or -1 if not superseded).
     * @param pointerId the pointer
     * @returns the superseded move's start generation, or -1 if the current move is not superseded
     * @internal
     */
    public _getSupersededActiveMoveStartGeneration(pointerId: number): number {
        for (let i = this._activeMoveDepth - 1; i >= 0; i--) {
            const slot = this._activeMoves[i];
            if (slot.pointerId === pointerId) {
                return slot.superseded ? slot.startGeneration : -1;
            }
        }
        return -1;
    }

    /**
     * Reports whether the innermost in-flight move for `pointerId` was aborted because its owner retired
     * without a replacement move taking over.
     * @param pointerId the pointer
     * @returns true if the current move was aborted
     * @internal
     */
    public _isActiveMoveAborted(pointerId: number): boolean {
        for (let i = this._activeMoveDepth - 1; i >= 0; i--) {
            const slot = this._activeMoves[i];
            if (slot.pointerId === pointerId) {
                return slot.aborted;
            }
        }
        return false;
    }

    private _isHoverOwnedByRecord(pointerId: number, record: { owner: Nullable<object>; session: Nullable<object> }): boolean {
        const current = this._simulatedHovers.get(pointerId);
        if (!current) {
            return false;
        }
        return (record.owner !== null && current.owner === record.owner) || (record.session !== null && current.session === record.session);
    }

    private _retireSceneMeshHover(pointerId: number, evt?: IPointerEvent, checkOutEntry?: { pointerId: number; superseded: boolean }): Nullable<{ error: unknown }> {
        const underPointerMesh = this._meshUnderPointerId[pointerId];
        if (!underPointerMesh) {
            return null;
        }
        let failure: Nullable<{ error: unknown }> = null;
        // Detach before running OnPointerOutTrigger so a throwing action cannot leave a stale hovered mesh
        // and a synchronous same-ID replacement move inside the action is neither redispatched nor clobbered.
        delete this._meshUnderPointerId[pointerId];
        if (this._pointerOverMesh === underPointerMesh) {
            this._pointerOverMesh = null;
        }
        try {
            const actionManager = underPointerMesh._getActionManagerForTrigger(Constants.ACTION_OnPointerOutTrigger);
            if (actionManager) {
                actionManager.processTrigger(Constants.ACTION_OnPointerOutTrigger, new ActionEvent(underPointerMesh, this._pointerX, this._pointerY, null, evt, { pointerId }));
            }
        } catch (error) {
            failure = { error };
        }
        if ((!checkOutEntry || !checkOutEntry.superseded) && !this._meshUnderPointerId[pointerId] && this._scene.onMeshUnderPointerUpdatedObservable.hasObservers()) {
            try {
                this._scene.onMeshUnderPointerUpdatedObservable.notifyObservers({
                    mesh: null,
                    pointerId,
                });
            } catch (error) {
                failure ||= { error };
            }
        }
        return failure;
    }

    private _updateHoverOwnership(pointerId: number, record: Nullable<{ owner: Nullable<object>; session: Nullable<object> }>, hasLiveHover: boolean): void {
        if (hasLiveHover) {
            this._markPointerOutSuperseded(pointerId);
        }
        if (hasLiveHover && record !== null) {
            this._simulatedHovers.set(pointerId, record);
        } else {
            this._simulatedHovers.delete(pointerId);
        }
    }

    /**
     * Marks an in-flight pointer move as accepted by a pre-pointer hover consumer (such as a UtilityLayerRenderer or
     * AdvancedDynamicTexture), updating simulated hover ownership and superseding any outer in-flight move on the
     * same pointer id unless a newer nested move has already superseded the active move.
     * @param pointerId the pointer whose move established or updated hover
     * @internal
     */
    public _claimSimulatedHover(pointerId: number): void {
        for (let i = this._activeMoveDepth - 1; i >= 0; i--) {
            const entry = this._activeMoves[i];
            if (entry.pointerId === pointerId) {
                if (entry.superseded || entry.aborted) {
                    return;
                }
                entry.accepted = true;
                this._markOuterActiveMovesSuperseded(pointerId, i);
                this._updateHoverOwnership(pointerId, entry.owner, true);
                return;
            }
        }
    }

    /**
     * Notifies this scene's `onPrePointerObservable` for a forwarded pointer move owned by `owner`, returning true
     * if a pre-pointer hover consumer claimed the move without being superseded by an accepted nested same-ID move.
     * @param pointerId the pointer whose move is being forwarded
     * @param owner the forwarding UtilityLayerRenderer
     * @param prePointerInfo the pre-pointer event to notify
     * @returns true if a pre-pointer consumer claimed hover for this move
     * @internal
     */
    public _notifyForwardedPrePointerMove(pointerId: number, owner: object, prePointerInfo: PointerInfoPre): boolean {
        if (!this._scene.onPrePointerObservable.hasObservers()) {
            return false;
        }
        const record = this._getHoverOwnerRecord(owner, null);
        const moveDepth = this._pushActiveMove(pointerId, record);
        let accepted: boolean;
        let superseded: boolean;
        let aborted: boolean;
        try {
            this._scene.onPrePointerObservable.notifyObservers(prePointerInfo);
        } finally {
            const slot = this._activeMoves[moveDepth];
            accepted = slot.accepted;
            superseded = slot.superseded;
            aborted = slot.aborted;
            this._popActiveMove(moveDepth);
        }
        return accepted && !superseded && !aborted;
    }

    /**
     * Reports whether `pointerId` currently has an owned simulated hover in this InputManager.
     * @param pointerId the pointer
     * @returns true if `pointerId` has an owned simulated hover entry
     * @internal
     */
    public _hasHoverOwner(pointerId: number): boolean {
        return this._simulatedHovers.has(pointerId);
    }

    /**
     * Records forwarded hover ownership in a utility layer scene so a later pickless exit from the original scene
     * retires only utility-scene hover established by that forwarding layer.
     * @param pointerId the pointer whose move was forwarded
     * @param owner the forwarding UtilityLayerRenderer
     * @internal
     */
    public _claimForwardedHover(pointerId: number, owner: object): void {
        const record = this._getHoverOwnerRecord(owner, null);
        this._updateHoverOwnership(pointerId, record, true);
    }

    /**
     * Releases forwarded hover ownership recorded by `owner` when the pointer leaves that utility layer.
     * @param pointerId the pointer that left the utility layer
     * @param owner the forwarding UtilityLayerRenderer
     * @internal
     */
    public _releaseForwardedHover(pointerId: number, owner: object): void {
        const current = this._simulatedHovers.get(pointerId);
        if (current && current.owner === owner) {
            this._simulatedHovers.delete(pointerId);
        }
    }

    /**
     * Reports whether `pointerId`'s current simulated hover is still owned by `owner`.
     * @param pointerId the pointer
     * @param owner the hover owner or session to check
     * @returns true if the pointer's live simulated hover belongs to `owner`
     * @internal
     */
    public _isHoverOwnedBy(pointerId: number, owner: object): boolean {
        const current = this._simulatedHovers.get(pointerId);
        return !!current && (current.owner === owner || current.session === owner);
    }

    /**
     * Simulates a pointer move (see simulatePointerMove) whose hover belongs to an owner and optional session so later
     * retirement via {@link _simulatePointerOut} only retires hover still owned by that input or session.
     * @param pickResult - pickingInfo of the object wished to simulate pointer event on
     * @param pointerEventInit - pointer event state to be used when simulating the pointer event
     * @param owner - the input/controller owner of this hover, or null for an application-level move
     * @param session - optional session owner grouping multiple inputs (e.g. WebXRSessionManager)
     * @internal
     */
    public _simulatePointerMove(pickResult: PickingInfo, pointerEventInit?: PointerEventInit, owner: Nullable<object> = null, session: Nullable<object> = null): void {
        const evt = new PointerEvent("pointermove", pointerEventInit);
        evt.inputIndex = PointerInput.Move;

        const moveOwner = this._getHoverOwnerRecord(owner, session);
        const ownedBeforePrePointer = moveOwner !== null && this._isHoverOwnedByRecord(evt.pointerId, moveOwner);
        const moveDepth = this._pushActiveMove(evt.pointerId, moveOwner);
        const slot = this._activeMoves[moveDepth];
        const moveStartGeneration = slot.startGeneration;
        let movePopped = false;
        try {
            const skipped = this._checkPrePointerObservable(pickResult, evt, PointerEventTypes.POINTERMOVE);
            const wasSuperseded = slot.superseded;
            const wasAborted = slot.aborted;
            const wasSupersededBySceneMesh = slot.sceneMeshUpdated;
            const wasAccepted = slot.accepted;
            if (wasSuperseded) {
                this._popActiveMove(moveDepth);
                movePopped = true;
                // If a nested same-ID move was claimed only by a pre-pointer consumer (e.g. a utility layer overlay)
                // without updating this scene's hovered mesh, retire the stale main-scene hover without touching the
                // replacement consumer's hover or ownership — even when the listener also set skipOnPointerObservable
                // on this outer event to suppress duplicate delivery. Also retire any other pre-pointer hover consumers
                // (e.g. a lower overlay or ADT) whose hover predates this move and was skipped by skipNextObservers.
                let failure: Nullable<{ error: unknown }> = null;
                if (!wasSupersededBySceneMesh && (!pickResult?.hit || ownedBeforePrePointer) && this._meshUnderPointerId[evt.pointerId]) {
                    failure = this._retireSceneMeshHover(evt.pointerId, evt);
                }
                try {
                    this._retireSimulatedPointerOutObservers(evt.pointerId, moveStartGeneration);
                } catch (error) {
                    failure ||= { error };
                }
                if (failure) {
                    throw failure.error;
                }
                return;
            }
            if (wasAborted || skipped) {
                return;
            }
            this._markOuterActiveMovesSuperseded(evt.pointerId, moveDepth, true);
            this._updateHoverOwnership(evt.pointerId, moveOwner, !!pickResult?.hit || wasAccepted);
            this._processPointerMove(pickResult, evt, moveOwner, slot);
        } finally {
            if (!movePopped) {
                this._popActiveMove(moveDepth);
            }
        }
    }

    /**
     * Use this method to simulate a pointer down on a mesh
     * The pickResult parameter can be obtained from a scene.pick or scene.pickWithRay
     * @param pickResult - pickingInfo of the object wished to simulate pointer event on
     * @param pointerEventInit - pointer event state to be used when simulating the pointer event (eg. pointer id for multitouch)
     */
    public simulatePointerDown(pickResult: PickingInfo, pointerEventInit?: PointerEventInit): void {
        this._simulatePointerDown(pickResult, pointerEventInit, null);
    }

    /**
     * Simulates a pointer down (see simulatePointerDown) whose press belongs to an owner, which can cancel it later (see
     * _cancelSimulatedPresses). The press is recorded before the pre-pointer observers run, so it lasts until its pointer up
     * or cancel even if one of them consumes the pointer down (e.g. a GUI control).
     * @param pickResult the pick of the pointer down
     * @param pointerEventInit pointer event state to be used when simulating the pointer event (eg. pointer id for multitouch)
     * @param owner the owner of the press, or null for none
     * @param onPressCreated optional callback invoked with the recorded press token before down observers run
     * @returns the press token recorded for this simulated down
     * @internal
     */
    public _simulatePointerDown(
        pickResult: PickingInfo,
        pointerEventInit: PointerEventInit | undefined,
        owner: Nullable<object>,
        onPressCreated?: (press: object) => void
    ): object {
        const evt = new PointerEvent("pointerdown", pointerEventInit);
        evt.inputIndex = evt.button + 2;

        // A new press of this pointer replaces whatever it pressed before, even if an observer skips this pointer down.
        this._endSimulatedPress(evt.pointerId);
        const press = { pointerType: evt.pointerType, owner };
        this._simulatedPresses.set(evt.pointerId, press);
        if (owner !== null && !this._simulatedHovers.has(evt.pointerId)) {
            const sessionRecord = this._getHoverOwnerRecord(null, owner);
            if (sessionRecord) {
                this._simulatedHovers.set(evt.pointerId, sessionRecord);
            }
        }
        onPressCreated?.(press);

        if (this._checkPrePointerObservable(pickResult, evt, PointerEventTypes.POINTERDOWN)) {
            return press;
        }

        // If a pre-pointer observer ended or replaced this press for the same pointer id, do not deliver the superseded down.
        if (this._simulatedPresses.get(evt.pointerId) !== press) {
            return press;
        }

        this._processPointerDown(pickResult, evt, press);
        return press;
    }

    /**
     * Reports whether a press token returned by {@link _simulatePointerDown} is still the active simulated press for its pointer.
     * @param pointerId the pointer id
     * @param press the press token returned by {@link _simulatePointerDown}
     * @returns true if this exact press is still active
     * @internal
     */
    public _isSimulatedPressCurrent(pointerId: number, press: object): boolean {
        return this._simulatedPresses.get(pointerId) === press;
    }

    private _processPointerDown(pickResult: Nullable<PickingInfo>, evt: IPointerEvent, simulatedPress?: object): void {
        const scene = this._scene;
        // What the press began on, unless a pre-pointer observer ended it or started another press of this pointer meanwhile
        const simulated = !!simulatedPress && this._simulatedPresses.get(evt.pointerId) === simulatedPress;
        if (simulated) {
            this._simulatedPressedMeshes.set(evt.pointerId, pickResult?.pickedMesh ?? null);
        }
        if (pickResult?.pickedMesh) {
            this._pickedDownMesh = pickResult.pickedMesh;
            const actionManager = pickResult.pickedMesh._getActionManagerForTrigger();
            if (actionManager) {
                if (actionManager.hasPickTriggers) {
                    actionManager.processTrigger(
                        Constants.ACTION_OnPickDownTrigger,
                        new ActionEvent(pickResult.pickedMesh, scene.pointerX, scene.pointerY, pickResult.pickedMesh, evt, pickResult)
                    );
                    switch (evt.button) {
                        case 0:
                            actionManager.processTrigger(
                                Constants.ACTION_OnLeftPickTrigger,
                                new ActionEvent(pickResult.pickedMesh, scene.pointerX, scene.pointerY, pickResult.pickedMesh, evt, pickResult)
                            );
                            break;
                        case 1:
                            actionManager.processTrigger(
                                Constants.ACTION_OnCenterPickTrigger,
                                new ActionEvent(pickResult.pickedMesh, scene.pointerX, scene.pointerY, pickResult.pickedMesh, evt, pickResult)
                            );
                            break;
                        case 2:
                            actionManager.processTrigger(
                                Constants.ACTION_OnRightPickTrigger,
                                new ActionEvent(pickResult.pickedMesh, scene.pointerX, scene.pointerY, pickResult.pickedMesh, evt, pickResult)
                            );
                            break;
                    }
                }

                if (actionManager.hasSpecificTrigger(Constants.ACTION_OnLongPressTrigger)) {
                    window.setTimeout(() => {
                        const pickResult = scene.pick(
                            this._unTranslatedPointerX,
                            this._unTranslatedPointerY,
                            (mesh: AbstractMesh): boolean =>
                                <boolean>(
                                    (mesh.isPickable &&
                                        mesh.isVisible &&
                                        mesh.isReady() &&
                                        mesh.actionManager &&
                                        mesh.actionManager.hasSpecificTrigger(Constants.ACTION_OnLongPressTrigger) &&
                                        mesh === this._pickedDownMesh)
                                ),
                            false,
                            scene.cameraToUseForPointers
                        );

                        if (pickResult?.pickedMesh && actionManager) {
                            if (this._activePointerIdsCount !== 0 && Date.now() - this._startingPointerTime > InputManager.LongPressDelay && !this._isPointerSwiping()) {
                                this._startingPointerTime = 0;
                                actionManager.processTrigger(Constants.ACTION_OnLongPressTrigger, ActionEvent.CreateNew(pickResult.pickedMesh, evt));
                            }
                        }
                    }, InputManager.LongPressDelay);
                }
            }
        } else {
            for (let stepIndex = 0; stepIndex < scene._pointerDownStage.length; stepIndex++) {
                const step = scene._pointerDownStage[stepIndex];
                pickResult = step.action(this._unTranslatedPointerX, this._unTranslatedPointerY, pickResult, evt, false);
            }
            if (simulated && pickResult?.pickedSprite) {
                this._simulatedPressedSpritePicks.set(evt.pointerId, pickResult);
            }
        }

        let pointerInfo: PointerInfo;
        const type = PointerEventTypes.POINTERDOWN;

        if (pickResult) {
            if (scene.onPointerDown) {
                scene.onPointerDown(evt, pickResult, type);
            }

            pointerInfo = new PointerInfo(type, evt, pickResult);
            this._setRayOnPointerInfo(pickResult, evt);
        } else {
            pointerInfo = new PointerInfo(type, evt, null, this);
        }

        if (scene.onPointerObservable.hasObservers()) {
            scene.onPointerObservable.notifyObservers(pointerInfo, type);
        }
    }

    /**
     * @internal
     * @internals Boolean if delta for pointer exceeds drag movement threshold
     */
    public _isPointerSwiping(): boolean {
        return this._isSwiping;
    }

    private static _IsPointerUpPickable(mesh: AbstractMesh, pointerCamera: Scene["cameraToUseForPointers"]): boolean {
        return mesh.isPickable && mesh.isVisible && mesh.isReady() && mesh.isEnabled() && (!pointerCamera || (pointerCamera.layerMask & mesh.layerMask) !== 0);
    }

    private readonly _defaultPointerUpPredicate = (mesh: AbstractMesh): boolean => InputManager._IsPointerUpPickable(mesh, this._scene.cameraToUseForPointers);

    private _canDeferPointerUpPick(): boolean {
        const scene = this._scene;
        return scene.lazyPointerUpPicking && scene._registeredActions === 0 && !scene.onPointerUp && !scene.onPointerPick && scene._pointerUpStage.length === 0;
    }

    /**
     * Use this method to simulate a pointer up on a mesh
     * The pickResult parameter can be obtained from a scene.pick or scene.pickWithRay
     * @param pickResult - pickingInfo of the object wished to simulate pointer event on
     * @param pointerEventInit - pointer event state to be used when simulating the pointer event (eg. pointer id for multitouch)
     * @param doubleTap - indicates that the pointer up event should be considered as part of a double click (false by default)
     */
    public simulatePointerUp(pickResult: PickingInfo, pointerEventInit?: PointerEventInit, doubleTap?: boolean): void {
        const evt = new PointerEvent("pointerup", pointerEventInit);
        evt.inputIndex = PointerInput.Move;
        const clickInfo = new _ClickInfo();

        if (doubleTap) {
            clickInfo.doubleClick = true;
        } else {
            clickInfo.singleClick = true;
        }

        // The pointer's press ends here, even if an observer skips this pointer up.
        this._endSimulatedPress(evt.pointerId);

        if (this._checkPrePointerObservable(pickResult, evt, PointerEventTypes.POINTERUP)) {
            return;
        }

        this._processPointerUp(pickResult, evt, clickInfo);
    }

    /**
     * Ends a simulated press without completing it, e.g. because its input went away while it was still held. Nothing is
     * picked or clicked (no POINTERPICK, POINTERTAP, OnPickUpTrigger or OnPickTrigger), and what this pointer's press began
     * on hears that the pointer left it (OnPickOutTrigger): the mesh, or the sprite through the pointer up stage, unless it
     * was removed from the scene (or the sprite disposed) by then, a pre-pointer observer of this cancel included. Observers
     * are notified of the pointer up, with the pick; its event is marked (see IPointerEvent._pressCanceled) so that they can
     * release what the pointer held without treating the pointer up as a click.
     * @param pickResult the last pick of the pointer, delivered with the pointer up
     * @param pointerEventInit pointer event state to be used when simulating the pointer event (eg. pointer id for multitouch)
     * @internal
     */
    public _simulatePointerCancel(pickResult: PickingInfo, pointerEventInit?: PointerEventInit): void {
        const evt: IPointerEvent = new PointerEvent("pointerup", pointerEventInit);
        evt.inputIndex = PointerInput.Move;
        evt._pressCanceled = true;

        // The press ends here, even if an observer skips this pointer up. Only what this pointer pressed is notified.
        let pressedMesh = this._simulatedPressedMeshes.get(evt.pointerId) ?? null;
        const pressedSpritePick = this._simulatedPressedSpritePicks.get(evt.pointerId);
        this._endSimulatedPress(evt.pointerId);

        // A pre-pointer observer can remove the pressed mesh: that removal still drops it from this cancel. A press it starts
        // for this pointer is a new one, recorded as such, and is left alone.
        const depth = this._cancelingPressedMeshes.length;
        this._cancelingPressedMeshes.push(pressedMesh);
        let skip: boolean;
        try {
            skip = this._checkPrePointerObservable(pickResult, evt, PointerEventTypes.POINTERUP);
        } finally {
            pressedMesh = this._cancelingPressedMeshes[depth];
            this._cancelingPressedMeshes.length = depth;
        }
        if (skip) {
            return;
        }

        const scene = this._scene;
        if (pressedMesh) {
            const actionManager = pressedMesh._getActionManagerForTrigger(Constants.ACTION_OnPickOutTrigger);
            if (actionManager) {
                actionManager.processTrigger(Constants.ACTION_OnPickOutTrigger, ActionEvent.CreateNew(pressedMesh, evt));
            }
        } else if (pressedSpritePick) {
            for (let stepIndex = 0; stepIndex < scene._pointerUpStage.length; stepIndex++) {
                const step = scene._pointerUpStage[stepIndex];
                step.action(this._unTranslatedPointerX, this._unTranslatedPointerY, pressedSpritePick, evt, false, true);
            }
        }

        const pi = new PointerInfo(PointerEventTypes.POINTERUP, evt, pickResult);
        this._setRayOnPointerInfo(pickResult, evt);
        scene.onPointerObservable.notifyObservers(pi, PointerEventTypes.POINTERUP);

        if (scene.onPointerUp) {
            scene.onPointerUp(evt, pickResult, PointerEventTypes.POINTERUP);
        }
    }

    /**
     * Ends a simulated pointer's hover everywhere, without a pick (Pointer Events: pointerout): the mesh it is over hears that
     * it left (OnPointerOutTrigger), and so does every other hover owner (see _onSimulatedPointerOutObservable). Used when an
     * input stops driving a pointer that hovers something, e.g. an XR controller that pulls away, detaches, or ends its session.
     * When `owner` is supplied, retires hover only if the pointer's current hover still belongs to that owner or session.
     * Each owner is told even if an earlier one throws; the first error surfaces afterwards.
     * @param pointerId the pointer
     * @param owner optional hover owner or session; when set, skips retirement if another owner took over `pointerId`
     * @param retireSceneMesh whether to also detach and fire `OnPointerOutTrigger` on this scene's `_meshUnderPointerId`
     * (pass false when retiring hover forwarded through a UtilityLayerRenderer so independently driven direct mesh hover is untouched)
     * @returns true if hover retirement ran without being skipped or superseded by a synchronous replacement move
     * @internal
     */
    public _simulatePointerOut(pointerId: number, owner?: object, retireSceneMesh = true): boolean {
        if (owner !== undefined) {
            const currentHover = this._simulatedHovers.get(pointerId);
            if (!currentHover || (currentHover.owner !== owner && currentHover.session !== owner)) {
                this._markOuterActiveMovesAborted(pointerId, this._activeMoveDepth, owner);
                return false;
            }
        }
        this._simulatedHovers.delete(pointerId);
        this._markOuterActiveMovesAborted(pointerId, this._activeMoveDepth, owner);
        const outDepth = this._activePointerOutDepth++;
        let outEntry = this._activePointerOuts[outDepth];
        if (!outEntry) {
            outEntry = { pointerId, superseded: false };
            this._activePointerOuts[outDepth] = outEntry;
        } else {
            outEntry.pointerId = pointerId;
            outEntry.superseded = false;
        }
        let failure: Nullable<{ error: unknown }> = null;
        let wasSuperseded: boolean;
        const outGeneration = this._advanceHoverGeneration();
        try {
            if (retireSceneMesh) {
                failure = this._retireSceneMeshHover(pointerId, undefined, outEntry);
            }
            // If an OnPointerOutTrigger listener synchronously moved this pointer onto a new target, do not retire that new hover.
            const observable = this._onSimulatedPointerOutObservable;
            if (!outEntry.superseded && observable.hasObservers()) {
                const state = new EventState(-1);
                state.lastReturnValue = pointerId;
                state.userInfo = outGeneration;
                for (const observer of observable.observers.slice()) {
                    if (observer._willBeUnregistered) {
                        continue;
                    }
                    if (observer.unregisterOnNextCall) {
                        observable.remove(observer);
                    }
                    try {
                        if (observer.scope) {
                            state.lastReturnValue = observer.callback.apply(observer.scope, [pointerId, state]);
                        } else {
                            state.lastReturnValue = observer.callback(pointerId, state);
                        }
                    } catch (error) {
                        failure ||= { error };
                    }
                }
            }
        } finally {
            wasSuperseded = outEntry.superseded;
            this._activePointerOutDepth = outDepth;
        }
        if (failure) {
            throw failure.error;
        }
        return !wasSuperseded;
    }

    /**
     * Notifies every `_onSimulatedPointerOutObservable` consumer to retire hover captured before `maxHoverGeneration`
     * without disturbing hover ownership or replacement hovers established at or after `maxHoverGeneration`.
     * Keeps pointer-out superseding active across `beforeObservers` (e.g. GUI3D out callbacks) and the scene's
     * simulated pointer-out observers, then invokes `onCompleted` only if no live replacement move superseded the out.
     * @param pointerId the pointer
     * @param maxHoverGeneration the generation captured before pointer-out callbacks ran
     * @param beforeObservers optional callback executed while pointer-out superseding is active before scene observers
     * @param onCompleted optional callback executed only if no synchronous replacement move superseded the out
     * @returns true if no synchronous live replacement move occurred on this scene while retiring hover
     * @internal
     */
    public _retireSimulatedPointerOutObservers(pointerId: number, maxHoverGeneration: number, beforeObservers?: () => void, onCompleted?: () => void): boolean {
        const observable = this._onSimulatedPointerOutObservable;
        if (!beforeObservers && !observable.hasObservers()) {
            onCompleted?.();
            return true;
        }
        const outDepth = this._activePointerOutDepth++;
        let outEntry = this._activePointerOuts[outDepth];
        if (!outEntry) {
            outEntry = { pointerId, superseded: false };
            this._activePointerOuts[outDepth] = outEntry;
        } else {
            outEntry.pointerId = pointerId;
            outEntry.superseded = false;
        }
        let failure: Nullable<{ error: unknown }> = null;
        let wasSuperseded: boolean;
        try {
            if (beforeObservers) {
                try {
                    beforeObservers();
                } catch (error) {
                    failure = { error };
                }
            }
            if (observable.hasObservers()) {
                const state = new EventState(-1);
                state.lastReturnValue = pointerId;
                state.userInfo = maxHoverGeneration;
                for (const observer of observable.observers.slice()) {
                    if (observer._willBeUnregistered) {
                        continue;
                    }
                    if (observer.unregisterOnNextCall) {
                        observable.remove(observer);
                    }
                    try {
                        if (observer.scope) {
                            state.lastReturnValue = observer.callback.apply(observer.scope, [pointerId, state]);
                        } else {
                            state.lastReturnValue = observer.callback(pointerId, state);
                        }
                    } catch (error) {
                        failure ||= { error };
                    }
                }
            }
        } finally {
            wasSuperseded = outEntry.superseded;
            this._activePointerOutDepth = outDepth;
        }
        if (!wasSuperseded && onCompleted) {
            try {
                onCompleted();
            } catch (error) {
                failure ||= { error };
            }
        }
        if (failure) {
            throw failure.error;
        }
        return !wasSuperseded;
    }

    /**
     * Forgets what a pointer's simulated press began on.
     * @param pointerId the pointer
     */
    private _endSimulatedPress(pointerId: number): void {
        this._simulatedPressedMeshes.delete(pointerId);
        this._simulatedPressedSpritePicks.delete(pointerId);
        this._simulatedPresses.delete(pointerId);
        const hover = this._simulatedHovers.get(pointerId);
        if (hover && hover.owner === null && !this._meshUnderPointerId[pointerId]) {
            this._simulatedHovers.delete(pointerId);
        }
    }

    /**
     * Forgets every simulated press. Called when the scene is disposed.
     * @internal
     */
    public _clearSimulatedPresses(): void {
        this._simulatedPressedMeshes.clear();
        this._simulatedPressedSpritePicks.clear();
        this._simulatedPresses.clear();
        this._simulatedHovers.clear();
        this._onSimulatedPointerOutObservable.clear();
    }

    /**
     * Cancels (see _simulatePointerCancel) the simulated presses of an owner that have not ended, e.g. those the inputs of an
     * XR session that is over dispatched: a press whose input would have released it on its next frame gets no such frame.
     * Every other press goes on, whatever its pointer id or type, including a press of another owner or of none that reuses
     * the pointer id of one of the owner's ended presses. Each press is canceled even if an observer of an earlier one throws;
     * the first error surfaces afterwards. A press that an observer ends or starts meanwhile is left alone.
     * @param owner the owner whose presses are canceled
     * @internal
     */
    public _cancelSimulatedPresses(owner: object): void {
        if (!this._simulatedPresses.size) {
            return;
        }
        // The owner's presses held now, and only those
        const presses: Array<[number, { pointerType: string; owner: Nullable<object> }]> = [];
        for (const entry of this._simulatedPresses) {
            if (entry[1].owner === owner) {
                presses.push(entry);
            }
        }
        let failed = false;
        let firstError: unknown;
        for (const [pointerId, press] of presses) {
            if (this._simulatedPresses.get(pointerId) !== press) {
                continue;
            }
            try {
                this._simulatePointerCancel(new PickingInfo(), { pointerId, pointerType: press.pointerType });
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
     * Finds a pointer whose simulated press began on a sprite and has not ended.
     * @param sprite the sprite
     * @returns the pointer id, or -1 if no simulated press holds the sprite
     * @internal
     */
    public _getSimulatedPressOnSprite(sprite: PickingInfo["pickedSprite"]): number {
        for (const [pointerId, pick] of this._simulatedPressedSpritePicks) {
            if (pick.pickedSprite === sprite) {
                return pointerId;
            }
        }
        return -1;
    }

    private _processPointerUp(pickResult: Nullable<PickingInfo>, evt: IPointerEvent, clickInfo: _ClickInfo, pickInfoFactory?: () => Nullable<PickingInfo>): void {
        const scene = this._scene;
        if (pickResult?.pickedMesh) {
            this._pickedUpMesh = pickResult.pickedMesh;
            if (this._pickedDownMesh === this._pickedUpMesh) {
                if (scene.onPointerPick) {
                    scene.onPointerPick(evt, pickResult);
                }
                if (clickInfo.singleClick && !clickInfo.ignore && scene.onPointerObservable.observers.length > this._cameraObserverCount) {
                    const type = PointerEventTypes.POINTERPICK;
                    const pi = new PointerInfo(type, evt, pickResult);
                    this._setRayOnPointerInfo(pickResult, evt);
                    scene.onPointerObservable.notifyObservers(pi, type);
                }
            }
            const actionManager = pickResult.pickedMesh._getActionManagerForTrigger();
            if (actionManager && !clickInfo.ignore) {
                actionManager.processTrigger(Constants.ACTION_OnPickUpTrigger, ActionEvent.CreateNew(pickResult.pickedMesh, evt, pickResult));

                if (!clickInfo.hasSwiped && clickInfo.singleClick) {
                    actionManager.processTrigger(Constants.ACTION_OnPickTrigger, ActionEvent.CreateNew(pickResult.pickedMesh, evt, pickResult));
                }

                const doubleClickActionManager = pickResult.pickedMesh._getActionManagerForTrigger(Constants.ACTION_OnDoublePickTrigger);
                if (clickInfo.doubleClick && doubleClickActionManager) {
                    doubleClickActionManager.processTrigger(Constants.ACTION_OnDoublePickTrigger, ActionEvent.CreateNew(pickResult.pickedMesh, evt, pickResult));
                }
            }
        } else {
            if (!clickInfo.ignore) {
                for (let stepIndex = 0; stepIndex < scene._pointerUpStage.length; stepIndex++) {
                    const step = scene._pointerUpStage[stepIndex];
                    pickResult = step.action(this._unTranslatedPointerX, this._unTranslatedPointerY, pickResult, evt, clickInfo.doubleClick);
                }
            }
        }

        if (this._pickedDownMesh && this._pickedDownMesh !== this._pickedUpMesh) {
            const pickedDownActionManager = this._pickedDownMesh._getActionManagerForTrigger(Constants.ACTION_OnPickOutTrigger);
            if (pickedDownActionManager) {
                pickedDownActionManager.processTrigger(Constants.ACTION_OnPickOutTrigger, ActionEvent.CreateNew(this._pickedDownMesh, evt));
            }
        }

        if (!clickInfo.ignore) {
            const pi = new PointerInfo(PointerEventTypes.POINTERUP, evt, pickResult, pickInfoFactory);
            // Set ray on picking info.  Note that this info will also be reused for the tap notification.
            this._setRayOnPointerInfo(pickResult, evt);
            scene.onPointerObservable.notifyObservers(pi, PointerEventTypes.POINTERUP);

            if (scene.onPointerUp) {
                scene.onPointerUp(evt, pickResult, PointerEventTypes.POINTERUP);
            }

            if (!clickInfo.hasSwiped && !this._skipPointerTap && !this._isMultiTouchGesture) {
                let type = 0;
                if (clickInfo.singleClick) {
                    type = PointerEventTypes.POINTERTAP;
                } else if (clickInfo.doubleClick) {
                    type = PointerEventTypes.POINTERDOUBLETAP;
                }

                if (type) {
                    const pi = new PointerInfo(type, evt, pickResult);
                    if (scene.onPointerObservable.hasObservers() && scene.onPointerObservable.hasSpecificMask(type)) {
                        scene.onPointerObservable.notifyObservers(pi, type);
                    }
                }
            }
        }
    }

    /**
     * Gets a boolean indicating if the current pointer event is captured (meaning that the scene has already handled the pointer down)
     * @param pointerId - defines the pointer id to use in a multi-touch scenario (0 by default)
     * @returns true if the pointer was captured
     */
    public isPointerCaptured(pointerId = 0): boolean {
        return this._pointerCaptures[pointerId];
    }

    /**
     * Attach events to the canvas (To handle actionManagers triggers and raise onPointerMove, onPointerDown and onPointerUp
     * @param attachUp - defines if you want to attach events to pointerup
     * @param attachDown - defines if you want to attach events to pointerdown
     * @param attachMove - defines if you want to attach events to pointermove
     * @param elementToAttachTo - defines the target DOM element to attach to (will use the canvas by default)
     */
    public attachControl(attachUp = true, attachDown = true, attachMove = true, elementToAttachTo: Nullable<HTMLElement> = null): void {
        const scene = this._scene;
        const engine = scene.getEngine();

        if (!elementToAttachTo) {
            elementToAttachTo = engine.getInputElement();
        }

        if (this._alreadyAttached) {
            this.detachControl();
        }

        if (elementToAttachTo) {
            this._alreadyAttachedTo = elementToAttachTo;
        }
        this._deviceSourceManager = new DeviceSourceManager(engine);

        // Because this is only called from _initClickEvent, which is called in _onPointerUp, we'll use the pointerUpPredicate for the pick call
        this._initActionManager = (act: Nullable<AbstractActionManager>): Nullable<AbstractActionManager> => {
            if (!this._meshPickProceed) {
                const pickResult =
                    scene.skipPointerUpPicking || (scene._registeredActions === 0 && !this._checkForPicking() && !scene.onPointerUp)
                        ? null
                        : scene.pick(
                              this._unTranslatedPointerX,
                              this._unTranslatedPointerY,
                              scene.pointerUpPredicate,
                              scene.pointerUpFastCheck,
                              scene.cameraToUseForPointers,
                              scene.pointerUpTrianglePredicate
                          );
                this._currentPickResult = pickResult;
                if (pickResult) {
                    act = pickResult.hit && pickResult.pickedMesh ? pickResult.pickedMesh._getActionManagerForTrigger() : null;
                }
                this._meshPickProceed = true;
            }
            return act;
        };

        this._delayedSimpleClick = (btn: number, clickInfo: _ClickInfo, cb: (clickInfo: _ClickInfo, pickResult: Nullable<PickingInfo>) => void) => {
            // double click delay is over and that no double click has been raised since, or the 2 consecutive keys pressed are different
            if ((Date.now() - this._previousStartingPointerTime > InputManager.DoubleClickDelay && !this._doubleClickOccured) || btn !== this._previousButtonPressed) {
                this._doubleClickOccured = false;
                clickInfo.singleClick = true;
                clickInfo.ignore = false;

                // If we have a delayed click, we need to resolve the TAP event
                if (this._delayedClicks[btn]) {
                    const evt = this._delayedClicks[btn].evt;
                    const type = PointerEventTypes.POINTERTAP;
                    const pi = new PointerInfo(type, evt, this._currentPickResult);
                    if (scene.onPointerObservable.hasObservers() && scene.onPointerObservable.hasSpecificMask(type)) {
                        scene.onPointerObservable.notifyObservers(pi, type);
                    }

                    // Clear the delayed click
                    this._delayedClicks[btn] = null;
                }
            }
        };

        this._initClickEvent = (
            obs1: Observable<PointerInfoPre>,
            obs2: Observable<PointerInfo>,
            evt: IPointerEvent,
            deferPick: boolean,
            cb: (clickInfo: _ClickInfo, pickResult: Nullable<PickingInfo>) => void
        ): void => {
            const clickInfo = new _ClickInfo();
            this._currentPickResult = null;
            let act: Nullable<AbstractActionManager> = null;

            let checkPicking =
                obs1.hasSpecificMask(PointerEventTypes.POINTERPICK) ||
                obs2.hasSpecificMask(PointerEventTypes.POINTERPICK) ||
                obs1.hasSpecificMask(PointerEventTypes.POINTERTAP) ||
                obs2.hasSpecificMask(PointerEventTypes.POINTERTAP) ||
                obs1.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP) ||
                obs2.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP);
            if (!checkPicking && !deferPick && AbstractActionManager) {
                act = this._initActionManager(act, clickInfo);
                if (act) {
                    checkPicking = act.hasPickTriggers;
                }
            }

            let needToIgnoreNext = false;

            // Never pick if this is a multi-touch gesture (e.g. pinch)
            checkPicking = checkPicking && !this._isMultiTouchGesture;

            if (checkPicking) {
                const btn = evt.button;
                clickInfo.hasSwiped = this._isPointerSwiping();

                if (!clickInfo.hasSwiped) {
                    let checkSingleClickImmediately = !InputManager.ExclusiveDoubleClickMode;

                    if (!checkSingleClickImmediately) {
                        checkSingleClickImmediately = !obs1.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP) && !obs2.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP);

                        if (checkSingleClickImmediately && !AbstractActionManager.HasSpecificTrigger(Constants.ACTION_OnDoublePickTrigger)) {
                            act = this._initActionManager(act, clickInfo);
                            if (act) {
                                checkSingleClickImmediately = !act.hasSpecificTrigger(Constants.ACTION_OnDoublePickTrigger);
                            }
                        }
                    }

                    if (checkSingleClickImmediately) {
                        // single click detected if double click delay is over or two different successive keys pressed without exclusive double click or no double click required
                        if (Date.now() - this._previousStartingPointerTime > InputManager.DoubleClickDelay || btn !== this._previousButtonPressed) {
                            clickInfo.singleClick = true;
                            cb(clickInfo, this._currentPickResult);
                            needToIgnoreNext = true;
                        }
                    }
                    // at least one double click is required to be check and exclusive double click is enabled
                    else {
                        // Queue up a delayed click, just in case this isn't a double click
                        // It should be noted that while this delayed event happens
                        // because of user input, it shouldn't be considered as a direct,
                        // timing-dependent result of that input.  It's meant to just fire the TAP event
                        const delayedClick = {
                            evt: evt,
                            clickInfo: clickInfo,
                            timeoutId: window.setTimeout(this._delayedSimpleClick.bind(this, btn, clickInfo, cb), InputManager.DoubleClickDelay),
                        };

                        this._delayedClicks[btn] = delayedClick;
                    }

                    let checkDoubleClick = obs1.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP) || obs2.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP);
                    if (!checkDoubleClick && AbstractActionManager.HasSpecificTrigger(Constants.ACTION_OnDoublePickTrigger)) {
                        act = this._initActionManager(act, clickInfo);
                        if (act) {
                            checkDoubleClick = act.hasSpecificTrigger(Constants.ACTION_OnDoublePickTrigger);
                        }
                    }
                    if (checkDoubleClick) {
                        // two successive keys pressed are equal, double click delay is not over and double click has not just occurred
                        if (btn === this._previousButtonPressed && Date.now() - this._previousStartingPointerTime < InputManager.DoubleClickDelay && !this._doubleClickOccured) {
                            // pointer has not moved for 2 clicks, it's a double click
                            if (!clickInfo.hasSwiped && !this._isPointerSwiping()) {
                                this._previousStartingPointerTime = 0;
                                this._doubleClickOccured = true;
                                clickInfo.doubleClick = true;
                                clickInfo.ignore = false;
                                // If we have a pending click, we need to cancel it
                                if (InputManager.ExclusiveDoubleClickMode && this._delayedClicks[btn]) {
                                    clearTimeout(this._delayedClicks[btn]?.timeoutId);
                                    this._delayedClicks[btn] = null;
                                }

                                cb(clickInfo, this._currentPickResult);
                            }
                            // if the two successive clicks are too far, it's just two simple clicks
                            else {
                                this._doubleClickOccured = false;
                                this._previousStartingPointerTime = this._startingPointerTime;
                                this._previousStartingPointerPosition.x = this._startingPointerPosition.x;
                                this._previousStartingPointerPosition.y = this._startingPointerPosition.y;
                                this._previousButtonPressed = btn;
                                if (InputManager.ExclusiveDoubleClickMode) {
                                    // If we have a delayed click, we need to cancel it
                                    if (this._delayedClicks[btn]) {
                                        clearTimeout(this._delayedClicks[btn]?.timeoutId);
                                        this._delayedClicks[btn] = null;
                                    }
                                    cb(clickInfo, this._previousPickResult);
                                } else {
                                    cb(clickInfo, this._currentPickResult);
                                }
                            }
                            needToIgnoreNext = true;
                        }
                        // just the first click of the double has been raised
                        else {
                            this._doubleClickOccured = false;
                            this._previousStartingPointerTime = this._startingPointerTime;
                            this._previousStartingPointerPosition.x = this._startingPointerPosition.x;
                            this._previousStartingPointerPosition.y = this._startingPointerPosition.y;
                            this._previousButtonPressed = btn!;
                        }
                    }
                }
            }

            // Even if ExclusiveDoubleClickMode is true, we need to always handle
            // up events at time of execution, unless we're explicitly ignoring them.
            if (!needToIgnoreNext) {
                cb(clickInfo, this._currentPickResult);
            }
        };

        this._onPointerMove = (evt: IMouseEvent) => {
            this._updatePointerPosition(evt as IPointerEvent);
            this._latestPointerMoveEvents.set((evt as IPointerEvent).pointerId, {
                event: evt as IPointerEvent,
                pointerX: this._pointerX,
                pointerY: this._pointerY,
                unTranslatedPointerX: this._unTranslatedPointerX,
                unTranslatedPointerY: this._unTranslatedPointerY,
            });

            // Check if pointer leaves DragMovementThreshold range to determine if swipe is occurring
            if (!this._isSwiping && this._swipeButtonPressed !== -1) {
                this._isSwiping =
                    Math.abs(this._startingPointerPosition.x - this._pointerX) > InputManager.DragMovementThreshold ||
                    Math.abs(this._startingPointerPosition.y - this._pointerY) > InputManager.DragMovementThreshold;
            }

            // Because there's a race condition between pointermove and pointerlockchange events, we need to
            // verify that the pointer is still locked after each pointermove event.
            if (engine.isPointerLock) {
                engine._verifyPointerLock();
            }

            // PreObservable support: only release prior simulated hover ownership if this DOM move is accepted
            // (either by a pre-pointer hover consumer like GUI/utility layer, or by proceeding past pre-pointer).
            const moveType =
                evt.inputIndex >= PointerInput.MouseWheelX && evt.inputIndex <= PointerInput.MouseWheelZ ? PointerEventTypes.POINTERWHEEL : PointerEventTypes.POINTERMOVE;
            const domPointerId = (evt as IPointerEvent).pointerId;
            const moveDepth = moveType === PointerEventTypes.POINTERMOVE ? this._pushActiveMove(domPointerId, null) : -1;
            let skipped: boolean;
            let wasSuperseded = false;
            try {
                skipped = this._checkPrePointerObservable(null, evt as IPointerEvent, moveType);
            } finally {
                if (moveDepth !== -1) {
                    wasSuperseded = this._activeMoves[moveDepth].superseded || this._activeMoves[moveDepth].aborted;
                    this._popActiveMove(moveDepth);
                }
            }
            if (skipped || wasSuperseded) {
                return;
            }
            if (moveDepth !== -1) {
                this._markOuterActiveMovesSuperseded(domPointerId, moveDepth);
                this._updateHoverOwnership(domPointerId, null, false);
            }

            if (!scene.cameraToUseForPointers && !scene.activeCamera) {
                return;
            }

            if (scene.skipPointerMovePicking) {
                this._processPointerMove(new PickingInfo(), evt as IPointerEvent);
                return;
            }

            this._ensurePointerMovePredicate();

            const pickResult = scene._registeredActions > 0 || scene.constantlyUpdateMeshUnderPointer ? this._pickMove(evt as IPointerEvent) : null;
            this._processPointerMove(pickResult, evt as IPointerEvent);
        };

        this._onPointerDown = (evt: IPointerEvent) => {
            const freeIndex = this._activePointerIds.indexOf(-1);
            if (freeIndex === -1) {
                this._activePointerIds.push(evt.pointerId);
            } else {
                this._activePointerIds[freeIndex] = evt.pointerId;
            }
            this._activePointerIdsCount++;
            this._pickedDownMesh = null;
            this._meshPickProceed = false;

            // If ExclusiveDoubleClickMode is true, we need to resolve any pending delayed clicks
            if (InputManager.ExclusiveDoubleClickMode) {
                for (let i = 0; i < this._delayedClicks.length; i++) {
                    if (this._delayedClicks[i]) {
                        // If the button that was pressed is the same as the one that was released,
                        // just clear the timer.  This will be resolved in the up event.
                        if (evt.button === i) {
                            clearTimeout(this._delayedClicks[i]?.timeoutId);
                        } else {
                            // Otherwise, we need to resolve the click
                            const clickInfo = this._delayedClicks[i]!.clickInfo;
                            this._doubleClickOccured = false;
                            clickInfo.singleClick = true;
                            clickInfo.ignore = false;

                            const prevEvt = this._delayedClicks[i]!.evt;
                            const type = PointerEventTypes.POINTERTAP;
                            const pi = new PointerInfo(type, prevEvt, this._currentPickResult);
                            if (scene.onPointerObservable.hasObservers() && scene.onPointerObservable.hasSpecificMask(type)) {
                                scene.onPointerObservable.notifyObservers(pi, type);
                            }

                            // Clear the delayed click
                            this._delayedClicks[i] = null;
                        }
                    }
                }
            }

            this._updatePointerPosition(evt);

            if (this._swipeButtonPressed === -1) {
                this._swipeButtonPressed = evt.button;
            }

            if (scene.preventDefaultOnPointerDown && elementToAttachTo) {
                evt.preventDefault();
                elementToAttachTo.focus();
            }

            this._startingPointerPosition.x = this._pointerX;
            this._startingPointerPosition.y = this._pointerY;
            this._startingPointerTime = Date.now();

            // PreObservable support
            if (this._checkPrePointerObservable(null, evt, PointerEventTypes.POINTERDOWN)) {
                return;
            }

            if (!scene.cameraToUseForPointers && !scene.activeCamera) {
                return;
            }

            this._pointerCaptures[evt.pointerId] = true;

            if (!scene.pointerDownPredicate) {
                scene.pointerDownPredicate = (mesh: AbstractMesh): boolean => {
                    return (
                        mesh.isPickable &&
                        mesh.isVisible &&
                        mesh.isReady() &&
                        mesh.isEnabled() &&
                        (!scene.cameraToUseForPointers || (scene.cameraToUseForPointers.layerMask & mesh.layerMask) !== 0)
                    );
                };
            }

            // Meshes
            this._pickedDownMesh = null;
            let pickResult;
            if (scene.skipPointerDownPicking || (scene._registeredActions === 0 && !this._checkForPicking() && !scene.onPointerDown)) {
                pickResult = new PickingInfo();
            } else {
                pickResult = scene.pick(
                    this._unTranslatedPointerX,
                    this._unTranslatedPointerY,
                    scene.pointerDownPredicate,
                    scene.pointerDownFastCheck,
                    scene.cameraToUseForPointers,
                    scene.pointerDownTrianglePredicate
                );
            }

            this._processPointerDown(pickResult, evt);
        };

        this._onPointerUp = (evt: IPointerEvent) => {
            const pointerIdIndex = this._activePointerIds.indexOf(evt.pointerId);
            if (pointerIdIndex === -1) {
                // We are attaching the pointer up to windows because of a bug in FF
                // If this pointerId is not paired with an _onPointerDown call, ignore it
                return;
            }

            this._activePointerIds[pointerIdIndex] = -1;
            this._activePointerIdsCount--;
            if (evt.pointerType === "touch") {
                this._latestPointerMoveEvents.delete(evt.pointerId);
            }
            this._pickedUpMesh = null;
            this._meshPickProceed = false;

            this._updatePointerPosition(evt);

            if (scene.preventDefaultOnPointerUp && elementToAttachTo) {
                evt.preventDefault();
                elementToAttachTo.focus();
            }

            const deferPick = this._isPointerSwiping() && this._swipeButtonPressed === evt.button && !this._isMultiTouchGesture && this._canDeferPointerUpPick();
            const releaseX = this._unTranslatedPointerX;
            const releaseY = this._unTranslatedPointerY;
            this._initClickEvent(scene.onPrePointerObservable, scene.onPointerObservable, evt, deferPick, (clickInfo: _ClickInfo, pickResult: Nullable<PickingInfo>) => {
                // PreObservable support
                if (scene.onPrePointerObservable.hasObservers()) {
                    this._skipPointerTap = false;
                    if (!clickInfo.ignore) {
                        if (this._checkPrePointerObservable(null, evt, PointerEventTypes.POINTERUP)) {
                            // If we're skipping the next observable, we need to reset the swipe state before returning
                            if (this._swipeButtonPressed === evt.button) {
                                this._isSwiping = false;
                                this._swipeButtonPressed = -1;
                            }

                            // If we're going to skip the POINTERUP, we need to reset the pointer capture
                            if (evt.buttons === 0) {
                                this._pointerCaptures[evt.pointerId] = false;
                            }

                            return;
                        }
                        if (!clickInfo.hasSwiped) {
                            if (clickInfo.singleClick && scene.onPrePointerObservable.hasSpecificMask(PointerEventTypes.POINTERTAP)) {
                                if (this._checkPrePointerObservable(null, evt, PointerEventTypes.POINTERTAP)) {
                                    this._skipPointerTap = true;
                                }
                            }
                            if (clickInfo.doubleClick && scene.onPrePointerObservable.hasSpecificMask(PointerEventTypes.POINTERDOUBLETAP)) {
                                if (this._checkPrePointerObservable(null, evt, PointerEventTypes.POINTERDOUBLETAP)) {
                                    this._skipPointerTap = true;
                                }
                            }
                        }
                    }
                }

                // There should be a pointer captured at this point so if there isn't we should reset and return
                if (!this._pointerCaptures[evt.pointerId]) {
                    if (this._swipeButtonPressed === evt.button) {
                        this._isSwiping = false;
                        this._swipeButtonPressed = -1;
                    }
                    return;
                }

                // Only release capture if all buttons are released
                if (evt.buttons === 0) {
                    this._pointerCaptures[evt.pointerId] = false;
                }
                if (!scene.cameraToUseForPointers && !scene.activeCamera) {
                    return;
                }

                if (!scene.pointerUpPredicate) {
                    scene.pointerUpPredicate = this._defaultPointerUpPredicate;
                }

                let pickInfoFactory: (() => Nullable<PickingInfo>) | undefined;
                if (!this._meshPickProceed) {
                    // A pre-pointer observer may have registered an eager consumer during this release.
                    if (deferPick && this._canDeferPointerUpPick()) {
                        if (!scene.skipPointerUpPicking && this._checkForPicking()) {
                            const predicate = scene.pointerUpPredicate;
                            const fastCheck = scene.pointerUpFastCheck;
                            const pointerCamera = scene.cameraToUseForPointers;
                            const camera = pointerCamera || scene.activeCamera;
                            const trianglePredicate = scene.pointerUpTrianglePredicate;
                            pickInfoFactory = () => {
                                const releasePredicate =
                                    predicate === this._defaultPointerUpPredicate ? (mesh: AbstractMesh) => InputManager._IsPointerUpPickable(mesh, pointerCamera) : predicate;
                                const result = scene.pick(releaseX, releaseY, releasePredicate, fastCheck, camera, trianglePredicate);
                                this._setRayOnPointerInfo(result, evt);
                                return result;
                            };
                        }
                    } else if ((AbstractActionManager && AbstractActionManager.HasTriggers) || this._checkForPicking() || scene.onPointerUp) {
                        this._initActionManager(null, clickInfo);
                    }
                }
                if (!pickResult) {
                    pickResult = this._currentPickResult;
                }

                this._processPointerUp(pickResult, evt, clickInfo, pickInfoFactory);

                this._previousPickResult = this._currentPickResult;

                if (this._swipeButtonPressed === evt.button) {
                    this._isSwiping = false;
                    this._swipeButtonPressed = -1;
                }
            });
        };

        this._onKeyDown = (evt: IKeyboardEvent) => {
            const type = KeyboardEventTypes.KEYDOWN;
            if (scene.onPreKeyboardObservable.hasObservers()) {
                const pi = new KeyboardInfoPre(type, evt);
                scene.onPreKeyboardObservable.notifyObservers(pi, type);
                if (pi.skipOnKeyboardObservable) {
                    return;
                }
            }

            if (scene.onKeyboardObservable.hasObservers()) {
                const pi = new KeyboardInfo(type, evt);
                scene.onKeyboardObservable.notifyObservers(pi, type);
            }

            if (scene.actionManager) {
                scene.actionManager.processTrigger(Constants.ACTION_OnKeyDownTrigger, ActionEvent.CreateNewFromScene(scene, evt));
            }
        };

        this._onKeyUp = (evt: IKeyboardEvent) => {
            const type = KeyboardEventTypes.KEYUP;
            if (scene.onPreKeyboardObservable.hasObservers()) {
                const pi = new KeyboardInfoPre(type, evt);
                scene.onPreKeyboardObservable.notifyObservers(pi, type);
                if (pi.skipOnKeyboardObservable) {
                    return;
                }
            }

            if (scene.onKeyboardObservable.hasObservers()) {
                const pi = new KeyboardInfo(type, evt);
                scene.onKeyboardObservable.notifyObservers(pi, type);
            }

            if (scene.actionManager) {
                scene.actionManager.processTrigger(Constants.ACTION_OnKeyUpTrigger, ActionEvent.CreateNewFromScene(scene, evt));
            }
        };

        // If a device connects that we can handle, wire up the observable
        this._deviceSourceManager.onDeviceConnectedObservable.add((deviceSource) => {
            if (deviceSource.deviceType === DeviceType.Mouse) {
                deviceSource.onInputChangedObservable.add((eventData) => {
                    this._originMouseEvent = eventData;
                    if (
                        eventData.inputIndex === PointerInput.LeftClick ||
                        eventData.inputIndex === PointerInput.MiddleClick ||
                        eventData.inputIndex === PointerInput.RightClick ||
                        eventData.inputIndex === PointerInput.BrowserBack ||
                        eventData.inputIndex === PointerInput.BrowserForward
                    ) {
                        if (attachDown && deviceSource.getInput(eventData.inputIndex) === 1) {
                            this._onPointerDown(eventData);
                        } else if (attachUp && deviceSource.getInput(eventData.inputIndex) === 0) {
                            this._onPointerUp(eventData);
                        }
                    } else if (attachMove) {
                        if (eventData.inputIndex === PointerInput.Move) {
                            this._onPointerMove(eventData);
                        } else if (
                            eventData.inputIndex === PointerInput.MouseWheelX ||
                            eventData.inputIndex === PointerInput.MouseWheelY ||
                            eventData.inputIndex === PointerInput.MouseWheelZ
                        ) {
                            this._onPointerMove(eventData);
                        }
                    }
                });
            } else if (deviceSource.deviceType === DeviceType.Touch) {
                deviceSource.onInputChangedObservable.add((eventData) => {
                    if (eventData.inputIndex === PointerInput.LeftClick) {
                        if (attachDown && deviceSource.getInput(eventData.inputIndex) === 1) {
                            this._onPointerDown(eventData);
                            if (this._activePointerIdsCount > 1) {
                                this._isMultiTouchGesture = true;
                            }
                        } else if (attachUp && deviceSource.getInput(eventData.inputIndex) === 0) {
                            this._onPointerUp(eventData);
                            if (this._activePointerIdsCount === 0) {
                                this._isMultiTouchGesture = false;
                            }
                        }
                    }

                    if (attachMove && eventData.inputIndex === PointerInput.Move) {
                        this._onPointerMove(eventData);
                    }
                });
            } else if (deviceSource.deviceType === DeviceType.Keyboard) {
                deviceSource.onInputChangedObservable.add((eventData) => {
                    if (eventData.type === "keydown") {
                        this._onKeyDown(eventData);
                    } else if (eventData.type === "keyup") {
                        this._onKeyUp(eventData);
                    }
                });
            }
        });

        this._alreadyAttached = true;
    }

    /**
     * Detaches all event handlers
     */
    public detachControl() {
        if (this._alreadyAttached) {
            this._deviceSourceManager!.dispose();
            this._deviceSourceManager = null;

            // Cursor (an OffscreenCanvas has no style)
            if (this._alreadyAttachedTo?.style && !this._scene.doNotHandleCursors) {
                this._alreadyAttachedTo.style.cursor = this._scene.defaultCursor;
            }

            this._alreadyAttached = false;
            this._alreadyAttachedTo = null;
            this._latestPointerMoveEvents.clear();
        }
    }

    /**
     * Set the value of meshUnderPointer for a given pointerId
     * @param mesh - defines the mesh to use
     * @param pointerId - optional pointer id when using more than one pointer. Defaults to 0
     * @param pickResult - optional pickingInfo data used to find mesh
     * @param evt - optional pointer event
     */
    public setPointerOverMesh(mesh: Nullable<AbstractMesh>, pointerId: number = 0, pickResult?: Nullable<PickingInfo>, evt?: IPointerEvent): void {
        if (this._activeMoveDepth > 0) {
            this._markActiveMovesSceneMeshUpdated(pointerId);
        }
        if (this._meshUnderPointerId[pointerId] === mesh && (!mesh || !mesh._internalAbstractMeshDataInfo._pointerOverDisableMeshTesting)) {
            return;
        }

        const underPointerMesh = this._meshUnderPointerId[pointerId];

        let actionManager: Nullable<AbstractActionManager>;
        if (underPointerMesh && this._exitingPointerOverMesh[pointerId] !== underPointerMesh) {
            actionManager = underPointerMesh._getActionManagerForTrigger(Constants.ACTION_OnPointerOutTrigger);
            if (actionManager) {
                const previousExiting = this._exitingPointerOverMesh[pointerId];
                this._exitingPointerOverMesh[pointerId] = underPointerMesh;
                try {
                    actionManager.processTrigger(Constants.ACTION_OnPointerOutTrigger, new ActionEvent(underPointerMesh, this._pointerX, this._pointerY, mesh, evt, { pointerId }));
                } catch (error) {
                    if (this._meshUnderPointerId[pointerId] === underPointerMesh) {
                        delete this._meshUnderPointerId[pointerId];
                        if (this._pointerOverMesh === underPointerMesh) {
                            this._pointerOverMesh = null;
                        }
                        if (this._scene.onMeshUnderPointerUpdatedObservable.hasObservers()) {
                            try {
                                this._scene.onMeshUnderPointerUpdatedObservable.notifyObservers({
                                    mesh: null,
                                    pointerId,
                                });
                            } catch {
                                // Preserve the original pointer-out action error.
                            }
                        }
                    }
                    throw error;
                } finally {
                    if (previousExiting) {
                        this._exitingPointerOverMesh[pointerId] = previousExiting;
                    } else {
                        delete this._exitingPointerOverMesh[pointerId];
                    }
                }
            }
        }

        if (mesh) {
            this._meshUnderPointerId[pointerId] = mesh;
            this._pointerOverMesh = mesh;

            actionManager = mesh._getActionManagerForTrigger(Constants.ACTION_OnPointerOverTrigger);
            if (actionManager) {
                actionManager.processTrigger(Constants.ACTION_OnPointerOverTrigger, new ActionEvent(mesh, this._pointerX, this._pointerY, mesh, evt, { pointerId, pickResult }));
            }
        } else if (underPointerMesh && this._meshUnderPointerId[pointerId] !== underPointerMesh) {
            // A reentrant pointer-out action already cleared or replaced the hovered mesh for this pointer; preserve it.
            return;
        } else {
            delete this._meshUnderPointerId[pointerId];
            this._pointerOverMesh = null;
        }
        // if we reached this point, meshUnderPointerId has been updated. We need to notify observers that are registered.
        if (this._scene.onMeshUnderPointerUpdatedObservable.hasObservers()) {
            this._scene.onMeshUnderPointerUpdatedObservable.notifyObservers({
                mesh,
                pointerId,
            });
        }
    }

    /**
     * Gets the mesh under the pointer
     * @returns a Mesh or null if no mesh is under the pointer
     */
    public getPointerOverMesh(): Nullable<AbstractMesh> {
        return this.meshUnderPointer;
    }

    /**
     * @param mesh - Mesh to invalidate
     * @internal
     */
    public _invalidateMesh(mesh: AbstractMesh) {
        if (this._pointerOverMesh === mesh) {
            this._pointerOverMesh = null;
        }
        if (this._pickedDownMesh === mesh) {
            this._pickedDownMesh = null;
        }
        if (this._pickedUpMesh === mesh) {
            this._pickedUpMesh = null;
        }
        for (let index = 0; index < this._cancelingPressedMeshes.length; index++) {
            if (this._cancelingPressedMeshes[index] === mesh) {
                this._cancelingPressedMeshes[index] = null;
            }
        }
        if (this._simulatedPressedMeshes.size) {
            // A press on the mesh goes on, on nothing.
            for (const [pointerId, pressedMesh] of this._simulatedPressedMeshes) {
                if (pressedMesh === mesh) {
                    this._simulatedPressedMeshes.set(pointerId, null);
                }
            }
        }
        for (const pointerId in this._meshUnderPointerId) {
            if (this._meshUnderPointerId[pointerId] === mesh) {
                delete this._meshUnderPointerId[pointerId];
            }
        }
    }
}
