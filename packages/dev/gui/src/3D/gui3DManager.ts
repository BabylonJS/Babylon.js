/* eslint-disable @typescript-eslint/naming-convention */
import { type Nullable } from "core/types";
import { type Observer, Observable } from "core/Misc/observable";
import { Vector3 } from "core/Maths/math.vector.pure";
import { type PointerInfo, type PointerInfoBase, PointerEventTypes } from "core/Events/pointerEvents";
import { type Material } from "core/Materials/material";
import { HemisphericLight } from "core/Lights/hemisphericLight.pure";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { EngineStore } from "core/Engines/engineStore";
import { type IDisposable, type Scene } from "core/scene";

import { Container3D } from "./controls/container3D";
import { type Control3D } from "./controls/control3D";
import { type IPointerEvent } from "core/Events/deviceInputEvents";

/**
 * Class used to manage 3D user interface
 * @see https://doc.babylonjs.com/features/featuresDeepDive/gui/gui3D
 */
export class GUI3DManager implements IDisposable {
    private _scene: Scene;
    private _sceneDisposeObserver: Nullable<Observer<Scene>>;
    private _utilityLayer: Nullable<UtilityLayerRenderer>;
    private _rootContainer: Container3D;
    private _pointerObserver: Nullable<Observer<PointerInfo>>;
    private _pointerOutObserver: Nullable<Observer<number>>;
    private _simulatedPointerOutObserver: Nullable<Observer<number>> = null;
    private _customControlScaling = 1.0;
    /** @internal */
    public _lastPickedControl: Control3D;
    /** @internal */
    public _lastControlOver: { [pointerId: number]: Control3D } = {};
    /** @internal */
    public _lastControlOverGeneration: { [pointerId: number]: number } = {};
    /** @internal */
    public _nextControlOverGeneration = 0;
    /** @internal */
    public _lastControlDown: { [pointerId: number]: Control3D } = {};
    /**
     * Set by a control that takes the pointer's press for the pointer up being picked (see Control3D._processObservables).
     * @internal
     */
    public _pointerUpTookPress = false;

    protected static MRTK_REALISTIC_SCALING: number = 0.032;

    /**
     * Observable raised when the point picked by the pointer events changed
     */
    public onPickedPointChangedObservable = new Observable<Nullable<Vector3>>();

    /**
     * Observable raised when a picking happens
     */
    public onPickingObservable = new Observable<Nullable<AbstractMesh>>();

    // Shared resources
    /** @internal */
    public _sharedMaterials: { [key: string]: Material } = {};

    /** @internal */
    public _touchSharedMaterials: { [key: string]: Material } = {};

    /** Gets the hosting scene */
    public get scene(): Scene {
        return this._scene;
    }

    /** Gets associated utility layer */
    public get utilityLayer(): Nullable<UtilityLayerRenderer> {
        return this._utilityLayer;
    }

    /** Gets the scaling for all UI elements owned by this manager */
    public get controlScaling() {
        return this._customControlScaling;
    }

    /** Sets the scaling adjustment for all UI elements owned by this manager */
    public set controlScaling(newScale: number) {
        if (this._customControlScaling !== newScale && newScale > 0) {
            const scaleRatio = newScale / this._customControlScaling;
            this._customControlScaling = newScale;

            for (const control of this._rootContainer.children) {
                control.scaling.scaleInPlace(scaleRatio);

                if (newScale !== 1) {
                    control._isScaledByManager = true;
                }
            }
        }
    }

    /** Gets if controls attached to this manager are realistically sized, based on the fact that 1 unit length is 1 meter */
    public get useRealisticScaling() {
        return this.controlScaling === GUI3DManager.MRTK_REALISTIC_SCALING;
    }

    /** Sets if controls attached to this manager are realistically sized, based on the fact that 1 unit length is 1 meter */
    public set useRealisticScaling(newValue: boolean) {
        this.controlScaling = newValue ? GUI3DManager.MRTK_REALISTIC_SCALING : 1;
    }

