import {
    type Nullable,
    type Immutable,
    type Camera,
    type Scene,
    type AbstractMesh,
    type SubMesh,
    type Material,
    type IParticleSystem,
    type InstancedMesh,
    type BoundingBox,
    type BoundingBoxRenderer,
    type AbstractEngine,
    type ClusteredLightContainer,
    type Mesh,
    type ISpriteManager,
} from "core/index";
import { UniformBuffer } from "../Materials/uniformBuffer";
import { AddSceneUboUniforms } from "../Materials/sceneUniformBuffer.functions";
import { Observable } from "../Misc/observable";
import { RenderingManager } from "../Rendering/renderingManager";
import { Constants } from "../Engines/constants";
import { _ObserveArray } from "../Misc/arrayTools";
import { _RetryWithInterval } from "../Misc/timingTools";
import { Logger } from "../Misc/logger";
import { SmartArray } from "../Misc/smartArray";
import { LightConstants } from "../Lights/lightConstants";

/**
 * Defines the options of the object renderer
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface ObjectRendererOptions {
    /** The number of passes the renderer will support (1 by default) */
    numPasses?: number;

    /** True (default) to not change the aspect ratio of the scene in the RTT */
    doNotChangeAspectRatio?: boolean;

    /** True to enable clustered lights (default: false) */
    enableClusteredLights?: boolean;
}

/**
 * A class that renders objects to the currently bound render target.
 * This class only renders objects, and is not concerned with the output texture or post-processing.
 */
export class ObjectRenderer {
    /**
     * Objects will only be rendered once which can be useful to improve performance if everything in your render is static for instance.
     */
    public static readonly REFRESHRATE_RENDER_ONCE: number = 0;
    /**
     * Objects will be rendered every frame and is recommended for dynamic contents.
     */
    public static readonly REFRESHRATE_RENDER_ONEVERYFRAME: number = 1;
    /**
     * Objects will be rendered every 2 frames which could be enough if your dynamic objects are not
     * the central point of your effect and can save a lot of performances.
     */
    public static readonly REFRESHRATE_RENDER_ONEVERYTWOFRAMES: number = 2;

    /**
     * Use this predicate to dynamically define the list of mesh you want to render.
     * If set, the renderList property will be overwritten.
     */
    public renderListPredicate: (AbstractMesh: AbstractMesh) => boolean;

    private _renderList: Nullable<Array<AbstractMesh>>;
    private _unObserveRenderList: Nullable<() => void> = null;

    /**
     * Use this list to define the list of mesh you want to render.
     */
    public get renderList(): Nullable<Array<AbstractMesh>> {
        return this._renderList;
    }

    public set renderList(value: Nullable<Array<AbstractMesh>>) {
        if (this._renderList === value) {
            return;
        }
        if (this._unObserveRenderList) {
            this._unObserveRenderList();
            this._unObserveRenderList = null;
        }

        if (value) {
            this._unObserveRenderList = _ObserveArray(value, this._renderListHasChanged);
        }

        this._renderList = value;
    }

    private _renderListHasChanged = (_functionName: string, previousLength: number) => {
        const newLength = this._renderList ? this._renderList.length : 0;
        if ((previousLength === 0 && newLength > 0) || newLength === 0) {
            for (const mesh of this._scene.meshes) {
                mesh._markSubMeshesAsLightDirty();
            }
        }
    };

    /**
     * Define the list of particle systems to render. If not provided, will render all the particle systems of the scene.
     * Note that the particle systems are rendered only if renderParticles is set to true.
     */
    public particleSystemList: Nullable<Array<IParticleSystem>> = null;

    /**
     * Define the list of sprite managers to render. If not provided, will render all the sprite managers of the scene.
     * An empty array will render no sprite managers.
     * Note that the sprite managers are rendered only if renderSprites is set to true.
     */
    public spriteManagerList: Nullable<Array<ISpriteManager>> = null;

    /**
     * Use this function to overload the renderList array at rendering time.
     * Return null to render with the current renderList, else return the list of meshes to use for rendering.
     * For 2DArray, layerOrFace is the index of the layer that is going to be rendered, else it is the faceIndex of
     * the cube (if the RTT is a cube, else layerOrFace=0).
     * The renderList passed to the function is the current render list (the one that will be used if the function returns null).
     * The length of this list is passed through renderListLength: don't use renderList.length directly because the array can
     * hold dummy elements!
     */
    public getCustomRenderList: Nullable<(layerOrFace: number, renderList: Nullable<Immutable<Array<AbstractMesh>>>, renderListLength: number) => Nullable<Array<AbstractMesh>>> =
        null;

    /**
     * Define if meshes should be rendered (default is true).
     */
    public renderMeshes = true;

    /**
     * Define if depth only meshes should be rendered (default is true). No effect if renderMeshes is false.
     */
    public renderDepthOnlyMeshes = true;

    /**
     * Define if opaque meshes should be rendered (default is true). No effect if renderMeshes is false.
     */
    public renderOpaqueMeshes = true;

    /**
     * Define if alpha test meshes should be rendered (default is true). No effect if renderMeshes is false.
     */
    public renderAlphaTestMeshes = true;

    /**
     * Define if transparent meshes should be rendered (default is true). No effect if renderMeshes is false.
     */
    public renderTransparentMeshes = true;

    /**
     * Custom render function for transparent submeshes.
     */
    public customRenderTransparentSubMeshes?: (transparentSubMeshes: SmartArray<SubMesh>) => void;

    /**
     * Define if particles should be rendered (default is true).
     */
    public renderParticles = true;

    /**
     * Define if sprites should be rendered (default is false).
     */
    public renderSprites = false;

    /**
     * Force checking the layerMask property even if a custom list of meshes is provided (ie. if renderList is not undefined)
     */
    public forceLayerMaskCheck = false;

    /**
     * Enables the rendering of bounding boxes for meshes (still subject to Mesh.showBoundingBox or scene.forceShowBoundingBoxes). Default is false.
     */
    public enableBoundingBoxRendering = false;

    /**
     * Enables the rendering of outline/overlay for meshes (still subject to Mesh.renderOutline/Mesh.renderOverlay). Default is true.
     */
    public enableOutlineRendering = true;

    /**
     * Define the camera used to render the objects.
     */
    public activeCamera: Nullable<Camera>;

    /**
     * Define the camera used to calculate the LOD of the objects.
     * If not defined, activeCamera will be used. If not defined nor activeCamera, scene's active camera will be used
     * (the camera of the rig, for the camera of an eye of a rig: both eyes see the same level).
     */
    public cameraForLOD: Nullable<Camera>;

    private _disableImageProcessing = false;
    /**
     * If true, the object renderer will render all objects without any image processing applied.
     * If false (default value), the renderer will use the current setting of the scene's image processing configuration.
     */
    public get disableImageProcessing() {
        return this._disableImageProcessing;
    }

