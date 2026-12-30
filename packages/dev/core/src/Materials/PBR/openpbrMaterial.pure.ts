/** This file must only contain pure code and pure imports */

/* eslint-disable @typescript-eslint/naming-convention */
import { serialize, expandToProperty, addAccessorsForMaterialProperty } from "../../Misc/decorators";
import { GetEnvironmentFuzzBRDFTexture, GetOpenPBREnvironmentBRDFTexture } from "../../Misc/brdfTextureTools";
import { type Nullable } from "../../types";
import { type Scene } from "../../scene.pure";
import { Color3, Color4 } from "../../Maths/math.color.pure";
import { ImageProcessingConfiguration, RegisterImageProcessingConfiguration } from "../imageProcessingConfiguration.pure";
import { type BaseTexture } from "../../Materials/Textures/baseTexture.pure";
import { ThinTexture } from "../../Materials/Textures/thinTexture";
import { type MultiRenderTarget } from "../Textures/multiRenderTarget.pure";
import { type IViewportLike } from "../../Maths/math.like";
import { Texture } from "../Textures/texture.pure";
import { InternalTextureSource } from "../Textures/internalTexture";
import { Material } from "../material.pure";
import { SerializationHelper } from "../../Misc/decorators.serialization";
import { type Engine } from "../../Engines/engine.pure";
import { type AbstractMesh } from "../../Meshes/abstractMesh.pure";
import { type Effect, type IEffectCreationOptions } from "../../Materials/effect.pure";
import { MaterialDefines } from "../materialDefines";
import { ImageProcessingDefinesMixin } from "../imageProcessingConfiguration.defines";
import { EffectFallbacks } from "../effectFallbacks";
import { AddClipPlaneUniforms, BindClipPlane } from "../clipPlaneMaterialHelper";
import { PrepareVertexPullingUniforms, BindVertexPullingUniforms, type IVertexPullingMetadata } from "../vertexPullingHelper.functions";
import {
    BindBonesParameters,
    BindFogParameters,
    BindLights,
    BindLogDepth,
    BindMorphTargetParameters,
    BindTextureMatrix,
    BindIBLParameters,
    BindIBLSamplers,
    HandleFallbacksForShadows,
    PrepareAttributesForBakedVertexAnimation,
    PrepareAttributesForBones,
    PrepareAttributesForInstances,
    PrepareAttributesForMorphTargets,
    PrepareDefinesForAttributes,
    PrepareDefinesForFrameBoundValues,
    PrepareDefinesForLights,
    PrepareDefinesForIBL,
    PrepareDefinesForMergedUV,
    PrepareDefinesForMisc,
    PrepareDefinesForMultiview,
    GetMultiviewEyeLayers,
    EffectHasDefine,
    EyeLayersNeedHighPrecision,
    IsTwoChannelTexture,
    _EffectDecodesNormalTextures,
    PrepareDefinesForOIT,
    PrepareDefinesForPrePass,
    PrepareUniformsAndSamplersList,
    PrepareUniformsAndSamplersForIBL,
    PrepareUniformLayoutForIBL,
    AreLightsTexturesReady,
    AreLightsReady,
    _GetEffectLightSlots,
    _AreLightsReadyForEffect,
    _GetFragmentSamplerUnitsUsed,
} from "../materialHelper.functions";
import { Constants } from "../../Engines/constants";
import { VertexBuffer } from "../../Buffers/buffer.pure";
import { MaterialPluginEvent } from "../materialPluginEvent";
import { MaterialHelperGeometryRendering } from "../materialHelper.geometryrendering";
import { PrePassConfiguration } from "../prePassConfiguration";
import { type IMaterialCompilationOptions, type ICustomShaderNameResolveOptions } from "../../Materials/material.pure";
import { _ShaderImportLoader } from "../../Misc/shaderImportLoader";
import { MaterialFlags } from "../materialFlags";
import { type SubMesh } from "../../Meshes/subMesh.pure";
import { Logger } from "core/Misc/logger";
import { UVDefinesMixin } from "../uv.defines";
import { PrepassDefinesMixin } from "../prepass.defines";
import { EnvironmentLightingDefinesMixin } from "../environmentLighting.defines";
import { Vector2, Vector3, Vector4, TmpVectors, type Matrix } from "core/Maths/math.vector.pure";
import { type Mesh } from "../../Meshes/mesh.pure";
import { ImageProcessingMixin } from "../imageProcessing";
import { PushMaterial } from "../pushMaterial";
import { SmartArray } from "../../Misc/smartArray";
import { type RenderTargetTexture } from "../Textures/renderTargetTexture.pure";
import { type IAnimatable } from "../../Animations/animatable.interface";
import { _GetSceneBlueNoiseTexture, _SceneBlueNoiseTextures } from "../../Misc/blueNoiseTextureTools";
import { type UniformBuffer } from "../../Materials/uniformBuffer";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer.pure";
import { RegisterClass } from "../../Misc/typeStore";
import { ShaderLanguage } from "../shaderLanguage";

function _GetComponentCount(value: PropertyType): number {
    if (typeof value === "number") {
        return 1;
    }
    if (value instanceof Vector2) {
        return 2;
    }
    if (value instanceof Vector3 || value instanceof Color3) {
        return 3;
    }
    if (value instanceof Vector4 || value instanceof Color4) {
        return 4;
    }

    throw new Error("Unsupported OpenPBR property type.");
}

/**
 * Reads the serialized value of an OpenPBR property: a number, or the array of a vector or color.
 * @param defaultValue defines the default value of the property, which gives its type
 * @param serialized defines the serialized value
 * @returns the value, or null if the serialized value is missing or is not made of finite numbers of the property's count
 */
function _ParsePropertyValue(defaultValue: PropertyType, serialized: unknown): Nullable<PropertyType> {
    if (typeof defaultValue === "number") {
        return Number.isFinite(serialized) ? (serialized as number) : null;
    }
    const count = _GetComponentCount(defaultValue);
    if (!Array.isArray(serialized) || serialized.length < count || !serialized.slice(0, count).every(Number.isFinite)) {
        return null;
    }
    if (defaultValue instanceof Vector2) {
        return Vector2.FromArray(serialized);
    }
    if (defaultValue instanceof Vector3) {
        return Vector3.FromArray(serialized);
    }
    if (defaultValue instanceof Vector4) {
        return Vector4.FromArray(serialized);
    }
    return defaultValue instanceof Color4 ? Color4.FromArray(serialized) : Color3.FromArray(serialized);
}

/**
 * Whether Texture.Parse can rebuild a serialized texture. It rebuilds a render target from the size that
 * RenderTargetTexture.serialize writes, or from its baked pixels. A ProceduralTexture without a parser of its own,
 * such as those the glTF loader generates with the texture processor, serializes as a render target with neither,
 * and parsing it would throw while constructing a render target without a size.
 * @param serialized defines the serialized texture
 * @returns true if the texture can be parsed
 */
function _IsTextureParsable(serialized: any): boolean {
    return !serialized.isRenderTarget || !!serialized.customType || serialized.renderTargetSize !== undefined || !!serialized.base64String;
}

/**
 * Whether Texture.Parse recreates a texture from its serialized form. This follows the branches of Texture.Parse, in
 * its order, and must be kept in step with it:
 * - a customType is parsed by that class, and a cube texture by CubeTexture.Parse;
 * - a render target, mirror or not, is recreated from its size, or loaded from its baked pixels (_IsTextureParsable);
 * - a video texture is loaded from its source or URL, when that is a URL and not a video element;
 * - baked pixels (base64String) are loaded as such;
 * - otherwise it loads the image from the serialized data: URI or from the name, or reuses the image of
 *   internalTextureUniqueId. The name is a URL only for a texture that loaded its image from it, or will (deferred):
 *   one made around an image it didn't load, such as a multi render target or geometry buffer attachment, a depth
 *   texture, a dynamic texture without a canvas or an element texture, only has a label there, which would load an
 *   image that never becomes ready. This is decided from the texture rather than its serialized form, which doesn't
 *   say where the image came from: a data: URI, for instance, keeps its data in the name and clears its url.
 * @param texture defines the texture
 * @param serialized defines its serialized form
 * @returns true if Texture.Parse recreates the texture
 */
function _IsTextureRecreatable(texture: BaseTexture, serialized: any): boolean {
    if (serialized.customType || (serialized.isCube && !serialized.isRenderTarget)) {
        return true;
    }
    if (serialized.isRenderTarget) {
        return _IsTextureParsable(serialized);
    }
    if (serialized.isVideo) {
        return typeof (serialized.src ?? serialized.url) === "string";
    }
    if (serialized.base64String || serialized.internalTextureUniqueId !== undefined) {
        return true;
    }
    const image = texture.getInternalTexture();
    return !!serialized.name && (image ? image.source === InternalTextureSource.Url : texture.delayLoadState === Constants.DELAYLOADSTATE_NOTLOADED);
}

/**
 * Serializes a texture of an OpenPBR input, if Parse can recreate it from its serialized form. A material clone shares
 * the textures it can't copy, but serialization can't, so it leaves them out and the parsed input has no texture.
 * @param texture defines the texture
 * @returns the serialized texture, or undefined if there is none or it could not be recreated
 */
function _SerializeTexture(texture: Nullable<BaseTexture>): any {
    const serialized = texture?.serialize();
    return serialized && _IsTextureRecreatable(texture!, serialized) ? serialized : undefined;
}

/**
 * Parses a texture of an OpenPBR input. A texture that can't be parsed is left out with a warning, so that it doesn't
 * prevent the material, and the scene it belongs to, from loading.
 * @param serialized defines the serialized texture
 * @param scene defines the scene the texture belongs to
 * @param rootUrl defines the root URL of the texture
 * @returns the texture, or null if there is none or it could not be parsed
 */
function _ParseTexture(serialized: any, scene: Scene, rootUrl: string): Nullable<BaseTexture> {
    if (!serialized) {
        return null;
    }
    if (_IsTextureParsable(serialized)) {
        try {
            return Texture.Parse(serialized, scene, rootUrl);
        } catch (e) {
            Logger.Warn(`OpenPBRMaterial: the texture "${serialized.name}" could not be parsed: ${e}`);
            return null;
        }
    }
    Logger.Warn(`OpenPBRMaterial: the texture "${serialized.name}" is a render target serialized without its size or pixels, so it can't be parsed.`);
    return null;
}

/**
 * Whether a texture is a DynamicTexture or a subclass of one, such as the GUI's AdvancedDynamicTexture.
 * Subclasses can return their own class name, so this checks the class name each class in the chain declares.
 * Comparing names avoids importing DynamicTexture, which this module does not otherwise depend on.
 * @param texture defines the texture to check
 * @returns true if the texture is a DynamicTexture
 */
function _IsDynamicTexture(texture: BaseTexture): boolean {
    for (let proto = Object.getPrototypeOf(texture); proto; proto = Object.getPrototypeOf(proto)) {
        if (Object.prototype.hasOwnProperty.call(proto, "getClassName") && proto.getClassName.call(texture) === "DynamicTexture") {
            return true;
        }
    }
    return false;
}

class Uniform {
    public name: string;
    public numComponents: number;
    public linkedProperties: { [name: string]: Property<PropertyType> } = {};
    /**
     * Cached key of the first entry of `linkedProperties`, set when the first
     * property is linked. Used by the per-frame bind loop to avoid an
     * `Object.keys(linkedProperties)[0]` allocation when reading scalar
     * uniforms.
     */
    public firstLinkedKey: string = "";
    /**
     * Optional define name. If set, the per-frame bind loop will skip pushing
     * this uniform to the UBO unless `defines[requiredDefine]` is true. The
     * UBO slot still exists in the layout; only the per-frame update is
     * skipped, which is safe because the shader only reads these uniforms
     * inside the same #ifdef block.
     */
    public requiredDefine?: string;
    public populateVectorFromLinkedProperties(vector: Vector4 | Vector3 | Vector2): void {
        const destinationSize = _GetComponentCount(vector);
        for (const propKey in this.linkedProperties) {
            const prop = this.linkedProperties[propKey];
            const sourceSize = prop.numComponents;
            if (destinationSize < sourceSize || prop.targetUniformComponentOffset > destinationSize - sourceSize) {
                if (sourceSize == 1) {
                    Logger.Error(`Float property ${prop.name} has an offset that is too large.`);
                } else {
                    Logger.Error(`Vector${sourceSize} property ${prop.name} won't fit in Vector${destinationSize} or has an offset that is too large.`);
                }
                return;
            }
            if (typeof prop.value === "number") {
                Uniform._tmpArray[prop.targetUniformComponentOffset] = prop.value;
            } else {
                prop.value.toArray(Uniform._tmpArray, prop.targetUniformComponentOffset);
            }
        }
        vector.fromArray(Uniform._tmpArray);
    }
    public constructor(name: string, componentNum: number) {
        this.name = name;
        this.numComponents = componentNum;
    }
    private static _tmpArray: number[] = [0, 0, 0, 0];
}

type PropertyType = Vector2 | Vector3 | Vector4 | number | Color3 | Color4;

/**
 * Defines a property for the OpenPBRMaterial.
 */
class Property<T extends PropertyType> {
    public name: string;
    public targetUniformName: string;
    public defaultValue: T;
    public value: T;
    // public includeAlphaFromProp: string = "";

    /**
     * If not given a type, there will be no uniform defined for this property and
     * it will be assumed that the value will be packed into the already existing "uniformName" uniform.
     */
    public targetUniformComponentNum: number = 4; // Default to vec4
    public targetUniformComponentOffset: number = 0;
    /**
     * Optional define name. If set, the per-frame bind loop will skip pushing
     * the owning uniform to the UBO unless this define is active. All
     * properties packed into the same uniform must share the same
     * `requiredDefine` (or none of them must set it) for the gating to apply.
     */
    public requiredDefine?: string;

    /**
     * Creates a new Property instance.
     * @param name The name of the property in the shader
     * @param defaultValue The default value of the property
     * @param targetUniformName The name of the property in the shader uniform block
     * @param targetUniformComponentNum The number of components in the target uniform. All properties that are
     * packed into the same uniform must agree on the size of the target uniform.
     * @param targetUniformComponentOffset The offset in the uniform where this property will be packed.
     * @param requiredDefine Optional define name. When provided, the per-frame
     *  bind loop will skip pushing the owning uniform to the UBO unless
     *  `defines[requiredDefine]` is true.
     */
    constructor(name: string, defaultValue: T, targetUniformName: string, targetUniformComponentNum: number, targetUniformComponentOffset: number = 0, requiredDefine?: string) {
        this.name = name;
        this.targetUniformName = targetUniformName;
        this.defaultValue = defaultValue;
        this.value = defaultValue;
        this.targetUniformComponentNum = targetUniformComponentNum;
        this.targetUniformComponentOffset = targetUniformComponentOffset;
        this.requiredDefine = requiredDefine;
    }

    /**
     * Returns the number of components of the property based on its default value type.
     */
    public get numComponents(): number {
        if (typeof this.defaultValue === "number") {
            return 1;
        }
        return _GetComponentCount(this.defaultValue);
    }
}

class Sampler {
    public name: string;
    public value: Nullable<BaseTexture> = null; // Texture value, default to null
    public samplerPrefix: string = ""; // The name of the sampler in the shader
    public textureDefine: string = ""; // The define used in the shader for this sampler

    /**
     * The name of the sampler used in the shader.
     * If this naming changes, we'll also need to change:
     * - samplerFragmentDeclaration.fx
     * - openpbr.fragment.fx
     */
    public get samplerName(): string {
        return this.samplerPrefix + "Sampler";
    }
    /**
     * The name of the sampler info used in the shader.
     * If this naming changes, we'll also need to change:
     * - openpbr.vertex.fx
     * - openpbr.fragment.fx
     */
    public get samplerInfoName(): string {
        return "v" + this.samplerPrefix.charAt(0).toUpperCase() + this.samplerPrefix.slice(1) + "Infos";
    }
    /**
     * The name of the matrix used for this sampler in the shader.
     * If this naming changes, we'll also need to change:
     * - materialHelper.functions.BindTextureMatrix
     * - samplerVertexImplementation.fx
     * - openpbr.fragment.fx
     */
    public get samplerMatrixName(): string {
        return this.samplerPrefix + "Matrix";
    }
    /**
     * Creates a new Sampler instance.
     * @param name The name of the texture property
     * @param samplerPrefix The prefix used for the name of the sampler in the shader
     * @param textureDefine The define used in the shader for this sampler
     */
    constructor(name: string, samplerPrefix: string, textureDefine: string) {
        this.name = name;
        this.samplerPrefix = samplerPrefix;
        this.textureDefine = textureDefine;
    }
}

class OpenPBRMaterialDefinesBase extends PrepassDefinesMixin(UVDefinesMixin(MaterialDefines)) {}

class OpenPBRMaterialDefinesWithEnvLighting extends EnvironmentLightingDefinesMixin(OpenPBRMaterialDefinesBase) {}

/**
 * Manages the defines for the PBR Material.
 * @internal
 */
export class OpenPBRMaterialDefines extends ImageProcessingDefinesMixin(OpenPBRMaterialDefinesWithEnvLighting) {
    /** @internal Samplers that are not exposed by getActiveTextures. */
    public _lightBudgetExtraSamplers = 0;
    /** @internal Whether the emission coat had textures to sample (_samplesEmissionCoatTextures) when the defines were prepared. */
    public _emissionCoatTexturesSampled = false;

    public NUM_SAMPLES = "0";
    public REALTIME_FILTERING = false;
    public IBL_CDF_FILTERING = false;
    public LIGHTCOUNT = 0;
    public VERTEXCOLOR = false;

    public BAKED_VERTEX_ANIMATION_TEXTURE = false;

    public VERTEXALPHA = false;
    public ALPHATEST = false;
    public DEPTHPREPASS = false;
    public ALPHABLEND = false;
    public ALPHA_FROM_BASE_COLOR_TEXTURE = false;
    public TRANSPARENCY_MODE_BLENDS = false;
    public ALPHATESTVALUE = "0.5";
    public PREMULTIPLYALPHA = false;

    public REFLECTIVITY_GAMMA = false;
    public REFLECTIVITYDIRECTUV = 0;
    public SPECULARTERM = false;

    public LODBASEDMICROSFURACE = true;
    public IESLIGHTTEXTURELOD = false;

    public SPECULAR_ROUGHNESS_FROM_METALNESS_TEXTURE_GREEN = false;
    public BASE_METALNESS_FROM_METALNESS_TEXTURE_BLUE = false;
    public AOSTOREINMETALMAPRED = false;
    public SPECULAR_WEIGHT_IN_ALPHA = false;
    public SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE = false;
    public SPECULAR_ROUGHNESS_ANISOTROPY_FROM_TANGENT_TEXTURE = false;
    public COAT_ROUGHNESS_FROM_GREEN_CHANNEL = false;
    public COAT_ROUGHNESS_ANISOTROPY_FROM_TANGENT_TEXTURE = false;
    public USE_GLTF_STYLE_ANISOTROPY = false;
    public THIN_FILM_THICKNESS_FROM_THIN_FILM_TEXTURE = false;
    public FUZZ_ROUGHNESS_FROM_TEXTURE_ALPHA = false;
    public SUBSURFACE_WEIGHT_FROM_TEXTURE_ALPHA = false;
    public GEOMETRY_THICKNESS_FROM_GREEN_CHANNEL = false;
    public GEOMETRY_OPACITY_FROM_TEXTURE_ALPHA = false;
    public EMISSION_COAT = false;

    public ENVIRONMENTBRDF = false;
    public ENVIRONMENTBRDF_RGBD = false;
    public FUZZENVIRONMENTBRDF = false;

    public NORMAL = false;
    public TANGENT = false;
    public OBJECTSPACE_NORMALMAP = false;
    public GEOMETRY_NORMAL_TWOCHANNEL = false;
    public GEOMETRY_COAT_NORMAL_TWOCHANNEL = false;
    public PARALLAX = false;
    public PARALLAX_RHS = false;
    public PARALLAXOCCLUSION = false;
    public NORMALXYSCALE = true;
    /**
     * Enables anisotropic logic. Still needed because it's used in pbrHelperFunctions
     */
    public ANISOTROPIC = false;
    /**
     * Tells the shader to use OpenPBR's anisotropic roughness remapping
     */
    public ANISOTROPIC_OPENPBR = true;
    /**
     * Tells the shader to apply anisotropy to the base layer
     */
    public ANISOTROPIC_BASE = false;
    /**
     * Tells the shader to apply anisotropy to the coat layer
     */
    public ANISOTROPIC_COAT = false;

    /**
     * Number of samples to use for the fuzz IBL lighting calculations
     */
    public FUZZ_IBL_SAMPLES = 6;

    /**
     * Enables the 4-tap rotated-grid kernel for refractive background blur.
     * When false, a single dithered sample is used instead.
     */
    public REFRACTION_HIGH_QUALITY_BLUR = false;

    /**
     * Tells the shader to enable the fuzz layer
     */
    public FUZZ = false;

    /**
     * Tells the shader to enable the thin film layer
     */
    public THIN_FILM = false;

    /**
     * Tells the shader to enable the legacy iridescence code
     * Iridescence is the name of thin film interference in the PBR material.
     */
    public IRIDESCENCE = false;

    /**
     * Tells the shader to enable dispersion in refraction
     */
    public DISPERSION = false;

    /**
     * Enables subsurface scattering
     */
    public SCATTERING = false;

    /**
     * Enables the use of screen-space irradiance texture for scattering
     */
    public USE_IRRADIANCE_TEXTURE_FOR_SCATTERING = false;

    /**
     * Number of samples used by the screen-space SSS convolution kernel.
     */
    public SSS_SAMPLE_COUNT = 16;

    /**
     * Indicates that the irradiance texture is from the legacy GeometryBufferRenderer.
     * We use this to handle direct lights which don't render in the legacy GBuffer irradiance.
     */
    public USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER = false;

    /**
     * Indicates that the irradiance texture is from a geometry buffer holding the view of each eye (multiview): each eye convolves its own
     */
    public USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS = false;

    /**
     * Enables transmission slab
     */
    public TRANSMISSION_SLAB = false;

    /**
     * Enables transmission slab with volume
     */
    public TRANSMISSION_SLAB_VOLUME = false;

    /**
     * Enables subsurface slab
     */
    public SUBSURFACE_SLAB = false;

