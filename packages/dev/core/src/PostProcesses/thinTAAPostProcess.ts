import { type Nullable, type EffectWrapperCreationOptions, type Scene, type Observer, type AbstractEngine } from "core/index";
import { Camera } from "../Cameras/camera.pure";
import { Halton2DSequence } from "core/Maths/halton2DSequence";
import { type Matrix, Vector2 } from "core/Maths/math.vector.pure";
import { EffectWrapper } from "core/Materials/effectRenderer.pure";
import { TAAMaterialManager } from "./RenderPipeline/Pipelines/taaMaterialManager.pure";

/**
 * The accumulation state of one camera: its jitter sequence and its pending resets. A TAA used for several cameras, or for the eyes of a
 * rig, keeps one per camera, so that switching to a camera (whose texture can have another size) does not restart the others.
 *
 * The color history is not part of this state: it belongs to the owner of the post-process, and resuming the state of a camera is only
 * right if the history still holds that camera's previous frame.
 * - TAARenderingPipeline keeps one history per camera, and restarts the accumulation of a camera (_restartAccumulation) whenever it
 *   creates or replaces its history.
 * - FrameGraphTAATask keeps a single history texture per task, in which each camera (or eye of a rig) resolves its own rectangle. It
 *   restarts the accumulation of a camera (_restartAccumulation) when the texture is created again, when the rectangle of the camera
 *   changes, or when the camera would show pixels another camera wrote last.
 */
interface IThinTAACameraState {
    /** the jitter sequence, in pixels */
    halton: Halton2DSequence;
    /** the sample count the sequence was generated for */
    samples: number;
    /** the size of the camera's texture, which the samples of the sequence are scaled to (an empty texture gets no jitter) */
    width: number;
    height: number;
    /** the camera's color history is dropped at its next resolve */
    firstUpdate: boolean;
    /** the last reset of the whole TAA applied to this camera */
    resetId: number;
    /** the last camera.resetViewHistory applied to this camera */
    viewHistoryResetId: number;
}

/**
 * Simple implementation of Temporal Anti-Aliasing (TAA).
 * This can be used to improve image quality for still pictures (screenshots for e.g.).
 */
export class ThinTAAPostProcess extends EffectWrapper {
    /**
     * The fragment shader url
     */
    public static readonly FragmentUrl = "taa";

    /**
     * The list of uniforms used by the effect
     */
    public static readonly Uniforms = ["factor"];

    /**
     * The list of samplers used by the effect
     */
    public static readonly Samplers = ["historySampler"];

    protected override _gatherImports(useWebGPU: boolean, list: Promise<any>[]) {
        if (useWebGPU) {
            this._webGPUReady = true;
            list.push(import("../ShadersWGSL/taa.fragment"));
        } else {
            list.push(import("../Shaders/taa.fragment"));
        }
    }

    private _samples = 8;
    /**
     * Number of accumulated samples (default: 8)
     */
    public set samples(samples: number) {
        if (this._samples === samples) {
            return;
        }

        this._samples = samples;
        // the other cameras regenerate their sequence when the TAA switches to them
        this._state.halton.regenerate(samples);
        this._state.samples = samples;
    }

    public get samples(): number {
        return this._samples;
    }

    /**
     * The factor used to blend the history frame with current frame (default: 0.05)
     */
    public factor = 0.05;

    private _camera: Nullable<Camera> = null;
    /**
     * The camera to use for the post process. Each camera keeps its own accumulation state (jitter sequence, pending resets); the color
     * history is the owner's: it must hold the previous frame of the camera it is read for
     */
    public get camera(): Nullable<Camera> {
        return this._camera;
    }

    public set camera(camera: Nullable<Camera>) {
        if (this._camera === camera) {
            return;
        }
        this._camera = camera;
        if (camera) {
            this._useStateOf(camera);
        }
    }

    private _disabled = false;
    /**
     * Whether the TAA is disabled
     */
    public get disabled() {
        return this._disabled;
    }