    public set disableImageProcessing(value: boolean) {
        if (value === this._disableImageProcessing) {
            return;
        }

        this._disableImageProcessing = value;
        this._scene.markAllMaterialsAsDirty(Constants.MATERIAL_ImageProcessingDirtyFlag);
    }

    /**
     * If true, the object renderer will not set the view/projection/transformation matrices for the active camera (default: false).
     * By default, the view/projection/transformation matrices are set from the active camera (either ObjectRenderer.activeCamera or scene.activeCamera).
     * Sets this property to true if you want to define your own transformation matrices (use the onInitRenderingObservable observable
     * to set your own matrices, to be sure they will be correctly taken into account)
     */
    public dontSetTransformationMatrix = false;

    private _disableDepthPrePass = false;
    /**
     * Specifies to disable depth pre-pass if true (default: false)
     */
    public get disableDepthPrePass() {
        return this._disableDepthPrePass;
    }

    public set disableDepthPrePass(value: boolean) {
        this._disableDepthPrePass = value;
        this._renderingManager.disableDepthPrePass = value;
    }

    /**
     * Override the mesh isReady function with your own one.
     */
    public customIsReadyFunction: (mesh: AbstractMesh, refreshRate: number, preWarm?: boolean) => boolean;

    /**
     * Override the render function with your own one.
     */
    public customRenderFunction: (
        opaqueSubMeshes: SmartArray<SubMesh>,
        alphaTestSubMeshes: SmartArray<SubMesh>,
        transparentSubMeshes: SmartArray<SubMesh>,
        depthOnlySubMeshes: SmartArray<SubMesh>,
        beforeTransparents?: () => void
    ) => void;

    /**
     * An event triggered before rendering the objects.
     * Note: This observable is also triggered during readiness checks (e.g. when calling scene.isReady()),
     * in which case the render target is not bound to the output. Observers should avoid performing
     * GPU state changes (such as clearing or modifying the framebuffer) unless the render target is actually bound.
     */
    public readonly onBeforeRenderObservable = new Observable<number>();

    /**
     * An event triggered after rendering the objects.
     * Note: This observable is also triggered during readiness checks (e.g. when calling scene.isReady()),
     * in which case the render target is not bound to the output. Observers should avoid performing
     * GPU state changes (such as clearing or modifying the framebuffer) unless the render target is actually bound.
     */
    public readonly onAfterRenderObservable = new Observable<number>();

    /**
     * An event triggered before the rendering group is processed
     */
    public readonly onBeforeRenderingManagerRenderObservable = new Observable<number>();

    /**
     * An event triggered after the rendering group is processed
     */
    public readonly onAfterRenderingManagerRenderObservable = new Observable<number>();

    /**
     * An event triggered when initRender is called
     */
    public readonly onInitRenderingObservable = new Observable<ObjectRenderer>();

    /**
     * An event triggered when finishRender is called
     */
    public readonly onFinishRenderingObservable = new Observable<ObjectRenderer>();

    /**
     * An event triggered when fast path rendering is used
     */
    public readonly onFastPathRenderObservable = new Observable<number>();

    protected _engine: AbstractEngine;
    protected _scene: Scene;
    protected _renderingManager: RenderingManager;
    /** @internal */
    public _waitingRenderList?: string[];
    protected _currentRefreshId = -1;
    protected _refreshRate = 1;
    /**
     * From a shouldRender() that returned true to the end of that rendering (finishRender): a rendering its scheduler asked for (the
     * scene's frame, the frame graph), which asks again in the next frames
     * @internal
     */
    public _renderScheduled = false;
    protected _currentApplyByPostProcessSetting = false;
    /**
     * Whether the rendering in progress (from prepareRenderList to finishRender) forced the image processing of the scene to be applied by
     * post-process (disableImageProcessing): finishRender restores the setting saved then
     * @internal
     */
    public _imageProcessingDisabledForPass = false;
    /**
     * The setting of the scene that the rendering in progress forced (disableImageProcessing) and restores in finishRender, or null if it does not
     * force it
     * @internal
     */
    public get _applyByPostProcessOutsidePass(): Nullable<boolean> {
        return this._imageProcessingDisabledForPass ? this._currentApplyByPostProcessSetting : null;
    }
    protected _activeMeshes = new SmartArray<AbstractMesh>(256);
    protected _activeBoundingBoxes = new SmartArray<BoundingBox>(32);
    protected _useUBO: boolean;
    protected _sceneUBOs: UniformBuffer[]; // It's an array because we may need multiple ubos per frame if the object renderer is used several times in a frame (e.g. for rigged cameras)
    protected _sceneUBOIsMultiview: boolean[]; // Parallel array caching the multiview state per UBO slot — avoids getUniformNames().indexOf() in the hot path
    protected _currentSceneUBO: UniformBuffer;
    protected _currentFrameId = -1;
    protected _currentSceneUBOIndex = 0;

    /**
     * The options used by the object renderer
     */
    public options: Required<ObjectRendererOptions>;

    private _name: string;
    /**
     * Friendly name of the object renderer
     */
    public get name() {
        return this._name;
    }

    public set name(value: string) {
        if (this._name === value) {
            return;
        }

        this._name = value;
        if (this._sceneUBOs) {
            for (let i = 0; i < this._sceneUBOs.length; ++i) {
                this._sceneUBOs[i].name = `Scene ubo #${i} for ${this.name}`;
            }
        }

        if (!this._scene) {
            return;
        }

        for (let i = 0; i < this._renderPassIds.length; ++i) {
            const renderPassId = this._renderPassIds[i];
            this._engine._renderPassNames[renderPassId] = `${this._name}#${i}`;
        }
    }

    /**
     * Current render pass id. Note it can change over the rendering as there's a separate id for each face of a cube / each layer of an array layer!
     */
    public renderPassId: number;
    private readonly _renderPassIds: number[];
    /**
     * Gets the render pass ids used by the object renderer.
     */
    public get renderPassIds(): readonly number[] {
        return this._renderPassIds;
    }

    /**
     * Gets the current value of the refreshId counter
     */
    public get currentRefreshId() {
        return this._currentRefreshId;
    }

    /**
     * Gets the array of active meshes
     * @returns an array of AbstractMesh
     */
    public getActiveMeshes(): SmartArray<AbstractMesh> {
        return this._activeMeshes;
    }

    /**
     * Sets a specific material to be used to render a mesh/a list of meshes with this object renderer
     * @param mesh mesh or array of meshes
     * @param material material or array of materials to use for this render pass. If undefined is passed, no specific material will be used but the regular material instead (mesh.material). It's possible to provide an array of materials to use a different material for each rendering pass.
     */
    public setMaterialForRendering(mesh: AbstractMesh | AbstractMesh[], material?: Material | Material[]): void {
        let meshes;
        if (!Array.isArray(mesh)) {
            meshes = [mesh];
        } else {
            meshes = mesh;
        }
        for (let j = 0; j < meshes.length; ++j) {
            for (let i = 0; i < this.options.numPasses; ++i) {
                let mesh = meshes[j];
                if (meshes[j].isAnInstance) {
                    mesh = (meshes[j] as InstancedMesh).sourceMesh;
                }
                mesh.setMaterialForRenderPass(this._renderPassIds[i], material !== undefined ? (Array.isArray(material) ? material[i] : material) : undefined);
            }
        }
    }

