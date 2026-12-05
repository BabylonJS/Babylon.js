/** This file must only contain pure code and pure imports */

import { PrePassRenderTarget } from "../Materials/Textures/prePassRenderTarget";
import { type Scene } from "../scene.pure";
import { type AbstractEngine } from "../Engines/abstractEngine.pure";
import { Constants } from "../Engines/constants";
import { type PostProcess } from "../PostProcesses/postProcess.pure";
import { type Effect } from "../Materials/effect.pure";
import { _WarnImport } from "../Misc/devTools";
import { Color4 } from "../Maths/math.color.pure";
import { type Nullable } from "../types";
import { type AbstractMesh } from "../Meshes/abstractMesh.pure";
import { type Camera } from "../Cameras/camera.pure";
import { Material } from "../Materials/material.pure";
import { type SubMesh } from "../Meshes/subMesh.pure";
import { type PrePassEffectConfiguration } from "./prePassEffectConfiguration";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { type SmartArrayNoDuplicate } from "../Misc/smartArray";
import {
    type IPrePassTexturePlan,
    ChangesPrePassLayout,
    CollectPlannedPostProcesses,
    CountsIn,
    CreatePrePassTexturePlan,
    FollowsPlannedCameras,
    GetPlannedCamera,
    GetPlannedCameraCount,
    GetPlannedPostProcesses,
    IsListedBy,
    IsPlannedWith,
    KeepsSizedState,
    PlannedCamerasKeepSizedState,
    PlanPrePassTexture,
    ReleaseManualRenders,
    ReleasePrePassTarget,
    ReleasePrePassTextures,
} from "./prePassTexturePlan";
import { GeometryBufferRenderer } from "../Rendering/geometryBufferRenderer.pure";
import { RegisterPrePassRendererSceneComponent } from "./prePassRendererSceneComponent.pure";
import { RegisterGeometryBufferRendererSceneComponent } from "./geometryBufferRendererSceneComponent.pure";

function GetCameraOutput(camera: Nullable<Camera>): Nullable<RenderTargetTexture> {
    // The composition shader is single-view. A multiview attachment requires a view-aware pass.
    const output = camera?.outputRenderTarget;
    return !camera?._multiviewTexture && output?.getViewCount() === 1 && output.renderTarget ? output : null;
}

/**
 * Renders a pre pass of the scene
 * This means every mesh in the scene will be rendered to a render target texture
 * And then this texture will be composited to the rendering canvas with post processes
 * It is necessary for effects like subsurface scattering or deferred shading
 */
export class PrePassRenderer {
    /**
     * @internal
     */
    public static _SceneComponentInitialization: (scene: Scene) => void = (_) => {
        throw _WarnImport("PrePassRendererSceneComponent");
    };

    /**
     * To save performance, we can excluded skinned meshes from the prepass
     */
    public excludedSkinnedMesh: AbstractMesh[] = [];

    /**
     * Force material to be excluded from the prepass
     * Can be useful when `useGeometryBufferFallback` is set to `true`
     * and you don't want a material to show in the effect.
     */
    public excludedMaterials: Material[] = [];

    private _scene: Scene;
    private _engine: AbstractEngine;
    private _lastCameraFrame = -1;
    private _lastCameraOutputId = -1;

    /**
     * Number of textures in the multi render target texture where the scene is directly rendered
     */
    public mrtCount: number = 0;

    private _mrtTypes: number[] = [];
    private _mrtFormats: number[] = [];
    private _mrtLayout: number[] = [];
    private _mrtNames: string[] = [];
    private _textureIndices: number[] = [];
    // The textures the targets were last given (purposes, types and formats, in order), see _enable
    private _installedLayout = "";

    private _multiRenderAttachments: number[];
    private _defaultAttachments: number[];
    private _clearAttachments: number[];
    private _clearDepthAttachments: number[];
    private _generateNormalsInWorldSpace = false;

    /**
     * Indicates if the prepass renderer is generating normals in world space or camera space (default: camera space)
     */
    public get generateNormalsInWorldSpace() {
        return this._generateNormalsInWorldSpace;
    }

    public set generateNormalsInWorldSpace(value: boolean) {
        if (this._generateNormalsInWorldSpace === value) {
            return;
        }

        this._generateNormalsInWorldSpace = value;
        this._markAllMaterialsAsPrePassDirty();
    }

    /**
     * Returns the index of a texture in the multi render target texture array.
     * @param type Texture type
     * @returns The index
     */
    public getIndex(type: number): number {
        return this._textureIndices[type];
    }

    /**
     * How many samples are used for MSAA of the scene render target
     */
    public get samples() {
        return this.defaultRT.samples;
    }

    public set samples(n: number) {
        for (let i = 0; i < this._sceneTargets.length; i++) {
            this._sceneTargets[i].samples = n;
        }
    }

    private _useSpecificClearForDepthTexture = false;

    /**
     * If set to true (default: false), the depth texture will be cleared with the depth value corresponding to the far plane (1 in normal mode, 0 in reverse depth buffer mode)
     * If set to false, the depth texture is always cleared with 0.
     */
    public get useSpecificClearForDepthTexture() {
        return this._useSpecificClearForDepthTexture;
    }

    public set useSpecificClearForDepthTexture(value: boolean) {
        if (this._useSpecificClearForDepthTexture === value) {
            return;
        }

        this._useSpecificClearForDepthTexture = value;
        this._isDirty = true;
    }

    /**
     * Describes the types and formats of the textures used by the pre-pass renderer
     */
    public static TextureFormats = [
        {
            purpose: Constants.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_IrradianceLegacy",
        },
        {
            purpose: Constants.PREPASS_POSITION_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Position",
        },
        {
            purpose: Constants.PREPASS_VELOCITY_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Velocity",
        },
        {
            purpose: Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Reflectivity",
        },
        {
            purpose: Constants.PREPASS_COLOR_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Color",
        },
        {
            purpose: Constants.PREPASS_DEPTH_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_FLOAT,
            format: Constants.TEXTUREFORMAT_R,
            name: "prePass_Depth",
        },
        {
            purpose: Constants.PREPASS_NORMAL_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Normal",
        },
        {
            purpose: Constants.PREPASS_ALBEDO_SQRT_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Albedo",
        },
        {
            purpose: Constants.PREPASS_WORLD_NORMAL_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_WorldNormal",
        },
        {
            purpose: Constants.PREPASS_LOCAL_POSITION_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_LocalPosition",
        },
        {
            purpose: Constants.PREPASS_SCREENSPACE_DEPTH_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_FLOAT,
            format: Constants.TEXTUREFORMAT_R,
            name: "prePass_ScreenDepth",
        },
        {
            purpose: Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_VelocityLinear",
        },
        {
            purpose: Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE,
            type: Constants.TEXTURETYPE_HALF_FLOAT,
            format: Constants.TEXTUREFORMAT_RGBA,
            name: "prePass_Irradiance",
        },
    ];

    private _isDirty: boolean = true;

    /**
     * The render target where the scene is directly rendered.
     * When cameras render the scene to outputs of different sizes (the canvas, their outputRenderTarget), the scene has one such
     * target per output size and this is one of them: getRenderTarget() returns the one of the camera being rendered.
     */
    public defaultRT: PrePassRenderTarget;

    // The renders of the scene during which a target of the scene that no camera renders through is kept before it is released: like the
    // texture cache of a post-process, it lets a camera that is not rendered in every frame find its target again
    private static readonly _UnusedSceneTargetRenders = 100;

    // The targets of the scene, the default one first: one per size of camera output
    private readonly _sceneTargets: PrePassRenderTarget[] = [];
    private _sceneRenderId = 0;
    private _sceneRenderFrameId = -1;
    // The target of the scene that a camera rendered through last (null: the default one)
    private _lastSceneTarget: Nullable<PrePassRenderTarget> = null;
    // The render target textures with a prepass that the scene schedules, created with the first of them
    private _plan: Nullable<IPrePassTexturePlan> = null;

