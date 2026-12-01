import { type Nullable } from "../../types";
import { type Camera } from "../../Cameras/camera";
import { type RenderTargetTexture } from "../../Materials/Textures/renderTargetTexture";
import { type Matrix } from "../../Maths/math.vector";
import { type RenderTargetWrapper } from "../renderTargetWrapper";
import { type UniformBuffer } from "../../Materials/uniformBuffer";
import { type MultiviewPostProcessing } from "../../PostProcesses/multiviewPostProcessing";
import { type InternalTexture } from "../../Materials/Textures/internalTexture";
declare module "../../Engines/engine.pure" {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    export interface Engine {
        /**
         * Creates a new multiview render target
         * @param width defines the width of the texture
         * @param height defines the height of the texture
         * @returns the created multiview render target wrapper
         */
        createMultiviewRenderTargetTexture(width: number, height: number, colorTexture?: WebGLTexture, depthStencilTexture?: WebGLTexture): RenderTargetWrapper;

        /**
         * Binds a multiview render target wrapper to be drawn to
         * @param multiviewTexture render target wrapper to bind
         */
        bindMultiviewFramebuffer(multiviewTexture: RenderTargetWrapper): void;

        /**
         * Binds a Space Warp render target wrapper to be drawn to
         * @param spaceWarpTexture render target wrapper to bind
         */
        bindSpaceWarpFramebuffer(spaceWarpTexture: RenderTargetWrapper): void;

        /**
         * @internal
         * Gets a render target wrapper of the color texture array of a multiview render target, whose layers can be bound one at a time
         * (bindFramebuffer with a layer): a single view of the multiview render target
         * @param multiviewTarget defines the multiview render target
         * @param wrapper defines the wrapper returned for the multiview render target before, if any, which is updated if it can be
         * @returns the render target wrapper of the color texture array
         */
        _wrapMultiviewColorLayers(multiviewTarget: RenderTargetWrapper, wrapper: Nullable<RenderTargetWrapper>): RenderTargetWrapper;

        /**
         * @internal
         * Copies a layer of texture arrays into 2D textures of the same size and format
         * @param layers defines the render target wrappers of the texture arrays
         * @param layer defines the layer to copy
         * @param targets defines the 2D textures receiving the layer of each texture array, in the same order
         */
        _copyMultiviewLayer(layers: RenderTargetWrapper[], layer: number, targets: InternalTexture[]): void;

        /** @internal The framebuffers of _copyMultiviewLayer */
        _multiviewLayerCopyFramebuffers?: WebGLFramebuffer[];
    }
}
declare module "../../Cameras/camera.pure" {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    export interface Camera {
        /**
         * @internal
         * For cameras that cannot use multiview images to display directly. (e.g. webVR camera will render to multiview texture, then copy to each eye texture and go from there)
         */
        _useMultiviewToSingleView: boolean;
        /**
         * @internal
         * For cameras that cannot use multiview images to display directly. (e.g. webVR camera will render to multiview texture, then copy to each eye texture and go from there)
         */
        _multiviewTexture: Nullable<RenderTargetTexture>;

        /**
         * @internal
         * For WebXR cameras that are rendering to multiview texture arrays.
         */
        _renderingMultiview: boolean;

        /**
         * @internal
         * Runs the post-processes of a camera rendering multiview for each eye (see MultiviewPostProcessing)
         */
        _multiviewPostProcessing: Nullable<MultiviewPostProcessing>;

        /**
         * @internal
         * ensures the multiview texture of the camera exists and has the specified width/height
         * @param width height to set on the multiview texture
         * @param height width to set on the multiview texture
         */
        _resizeOrCreateMultiviewTexture(width: number, height: number): void;
    }
}
declare module "../../scene.pure" {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    export interface Scene {
        /** @internal */
        _transformMatrixR: Matrix;
        /** @internal The right eye's view matrix last set with multiview (the left eye's is the scene's view matrix) */
        _viewMatrixR: Nullable<Matrix>;
        /** @internal The right eye's projection matrix last set with multiview */
        _projectionMatrixR: Nullable<Matrix>;
        /** @internal The inverse of the right eye's projection matrix */
        _inverseProjectionMatrixR: Nullable<Matrix>;
        /** @internal */
        _multiviewSceneUbo: Nullable<UniformBuffer>;
        /** @internal */
        _multiviewSceneUboIsActive: boolean;
        /** @internal */
        _createMultiviewUbo(): void;
        /** @internal */
        _updateMultiviewUbo(viewR?: Matrix, projectionR?: Matrix): void;
        /** @internal */
        _renderMultiviewToSingleView(camera: Camera): void;
        /**
         * @internal
         * Prepares a camera rendering multiview to run its post-processes for each eye
         * @returns the post-processing of the eyes of the camera, if the eyes have post-processes to run this frame
         */
        _prepareMultiviewPostProcessing(camera: Camera): Nullable<MultiviewPostProcessing>;
        /**
         * @internal
         * Gets whether the eyes of a camera rendering multiview can run their post-processes
         * @returns true if they can, or if they have no post-processes
         */
        _isMultiviewPostProcessingReady(camera: Camera): boolean;
    }
}