    public set disabled(value: boolean) {
        if (this._disabled === value) {
            return;
        }
        this._disabled = value;
        if (this._taaMaterialManager) {
            this._taaMaterialManager.isEnabled = !value && this.reprojectHistory;
        }
        this._reset();
    }

    private _textureWidth = 0;
    /**
     * The width of the texture in which to render
     */
    public get textureWidth() {
        return this._textureWidth;
    }

    public set textureWidth(width: number) {
        this._textureWidth = width;
        if (this._state.width !== width) {
            this._resetState(this._state);
        }
    }

    private _textureHeight = 0;
    /**
     * The height of the texture in which to render
     */
    public get textureHeight() {
        return this._textureHeight;
    }

    public set textureHeight(height: number) {
        this._textureHeight = height;
        if (this._state.height !== height) {
            this._resetState(this._state);
        }
    }

    /**
     * Disable TAA on camera move (default: true).
     * You generally want to keep this enabled, otherwise you will get a ghost effect when the camera moves (but if it's what you want, go for it!)
     */
    public disableOnCameraMove = true;

    private _reprojectHistory = false;
    /**
     * Enables reprojecting the history texture with a per-pixel velocity.
     * If set the "velocitySampler" has to be provided.
     */
    public get reprojectHistory(): boolean {
        return this._reprojectHistory;
    }

    public set reprojectHistory(reproject: boolean) {
        if (this._reprojectHistory === reproject) {
            return;
        }
        this._reprojectHistory = reproject;

        if (reproject) {
            if (!this._taaMaterialManager) {
                this._taaMaterialManager = new TAAMaterialManager(this._scene);
            }
            // The velocity buffer may be old so reset for one frame
            this._reset();
        }

        if (this._taaMaterialManager) {
            this._taaMaterialManager.isEnabled = reproject && !this._disabled;
        }

        this._updateEffect();
    }

    private _clampHistory = false;
    /**
     * Clamps the history pixel to the min and max of the 3x3 pixels surrounding the target pixel.
     * This can help further reduce ghosting and artifacts.
     */
    public get clampHistory(): boolean {
        return this._clampHistory;
    }

    public set clampHistory(clamp: boolean) {
        if (this._clampHistory === clamp) {
            return;
        }
        this._clampHistory = clamp;
        this._updateEffect();
    }

    private _scene: Scene;
    private _taaMaterialManager: Nullable<TAAMaterialManager>;
    /** the state of the current camera */
    private _state: IThinTAACameraState;
    /** the state set up before the TAA has a camera (its texture size, its resets) becomes the state of its first camera */
    private _stateHasCamera = false;
    private _cameraStates = new WeakMap<Camera, IThinTAACameraState>();
    private _resetId = 0;
    // the terms of the projections jittered in a previous frame without the jitter (the off-axis terms of the asymmetric frustums of the eyes
    // of XR headsets, tilted projection planes, or the translation of an orthographic projection), for the projections that still hold that
    // jitter (not recomputed since, or frozen): row 2 (m8, m9) of a perspective projection, row 3 (m12, m13) of an orthographic one
    private readonly _unjitteredProjections = new WeakMap<Matrix, { updateFlag: number; row: number; x: number; y: number }>();
    // The eyes of a rig (stereo or XR camera) are rendered in turn in each frame: they take the same sample of the sequence in a frame (the
    // sample of the first eye, kept in pixels and scaled to the texture of each eye), as each eye rendered alone would, and a multiview camera whose
    // eyes are jittered before their draw keeps that sample for their post-processes
    private readonly _rigSamples = new WeakMap<Camera, { frameId: number; x: number; y: number }>();
    private readonly _sample = new Vector2();
    // a lost context loses the content of the history textures, which are created again empty
    private _contextRestoredObserver: Nullable<Observer<AbstractEngine>>;