    /**
     * Enables thin-walled geometry
     */
    public GEOMETRY_THIN_WALLED = false;

    /**
     * Refraction of the 2D background texture. Might include the rest of the scene or just the background.
     */
    public REFRACTED_BACKGROUND = false;

    /**
     * The background texture holds the view of each eye in a layer (multiview).
     */
    public REFRACTED_BACKGROUND_EYE_LAYERS = false;

    /**
     * The layers of the background are sampled in high precision (a full float capture).
     */
    public REFRACTED_BACKGROUND_EYE_LAYERS_HIGHP = false;

    /**
     * Refraction of direct lights.
     */
    public REFRACTED_LIGHTS = false;

    /**
     * Refraction of the environment texture (IBL).
     */
    public REFRACTED_ENVIRONMENT = false;

    /**
     * Refraction of the environment texture with the Z axis flipped.
     * @deprecated The environment refraction now follows REFLECTIONMAP_OPPOSITEZ. This define is no longer set and stays false.
     */
    public REFRACTED_ENVIRONMENT_OPPOSITEZ = false;

    /**
     * Refraction of the environment texture parallax-corrected as a local cubemap.
     * @deprecated The environment refraction now follows REFLECTIONMAP_CUBIC and USE_LOCAL_REFLECTIONMAP_CUBIC. This define is no longer set and stays false.
     */
    public REFRACTED_ENVIRONMENT_LOCAL_CUBE = false;

    public RADIANCEOCCLUSION = false;
    public HORIZONOCCLUSION = false;

    public INSTANCES = false;
    public THIN_INSTANCES = false;
    public INSTANCESCOLOR = false;

    public NUM_BONE_INFLUENCERS = 0;
    public BonesPerMesh = 0;
    public BONETEXTURE = false;
    public BONES_VELOCITY_ENABLED = false;

    public NONUNIFORMSCALING = false;

    public MORPHTARGETS = false;
    public MORPHTARGETS_POSITION = false;
    public MORPHTARGETS_NORMAL = false;
    public MORPHTARGETS_TANGENT = false;
    public MORPHTARGETS_UV = false;
    public MORPHTARGETS_UV2 = false;
    public MORPHTARGETS_COLOR = false;
    public MORPHTARGETTEXTURE_HASPOSITIONS = false;
    public MORPHTARGETTEXTURE_HASNORMALS = false;
    public MORPHTARGETTEXTURE_HASTANGENTS = false;
    public MORPHTARGETTEXTURE_HASUVS = false;
    public MORPHTARGETTEXTURE_HASUV2S = false;
    public MORPHTARGETTEXTURE_HASCOLORS = false;
    public NUM_MORPH_INFLUENCERS = 0;
    public MORPHTARGETS_TEXTURE = false;

    public USEPHYSICALLIGHTFALLOFF = false;
    public USEGLTFLIGHTFALLOFF = false;
    public TWOSIDEDLIGHTING = false;
    public MIRRORED = false;
    public SHADOWFLOAT = false;
    public CLIPPLANE = false;
    public CLIPPLANE2 = false;
    public CLIPPLANE3 = false;
    public CLIPPLANE4 = false;
    public CLIPPLANE5 = false;
    public CLIPPLANE6 = false;
    public POINTSIZE = false;
    public FOG = false;
    public LOGARITHMICDEPTH = false;
    public MULTIVIEW = false;
    public CAMERA_ORTHOGRAPHIC = false;
    public CAMERA_PERSPECTIVE = false;
    public AREALIGHTSUPPORTED = true;

    public FORCENORMALFORWARD = false;

    public SPECULARAA = false;

    public UNLIT = false;

    public DECAL_AFTER_DETAIL = false;

    public TEXTURE_REPETITION_MODE = 0;

    public DEBUGMODE = 0;
    public USE_VERTEX_PULLING = false;
    public VERTEX_PULLING_USE_INDEX_BUFFER = false;
    public VERTEX_PULLING_INDEX_BUFFER_32BITS = false;
    public RIGHT_HANDED = false;

    public CLUSTLIGHT_SLICES = 0;
    public CLUSTLIGHT_BATCH = 0;

    // BRDF defines
    BRDF_V_HEIGHT_CORRELATED = true;
    MS_BRDF_ENERGY_CONSERVATION = true;
    SPHERICAL_HARMONICS = true;
    SPECULAR_GLOSSINESS_ENERGY_CONSERVATION = true;
    MIX_IBL_RADIANCE_WITH_IRRADIANCE = true;
    LEGACY_SPECULAR_ENERGY_CONSERVATION = false;
    BASE_DIFFUSE_MODEL = Constants.MATERIAL_DIFFUSE_MODEL_E_OREN_NAYAR;
    DIELECTRIC_SPECULAR_MODEL = Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
    CONDUCTOR_SPECULAR_MODEL = Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;

    /**
     * Initializes the PBR Material defines.
     * @param externalProperties The external properties
     */
    constructor(externalProperties?: { [name: string]: { type: string; default: any } }) {
        super(externalProperties);
        this.rebuild();
    }

    /**
     * Resets the PBR Material defines.
     */
    public override reset(): void {
        super.reset();
        this.ALPHATESTVALUE = "0.5";
        this.NORMALXYSCALE = true;
    }
}

function UsesBlueNoiseSampler(defines: OpenPBRMaterialDefines): boolean {
    return defines.ANISOTROPIC || defines.FUZZ || defines.REFRACTED_BACKGROUND || defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING;
}

/**
 * Tells whether an effect samples the blue noise texture, as UsesBlueNoiseSampler tells for defines. The effect drawing can be
 * the previous variant while the next one compiles.
 * @param effect the effect
 * @returns true if the effect samples the blue noise texture
 */
function EffectUsesBlueNoiseSampler(effect: Nullable<Effect>): boolean {
    return (
        EffectHasDefine(effect, "ANISOTROPIC") ||
        EffectHasDefine(effect, "FUZZ") ||
        EffectHasDefine(effect, "REFRACTED_BACKGROUND") ||
        EffectHasDefine(effect, "USE_IRRADIANCE_TEXTURE_FOR_SCATTERING")
    );
}

class OpenPBRMaterialBase extends ImageProcessingMixin(PushMaterial) {}
/**
 * A Physically based material that follows the specification of OpenPBR.
 *
 * For more information, please refer to the documentation :
 * https://academysoftwarefoundation.github.io/OpenPBR/index.html
 */
export class OpenPBRMaterial extends OpenPBRMaterialBase {
    /**
     * Base Weight is a multiplier on the diffuse and metal lobes.
     * See OpenPBR's specs for base_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseWeight: Property<number> = new Property<number>("base_weight", 1, "vBaseWeight", 1);

    /**
     * Base Weight is a multiplier on the diffuse and metal lobes.
     * See OpenPBR's specs for base_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseWeightTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseWeightTexture: Sampler = new Sampler("base_weight", "baseWeight", "BASE_WEIGHT");

    /**
     * Color of the base diffuse lobe.
     * See OpenPBR's specs for base_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseColor: Property<Color3> = new Property<Color3>("base_color", Color3.White(), "vBaseColor", 4);

    /**
     * Base Color Texture property.
     * See OpenPBR's specs for base_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseColorTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseColorTexture: Sampler = new Sampler("base_color", "baseColor", "BASE_COLOR");

    /**
     * Roughness of the diffuse lobe.
     * See OpenPBR's specs for base_diffuse_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseDiffuseRoughness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseDiffuseRoughness: Property<number> = new Property<number>("base_diffuse_roughness", 0, "vBaseDiffuseRoughness", 1);

    /**
     * Roughness texture of the diffuse lobe.
     * See OpenPBR's specs for base_diffuse_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseDiffuseRoughnessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseDiffuseRoughnessTexture: Sampler = new Sampler("base_diffuse_roughness", "baseDiffuseRoughness", "BASE_DIFFUSE_ROUGHNESS");

    /**
     * Metalness of the base lobe.
     * See OpenPBR's specs for base_metalness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseMetalness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseMetalness: Property<number> = new Property<number>("base_metalness", 0, "vReflectanceInfo", 4, 0);

    /**
     * Metalness texture.
     * See OpenPBR's specs for base_metalness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor baseMetalnessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _baseMetalnessTexture: Sampler = new Sampler("base_metalness", "baseMetalness", "BASE_METALNESS");

    /**
     * Weight of the specular lobe.
     * See OpenPBR's specs for specular_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularWeight: Property<number> = new Property<number>("specular_weight", 1, "vReflectanceInfo", 4, 3);

    /**
     * Weight texture of the specular lobe, read from its red channel unless a loader selects alpha.
     * See OpenPBR's specs for specular_weight
     * The glTF loader can instead read the weight from the alpha channel of specularColorTexture, when both use the
     * same texture. This then returns null, but assigning null still clears that weight. If specularColorTexture is
     * then replaced or removed, its previous texture becomes this texture, still read from alpha, and stays in use.
     */
    public get specularWeightTexture(): Nullable<BaseTexture> {
        // Material plugins can read this while the base class constructor runs, before the sampler exists.
        return this._specularWeightTexture?.value ?? null;
    }
    public set specularWeightTexture(value: Nullable<BaseTexture>) {
        // Assigning null also clears a weight read from the alpha channel of the specular color texture.
        if (this._specularWeightTexture.value === value && !this._useSpecularWeightFromSpecularColorTexture) {
            // The texture is unchanged, but _setSpecularWeightTextureFromAlpha can still select its alpha channel.
            if (value && value === this._specularWeightTextureFromAlpha) {
                this._specularWeightTextureFromAlpha = null;
                if (!this._useSpecularWeightFromAlpha) {
                    this._useSpecularWeightFromAlpha = true;
                    this._markAllSubMeshesAsTexturesDirty();
                }
            }
            return;
        }
        this._specularWeightTexture.value = value;
        this._onSpecularWeightTextureChanged();
    }
    private _specularWeightTexture: Sampler = new Sampler("specular_weight", "specularWeight", "SPECULAR_WEIGHT");

    /**
     * Color of the specular lobe.
     * See OpenPBR's specs for specular_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularColor: Property<Color3> = new Property<Color3>("specular_color", Color3.White(), "vSpecularColor", 4);

    /**
     * Specular Color Texture property.
     * See OpenPBR's specs for specular_color
     * When the specular weight is read from the alpha channel of this texture, as the glTF loader does when both use
     * the same texture, replacing or removing it does not release the previous texture: it becomes
     * specularWeightTexture and the weight is still read from its alpha channel. Assign null to specularWeightTexture
     * to stop using it, for instance before disposing of it.
     */
    public get specularColorTexture(): Nullable<BaseTexture> {
        // Material plugins can read this while the base class constructor runs, before the sampler exists.
        return this._specularColorTexture?.value ?? null;
    }
    public set specularColorTexture(value: Nullable<BaseTexture>) {
        const previous = this._specularColorTexture.value;
        if (previous === value) {
            return;
        }
        this._specularColorTexture.value = value;
        this._onSpecularColorTextureChanged(previous);
    }
    private _specularColorTexture: Sampler = new Sampler("specular_color", "specularColor", "SPECULAR_COLOR");

    /**
     * Roughness of the specular lobe.
     * See OpenPBR's specs for specular_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularRoughness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularRoughness: Property<number> = new Property<number>("specular_roughness", 0.3, "vReflectanceInfo", 4, 1);

    /**
     * Roughness texture of the specular lobe.
     * See OpenPBR's specs for specular_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularRoughnessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularRoughnessTexture: Sampler = new Sampler("specular_roughness", "specularRoughness", "SPECULAR_ROUGHNESS");

    /**
     * Anisotropic roughness of the specular lobe.
     * See OpenPBR's specs for specular_roughness_anisotropy
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularRoughnessAnisotropy: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularRoughnessAnisotropy: Property<number> = new Property<number>("specular_roughness_anisotropy", 0, "vSpecularAnisotropy", 3, 2);

    /**
     * Anisotropic Roughness texture.
     * See OpenPBR's specs for specular_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularRoughnessAnisotropyTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularRoughnessAnisotropyTexture: Sampler = new Sampler("specular_roughness_anisotropy", "specularRoughnessAnisotropy", "SPECULAR_ROUGHNESS_ANISOTROPY");

    /**
     * IOR of the specular lobe.
     * See OpenPBR's specs for specular_ior
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor specularIor: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _specularIor: Property<number> = new Property<number>("specular_ior", 1.5, "vReflectanceInfo", 4, 2);

    /**
     * Transmission weight of the surface.
     * See OpenPBR's specs for transmission_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionWeight: Property<number> = new Property<number>("transmission_weight", 0.0, "vTransmissionWeight", 1);

    /**
     * Transmission weight texture.
     * See OpenPBR's specs for transmission_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionWeightTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionWeightTexture: Sampler = new Sampler("transmission_weight", "transmissionWeight", "TRANSMISSION_WEIGHT");

    /**
     * Transmission color of the surface.
     * See OpenPBR's specs for transmission_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionColor: Property<Color3> = new Property<Color3>("transmission_color", Color3.White(), "vTransmissionColor", 3, 0);

    /**
     * Transmission color texture.
     * See OpenPBR's specs for transmission_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionColorTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionColorTexture: Sampler = new Sampler("transmission_color", "transmissionColor", "TRANSMISSION_COLOR");

    /**
     * Transmission depth of the volume
     * See OpenPBR's specs for transmission_depth
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionDepth: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionDepth: Property<number> = new Property<number>("transmission_depth", 0.0, "vTransmissionDepth", 1, 0);

    /**
     * Transmission depth texture.
     * See OpenPBR's specs for transmission_depth
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionDepthTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionDepthTexture: Sampler = new Sampler("transmission_depth", "transmissionDepth", "TRANSMISSION_DEPTH");

    /**
     * Transmission scatter of the surface.
     * See OpenPBR's specs for transmission_scatter
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionScatter: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionScatter: Property<Color3> = new Property<Color3>("transmission_scatter", Color3.Black(), "vTransmissionScatter", 3, 0);

    /**
     * Transmission scatter texture.
     * See OpenPBR's specs for transmission_scatter
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionScatterTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionScatterTexture: Sampler = new Sampler("transmission_scatter", "transmissionScatter", "TRANSMISSION_SCATTER");

    /**
     * Transmission scatter anisotropy
     * See OpenPBR's specs for transmission_scatter_anisotropy
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionScatterAnisotropy: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionScatterAnisotropy: Property<number> = new Property<number>("transmission_scatter_anisotropy", 0.0, "vTransmissionScatterAnisotropy", 1, 0);

    /**
     * Transmission Dispersion Scale factor.
     * See OpenPBR's specs for transmission_dispersion_scale
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionDispersionScale: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionDispersionScale: Property<number> = new Property<number>("transmission_dispersion_scale", 0.0, "vTransmissionDispersionScale", 1, 0);

    /**
     * Transmission Dispersion Scale texture.
     * See OpenPBR's specs for transmission_dispersion_scale
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionDispersionScaleTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionDispersionScaleTexture: Sampler = new Sampler("transmission_dispersion_scale", "transmissionDispersionScale", "TRANSMISSION_DISPERSION_SCALE");

    /**
     * Transmission Dispersion Abbe number.
     * See OpenPBR's specs for transmission_dispersion_abbe_number
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor transmissionDispersionAbbeNumber: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _transmissionDispersionAbbeNumber: Property<number> = new Property<number>("transmission_dispersion_abbe_number", 20.0, "vTransmissionDispersionAbbeNumber", 1, 0);

    /**
     * Defines the amount of subsurface scattering on the surface.
     * See OpenPBR's specs for subsurface_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceWeight: Property<number> = new Property<number>("subsurface_weight", 0.0, "vSubsurfaceWeight", 1, 0, "SUBSURFACE_SLAB");

    /**
     * Subsurface weight texture.
     * See OpenPBR's specs for subsurface_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceWeightTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceWeightTexture: Sampler = new Sampler("subsurface_weight", "subsurfaceWeight", "SUBSURFACE_WEIGHT");

    /**
     * Defines the color of the subsurface scattering in the volume.
     * See OpenPBR's specs for subsurface_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceColor: Property<Color3> = new Property<Color3>("subsurface_color", new Color3(0.8, 0.8, 0.8), "vSubsurfaceColor", 3, 0, "SUBSURFACE_SLAB");

    /**
     * Subsurface color texture.
     * See OpenPBR's specs for subsurface_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceColorTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceColorTexture: Sampler = new Sampler("subsurface_color", "subsurfaceColor", "SUBSURFACE_COLOR");

    /**
     * Defines the radius of the subsurface scattering in the volume.
     * See OpenPBR's specs for subsurface_radius
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceRadius: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceRadius: Property<number> = new Property<number>("subsurface_radius", 0.1, "vSubsurfaceRadius", 1, 0, "SUBSURFACE_SLAB");

    /**
     * Defines the scale factor applied to the subsurface radius.
     * See OpenPBR's specs for subsurface_radius_scale
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceRadiusScale: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceRadiusScale: Property<Color3> = new Property<Color3>("subsurface_radius_scale", new Color3(1, 0.5, 0.25), "vSubsurfaceRadiusScale", 3, 0, "SUBSURFACE_SLAB");

    /**
     * Subsurface radius scale texture.
     * See OpenPBR's specs for subsurface_radius_scale
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceRadiusScaleTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceRadiusScaleTexture: Sampler = new Sampler("subsurface_radius_scale", "subsurfaceRadiusScale", "SUBSURFACE_RADIUS_SCALE");

    /**
     * Defines the anisotropy of the subsurface scattering in the volume.
     * See OpenPBR's specs for subsurface_scatter_anisotropy
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor subsurfaceScatterAnisotropy: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _subsurfaceScatterAnisotropy: Property<number> = new Property<number>("subsurface_scatter_anisotropy", 0.0, "vSubsurfaceScatterAnisotropy", 1, 0, "SUBSURFACE_SLAB");

    /**
     * Defines the amount of clear coat on the surface.
     * See OpenPBR's specs for coat_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatWeight: Property<number> = new Property<number>("coat_weight", 0.0, "vCoatWeight", 1, 0);

    /**
     * Coat weight texture.
     * See OpenPBR's specs for coat_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatWeightTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatWeightTexture: Sampler = new Sampler("coat_weight", "coatWeight", "COAT_WEIGHT");

    /**
     * Defines the color of the clear coat on the surface.
     * See OpenPBR's specs for coat_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatColor: Property<Color3> = new Property<Color3>("coat_color", Color3.White(), "vCoatColor", 3, 0);

    /**
     * Color texture of the clear coat.
     * See OpenPBR's specs for coat_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatColorTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatColorTexture: Sampler = new Sampler("coat_color", "coatColor", "COAT_COLOR");

    /**
     * Defines the roughness of the clear coat on the surface.
     * See OpenPBR's specs for coat_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatRoughness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatRoughness: Property<number> = new Property<number>("coat_roughness", 0.0, "vCoatRoughness", 1, 0);

    /**
     * Roughness texture of the clear coat.
     * See OpenPBR's specs for coat_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatRoughnessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatRoughnessTexture: Sampler = new Sampler("coat_roughness", "coatRoughness", "COAT_ROUGHNESS");

    /**
     * Defines the anisotropy of the clear coat on the surface.
     * See OpenPBR's specs for coat_roughness_anisotropy
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatRoughnessAnisotropy: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatRoughnessAnisotropy: Property<number> = new Property<number>("coat_roughness_anisotropy", 0, "vCoatRoughnessAnisotropy", 1);

    /**
     * Anisotropic Roughness texture of the clear coat.
     * See OpenPBR's specs for coat_roughness_anisotropy
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatRoughnessAnisotropyTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatRoughnessAnisotropyTexture: Sampler = new Sampler("coat_roughness_anisotropy", "coatRoughnessAnisotropy", "COAT_ROUGHNESS_ANISOTROPY");

    /**
     * Defines the IOR of the clear coat on the surface.
     * See OpenPBR's specs for coat_ior
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatIor: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatIor: Property<number> = new Property<number>("coat_ior", 1.5, "vCoatIor", 1, 0);

    /**
     * Defines the amount that interreflections within the coat allow the underlying surface
     * to be darkened. A value of 1.0 means that the physically correct amount of darkening
     * is applied, while a value of 0.0 means that no darkening is applied.
     * See OpenPBR's specs for coat_darkening
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatDarkening: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatDarkening: Property<number> = new Property<number>("coat_darkening", 1.0, "vCoatDarkening", 1, 0);

    /**
     * Defines the amount that interreflections within the coat allow the underlying surface
     * to be darkened. A value of 1.0 means that the physically correct amount of darkening
     * is applied, while a value of 0.0 means that no darkening is applied.
     * See OpenPBR's specs for coat_darkening
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor coatDarkeningTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _coatDarkeningTexture: Sampler = new Sampler("coat_darkening", "coatDarkening", "COAT_DARKENING");

    /**
     * Specifies whether the coat roughness is taken from the
     * same texture as the coat_weight.
     */
    public useCoatRoughnessFromWeightTexture: boolean = false;

    /**
     * Defines the weight of the fuzz layer on the surface.
     * See OpenPBR's specs for fuzz_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor fuzzWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _fuzzWeight: Property<number> = new Property<number>("fuzz_weight", 0.0, "vFuzzWeight", 1, 0);

    /**
     * Weight texture of the fuzz layer.
     * See OpenPBR's specs for fuzz_weight
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor fuzzWeightTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _fuzzWeightTexture: Sampler = new Sampler("fuzz_weight", "fuzzWeight", "FUZZ_WEIGHT");

    /**
     * Defines the color of the fuzz layer on the surface.
     * See OpenPBR's specs for fuzz_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor fuzzColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _fuzzColor: Property<Color3> = new Property<Color3>("fuzz_color", Color3.White(), "vFuzzColor", 3, 0);

    /**
     * Color texture of the fuzz layer.
     * See OpenPBR's specs for fuzz_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor fuzzColorTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _fuzzColorTexture: Sampler = new Sampler("fuzz_color", "fuzzColor", "FUZZ_COLOR");

    /**
     * Defines the roughness of the fuzz layer on the surface.
     * See OpenPBR's specs for fuzz_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor fuzzRoughness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _fuzzRoughness: Property<number> = new Property<number>("fuzz_roughness", 0.5, "vFuzzRoughness", 1, 0);

    /**
     * Roughness texture of the fuzz layer.
     * See OpenPBR's specs for fuzz_roughness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor fuzzRoughnessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _fuzzRoughnessTexture: Sampler = new Sampler("fuzz_roughness", "fuzzRoughness", "FUZZ_ROUGHNESS");

    /**
     * Defines whether the geometry is thin-walled (like a sheet of paper) or not.
     * See OpenPBR's specs for geometry_thin_walled
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryThinWalled: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryThinWalled: Property<number> = new Property<number>("geometry_thin_walled", 0, "vGeometryThinWalled", 1, 0);

    /**
     * Defines the normal of the material's geometry.
     * See OpenPBR's specs for geometry_normal
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryNormalTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryNormalTexture: Sampler = new Sampler("geometry_normal", "geometryNormal", "GEOMETRY_NORMAL");

    /**
     * Defines the tangent of the material's geometry. Used only for anisotropic reflections.
     * See OpenPBR's specs for geometry_tangent
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryTangent: Vector2;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryTangent: Property<Vector2> = new Property<Vector2>("geometry_tangent", new Vector2(1, 0), "vSpecularAnisotropy", 3, 0);

    /**
     * Defines the angle of the tangent of the material's geometry. Used only for anisotropic reflections.
     * See OpenPBR's specs for geometry_tangent
     */
    public get geometryTangentAngle(): number {
        return Math.atan2(this.geometryTangent.y, this.geometryTangent.x);
    }