    /**
     * Configuration for prepass effects
     */
    private _effectConfigurations: PrePassEffectConfiguration[] = [];

    /**
     * @returns the prepass render target for the rendering pass.
     * If we are currently rendering a render target, it returns the PrePassRenderTarget
     * associated with that render target. Otherwise, it returns the PrePassRenderTarget of the scene
     * for the camera being rendered (the default one, unless the output of the camera has another size)
     */
    public getRenderTarget(): PrePassRenderTarget {
        return this._currentTarget;
    }

    /**
     * @internal
     * Managed by the scene component
     * @param prePassRenderTarget the prepass target of the render target texture about to be rendered, or null for the scene
     * @param camera the camera about to render the scene (none when the scene starts a new render)
     */
    public _setRenderTarget(prePassRenderTarget: Nullable<PrePassRenderTarget>, camera?: Camera): void {
        if (prePassRenderTarget) {
            this._currentTarget = prePassRenderTarget;
            if (prePassRenderTarget.renderTargetTexture && this._plan) {
                this._onTextureRender(prePassRenderTarget, this._plan);
            }
        } else if (camera) {
            this._engine.currentRenderPassId = camera.renderPassId;
            // (the target is selected for the up to date state of the prepass)
            if (this._isDirty) {
                this._update();
            }
            this._currentTarget = this._enabled && this.defaultRT.enabled ? (this._lastSceneTarget = this._getSceneTarget(camera)) : this.defaultRT;
        } else {
            this._sceneRenderId++;
            this._sceneRenderFrameId = this._scene.getFrameId();
            this._sweepSceneTargets();
            this._planRenderTargets();
            this._currentTarget = this.defaultRT;
            this._engine.currentRenderPassId = this._scene.activeCamera?.renderPassId ?? this._currentTarget.renderPassId;
        }
    }

    /**
     * Returns true if the currently rendered prePassRenderTarget is the one
     * associated with the scene.
     */
    public get currentRTisSceneRT(): boolean {
        return !this._currentTarget.renderTargetTexture;
    }

    /**
     * @internal
     * The target of the scene for the camera being rendered. While a render target texture is rendered, the target of the scene that a
     * camera rendered through last: what the single target of the scene held when every camera rendered through it.
     */
    public get _sceneRT(): PrePassRenderTarget {
        return this._currentTarget.renderTargetTexture ? (this._lastSceneTarget ?? this.defaultRT) : this._currentTarget;
    }

    // True if every pass renders the prepass at the size of the canvas: the geometry buffer and depth peeling renderers share textures of
    // the prepass with buffers they create at the size of the canvas (or of the bound target, which then must keep that size)
    private get _keepsCanvasSize(): boolean {
        return !!this._geometryBuffer || (this._scene.useOrderIndependentTransparency && !!this._scene._depthPeelingRenderer);
    }

    /**
     * @internal
     * @param target the prepass target of a render target texture
     * @returns true if that prepass keeps the size of the canvas rather than taking the size of the texture: renderers share its textures
     * (see _keepsCanvasSize), or a post-process it renders, with its camera or with a camera scheduling it, keeps state sized from its input
     */
    public _keepsCanvasSizeFor(target: PrePassRenderTarget): boolean {
        if (this._keepsCanvasSize || KeepsSizedState(this._getPostProcessesSource(target))) {
            return true;
        }
        // A texture rendering the post-processes of the camera drawing it: those of every camera it is planned with (each eye of a rig camera)
        return !!this._plan && FollowsPlannedCameras(target) && PlannedCamerasKeepSizedState(this._plan, target, this._sceneRenderId, this._sceneTextureCamera);
    }

    // The camera the scene renders its render targets with, before its cameras (the camera left active by its previous render): for a
    // texture of the scene without a camera of its own that has not rendered yet (see GetPlannedCamera)
    private get _sceneTextureCamera(): Nullable<Camera> {
        const cameras = this._scene.activeCameras;
        return cameras?.length ? cameras[cameras.length - 1] : this._scene.activeCamera;
    }

    /**
     * Plans the render targets of the scene and of the cameras about to be rendered, known before any camera draws: their prepass targets
     * exist from then on (the layout they add is in place before the first camera draws), and they count in exactly the renders they are
     * listed in. Once per render of the scene: loops over these lists (empty for most cameras), allocating nothing once the targets exist.
     */
    private _planRenderTargets(): void {
        const scene = this._scene;
        if (scene.frameGraph) {
            // (the frame graph renders the cameras: the scene schedules nothing for them)
            if (this._plan) {
                ReleasePrePassTextures(this._plan, Infinity, null);
            }
            return;
        }
        if (scene.renderTargetsEnabled) {
            this._planRenderTargetList(scene.customRenderTargets, null);
            const cameras = scene.activeCameras;
            const count = cameras?.length || (scene.activeCamera ? 1 : 0);
            for (let i = 0; i < count; i++) {
                const camera = cameras?.length ? cameras[i] : scene.activeCamera!;
                // (the render targets of a rig camera are rendered with each of its eyes)
                this._planRenderTargetList(camera.customRenderTargets, camera);
                for (let j = 0; j < camera._rigCameras.length; j++) {
                    this._planRenderTargetList(camera._rigCameras[j].customRenderTargets, camera._rigCameras[j]);
                }
            }
        }
        if (this._plan) {
            ReleasePrePassTextures(this._plan, this._sceneRenderId, this._sceneTextureCamera);
            this._updateForPlan();
        }
    }

    private _planRenderTargetList(textures: RenderTargetTexture[], camera: Nullable<Camera>): void {
        for (let i = 0; i < textures.length; i++) {
            this._planTexture(textures[i], camera, this._sceneRenderId, false);
        }
    }

    // (a texture rendering the post-processes of the camera drawing it takes the layout of those of every camera scheduling it: updated
    // when they change, not in steady frames)
    private _updateForPlan(): void {
        if (this._plan!.changed && this._enabled) {
            this._update();
        }
    }

    /**
     * @internal
     * Plans the render target textures that the scene schedules for a camera besides the listed ones (through the materials of the meshes
     * it sees, its environment texture, scene components): called with the list the scene renders for the camera, before they render and
     * before the camera draws, whether or not they render in this frame (refresh rate). They replace the ones this camera scheduled in the
     * previous render, which the cameras drawn before it in this render still count (they are known only now).
     * @param camera the camera being rendered
     * @param renderTargets the render target textures the scene renders for this camera
     */
    public _gatherRenderTargets(camera: Camera, renderTargets: SmartArrayNoDuplicate<RenderTargetTexture>): void {
        for (let i = 0; this._scene.renderTargetsEnabled && i < renderTargets.length; i++) {
            const texture = renderTargets.data[i];
            const target = texture._prePassRenderTarget;
            // (a listed texture counts in exactly the renders it is listed in, see _planRenderTargets: found among the entries of its target)
            if (!target || !this._plan || !IsListedBy(this._plan, target, this._sceneRenderId, camera)) {
                this._planTexture(texture, camera, this._sceneRenderId + 1, true);
            }
        }
        if (this._plan) {
            ReleasePrePassTextures(this._plan, this._sceneRenderId + 1, this._sceneTextureCamera, camera);
            this._updateForPlan();
        }
    }

