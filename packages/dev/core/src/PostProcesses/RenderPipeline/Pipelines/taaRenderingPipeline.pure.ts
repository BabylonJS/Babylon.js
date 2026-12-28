/** This file must only contain pure code and pure imports */

import { serialize } from "../../../Misc/decorators";
import { SerializationHelper } from "../../../Misc/decorators.serialization";
import { type Camera } from "../../../Cameras/camera.pure";
import { type Effect } from "../../../Materials/effect.pure";
import { PostProcess } from "../../postProcess.pure";
import { PostProcessRenderPipeline } from "../postProcessRenderPipeline";
import { PostProcessRenderEffect } from "../postProcessRenderEffect";
import { type Scene } from "../../../scene.pure";
import { Constants } from "../../../Engines/constants";
import { type Nullable } from "../../../types";
import { PassPostProcess } from "core/PostProcesses/passPostProcess.pure";
import { type RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { ThinTAAPostProcess } from "core/PostProcesses/thinTAAPostProcess";
import { type PrePassEffectConfiguration } from "core/Rendering/prePassEffectConfiguration";
import { Logger } from "core/Misc/logger";
import { RegisterClass } from "../../../Misc/typeStore";
import { RegisterPrePassRendererSceneComponent } from "../../../Rendering/prePassRendererSceneComponent.pure";
import { PrePassRenderer } from "../../../Rendering/prePassRenderer.pure";
import { type Observer } from "../../../Misc/observable";
import { type Node } from "../../../node";

/* eslint-disable @typescript-eslint/naming-convention */

/**
 * The color history of one camera (or eye of a rig) the pipeline renders, at the size of that camera's TAA texture
 */
interface ITAAHistory {
    ping: RenderTargetWrapper;
    pong: RenderTargetWrapper;
    pingpong: number;
    onCameraDisposeObserver: Nullable<Observer<Node>>;
}

class TAAEffectConfiguration implements PrePassEffectConfiguration {
    public name = "taa";
    public enabled = true;
    public readonly texturesRequired = [Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE];
}

/**
 * Simple implementation of Temporal Anti-Aliasing (TAA).
 * This can be used to improve image quality for still pictures (screenshots for e.g.).
 * Note that TAA post-process must be the first in the camera, so TAARenderingPipeline must be created before any other pipeline/post-processing.
 */
export class TAARenderingPipeline extends PostProcessRenderPipeline {
    /**
     * The TAA PostProcess effect id in the pipeline
     */
    public TAARenderEffect: string = "TAARenderEffect";
    /**
     * The pass PostProcess effect id in the pipeline
     */
    public TAAPassEffect: string = "TAAPassEffect";

    /**
     * Number of accumulated samples (default: 16)
     */
    @serialize("samples")
    public set samples(samples: number) {
        this._taaThinPostProcess.samples = samples;
    }

    public get samples(): number {
        return this._taaThinPostProcess.samples;
    }

    @serialize("msaaSamples")
    private _msaaSamples = 1;
    /**
     * MSAA samples (default: 1)
     */
    public set msaaSamples(samples: number) {
        if (this._msaaSamples === samples) {
            return;
        }

        this._msaaSamples = samples;
        if (this._taaPostProcess) {
            this._taaPostProcess.samples = samples;
        }
    }

    public get msaaSamples(): number {
        return this._msaaSamples;
    }

    /**
     * The factor used to blend the history frame with current frame (default: 0.05)
     */
    @serialize()
    public get factor() {
        return this._taaThinPostProcess.factor;
    }

    public set factor(value: number) {
        this._taaThinPostProcess.factor = value;
    }

    /**
     * Disable TAA on camera move (default: true).
     * You generally want to keep this enabled, otherwise you will get a ghost effect when the camera moves (but if it's what you want, go for it!)
     */
    @serialize()
    public get disableOnCameraMove() {
        return this._taaThinPostProcess.disableOnCameraMove;
    }

    public set disableOnCameraMove(value: boolean) {
        this._taaThinPostProcess.disableOnCameraMove = value;
    }

    /**
     * Enables reprojecting the history texture with a per-pixel velocity.
     */
    @serialize()
    public get reprojectHistory(): boolean {
        return this._taaThinPostProcess.reprojectHistory;
    }

    public set reprojectHistory(reproject: boolean) {
        if (this.reprojectHistory === reproject) {
            return;
        }
        this._updateReprojection(reproject);
    }

    /**
     * Clamps the history pixel to the min and max of the 3x3 pixels surrounding the target pixel.
     * This can help further reduce ghosting and artifacts.
     */
    @serialize()
    public get clampHistory(): boolean {
        return this._taaThinPostProcess.clampHistory;
    }

    public set clampHistory(history: boolean) {
        this._taaThinPostProcess.clampHistory = history;
    }

    @serialize("isEnabled")
    private _isEnabled = true;
    /**
     * Gets or sets a boolean indicating if the render pipeline is enabled (default: true).
     */
    public get isEnabled(): boolean {
        return this._isEnabled;
    }

    public set isEnabled(value: boolean) {
        if (this._isEnabled === value) {
            return;
        }

        this._isEnabled = value;

        this._taaThinPostProcess.disabled = !value;

        if (!value) {
            // the cameras are no longer jittered: a frozen projection (the eyes of an XR camera) would keep the jitter
            this._restoreProjections();
            if (this._cameras !== null) {
                // the pipeline still lists its cameras, and attaches them again when it is enabled: they keep their histories
                this._detachCamerasToAttachAgain();
                this._cameras = this._camerasToBeAttached.slice();
                // a camera attached with the pipeline manager only is not attached again: its history is released now
                this._disposeUnlistedHistories();
            }
        } else if (value) {
            if (!this._isDirty) {
                if (this._cameras !== null) {
                    this._taaThinPostProcess._reset();
                    this._scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline(this._name, this._cameras);
                }
            } else {
                this._buildPipeline();
            }
        }
    }

    /**
     * Gets active scene
     */
    public get scene(): Scene {
        return this._scene;
    }

    private _scene: Scene;
    private _isDirty = false;
    private _camerasToBeAttached: Array<Camera> = [];
    private _textureType: number;
    private _taaPostProcess: Nullable<PostProcess>;
    private _taaThinPostProcess: ThinTAAPostProcess;
    private _passPostProcess: Nullable<PassPostProcess>;
    /** each camera accumulates in its own history, sized for its own output: cameras with different output sizes do not reallocate it */
    private _histories = new Map<Nullable<Camera>, ITAAHistory>();
    /** the history of the camera being rendered */
    private _history: Nullable<ITAAHistory> = null;
    /** the cameras being detached keep their histories: they are attached again (see _detachCamerasToAttachAgain), or dispose() releases every history */
    private _detachKeepsHistories = false;
    private _beforeCameraRenderObserver: Nullable<Observer<Camera>> = null;

    /**
     * Returns true if TAA is supported by the running hardware
     */
    public override get isSupported(): boolean {
        const caps = this._scene.getEngine().getCaps();

        return caps.texelFetch;
    }

    /**
     * Constructor of the TAA rendering pipeline
     * @param name The rendering pipeline name
     * @param scene The scene linked to this pipeline
     * @param cameras The array of cameras that the rendering pipeline will be attached to (default: scene.cameras)
     * @param textureType The type of texture where the scene will be rendered (default: Constants.TEXTURETYPE_UNSIGNED_BYTE)
     */
    constructor(name: string, scene: Scene, cameras?: Camera[], textureType = Constants.TEXTURETYPE_UNSIGNED_BYTE) {
        RegisterPrePassRendererSceneComponent(PrePassRenderer);
        const engine = scene.getEngine();

        super(engine, name);

        this._cameras = cameras || scene.cameras;
        this._cameras = this._cameras.slice();
        this._camerasToBeAttached = this._cameras.slice();

        this._scene = scene;
        this._textureType = textureType;
        this._taaThinPostProcess = new ThinTAAPostProcess("TAA", this._scene);

        if (this.isSupported) {
            // the history of each camera is created at its first activation, at the size of its TAA texture
            this._taaThinPostProcess.textureWidth = engine.getRenderWidth();
            this._taaThinPostProcess.textureHeight = engine.getRenderHeight();

            scene.postProcessRenderPipelineManager.addPipeline(this);

            this._buildPipeline();

            // A camera rendering both eyes at once (multiview) draws them before the post-processes of each eye run: the eyes are jittered
            // before the draw, as a camera rendering a single view is jittered when its post-processes start (the post-processes of each
            // eye then keep the jitter of the frame)
            this._beforeCameraRenderObserver = scene.onBeforeCameraRenderObservable.add((camera) => this._jitterEyesOfMultiviewCamera(camera));
        }
    }

    private _jitterEyesOfMultiviewCamera(camera: Camera): void {
        const taaPostProcess = this._taaPostProcess;
        // (only when the post-processes of the eyes run in this frame: until then, the eyes render without them, and without jitter)
        if (
            !camera._renderingMultiview ||
            !taaPostProcess ||
            !this._scene.postProcessesEnabled ||
            camera._postProcesses.indexOf(taaPostProcess) === -1 ||
            !camera._multiviewPostProcessing?.isRenderingScene
        ) {
            return;
        }
        for (const eye of camera._rigCameras) {
            this._taaThinPostProcess.camera = eye;
            // the jitter spans the pixels of the history of the eye (the size its post-processes run at), once it has one
            const history = this._histories.get(eye);
            if (history) {
                this._taaThinPostProcess._setCameraTextureSize(history.ping.width, history.ping.height);
            }
            this._taaThinPostProcess._updateJitter();
        }
        if (!this.reprojectHistory) {
            // the matrices of the eyes, with the jitter
            this._scene.updateTransformMatrix();
        }
    }

    /**
     * Get the class name
     * @returns "TAARenderingPipeline"
     */
    public override getClassName(): string {
        return "TAARenderingPipeline";
    }

    /**
     * Adds a camera to the pipeline
     * @param camera the camera to be added
     */
    public addCamera(camera: Camera): void {
        this._camerasToBeAttached.push(camera);
        this._buildPipeline();
    }

    /**
     * Removes a camera from the pipeline
     * @param camera the camera to remove
     */
    public removeCamera(camera: Camera): void {
        const index = this._camerasToBeAttached.indexOf(camera);
        if (index !== -1) {
            this._camerasToBeAttached.splice(index, 1);
            // a disabled pipeline does not rebuild before it is enabled again: the history is released now
            this._disposeUnlistedHistories();
            this._buildPipeline();
        } else if (this._cameras.indexOf(camera) !== -1) {
            // the camera is no longer jittered: a frozen projection (the eyes of an XR camera) would keep the jitter
            this._restoreProjections();
            // Attached by the pipeline manager only: a build would also detach the other cameras it attached
            this._scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline(this._name, camera);
        }
    }

    /** @internal */
    public override _detachCameras(cameras: Camera): void;
    /** @internal */
    public override _detachCameras(cameras: Nullable<Camera[]>): void;
    /**
     * @internal
     */
    public override _detachCameras(cameras: any): void {
        if (!this._detachKeepsHistories) {
            // detached for good (scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline)
            this._disposeHistoriesOf(cameras || this._cameras);
        }
        super._detachCameras(cameras);
    }

    /** @internal */
    public override _rebuild(): void {
        // the context was restored: the textures of the histories were created again, and hold no frame
        this._taaThinPostProcess._reset();
        super._rebuild();
    }

    /**
     * Removes the internal pipeline assets and detaches the pipeline from the scene cameras
     */
    public override dispose(): void {
        this._scene.onBeforeCameraRenderObservable.remove(this._beforeCameraRenderObserver);
        this._beforeCameraRenderObserver = null;
        this._disposePostProcesses();

        // every history is released below, in one sweep: the detach does not look for the ones of each camera first
        this._detachKeepsHistories = true;
        try {
            this._scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline(this._name, this._cameras);
        } finally {
            this._detachKeepsHistories = false;
        }

        this._scene.postProcessRenderPipelineManager.removePipeline(this._name);

        for (const camera of Array.from(this._histories.keys())) {
            this._disposeHistory(camera);
        }
        // The thin post-process is the pipeline's for its whole life: a rebuild creates the post-processes again around it (they do not
        // dispose it), and it goes with the pipeline. It listens to the engine, which would hold it, and its scene, after the pipeline.
        this._taaThinPostProcess.dispose();

        super.dispose();
    }

    private _createHistoryTexture(width: number, height: number): RenderTargetWrapper {
        return this._scene
            .getEngine()
            .createRenderTargetTexture(
                { width, height },
                { generateMipMaps: false, generateDepthBuffer: false, type: Constants.TEXTURETYPE_HALF_FLOAT, samplingMode: Constants.TEXTURE_LINEAR_LINEAR }
            );
    }

    /**
     * Gets the history of the camera the TAA was just switched to, (re)creating its textures if it has none or if its TAA texture changed size.
     * New textures hold no frame of the camera, whatever its accumulation state says (the state outlives the history of a camera that is
     * detached, then attached again): the accumulation restarts in the same step, so that a resolve never blends textures that were not written
     * @param camera the camera being rendered
     * @param width the width of its TAA texture
     * @param height the height of its TAA texture
     * @returns the history of the camera
     */
    private _getHistory(camera: Nullable<Camera>, width: number, height: number): ITAAHistory {
        let history = this._histories.get(camera);
        if (!history) {
            if (camera && camera.rigParent) {
                // the rig renders its eyes instead of its own single view, whose history would be stale when it renders it again
                this._disposeHistory(camera.rigParent);
            }
            history = {
                ping: this._createHistoryTexture(width, height),
                pong: this._createHistoryTexture(width, height),
                pingpong: 0,
                onCameraDisposeObserver: camera ? camera.onDisposeObservable.add(() => this._disposeHistory(camera)) : null,
            };
            this._histories.set(camera, history);
        } else if (history.ping.width !== width || history.ping.height !== height) {
            history.ping.dispose();
            history.pong.dispose();
            history.ping = this._createHistoryTexture(width, height);
            history.pong = this._createHistoryTexture(width, height);
        } else {
            return history;
        }
        this._taaThinPostProcess._restartAccumulation();
        return history;
    }

    private _disposeHistory(camera: Nullable<Camera>): void {
        const history = this._histories.get(camera);
        if (!history) {
            return;
        }
        this._histories.delete(camera);
        camera?.onDisposeObservable.remove(history.onCameraDisposeObserver);
        history.ping.dispose();
        history.pong.dispose();
        if (this._history === history) {
            this._history = null;
        }
    }

    /**
     * Releases the histories of cameras, and the ones of their eyes, in one sweep of the histories
     * @param cameras the camera, or the cameras, the pipeline no longer renders
     */
    private _disposeHistoriesOf(cameras: Camera | Camera[]): void {
        if (this._histories.size === 0) {
            return;
        }
        const detached = Array.isArray(cameras) ? new Set<Camera>(cameras) : null;
        for (const key of Array.from(this._histories.keys())) {
            if (!key) {
                continue;
            }
            const rigParent = key.rigParent;
            if (detached ? detached.has(key) || (rigParent !== undefined && detached.has(rigParent)) : key === cameras || rigParent === cameras) {
                this._disposeHistory(key);
            }
        }
    }

    /** Releases the histories of the cameras (and of their eyes) the pipeline no longer lists */
    private _disposeUnlistedHistories(): void {
        const retained = new Set(this._camerasToBeAttached);
        for (const camera of Array.from(this._histories.keys())) {
            if (!camera || (!retained.has(camera) && (!camera.rigParent || !retained.has(camera.rigParent)))) {
                this._disposeHistory(camera);
            }
        }
    }

    /**
     * Detaches the cameras to attach them again: to rebuild the effects, or until the pipeline is enabled again. Unlike the cameras
     * detached for good (see _detachCameras), they keep their histories
     */
    private _detachCamerasToAttachAgain(): void {
        this._detachKeepsHistories = true;
        try {
            this._scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline(this._name, this._cameras);
        } finally {
            this._detachKeepsHistories = false;
        }
    }

    private _updateReprojection(reproject: boolean) {
        if (reproject) {
            if (!this._scene.enablePrePassRenderer()) {
                Logger.Warn("TAA reprojection requires PrePass which is not supported");
                return;
            }
        }

        this._taaThinPostProcess.reprojectHistory = reproject;

        this._buildPipeline();
    }

    private _buildPipeline() {
        if (!this.isSupported) {
            return;
        }

        if (!this._isEnabled) {
            this._isDirty = true;
            return;
        }

        this._isDirty = false;

        const engine = this._scene.getEngine();

        this._disposePostProcesses();
        if (this._cameras !== null) {
            this._detachCamerasToAttachAgain();
            // get back cameras to be used to reattach pipeline
            this._cameras = this._camerasToBeAttached.slice();
        }
        this._disposeUnlistedHistories();
        this._reset();

        this._createTAAPostProcess();
        this.addEffect(
            new PostProcessRenderEffect(
                engine,
                this.TAARenderEffect,
                () => {
                    return this._taaPostProcess;
                },
                true
            )
        );

        this._createPassPostProcess();
        this.addEffect(
            new PostProcessRenderEffect(
                engine,
                this.TAAPassEffect,
                () => {
                    return this._passPostProcess;
                },
                true
            )
        );

        if (this._cameras !== null) {
            this._scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline(this._name, this._cameras);
        }
    }

    private _disposePostProcesses(): void {
        for (let i = 0; i < this._cameras.length; i++) {
            const camera = this._cameras[i];

            this._taaPostProcess?.dispose(camera);
            this._passPostProcess?.dispose(camera);
        }
        this._restoreProjections();

        this._taaPostProcess = null;
        this._passPostProcess = null;
    }

    // Recomputes the projection matrices of the cameras, without the jitter (the rig cameras of a camera render its views with their own
    // projections). A frozen projection (the eyes of an XR camera) is not recomputed: it gets its terms without the jitter back.
    private _restoreProjections(): void {
        for (const camera of this._cameras) {
            camera.getProjectionMatrix(true);
            this._taaThinPostProcess._restoreProjection(camera);
            for (const rigCamera of camera._rigCameras) {
                rigCamera.getProjectionMatrix(true);
                this._taaThinPostProcess._restoreProjection(rigCamera);
            }
        }
    }

    private _createTAAPostProcess(): void {
        this._taaPostProcess = new PostProcess("TAA", "taa", {
            uniforms: ["factor"],
            samplers: ["historySampler"],
            size: 1.0,
            engine: this._scene.getEngine(),
            textureType: this._textureType,
            effectWrapper: this._taaThinPostProcess,
        });

        if (this.reprojectHistory) {
            this._taaPostProcess._prePassEffectConfiguration = new TAAEffectConfiguration();
        }
        // Each camera has its own history, recreated when the size of the post process changes for that camera: cameras rendering the scene
        // at different sizes keep theirs, but a render target texture rendering the post-processes of its camera needs the size of the canvas
        this._taaPostProcess._prePassSizedState = "perCamera";

        this._taaPostProcess.samples = this._msaaSamples;

        this._taaPostProcess.onActivateObservable.add(() => {
            const camera = this._scene.activeCamera;
            this._taaThinPostProcess.camera = camera;

            // the TAA texture of this camera is bound: its history has the same size
            const engine = this._scene.getEngine();
            const width = engine.getRenderWidth();
            const height = engine.getRenderHeight();
            const history = this._getHistory(camera, width, height);
            this._history = history;
            this._taaThinPostProcess.textureWidth = width;
            this._taaThinPostProcess.textureHeight = height;

            this._taaThinPostProcess._updateJitter();

            if (!this.reprojectHistory) {
                this._scene.updateTransformMatrix(); // make sure the scene ubo is updated with the updated matrices
            }

            if (this._passPostProcess) {
                this._passPostProcess.inputTexture = history.pingpong ? history.ping : history.pong;
            }
            history.pingpong = history.pingpong ^ 1;
        });

        this._taaPostProcess.onApplyObservable.add((effect: Effect) => {
            const history = this._history;
            if (history) {
                effect._bindTexture("historySampler", history.pingpong ? history.ping.texture : history.pong.texture);
            }

            const prePassRenderer = this._scene.prePassRenderer;
            if (this.reprojectHistory && prePassRenderer) {
                const renderTarget = prePassRenderer.getRenderTarget();
                const velocityIndex = prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE);
                effect.setTexture("velocitySampler", renderTarget.textures[velocityIndex]);
            }
        });
    }

    private _createPassPostProcess() {
        const engine = this._scene.getEngine();

        this._passPostProcess = new PassPostProcess("TAAPass", 1, null, Constants.TEXTURE_NEAREST_NEAREST, engine);
        // the TAA post-process gives it the history of each camera when it activates
        if (this._history) {
            this._passPostProcess.inputTexture = this._history.ping;
        }
        this._passPostProcess.autoClear = false;
    }

    /**
     * Serializes the rendering pipeline (Used when exporting)
     * @returns the serialized object
     */
    public serialize(): any {
        const serializationObject = SerializationHelper.Serialize(this);
        serializationObject.customType = "TAARenderingPipeline";

        return serializationObject;
    }
}

let _Registered = false;

/**
 * Parse the serialized pipeline
 * @param source Source pipeline.
 * @param scene The scene to load the pipeline to.
 * @param rootUrl The URL of the serialized pipeline.
 * @returns An instantiated pipeline from the serialized object.
 */
export function TAARenderingPipelineParse(source: any, scene: Scene, rootUrl: string): TAARenderingPipeline {
    return SerializationHelper.Parse(() => new TAARenderingPipeline(source._name, scene, source._ratio), source, scene, rootUrl);
}

/**
 * Register side effects for taaRenderingPipeline.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterTaaRenderingPipeline(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    TAARenderingPipeline.Parse = TAARenderingPipelineParse;

    RegisterClass("BABYLON.TAARenderingPipeline", TAARenderingPipeline);
}