    /** @internal */
    public _isFrozen = false;

    // the count of the bit of the rendering manager (scene._releasedSubMeshCounts) when its queues were last filled or completed
    private _releasedSubMeshCount = 0;
    private _frozenDerivedStateDirty = false;

    /** @internal */
    public _freezeActiveMeshesCancel: Nullable<() => void> = null;

    /** @internal */
    public _freezeActiveMeshes(freezeMeshes: boolean) {
        this._freezeActiveMeshesCancel = _RetryWithInterval(
            () => {
                return this._checkReadiness();
            },
            () => {
                this._freezeActiveMeshesCancel = null;
                if (!this._isFrozen) {
                    // the evaluation records the mesh it draws for each mesh it activates (see RenderingManager._freezeQueues)
                    this._renderingManager._recordsEvaluation = true;
                    // a render of its own: the instances it activates are not added to those the last frame registered
                    // (Mesh._registerInstanceForRenderId), while sibling frame-graph renderers freezing together share
                    // the same fresh renderId so mono-storage meshes (WebGL2) keep instances from every camera's renderer.
                    const freezeRenderId = this._scene._frameGraphFreezeRenderId;
                    if (freezeRenderId === -1 || this._scene.getRenderId() !== freezeRenderId) {
                        this._scene.incrementRenderId();
                        if (this._scene.frameGraph) {
                            this._scene._frameGraphFreezeRenderId = this._scene.getRenderId();
                        }
                    }
                    try {
                        this._prepareRenderingManager(0, true);
                    } catch (e) {
                        this._renderingManager._unfreezeQueues();
                        throw e;
                    }
                    this._renderingManager._freezeQueues(this._activeMeshes);
                    this._isFrozen = true;
                }
                if (freezeMeshes) {
                    for (let index = 0; index < this._activeMeshes.length; index++) {
                        this._activeMeshes.data[index]._freeze();
                    }
                }
            },
            (err, isTimeout) => {
                this._freezeActiveMeshesCancel = null;
                if (!isTimeout) {
                    Logger.Error("ObjectRenderer: An unexpected error occurred while waiting for the renderer to be ready.");
                    if (err) {
                        Logger.Error(err);
                        if (err.stack) {
                            Logger.Error(err.stack);
                        }
                    }
                } else {
                    Logger.Error(`ObjectRenderer: Timeout while waiting for the renderer to be ready.`);
                    if (err) {
                        Logger.Error(err);
                    }
                }
            }
        );
    }

    /** @internal */
    public _unfreezeActiveMeshes() {
        this._freezeActiveMeshesCancel?.();
        this._freezeActiveMeshesCancel = null;
        for (let index = 0; index < this._activeMeshes.length; index++) {
            this._activeMeshes.data[index]._unFreeze();
        }
        this._renderingManager._unfreezeQueues();
        this._frozenDerivedStateDirty = false;
        this._isFrozen = false;
    }

    /**
     * Instantiates an object renderer.
     * @param name The friendly name of the object renderer
     * @param scene The scene the renderer belongs to
     * @param options The options used to create the renderer (optional)
     */
    constructor(name: string, scene: Scene, options?: ObjectRendererOptions) {
        this.name = name;
        this._scene = scene;
        this._engine = this._scene.getEngine();
        this._useUBO = this._engine.supportsUniformBuffers;

        this.renderList = [] as AbstractMesh[];
        this._renderPassIds = [];

        this.options = {
            numPasses: 1,
            doNotChangeAspectRatio: true,
            enableClusteredLights: false,
            ...options,
        };

        this._createRenderPassId();

        this.renderPassId = this._renderPassIds[0];

        // Rendering groups
        this._renderingManager = new RenderingManager(scene);
        this._renderingManager._useSceneAutoClearSetup = true;

        if (this.options.enableClusteredLights) {
            this.onInitRenderingObservable.add(() => {
                for (const light of this._scene.lights) {
                    if (light.getTypeID() === LightConstants.LIGHTTYPEID_CLUSTERED_CONTAINER && (light as ClusteredLightContainer).isSupported) {
                        (light as ClusteredLightContainer)._updateBatches(this.activeCamera).render();
                    }
                }
            });
        }

        this._scene.addObjectRenderer(this);
    }

    private _releaseRenderPassId(): void {
        for (let i = 0; i < this.options.numPasses; ++i) {
            this._engine.releaseRenderPassId(this._renderPassIds[i]);
        }
        this._renderPassIds.length = 0;
    }

    private _createRenderPassId(): void {
        this._releaseRenderPassId();

        for (let i = 0; i < this.options.numPasses; ++i) {
            this._renderPassIds[i] = this._engine.createRenderPassId(`${this.name}#${i}`);
        }
    }

    private _createSceneUBO(name: string, isMultiview: boolean): UniformBuffer {
        const engine = this._scene.getEngine();
        const ubo = new UniformBuffer(engine, undefined, isMultiview, name, undefined, false);
        // the temporal data of the view is for WGSL shaders (see Scene.finalizeSceneUbo)
        AddSceneUboUniforms(ubo, isMultiview, engine.isWebGPU);
        return ubo;
    }

    private _getSceneUBO(camera: Nullable<Camera>): UniformBuffer {
        if (this._currentFrameId !== this._engine.frameId) {
            this._currentSceneUBOIndex = 0;
            this._currentFrameId = this._engine.frameId;
        }

        if (!this._sceneUBOs) {
            this._sceneUBOs = [];
            this._sceneUBOIsMultiview = [];
        }

        // the layout the materials are compiled for: multiview when the camera of the pass renders both eyes at once (see PrepareDefinesForMultiview)
        const output = camera?.outputRenderTarget;
        const isMultiview = !!output && output.getViewCount() > 1;

        // Check if we have enough UBOs or if the current one is compatible
        if (this._currentSceneUBOIndex >= this._sceneUBOs.length) {
            const index = this._sceneUBOs.length;
            this._sceneUBOs.push(this._createSceneUBO(`Scene ubo #${index} for ${this.name}`, isMultiview));
            this._sceneUBOIsMultiview.push(isMultiview);
        } else if (this._sceneUBOIsMultiview[this._currentSceneUBOIndex] !== isMultiview) {
            // Layout mismatch, recreate
            this._sceneUBOs[this._currentSceneUBOIndex].dispose();
            this._sceneUBOs[this._currentSceneUBOIndex] = this._createSceneUBO(`Scene ubo #${this._currentSceneUBOIndex} for ${this.name}`, isMultiview);
            this._sceneUBOIsMultiview[this._currentSceneUBOIndex] = isMultiview;
        }

        const ubo = this._sceneUBOs[this._currentSceneUBOIndex++];
        ubo.unbindEffect();

        return ubo;
    }

