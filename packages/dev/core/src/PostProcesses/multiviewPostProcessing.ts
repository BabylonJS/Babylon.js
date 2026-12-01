import { type Nullable } from "../types";
import { type Camera } from "../Cameras/camera.pure";
import { type Engine } from "../Engines/engine.pure";
import { type RenderTargetWrapper } from "../Engines/renderTargetWrapper";
import { type WebGLRenderTargetWrapper } from "../Engines/WebGL/webGLRenderTargetWrapper";
import { type Effect } from "../Materials/effect.pure";
import { type Observer } from "../Misc/observable";
import { Constants } from "../Engines/constants";
import { EffectWrapper } from "../Materials/effectRenderer.pure";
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
 * @internal
 * Runs the post-processes of a camera rendering both eyes at once (multiview, the camera of a WebXR session with multiview layers) for each eye.
 * The post-processes of a camera render single views: the scene renders both eyes at once into the two layers of a texture array of the
 * camera, then each eye runs its post-processes as the eye (the rig camera of the eye, with its matrices and the histories of the eye), from
 * the layer of the eye, and their last pass writes the layer of the eye in the output of the camera. The scene is still drawn once for both
 * eyes: only the post-processes run for each eye.
 */
export class MultiviewPostProcessing {
    // the views of the eyes, rendered by the scene: a texture array the post-processes sample, and its multiview framebuffer
    private _sceneColor: Nullable<RenderTargetWrapper> = null;
    // the type and format the scene color was created for (the engine can fall back to others)
    private _sceneColorType = -1;
    private _sceneColorFormat = -1;
    private _sceneTarget: Nullable<RenderTargetWrapper> = null;
    // the scene target holds its own depth/stencil array, or the one of the output of the camera
    private _sceneTargetOwnsDepthStencil = false;
    // the layers of the output of the camera, the target of the last pass of the post-processes of each eye
    private _outputLayers: Nullable<RenderTargetWrapper> = null;
    // draws the view of an eye from the scene target into the input of its first post-process
    private _layerPostProcess: Nullable<PostProcess> = null;
    private readonly _layerPostProcesses: PostProcess[] = [];
    private _layer = 0;
    private readonly _eyePostProcesses: PostProcess[] = [];
    private _disposeObserver: Nullable<Observer<any>>;

    /**
     * True while the scene renders the views of the camera into the scene target (from prepare, until the post-processes run)
     */
    public isRenderingScene = false;

    /**
     * @param _camera the camera rendering both eyes at once
     */
    constructor(private readonly _camera: Camera) {
        this._disposeObserver = _camera.onDisposeObservable.add(() => this.dispose());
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
        const camera = this._camera;
        const scene = camera.getScene();
        const output = camera.outputRenderTarget?.renderTarget as Nullable<WebGLRenderTargetWrapper>;
        const eyes = camera._rigCameras;
        const postProcesses = eyes.length === 2 ? this._getEyePostProcesses(eyes[0]) : null;
        if (!postProcesses?.length || !scene.postProcessesEnabled || !output || camera.outputRenderTarget!.getViewCount() !== 2) {
            // nothing to run: the textures are not kept
            this._releaseTargets();
            return false;
        }

        const engine = scene.getEngine() as Engine;
        if (!this._getLayerPostProcess(engine).isReady()) {
            // until it can read the views of the eyes, the eyes render without post-processes
            return false;
        }

        const firstPostProcess = postProcesses[0];
        const width = output.width;
        const height = output.height;
        // the scene renders into the first post-process when it renders a single view: same type and format
        const type = firstPostProcess._textureType;
        const format = firstPostProcess._textureFormat;
        // the depth of the views goes to the output of the camera, as without post-processes (the compositor of a WebXR session can use it)
        const outputDepthStencil = output._depthStencilTextureArray ?? null;
        const sceneColor = this._sceneColor;
        if (
            !sceneColor ||
            sceneColor.width !== width ||
            sceneColor.height !== height ||
            this._sceneColorType !== type ||
            this._sceneColorFormat !== format ||
            this._sceneTargetOwnsDepthStencil !== !outputDepthStencil
        ) {
            this._releaseTargets();
            this._sceneColorType = type;
            this._sceneColorFormat = format;
            this._sceneColor = engine.createRenderTargetTexture(
                { width, height, layers: 2 },
                {
                    type,
                    format,
                    generateMipMaps: false,
                    generateDepthBuffer: false,
                    generateStencilBuffer: false,
                    samplingMode: Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
                    label: `${camera.name} (multiview views)`,
                }
            );
            const colorArray = this._sceneColor.texture?._hardwareTexture?.underlyingResource ?? undefined;
            this._sceneTarget = engine.createMultiviewRenderTargetTexture(width, height, colorArray, outputDepthStencil ?? undefined);
            this._sceneTargetOwnsDepthStencil = !outputDepthStencil;
        } else if (outputDepthStencil) {
            // the output of a WebXR session can change in every frame (a swap chain)
            (this._sceneTarget as WebGLRenderTargetWrapper)._depthStencilTextureArray = outputDepthStencil;
        }
        // the multisampling of the output, which the views would have without post-processes
        this._sceneTarget!._samples = output.samples;

        this.isRenderingScene = true;
        return true;
    }