    private _planTexture(texture: RenderTargetTexture, camera: Nullable<Camera>, last: number, gathered: boolean): void {
        if (texture.noPrePassRenderer) {
            return;
        }
        let target = texture._prePassRenderTarget;
        if (!target) {
            // (as the scene component creates it at the first render of the texture, but before it, with the cameras scheduling it)
            target = texture._prePassRenderTarget = this._newRenderTarget(texture.name + "_prePassRTT", texture);
            this._plan!.changed = true;
        } else if (texture.refreshRate === 0 && texture.currentRefreshId !== -1 && !this._engine.snapshotRendering) {
            // A texture rendered once that has rendered keeps its result without rendering again until its refresh counter is reset: it no
            // longer takes part (read without advancing its scheduler). Under snapshot rendering, the recorded frame renders it every frame.
            return;
        }
        PlanPrePassTexture(this._plan!, target, camera, last, gathered, true, this._sceneTextureCamera);
    }

    // The render targets of the scene render before the render of the scene starts (see _setRenderTarget): they count in it from their
    // render, with the camera they render with (the camera left active by the previous render, unless they have their own). A texture
    // rendered by hand (texture.render() from an observer, also from an observer of a texture of the scene as it renders) with a camera
    // that nothing scheduling it in this render renders it with counts with that camera from that render until it is disposed (or the
    // camera is, or releaseManualRenders is called), however sparse its renders are: every camera scheduling it or rendering it by hand counts.
    private _onTextureRender(target: PrePassRenderTarget, plan: IPrePassTexturePlan): void {
        const scene = this._scene;
        const texture = target.renderTargetTexture!;
        // (a target created for this render has the layout of the camera rendering it, see _createRenderTarget)
        const mayChangeLayout = target._renderId >= 0 || target._planIndex !== -1;
        // (the render the scene asked for of this texture, not a render by hand nested in it)
        if (texture._isRenderScheduled && this._sceneRenderFrameId !== scene.getFrameId()) {
            const live = plan.live.length;
            const index = PlanPrePassTexture(plan, target, null, this._sceneRenderId + 1, false, false, null);
            // (a new entry of an existing target has no layout installed yet, whatever camera the scene would assume for it)
            const added = plan.live.length > live;
            if (added || plan.renderers[index] !== scene.activeCamera) {
                // (the layout changes if the post-processes of the camera it renders with change it, before or after)
                const moved = mayChangeLayout && (added || GetPlannedCamera(plan, index, 0, this._sceneTextureCamera) !== scene.activeCamera);
                plan.changed ||= moved && !added && ChangesPrePassLayout(plan, index, this._sceneTextureCamera);
                plan.renderers[index] = scene.activeCamera;
                plan.changed ||= moved && ChangesPrePassLayout(plan, index, this._sceneTextureCamera);
            }
        } else {
            const camera = texture.activeCamera ?? scene.activeCamera;
            if (!IsPlannedWith(plan, target, this._sceneRenderId, camera, this._sceneTextureCamera)) {
                PlanPrePassTexture(plan, target, camera, Infinity, false, mayChangeLayout, this._sceneTextureCamera);
            }
        }
        // (before the texture draws, with the post-processes of the camera it renders with)
        this._updateForPlan();
    }

    private _geometryBuffer: Nullable<GeometryBufferRenderer>;

    /**
     * Prevents the PrePassRenderer from using the GeometryBufferRenderer as a fallback
     */
    public doNotUseGeometryRendererFallback = true;

    private _refreshGeometryBufferRendererLink() {
        if (!this.doNotUseGeometryRendererFallback) {
            this._geometryBuffer = this._scene.enableGeometryBufferRenderer();

            if (!this._geometryBuffer) {
                // Not supported
                this.doNotUseGeometryRendererFallback = true;
                return;
            }

            this._geometryBuffer._linkPrePassRenderer(this);
        } else {
            if (this._geometryBuffer) {
                this._geometryBuffer._unlinkPrePassRenderer();
            }
            this._geometryBuffer = null;
            this._scene.disableGeometryBufferRenderer();
        }
    }

    private _currentTarget: PrePassRenderTarget;

    /**
     * All the render targets generated by prepass
     */
    public renderTargets: PrePassRenderTarget[] = [];

    private readonly _clearColor = new Color4(0, 0, 0, 0);
    private readonly _clearDepthColor = new Color4(0, 0, 0, 1); //  // sets an invalid value by default - depth in the depth texture is view.z, so 0 is not possible because view.z can't be less than camera.minZ

    private _enabled: boolean = false;

    private readonly _geometryBufferRenderList: AbstractMesh[] = [];
    private _needsCompositionForThisPass = false;
    private readonly _postProcessesSourceForThisPass: PostProcess[] = [];
    private readonly _postProcessChainForThisPass: PostProcess[] = [];
    private readonly _postProcessesForUpdate: PostProcess[] = [];
    private readonly _plannedPostProcesses: Nullable<PostProcess>[] = [];

    /**
     * Indicates if the prepass is enabled
     */
    public get enabled() {
        return this._enabled;
    }

    /**
     * Set to true to disable gamma transform in PrePass.
     * Can be useful in case you already proceed to gamma transform on a material level
     * and your post processes don't need to be in linear color space.
     */
    public disableGammaTransform = false;

    /**
     * Instantiates a prepass renderer
     * @param scene The scene
     */
    constructor(scene: Scene) {
        this._scene = scene;
        this._engine = scene.getEngine();

        let type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        if (this._engine._caps.textureFloat && this._engine._caps.textureFloatLinearFiltering) {
            type = Constants.TEXTURETYPE_FLOAT;
        } else if (this._engine._caps.textureHalfFloat && this._engine._caps.textureHalfFloatLinearFiltering) {
            type = Constants.TEXTURETYPE_HALF_FLOAT;
        }

        for (let i = 0; i < PrePassRenderer.TextureFormats.length; ++i) {
            const format = PrePassRenderer.TextureFormats[i].format;
            if (PrePassRenderer.TextureFormats[i].type === Constants.TEXTURETYPE_FLOAT) {
                PrePassRenderer.TextureFormats[i].type = type;
                if (
                    type === Constants.TEXTURETYPE_FLOAT &&
                    (format === Constants.TEXTUREFORMAT_R || format === Constants.TEXTUREFORMAT_RG || format === Constants.TEXTUREFORMAT_RGBA) &&
                    !this._engine._caps.supportFloatTexturesResolve
                ) {
                    // We don't know in advance if the texture will be used as a resolve target, so we revert to half_float if the extension to resolve full float textures is not supported
                    PrePassRenderer.TextureFormats[i].type = Constants.TEXTURETYPE_HALF_FLOAT;
                }
            }
        }

        RegisterPrePassRendererSceneComponent(PrePassRenderer);
        RegisterGeometryBufferRendererSceneComponent(GeometryBufferRenderer);
        PrePassRenderer._SceneComponentInitialization(this._scene);
        this.defaultRT = this._createRenderTarget("sceneprePassRT", null);
        this._sceneTargets.push(this.defaultRT);
        this._currentTarget = this.defaultRT;
    }

    /**
     * Creates a new PrePassRenderTarget
     * This should be the only way to instantiate a `PrePassRenderTarget`
     * @param name Name of the `PrePassRenderTarget`
     * @param renderTargetTexture RenderTarget the `PrePassRenderTarget` will be attached to.
     * Can be `null` if the created `PrePassRenderTarget` is attached to the scene (default framebuffer).
     * @internal
     */
    public _createRenderTarget(name: string, renderTargetTexture: Nullable<RenderTargetTexture>): PrePassRenderTarget {
        const rt = this._newRenderTarget(name, renderTargetTexture);

        if (this._enabled) {
            // The pre-pass renderer is already enabled, so make sure we create the render target with the correct number of textures
            this._update();
        }

        return rt;
    }

