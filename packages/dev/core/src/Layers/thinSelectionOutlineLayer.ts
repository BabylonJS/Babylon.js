import { VertexBuffer } from "../Buffers/buffer.pure";
import { Camera } from "../Cameras/camera.pure";
import { RegisterAbstractEngineStates } from "../Engines/AbstractEngine/abstractEngine.states.pure";
import { RegisterAbstractEngineStencil } from "../Engines/AbstractEngine/abstractEngine.stencil.pure";
import { Constants } from "../Engines/constants";
import { type ThinEngine } from "../Engines/thinEngine";
import { AddClipPlaneUniforms, BindClipPlane, PrepareStringDefinesForClipPlanes } from "../Materials/clipPlaneMaterialHelper";
import { type Effect, type IEffectCreationOptions } from "../Materials/effect";
import { EffectFallbacks } from "../Materials/effectFallbacks";
import { Material } from "../Materials/material";
import { BindBonesParameters, BindMorphTargetParameters, PrepareDefinesAndAttributesForMorphTargets, PushAttributesForInstances } from "../Materials/materialHelper.functions";
import { ShaderLanguage } from "../Materials/shaderLanguage";
import { type BaseTexture } from "../Materials/Textures/baseTexture";
import { Color3, Color4 } from "../Maths/math.color.pure";
import { type AbstractMesh } from "../Meshes/abstractMesh";
import { type InstancedMesh } from "../Meshes/instancedMesh";
import { type Mesh, type _InstancesBatch } from "../Meshes/mesh";
import { type SubMesh } from "../Meshes/subMesh";
import { type Scene } from "../scene";
import { type Nullable } from "../types";
import { Observable } from "../Misc/observable";
import { Logger } from "../Misc/logger";
import { type IThinEffectLayerOptions, ThinEffectLayer } from "./thinEffectLayer";

/**
 * Selection outline layer options. This helps customizing the behaviour
 * of the selection outline layer.
 */
export interface IThinSelectionOutlineLayerOptions extends IThinEffectLayerOptions {
    /**
     * Use the GLSL code generation for the shader (even on WebGPU). Default is false
     */
    forceGLSL?: boolean;

    /**
     * Specifies whether the depth stored is the Z coordinate in camera space.
     */
    storeCameraSpaceZ?: boolean;

    /**
     * Outline method to use (default: Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL).
     * Constants.OUTLINELAYER_SAMPLING_ANTIALIASED draws an antialiased outline of the exact thickness, at a cost that grows
     * with the square of the thickness over the screen area of the selection.
     *
     * @see {@link Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL}
     * @see {@link Constants.OUTLINELAYER_SAMPLING_OCTADIRECTIONAL}
     * @see {@link Constants.OUTLINELAYER_SAMPLING_ANTIALIASED}
     */
    outlineMethod?: number;

    /**
     * Whether to use depth when drawing selection outlines. Disable this to avoid depth renderer usage and draw selected outlines without depth clipping.
     */
    useDepthOcclusion?: boolean;
}

/**
 * @internal
 */
export class ThinSelectionOutlineLayer extends ThinEffectLayer {
    /**
     * Effect Name of the layer.
     */
    public static readonly EffectName = "SelectionOutlineLayer";

    /**
     * Name of the instance selection ID attribute
     * @internal
     */
    public static readonly InstanceSelectionIdAttributeName = "instanceSelectionId";

    /**
     * The number of outline colors a layer can use (see outlineColors)
     */
    public static readonly MaxOutlineColors = 8;

    /**
     * The outline colors, indexed by the color index given to addSelection. Index 0 is outlineColor, and indices without
     * a color use outlineColor. At most MaxOutlineColors colors are used.
     * Once a selection is added with a color index other than 0, the selection mask must have one sample: a multisample
     * resolve would average the color indices along silhouettes.
     */
    public readonly outlineColors: Color3[] = [new Color3(1, 0.5, 0)];

    /**
     * The outline color (outlineColors[0]), used by selections added without a color index
     */
    public get outlineColor(): Color3 {
        // outlineColors can be emptied from outside; selections without a color still need one
        if (!this.outlineColors[0]) {
            this.outlineColors[0] = new Color3(1, 0.5, 0);
        }
        return this.outlineColors[0];
    }

    public set outlineColor(value: Color3) {
        this.outlineColors[0] = value;
    }

    private readonly _outlineColorsData = new Float32Array(ThinSelectionOutlineLayer.MaxOutlineColors * 4);
    private _usesOutlineColors = false;

    /**
     * The thickness of the edges.
     * With OUTLINELAYER_SAMPLING_ANTIALIASED, the width of the outline drawn outside the selection, in pixels of the mask
     * texture (screen pixels when mainTextureRatio is 1). It is then clamped to [0, 31], and the cost of the outline pass
     * grows with its square.
     */
    public outlineThickness: number = 2.0;

    /**
     * The occlusion threshold (default: 0.0001)
     */
    public occlusionThreshold: number = 0.0001;

    private _occlusionStrength = 0.8;
    private _useDepthOcclusion = true;

    /**
     * The strength of the occlusion effect (default: 0.8)
     */
    public get occlusionStrength(): number {
        return this._occlusionStrength;
    }

    public set occlusionStrength(value: number) {
        const wasUsingComposeDepthOcclusion = this._shouldUseComposeDepthOcclusion;
        this._occlusionStrength = value;
        if (wasUsingComposeDepthOcclusion !== this._shouldUseComposeDepthOcclusion) {
            this._disposeMergeEffects();
        }
    }

    /**
     * Whether to use depth when drawing selection outlines.
     * Disable this to avoid depth renderer usage; selected outlines will not be clipped by scene or selected geometry.
     */
    public get useDepthOcclusion(): boolean {
        return this._useDepthOcclusion;
    }

    public set useDepthOcclusion(value: boolean) {
        const wasUsingComposeDepthOcclusion = this._shouldUseComposeDepthOcclusion;
        const changed = this._useDepthOcclusion !== value;
        this._useDepthOcclusion = value;
        this._options.useDepthOcclusion = value;
        // The antialiased outline also decides who owns the boundary between two selections differently with and without depth
        if (wasUsingComposeDepthOcclusion !== this._shouldUseComposeDepthOcclusion || (changed && this._isAntialiased)) {
            this._disposeMergeEffects();
        }
    }

    /**
     * The outline method (see IThinSelectionOutlineLayerOptions.outlineMethod)
     */
    public get outlineMethod(): number {
        return this._options.outlineMethod;
    }

    public set outlineMethod(value: number) {
        if (this._options.outlineMethod === value) {
            return;
        }
        this._options.outlineMethod = value;
        this._tracksMergeBounds = this._isAntialiased;
        this._disposeMergeEffects();
        this._onMaskRequirementsChangedObservable.notifyObservers(this);
    }

