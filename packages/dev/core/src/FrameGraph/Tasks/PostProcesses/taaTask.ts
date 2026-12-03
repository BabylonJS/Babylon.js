import {
    type FrameGraph,
    type FrameGraphRenderPass,
    type FrameGraphObjectRendererTask,
    type FrameGraphTextureCreationOptions,
    type Observer,
    type ObjectRenderer,
    type FrameGraphTextureHandle,
    type Scene,
    type Camera,
    type Nullable,
    type FrameGraphRenderContext,
    type IViewportLike,
    type InternalTexture,
} from "core/index";
import { ThinTAAPostProcess } from "core/PostProcesses/thinTAAPostProcess";
import { GetCameraEyes, GetViewportRectToRef } from "core/Cameras/cameraEyes.functions";
import { FrameGraphPostProcessTask } from "./postProcessTask";
import { Constants } from "core/Engines/constants";

/**
 * Task which applies a Temporal Anti-Aliasing post process.
 */
export class FrameGraphTAATask extends FrameGraphPostProcessTask {
    public override readonly postProcess: ThinTAAPostProcess;

    /**
     * The object renderer task used to render the scene objects.
     */
    public objectRendererTask: FrameGraphObjectRendererTask;

    /**
     * The handle to the velocity texture. Only needed if postProcess.reprojectHistory is enabled.
     * Note that you must use the linear velocity texture!
     */
    public velocityTexture?: FrameGraphTextureHandle;

    protected _onBeforeRenderSceneObserver: Observer<Scene>;
    protected _initRenderingObserver: Observer<ObjectRenderer>;

    /**
     * Constructs a new Temporal Anti-Aliasing task.
     * @param name The name of the task.
     * @param frameGraph The frame graph this task is associated with.
     * @param thinPostProcess The thin post process to use for the Temporal Anti-Aliasing effect. If not provided, a new one will be created.
     */
    constructor(name: string, frameGraph: FrameGraph, thinPostProcess?: ThinTAAPostProcess) {
        super(name, frameGraph, thinPostProcess || new ThinTAAPostProcess(name, frameGraph.scene));
        // the resolved image replaces the source: outside the eyes of a stereo or XR camera, the output keeps the source
        this._sourceIsImageOfOutput = true;
    }

    public override getClassName(): string {
        return "FrameGraphTAATask";
    }

    public override record(): FrameGraphRenderPass {
        if (this.sourceTexture === undefined || this.objectRendererTask === undefined) {
            throw new Error(`FrameGraphPostProcessTask "${this.name}": sourceTexture and objectRendererTask are required`);
        }

        this._frameGraph.scene.onBeforeRenderObservable.remove(this._onBeforeRenderSceneObserver);
        this._onBeforeRenderSceneObserver = this._frameGraph.scene.onBeforeRenderObservable.add(() => {
            if (this.postProcess.reprojectHistory && !this.disabled) {
                // the jitter is written for the camera the object renderer draws in this frame
                this.postProcess.camera = this.objectRendererTask.objectRenderer.activeCamera;
                this._updateJitterSize(this.postProcess.camera);
                this.postProcess._updateJitter();
            }
        });

        const objectRenderer = this.objectRendererTask.objectRenderer;

        objectRenderer.onInitRenderingObservable.remove(this._initRenderingObserver);
        this._initRenderingObserver = objectRenderer.onInitRenderingObservable.add(() => {
            if (this.disabled) {
                // the camera is no longer jittered: a frozen projection (an eye of an XR camera) would keep the jitter
                const renderedCamera = objectRenderer.activeCamera;
                if (renderedCamera) {
                    this.postProcess._restoreProjection(renderedCamera);
                }
            } else if (!this.postProcess.reprojectHistory) {
                // the camera being rendered: each eye of a stereo or XR camera jitters its own (off-axis) projection, with the same sample
                const renderedCamera = objectRenderer.activeCamera;
                const head = this.objectRendererTask.camera;
                // the object renderer task detaches the eyes from their camera while they render: the TAA takes the sample of the eyes of a rig from it
                const isDetachedEye = !!renderedCamera && !!head && renderedCamera !== head && !renderedCamera.rigParent && head._rigCameras.indexOf(renderedCamera) !== -1;
                if (isDetachedEye) {
                    renderedCamera.rigParent = head;
                }
                this.postProcess.camera = renderedCamera;
                this._updateJitterSize(renderedCamera);
                this.postProcess._updateJitter();
                if (isDetachedEye) {
                    renderedCamera.rigParent = undefined;
                }

                // We pass false to this.camera.getProjectionMatrix() when TAA is enabled to avoid overwriting the projection matrix calculated by the call to this.postProcess.updateJitter()
                const camera = objectRenderer.activeCamera!;
                this._frameGraph.scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix(this.postProcess.disabled));
            }
        });