    public set geometryTangentAngle(value: number) {
        this.geometryTangent = new Vector2(Math.cos(value), Math.sin(value));
    }

    /**
     * Defines the tangent of the material's geometry. Used only for anisotropic reflections.
     * See OpenPBR's specs for geometry_tangent
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryTangentTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryTangentTexture: Sampler = new Sampler("geometry_tangent", "geometryTangent", "GEOMETRY_TANGENT");

    /**
     * Defines the normal of the material's coat layer.
     * See OpenPBR's specs for geometry_coat_normal
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryCoatNormalTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryCoatNormalTexture: Sampler = new Sampler("geometry_coat_normal", "geometryCoatNormal", "GEOMETRY_COAT_NORMAL");

    /**
     * Defines the tangent of the material's coat layer. Used only for anisotropic reflections.
     * See OpenPBR's specs for geometry_coat_tangent
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryCoatTangent: Vector2;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryCoatTangent: Property<Vector2> = new Property<Vector2>("geometry_coat_tangent", new Vector2(1, 0), "vGeometryCoatTangent", 2, 0);

    /**
     * Defines the angle of the tangent of the material's coat layer.
     */
    public get geometryCoatTangentAngle(): number {
        return Math.atan2(this.geometryCoatTangent.y, this.geometryCoatTangent.x);
    }

    /**
     * Defines the angle of the tangent of the material's coat layer.
     */
    public set geometryCoatTangentAngle(value: number) {
        this.geometryCoatTangent = new Vector2(Math.cos(value), Math.sin(value));
    }

    /**
     * Defines the tangent of the material's coat layer. Used only for anisotropic reflections.
     * See OpenPBR's specs for geometry_coat_tangent
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryCoatTangentTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryCoatTangentTexture: Sampler = new Sampler("geometry_coat_tangent", "geometryCoatTangent", "GEOMETRY_COAT_TANGENT");

    /**
     * Defines the opacity of the material's geometry.
     * See OpenPBR's specs for geometry_opacity
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryOpacity: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryOpacity: Property<number> = new Property<number>("geometry_opacity", 1.0, "vBaseColor", 4, 3);

    /**
     * Defines the opacity texture of the material's geometry.
     * See OpenPBR's specs for geometry_opacity
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryOpacityTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryOpacityTexture: Sampler = new Sampler("geometry_opacity", "geometryOpacity", "GEOMETRY_OPACITY");

    /**
     * Defines the thickness of the material's geometry.
     * Not part of OpenPBR's specs but useful for rasterization approximations of volume.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryThickness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryThickness: Property<number> = new Property<number>("geometry_thickness", 1.0, "vGeometryThickness", 1, 0);

    /**
     * Defines the thickness of the material's geometry.
     * Not part of OpenPBR's specs but useful for rasterization approximations of volume.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor geometryThicknessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _geometryThicknessTexture: Sampler = new Sampler("geometry_thickness", "geometryThickness", "GEOMETRY_THICKNESS");

    /**
     * Defines the luminance of the material's emission.
     * See OpenPBR's specs for emission_luminance
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor emissionLuminance: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _emissionLuminance: Property<number> = new Property<number>("emission_luminance", 1.0, "vLightingIntensity", 4, 1);

    /**
     * Defines the color of the material's emission.
     * See OpenPBR's specs for emission_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor emissionColor: Color3;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _emissionColor: Property<Color3> = new Property<Color3>("emission_color", Color3.Black(), "vEmissionColor", 3);

    /**
     * Defines the texture of the material's emission color.
     * See OpenPBR's specs for emission_color
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor emissionColorTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _emissionColorTexture: Sampler = new Sampler("emission_color", "emissionColor", "EMISSION_COLOR");

    // The coat the emission lies under when _setEmissionCoat gives it one of its own.
    private _emissionCoatColor: Property<Color3> = new Property<Color3>("emission_coat_color", Color3.White(), "vEmissionCoat", 4, 0, "EMISSION_COAT");
    private _emissionCoatWeight: Property<number> = new Property<number>("emission_coat_weight", 0.0, "vEmissionCoat", 4, 3, "EMISSION_COAT");
    private _emissionCoatIor: Property<number> = new Property<number>("emission_coat_ior", 1.5, "vEmissionCoatIor", 1, 0, "EMISSION_COAT");
    // Its textures, which multiply its weight and color as the coat's own do, and its normal texture.
    private _emissionCoatWeightTexture: Sampler = new Sampler("emission_coat_weight", "emissionCoatWeight", "EMISSION_COAT_WEIGHT");
    private _emissionCoatColorTexture: Sampler = new Sampler("emission_coat_color", "emissionCoatColor", "EMISSION_COAT_COLOR");
    private _emissionCoatNormalTexture: Sampler = new Sampler("emission_coat_normal", "emissionCoatNormal", "EMISSION_COAT_NORMAL");
    // They are only sampled for an emission and in the texture units the lights leave (_prepareEmissionCoatTextureDefines), so
    // the loops over the samplers leave them out, and they are bound only for an effect that samples them. In the order they
    // take the units left.
    private readonly _emissionCoatSamplers = [this._emissionCoatWeightTexture, this._emissionCoatColorTexture, this._emissionCoatNormalTexture];
    // serialize and Parse write and read the emission coat on its own, only for a material that has one.
    private readonly _emissionCoatProperties: Property<PropertyType>[] = [this._emissionCoatColor, this._emissionCoatWeight, this._emissionCoatIor];

    /**
     * Defines the weight of the thin film layer on top of the base layer for iridescent effects.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor thinFilmWeight: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _thinFilmWeight: Property<number> = new Property<number>("thin_film_weight", 0.0, "vThinFilmWeight", 1, 0);

    /**
     * Thin film weight texture.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor thinFilmWeightTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _thinFilmWeightTexture: Sampler = new Sampler("thin_film_weight", "thinFilmWeight", "THIN_FILM_WEIGHT");

    /**
     * Defines the thickness of the thin film layer in μm. If thinFilmThicknessTexture is set, this is the maximum
     * thickness: the thickness when the texture's green channel times its level is 1 (see thinFilmThicknessMin).
     * See OpenPBR's specs for thin_film_thickness
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor thinFilmThickness: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _thinFilmThickness: Property<number> = new Property<number>("thin_film_thickness", 0.5, "vThinFilmThickness", 2, 0);

    /**
     * Defines the minimum thickness of the thin film layer in μm, used with thinFilmThicknessTexture. The thickness is
     * mix(thinFilmThicknessMin, thinFilmThickness, g * level), where g is the texture's green channel and level is the
     * texture's level, so this minimum applies where that factor is 0 and thinFilmThickness where it is 1.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor thinFilmThicknessMin: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _thinFilmThicknessMin: Property<number> = new Property<number>("thin_film_thickness_min", 0.0, "vThinFilmThickness", 2, 1);

    /**
     * Defines the thickness texture of the thin film layer. Its green channel, scaled by the texture's level, is the
     * factor that interpolates the thickness from thinFilmThicknessMin (0) to thinFilmThickness (1).
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor thinFilmThicknessTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _thinFilmThicknessTexture: Sampler = new Sampler("thin_film_thickness", "thinFilmThickness", "THIN_FILM_THICKNESS");

    /**
     * Defines the index of refraction of the thin film layer.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor thinFilmIor: number;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _thinFilmIor: Property<number> = new Property<number>("thin_film_ior", 1.4, "vThinFilmIor", 1, 0);

    /**
     * Defines the ambient occlusion texture.
     */
    @addAccessorsForMaterialProperty("_markAllSubMeshesAsTexturesDirty")
    accessor ambientOcclusionTexture: Nullable<BaseTexture>;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    private _ambientOcclusionTexture: Sampler = new Sampler("ambient_occlusion", "ambientOcclusion", "AMBIENT_OCCLUSION");

    /** SSS convolution uses 8 samples. */
    public static readonly SSS_QUALITY_LOW = 0;
    /** SSS convolution uses 16 samples (default). */
    public static readonly SSS_QUALITY_MEDIUM = 1;
    /** SSS convolution uses 32 samples. */
    public static readonly SSS_QUALITY_HIGH = 2;

    private _sssQuality: number = OpenPBRMaterial.SSS_QUALITY_MEDIUM;
    /**
     * Controls the sample count of the screen-space SSS convolution kernel.
     * Use the SSS_QUALITY_LOW / MEDIUM / HIGH constants (8 / 16 / 32 samples).
     * Higher quality reduces noise at the cost of GPU time. Default: MEDIUM.
     */
    public get sssQuality(): number {
        return this._sssQuality;
    }
    public set sssQuality(value: number) {
        if (this._sssQuality !== value) {
            this._sssQuality = value;
            this.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
        }
    }

    private _sssIrradianceTexture: Nullable<ThinTexture> = null;
    /**
     * Gets or sets the irradiance texture used for subsurface scattering.
     * With no explicit assignment, the getter resolves the current geometry buffer texture.
     * Accepts a {@link ThinTexture} so that an {@link InternalTexture} obtained from a frame graph
     * handle can be wrapped with `new ThinTexture(internalTexture)` and assigned directly.
     * Setting this property marks all sub-meshes as textures-dirty so the shader recompiles.
     */
    public get sssIrradianceTexture(): Nullable<ThinTexture> {
        return this._sssIrradianceTexture ?? this._getGBufferTexture(GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE);
    }
    public set sssIrradianceTexture(value: Nullable<ThinTexture>) {
        if (this._sssIrradianceTexture === value) {
            return;
        }
        this._sssIrradianceTexture = value;
        this._markAllSubMeshesAsTexturesDirty();
    }

    private _sssDepthTexture: Nullable<ThinTexture> = null;
    /**
     * Gets or sets the screen-space depth texture used for subsurface scattering.
     * With no explicit assignment, the getter resolves the current geometry buffer texture.
     * Accepts a {@link ThinTexture} so that an {@link InternalTexture} obtained from a frame graph
     * handle can be wrapped with `new ThinTexture(internalTexture)` and assigned directly.
     * Setting this property marks all sub-meshes as textures-dirty so the shader recompiles.
     */
    public get sssDepthTexture(): Nullable<ThinTexture> {
        return this._sssDepthTexture ?? this._getGBufferTexture(GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE);
    }
    public set sssDepthTexture(value: Nullable<ThinTexture>) {
        if (this._sssDepthTexture === value) {
            return;
        }
        this._sssDepthTexture = value;
        this._markAllSubMeshesAsTexturesDirty();
    }

    private _getGBufferTexture(type: number): Nullable<ThinTexture> {
        const renderer = this.getScene().geometryBufferRenderer;
        if (!renderer) {
            return null;
        }
        // A disabled output keeps its last index, which can now hold another output.
        const enabled = type === GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE ? renderer.enableIrradiance : renderer.enableScreenspaceDepth;
        return enabled ? (renderer.getGBuffer().textures[renderer.getTextureIndex(type)] ?? null) : null;
    }

    /**
     * Whether scattering samples the irradiance and depth textures, which the prepass cannot.
     * @param prePass whether the effect renders into the prepass
     * @returns true when scattering is enabled and both inputs resolve
     */
    private _usesScatteringTextures(prePass: boolean): boolean {
        const scattering = this.subsurfaceWeight > 0 || (this.transmissionWeight > 0 && this.transmissionDepth > 0);
        return !prePass && scattering && !!this.sssIrradianceTexture && !!this.sssDepthTexture;
    }

    // the textures of the right eye of the subsurface scattering in multiview (see _bindScatteringViewports)
    private _sssIrradianceTextureR: Nullable<ThinTexture> = null;
    private _sssDepthTextureR: Nullable<ThinTexture> = null;

    /**
     * Gets the geometry buffer of the scene when the textures of the subsurface scattering are its textures
     * @param irradiance defines the resolved irradiance texture
     * @param depth defines the resolved depth texture
     * @returns the multi render target of the geometry buffer, or null
     */
    private _getScatteringGeometryBuffer(irradiance: ThinTexture, depth: ThinTexture): Nullable<MultiRenderTarget> {
        const gBuffer = this.getScene().geometryBufferRenderer?.getGBuffer();
        if (!gBuffer?.textures) {
            return null;
        }
        const textures = gBuffer.textures as ThinTexture[];
        return textures.indexOf(irradiance) !== -1 && textures.indexOf(depth) !== -1 ? gBuffer : null;
    }

    /**
     * Binds where the fragments are drawn and where the view of their eye is in the textures of the subsurface scattering, and with
     * multiview, the textures of the right eye.
     * @param ubo defines the uniform buffer of the material
     * @param eyeTargets defines whether each eye convolves its own view (multiview)
     * @param irradiance defines the resolved irradiance texture
     * @param depth defines the resolved depth texture
     */
    private _bindScatteringViewports(ubo: UniformBuffer, eyeTargets: boolean, irradiance: ThinTexture, depth: ThinTexture): void {
        const scene = this.getScene();
        const engine = scene.getEngine();
        const camera = scene.activeCamera;
        const width = engine.getRenderWidth();
        const height = engine.getRenderHeight();
        // the viewport the fragments are drawn in: the viewport of the eye in a side-by-side framebuffer, the whole layer of the eye with
        // multiview (which draws both eyes in the whole of their layers)
        const fragmentViewport: IViewportLike = (!camera?._renderingMultiview && engine.currentViewport) || OpenPBRMaterial._FullViewport;
        // (WebGPU flips the viewports in the framebuffer of the canvas, whose fragments go down)
        const fragmentViewportY = engine.isWebGPU && !engine._currentRenderTarget ? 1 - fragmentViewport.y - fragmentViewport.height : fragmentViewport.y;
        ubo.updateFloat4("sssFragmentViewport", fragmentViewport.x * width, fragmentViewportY * height, fragmentViewport.width * width, fragmentViewport.height * height);
        // where the view of the eye is in the textures: the geometry buffer renders the view of each eye on its own, in the viewport of the
        // camera of the rig (see ObjectRenderer.initRender); other textures are laid out as the framebuffer, like the prepass
        const geometryBuffer = this._getScatteringGeometryBuffer(irradiance, depth);
        const textureViewport = geometryBuffer && camera ? (camera.rigParent ?? camera).viewport : fragmentViewport;
        ubo.updateFloat4("sssTextureViewport", textureViewport.x, textureViewport.y, textureViewport.width, textureViewport.height);

        if (eyeTargets) {
            // the geometry buffer of the right eye, or of the left eye until it renders the right eye
            const eyeTarget = geometryBuffer?._getEyeTarget(1);
            const textures = geometryBuffer?.textures as Nullable<ThinTexture[]>;
            this._sssIrradianceTextureR ??= new ThinTexture(null);
            this._sssDepthTextureR ??= new ThinTexture(null);
            this._sssIrradianceTextureR._texture = (eyeTarget && textures && eyeTarget.textures![textures.indexOf(irradiance)]) || irradiance.getInternalTexture();
            this._sssDepthTextureR._texture = (eyeTarget && textures && eyeTarget.textures![textures.indexOf(depth)]) || depth.getInternalTexture();
            ubo.setTexture("sceneIrradianceSamplerR", this._sssIrradianceTextureR);
            ubo.setTexture("sceneDepthSamplerR", this._sssDepthTextureR);
        }
    }

    private static readonly _FullViewport: IViewportLike = { x: 0, y: 0, width: 1, height: 1 };

    private _propertyList: { [name: string]: Property<any> };
    private _uniformsList: { [name: string]: Uniform } = {};
    /**
     * Flat array view of `_uniformsList`, populated once at construction. Used
     * by the per-frame bind loop to avoid `Object.values()` allocation and
     * closure creation on every submesh binding.
     */
    private _uniformsArray: Uniform[] = [];
    private _samplersList: { [name: string]: Sampler } = {};
    private _samplerDefines: { [name: string]: { type: string; default: any } } = {};

    /**
     * The blue noise textures of the scenes, which IBL shadows share (see _GetSceneBlueNoiseTexture).
     * @internal
     */
    public static get _noiseTextures(): { [id: number]: BaseTexture } {
        return _SceneBlueNoiseTextures;
    }

    /**
     * Intensity of the direct lights e.g. the four lights available in your scene.
     * This impacts both the direct diffuse and specular highlights.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor directIntensity: number = 1.0;

    /**
     * Intensity of the environment e.g. how much the environment will light the object
     * either through harmonics for rough material or through the reflection for shiny ones.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor environmentIntensity: number = 1.0;

    /**
     * Specifies that the specular weight is read from the alpha channel of the specular weight texture, as glTF's
     * KHR_materials_specular stores it, rather than from its red channel. It applies to whichever texture is assigned.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useSpecularWeightFromTextureAlpha = false;

    /**
     * Specifies that the coat roughness is read from the green channel of the coat roughness texture, as glTF's
     * KHR_materials_clearcoat stores it, rather than from its red channel.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useCoatRoughnessFromGreenChannel = false;

    /**
     * Specifies that the alpha channel of the base color texture multiplies the geometry opacity, as glTF's base color
     * alpha does. It applies when the texture has alpha (see BaseTexture.hasAlpha) and the transparency mode isn't opaque.
     * Next to a geometry opacity texture, the alpha test reads that texture, and the base color alpha only blends.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesAndMiscDirty")
    public accessor useAlphaFromBaseColorTexture = false;

    /**
     * Specifies that the geometry opacity is read from the alpha channel of the geometry opacity texture rather than from
     * its red channel. The color pass and the passes that alpha test the material, such as the depth, shadow, geometry
     * buffer, outline and glow passes, all read that channel. The texture's getAlphaFromRGB is not used.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useGeometryOpacityFromTextureAlpha = false;

    /**
     * Enforces alpha test in opaque or blend mode in order to improve the performances of some situations.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesAndMiscDirty")
    public accessor forceAlphaTest = false;

    /**
     * Defines the alpha limits in alpha test mode.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesAndMiscDirty")
    public accessor alphaCutOff = 0.4;

    /**
     * Specifies if the metallic texture contains the ambient occlusion information in its red channel.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useAmbientOcclusionFromMetallicTextureRed = false;

    /**
     * Specifies if the ambient texture contains the ambient occlusion information in its red channel only.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useAmbientInGrayScale = false;

    /**
     * Specifies if we can see through the surface of the material due to subsurface scattering or transmission.
     */
    public get hasTransparency(): boolean {
        return this.subsurfaceWeight > 0 || this.transmissionWeight > 0;
    }

    /** Specifies if the material has scattering properties such as subsurface scattering or transmission scattering. */
    public get hasScattering(): boolean {
        return (this.transmissionWeight > 0 && this.transmissionDepth > 0 && !this.transmissionScatter.equals(Color3.BlackReadOnly)) || this.subsurfaceWeight > 0;
    }

    /**
     * BJS is using an hardcoded light falloff based on a manually sets up range.
     * In PBR, one way to represents the falloff is to use the inverse squared root algorithm.
     * This parameter can help you switch back to the BJS mode in order to create scenes using both materials.
     */
    @serialize()
    public get usePhysicalLightFalloff(): boolean {
        return this._lightFalloff === Material.LIGHTFALLOFF_PHYSICAL;
    }

    /**
     * BJS is using an hardcoded light falloff based on a manually sets up range.
     * In PBR, one way to represents the falloff is to use the inverse squared root algorithm.
     * This parameter can help you switch back to the BJS mode in order to create scenes using both materials.
     */
    public set usePhysicalLightFalloff(value: boolean) {
        if (value !== this.usePhysicalLightFalloff) {
            // Ensure the effect will be rebuilt.
            this._markAllSubMeshesAsTexturesDirty();

            if (value) {
                this._lightFalloff = Material.LIGHTFALLOFF_PHYSICAL;
            } else {
                this._lightFalloff = Material.LIGHTFALLOFF_STANDARD;
            }
        }
    }

    /**
     * In order to support the falloff compatibility with gltf, a special mode has been added
     * to reproduce the gltf light falloff.
     */
    @serialize()
    public get useGLTFLightFalloff(): boolean {
        return this._lightFalloff === Material.LIGHTFALLOFF_GLTF;
    }

    /**
     * In order to support the falloff compatibility with gltf, a special mode has been added
     * to reproduce the gltf light falloff.
     */
    public set useGLTFLightFalloff(value: boolean) {
        if (value !== this.useGLTFLightFalloff) {
            // Ensure the effect will be rebuilt.
            this._markAllSubMeshesAsTexturesDirty();

            if (value) {
                this._lightFalloff = Material.LIGHTFALLOFF_GLTF;
            } else {
                this._lightFalloff = Material.LIGHTFALLOFF_STANDARD;
            }
        }
    }