    private _newRenderTarget(name: string, renderTargetTexture: Nullable<RenderTargetTexture>, width = this._engine.getRenderWidth(), height = this._engine.getRenderHeight()) {
        const rt = new PrePassRenderTarget(name, renderTargetTexture, { width, height }, 0, this._scene, {
            generateMipMaps: false,
            generateStencilBuffer: this._engine.isStencilEnable,
            defaultType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            types: [],
            drawOnlyOnFirstAttachmentByDefault: true,
        });

        this.renderTargets.push(rt);
        if (renderTargetTexture) {
            this._plan ??= CreatePrePassTexturePlan();
        }

        return rt;
    }

    /**
     * Gets the target of the scene for a camera: the one that has the size of the camera's output. Cameras whose outputs have different
     * sizes each keep their target from frame to frame, instead of resizing (reallocating) a shared one at each camera.
     * @param camera the camera about to render the scene
     * @returns the target the scene renders this camera in
     */
    private _getSceneTarget(camera: Camera): PrePassRenderTarget {
        const defaultRT = this.defaultRT;
        const canvasWidth = this._engine.getRenderWidth(true);
        const canvasHeight = this._engine.getRenderHeight(true);
        if (this._keepsCanvasSize) {
            // The geometry buffer or depth peeling renderer shares textures of the default target: the scene keeps that single target, at
            // the size of the canvas, for every camera, as it always did
            return this._useSceneTarget(defaultRT, null, defaultRT.getRenderWidth() !== canvasWidth || defaultRT.getRenderHeight() !== canvasHeight);
        }
        const last = this._lastSceneTarget;
        if (
            last &&
            !camera.isRigCamera &&
            !camera._multiviewTexture &&
            this._scene.getFrameId() === this._lastCameraFrame &&
            (GetCameraOutput(camera)?.uniqueId ?? -1) === this._lastCameraOutputId
        ) {
            // This camera overlays its image on the one the previous camera drew to the same output in this frame, whose color _beforeDraw
            // does not clear: it renders through the same target, whatever changed since (a texture first rendered between the two cameras)
            last._renderId = this._sceneRenderId;
            return last;
        }

        let output = camera.outputRenderTarget;
        let wrapper = output ? output.renderTarget : null;
        if (
            wrapper &&
            (camera._multiviewTexture ||
                output!.getViewCount() !== 1 ||
                ((wrapper.width !== canvasWidth || wrapper.height !== canvasHeight) && this._outputRequiresCanvasSize(output!, camera)))
        ) {
            // Both eyes at once (not a draw that a target of the scene, single view, receives), or post-processes keeping state sized from
            // their input on a camera drawing to this output: a target of the size of the canvas, as before
            output = null;
            wrapper = null;
        }
        const width = wrapper ? wrapper.width : canvasWidth;
        const height = wrapper ? wrapper.height : canvasHeight;
        const targets = this._sceneTargets;
        for (let i = 0; i < targets.length; i++) {
            if (targets[i].getRenderWidth() === width && targets[i].getRenderHeight() === height) {
                return this._useSceneTarget(targets[i], output, false);
            }
        }
        // No target has this size. A target whose outputs were all resized away from its size or disposed follows them: the one this output
        // rendered through first (like the eyes of an XR camera, resized together), the default one first (it takes the size of the first
        // output of the scene), then any other. A target that an output still has the size of is kept, even when no camera rendered through
        // it lately (cameras rendered in turn): _sweepSceneTargets releases it once no camera renders through it anymore.
        let free: Nullable<PrePassRenderTarget> = null;
        for (let i = 0; i < targets.length; i++) {
            const left = this._outputsLeft(targets[i], canvasWidth, canvasHeight);
            if (left && (targets[i]._renderId < 0 || targets[i]._outputs.indexOf(output) !== -1)) {
                free = targets[i];
                break;
            }
            free ??= left ? targets[i] : null;
        }
        return this._useSceneTarget(free ?? this._createSceneTarget(width, height), output, true);
    }

    // True if the outputs a target of the scene rendered for (null: the canvas) all have another size now, or were disposed
    private _outputsLeft(target: PrePassRenderTarget, canvasWidth: number, canvasHeight: number): boolean {
        const outputs = target._outputs;
        for (let i = 0; i < outputs.length; i++) {
            const wrapper = outputs[i]?.renderTarget;
            if ((wrapper || !outputs[i]) && (wrapper?.width ?? canvasWidth) === target.getRenderWidth() && (wrapper?.height ?? canvasHeight) === target.getRenderHeight()) {
                return false;
            }
        }
        return true;
    }

    // Records that a camera renders the scene through a target, for an output (null: the canvas) whose size the target has (or takes when
    // it is bound, see PrePassRenderTarget._checkSize). A claimed target is given to this output: the outputs it rendered for no longer follow it.
    private _useSceneTarget(target: PrePassRenderTarget, output: Nullable<RenderTargetTexture>, claim: boolean): PrePassRenderTarget {
        if (claim) {
            target._outputs.length = 0;
        }
        if (target._outputs.indexOf(output) === -1) {
            target._outputs.push(output);
        }
        target._output = output;
        target._renderId = this._sceneRenderId;
        return target;
    }

    private _createSceneTarget(width: number, height: number): PrePassRenderTarget {
        const defaultRT = this.defaultRT;
        const rt = this._newRenderTarget(defaultRT.name, null, width, height);
        this._sceneTargets.push(rt);
        // The textures, samples, post-processes and state that _enable gave the default target
        rt.updateCount(this.mrtCount, { types: this._mrtTypes, formats: this._mrtFormats }, this._mrtNames.concat("prePass_DepthBuffer"));
        if (rt.samples !== defaultRT.samples) {
            rt.samples = defaultRT.samples;
        }
        rt._beforeCompositionPostProcesses.push(...defaultRT._beforeCompositionPostProcesses);
        rt.enabled = defaultRT.enabled;
        return rt;
    }

    // Once per render of the scene: forgets the disposed outputs of the targets of the scene (an XR session creates new ones), and releases
    // the targets no camera rendered through for _UnusedSceneTargetRenders renders (their output was resized or disposed, or its camera is
    // no longer rendered). The default target is kept: when idle, it replaces the target cameras rendered through last.
    private _sweepSceneTargets(): void {
        const targets = this._sceneTargets;
        const defaultRT = this.defaultRT;
        const oldest = this._sceneRenderId - PrePassRenderer._UnusedSceneTargetRenders;
        let latest: Nullable<PrePassRenderTarget> = null;
        for (let i = targets.length - 1; i >= 0; i--) {
            const target = targets[i];
            const outputs = target._outputs;
            for (let j = outputs.length - 1; j >= 0; j--) {
                if (outputs[j] && !outputs[j]!.renderTarget) {
                    outputs.splice(j, 1);
                }
            }
            if (target._output && !target._output.renderTarget) {
                target._output = null;
            }
            if (target !== defaultRT && target._renderId < oldest) {
                // (removes itself from the list)
                target.dispose();
            } else if (target !== defaultRT && (!latest || target._renderId >= latest._renderId)) {
                latest = target;
            }
        }
        if (latest && defaultRT._renderId < oldest) {
            // (released first, to hold less memory)
            defaultRT._output = latest._output;
            defaultRT._outputs.length = 0;
            defaultRT._outputs.push(...latest._outputs);
            defaultRT._renderId = latest._renderId;
            const size = { width: latest.getRenderWidth(), height: latest.getRenderHeight() };
            latest.dispose();
            defaultRT.resize(size);
            defaultRT._internalTextureDirty = true;
        }
    }

