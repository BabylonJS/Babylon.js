/** This file must only contain pure code and pure imports */

import { serialize, serializeAsColor3 } from "../Misc/decorators";
import { Scene } from "../scene.pure";
import { type SubMesh } from "../Meshes/subMesh.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh.pure";
import { type Mesh } from "../Meshes/mesh.pure";
import { type Effect } from "../Materials/effect.pure";
import { type Material } from "../Materials/material.pure";
import { EffectLayer } from "./effectLayer";
import { Constants } from "../Engines/constants";
import { SerializationHelper } from "../Misc/decorators.serialization";
import { ThinSelectionOutlineLayer, type IThinSelectionOutlineLayerOptions } from "./thinSelectionOutlineLayer";
import { DepthRenderer } from "../Rendering/depthRenderer.pure";
import { RegisterDepthRendererSceneComponent } from "../Rendering/depthRendererSceneComponent.pure";

import { Color3 } from "../Maths/math.color.pure";
import { type Nullable } from "../types";
import { type Observer } from "../Misc/observable";
import { RegisterClass } from "../Misc/typeStore";
import { Logger } from "../Misc/logger";

/**
 * Selection outline layer options. This helps customizing the behaviour
 * of the selection outline layer.
 */
export interface ISelectionOutlineLayerOptions extends IThinSelectionOutlineLayerOptions {
    /**
     * Enable MSAA by choosing the number of samples. Default: 1
     * Not used with Constants.OUTLINELAYER_SAMPLING_ANTIALIASED: that method renders the selection mask with one sample,
     * because resolving a multisampled mask averages the selection ids along silhouettes, and it antialiases the outline itself.
     * Not used either, whatever the method, once a selection is added with a color index other than 0 (see outlineColors):
     * the mask then stores color indices, which a resolve would average into other colors along silhouettes.
     */
    mainTextureSamples?: number;
}

/**
 * The selection outline layer Helps adding a outline effect around a mesh.
 *
 * Once instantiated in a scene, simply use the addMesh or removeMesh method to add or remove
 * outlined meshes to your scene.
 */
export class SelectionOutlineLayer extends EffectLayer {
    /**
     * Effect Name of the selection outline layer.
     */
    public static get EffectName() {
        return ThinSelectionOutlineLayer.EffectName;
    }

    /**
     * The outline color (default (1, 0.5, 0))
     */
    @serializeAsColor3()
    public get outlineColor(): Color3 {
        return this._thinEffectLayer.outlineColor;
    }

    public set outlineColor(value: Color3) {
        this._thinEffectLayer.outlineColor = value;
    }

    /**
     * The outline colors, indexed by the color index given to addSelection. Index 0 is outlineColor, and indices without
     * a color use outlineColor. At most ThinSelectionOutlineLayer.MaxOutlineColors (8) colors are used.
     * Once a selection is added with a color index other than 0, the selection mask is rendered with one sample, whatever
     * mainTextureSamples asks for: a multisample resolve would average the color indices along silhouettes.
     */
    public get outlineColors(): Color3[] {
        return this._thinEffectLayer.outlineColors;
    }

    /**
     * The thickness of the edges (default: 2.0).
     * With OUTLINELAYER_SAMPLING_ANTIALIASED, the width of the outline drawn outside the selection, in pixels of the mask
     * texture (screen pixels when mainTextureRatio is 1). It is then clamped to [0, 31], and the cost of the outline pass
     * grows with its square.
     */
    @serialize()
    public get outlineThickness(): number {
        return this._thinEffectLayer.outlineThickness;
    }

    public set outlineThickness(value: number) {
        this._thinEffectLayer.outlineThickness = value;
    }

    /**
     * The strength of the occlusion effect (default: 0.8)
     */
    @serialize()
    public get occlusionStrength(): number {
        return this._thinEffectLayer.occlusionStrength;
    }

    public set occlusionStrength(value: number) {
        this._thinEffectLayer.occlusionStrength = value;
    }

    /**
     * The occlusion threshold (default: 0.01)
     */
    @serialize()
    public get occlusionThreshold(): number {
        return this._thinEffectLayer.occlusionThreshold;
    }

    public set occlusionThreshold(value: number) {
        this._thinEffectLayer.occlusionThreshold = value;
    }