    /**
     * Allows using an object space normal map (instead of tangent space).
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useObjectSpaceNormalMap = false;

    /**
     * Allows using the normal map in parallax mode.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useParallax = false;

    /**
     * Allows using the normal map in parallax occlusion mode.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useParallaxOcclusion = false;

    /**
     * Controls the scale bias of the parallax mode.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor parallaxScaleBias = 0.05;

    /**
     * If sets to true, disables all the lights affecting the material.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsLightsDirty")
    public accessor disableLighting = false;

    /**
     * Kept for compatibility with PBRMaterial: OpenPBRMaterial always computes the irradiance in the fragment shader, so this
     * has no effect.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor forceIrradianceInFragment = false;

    /**
     * Number of Simultaneous lights allowed on the material.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsLightsDirty")
    public accessor maxSimultaneousLights = 4;

    /**
     * If sets to true, x component of normal map value will invert (x = 1.0 - x).
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor invertNormalMapX = false;

    /**
     * If sets to true, y component of normal map value will invert (y = 1.0 - y).
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor invertNormalMapY = false;

    /**
     * If sets to true and backfaceCulling is false, normals will be flipped on the backside.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor twoSidedLighting = false;

    /**
     * A fresnel is applied to the alpha of the model to ensure grazing angles edges are not alpha tested.
     * And/Or occlude the blended part. (alpha is converted to gamma to compute the fresnel)
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useAlphaFresnel = false;

    /**
     * A fresnel is applied to the alpha of the model to ensure grazing angles edges are not alpha tested.
     * And/Or occlude the blended part. (alpha stays linear to compute the fresnel)
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useLinearAlphaFresnel = false;

    /**
     * Let user defines the brdf lookup texture used for IBL.
     * A default 8bit version is embedded but you could point at :
     * * Default texture: https://assets.babylonjs.com/environments/correlatedMSBRDF_RGBD.png
     * * Default 16bit pixel depth texture: https://assets.babylonjs.com/environments/correlatedMSBRDF.dds
     * * LEGACY Default None correlated https://assets.babylonjs.com/environments/uncorrelatedBRDF_RGBD.png
     * * LEGACY Default None correlated 16bit pixel depth https://assets.babylonjs.com/environments/uncorrelatedBRDF.dds
     */
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor environmentBRDFTexture: Nullable<BaseTexture> = null;

    /**
     * Force normal to face away from face.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor forceNormalForward = false;

    /**
     * Enables specular anti aliasing in the PBR shader.
     * It will both interacts on the Geometry for analytical and IBL lighting.
     * It also prefilter the roughness map based on the normalmap values.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor enableSpecularAntiAliasing = false;

    /**
     * This parameters will enable/disable Horizon occlusion to prevent normal maps to look shiny when the normal
     * makes the reflect vector face the model (under horizon).
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useHorizonOcclusion = true;

    /**
     * This parameters will enable/disable radiance occlusion by preventing the radiance to lit
     * too much the area relying on ambient texture to define their ambient occlusion.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsTexturesDirty")
    public accessor useRadianceOcclusion = true;

    /**
     * If set to true, no lighting calculations will be applied.
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsMiscDirty")
    public accessor unlit = false;

    /**
     * If sets to true, the decal map will be applied after the detail map. Else, it is applied before (default: false)
     */
    @serialize()
    @expandToProperty("_markAllSubMeshesAsMiscDirty")
    public accessor applyDecalMapAfterDetailMap = false;

    /**
     * Force all the PBR materials to compile to glsl even on WebGPU engines.
     * False by default. This is mostly meant for backward compatibility.
     */
    public static ForceGLSL = false;

    /**
     * This stores the direct, emissive, environment, and specular light intensities into a Vector4.
     */
    private _lightingInfos: Vector4 = new Vector4(this.directIntensity, 1.0, this.environmentIntensity, 1.0);

    /**
     * Stores the radiance (and, possibly, irradiance) values in a texture.
     * @internal
     */
    public _radianceTexture: Nullable<BaseTexture> = null;

    /**
     * Specifies that the specular weight will be read from the alpha channel.
     * This is for compatibility with glTF's KHR_materials_specular extension.
     * It applies to the current specular weight texture only: assigning another one resets it.
     * Setting it does not mark the material dirty: use _setSpecularWeightTextureFromAlpha to select it.
     * @internal
     */
    public _useSpecularWeightFromAlpha = false;

    /**
     * Called when specularWeightTexture is assigned. The channel choices belong to the textures they were made for,
     * so a newly assigned texture is read from its own red channel unless it is assigned with
     * _setSpecularWeightTextureFromAlpha, as a loader or a weight moved from the specular color texture does.
     * @internal
     */
    public _onSpecularWeightTextureChanged(): void {
        const texture = this._specularWeightTexture.value;
        const packing = !texture && this._packingSpecularWeight;
        if (packing) {
            // Only the first assignment of null packs the weight, so a later one clears it.
            this._packingSpecularWeight = false;
        }
        const fromAlpha = !!texture && texture === this._specularWeightTextureFromAlpha;
        if (fromAlpha) {
            // Only the first assignment of that texture is read from alpha.
            this._specularWeightTextureFromAlpha = null;
        }
        this._useSpecularWeightFromAlpha = packing || fromAlpha;
        this._useSpecularWeightFromSpecularColorTexture = packing;
        this._markAllSubMeshesAsTexturesDirty();
    }

    /**
     * The texture being assigned to specularWeightTexture by _setSpecularWeightTextureFromAlpha, so it is read from
     * alpha by the time the observers of the property run. Any other texture is read from red. It stays set until
     * that texture is assigned, so a setter wrapper can assign another texture, such as null, before forwarding this
     * one, and is cleared then, so assigning that texture again afterwards reads it from red.
     */
    private _specularWeightTextureFromAlpha: Nullable<BaseTexture> = null;

    /**
     * Assigns specularWeightTexture and reads the weight from its alpha channel, as glTF's KHR_materials_specular
     * stores it. Whatever observes specularWeightTexture sees the texture already read from alpha, including when the
     * texture was already assigned and read from red.
     * @param texture the specular weight texture
     * @internal
     */
    public _setSpecularWeightTextureFromAlpha(texture: BaseTexture): void {
        if (this._specularWeightTexture.value === texture && this._useSpecularWeightFromAlpha && !this._useSpecularWeightFromSpecularColorTexture) {
            // Already assigned and read from alpha, so there is nothing for observers to see.
            return;
        }
        const pending = this._specularWeightTextureFromAlpha;
        this._specularWeightTextureFromAlpha = texture;
        try {
            this.specularWeightTexture = texture;
        } finally {
            this._specularWeightTextureFromAlpha = pending;
        }
    }

    /**
     * Set while specularWeightTexture is cleared to read the weight from the alpha channel of the specular color
     * texture, so the weight is read from there by the time the observers of the property run. The first assignment
     * of null clears it, so any later one, such as an observer clearing the texture, clears the weight as documented.
     * _clearSpecularWeightTexture cancels it.
     */
    private _packingSpecularWeight = false;

    /**
     * Clears specularWeightTexture and a weight read from the alpha channel of the specular color texture, even when
     * called while _packSpecularWeightInSpecularColorTexture is packing that weight. The explicit clear cancels that
     * packing, so the assignment of null it was made for clears the weight too.
     * @internal
     */
    public _clearSpecularWeightTexture(): void {
        this._packingSpecularWeight = false;
        this.specularWeightTexture = null;
    }

    /**
     * Reads the specular weight from the alpha channel of the specular color texture and clears
     * specularWeightTexture, as glTF's KHR_materials_specular does when both use the same texture. Whatever observes
     * specularWeightTexture sees it cleared with the weight already read from the color texture.
     * @internal
     */
    public _packSpecularWeightInSpecularColorTexture(): void {
        if (this._specularWeightTexture.value) {
            const pending = this._packingSpecularWeight;
            this._packingSpecularWeight = true;
            try {
                this.specularWeightTexture = null;
            } finally {
                this._packingSpecularWeight = pending;
            }
            return;
        }
        // The weight texture is already null, so there is no change of the property to report.
        this._useSpecularWeightFromSpecularColorTexture = true;
        this._useSpecularWeightFromAlpha = true;
        this._markAllSubMeshesAsTexturesDirty();
    }

    /**
     * Specifies that the specular weight will be read from the alpha channel of the specular color texture.
     * This is for compatibility with glTF's KHR_materials_specular extension.
     * Assigning a specular weight texture, even null, resets it (except from _packSpecularWeightInSpecularColorTexture),
     * and assigning another specular color texture moves the weight to the specular weight texture
     * (see _onSpecularColorTextureChanged).
     * @internal
     */
    public _useSpecularWeightFromSpecularColorTexture = false;

    /**
     * Called when specularColorTexture changes. A specular weight read from the alpha channel of the previous
     * texture stays with that texture, which becomes the specular weight texture, so the alpha channel of the
     * new texture is not read as the weight.
     * @param previous the previous specular color texture
     */
    private _onSpecularColorTextureChanged(previous: Nullable<BaseTexture>): void {
        if (this._useSpecularWeightFromSpecularColorTexture && previous) {
            // Through the public property, so whatever observes it sees the new weight texture. The assignment
            // clears the color-alpha flag and marks the submeshes dirty.
            this._setSpecularWeightTextureFromAlpha(previous);
            return;
        }
        this._useSpecularWeightFromSpecularColorTexture = false;
        this._markAllSubMeshesAsTexturesDirty();
    }

    /**
     * Specifies if the material uses anisotropy weight read from the geometry tangent texture's blue channel.
     * This is for compatibility with glTF's anisotropy extension.
     * @internal
     */
    public _useSpecularRoughnessAnisotropyFromTangentTexture = false;

    /**
     * Specifies if the material uses coat anisotropy weight read from the coat's geometry tangent texture's blue channel.
     * This is for compatibility with glTF's clearcoat_anisotropy extension.
     * @internal
     */
    public _useCoatRoughnessAnisotropyFromTangentTexture = false;

    /**
     * Specifies whether the coat roughness is taken from the green channel of the coat texture.
     * This is for compatibility with glTF's KHR_materials_clearcoat and KHR_materials_coat extensions.
     * It backs useCoatRoughnessFromGreenChannel. Setting it does not mark the material dirty.
     * @internal
     */
    public _useCoatRoughnessFromGreenChannel = false;

    /**
     * Assume the anisotropy data is stored in the format specified by
     * KHR_materials_anisotropy.
     * @internal
     */
    public _useGltfStyleAnisotropy = false;

    /**
     * Specifies that the fuzz roughness is stored in the alpha channel of the texture.
     * This is for compatibility with glTF where the fuzz roughness is often stored in
     * the alpha channel of the fuzz color texture.
     */
    public _useFuzzRoughnessFromTextureAlpha = false;

    /**
     * Specifies that the subsurface weight is stored in the alpha channel of the texture.
     * This is for compatibility with glTF where the subsurface weight is stored in
     * the alpha channel of the diffuseTransmissionTexture.
     */
    public _useSubsurfaceWeightFromTextureAlpha = false;

    /**
     * This parameters will enable/disable Horizon occlusion to prevent normal maps to look shiny when the normal
     * makes the reflect vector face the model (under horizon).
     * @internal
     */
    public _useHorizonOcclusion = true;

    /**
     * This parameters will enable/disable radiance occlusion by preventing the radiance to lit
     * too much the area relying on ambient texture to define their ambient occlusion.
     * @internal
     */
    public _useRadianceOcclusion = true;

    /**
     * Specifies that the alpha is coming from the base color texture's alpha channel.
     * This is for compatibility with glTF.
     * It backs useAlphaFromBaseColorTexture. Setting it does not mark the material dirty.
     * @internal
     */
    public _useAlphaFromBaseColorTexture = false;

    /**
     * Specifies if the metallic texture contains the ambient occlusion information in its red channel.
     * This is for compatibility with glTF.
     * @internal
     */
    public _useAmbientOcclusionFromMetallicTextureRed = false;

    /**
     * Specifies if the metallic texture contains the roughness information in its green channel.
     * This is for compatibility with glTF.
     * @internal
     */
    public _useRoughnessFromMetallicTextureGreen = false;

    /**
     * Specifies if the metallic texture contains the metallic information in its blue channel.
     * This is for compatibility with glTF.
     * @internal
     */
    public _useMetallicFromMetallicTextureBlue = false;

    /**
     * Specifies if the thin film thickness is stored in the green channel of the thin film thickness texture.
     * This is for compatibility with glTF.
     * @internal
     */
    public _useThinFilmThicknessFromTextureGreen = false;

    /**
     * Specifies if the geometry thickness is stored in the green channel of the geometry thickness texture.
     * This is for compatibility with glTF.
     * @internal
     */
    public _useGeometryThicknessFromGreenChannel = false;

    /**
     * The flags above that select which channels of their textures the inputs read, as the glTF loader sets them.
     * They are not serializable properties, so clone, serialize and Parse carry them over themselves. Flags that back
     * a serializable property, such as _useCoatRoughnessFromGreenChannel, are left to it.
     */
    private static readonly _TextureChannelFlags = [
        "_useSpecularWeightFromAlpha",
        "_useSpecularWeightFromSpecularColorTexture",
        "_useSpecularRoughnessAnisotropyFromTangentTexture",
        "_useCoatRoughnessAnisotropyFromTangentTexture",
        "_useGltfStyleAnisotropy",
        "_useFuzzRoughnessFromTextureAlpha",
        "_useSubsurfaceWeightFromTextureAlpha",
        "_useRoughnessFromMetallicTextureGreen",
        "_useMetallicFromMetallicTextureBlue",
        "_useThinFilmThicknessFromTextureGreen",
        "_useGeometryThicknessFromGreenChannel",
    ] as const;

    /**
     * The flags that _TextureChannelFlags carried before they backed serializable properties, which Parse still reads.
     */
    private static readonly _FormerTextureChannelFlags = ["_useCoatRoughnessFromGreenChannel", "_useAlphaFromBaseColorTexture"] as const;

    /**
     * The rendering quality settings of the material, which clone, serialize and Parse copy through their fields rather
     * than as serializable properties: their setters mark the material dirty, which goes over every submesh of the
     * scene, and a material being cloned or parsed isn't drawn yet.
     */
    private static readonly _QualitySettings = ["sssQuality", "refractionHighQualityBlur", "realTimeFiltering", "realTimeFilteringQuality", "fuzzSampleNumber"] as const;

    private _hasEmissionCoat = false;

    /**
     * Puts the emission under a coat of its own, rather than under this material's coat. The emission coat has its own
     * weight, color, IOR and normal, each with an optional texture that applies as the coat's own does. Without a
     * normal texture its normal is the geometric normal. The glTF loader uses it when it turns the coat into a tint
     * over the whole surface: glTF puts emission under its clearcoat, but not under that tint.
     * @param weight the weight of the emission coat
     * @param color the color of the emission coat
     * @param ior the IOR of the emission coat
     * @param weightTexture the texture whose red channel multiplies the weight
     * @param colorTexture the texture that multiplies the color
     * @param normalTexture the normal texture of the emission coat
     * @internal
     */
    public _setEmissionCoat(
        weight: number,
        color: Color3,
        ior: number,
        weightTexture: Nullable<BaseTexture> = null,
        colorTexture: Nullable<BaseTexture> = null,
        normalTexture: Nullable<BaseTexture> = null
    ): void {
        this._emissionCoatWeight.value = weight;
        this._emissionCoatColor.value = color.clone();
        this._emissionCoatIor.value = ior;
        this._emissionCoatWeightTexture.value = weightTexture;
        this._emissionCoatColorTexture.value = colorTexture;
        this._emissionCoatNormalTexture.value = normalTexture;
        this._hasEmissionCoat = true;
        this._markAllSubMeshesAsTexturesDirty();
    }

    /**
     * Defines the  falloff type used in this material.
     * It by default is Physical.
     * @internal
     */
    public _lightFalloff = Material.LIGHTFALLOFF_PHYSICAL;

    /**
     * Allows using an object space normal map (instead of tangent space).
     * @internal
     */
    public _useObjectSpaceNormalMap = false;

    /**
     * Allows using the normal map in parallax mode.
     * @internal
     */
    public _useParallax = false;

    /**
     * Allows using the normal map in parallax occlusion mode.
     * @internal
     */
    public _useParallaxOcclusion = false;

    /**
     * Controls the scale bias of the parallax mode.
     * @internal
     */
    public _parallaxScaleBias = 0.05;

    /**
     * If sets to true, disables all the lights affecting the material.
     * @internal
     */
    public _disableLighting = false;

    /**
     * Number of Simultaneous lights allowed on the material.
     * @internal
     */
    public _maxSimultaneousLights = 4;

    /**
     * If sets to true, x component of normal map value will be inverted (x = 1.0 - x).
     * @internal
     */
    public _invertNormalMapX = false;

    /**
     * If sets to true, y component of normal map value will be inverted (y = 1.0 - y).
     * @internal
     */
    public _invertNormalMapY = false;

    /**
     * If sets to true and backfaceCulling is false, normals will be flipped on the backside.
     * @internal
     */
    public _twoSidedLighting = false;

    /**
     * Defines the alpha limits in alpha test mode.
     * @internal
     */
    public _alphaCutOff = 0.4;

    /**
     * A fresnel is applied to the alpha of the model to ensure grazing angles edges are not alpha tested.
     * And/Or occlude the blended part. (alpha is converted to gamma to compute the fresnel)
     * @internal
     */
    public _useAlphaFresnel = false;

    /**
     * A fresnel is applied to the alpha of the model to ensure grazing angles edges are not alpha tested.
     * And/Or occlude the blended part. (alpha stays linear to compute the fresnel)
     * @internal
     */
    public _useLinearAlphaFresnel = false;

    /**
     * Specifies the environment BRDF texture used to compute the scale and offset roughness values
     * from cos theta and roughness:
     * http://blog.selfshadow.com/publications/s2013-shading-course/karis/s2013_pbs_epic_notes_v2.pdf
     * @internal
     */
    public _environmentBRDFTexture: Nullable<BaseTexture> = null;

    /**
     * Specifies the environment BRDF texture used to compute the scale and offset roughness values
     * from cos theta and roughness for the fuzz layer:
     * https://github.com/tizian/ltc-sheen?tab=readme-ov-file
     * @internal
     */
    public _environmentFuzzBRDFTexture: Nullable<BaseTexture> = null;

    private _backgroundRefractionTexture: Nullable<BaseTexture> = null;
    private _ownedBackgroundRefractionTexture: Nullable<BaseTexture> = null;
    private _borrowedCloneTextures?: WeakSet<BaseTexture>;
    /**
     * Set the texture used for refraction of the background of transparent materials
     * @internal
     */
    public get backgroundRefractionTexture(): Nullable<BaseTexture> {
        return this._backgroundRefractionTexture;
    }
    public set backgroundRefractionTexture(texture: Nullable<BaseTexture>) {
        this._backgroundRefractionTexture = texture;
        this._markAllSubMeshesAsTexturesDirty();
    }

    private _refractionHighQualityBlur: boolean = true;
    /**
     * When true, uses a 4-tap rotated-grid kernel for refractive background blur,
     * eliminating bilinear block artifacts at the cost of 3 extra texture samples.
     * When false, a single dithered sample is used. Default: true.
     */
    public get refractionHighQualityBlur(): boolean {
        return this._refractionHighQualityBlur;
    }
    public set refractionHighQualityBlur(value: boolean) {
        if (this._refractionHighQualityBlur !== value) {
            this._refractionHighQualityBlur = value;
            this.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
        }
    }

    /**
     * Has no effect: see forceIrradianceInFragment.
     * @internal
     */
    public _forceIrradianceInFragment = false;

    private _realTimeFiltering: boolean = false;
    /**
     * Enables realtime filtering on the texture.
     */
    public get realTimeFiltering() {
        return this._realTimeFiltering;
    }
    public set realTimeFiltering(b: boolean) {
        if (this._realTimeFiltering !== b) {
            this._realTimeFiltering = b;
            this.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
        }
    }

    private _realTimeFilteringQuality: number = Constants.TEXTURE_FILTERING_QUALITY_LOW;
    /**
     * Quality switch for realtime filtering
     */
    public get realTimeFilteringQuality(): number {
        return this._realTimeFilteringQuality;
    }
    public set realTimeFilteringQuality(n: number) {
        if (this._realTimeFilteringQuality !== n) {
            this._realTimeFilteringQuality = n;
            this.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
        }
    }

    private _fuzzSampleNumber: number = 4;

    /**
     * The number of samples used to compute the fuzz IBL lighting.
     */
    public get fuzzSampleNumber(): number {
        return this._fuzzSampleNumber;
    }
    public set fuzzSampleNumber(n: number) {
        if (this._fuzzSampleNumber !== n) {
            this._fuzzSampleNumber = n;
            this.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
        }
    }

    /**
     * Can this material render to several textures at once
     */
    public override get canRenderToMRT() {
        return true;
    }

    /**
     * Force normal to face away from face.
     * @internal
     */
    public _forceNormalForward = false;

    /**
     * Enables specular anti aliasing in the PBR shader.
     * It will both interacts on the Geometry for analytical and IBL lighting.
     * It also prefilter the roughness map based on the normalmap values.
     * @internal
     */
    public _enableSpecularAntiAliasing = false;

    /**
     * Stores the available render targets.
     */
    private _renderTargets = new SmartArray<RenderTargetTexture>(16);

    /**
     * If set to true, no lighting calculations will be applied.
     */
    private _unlit = false;

    /**
     * If sets to true, the decal map will be applied after the detail map. Else, it is applied before (default: false)
     */
    private _applyDecalMapAfterDetailMap = false;

    private _debugMode = 0;

    private static readonly _ShaderLoader = /*#__PURE__*/ new _ShaderImportLoader(
        () => [import("../../Shaders/openpbr.vertex"), import("../../Shaders/openpbr.fragment")],
        () => [import("../../ShadersWGSL/openpbr.vertex"), import("../../ShadersWGSL/openpbr.fragment")]
    );
    private _breakShaderLoadedCheck = false;
    private _vertexPullingMetadata: Map<string, IVertexPullingMetadata> | null = null;

    /**
     * @internal
     * This is reserved for the inspector.
     * Defines the material debug mode.
     * It helps seeing only some components of the material while troubleshooting.
     */
    @expandToProperty("_markAllSubMeshesAsMiscDirty")
    public accessor debugMode = 0;

    /**
     * @internal
     * This is reserved for the inspector.
     * Specify from where on screen the debug mode should start.
     * The value goes from -1 (full screen) to 1 (not visible)
     * It helps with side by side comparison against the final render
     * This defaults to -1
     */
    public debugLimit = -1;

    /**
     * @internal
     * This is reserved for the inspector.
     * As the default viewing range might not be enough (if the ambient is really small for instance)
     * You can use the factor to better multiply the final value.
     */
    public debugFactor = 1;