    /**
     * Notified when the mask the layer renders to needs different texture options, for example one sample for the
     * antialiased outline. A frame graph task rebuilds its graph then.
     * @internal
     */
    public readonly _onMaskRequirementsChangedObservable = new Observable<ThinSelectionOutlineLayer>();

    /**
     * Whether a mask texture with these options can hold this layer's mask
     * @param samples the sample count of the texture
     * @param format the format of the texture
     * @returns false if the texture would corrupt the mask the outline method needs
     * @internal
     */
    public _isMaskTextureCompatible(samples: number, format: number): boolean {
        if (this._usesOutlineColors) {
            // Color indices are exact in the blue channel, which a multisample resolve averages
            return samples === 1 && ThinSelectionOutlineLayer._HasBlueChannel(format);
        }
        if (!this._isAntialiased) {
            return true;
        }
        // The antialiased outline reads exact selection ids, which a multisample resolve averages, and the depth in the green
        // channel to decide which of two touching selections is in front
        return samples === 1 && !this._isMaskDepthChannelMissing(format);
    }

    /**
     * Gets a mask texture format that can hold this layer's mask
     * @param format the format asked for
     * @returns the format asked for if it can hold the mask, otherwise the two-channel format of the same kind (normalized,
     * signed normalized, integer or not), or the four-channel one once colors are used
     * @internal
     */
    public _getCompatibleMaskTextureFormat(format: number): number {
        if (this._isMaskTextureCompatible(1, format)) {
            return format;
        }
        if (this._usesOutlineColors) {
            // Colors need the blue channel too: the four-channel format of the same kind
            switch (format) {
                case Constants.TEXTUREFORMAT_R16_UNORM:
                case Constants.TEXTUREFORMAT_RG16_UNORM:
                case Constants.TEXTUREFORMAT_RGB16_UNORM:
                    return Constants.TEXTUREFORMAT_RGBA16_UNORM;
                case Constants.TEXTUREFORMAT_R16_SNORM:
                case Constants.TEXTUREFORMAT_RG16_SNORM:
                case Constants.TEXTUREFORMAT_RGB16_SNORM:
                    return Constants.TEXTUREFORMAT_RGBA16_SNORM;
                case Constants.TEXTUREFORMAT_R_INTEGER:
                case Constants.TEXTUREFORMAT_RG_INTEGER:
                case Constants.TEXTUREFORMAT_RGB_INTEGER:
                    return Constants.TEXTUREFORMAT_RGBA_INTEGER;
                default:
                    return Constants.TEXTUREFORMAT_RGBA;
            }
        }
        switch (format) {
            case Constants.TEXTUREFORMAT_R16_UNORM:
                return Constants.TEXTUREFORMAT_RG16_UNORM;
            case Constants.TEXTUREFORMAT_R16_SNORM:
                return Constants.TEXTUREFORMAT_RG16_SNORM;
            case Constants.TEXTUREFORMAT_R_INTEGER:
                return Constants.TEXTUREFORMAT_RG_INTEGER;
            default:
                return Constants.TEXTUREFORMAT_RG;
        }
    }

    /**
     * Whether a mask format lacks the green channel the antialiased outline keeps the depth in
     * @param format the format of the mask texture
     * @returns true if this layer's outline method needs a green channel and the format has none
     * @internal
     */
    public _isMaskDepthChannelMissing(format: number): boolean {
        return this._isAntialiased && !ThinSelectionOutlineLayer._HasGreenChannel(format);
    }

    private static _HasBlueChannel(format: number): boolean {
        switch (format) {
            case Constants.TEXTUREFORMAT_RGB:
            case Constants.TEXTUREFORMAT_RGBA:
            case Constants.TEXTUREFORMAT_BGRA:
            case Constants.TEXTUREFORMAT_RGB16_UNORM:
            case Constants.TEXTUREFORMAT_RGBA16_UNORM:
            case Constants.TEXTUREFORMAT_RGB16_SNORM:
            case Constants.TEXTUREFORMAT_RGBA16_SNORM:
            case Constants.TEXTUREFORMAT_RGB_INTEGER:
            case Constants.TEXTUREFORMAT_RGBA_INTEGER:
                return true;
            default:
                return false;
        }
    }

    private static _HasGreenChannel(format: number): boolean {
        switch (format) {
            case Constants.TEXTUREFORMAT_RG:
            case Constants.TEXTUREFORMAT_RGB:
            case Constants.TEXTUREFORMAT_RGBA:
            case Constants.TEXTUREFORMAT_BGRA:
            case Constants.TEXTUREFORMAT_RG16_UNORM:
            case Constants.TEXTUREFORMAT_RGB16_UNORM:
            case Constants.TEXTUREFORMAT_RGBA16_UNORM:
            case Constants.TEXTUREFORMAT_RG16_SNORM:
            case Constants.TEXTUREFORMAT_RGB16_SNORM:
            case Constants.TEXTUREFORMAT_RGBA16_SNORM:
            case Constants.TEXTUREFORMAT_RG_INTEGER:
            case Constants.TEXTUREFORMAT_RGB_INTEGER:
            case Constants.TEXTUREFORMAT_RGBA_INTEGER:
                return true;
            default:
                return false;
        }
    }

    /** @internal */
    public get _isAntialiased(): boolean {
        return this._options.outlineMethod === Constants.OUTLINELAYER_SAMPLING_ANTIALIASED;
    }

    private get _shouldUseComposeDepthOcclusion(): boolean {
        return this._useDepthOcclusion && this._occlusionStrength > 0;
    }

    /**
     * The width of the source texture
     */
    public textureWidth: number = 0;

    /**
     * The height of the source texture
     */
    public textureHeight: number = 0;

    /** @internal */
    public override _options: Required<IThinSelectionOutlineLayerOptions>;

    /** @internal */
    public readonly _meshUniqueIdToSelectionId: number[] = [];
    /** The selection numbers of instances and of meshes with instances, by unique id @internal */
    public readonly _instancedMeshUniqueIdToSelectionId: number[] = [];
    /** The color index of each selected mesh, by unique id @internal */
    public readonly _meshUniqueIdToColorIndex: number[] = [];
    /** The selection number of each mesh of _selection @internal */
    public readonly _selectionIds: number[] = [];
    /** The color index of each mesh of _selection @internal */
    public readonly _selectionColorIndices: number[] = [];
    /** @internal */
    public _selection: Nullable<AbstractMesh[]> = [];
    private _instancedBufferSources: Set<Mesh> = new Set();
    private _nextSelectionId = 1;

