import { Constants } from "../Engines/constants";
import { type WebGPUEngine } from "../Engines/webgpuEngine";
import { type WebGPURenderTargetWrapper } from "../Engines/WebGPU/webgpuRenderTargetWrapper";
import { type InternalTexture } from "../Materials/Textures/internalTexture";
import { type RenderTargetTexture } from "../Materials/Textures/renderTargetTexture.pure";
import { Color4 } from "../Maths/math.color.pure";
import { type Scene } from "../scene";
import { type Nullable } from "../types";
import { WebXRLayerRenderTargetTexture } from "./webXRLayerRenderTargetTexture";
import { type WebXRLayerType, type WebXRLayerWrapper, type WebXRSupportedLayerType } from "./webXRLayerWrapper";
import { WebXRLayerRenderTargetTextureProvider } from "./webXRRenderTargetTextureProvider";
import { type WebXRSessionManager } from "./webXRSessionManager";

/**
 * Maps a WebGPU depth/stencil {@link GPUTextureFormat} to the matching Babylon `TEXTUREFORMAT_*` constant.
 *
 * The engine reads `InternalTexture.format` (a Babylon constant) when it builds the render pass depth
 * attachment for a render target, so a depth texture wrapped from an external `GPUTexture` must carry the
 * correct Babylon format or the depth attachment pipeline format will not match the sub-image's texture.
 * @param format the WebGPU depth/stencil format requested when the layer was created
 * @returns the matching Babylon texture format constant
 */
function GetBabylonDepthFormat(format: GPUTextureFormat): number {
    switch (format) {
        case "depth16unorm":
            return Constants.TEXTUREFORMAT_DEPTH16;
        case "depth24plus":
            return Constants.TEXTUREFORMAT_DEPTH24;
        case "depth24plus-stencil8":
            return Constants.TEXTUREFORMAT_DEPTH24_STENCIL8;
        case "depth32float":
            return Constants.TEXTUREFORMAT_DEPTH32_FLOAT;
        case "depth32float-stencil8":
            return Constants.TEXTUREFORMAT_DEPTH32FLOAT_STENCIL8;
        case "stencil8":
            return Constants.TEXTUREFORMAT_STENCIL8;
        default:
            // Fall back to a combined depth/stencil format, which is the projection layer default.
            return Constants.TEXTUREFORMAT_DEPTH24_STENCIL8;
    }
}

interface IClearedColorAttachment {
    resource: unknown;
    layerIndex: number;
}

interface IClearedDepthAttachment {
    resource: unknown;
    layerIndex: number;
    scene: Nullable<Scene>;
    renderTargetTexture: Nullable<RenderTargetTexture>;
}

/**
 * Provides render target textures for WebGPU-backed XR layers. Owns all WebGPU-specific texture wrapping
 * (via {@link WebGPUEngine.wrapWebGPUTexture} / {@link WebGPUEngine.updateWrappedWebGPUTexture}) so the base
 * provider can stay graphics-API-agnostic. Mirrors {@link WebXRWebGLRenderTargetTextureProvider} for the
 * WebGPU (XRGPUBinding) backend.
 * @internal
 */
export abstract class WebXRWebGPURenderTargetTextureProvider<
    LayerTypeT extends WebXRSupportedLayerType = WebXRLayerType,