    /**
     * Creates a new GUI3DManager
     * @param scene
     */
    public constructor(scene?: Scene) {
        this._scene = scene || EngineStore.LastCreatedScene!;
        this._sceneDisposeObserver = this._scene.onDisposeObservable.add(() => {
            this._sceneDisposeObserver = null;
            this._utilityLayer = null;
            this.dispose();
        });

        this._utilityLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(this._scene);
        this._utilityLayer.onlyCheckPointerDownEvents = false;
        this._utilityLayer.pickUtilitySceneFirst = false;
        this._utilityLayer.mainSceneTrackerPredicate = (mesh: Nullable<AbstractMesh>) => {
            return mesh && mesh.reservedDataStore?.GUI3D?.control?._node;
        };

        // Root
        this._rootContainer = new Container3D("RootContainer");
        this._rootContainer._host = this;
        const utilityLayerScene = this._utilityLayer.utilityLayerScene;

        // Events
        this._pointerOutObserver = this._utilityLayer.onPointerOutObservable.add((pointerId, eventState) => {
            if (this._utilityLayer?._isSimulatedPointerOutEvent(eventState)) {
                // Pickless simulated pointer-out is handled once via _utilityLayer._onSimulatedPointerOutObservable so
                // public onPointerOutObservable subscribers throwing or setting skipNextObservers cannot block cleanup.
                return;
            }
            const pointerInfo = eventState.userInfo as Nullable<PointerInfoBase>;
            // The layer notifies this before it forwards the pointer event that moved the pointer out. If that event is the
            // pointer up of a canceled press, the control the pointer holds is released here: without a click or a toggle.
            this._handlePointerOut(pointerId, true, !(pointerInfo?.event as IPointerEvent | undefined)?._pressCanceled);
        });
        this._simulatedPointerOutObserver = this._utilityLayer._onSimulatedPointerOutObservable.add((pointerId, eventState) => {
            const maxGeneration = typeof eventState.userInfo === "number" ? eventState.userInfo : undefined;
            if (this._lastControlOver[pointerId]) {
                if (maxGeneration !== undefined) {
                    const controlGeneration = this._lastControlOverGeneration[pointerId];
                    if (controlGeneration !== undefined && controlGeneration >= maxGeneration) {
                        return;
                    }
                }
                this._handlePointerOut(pointerId, false);
            } else {
                delete this._lastControlOverGeneration[pointerId];
            }
        });

        this._pointerObserver = utilityLayerScene.onPointerObservable.add((pi) => {
            this._doPicking(pi);
        });

        // Scene
        this._utilityLayer.utilityLayerScene.autoClear = false;
        this._utilityLayer.utilityLayerScene.autoClearDepthAndStencil = false;
        new HemisphericLight("hemi", Vector3.Up(), this._utilityLayer.utilityLayerScene);
    }

    private _handlePointerOut(pointerId: number, isPointerUp: boolean, notifyClick = true) {
        const previousControlOver = this._lastControlOver[pointerId];
        delete this._lastControlOverGeneration[pointerId];
        if (previousControlOver) {
            delete this._lastControlOver[pointerId];
            previousControlOver._onPointerOut(previousControlOver, pointerId);
        }

        if (isPointerUp) {
            this._releaseLastControlDown(pointerId, notifyClick);
        }

        this.onPickedPointChangedObservable.notifyObservers(null);
    }

    /**
     * Releases the control a pointer holds down, if any, when its pointer up does not reach that control.
     * @param pointerId the pointer
     * @param notifyClick false for the pointer up of a canceled press: only that pointer lets go, without a click
     */
    private _releaseLastControlDown(pointerId: number, notifyClick: boolean) {
        const control = this._lastControlDown[pointerId];
        if (control) {
            // Forgotten before the control's observers run: a press one of them starts for this pointer is a new one
            delete this._lastControlDown[pointerId];
            if (notifyClick) {
                control.forcePointerUp();
            } else {
                control._cancelPointerDown(pointerId);
            }
        }
    }

