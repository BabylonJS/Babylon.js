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
import { GeometryBufferRenderer } from "../Rendering/geometryBufferRenderer.pure";
import { RegisterPrePassRendererSceneComponent } from "./prePassRendererSceneComponent.pure";
import { RegisterGeometryBufferRendererSceneComponent } from "./geometryBufferRendererSceneComponent.pure";

function GetCameraOutput(camera: Nullable<Camera>): Nullable<RenderTargetTexture> {
    // The composition shader is single-view. A multiview attachment requires a view-aware pass.
    const output = camera?.outputRenderTarget;
    return !camera?._multiviewTexture && output?.getViewCount() === 1 && output.renderTarget ? output : null;
}

/**
 * The prepass targets of render target textures that the scene schedules in a render, each with the camera scheduling it (null: the
 * render targets of the scene); a texture scheduled by two cameras is in it twice. The arrays are reused from render to render, and
 * clearing the list releases its entries: no camera is held past the renders it scheduled textures in.
 */
class ScheduledTargets {
    /** The prepass targets (null: released) */
    public readonly targets: Nullable<PrePassRenderTarget>[] = [];
    /** The camera scheduling each of them (null: the scene) */
    public readonly cameras: Nullable<Camera>[] = [];
    /** The number of entries */
    public count = 0;
    // True if the entries differ from the ones the list had before begin() (in content or order)
    public changed = false;
    private _previousCount = 0;

    // Starts the entries of a new render, written over the previous ones: an unchanged schedule is detected without allocating
    public begin(): void {
        this._previousCount = this.count;
        this.count = 0;
        this.changed = false;
    }

    /**
     * Adds an entry
     * @param target the prepass target of a scheduled texture
     * @param camera the camera scheduling it (null: the scene)
     */
    public push(target: PrePassRenderTarget, camera: Nullable<Camera>): void {
        const index = this.count++;
        if (this.targets[index] !== target || this.cameras[index] !== camera) {
            this.targets[index] = target;
            this.cameras[index] = camera;
            this.changed = true;
        }
    }

    // Ends the entries of the render started by begin(): releases the previous entries past them
    public end(): void {
        for (let i = this.count; i < this._previousCount; i++) {
            this.targets[i] = null;
            this.cameras[i] = null;
        }
        if (this.count !== this._previousCount) {
            this.changed = true;
        }
        this._previousCount = this.count;
    }

    /**
     * @param target the prepass target of a texture
     * @param camera a camera (null: the scene)
     * @returns true if the list has this entry
     */
    public has(target: PrePassRenderTarget, camera: Nullable<Camera>): boolean {
        for (let i = 0; i < this.count; i++) {
            if (this.targets[i] === target && this.cameras[i] === camera) {
                return true;
            }
        }
        return false;
    }

    // (a disposed target)
    public remove(target: PrePassRenderTarget): void {
        for (let i = 0; i < this.count; i++) {
            if (this.targets[i] === target) {
                this.targets[i] = null;
                this.cameras[i] = null;
            }
        }
    }

    /**
     * Removes the entries of a camera that scheduled textures again
     * @param camera the camera
     * @param targets the targets it schedules now
     * @param first the index of the first of them in targets
     * @param count how many they are
     * @returns true if the camera scheduled other targets
     */
    public replace(camera: Camera, targets: Nullable<PrePassRenderTarget>[], first: number, count: number): boolean {
        let removed = 0;
        let changed = false;
        for (let i = 0; i < this.count; i++) {
            if (this.cameras[i] === camera) {
                const index = targets.indexOf(this.targets[i], first);
                if (index === -1 || index >= first + count) {
                    changed = true;
                }
                this.targets[i] = null;
                this.cameras[i] = null;
                removed++;
            }
        }
        return changed || removed !== count;
    }

    /** Releases every entry */
    public clear(): void {
        for (let i = 0; i < this.count; i++) {
            this.targets[i] = null;
            this.cameras[i] = null;
        }
        this.count = 0;
    }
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
    // The textures that the prepass targets were last given (see _enable)
    private _targetLayout: number[] = [];
    private _targetTypes: number[] = [];
    private _targetFormats: number[] = [];
    private _textureIndices: number[] = [];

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
        this.defaultRT.samples = n;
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