        const textureManager = this._frameGraph.textureManager;
        const sourceSize = textureManager.getTextureAbsoluteDimensions(this.sourceTexture);

        this._sourceWidth = this._outputWidth = sourceSize.width;
        this._sourceHeight = this._outputHeight = sourceSize.height;

        const renderTextureSize = textureManager.getTextureAbsoluteDimensions(this.objectRendererTask.outputTexture);

        this._renderTextureWidth = renderTextureSize.width;
        this._renderTextureHeight = renderTextureSize.height;
        this.postProcess.textureWidth = renderTextureSize.width;
        this.postProcess.textureHeight = renderTextureSize.height;

        const pingPongTextureCreationOptions: FrameGraphTextureCreationOptions = {
            size: sourceSize,
            options: {
                createMipMaps: false,
                types: [Constants.TEXTURETYPE_HALF_FLOAT],
                formats: [Constants.TEXTUREFORMAT_RGBA],
                samples: 1,
                useSRGBBuffers: [false],
                creationFlags: [0],
                labels: [""],
            },
            sizeIsPercentage: false,
            isHistoryTexture: true,
        };

        const pingPongHandle = textureManager.createRenderTargetTexture(`${this.name} history`, pingPongTextureCreationOptions);
        this._historyHandle = pingPongHandle;

        textureManager.resolveDanglingHandle(this.outputTexture, pingPongHandle);

        const pass = this._frameGraph.addRenderPass(this.name);

        pass.depthReadOnly = this.depthReadOnly;
        pass.stencilReadOnly = this.stencilReadOnly;

        pass.addDependencies(this.sourceTexture);

        pass.setRenderTarget(this.outputTexture);
        pass.setRenderTargetDepth(this.depthAttachmentTexture);
        pass.setExecuteFunc(this._executeTAA);

        const passDisabled = this._frameGraph.addRenderPass(this.name + "_disabled", true);

        passDisabled.depthReadOnly = this.depthReadOnly;
        passDisabled.stencilReadOnly = this.stencilReadOnly;

        passDisabled.addDependencies(this.sourceTexture);

        passDisabled.setRenderTarget(this.outputTexture);
        passDisabled.setRenderTargetDepth(this.depthAttachmentTexture);
        passDisabled.setExecuteFunc((context) => {
            context.copyTexture(this.sourceTexture!);
            // no camera wrote this frame of the history (the source did): the next camera to resolve drops its history
            this._lastWriters.length = 0;
        });

