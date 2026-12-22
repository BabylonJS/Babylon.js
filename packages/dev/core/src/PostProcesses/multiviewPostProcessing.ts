import { type Nullable } from "../types";
import { type Camera } from "../Cameras/camera.pure";
import { type Engine } from "../Engines/engine.pure";
import { type RenderTargetWrapper } from "../Engines/renderTargetWrapper";
import { type WebGLRenderTargetWrapper } from "../Engines/WebGL/webGLRenderTargetWrapper";
import { type Effect } from "../Materials/effect.pure";
import { type InternalTexture } from "../Materials/Textures/internalTexture";
import { type PrePassRenderTarget } from "../Materials/Textures/prePassRenderTarget";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { type Observer } from "../Misc/observable";
import { Constants } from "../Engines/constants";
import { EffectRenderer, EffectWrapper } from "../Materials/effectRenderer.pure";
import { PostProcess } from "./postProcess.pure";

/**
 * Draws a layer of a texture array: the view of an eye rendered with multiview
 */
class ThinMultiviewLayerPostProcess extends EffectWrapper {
    protected override _gatherImports(useWebGPU: boolean, list: Promise<any>[]) {
        // multiview is a WebGL feature
        list.push(Promise.all([import("../Shaders/vrMultiviewToSingleview.fragment")]));
        super._gatherImports(useWebGPU, list);
    }

    /**
     * Creates the effect
     * @param engine defines the engine rendering the effect
     */
    constructor(engine: Engine) {
        super({
            name: "multiviewLayer",
            engine,
            useShaderStore: true,
            useAsPostProcess: true,
            fragmentShader: "vrMultiviewToSingleview",
            uniforms: ["imageIndex"],
            samplers: ["multiviewSampler"],
        });
    }
}

/**
 * Draws the view of each eye from a layer of a texture array into both views of a multiview framebuffer, in one draw
 */
class ThinMultiviewEyesOutput extends EffectWrapper {
    protected override _gatherImports(useWebGPU: boolean, list: Promise<any>[]) {
        // multiview is a WebGL feature
        list.push(Promise.all([import("../Shaders/multiviewEyesOutput.vertex"), import("../Shaders/multiviewEyesOutput.fragment")]));
        super._gatherImports(useWebGPU, list);
    }

    /**
     * Creates the effect
     * @param engine defines the engine rendering the effect
     */
    constructor(engine: Engine) {
        super({
            name: "multiviewEyesOutput",
            engine,
            useShaderStore: true,
            vertexShader: "multiviewEyesOutput",
            fragmentShader: "multiviewEyesOutput",
            samplers: ["eyesSampler"],
            defines: "#define MULTIVIEW",
        });
    }
}

/**
 * @internal
 * Runs the post-processes of a camera rendering both eyes at once (multiview, the camera of a WebXR session with multiview layers) for each eye.
 * The post-processes of a camera render single views: the scene renders both eyes at once into the two layers of texture arrays of the
 * camera, then each eye runs its post-processes as the eye (the rig camera of the eye, with its matrices and the histories of the eye), from
 * the layer of the eye, and their last pass writes the layer of the eye in the output of the camera. The scene is still drawn once for both
 * eyes: only the post-processes run for each eye.
 *
 * With the prepass, the scene renders every texture of the prepass for both eyes at once (a texture array for each), and the layer of the
 * eye is copied into each texture of the prepass before the post-processes of the eye run: they read the prepass as they do for a single view.
 */