> extends WebXRLayerRenderTargetTextureProvider<LayerTypeT> {
    private readonly _transparentClearColor = new Color4(0, 0, 0, 0);
    private _lastClearedFrameId = -1;
    private readonly _clearedColorAttachments: IClearedColorAttachment[] = [];
    private _clearedColorAttachmentCount = 0;
    private readonly _clearedDepthAttachments: IClearedDepthAttachment[] = [];
    private _clearedDepthAttachmentCount = 0;

    constructor(
        protected readonly _xrSessionManager: WebXRSessionManager,
        layerWrapper: WebXRLayerWrapper<LayerTypeT>
    ) {
        super(_xrSessionManager.scene, layerWrapper);
    }

    private get _webgpuEngine(): WebGPUEngine {
        return this._engine as WebGPUEngine;
    }

    private _wrapColorTexture(texture: GPUTexture): InternalTexture {
        return this._webgpuEngine.wrapWebGPUTexture(texture, false);
    }

    private _wrapDepthTexture(texture: GPUTexture, depthStencilFormat: GPUTextureFormat): InternalTexture {
        const internalTexture = this._webgpuEngine.wrapWebGPUTexture(texture, false);
        // The engine derives the color attachment format automatically from the wrapped hardware texture,
        // but the depth attachment format is read from the Babylon InternalTexture.format, which
        // wrapWebGPUTexture does not set. Assign it here from the format the layer was created with.
        internalTexture.format = GetBabylonDepthFormat(depthStencilFormat);
        return internalTexture;
    }

    /**
     * Builds the render target shell as a {@link WebXRLayerRenderTargetTexture} for the single-view path so
     * each eye can bind its own array layer of a layered projection-layer texture. Multiview is not yet
     * supported on this WebGPU path and is delegated to the base implementation.
     * @param width the width of the render target
     * @param height the height of the render target
     * @param multiview whether the render target should be a multiview render target
     * @returns the created (but not yet registered) render target texture
     */
    protected override _createRenderTargetTextureShell(width: number, height: number, multiview: boolean): RenderTargetTexture {
        if (multiview) {
            return super._createRenderTargetTextureShell(width, height, multiview);
        }
        const renderTargetTexture = new WebXRLayerRenderTargetTexture("XR renderTargetTexture", { width, height }, this._scene);
        renderTargetTexture.renderTarget!._samples = renderTargetTexture.samples;
        // The projection-layer texture is presented directly by the XR compositor (top-left origin, never
        // re-sampled by Babylon), so opt this target out of the engine's render-target Y-flip / winding
        // compensation and render it upright, matching the WebXR/WebGPU spec's plain render pass.
        (renderTargetTexture.renderTarget as WebGPURenderTargetWrapper)._disableEngineYFlip = true;
        return renderTargetTexture;
    }

    /**
     * Wraps the sub-image's color (and optional depth/stencil) GPUTextures and builds a new render target
     * texture around them. Use this on first creation and whenever the sub-image texture size changes.
     * @param width the width of the render target
     * @param height the height of the render target
     * @param colorTexture the sub-image color GPUTexture
     * @param depthStencilTexture the sub-image depth/stencil GPUTexture, if any
     * @param depthStencilFormat the WebGPU depth/stencil format the layer was created with, if depth is provided
     * @param multiview whether the render target should be a multiview render target
     * @returns the created render target texture
     */
    protected _createRenderTargetTextureFromGPUTextures(
        width: number,
        height: number,
        colorTexture: GPUTexture,
        depthStencilTexture: Nullable<GPUTexture>,
        depthStencilFormat: GPUTextureFormat | undefined,
        multiview: boolean
    ): WebXRLayerRenderTargetTexture {
        const color = this._wrapColorTexture(colorTexture);
        const depth = depthStencilTexture && depthStencilFormat ? this._wrapDepthTexture(depthStencilTexture, depthStencilFormat) : null;
        // Single-view (the only path here) always builds a WebXRLayerRenderTargetTexture via the shell override above.
        const renderTargetTexture = this._createRenderTargetTextureInternal(width, height, color, depth, multiview) as WebXRLayerRenderTargetTexture;
        this._attachPerEyeClearObserver(renderTargetTexture);
        return renderTargetTexture;
    }

    private _resetClearedAttachments(frameId: number): void {
        for (let i = 0; i < this._clearedColorAttachmentCount; i++) {
            this._clearedColorAttachments[i].resource = null;
        }
        this._clearedColorAttachmentCount = 0;
        for (let i = 0; i < this._clearedDepthAttachmentCount; i++) {
            const entry = this._clearedDepthAttachments[i];
            entry.resource = null;
            entry.scene = null;
            entry.renderTargetTexture = null;
        }
        this._clearedDepthAttachmentCount = 0;
        this._lastClearedFrameId = frameId;
    }

    private _hasClearedColorAttachment(resource: unknown, layerIndex: number): boolean {
        for (let i = 0; i < this._clearedColorAttachmentCount; i++) {
            const entry = this._clearedColorAttachments[i];
            if (entry.resource === resource && entry.layerIndex === layerIndex) {
                return true;
            }
        }
        return false;
    }

    private _recordClearedColorAttachment(resource: unknown, layerIndex: number): void {
        const index = this._clearedColorAttachmentCount++;
        if (index < this._clearedColorAttachments.length) {
            const entry = this._clearedColorAttachments[index];
            entry.resource = resource;
            entry.layerIndex = layerIndex;
        } else {
            this._clearedColorAttachments.push({ resource, layerIndex });
        }
    }

    private _findClearedDepthAttachment(resource: unknown, layerIndex: number, scene: Nullable<Scene>): Nullable<IClearedDepthAttachment> {
        for (let i = 0; i < this._clearedDepthAttachmentCount; i++) {
            const entry = this._clearedDepthAttachments[i];
            if (entry.resource === resource && entry.layerIndex === layerIndex && entry.scene === scene) {
                return entry;
            }
        }
        return null;
    }

    private _recordClearedDepthAttachment(resource: unknown, layerIndex: number, scene: Nullable<Scene>, renderTargetTexture: RenderTargetTexture): void {
        const index = this._clearedDepthAttachmentCount++;
        if (index < this._clearedDepthAttachments.length) {
            const entry = this._clearedDepthAttachments[index];
            entry.resource = resource;
            entry.layerIndex = layerIndex;
            entry.scene = scene;
            entry.renderTargetTexture = renderTargetTexture;
        } else {
            this._clearedDepthAttachments.push({ resource, layerIndex, scene, renderTargetTexture });
        }
    }

    /**
     * Ensures this render target is cleared every frame, including for the right eye when each eye renders into
     * its own texture or array slice, while avoiding redundant clears when eyes share a side-by-side attachment.
     *
     * `Scene._clearFrameBuffer` skips clearing the right rig camera's framebuffer (`!camera.isRightCamera`).
     * That is a valid optimization for WebGL2 stereo, where both eyes render into a single side-by-side
     * texture and the left eye's full clear already covers the whole texture. WebGPU projection layers may give
     * each eye its own texture or distinct array layer (rendered in a separate render pass), where skipping the
     * right eye's clear leaves its depth buffer uninitialized and rejects every fragment (a black right eye).
     * Conversely, runtimes that supply a shared side-by-side `colorTexture` (and/or `depthStencilTexture`) at
     * the same `layerIndex` must NOT be cleared a second time for the right eye, or the second clear wipes the
     * left eye's rendered pixels.
     *
     * To handle both layouts, color clears are deduplicated across the provider per `(colorResource, layerIndex)`
     * for each `AbstractEngine.frameId`, and depth/stencil clears are deduplicated across distinct render targets
     * per `(depthResource, layerIndex, renderingScene)` for each `AbstractEngine.frameId`. Tracking per engine
     * frame (rather than `RenderTargetTexture._cleared`) also protects against `UtilityLayerRenderer` re-clearing
     * color when a second scene renders through the same XR rig cameras in the same frame, while still letting
     * that second scene clear depth/stencil according to its own `autoClearDepthAndStencil` policy.
     *
     * In immersive AR, color is cleared to transparent when `WebXRExperienceHelper` disables
     * `Scene.autoClear`. WebGL XR framebuffers are cleared to transparent by the user agent, but WebGPU render
     * passes require the application to request that clear explicitly. Skipping it leaves pixels from prior
     * frames in passthrough regions, producing trails behind moving objects.
     * @param renderTargetTexture the per-eye render target to clear each frame
     */
    private _attachPerEyeClearObserver(renderTargetTexture: WebXRLayerRenderTargetTexture): void {
        renderTargetTexture.onClearObservable.add((engine, state) => {
            // Honor skipInitialClear so this observer preserves the default clear semantics it replaces.
            if (renderTargetTexture.skipInitialClear) {
                return;
            }
            if (engine.frameId !== this._lastClearedFrameId) {
                this._resetClearedAttachments(engine.frameId);
            }
            const scene = renderTargetTexture.getScene();
            const isImmersiveAR = this._xrSessionManager.sessionMode === "immersive-ar";
            const renderingScene: Nullable<Scene> = state.target ?? scene;
            const layerIndex = renderTargetTexture.layerIndex ?? 0;
            const colorTexture = renderTargetTexture._texture;
            const colorResource: unknown = colorTexture?._hardwareTexture?.underlyingResource ?? colorTexture ?? renderTargetTexture;
            const depthTexture = renderTargetTexture.renderTarget?._depthStencilTexture;
            const depthResource: unknown = depthTexture?._hardwareTexture?.underlyingResource ?? depthTexture ?? renderTargetTexture;

            // Honor scene.autoClear for color (except immersive AR, where WebXRExperienceHelper disables
            // autoClear for WebGL's UA clear while WebGPU must explicitly clear to transparent), while
            // still clearing depth/stencil when autoClearDepthAndStencil is enabled — WebGPU depth
            // textures are zero-initialized rather than 1.0, so skipping depth clear drops all draws.
            const wantsColorClear = !scene || scene.autoClear || scene.forceWireframe || scene.forcePointsCloud || isImmersiveAR;
            const clearColor = wantsColorClear && !this._hasClearedColorAttachment(colorResource, layerIndex);
            const wantsDepthStencilClear = renderingScene?.autoClearDepthAndStencil ?? true;
            const existingDepthClear = wantsDepthStencilClear ? this._findClearedDepthAttachment(depthResource, layerIndex, renderingScene) : null;
            const clearDepthStencil = wantsDepthStencilClear && (!existingDepthClear || existingDepthClear.renderTargetTexture === renderTargetTexture);
            if (!clearColor && !clearDepthStencil) {
                return;
            }
            const color = isImmersiveAR && scene && !scene.autoClear ? this._transparentClearColor : (renderTargetTexture.clearColor ?? scene?.clearColor ?? null);
            engine.clear(color, clearColor, clearDepthStencil, clearDepthStencil);
            if (clearColor) {
                this._recordClearedColorAttachment(colorResource, layerIndex);
            }
            if (clearDepthStencil && !existingDepthClear) {
                this._recordClearedDepthAttachment(depthResource, layerIndex, renderingScene, renderTargetTexture);
            }
            // Kept in sync so anything else reading the flag still sees this target as cleared this frame.
            renderTargetTexture._cleared = true;
        });
    }

    /**
     * Repoints the wrapped color/depth textures of an existing render target at the current frame's
     * GPUTextures, preserving the RenderTargetTexture / InternalTexture identity held by the XR camera's
     * `outputRenderTarget`. The sub-image textures are only valid for the current frame and may rotate from
     * a compositor pool, so this must run every frame. The new GPUTextures must have the same dimensions as
     * the wrapped ones (guaranteed by the caller's size-change branch, which rebuilds instead).
     * @param renderTargetTexture the render target whose wrapped textures should be repointed
     * @param colorTexture the current frame's color GPUTexture
     * @param depthStencilTexture the current frame's depth/stencil GPUTexture, if any
     */
    protected _updateRenderTargetTextureFromGPUTextures(renderTargetTexture: RenderTargetTexture, colorTexture: GPUTexture, depthStencilTexture: Nullable<GPUTexture>): void {
        const color = renderTargetTexture._texture;
        if (color && color._hardwareTexture?.underlyingResource !== colorTexture) {
            this._webgpuEngine.updateWrappedWebGPUTexture(color, colorTexture);
        }
        const depth = renderTargetTexture.renderTarget?._depthStencilTexture;
        if (depth && depthStencilTexture && depth._hardwareTexture?.underlyingResource !== depthStencilTexture) {
            this._webgpuEngine.updateWrappedWebGPUTexture(depth, depthStencilTexture);
        }
    }

    /**
     * Disposes all render targets owned by this provider and releases any per-frame clear tracking references.
     */
    public override dispose(): void {
        this._resetClearedAttachments(-1);
        this._clearedColorAttachments.length = 0;
        this._clearedDepthAttachments.length = 0;
        super.dispose();
    }
}