    /**
     * Defines additional PrePass parameters for the material.
     */
    public readonly prePassConfiguration: PrePassConfiguration;

    protected _cacheHasRenderTargetTextures = false;

    /**
     * Instantiates a new OpenPBRMaterial instance.
     *
     * @param name The material name
     * @param scene The scene the material will be use in.
     * @param forceGLSL Use the GLSL code generation for the shader (even on WebGPU). Default is false
     */
    constructor(name: string, scene?: Scene, forceGLSL = false) {
        super(name, scene, undefined, forceGLSL || OpenPBRMaterial.ForceGLSL);
        // TODO: Check if we're running WebGL 2.0 or above
        if (this.getScene() && !this.getScene()?.getEngine().isWebGPU && (this.getScene().getEngine() as Engine).webGLVersion < 2) {
            Logger.Error("OpenPBRMaterial: WebGL 2.0 or above is required for this material.");
        }

        // Setup the default processing configuration to the scene.
        this._attachImageProcessingConfiguration(null);

        this.getRenderTargetTextures = (): SmartArray<RenderTargetTexture> => {
            this._renderTargets.reset();

            if (MaterialFlags.ReflectionTextureEnabled && this._radianceTexture && this._radianceTexture.isRenderTarget) {
                this._renderTargets.push(<RenderTargetTexture>this._radianceTexture);
            }

            if (MaterialFlags.RefractionTextureEnabled && this._backgroundRefractionTexture && this._backgroundRefractionTexture.isRenderTarget) {
                this._renderTargets.push(<RenderTargetTexture>this._backgroundRefractionTexture);
            }

            this._eventInfo.renderTargets = this._renderTargets;
            this._callbackPluginEventFillRenderTargetTextures(this._eventInfo);

            return this._renderTargets;
        };

        this._environmentBRDFTexture = GetOpenPBREnvironmentBRDFTexture(this.getScene());
        this._environmentFuzzBRDFTexture = GetEnvironmentFuzzBRDFTexture(this.getScene());
        this.prePassConfiguration = new PrePassConfiguration();

        // Build the internal property list that can be used to generate and update the uniform buffer
        this._propertyList = {};
        for (const key of Object.getOwnPropertyNames(this)) {
            const value = (this as any)[key];
            if (value instanceof Property) {
                this._propertyList[key] = value;
            }
        }
        // Build the internal uniforms list that is used for combining and updating
        // property values in the uniform buffer
        const propertyKeys = Object.keys(this._propertyList);
        propertyKeys.forEach((key) => {
            const prop = this._propertyList[key];
            let uniform = this._uniformsList[prop.targetUniformName];
            if (!uniform) {
                uniform = new Uniform(prop.targetUniformName, prop.targetUniformComponentNum);
                uniform.requiredDefine = prop.requiredDefine;
                this._uniformsList[prop.targetUniformName] = uniform;
            } else if (uniform.numComponents !== prop.targetUniformComponentNum) {
                Logger.Error(`Uniform ${prop.targetUniformName} already exists of size ${uniform.numComponents}, but trying to set it to ${prop.targetUniformComponentNum}.`);
            } else if (uniform.requiredDefine !== prop.requiredDefine) {
                // Properties packed into the same uniform must share the same gating
                // define, otherwise we cannot safely skip the per-frame UBO update.
                uniform.requiredDefine = undefined;
            }
            if (uniform.firstLinkedKey === "") {
                uniform.firstLinkedKey = prop.name;
            }
            uniform.linkedProperties[prop.name] = prop;
        });
        this._uniformsArray = Object.values(this._uniformsList);

        // Build the internal list of samplers
        this._samplersList = {};
        for (const key of Object.getOwnPropertyNames(this)) {
            const value = (this as any)[key];
            if (value instanceof Sampler) {
                this._samplersList[key] = value;
            }
        }

        // For each sampler in _samplersList, add defines to be added to OpenPBRMaterialDefines
        for (const samplerKey in this._samplersList) {
            const sampler = this._samplersList[samplerKey];
            const defineName = sampler.textureDefine;
            this._samplerDefines[defineName] = { type: "boolean", default: false };
            this._samplerDefines[defineName + "DIRECTUV"] = { type: "number", default: 0 };
            this._samplerDefines[defineName + "_GAMMA"] = { type: "boolean", default: false };
        }

        // Arg. Why do I have to add these references to get rid of the linting errors?
        this._baseWeight;
        this._baseWeightTexture;
        this._baseColor;
        this._baseColorTexture;
        this._baseDiffuseRoughness;
        this._baseDiffuseRoughnessTexture;
        this._baseMetalness;
        this._baseMetalnessTexture;
        this._specularWeight;
        this._specularWeightTexture;
        this._specularColor;
        this._specularColorTexture;
        this._specularRoughness;
        this._specularIor;
        this._specularRoughnessTexture;
        this._specularRoughnessAnisotropy;
        this._specularRoughnessAnisotropyTexture;
        this._transmissionWeight;
        this._transmissionWeightTexture;
        this._transmissionColor;
        this._transmissionColorTexture;
        this._transmissionDepth;
        this._transmissionDepthTexture;
        this._transmissionScatter;
        this._transmissionScatterTexture;
        this._transmissionScatterAnisotropy;
        this._transmissionDispersionScale;
        this._transmissionDispersionScaleTexture;
        this._transmissionDispersionAbbeNumber;
        this._subsurfaceWeight;
        this._subsurfaceWeightTexture;
        this._subsurfaceColor;
        this._subsurfaceColorTexture;
        this._subsurfaceRadius;
        this._subsurfaceRadiusScale;
        this._subsurfaceRadiusScaleTexture;
        this._subsurfaceScatterAnisotropy;
        this._coatWeight;
        this._coatWeightTexture;
        this._coatColor;
        this._coatColorTexture;
        this._coatRoughness;
        this._coatRoughnessTexture;
        this._coatRoughnessAnisotropy;
        this._coatRoughnessAnisotropyTexture;
        this._coatIor;
        this._coatDarkening;
        this._coatDarkeningTexture;
        this._fuzzWeight;
        this._fuzzWeightTexture;
        this._fuzzColor;
        this._fuzzColorTexture;
        this._fuzzRoughness;
        this._fuzzRoughnessTexture;
        this._geometryThinWalled;
        this._geometryNormalTexture;
        this._geometryTangent;
        this._geometryTangentTexture;
        this._geometryCoatNormalTexture;
        this._geometryCoatTangent;
        this._geometryCoatTangentTexture;
        this._geometryOpacity;
        this._geometryOpacityTexture;
        this._geometryThickness;
        this._geometryThicknessTexture;
        this._thinFilmWeight;
        this._thinFilmWeightTexture;
        this._thinFilmThickness;
        this._thinFilmThicknessMin;
        this._thinFilmThicknessTexture;
        this._thinFilmIor;
        this._emissionLuminance;
        this._emissionColor;
        this._emissionColorTexture;
        this._ambientOcclusionTexture;
    }

    /**
     * Gets a boolean indicating that current material needs to register RTT
     */
    public override get hasRenderTargetTextures(): boolean {
        if (MaterialFlags.ReflectionTextureEnabled && this._radianceTexture && this._radianceTexture.isRenderTarget) {
            return true;
        }

        if (MaterialFlags.RefractionTextureEnabled && this._backgroundRefractionTexture && this._backgroundRefractionTexture.isRenderTarget) {
            return true;
        }

        return this._cacheHasRenderTargetTextures;
    }

    /**
     * Can this material render to prepass
     */
    public override get isPrePassCapable(): boolean {
        return !this.disableDepthWrite;
    }

    /**
     * @internal
     * The GLSL shaders sample the eye layers of the background they refract (see RenderTargetTexture.renderEyeLayersInMultiview). The
     * textures of the material itself (a mirror as its reflection, for e.g.) are sampled in 2D (see Material._samplesEyeLayersOf).
     * @returns true if they do
     */
    public override _samplesEyeLayers(): boolean {
        return this._shaderLanguage === ShaderLanguage.GLSL;
    }

    /**
     * @internal
     * The textures of the material are sampled in 2D, its radiance texture included: its own, or the environment texture of the scene
     * without one
     * @param texture defines the texture
     * @returns true if the material does not sample the texture itself
     */
    public override _samplesEyeLayersOf(texture: BaseTexture): boolean {
        return this._getRadianceTexture() !== texture && !this.hasTexture(texture);
    }

    /**
     * @returns the name of the material class.
     */
    public override getClassName(): string {
        return "OpenPBRMaterial";
    }

    /**
     * Gets the transparency mode: MATERIAL_OPAQUE (0) until one is set. Until then, the material blends for a geometry
     * opacity below 1, a geometry opacity texture, base color alpha, vertex alpha or a mesh visibility below 1, as a
     * PBRMaterial without a transparency mode does. Once set, the mode alone decides. Set it to null to go back to that.
     */
    public override get transparencyMode(): number {
        return this._transparencyMode ?? Material.MATERIAL_OPAQUE;
    }

    /**
     * Sets the transparency mode, or null to let the opacity decide (see the getter).
     */
    public override set transparencyMode(value: Nullable<number>) {
        if (this._transparencyMode === value) {
            return;
        }

        this._transparencyMode = value;

        this._markAllSubMeshesAsTexturesAndMiscDirty();
    }

    /**
     * @returns whether or not the alpha value of the albedo texture should be used for alpha blending.
     */
    protected _shouldUseAlphaFromBaseColorTexture(): boolean {
        return this.baseColorTexture != null && this.baseColorTexture.hasAlpha && this._useAlphaFromBaseColorTexture && this._transparencyMode !== Material.MATERIAL_OPAQUE;
    }

    /**
     * @returns whether or not there is a usable alpha channel for transparency.
     */
    protected _hasAlphaChannel(): boolean {
        return (this.baseColorTexture != null && this.baseColorTexture.hasAlpha && this._useAlphaFromBaseColorTexture) || this.geometryOpacityTexture != null;
    }

    /**
     * Gets the texture whose alpha channel the color pass alpha tests: the geometry opacity texture when
     * useGeometryOpacityFromTextureAlpha is set, or else the base color texture when its alpha is used and there is no
     * geometry opacity texture. When the color pass alpha tests the red channel of the geometry opacity texture instead,
     * this returns null.
     * @returns the texture used for the alpha test, or null if the alpha test does not read the alpha channel of a texture
     */
    public override getAlphaTestTexture(): Nullable<BaseTexture> {
        const opacityTexture = this._getOpacityTexture();
        if (opacityTexture) {
            return this.useGeometryOpacityFromTextureAlpha ? opacityTexture : null;
        }

        return this.getScene().texturesEnabled && this._shouldUseAlphaFromBaseColorTexture() ? this.baseColorTexture : null;
    }

    /**
     * Gets the geometry opacity texture when the color pass alpha tests its red channel, as it does unless
     * useGeometryOpacityFromTextureAlpha is set.
     * @returns the geometry opacity texture, or null if there is none, its alpha channel is read, or scene textures are disabled
     * @internal
     */
    public override _getRedChannelAlphaTestTexture(): Nullable<BaseTexture> {
        return this.useGeometryOpacityFromTextureAlpha ? null : this._getOpacityTexture();
    }

    /**
     * Gets the geometry opacity texture, in whichever channel the material reads it.
     * @returns the geometry opacity texture, or null if there is none or scene textures are disabled
     * @internal
     */
    public override _getOpacityTexture(): Nullable<BaseTexture> {
        return this.getScene().texturesEnabled ? this.geometryOpacityTexture : null;
    }

    /**
     * Gets the geometry opacity texture when useGeometryOpacityFromTextureAlpha is set, as the material then reads its
     * alpha channel whatever its getAlphaFromRGB.
     * @returns the geometry opacity texture, or null if there is none, its red channel is read, or scene textures are disabled
     * @internal
     */
    public override _getAlphaChannelOpacityTexture(): Nullable<BaseTexture> {
        return this.useGeometryOpacityFromTextureAlpha ? this._getOpacityTexture() : null;
    }

    /**
     * @internal
     */
    public override _alphaTestsAllPassesAlike(): boolean {
        return true;
    }

    /**
     * @internal
     */
    public override _alphaTestDiscardsMesh(mesh: AbstractMesh): boolean {
        // Without an alpha test texture, the color pass tests the geometry opacity alone. It skips the test in the alpha
        // test debug view (88), and a custom shader may test something else.
        return (
            this.needAlphaTestingForMesh(mesh) &&
            this.debugMode !== 88 &&
            !this.customShaderNameResolve &&
            !this._getRedChannelAlphaTestTexture() &&
            !this.getAlphaTestTexture() &&
            this.geometryOpacity < this._alphaCutOff
        );
    }

    /**
     * @internal
     */
    public override _getAlphaTestFactor(): number {
        // The color pass alpha tests the geometry opacity times the geometry opacity texture (in its red or alpha channel)
        // and that texture's level, or else times the base color alpha. Report the constants that a pass sampling the texture
        // alone cannot read. Keep 1, the texture alone as before, when the alpha test debug view (88) skips the alpha
        // test, with a custom shader, or when texture repetition moves the color pass's sample away from the plain UV
        // that the depth passes sample, following the define preparation's check. Parallax does not move it: OpenPBR
        // does not apply the parallax offset yet (uvOffset stays zero in openpbrNormalMapFragment), so with parallax the
        // color pass samples the plain UV and still multiplies in the constants.
        const engine = this.getScene().getEngine();
        const usesTextureRepetition = this.textureRepetitionMode !== Constants.TEXTURE_REPETITION_NONE && (engine.version > 1 || engine.isWebGPU);
        const testsConstantTimesTexture = !this.customShaderNameResolve && !usesTextureRepetition && this.debugMode !== 88;
        if (!testsConstantTimesTexture) {
            return 1;
        }

        const opacityTexture = this._getOpacityTexture();
        return opacityTexture ? this.geometryOpacity * opacityTexture.level : this.geometryOpacity;
    }

    /**
     * @returns whether or not this material should be rendered in alpha blend mode: as its transparency mode says, or,
     * when that is not set, when the geometry opacity is below 1, there is a geometry opacity texture, or the alpha of
     * the base color texture is used.
     */
    public override needAlphaBlending(): boolean {
        if (this._hasTransparencyMode) {
            return this._transparencyModeIsBlend;
        }

        return this.geometryOpacity < 1.0 || this.geometryOpacityTexture != null || this._shouldUseAlphaFromBaseColorTexture();
    }

    /**
     * @returns whether or not this material should be rendered in alpha test mode: as its transparency mode says, or,
     * when that is not set, when it has an alpha channel. Unset, the material then blends, which takes precedence.
     */
    public override needAlphaTesting(): boolean {
        if (this._hasTransparencyMode) {
            return this._transparencyModeIsTest;
        }

        return this._hasAlphaChannel();
    }

    /**
     * Makes a duplicate of the current material. Live texture bindings such as render targets and dynamic textures are shared.
     * @param name - name to use for the new material.
     * @param cloneTexturesOnlyOnce - if a texture is used in more than one channel (e.g baseColor and opacity), only clone it once and reuse it on the other channels. Default true.
     * @param rootUrl defines the root URL to use to load textures
     * @returns cloned material instance
     */
    public override clone(name: string, cloneTexturesOnlyOnce: boolean = true, rootUrl = ""): OpenPBRMaterial {
        // SerializationHelper.Clone copies the transparency mode through the getter, which reads an unset mode as opaque. Start
        // the clone at that value, so that copying it doesn't mark the scene's submeshes dirty, then keep an unset mode
        // unset: no submesh has the clone's defines yet.
        const clone = SerializationHelper.Clone(
            () => {
                const material = new OpenPBRMaterial(name, this.getScene());
                material._transparencyMode = this.transparencyMode;
                return material;
            },
            this,
            { cloneTexturesOnlyOnce }
        );
        clone._transparencyMode = this._transparencyMode;

        for (const key in this._propertyList) {
            const value: PropertyType = this._propertyList[key].value;
            clone._propertyList[key].value = typeof value === "number" ? value : value.clone();
        }

        const textureClones = cloneTexturesOnlyOnce ? new Map<BaseTexture, BaseTexture>() : null;
        const cloneTexture = (texture: Nullable<BaseTexture>): Nullable<BaseTexture> => {
            if (!texture) {
                return null;
            }

            let copy = textureClones?.get(texture);
            if (!copy) {
                const source = texture.getInternalTexture()?.source;
                // Babylon Native creates a dynamic texture's image as a raw texture, so check the wrapper as well.
                const isLiveTexture =
                    texture.isRenderTarget ||
                    _IsDynamicTexture(texture) ||
                    source === InternalTextureSource.RenderTarget ||
                    source === InternalTextureSource.MultiRenderTarget ||
                    source === InternalTextureSource.Depth ||
                    source === InternalTextureSource.DepthStencil ||
                    source === InternalTextureSource.Dynamic;
                copy = isLiveTexture ? texture : (texture.clone() ?? texture);
                if (copy === texture) {
                    (clone._borrowedCloneTextures ??= new WeakSet()).add(texture);
                }
                textureClones?.set(texture, copy);
            }
            return copy;
        };

        for (const key in this._samplersList) {
            clone._samplersList[key].value = cloneTexture(this._samplersList[key].value);
        }
        clone._backgroundRefractionTexture = cloneTexture(this._backgroundRefractionTexture);
        if (clone._backgroundRefractionTexture !== this._backgroundRefractionTexture) {
            clone._ownedBackgroundRefractionTexture = clone._backgroundRefractionTexture;
        }
        clone._sssIrradianceTexture = this._sssIrradianceTexture;
        clone._sssDepthTexture = this._sssDepthTexture;

        if (this._environmentBRDFTexture !== clone._environmentBRDFTexture) {
            clone._environmentBRDFTexture = cloneTexture(this._environmentBRDFTexture);
        }

        // Preserve the channel layout of textures assigned by the glTF loader.
        for (const flag of OpenPBRMaterial._TextureChannelFlags) {
            clone[flag] = this[flag];
        }
        for (const setting of OpenPBRMaterial._QualitySettings) {
            (clone as any)[`_${setting}`] = (this as any)[`_${setting}`];
        }

        if (this._hasEmissionCoat) {
            // The loops above cloned its factors and textures.
            clone._setEmissionCoat(
                clone._emissionCoatWeight.value,
                clone._emissionCoatColor.value,
                clone._emissionCoatIor.value,
                clone._emissionCoatWeightTexture.value,
                clone._emissionCoatColorTexture.value,
                clone._emissionCoatNormalTexture.value
            );
        }

        clone.id = name;
        clone.name = name;

        this.stencil.copyTo(clone.stencil);

        this._clonePlugins(clone, rootUrl);

        return clone;
    }

    /**
     * Serializes this PBR Material.
     * @returns - An object with the serialized material.
     */
    public override serialize(): any {
        const serializationObject = super.serialize();
        serializationObject.customType = "BABYLON.OpenPBRMaterial";
        // The getter reads an unset transparency mode as opaque: leave it out, so that it parses as unset.
        if (this._transparencyMode == null) {
            delete serializationObject.transparencyMode;
        }

        // The inputs, under the names of their properties, and how their textures are read.
        for (const key in this._propertyList) {
            const property = this._propertyList[key];
            if (!this._emissionCoatProperties.includes(property)) {
                const value: PropertyType = property.value;
                serializationObject[key.substring(1)] = typeof value === "number" ? value : value.asArray();
            }
        }
        for (const key in this._samplersList) {
            const sampler = this._samplersList[key];
            const texture = this._emissionCoatSamplers.includes(sampler) ? undefined : _SerializeTexture(sampler.value);
            if (texture) {
                serializationObject[key.substring(1)] = texture;
            }
        }
        for (const flag of OpenPBRMaterial._TextureChannelFlags) {
            serializationObject[flag] = this[flag];
        }
        for (const setting of OpenPBRMaterial._QualitySettings) {
            serializationObject[setting] = this[setting];
        }

        // A custom or disabled environment BRDF, as clone keeps it. The scene's default isn't the material's to write.
        if (this._environmentBRDFTexture !== GetOpenPBREnvironmentBRDFTexture(this.getScene())) {
            const texture = this._environmentBRDFTexture ? _SerializeTexture(this._environmentBRDFTexture) : null;
            if (texture !== undefined) {
                serializationObject.environmentBRDFTexture = texture;
            }
            if (texture) {
                // Whether the table is RGBD-encoded is kept on its image, which Texture.serialize doesn't write.
                serializationObject.environmentBRDFTextureIsRGBD = this._environmentBRDFTexture!.isRGBD;
            }
        }

        // Written only when _setEmissionCoat has been called, so other materials serialize as before.
        if (this._hasEmissionCoat) {
            serializationObject._emissionCoat = {
                weight: this._emissionCoatWeight.value,
                color: this._emissionCoatColor.value.asArray(),
                ior: this._emissionCoatIor.value,
                weightTexture: _SerializeTexture(this._emissionCoatWeightTexture.value),
                colorTexture: _SerializeTexture(this._emissionCoatColorTexture.value),
                normalTexture: _SerializeTexture(this._emissionCoatNormalTexture.value),
            };
        }

        return serializationObject;
    }