    /**
     * Constructs a new TAA post process
     * @param name Name of the effect
     * @param scene The scene the post process belongs to
     * @param options Options to configure the effect
     */
    constructor(name: string, scene: Scene, options?: EffectWrapperCreationOptions) {
        super({
            ...options,
            name,
            engine: scene.getEngine(),
            useShaderStore: true,
            useAsPostProcess: true,
            fragmentShader: ThinTAAPostProcess.FragmentUrl,
            uniforms: ThinTAAPostProcess.Uniforms,
            samplers: ThinTAAPostProcess.Samplers,
        });

        this._scene = scene;
        this._state = this._createState();
        this._contextRestoredObserver = scene.getEngine().onContextRestoredObservable.add(() => this._reset());
    }

    /**
     * Restarts the accumulation of every camera
     * @internal
     */
    public _reset(): void {
        // the other cameras restart when the TAA switches to them. Each camera keeps the size of its own texture
        this._resetId++;
        this._restartState(this._state);
    }

    /**
     * Restarts the accumulation of a camera: its next resolve does not blend the color history. The owner of the history calls it when
     * the history it gives the camera does not hold the camera's previous frame (it was just created, or replaced, or another camera
     * wrote it last)
     * @param camera defines the camera (the current camera if not given). A camera the TAA has not used yet starts its accumulation anyway
     * @internal
     */
    public _restartAccumulation(camera?: Nullable<Camera>): void {
        const state = camera === undefined || camera === this._camera ? this._state : camera ? this._cameraStates.get(camera) : undefined;
        if (state) {
            state.firstUpdate = true;
        }
    }

    /**
     * Sets the size of the texture of the camera about to be post-processed, which its jitter spans the pixels of, without restarting the
     * other cameras: the cameras sharing the TAA (the eyes of a rig, the cameras of a task) can render at different sizes. The state of the
     * camera is resized at its next jitter update
     * @param width defines the width of the texture of the camera
     * @param height defines the height of the texture of the camera
     * @internal
     */
    public _setCameraTextureSize(width: number, height: number): void {
        this._textureWidth = width;
        this._textureHeight = height;
    }

    private _createState(): IThinTAACameraState {
        return {
            halton: new Halton2DSequence(this._samples),
            samples: this._samples,
            width: 0,
            height: 0,
            firstUpdate: true,
            resetId: this._resetId,
            viewHistoryResetId: 0,
        };
    }

    private _resetState(state: IThinTAACameraState): void {
        state.width = this._textureWidth;
        state.height = this._textureHeight;
        this._restartState(state);
    }

    // restarts the accumulation of a camera, without changing the size of its texture: the texture size of the TAA is the size of the
    // camera it was set for last, which can be another camera (the eyes of a rig can render at different sizes)
    private _restartState(state: IThinTAACameraState): void {
        state.halton.next();
        state.firstUpdate = true;
        state.resetId = this._resetId;
    }

    private _useStateOf(camera: Camera): void {
        let state = this._cameraStates.get(camera);
        if (!state) {
            if (this._stateHasCamera) {
                // the first use of a camera starts its accumulation. Coming back to a camera resumes its state: whether its color
                // history is still its own is up to the owner of the history (see IThinTAACameraState)
                state = this._createState();
                this._resetState(state);
            } else {
                state = this._state;
                this._stateHasCamera = true;
            }
            this._cameraStates.set(camera, state);
        }
        this._state = state;
        if (state.samples !== this._samples) {
            state.samples = this._samples;
            state.halton.regenerate(this._samples);
        }
        if (state.resetId !== this._resetId) {
            this._restartState(state);
        }
    }

    /** @internal */
    public _updateJitter() {
        // the texture size was set before switching to this camera
        const state = this._state;
        if (state.width !== this._textureWidth || state.height !== this._textureHeight) {
            this._resetState(state);
        }
        if (this.reprojectHistory && this._taaMaterialManager) {
            // Applying jitter to the projection matrix messes with the velocity buffer,
            // so we do it as a final vertex step in a material plugin instead
            this._nextJitterOffset(this._taaMaterialManager.jitter);
            // in WGSL, the jitter is for the views of this camera only, with each eye of its rig (Scene.finalizeSceneUbo); a TAA shared by
            // several cameras computes each camera's jitter in turn
            const camera = this.camera;
            if (camera) {
                this._taaMaterialManager._setCameraJitter(camera.rigParent ?? camera, this._scene.getEngine().frameId);
            }
        } else {
            // Use the projection matrix by default since it supports most materials
            this._updateProjectionMatrix();
        }
    }

