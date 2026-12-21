/** This file must only contain pure code and pure imports */

import { Camera } from "../Cameras/camera.pure";
import { type AbstractEngine } from "../Engines/abstractEngine.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh.pure";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { SceneComponentConstants, type ISceneSerializableComponent } from "../sceneComponent";

import { EngineStore } from "../Engines/engineStore";
import { type IAssetContainer } from "core/IAssetContainer";
import { type Scene } from "../scene.pure";
import { type EffectLayer } from "./effectLayer";
import { type AssetContainer } from "../assetContainer";
import { AddParser } from "core/Loading/Plugins/babylonFileParser.function";

/**
 * Defines the layer scene component responsible to manage any effect layers
 * in a given scene.
 */
export class EffectLayerSceneComponent implements ISceneSerializableComponent {
    /**
     * The component name helpful to identify the component in the list of scene components.
     */
    public readonly name = SceneComponentConstants.NAME_EFFECTLAYER;

    /**
     * The scene the component belongs to.
     */
    public scene: Scene;

    private _engine: AbstractEngine;
    private _renderEffects = false;
    private _needStencil = false;
    private _previousStencilState = false;

    /**
     * Creates a new instance of the component for the given scene
     * @param scene Defines the scene to register the component in
     */
    constructor(scene?: Scene) {
        this.scene = scene || <Scene>EngineStore.LastCreatedScene;
        if (!this.scene) {
            return;
        }
        this._engine = this.scene.getEngine();
    }

    /**
     * Registers the component in a given scene
     */
    public register(): void {
        this.scene._isReadyForMeshStage.registerStep(SceneComponentConstants.STEP_ISREADYFORMESH_EFFECTLAYER, this, this._isReadyForMesh);

        this.scene._cameraDrawRenderTargetStage.registerStep(SceneComponentConstants.STEP_CAMERADRAWRENDERTARGET_EFFECTLAYER, this, this._renderMainTexture);

        this.scene._beforeCameraDrawStage.registerStep(SceneComponentConstants.STEP_BEFORECAMERADRAW_EFFECTLAYER, this, this._setStencil);

        this.scene._afterRenderingGroupDrawStage.registerStep(SceneComponentConstants.STEP_AFTERRENDERINGGROUPDRAW_EFFECTLAYER_DRAW, this, this._drawRenderingGroup);

        this.scene._afterCameraDrawStage.registerStep(SceneComponentConstants.STEP_AFTERCAMERADRAW_EFFECTLAYER, this, this._setStencilBack);
        this.scene._afterCameraDrawStage.registerStep(SceneComponentConstants.STEP_AFTERCAMERADRAW_EFFECTLAYER_DRAW, this, this._drawCamera);
    }

    /**
     * Rebuilds the elements related to this component in case of
     * context lost for instance.
     */
    public rebuild(): void {
        const layers = this.scene.effectLayers;
        for (const effectLayer of layers) {
            effectLayer._rebuild();
        }
    }

    /**
     * Serializes the component data to the specified json object
     * @param serializationObject The object to serialize to
     */
    public serialize(serializationObject: any): void {
        // Effect layers
        serializationObject.effectLayers = [];

        const layers = this.scene.effectLayers;
        for (const effectLayer of layers) {
            if (effectLayer.serialize) {
                serializationObject.effectLayers.push(effectLayer.serialize());
            }
        }
    }

    /**
     * Adds all the elements from the container to the scene
     * @param container the container holding the elements
     */
    public addFromContainer(container: IAssetContainer): void {
        if (!container.effectLayers) {
            return;
        }
        for (const o of container.effectLayers) {
            this.scene.addEffectLayer(o);
        }
    }

    /**
     * Removes all the elements in the container from the scene
     * @param container contains the elements to remove
     * @param dispose if the removed element should be disposed (default: false)
     */
    public removeFromContainer(container: IAssetContainer, dispose?: boolean): void {
        if (!container.effectLayers) {
            return;
        }
        for (const o of container.effectLayers) {
            this.scene.removeEffectLayer(o);
            if (dispose) {
                o.dispose();
            }
        }
    }

    /**
     * Disposes the component and the associated resources.
     */
    public dispose(): void {
        const layers = this.scene.effectLayers;
        while (layers.length) {
            layers[0].dispose();
        }
    }

    private _isReadyForMesh(mesh: AbstractMesh, hardwareInstancedRendering: boolean): boolean {
        const currentRenderPassId = this._engine.currentRenderPassId;
        const layers = this.scene.effectLayers;
        for (const layer of layers) {
            if (!layer.hasMesh(mesh)) {
                continue;
            }

            const renderTarget = <RenderTargetTexture>(<any>layer)._mainTexture;
            this._engine.currentRenderPassId = renderTarget.renderPassId;

            for (const subMesh of mesh.subMeshes) {
                if (!layer.isReady(subMesh, hardwareInstancedRendering)) {
                    this._engine.currentRenderPassId = currentRenderPassId;
                    return false;
                }
            }
        }
        this._engine.currentRenderPassId = currentRenderPassId;
        return true;
    }