    // Statics
    /**
     * Parses a PBR Material from a serialized object.
     * @param source - Serialized object.
     * @param scene - BJS scene instance.
     * @param rootUrl - url for the scene object
     * @returns - OpenPBRMaterial
     */
    public static override Parse(source: any, scene: Scene, rootUrl: string): OpenPBRMaterial {
        const material = SerializationHelper.Parse(() => new OpenPBRMaterial(source.name, scene), source, scene, rootUrl);

        if (source.stencil) {
            material.stencil.parse(source.stencil, scene, rootUrl);
        }

        // The inputs are set directly, as clone does, since the setters of the specular textures reset the channel
        // flags. An input missing from the source, as in one serialized before inputs were, keeps its default.
        for (const key in material._propertyList) {
            const property = material._propertyList[key];
            if (!material._emissionCoatProperties.includes(property)) {
                const value = _ParsePropertyValue(property.defaultValue, source[key.substring(1)]);
                if (value !== null) {
                    property.value = value;
                }
            }
        }
        for (const key in material._samplersList) {
            const sampler = material._samplersList[key];
            if (!material._emissionCoatSamplers.includes(sampler)) {
                sampler.value = _ParseTexture(source[key.substring(1)], scene, rootUrl);
            }
        }
        for (const flag of OpenPBRMaterial._TextureChannelFlags) {
            if (typeof source[flag] === "boolean") {
                material[flag] = source[flag];
            }
        }
        // Files written by development builds before these flags became serializable properties hold them under the
        // names of their fields.
        for (const flag of OpenPBRMaterial._FormerTextureChannelFlags) {
            if (typeof source[flag.substring(1)] !== "boolean" && typeof source[flag] === "boolean") {
                material[flag] = source[flag];
            }
        }
        for (const setting of OpenPBRMaterial._QualitySettings) {
            const value = source[setting];
            if (typeof value === "boolean" ? typeof material[setting] === "boolean" : Number.isFinite(value) && typeof material[setting] === "number") {
                (material as any)[`_${setting}`] = value;
            }
        }
        if (source.environmentBRDFTexture === null) {
            material._environmentBRDFTexture = null;
        } else if (source.environmentBRDFTexture) {
            const texture = _ParseTexture(source.environmentBRDFTexture, scene, rootUrl);
            if (texture) {
                const isRGBD = !!source.environmentBRDFTextureIsRGBD;
                texture.isRGBD = isRGBD;
                // A deferred texture has no image to keep the flag on until it loads.
                if (!texture.getInternalTexture()) {
                    (texture as Texture).onLoadObservable?.addOnce(() => (texture.isRGBD = isRGBD));
                }
                material._environmentBRDFTexture = texture;
            }
        }

        const emissionCoat = source._emissionCoat;
        if (emissionCoat) {
            // Its factors are read as the inputs are, so a malformed one keeps its default.
            const parseFactor = <T extends PropertyType>(property: Property<T>, value: unknown) =>
                (_ParsePropertyValue(property.defaultValue, value) as Nullable<T>) ?? property.defaultValue;
            material._setEmissionCoat(
                parseFactor(material._emissionCoatWeight, emissionCoat.weight),
                parseFactor(material._emissionCoatColor, emissionCoat.color),
                parseFactor(material._emissionCoatIor, emissionCoat.ior),
                _ParseTexture(emissionCoat.weightTexture, scene, rootUrl),
                _ParseTexture(emissionCoat.colorTexture, scene, rootUrl),
                _ParseTexture(emissionCoat.normalTexture, scene, rootUrl)
            );
        }

        Material._ParsePlugins(source, material, scene, rootUrl);

        return material;
    }

    /**
     * Force shader compilation
     * @param mesh - Define the mesh we want to force the compilation for
     * @param onCompiled - Define a callback triggered when the compilation completes
     * @param options - Define the options used to create the compilation
     */
    public override forceCompilation(mesh: AbstractMesh, onCompiled?: (material: Material) => void, options?: Partial<IMaterialCompilationOptions>): void {
        const localOptions = {
            clipPlane: false,
            useInstances: false,
            ...options,
        };

        if (!this._uniformBufferLayoutBuilt) {
            this.buildUniformLayout();
        }

        this._callbackPluginEventGeneric(MaterialPluginEvent.GetDefineNames, this._eventInfo);
        const checkReady = () => {
            if (this._breakShaderLoadedCheck) {
                return;
            }

            const defines = new OpenPBRMaterialDefines({
                ...(this._eventInfo.defineNames || {}),
                ...(this._samplerDefines || {}),
            });
            const effect = this._prepareEffect(mesh, mesh, defines, undefined, undefined, localOptions.useInstances, localOptions.clipPlane)!;
            this._notifyEffectCreated(effect, null);
            if (effect.isReady()) {
                if (onCompiled) {
                    onCompiled(this);
                }
            } else {
                effect.onCompileObservable.add(() => {
                    if (onCompiled) {
                        onCompiled(this);
                    }
                });
            }
        };
        checkReady();
    }

    /**
     * Checks that the lights the drawing effect uses are ready, such as the LTC textures of area lights. Only the lights
     * in its light slots are in the shader, and its defines say whether any of them needs checking.
     * @param scene the scene of the mesh
     * @param mesh the mesh to check
     * @param defines the prepared defines of the submesh
     * @param keptEffect the previous effect, if shader hot swapping keeps it drawing while the effect for the defines compiles
     * @returns true if the lights are ready
     */
    private _areShaderLightsReady(scene: Scene, mesh: AbstractMesh, defines: OpenPBRMaterialDefines, keptEffect: Nullable<Effect> = null): boolean {
        if (keptEffect) {
            // The kept effect was built for earlier defines, which may have had other lights in its slots. Check the lights now
            // in its own slots, which _bindsLightSlotsOf made sure get bound, against the kinds of light it was built for. The
            // OpenPBR direct lighting doesn't sample the batches of clustered light containers.
            return _AreLightsReadyForEffect(keptEffect, mesh.lightSources, true, false);
        }
        if (!defines["AREALIGHTUSED"]) {
            return true;
        }
        return AreLightsReady(scene, mesh, defines.LIGHTCOUNT, this._disableLighting);
    }

    /**
     * Tells whether the lights bound for the mesh fill the light slots of an effect, so that shader hot swapping can keep it
     * drawing while its replacement compiles. Lowering maxSimultaneousLights, or turning off the lighting of the scene or of the
     * material, binds fewer lights than a previous effect has slots for, and that effect would light the mesh with stale data.
     * @param scene the scene of the mesh
     * @param mesh the mesh to draw
     * @param effect the previous effect
     * @returns true if the lights bound for the mesh fill the light slots of the effect
     */
    private _bindsLightSlotsOf(scene: Scene, mesh: AbstractMesh, effect: Effect): boolean {
        // As bindForSubMesh binds them
        const boundLightCount = scene.lightsEnabled && !this._disableLighting ? Math.min(mesh.lightSources.length, this._maxSimultaneousLights) : 0;
        // Shader fallbacks can leave gaps in the light slots, so the highest slot must be bound
        const lightSlots = _GetEffectLightSlots(effect);
        return lightSlots.length === 0 || lightSlots[lightSlots.length - 1] < boundLightCount;
    }

    /**
     * Tells whether bindForSubMesh binds a usable BRDF lookup table for an effect that reads it, so that shader hot swapping can
     * keep it drawing while its replacement compiles. The direct lighting of an effect compiled with ENVIRONMENTBRDF divides by
     * the table. Setting environmentBRDFTexture to null, or to a table still loading, leaves nothing usable to bind, and the
     * effect decodes the table as RGBD only if it was compiled for an RGBD table.
     * @param effect the previous effect
     * @returns true if the effect doesn't read the table, or if the table is ready and decoded as the effect expects
     */
    private _bindsLookupTableOf(effect: Effect): boolean {
        // Read from the effect as it is now rather than through EffectHasDefine's cache: a shader fallback can still remove
        // ENVIRONMENTBRDF from an effect that is compiling.
        const defines = effect.defines;
        if (defines.indexOf("#define ENVIRONMENTBRDF\n") === -1) {
            return true;
        }
        const table = this._environmentBRDFTexture;
        const decodesRGBD = defines.indexOf("#define ENVIRONMENTBRDF_RGBD\n") !== -1;
        return !!table && table.isReady() && table.isRGBD === decodesRGBD;
    }

    /**
     * Tells whether the material renders the background refraction texture, as _prepareDefines sets REFRACTED_BACKGROUND while
     * the scene's textures are enabled.
     * @returns true if the material refracts the background
     */
    private _refractsBackground(): boolean {
        return this.hasTransparency && !!this._backgroundRefractionTexture && MaterialFlags.RefractionTextureEnabled;
    }

    /**
     * Tells whether the defines prepared for the material's current state read the BRDF lookup table (ENVIRONMENTBRDF), so that
     * readiness can wait for the table before _prepareDefines reads its isRGBD.
     * The table is the material's own data rather than a scene texture, like the LTC tables of area lights, so it doesn't
     * follow scene.texturesEnabled: the direct lighting divides by it to compensate its lobes. Without reflection textures, the
     * environment lighting still reads it whenever it runs, for the background refraction, or for the REFLECTION or
     * REFRACTED_BACKGROUND that disabled textures leave as they were.
     * @param scene the scene of the material
     * @param defines the defines of the submesh
     * @returns true if the prepared defines use the table
     */
    private _usesEnvironmentBRDF(scene: Scene, defines: OpenPBRMaterialDefines): boolean {
        if (!this._environmentBRDFTexture) {
            return false;
        }
        if (MaterialFlags.ReflectionTextureEnabled) {
            return true;
        }
        return scene.texturesEnabled ? this._refractsBackground() : defines.REFLECTION || defines.REFRACTED_BACKGROUND;
    }

    /**
     * Tells whether bindForSubMesh binds every emission coat texture an effect samples, so that shader hot swapping can keep
     * it drawing while its replacement compiles. A texture cleared from its slot, which may since have been disposed, is no
     * longer bound, and neither is any texture while textures are disabled.
     * @param scene the scene of the mesh
     * @param effect the previous effect
     * @returns true if the emission coat textures the effect samples are bound
     */
    private _bindsEmissionCoatTexturesOf(scene: Scene, effect: Effect): boolean {
        return this._emissionCoatSamplers.every((sampler) => (scene.texturesEnabled && !!sampler.value) || !EffectHasDefine(effect, sampler.textureDefine));
    }

    /**
     * Tells whether bindForSubMesh binds the texture of a sampler, and its uniforms, for an effect: the emission coat textures
     * only for an effect that samples them, the others whenever they are set.
     * @param sampler the sampler
     * @param effect the effect drawing
     * @returns true if the texture of the sampler is bound
     */
    private _bindsSamplerFor(sampler: Sampler, effect: Effect): boolean {
        return !this._emissionCoatSamplers.includes(sampler) || EffectHasDefine(effect, sampler.textureDefine);
    }

    /**
     * Specifies that the submesh is ready to be used.
     * @param mesh - BJS mesh.
     * @param subMesh - A submesh of the BJS mesh.  Used to check if it is ready.
     * @param useInstances - Specifies that instances should be used.
     * @returns - boolean indicating that the submesh is ready or not.
     */
    public override isReadyForSubMesh(mesh: AbstractMesh, subMesh: SubMesh, useInstances?: boolean): boolean {
        if (!this._uniformBufferLayoutBuilt) {
            this.buildUniformLayout();
        }

        const drawWrapper = subMesh._drawWrapper;

        if (drawWrapper.effect && this.isFrozen) {
            if (drawWrapper._wasPreviouslyReady && drawWrapper._wasPreviouslyUsingInstances === useInstances) {
                return true;
            }
        }

        if (!subMesh.materialDefines) {
            this._callbackPluginEventGeneric(MaterialPluginEvent.GetDefineNames, this._eventInfo);
            subMesh.materialDefines = new OpenPBRMaterialDefines({
                ...(this._eventInfo.defineNames || {}),
                ...(this._samplerDefines || {}),
            });
        }

        const defines = <OpenPBRMaterialDefines>subMesh.materialDefines;
        if (this._isReadyForSubMesh(subMesh)) {
            return true;
        }

        // Implicit scattering inputs come and go with the scene's geometry buffer, which no setter observes.
        if (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING !== this._usesScatteringTextures(defines.PREPASS)) {
            defines.markAsTexturesDirty();
        }

        const scene = this.getScene();
        const engine = scene.getEngine();

        // Whether the emission coat textures are sampled follows the emission, and an emission color changed in place marks
        // nothing dirty.
        if (defines._emissionCoatTexturesSampled !== this._samplesEmissionCoatTextures(scene)) {
            defines.markAsTexturesDirty();
        }

        if (defines._areTexturesDirty) {
            this._eventInfo.hasRenderTargetTextures = false;
            this._callbackPluginEventHasRenderTargetTextures(this._eventInfo);
            this._cacheHasRenderTargetTextures = this._eventInfo.hasRenderTargetTextures;
            // Before the defines read the table's isRGBD. This is blocking.
            if (this._usesEnvironmentBRDF(scene, defines) && !this._environmentBRDFTexture!.isReady()) {
                return false;
            }
            if (scene.texturesEnabled) {
                // Loop through samplers, check MaterialFlag and whether the texture is ready or not.
                for (const key in this._samplersList) {
                    const sampler = this._samplersList[key];
                    if (sampler.value && !this._emissionCoatSamplers.includes(sampler)) {
                        if (!sampler.value.isReadyOrNotBlocking()) {
                            return false;
                        }
                    }
                }
                // The normal textures are blocking, as PBRMaterial's bump texture: the defines read their format, known once loaded.
                for (const normalTexture of [this._geometryNormalTexture.value, this._geometryCoatNormalTexture.value]) {
                    if (normalTexture && !normalTexture.isReady() && !normalTexture.loadingError) {
                        return false;
                    }
                }

                const radianceTexture = this._getRadianceTexture();
                if (radianceTexture && MaterialFlags.ReflectionTextureEnabled) {
                    if (!radianceTexture.isReadyOrNotBlocking()) {
                        return false;
                    }
                    if (radianceTexture.irradianceTexture) {
                        if (!radianceTexture.irradianceTexture.isReadyOrNotBlocking()) {
                            return false;
                        }
                    } else {
                        // Not ready until spherical are ready too.
                        const internalTexture = radianceTexture.getInternalTexture();
                        if (!radianceTexture.sphericalPolynomial && internalTexture?._sphericalPolynomialPromise && !internalTexture._sphericalPolynomialComputed) {
                            return false;
                        }
                    }
                }

                if (this._environmentFuzzBRDFTexture && MaterialFlags.ReflectionTextureEnabled) {
                    // This is blocking.
                    if (!this._environmentFuzzBRDFTexture.isReady()) {
                        return false;
                    }
                }

                if (this._backgroundRefractionTexture && MaterialFlags.RefractionTextureEnabled) {
                    if (!this._backgroundRefractionTexture.isReadyOrNotBlocking()) {
                        return false;
                    }
                }

                const scattering = this.subsurfaceWeight > 0 || (this.transmissionWeight > 0 && this.transmissionDepth > 0);
                const irradiance = scattering ? this.sssIrradianceTexture : this._sssIrradianceTexture;
                const depth = scattering ? this.sssDepthTexture : this._sssDepthTexture;
                if (irradiance && depth && (!irradiance.isReady() || !depth.isReady())) {
                    return false;
                }
            }
        }

        this._eventInfo.isReadyForSubMesh = true;
        this._eventInfo.defines = defines;
        this._eventInfo.subMesh = subMesh;
        this._callbackPluginEventIsReadyForSubMesh(this._eventInfo);

        if (!this._eventInfo.isReadyForSubMesh) {
            return false;
        }

        if (defines._areImageProcessingDirty && this._imageProcessingConfiguration) {
            if (!this._imageProcessingConfiguration.isReady()) {
                return false;
            }
        }

        // Wait for the lights the shader uses, such as the LTC textures of area lights. While the defines prepared
        // earlier still apply, check them before preparing again; fresh or changed defines are checked once prepared.
        const definesWereProcessed = !defines.isDirty;
        if (definesWereProcessed && !this._areShaderLightsReady(scene, mesh, defines)) {
            return false;
        }

        if (!engine.getCaps().standardDerivatives && !mesh.isVerticesDataPresent(VertexBuffer.NormalKind)) {
            mesh.createNormals(true);
            Logger.Warn("OpenPBRMaterial: Normals have been created for the mesh: " + mesh.name);
        }

        if (!AreLightsTexturesReady(scene, mesh, this._maxSimultaneousLights, this._disableLighting)) {
            return false;
        }

        const previousEffect = subMesh.effect;
        const lightDisposed = defines._areLightsDisposed;
        const effect = this._prepareEffect(mesh, subMesh.getRenderingMesh(), defines, this.onCompiled, this.onError, useInstances, null, drawWrapper);

        let forceWasNotReadyPreviously = false;
        let keptPreviousEffect = false;

        if (effect) {
            this._notifyEffectCreated(effect, subMesh);

            // Use previous effect while new one is compiling, unless its light slots, its BRDF lookup table or its emission coat
            // textures would no longer all be bound, or it would decode a normal texture bound the wrong way
            if (
                this.allowShaderHotSwapping &&
                previousEffect &&
                !effect.isReady() &&
                this._bindsLightSlotsOf(scene, mesh, previousEffect) &&
                this._bindsLookupTableOf(previousEffect) &&
                this._bindsEmissionCoatTexturesOf(scene, previousEffect) &&
                _EffectDecodesNormalTextures(previousEffect, [
                    ["GEOMETRY_NORMAL", "GEOMETRY_NORMAL_TWOCHANNEL", this._geometryNormalTexture.value],
                    ["GEOMETRY_COAT_NORMAL", "GEOMETRY_COAT_NORMAL_TWOCHANNEL", this._geometryCoatNormalTexture.value],
                ])
            ) {
                // the draw wrapper holds the variant compiling, requested again from the engine cache until it is ready
                drawWrapper._holdEffect(effect);
                defines.markAsUnprocessed();
                keptPreviousEffect = true;

                forceWasNotReadyPreviously = this.isFrozen;

                if (lightDisposed) {
                    // re register in case it takes more than one frame.
                    defines._areLightsDisposed = true;
                    return false;
                }
            } else {
                scene.resetCachedMaterial();
                subMesh._takeEffect(effect, defines, this._materialContext);
            }
        }

        // Defines prepared just now can add lights, and an effect compiled earlier for the same defines can be ready at once.
        // While shader hot swapping keeps the previous effect drawing, check the lights of that effect instead.
        if (!definesWereProcessed && !this._areShaderLightsReady(scene, mesh, defines, keptPreviousEffect ? previousEffect : null)) {
            return false;
        }

        // Wait for the emission coat textures the effect drawing samples, as bindForSubMesh binds them: the effect just taken, or
        // the previous one while shader hot swapping keeps it drawing.
        for (const sampler of this._emissionCoatSamplers) {
            if (EffectHasDefine(subMesh.effect, sampler.textureDefine) && sampler.value && !sampler.value.isReadyOrNotBlocking()) {
                return false;
            }
        }

        // Request the blue noise texture once the defines sample it, so that it loads while their effect compiles; isReady also
        // starts a delayed load. Wait for it only if the effect drawing samples it, as bindForSubMesh binds it. Anisotropy, fuzz
        // and scattering sample it whether or not the scene's textures are enabled.
        const effectSamplesNoise = EffectUsesBlueNoiseSampler(subMesh.effect);
        if (effectSamplesNoise || UsesBlueNoiseSampler(defines)) {
            const noiseReady = !!_GetSceneBlueNoiseTexture(scene)?.isReady();
            if (effectSamplesNoise && !noiseReady) {
                return false;
            }
        }

        if (!subMesh.effect || !subMesh.effect.isReady()) {
            return false;
        }

        // The BRDF lookup table can stop being ready after the defines that use it were prepared, for example while it reloads.
        // An effect kept by shader hot swapping was checked by _bindsLookupTableOf.
        if (!keptPreviousEffect && defines.ENVIRONMENTBRDF && !this._environmentBRDFTexture?.isReady()) {
            return false;
        }

        defines._renderId = scene.getRenderId();
        drawWrapper._wasPreviouslyReady = forceWasNotReadyPreviously ? false : true;
        drawWrapper._wasPreviouslyUsingInstances = !!useInstances;

        this._checkScenePerformancePriority();

        return true;
    }

    /**
     * @returns the managed uniform buffer of the material, which bindForSubMesh binds to the "Material" uniform block
     * @internal
     */
    public override _getMaterialBlockUniformBuffer(): Nullable<UniformBuffer> {
        return this._uniformBuffer;
    }

    /**
     * Initializes the uniform buffer layout for the shader.
     */
    public override buildUniformLayout(): void {
        // Order is important !
        const ubo = this._uniformBuffer;
        ubo.addUniform("vTangentSpaceParams", 2);
        ubo.addUniform("vLightingIntensity", 4);

        ubo.addUniform("pointSize", 1);

        ubo.addUniform("vDebugMode", 2);
        ubo.addUniform("renderTargetSize", 2);
        ubo.addUniform("sssFragmentViewport", 4);
        ubo.addUniform("sssTextureViewport", 4);
        ubo.addUniform("cameraInfo", 4);
        ubo.addUniform("vTextureRepetitionHexTilingParams", 4);
        ubo.addUniform("backgroundRefractionMatrix", 16);
        ubo.addUniform("vBackgroundRefractionInfos", 3);
        PrepareUniformLayoutForIBL(ubo, true, true, true, true, true);

        Object.values(this._uniformsList).forEach((uniform) => {
            ubo.addUniform(uniform.name, uniform.numComponents);
        });

        Object.values(this._samplersList).forEach((sampler) => {
            ubo.addUniform(sampler.samplerInfoName, 2);
            ubo.addUniform(sampler.samplerMatrixName, 16);
        });

        super.buildUniformLayout();
    }

    /**
     * Binds the material data (this function is called even if mustRebind() returns false)
     * @param uniformBuffer defines the Uniform buffer to fill in.
     * @param scene defines the scene the material belongs to.
     * @param engine defines the engine the material belongs to.
     * @param subMesh the submesh to bind data for
     */
    public bindPropertiesForSubMesh(uniformBuffer: UniformBuffer, scene: Scene, engine: Engine, subMesh: SubMesh): void {
        // If min/max thickness is 0, avoid decomposing to determine the scaled thickness (it's always zero).
        if (this.geometryThickness === 0.0) {
            uniformBuffer.updateFloat("vGeometryThickness", 0);
        } else {
            subMesh.getRenderingMesh().getWorldMatrix().decompose(TmpVectors.Vector3[0]);
            const thicknessScale = Math.max(Math.abs(TmpVectors.Vector3[0].x), Math.abs(TmpVectors.Vector3[0].y), Math.abs(TmpVectors.Vector3[0].z));
            uniformBuffer.updateFloat("vGeometryThickness", this.geometryThickness * thicknessScale);
        }
    }