    /**
     * Whether to use depth when drawing selection outlines.
     * Disable this to avoid depth renderer usage; selected outlines will not be clipped by scene or selected geometry.
     */
    @serialize()
    public get useDepthOcclusion(): boolean {
        return this._thinEffectLayer.useDepthOcclusion;
    }

    public set useDepthOcclusion(value: boolean) {
        this._thinEffectLayer.useDepthOcclusion = value;
        this._options.useDepthOcclusion = value;
    }

    /**
     * The outline method (see IThinSelectionOutlineLayerOptions.outlineMethod)
     */
    public get outlineMethod(): number {
        return this._thinEffectLayer.outlineMethod;
    }

    public set outlineMethod(value: number) {
        this._thinEffectLayer.outlineMethod = value;
        this._options.outlineMethod = value;
        this._warnIfMaskFormatReplaced();
        this._updateMaskTextureBeforeNextRender();
    }

    private _maskTextureUpdateObserver: Nullable<Observer<Scene>> = null;
    private _maskTextureFormat: number | undefined;

    /**
     * The mask may need another format or sample count. It may be rendering right now (outlineMethod can be set from a render
     * callback), so it is changed when the scene next starts rendering, before the mask renders.
     */
    private _updateMaskTextureBeforeNextRender(): void {
        if (this._maskTextureUpdateObserver || !this._mainTexture) {
            return;
        }
        this._maskTextureUpdateObserver = this._scene.onBeforeRenderObservable.addOnce(() => {
            this._maskTextureUpdateObserver = null;
            if (!this._mainTexture) {
                return;
            }
            if (this._getMainTextureFormat() !== this._maskTextureFormat) {
                // The mask texture is created with its format: create it again
                this._recreateTextureAndPostProcesses();
            } else if (this._mainTexture.samples !== this._getMaskSamples()) {
                this._mainTexture.samples = this._getMaskSamples();
            }
        });
    }

    /**
     * Disposes the layer and stops waiting to update its mask.
     */
    public override dispose(): void {
        this._scene.onBeforeRenderObservable.remove(this._maskTextureUpdateObserver);
        this._maskTextureUpdateObserver = null;
        super.dispose();
    }

    /**
     * Gets the format of the mask texture: the antialiased outline keeps each selection's depth in the green channel, so
     * a format without one is replaced by TEXTUREFORMAT_RG, and once a selection has a color the mask needs the blue channel
     * for the color indices too, so it is RGBA.
     * @returns the texture format the mask is created with
     */
    protected override _getMainTextureFormat(): number {
        return this._thinEffectLayer._getCompatibleMaskTextureFormat(super._getMainTextureFormat());
    }

    private _warnIfMaskFormatReplaced(): void {
        const requested = this._options.mainTextureFormat;
        if (this._thinEffectLayer._isMaskDepthChannelMissing(requested)) {
            Logger.Warn(
                `SelectionOutlineLayer "${this.name}": mainTextureFormat ${requested} has no green channel for the depth this outline method needs; using ${this._thinEffectLayer._getCompatibleMaskTextureFormat(requested)}.`
            );
        }
    }

    private _getMaskSamples(): number {
        // The antialiased outline and the outline colors need the selection ids and color indices exactly, which a
        // multisample resolve would average
        return this._thinEffectLayer._isAntialiased || this._thinEffectLayer._usesSelectionColors ? 1 : this._options.mainTextureSamples;
    }

    @serialize("options")
    private _options: Required<ISelectionOutlineLayerOptions>;

    declare protected readonly _thinEffectLayer: ThinSelectionOutlineLayer;