    private _isLayerEligibleForCamera(effectLayer: EffectLayer, camera: Camera, isMultiview: boolean): boolean {
        if (!effectLayer.shouldRender()) {
            return false;
        }
        if (isMultiview && !effectLayer._supportsMultiview()) {
            return false;
        }
        if (!effectLayer.camera) {
            return true;
        }
        if (effectLayer.camera.cameraRigMode === Camera.RIG_MODE_NONE) {
            return camera === effectLayer.camera;
        }
        return effectLayer.camera._rigCameras.indexOf(camera) > -1 || (isMultiview && camera === effectLayer.camera);
    }

    private _renderMainTexture(camera: Camera): boolean {
        this._renderEffects = false;
        this._needStencil = false;

        let needRebind = false;

        const layers = this.scene.effectLayers;
        if (layers && layers.length > 0) {
            this._previousStencilState = this._engine.getStencilBuffer();
            const isMultiview = !!(camera.outputRenderTarget && camera.outputRenderTarget.getViewCount() > 1 && camera._rigCameras.length >= 2);
            for (const effectLayer of layers) {
                if (this._isLayerEligibleForCamera(effectLayer, camera, isMultiview)) {
                    this._renderEffects = true;
                    this._needStencil = this._needStencil || effectLayer.needStencil();

                    const renderTarget = <RenderTargetTexture>(<any>effectLayer)._mainTexture;
                    const shouldRender = renderTarget._shouldRender();
                    const forceCapture = effectLayer._needsCaptureForCamera(camera, isMultiview);
                    if (shouldRender || forceCapture) {
                        if (isMultiview) {
                            effectLayer._renderMultiviewMainTexture(camera);
                        } else {
                            effectLayer._beforeMonoCapture(camera);
                            this.scene.incrementRenderId();
                            renderTarget.render(false, false);
                        }
                        needRebind = true;
                    }
                }
            }

            this.scene.incrementRenderId();
        }

        return needRebind;
    }

    private _setStencil() {
        // Activate effect Layer stencil
        if (this._needStencil) {
            this._engine.setStencilBuffer(true);
        }
    }

    private _setStencilBack() {
        // Restore effect Layer stencil
        if (this._needStencil) {
            this._engine.setStencilBuffer(this._previousStencilState);
        }
    }

    private _draw(renderingGroupId: number): void {
        if (this._renderEffects) {
            this._engine.setDepthBuffer(false);

            const activeCamera = this.scene.activeCamera;
            const currentRT = this._engine._currentRenderTarget;
            const isMultiview = currentRT
                ? !!(currentRT.texture?.isMultiview || (currentRT as { _colorTextureArray?: unknown })._colorTextureArray)
                : !!(activeCamera?.outputRenderTarget && activeCamera.outputRenderTarget.getViewCount() > 1);

            const layers = this.scene.effectLayers;
            for (let i = 0; i < layers.length; i++) {
                const effectLayer = layers[i];
                if (effectLayer.renderingGroupId === renderingGroupId) {
                    if (isMultiview) {
                        if (activeCamera && this._isLayerEligibleForCamera(effectLayer, activeCamera, true)) {
                            effectLayer.render();
                        }
                    } else if (effectLayer.shouldRender()) {
                        effectLayer.render();
                    }
                }
            }
            this._engine.setDepthBuffer(true);
        }
    }

    private _drawCamera(): void {
        if (this._renderEffects) {
            this._draw(-1);
        }
    }
    private _drawRenderingGroup(index: number): void {
        if (!this.scene._isInIntermediateRendering() && this._renderEffects) {
            this._draw(index);
        }
    }
}

let _Registered = false;
/**
 * Register side effects for effectLayerSceneComponent.
 * Safe to call multiple times; only the first call has an effect.
 * @param effectLayerClass The EffectLayer class to register the component for
 */
export function RegisterEffectLayerSceneComponent(effectLayerClass: typeof EffectLayer): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    // Adds the parser to the scene parsers.
    AddParser(SceneComponentConstants.NAME_EFFECTLAYER, (parsedData: any, scene: Scene, container: AssetContainer, rootUrl: string) => {
        if (parsedData.effectLayers) {
            if (!container.effectLayers) {
                container.effectLayers = [] as EffectLayer[];
            }

            for (let index = 0; index < parsedData.effectLayers.length; index++) {
                const effectLayer = effectLayerClass.Parse(parsedData.effectLayers[index], scene, rootUrl);
                container.effectLayers.push(effectLayer);
            }
        }
    });

    effectLayerClass._SceneComponentInitialization = (scene: Scene) => {
        let component = scene._getComponent(SceneComponentConstants.NAME_EFFECTLAYER) as EffectLayerSceneComponent;
        if (!component) {
            component = new EffectLayerSceneComponent(scene);
            scene._addComponent(component);
        }
    };
}