export class MultiviewPostProcessing {
    // the views of the eyes, rendered by the scene: a texture array for each attachment, and their multiview framebuffer
    private _sceneColors: RenderTargetWrapper[] = [];
    private _sceneTarget: Nullable<RenderTargetWrapper> = null;
    // what the targets were created for: the size, the type and format of each attachment, and whether they own a depth/stencil array
    private _sceneTargetKey = "";
    // The texture arrays the multiview framebuffer of the scene target attaches without owning them: the color of the first attachment
    // (the scene colors own it) and the depth/stencil of the output of the camera, if it attaches it. The framebuffer deletes the others,
    // the arrays it owns: its depth/stencil array when it has its own, and both arrays the engine gives it when it rebuilds it after a
    // context loss.
    private _borrowedColorArray: Nullable<WebGLTexture> = null;
    private _borrowedDepthStencilArray: Nullable<WebGLTexture> = null;
    // the scene prepass target selected for the camera in prepare(), used for sizing, eye copies and resolve suppression
    private _prePassTarget: Nullable<PrePassRenderTarget> = null;
    // the textures of the prepass the layers of the eyes are copied to, when the scene renders the prepass
    private readonly _prePassTextures: InternalTexture[] = [];
    // the views of the eyes after their post-processes, the target of the last pass of each eye: they are drawn into the output of the camera
    // in one multiview draw (the output, a WebXR layer, can only be rendered to as a multiview framebuffer: OCULUS_multiview multisampling)
    private _eyeOutputs: Nullable<RenderTargetWrapper> = null;
    private _eyesOutput: Nullable<ThinMultiviewEyesOutput> = null;
    private _effectRenderer: Nullable<EffectRenderer> = null;
    // draws the view of an eye from the scene target into the input of its first post-process
    private _layerPostProcess: Nullable<PostProcess> = null;
    private readonly _layerPostProcesses: PostProcess[] = [];
    private _layer = 0;
    private readonly _eyePostProcesses: PostProcess[] = [];
    private _disposeObserver: Nullable<Observer<any>>;
    private _contextRestoredObserver: Nullable<Observer<any>>;

    /**
     * True while the scene renders the views of the camera into the scene target (from prepare, until the post-processes run)
     */
    public isRenderingScene = false;

    /**
     * True if the scene renders the prepass for the views of the camera
     */
    public renderingPrePass = false;

    /**
     * @param _camera the camera rendering both eyes at once
     */
    constructor(private readonly _camera: Camera) {
        this._disposeObserver = _camera.onDisposeObservable.add(() => this.dispose());
        // After a context loss, the engine creates the textures of the targets again: the multiview framebuffer of the scene target still
        // attaches the texture arrays of the lost context (its key is unchanged). The targets are created again on the next frame.
        this._contextRestoredObserver = _camera
            .getScene()
            .getEngine()
            .onContextRestoredObservable.add(() => this._releaseTargets());
    }

    /**
     * @internal
     * Gets the first post-process of the eyes: the eyes run their post-processes if either eye has one (an eye with none presents the
     * color the scene rendered for it). It also gives the type and format of the color the scene renders for the eyes.
     * @returns the first post-process of the left eye, else of the right eye, or null if neither eye has one
     */
    public _getFirstEyePostProcess(): Nullable<PostProcess> {
        const eyes = this._camera._rigCameras;
        if (eyes.length !== 2) {
            return null;
        }
        return eyes[0]._getFirstPostProcess() ?? eyes[1]._getFirstPostProcess();
    }

    private _getEyePostProcesses(eye: Camera): PostProcess[] {
        const postProcesses = this._eyePostProcesses;
        postProcesses.length = 0;
        for (const postProcess of eye._postProcesses) {
            if (postProcess) {
                postProcesses.push(postProcess);
            }
        }
        return postProcesses;
    }