    protected _nextJitterOffset(output = new Vector2()): Vector2 {
        if (!this._getRigSampleOfFrame(output)) {
            if (!this.camera || !this.camera.hasMoved || !this.disableOnCameraMove) {
                this._state.halton.next();
            }
            output.set(this._state.halton.x, this._state.halton.y);
            this._setRigSampleOfFrame(output);
        }
        this._scaleSampleToTexture(output);
        return output;
    }

    protected _updateProjectionMatrix(): void {
        if (this.disabled) {
            // the camera is no longer jittered
            if (this.camera) {
                this._restoreProjection(this.camera);
            }
            return;
        }

        const sample = this._sample;
        const isRigSampleOfFrame = this._getRigSampleOfFrame(sample);
        if (!isRigSampleOfFrame) {
            sample.set(this._state.halton.x, this._state.halton.y);
            this._setRigSampleOfFrame(sample);
        }

        if (!this._scaleSampleToTexture(sample)) {
            // (an empty texture: the camera is not jittered)
            if (this.camera) {
                this._restoreProjection(this.camera);
            }
        } else if (this.camera && !this.camera.hasMoved) {
            if (this.camera.mode === Camera.PERSPECTIVE_CAMERA) {
                this._jitterProjection(this.camera.getProjectionMatrix(), 2, sample.x, sample.y);
            } else {
                // We must force the update of the projection matrix so that m[12] and m[13] are recomputed, as we modified them the previous
                // frame (a frozen projection is not recomputed: its terms without the jitter are kept)
                this._jitterProjection(this.camera.getProjectionMatrix(true), 3, sample.x, sample.y);
            }
        }

        if (!isRigSampleOfFrame) {
            this._state.halton.next();
        }
    }

    /**
     * Scales a sample of the sequence, in pixels, to the texture of the current camera (to its clip space: a pixel spans 2 / size). A texture
     * without pixels (the viewport of an eye rounded to no pixel) has nothing to jitter over: its sample is zero
     * @param sample defines the sample, in pixels, receiving the scaled sample
     * @returns false if the texture of the camera has no pixel
     */
    private _scaleSampleToTexture(sample: Vector2): boolean {
        const width = this._state.width;
        const height = this._state.height;
        if (width > 0 && height > 0) {
            sample.set(sample.x / (width / 2), sample.y / (height / 2));
            return true;
        }
        sample.set(0, 0);
        return false;
    }

    /**
     * Gets the sample of the sequence another eye of the rig of the camera took in this frame, if any, in pixels
     * @param output defines the vector receiving the sample
     * @returns true if an eye of the rig of the camera took a sample in this frame
     */
    private _getRigSampleOfFrame(output: Vector2): boolean {
        const rigParent = this._camera?.rigParent;
        if (!rigParent) {
            return false;
        }
        const sample = this._rigSamples.get(rigParent);
        if (!sample || sample.frameId !== this._scene.getEngine().frameId) {
            return false;
        }
        output.set(sample.x, sample.y);
        return true;
    }

    /**
     * Keeps the sample of the sequence the camera took in this frame for the other eyes of its rig
     * @param value defines the sample, in pixels: it never goes through the size of the texture of an eye, which can have no pixel
     */
    private _setRigSampleOfFrame(value: Vector2): void {
        const rigParent = this._camera?.rigParent;
        if (!rigParent) {
            return;
        }
        const frameId = this._scene.getEngine().frameId;
        const x = value.x;
        const y = value.y;
        const sample = this._rigSamples.get(rigParent);
        if (sample) {
            sample.frameId = frameId;
            sample.x = x;
            sample.y = y;
        } else {
            this._rigSamples.set(rigParent, { frameId, x, y });
        }
    }