    /**
     * Binds the submesh data.
     * @param world - The world matrix.
     * @param mesh - The BJS mesh.
     * @param subMesh - A submesh of the BJS mesh.
     */
    public override bindForSubMesh(world: Matrix, mesh: Mesh, subMesh: SubMesh): void {
        const scene = this.getScene();

        const defines = <OpenPBRMaterialDefines>subMesh.materialDefines;
        if (!defines) {
            return;
        }

        const effect = subMesh.effect;

        if (!effect) {
            return;
        }

        this._activeEffect = effect;

        // Matrices Mesh.
        mesh.getMeshUniformBuffer().bindToEffect(effect, "Mesh");
        mesh.transferToEffect(world);

        const engine = scene.getEngine();

        // Binding unconditionally
        this._uniformBuffer.bindToEffect(effect, "Material");

        this.prePassConfiguration.bindForSubMesh(this._activeEffect, scene, mesh, world, this.isFrozen);

        MaterialHelperGeometryRendering.Bind(engine.currentRenderPassId, this._activeEffect, mesh, world, this);

        const camera = scene.activeCamera;
        if (camera) {
            this._uniformBuffer.updateFloat4("cameraInfo", camera.minZ, camera.maxZ, 0, 0);
        } else {
            this._uniformBuffer.updateFloat4("cameraInfo", 0, 0, 0, 0);
        }

        const hexParams = this.textureRepetitionHexTilingParams;
        this._uniformBuffer.updateFloat4("vTextureRepetitionHexTilingParams", hexParams[0], hexParams[1], hexParams[2], hexParams[3]);

        this._eventInfo.subMesh = subMesh;
        this._callbackPluginEventHardBindForSubMesh(this._eventInfo);

        // Normal Matrix
        if (defines.OBJECTSPACE_NORMALMAP) {
            world.toNormalMatrix(this._normalMatrix);
            this.bindOnlyNormalMatrix(this._normalMatrix);
        }

        const mustRebind = this._mustRebind(scene, effect, subMesh, mesh.visibility);
        const needToAlwaysBindUniformBuffers = engine._features.needToAlwaysBindUniformBuffers;

        // Bones
        BindBonesParameters(mesh, this._activeEffect, this.prePassConfiguration);

        // Vertex pulling
        if (this._vertexPullingMetadata) {
            BindVertexPullingUniforms(this._activeEffect, this._vertexPullingMetadata);
        }

        const ubo = this._uniformBuffer;
        if (mustRebind) {
            this.bindViewProjection(effect);
            const radianceTexture: Nullable<BaseTexture> = this._getRadianceTexture();

            if (!ubo.useUbo || !this.isFrozen || !ubo.isSync || subMesh._drawWrapper._forceRebindOnNextCall) {
                // Texture uniforms
                if (scene.texturesEnabled) {
                    // Loop through samplers and bind info and matrix for each texture.
                    for (const key in this._samplersList) {
                        const sampler = this._samplersList[key];
                        if (sampler.value && this._bindsSamplerFor(sampler, effect)) {
                            ubo.updateFloat2(sampler.samplerInfoName, sampler.value.coordinatesIndex, sampler.value.level);
                            BindTextureMatrix(sampler.value, ubo, sampler.samplerPrefix);
                        }
                    }

                    if (this.geometryNormalTexture || this.geometryCoatNormalTexture || EffectHasDefine(effect, this._emissionCoatNormalTexture.textureDefine)) {
                        if (scene._mirroredCameraPosition) {
                            ubo.updateFloat2("vTangentSpaceParams", this._invertNormalMapX ? 1.0 : -1.0, this._invertNormalMapY ? 1.0 : -1.0);
                        } else {
                            ubo.updateFloat2("vTangentSpaceParams", this._invertNormalMapX ? -1.0 : 1.0, this._invertNormalMapY ? -1.0 : 1.0);
                        }
                    }

                    BindIBLParameters(scene, defines, ubo, Color3.White(), radianceTexture, this.realTimeFiltering, true, true, true, true, true);
                }

                // Point size
                if (this.pointsCloud) {
                    ubo.updateFloat("pointSize", this.pointSize);
                }

                const uniformsArray = this._uniformsArray;
                for (let i = 0, len = uniformsArray.length; i < len; i++) {
                    const uniform = uniformsArray[i];
                    // Skip uniforms whose define is currently inactive. The shader only
                    // reads them inside the same #ifdef block, so the UBO bytes can stay
                    // stale. The full update will happen on the next bind once the
                    // define becomes active again.
                    if (uniform.requiredDefine !== undefined && !defines[uniform.requiredDefine]) {
                        continue;
                    }
                    // If the property actually defines a uniform, update it.
                    if (uniform.numComponents === 4) {
                        uniform.populateVectorFromLinkedProperties(TmpVectors.Vector4[0]);
                        ubo.updateVector4(uniform.name, TmpVectors.Vector4[0]);
                    } else if (uniform.numComponents === 3) {
                        uniform.populateVectorFromLinkedProperties(TmpVectors.Vector3[0]);
                        ubo.updateVector3(uniform.name, TmpVectors.Vector3[0]);
                    } else if (uniform.numComponents === 2) {
                        uniform.populateVectorFromLinkedProperties(TmpVectors.Vector2[0]);
                        ubo.updateFloat2(uniform.name, TmpVectors.Vector2[0].x, TmpVectors.Vector2[0].y);
                    } else if (uniform.numComponents === 1) {
                        ubo.updateFloat(uniform.name, uniform.linkedProperties[uniform.firstLinkedKey].value as number);
                    }
                }

                // Misc
                this._lightingInfos.x = this.directIntensity;
                this._lightingInfos.y = this.emissionLuminance;
                this._lightingInfos.z = this.environmentIntensity * scene.environmentIntensity;
                this._lightingInfos.w = 1.0; // This is used to be _specularIntensity.

                ubo.updateVector4("vLightingIntensity", this._lightingInfos);

                ubo.updateFloat2("vDebugMode", this.debugLimit, this.debugFactor);
            }

            // Textures
            if (scene.texturesEnabled) {
                // Loop through samplers and set textures
                for (const key in this._samplersList) {
                    const sampler = this._samplersList[key];
                    if (sampler.value && this._bindsSamplerFor(sampler, effect)) {
                        ubo.setTexture(sampler.samplerName, sampler.value);
                    }
                }

                BindIBLSamplers(scene, defines, ubo, radianceTexture, this.realTimeFiltering);

                if (defines.FUZZENVIRONMENTBRDF) {
                    ubo.setTexture("environmentFuzzBrdfSampler", this._environmentFuzzBRDFTexture);
                }

                if (defines.REFRACTED_BACKGROUND) {
                    // the sampler of the effect drawing, which can be the previous variant while the next one compiles
                    ubo.setTexture(
                        "backgroundRefractionSampler",
                        (defines.MULTIVIEW || defines.REFRACTED_BACKGROUND_EYE_LAYERS) && EffectHasDefine(effect, "REFRACTED_BACKGROUND_EYE_LAYERS")
                            ? (this._backgroundRefractionTexture as RenderTargetTexture)._eyeLayersTexture
                            : this._backgroundRefractionTexture
                    );
                    ubo.updateMatrix("backgroundRefractionMatrix", this._backgroundRefractionTexture!.getReflectionTextureMatrix());
                    TmpVectors.Vector3[1].set(Math.log2(this._backgroundRefractionTexture!.getSize().width), 0, 0);
                    ubo.updateVector3("vBackgroundRefractionInfos", TmpVectors.Vector3[1]);
                }

                if (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) {
                    const irradiance = this.sssIrradianceTexture;
                    const depth = this.sssDepthTexture;
                    if (irradiance && depth) {
                        const { width, height } = irradiance.getSize();
                        ubo.setTexture("sceneIrradianceSampler", irradiance);
                        ubo.setTexture("sceneDepthSampler", depth);
                        ubo.updateFloat2("renderTargetSize", width, height);
                        this._bindScatteringViewports(ubo, defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS, irradiance, depth);
                    }
                }
            }

            // Bound whether or not textures are enabled, for the effect drawing, which shader hot swapping can keep from before
            // the defines last changed.
            if (EffectHasDefine(effect, "ENVIRONMENTBRDF")) {
                ubo.setTexture("environmentBrdfSampler", this._environmentBRDFTexture);
            }
            if (EffectUsesBlueNoiseSampler(effect)) {
                ubo.setTexture("blueNoiseSampler", _GetSceneBlueNoiseTexture(scene));
            }

            // OIT with depth peeling
            if (this.getScene().useOrderIndependentTransparency && this.needAlphaBlendingForMesh(mesh)) {
                this.getScene().depthPeelingRenderer!.bind(effect);
            }

            this._eventInfo.subMesh = subMesh;
            this._callbackPluginEventBindForSubMesh(this._eventInfo);

            // Clip plane
            BindClipPlane(this._activeEffect, this, scene);

            this.bindEyePosition(effect);
        } else if (needToAlwaysBindUniformBuffers) {
            this._needToBindSceneUbo = true;
        }

        this.bindPropertiesForSubMesh(this._uniformBuffer, scene, scene.getEngine() as Engine, subMesh);

        // Lights
        if ((mustRebind || !this.isFrozen || needToAlwaysBindUniformBuffers) && scene.lightsEnabled && !this._disableLighting) {
            BindLights(scene, mesh, this._activeEffect, defines, this._maxSimultaneousLights);
        }

        if (mustRebind || !this.isFrozen) {
            // View
            this.bindView(effect);

            // Fog
            BindFogParameters(scene, mesh, this._activeEffect, true);

            // Morph targets
            if (defines.NUM_MORPH_INFLUENCERS) {
                BindMorphTargetParameters(mesh, this._activeEffect);
            }

            if (defines.BAKED_VERTEX_ANIMATION_TEXTURE) {
                mesh.bakedVertexAnimationManager?.bind(effect, defines.INSTANCES);
            }

            // image processing
            this._imageProcessingConfiguration._bindForViewport(this._activeEffect);

            // Log. depth
            BindLogDepth(defines, this._activeEffect, scene);
        }

        this._afterBind(mesh, this._activeEffect, subMesh);

        ubo.update();
    }

    /**
     * Returns the animatable textures.
     * If material have animatable metallic texture, then reflectivity texture will not be returned, even if it has animations.
     * @returns - Array of animatable textures.
     */
    public override getAnimatables(): IAnimatable[] {
        const results = super.getAnimatables();

        // Loop through samplers and push animated textures to list, once each, since samplers can share a texture.
        for (const key in this._samplersList) {
            const sampler = this._samplersList[key];
            if (sampler.value && sampler.value.animations && sampler.value.animations.length > 0 && results.indexOf(sampler.value) === -1) {
                results.push(sampler.value);
            }
        }

        if (this._radianceTexture && this._radianceTexture.animations && this._radianceTexture.animations.length > 0) {
            results.push(this._radianceTexture);
        }

        return results;
    }

    /** @internal */
    public override _getMaterialSamplerCountForLightBudget(defines: OpenPBRMaterialDefines): number {
        let count = defines._lightBudgetExtraSamplers;
        for (const key in this._samplersList) {
            const sampler = this._samplersList[key];
            // The emission coat textures take only the units the lights leave (_prepareEmissionCoatTextureDefines).
            if (defines[sampler.textureDefine] && !this._emissionCoatSamplers.includes(sampler)) {
                count++;
            }
        }
        return count;
    }

    /**
     * Returns an array of the actively used textures.
     * @returns - Array of BaseTextures
     */
    public override getActiveTextures(): BaseTexture[] {
        const activeTextures = super.getActiveTextures();

        // Loop through samplers and push active textures
        for (const key in this._samplersList) {
            const sampler = this._samplersList[key];
            if (sampler.value) {
                activeTextures.push(sampler.value);
            }
        }

        if (this._radianceTexture) {
            activeTextures.push(this._radianceTexture);
        }

        return activeTextures;
    }

    /**
     * Checks to see if a texture is used in the material.
     * @param texture - Base texture to use.
     * @returns - Boolean specifying if a texture is used in the material.
     */
    public override hasTexture(texture: BaseTexture): boolean {
        if (super.hasTexture(texture)) {
            return true;
        }

        // Loop through samplers and check each texture for equality
        for (const key in this._samplersList) {
            const sampler = this._samplersList[key];
            if (sampler.value === texture) {
                return true;
            }
        }

        if (this._radianceTexture === texture || this._backgroundRefractionTexture === texture) {
            return true;
        }

        // So that reloading the BRDF lookup table, or changing whether it is RGBD, prepares the defines that read it again.
        if (this._environmentBRDFTexture === texture) {
            return true;
        }

        return false;
    }

    /**
     * Sets the required values to the prepass renderer.
     * It can't be sets when subsurface scattering of this material is disabled.
     * When scene have ability to enable subsurface prepass effect, it will enable.
     * @returns - If prepass is enabled or not.
     */
    public override setPrePassRenderer(): boolean {
        return false;
    }

    /**
     * Disposes the resources of the material.
     * @param forceDisposeEffect - Forces the disposal of effects.
     * @param forceDisposeTextures - Forces the disposal of all textures.
     */
    public override dispose(forceDisposeEffect?: boolean, forceDisposeTextures?: boolean): void {
        this._breakShaderLoadedCheck = true;
        if (forceDisposeTextures) {
            const scene = this.getScene();
            const textures = new Set([this._radianceTexture, this._ownedBackgroundRefractionTexture]);
            if (this._environmentBRDFTexture !== (scene as any).openPBREnvironmentBRDFTexture) {
                textures.add(this._environmentBRDFTexture);
            }
            if (this._environmentFuzzBRDFTexture !== scene.environmentFuzzBRDFTexture) {
                textures.add(this._environmentFuzzBRDFTexture);
            }
            this._backgroundRefractionTexture = null;
            this._ownedBackgroundRefractionTexture = null;
            for (const key in this._samplersList) {
                textures.add(this._samplersList[key].value);
            }
            for (const texture of textures) {
                if (texture && !this._borrowedCloneTextures?.has(texture)) {
                    texture.dispose();
                }
            }
        }

        this._renderTargets.dispose();

        if (this._imageProcessingConfiguration && this._imageProcessingObserver) {
            this._imageProcessingConfiguration.onUpdateParameters.remove(this._imageProcessingObserver);
        }

        super.dispose(forceDisposeEffect, forceDisposeTextures);
    }

    /**
     * Returns the texture used for reflections.
     * @returns - Reflection texture if present.  Otherwise, returns the environment texture.
     */
    private _getRadianceTexture(): Nullable<BaseTexture> {
        if (this._radianceTexture) {
            return this._radianceTexture;
        }

        return this.getScene().environmentTexture;
    }

    private _prepareEffect(
        mesh: AbstractMesh,
        renderingMesh: AbstractMesh,
        defines: OpenPBRMaterialDefines,
        onCompiled: Nullable<(effect: Effect) => void> = null,
        onError: Nullable<(effect: Effect, errors: string) => void> = null,
        useInstances: Nullable<boolean> = null,
        useClipPlane: Nullable<boolean> = null,
        requester?: IEffectCreationOptions["requester"]
    ): Nullable<Effect> {
        this._prepareDefines(mesh, renderingMesh, defines, useInstances, useClipPlane);

        if (!defines.isDirty) {
            return null;
        }

        defines.markAsProcessed();

        const scene = this.getScene();
        const engine = scene.getEngine();

        // Fallbacks
        const fallbacks = new EffectFallbacks();
        let fallbackRank = 0;

        // HandleFallbacksForShadows only removes a light's shadow when SHADOWS is off, so a receiver whose shadow
        // samplers take it past the fragment texture units would lose its secondary lights and never its shadows.
        // Drop the shadows first and on their own, so the first retry keeps every light and every other feature. This also
        // goes before switching a mesh skinned on the GPU to CPU skinning, which would leave the fragment samplers as they are.
        let shadowFallbackRank = -1;
        if (defines.SHADOWS) {
            for (let lightIndex = 0; lightIndex < this._maxSimultaneousLights && defines["LIGHT" + lightIndex]; lightIndex++) {
                if (defines["SHADOW" + lightIndex]) {
                    shadowFallbackRank = fallbackRank;
                    fallbacks.addFallbackBeforeCPUSkinning(shadowFallbackRank, "SHADOW" + lightIndex);
                    // shadowsVertex writes a cascaded shadow's varyings under SHADOWCSM alone, and they are only
                    // declared with SHADOW: drop both.
                    if (defines["SHADOWCSM" + lightIndex]) {
                        fallbacks.addFallbackBeforeCPUSkinning(shadowFallbackRank, "SHADOWCSM" + lightIndex);
                    }
                }
            }
        }
        if (shadowFallbackRank >= 0) {
            fallbackRank++;
        }

        if (defines.FOG) {
            fallbacks.addFallback(fallbackRank, "FOG");
        }
        if (defines.SPECULARAA) {
            fallbacks.addFallback(fallbackRank, "SPECULARAA");
        }
        if (defines.POINTSIZE) {
            fallbacks.addFallback(fallbackRank, "POINTSIZE");
        }
        if (defines.LOGARITHMICDEPTH) {
            fallbacks.addFallback(fallbackRank, "LOGARITHMICDEPTH");
        }
        if (defines.PARALLAX) {
            fallbacks.addFallback(fallbackRank, "PARALLAX");
        }
        if (defines.PARALLAX_RHS) {
            fallbacks.addFallback(fallbackRank, "PARALLAX_RHS");
        }
        if (defines.PARALLAXOCCLUSION) {
            fallbacks.addFallback(fallbackRank++, "PARALLAXOCCLUSION");
        }

        if (defines.ENVIRONMENTBRDF) {
            fallbacks.addFallback(fallbackRank++, "ENVIRONMENTBRDF");
        }

        if (defines.TANGENT) {
            fallbacks.addFallback(fallbackRank++, "TANGENT");
        }

        // This removes each light after the first, one rank at a time. With a single light it returns 0, and the
        // fallbacks below could then share the shadows' rank: keep them after it.
        fallbackRank = Math.max(HandleFallbacksForShadows(defines, fallbacks, this._maxSimultaneousLights, fallbackRank), shadowFallbackRank + 1);

        if (defines.SPECULARTERM) {
            fallbacks.addFallback(fallbackRank++, "SPECULARTERM");
        }

        if (defines.USESPHERICALFROMREFLECTIONMAP) {
            fallbacks.addFallback(fallbackRank++, "USESPHERICALFROMREFLECTIONMAP");
        }

        if (defines.USEIRRADIANCEMAP) {
            fallbacks.addFallback(fallbackRank++, "USEIRRADIANCEMAP");
        }

        if (defines.NORMAL) {
            fallbacks.addFallback(fallbackRank++, "NORMAL");
        }

        if (defines.VERTEXCOLOR) {
            fallbacks.addFallback(fallbackRank++, "VERTEXCOLOR");
        }

        if (defines.MORPHTARGETS) {
            fallbacks.addFallback(fallbackRank++, "MORPHTARGETS");
        }

        if (defines.MULTIVIEW) {
            // After the shadows, which a retry drops on their own.
            fallbacks.addFallback(shadowFallbackRank + 1, "MULTIVIEW");
        }

        //Attributes
        const attribs = [VertexBuffer.PositionKind];

        if (defines.NORMAL) {
            attribs.push(VertexBuffer.NormalKind);
        }

        if (defines.TANGENT) {
            attribs.push(VertexBuffer.TangentKind);
        }

        for (let i = 1; i <= Constants.MAX_SUPPORTED_UV_SETS; ++i) {
            if (defines["UV" + i]) {
                attribs.push(`uv${i === 1 ? "" : i}`);
            }
        }

        if (defines.VERTEXCOLOR) {
            attribs.push(VertexBuffer.ColorKind);
        }

        PrepareAttributesForBones(attribs, mesh, defines, fallbacks);
        PrepareAttributesForInstances(attribs, defines);
        PrepareAttributesForMorphTargets(attribs, mesh, defines);
        PrepareAttributesForBakedVertexAnimation(attribs, mesh, defines);

        let shaderName = "openpbr";

        const uniforms = [
            "world",
            "view",
            "viewProjection",
            "projection",
            "vEyePosition",
            "viewportInfo",
            "inverseProjection",
            "renderTargetSize",
            "sssFragmentViewport",
            "sssTextureViewport",
            "vLightsType",
            "visibility",
            "vFogInfos",
            "vFogColor",
            "pointSize",
            "mBones",
            "normalMatrix",
            "vLightingIntensity",
            "logarithmicDepthConstant",
            "vTangentSpaceParams",
            "boneTextureInfo",
            "vDebugMode",
            "morphTargetTextureInfo",
            "morphTargetTextureIndices",
            "cameraInfo",
            "vTextureRepetitionHexTilingParams",
            "backgroundRefractionMatrix",
            "vBackgroundRefractionInfos",
        ];

        for (const uniformName in this._uniformsList) {
            uniforms.push(uniformName);
        }

        const samplers = ["environmentBrdfSampler", "boneSampler", "morphTargets", "oitDepthSampler", "oitFrontColorSampler", "areaLightsLTC1Sampler", "areaLightsLTC2Sampler"];

        if (defines.FUZZENVIRONMENTBRDF) {
            samplers.push("environmentFuzzBrdfSampler");
        }

        if (defines.REFRACTED_BACKGROUND) {
            samplers.push("backgroundRefractionSampler");
        }

        if (UsesBlueNoiseSampler(defines)) {
            samplers.push("blueNoiseSampler");
        }

        if (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) {
            samplers.push("sceneIrradianceSampler");
            samplers.push("sceneDepthSampler");
            if (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS) {
                samplers.push("sceneIrradianceSamplerR");
                samplers.push("sceneDepthSamplerR");
            }
        }

        for (const key in this._samplersList) {
            const sampler = this._samplersList[key];
            samplers.push(sampler.samplerName);

            // Push uniforms for texture infos and matrix
            uniforms.push(sampler.samplerInfoName);
            uniforms.push(sampler.samplerMatrixName);
        }

        PrepareUniformsAndSamplersForIBL(uniforms, samplers, true);

        const uniformBuffers = ["Material", "Scene", "Mesh"];

        const indexParameters = { maxSimultaneousLights: this._maxSimultaneousLights, maxSimultaneousMorphTargets: defines.NUM_MORPH_INFLUENCERS };

        this._eventInfo.fallbacks = fallbacks;
        this._eventInfo.fallbackRank = fallbackRank;
        this._eventInfo.defines = defines;
        this._eventInfo.uniforms = uniforms;
        this._eventInfo.attributes = attribs;
        this._eventInfo.samplers = samplers;
        this._eventInfo.uniformBuffersNames = uniformBuffers;
        this._eventInfo.customCode = undefined;
        this._eventInfo.mesh = mesh;
        this._eventInfo.indexParameters = indexParameters;
        this._callbackPluginEventGeneric(MaterialPluginEvent.PrepareEffect, this._eventInfo);

        MaterialHelperGeometryRendering.AddUniformsAndSamplers(uniforms, samplers);

        PrePassConfiguration.AddUniforms(uniforms);
        PrePassConfiguration.AddSamplers(samplers);
        AddClipPlaneUniforms(uniforms);

        // Vertex pulling metadata uniforms
        if (this._useVertexPulling) {
            const geometry = (renderingMesh as Mesh)?.geometry;
            if (geometry) {
                this._vertexPullingMetadata = PrepareVertexPullingUniforms(geometry);
                if (this._vertexPullingMetadata) {
                    this._vertexPullingMetadata.forEach((_, attribute) => {
                        uniforms.push(`vp_${attribute}_info`);
                    });
                }
            }
        } else {
            this._vertexPullingMetadata = null;
        }

        if (ImageProcessingConfiguration) {
            ImageProcessingConfiguration.PrepareUniforms(uniforms, defines);
            ImageProcessingConfiguration.PrepareSamplers(samplers, defines);
        }

        PrepareUniformsAndSamplersList(<IEffectCreationOptions>{
            uniformsNames: uniforms,
            uniformBuffersNames: uniformBuffers,
            samplers: samplers,
            defines: defines,
            maxSimultaneousLights: this._maxSimultaneousLights,
            shaderLanguage: this._shaderLanguage,
        });

        const csnrOptions: ICustomShaderNameResolveOptions = {};

        if (this.customShaderNameResolve) {
            shaderName = this.customShaderNameResolve(shaderName, uniforms, uniformBuffers, samplers, defines, attribs, csnrOptions);
        }

        const join = defines.toString();
        const effect = engine.createEffect(
            shaderName,
            <IEffectCreationOptions>{
                attributes: attribs,
                uniformsNames: uniforms,
                uniformBuffersNames: uniformBuffers,
                samplers: samplers,
                defines: join,
                fallbacks: fallbacks,
                onCompiled: onCompiled,
                onError: onError,
                requester,
                indexParameters,
                processFinalCode: csnrOptions.processFinalCode,
                processCodeAfterIncludes: this._eventInfo.customCode,
                multiTarget: defines.PREPASS,
                shaderLanguage: this._shaderLanguage,
                extraInitializationsAsync: OpenPBRMaterial._ShaderLoader.getLoadCallback(this._shaderLanguage),
            },
            engine
        );

        this._eventInfo.customCode = undefined;

        return effect;
    }