    /**
     * Instantiates a new selection outline Layer and references it to the scene..
     * @param name The name of the layer
     * @param scene The scene to use the layer in
     * @param options Sets of none mandatory options to use with the layer (see IThinSelectionOutlineLayerOptions for more information)
     * @param dontCheckIfReady Specifies if the layer should disable checking whether all the post processes are ready (default: false). To save performance, this should be set to true and you should call `isReady` manually before rendering to the layer.
     */
    public constructor(name: string, scene?: Scene, options?: Partial<IThinSelectionOutlineLayerOptions>, dontCheckIfReady = false) {
        super(name, scene, options !== undefined ? !!options.forceGLSL : false);

        RegisterAbstractEngineStates();
        RegisterAbstractEngineStencil();

        // Adapt options
        this._options = {
            mainTextureRatio: 1.0,
            mainTextureFixedSize: 0,
            alphaBlendingMode: Constants.ALPHA_COMBINE,
            camera: null,
            renderingGroupId: -1,
            forceGLSL: false,
            mainTextureType: Constants.TEXTURETYPE_FLOAT,
            mainTextureFormat: Constants.TEXTUREFORMAT_RG,
            storeCameraSpaceZ: false,
            outlineMethod: Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL,
            useDepthOcclusion: true,
            ...options,
        };
        this._useDepthOcclusion = this._options.useDepthOcclusion;
        // Only the antialiased outline restricts its pass to the selections' screen rectangle
        this._tracksMergeBounds = this._isAntialiased;

        // Fall back to a supported mask texture type if the device doesn't support rendering to float framebuffers
        // or linear filtering of float textures (e.g. OES_texture_float_linear missing on some iOS versions)
        if (this._options.mainTextureType === Constants.TEXTURETYPE_FLOAT && !(this._engine.getCaps().textureFloatRender && this._engine.getCaps().textureFloatLinearFiltering)) {
            this._options.mainTextureType = Constants.TEXTURETYPE_HALF_FLOAT;
        }
        if (
            this._options.mainTextureType === Constants.TEXTURETYPE_HALF_FLOAT &&
            !(this._engine.getCaps().textureHalfFloatRender && this._engine.getCaps().textureHalfFloatLinearFiltering)
        ) {
            this._options.mainTextureType = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        }

        // When using an 8-bit render target, we cannot reliably store camera-space Z in the mask texture:
        // depth would be clamped/quantized, breaking occlusion comparisons. In that case, force-disable
        // storeCameraSpaceZ so the layer falls back to the supported behavior.
        if (this._options.storeCameraSpaceZ && this._options.mainTextureType === Constants.TEXTURETYPE_UNSIGNED_BYTE) {
            this._options.storeCameraSpaceZ = false;
        }
        // set clear color
        this.neutralColor = new Color4(0.0, this._options.storeCameraSpaceZ ? 0.0 : 1.0, 0.0, 1.0);

        // Initialize the layer
        this._init(this._options);

        // Do not render as long as no meshes have been added
        this._shouldRender = false;

        if (dontCheckIfReady) {
            // When dontCheckIfReady is true, we are in the new ThinXXX layer mode, so we must call _createTextureAndPostProcesses ourselves (it is called by EffectLayer otherwise)
            this._createTextureAndPostProcesses();
        }
    }

    /**
     * Gets the class name of the effect layer
     * @returns the string with the class name of the effect layer
     */
    public getClassName(): string {
        return "SelectionOutlineLayer";
    }

    /** @internal */
    public override _internalIsSubMeshReady(subMesh: SubMesh, useInstances: boolean, _emissiveTexture: Nullable<BaseTexture>): boolean {
        const engine = this._scene.getEngine();
        const mesh = subMesh.getMesh();

        const renderingMaterial = mesh._internalAbstractMeshDataInfo._materialForRenderPass?.[engine.currentRenderPassId];

        if (renderingMaterial) {
            return renderingMaterial.isReadyForSubMesh(mesh, subMesh, useInstances);
        }

        const material = subMesh.getMaterial();

        if (!material) {
            return false;
        }

        // selection outline layer is not compatible with custom materials
        // if (this._useMeshMaterial(subMesh.getRenderingMesh())) {
        //     return material.isReadyForSubMesh(subMesh.getMesh(), subMesh, useInstances);
        // }

        const defines: string[] = [];

        const attribs = [VertexBuffer.PositionKind];

        let uv1 = false;
        let uv2 = false;
        const color = false;

        // Alpha test
        const alphaTestTexture = material.needAlphaTestingForMesh(mesh) ? material.getAlphaTestTexture() : null;
        if (alphaTestTexture) {
            const hasUV1 = mesh.isVerticesDataPresent(VertexBuffer.UVKind);
            const hasUV2 = mesh.isVerticesDataPresent(VertexBuffer.UV2Kind);
            if (hasUV2 && (alphaTestTexture.coordinatesIndex === 1 || !hasUV1)) {
                attribs.push(VertexBuffer.UV2Kind);
                defines.push("#define UV2");
                uv2 = true;
            } else if (hasUV1) {
                attribs.push(VertexBuffer.UVKind);
                defines.push("#define UV1");
                uv1 = true;
            }
            if (uv1 || uv2) {
                defines.push("#define ALPHATEST");
            }
        }

        // Bones
        const fallbacks = new EffectFallbacks();
        if (mesh.useBones && mesh.computeBonesUsingShaders) {
            attribs.push(VertexBuffer.MatricesIndicesKind);
            attribs.push(VertexBuffer.MatricesWeightsKind);
            if (mesh.numBoneInfluencers > 4) {
                attribs.push(VertexBuffer.MatricesIndicesExtraKind);
                attribs.push(VertexBuffer.MatricesWeightsExtraKind);
            }

            defines.push("#define NUM_BONE_INFLUENCERS " + mesh.numBoneInfluencers);

            const skeleton = mesh.skeleton;
            if (skeleton && skeleton.isUsingTextureForMatrices) {
                defines.push("#define BONETEXTURE");
            } else {
                defines.push("#define BonesPerMesh " + (skeleton ? skeleton.bones.length + 1 : 0));
            }

            if (mesh.numBoneInfluencers > 0) {
                fallbacks.addCPUSkinningFallback(0, mesh);
            }
        } else {
            defines.push("#define NUM_BONE_INFLUENCERS 0");
        }

        // Morph targets
        const numMorphInfluencers = mesh.morphTargetManager
            ? PrepareDefinesAndAttributesForMorphTargets(
                  mesh.morphTargetManager,
                  defines,
                  attribs,
                  mesh,
                  true, // usePositionMorph
                  false, // useNormalMorph
                  false, // useTangentMorph
                  uv1, // useUVMorph
                  uv2, // useUV2Morph
                  color // useColorMorph
              )
            : 0;

        // Instances
        if (useInstances) {
            defines.push("#define INSTANCES");
            PushAttributesForInstances(attribs);
            if (subMesh.getRenderingMesh().hasThinInstances) {
                defines.push("#define THIN_INSTANCES");
            }
        }

        // Baked vertex animations
        const bvaManager = mesh.bakedVertexAnimationManager;
        if (bvaManager && bvaManager.isEnabled) {
            defines.push("#define BAKED_VERTEX_ANIMATION_TEXTURE");
            if (useInstances) {
                attribs.push("bakedVertexAnimationSettingsInstanced");
            }
        }

        // ClipPlanes
        PrepareStringDefinesForClipPlanes(material, this._scene, defines);

        // Selection ID: instances have one each, in an attribute; the thin instances of a mesh share one, given as a uniform
        if (useInstances && !subMesh.getRenderingMesh().hasThinInstances) {
            attribs.push(ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName);
        }

        this._addCustomEffectDefines(defines);

        // Get correct effect
        const drawWrapper = subMesh._getDrawWrapper(undefined, true)!;
        const cachedDefines = drawWrapper.defines as string;
        const join = defines.join("\n");
        if (cachedDefines !== join) {
            const uniforms = [
                "world",
                "mBones",
                "viewProjection",
                "view",
                "morphTargetInfluences",
                "morphTargetCount",
                "boneTextureInfo",
                "diffuseMatrix",
                "morphTargetTextureInfo",
                "morphTargetTextureIndices",
                "bakedVertexAnimationSettings",
                "bakedVertexAnimationTextureSizeInverted",
                "bakedVertexAnimationTime",
                "bakedVertexAnimationTexture",
                "depthValues",
                "selectionId",
                "alphaCutOff",
                "alphaTestFactor",
            ];

            AddClipPlaneUniforms(uniforms);

            drawWrapper._takeEffect(
                this._engine.createEffect(
                    "selection",
                    <IEffectCreationOptions>{
                        attributes: attribs,
                        uniformsNames: uniforms,
                        uniformBuffersNames: [],
                        samplers: ["diffuseSampler", "boneSampler", "morphTargets", "bakedVertexAnimationTexture"],
                        defines: join,
                        fallbacks: fallbacks,
                        onCompiled: null,
                        onError: null,
                        indexParameters: { maxSimultaneousMorphTargets: numMorphInfluencers },
                        shaderLanguage: this._shaderLanguage,
                        extraInitializationsAsync: this._shadersLoaded
                            ? undefined
                            : async () => {
                                  await this._importShadersAsync();
                                  this._shadersLoaded = true;
                              },
                    },
                    this._engine
                ),
                join
            );
        }

        const effectIsReady = drawWrapper.effect!.isReady();

        return effectIsReady && (this._dontCheckIfReady || (!this._dontCheckIfReady && this.isLayerReady()));
    }