    /**
     * The number of renders of the scene during which a target of the scene that no camera renders through is kept, before it is
     * released. Like the texture cache of a post-process, it lets a camera that is not rendered in every frame find its target again.
     */
    private static readonly _UnusedSceneTargetRenders = 100;

    // The targets of the scene besides the default one: one per size of camera output that no other target of the scene has.
    // Empty unless cameras render the scene to outputs of different sizes.
    private readonly _sceneTargets: PrePassRenderTarget[] = [];
    private _sceneRenderId = 0;
    // The target of the scene that a camera rendered through last (null: the default one)
    private _lastSceneTarget: Nullable<PrePassRenderTarget> = null;
    // What the scene schedules in its current render: the render targets of the scene and of the cameras about to be rendered, known before
    // any camera draws, and the other textures scheduled for each camera as it is rendered (through the materials of its meshes, ...). The
    // latter are kept for one more render, for the cameras drawn before the camera scheduling them (see _gatherRenderTargets).
    private readonly _listedTargets = new ScheduledTargets();
    private _gatheredTargets = new ScheduledTargets();
    private _previousGatheredTargets = new ScheduledTargets();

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
            prePassRenderTarget._renderedFrameId = this._scene.getFrameId();
            if (this._scene.frameGraph) {
                // (the frame graph renders the cameras: the scene schedules nothing for them, and the textures are not planned)
                this._clearSchedule();
            }
            // A texture rendered without the scene scheduling it (texture.render() from an observer): its first render tells that it takes
            // part in the frames (see _cameraRequiresCanvasSize). The render targets of the scene are rendered before _scheduleRenderTargets
            // stamps them: the list is searched in the first frame a texture is in it.
            if (
                !prePassRenderTarget._renderedByHand &&
                prePassRenderTarget._scheduledRenderId !== this._sceneRenderId &&
                prePassRenderTarget._gatheredRenderId !== this._sceneRenderId &&
                !(this._scene.renderTargetsEnabled && this._scene.customRenderTargets.indexOf(prePassRenderTarget.renderTargetTexture!) !== -1)
            ) {
                prePassRenderTarget._renderedByHand = true;
            }
        } else if (camera) {
            this._engine.currentRenderPassId = camera.renderPassId;
            // The target is selected for the up to date state of the prepass (_beforeDraw would only update it afterwards)
            if (this._isDirty) {
                this._update();
            }
            if (this._enabled && this.defaultRT.enabled) {
                this._currentTarget = this._getSceneTarget(camera);
                this._lastSceneTarget = this._currentTarget;
            } else {
                this._currentTarget = this.defaultRT;
            }
        } else {
            this._sceneRenderId++;
            // (what the cameras scheduled in the previous render is kept for one more render, see _gatherRenderTargets)
            const previous = this._previousGatheredTargets;
            previous.clear();
            this._previousGatheredTargets = this._gatheredTargets;
            this._gatheredTargets = previous;
            this._listedTargets.begin();
            this._forgetDisposedOutputs(this.defaultRT);
            if (this._sceneTargets.length) {
                for (let i = 0; i < this._sceneTargets.length; i++) {
                    this._forgetDisposedOutputs(this._sceneTargets[i]);
                }
                this._releaseUnusedSceneTargets();
            }
            if (this._scene.renderTargetsEnabled) {
                this._scheduleRenderTargets();
            } else {
                this._listedTargets.end();
            }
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
    // the prepass with buffers they create at the size of the canvas (or of the bound target, which then must keep that size).
    private get _keepsCanvasSize(): boolean {
        return !!this._geometryBuffer || (this._scene.useOrderIndependentTransparency && !!this._scene._depthPeelingRenderer);
    }

    /**
     * @internal
     * @param target the prepass target of a render target texture
     * @returns true if that prepass is rendered at the size of the canvas, as before, rather than at the size of the texture
     */
    public _keepsCanvasSizeFor(target: PrePassRenderTarget): boolean {
        if (this._keepsCanvasSize || this._requiresCanvasSize(this._getPostProcessesSource(target), false)) {
            return true;
        }
        // A texture rendering the post-processes of the camera drawing it, scheduled by several cameras: its prepass keeps one size in all
        // its renders, the size of the canvas if one of them needs it
        const texture = target.renderTargetTexture!;
        return (
            texture.useCameraPostProcesses &&
            !texture.activeCamera &&
            (this._isScheduledByCanvasSizedCamera(this._listedTargets, target) ||
                this._isScheduledByCanvasSizedCamera(this._gatheredTargets, target) ||
                this._isScheduledByCanvasSizedCamera(this._previousGatheredTargets, target))
        );
    }

    /**
     * The render targets of the scene and of the cameras about to be rendered are known before any camera draws: their prepass targets
     * exist from then on (the layout of the prepass, which the post-processes they render can change, is established before the first
     * camera draws rather than at their first render, between two cameras), and they are stamped, so that the size of a camera is decided
     * with them from the first frame they are listed in, and without them from the first frame they no longer are.
     * Once per render of the scene: one loop over these lists (empty for most cameras), which allocates nothing once the targets exist.
     */
    private _scheduleRenderTargets(): void {
        const scene = this._scene;
        let created = this._scheduleRenderTargetList(scene.customRenderTargets, null);
        const cameras = scene.activeCameras;
        if (cameras && cameras.length > 0) {
            for (let i = 0; i < cameras.length; i++) {
                created = this._scheduleCameraRenderTargets(cameras[i]) || created;
            }
        } else if (scene.activeCamera) {
            created = this._scheduleCameraRenderTargets(scene.activeCamera) || created;
        }
        this._listedTargets.end();
        if ((created || this._listedTargets.changed) && this._enabled) {
            // A texture rendering the post-processes of the camera drawing it takes the layout of those of every camera scheduling it: once
            // these cameras are known, when they change (not in steady frames)
            this._update();
        }
    }

    private _scheduleCameraRenderTargets(camera: Camera): boolean {
        // (the render targets of a rig camera are rendered with each of its eyes)
        let created = this._scheduleRenderTargetList(camera.customRenderTargets, camera);
        const eyes = camera._rigCameras;
        for (let i = 0; i < eyes.length; i++) {
            created = this._scheduleRenderTargetList(eyes[i].customRenderTargets, eyes[i]) || created;
        }
        return created;
    }

    /**
     * @param textures a list of render target textures
     * @param camera the camera whose render targets they are (null: the render targets of the scene)
     * @returns true if a prepass target was created for one of them
     */
    private _scheduleRenderTargetList(textures: Nullable<RenderTargetTexture[]>, camera: Nullable<Camera>): boolean {
        if (!textures) {
            return false;
        }
        let created = false;
        for (let i = 0; i < textures.length; i++) {
            const texture = textures[i];
            if (texture.noPrePassRenderer) {
                continue;
            }
            let target = texture._prePassRenderTarget;
            if (!target) {
                target = this._createScheduledTarget(texture);
                created = true;
            } else if (this._hasRenderedOnce(texture, target)) {
                continue;
            }
            target._scheduledRenderId = this._sceneRenderId;
            this._listedTargets.push(target, camera);
        }
        return created;
    }

    /**
     * @internal
     * Takes into account the render target textures that the scene schedules for a camera, besides the listed ones (through the materials of
     * the meshes it sees, its environment texture, scene components): called with the list the scene renders for the camera, before they
     * render and before the camera draws, whether or not they render in this frame (refresh rate). They replace the ones this camera
     * scheduled in the previous render, which the cameras drawn before it in this render use instead (they are known to it only now).
     * @param camera the camera being rendered
     * @param renderTargets the render target textures the scene renders for this camera
     */
    public _gatherRenderTargets(camera: Camera, renderTargets: SmartArrayNoDuplicate<RenderTargetTexture>): void {
        const gathered = this._gatheredTargets;
        const first = gathered.count;
        const renderId = this._sceneRenderId;
        const listed = this._listedTargets;
        let created = false;
        for (let i = 0; this._scene.renderTargetsEnabled && i < renderTargets.length; i++) {
            const texture = renderTargets.data[i];
            if (texture.noPrePassRenderer) {
                continue;
            }
            let target = texture._prePassRenderTarget;
            if (!target) {
                target = this._createScheduledTarget(texture);
                created = true;
            } else if (this._hasRenderedOnce(texture, target)) {
                continue;
            }
            target._gatheredRenderId = renderId;
            // (a texture listed by this camera, or by its rig camera, is planned already)
            if (target._scheduledRenderId === renderId && (listed.has(target, camera) || (!!camera.rigParent && listed.has(target, camera.rigParent)))) {
                continue;
            }
            gathered.push(target, camera);
        }
        // (the layout of the prepass follows the cameras scheduling a texture, see _scheduleRenderTargets)
        const changed = this._previousGatheredTargets.replace(camera, gathered.targets, first, gathered.count - first);
        if ((created || changed) && this._enabled) {
            this._update();
        }
    }

    // (as the scene component creates it when the texture is first rendered, but before, with the cameras the texture renders with)
    private _createScheduledTarget(texture: RenderTargetTexture): PrePassRenderTarget {
        const target = this._newRenderTarget(texture.name + "_prePassRTT", texture, this._engine.getRenderWidth(), this._engine.getRenderHeight());
        texture._prePassRenderTarget = target;
        return target;
    }

    /**
     * A texture rendered once (REFRESHRATE_RENDER_ONCE) that has rendered keeps its result without rendering again, until its refresh counter
     * is reset: it no longer takes part in the frames, except the one it rendered in (the render targets of the scene are rendered before
     * they are scheduled). Under snapshot rendering, the recorded frame renders it in every frame. Read without advancing the scheduler of
     * the texture.
     * @param texture a render target texture scheduled by the scene
     * @param target its prepass target
     * @returns true if the texture no longer takes part in the frames
     */
    private _hasRenderedOnce(texture: RenderTargetTexture, target: PrePassRenderTarget): boolean {
        return texture.refreshRate === 0 && texture.currentRefreshId !== -1 && target._renderedFrameId !== this._scene.getFrameId() && !this._engine.snapshotRendering;
    }

    /**
     * @param target the prepass target of a render target texture
     * @returns for a texture rendering the post-processes of the camera drawing it, scheduled in this render: the post-processes of every
     * camera scheduling it (null otherwise), whose layout its prepass takes
     */
    private _getScheduledPostProcesses(target: PrePassRenderTarget): Nullable<Nullable<PostProcess>[]> {
        const texture = target.renderTargetTexture!;
        if (!texture.useCameraPostProcesses || texture.activeCamera) {
            return null;
        }
        const postProcesses = this._scheduledPostProcesses;
        postProcesses.length = 0;
        let scheduled = this._addScheduledPostProcesses(this._listedTargets, target, postProcesses);
        scheduled = this._addScheduledPostProcesses(this._gatheredTargets, target, postProcesses) || scheduled;
        scheduled = this._addScheduledPostProcesses(this._previousGatheredTargets, target, postProcesses) || scheduled;
        return scheduled ? postProcesses : null;
    }

    private _addScheduledPostProcesses(scheduled: ScheduledTargets, target: PrePassRenderTarget, postProcesses: Nullable<PostProcess>[]): boolean {
        let found = false;
        for (let i = 0; i < scheduled.count; i++) {
            if (scheduled.targets[i] !== target) {
                continue;
            }
            found = true;
            // (the scene renders its render targets with its active camera, a rig camera renders its render targets with each eye)
            const scheduler = scheduled.cameras[i] ?? this._scene.activeCamera;
            if (!scheduler) {
                continue;
            }
            const eyes = scheduler._rigCameras;
            for (let j = 0; j < Math.max(1, eyes.length); j++) {
                const source = eyes.length ? eyes[j]._postProcesses : scheduler._postProcesses;
                for (let k = 0; k < source.length; k++) {
                    if (postProcesses.indexOf(source[k]) === -1) {
                        postProcesses.push(source[k]);
                    }
                }
            }
        }
        return found;
    }

    private _clearSchedule(): void {
        this._listedTargets.clear();
        this._gatheredTargets.clear();
        this._previousGatheredTargets.clear();
    }

    /**
     * @param texture a render target texture
     * @param scheduler the camera scheduling it (null: the scene)
     * @param camera the camera being rendered, or evaluated
     * @returns the camera whose post-processes the texture renders when they are the ones of its camera: its own camera, else the camera
     * scheduling it (the camera given, when it is one of the eyes of that camera, or when the scene schedules it), else the camera given
     */
    private _getTextureCamera(texture: RenderTargetTexture, scheduler: Nullable<Camera>, camera: Nullable<Camera>): Nullable<Camera> {
        if (texture.activeCamera) {
            return texture.activeCamera;
        }
        if (!scheduler || scheduler === camera || (camera && camera.rigParent === scheduler)) {
            return camera;
        }
        return scheduler._rigCameras.length > 0 ? scheduler._rigCameras[0] : scheduler;
    }

    /**
     * @param scheduled textures scheduled in this render, with the cameras scheduling them
     * @param camera the camera evaluated
     * @param postProcesses its post-processes
     * @returns true if one of these textures renders one of these post-processes that needs a prepass of the size of the canvas
     */
    private _schedulesCanvasSizedPostProcess(scheduled: ScheduledTargets, camera: Camera, postProcesses: Nullable<PostProcess>[]): boolean {
        for (let i = 0; i < scheduled.count; i++) {
            const texture = scheduled.targets[i]?.renderTargetTexture;
            if (!texture || texture.noPrePassRenderer) {
                continue;
            }
            const source = texture.useCameraPostProcesses ? this._getTextureCamera(texture, scheduled.cameras[i], camera)!._postProcesses : texture.postProcesses;
            if (source && this._sharesCanvasSizedPostProcess(postProcesses, source)) {
                return true;
            }
        }
        return false;
    }

    private _sharesCanvasSizedPostProcess(postProcesses: Nullable<PostProcess>[], source: Nullable<PostProcess>[]): boolean {
        for (let j = 0; j < postProcesses.length; j++) {
            const postProcess = postProcesses[j];
            if (postProcess && postProcess._requiresCanvasSizedPrePass && source.indexOf(postProcess) !== -1) {
                return true;
            }
        }
        return false;
    }

    /**
     * @param scheduled textures scheduled in this render, with the cameras scheduling them
     * @param target the prepass target of a texture rendering the post-processes of the camera drawing it
     * @returns true if a camera scheduling it in this render has post-processes needing a prepass of the size of the canvas
     */
    private _isScheduledByCanvasSizedCamera(scheduled: ScheduledTargets, target: PrePassRenderTarget): boolean {
        for (let i = 0; i < scheduled.count; i++) {
            if (scheduled.targets[i] !== target) {
                continue;
            }
            // (the scene renders its render targets with its active camera)
            const scheduler = scheduled.cameras[i] ?? this._scene.activeCamera;
            if (!scheduler) {
                continue;
            }
            const eyes = scheduler._rigCameras;
            if (eyes.length === 0 ? this._requiresCanvasSize(scheduler._postProcesses, false) : this._eyesRequireCanvasSize(eyes)) {
                return true;
            }
        }
        return false;
    }

    private _eyesRequireCanvasSize(eyes: Camera[]): boolean {
        for (let i = 0; i < eyes.length; i++) {
            if (this._requiresCanvasSize(eyes[i]._postProcesses, false)) {
                return true;
            }
        }
        return false;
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
    private readonly _scheduledPostProcesses: Nullable<PostProcess>[] = [];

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
        const rt = this._newRenderTarget(name, renderTargetTexture, this._engine.getRenderWidth(), this._engine.getRenderHeight());

        if (this._enabled) {
            // The pre-pass renderer is already enabled, so make sure we create the render target with the correct number of textures
            this._update();
        }

        return rt;
    }

    private _newRenderTarget(name: string, renderTargetTexture: Nullable<RenderTargetTexture>, width: number, height: number): PrePassRenderTarget {
        const rt = new PrePassRenderTarget(name, renderTargetTexture, { width, height }, 0, this._scene, {
            generateMipMaps: false,
            generateStencilBuffer: this._engine.isStencilEnable,
            defaultType: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            types: [],
            drawOnlyOnFirstAttachmentByDefault: true,
        });

        this.renderTargets.push(rt);

        return rt;
    }

    /**
     * Gets the target of the scene for a camera: the one that has the size of the camera's output. Cameras whose outputs have
     * different sizes each keep their target from frame to frame, instead of resizing (reallocating) a shared one at each camera.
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
            this._useSceneTarget(defaultRT, null, defaultRT.getRenderWidth() !== canvasWidth || defaultRT.getRenderHeight() !== canvasHeight);
            return defaultRT;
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
            // does not clear: it renders through the same target, whatever changed since that camera selected it (a render target texture
            // rendering the post-processes of this camera, first rendered from an observer or a material after the previous camera drew:
            // nothing tells about it before, unlike the listed ones, see _scheduleRenderTargets)
            last._sceneRenderId = this._sceneRenderId;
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
            // their input across cameras, on a camera drawing to this output: a target of the size of the canvas, as before
            output = null;
            wrapper = null;
        }
        const width = wrapper ? wrapper.width : canvasWidth;
        const height = wrapper ? wrapper.height : canvasHeight;
        if (defaultRT.getRenderWidth() === width && defaultRT.getRenderHeight() === height) {
            this._useSceneTarget(defaultRT, output, false);
            return defaultRT;
        }
        return this._findSceneTarget(output, width, height);
    }

    /**
     * @param postProcesses the post-processes of a camera
     * @param sceneCamera true for the post-processes of a camera rendering the scene, false for those a render target texture renders
     * @returns true if one of them keeps state sized from its input that the cameras it processes share. A post-process keeping that state
     * per camera (a TAA history) does not share it between the cameras rendering the scene, but does with a render target texture
     * rendering the post-processes of its camera (the same camera, at another size)
     */
    private _requiresCanvasSize(postProcesses: Nullable<PostProcess>[], sceneCamera: boolean): boolean {
        for (let i = 0; i < postProcesses.length; i++) {
            const postProcess = postProcesses[i];
            if (postProcess && postProcess._requiresCanvasSizedPrePass && !(sceneCamera && postProcess._keepsSizedStatePerCamera)) {
                return true;
            }
        }
        return false;
    }

    /**
     * @param camera a camera rendering the scene
     * @returns true if the camera renders the scene in a target of the size of the canvas, whatever the size of its output: one of its
     * post-processes keeps state sized from its input that cameras share, or keeps it per camera while a render target texture renders
     * that post-process too. The prepass of that texture has the size of the canvas (see _keepsCanvasSizeFor), and the post-process is
     * activated for the texture with the input it was last given: fed at two sizes, the state would be created again at every pass.
     * Only the textures taking part in the frames count, not those that keep a prepass they no longer render: the textures that the scene
     * schedules (listed in the render targets of the scene or of a rendered camera, or scheduled for a camera through the materials of its
     * meshes...), for as long as it schedules them, whatever their refresh rate, except a texture rendered once that has rendered (see
     * _hasRenderedOnce), with the cameras scheduling them, and a texture rendered by hand (texture.render() from an observer) from its first
     * render until it is disposed, however sparse its renders are.
     */
    private _cameraRequiresCanvasSize(camera: Camera): boolean {
        const postProcesses = camera._postProcesses;
        if (this._requiresCanvasSize(postProcesses, true)) {
            return true;
        }
        if (!this._requiresCanvasSize(postProcesses, false)) {
            return false;
        }
        if (
            this._schedulesCanvasSizedPostProcess(this._listedTargets, camera, postProcesses) ||
            this._schedulesCanvasSizedPostProcess(this._gatheredTargets, camera, postProcesses) ||
            this._schedulesCanvasSizedPostProcess(this._previousGatheredTargets, camera, postProcesses)
        ) {
            return true;
        }
        const renderTargets = this.renderTargets;
        const renderId = this._sceneRenderId;
        for (let i = 0; i < renderTargets.length; i++) {
            const target = renderTargets[i];
            const texture = target.renderTargetTexture;
            if (!texture || texture.noPrePassRenderer || !target._renderedByHand || target._scheduledRenderId === renderId || target._gatheredRenderId === renderId) {
                continue;
            }
            const source = texture.useCameraPostProcesses ? this._getTextureCamera(texture, null, camera)!._postProcesses : texture.postProcesses;
            if (source && this._sharesCanvasSizedPostProcess(postProcesses, source)) {
                return true;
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
        if (!cameras) {
            return false;
        }
        for (let i = 0; i < cameras.length; i++) {
            const other = cameras[i];
            if (other !== camera && other.outputRenderTarget === output && this._cameraRequiresCanvasSize(other)) {
                return true;
            }
            const eyes = other._rigCameras;
            for (let j = 0; j < eyes.length; j++) {
                if (eyes[j] !== camera && eyes[j].outputRenderTarget === output && this._cameraRequiresCanvasSize(eyes[j])) {
                    return true;
                }
            }
        }
        return false;
    }

    private _findSceneTarget(output: Nullable<RenderTargetTexture>, width: number, height: number): PrePassRenderTarget {
        const defaultRT = this.defaultRT;
        const targets = this._sceneTargets;
        let target: Nullable<PrePassRenderTarget> = null;
        for (let i = 0; i < targets.length; i++) {
            if (targets[i].getRenderWidth() === width && targets[i].getRenderHeight() === height) {
                this._useSceneTarget(targets[i], output, false);
                return targets[i];
            }
        }

        // No target has this size. A target whose outputs were all resized away from its size or disposed follows them: the one this output
        // rendered through first (like the eyes of an XR camera, resized together, as the default target follows the canvas: _checkSize
        // resizes it when it is bound), then any other (an XR session creates its outputs again). The default target takes the size of the
        // first output of the scene. A target that an output still has the size of is kept, even when no camera rendered through it lately
        // (cameras rendered in turn, one per frame): _releaseUnusedSceneTargets releases it once no camera renders through it anymore.
        if (defaultRT._sceneRenderId < 0 || this._outputsLeft(defaultRT, output, true)) {
            target = defaultRT;
        }
        for (let i = 0; !target && i < targets.length; i++) {
            if (this._outputsLeft(targets[i], output, true)) {
                target = targets[i];
            }
        }
        if (!target && this._outputsLeft(defaultRT, output, false)) {
            target = defaultRT;
        }
        for (let i = 0; !target && i < targets.length; i++) {
            if (this._outputsLeft(targets[i], output, false)) {
                target = targets[i];
            }
        }

        target ??= this._createSceneTarget(width, height);
        this._useSceneTarget(target, output, true);
        return target;
    }

    /**
     * @returns true if the outputs of the target (the canvas included) all have another size now, or were disposed
     * @param target a target of the scene
     * @param output the output (null: the canvas)
     * @param own true to only take a target that was rendered through for this output
     */
    private _outputsLeft(target: PrePassRenderTarget, output: Nullable<RenderTargetTexture>, own: boolean): boolean {
        const outputs = target._outputs;
        if (own && outputs.indexOf(output) === -1) {
            return false;
        }
        const width = target.getRenderWidth();
        const height = target.getRenderHeight();
        for (let i = 0; i < outputs.length; i++) {
            const wrapper = outputs[i] ? outputs[i]!.renderTarget : null;
            if (outputs[i] && !wrapper) {
                // disposed
                continue;
            }
            const outputWidth = wrapper ? wrapper.width : this._engine.getRenderWidth(true);
            const outputHeight = wrapper ? wrapper.height : this._engine.getRenderHeight(true);
            if (outputWidth === width && outputHeight === height) {
                return false;
            }
        }
        return true;
    }

    /**
     * Records that a camera renders the scene through a target
     * @param target the target of the scene
     * @param output the output of the camera (null: the canvas), whose size the target has (or takes when it is bound)
     * @param claim true if the target is given to this output with another size: the outputs it rendered for no longer follow it
     */
    private _useSceneTarget(target: PrePassRenderTarget, output: Nullable<RenderTargetTexture>, claim: boolean): void {
        if (claim) {
            target._outputs.length = 0;
        }
        const outputs = target._outputs;
        if (outputs.indexOf(output) === -1) {
            outputs.push(output);
        }
        target._output = output;
        target._sceneRenderId = this._sceneRenderId;
    }

    /**
     * Forgets the disposed outputs of a target (an XR session creates new ones), rather than holding them and scanning them for every
     * camera: once per render of the scene, whether or not cameras keep rendering through the target
     * @param target a target of the scene
     */
    private _forgetDisposedOutputs(target: PrePassRenderTarget): void {
        const outputs = target._outputs;
        for (let i = outputs.length - 1; i >= 0; i--) {
            if (outputs[i] && !outputs[i]!.renderTarget) {
                outputs.splice(i, 1);
            }
        }
        if (target._output && !target._output.renderTarget) {
            target._output = null;
        }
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
        for (let i = 0; i < defaultRT._beforeCompositionPostProcesses.length; i++) {
            rt._beforeCompositionPostProcesses.push(defaultRT._beforeCompositionPostProcesses[i]);
        }
        rt.enabled = defaultRT.enabled;
        // Only the default target is linked with the geometry buffer renderer
        rt._internalTextureDirty = false;

        return rt;
    }

    /**
     * Releases the targets of the scene that no camera rendered through for _UnusedSceneTargetRenders renders of the scene: the output
     * they had the size of was resized or disposed, or its camera is no longer rendered (it was disposed, deactivated, its XR session ended).
     */
    private _releaseUnusedSceneTargets(): void {
        const targets = this._sceneTargets;
        const oldest = this._sceneRenderId - PrePassRenderer._UnusedSceneTargetRenders;
        for (let i = targets.length - 1; i >= 0; i--) {
            if (targets[i]._sceneRenderId < oldest) {
                // removes itself from the list
                targets[i].dispose();
            }
        }

        const defaultRT = this.defaultRT;
        if (targets.length && defaultRT._sceneRenderId < oldest) {
            // No camera renders at the size of the default target anymore. It replaces the target that cameras last rendered through
            // (released first, to hold less memory), to remain where the scene is rendered instead of holding textures that nothing renders into.
            let target = targets[0];
            for (let i = 1; i < targets.length; i++) {
                if (targets[i]._sceneRenderId > target._sceneRenderId) {
                    target = targets[i];
                }
            }
            const width = target.getRenderWidth();
            const height = target.getRenderHeight();
            defaultRT._output = target._output;
            defaultRT._outputs.length = 0;
            for (let i = 0; i < target._outputs.length; i++) {
                defaultRT._outputs.push(target._outputs[i]);
            }
            defaultRT._sceneRenderId = target._sceneRenderId;
            target.dispose();
            defaultRT.resize({ width, height });
            defaultRT._internalTextureDirty = true;
        }
    }

    private _releaseSceneTargets(): void {
        const targets = this._sceneTargets;
        for (let i = targets.length - 1; i >= 0; i--) {
            targets[i].dispose();
        }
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
        if (renderTarget.renderTargetTexture) {
            this._listedTargets.remove(renderTarget);
            this._gatheredTargets.remove(renderTarget);
            this._previousGatheredTargets.remove(renderTarget);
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

        this._bindFrameBuffer();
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
        this._setupOutputForThisPass(this._currentTarget, camera);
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

        firstPP.inputTexture = rt.renderTarget!;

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
            rtt._prepareFrame(this._scene, faceIndex, layer, rtt.useCameraPostProcesses);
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

        // A target that already has these textures (the same purposes, types and formats, in the same order) keeps them, and what was
        // drawn into them in this frame. They are compared with what the targets were last given, not with the previous layout: the
        // types of TextureFormats can be changed, and the prepass disabled in between.
        let layoutChanged = this._targetLayout.length !== this._mrtLayout.length;
        for (let i = 0; !layoutChanged && i < this._mrtLayout.length; i++) {
            layoutChanged = this._targetLayout[i] !== this._mrtLayout[i] || this._targetTypes[i] !== this._mrtTypes[i] || this._targetFormats[i] !== this._mrtFormats[i];
        }
        if (layoutChanged) {
            // (_resetLayout creates new arrays at each update)
            this._targetLayout = this._mrtLayout;
            this._targetTypes = this._mrtTypes;
            this._targetFormats = this._mrtFormats;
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
            postProcess.inputTexture = prePassRenderTarget.renderTarget!;
        }

        if (prePassRenderTarget._outputPostProcess !== postProcess) {
            if (prePassRenderTarget._outputPostProcess) {
                this._unlinkInternalTexture(prePassRenderTarget);
            }
            prePassRenderTarget._outputPostProcess = postProcess;
        }

        if (prePassRenderTarget._internalTextureDirty) {
            // The geometry buffer renderer is linked with the default target: the other targets of the scene do not refresh the link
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

        if (enablePrePass) {
            this._setRenderTargetEnabled(this.defaultRT, true);
            for (let i = 0; i < this._sceneTargets.length; i++) {
                this._setRenderTargetEnabled(this._sceneTargets[i], true);
            }
        }

        let postProcesses;

        for (let i = 0; i < this.renderTargets.length; i++) {
            if (this.renderTargets[i].renderTargetTexture) {
                postProcesses = this._getScheduledPostProcesses(this.renderTargets[i]) ?? this._getPostProcessesSource(this.renderTargets[i]);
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

        // (holds no post-process, nor its camera, past the update)
        this._scheduledPostProcesses.length = 0;

        if (this._sceneTargets.length && !this.defaultRT.enabled) {
            // The scene no longer renders a prepass (a render target texture still can)
            this._releaseSceneTargets();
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
        this._clearSchedule();

        for (let i = 0; i < this._effectConfigurations.length; i++) {
            if (this._effectConfigurations[i].dispose) {
                this._effectConfigurations[i].dispose!();
            }
        }
    }
}
