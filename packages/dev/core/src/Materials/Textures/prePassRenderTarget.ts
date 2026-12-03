import { type IMultiRenderTargetOptions, MultiRenderTarget } from "./multiRenderTarget.pure";
import { type Engine } from "../../Engines/engine";
import { type RenderTargetTexture } from "./renderTargetTexture";
import { type Scene } from "../../scene";
import { type Camera } from "../../Cameras/camera.pure";
import { type PostProcess } from "../../PostProcesses/postProcess";
import { ImageProcessingPostProcess } from "../../PostProcesses/imageProcessingPostProcess";
import { type Nullable } from "../../types";

/**
 * A multi render target designed to render the prepass.
 * Prepass is a scene component used to render information in multiple textures
 * alongside with the scene materials rendering.
 * Note : This is an internal class, and you should NOT need to instanciate this.
 * Only the `PrePassRenderer` should instanciate this class.
 * It is more likely that you need a regular `MultiRenderTarget`
 * @internal
 */
export class PrePassRenderTarget extends MultiRenderTarget {
    /**
     * @internal
     */
    public _beforeCompositionPostProcesses: PostProcess[] = [];
    /**
     * Image processing post process for composition
     */
    public imageProcessingPostProcess: ImageProcessingPostProcess;

    /**
     * @internal
     */
    public override _engine: Engine;

    /**
     * @internal
     */
    public override _scene: Scene;

    /**
     * @internal
     */
    public _outputPostProcess: Nullable<PostProcess>;

    /**
     * @internal
     */
    public _internalTextureDirty = false;

    /**
     * Is this render target enabled for prepass rendering
     */
    public enabled: boolean = false;

    /**
     * Render target associated with this prePassRenderTarget
     * If this is `null`, it means this prePassRenderTarget is associated with the scene
     */
    public renderTargetTexture: Nullable<RenderTargetTexture> = null;

    /**
     * The output of the camera that last rendered the scene through this target (null: the canvas). The target has its size.
     * Set by the prepass renderer on the targets of the scene, which have no `renderTargetTexture`.
     * @internal
     */
    public _output: Nullable<RenderTargetTexture> = null;

    /**
     * The outputs (null: the canvas) of the cameras that rendered the scene through this target since it was last given to an output of
     * another size. When they are all resized away from its size, it follows them (instead of a new target being created for them).
     * @internal
     */
    public readonly _outputs: Nullable<RenderTargetTexture>[] = [];

    /**
     * The render of the scene (counted by the prepass renderer) in which a camera last rendered through this target (-1: none did yet)
     * @internal
     */
    public _sceneRenderId = -1;

    /**
     * The render of the scene (counted by the prepass renderer) for which the `renderTargetTexture` of this target was last found in the
     * render targets of the scene or of a rendered camera (-1: never)
     * @internal
     */
    public _scheduledRenderId = -1;

    /**
     * The camera whose render targets list the `renderTargetTexture` of this target, for the render of the scene `_scheduledRenderId`
     * (null: the render targets of the scene): the camera the texture renders with when it has none of its own
     * @internal
     */
    public _camera: Nullable<Camera> = null;

    /**
     * The frame in which the `renderTargetTexture` of this target last rendered its prepass (-1: never)
     * @internal
     */
    public _renderedFrameId = -1;

    /**
     * True once the `renderTargetTexture` of this target rendered its prepass without being in these lists (from an observer, a
     * material): it then takes part in the frames until it is disposed, however sparse its renders are.
     * @internal
     */
    public _renderedByHand = false;

    public constructor(name: string, renderTargetTexture: Nullable<RenderTargetTexture>, size: any, count: number, scene?: Scene, options?: IMultiRenderTargetOptions) {
        super(name, size, count, scene, options);

        this.renderTargetTexture = renderTargetTexture;
    }

    /**
     * Creates a composition effect for this RT
     * @internal
     */
    public _createCompositionEffect() {
        this.imageProcessingPostProcess = new ImageProcessingPostProcess("prePassComposition", 1, null, undefined, this._engine);
        this.imageProcessingPostProcess._updateParameters();
    }

    /**
     * Checks that the size of this RT is still adapted to the desired render size.
     * @internal
     */
    public _checkSize() {
        // An independent render target sizes its prepass, unless its prepass must keep the size of the canvas (renderers sharing textures of
        // the prepass, post-processes keeping state sized from their input). A target of the scene has the size of the output it renders
        // for: the prepass renderer selects it by that size, so this only resizes it when that output itself (or the canvas) was resized.
        const rtt = this.renderTargetTexture && !this._scene?.prePassRenderer?._keepsCanvasSizeFor(this) ? this.renderTargetTexture : null;
        const output = (rtt ?? this._output)?.renderTarget;
        const requiredWidth = output?.width ?? this._engine.getRenderWidth(true);
        const requiredHeight = output?.height ?? this._engine.getRenderHeight(true);

        const width = this.getRenderWidth();
        const height = this.getRenderHeight();

        if (width !== requiredWidth || height !== requiredHeight) {
            this.resize({ width: requiredWidth, height: requiredHeight });

            this._internalTextureDirty = true;
        }
    }

    /**
     * Changes the number of render targets in this MRT
     * Be careful as it will recreate all the data in the new texture.
     * @param count new texture count
     * @param options Specifies texture types and sampling modes for new textures
     * @param textureNames Specifies the names of the textures (optional)
     */
    public override updateCount(count: number, options?: IMultiRenderTargetOptions, textureNames?: string[]) {
        super.updateCount(count, options, textureNames);
        this._internalTextureDirty = true;
    }

    /**
     * Resets the post processes chains applied to this RT.
     * @internal
     */
    public _resetPostProcessChain() {
        this._beforeCompositionPostProcesses.length = 0;
    }

    /**
     * Diposes this render target
     */
    public override dispose() {
        const scene = this._scene;

        super.dispose();

        if (scene && scene.prePassRenderer) {
            const index = scene.prePassRenderer.renderTargets.indexOf(this);

            if (index !== -1) {
                scene.prePassRenderer.renderTargets.splice(index, 1);
            }

            scene.prePassRenderer._onRenderTargetDisposed(this);
        }

        this._output = null;
        this._camera = null;
        // (undefined when the base constructor disposes an unsupported target)
        if (this._outputs) {
            this._outputs.length = 0;
        }

        if (this.imageProcessingPostProcess) {
            this.imageProcessingPostProcess.dispose();
        }

        if (this.renderTargetTexture) {
            this.renderTargetTexture._prePassRenderTarget = null;
        }

        if (this._outputPostProcess) {
            this._outputPostProcess.autoClear = true;
            this._outputPostProcess.restoreDefaultInputTexture();
        }
    }
}