    /**
     * Gets whether the post-processes of the eyes can read the views of the eyes
     * @returns true if they can
     */
    public isReady(): boolean {
        return this._getLayerPostProcess(this._camera.getScene().getEngine() as Engine).isReady();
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
                effect._bindTexture("multiviewSampler", this._sceneColor!.texture);
            });
            this._layerPostProcess = postProcess;
            this._layerPostProcesses[0] = postProcess;
        }
        return this._layerPostProcess;
    }

    /**
     * Runs the post-processes of each eye, once the scene rendered the views of the eyes into the scene target. Each eye is the active
     * camera of the scene while its post-processes run.
     */
    public renderEyes(): void {
        const camera = this._camera;
        const scene = camera.getScene();
        const engine = scene.getEngine() as Engine;
        const manager = scene.postProcessManager;
        const output = camera.outputRenderTarget!.renderTarget!;
        this._outputLayers = engine._wrapMultiviewColorLayers(output, this._outputLayers);
        this._getLayerPostProcess(engine);
        const eyes = camera._rigCameras;
        // the textures the post-processes sample in screen space (geometry buffer, depth maps) hold the view of each eye
        const eyeTargetTextures = scene._eyeTargetTextures;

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
                if (!manager._prepareFrame(output.texture, postProcesses)) {
                    continue;
                }
                // the input of the first post-process is bound: it receives the view of the eye
                this._layer = eye;
                manager.directRender(this._layerPostProcesses, null, false, 0, 0, true);
                manager._finalizeFrame(eyeCamera.isIntermediate, this._outputLayers, 0, postProcesses, false, eye);
            }
        } finally {
            for (const texture of eyeTargetTextures) {
                texture._useEyeTarget(0);
            }
            scene._activeCamera = camera;
            scene.updateTransformMatrix();
        }
    }

    private _releaseTargets(): void {
        if (this._sceneTarget) {
            const sceneTarget = this._sceneTarget as WebGLRenderTargetWrapper;
            // the color array is the scene color's, the depth/stencil array can be the output's
            sceneTarget._colorTextureArray = null;
            if (!this._sceneTargetOwnsDepthStencil) {
                sceneTarget._depthStencilTextureArray = null;
            }
            sceneTarget.dispose();
            this._sceneTarget = null;
        }
        this._sceneColor?.dispose();
        this._sceneColor = null;
        this._outputLayers?.dispose();
        this._outputLayers = null;
    }

    /**
     * Releases the resources
     */
    public dispose(): void {
        this._releaseTargets();
        this._layerPostProcess?.dispose();
        this._layerPostProcess = null;
        this._layerPostProcesses.length = 0;
        this._camera.onDisposeObservable.remove(this._disposeObserver);
        this._disposeObserver = null;
        if (this._camera._multiviewPostProcessing === this) {
            this._camera._multiviewPostProcessing = null;
        }
    }
}