    /**
     * Prepares the targets of the scene for the frame. The scene renders the views of the eyes into the scene target when the eyes have
     * post-processes, and into the output of the camera otherwise.
     * @returns true if the eyes have post-processes to run: the scene renders into the scene target
     */
    public prepare(): boolean {
        this.isRenderingScene = false;
        this.renderingPrePass = false;
        this._prePassTarget = null;
        const camera = this._camera;
        const scene = camera.getScene();
        const outputRenderTarget = camera.outputRenderTarget;
        const output = outputRenderTarget?.renderTarget as Nullable<WebGLRenderTargetWrapper>;
        const firstPostProcess = this._getFirstEyePostProcess();
        if (!firstPostProcess || !scene.postProcessesEnabled || !outputRenderTarget || !output || outputRenderTarget.getViewCount() !== 2) {
            // nothing to run: the textures are not kept
            this._releaseTargets();
            return false;
        }

        const engine = scene.getEngine() as Engine;
        if (!this._getLayerPostProcess(engine).isReady() || !this._getEyesOutput(engine).isReady()) {
            // until it can read the views of the eyes, the eyes render without post-processes
            return false;
        }

        // The attachments of the views: the textures of the prepass, or the input of the first post-process, into which the scene renders
        // when it renders a single view (same type and format)
        const prePassTextures = this._prePassTextures;
        prePassTextures.length = 0;
        const prePassTarget = scene.prePass ? scene.prePassRenderer!._getSceneTarget(camera) : null;
        let width = output.width;
        let height = output.height;
        let key: string;
        if (prePassTarget) {
            // the size the prepass renders at
            prePassTarget._checkSize();
            width = prePassTarget.getRenderWidth();
            height = prePassTarget.getRenderHeight();
            key = "";
            for (let index = 0; index < prePassTarget.count; index++) {
                const texture = prePassTarget.textures[index].getInternalTexture()!;
                prePassTextures.push(texture);
                key += `${texture.type},${texture.format},${texture._useSRGBBuffer};`;
            }
        } else {
            key = `${firstPostProcess._textureType},${firstPostProcess._textureFormat},false;`;
        }
        // The multisampling of the output, which the views would have without post-processes, or more when the prepass asks for it. The
        // textures of the prepass get the output's too: on Quest (Adreno, OCULUS_multiview), drawing the scene into the prepass's texture
        // arrays without multisampling makes the context lost, with a multisampled output.
        const samples = prePassTarget ? Math.max(prePassTarget.samples, output.samples) : output.samples;
        // The depth of the views goes to the output of the camera, as without post-processes (the compositor of a WebXR session can use it),
        // when it is rendered with the output's multisampling: the depth of a WebXR layer is attached with it (OCULUS_multiview), and a
        // multiview framebuffer attaching it without it makes the context lost on Quest
        const outputDepthStencil = output.width === width && output.height === height && samples === output.samples ? (output._depthStencilTextureArray ?? null) : null;
        key = `${width}x${height};${!outputDepthStencil};${key}`;

        if (key !== this._sceneTargetKey) {
            this._releaseTargets();
            this._sceneTargetKey = key;
            const attachments = prePassTarget ? prePassTextures.length : 1;
            for (let index = 0; index < attachments; index++) {
                const prePassTexture = prePassTarget ? prePassTextures[index] : null;
                this._sceneColors.push(
                    engine.createRenderTargetTexture(
                        { width, height, layers: 2 },
                        {
                            type: prePassTexture ? prePassTexture.type : firstPostProcess._textureType,
                            format: prePassTexture ? prePassTexture.format : firstPostProcess._textureFormat,
                            useSRGBBuffer: prePassTexture ? prePassTexture._useSRGBBuffer : false,
                            generateMipMaps: false,
                            generateDepthBuffer: false,
                            generateStencilBuffer: false,
                            samplingMode: prePassTexture ? Constants.TEXTURE_NEAREST_SAMPLINGMODE : Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
                            label: `${camera.name} (multiview views ${index})`,
                        }
                    )
                );
            }
            const colorArrays = this._sceneColors.map((sceneColor) => sceneColor.texture?._hardwareTexture?.underlyingResource as WebGLTexture);
            const sceneTarget = engine.createMultiviewRenderTargetTexture(width, height, colorArrays[0], outputDepthStencil ?? undefined) as WebGLRenderTargetWrapper;
            if (colorArrays.length > 1) {
                sceneTarget._colorTextureArrays = colorArrays;
            }
            this._sceneTarget = sceneTarget;
            this._borrowedColorArray = colorArrays[0] ?? null;
            this._borrowedDepthStencilArray = outputDepthStencil;
        } else if (outputDepthStencil) {
            // the output of a WebXR session can change in every frame (a swap chain)
            (this._sceneTarget as WebGLRenderTargetWrapper)._depthStencilTextureArray = outputDepthStencil;
            this._borrowedDepthStencilArray = outputDepthStencil;
        }
        this._sceneTarget!._samples = samples;

        this._prePassTarget = prePassTarget;
        this.renderingPrePass = !!prePassTarget;
        this.isRenderingScene = true;
        return true;
    }

    /**
     * Gets whether the post-processes of the eyes can read the views of the eyes
     * @returns true if they can
     */
    public isReady(): boolean {
        const engine = this._camera.getScene().getEngine() as Engine;
        return this._getLayerPostProcess(engine).isReady() && this._getEyesOutput(engine).isReady();
    }

    private _getEyesOutput(engine: Engine): ThinMultiviewEyesOutput {
        if (!this._eyesOutput) {
            this._eyesOutput = new ThinMultiviewEyesOutput(engine);
            this._effectRenderer = new EffectRenderer(engine);
        }
        return this._eyesOutput;
    }