    /**
     * Instantiates a new selection outline Layer and references it to the scene..
     * @param name The name of the layer
     * @param scene The scene to use the layer in
     * @param options Sets of none mandatory options to use with the layer (see ISelectionOutlineLayerOptions for more information)
     */
    public constructor(name: string, scene?: Scene, options?: Partial<ISelectionOutlineLayerOptions>) {
        super(name, scene, options !== undefined ? !!options.forceGLSL : false, new ThinSelectionOutlineLayer(name, scene, options));

        // Adapt options
        this._options = {
            mainTextureRatio: 1.0,
            mainTextureFixedSize: 0,
            alphaBlendingMode: Constants.ALPHA_COMBINE,
            camera: null,
            mainTextureSamples: 1,
            renderingGroupId: -1,
            mainTextureType: Constants.TEXTURETYPE_FLOAT,
            mainTextureFormat: Constants.TEXTUREFORMAT_RG,
            forceGLSL: false,
            storeCameraSpaceZ: false,
            outlineMethod: Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL,
            useDepthOcclusion: true,
            ...options,
        };

        // Fall back to a supported mask texture type if the device doesn't support rendering to float framebuffers
        // or linear filtering of float textures (e.g. OES_texture_float_linear missing on some iOS versions)
        if (this._options.mainTextureType === Constants.TEXTURETYPE_FLOAT && !(this._engine.getCaps().textureFloatRender && this._engine.getCaps().textureFloatLinearFiltering)) {
            this._options.mainTextureType = Constants.TEXTURETYPE_HALF_FLOAT;
        }
        if (this._options.mainTextureType === Constants.TEXTURETYPE_HALF_FLOAT && !this._engine.getCaps().textureHalfFloatRender && !this._options.storeCameraSpaceZ) {
            this._options.mainTextureType = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        }

        // Initialize the layer
        this._warnIfMaskFormatReplaced();
        this._init(this._options);

        // Do not render as long as no meshes have been added
        this._shouldRender = false;
    }

    private _enableDepthRenderer(): DepthRenderer {
        RegisterDepthRendererSceneComponent(DepthRenderer);
        return this._scene.enableDepthRenderer();
    }

    /**
     * Checks if the layer is ready to render.
     * When selections are active and depth occlusion is enabled, this also
     * lazily creates the depth renderer and checks that its depth map is ready.
     * @returns true if the layer is ready
     */
    public override isLayerReady(): boolean {
        if (!super.isLayerReady()) {
            return false;
        }

        if (this.shouldRender() && this.useDepthOcclusion && this.occlusionStrength > 0) {
            const depthRenderer = this._enableDepthRenderer();
            if (!depthRenderer.getDepthMap().isReadyForRendering()) {
                return false;
            }
        }

        return true;
    }

    /**
     * Get the effect name of the layer.
     * @returns The effect name
     */
    public getEffectName(): string {
        return SelectionOutlineLayer.EffectName;
    }

    protected override _numInternalDraws(): number {
        return 1; // draw depth mask on main pass and outline on merge pass
    }

    /**
     * Create the merge effect. This is the shader use to blit the information back
     * to the main canvas at the end of the scene rendering.
     * @returns The effect created
     */
    protected _createMergeEffect(): Effect {
        return this._thinEffectLayer._createMergeEffect();
    }

    /**
     * Creates the render target textures and post processes used in the selection outline layer.
     */
    protected _createTextureAndPostProcesses(): void {
        this._textures = [];

        this._thinEffectLayer.bindTexturesForCompose = (effect: Effect): void => {
            effect.setTexture("maskSampler", this._mainTexture);
            if (this.useDepthOcclusion && this.occlusionStrength > 0) {
                const depthRenderer = this._enableDepthRenderer();
                effect.setTexture("depthSampler", depthRenderer.getDepthMap());
            }

            const mainTextureDesiredSize = this._mainTextureDesiredSize;
            this._thinEffectLayer.textureWidth = mainTextureDesiredSize.width;
            this._thinEffectLayer.textureHeight = mainTextureDesiredSize.height;
        };

        this._thinEffectLayer._createTextureAndPostProcesses();

        this._postProcesses = [];

        this._mainTexture.samples = this._getMaskSamples();
        this._mainTexture.onAfterUnbindObservable.add(() => {
            // glow layer and highlight layer both call this._scene.postProcessManager.directRender
            // when you call this._scene.postProcessManager.directRender, it has 4 side effects:
            // 1. binds the framebuffer
            // 2. setAlphaMode(ALPHA_DISABLE)
            // 3. setDepthBuffer(true)
            // 4. setDepthWrite(true)
            // glow layer and highlight layer are restore framebuffer and depends on other side effects
            // but for now 3 and 4 are not needed to resolve the state management issue, so we just restore alpha mode
            this._scene.getEngine().setAlphaMode(Constants.ALPHA_DISABLE);
        });
    }

