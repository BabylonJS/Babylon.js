/** This file must only contain pure code and pure imports */

import { type ICreateSceneUboOptions, Scene } from "../../scene.pure";
import { InternalTexture, InternalTextureSource } from "../../Materials/Textures/internalTexture";
import { TmpVectors, Matrix } from "../../Maths/math.vector.pure";
import { MultiviewRenderTarget } from "../../Materials/Textures/MultiviewRenderTarget";
import { Frustum } from "../../Maths/math.frustum";
import { type WebGLRenderTargetWrapper } from "../WebGL/webGLRenderTargetWrapper";
import { type RenderTargetWrapper } from "../renderTargetWrapper";
import { type AbstractEngine } from "../abstractEngine.pure";
import { Camera } from "../../Cameras/camera.pure";
import { Engine } from "../../Engines/engine.pure";
import { UniformBuffer } from "../../Materials/uniformBuffer";
import { AddSceneUboUniforms } from "../../Materials/sceneUniformBuffer.functions";
import { MultiviewPostProcessing } from "../../PostProcesses/multiviewPostProcessing";
import { type Observer } from "../../Misc/observable.pure";
import { type Nullable } from "../../types";

let _Registered = false;
/**
 * Register side effects for engineMultiview.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterEngineMultiview(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    // eslint-disable-next-line @typescript-eslint/naming-convention
    function CreateMultiviewUbo(engine: AbstractEngine, name?: string, trackUBOsInFrame?: boolean) {
        const ubo = new UniformBuffer(engine, undefined, true, name, undefined, trackUBOsInFrame);
        // the view data of both eyes; the temporal data of the views is for WGSL shaders (see Scene.finalizeSceneUbo)
        AddSceneUboUniforms(ubo, true, engine.isWebGPU);
        return ubo;
    }

    // eslint-disable-next-line @typescript-eslint/naming-convention
    const CurrentCreateSceneUniformBuffer = Scene.prototype.createSceneUniformBuffer;

    Engine.prototype.createMultiviewRenderTargetTexture = function (width: number, height: number, colorTexture?: WebGLTexture, depthStencilTexture?: WebGLTexture) {
        const gl = this._gl;

        if (!this.getCaps().multiview) {
            // eslint-disable-next-line no-throw-literal
            throw "Multiview is not supported";
        }

        const rtWrapper = this._createHardwareRenderTargetWrapper(false, false, { width, height }) as WebGLRenderTargetWrapper;

        rtWrapper._framebuffer = gl.createFramebuffer();

        const internalTexture = new InternalTexture(this, InternalTextureSource.Unknown, true);
        internalTexture.width = width;
        internalTexture.height = height;
        internalTexture.isMultiview = true;

        if (!colorTexture) {
            colorTexture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, colorTexture);
            (gl as any).texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, width, height, 2);
        }

        rtWrapper._colorTextureArray = colorTexture;

        if (!depthStencilTexture) {
            depthStencilTexture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, depthStencilTexture);
            (gl as any).texStorage3D(gl.TEXTURE_2D_ARRAY, 1, (gl as any).DEPTH24_STENCIL8, width, height, 2);
        }

        rtWrapper._depthStencilTextureArray = depthStencilTexture;

        internalTexture.isReady = true;

        rtWrapper.setTextures(internalTexture);
        rtWrapper._depthStencilTexture = internalTexture;

        return rtWrapper;
    };

    Engine.prototype.bindMultiviewFramebuffer = function (_multiviewTexture: RenderTargetWrapper) {
        const multiviewTexture = _multiviewTexture as WebGLRenderTargetWrapper;

        const gl: any = this._gl;
        const ext = this.getCaps().oculusMultiview || this.getCaps().multiview;

        this.bindFramebuffer(multiviewTexture, undefined, undefined, undefined, true);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, multiviewTexture._framebuffer);
        if (multiviewTexture._colorTextureArray && multiviewTexture._depthStencilTextureArray) {
            // The arrays are attached again only when they change: attaching discards what the implicit multisample buffers of
            // OCULUS_multiview hold, and the depth is not loaded back from the texture. The camera binds the target again after
            // rendering its render targets (shadow maps, a refraction background), after the depth was cleared for the frame.
            const attached = multiviewTexture._attachedMultiviewTextures;
            if (
                attached &&
                attached.framebuffer === multiviewTexture._framebuffer &&
                attached.color === multiviewTexture._colorTextureArray &&
                attached.depthStencil === multiviewTexture._depthStencilTextureArray &&
                attached.samples === multiviewTexture.samples &&
                attached.colors === multiviewTexture._colorTextureArrays
            ) {
                return;
            }
            multiviewTexture._attachedMultiviewTextures = {
                framebuffer: multiviewTexture._framebuffer,
                color: multiviewTexture._colorTextureArray,
                depthStencil: multiviewTexture._depthStencilTextureArray,
                samples: multiviewTexture.samples,
                colors: multiviewTexture._colorTextureArrays,
            };
            // the attachments after the first one, of a multiview render target with several attachments
            const colorTextureArrays = multiviewTexture._colorTextureArrays;
            if (colorTextureArrays) {
                for (let index = 1; index < colorTextureArrays.length; index++) {
                    if (this.getCaps().oculusMultiview) {
                        ext.framebufferTextureMultisampleMultiviewOVR(
                            gl.DRAW_FRAMEBUFFER,
                            gl.COLOR_ATTACHMENT0 + index,
                            colorTextureArrays[index],
                            0,
                            multiviewTexture.samples,
                            0,
                            2
                        );
                    } else {
                        ext.framebufferTextureMultiviewOVR(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, colorTextureArrays[index], 0, 0, 2);
                    }
                }
            }
            if (this.getCaps().oculusMultiview) {
                ext.framebufferTextureMultisampleMultiviewOVR(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, multiviewTexture._colorTextureArray, 0, multiviewTexture.samples, 0, 2);
                ext.framebufferTextureMultisampleMultiviewOVR(
                    gl.DRAW_FRAMEBUFFER,
                    gl.DEPTH_STENCIL_ATTACHMENT,
                    multiviewTexture._depthStencilTextureArray,
                    0,
                    multiviewTexture.samples,
                    0,
                    2
                );
            } else {
                ext.framebufferTextureMultiviewOVR(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, multiviewTexture._colorTextureArray, 0, 0, 2);
                ext.framebufferTextureMultiviewOVR(gl.DRAW_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, multiviewTexture._depthStencilTextureArray, 0, 0, 2);
            }
        } else {
            // eslint-disable-next-line no-throw-literal
            throw "Invalid multiview frame buffer";
        }
    };

    Engine.prototype._copyMultiviewLayer = function (layers: RenderTargetWrapper[], layer: number, targets: InternalTexture[]): void {
        const gl = this._gl;
        // framebuffers of the copies, bound only here
        let framebuffers = this._multiviewLayerCopyFramebuffers;
        if (!framebuffers) {
            framebuffers = this._multiviewLayerCopyFramebuffers = [gl.createFramebuffer()!, gl.createFramebuffer()!];
            let contextLostObserver: Nullable<Observer<AbstractEngine>> = null;
            let disposeObserver: Nullable<Observer<AbstractEngine>> = null;
            // created again in the new context
            contextLostObserver = this.onContextLostObservable.addOnce(() => {
                this._multiviewLayerCopyFramebuffers = undefined;
                if (disposeObserver) {
                    this.onDisposeObservable.remove(disposeObserver);
                    disposeObserver = null;
                }
            });
            disposeObserver = this.onDisposeObservable.addOnce(() => {
                if (contextLostObserver) {
                    this.onContextLostObservable.remove(contextLostObserver);
                    contextLostObserver = null;
                }
                const cached = this._multiviewLayerCopyFramebuffers;
                this._multiviewLayerCopyFramebuffers = undefined;
                if (cached && this._gl && !this._gl.isContextLost?.()) {
                    for (const framebuffer of cached) {
                        if (framebuffer) {
                            this._gl.deleteFramebuffer(framebuffer);
                        }
                    }
                }
            });
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffers[0]);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffers[1]);
        for (let index = 0; index < layers.length; index++) {
            const source = layers[index].texture!;
            const target = targets[index];
            gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, source._hardwareTexture!.underlyingResource, 0, layer);
            gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target._hardwareTexture!.underlyingResource, 0);
            gl.blitFramebuffer(0, 0, source.width, source.height, 0, 0, target.width, target.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        }
        // the framebuffers do not keep the textures
        gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
        // the framebuffer bound for the engine
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._currentFramebuffer);
    };

    Engine.prototype.bindSpaceWarpFramebuffer = function (_spaceWarpTexture: RenderTargetWrapper) {
        const spaceWarpTexture = _spaceWarpTexture as WebGLRenderTargetWrapper;

        const gl: any = this._gl;
        const ext = this.getCaps().oculusMultiview || this.getCaps().multiview;

        this.bindFramebuffer(spaceWarpTexture, undefined, undefined, undefined, true);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, spaceWarpTexture._framebuffer);
        if (spaceWarpTexture._colorTextureArray && spaceWarpTexture._depthStencilTextureArray) {
            ext.framebufferTextureMultiviewOVR(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, spaceWarpTexture._colorTextureArray, 0, 0, 2);
            ext.framebufferTextureMultiviewOVR(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, spaceWarpTexture._depthStencilTextureArray, 0, 0, 2);
        } else {
            throw new Error("Invalid Space Warp framebuffer");
        }
    };

    Camera.prototype._useMultiviewToSingleView = false;

    Camera.prototype._multiviewTexture = null;

    Camera.prototype._multiviewPostProcessing = null;

    Camera.prototype._resizeOrCreateMultiviewTexture = function (width: number, height: number) {
        if (!this._multiviewTexture) {
            this._multiviewTexture = new MultiviewRenderTarget(this.getScene(), { width: width, height: height });
        } else if (this._multiviewTexture.getRenderWidth() != width || this._multiviewTexture.getRenderHeight() != height) {
            this._multiviewTexture.dispose();
            this._multiviewTexture = new MultiviewRenderTarget(this.getScene(), { width: width, height: height });
        }
    };

    Scene.prototype._transformMatrixR = Matrix.Zero();
    Scene.prototype._viewMatrixR = null;
    Scene.prototype._projectionMatrixR = null;
    Scene.prototype._inverseProjectionMatrixR = null;

    Scene.prototype._multiviewSceneUbo = null;

    Scene.prototype._multiviewSceneUboIsActive = false;

    Scene.prototype._createMultiviewUbo = function () {
        this._multiviewSceneUbo = CreateMultiviewUbo(this.getEngine(), "scene_multiview");
        this._multiviewSceneUboIsActive = true;
        // the new UBO holds no matrices yet
        this._viewUpdateFlagR = -1;
        this._projectionUpdateFlagR = -1;
    };

    Scene.prototype.createSceneUniformBuffer = function (name?: string, trackUBOsInFrameOrOptions?: boolean | ICreateSceneUboOptions): UniformBuffer {
        const forceMono = typeof trackUBOsInFrameOrOptions === "object" && !!trackUBOsInFrameOrOptions?.forceMono;
        if (!forceMono && this._multiviewSceneUboIsActive) {
            const trackUBOsInFrame = typeof trackUBOsInFrameOrOptions === "boolean" ? trackUBOsInFrameOrOptions : trackUBOsInFrameOrOptions?.trackUBOsInFrame;
            return CreateMultiviewUbo(this.getEngine(), name, trackUBOsInFrame);
        }
        // Cast to implementation signature: .call() on overloaded functions resolves to the last overload in TypeScript,
        // but the original implementation correctly handles boolean | ICreateSceneUboOptions | undefined.
        return (CurrentCreateSceneUniformBuffer as (this: Scene, name?: string, trackUBOsInFrameOrOptions?: boolean | ICreateSceneUboOptions) => UniformBuffer).call(
            this,
            name,
            trackUBOsInFrameOrOptions
        );
    };

    Scene.prototype._updateMultiviewUbo = function (viewR?: Matrix, projectionR?: Matrix) {
        if (viewR && projectionR) {
            viewR.multiplyToRef(projectionR, this._transformMatrixR);
            this._viewMatrixR = viewR;
            this._projectionMatrixR = projectionR;
            this._inverseProjectionMatrixR ??= new Matrix();
            projectionR.invertToRef(this._inverseProjectionMatrixR);
        }

        if (!this._inverseProjectionMatrix) {
            this._inverseProjectionMatrix = new Matrix();
        }
        this._projectionMatrix.invertToRef(this._inverseProjectionMatrix);

        if (viewR && projectionR) {
            viewR.multiplyToRef(projectionR, TmpVectors.Matrix[0]);
            Frustum.GetRightPlaneToRef(TmpVectors.Matrix[0], this._frustumPlanes[3]); // Replace right plane by second camera right plane
        }

        if (this._multiviewSceneUbo) {
            this._multiviewSceneUbo.updateMatrix("viewProjection", this.getTransformMatrix());
            this._multiviewSceneUbo.updateMatrix("viewProjectionR", this._transformMatrixR);
            this._multiviewSceneUbo.updateMatrix("view", this._viewMatrix);
            this._multiviewSceneUbo.updateMatrix("projection", this._projectionMatrix);
            this._multiviewSceneUbo.updateMatrix("inverseProjection", this._inverseProjectionMatrix);
            if (this._viewMatrixR && this._projectionMatrixR && this._inverseProjectionMatrixR) {
                this._multiviewSceneUbo.updateMatrix("viewR", this._viewMatrixR);
                this._multiviewSceneUbo.updateMatrix("projectionR", this._projectionMatrixR);
                this._multiviewSceneUbo.updateMatrix("inverseProjectionR", this._inverseProjectionMatrixR);
            }
        }
    };

    // the post-processes of the eyes run from texture arrays rendered with OVR_multiview (WebGL), when either eye has one (the post-processes
    // of the camera, or ones attached to an eye itself)
    const canRunEyePostProcesses = (scene: Scene, camera: Camera) =>
        scene.postProcessesEnabled &&
        !!scene.getEngine().getCaps().multiview &&
        camera._rigCameras.length === 2 &&
        !!(camera._rigCameras[0]._getFirstPostProcess() ?? camera._rigCameras[1]._getFirstPostProcess());

    Scene.prototype._prepareMultiviewPostProcessing = function (camera: Camera): Nullable<MultiviewPostProcessing> {
        if (!camera._multiviewPostProcessing) {
            if (!canRunEyePostProcesses(this, camera)) {
                return null;
            }
            camera._multiviewPostProcessing = new MultiviewPostProcessing(camera);
        }
        return camera._multiviewPostProcessing.prepare() ? camera._multiviewPostProcessing : null;
    };

    Scene.prototype._isMultiviewPostProcessingReady = function (camera: Camera): boolean {
        if (!camera._multiviewPostProcessing) {
            if (!canRunEyePostProcesses(this, camera)) {
                return true;
            }
            camera._multiviewPostProcessing = new MultiviewPostProcessing(camera);
        }
        return camera._multiviewPostProcessing.isReady();
    };

    Scene.prototype._renderMultiviewToSingleView = function (camera: Camera) {
        // Multiview is only able to be displayed directly for API's such as webXR
        // This displays a multiview image by rendering to the multiview image and then
        // copying the result into the sub cameras instead of rendering them and proceeding as normal from there

        // Render to a multiview texture
        camera._resizeOrCreateMultiviewTexture(
            camera._rigPostProcess && camera._rigPostProcess && camera._rigPostProcess.width > 0 ? camera._rigPostProcess.width : this.getEngine().getRenderWidth(true),
            camera._rigPostProcess && camera._rigPostProcess && camera._rigPostProcess.height > 0 ? camera._rigPostProcess.height : this.getEngine().getRenderHeight(true)
        );
        if (!this._multiviewSceneUbo) {
            this._createMultiviewUbo();
        }
        const output = camera.outputRenderTarget;
        camera.outputRenderTarget = camera._multiviewTexture;
        try {
            this._renderForCamera(camera);
        } finally {
            camera.outputRenderTarget = output;
        }

        // Consume the multiview texture through a shader for each eye
        for (let index = 0; index < camera._rigCameras.length; index++) {
            const engine = this.getEngine();
            this._activeCamera = camera._rigCameras[index];
            engine.setViewport(this._activeCamera.viewport);
            if (this.postProcessManager) {
                this.postProcessManager._prepareFrame();
                this.postProcessManager._finalizeFrame(this._activeCamera.isIntermediate, this._activeCamera.outputRenderTarget?.renderTarget ?? undefined);
            }
        }
    };
}