    /**
     * Binds the multiview framebuffer of the scene target
     */
    public bindSceneTarget(): void {
        (this._camera.getScene().getEngine() as Engine).bindMultiviewFramebuffer(this._sceneTarget!);
    }

    private _getLayerPostProcess(engine: Engine): PostProcess {
        if (!this._layerPostProcess) {
            const postProcess = new PostProcess("multiviewLayer", "vrMultiviewToSingleview", {
                engine,
                camera: null,
                uniforms: ["imageIndex"],
                samplers: ["multiviewSampler"],
                effectWrapper: new ThinMultiviewLayerPostProcess(engine),
            });
            // it samples the scene target, not an input texture of its own
            postProcess.externalTextureSamplerBinding = true;
            postProcess.onApplyObservable.add((effect: Effect) => {
                effect.setInt("imageIndex", this._layer);
                effect._bindTexture("multiviewSampler", this._sceneColors[0].texture);
            });
            this._layerPostProcess = postProcess;
            this._layerPostProcesses[0] = postProcess;
        }
        return this._layerPostProcess;
    }

    /**
     * Runs the post-processes of each eye, once the scene rendered the views of the eyes into the scene target. Each eye is the active
     * camera of the scene while its post-processes run.
     * @param outputRenderTarget the settled output render target of the camera for this frame
     */
    public renderEyes(outputRenderTarget: Nullable<RenderTargetTexture>): void {
        this.isRenderingScene = false;
        const prePassRenderTarget = this._prePassTarget;
        this._prePassTarget = null;
        const output = outputRenderTarget?.renderTarget;
        if (!output || outputRenderTarget.getViewCount() !== 2) {
            return;
        }
        const camera = this._camera;
        const scene = camera.getScene();
        const engine = scene.getEngine() as Engine;
        const manager = scene.postProcessManager;
        const eyeOutputs = this._getEyeOutputs(engine, output);
        const eyes = camera._rigCameras;
        // the textures the post-processes sample in screen space (geometry buffer, depth maps) hold the view of each eye
        const eyeTargetTextures = scene._eyeTargetTextures;
        const prePassRenderer = this.renderingPrePass ? scene.prePassRenderer : null;
        // the layers of the eyes are copied into the textures of a multisampled prepass, not into its multisampled buffers: they are not resolved
        const prePassTarget = prePassRenderer ? (prePassRenderTarget?.renderTarget ?? null) : null;
        const prePassAutomaticResolve = prePassTarget ? !prePassTarget.disableAutomaticMSAAResolve : false;
        if (prePassTarget) {
            prePassTarget.disableAutomaticMSAAResolve = true;
        }

        try {
            for (let eye = 0; eye < eyes.length; eye++) {
                const eyeCamera = eyes[eye];
                const postProcesses = this._getEyePostProcesses(eyeCamera);
                // Use _activeCamera instead of activeCamera to avoid onActiveCameraChanged
                scene._activeCamera = eyeCamera;
                scene.updateTransformMatrix();
                for (const texture of eyeTargetTextures) {
                    texture._useEyeTarget(eye);
                }
                // the eye renders in the viewport of the camera, in its layer
                engine.setViewport(camera.viewport);
                // the layer of the eye is presented only if every pass of the eye wrote its output in this frame: a post-process whose shader
                // compiles (an effect enabled while the session runs, for e.g.) skips its draw, which would present the cleared or stale layer
                let written: boolean;
                if (prePassRenderer && prePassRenderTarget) {
                    // The prepass of the eye, then the post-processes of the prepass (its composition), with a destination of the eye: the
                    // input of the first post-process of the eye, or the layer of the eye when it has none (the eyes can have different
                    // chains, and the camera none). Without destination of the eye they would write the canvas.
                    if (prePassRenderer.enabled && prePassRenderTarget.enabled && prePassRenderTarget.renderTarget) {
                        engine._copyMultiviewLayer(this._sceneColors, eye, this._prePassTextures);
                        written = prePassRenderer._afterDrawEye(eyeCamera, camera, eyeOutputs, eye, prePassRenderTarget);
                    } else {
                        written = false;
                    }
                } else {
                    written = manager._prepareFrame(output.texture, postProcesses);
                    if (written) {
                        // the input of the first post-process is bound: it receives the view of the eye
                        this._layer = eye;
                        manager.directRender(this._layerPostProcesses, null, false, 0, 0, true);
                    }
                }
                if (postProcesses.length > 0 || !prePassRenderer) {
                    written = written && manager._finalizeFrame(eyeCamera.isIntermediate, eyeOutputs, 0, postProcesses, false, eye);
                }
                if (!written) {
                    // the view of the eye without its post-processes (the color the scene rendered), until they all run
                    engine.bindFramebuffer(eyeOutputs, 0, undefined, undefined, false, 0, eye);
                    this._layer = eye;
                    manager.directRender(this._layerPostProcesses, null, false, 0, 0, true);
                }
            }
        } finally {
            if (prePassTarget) {
                prePassTarget.disableAutomaticMSAAResolve = !prePassAutomaticResolve;
            }
            for (const texture of eyeTargetTextures) {
                texture._useEyeTarget(0);
            }
            scene._activeCamera = camera;
            scene.updateTransformMatrix();
        }

        // both eyes into the output of the camera, in its viewport
        const effectRenderer = this._effectRenderer!;
        const eyesOutput = this._eyesOutput!;
        effectRenderer.saveStates();
        engine.bindMultiviewFramebuffer(output);
        engine.setViewport(camera.viewport);
        effectRenderer.applyEffectWrapper(eyesOutput);
        eyesOutput.effect._bindTexture("eyesSampler", eyeOutputs.texture);
        effectRenderer.draw();
        effectRenderer.restoreStates();
    }