    protected override async _importShadersAsync(): Promise<void> {
        if (this._shaderLanguage === ShaderLanguage.WGSL) {
            await Promise.all([
                import("../ShadersWGSL/selection.vertex"),
                import("../ShadersWGSL/selection.fragment"),
                import("../ShadersWGSL/glowMapMerge.vertex"),
                import("../ShadersWGSL/selectionOutline.fragment"),
            ]);
        } else {
            await Promise.all([
                import("../Shaders/selection.vertex"),
                import("../Shaders/selection.fragment"),
                import("../Shaders/glowMapMerge.vertex"),
                import("../Shaders/selectionOutline.fragment"),
            ]);
        }

        await super._importShadersAsync();
    }

    /**
     * Get the effect name of the layer.
     * @returns The effect name
     */
    public override getEffectName(): string {
        return ThinSelectionOutlineLayer.EffectName;
    }

    /** @internal */
    public override _createMergeEffect(): Effect {
        const defines: string[] = [];
        const uniformsNames = this._usesOutlineColors
            ? ["screenSize", "outlineColors", "outlineColorEveryPixel", "outlineThickness"]
            : ["screenSize", "outlineColor", "outlineThickness"];
        const samplers = ["maskSampler"];

        if (this._usesOutlineColors) {
            defines.push("#define OUTLINELAYER_COLORS", `#define OUTLINELAYER_MAX_COLORS ${ThinSelectionOutlineLayer.MaxOutlineColors}`);
        }

        switch (this._options.outlineMethod) {
            case Constants.OUTLINELAYER_SAMPLING_TRIDIRECTIONAL:
                defines.push("#define OUTLINELAYER_SAMPLING_TRIDIRECTIONAL");
                break;
            case Constants.OUTLINELAYER_SAMPLING_OCTADIRECTIONAL:
                defines.push("#define OUTLINELAYER_SAMPLING_OCTADIRECTIONAL");
                break;
            case Constants.OUTLINELAYER_SAMPLING_ANTIALIASED:
                defines.push("#define OUTLINELAYER_SAMPLING_ANTIALIASED");
                // MERGE_BOUNDS lets the vertex shader shrink the full-screen quad to the selections' screen rectangle
                defines.push("#define MERGE_BOUNDS");
                uniformsNames.push("mergeBounds");
                if (this._useDepthOcclusion) {
                    // The mask is rendered with depth testing, so its depths tell which of two touching selections is in front
                    defines.push("#define OUTLINELAYER_DEPTH_ORDER");
                    uniformsNames.push("outlineDepthSign");
                }
                break;
        }

        if (this._shouldUseComposeDepthOcclusion) {
            defines.push("#define OUTLINELAYER_DEPTH_OCCLUSION");
            uniformsNames.push("occlusionStrength", "occlusionThreshold");
            samplers.push("depthSampler");
        }

        const join = defines.join("\n");

        return this._engine.createEffect(
            {
                // glowMapMerge vertex is just a basic vertex shader for drawing a quad. so we reuse it here
                vertex: "glowMapMerge",
                // selection outline fragment does computation of outline with alpha channel for blending
                fragment: "selectionOutline",
            },
            <IEffectCreationOptions>{
                attributes: [VertexBuffer.PositionKind],
                uniformsNames,
                samplers,
                defines: join,
                fallbacks: null,
                onCompiled: null,
                onError: null,
                shaderLanguage: this._shaderLanguage,
                extraInitializationsAsync: this._shadersLoaded
                    ? undefined
                    : async () => {
                          await this._importShadersAsync();
                          this._shadersLoaded = true;
                      },
            },
            this._engine
        );
    }

    /** @internal */
    public override _createTextureAndPostProcesses(): void {
        // we don't need to create a texture for this layer. since all computation is done in the merge effect
    }

    /**
     * Checks for the readiness of the element composing the layer.
     * @param subMesh the mesh to check for
     * @param useInstances specify whether or not to use instances to render the mesh
     * @returns true if ready otherwise, false
     */
    public override isReady(subMesh: SubMesh, useInstances: boolean): boolean {
        const material = subMesh.getMaterial();
        const mesh = subMesh.getRenderingMesh();

        if (!material || !mesh || !this._selection) {
            return false;
        }

        return super._isSubMeshReady(subMesh, useInstances, null);
    }

    /** @internal */
    public override _canRenderMesh(_mesh: AbstractMesh, _material: Material): boolean {
        return true;
    }