    /**
     * @param camera a camera rendering the scene
     * @returns true if the camera renders the scene in a target of the size of the canvas, whatever the size of its output: one of its
     * post-processes keeps state sized from its input that the cameras share, or keeps it per camera while a texture taking part in this
     * render renders it too (its prepass has the size of the canvas, and the post-process is activated for it with the input it was last
     * given: fed at two sizes, the state would be created again at every pass). Only the planned textures count (see prePassTexturePlan).
     */
    private _cameraRequiresCanvasSize(camera: Camera): boolean {
        const postProcesses = camera._postProcesses;
        if (KeepsSizedState(postProcesses, "shared")) {
            return true;
        }
        const plan = this._plan;
        if (!plan || !KeepsSizedState(postProcesses, "perCamera")) {
            return false;
        }
        for (let k = 0; k < plan.live.length; k++) {
            const i = plan.live[k];
            const texture = plan.targets[i]!.renderTargetTexture!;
            for (let eye = 0; !texture.noPrePassRenderer && CountsIn(plan, i, this._sceneRenderId) && eye < GetPlannedCameraCount(plan, i); eye++) {
                // (a texture without post-processes renders none of the camera)
                const source = GetPlannedPostProcesses(plan, i, eye, this._sceneTextureCamera);
                if (source && KeepsSizedState(postProcesses, "perCamera", source)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * The cameras drawing to the same output overlay their images there: the scene does not clear the output between them, so each one
     * must render through the target the previous ones drew into. If one of them needs the size of the canvas, they all render at it.
     * @param output the output of the camera
     * @param camera the camera about to render the scene
     * @returns true if a camera drawing to this output has post-processes that need a target of the size of the canvas
     */
    private _outputRequiresCanvasSize(output: RenderTargetTexture, camera: Camera): boolean {
        if (this._cameraRequiresCanvasSize(camera)) {
            return true;
        }
        const cameras = this._scene.activeCameras;
        for (let i = 0; cameras && i < cameras.length; i++) {
            for (let j = -1; j < cameras[i]._rigCameras.length; j++) {
                const other = j < 0 ? cameras[i] : cameras[i]._rigCameras[j];
                if (other !== camera && other.outputRenderTarget === output && this._cameraRequiresCanvasSize(other)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * @internal
     * Called by a PrePassRenderTarget of this renderer when it is disposed
     * @param renderTarget the disposed target
     */
    public _onRenderTargetDisposed(renderTarget: PrePassRenderTarget): void {
        const index = this._sceneTargets.indexOf(renderTarget);
        if (index !== -1) {
            this._sceneTargets.splice(index, 1);
        }
        if (this._currentTarget === renderTarget) {
            this._currentTarget = this.defaultRT;
        }
        if (this._lastSceneTarget === renderTarget) {
            this._lastSceneTarget = null;
        }
        if (renderTarget.renderTargetTexture && this._plan) {
            ReleasePrePassTarget(this._plan, renderTarget);
        }
    }

    /**
     * Stops counting the renders by hand of a render target texture (texture.render() called by the app, from an observer say). Such a
     * texture counts with the camera it renders with from its first render until the texture or the camera is disposed, however sparse its
     * renders are: its prepass, and that camera when its post-processes keep state sized from their input (TAA), keep the size of the
     * canvas. Call this when the app stops rendering it by hand without disposing it (it is scheduled by another camera now, say). A later
     * render by hand counts again. The cameras scheduling it (lists of render targets, materials) are not affected.
     * @param texture the render target texture
     * @param camera the camera it was rendered with by hand (default: every camera)
     */
    public releaseManualRenders(texture: RenderTargetTexture, camera?: Camera): void {
        if (texture._prePassRenderTarget && this._plan) {
            ReleaseManualRenders(this._plan, texture._prePassRenderTarget, camera, this._sceneTextureCamera);
        }
    }

    /**
     * @internal
     * Called before a render target texture draws without its prepass, rendering the post-processes of the active camera: their first one
     * takes its own input back if a prepass target is its input (one of the scene, linked by the camera's last render of the scene, or the
     * texture's own), so that the texture clears and draws there, not into that prepass target. Linked again by the next pass using it.
     */
    public _unlinkCameraInput(): void {
        const first = this._scene.activeCamera ? this._getFirstPostProcess(this._scene.activeCamera._postProcesses) : null;
        const linked = first?._prePassLink;
        // (the target linked to it, found from it; only while it has the input the prepass installed: the app may have set another since)
        if (linked && linked._outputPostProcess === first && first._forcedOutputTexture && first._forcedOutputTexture === first._prePassInput) {
            this._unlinkInternalTexture(linked);
        }
    }

    /**
     * Indicates if rendering a prepass is supported
     */
    public get isSupported() {
        return this._scene.getEngine().getCaps().drawBuffersExtension;
    }

    /**
     * Sets the proper output textures to draw in the engine.
     * @param effect The effect that is drawn. It can be or not be compatible with drawing to several output textures.
     * @param subMesh Submesh on which the effect is applied
     */
    public bindAttachmentsForEffect(effect: Effect, subMesh: SubMesh) {
        const material = subMesh.getMaterial();
        const isPrePassCapable = material && material.isPrePassCapable;
        const excluded = material && this.excludedMaterials.indexOf(material) !== -1;

        if (this.enabled && this._currentTarget.enabled) {
            if (effect._multiTarget && isPrePassCapable && !excluded) {
                this._engine.bindAttachments(this._multiRenderAttachments);
            } else {
                if (this._engine._currentRenderTarget) {
                    this._engine.bindAttachments(this._defaultAttachments);
                } else {
                    this._engine.restoreSingleAttachment();
                }

                if (this._geometryBuffer && this.currentRTisSceneRT && !excluded) {
                    this._geometryBuffer.renderList!.push(subMesh.getRenderingMesh());
                }
            }
        }
    }

    private _reinitializeAttachments() {
        const multiRenderLayout = [];
        const clearLayout = [false];
        const clearDepthLayout = [false];
        const defaultLayout = [true];

        for (let i = 0; i < this.mrtCount; i++) {
            multiRenderLayout.push(true);

            if (i > 0) {
                if (this._useSpecificClearForDepthTexture && this._mrtLayout[i] === Constants.PREPASS_DEPTH_TEXTURE_TYPE) {
                    clearLayout.push(false);
                    clearDepthLayout.push(true);
                } else {
                    clearLayout.push(true);
                    clearDepthLayout.push(false);
                }
                defaultLayout.push(false);
            }
        }

        this._multiRenderAttachments = this._engine.buildTextureLayout(multiRenderLayout);
        this._clearAttachments = this._engine.buildTextureLayout(clearLayout);
        this._clearDepthAttachments = this._engine.buildTextureLayout(clearDepthLayout);
        this._defaultAttachments = this._engine.buildTextureLayout(defaultLayout);
    }

    private _resetLayout() {
        for (let i = 0; i < PrePassRenderer.TextureFormats.length; i++) {
            this._textureIndices[PrePassRenderer.TextureFormats[i].purpose] = -1;
        }

        this._textureIndices[Constants.PREPASS_COLOR_TEXTURE_TYPE] = 0;
        this._mrtLayout = [Constants.PREPASS_COLOR_TEXTURE_TYPE];
        this._mrtTypes = [PrePassRenderer.TextureFormats[Constants.PREPASS_COLOR_TEXTURE_TYPE].type];
        this._mrtFormats = [PrePassRenderer.TextureFormats[Constants.PREPASS_COLOR_TEXTURE_TYPE].format];
        this._mrtNames = [PrePassRenderer.TextureFormats[Constants.PREPASS_COLOR_TEXTURE_TYPE].name];
        this.mrtCount = 1;
    }

    private _updateGeometryBufferLayout() {
        this._refreshGeometryBufferRendererLink();

        if (this._geometryBuffer) {
            this._geometryBuffer._resetLayout();

            const texturesActivated = [];

            for (let i = 0; i < this._mrtLayout.length; i++) {
                texturesActivated.push(false);
            }

            this._geometryBuffer._linkInternalTexture(this.defaultRT.getInternalTexture()!);

            const matches = [
                {
                    prePassConstant: Constants.PREPASS_DEPTH_TEXTURE_TYPE,
                    geometryBufferConstant: GeometryBufferRenderer.DEPTH_TEXTURE_TYPE,
                },
                {
                    prePassConstant: Constants.PREPASS_NORMAL_TEXTURE_TYPE,
                    geometryBufferConstant: GeometryBufferRenderer.NORMAL_TEXTURE_TYPE,
                },
                {
                    prePassConstant: Constants.PREPASS_POSITION_TEXTURE_TYPE,
                    geometryBufferConstant: GeometryBufferRenderer.POSITION_TEXTURE_TYPE,
                },
                {
                    prePassConstant: Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE,
                    geometryBufferConstant: GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE,
                },
                {
                    prePassConstant: Constants.PREPASS_VELOCITY_TEXTURE_TYPE,
                    geometryBufferConstant: GeometryBufferRenderer.VELOCITY_TEXTURE_TYPE,
                },
            ];

            // replace textures in the geometryBuffer RT
            for (let i = 0; i < matches.length; i++) {
                const index = this._mrtLayout.indexOf(matches[i].prePassConstant);
                if (index !== -1) {
                    this._geometryBuffer._forceTextureType(matches[i].geometryBufferConstant, index);
                    texturesActivated[index] = true;
                }
            }

            this._geometryBuffer._setAttachments(this._engine.buildTextureLayout(texturesActivated));
        }
    }

    /**
     * Restores attachments for single texture draw.
     */
    public restoreAttachments() {
        if (this.enabled && this._currentTarget.enabled && this._defaultAttachments) {
            if (this._engine._currentRenderTarget) {
                this._engine.bindAttachments(this._defaultAttachments);
            } else {
                this._engine.restoreSingleAttachment();
            }
        }
    }

    /**
     * @internal
     */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    public _beforeDraw(camera?: Camera, faceIndex?: number, layer?: number) {
        // const previousEnabled = this._enabled && this._currentTarget.enabled;

        if (this._isDirty) {
            this._update();
        }

        if (!this._enabled || !this._currentTarget.enabled) {
            return;
        }

        if (this._geometryBuffer) {
            this._geometryBufferRenderList.length = 0;
            if (this._geometryBuffer.renderList !== this._geometryBufferRenderList) {
                this._geometryBuffer.renderList = this._geometryBufferRenderList;
            }
        }

        // A render target texture leaving the post-processes of its camera to its prepass (RenderTargetTexture._prePassPreparesFrame): they
        // are prepared once per render, before it draws (TAA prepares the jitter of its geometry), with this target already their input
        const texture = camera ? null : this._currentTarget.renderTargetTexture;
        const prepares = !!texture?._prePassPreparesFrame;
        let bound = false;
        if (prepares) {
            this._currentTarget._checkSize();
            this._setupOutputForThisPass(this._currentTarget);
            texture!._prePassPreparesFrame = this._scene.postProcessManager._prepareFrame(texture!.getInternalTexture());
            // The first post-process takes this target as input: preparing it bound this target, which is not bound again (each bind
            // resolves the bound target when multisampled). Only the viewport it bound with is replaced by the one this bind would set.
            bound = this._engine._currentRenderTarget === this._currentTarget.renderTarget;
            const viewport = bound ? this._engine.currentViewport : null;
            if (viewport) {
                this._engine.setViewport(viewport);
            }
        }

        if (!bound) {
            this._bindFrameBuffer();
        }
        if (camera) {
            const output = GetCameraOutput(camera);
            const frame = this._scene.getFrameId();
            const outputId = output?.uniqueId ?? -1;
            // Consecutive overlay cameras accumulate color on one destination. Rig views
            // can select different slices of the same wrapper and must start independently.
            const shared = !camera.isRigCamera && !camera._multiviewTexture && frame === this._lastCameraFrame && outputId === this._lastCameraOutputId;
            this._clearAuxiliaryAttachments();
            if (!shared) {
                this._scene._clear(output?.clearColor);
            } else if (this._scene.autoClearDepthAndStencil) {
                this._engine.clear(null, false, true, true);
            }
            this._lastCameraFrame = camera.isRigCamera || camera._multiviewTexture ? -1 : frame;
            this._lastCameraOutputId = outputId;
        }
        if (!prepares) {
            this._setupOutputForThisPass(this._currentTarget, camera);
        }
    }

    /**
     * Sets an intermediary texture between prepass and postprocesses. This texture
     * will be used as input for post processes
     * @param rt The render target texture to use
     * @returns true if there are postprocesses that will use this texture,
     * false if there is no postprocesses - and the function has no effect
     */
    public setCustomOutput(rt: RenderTargetTexture) {
        const firstPP = this._postProcessesSourceForThisPass[0];
        if (!firstPP) {
            return false;
        }

        firstPP.inputTexture = firstPP._prePassInput = rt.renderTarget!;

        return true;
    }

    private _renderPostProcesses(prePassRenderTarget: PrePassRenderTarget, faceIndex?: number, layer?: number) {
        const firstPP = this._postProcessesSourceForThisPass[0];
        const camera = this._scene.activeCamera;
        const cameraOutput = GetCameraOutput(camera);
        const rtt = prePassRenderTarget.renderTargetTexture;

        // Build post process chain for this prepass post draw
        let postProcessChain = this._currentTarget._beforeCompositionPostProcesses;

        if (this._needsCompositionForThisPass) {
            postProcessChain = this._postProcessChainForThisPass;
            postProcessChain.length = 0;
            for (let index = 0; index < this._currentTarget._beforeCompositionPostProcesses.length; index++) {
                postProcessChain.push(this._currentTarget._beforeCompositionPostProcesses[index]);
            }
            postProcessChain.push(this._currentTarget.imageProcessingPostProcess);
        }

        if (rtt) {
            // (unless prepared before the texture drew, see _beforeDraw)
            if (!rtt._prePassPreparesFrame) {
                rtt._prepareFrame(this._scene, faceIndex, layer, rtt.useCameraPostProcesses);
            }
        } else if (firstPP) {
            this._scene.postProcessManager._prepareFrame();
        } else if (!postProcessChain.length) {
            if (cameraOutput) {
                cameraOutput._bindFrameBuffer();
            } else {
                this._engine.restoreDefaultFramebuffer();
            }
        }

        if (postProcessChain.length) {
            const destination = rtt ?? cameraOutput;
            const outputTexture = firstPP ? firstPP.inputTexture : (destination?.renderTarget ?? null);
            // An intermediate does not inherit the final eye or array slice.
            const output = outputTexture && destination?.renderTarget === outputTexture ? destination : null;
            this._scene.postProcessManager._prepareFrame(this._currentTarget.renderTarget?.texture, postProcessChain);
            this._scene.postProcessManager._directRender(
                postProcessChain,
                outputTexture,
                output,
                !rtt && !firstPP && !!cameraOutput,
                output || outputTexture?.isCube ? faceIndex : undefined,
                layer
            );
        }
    }

    /**
     * @internal
     */
    public _afterDraw(faceIndex?: number, layer?: number) {
        if (this._enabled && this._currentTarget.enabled) {
            this._renderPostProcesses(this._currentTarget, faceIndex, layer);
        }
    }

    /**
     * Clears the current prepass render target (in the sense of settings pixels to the scene clear color value)
     * @internal
     */
    public _clear() {
        if (this._isDirty) {
            this._update();
        }

        if (this._enabled && this._currentTarget.enabled) {
            this._bindFrameBuffer();

            this._clearAuxiliaryAttachments();
        }
    }

    private _clearAuxiliaryAttachments(): void {
        this._engine.bindAttachments(this._clearAttachments);
        this._engine.clear(this._clearColor, true, false, false);
        if (this._useSpecificClearForDepthTexture) {
            this._engine.bindAttachments(this._clearDepthAttachments);
            this._engine.clear(this._clearDepthColor, true, false, false);
        }
        this._engine.bindAttachments(this._defaultAttachments);
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _bindFrameBuffer() {
        if (this._enabled && this._currentTarget.enabled) {
            this._currentTarget._checkSize();
            const internalTexture = this._currentTarget.renderTarget;
            if (internalTexture) {
                this._engine.bindFramebuffer(internalTexture);
            }
        }
    }

    private _setEnabled(enabled: boolean) {
        this._enabled = enabled;
    }

    private _setRenderTargetEnabled(prePassRenderTarget: PrePassRenderTarget, enabled: boolean) {
        prePassRenderTarget.enabled = enabled;
        if (!enabled) {
            this._unlinkInternalTexture(prePassRenderTarget);
        }
    }

    /**
     * Adds an effect configuration to the prepass render target.
     * If an effect has already been added, it won't add it twice and will return the configuration
     * already present.
     * @param cfg the effect configuration
     * @returns the effect configuration now used by the prepass
     */
    public addEffectConfiguration(cfg: PrePassEffectConfiguration): PrePassEffectConfiguration {
        // Do not add twice
        for (let i = 0; i < this._effectConfigurations.length; i++) {
            if (this._effectConfigurations[i].name === cfg.name) {
                return this._effectConfigurations[i];
            }
        }

        this._effectConfigurations.push(cfg);
        if (cfg.clearColor) {
            this._clearColor.copyFrom(cfg.clearColor);
        }
        return cfg;
    }

    /**
     * Retrieves an effect configuration by name
     * @param name the name of the effect configuration
     * @returns the effect configuration, or null if not present
     */
    public getEffectConfiguration(name: string): Nullable<PrePassEffectConfiguration> {
        for (let i = 0; i < this._effectConfigurations.length; i++) {
            if (this._effectConfigurations[i].name === name) {
                return this._effectConfigurations[i];
            }
        }

        return null;
    }

    private _enable() {
        for (let i = 0; i < this._effectConfigurations.length; i++) {
            if (this._effectConfigurations[i].enabled) {
                this._enableTextures(this._effectConfigurations[i].texturesRequired);
            }
        }

        // The targets keep the textures they were given, and what was drawn into them in this frame, when the purposes, types and formats
        // are unchanged, in order (TextureFormats can be changed, and the prepass disabled in between). Only built when the prepass updates.
        const layout = `${this._mrtLayout}|${this._mrtTypes}|${this._mrtFormats}`;
        const layoutChanged = layout !== this._installedLayout;
        if (layoutChanged) {
            this._installedLayout = layout;
            // The targets no longer hold what the previous camera of the frame drew: the next one does not overlay it (see _beforeDraw)
            this._lastCameraFrame = -1;
        }

        for (let i = 0; i < this.renderTargets.length; i++) {
            if (layoutChanged || this.renderTargets[i].count !== this.mrtCount) {
                this.renderTargets[i].updateCount(this.mrtCount, { types: this._mrtTypes, formats: this._mrtFormats }, this._mrtNames.concat("prePass_DepthBuffer"));
            }

            this.renderTargets[i]._resetPostProcessChain();

            for (let j = 0; j < this._effectConfigurations.length; j++) {
                if (this._effectConfigurations[j].enabled) {
                    // TODO : subsurface scattering has 1 scene-wide effect configuration
                    // solution : do not stock postProcess on effectConfiguration, but in the prepassRenderTarget (hashmap configuration => postProcess)
                    // And call createPostProcess whenever the post process does not exist in the RT
                    if (!this._effectConfigurations[j].postProcess && this._effectConfigurations[j].createPostProcess) {
                        this._effectConfigurations[j].createPostProcess!();
                    }

                    if (this._effectConfigurations[j].postProcess) {
                        this.renderTargets[i]._beforeCompositionPostProcesses.push(this._effectConfigurations[j].postProcess!);
                    }
                }
            }
        }

        this._reinitializeAttachments();
        this._setEnabled(true);
        this._updateGeometryBufferLayout();
    }

    private _disable() {
        this._setEnabled(false);
        this._scene._setPreviousWorldMatricesRequired(this, false);

        for (let i = 0; i < this.renderTargets.length; i++) {
            this._setRenderTargetEnabled(this.renderTargets[i], false);
        }

        this._resetLayout();

        for (let i = 0; i < this._effectConfigurations.length; i++) {
            this._effectConfigurations[i].enabled = false;
        }
    }

    private _getPostProcessesSource(prePassRenderTarget: PrePassRenderTarget, camera?: Camera): Nullable<PostProcess>[] {
        if (camera) {
            return camera._postProcesses;
        } else if (prePassRenderTarget.renderTargetTexture) {
            if (prePassRenderTarget.renderTargetTexture.useCameraPostProcesses) {
                const camera = prePassRenderTarget.renderTargetTexture.activeCamera ? prePassRenderTarget.renderTargetTexture.activeCamera : this._scene.activeCamera;
                return camera ? camera._postProcesses : [];
            } else if (prePassRenderTarget.renderTargetTexture.postProcesses) {
                return prePassRenderTarget.renderTargetTexture.postProcesses;
            } else {
                return [];
            }
        } else {
            return this._scene.activeCamera ? this._scene.activeCamera._postProcesses : [];
        }
    }

    private _setupOutputForThisPass(prePassRenderTarget: PrePassRenderTarget, camera?: Camera) {
        // Order is : draw ===> prePassRenderTarget._postProcesses ==> ipp ==> camera._postProcesses
        const secondaryCamera = camera && this._scene.activeCameras && !!this._scene.activeCameras.length && this._scene.activeCameras.indexOf(camera) !== 0;
        const postProcessesSource = this._getPostProcessesSource(prePassRenderTarget, camera);
        this._postProcessesSourceForThisPass.length = 0;
        for (let index = 0; index < postProcessesSource.length; index++) {
            const postProcess = postProcessesSource[index];
            if (postProcess) {
                this._postProcessesSourceForThisPass.push(postProcess);
            }
        }
        this._scene.autoClear = true;

        const cameraHasImageProcessing = this._hasImageProcessing(this._postProcessesSourceForThisPass);
        this._needsCompositionForThisPass = !cameraHasImageProcessing && !this.disableGammaTransform && this._needsImageProcessing() && !secondaryCamera;

        const firstCameraPP = this._getFirstPostProcess(this._postProcessesSourceForThisPass);
        const firstPrePassPP = prePassRenderTarget._beforeCompositionPostProcesses && prePassRenderTarget._beforeCompositionPostProcesses[0];
        let firstPP = null;

        // Setting the scene-wide post process configuration
        this._scene.imageProcessingConfiguration.applyByPostProcess = this._needsCompositionForThisPass || cameraHasImageProcessing;

        // Create composition effect if needed
        if (this._needsCompositionForThisPass && !prePassRenderTarget.imageProcessingPostProcess) {
            prePassRenderTarget._createCompositionEffect();
        }

        // Setting the prePassRenderTarget as input texture of the first PP
        if (firstPrePassPP) {
            firstPP = firstPrePassPP;
        } else if (this._needsCompositionForThisPass) {
            firstPP = prePassRenderTarget.imageProcessingPostProcess;
        } else if (firstCameraPP) {
            firstPP = firstCameraPP;
        }

        this._linkInternalTexture(prePassRenderTarget, firstPP);
    }

    private _linkInternalTexture(prePassRenderTarget: PrePassRenderTarget, postProcess: Nullable<PostProcess>) {
        if (postProcess) {
            postProcess.autoClear = false;
            postProcess.inputTexture = postProcess._prePassInput = prePassRenderTarget.renderTarget!;
            // (one target is linked to a post-process at a time, the one whose input it has: the one before lets it go)
            const previous = postProcess._prePassLink;
            if (previous && previous !== prePassRenderTarget && previous._outputPostProcess === postProcess) {
                previous._outputPostProcess = null;
            }
            postProcess._prePassLink = prePassRenderTarget;
        }

        if (prePassRenderTarget._outputPostProcess !== postProcess) {
            if (prePassRenderTarget._outputPostProcess) {
                this._unlinkInternalTexture(prePassRenderTarget);
            }
            prePassRenderTarget._outputPostProcess = postProcess;
        }

        if (prePassRenderTarget._internalTextureDirty) {
            // (the geometry buffer renderer is linked with the default target: the other targets of the scene do not refresh the link)
            if (prePassRenderTarget === this.defaultRT || prePassRenderTarget.renderTargetTexture) {
                this._updateGeometryBufferLayout();
            }
            prePassRenderTarget._internalTextureDirty = false;
        }
    }

    /**
     * @internal
     */
    public _unlinkInternalTexture(prePassRenderTarget: PrePassRenderTarget) {
        if (prePassRenderTarget._outputPostProcess) {
            prePassRenderTarget._outputPostProcess.autoClear = true;
            prePassRenderTarget._outputPostProcess.restoreDefaultInputTexture();
            prePassRenderTarget._outputPostProcess._prePassLink = null;
            prePassRenderTarget._outputPostProcess = null;
        }
    }

    private _needsImageProcessing(): boolean {
        for (let i = 0; i < this._effectConfigurations.length; i++) {
            if (this._effectConfigurations[i].enabled && this._effectConfigurations[i].needsImageProcessing) {
                return true;
            }
        }

        return false;
    }

    private _hasImageProcessing(postProcesses: Nullable<PostProcess>[]): boolean {
        let isIPPAlreadyPresent = false;
        if (postProcesses) {
            for (let i = 0; i < postProcesses.length; i++) {
                if (postProcesses[i]?.getClassName() === "ImageProcessingPostProcess") {
                    isIPPAlreadyPresent = true;
                    break;
                }
            }
        }

        return isIPPAlreadyPresent;
    }

    /**
     * Internal, gets the first post proces.
     * @param postProcesses
     * @returns the first post process to be run on this camera.
     */
    private _getFirstPostProcess(postProcesses: Nullable<PostProcess>[]): Nullable<PostProcess> {
        for (let ppIndex = 0; ppIndex < postProcesses.length; ppIndex++) {
            if (postProcesses[ppIndex] !== null) {
                return postProcesses[ppIndex];
            }
        }
        return null;
    }

    /**
     * Marks the prepass renderer as dirty, triggering a check if the prepass is necessary for the next rendering.
     */
    public markAsDirty() {
        this._isDirty = true;
    }

    /**
     * Enables a texture on the MultiRenderTarget for prepass
     * @param types
     */
    private _enableTextures(types: number[]) {
        for (let i = 0; i < types.length; i++) {
            const type = types[i];

            if (this._textureIndices[type] === -1) {
                this._textureIndices[type] = this._mrtLayout.length;
                this._mrtLayout.push(type);

                this._mrtTypes.push(PrePassRenderer.TextureFormats[type].type);
                this._mrtFormats.push(PrePassRenderer.TextureFormats[type].format);
                this._mrtNames.push(PrePassRenderer.TextureFormats[type].name);
                this.mrtCount++;
            }

            if (type === Constants.PREPASS_VELOCITY_TEXTURE_TYPE || type === Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) {
                this._scene._setPreviousWorldMatricesRequired(this, true);
            }
        }
    }

    /**
     * Makes sure that the prepass renderer is up to date if it has been dirtified.
     */
    public update() {
        if (this._isDirty) {
            this._update();
        }
    }

    private _update() {
        this._disable();
        let enablePrePass = false;
        this._scene.imageProcessingConfiguration.applyByPostProcess = false;

        if (this._scene._depthPeelingRenderer && this._scene.useOrderIndependentTransparency) {
            this._scene._depthPeelingRenderer.setPrePassRenderer(this);
            enablePrePass = true;
        }

        for (let i = 0; i < this._scene.materials.length; i++) {
            if (this._scene.materials[i].setPrePassRenderer(this)) {
                enablePrePass = true;
            }
        }

        for (let i = 0; enablePrePass && i < this._sceneTargets.length; i++) {
            this._setRenderTargetEnabled(this._sceneTargets[i], true);
        }

        let postProcesses;
        const planned = this._plannedPostProcesses;

        for (let i = 0; i < this.renderTargets.length; i++) {
            if (this.renderTargets[i].renderTargetTexture) {
                // (a texture rendering the post-processes of the camera drawing it takes the layout of those of every camera scheduling it)
                const isPlanned =
                    !!this._plan &&
                    FollowsPlannedCameras(this.renderTargets[i]) &&
                    CollectPlannedPostProcesses(this._plan, this.renderTargets[i], this._sceneRenderId, this._sceneTextureCamera, planned);
                postProcesses = isPlanned ? planned : this._getPostProcessesSource(this.renderTargets[i]);
            } else {
                // When there are multiple active cameras, we have to choose one. We assume it's the first one and not scene.activeCamera, because in a number of cases,
                // _update() will be called from an async method, meaning the active camera will be the last one in the list of active cameras,
                // which is generally not the right camera to use for the prepass setup.
                const camera = this._scene.activeCameras && this._scene.activeCameras.length > 0 ? this._scene.activeCameras[0] : this._scene.activeCamera;
                if (!camera) {
                    continue;
                }

                postProcesses = camera._postProcesses;
            }

            if (!postProcesses) {
                continue;
            }

            const postProcessesSource = postProcesses;
            postProcesses = this._postProcessesForUpdate;
            postProcesses.length = 0;
            for (let j = 0; j < postProcessesSource.length; j++) {
                const postProcess = postProcessesSource[j];
                if (postProcess) {
                    postProcesses.push(postProcess);
                }
            }

            if (postProcesses) {
                for (let j = 0; j < postProcesses.length; j++) {
                    if (postProcesses[j].setPrePassRenderer(this)) {
                        this._setRenderTargetEnabled(this.renderTargets[i], true);
                        enablePrePass = true;
                    }
                }

                if (this._hasImageProcessing(postProcesses)) {
                    this._scene.imageProcessingConfiguration.applyByPostProcess = true;
                }
            }
        }

        // (holds no post-process past the update)
        planned.length = 0;
        if (this._plan) {
            this._plan.changed = false;
        }
        // The scene no longer renders a prepass (a render target texture still can): only the default target is kept
        for (let i = this._sceneTargets.length - 1; i > 0 && !this.defaultRT.enabled; i--) {
            this._sceneTargets[i].dispose();
        }

        this._markAllMaterialsAsPrePassDirty();
        this._isDirty = false;

        if (enablePrePass) {
            this._enable();
        }
    }

    private _markAllMaterialsAsPrePassDirty() {
        const materials = this._scene.materials;

        for (let i = 0; i < materials.length; i++) {
            materials[i].markAsDirty(Material.PrePassDirtyFlag);
        }
    }

    /**
     * Disposes the prepass renderer.
     */
    public dispose() {
        this._scene._setPreviousWorldMatricesRequired(this, false);
        for (let i = this.renderTargets.length - 1; i >= 0; i--) {
            this.renderTargets[i].dispose();
        }
        this._plan = null;

        for (let i = 0; i < this._effectConfigurations.length; i++) {
            if (this._effectConfigurations[i].dispose) {
                this._effectConfigurations[i].dispose!();
            }
        }
    }
}