    /**
     * Creates the main texture for the effect layer.
     */
    protected override _createMainTexture(): void {
        super._createMainTexture();
        this._maskTextureFormat = this._getMainTextureFormat();
        // set the render list for selective rendering
        this._mainTexture.renderList = this._thinEffectLayer._selection;
    }

    /**
     * @returns whether or not the layer needs stencil enabled during the mesh rendering.
     */
    public needStencil(): boolean {
        return this._thinEffectLayer.needStencil();
    }

    /**
     * Checks for the readiness of the element composing the layer.
     * @param subMesh the mesh to check for
     * @param useInstances specify whether or not to use instances to render the mesh
     * @returns true if ready otherwise, false
     */
    public isReady(subMesh: SubMesh, useInstances: boolean): boolean {
        return this._thinEffectLayer.isReady(subMesh, useInstances);
    }

    /**
     * Implementation specific of rendering the generating effect on the main canvas.
     * @param effect The effect used to render through
     * @param renderIndex
     */
    protected _internalRender(effect: Effect, renderIndex: number): void {
        this._thinEffectLayer._internalCompose(effect, renderIndex);
    }

    /**
     * @returns true if the layer contains information to display, otherwise false.
     */
    public override shouldRender(): boolean {
        return this._thinEffectLayer.shouldRender();
    }

    /**
     * Returns true if the mesh should render, otherwise false.
     * @param mesh The mesh to render
     * @returns true if it should render otherwise false
     */
    protected override _shouldRenderMesh(mesh: Mesh): boolean {
        return this._thinEffectLayer._shouldRenderMesh(mesh);
    }

    /**
     * Returns true if the mesh can be rendered, otherwise false.
     * @param mesh The mesh to render
     * @param material The material used on the mesh
     * @returns true if it can be rendered otherwise false
     */
    protected override _canRenderMesh(mesh: AbstractMesh, material: Material): boolean {
        return this._thinEffectLayer._canRenderMesh(mesh, material);
    }

    /**
     * Adds specific effects defines.
     * @param defines The defines to add specifics to.
     */
    protected override _addCustomEffectDefines(defines: string[]): void {
        this._thinEffectLayer._addCustomEffectDefines(defines);
    }

    /**
     * Sets the required values for both the emissive texture and and the main color.
     * @param mesh
     * @param subMesh
     * @param material
     */
    protected _setEmissiveTextureAndColor(mesh: Mesh, subMesh: SubMesh, material: Material): void {
        this._thinEffectLayer._setEmissiveTextureAndColor(mesh, subMesh, material);
    }

    /**
     * Determine if a given mesh will be highlighted by the current SelectionOutlineLayer
     * @param mesh mesh to test
     * @returns true if the mesh will be highlighted by the current SelectionOutlineLayer
     */
    public override hasMesh(mesh: AbstractMesh): boolean {
        return this._thinEffectLayer.hasMesh(mesh);
    }

    /**
     * Remove all the meshes currently referenced in the selection outline layer
     */
    public clearSelection(): void {
        this._thinEffectLayer.clearSelection();
        this._mainTexture.renderList = this._thinEffectLayer._selection; // update render list
    }

    /**
     * Adds mesh or group of mesh to the current selection
     *
     * If a group of meshes is provided, they will outline as a single unit
     * @param meshOrGroup Meshes to add to the selection
     * @param colorIndex Index in outlineColors of the color to outline them with (default: 0, outlineColor)
     */
    public addSelection(meshOrGroup: AbstractMesh | AbstractMesh[], colorIndex = 0): void {
        const usedSelectionColors = this._thinEffectLayer._usesSelectionColors;
        this._thinEffectLayer.addSelection(meshOrGroup, colorIndex);
        if (!usedSelectionColors && this._thinEffectLayer._usesSelectionColors) {
            // The first selection with a color: the mask needs a channel for the color index, before it next renders
            this._updateMaskTextureBeforeNextRender();
        }
    }

    /**
     * Free any resources and references associated to a mesh.
     * Internal use
     * @param mesh The mesh to free.
     * @internal
     */
    public _disposeMesh(mesh: Mesh): void {
        this._thinEffectLayer._disposeMesh(mesh);
    }