    protected override _renderSubMesh(subMesh: SubMesh, enableAlphaMode: boolean = false): void {
        if (!this._internalShouldRender()) {
            return;
        }

        const material = subMesh.getMaterial();
        const ownerMesh = subMesh.getMesh();
        const replacementMesh = subMesh.getReplacementMesh();
        const renderingMesh = subMesh.getRenderingMesh();
        const effectiveMesh = subMesh.getEffectiveMesh();
        const scene = this._scene;
        const engine = scene.getEngine();

        effectiveMesh._internalAbstractMeshDataInfo._isActiveIntermediate = false;

        if (!material) {
            return;
        }

        if (!this._canRenderMesh(renderingMesh, material) || !this._shouldRenderMesh(renderingMesh)) {
            return;
        }

        // Culling
        let sideOrientation = material._getEffectiveOrientation(renderingMesh);
        const mainDeterminant = effectiveMesh._getWorldMatrixDeterminant();
        if (mainDeterminant < 0) {
            sideOrientation = sideOrientation === Material.ClockWiseSideOrientation ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;
        }

        const reverse = sideOrientation === Material.ClockWiseSideOrientation;
        engine.setState(material.backFaceCulling, material.zOffset, undefined, reverse, material.cullBackFaces, undefined, material.zOffsetUnits);

        // Managing instances
        const batch = renderingMesh._getInstancesRenderList(subMesh._id, !!replacementMesh);
        if (batch.mustReturn) {
            return;
        }

        const hardwareInstancedRendering =
            batch.hardwareInstancedRendering[subMesh._id] ||
            renderingMesh.hasThinInstances ||
            (!!renderingMesh._userInstancedBuffersStorage &&
                ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName in renderingMesh._userInstancedBuffersStorage.vertexBuffers);

        if (hardwareInstancedRendering) {
            this._bindInstanceSelectionIds(renderingMesh, batch, subMesh._id);
        }

        // When LOD transitions cause a different mesh to render with hardware instancing,
        // the LOD mesh's own instanceSelectionId must reflect the source mesh's value so
        // the "self" draw (representing the source mesh) gets the correct selection ID.
        if (hardwareInstancedRendering && renderingMesh._masterMesh && renderingMesh.instancedBuffers) {
            renderingMesh.instancedBuffers[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName] =
                renderingMesh._masterMesh.instancedBuffers?.[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName] ?? null;
        }

        this._setEmissiveTextureAndColor(renderingMesh, subMesh, material);

        this.onBeforeRenderMeshToEffect.notifyObservers(ownerMesh);

        // selection outline layer is not compatible with custom materials
        // if (this._useMeshMaterial(renderingMesh)) {
        //     subMesh.getMaterial()!._glowModeEnabled = true;
        //     renderingMesh.render(subMesh, enableAlphaMode, replacementMesh || undefined);
        //     subMesh.getMaterial()!._glowModeEnabled = false;
        // } else
        if (this._isSubMeshReady(subMesh, hardwareInstancedRendering, this._emissiveTextureAndColor.texture)) {
            const renderingMaterial = effectiveMesh._internalAbstractMeshDataInfo._materialForRenderPass?.[engine.currentRenderPassId];

            let drawWrapper = subMesh._getDrawWrapper();
            if (!drawWrapper && renderingMaterial) {
                drawWrapper = renderingMaterial._getDrawWrapper();
            }

            if (!drawWrapper) {
                return;
            }

            const effect = drawWrapper.effect!;

            engine.enableEffect(drawWrapper);
            if (!hardwareInstancedRendering) {
                renderingMesh._bind(subMesh, effect, material.fillMode);
            }

            if (!renderingMaterial) {
                effect.setMatrix("viewProjection", scene.getTransformMatrix());
                if (this._options.storeCameraSpaceZ) {
                    effect.setMatrix("view", scene.getViewMatrix());
                } else {
                    const camera = this.camera || scene.activeCamera;
                    if (camera) {
                        const cameraIsOrtho = camera.mode === Camera.ORTHOGRAPHIC_CAMERA;

                        let minZ: number, maxZ: number;

                        if (cameraIsOrtho) {
                            minZ = !engine.useReverseDepthBuffer && engine.isNDCHalfZRange ? 0 : 1;
                            maxZ = engine.useReverseDepthBuffer && engine.isNDCHalfZRange ? 0 : 1;
                        } else {
                            minZ = engine.useReverseDepthBuffer && engine.isNDCHalfZRange ? camera.minZ : engine.isNDCHalfZRange ? 0 : camera.minZ;
                            maxZ = engine.useReverseDepthBuffer && engine.isNDCHalfZRange ? 0 : camera.maxZ;
                        }

                        effect.setFloat2("depthValues", minZ, minZ + maxZ);
                    }
                }
                effect.setMatrix("world", effectiveMesh.getWorldMatrix());
            } else {
                renderingMaterial.bindForSubMesh(effectiveMesh.getWorldMatrix(), effectiveMesh as Mesh, subMesh);
            }

            if (!renderingMaterial) {
                // Alpha test, with the material's cutoff and the constants its alpha test multiplies the texture's alpha by
                if (material && material.needAlphaTestingForMesh(effectiveMesh)) {
                    const alphaTexture = material.getAlphaTestTexture();
                    if (alphaTexture) {
                        effect.setTexture("diffuseSampler", alphaTexture);
                        effect.setMatrix("diffuseMatrix", alphaTexture.getTextureMatrix());
                        effect.setFloat("alphaCutOff", (material as any).alphaCutOff ?? 0.4);
                        effect.setFloat("alphaTestFactor", material._getAlphaTestFactor());
                    }
                }

                // Bones
                BindBonesParameters(renderingMesh, effect);

                // Morph targets
                BindMorphTargetParameters(renderingMesh, effect);
                if (renderingMesh.morphTargetManager && renderingMesh.morphTargetManager.isUsingTextureForTargets) {
                    renderingMesh.morphTargetManager._bind(effect);
                }

                // Baked vertex animations
                const bvaManager = subMesh.getMesh().bakedVertexAnimationManager;
                if (bvaManager && bvaManager.isEnabled) {
                    bvaManager.bind(effect, hardwareInstancedRendering);
                }

                // Alpha mode
                if (enableAlphaMode) {
                    engine.setAlphaMode(material.alphaMode);
                }

                // Clip planes
                BindClipPlane(effect, material, scene);

                // Selection ID
                let selectionId = this._getMaskSelectionId(this._meshUniqueIdToSelectionId, renderingMesh.uniqueId);
                // When using LOD, the rendering mesh is the LOD mesh, not the source mesh.
                // Look up the selection ID from the master (source) mesh.
                if (selectionId === undefined && renderingMesh._masterMesh) {
                    selectionId = this._getMaskSelectionId(this._meshUniqueIdToSelectionId, renderingMesh._masterMesh.uniqueId);
                    if (selectionId === undefined) {
                        // Prefer the ownerMesh (submesh owner) which is the actual instance
                        // being rendered during LOD, then fall back to the master (source) mesh.
                        selectionId =
                            this._getMaskSelectionId(this._instancedMeshUniqueIdToSelectionId, ownerMesh.uniqueId) ??
                            this._getMaskSelectionId(this._instancedMeshUniqueIdToSelectionId, renderingMesh._masterMesh.uniqueId);
                    }
                }
                if (!renderingMesh.hasInstances && !renderingMesh.isAnInstance && selectionId !== undefined) {
                    effect.setFloat("selectionId", selectionId);
                }
            }

            const tracksBounds = this._tracksMergeBounds && engine.getColorWrite();
            if (!this._useDepthOcclusion) {
                const previousDepthBuffer = engine.getDepthBuffer();
                const previousDepthWrite = engine.getDepthWrite();
                engine.setDepthBuffer(false);
                engine.setDepthWrite(false);

                try {
                    // Draw
                    renderingMesh._processRendering(effectiveMesh, subMesh, effect, material.fillMode, batch, hardwareInstancedRendering, (isInstance, world) =>
                        effect.setMatrix("world", world)
                    );
                } finally {
                    engine.setDepthBuffer(previousDepthBuffer);
                    engine.setDepthWrite(previousDepthWrite);
                }
            } else {
                // Draw
                renderingMesh._processRendering(effectiveMesh, subMesh, effect, material.fillMode, batch, hardwareInstancedRendering, (isInstance, world) =>
                    effect.setMatrix("world", world)
                );
            }
            if (tracksBounds) {
                this._onSubMeshRenderedToEffect(subMesh, renderingMesh, effectiveMesh, batch, !!renderingMaterial);
            }
        } else {
            // Need to reset refresh rate of the main map
            this._objectRenderer.resetRefreshCounter();
        }

        this.onAfterRenderMeshToEffect.notifyObservers(ownerMesh);
    }