    private _doPicking(pi: PointerInfo): boolean {
        if (!this._utilityLayer || !this._utilityLayer.shouldRender || !this._utilityLayer.utilityLayerScene.activeCamera) {
            return false;
        }

        const pointerEvent = <IPointerEvent>pi.event;

        const pointerId = pointerEvent.pointerId || 0;
        const buttonIndex = pointerEvent.button;
        // The pointer up of a canceled press (e.g. an XR session that ends with the trigger held) releases the control it
        // holds, but is not a click.
        const notifyClick = !pointerEvent._pressCanceled;

        const pickingInfo = pi.pickInfo;
        if (pickingInfo) {
            this.onPickingObservable.notifyObservers(pickingInfo.pickedMesh);
        }

        if (!pickingInfo || !pickingInfo.hit) {
            this._handlePointerOut(pointerId, pi.type === PointerEventTypes.POINTERUP, notifyClick);
            return false;
        }

        if (pickingInfo.pickedPoint) {
            this.onPickedPointChangedObservable.notifyObservers(pickingInfo.pickedPoint);
        }

        const control = <Control3D>pickingInfo.pickedMesh?.reservedDataStore?.GUI3D?.control;
        const hoverGenerationBeforeUp = this._lastControlOverGeneration[pointerId];
        // Whether the control took the pointer's press for this pointer up, before its observers ran (see
        // Control3D._processObservables): a press they start for this pointer is a new one, which stays down.
        const outerPointerUpTookPress = this._pointerUpTookPress;
        this._pointerUpTookPress = false;
        let pointerUpTookPress: boolean;
        try {
            if (!!control && !control._processObservables(pi.type, pickingInfo.pickedPoint!, pickingInfo.originMesh?.position || null, pointerId, buttonIndex, notifyClick)) {
                if (pi.type === PointerEventTypes.POINTERMOVE) {
                    if (this._lastControlOver[pointerId]) {
                        this._lastControlOver[pointerId]._onPointerOut(this._lastControlOver[pointerId], pointerId);
                    }

                    delete this._lastControlOver[pointerId];
                    delete this._lastControlOverGeneration[pointerId];
                }
            }
        } finally {
            pointerUpTookPress = this._pointerUpTookPress;
            this._pointerUpTookPress = outerPointerUpTookPress;
        }

        if (pi.type === PointerEventTypes.POINTERUP) {
            if (!pointerUpTookPress) {
                this._releaseLastControlDown(pointerEvent.pointerId, notifyClick);
            }

            if (
                (pointerEvent.pointerType === "touch" || (pointerEvent.pointerType === "xr" && this._scene.getEngine().hostInformation.isMobile)) &&
                this._lastControlOverGeneration[pointerId] === hoverGenerationBeforeUp &&
                !this._lastControlDown[pointerId]
            ) {
                this._handlePointerOut(pointerId, false);
            }
        }

        return true;
    }

    /**
     * Gets the root container
     */
    public get rootContainer(): Container3D {
        return this._rootContainer;
    }

    /**
     * Gets a boolean indicating if the given control is in the root child list
     * @param control defines the control to check
     * @returns true if the control is in the root child list
     */
    public containsControl(control: Control3D): boolean {
        return this._rootContainer.containsControl(control);
    }

    /**
     * Adds a control to the root child list
     * @param control defines the control to add
     * @returns the current manager
     */
    public addControl(control: Control3D): GUI3DManager {
        this._rootContainer.addControl(control);
        if (this._customControlScaling !== 1) {
            control.scaling.scaleInPlace(this._customControlScaling);
            control._isScaledByManager = true;
        }
        return this;
    }

    /**
     * Removes a control from the root child list
     * @param control defines the control to remove
     * @returns the current container
     */
    public removeControl(control: Control3D): GUI3DManager {
        this._rootContainer.removeControl(control);
        if (control._isScaledByManager) {
            control.scaling.scaleInPlace(1 / this._customControlScaling);
            control._isScaledByManager = false;
        }
        return this;
    }

    /**
     * Releases all associated resources
     */
    public dispose() {
        this._rootContainer.dispose();

        for (const materialName in this._sharedMaterials) {
            if (!Object.prototype.hasOwnProperty.call(this._sharedMaterials, materialName)) {
                continue;
            }

            this._sharedMaterials[materialName].dispose();
        }

        this._sharedMaterials = {};
        this._lastControlOver = {};
        this._lastControlOverGeneration = {};
        this._lastControlDown = {};

        for (const materialName in this._touchSharedMaterials) {
            if (!Object.prototype.hasOwnProperty.call(this._touchSharedMaterials, materialName)) {
                continue;
            }

            this._touchSharedMaterials[materialName].dispose();
        }

        this._touchSharedMaterials = {};

        if (this._pointerOutObserver && this._utilityLayer) {
            this._utilityLayer.onPointerOutObservable.remove(this._pointerOutObserver);
            this._pointerOutObserver = null;
        }
        if (this._simulatedPointerOutObserver && this._utilityLayer) {
            this._utilityLayer._onSimulatedPointerOutObservable.remove(this._simulatedPointerOutObserver);
            this._simulatedPointerOutObserver = null;
        }

        this.onPickedPointChangedObservable.clear();
        this.onPickingObservable.clear();

        const utilityLayerScene = this._utilityLayer ? this._utilityLayer.utilityLayerScene : null;

        if (utilityLayerScene) {
            if (this._pointerObserver) {
                utilityLayerScene.onPointerObservable.remove(this._pointerObserver);
                this._pointerObserver = null;
            }
        }
        if (this._scene) {
            if (this._sceneDisposeObserver) {
                this._scene.onDisposeObservable.remove(this._sceneDisposeObserver);
                this._sceneDisposeObserver = null;
            }
        }

        if (this._utilityLayer) {
            this._utilityLayer.dispose();
        }
    }
}