    // The texture array the post-processes of each eye end in: the size of the output, 8 bits (half float for an sRGB output, which the last
    // pass would write in linear values)
    private _getEyeOutputs(engine: Engine, output: RenderTargetWrapper): RenderTargetWrapper {
        const srgb = !!output.texture?._useSRGBBuffer;
        const current = this._eyeOutputs;
        if (current && current.width === output.width && current.height === output.height && (current.texture!.type === Constants.TEXTURETYPE_HALF_FLOAT) === srgb) {
            return current;
        }
        current?.dispose();
        this._eyeOutputs = engine.createRenderTargetTexture(
            { width: output.width, height: output.height, layers: 2 },
            {
                type: srgb ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE,
                format: Constants.TEXTUREFORMAT_RGBA,
                generateMipMaps: false,
                generateDepthBuffer: false,
                generateStencilBuffer: false,
                samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                label: `${this._camera.name} (multiview eyes)`,
            }
        );
        return this._eyeOutputs;
    }

    private _releaseTargets(): void {
        if (this._sceneTarget) {
            const sceneTarget = this._sceneTarget as WebGLRenderTargetWrapper;
            // the framebuffer deletes the arrays it owns, not the ones it borrows (see _borrowedColorArray): after a context loss, it was
            // rebuilt with arrays of its own
            if (sceneTarget._colorTextureArray === this._borrowedColorArray) {
                sceneTarget._colorTextureArray = null;
            }
            if (this._borrowedDepthStencilArray && sceneTarget._depthStencilTextureArray === this._borrowedDepthStencilArray) {
                sceneTarget._depthStencilTextureArray = null;
            }
            // (the color arrays of the other attachments are the scene colors', which the framebuffer never deletes)
            sceneTarget._colorTextureArrays = null;
            sceneTarget.dispose();
            this._sceneTarget = null;
            this._borrowedColorArray = this._borrowedDepthStencilArray = null;
        }
        for (const sceneColor of this._sceneColors) {
            sceneColor.dispose();
        }
        this._sceneColors.length = 0;
        this._sceneTargetKey = "";
        this._prePassTarget = null;
        this._eyeOutputs?.dispose();
        this._eyeOutputs = null;
    }

    /**
     * Releases the resources
     */
    public dispose(): void {
        this._releaseTargets();
        this.isRenderingScene = false;
        this._prePassTarget = null;
        this._prePassTextures.length = 0;
        this._layerPostProcess?.dispose();
        this._layerPostProcess = null;
        this._eyesOutput?.dispose();
        this._eyesOutput = null;
        this._effectRenderer?.dispose();
        this._effectRenderer = null;
        this._layerPostProcesses.length = 0;
        this._camera.onDisposeObservable.remove(this._disposeObserver);
        this._disposeObserver = null;
        this._camera.getScene().getEngine().onContextRestoredObservable.remove(this._contextRestoredObserver);
        this._contextRestoredObserver = null;
        if (this._camera._multiviewPostProcessing === this) {
            this._camera._multiviewPostProcessing = null;
        }
    }
}