    /** @internal */
    public override _internalCompose(effect: Effect, _renderIndex: number): void {
        // Texture
        this.bindTexturesForCompose(effect);
        if (this._isAntialiased && !this._setOutlineMergeBounds(effect)) {
            // No selected mesh was rendered on screen, so there is no outline to draw
            return;
        }
        effect.setFloat2("screenSize", this.textureWidth, this.textureHeight);
        if (this._usesOutlineColors) {
            const colorsData = this._outlineColorsData;
            const outlineColor = this.outlineColor;
            for (let i = 0; i < ThinSelectionOutlineLayer.MaxOutlineColors; ++i) {
                const color = this.outlineColors[i] ?? outlineColor;
                colorsData[i * 4] = color.r;
                colorsData[i * 4 + 1] = color.g;
                colorsData[i * 4 + 2] = color.b;
                colorsData[i * 4 + 3] = 1;
            }
            effect.setFloatArray4("outlineColors", colorsData);
            // Pixels without outline output their color with zero alpha: unless that leaves the destination unchanged,
            // they need the color of their selection too
            effect.setFloat("outlineColorEveryPixel", this._isZeroAlphaNoOp() ? 0 : 1);
        } else {
            effect.setColor3("outlineColor", this.outlineColor);
        }
        effect.setFloat("outlineThickness", this.outlineThickness);
        if (this._isAntialiased && this._useDepthOcclusion) {
            // Camera space Z decreases away from a right-handed camera; a normalized depth grows away from any camera
            effect.setFloat("outlineDepthSign", this._options.storeCameraSpaceZ && this._scene.useRightHandedSystem ? -1 : 1);
        }
        if (this._shouldUseComposeDepthOcclusion) {
            effect.setFloat("occlusionStrength", this.occlusionStrength);
            effect.setFloat("occlusionThreshold", this.occlusionThreshold);
        }

        // Cache
        const engine = this._engine;
        const previousStencilBuffer = engine.getStencilBuffer();

        // Draw order
        engine.setStencilBuffer(false);

        engine.drawElementsType(Material.TriangleFillMode, 0, 6);

        // Draw order
        engine.setStencilBuffer(previousStencilBuffer);
    }

    /**
     * Whether a fragment with zero alpha leaves the destination unchanged when compose blends it. Pixels without outline
     * output the outline color with zero alpha, so only then can the pass leave them out.
     *
     * Engines that track their blend state in alphaState (WebGL, WebGPU) are judged on that effective state, which includes
     * changes an onBeforeComposeObservable callback makes to it directly, such as turning blending off. Babylon Native does
     * not update alphaState: there it is decided from the alpha mode and the blend equations the engine cached.
     * @returns true if the source is weighted by its alpha (or zero) and the destination kept, with an additive equation
     */
    private _isZeroAlphaNoOp(): boolean {
        const engine = this._engine;
        const mode = this._options.alphaBlendingMode;
        const modeKeepsDestination = mode === Constants.ALPHA_COMBINE || mode === Constants.ALPHA_ADD;
        const alphaState = engine.alphaState;

        if (engine._isNativeEngine()) {
            // Native applies an equation to every target but caches it for one: every cached equation must be additive
            return modeKeepsDestination && engine._alphaEquation.every((equation) => equation === -1 || equation === Constants.ALPHA_EQUATION_ADD);
        }
        // Compose draws to a single target, which blends by target 0's state (alphaBlend is true if any target blends)
        if (!alphaState._alphaBlend[0]) {
            // Unblended, pixels without outline would be overwritten
            return false;
        }

        const isAdd = (equation: Nullable<number> | undefined) => equation === null || equation === undefined || equation === Constants.GL_ALPHA_EQUATION_ADD;
        if (!isAdd(alphaState._blendEquationParameters[0]) || !isAdd(alphaState._blendEquationParameters[1])) {
            return false;
        }

        const [sourceRGB, destinationRGB, , destinationAlpha] = alphaState._blendFunctionParameters;
        if (sourceRGB === null || sourceRGB === undefined) {
            // An engine that does not record the blend factors (the null engine): the alpha mode sets them
            return modeKeepsDestination;
        }
        const zeroWithSourceAlpha = (factor: Nullable<number> | undefined) => factor === 0 || factor === Constants.GL_ALPHA_FUNCTION_SRC_ALPHA;
        const oneWithSourceAlpha = (factor: Nullable<number> | undefined) => factor === 1 || factor === Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA;
        return zeroWithSourceAlpha(sourceRGB) && oneWithSourceAlpha(destinationRGB) && oneWithSourceAlpha(destinationAlpha);
    }