    /**
     * Offsets the projection by the jitter. The jitter is added to the off-axis terms of a perspective projection (row 2: m8, m9), which are
     * not zero for the asymmetric frustums of the eyes of XR headsets and for tilted projection planes, or to the translation of an
     * orthographic projection (row 3: m12, m13). The terms without the jitter are kept while the projection holds it, so that a projection
     * that is not recomputed (frozen) does not accumulate the jitter over the frames, and gets its terms back (see _restoreProjection).
     * @param projection defines the projection to jitter
     * @param row defines the row of the terms to offset
     * @param x defines the horizontal jitter
     * @param y defines the vertical jitter
     */
    private _jitterProjection(projection: Matrix, row: number, x: number, y: number): void {
        const m = projection.m;
        const index = row * 4;
        let baseX = m[index];
        let baseY = m[index + 1];
        const unjittered = this._unjitteredProjections.get(projection);
        if (unjittered && unjittered.updateFlag === projection.updateFlag && unjittered.row === row) {
            // the projection still holds the jitter of a previous frame
            baseX = unjittered.x;
            baseY = unjittered.y;
        }
        projection.setRowFromFloats(row, baseX + x, baseY + y, m[index + 2], m[index + 3]);
        if (unjittered) {
            unjittered.updateFlag = projection.updateFlag;
            unjittered.row = row;
            unjittered.x = baseX;
            unjittered.y = baseY;
        } else {
            this._unjitteredProjections.set(projection, { updateFlag: projection.updateFlag, row, x: baseX, y: baseY });
        }
    }

    /**
     * @internal
     * Gives the projection of a camera its terms without the jitter, if it still holds the jitter of this TAA: the TAA stops jittering the
     * camera (it is disabled, disposed, or the camera leaves it). A projection recomputed since it was jittered has no jitter; a frozen one
     * (the eyes of an XR camera) would keep it.
     * @param camera defines the camera
     */
    public _restoreProjection(camera: Camera): void {
        const projection = camera.getProjectionMatrix();
        const unjittered = this._unjitteredProjections.get(projection);
        if (!unjittered) {
            return;
        }
        this._unjitteredProjections.delete(projection);
        if (unjittered.updateFlag === projection.updateFlag) {
            const m = projection.m;
            const index = unjittered.row * 4;
            projection.setRowFromFloats(unjittered.row, unjittered.x, unjittered.y, m[index + 2], m[index + 3]);
        }
    }

    public override bind(noDefaultBindings = false) {
        super.bind(noDefaultBindings);

        if (this.disabled) {
            return;
        }

        const effect = this._drawWrapper.effect!;

        // camera.resetViewHistory (a cut): drop the history in the same frame. The resets are tracked per camera, so that the reset of a
        // camera the TAA switches to, or of one of the eyes it alternates between, is not lost
        const camera = this.camera;
        const state = this._state;
        let viewHistoryReset = false;
        if (camera) {
            const resetId = camera._viewHistoryResetId;
            viewHistoryReset = resetId !== state.viewHistoryResetId;
            state.viewHistoryResetId = resetId;
        }

        effect.setFloat("factor", (camera?.hasMoved && this.disableOnCameraMove) || state.firstUpdate || viewHistoryReset ? 1 : this.factor);

        state.firstUpdate = false;
    }

    public override dispose() {
        this._scene.getEngine().onContextRestoredObservable.remove(this._contextRestoredObserver);
        this._contextRestoredObserver = null;
        this._taaMaterialManager?.dispose();
        super.dispose();
    }

    private _updateEffect(): void {
        const defines: string[] = [];
        // There seems to be an issue where `updateEffect` sometimes doesn't include the initial samplers
        const samplers = ["textureSampler", "historySampler"];
        if (this._reprojectHistory) {
            defines.push("#define TAA_REPROJECT_HISTORY");
            samplers.push("velocitySampler");
        }
        if (this._clampHistory) {
            defines.push("#define TAA_CLAMP_HISTORY");
        }
        this.updateEffect(defines.join("\n"), null, samplers);
    }
}