    /**
     * Tells whether the emission coat has textures to sample. They stand in for coat textures that the glTF loader merges
     * with a tint and only change the emission, so they are not sampled while the material emits nothing, nor while
     * textures are disabled.
     * @param scene the scene of the material
     * @returns true if the emission coat has textures to sample
     */
    private _samplesEmissionCoatTextures(scene: Scene): boolean {
        if (!this._emissionCoatWeightTexture.value && !this._emissionCoatColorTexture.value && !this._emissionCoatNormalTexture.value) {
            return false;
        }
        const emissionColor = this.emissionColor;
        return scene.texturesEnabled && this.emissionLuminance !== 0 && (emissionColor.r !== 0 || emissionColor.g !== 0 || emissionColor.b !== 0);
    }

    /**
     * Sets the defines of the emission coat textures, and the UV defines of those sampled. They take only the fragment texture
     * units that the material, its lights and their shadows leave, since PrepareDefinesForLights fitted those without them, so
     * that they never change the lighting. The weight texture takes a unit first, then the color texture, then the normal
     * texture, and the factors apply alone for those left out. On WebGPU, where WGSL declares a sampler with each texture,
     * they also stay within the samplers the device allows per shader stage. They read the shared varying of their UV set and
     * apply their texture matrix in the fragment shader, so they add no varying of their own. Like the light budget, this
     * runs when the lights, textures or image processing are dirty; isReadyForSubMesh marks the textures dirty when
     * _samplesEmissionCoatTextures changes.
     * @param scene the scene of the material
     * @param defines the defines to update, with their lights prepared
     * @returns true if the textures sampled changed outside a pass over the textures, which must then prepare their UV defines
     */
    private _prepareEmissionCoatTextureDefines(scene: Scene, defines: OpenPBRMaterialDefines): boolean {
        if (!(defines._areLightsDirty || defines._areTexturesDirty || defines._areImageProcessingDirty)) {
            return false;
        }
        const sampled = this._samplesEmissionCoatTextures(scene);
        defines._emissionCoatTexturesSampled = sampled;
        let unitsLeft = 0;
        if (sampled) {
            const engine = scene.getEngine();
            const maxTextures = engine.getCaps().maxTexturesImageUnits;
            const maxSamplers = (engine as { currentLimits?: { maxSamplersPerShaderStage?: number } }).currentLimits?.maxSamplersPerShaderStage;
            const units = Math.min(typeof maxTextures === "number" ? maxTextures : Number.POSITIVE_INFINITY, maxSamplers ?? Number.POSITIVE_INFINITY);
            unitsLeft = units - _GetFragmentSamplerUnitsUsed(scene, this, defines);
        }
        let changed = false;
        for (const sampler of this._emissionCoatSamplers) {
            const texture = sampler.value;
            const sample = !!texture && unitsLeft > 0;
            if (!!defines[sampler.textureDefine] !== sample) {
                changed = true;
            }
            defines[sampler.textureDefine] = sample;
            if (sample) {
                unitsLeft--;
                if (defines._areTexturesDirty) {
                    defines._needUVs = true;
                    defines[sampler.textureDefine + "DIRECTUV"] = texture.coordinatesIndex + 1;
                    defines["MAINUV" + (texture.coordinatesIndex + 1)] = true;
                    defines[sampler.textureDefine + "_GAMMA"] = texture.gammaSpace;
                }
            }
        }
        return changed && !defines._areTexturesDirty;
    }

    private _prepareDefines(
        mesh: AbstractMesh,
        renderingMesh: AbstractMesh,
        defines: OpenPBRMaterialDefines,
        useInstances: Nullable<boolean> = null,
        useClipPlane: Nullable<boolean> = null
    ): void {
        const useThinInstances = renderingMesh.hasThinInstances;

        const scene = this.getScene();
        const engine = scene.getEngine();

        // Multiview
        PrepareDefinesForMultiview(scene, defines);

        // PrePass
        const oit = this.needAlphaBlendingForMesh(mesh) && this.getScene().useOrderIndependentTransparency;
        PrepareDefinesForPrePass(scene, defines, this.canRenderToMRT && !oit);

        // Order independant transparency
        PrepareDefinesForOIT(scene, defines, oit);

        MaterialHelperGeometryRendering.PrepareDefines(engine.currentRenderPassId, mesh, defines);

        // Textures
        if (defines._areTexturesDirty) {
            defines._needUVs = false;
            for (let i = 1; i <= Constants.MAX_SUPPORTED_UV_SETS; ++i) {
                defines["MAINUV" + i] = false;
            }
            if (scene.texturesEnabled) {
                // Loop through samplers and prepare defines for each texture
                for (const key in this._samplersList) {
                    const sampler = this._samplersList[key];
                    if (this._emissionCoatSamplers.includes(sampler)) {
                        continue;
                    }
                    if (sampler.value) {
                        PrepareDefinesForMergedUV(sampler.value, defines, sampler.textureDefine);
                        defines[sampler.textureDefine + "_GAMMA"] = sampler.value.gammaSpace;
                    } else {
                        defines[sampler.textureDefine] = false;
                    }
                }

                const radianceTexture = this._getRadianceTexture();
                // OpenPBR evaluates the irradiance per pixel: it samples it along the perturbed normal, the fuzz normal and the
                // scattering direction, with the diffuse roughness of each pixel, which a value per vertex can't follow.
                PrepareDefinesForIBL(scene, radianceTexture, defines, this.realTimeFiltering, this.realTimeFilteringQuality, false);

                if (this._baseMetalnessTexture) {
                    defines.AOSTOREINMETALMAPRED = this._useAmbientOcclusionFromMetallicTextureRed;
                }

                defines.SPECULAR_WEIGHT_IN_ALPHA = this._useSpecularWeightFromAlpha || this.useSpecularWeightFromTextureAlpha;
                defines.SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE = this._useSpecularWeightFromSpecularColorTexture;
                defines.SPECULAR_ROUGHNESS_ANISOTROPY_FROM_TANGENT_TEXTURE = this._useSpecularRoughnessAnisotropyFromTangentTexture;
                defines.COAT_ROUGHNESS_ANISOTROPY_FROM_TANGENT_TEXTURE = this._useCoatRoughnessAnisotropyFromTangentTexture;
                defines.COAT_ROUGHNESS_FROM_GREEN_CHANNEL = this._useCoatRoughnessFromGreenChannel;
                defines.SPECULAR_ROUGHNESS_FROM_METALNESS_TEXTURE_GREEN = this._useRoughnessFromMetallicTextureGreen;
                defines.FUZZ_ROUGHNESS_FROM_TEXTURE_ALPHA = this._useFuzzRoughnessFromTextureAlpha;
                defines.SUBSURFACE_WEIGHT_FROM_TEXTURE_ALPHA = this._useSubsurfaceWeightFromTextureAlpha;
                defines.BASE_METALNESS_FROM_METALNESS_TEXTURE_BLUE = this._useMetallicFromMetallicTextureBlue;
                defines.THIN_FILM_THICKNESS_FROM_THIN_FILM_TEXTURE = this._useThinFilmThicknessFromTextureGreen;
                defines.GEOMETRY_THICKNESS_FROM_GREEN_CHANNEL = this._useGeometryThicknessFromGreenChannel;
                defines.GEOMETRY_OPACITY_FROM_TEXTURE_ALPHA = this.useGeometryOpacityFromTextureAlpha;

                if (this.geometryNormalTexture) {
                    if (this._useParallax && this.baseColorTexture && MaterialFlags.DiffuseTextureEnabled) {
                        defines.PARALLAX = true;
                        defines.PARALLAX_RHS = scene.useRightHandedSystem;
                        defines.PARALLAXOCCLUSION = !!this._useParallaxOcclusion;
                    } else {
                        defines.PARALLAX = false;
                    }
                    defines.OBJECTSPACE_NORMALMAP = this._useObjectSpaceNormalMap;
                    // A two-channel normal map stores X and Y: the shader rebuilds Z. An object space normal has no sign to rebuild Z from.
                    defines.GEOMETRY_NORMAL_TWOCHANNEL = !this._useObjectSpaceNormalMap && IsTwoChannelTexture(this.geometryNormalTexture);
                } else {
                    defines.PARALLAX = false;
                    defines.PARALLAX_RHS = false;
                    defines.PARALLAXOCCLUSION = false;
                    defines.OBJECTSPACE_NORMALMAP = false;
                    defines.GEOMETRY_NORMAL_TWOCHANNEL = false;
                }
                // The coat normal is in tangent space whatever the geometry normal's space.
                defines.GEOMETRY_COAT_NORMAL_TWOCHANNEL = IsTwoChannelTexture(this.geometryCoatNormalTexture);

                if (this.hasTransparency) {
                    defines.REFRACTED_BACKGROUND = this._refractsBackground();
                    defines.REFRACTION_HIGH_QUALITY_BLUR = this._refractionHighQualityBlur;
                    defines.REFRACTED_LIGHTS = true;
                    const radianceTexture = this._getRadianceTexture();
                    if (radianceTexture) {
                        defines.REFRACTED_ENVIRONMENT = MaterialFlags.RefractionTextureEnabled;
                    } else {
                        defines.REFRACTED_ENVIRONMENT = false;
                    }
                } else {
                    defines.REFRACTED_BACKGROUND = false;
                    defines.REFRACTED_LIGHTS = false;
                    defines.REFRACTED_ENVIRONMENT = false;
                }

                if (this._shouldUseAlphaFromBaseColorTexture()) {
                    defines.ALPHA_FROM_BASE_COLOR_TEXTURE = true;
                } else {
                    defines.ALPHA_FROM_BASE_COLOR_TEXTURE = false;
                }
            }

            // The BRDF lookup table, whether or not the scene's textures are enabled (see _usesEnvironmentBRDF).
            if (this._usesEnvironmentBRDF(scene, defines)) {
                defines.ENVIRONMENTBRDF = true;
                defines.ENVIRONMENTBRDF_RGBD = this._environmentBRDFTexture!.isRGBD;
            } else {
                defines.ENVIRONMENTBRDF = false;
                defines.ENVIRONMENTBRDF_RGBD = false;
            }

            if (this._lightFalloff === Material.LIGHTFALLOFF_STANDARD) {
                defines.USEPHYSICALLIGHTFALLOFF = false;
                defines.USEGLTFLIGHTFALLOFF = false;
            } else if (this._lightFalloff === Material.LIGHTFALLOFF_GLTF) {
                defines.USEPHYSICALLIGHTFALLOFF = false;
                defines.USEGLTFLIGHTFALLOFF = true;
            } else {
                defines.USEPHYSICALLIGHTFALLOFF = true;
                defines.USEGLTFLIGHTFALLOFF = false;
            }

            if (!this.backFaceCulling && this._twoSidedLighting) {
                defines.TWOSIDEDLIGHTING = true;
            } else {
                defines.TWOSIDEDLIGHTING = false;
            }

            // We need it to not invert normals in two sided lighting mode (based on the winding of the face)
            defines.MIRRORED = !!scene._mirroredCameraPosition;

            defines.SPECULARAA = engine.getCaps().standardDerivatives && this._enableSpecularAntiAliasing;
        }

        if (defines._areTexturesDirty || defines._areMiscDirty) {
            defines.ALPHATESTVALUE = `${this._alphaCutOff}${this._alphaCutOff % 1 === 0 ? "." : ""}`;
            defines.PREMULTIPLYALPHA = this.alphaMode === Constants.ALPHA_PREMULTIPLIED || this.alphaMode === Constants.ALPHA_PREMULTIPLIED_PORTERDUFF;
            defines.ALPHABLEND = this.needAlphaBlendingForMesh(mesh);
            // Alpha sources that only affect blending, such as vertex and instance color alpha, apply only when the
            // transparency mode blends or is left unset. An override of needAlphaBlendingForMesh can blend a material
            // whose transparency mode does not, to fade it with the mesh visibility: the shader keeps it opaque.
            defines.TRANSPARENCY_MODE_BLENDS = this._transparencyMode == null || this._transparencyModeIsBlend;
        }

        if (defines._areTexturesDirty) {
            defines.TEXTURE_REPETITION_MODE = engine.version > 1 || engine.isWebGPU ? this.textureRepetitionMode : 0;
            defines.EMISSION_COAT = this._hasEmissionCoat;
        }

        if (defines._areImageProcessingDirty && this._imageProcessingConfiguration) {
            this._imageProcessingConfiguration.prepareDefines(defines);
        }

        defines.FORCENORMALFORWARD = this._forceNormalForward;

        defines.RADIANCEOCCLUSION = this._useRadianceOcclusion;

        defines.HORIZONOCCLUSION = this._useHorizonOcclusion;

        if ((this.specularRoughnessAnisotropy > 0.0 || this.coatRoughnessAnisotropy > 0.0) && MaterialFlags.ReflectionTextureEnabled) {
            // ANISOTROPIC is used to include common shader functions needed for anisotropy
            // ANISOTROPIC_BASE is used to process anisotropy for the base layer
            // ANISOTROPIC_COAT is used to process anisotropy for the coat layer
            defines.ANISOTROPIC = true;
            if (!mesh.isVerticesDataPresent(VertexBuffer.TangentKind)) {
                defines._needUVs = true;
                defines.MAINUV1 = true;
            }
            if (this._useGltfStyleAnisotropy) {
                defines.USE_GLTF_STYLE_ANISOTROPY = true;
            }
            defines.ANISOTROPIC_BASE = this.specularRoughnessAnisotropy > 0.0;
            defines.ANISOTROPIC_COAT = this.coatRoughnessAnisotropy > 0.0;
        } else {
            defines.ANISOTROPIC = false;
            defines.USE_GLTF_STYLE_ANISOTROPY = false;
            defines.ANISOTROPIC_BASE = false;
            defines.ANISOTROPIC_COAT = false;
        }

        defines.THIN_FILM = this.thinFilmWeight > 0.0;
        defines.IRIDESCENCE = this.thinFilmWeight > 0.0;
        defines.GEOMETRY_THIN_WALLED = this.geometryThinWalled != 0;
        // A thin wall transmits light without bending it, so it has no refraction for dispersion to spread over wavelengths.
        defines.DISPERSION = this.transmissionDispersionScale > 0.0 && !defines.GEOMETRY_THIN_WALLED;
        defines.SCATTERING = this.hasScattering;
        const _sssSampleCounts = [8, 16, 32];
        defines.SSS_SAMPLE_COUNT = _sssSampleCounts[this._sssQuality] ?? 16;
        defines.TRANSMISSION_SLAB = this.transmissionWeight > 0;
        defines.TRANSMISSION_SLAB_VOLUME = this.transmissionWeight > 0 && this.transmissionDepth > 0;
        defines.SUBSURFACE_SLAB = this.subsurfaceWeight > 0;
        defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING = this._usesScatteringTextures(defines.PREPASS);
        const irradiance = defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING ? this.sssIrradianceTexture : null;
        // The irradiance a geometry buffer renderer renders has no direct light, so the shader adds it analytically. This depends on
        // which renderer renders the bound irradiance, not on which one is the scene's: another can render it as a custom render target.
        const scatteringGBuffer = !!irradiance && GeometryBufferRenderer._IsIrradianceWithoutDirectLight(irradiance);
        // the geometry buffer when both inputs are its textures, whether resolved from it or assigned
        const geometryBuffer = irradiance ? this._getScatteringGeometryBuffer(irradiance, this.sssDepthTexture!) : null;
        // with multiview, both eyes convolve their own view when the geometry buffer holds the view of each eye
        // (see RenderTargetTexture._renderEyeTargetsInMultiview)
        const scatteringEyeTargets = !!defines.MULTIVIEW && !!geometryBuffer?._renderEyeTargetsInMultiview;
        // Both can change while the inputs stay bound: an implicit input follows the scene's geometry buffer renderer, which no setter observes.
        if (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER !== scatteringGBuffer || defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS !== scatteringEyeTargets) {
            defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER = scatteringGBuffer;
            defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS = scatteringEyeTargets;
            defines.markAsUnprocessed();
        }
        defines.FUZZ = this.fuzzWeight > 0 && MaterialFlags.ReflectionTextureEnabled;

        if (defines.FUZZ) {
            if (!mesh.isVerticesDataPresent(VertexBuffer.TangentKind)) {
                defines._needUVs = true;
                defines.MAINUV1 = true;
            }
            this._environmentFuzzBRDFTexture = GetEnvironmentFuzzBRDFTexture(this.getScene());
            defines.FUZZ_IBL_SAMPLES = this.fuzzSampleNumber;
        } else {
            this._environmentFuzzBRDFTexture = null;
            defines.FUZZ_IBL_SAMPLES = 0;
        }
        defines.FUZZENVIRONMENTBRDF = scene.texturesEnabled && !!this._environmentFuzzBRDFTexture;

        // Misc.
        if (defines._areMiscDirty) {
            PrepareDefinesForMisc(
                mesh,
                scene,
                this._useLogarithmicDepth,
                this.pointsCloud,
                this.fogEnabled,
                this.needAlphaTestingForMesh(mesh),
                defines,
                this._applyDecalMapAfterDetailMap,
                this._useVertexPulling,
                renderingMesh,
                this._isVertexOutputInvariant
            );
            defines.UNLIT = this._unlit || ((this.pointsCloud || this.wireframe) && !mesh.isVerticesDataPresent(VertexBuffer.NormalKind));
            defines.DEBUGMODE = this._debugMode;
        }

        // Values that need to be evaluated on every frame
        PrepareDefinesForFrameBoundValues(scene, engine, this, defines, useInstances ? true : false, useClipPlane, useThinInstances);

        // In multiview, a background rendered for the scene's camera holds the view of each eye in a layer
        const backgroundEyeLayers = defines.REFRACTED_BACKGROUND ? GetMultiviewEyeLayers(this._backgroundRefractionTexture, defines.MULTIVIEW) : null;
        const backgroundEyeLayersHighp = EyeLayersNeedHighPrecision(backgroundEyeLayers);
        if (defines.REFRACTED_BACKGROUND_EYE_LAYERS !== !!backgroundEyeLayers || defines.REFRACTED_BACKGROUND_EYE_LAYERS_HIGHP !== backgroundEyeLayersHighp) {
            defines.REFRACTED_BACKGROUND_EYE_LAYERS = !!backgroundEyeLayers;
            defines.REFRACTED_BACKGROUND_EYE_LAYERS_HIGHP = backgroundEyeLayersHighp;
            defines.markAsUnprocessed();
        }

        const extraSamplers =
            Number(defines.FUZZENVIRONMENTBRDF) +
            Number(UsesBlueNoiseSampler(defines)) +
            Number(defines.REFRACTED_BACKGROUND) +
            (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING ? (defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS ? 4 : 2) : 0);
        if (defines._lightBudgetExtraSamplers !== extraSamplers) {
            defines._lightBudgetExtraSamplers = extraSamplers;
            defines.markAsLightDirty();
        }
        defines._needNormals = true;

        // Prepare the material and plugin sampler flags before budgeting the light samplers.
        this._eventInfo.defines = defines;
        this._eventInfo.mesh = mesh;
        this._callbackPluginEventPrepareDefinesBeforeAttributes(this._eventInfo);

        PrepareDefinesForLights(scene, mesh, defines, true, this._maxSimultaneousLights, this._disableLighting, this);

        if (this._prepareEmissionCoatTextureDefines(scene, defines)) {
            // The emission coat textures changed outside a pass over the textures, which sets the UV defines: prepare with one.
            defines.markAsTexturesDirty();
            this._prepareDefines(mesh, renderingMesh, defines, useInstances, useClipPlane);
            return;
        }

        // Attribs
        // Vertex alpha is gated by TRANSPARENCY_MODE_BLENDS in the shader, which follows transparencyMode changes.
        PrepareDefinesForAttributes(mesh, defines, true, true, true, true);

        // External config
        this._callbackPluginEventPrepareDefines(this._eventInfo);
    }
}

let _Registered = false;
/**
 * Register side effects for openpbrMaterial.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterOpenpbrMaterial(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    // OpenPBRMaterial serializes its image processing configuration, so the parser must be registered for clone/parse to work.
    RegisterImageProcessingConfiguration();

    RegisterClass("BABYLON.OpenPBRMaterial", OpenPBRMaterial);
}