    /**
     * Restricts the outline pass to the screen rectangle of the selected meshes, widened by the outline thickness
     * @param effect the merge effect
     * @returns false if no selected mesh was rendered on screen
     */
    private _setOutlineMergeBounds(effect: Effect): boolean {
        const canUseTightBounds =
            this._isZeroAlphaNoOp() &&
            this._hasTrackedMergeBounds &&
            this._trackedClearIsOwn &&
            !this._mergeBoundsFallback &&
            !this._engine.snapshotRendering &&
            !this._isMultiviewTarget() &&
            this.textureWidth > 0 &&
            this.textureHeight > 0;

        if (!canUseTightBounds) {
            effect.setFloat4("mergeBounds", 0, 0, 0, 0);
            return true;
        }

        if (!this._hasVisibleMergeBounds) {
            return false;
        }

        // The outline reaches thickness + 1 mask texels beyond the selection (the shader clamps the thickness to 31), and
        // one more texel covers mask texels that a mesh touches without its bounds reaching their centers. x2 converts to NDC.
        const reach = Math.min(Math.max(this.outlineThickness, 0), 31) + 2;
        const padX = (2 * reach) / this.textureWidth;
        const padY = (2 * reach) / this.textureHeight;
        const minX = Math.max(-1, this._mergeMinX - padX);
        const maxX = Math.min(1, this._mergeMaxX + padX);
        const minY = Math.max(-1, this._mergeMinY - padY);
        const maxY = Math.min(1, this._mergeMaxY + padY);

        const halfW = (maxX - minX) * 0.5;
        const halfH = (maxY - minY) * 0.5;
        if (!(halfW > 0 && halfH > 0) || halfW * halfH >= 0.9) {
            effect.setFloat4("mergeBounds", 0, 0, 0, 0);
        } else {
            effect.setFloat4("mergeBounds", halfW - 1, halfH - 1, (minX + maxX) * 0.5, (minY + maxY) * 0.5);
        }
        return true;
    }

    /** @internal */
    public override _setEmissiveTextureAndColor(_mesh: Mesh, _subMesh: SubMesh, _material: Material): void {
        // we don't use emissive texture or color for this layer
    }

    /**
     * Returns true if the layer contains information to display, otherwise false.
     * @returns true if the glow layer should be rendered
     */
    public override shouldRender(): boolean {
        return this._selection && super.shouldRender() ? true : false;
    }

    /** @internal */
    public override _shouldRenderMesh(mesh: Mesh): boolean {
        // Use the base class check (renderingGroupId) rather than this.hasMesh,
        // because LOD meshes won't be in _selection but still need to render.
        return super.hasMesh(mesh);
    }

    /** @internal */
    public override _addCustomEffectDefines(defines: string[]): void {
        if (this._usesOutlineColors) {
            defines.push("#define OUTLINELAYER_COLORS", `#define OUTLINELAYER_MAX_COLORS ${ThinSelectionOutlineLayer.MaxOutlineColors}`);
        }
        if (this._options.storeCameraSpaceZ) {
            defines.push("#define STORE_CAMERASPACE_Z");
        }
    }

    /**
     * Determine if a given mesh will be used in the current effect.
     * @param mesh mesh to test
     * @returns true if the mesh will be used
     */
    public override hasMesh(mesh: AbstractMesh): boolean {
        if (!super.hasMesh(mesh) || !this._selection) {
            return false;
        }
        return this._selection.indexOf(mesh) !== -1;
    }

    /** @internal */
    public override _useMeshMaterial(_mesh: AbstractMesh): boolean {
        return false;
    }

    /**
     * Remove all the meshes currently referenced in the selection outline layer
     */
    public clearSelection(): void {
        if (!this._selection) {
            return;
        }

        for (let index = 0; index < this._selection.length; ++index) {
            this._cleanUpInstanceSelectionId(this._selection[index] as Mesh);
        }

        // addSelection registers instanceSelectionId on the source mesh
        // (via sourceMesh.registerInstancedBuffer), but _selection contains
        // the instance, not the source. Clean up source meshes separately.
        this._instancedBufferSources.forEach((sourceMesh) => this._cleanUpInstanceSelectionId(sourceMesh));
        this._instancedBufferSources.clear();

        this._selection.length = 0;
        this._meshUniqueIdToSelectionId.length = 0;
        this._instancedMeshUniqueIdToSelectionId.length = 0;
        this._meshUniqueIdToColorIndex.length = 0;
        this._selectionIds.length = 0;
        this._selectionColorIndices.length = 0;

        this._nextSelectionId = 1;

        this._shouldRender = false;
    }

    /**
     * Remove instanceSelectionId instanced buffer registration from a mesh,
     * including GPU resources (per-pass VBOs, vertex buffers, VAOs).
     * @param mesh - The mesh to clean up
     */
    private _cleanUpInstanceSelectionId(mesh: Mesh): void {
        if (mesh._userInstancedBuffersStorage) {
            const kind = ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName;

            // Dispose per-pass VBOs for ALL render passes (WebGPU).
            // _processInstancedBuffers creates per-pass VBOs for every render pass
            // that renders this mesh (main scene, depth renderer, etc.), not just
            // this layer's own passes. We must clean them all up to avoid using
            // a destroyed GPU buffer on the next submit.
            if (mesh._userInstancedBuffersStorage.renderPasses) {
                for (const passId in mesh._userInstancedBuffersStorage.renderPasses) {
                    const renderPassId = Number(passId);
                    const passVBOs = mesh._userInstancedBuffersStorage.renderPasses[renderPassId];
                    if (passVBOs?.[kind]) {
                        passVBOs[kind]!.dispose();
                        delete passVBOs[kind];
                    }
                }
            }

            mesh._userInstancedBuffersStorage.vertexBuffers[kind]?.dispose();

            const vao = mesh._userInstancedBuffersStorage.vertexArrayObjects?.[kind];
            if (vao) {
                // invalidate VAO is very important to keep sync between VAO and vertex buffers
                (this._engine as ThinEngine).releaseVertexArrayObject(vao);
                delete mesh._userInstancedBuffersStorage.vertexArrayObjects![kind];
            }

            delete mesh._userInstancedBuffersStorage.data[kind];
            delete mesh._userInstancedBuffersStorage.vertexBuffers[kind];
            delete mesh._userInstancedBuffersStorage.strides[kind];
            delete mesh._userInstancedBuffersStorage.sizes[kind];

            if (Object.keys(mesh._userInstancedBuffersStorage.vertexBuffers).length === 0) {
                mesh._userInstancedBuffersStorage = undefined!;
            }
        }
        if (mesh.instancedBuffers?.[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName] !== undefined) {
            delete mesh.instancedBuffers[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName];
        }

        // In WebGPU non-compat mode, cached render bundles (fastBundle) bake
        // vertex-buffer GPU handles at record time. Because the new VBO has
        // the same format (and thus the same hashCode), the pipeline cache
        // won't detect the change and would replay the stale bundle.
        // Resetting the draw cache forces new bundles to be recorded.
        if (this._engine.isWebGPU && !this._engine.compatibilityMode) {
            mesh.resetDrawCache();
        }
    }