    /**
     * Gets the class name of the effect layer
     * @returns the string with the class name of the effect layer
     */
    public override getClassName(): string {
        return "SelectionOutlineLayer";
    }

    /**
     * Serializes this SelectionOutline layer
     * @returns a serialized SelectionOutline layer object
     */
    public serialize(): any {
        const serializationObject = SerializationHelper.Serialize(this);
        serializationObject.customType = "BABYLON.SelectionOutlineLayer";
        // Indices without a color are written as null, and keep falling back to outlineColor when parsed
        serializationObject.outlineColors = Array.from(this.outlineColors, (color) => (color ? color.asArray() : null));

        // Selected meshes
        serializationObject.selection = [];

        const selection = this._thinEffectLayer._selection;
        if (selection) {
            // Instances and thin instances get their selection id from a vertex buffer, so take it from the lists that follow
            // the selection rather than from the meshes
            const selectionIds = this._thinEffectLayer._selectionIds;
            const colorIndices = this._thinEffectLayer._selectionColorIndices;

            const selectionMap: {
                [selectionId: number]: {
                    meshIds: string[];
                    colorIndex: number;
                };
            } = {};

            for (let i = 0; i < selection.length; ++i) {
                const mesh = selection[i];
                const selectionId = selectionIds[i];

                if (!selectionMap[selectionId]) {
                    selectionMap[selectionId] = {
                        meshIds: [],
                        colorIndex: colorIndices[i],
                    };
                }
                selectionMap[selectionId].meshIds.push(mesh.id);
            }
            serializationObject.selection = selectionMap;
        }

        return serializationObject;
    }

    /**
     * Creates a SelectionOutline layer from parsed SelectionOutline layer data
     * @param parsedSelectionOutlineLayer defines the SelectionOutline layer data
     * @param scene defines the current scene
     * @param rootUrl defines the root URL containing the SelectionOutline layer information
     * @returns a parsed SelectionOutline layer
     */
    public static override Parse(parsedSelectionOutlineLayer: any, scene: Scene, rootUrl: string): SelectionOutlineLayer {
        const selectionOutlineLayer = SerializationHelper.Parse(
            () => new SelectionOutlineLayer(parsedSelectionOutlineLayer.name, scene, parsedSelectionOutlineLayer.options),
            parsedSelectionOutlineLayer,
            scene,
            rootUrl
        );

        if (parsedSelectionOutlineLayer.outlineColors) {
            const outlineColors = parsedSelectionOutlineLayer.outlineColors as Nullable<number[]>[];
            for (let i = 0; i < outlineColors.length; ++i) {
                const color = outlineColors[i];
                if (color) {
                    selectionOutlineLayer.outlineColors[i] = Color3.FromArray(color);
                }
            }
        }

        const selectionMap = parsedSelectionOutlineLayer.selection as { [selectionId: number]: { meshIds: string[]; colorIndex?: number } };

        // Selected meshes
        for (const outlinedMeshes of Object.values(selectionMap)) {
            const meshes: AbstractMesh[] = [];
            for (let meshIndex = 0; meshIndex < outlinedMeshes.meshIds.length; meshIndex++) {
                const meshId = outlinedMeshes.meshIds[meshIndex];
                const mesh = scene.getMeshById(meshId);
                if (mesh) {
                    meshes.push(mesh);
                }
            }

            selectionOutlineLayer.addSelection(meshes, outlinedMeshes.colorIndex ?? 0);
        }

        return selectionOutlineLayer;
    }
}

let _Registered = false;
/**
 * Register side effects for selectionOutlineLayer.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterSelectionOutlineLayer(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    Scene.prototype.getSelectionOutlineLayerByName = function (name: string): Nullable<SelectionOutlineLayer> {
        for (let index = 0; index < this.effectLayers?.length; index++) {
            if (this.effectLayers[index].name === name && this.effectLayers[index].getEffectName() === SelectionOutlineLayer.EffectName) {
                return (<any>this.effectLayers[index]) as SelectionOutlineLayer;
            }
        }

        return null;
    };

    RegisterClass("BABYLON.SelectionOutlineLayer", SelectionOutlineLayer);
}