        return pass;
    }

    private _renderTextureWidth = 0;
    private _renderTextureHeight = 0;
    private readonly _viewportRect = { x: 0, y: 0, width: 0, height: 0 };
    private _historyHandle: FrameGraphTextureHandle;
    // the textures (ping and pong) holding the history last resolved: every history is dropped when they are created again (a graph rebuild)
    private _historyTexture0: Nullable<InternalTexture> = null;
    private _historyTexture1: Nullable<InternalTexture> = null;
    // the rectangle of the history each eye resolved last, in pixels: the history of an eye is dropped when its rectangle changes (the eyes
    // of several cameras rendered in turn each keep theirs)
    private readonly _eyeHistoryRects = new WeakMap<Camera, IViewportLike>();
    // The cameras that resolved in the last frame the task ran, in order, with their rectangles of the history: a camera reads a history
    // of its own where it wrote last. When the layout changes (a viewport, the eyes, their order, a single view), a camera can show pixels
    // another camera wrote last: its history is dropped (see _dropExposedHistories). The rectangles are reused.
    private readonly _lastWriters: Camera[] = [];
    private readonly _lastWriterRects: IViewportLike[] = [];
    // the rectangles of the cameras resolving in this frame
    private readonly _writerRects: IViewportLike[] = [];
    private readonly _singleWriter: Camera[] = [];
    // the context of the pass being executed, for the bindings of the effect (no closure is created in each frame)
    private _resolveContext: Nullable<FrameGraphRenderContext> = null;

    private readonly _executeTAA = (context: FrameGraphRenderContext): void => {
        const objectRenderer = this.objectRendererTask.objectRenderer;
        objectRenderer.dontSetTransformationMatrix = !this.postProcess.reprojectHistory;
        this._resolveContext = context;

        if (this.sourceTexture !== undefined) {
            context.setTextureSamplingMode(this.sourceTexture, this.sourceSamplingMode);
        }
        if (this.velocityTexture !== undefined) {
            context.setTextureSamplingMode(this.velocityTexture, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
        }

        context.setTextureSamplingMode(this._historyHandle, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);

        // The history textures are created again when the graph is rebuilt (at the same size too): they hold no history of any camera
        const textureManager = this._frameGraph.textureManager;
        const historyRead = textureManager.getTextureFromHandle(this._historyHandle);
        const historyWrite = textureManager.getTextureFromHandle(this._historyHandle, true);
        if (
            !(historyRead === this._historyTexture0 && historyWrite === this._historyTexture1) &&
            !(historyRead === this._historyTexture1 && historyWrite === this._historyTexture0)
        ) {
            this._historyTexture0 = historyRead;
            this._historyTexture1 = historyWrite;
            // (every camera drops its color history at its next resolve, and keeps the size its jitter spans)
            this.postProcess._reset();
        }

        const eyes = GetCameraEyes(this.objectRendererTask.camera);
        if (eyes) {
            // the pixels outside the rectangles of the eyes take the source, when the eyes do not cover the texture and the resolve replaces
            // what it draws (no blending, color write, no stencil or depth test: see _copySourceOutsideEyes)
            this._copySourceOutsideEyes(context, eyes);
            // The eyes of a stereo or XR camera render side by side, each one jittered with its own projection: each eye resolves its own
            // rectangle of the shared history, with the history validity (first update, reset, a rectangle moved or resized) and the
            // movement of the eye
            this._dropExposedHistories(eyes, false);
            for (let index = 0; index < eyes.length; index++) {
                const eye = eyes[index];
                this.postProcess.camera = eye;
                const rect = this._writerRects[index];
                this._checkEyeHistoryRect(eye, rect);
                context._setScissor(rect);
                this._applyTAA(context);
            }
            context._setScissor(null);
        } else {
            const camera = objectRenderer.activeCamera;
            this.postProcess.camera = camera;
            if (camera) {
                // (the camera resolves the whole history: its eyes may have written it last)
                this._singleWriter[0] = camera;
                this._dropExposedHistories(this._singleWriter, true);
            } else {
                this._lastWriters.length = 0;
            }
            this._applyTAA(context);
        }
        this.postProcess.camera = objectRenderer.activeCamera;
        this._resolveContext = null;
    };

    // Computes the rectangles of the history the cameras resolve in this frame (_writerRects), and drops the history of a camera that would
    // show pixels another camera wrote last: another eye that moved away from pixels they shared, or left the rig, or now resolves before
    // it; the camera itself when its eyes resolved since, or another camera; a camera returning after a frame it did not resolve (that frame
    // filled the pixels outside its eyes from the source). The pixels a camera wrote last itself, or that the other
    // camera draws over again after it, do not drop its history. Nothing is compared further while the layout does not change.
    private _dropExposedHistories(writers: Camera[], whole: boolean): void {
        const count = writers.length;
        const rects = this._writerRects;
        const lastWriters = this._lastWriters;
        const lastRects = this._lastWriterRects;
        let same = count === lastWriters.length;
        for (let index = 0; index < count; index++) {
            const rect = (rects[index] ??= { x: 0, y: 0, width: 0, height: 0 });
            if (whole) {
                rect.x = rect.y = 0;
                rect.width = this._outputWidth;
                rect.height = this._outputHeight;
            } else {
                GetViewportRectToRef(writers[index].viewport, this._outputWidth, this._outputHeight, rect);
            }
            if (same) {
                const last = lastRects[index];
                same = lastWriters[index] === writers[index] && last.x === rect.x && last.y === rect.y && last.width === rect.width && last.height === rect.height;
            }
        }
        if (same) {
            return;
        }

        for (let index = 0; index < count; index++) {
            if (this._showsPixelsOfAnotherWriter(writers, index)) {
                this.postProcess._restartAccumulation(writers[index]);
            }
        }
        for (let index = 0; index < count; index++) {
            lastWriters[index] = writers[index];
            const rect = rects[index];
            const last = (lastRects[index] ??= { x: 0, y: 0, width: 0, height: 0 });
            last.x = rect.x;
            last.y = rect.y;
            last.width = rect.width;
            last.height = rect.height;
        }
        lastWriters.length = count;
    }

    // whether a camera resolving in this frame shows pixels another camera wrote in the last frame the task ran
    private _showsPixelsOfAnotherWriter(writers: Camera[], index: number): boolean {
        const camera = writers[index];
        const rect = this._writerRects[index];
        const lastWriters = this._lastWriters;
        const lastIndex = lastWriters.indexOf(camera);
        if (lastIndex === -1) {
            // A camera that did not resolve in the last frame did not write that frame of the history, even where no camera of that frame
            // resolved: the pixels outside its eyes took the source (see _copySourceOutsideEyes). (A camera resolving for the first time
            // has no history to drop.)
            return true;
        }
        for (let other = 0; other < lastWriters.length; other++) {
            // (a camera that resolved before this one did not write last the pixels they shared)
            if (other <= lastIndex) {
                continue;
            }
            const otherRect = this._lastWriterRects[other];
            const left = Math.max(rect.x, otherRect.x);
            const bottom = Math.max(rect.y, otherRect.y);
            const right = Math.min(rect.x + rect.width, otherRect.x + otherRect.width);
            const top = Math.min(rect.y + rect.height, otherRect.y + otherRect.height);
            if (right <= left || top <= bottom) {
                continue;
            }
            // the other camera wrote these pixels of this camera last: they show unless it draws over all of them again, after this camera
            const otherIndex = writers.indexOf(lastWriters[other]);
            if (otherIndex > index) {
                const drawn = this._writerRects[otherIndex];
                if (drawn.x <= left && drawn.y <= bottom && drawn.x + drawn.width >= right && drawn.y + drawn.height >= top) {
                    continue;
                }
            }
            return true;
        }
        return false;
    }

    // drops the history of an eye whose rectangle of the history changed (its viewport, or the size of the textures)
    private _checkEyeHistoryRect(eye: Camera, rect: IViewportLike): void {
        const last = this._eyeHistoryRects.get(eye);
        if (!last) {
            // (an eye resolving for the first time has no history yet)
            this._eyeHistoryRects.set(eye, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
            return;
        }
        if (last.x !== rect.x || last.y !== rect.y || last.width !== rect.width || last.height !== rect.height) {
            this.postProcess._restartAccumulation(eye);
            last.x = rect.x;
            last.y = rect.y;
            last.width = rect.width;
            last.height = rect.height;
        }
    }

    private _applyTAA(context: FrameGraphRenderContext): void {
        context.applyFullScreenEffect(this._postProcessDrawWrapper, this._bindTAA, this.stencilState, this.disableColorWrite, this.drawBackFace, this.depthTest);
    }

    private readonly _bindTAA = (): void => {
        const context = this._resolveContext!;
        const effect = this._postProcessDrawWrapper.effect!;
        context.bindTextureHandle(effect, "textureSampler", this.sourceTexture!);
        context.bindTextureHandle(effect, "historySampler", this._historyHandle);
        if (this.postProcess.reprojectHistory && this.velocityTexture !== undefined) {
            context.bindTextureHandle(effect, "velocitySampler", this.velocityTexture);
        }
        this.postProcess.bind();
    };

    /**
     * Sizes the jitter to the pixels of the viewport the camera renders in: the eyes of a stereo or XR camera render side by side in the texture
     * @param camera defines the camera being rendered (an eye, or the camera of the eyes)
     */
    private _updateJitterSize(camera: Nullable<Camera>): void {
        const eyes = GetCameraEyes(camera);
        const viewportCamera = eyes ? eyes[0] : camera;
        if (!viewportCamera) {
            return;
        }
        const rect = GetViewportRectToRef(viewportCamera.viewport, this._renderTextureWidth, this._renderTextureHeight, this._viewportRect);
        if (eyes) {
            // (the jitter of the vertices is shared by the eyes: it spans the pixels of the first eye that has some)
            for (let index = 1; index < eyes.length && !(rect.width > 0 && rect.height > 0); index++) {
                GetViewportRectToRef(eyes[index].viewport, this._renderTextureWidth, this._renderTextureHeight, rect);
            }
        }
        // (without resetting the histories: the cameras of the task can render at different sizes)
        this.postProcess._setCameraTextureSize(rect.width, rect.height);
    }

    public override dispose() {
        // the cameras are no longer jittered: a frozen projection (an eye of an XR camera) would keep the jitter
        const camera = this.objectRendererTask?.camera;
        if (camera) {
            this.postProcess._restoreProjection(camera);
            for (const eye of camera._rigCameras) {
                this.postProcess._restoreProjection(eye);
            }
        }
        this.objectRendererTask?.objectRenderer.onInitRenderingObservable.remove(this._initRenderingObserver);
        this._frameGraph.scene.onBeforeRenderObservable.remove(this._onBeforeRenderSceneObserver);
        this._lastWriters.length = 0;
        this._singleWriter.length = 0;
        super.dispose();
    }
}