    /**
     * Adds mesh or group of mesh to the current selection
     *
     * If a group of meshes is provided, they will outline as a single unit
     * @param meshOrGroup Meshes to add to the selection
     * @param colorIndex Index in outlineColors of the color to outline them with (default: 0, outlineColor)
     */
    public addSelection(meshOrGroup: AbstractMesh | AbstractMesh[], colorIndex = 0): void {
        if (!this._selection) {
            return;
        }

        if (!Number.isInteger(colorIndex) || colorIndex < 0 || colorIndex >= ThinSelectionOutlineLayer.MaxOutlineColors) {
            Logger.Warn(`SelectionOutlineLayer: color index ${colorIndex} is not an integer in [0, ${ThinSelectionOutlineLayer.MaxOutlineColors - 1}]; using 0.`);
            colorIndex = 0;
        }

        const nextId = this._nextSelectionId;

        const group = Array.isArray(meshOrGroup) ? meshOrGroup : [meshOrGroup];
        if (group.length === 0) {
            return;
        }

        if (colorIndex > 0 && !this._usesOutlineColors) {
            // The mask gets a channel for the color index, and the shaders read it, only once a color is used
            this._usesOutlineColors = true;
            this._options.mainTextureFormat = Constants.TEXTUREFORMAT_RGBA;
            this._disposeMergeEffects();
            this._onMaskRequirementsChangedObservable.notifyObservers(this);
        }

        for (let meshIndex = 0; meshIndex < group.length; ++meshIndex) {
            const mesh = group[meshIndex];

            this._selection.push(mesh); // add to render list
            this._selectionIds.push(nextId);
            this._selectionColorIndices.push(colorIndex);
            this._meshUniqueIdToColorIndex[mesh.uniqueId] = colorIndex;

            if (mesh.hasInstances || mesh.isAnInstance) {
                const sourceMesh = (mesh as InstancedMesh).sourceMesh ?? (mesh as Mesh);

                if (sourceMesh.instancedBuffers?.[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName] === undefined) {
                    sourceMesh.registerInstancedBuffer(ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName, 1);
                }
                this._instancedBufferSources.add(sourceMesh);

                // The value is set again for this layer before each of its mask passes: another layer may select the same mesh
                this._instancedMeshUniqueIdToSelectionId[mesh.uniqueId] = nextId;
                mesh.instancedBuffers[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName] = this._getMaskSelectionId(
                    this._instancedMeshUniqueIdToSelectionId,
                    mesh.uniqueId
                )!;

                // Also register instanceSelectionId on LOD meshes so hardware instancing
                // works during LOD transitions (LOD meshes replace the source mesh as the
                // renderingMesh, and _processInstancedBuffers only processes kinds that
                // are registered on the rendering mesh).
                const lodLevels = sourceMesh.getLODLevels();
                for (const level of lodLevels) {
                    if (level.mesh) {
                        if (level.mesh.instancedBuffers?.[ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName] === undefined) {
                            level.mesh.registerInstancedBuffer(ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName, 1);
                        }
                        this._instancedBufferSources.add(level.mesh);
                    }
                }
            } else {
                // Plain meshes and the thin instances of a mesh, which share its selection id: the mask pass gets it as a
                // uniform, set for each layer's own pass
                this._meshUniqueIdToSelectionId[mesh.uniqueId] = nextId;
            }
        }
        this._nextSelectionId += 1;

        this._shouldRender = true;
    }

    /**
     * Whether a selection was added with a color index other than 0, so the mask stores color indices
     * @internal
     */
    public get _usesSelectionColors(): boolean {
        return this._usesOutlineColors;
    }

    /**
     * The selection id the mask pass receives for a mesh. With colors, it carries the color index:
     * (selection - 1) * MaxOutlineColors + colorIndex + 1, which the mask vertex shader splits again.
     * @param selectionIds the selection numbers to look the mesh up in
     * @param uniqueId the unique id of the mesh
     * @returns the id, or undefined if the mesh is not selected
     */
    private _getMaskSelectionId(selectionIds: number[], uniqueId: number): number | undefined {
        const selectionId = selectionIds[uniqueId];
        if (selectionId === undefined || !this._usesOutlineColors) {
            return selectionId;
        }
        return (selectionId - 1) * ThinSelectionOutlineLayer.MaxOutlineColors + (this._meshUniqueIdToColorIndex[uniqueId] ?? 0) + 1;
    }

    /**
     * Writes this layer's selection ids to the instance attribute of the meshes about to be drawn. The attribute is shared
     * by every layer that selects the mesh, so each layer sets its own values before its mask pass.
     * @param renderingMesh the mesh drawn
     * @param batch its instances
     * @param subMeshId the submesh drawn
     */
    private _bindInstanceSelectionIds(renderingMesh: Mesh, batch: _InstancesBatch, subMeshId: number): void {
        const kind = ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName;
        const ids = this._instancedMeshUniqueIdToSelectionId;

        const sourceMesh = renderingMesh._masterMesh ?? renderingMesh;
        if (sourceMesh.instancedBuffers?.[kind] !== undefined) {
            sourceMesh.instancedBuffers[kind] = this._getMaskSelectionId(ids, sourceMesh.uniqueId) ?? 0;
        }
        const instances = batch.visibleInstances[subMeshId];
        if (instances) {
            for (const instance of instances) {
                if (instance.instancedBuffers?.[kind] !== undefined) {
                    instance.instancedBuffers[kind] = this._getMaskSelectionId(ids, instance.uniqueId) ?? 0;
                }
            }
        }
    }

    /**
     * Free any resources and references associated to a mesh.
     * Internal use
     * @param mesh The mesh to free.
     * @internal
     */
    public _disposeMesh(mesh: Mesh): void {
        const selection = this._selection;
        if (!selection) {
            return;
        }

        const index = selection.indexOf(mesh);
        if (index !== -1) {
            selection.splice(index, 1);
            this._selectionIds.splice(index, 1);
            this._selectionColorIndices.splice(index, 1);

            if (mesh.hasInstances) {
                mesh.removeVerticesData(ThinSelectionOutlineLayer.InstanceSelectionIdAttributeName);
            }

            if (mesh.isAnInstance) {
                const sourceMesh = (mesh as unknown as InstancedMesh).sourceMesh;
                // Only remove the source from tracking if no other selected
                // instance shares it, to avoid leaking its GPU resources.
                if (sourceMesh && !selection.some((m) => m !== mesh && m.isAnInstance && (m as unknown as InstancedMesh).sourceMesh === sourceMesh)) {
                    this._instancedBufferSources.delete(sourceMesh);
                }
            }

            if (selection.length === 0) {
                this._shouldRender = false;
            }
        }
    }

    /**
     * Dispose the effect layer and free resources.
     */
    public override dispose(): void {
        this.clearSelection();
        this._selection = null;
        this._onMaskRequirementsChangedObservable.clear();

        super.dispose();
    }
}