    /**
     * Resets the refresh counter of the renderer and start back from scratch.
     * Could be useful to re-render if it is setup to render only once.
     */
    public resetRefreshCounter(): void {
        this._currentRefreshId = -1;
    }

    /**
     * Defines the refresh rate of the rendering or the rendering frequency.
     * Use 0 to render just once, 1 to render on every frame, 2 to render every two frames and so on...
     */
    public get refreshRate(): number {
        return this._refreshRate;
    }
    public set refreshRate(value: number) {
        this._refreshRate = value;
        this.resetRefreshCounter();
    }

    /**
     * Indicates if the renderer should render the current frame.
     * The output is based on the specified refresh rate.
     * When snapshot rendering is active, this always returns true to ensure render pass
     * topology stays consistent between the recording frame and playback frames.
     * While mesh draws wait for their pipelines (WebGPU asynchronous pipeline creation), a renderer
     * refreshed every N frames renders in every frame, up to the frame in which those meshes are drawn
     * again (two frames after the last wait: that recovery frame included), so that it shows them in the
     * same frames as the other passes. Every such renderer of the engine does, including one that does not
     * draw the meshes that wait. Only a rendering it asks for lets them wait (see render).
     * @returns true if the renderer should render the current frame
     */
    public shouldRender(): boolean {
        this._renderScheduled = this._isRenderDue();
        return this._renderScheduled;
    }

    private _isRenderDue(): boolean {
        if (this._engine.snapshotRendering) {
            // When snapshot rendering is active (recording or playing), we must always render
            // to ensure the number of render passes stays consistent between the recording frame
            // and all playback frames. If a render target is skipped during recording but not
            // during playback (or vice versa), the recorded bundle list indices become misaligned,
            // causing visual artifacts such as flickering.
            return true;
        }

        if (this._currentRefreshId === -1) {
            // At least render once
            this._currentRefreshId = 1;
            return true;
        }

        if (this.refreshRate === this._currentRefreshId) {
            this._currentRefreshId = 1;
            return true;
        }

        this._currentRefreshId++;
        // a mesh is drawn again two frames after its last wait (see AbstractEngine._lastPipelineWaitFrameId)
        return this.refreshRate > 1 && this._engine._lastPipelineWaitFrameId >= this._engine.frameId - 2;
    }

    /**
     * This function will check if the renderer is ready to render (textures are loaded, shaders are compiled)
     * @param viewportWidth defines the width of the viewport
     * @param viewportHeight defines the height of the viewport
     * @returns true if all required resources are ready
     */
    public isReadyForRendering(viewportWidth: number, viewportHeight: number): boolean {
        this.prepareRenderList();

        // no draw: the view histories must not advance
        const viewHistoryIsReadOnly = this._scene._viewHistoryIsReadOnly;
        this._scene._viewHistoryIsReadOnly = true;

        this.initRender(viewportWidth, viewportHeight);

        const isReady = this._checkReadiness();

        this.finishRender();

        this._scene._viewHistoryIsReadOnly = viewHistoryIsReadOnly;

        return isReady;
    }

    /**
     * Makes sure the list of meshes is ready to be rendered
     * You should call this function before "initRender", but if you know the render list is ok, you may call "initRender" directly
     */
    public prepareRenderList(): void {
        const scene = this._scene;

        if (this._waitingRenderList) {
            if (!this.renderListPredicate) {
                this.renderList = [];
                for (let index = 0; index < this._waitingRenderList.length; index++) {
                    const id = this._waitingRenderList[index];
                    const mesh = scene.getMeshById(id);
                    if (mesh) {
                        this.renderList.push(mesh);
                    }
                }
            }
            this._waitingRenderList = undefined;
        }

        // Is predicate defined?
        if (this.renderListPredicate) {
            if (this.renderList) {
                this.renderList.length = 0; // Clear previous renderList
            } else {
                this.renderList = [];
            }

            const sceneMeshes = this._scene.meshes;

            for (let index = 0; index < sceneMeshes.length; index++) {
                const mesh = sceneMeshes[index];
                if (this.renderListPredicate(mesh)) {
                    this.renderList.push(mesh);
                }
            }
        }

        this._currentApplyByPostProcessSetting = this._scene.imageProcessingConfiguration.applyByPostProcess;
        this._imageProcessingDisabledForPass = this._disableImageProcessing;
        if (this._disableImageProcessing) {
            // we do not use the applyByPostProcess setter to avoid flagging all the materials as "image processing dirty"!
            this._scene.imageProcessingConfiguration._applyByPostProcess = this._disableImageProcessing;
        }
    }

    private _defaultRenderListPrepared: boolean;
    private _currentSceneCamera: Nullable<Camera> = null;
    private _currentTransformIsStereo = false;
    private _currentViewPassId = Constants.RENDERPASS_MAIN;

    /**
     * This method makes sure everything is setup before "render" can be called
     * @param viewportWidth Width of the viewport to render to
     * @param viewportHeight Height of the viewport to render to
     */
    public initRender(viewportWidth: number, viewportHeight: number): void {
        const camera: Nullable<Camera> = this.activeCamera ?? this._scene.activeCamera;

        this._currentSceneCamera = this._scene.activeCamera;
        // the pass sets the matrices of a single view: the views of a multiview camera are set again after it
        this._currentTransformIsStereo = this._scene._transformIsStereo;

        if (this._useUBO) {
            // the UBO the pass replaces (restored by finishRender) is the one of single views: the multiview UBO keeps its own slot
            this._currentSceneUBO = this._scene._singleViewSceneUbo;
            this._scene.getSceneUniformBuffer().unbindEffect();
            this._scene.setSceneUniformBuffer(this._getSceneUBO(camera));
        }

        this.onInitRenderingObservable.notifyObservers(this);

        if (camera) {
            if (!this.dontSetTransformationMatrix) {
                this._scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix(true));
            }
            // Use _activeCamera instead of activeCamera to avoid onActiveCameraChanged for this internal render pass.
            this._scene._activeCamera = camera;
            this._engine.setViewport(camera.rigParent ? camera.rigParent.viewport : camera.viewport, viewportWidth, viewportHeight);
        }

        // the cameras keep a view history per object renderer
        this._currentViewPassId = this._scene._viewPassId;
        this._scene._viewPassId = this.renderPassId;

        if (this._useUBO) {
            this._scene.finalizeSceneUbo();
        }

