import { type FrameGraph, type Scene, type IThinSelectionOutlineLayerOptions, type FrameGraphTextureHandle, type Effect, type FrameGraphRenderContext } from "core/index";
import { ThinSelectionOutlineLayer } from "core/Layers/thinSelectionOutlineLayer";
import { Logger } from "core/Misc/logger";
import { FrameGraphBaseLayerTask, FrameGraphBaseLayerBlurType } from "./baseLayerTask";
import { Constants } from "core/Engines/constants";

/**
 * Task which applies a selection outline effect to a texture.
 */
export class FrameGraphSelectionOutlineLayerTask extends FrameGraphBaseLayerTask {
    /**
     * The selection outline layer object. Use this object to update the selection outline layer properties (e.g. intensity, blur kernel size).
     */
    public override readonly layer: ThinSelectionOutlineLayer;

    /**
     * The depth texture to use when rendering the selection outline layer.
     * It must store the scene depth in camera view space Z, normalized or not.
     * If not normalized, the storeCameraSpaceZ option must be passed to the constructor.
     * Required only when layer.useDepthOcclusion is true and layer.occlusionStrength is greater than zero.
     */
    public depthTexture: FrameGraphTextureHandle | undefined;

    /**
     * Constructs a new selection outline layer task.
     * @param name Name of the task.
     * @param frameGraph The frame graph this task is associated with.
     * @param scene The scene to render the selection outline layer in.
     * @param options Options for the selection outline layer.
     */
    constructor(name: string, frameGraph: FrameGraph, scene: Scene, options?: IThinSelectionOutlineLayerOptions) {
        super(name, frameGraph, scene, new ThinSelectionOutlineLayer(name, scene, options, true), 0, FrameGraphBaseLayerBlurType.None, false, false, false);

        this._objectRendererForLayerTask.objectList = {
            meshes: this.layer._selection || [],
            particleSystems: [],
            spriteManagers: [],
        };

        // The mask texture is chosen when the graph is recorded: record again, before the graph next executes, when the
        // layer needs another one
        this.layer._onMaskRequirementsChangedObservable.add(() => {
            if (this._recorded) {
                this._frameGraph._requestRebuild();
            }
        });
    }

    private _recorded = false;

    protected override _getLayerTextureFormat(): number {
        // The texture the task creates for the mask must suit the layer's outline method too
        return this.layer._getCompatibleMaskTextureFormat(super._getLayerTextureFormat());
    }

    public override getClassName(): string {
        return "FrameGraphSelectionOutlineLayerTask";
    }

    public override record() {
        const useDepthOcclusion = this.layer.useDepthOcclusion && this.layer.occlusionStrength > 0;

        if (useDepthOcclusion && this.depthTexture === undefined) {
            throw new Error(`FrameGraphSelectionOutlineLayerTask "${this.name}": depthTexture is required`);
        }

        // A layer texture given by the caller must suit the layer's mask; the base task creates one that does otherwise
        const layerTexture = this.layerTexture;
        if (layerTexture !== undefined) {
            const options = this._frameGraph.textureManager.getTextureCreationOptions(layerTexture).options;
            if (!this.layer._isMaskTextureCompatible(options.samples ?? 1, options.formats?.[0] ?? Constants.TEXTUREFORMAT_RGBA)) {
                Logger.Warn(
                    `FrameGraphSelectionOutlineLayerTask "${this.name}": layerTexture is multisampled or has too few channels for this layer's mask (a multisample resolve averages the selection ids); rendering the mask to a texture of its own instead.`
                );
                this.layerTexture = undefined;
            }
        }

        try {
            super.record(false, (context: FrameGraphRenderContext, effect: Effect) => {
                context.bindTextureHandle(effect, "maskSampler", this._objectRendererForLayerTask.outputTexture);
                if (useDepthOcclusion) {
                    context.bindTextureHandle(effect, "depthSampler", this.depthTexture!);
                }
            });
        } finally {
            this.layerTexture = layerTexture;
        }
        this._recorded = true;

        this.layer.textureWidth = this._layerTextureDimensions.width;
        this.layer.textureHeight = this._layerTextureDimensions.height;
    }
}
