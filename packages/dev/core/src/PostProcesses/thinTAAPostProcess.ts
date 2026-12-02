import { type Nullable, type EffectWrapperCreationOptions, type Scene } from "core/index";
import { Camera } from "../Cameras/camera.pure";
import { Halton2DSequence } from "core/Maths/halton2DSequence";
import { Vector2 } from "core/Maths/math.vector.pure";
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
 * - FrameGraphTAATask keeps a single history per task. Only the first use of a camera restarts the accumulation: when an object renderer
 *   switches back to a camera it already drew (A, then B, then A), the resolve still blends the image of the other camera. Camera
 *   switches are not history-safe there.
 */
interface IThinTAACameraState {
    /** the jitter sequence, scaled for the size of the camera's texture */
    halton: Halton2DSequence;
    /** the sample count the sequence was generated for */
    samples: number;
    /** the size of the texture the sequence is scaled for */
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
    }

    /**
     * Restarts the accumulation of every camera
     * @internal
     */
    public _reset(): void {
        // the other cameras restart when the TAA switches to them
        this._resetId++;
        this._resetState(this._state);
    }

    /**
     * Restarts the accumulation of the current camera: its next resolve does not blend the color history. The owner of the history calls
     * it when the history it gives this camera does not hold the camera's previous frame (it was just created, or replaced)
     * @internal
     */
    public _restartAccumulation(): void {
        this._state.firstUpdate = true;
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
        state.halton.setDimensions(this._textureWidth / 2, this._textureHeight / 2);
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
            this._resetState(state);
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
        if (!this.camera || !this.camera.hasMoved || !this.disableOnCameraMove) {
            this._state.halton.next();
        }
        output.set(this._state.halton.x, this._state.halton.y);
        return output;
    }

    protected _updateProjectionMatrix(): void {
        if (this.disabled) {
            return;
        }

        const halton = this._state.halton;
        if (this.camera && !this.camera.hasMoved) {
            if (this.camera.mode === Camera.PERSPECTIVE_CAMERA) {
                const projMat = this.camera.getProjectionMatrix();
                projMat.setRowFromFloats(2, halton.x, halton.y, projMat.m[10], projMat.m[11]);
            } else {
                // We must force the update of the projection matrix so that m[12] and m[13] are recomputed, as we modified them the previous frame
                const projMat = this.camera.getProjectionMatrix(true);
                projMat.setRowFromFloats(3, halton.x + projMat.m[12], halton.y + projMat.m[13], projMat.m[14], projMat.m[15]);
            }
        }

        halton.next();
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