        this._defaultRenderListPrepared = false;
    }

    /**
     * This method must be called after the "render" call(s), to complete the rendering process.
     */
    public finishRender() {
        this._renderScheduled = false;
        const scene = this._scene;

        if (this._useUBO) {
            this._scene.setSceneUniformBuffer(this._currentSceneUBO);
        }

        this._scene._viewPassId = this._currentViewPassId;

        // (what the rendering forced, whatever disableImageProcessing is now)
        if (this._imageProcessingDisabledForPass) {
            this._imageProcessingDisabledForPass = false;
            scene.imageProcessingConfiguration._applyByPostProcess = this._currentApplyByPostProcessSetting;
        }

        // Use _activeCamera instead of activeCamera to avoid onActiveCameraChanged for this internal render pass.
        scene._activeCamera = this._currentSceneCamera;
        if (this._currentSceneCamera) {
            if (this._currentTransformIsStereo) {
                // both views, their UBO and the frustum covering both eyes
                scene.updateTransformMatrix();
            } else if (this.activeCamera && this.activeCamera !== scene.activeCamera) {
                scene.setTransformMatrix(this._currentSceneCamera.getViewMatrix(), this._currentSceneCamera.getProjectionMatrix(true));
            }
            this._engine.setViewport(this._currentSceneCamera.viewport);
        }

        scene.resetCachedMaterial();

        this.onFinishRenderingObservable.notifyObservers(this);
    }

    /**
     * Renders all the objects (meshes, particles systems, sprites) to the currently bound render target texture.
     * Its mesh draws may wait for their pipelines (WebGPU asynchronous pipeline creation) only in a rendering that shouldRender() asked
     * for: any other rendering, as one with REFRESHRATE_RENDER_ONCE, draws every mesh.
     * @param passIndex defines the pass index to use (default: 0)
     * @param skipOnAfterRenderObservable defines a flag to skip raising the onAfterRenderObservable
     */
    public render(passIndex = 0, skipOnAfterRenderObservable = false): void {
        if (this._renderScheduled && this.refreshRate !== ObjectRenderer.REFRESHRATE_RENDER_ONCE) {
            this._render(passIndex, skipOnAfterRenderObservable);
            return;
        }
        // rendered once (REFRESHRATE_RENDER_ONCE, or a direct call that no shouldRender() asked for, from an observer of the scene's
        // frame say): every mesh is drawn in this rendering, none waits for its pipeline (asynchronous pipeline creation), since nothing
        // renders it again
        const engine = this._engine;
        const drawsMayWait = engine._drawsMayWait;
        engine._drawsMayWait = false;
        engine._renderingOnce++;
        try {
            this._render(passIndex, skipOnAfterRenderObservable);
        } finally {
            engine._renderingOnce--;
            engine._drawsMayWait = drawsMayWait;
        }
    }

    private _render(passIndex: number, skipOnAfterRenderObservable: boolean): void {
        const currentRenderPassId = this._engine.currentRenderPassId;

        this._engine.currentRenderPassId = this._renderPassIds[passIndex];
        try {
            this.onBeforeRenderObservable.notifyObservers(passIndex);

            const fastPath = this._engine.snapshotRendering && this._engine.snapshotRenderingMode === Constants.SNAPSHOTRENDERING_FAST;

            if (!fastPath) {
                const currentRenderList = this._prepareRenderingManager(passIndex);

                // The cast to "any" is to avoid an error in ES6 in case you don't import outlineRenderer
                const outlineRenderer = (this._scene as any).getOutlineRenderer?.();
                const outlineRendererIsEnabled = outlineRenderer?.enabled;

                if (outlineRenderer) {
                    outlineRenderer.enabled = this.enableOutlineRendering;
                }

                try {
                    this.onBeforeRenderingManagerRenderObservable.notifyObservers(passIndex);

                    // Scope the renderer's refreshed batch selection and (when opaque edges can render) shared-edge instances
                    // to its draw without allocating on steady frames
                    const includeSharedEdges = !this.customRenderFunction && this.renderOpaqueMeshes;
                    const frozenDrawDepth = this._scene._activeMeshesFrozen && this._isFrozen ? this._renderingManager._pushFrozenDrawState(includeSharedEdges) : -1;
                    try {
                        this._renderingManager.render(
                            this.customRenderFunction,
                            currentRenderList,
                            this.renderParticles,
                            this.renderSprites,
                            this.renderDepthOnlyMeshes,
                            this.renderOpaqueMeshes,
                            this.renderAlphaTestMeshes,
                            this.renderTransparentMeshes,
                            this.customRenderTransparentSubMeshes,
                            this.spriteManagerList
                        );
                    } finally {
                        if (frozenDrawDepth >= 0) {
                            this._renderingManager._popFrozenDrawState(frozenDrawDepth);
                        }
                    }
                    this.onAfterRenderingManagerRenderObservable.notifyObservers(passIndex);
                } finally {
                    if (outlineRenderer) {
                        outlineRenderer.enabled = outlineRendererIsEnabled;
                    }
                }
            } else {
                this.onFastPathRenderObservable.notifyObservers(passIndex);
                // the engine plays the draws it recorded: only the clears it recorded between the rendering groups are left to issue,
                // after the initial clear of a render target, which an observer above issues
                this._engine._issueRenderingGroupClearsAgain();
            }

            if (!skipOnAfterRenderObservable) {
                this.onAfterRenderObservable.notifyObservers(passIndex);
            }
        } finally {
            this._engine.currentRenderPassId = currentRenderPassId;
        }
    }

    /** @internal */
    public _checkReadiness(): boolean {
        const scene = this._scene;
        const currentRenderPassId = this._engine.currentRenderPassId;

        let returnValue = true;

        if (!scene.getViewMatrix()) {
            // We probably didn't execute scene.render() yet, so make sure we have a view/projection matrix setup for the scene
            scene.updateTransformMatrix();
        }

        const numPasses = this.options.numPasses;
        for (let passIndex = 0; passIndex < numPasses && returnValue; passIndex++) {
            const defaultRenderList = this.renderList ? this.renderList : scene.frameGraph ? scene.meshes : scene.getActiveMeshes().data;
            const defaultRenderListLength = this.renderList || scene.frameGraph ? defaultRenderList.length : scene.getActiveMeshes().length;

            this._engine.currentRenderPassId = this._renderPassIds[passIndex];

            this.onBeforeRenderObservable.notifyObservers(passIndex);

            let currentRenderList: Nullable<Array<AbstractMesh>> = null;
            let currentRenderListLength = defaultRenderListLength;

            if (this.getCustomRenderList) {
                currentRenderList = this.getCustomRenderList(passIndex, defaultRenderList, defaultRenderListLength);
                if (currentRenderList) {
                    currentRenderListLength = currentRenderList.length;
                }
            }

            if (!currentRenderList) {
                currentRenderList = defaultRenderList;
            }

            if (!this.options.doNotChangeAspectRatio) {
                scene.updateTransformMatrix(true);
            }

            for (let i = 0; i < currentRenderListLength && returnValue; ++i) {
                const mesh = currentRenderList[i];

                if (!mesh.isEnabled() || mesh.isBlocked || !mesh.isVisible || !mesh.subMeshes) {
                    continue;
                }

                if (this.customIsReadyFunction) {
                    if (!this.customIsReadyFunction(mesh, this.refreshRate, true)) {
                        returnValue = false;
                        continue;
                    }
                } else if (!mesh.isReady(true)) {
                    returnValue = false;
                    continue;
                }

                let edgesRenderer = mesh._edgesRenderer;
                let useInstances = mesh.hasThinInstances;
                if (mesh.isAnInstance) {
                    const sourceMesh = (mesh as InstancedMesh).sourceMesh;
                    if (sourceMesh.edgesShareWithInstances && sourceMesh._edgesRenderer?.isEnabled) {
                        edgesRenderer = sourceMesh._edgesRenderer;
                        useInstances = true;
                    }
                } else if (mesh.hasInstances && (mesh as Mesh).edgesShareWithInstances) {
                    useInstances = true;
                }
                if (!this.customRenderFunction && this.renderOpaqueMeshes && edgesRenderer?.isEnabled) {
                    if (!edgesRenderer.isReady(useInstances)) {
                        returnValue = false;
                    }
                }
            }

            if (this.renderParticles && scene.particlesEnabled) {
                const particleSystems = this.particleSystemList || scene.particleSystems;
                for (const particleSystem of particleSystems) {
                    if (!particleSystem.isReady()) {
                        returnValue = false;
                    }
                }
            }

            if (this.renderSprites && scene.spritesEnabled) {
                const spriteManagers = this.spriteManagerList || scene.spriteManagers;
                if (spriteManagers) {
                    for (const spriteManager of spriteManagers) {
                        if (scene.activeCamera && (spriteManager.layerMask & scene.activeCamera.layerMask) === 0) {
                            continue;
                        }
                        if (spriteManager.isReady && !spriteManager.isReady()) {
                            returnValue = false;
                        }
                    }
                }
            }

            this.onAfterRenderObservable.notifyObservers(passIndex);

            if (numPasses > 1) {
                scene.incrementRenderId();
                scene.resetCachedMaterial();
            }
        }

        this._engine.currentRenderPassId = currentRenderPassId;

        return returnValue;
    }

    private _prepareRenderingManager(passIndex = 0, winterIsComing = false): Array<AbstractMesh> {
        const scene = this._scene;

        // Get the list of meshes to dispatch to the rendering manager
        let currentRenderList: Nullable<Array<AbstractMesh>> = null;
        let currentRenderListLength: number;
        let checkLayerMask: boolean;

        const defaultRenderList = this.renderList ? this.renderList : scene.frameGraph ? scene.meshes : scene.getActiveMeshes().data;
        const defaultRenderListLength = this.renderList || scene.frameGraph ? defaultRenderList.length : scene.getActiveMeshes().length;

        if (this.getCustomRenderList) {
            currentRenderList = this.getCustomRenderList(passIndex, defaultRenderList, defaultRenderListLength);
        }

        if (!currentRenderList) {
            // No custom render list provided, we prepare the rendering for the default list, but check
            // first if we did not already performed the preparation (in this frame) before so as to avoid re-doing it several times.
            // In WebGPU, instance data (visibleInstances) is stored per render pass ID. Each cascade/face (in CSM) uses a different
            // render pass ID, so we must re-prepare for each pass to register instances in the correct per-pass storage.
            if (this._defaultRenderListPrepared && !winterIsComing && !this._engine.isWebGPU) {
                return defaultRenderList;
            }
            this._defaultRenderListPrepared = true;
            currentRenderList = defaultRenderList;
            currentRenderListLength = defaultRenderListLength;
            checkLayerMask = !this.renderList || this.forceLayerMaskCheck;
        } else {
            // Prepare the rendering for the custom render list provided
            currentRenderListLength = currentRenderList.length;
            checkLayerMask = this.forceLayerMaskCheck;
        }

        const camera = scene.activeCamera; // note that at this point, scene.activeCamera == this.activeCamera if defined, because initRender() has been called before
        const cameraForLOD = this.cameraForLOD ?? camera;
        // the eyes of a rig select the level of detail from the rig's camera, as the scene does; a custom selector is given the camera
        // rendering (see Scene.customLODSelector)
        const lodSelectionCamera = this.cameraForLOD ?? camera?.rigParent ?? camera;

        // The cast to "any" is to avoid an error in ES6 in case you don't import boundingBoxRenderer
        const boundingBoxRenderer = (scene as any).getBoundingBoxRenderer?.() as Nullable<BoundingBoxRenderer>;

        if (scene._activeMeshesFrozen && this._isFrozen) {
            const released = scene._releasedSubMeshCounts[this._renderingManager._releaseBit];
            if (this._releasedSubMeshCount !== released) {
                // -1 while replacements wait for the readiness check: the queues are refreshed again at the next start
                this._releasedSubMeshCount = this._dispatchReplacementSubMeshes() ? -1 : released;
            }
            if (this._frozenDerivedStateDirty) {
                this._rebuildFrozenBoundingBoxes();
            }
            this._renderingManager.resetSprites();

            if (this.enableBoundingBoxRendering && boundingBoxRenderer) {
                boundingBoxRenderer.reset();
                for (let i = 0; i < this._activeBoundingBoxes.length; i++) {
                    const boundingBox = this._activeBoundingBoxes.data[i];
                    boundingBoxRenderer.renderList.push(boundingBox);
                }
            }

            return currentRenderList;
        }

        this._releasedSubMeshCount = scene._releasedSubMeshCounts[this._renderingManager._releaseBit];
        this._frozenDerivedStateDirty = false;
        this._renderingManager.reset();
        this._activeMeshes.reset();
        this._activeBoundingBoxes.reset();

        // We do not check option.enableBoundingBoxRendering before resetting the current list of bounding boxes, because:
        // * if bounding box rendering is enabled, we want to start with an empty list and add new bounding boxes to it
        // * if bounding box rendering is disabled, we don't want to render any bounding boxes that may have been generated by previous code
        boundingBoxRenderer && boundingBoxRenderer.reset();

        if (this.renderMeshes) {
            const sceneRenderId = scene.getRenderId();
            const currentFrameId = scene.getFrameId();
            const recordsEvaluation = this._renderingManager._recordsEvaluation;
            for (let meshIndex = 0; meshIndex < currentRenderListLength; meshIndex++) {
                const mesh = currentRenderList[meshIndex];

                if (mesh && !mesh.isBlocked) {
                    if (this.customIsReadyFunction) {
                        if (!this.customIsReadyFunction(mesh, this.refreshRate, false)) {
                            this.resetRefreshCounter();
                            continue;
                        }
                    } else if (!mesh.isReady(this.refreshRate === 0)) {
                        this.resetRefreshCounter();
                        continue;
                    }

                    let meshToRender: Nullable<AbstractMesh>;

                    if (cameraForLOD) {
                        const meshToRenderAndFrameId = mesh._internalAbstractMeshDataInfo._currentLOD.get(cameraForLOD);
                        if (!meshToRenderAndFrameId || meshToRenderAndFrameId[1] !== currentFrameId) {
                            meshToRender = scene.customLODSelector ? scene.customLODSelector(mesh, cameraForLOD) : mesh.getLOD(lodSelectionCamera!);
                            if (!meshToRenderAndFrameId) {
                                mesh._internalAbstractMeshDataInfo._currentLOD.set(cameraForLOD, [meshToRender, currentFrameId]);
                            } else {
                                meshToRenderAndFrameId[0] = meshToRender;
                                meshToRenderAndFrameId[1] = currentFrameId;
                            }
                        } else {
                            meshToRender = meshToRenderAndFrameId[0];
                        }
                    } else {
                        meshToRender = mesh;
                    }

                    if (!meshToRender) {
                        continue;
                    }

                    if (meshToRender !== mesh && meshToRender.billboardMode !== 0) {
                        meshToRender.computeWorldMatrix(); // Compute world matrix if LOD is billboard
                    }

                    meshToRender._preActivateForIntermediateRendering(sceneRenderId);

                    let isMasked;
                    if (checkLayerMask && camera) {
                        isMasked = (mesh.layerMask & camera.layerMask) === 0;
                    } else {
                        isMasked = false;
                    }

                    if (mesh.isEnabled() && mesh.isVisible && mesh.subMeshes && !isMasked) {
                        this._activeMeshes.push(mesh);
                        if (recordsEvaluation) {
                            this._renderingManager._recordRendered(meshToRender, this._activeMeshes.length - 1);
                        }
                        meshToRender._internalAbstractMeshDataInfo._wasActiveLastFrame = true;

                        if (meshToRender !== mesh) {
                            meshToRender._activate(sceneRenderId, true);
                        }

                        this.enableBoundingBoxRendering && boundingBoxRenderer && boundingBoxRenderer._preActiveMesh(mesh);

                        if (mesh._activate(sceneRenderId, true, meshToRender !== mesh ? meshToRender : undefined) && mesh.subMeshes.length) {
                            if (!mesh.isAnInstance) {
                                meshToRender._internalAbstractMeshDataInfo._onlyForInstancesIntermediate = false;
                            } else {
                                if (mesh._internalAbstractMeshDataInfo._actAsRegularMesh) {
                                    meshToRender = mesh;
                                }
                            }
                            meshToRender._internalAbstractMeshDataInfo._isActiveIntermediate = true;

                            scene._prepareSkeleton(meshToRender);

                            for (let subIndex = 0; subIndex < meshToRender.subMeshes.length; subIndex++) {
                                const subMesh = meshToRender.subMeshes[subIndex];
                                this.enableBoundingBoxRendering && boundingBoxRenderer && boundingBoxRenderer._evaluateSubMesh(mesh, subMesh);
                                this._renderingManager.dispatch(subMesh, meshToRender);
                            }
                        }

                        mesh._postActivate();
                    }
                }
            }
        }

        if (this.enableBoundingBoxRendering && boundingBoxRenderer && winterIsComing) {
            for (let i = 0; i < boundingBoxRenderer.renderList.length; i++) {
                const boundingBox = boundingBoxRenderer.renderList.data[i];
                this._activeBoundingBoxes.push(boundingBox);
            }
        }

        if (this._scene.particlesEnabled && this.renderParticles) {
            this._scene.onBeforeParticlesRenderingObservable.notifyObservers(this._scene);
            const particleSystems = this.particleSystemList || scene.particleSystems;
            for (let particleIndex = 0; particleIndex < particleSystems.length; particleIndex++) {
                const particleSystem = particleSystems[particleIndex];

                const emitter: any = particleSystem.emitter;

                if (!particleSystem.isStarted() || !emitter || (emitter.position && !emitter.isEnabled())) {
                    continue;
                }

                this._renderingManager.dispatchParticles(particleSystem);
            }
            this._scene.onAfterParticlesRenderingObservable.notifyObservers(this._scene);
        }

        return currentRenderList;
    }

    // A submesh the frozen queues held was released by its mesh (SubMesh.dispose). Each mesh that lost entries is evaluated again as
    // _prepareRenderingManager evaluates it, for each source of the frozen evaluation that drew it (RenderingManager._firstSourceOf) and that
    // the readiness check accepts; the manager puts what it dispatches at the place of its source in the queues. The other meshes are not
    // checked or evaluated again. A disposed mesh leaves the list. The bounding boxes shown are those of the list and of the entries of the
    // queues. Returns true while replacements wait for the readiness check.
    private _dispatchReplacementSubMeshes(): boolean {
        const manager = this._renderingManager;
        const activeMeshes = this._activeMeshes;
        let kept = 0;
        for (let meshIndex = 0; meshIndex < activeMeshes.length; meshIndex++) {
            const mesh = activeMeshes.data[meshIndex];
            if (!mesh.isDisposed()) {
                activeMeshes.data[kept++] = mesh;
            }
        }
        for (let meshIndex = kept; meshIndex < activeMeshes.length; meshIndex++) {
            activeMeshes.data[meshIndex] = null as any;
        }
        activeMeshes.length = kept;
        if (!manager._beginReplacement()) {
            return false;
        }

        const meshes = manager._replacedMeshes;
        let evalFailed = false;
        let hasRebuildError = false;
        let rebuildError: unknown;
        try {
            for (let index = 0; index < meshes.length; index++) {
                const mesh = meshes[index];
                const first = mesh.isDisposed() ? -1 : manager._firstSourceOf(mesh);
                let drawn = false;
                for (let source = first; source !== -1; source = manager._nextSourceOf(source)) {
                    const sourceMesh = manager._sourceAt(source);
                    let ready = false;
                    if (sourceMesh) {
                        drawn = true;
                        // the readiness of each source, as _prepareRenderingManager checks it
                        ready = this.customIsReadyFunction ? this.customIsReadyFunction(sourceMesh, this.refreshRate, false) : sourceMesh.isReady(this.refreshRate === 0);
                        if (!ready) {
                            this.resetRefreshCounter();
                        }
                    }
                    manager._setSourceReady(source, ready);
                }
                if (!manager._beginMeshReplacement(mesh)) {
                    if (!drawn) {
                        manager._replaceMesh(mesh);
                    }
                    continue;
                }
                // the bounds the distance keys of the queues read
                RenderingManager._SyncReplacementBounds(mesh);
                let drawsItself = false;
                for (let source = first; source !== -1; source = manager._nextSourceOf(source)) {
                    const sourceMesh = manager._isSourceAccepted(source) ? manager._sourceAt(source) : null;
                    if (!sourceMesh) {
                        continue;
                    }
                    // the batch of the mesh draws the accepted sources only: the mesh itself, a level of detail for its master, the instances
                    if (sourceMesh === mesh || !sourceMesh.isAnInstance) {
                        drawsItself = true;
                    } else {
                        manager._addFrozenInstance(mesh, sourceMesh);
                    }
                    const subMeshes = mesh.subMeshes;
                    for (let subIndex = 0; subMeshes && subIndex < subMeshes.length; subIndex++) {
                        const subMesh = subMeshes[subIndex];
                        if (manager._claimReplacement(subMesh, source)) {
                            // the claim decides: these queues do not hold it, even if another manager that keeps its queues set the flag first
                            const wasDispatched = subMesh._wasDispatched;
                            subMesh._wasDispatched = false;
                            manager.dispatch(subMesh, mesh);
                            subMesh._wasDispatched ||= wasDispatched;
                        }
                    }
                }
                manager._endMeshReplacement(mesh, drawsItself, true);
            }
        } catch (error) {
            evalFailed = true;
            throw error;
        } finally {
            // also when the evaluation throws: publish completed queue changes and their derived bounding boxes together
            if (manager._endReplacement()) {
                this._frozenDerivedStateDirty = true;
                try {
                    this._rebuildFrozenBoundingBoxes();
                } catch (error) {
                    if (!evalFailed) {
                        rebuildError = error;
                        hasRebuildError = true;
                    }
                }
            }
        }
        if (hasRebuildError) {
            throw rebuildError;
        }
        return meshes.length !== 0;
    }

    private _rebuildFrozenBoundingBoxes(): void {
        const manager = this._renderingManager;
        const activeMeshes = this._activeMeshes;
        // The cast to "any" is to avoid an error in ES6 in case you don't import boundingBoxRenderer
        const boundingBoxRenderer = this.enableBoundingBoxRendering ? ((this._scene as any).getBoundingBoxRenderer?.() as Nullable<BoundingBoxRenderer>) : null;
        if (boundingBoxRenderer) {
            boundingBoxRenderer.reset();
            for (let meshIndex = 0; meshIndex < activeMeshes.length; meshIndex++) {
                boundingBoxRenderer._preActiveMesh(activeMeshes.data[meshIndex]);
            }
            const order = manager._dispatchOrder;
            for (let subIndex = 0; subIndex < order.length; subIndex++) {
                boundingBoxRenderer._evaluateSubMesh(manager._dispatchSources[subIndex], order[subIndex]);
            }
            this._activeBoundingBoxes.reset();
            for (let i = 0; i < boundingBoxRenderer.renderList.length; i++) {
                this._activeBoundingBoxes.push(boundingBoxRenderer.renderList.data[i]);
            }
        }
        this._frozenDerivedStateDirty = false;
    }

    /**
     * Gets the rendering manager
     */
    public get renderingManager(): RenderingManager {
        return this._renderingManager;
    }

    /**
     * Overrides the default sort function applied in the rendering group to prepare the meshes.
     * This allowed control for front to back rendering or reversely depending of the special needs.
     *
     * @param renderingGroupId The rendering group id corresponding to its index
     * @param opaqueSortCompareFn The opaque queue comparison function use to sort.
     * @param alphaTestSortCompareFn The alpha test queue comparison function use to sort.
     * @param transparentSortCompareFn The transparent queue comparison function use to sort.
     */
    public setRenderingOrder(
        renderingGroupId: number,
        opaqueSortCompareFn: Nullable<(a: SubMesh, b: SubMesh) => number> = null,
        alphaTestSortCompareFn: Nullable<(a: SubMesh, b: SubMesh) => number> = null,
        transparentSortCompareFn: Nullable<(a: SubMesh, b: SubMesh) => number> = null
    ): void {
        this._renderingManager.setRenderingOrder(renderingGroupId, opaqueSortCompareFn, alphaTestSortCompareFn, transparentSortCompareFn);
    }

    /**
     * Specifies whether or not the stencil and depth buffer are cleared between two rendering groups.
     *
     * @param renderingGroupId The rendering group id corresponding to its index
     * @param autoClearDepthStencil Automatically clears depth and stencil between groups if true.
     * @param depth Automatically clears depth between groups if true and autoClear is true.
     * @param stencil Automatically clears stencil between groups if true and autoClear is true.
     */
    public setRenderingAutoClearDepthStencil(renderingGroupId: number, autoClearDepthStencil: boolean, depth = true, stencil = true): void {
        this._renderingManager.setRenderingAutoClearDepthStencil(renderingGroupId, autoClearDepthStencil, depth, stencil);
        this._renderingManager._useSceneAutoClearSetup = false;
    }

    /**
     * Clones the renderer.
     * @returns the cloned renderer
     */
    public clone(): ObjectRenderer {
        const newRenderer = new ObjectRenderer(this.name, this._scene, this.options);

        if (this.renderList) {
            newRenderer.renderList = this.renderList.slice(0);
        }

        return newRenderer;
    }

    /**
     * Dispose the renderer and release its associated resources.
     */
    public dispose(): void {
        const renderList = this.renderList ? this.renderList : this._scene.getActiveMeshes().data;
        const renderListLength = this.renderList ? this.renderList.length : this._scene.getActiveMeshes().length;
        for (let i = 0; i < renderListLength; i++) {
            const mesh = renderList[i];
            if (mesh && mesh.getMaterialForRenderPass(this.renderPassId) !== undefined) {
                mesh.setMaterialForRenderPass(this.renderPassId, undefined);
            }
        }

        this.onInitRenderingObservable.clear();
        this.onFinishRenderingObservable.clear();
        this.onBeforeRenderObservable.clear();
        this.onAfterRenderObservable.clear();
        this.onBeforeRenderingManagerRenderObservable.clear();
        this.onAfterRenderingManagerRenderObservable.clear();
        this.onFastPathRenderObservable.clear();

        this._releaseRenderPassId();

        this.renderList = null;
        if (this._sceneUBOs) {
            for (const ubo of this._sceneUBOs) {
                ubo.dispose();
            }
        }
        this._sceneUBOs = undefined as any;

        // a freeze waiting for readiness stops, and nothing of the frozen evaluation or of the queues stays referenced
        this._freezeActiveMeshesCancel?.();
        this._freezeActiveMeshesCancel = null;
        this._renderingManager._releaseFrozenQueues();
        this._renderingManager.freeRenderingGroups();

        this._scene.removeObjectRenderer(this);
    }

    /** @internal */
    public _rebuild(): void {
        if (this.refreshRate === ObjectRenderer.REFRESHRATE_RENDER_ONCE) {
            this.refreshRate = ObjectRenderer.REFRESHRATE_RENDER_ONCE;
        }
    }

    /**
     * Clear the info related to rendering groups preventing retention point in material dispose.
     */
    public freeRenderingGroups(): void {
        if (this._renderingManager) {
            this._renderingManager.freeRenderingGroups();
        }
    }
}
