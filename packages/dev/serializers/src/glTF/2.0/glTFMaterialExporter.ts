/* eslint-disable @typescript-eslint/prefer-promise-reject-errors */
/* eslint-disable github/no-then */
/* eslint-disable babylonjs/available */

import {
    type ITextureInfo,
    type IMaterial,
    type IMaterialPbrMetallicRoughness,
    type IMaterialOcclusionTextureInfo,
    type ISampler,
    type IImage,
    ImageMimeType,
    MaterialAlphaMode,
    TextureMagFilter,
    TextureMinFilter,
    TextureWrapMode,
} from "babylonjs-gltf2interface";

import { type DeepImmutable, type Nullable } from "core/types";
import { Color3, Color4 } from "core/Maths/math.color";
import { Scalar } from "core/Maths/math.scalar";
import { Tools } from "core/Misc/tools";
import { GetTextureDataAsync, TextureTools, WhenTextureReadyAsync, _IsCompressedTextureFormat } from "core/Misc/textureTools";
import { NullEngine } from "core/Engines/nullEngine";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { type InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { Texture } from "core/Materials/Textures/texture";
import { RawTexture } from "core/Materials/Textures/rawTexture";

import { type Scene } from "core/scene";

import { type GLTFExporter } from "./glTFExporter";
import { Constants } from "core/Engines/constants";
import { EncodeImageAsync } from "core/Misc/dumpTools";

import { type Material } from "core/Materials/material";
import { type StandardMaterial } from "core/Materials/standardMaterial";
import { PBRBaseMaterial } from "core/Materials/PBR/pbrBaseMaterial";
import { SpecularPowerToRoughness } from "core/Helpers/materialConversionHelper";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { MergeTexturesAsync, CreateRGBAConfiguration, CreateTextureInput, CreateConstantInput } from "core/Materials/Textures/textureMerger";
import { CreateFactorOperand, CreateTextureOperand, MultiplyTexturesAsync, TextureChannel } from "core/Materials/Textures/textureProcessor";
import {
    EncodeDisplayGammaRGBAsSRGB,
    GetCachedImageAsync,
    GetFileExtensionFromMimeType,
    GetUnreadableTexelsReason,
    type ITexelsReadBack,
    ReadTexelsAsSRGBAsync,
    ReadTexelsAsStoredAsync,
    StoresSRGB,
    SwapReadBackBGRA,
    TextureSourceChangedError,
} from "../../exportImageUtils";
import { CopyTextureSampling, GetEffectiveSamplingMode, GetSampledTextureKey, GetTextureImageSource } from "./glTFUtilities";
import { type ProceduralTexture } from "core/Materials/Textures/Procedurals/proceduralTexture";

const Epsilon = 1e-6;
const DielectricSpecular = new Color3(0.04, 0.04, 0.04) as DeepImmutable<Color3>;
const MaxSpecularPower = 1024;
// How many times a texture's image can be replaced while its verified export reads it, before the texture is not exported
const MaxSourceChanges = 3;
const White = Color3.White() as DeepImmutable<Color3>;
const Black = Color3.BlackReadOnly;

/**
 * Interface for storing specular glossiness factors
 * @internal
 */
interface IPBRSpecularGlossiness {
    /**
     * Represents the linear diffuse factors of the material
     */
    diffuseColor: Color3;
    specularColor: Color3;
    glossiness: number;
}

interface IPBRMetallicRoughness {
    baseColor: Color3;
    metallic: Nullable<number>;
    roughness: Nullable<number>;
    metallicRoughnessTextureData?: Nullable<Blob>;
    baseColorTextureData?: Nullable<Blob>;
}

/**
 * @param mimeType the MIME type requested by the user
 * @returns true if the given mime type is compatible with glTF
 */
/**
 * An image of a texture, and the sampler it is exported with, captured together when a slot decides how to export the texture
 * (see GLTFMaterialExporter._captureTextureImage). The checks of the slot, the lookup of its exports, and the writing of its
 * image and texture info all use them, whatever image or sampling the texture is given meanwhile.
 * @internal
 */
export interface ITextureImageSnapshot {
    /** The image the export writes for the texture: the one a check approved, or else its current one */
    readonly internalTexture: InternalTexture;
    /** Whether that image stores sRGB, as the texture stored it when the image was approved or captured */
    readonly storesSRGB: boolean;
    /** The sampler of the texture, with the filtering of that image */
    readonly sampler: Readonly<ISampler>;
    /** The key of the texture info written from the snapshot: the image, the sampler, the UV set and the UV transform */
    readonly key: string;
}

/**
 * Gets the key of a texture info written for an image of a texture with a sampler: the image, the filtering and wrapping of
 * the sampler, and the UV set and UV transform of the texture, which the texture info and KHR_texture_transform take from it.
 * @param internalTexture The image
 * @param sampler The sampler
 * @param babylonTexture The texture
 * @returns The key
 */
function GetTextureInfoKey(internalTexture: InternalTexture | undefined, sampler: Readonly<ISampler>, babylonTexture: BaseTexture): string {
    const { coordinatesIndex, uOffset, vOffset, uScale, vScale, uAng, vAng, wAng, uRotationCenter, vRotationCenter, wRotationCenter, homogeneousRotationInUVTransform } =
        babylonTexture as BaseTexture & Partial<Texture>;
    return [
        internalTexture?.uniqueId,
        sampler.magFilter,
        sampler.minFilter,
        sampler.wrapS,
        sampler.wrapT,
        coordinatesIndex,
        uOffset,
        vOffset,
        uScale,
        vScale,
        uAng,
        vAng,
        wAng,
        uRotationCenter,
        vRotationCenter,
        wRotationCenter,
        homogeneousRotationInUVTransform,
    ].join("|");
}

function IsSupportedMimeType(mimeType?: string): mimeType is ImageMimeType {
    switch (mimeType) {
        case ImageMimeType.JPEG:
        case ImageMimeType.PNG:
        case ImageMimeType.WEBP:
        case ImageMimeType.AVIF:
        case ImageMimeType.KTX2:
            return true;
        default:
            return false;
    }
}

/**
 * Forgets an image that fails to be written, so that a later export of its texture, as for another material, tries
 * again, while an image that is written, or being written, is kept for every export.
 * @param images The images, by key
 * @param key The key of the image
 * @param image The image being written
 */
function ForgetOnFailure(images: { [key: string]: Promise<Nullable<number>> }, key: string, image: Promise<Nullable<number>>): void {
    image.catch(() => {
        if (images[key] === image) {
            delete images[key];
        }
    });
}

/**
 * The failure of a lookup to request an image file that stays unreachable (see GLTFMaterialExporter._imageFileRequests).
 */
class UnreachableImageFileError extends Error {}

/**
 * Computes the metallic factor from specular glossiness values.
 * @param diffuse diffused value
 * @param specular specular value
 * @param oneMinusSpecularStrength one minus the specular strength
 * @returns metallic value
 * @internal
 */
export function _SolveMetallic(diffuse: number, specular: number, oneMinusSpecularStrength: number): number {
    if (specular < DielectricSpecular.r) {
        return 0;
    }

    const a = DielectricSpecular.r;
    const b = (diffuse * oneMinusSpecularStrength) / (1.0 - DielectricSpecular.r) + specular - 2.0 * DielectricSpecular.r;
    const c = DielectricSpecular.r - specular;
    const d = b * b - 4.0 * a * c;
    return Scalar.Clamp((-b + Math.sqrt(d)) / (2.0 * a), 0, 1);
}

/**
 * Computes the metallic/roughness factors from a Standard Material.
 * @internal
 */
export function _ConvertToGLTFPBRMetallicRoughness(babylonStandardMaterial: StandardMaterial): IMaterialPbrMetallicRoughness {
    const diffuse = babylonStandardMaterial.diffuseColor.toLinearSpace(babylonStandardMaterial.getScene().getEngine().useExactSrgbConversions).scale(0.5);
    const opacity = babylonStandardMaterial.alpha;
    const specularPower = Scalar.Clamp(babylonStandardMaterial.specularPower, 0, MaxSpecularPower);

    const roughness = SpecularPowerToRoughness(specularPower);

    const glTFPbrMetallicRoughness: IMaterialPbrMetallicRoughness = {
        baseColorFactor: [diffuse.r, diffuse.g, diffuse.b, opacity],
        metallicFactor: 0,
        roughnessFactor: roughness,
    };

    return glTFPbrMetallicRoughness;
}

/**
 * Sets the glTF alpha mode to a glTF material from the Babylon Material
 * @param glTFMaterial glTF material
 * @param babylonMaterial Babylon material
 */
/**
 * Splits the opacity of an OpenPBR material between the alpha of its exported base color factor and, when the product is
 * above 1, the export's other means. The material multiplies its geometry opacity by the red channel (or, with
 * useGeometryOpacityFromTextureAlpha, the alpha channel) of its geometry opacity texture and by that texture's level;
 * OpenPBR does not use the material alpha. glTF limits the factor to [0, 1], so a product above 1 leaves the factor at 1,
 * and:
 * - a material that alpha tests without blending (MASK) keeps the texture as it is, and divides its alpha cutoff by the
 *   product instead: `sample * product >= cutoff` is `sample >= cutoff / product`, filtered or not, and with a constant
 *   opacity alone as well;
 * - a blended material scales the texture's alpha, which the export bakes as min(1, opacity * scale) per texel (see
 *   _MergeOpenPBRBaseColorOpacityAsync). Filtering the clamped texels approximates clamping the filtered sample, which
 *   the material does, where neighboring texels straddle the clamp. Without a texture, an opacity above 1 draws as 1.
 * @param material The OpenPBR material
 * @returns the alpha of the exported base color factor, the scale of the exported base color texture's alpha, and the
 * divisor of the exported alpha cutoff
 * @internal
 */
export function _GetOpenPBRBaseColorAlpha(material: OpenPBRMaterial): { factor: number; textureScale: number; alphaCutoffDivisor: number } {
    const opacity = Math.max(0, material.geometryOpacity * (material.geometryOpacityTexture?.level ?? 1));
    if (opacity <= 1) {
        return { factor: opacity, textureScale: 1, alphaCutoffDivisor: 1 };
    }
    if (!material.needAlphaBlending()) {
        return { factor: 1, textureScale: 1, alphaCutoffDivisor: opacity };
    }
    return { factor: 1, textureScale: material.geometryOpacityTexture ? opacity : 1, alphaCutoffDivisor: 1 };
}

/**
 * How the base color of an OpenPBR material and its geometry opacity texture are merged into the exported base color
 * texture, captured at one time so that the bake, the sampler of its result and the key it is cached under agree.
 * @internal
 */
export interface _IOpenPBRBaseColorOpacityMerge {
    /** The base color texture to merge, if any */
    baseColorTexture: Nullable<BaseTexture>;
    /** The geometry opacity texture to merge */
    opacityTexture: BaseTexture;
    /** The channel of the geometry opacity texture that holds the opacity: 0 for red, 3 for alpha */
    opacityChannel: number;
    /**
     * Whether the base color texture's alpha multiplies the opacity, as it does when the material blends with it. It does so
     * with the opacity texture on another UV set as well: the merge then leaves that texture out, and keeps the base color alpha.
     */
    multipliesBaseColorAlpha: boolean;
    /** The sampling mode of the merged texture */
    samplingMode: number;
    /** The scale of the merged texture's alpha (see _GetOpenPBRBaseColorAlpha) */
    textureScale: number;
}

/**
 * Captures how to merge the base color of an OpenPBR material with its geometry opacity texture. glTF gives the merged
 * texture one sampler, so it takes the sampling of one of its sources, as the engine samples it (without a mipmap filter
 * when the source has no mipmaps). A material that alpha tests without blending (MASK) shows the opacity only through its
 * cutout: take the opacity texture's, so that a viewer cuts out the edges the material does. Otherwise the base color
 * shows over the whole surface, and the opacity only at its edges: take the base color texture's, as the merge takes its
 * UV set, wrap modes and transform, or else the opacity texture's. The merge keeps only the inputs on the base color
 * texture's UV set, so an opacity texture on another UV set is left out, and gives the merged texture no sampling.
 * A blended material that uses the alpha of its base color texture blends with that alpha times the opacity, which the
 * merge then bakes, or with that alpha alone when it leaves the opacity texture out; its alpha test, if any, reads the
 * opacity alone.
 * @param material The OpenPBR material, which has a geometry opacity texture
 * @param baseColorTexture The base color texture to merge, if any
 * @returns how to merge them
 * @internal
 */
export function _PlanOpenPBRBaseColorOpacityMerge(material: OpenPBRMaterial, baseColorTexture: Nullable<BaseTexture>): _IOpenPBRBaseColorOpacityMerge {
    const opacityTexture = material.geometryOpacityTexture!;
    const keepsOpacity = !baseColorTexture || baseColorTexture.coordinatesIndex === opacityTexture.coordinatesIndex;
    const isMasked = !material.needAlphaBlending() && material.needAlphaTesting();
    const samplingSource = isMasked && keepsOpacity ? opacityTexture : (baseColorTexture ?? opacityTexture);
    return {
        baseColorTexture,
        opacityTexture,
        opacityChannel: material.useGeometryOpacityFromTextureAlpha ? 3 : 0,
        multipliesBaseColorAlpha: !!baseColorTexture && baseColorTexture.hasAlpha && material.useAlphaFromBaseColorTexture && material.needAlphaBlending(),
        samplingMode: GetEffectiveSamplingMode(samplingSource),
        textureScale: _GetOpenPBRBaseColorAlpha(material).textureScale,
    };
}

/**
 * Merges the base color of an OpenPBR material with its geometry opacity texture into one texture: the base color in rgb,
 * and in alpha the channel of the opacity texture that holds the opacity, times the base color alpha when it multiplies
 * the opacity, times the texture scale, at most 1. It reads only the captured merge, not the material, which can change
 * while the textures bake.
 * @param name The name of the merged texture
 * @param scene The scene to bake in
 * @param merge How to merge them (see _PlanOpenPBRBaseColorOpacityMerge)
 * @returns the merged texture
 * @internal
 */
export async function _MergeOpenPBRBaseColorOpacityAsync(name: string, scene: Scene, merge: _IOpenPBRBaseColorOpacityMerge): Promise<BaseTexture> {
    const { baseColorTexture, opacityTexture, opacityChannel, multipliesBaseColorAlpha, samplingMode, textureScale } = merge;
    // The product of the base color alpha and the opacity, in the red channel of a texture of its own. It takes the UV set,
    // wrap modes and transform of the base color texture, or bakes both transforms where they differ, as the merge does for
    // its rgb, and leaves out an opacity texture on another UV set. It is sized as the merge's inputs are, and sampled as the
    // nearest texel, as the merger samples it at the texel centers of a texture of the same size.
    const product =
        multipliesBaseColorAlpha && baseColorTexture
            ? await MultiplyTexturesAsync(
                  `${name} (opacity times base color alpha)`,
                  CreateTextureOperand(baseColorTexture, TextureChannel.A),
                  CreateTextureOperand(opacityTexture, opacityChannel === 3 ? TextureChannel.A : TextureChannel.R),
                  scene,
                  undefined,
                  undefined,
                  { samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE }
              )
            : null;
    let merged: ProceduralTexture;
    try {
        merged = await MergeTexturesAsync(
            name,
            {
                ...CreateRGBAConfiguration(
                    baseColorTexture ? CreateTextureInput(baseColorTexture, 0) : CreateConstantInput(1.0),
                    baseColorTexture ? CreateTextureInput(baseColorTexture, 1) : CreateConstantInput(1.0),
                    baseColorTexture ? CreateTextureInput(baseColorTexture, 2) : CreateConstantInput(1.0),
                    product ? CreateTextureInput(product.texture!, 0) : CreateTextureInput(opacityTexture, opacityChannel)
                ),
                sharedSampling: true,
            },
            scene
        );
    } finally {
        product?.dispose?.();
    }
    // The merger writes a texture sampled as the nearest texel.
    merged.updateSamplingMode(samplingMode);
    if (textureScale === 1) {
        return merged;
    }

    // The processor writes bytes, so each texel's alpha stops at 1. It keeps the merged texture's UV set, wrap modes and
    // transform, and is given its sampling mode, which the exported sampler follows. At the merged texture's own size, the
    // processor samples it at texel centers, where filtering changes nothing.
    const scaled = await MultiplyTexturesAsync(
        `${name} (opacity scaled)`,
        CreateTextureOperand(merged),
        CreateFactorOperand(new Color4(1, 1, 1, textureScale)),
        scene,
        undefined,
        undefined,
        { samplingMode }
    );
    merged.dispose();
    return scaled.texture!;
}

function SetAlphaMode(glTFMaterial: IMaterial, babylonMaterial: Material & { alphaCutOff?: number }): void {
    if (babylonMaterial.needAlphaBlending()) {
        glTFMaterial.alphaMode = MaterialAlphaMode.BLEND;
    } else if (babylonMaterial.needAlphaTesting()) {
        glTFMaterial.alphaMode = MaterialAlphaMode.MASK;
        glTFMaterial.alphaCutoff = babylonMaterial.alphaCutOff;
    }
}

function CreateWhiteTexture(width: number, height: number, scene: Scene): Texture {
    const data = new Uint8Array(width * height * 4);

    for (let i = 0; i < data.length; i = i + 4) {
        data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0xff;
    }

    const rawTexture = RawTexture.CreateRGBATexture(data, width, height, scene);

    return rawTexture;
}

function ConvertPixelArrayToFloat32(pixels: ArrayBufferView): Float32Array {
    if (pixels instanceof Uint8Array) {
        const length = pixels.length;
        const buffer = new Float32Array(pixels.length);
        for (let i = 0; i < length; ++i) {
            buffer[i] = pixels[i] / 255;
        }
        return buffer;
    } else if (pixels instanceof Float32Array) {
        return pixels;
    } else {
        throw new Error("Unsupported pixel format!");
    }
}

/**
 * Packs occlusion (R), roughness (G) and metallic (B) into one texture.
 * glTF requires metallic and roughness to share sampling, but occlusion is referenced separately with its own
 * UV set and transform, so occlusion is packed raw in a second, independent merge.
 * The returned texture carries the metallic-roughness sampling parameters.
 * @param occlusionTexture The ambient occlusion texture (red channel), if any
 * @param roughnessTexture The roughness texture (channel 0), if any
 * @param metallicTexture The metallic texture (channel 0), if any
 * @param scene The scene used to create the merged textures
 * @returns The packed texture
 */
async function CreateOcclusionMetallicRoughnessTextureAsync(
    occlusionTexture: Nullable<BaseTexture>,
    roughnessTexture: Nullable<BaseTexture>,
    metallicTexture: Nullable<BaseTexture>,
    scene: Scene
): Promise<ProceduralTexture> {
    const metallicRoughness = await MergeTexturesAsync(
        "MetalRoughTexture",
        {
            ...CreateRGBAConfiguration(
                CreateConstantInput(1.0),
                roughnessTexture ? CreateTextureInput(roughnessTexture, 0) : CreateConstantInput(1.0),
                metallicTexture ? CreateTextureInput(metallicTexture, 0) : CreateConstantInput(1.0)
            ),
            sharedSampling: true,
        },
        scene
    );
    if (!occlusionTexture) {
        return metallicRoughness;
    }

    const packed = await MergeTexturesAsync(
        "OcclusionMetalRoughTexture",
        CreateRGBAConfiguration(CreateTextureInput(occlusionTexture, 0), CreateTextureInput(metallicRoughness, 1), CreateTextureInput(metallicRoughness, 2)),
        scene
    );
    CopyTextureSampling(metallicRoughness, packed);
    metallicRoughness.dispose();
    return packed;
}

/**
 * Utility methods for working with glTF material conversion properties.
 * @internal
 */
export class GLTFMaterialExporter {
    // Mapping to store textures
    // Keyed by texture uniqueId, or by the texture itself for a texture without one, as created with an engine, or by a
    // string key describing the inputs (and their sampling) of a merged texture
    private _textureMap = new Map<number | string | BaseTexture, ITextureInfo>();

    // The exports of textures as sRGB color data (see _exportVerifiedTextureAsync), keyed alike
    private _srgbTextureMap = new Map<number | BaseTexture, ITextureInfo>();

    // The texture info an occlusion texture is bound with when a metallic-roughness texture merged with it holds it,
    // by the occlusion texture, apart from _textureMap, which keeps the export of the texture as it is.
    private _packedOcclusionTextureMap = new Map<BaseTexture, ITextureInfo>();

    // Mapping of internal textures to images to avoid exporting duplicate images. Under the requested MIME type is the
    // image written from the bytes the texture was loaded from, or null when it has none to write as they are, which
    // every export of the texture shares; under "readback:" keys are the images written from texels read back instead.
    private _internalTextureToImage: { [uniqueId: number]: { [key: string]: Promise<Nullable<number>> } } = {};

    // The image bytes looked up for an image not written yet, by lookup key (see _getLookupKey), which the image writer
    // and the export of cached image files share, so that the bytes of a texture loaded from a URL without keeping them
    // are loaded only once, and so that the internal textures loaded from one image source write the bytes a check
    // looked up for any of them. A lookup that found bytes is dropped once they are taken to write its image, so that the
    // bytes are not kept for the rest of the export, while a lookup that found none is kept for its URL, so that neither
    // path loads the file again. A lookup that failed to get the bytes for the first time found nothing it can keep, so it
    // is dropped, and a later lookup tries again, once, unless the file stays unreachable (see _imageFileRequests).
    private _cachedImageLookups = new Map<string, Promise<Nullable<{ data: ArrayBuffer; mimeType: ImageMimeType }> | undefined>>();

    // The keys of the lookups that failed to read the bytes, other than by requesting a file, whose failures count by URL (see
    // _imageFileRequests), and were dropped, until a lookup of the key gets them (see _cachedImageLookups)
    private _failedImageLookups = new Set<string>();

    // The pending requests for image files that lookups make, by URL, which the lookups of every requested MIME type share,
    // each checking the bytes against its own type. A request that fails for the first time is dropped, so that a later
    // lookup requests the file again, once. A file whose request fails again is marked as unreachable, so that it is not
    // requested again for each texture that uses it, and the failed request, which holds the response, is not kept. A request
    // that succeeds clears the failure, so that only consecutive failures make a file unreachable.
    private _imageFileRequests = new Map<string, Promise<ArrayBuffer>>();

    // The URLs of the image files whose last request failed, by whether the one before it failed too, which makes them
    // unreachable (see _imageFileRequests)
    private _failedImageFiles = new Map<string, boolean>();

    // The images that were to be written from the bytes a texture was loaded from (see _internalTextureToImage), but whose
    // lookup failed to get them for the first time. The exports waiting for one read the texture back, while a later export
    // ignores it and looks the bytes up again (see _getEncodedImage).
    private _retryableEncodedImages = new WeakSet<Promise<Nullable<number>>>();

    // The image a check approved for each texture (see _canWriteImageWithoutReadbackAsync): its internal texture and
    // requested MIME type, which later checks and the image writer use, so that the writer writes the image the check
    // approved even when the texture is given another image meanwhile, as with updateURL or replaceImage. Whether the
    // image stores sRGB is kept as the texture stored it when the check started, as another image can change the
    // texture's gamma space, and an image the texture no longer has need not have read its own.
    private _checkedImageSources = new Map<BaseTexture, { internalTexture: InternalTexture; requestedMimeType: string; storesSRGB: boolean }>();

    // The texture info of each texture exported for a KHR_interactivity graph (see _exportTextureForGraphAsync), by the
    // texture itself, as a texture created without a scene has no uniqueId, or null for a texture left out of the graph,
    // which the graph then resolves to nothing rather than to an export for a material.
    private _graphTextureMap = new Map<BaseTexture, Nullable<ITextureInfo>>();

    // The images written from the bytes an internal texture was loaded from (see _internalTextureToImage), by the key of
    // the image source those bytes came from (see _getImageKey). The glTF loader loads an image once and gives the same
    // buffer and URL to the internal texture it makes for each sampler the image is sampled with, so they share one
    // image, while another image with the same bytes keeps its own.
    private _imageSourceToImage = new Map<string, Promise<Nullable<number>>>();

    // An id for each buffer object an internal texture keeps, for the keys of image sources (see _getImageKey).
    private _imageSourceBufferIds = new Map<unknown, number>();

    // The internal texture each glTF texture was exported for, by glTF texture index, so that only exports of the same
    // internal texture share a glTF texture, as two internal textures share an image only when loaded from one image
    // source, and a graph can tell the textures of an import apart even when they sample it the same way.
    private _textureInternalTextures = new Map<number, InternalTexture>();

    // The texture infos of the exports of textures as stored for a snapshot (see _exportTextureOfImageAsync), by texture,
    // then by the key of the snapshot (see GetTextureInfoKey), apart from _textureMap, which keeps the export of a texture
    // that other slots made with an image or sampling it had before.
    private _imageTextureInfos = new Map<BaseTexture, Map<string, ITextureInfo>>();

    // The key each texture info written for a texture was written from (see GetTextureInfoKey), so that it is reused only
    // for the same image, sampler, UV set and UV transform.
    private _textureInfoKeys = new WeakMap<ITextureInfo, string>();

    // The texture infos of the metallic-roughness textures merged with an occlusion texture, which holds occlusion in red.
    private _occlusionMetallicRoughnessTextureInfos = new Set<ITextureInfo>();

    // Images encoded as sRGB, keyed by internal texture uniqueId and requested mime type, or null for a texture that could not be encoded
    private _srgbImages = new Map<string, Promise<Nullable<number>>>();

    // Cached image files of textures, which the export as stored can write, keyed alike and by the URL of the internal texture,
    // or null for a texture that has none.
    // A file is kept only until it is exported, and a lookup of it that failed is kept only once it fails again (see
    // _cachedImageLookups).
    private _cachedImageFiles = new Map<string, Promise<Nullable<Blob>>>();

    // Images exported from cached image files, keyed alike, which are also kept as the images written from the bytes the
    // textures were loaded from (see _internalTextureToImage)
    private _cachedFileImages = new Map<string, Promise<number>>();

    // Images that the export as stored drew from compressed texels and wrote as PNG, both of which keep alpha
    private _alphaPreservingImages = new Set<number>();

    constructor(private readonly _exporter: GLTFExporter) {}

    /**
     * Gets the glTF texture info of an exported texture.
     * @param babylonTexture the texture
     * @param asSRGB whether to get the export of the texture as sRGB color data (see _exportVerifiedTextureAsync)
     * @returns the texture info, or null if the texture was not exported that way
     */
    public getTextureInfo(babylonTexture: Nullable<BaseTexture>, asSRGB = false): Nullable<ITextureInfo> {
        if (!babylonTexture) {
            return null;
        }
        if (asSRGB) {
            return this._srgbTextureMap.get(babylonTexture.uniqueId ?? babylonTexture) ?? null;
        }
        return this._textureMap.get(babylonTexture.uniqueId ?? babylonTexture) ?? this._packedOcclusionTextureMap.get(babylonTexture) ?? null;
    }

    /**
     * Gets the texture info a KHR_interactivity graph resolves a texture to: the texture exported for the graph (see
     * _exportTextureForGraphAsync), or else the texture exported for a material, unless the texture was left out of
     * the graph. A linear KHR_materials_specular color texture of a PBR material is also exported as sRGB color data,
     * and resolves to its export as stored where there is one, and to its sRGB export otherwise.
     * @param babylonTexture The texture
     * @returns The texture info, or null when the texture was not exported, or left out of the graph
     * @internal
     */
    public _getTextureInfoForGraph(babylonTexture: BaseTexture): Nullable<ITextureInfo> {
        // A texture left out of the graph does not resolve to its export for a material either.
        if (this._graphTextureMap.has(babylonTexture)) {
            return this._graphTextureMap.get(babylonTexture)!;
        }
        return this.getTextureInfo(babylonTexture) ?? this.getTextureInfo(babylonTexture, true);
    }

    /**
     * Leaves a texture out of the KHR_interactivity graph, which then resolves it to nothing, until a later export of it
     * for the graph succeeds.
     * @param babylonTexture The texture
     * @internal
     */
    public _leaveTextureOutOfGraph(babylonTexture: BaseTexture): void {
        if (!this._graphTextureMap.get(babylonTexture)) {
            this._graphTextureMap.set(babylonTexture, null);
        }
    }

    /**
     * Exports a texture for a KHR_interactivity graph to reference, apart from its exports for materials, which can use
     * another sampler or read its texels with display gamma: with the given sampling mode, and its channels as stored
     * (see _exportTextureImageAsync). It shares the glTF texture, image and sampler of another export when they are
     * the same. When its image cannot be read or written, the texture is left out of the graph, with nothing else of
     * it exported, and the error is returned rather than thrown; any other failure, such as one of an extension told
     * the texture was exported, fails the export.
     * @param babylonTexture The texture
     * @param samplingMode The sampling mode to export
     * @param scene The scene to read the texture back in when it has none, as a texture created with an engine
     * @returns The error the image failed with, or undefined when the texture was exported
     * @internal
     */
    public async _exportTextureForGraphAsync(babylonTexture: BaseTexture, samplingMode: number, scene: Scene): Promise<unknown> {
        // A texture left out of the graph is exported once its image can be, as for a later material.
        if (this._graphTextureMap.get(babylonTexture)) {
            return undefined;
        }
        // The sampler is taken as the texture is sampled now, and added only once the image is written.
        const sampler = this._getTextureSampler(babylonTexture, samplingMode);
        let image: { index: number; internalTexture: InternalTexture };
        try {
            image = await this._exportTextureImageAsync(babylonTexture, true, scene);
        } catch (e) {
            this._leaveTextureOutOfGraph(babylonTexture);
            return e ?? new Error(`Failed to export the image of texture ${babylonTexture.name}.`);
        }
        if (!this._graphTextureMap.get(babylonTexture)) {
            await this._exportTextureInfoAsync(babylonTexture, (textureInfo) => this._graphTextureMap.set(babylonTexture, textureInfo), { sampler, image });
        }
        return undefined;
    }

    /**
     * Reads back the texels of a loaded texture's first level, in RGBA order, for the export to convert them on the CPU.
     * Texels the engine can read back directly are read so, and any other texels, such as compressed ones or ones the
     * engine cannot render to, are read by rendering them, as the export as stored reads them (see _readTextureAsync).
     * @param babylonTexture The texture
     * @param internalTexture The image to read: if the texture has another one before its texels are read, or once they
     * are, the readback rejects with a TextureSourceChangedError
     * @param asSRGB Whether to encode the RGB of the texels as sRGB, keeping the alpha, for a texture that stores linear
     * RGB, rather than read them as stored
     * @param scene The scene to render a texture without one in
     * @returns RGBA bytes, with the size they were read at
     * @internal
     */
    public async _readTexelsAsync(babylonTexture: BaseTexture, internalTexture: InternalTexture, asSRGB: boolean, scene: Scene): Promise<ITexelsReadBack> {
        if (babylonTexture.getInternalTexture() !== internalTexture) {
            throw new TextureSourceChangedError();
        }
        if (!GetUnreadableTexelsReason(babylonTexture)) {
            if (asSRGB) {
                return await ReadTexelsAsSRGBAsync(babylonTexture, internalTexture);
            }
            const read = await ReadTexelsAsStoredAsync(babylonTexture, internalTexture);
            SwapReadBackBGRA(babylonTexture, read.texels);
            return read;
        }
        const { width, height } = babylonTexture.getSize();
        // Rendered texels are quantized to bytes. Linear ones are read with the display gamma, which keeps the precision
        // of dark values, and encoded as sRGB from it.
        const texels = await this._readTextureAsync(babylonTexture, asSRGB, scene, true);
        if (babylonTexture.getInternalTexture() !== internalTexture) {
            throw new TextureSourceChangedError();
        }
        if (asSRGB) {
            EncodeDisplayGammaRGBAsSRGB(texels);
        }
        return { texels, width, height };
    }

    /**
     * Exports texels the export made on the CPU as the image of a texture made to carry the sampling, UV set and
     * transform to export them with, which has no image of its own: as a PNG image, and a glTF texture of their own,
     * which getTextureInfo then gets for the texture.
     * @param babylonTexture The texture, which has no internal texture
     * @param texels RGBA bytes
     * @param width The width of the texels
     * @param height The height of the texels
     * @internal
     */
    public async _exportTexelsAsync(babylonTexture: Texture, texels: Uint8Array, width: number, height: number): Promise<void> {
        const index = await this._exportImageAsync(babylonTexture.name, await EncodeImageAsync(texels, width, height, ImageMimeType.PNG));
        await this._exportTextureInfoAsync(babylonTexture, (textureInfo) => this._textureMap.set(babylonTexture.uniqueId ?? babylonTexture, textureInfo), {
            image: { index, internalTexture: undefined },
        });
    }

    public async exportStandardMaterialAsync(babylonStandardMaterial: StandardMaterial, hasUVs: boolean): Promise<number> {
        const pbrMetallicRoughness = _ConvertToGLTFPBRMetallicRoughness(babylonStandardMaterial);

        const material: IMaterial = { name: babylonStandardMaterial.name };
        if (babylonStandardMaterial.backFaceCulling != null && !babylonStandardMaterial.backFaceCulling) {
            if (!babylonStandardMaterial.twoSidedLighting) {
                Tools.Warn(babylonStandardMaterial.name + ": Back-face culling disabled and two-sided lighting disabled is not supported in glTF.");
            }
            material.doubleSided = true;
        }

        if (hasUVs) {
            const promises: Promise<void>[] = [];

            const diffuseTexture = babylonStandardMaterial.diffuseTexture;
            if (diffuseTexture) {
                promises.push(
                    this.exportTextureAsync(diffuseTexture).then((textureInfo) => {
                        if (textureInfo) {
                            pbrMetallicRoughness.baseColorTexture = textureInfo;
                        }
                    })
                );
            }

            const bumpTexture = babylonStandardMaterial.bumpTexture;
            if (bumpTexture) {
                promises.push(
                    this.exportTextureAsync(bumpTexture).then((textureInfo) => {
                        if (textureInfo) {
                            material.normalTexture = textureInfo;
                            if (bumpTexture.level !== 1) {
                                material.normalTexture.scale = bumpTexture.level;
                            }
                        }
                    })
                );
            }

            const emissiveTexture = babylonStandardMaterial.emissiveTexture;
            if (emissiveTexture) {
                material.emissiveFactor = [1.0, 1.0, 1.0];

                promises.push(
                    this.exportTextureAsync(emissiveTexture).then((textureInfo) => {
                        if (textureInfo) {
                            material.emissiveTexture = textureInfo;
                        }
                    })
                );
            }

            const ambientTexture = babylonStandardMaterial.ambientTexture;
            if (ambientTexture) {
                promises.push(
                    this.exportTextureAsync(ambientTexture).then((textureInfo) => {
                        if (textureInfo) {
                            const occlusionTexture: IMaterialOcclusionTextureInfo = {
                                index: textureInfo.index,
                            };
                            material.occlusionTexture = occlusionTexture;
                        }
                    })
                );
            }

            if (promises.length > 0) {
                this._exporter._materialNeedsUVsSet.add(babylonStandardMaterial);
                await Promise.all(promises);
            }
        }

        if (babylonStandardMaterial.alpha < 1.0 || babylonStandardMaterial.opacityTexture) {
            if (babylonStandardMaterial.alphaMode === Constants.ALPHA_COMBINE) {
                material.alphaMode = MaterialAlphaMode.BLEND;
            } else {
                Tools.Warn(babylonStandardMaterial.name + ": glTF 2.0 does not support alpha mode: " + babylonStandardMaterial.alphaMode.toString());
            }
        }

        if (babylonStandardMaterial.emissiveColor && !babylonStandardMaterial.emissiveColor.equalsWithEpsilon(Black, Epsilon)) {
            material.emissiveFactor = babylonStandardMaterial.emissiveColor.asArray();
        }

        material.pbrMetallicRoughness = pbrMetallicRoughness;
        SetAlphaMode(material, babylonStandardMaterial);

        await this._finishMaterialAsync(material, babylonStandardMaterial);

        const materials = this._exporter._materials;
        materials.push(material);
        return materials.length - 1;
    }

    private async _finishMaterialAsync(glTFMaterial: IMaterial, babylonMaterial: Material): Promise<void> {
        const textures = await this._exporter._extensionsPostExportMaterialAdditionalTexturesAsync("exportMaterial", glTFMaterial, babylonMaterial);

        const promises: Array<Promise<Nullable<ITextureInfo>>> = [];

        for (const texture of textures) {
            promises.push(this.exportTextureAsync(texture));
        }

        await Promise.all(promises);

        await this._exporter._extensionsPostExportMaterialAsync("exportMaterial", glTFMaterial, babylonMaterial);
    }

    /**
     * Resizes the two source textures to the same dimensions.  If a texture is null, a default white texture is generated.  If both textures are null, returns null
     * @param texture1 first texture to resize
     * @param texture2 second texture to resize
     * @param scene babylonjs scene
     * @returns resized textures or null
     */
    private _resizeTexturesToSameDimensions(texture1: Nullable<BaseTexture>, texture2: Nullable<BaseTexture>, scene: Scene): { texture1: BaseTexture; texture2: BaseTexture } {
        const texture1Size = texture1 ? texture1.getSize() : { width: 0, height: 0 };
        const texture2Size = texture2 ? texture2.getSize() : { width: 0, height: 0 };
        let resizedTexture1: BaseTexture;
        let resizedTexture2: BaseTexture;

        if (texture1Size.width < texture2Size.width) {
            if (texture1 && texture1 instanceof Texture) {
                resizedTexture1 = TextureTools.CreateResizedCopy(texture1, texture2Size.width, texture2Size.height, true);
            } else {
                resizedTexture1 = CreateWhiteTexture(texture2Size.width, texture2Size.height, scene);
            }
            resizedTexture2 = texture2!;
        } else if (texture1Size.width > texture2Size.width) {
            if (texture2 && texture2 instanceof Texture) {
                resizedTexture2 = TextureTools.CreateResizedCopy(texture2, texture1Size.width, texture1Size.height, true);
            } else {
                resizedTexture2 = CreateWhiteTexture(texture1Size.width, texture1Size.height, scene);
            }
            resizedTexture1 = texture1!;
        } else {
            resizedTexture1 = texture1!;
            resizedTexture2 = texture2!;
        }

        return {
            texture1: resizedTexture1!,
            texture2: resizedTexture2!,
        };
    }

    /**
     * Convert Specular Glossiness Textures to Metallic Roughness
     * See link below for info on the material conversions from PBR Metallic/Roughness and Specular/Glossiness
     * @see https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Archived/KHR_materials_pbrSpecularGlossiness/examples/convert-between-workflows-bjs/js/babylon.pbrUtilities.js
     * @param diffuseTexture texture used to store diffuse information
     * @param specularGlossinessTexture texture used to store specular and glossiness information
     * @param factors specular glossiness material factors
     * @returns pbr metallic roughness interface or null
     */
    private async _convertSpecularGlossinessTexturesToMetallicRoughnessAsync(
        diffuseTexture: Nullable<BaseTexture>,
        specularGlossinessTexture: Nullable<BaseTexture>,
        factors: IPBRSpecularGlossiness
    ): Promise<IPBRMetallicRoughness> {
        const promises = new Array<Promise<void>>();
        if (!(diffuseTexture || specularGlossinessTexture)) {
            return await Promise.reject("diffuse and specular glossiness textures are not defined!");
        }

        const scene: Nullable<Scene> = diffuseTexture ? diffuseTexture.getScene() : specularGlossinessTexture ? specularGlossinessTexture.getScene() : null;
        if (scene) {
            const resizedTextures = this._resizeTexturesToSameDimensions(diffuseTexture, specularGlossinessTexture, scene);

            const diffuseSize = resizedTextures.texture1?.getSize();

            let diffuseBuffer: Float32Array;
            let specularGlossinessBuffer: Float32Array;

            const width = diffuseSize.width;
            const height = diffuseSize.height;

            const diffusePixels = await resizedTextures.texture1.readPixels();
            const specularPixels = await resizedTextures.texture2.readPixels();

            if (diffusePixels) {
                diffuseBuffer = ConvertPixelArrayToFloat32(diffusePixels);
            } else {
                return await Promise.reject("Failed to retrieve pixels from diffuse texture!");
            }
            if (specularPixels) {
                specularGlossinessBuffer = ConvertPixelArrayToFloat32(specularPixels);
            } else {
                return await Promise.reject("Failed to retrieve pixels from specular glossiness texture!");
            }

            const byteLength = specularGlossinessBuffer.byteLength;

            const metallicRoughnessBuffer = new Uint8Array(byteLength);
            const baseColorBuffer = new Uint8Array(byteLength);

            const strideSize = 4;
            const maxBaseColor = new Color3(0, 0, 0);
            let maxMetallic = 0;
            let maxRoughness = 0;

            for (let h = 0; h < height; ++h) {
                for (let w = 0; w < width; ++w) {
                    const offset = (width * h + w) * strideSize;

                    const diffuseColor = new Color3(diffuseBuffer[offset], diffuseBuffer[offset + 1], diffuseBuffer[offset + 2])
                        .toLinearSpace(scene.getEngine().useExactSrgbConversions)
                        .multiply(factors.diffuseColor);
                    const specularColor = new Color3(specularGlossinessBuffer[offset], specularGlossinessBuffer[offset + 1], specularGlossinessBuffer[offset + 2])
                        .toLinearSpace(scene.getEngine().useExactSrgbConversions)
                        .multiply(factors.specularColor);
                    const glossiness = specularGlossinessBuffer[offset + 3] * factors.glossiness;

                    const specularGlossiness: IPBRSpecularGlossiness = {
                        diffuseColor: diffuseColor,
                        specularColor: specularColor,
                        glossiness: glossiness,
                    };

                    const metallicRoughness = this._convertSpecularGlossinessToMetallicRoughness(specularGlossiness);
                    maxBaseColor.r = Math.max(maxBaseColor.r, metallicRoughness.baseColor.r);
                    maxBaseColor.g = Math.max(maxBaseColor.g, metallicRoughness.baseColor.g);
                    maxBaseColor.b = Math.max(maxBaseColor.b, metallicRoughness.baseColor.b);
                    maxMetallic = Math.max(maxMetallic, metallicRoughness.metallic!);
                    maxRoughness = Math.max(maxRoughness, metallicRoughness.roughness!);

                    baseColorBuffer[offset] = metallicRoughness.baseColor.r * 255;
                    baseColorBuffer[offset + 1] = metallicRoughness.baseColor.g * 255;
                    baseColorBuffer[offset + 2] = metallicRoughness.baseColor.b * 255;
                    baseColorBuffer[offset + 3] = resizedTextures.texture1.hasAlpha ? diffuseBuffer[offset + 3] * 255 : 255;

                    metallicRoughnessBuffer[offset] = 0;
                    metallicRoughnessBuffer[offset + 1] = metallicRoughness.roughness! * 255;
                    metallicRoughnessBuffer[offset + 2] = metallicRoughness.metallic! * 255;
                    metallicRoughnessBuffer[offset + 3] = 255;
                }
            }

            // Retrieves the metallic roughness factors from the maximum texture values.
            const metallicRoughnessFactors: IPBRMetallicRoughness = {
                baseColor: maxBaseColor,
                metallic: maxMetallic,
                roughness: maxRoughness,
            };

            let writeOutMetallicRoughnessTexture = false;
            let writeOutBaseColorTexture = false;

            for (let h = 0; h < height; ++h) {
                for (let w = 0; w < width; ++w) {
                    const destinationOffset = (width * h + w) * strideSize;

                    baseColorBuffer[destinationOffset] /= metallicRoughnessFactors.baseColor.r > Epsilon ? metallicRoughnessFactors.baseColor.r : 1;
                    baseColorBuffer[destinationOffset + 1] /= metallicRoughnessFactors.baseColor.g > Epsilon ? metallicRoughnessFactors.baseColor.g : 1;
                    baseColorBuffer[destinationOffset + 2] /= metallicRoughnessFactors.baseColor.b > Epsilon ? metallicRoughnessFactors.baseColor.b : 1;

                    const linearBaseColorPixel = Color3.FromInts(
                        baseColorBuffer[destinationOffset],
                        baseColorBuffer[destinationOffset + 1],
                        baseColorBuffer[destinationOffset + 2]
                    );
                    const sRGBBaseColorPixel = linearBaseColorPixel.toGammaSpace(scene.getEngine().useExactSrgbConversions);
                    baseColorBuffer[destinationOffset] = sRGBBaseColorPixel.r * 255;
                    baseColorBuffer[destinationOffset + 1] = sRGBBaseColorPixel.g * 255;
                    baseColorBuffer[destinationOffset + 2] = sRGBBaseColorPixel.b * 255;

                    if (!sRGBBaseColorPixel.equalsWithEpsilon(White, Epsilon)) {
                        writeOutBaseColorTexture = true;
                    }

                    metallicRoughnessBuffer[destinationOffset + 1] /= metallicRoughnessFactors.roughness! > Epsilon ? metallicRoughnessFactors.roughness! : 1;
                    metallicRoughnessBuffer[destinationOffset + 2] /= metallicRoughnessFactors.metallic! > Epsilon ? metallicRoughnessFactors.metallic! : 1;

                    const metallicRoughnessPixel = Color3.FromInts(255, metallicRoughnessBuffer[destinationOffset + 1], metallicRoughnessBuffer[destinationOffset + 2]);

                    if (!metallicRoughnessPixel.equalsWithEpsilon(White, Epsilon)) {
                        writeOutMetallicRoughnessTexture = true;
                    }
                }
            }

            if (writeOutMetallicRoughnessTexture) {
                promises.push(
                    EncodeImageAsync(metallicRoughnessBuffer, width, height).then((data) => {
                        metallicRoughnessFactors.metallicRoughnessTextureData = data;
                    })
                );
            }
            if (writeOutBaseColorTexture) {
                promises.push(
                    EncodeImageAsync(baseColorBuffer, width, height).then((data) => {
                        metallicRoughnessFactors.baseColorTextureData = data;
                    })
                );
            }

            return await Promise.all(promises).then(() => {
                return metallicRoughnessFactors;
            });
        } else {
            return await Promise.reject("_ConvertSpecularGlossinessTexturesToMetallicRoughness: Scene from textures is missing!");
        }
    }

    /**
     * Converts specular glossiness material properties to metallic roughness
     * @param specularGlossiness interface with specular glossiness material properties
     * @returns interface with metallic roughness material properties
     */
    private _convertSpecularGlossinessToMetallicRoughness(specularGlossiness: IPBRSpecularGlossiness): IPBRMetallicRoughness {
        const diffusePerceivedBrightness = this._getPerceivedBrightness(specularGlossiness.diffuseColor);
        const specularPerceivedBrightness = this._getPerceivedBrightness(specularGlossiness.specularColor);
        const oneMinusSpecularStrength = 1 - this._getMaxComponent(specularGlossiness.specularColor);
        const metallic = _SolveMetallic(diffusePerceivedBrightness, specularPerceivedBrightness, oneMinusSpecularStrength);
        const baseColorFromDiffuse = specularGlossiness.diffuseColor.scale(oneMinusSpecularStrength / (1.0 - DielectricSpecular.r) / Math.max(1 - metallic, Epsilon));
        const baseColorFromSpecular = specularGlossiness.specularColor.subtract(DielectricSpecular.scale(1 - metallic)).scale(1 / Math.max(metallic, Epsilon));
        let baseColor = Color3.Lerp(baseColorFromDiffuse, baseColorFromSpecular, metallic * metallic);
        baseColor = baseColor.clampToRef(0, 1, baseColor);

        const metallicRoughness: IPBRMetallicRoughness = {
            baseColor: baseColor,
            metallic: metallic,
            roughness: 1 - specularGlossiness.glossiness,
        };

        return metallicRoughness;
    }

    /**
     * Calculates the surface reflectance, independent of lighting conditions
     * @param color Color source to calculate brightness from
     * @returns number representing the perceived brightness, or zero if color is undefined
     */
    private _getPerceivedBrightness(color: Color3): number {
        return Math.sqrt(0.299 * color.r * color.r + 0.587 * color.g * color.g + 0.114 * color.b * color.b);
    }

    /**
     * Returns the maximum color component value
     * @param color
     * @returns maximum color component value, or zero if color is null or undefined
     */
    private _getMaxComponent(color: Color3): number {
        return Math.max(color.r, Math.max(color.g, color.b));
    }

    /**
     * Convert a PBRMaterial (Metallic/Roughness) to Metallic Roughness factors
     * @param baseColor Base color of the material
     * @param metallic Metallic factor of the material
     * @param roughness Roughness factor of the material
     * @param albedoTexture Albedo texture of the material
     * @param metallicTexture Metallic texture of the material
     * @param roughnessTexture Roughness texture of the material
     * @param babylonPBRMaterial BJS PBR Metallic Roughness Material
     * @param glTFPbrMetallicRoughness glTF PBR Metallic Roughness interface
     * @param hasUVs specifies if texture coordinates are present on the submesh to determine if textures should be applied
     * @param skipBaseColorTexture when true, do not generate/assign the base color texture (an extension will own it)
     * @returns glTF PBR Metallic Roughness factors
     */
    private async _convertMetalRoughFactorsToMetallicRoughnessAsync(
        baseColor: Color3,
        metallic: Nullable<number>,
        roughness: Nullable<number>,
        albedoTexture: Nullable<BaseTexture>,
        metallicTexture: Nullable<BaseTexture>,
        roughnessTexture: Nullable<BaseTexture>,
        babylonPBRMaterial: PBRBaseMaterial | OpenPBRMaterial,
        glTFPbrMetallicRoughness: IMaterialPbrMetallicRoughness,
        hasUVs: boolean,
        skipBaseColorTexture: boolean = false
    ): Promise<IPBRMetallicRoughness> {
        const promises: Promise<void>[] = [];

        const metallicRoughness: IPBRMetallicRoughness = {
            baseColor: baseColor,
            metallic: metallic,
            roughness: roughness,
        };

        if (hasUVs) {
            if (babylonPBRMaterial instanceof OpenPBRMaterial) {
                // Skip base color texture generation when an extension (e.g. KHR_materials_transmission)
                // will overwrite the base color anyway; otherwise the texture/image baked here would be
                // orphaned in the output. The extension re-bakes base color (including opacity) itself.
                if (!skipBaseColorTexture) {
                    if (babylonPBRMaterial.geometryOpacityTexture) {
                        // Merge baseColor and opacity
                        // The merge bakes input transforms, so the cache key must include each input's sampling state, the
                        // channel, scale and base color alpha of the opacity and the sampling mode of the result, captured once
                        // with the merge
                        const merge = _PlanOpenPBRBaseColorOpacityMerge(babylonPBRMaterial, albedoTexture);
                        const mergedId = `baseColorOpacity|${GetSampledTextureKey(merge.baseColorTexture, "none")}|${GetSampledTextureKey(merge.opacityTexture, "none")}|${merge.opacityChannel}|${merge.multipliesBaseColorAlpha}|${merge.textureScale}|${merge.samplingMode}`;
                        const glTFTexture = this._textureMap.get(mergedId);
                        if (glTFTexture) {
                            glTFPbrMetallicRoughness.baseColorTexture = glTFTexture;
                        } else {
                            promises.push(
                                _MergeOpenPBRBaseColorOpacityAsync("baseColorOpacityTexture", babylonPBRMaterial.getScene(), merge).then(async (mergedTexture) => {
                                    const glTFTexture = await this.exportTextureAsync(mergedTexture, mergedId);
                                    if (glTFTexture) {
                                        glTFPbrMetallicRoughness.baseColorTexture = glTFTexture;
                                    }
                                })
                            );
                        }
                    } else {
                        if (albedoTexture) {
                            promises.push(
                                this.exportTextureAsync(albedoTexture).then((glTFTexture) => {
                                    if (glTFTexture) {
                                        glTFPbrMetallicRoughness.baseColorTexture = glTFTexture;
                                    }
                                })
                            );
                        }
                    }
                }
                if (babylonPBRMaterial._useMetallicFromMetallicTextureBlue && metallicTexture) {
                    promises.push(
                        this.exportTextureAsync(metallicTexture).then((glTFTexture) => {
                            if (glTFTexture) {
                                glTFPbrMetallicRoughness.metallicRoughnessTexture = glTFTexture;
                            }
                        })
                    );
                } else if (roughnessTexture || metallicTexture) {
                    // The merge bakes input transforms (and packs occlusion), so the cache key must include every input's sampling state
                    const mergedId = `occlusionMetallicRoughness|${GetSampledTextureKey(babylonPBRMaterial.ambientOcclusionTexture, "none")}|${GetSampledTextureKey(metallicTexture, "none")}|${GetSampledTextureKey(roughnessTexture, "none")}`;
                    const glTFTexture = this._textureMap.get(mergedId);
                    if (glTFTexture) {
                        glTFPbrMetallicRoughness.metallicRoughnessTexture = glTFTexture;
                    } else {
                        promises.push(
                            CreateOcclusionMetallicRoughnessTextureAsync(
                                babylonPBRMaterial.ambientOcclusionTexture,
                                roughnessTexture,
                                metallicTexture,
                                babylonPBRMaterial.getScene()
                            ).then(async (mergedTexture) => {
                                const glTFTexture = await this.exportTextureAsync(mergedTexture, mergedId);
                                if (glTFTexture) {
                                    if (babylonPBRMaterial.ambientOcclusionTexture) {
                                        this._occlusionMetallicRoughnessTextureInfos.add(glTFTexture);
                                    }
                                    glTFPbrMetallicRoughness.metallicRoughnessTexture = glTFTexture;
                                }
                            })
                        );
                    }
                }
            } else {
                if (albedoTexture) {
                    promises.push(
                        this.exportTextureAsync(albedoTexture).then((glTFTexture) => {
                            if (glTFTexture) {
                                glTFPbrMetallicRoughness.baseColorTexture = glTFTexture;
                            }
                        })
                    );
                }
                if (metallicTexture) {
                    promises.push(
                        this.exportTextureAsync(metallicTexture).then((glTFTexture) => {
                            if (glTFTexture) {
                                glTFPbrMetallicRoughness.metallicRoughnessTexture = glTFTexture;
                            }
                        })
                    );
                }
            }
        }

        if (promises.length > 0) {
            this._exporter._materialNeedsUVsSet.add(babylonPBRMaterial);
            await Promise.all(promises);
        }

        return metallicRoughness;
    }

    private _getTextureSampler(texture: Nullable<BaseTexture>, samplingMode?: number): ISampler {
        const sampler: ISampler = {};
        if (!texture || !(texture instanceof Texture)) {
            return sampler;
        }

        const wrapS = this._getGLTFTextureWrapMode(texture.wrapU);
        if (wrapS !== TextureWrapMode.REPEAT) {
            sampler.wrapS = wrapS;
        }

        const wrapT = this._getGLTFTextureWrapMode(texture.wrapV);
        if (wrapT !== TextureWrapMode.REPEAT) {
            sampler.wrapT = wrapT;
        }

        switch (samplingMode ?? texture.samplingMode) {
            case Texture.LINEAR_LINEAR: {
                sampler.magFilter = TextureMagFilter.LINEAR;
                sampler.minFilter = TextureMinFilter.LINEAR;
                break;
            }
            case Texture.LINEAR_NEAREST: {
                sampler.magFilter = TextureMagFilter.LINEAR;
                sampler.minFilter = TextureMinFilter.NEAREST;
                break;
            }
            case Texture.NEAREST_LINEAR: {
                sampler.magFilter = TextureMagFilter.NEAREST;
                sampler.minFilter = TextureMinFilter.LINEAR;
                break;
            }
            case Texture.NEAREST_LINEAR_MIPLINEAR: {
                sampler.magFilter = TextureMagFilter.NEAREST;
                sampler.minFilter = TextureMinFilter.LINEAR_MIPMAP_LINEAR;
                break;
            }
            case Texture.NEAREST_NEAREST: {
                sampler.magFilter = TextureMagFilter.NEAREST;
                sampler.minFilter = TextureMinFilter.NEAREST;
                break;
            }
            case Texture.NEAREST_LINEAR_MIPNEAREST: {
                sampler.magFilter = TextureMagFilter.NEAREST;
                sampler.minFilter = TextureMinFilter.LINEAR_MIPMAP_NEAREST;
                break;
            }
            case Texture.LINEAR_NEAREST_MIPNEAREST: {
                sampler.magFilter = TextureMagFilter.LINEAR;
                sampler.minFilter = TextureMinFilter.NEAREST_MIPMAP_NEAREST;
                break;
            }
            case Texture.LINEAR_NEAREST_MIPLINEAR: {
                sampler.magFilter = TextureMagFilter.LINEAR;
                sampler.minFilter = TextureMinFilter.NEAREST_MIPMAP_LINEAR;
                break;
            }
            case Texture.NEAREST_NEAREST_MIPLINEAR: {
                sampler.magFilter = TextureMagFilter.NEAREST;
                sampler.minFilter = TextureMinFilter.NEAREST_MIPMAP_LINEAR;
                break;
            }
            case Texture.LINEAR_LINEAR_MIPLINEAR: {
                sampler.magFilter = TextureMagFilter.LINEAR;
                sampler.minFilter = TextureMinFilter.LINEAR_MIPMAP_LINEAR;
                break;
            }
            case Texture.LINEAR_LINEAR_MIPNEAREST: {
                sampler.magFilter = TextureMagFilter.LINEAR;
                sampler.minFilter = TextureMinFilter.LINEAR_MIPMAP_NEAREST;
                break;
            }
            case Texture.NEAREST_NEAREST_MIPNEAREST: {
                sampler.magFilter = TextureMagFilter.NEAREST;
                sampler.minFilter = TextureMinFilter.NEAREST_MIPMAP_NEAREST;
                break;
            }
        }

        return sampler;
    }

    private _getGLTFTextureWrapMode(wrapMode: number): TextureWrapMode {
        switch (wrapMode) {
            case Texture.WRAP_ADDRESSMODE: {
                return TextureWrapMode.REPEAT;
            }
            case Texture.CLAMP_ADDRESSMODE: {
                return TextureWrapMode.CLAMP_TO_EDGE;
            }
            case Texture.MIRROR_ADDRESSMODE: {
                return TextureWrapMode.MIRRORED_REPEAT;
            }
            default: {
                Tools.Error(`Unsupported Texture Wrap Mode ${wrapMode}!`);
                return TextureWrapMode.REPEAT;
            }
        }
    }

    /**
     * Convert a PBRMaterial (Specular/Glossiness) to Metallic Roughness factors
     * @param babylonPBRMaterial BJS PBR Metallic Roughness Material
     * @param pbrMetallicRoughness glTF PBR Metallic Roughness interface
     * @param hasUVs specifies if texture coordinates are present on the submesh to determine if textures should be applied
     * @returns glTF PBR Metallic Roughness factors
     */
    private async _convertSpecGlossFactorsToMetallicRoughnessAsync(
        babylonPBRMaterial: PBRBaseMaterial,
        pbrMetallicRoughness: IMaterialPbrMetallicRoughness,
        hasUVs: boolean
    ): Promise<IPBRMetallicRoughness> {
        const specGloss: IPBRSpecularGlossiness = {
            diffuseColor: babylonPBRMaterial._albedoColor,
            specularColor: babylonPBRMaterial._reflectivityColor,
            glossiness: babylonPBRMaterial._microSurface,
        };

        const albedoTexture = babylonPBRMaterial._albedoTexture;
        const reflectivityTexture = babylonPBRMaterial._reflectivityTexture;
        const useMicrosurfaceFromReflectivityMapAlpha = babylonPBRMaterial._useMicroSurfaceFromReflectivityMapAlpha;
        if (reflectivityTexture && !useMicrosurfaceFromReflectivityMapAlpha) {
            return await Promise.reject("_ConvertPBRMaterial: Glossiness values not included in the reflectivity texture are currently not supported");
        }

        if ((albedoTexture || reflectivityTexture) && hasUVs) {
            this._exporter._materialNeedsUVsSet.add(babylonPBRMaterial);

            const samplerIndex = this._exportTextureSampler(albedoTexture || reflectivityTexture);
            const metallicRoughnessFactors = await this._convertSpecularGlossinessTexturesToMetallicRoughnessAsync(albedoTexture, reflectivityTexture, specGloss);

            const textures = this._exporter._textures;

            if (metallicRoughnessFactors.baseColorTextureData) {
                const imageIndex = await this._exportImageAsync(`baseColor${textures.length}`, metallicRoughnessFactors.baseColorTextureData);
                pbrMetallicRoughness.baseColorTexture = this._exportTextureInfo(imageIndex, samplerIndex, albedoTexture?.coordinatesIndex);
            }

            if (metallicRoughnessFactors.metallicRoughnessTextureData) {
                const imageIndex = await this._exportImageAsync(`metallicRoughness${textures.length}`, metallicRoughnessFactors.metallicRoughnessTextureData);
                pbrMetallicRoughness.metallicRoughnessTexture = this._exportTextureInfo(imageIndex, samplerIndex, reflectivityTexture?.coordinatesIndex);
            }

            return metallicRoughnessFactors;
        } else {
            return this._convertSpecularGlossinessToMetallicRoughness(specGloss);
        }
    }

    public async exportPBRMaterialAsync(babylonPBRMaterial: PBRBaseMaterial, hasUVs: boolean): Promise<number> {
        const glTFPbrMetallicRoughness: IMaterialPbrMetallicRoughness = {};

        const glTFMaterial: IMaterial = {
            name: babylonPBRMaterial.name,
        };

        const useMetallicRoughness = babylonPBRMaterial.isMetallicWorkflow();

        if (useMetallicRoughness) {
            const albedoColor = babylonPBRMaterial._albedoColor;
            const alpha = babylonPBRMaterial.alpha;
            if (albedoColor) {
                glTFPbrMetallicRoughness.baseColorFactor = [albedoColor.r, albedoColor.g, albedoColor.b, alpha];
            }
        }

        const metallicRoughness = useMetallicRoughness
            ? await this._convertMetalRoughFactorsToMetallicRoughnessAsync(
                  babylonPBRMaterial._albedoColor,
                  babylonPBRMaterial._metallic,
                  babylonPBRMaterial._roughness,
                  babylonPBRMaterial._albedoTexture,
                  babylonPBRMaterial._metallicTexture,
                  babylonPBRMaterial._metallicTexture,
                  babylonPBRMaterial,
                  glTFPbrMetallicRoughness,
                  hasUVs
              )
            : await this._convertSpecGlossFactorsToMetallicRoughnessAsync(babylonPBRMaterial, glTFPbrMetallicRoughness, hasUVs);

        await this._setMetallicRoughnessPbrMaterialAsync(metallicRoughness, babylonPBRMaterial, glTFMaterial, glTFPbrMetallicRoughness, hasUVs);
        await this._finishMaterialAsync(glTFMaterial, babylonPBRMaterial);

        const materials = this._exporter._materials;
        materials.push(glTFMaterial);
        return materials.length - 1;
    }

    private async _setMetallicRoughnessPbrMaterialAsync(
        metallicRoughness: IPBRMetallicRoughness,
        babylonPBRMaterial: PBRBaseMaterial | OpenPBRMaterial,
        glTFMaterial: IMaterial,
        glTFPbrMetallicRoughness: IMaterialPbrMetallicRoughness,
        hasUVs: boolean
    ): Promise<void> {
        SetAlphaMode(glTFMaterial, babylonPBRMaterial);

        let alpha = babylonPBRMaterial.alpha;
        if (babylonPBRMaterial instanceof OpenPBRMaterial) {
            const { factor, alphaCutoffDivisor } = _GetOpenPBRBaseColorAlpha(babylonPBRMaterial);
            alpha = factor;
            if (glTFMaterial.alphaCutoff !== undefined) {
                glTFMaterial.alphaCutoff /= alphaCutoffDivisor;
            }
        }
        if (!metallicRoughness.baseColor.equalsWithEpsilon(White, Epsilon) || !Scalar.WithinEpsilon(alpha, 1, Epsilon)) {
            glTFPbrMetallicRoughness.baseColorFactor = [metallicRoughness.baseColor.r, metallicRoughness.baseColor.g, metallicRoughness.baseColor.b, alpha];
        }

        if (metallicRoughness.metallic != null && metallicRoughness.metallic !== 1) {
            glTFPbrMetallicRoughness.metallicFactor = metallicRoughness.metallic;
        }
        if (metallicRoughness.roughness != null && metallicRoughness.roughness !== 1) {
            glTFPbrMetallicRoughness.roughnessFactor = metallicRoughness.roughness;
        }

        if (babylonPBRMaterial.backFaceCulling != null && !babylonPBRMaterial.backFaceCulling) {
            if (!babylonPBRMaterial._twoSidedLighting) {
                Tools.Warn(babylonPBRMaterial.name + ": Back-face culling disabled and two-sided lighting disabled is not supported in glTF.");
            }
            glTFMaterial.doubleSided = true;
        }

        if (hasUVs) {
            const promises: Promise<void>[] = [];

            const bumpTexture = babylonPBRMaterial instanceof PBRBaseMaterial ? babylonPBRMaterial._bumpTexture : babylonPBRMaterial.geometryNormalTexture;
            if (bumpTexture) {
                promises.push(
                    this.exportTextureAsync(bumpTexture).then((glTFTexture) => {
                        if (glTFTexture) {
                            glTFMaterial.normalTexture = glTFTexture;
                            if (bumpTexture.level !== 1) {
                                glTFMaterial.normalTexture.scale = bumpTexture.level;
                            }
                        }
                    })
                );
            }

            const ambientTexture = babylonPBRMaterial instanceof PBRBaseMaterial ? babylonPBRMaterial._ambientTexture : babylonPBRMaterial.ambientOcclusionTexture;
            if (ambientTexture) {
                promises.push(
                    // An async function rather than a promise executor, so that a failed export fails the material.
                    (async (): Promise<Nullable<ITextureInfo>> => {
                        const metallicRoughnessTexture = glTFPbrMetallicRoughness.metallicRoughnessTexture;
                        if (
                            babylonPBRMaterial instanceof OpenPBRMaterial &&
                            metallicRoughnessTexture &&
                            this._occlusionMetallicRoughnessTextureInfos.has(metallicRoughnessTexture)
                        ) {
                            // The metallicRoughnessTexture was merged with the ambient occlusion, which it holds in its red channel, we don't need to export it again
                            // However, we still need to set the texture info on the material. A metallicRoughnessTexture exported as it is
                            // holds occlusion only if the ambient texture is the same texture, which exporting the ambient texture finds.
                            const samplerIndex = this._exportTextureSampler(ambientTexture);
                            const metallicRoughnessIndex = metallicRoughnessTexture.index;
                            // An extension can hold the image of a texture instead of its source (see GetTextureImageSource).
                            const imageIndex = GetTextureImageSource(this._exporter._textures[metallicRoughnessIndex])!;
                            // The same image of the same internal texture, so the same glTF texture when it has the same sampler.
                            const textureInfo = this._exportTextureInfo(
                                imageIndex,
                                samplerIndex,
                                ambientTexture.coordinatesIndex,
                                this._textureInternalTextures.get(metallicRoughnessIndex)
                            );
                            // Kept apart from the exports of textures as they are, which another material can make of the
                            // ambient texture, but still what getTextureInfo gives for it until then.
                            this._packedOcclusionTextureMap.set(ambientTexture, textureInfo);
                            this._exporter._extensionsPostExportTextures("exporter", textureInfo, ambientTexture);
                            return textureInfo;
                        } else {
                            // An OpenPBR occlusion map that a metallic-roughness texture exported as it is does not hold
                            // is left out on a NullEngine, which cannot read it back, when its image cannot be written as it is.
                            // A texture already exported as it is, as the metallic-roughness texture can be, is reused
                            // whatever image it has been given since.
                            if (
                                babylonPBRMaterial instanceof OpenPBRMaterial &&
                                metallicRoughnessTexture &&
                                babylonPBRMaterial.getScene().getEngine() instanceof NullEngine &&
                                !this._textureMap.has(ambientTexture.uniqueId ?? ambientTexture) &&
                                !(await this._canWriteImageWithoutReadbackAsync(ambientTexture, new AbortController().signal))
                            ) {
                                Tools.Warn(
                                    `${babylonPBRMaterial.name}: the occlusion texture ${ambientTexture.name} has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported.`
                                );
                                return null;
                            }
                            return await this.exportTextureAsync(ambientTexture);
                        }
                    })().then(async (glTFTexture) => {
                        if (glTFTexture) {
                            const occlusionTexture: IMaterialOcclusionTextureInfo = {
                                index: glTFTexture.index,
                                texCoord: glTFTexture.texCoord,
                                extensions: glTFTexture.extensions,
                            };

                            glTFMaterial.occlusionTexture = occlusionTexture;
                            if (babylonPBRMaterial instanceof PBRBaseMaterial) {
                                occlusionTexture.strength = babylonPBRMaterial._ambientTextureStrength;
                            } else {
                                occlusionTexture.strength = babylonPBRMaterial.ambientOcclusionTexture!.level;
                            }
                        }
                    })
                );
            }

            const emissiveTexture = babylonPBRMaterial instanceof PBRBaseMaterial ? babylonPBRMaterial._emissiveTexture : babylonPBRMaterial.emissionColorTexture;
            if (emissiveTexture) {
                promises.push(
                    this.exportTextureAsync(emissiveTexture).then((glTFTexture) => {
                        if (glTFTexture) {
                            glTFMaterial.emissiveTexture = glTFTexture;
                        }
                    })
                );
            }

            if (promises.length > 0) {
                this._exporter._materialNeedsUVsSet.add(babylonPBRMaterial);
                await Promise.all(promises);
            }
        }

        const emissiveColor = babylonPBRMaterial instanceof PBRBaseMaterial ? babylonPBRMaterial._emissiveColor : babylonPBRMaterial.emissionColor;
        if (!emissiveColor.equalsWithEpsilon(Black, Epsilon)) {
            glTFMaterial.emissiveFactor = emissiveColor.asArray();
        }

        glTFMaterial.pbrMetallicRoughness = glTFPbrMetallicRoughness;
    }

    public async exportOpenPBRMaterialAsync(babylonOpenPBRMaterial: OpenPBRMaterial, hasUVs: boolean): Promise<number> {
        const glTFPbrMetallicRoughness: IMaterialPbrMetallicRoughness = {};

        const glTFMaterial: IMaterial = {
            name: babylonOpenPBRMaterial.name,
        };

        const albedoColor = babylonOpenPBRMaterial.baseColor;
        const alpha = _GetOpenPBRBaseColorAlpha(babylonOpenPBRMaterial).factor;
        if (albedoColor) {
            glTFPbrMetallicRoughness.baseColorFactor = [albedoColor.r, albedoColor.g, albedoColor.b, alpha];
        }

        // KHR_materials_transmission overwrites the base color for OpenPBR materials with surface
        // transmission/subsurface (glTF tints transmission by base color, OpenPBR does not). When that
        // extension is active, let it own the base color texture so we don't bake an orphaned one here.
        const skipBaseColorTexture =
            this._exporter.isExtensionEnabled("KHR_materials_transmission") &&
            !babylonOpenPBRMaterial.unlit &&
            (babylonOpenPBRMaterial.transmissionWeight > 0 || babylonOpenPBRMaterial.subsurfaceWeight > 0);

        const metallicRoughness = await this._convertMetalRoughFactorsToMetallicRoughnessAsync(
            babylonOpenPBRMaterial.baseColor,
            babylonOpenPBRMaterial.baseMetalness,
            babylonOpenPBRMaterial.specularRoughness,
            babylonOpenPBRMaterial.baseColorTexture,
            babylonOpenPBRMaterial.baseMetalnessTexture,
            babylonOpenPBRMaterial.specularRoughnessTexture,
            babylonOpenPBRMaterial,
            glTFPbrMetallicRoughness,
            hasUVs,
            skipBaseColorTexture
        );

        await this._setMetallicRoughnessPbrMaterialAsync(metallicRoughness, babylonOpenPBRMaterial, glTFMaterial, glTFPbrMetallicRoughness, hasUVs);
        await this._finishMaterialAsync(glTFMaterial, babylonOpenPBRMaterial);

        const materials = this._exporter._materials;
        materials.push(glTFMaterial);
        return materials.length - 1;
    }

    /**
     * Exports a texture, once per key.
     * @param babylonTexture the texture
     * @param overrideId the key to record the export under, instead of the texture's
     * @returns the texture info
     */
    public async exportTextureAsync(babylonTexture: BaseTexture, overrideId: Nullable<number | string> = null): Promise<Nullable<ITextureInfo>> {
        const textureInfo = this._textureMap.get(overrideId ?? babylonTexture.uniqueId ?? babylonTexture);
        if (textureInfo) {
            return textureInfo;
        }

        return await this._exportTextureInfoAsync(babylonTexture, (textureInfo) => this._textureMap.set(overrideId ?? babylonTexture.uniqueId ?? babylonTexture, textureInfo));
    }

    /**
     * Captures, at one moment, everything a texture info written as stored for a slot depends on: the image the export writes
     * for the texture, the one a check approved or else its current one, whether that image stores sRGB, the sampler, with
     * the filtering of that image, and the UV set and UV transform of the texture.
     * @param babylonTexture The texture
     * @returns The snapshot, or null if the texture has no image
     * @internal
     */
    public _captureTextureImage(babylonTexture: BaseTexture): Nullable<ITextureImageSnapshot> {
        const approved = this._checkedImageSources.get(babylonTexture);
        const internalTexture = approved?.internalTexture ?? babylonTexture.getInternalTexture();
        if (!internalTexture) {
            return null;
        }
        const sampler = this._getTextureSampler(babylonTexture, internalTexture.samplingMode);
        return {
            internalTexture,
            storesSRGB: approved?.storesSRGB ?? StoresSRGB(babylonTexture),
            sampler,
            key: GetTextureInfoKey(internalTexture, sampler, babylonTexture),
        };
    }

    /**
     * Exports a texture as stored as a snapshot says (see _captureTextureImage). An export with the same image, sampler, UV
     * set and UV transform is reused: the export of the texture, which another slot can have made, or an earlier export
     * for a snapshot like this one. The export of the texture with an image it had before, or other sampling, keeps its
     * place for the slots that use it. A new export becomes the export of the texture if it has none, which getTextureInfo
     * and exportTextureAsync then give. The glTF texture is shared with any other export of the same image and sampler for
     * the same internal texture.
     * @param babylonTexture The texture
     * @param snapshot The snapshot the slot was decided for
     * @returns The texture info
     * @throws TextureSourceChangedError if the texture has another image when its image is written, or another UV set or UV
     * transform once it is, which the texture info and its extensions take from the texture
     * @internal
     */
    public async _exportTextureOfImageAsync(babylonTexture: BaseTexture, snapshot: ITextureImageSnapshot): Promise<ITextureInfo> {
        const { internalTexture, sampler, key } = snapshot;
        const textureKey = babylonTexture.uniqueId ?? babylonTexture;
        const exported = this._textureMap.get(textureKey);
        if (exported && this._textureInfoKeys.get(exported) === key) {
            return exported;
        }
        const cached = this._imageTextureInfos.get(babylonTexture)?.get(key);
        if (cached) {
            return cached;
        }
        const image = await this._exportTextureImageAsync(babylonTexture, false, undefined, internalTexture);
        // The texture info is written now, without waiting, from the sampler of the snapshot and the UV set and UV transform
        // the texture has, which must still be those of the snapshot.
        if (GetTextureInfoKey(image.internalTexture, sampler, babylonTexture) !== key) {
            throw new TextureSourceChangedError("its UV set or UV transform changed while it was exported");
        }
        return await this._exportTextureInfoAsync(
            babylonTexture,
            (textureInfo) => {
                if (!this._textureMap.has(textureKey)) {
                    this._textureMap.set(textureKey, textureInfo);
                }
                let infos = this._imageTextureInfos.get(babylonTexture);
                if (!infos) {
                    infos = new Map();
                    this._imageTextureInfos.set(babylonTexture, infos);
                }
                infos.set(key, textureInfo);
            },
            { sampler, image }
        );
    }

    /**
     * Exports the sampler and image of a texture, and the glTF texture that refers to them, which is shared with any
     * other export of the same image and sampler for the same internal texture. The texture info is kept before the
     * extensions are told the texture was exported, so that they can look it up.
     * @param babylonTexture The texture
     * @param keep Keeps the texture info where the export looks it up
     * @param options How to export the texture: the sampler to export instead of that of the texture, and the image
     * already exported for it, with the internal texture it was exported for, if any
     * @returns The texture info
     */
    private async _exportTextureInfoAsync(
        babylonTexture: BaseTexture,
        keep: (textureInfo: ITextureInfo) => void,
        options?: { sampler?: Readonly<ISampler>; image?: { index: number; internalTexture: InternalTexture | undefined } }
    ): Promise<ITextureInfo> {
        const sampler = options?.sampler ?? this._getTextureSampler(babylonTexture);
        const samplerIndex = this._exportSampler(sampler);
        // The image writer gives the internal texture it wrote the image of, which can be one the texture was given meanwhile.
        const image = options?.image ?? (await this._exportTextureImageAsync(babylonTexture));

        const textureInfo = this._exportTextureInfo(image.index, samplerIndex, babylonTexture.coordinatesIndex, image.internalTexture);
        // What the texture info and its extensions are written from, which they are without waiting
        this._textureInfoKeys.set(textureInfo, GetTextureInfoKey(image.internalTexture, sampler, babylonTexture));
        keep(textureInfo);
        this._exporter._extensionsPostExportTextures("exporter", textureInfo, babylonTexture);
        return textureInfo;
    }

    /**
     * Exports a texture without drawing it or writing texels the engine cannot read back. A texture whose texels cannot be
     * read back on its engine, or only by drawing them, is exported as stored from its cached image file, and is not
     * exported if it has none. When glTF reads the texture as sRGB color data, a texture that stores linear RGB gets its
     * own image, encoded as sRGB from its texels, or is exported as stored if they cannot be read back or encoded.
     * @param babylonTexture the texture
     * @param asSRGB whether glTF reads the texture as sRGB color data
     * @returns the texture info, or null if the texture is not exported
     * @internal
     */
    public async _exportVerifiedTextureAsync(babylonTexture: BaseTexture, asSRGB = false): Promise<Nullable<ITextureInfo>> {
        const exportedAsSRGB = asSRGB ? this.getTextureInfo(babylonTexture, true) : null;
        if (exportedAsSRGB) {
            return exportedAsSRGB;
        }

        const image = await this._exportVerifiedImageAsync(babylonTexture, asSRGB);
        if (image === "omitted") {
            return null;
        }
        const textureInfo = image === "asStored" ? await this.exportTextureAsync(babylonTexture) : this._getVerifiedTextureInfo(babylonTexture, image.index, image.asStored);
        // The sRGB export is recorded once, so later lookups find it even if the texture changes
        if (asSRGB && textureInfo) {
            this._srgbTextureMap.set(babylonTexture.uniqueId ?? babylonTexture, textureInfo);
        }
        return textureInfo;
    }

    /**
     * Gets the texture info of a verified image of a texture.
     * @param babylonTexture the texture
     * @param imageIndex the image
     * @param asStored whether the image is the texture's image as stored, whose export as stored other slots and lookups share
     * @returns the texture info
     */
    private _getVerifiedTextureInfo(babylonTexture: BaseTexture, imageIndex: number, asStored: boolean): ITextureInfo {
        const samplerIndex = this._exportTextureSampler(babylonTexture);
        const textureKey = babylonTexture.uniqueId ?? babylonTexture;
        const exportedAsStored = asStored ? this._textureMap.get(textureKey) : undefined;
        if (exportedAsStored) {
            const exportedTexture = this._exporter._textures[exportedAsStored.index];
            // An extension can hold the image of a texture instead of its source (see GetTextureImageSource).
            if (exportedTexture.sampler === samplerIndex && GetTextureImageSource(exportedTexture) === imageIndex) {
                return exportedAsStored;
            }
        }
        const textureInfo = this._exportTextureInfo(imageIndex, samplerIndex, babylonTexture.coordinatesIndex, babylonTexture.getInternalTexture() ?? undefined);
        this._exporter._extensionsPostExportTextures("exporter", textureInfo, babylonTexture);
        if (asStored && !exportedAsStored) {
            this._textureMap.set(textureKey, textureInfo);
        }
        return textureInfo;
    }

    /**
     * Exports the image of a texture without drawing it or writing texels the engine cannot read back.
     * @param babylonTexture the texture
     * @param asSRGB whether glTF reads the texture as sRGB color data
     * @param sourceChanges how many times the texture's image was replaced while it was exported
     * @returns the image and whether it is the texture's image as stored, "asStored" if the texture is exported as stored, or
     * "omitted" if it is not exported
     */
    private async _exportVerifiedImageAsync(
        babylonTexture: BaseTexture,
        asSRGB: boolean,
        sourceChanges = 0
    ): Promise<{ index: number; asStored: boolean } | "asStored" | "omitted"> {
        // A delayed texture has no internal texture, whose engine is checked below, until it starts loading
        babylonTexture.delayLoad();
        const internalTexture = babylonTexture.getInternalTexture();
        const engine = internalTexture?.getEngine() ?? babylonTexture.getScene()?.getEngine();
        let image: { index: number; asStored: boolean } | "omitted" | "changed";
        if (engine instanceof NullEngine) {
            // A NullEngine cannot read texels back, and may never finish loading a texture, so only its cached image file is exported
            image = await this._exportVerifiedFileImageAsync(babylonTexture, asSRGB, undefined);
        } else {
            // A texture that glTF does not read as sRGB color data, such as the specular weight, which is read from alpha, is
            // exported as stored whatever its color space, so its cached image file is exported without waiting for it to load
            const imageFile = !asSRGB && internalTexture ? await this._exportCachedImageFileAsync(babylonTexture) : null;
            if (imageFile !== null) {
                image = imageFile === "changed" ? "changed" : { index: imageFile, asStored: true };
            } else {
                try {
                    // A texture that has no internal texture once its delayed load has started is not waited for, since it may never load,
                    // such as an empty CubeTexture. The export as stored then fails for it, as it does in any slot.
                    if (!internalTexture) {
                        throw new Error("it has no internal texture");
                    }
                    // A loader can set the color space of a texture once it has loaded
                    await WhenTextureReadyAsync(babylonTexture);
                } catch (error) {
                    if (asSRGB && !StoresSRGB(babylonTexture)) {
                        this._warnExportedAsStored(babylonTexture, error ?? "unknown error");
                    }
                    return "asStored";
                }
                image = await this._exportReadImageAsync(babylonTexture, asSRGB);
            }
        }
        if (image !== "changed") {
            return image;
        }

        // Texture.replaceImage gave the texture another source meanwhile, which is checked in turn, up to a few times
        if (sourceChanges < MaxSourceChanges) {
            return await this._exportVerifiedImageAsync(babylonTexture, asSRGB, sourceChanges + 1);
        }
        Tools.Warn(`Texture "${babylonTexture.name}" is not exported, since its image was replaced while it was exported.`);
        return "omitted";
    }

    /**
     * Exports the image of a loaded texture on an engine that can read texels back, without drawing it or writing texels the engine
     * cannot read back.
     * @param babylonTexture the texture
     * @param asSRGB whether glTF reads the texture as sRGB color data
     * @returns the image and whether it is the texture's image as stored, "omitted" if the texture is not exported, or "changed" if
     * its image was replaced meanwhile
     */
    private async _exportReadImageAsync(babylonTexture: BaseTexture, asSRGB: boolean): Promise<{ index: number; asStored: boolean } | "omitted" | "changed"> {
        // The export as stored would read such texels back by drawing them, which changes the engine's state, or into a
        // zero-filled buffer, so only a cached image file is exported as stored instead.
        const unreadable = GetUnreadableTexelsReason(babylonTexture);
        if (unreadable) {
            return await this._exportVerifiedFileImageAsync(babylonTexture, asSRGB, new Error(unreadable));
        }

        const internalTexture = babylonTexture.getInternalTexture()!;
        const key = this._getTextureImageKey(babylonTexture)!;
        if (asSRGB && !StoresSRGB(babylonTexture)) {
            let imageIndexPromise = this._srgbImages.get(key);
            if (imageIndexPromise === undefined) {
                let promise: Promise<Nullable<number>> | undefined = undefined;
                promise = (async () => {
                    try {
                        const imageData = await this._encodeImageAsSRGBAsync(babylonTexture, internalTexture);
                        return imageData ? await this._exportImageAsync(babylonTexture.name, imageData) : null;
                    } catch (error) {
                        // The image of the replaced source cannot be read back, so it is not recorded
                        if (error instanceof TextureSourceChangedError && this._srgbImages.get(key) === promise) {
                            this._srgbImages.delete(key);
                        }
                        throw error;
                    }
                })();
                imageIndexPromise = promise;
                this._srgbImages.set(key, promise);
            }
            try {
                const imageIndex = await imageIndexPromise;
                if (imageIndex !== null) {
                    return { index: imageIndex, asStored: false };
                }
            } catch (error) {
                if (error instanceof TextureSourceChangedError) {
                    return "changed";
                }
                throw error;
            }
        }

        // The export as stored, from the cached image file or else read back directly
        const imageFile = await this._exportCachedImageFileAsync(babylonTexture);
        if (imageFile !== null) {
            return imageFile === "changed" ? "changed" : { index: imageFile, asStored: true };
        }
        // The image read back is shared with the export as stored of other slots (see _exportTextureImageAsync), which reads a
        // texture it can read directly the same way
        const images = (this._internalTextureToImage[internalTexture.uniqueId] ||= {});
        const readbackKey = `readback:${(babylonTexture as Texture).mimeType ?? "none"}`;
        let imageIndexPromise = images[readbackKey];
        if (imageIndexPromise === undefined) {
            let promise: Promise<number> | undefined = undefined;
            promise = (async () => {
                try {
                    const mimeType = this._getImageMimeType(babylonTexture);
                    const { texels, width, height } = await ReadTexelsAsStoredAsync(babylonTexture, internalTexture);
                    return await this._exportImageAsync(babylonTexture.name, await EncodeImageAsync(texels, width, height, mimeType));
                } catch (error) {
                    // The image of the replaced source cannot be read back, so it is not recorded, and the export as stored of
                    // another slot that waits for it reads the texture again
                    if (error instanceof TextureSourceChangedError && images[readbackKey] === promise) {
                        delete images[readbackKey];
                    }
                    throw error;
                }
            })();
            imageIndexPromise = promise;
            images[readbackKey] = promise;
        }
        try {
            return { index: (await imageIndexPromise)!, asStored: true };
        } catch (error) {
            if (error instanceof TextureSourceChangedError) {
                return "changed";
            }
            throw error;
        }
    }

    /**
     * Exports the cached image file of a texture whose texels cannot be read back, as its image as stored.
     * @param babylonTexture the texture
     * @param asSRGB whether glTF reads the texture as sRGB color data
     * @param error why its texels cannot be read back, or undefined on a NullEngine
     * @returns the image, "omitted" if the texture has no cached image file, or "changed" if its image was replaced meanwhile
     */
    private async _exportVerifiedFileImageAsync(
        babylonTexture: BaseTexture,
        asSRGB: boolean,
        error: Error | undefined
    ): Promise<{ index: number; asStored: true } | "omitted" | "changed"> {
        const imageFile = this._getTextureImageKey(babylonTexture) === null ? null : await this._exportCachedImageFileAsync(babylonTexture);
        if (imageFile === "changed") {
            return "changed";
        }
        if (imageFile === null) {
            // glTF reads a texture that it does not read as sRGB color data, the specular weight, from alpha, so the image that
            // another slot drew from the same source with its alpha serves for it, without drawing it again
            const drawnImage = asSRGB ? null : await this._getAlphaPreservingImageAsync(babylonTexture);
            if (drawnImage === "changed") {
                return "changed";
            }
            if (drawnImage !== null) {
                return { index: drawnImage, asStored: true };
            }
            const reason = error?.message ?? "a NullEngine cannot read it back";
            Tools.Warn(`Texture "${babylonTexture.name}" is not exported, since ${reason}, and it has no cached image file to export as stored.`);
            return "omitted";
        }
        if (asSRGB && !StoresSRGB(babylonTexture)) {
            this._warnExportedAsStored(babylonTexture, error);
        }
        return { index: imageFile, asStored: true };
    }

    /**
     * Gets the image that the export as stored of another slot drew from a texture's current source, keeping its alpha.
     * @param babylonTexture the texture
     * @returns the image index, null if there is none, or "changed" if the texture's image was replaced meanwhile
     */
    private async _getAlphaPreservingImageAsync(babylonTexture: BaseTexture): Promise<Nullable<number> | "changed"> {
        const internalTexture = babylonTexture.getInternalTexture();
        const imageIndexPromise = internalTexture
            ? this._internalTextureToImage[internalTexture.uniqueId]?.[`readback:${(babylonTexture as Texture).mimeType ?? "none"}`]
            : undefined;
        if (imageIndexPromise === undefined) {
            return null;
        }
        let imageIndex: Nullable<number>;
        try {
            imageIndex = await imageIndexPromise;
        } catch {
            return null;
        }
        if (babylonTexture.getInternalTexture() !== internalTexture) {
            return "changed";
        }
        return imageIndex !== null && this._alphaPreservingImages.has(imageIndex) ? imageIndex : null;
    }

    /**
     * Encodes the image of a loaded texture that stores linear RGB, with the RGB encoded as sRGB.
     * @param babylonTexture the texture
     * @param internalTexture the source to encode
     * @returns the image, or null if its texels cannot be read back or encoded
     */
    private async _encodeImageAsSRGBAsync(babylonTexture: BaseTexture, internalTexture: InternalTexture): Promise<Nullable<Blob>> {
        try {
            const mimeType = this._getImageMimeType(babylonTexture);
            const { texels, width, height } = await ReadTexelsAsSRGBAsync(babylonTexture, internalTexture);
            return await EncodeImageAsync(texels, width, height, mimeType);
        } catch (error) {
            if (error instanceof TextureSourceChangedError) {
                throw error;
            }
            this._warnExportedAsStored(babylonTexture, error ?? "unknown error");
            return null;
        }
    }

    /**
     * Warns that a texture that stores linear RGB is exported as stored.
     * @param babylonTexture the texture
     * @param error why its texels could not be read back or encoded, or undefined on a NullEngine
     */
    private _warnExportedAsStored(babylonTexture: BaseTexture, error: unknown): void {
        const reason = error === undefined ? "a NullEngine cannot read it back" : `it could not be read back and encoded (${error instanceof Error ? error.message : error})`;
        Tools.Warn(`Texture "${babylonTexture.name}" stores linear RGB, which glTF reads as sRGB here, but ${reason}. It is exported as stored.`);
    }

    private _getImageMimeType(babylonTexture: BaseTexture): ImageMimeType {
        // Preserve texture mime type if defined
        const requestedMimeType = (babylonTexture as Texture).mimeType ?? "none";
        if (requestedMimeType === "none") {
            return ImageMimeType.PNG;
        }
        if (IsSupportedMimeType(requestedMimeType)) {
            return requestedMimeType;
        }
        Tools.Warn(`Unsupported media type: ${requestedMimeType}. Exporting texture as PNG.`);
        return ImageMimeType.PNG;
    }

    /**
     * Gets the key of a texture's images: its internal texture and the mime type requested for it.
     * @param babylonTexture the texture
     * @returns the key, or null if the texture has no internal texture
     */
    private _getTextureImageKey(babylonTexture: BaseTexture): Nullable<string> {
        const internalTexture = babylonTexture.getInternalTexture();
        return internalTexture ? `${internalTexture.uniqueId}|${(babylonTexture as Texture).mimeType ?? "none"}` : null;
    }

    /**
     * Exports the cached image file of a texture's current source, once per source, if the export as stored can write it, unless
     * the texture's image is replaced while the file is fetched. The image is the one written from the bytes the source was loaded
     * from, which the export as stored of other slots shares (see _exportTextureImageAsync).
     * @param babylonTexture the texture, which has an internal texture
     * @returns the image index, null if the texture has no cached image file, or "changed" if its image was replaced meanwhile
     */
    private async _exportCachedImageFileAsync(babylonTexture: BaseTexture): Promise<Nullable<number> | "changed"> {
        const internalTexture = babylonTexture.getInternalTexture()!;
        const requestedMimeType = (babylonTexture as Texture).mimeType ?? "none";
        const key = this._getTextureImageKey(babylonTexture)!;
        let imageIndex = this._cachedFileImages.get(key);
        if (imageIndex === undefined) {
            // The image that the export as stored of another slot wrote from the bytes of this source, or of another source loaded
            // from the same image, serves as well. If it found none to write, the file is looked up again below, as the engine can
            // since have loaded another URL into the source.
            const written = this._getEncodedImage(internalTexture, requestedMimeType);
            if (written !== undefined) {
                const writtenIndex = await written.catch(() => null);
                // Texture.replaceImage can give the texture another source meanwhile, whose image this is not
                if (this._getTextureImageKey(babylonTexture) !== key) {
                    return "changed";
                }
                if (writtenIndex !== null) {
                    return writtenIndex;
                }
            }

            // The file is also looked up by the URL of the source, which the engine can load another URL into, such as the original
            // URL of a texture whose selected KTX variant is missing, so a lookup that missed before that load does not hide its file
            const fileKey = `${key}|${internalTexture.url}`;
            // The lookup is shared with the export as stored of other slots, which looks up the same file, or has found that it has
            // none to write, and is dropped with the file once it is exported.
            const lookupKey = this._getLookupKey(internalTexture, requestedMimeType);
            let imageFile = this._cachedImageFiles.get(fileKey);
            if (imageFile === undefined) {
                // The lookup reads the source before it waits, so the file is the one of this key
                const cachePromise = this._lookUpCachedImageAsync(babylonTexture, internalTexture, requestedMimeType);
                let file: Promise<Nullable<Blob>> | undefined = undefined;
                file = (async () => {
                    const cache = await cachePromise;
                    // A lookup that failed for the first time is not kept as a file the texture does not have, so that a later
                    // export looks it up again
                    if (cache === undefined && this._cachedImageFiles.get(fileKey) === file) {
                        this._cachedImageFiles.delete(fileKey);
                    }
                    return cache ? new Blob([cache.data], { type: cache.mimeType }) : null;
                })();
                imageFile = file;
                this._cachedImageFiles.set(fileKey, imageFile);
            }
            const image = await imageFile;
            // Texture.replaceImage can give the texture another source meanwhile, whose file this is not
            if (this._getTextureImageKey(babylonTexture) !== key) {
                if (image !== null && !this._cachedFileImages.has(key)) {
                    this._cachedImageFiles.delete(fileKey);
                    this._cachedImageLookups.delete(lookupKey);
                }
                return "changed";
            }
            if (image === null) {
                return null;
            }
            imageIndex = this._cachedFileImages.get(key);
            if (imageIndex === undefined) {
                // The export as stored of another slot can have started to write the image from the same bytes meanwhile, which
                // serves unless it finds none to write
                const pending = this._getEncodedImage(internalTexture, requestedMimeType);
                const name = babylonTexture.name;
                imageIndex = (async () => {
                    const pendingIndex = pending === undefined || pending === written ? null : await pending.catch(() => null);
                    return pendingIndex ?? (await this._exportImageAsync(name, image));
                })();
                this._cachedFileImages.set(key, imageIndex);
                this._keepEncodedImage(internalTexture, requestedMimeType, imageIndex);
            }
            // Once exported, the file is found from its image
            this._cachedImageFiles.delete(fileKey);
            this._cachedImageLookups.delete(lookupKey);
        }
        return await imageIndex;
    }

    /**
     * Keeps an image written from the bytes an internal texture was loaded from as the one every export of the texture, and of
     * any internal texture loaded from the same image source, shares (see _getEncodedImage).
     * @param internalTexture The internal texture
     * @param requestedMimeType The MIME type the texture asks for, or "none"
     * @param image The image being written
     */
    private _keepEncodedImage(internalTexture: InternalTexture, requestedMimeType: string, image: Promise<number>): void {
        const images = (this._internalTextureToImage[internalTexture.uniqueId] ||= {});
        images[requestedMimeType] = image;
        ForgetOnFailure(images, requestedMimeType, image);
        const { key, isSource } = this._getImageKey(internalTexture, requestedMimeType);
        if (isSource) {
            this._imageSourceToImage.set(key, image);
            image.catch(() => this._imageSourceToImage.get(key) === image && this._imageSourceToImage.delete(key));
        }
    }

    /**
     * Gets whether the exporter can write the image of a texture without reading the texture back, as on a NullEngine,
     * which cannot: whether it has image bytes for it that it writes as they are, or whether it has written the image
     * already, or is writing it, which needs no new lookup (an image it fails to write fails the export). The image
     * writer then writes the image checked here, even when the texture is given another image meanwhile.
     * @param babylonTexture The texture
     * @param signal Ends the check, which rejects with its reason, and drops the lookup it waits for, as when the
     * export is disposed
     * @returns Whether the image can be written without reading the texture back
     * @internal
     */
    public async _canWriteImageWithoutReadbackAsync(babylonTexture: BaseTexture, signal: AbortSignal): Promise<boolean> {
        signal.throwIfAborted();
        const source = this._getImageSource(babylonTexture);
        if (!source) {
            return false;
        }
        // An image that is not approved yet is the texture's current one, which stores sRGB as the texture does now
        const storesSRGB = this._checkedImageSources.get(babylonTexture)?.storesSRGB ?? StoresSRGB(babylonTexture);
        const { internalTexture, requestedMimeType } = source;
        const image = this._getEncodedImage(internalTexture, requestedMimeType);
        const key = this._getLookupKey(internalTexture, requestedMimeType);
        const canWrite =
            image !== undefined
                ? image.then(
                      (index) => index !== null,
                      () => false
                  )
                : this._lookUpCachedImageAsync(babylonTexture, internalTexture, requestedMimeType).then((cache) => !!cache);
        const lookup = this._cachedImageLookups.get(key);
        let onAbort!: () => void;
        const aborted = new Promise<never>((_, reject) => {
            onAbort = () => {
                // Keep no bytes the lookup gets once the export no longer writes them.
                if (lookup && this._cachedImageLookups.get(key) === lookup) {
                    this._cachedImageLookups.delete(key);
                }
                reject(signal.reason);
            };
        });
        signal.addEventListener("abort", onAbort, { once: true });
        let result: boolean;
        try {
            result = await Promise.race([canWrite, aborted]);
        } finally {
            signal.removeEventListener("abort", onAbort);
        }
        if (result && !this._checkedImageSources.has(babylonTexture)) {
            this._checkedImageSources.set(babylonTexture, { internalTexture, requestedMimeType, storesSRGB });
        }
        return result;
    }

    /**
     * Gets the image the exporter writes for a texture: the one a check approved, or else the current one.
     * @param babylonTexture The texture
     * @returns The internal texture and requested MIME type of the image, or null when the texture has no image
     */
    private _getImageSource(babylonTexture: BaseTexture): Nullable<{ internalTexture: InternalTexture; requestedMimeType: string }> {
        const approved = this._checkedImageSources.get(babylonTexture);
        if (approved) {
            return approved;
        }
        const internalTexture = babylonTexture.getInternalTexture();
        return internalTexture ? { internalTexture, requestedMimeType: (babylonTexture as Texture).mimeType ?? "none" } : null;
    }

    /**
     * Gets the image bytes a texture was loaded from, when the exporter writes them as they are rather than reading
     * the texture back: bytes of a type glTF supports, and of the type the texture asks for, if it asks for one.
     * The lookup is kept until it is taken, or for its URL when it finds none, unless it fails to get the bytes for the first
     * time (see _cachedImageLookups).
     * @param babylonTexture The texture
     * @param internalTexture The internal texture of the texture whose image bytes to look up
     * @param requestedMimeType The MIME type the texture asks for, or "none"
     * @param take Whether the caller takes the lookup, which drops it if it found bytes
     * @returns The bytes and their MIME type, or null when the exporter reads the texture back, or undefined when the lookup failed
     * to get the bytes for the first time, which the exporter also reads the texture back for, but which a later lookup tries again
     */
    private async _lookUpCachedImageAsync(
        babylonTexture: BaseTexture,
        internalTexture: InternalTexture,
        requestedMimeType: string,
        take = false
    ): Promise<Nullable<{ data: ArrayBuffer; mimeType: ImageMimeType }> | undefined> {
        const key = this._getLookupKey(internalTexture, requestedMimeType);
        let lookup = this._cachedImageLookups.get(key);
        if (!lookup) {
            let created: Promise<Nullable<{ data: ArrayBuffer; mimeType: ImageMimeType }> | undefined> | undefined = undefined;
            created = (async () => {
                let cache;
                let requestFailed = false;
                try {
                    cache = await GetCachedImageAsync(babylonTexture, internalTexture, true, async (url) => {
                        try {
                            return await this._requestImageFileAsync(url);
                        } catch (error) {
                            requestFailed = true;
                            throw error;
                        }
                    });
                } catch (error) {
                    // A failure to get the bytes does not show that the texture has none to write, so a later lookup tries
                    // again, once, unless the file stays unreachable. The requests for a file count their failures by URL,
                    // for every texture that uses it (see _imageFileRequests), and the other reads by lookup key.
                    if (error instanceof UnreachableImageFileError || (!requestFailed && this._failedImageLookups.has(key))) {
                        return null;
                    }
                    if (!requestFailed) {
                        this._failedImageLookups.add(key);
                    }
                    if (this._cachedImageLookups.get(key) === created) {
                        this._cachedImageLookups.delete(key);
                    }
                    return undefined;
                }
                this._failedImageLookups.delete(key);
                if (cache && IsSupportedMimeType(cache.mimeType) && (requestedMimeType === "none" || cache.mimeType === requestedMimeType)) {
                    return { data: cache.data, mimeType: cache.mimeType };
                }
                return null;
            })();
            lookup = created;
            this._cachedImageLookups.set(key, lookup);
        }
        let missed = false;
        try {
            const cache = await lookup;
            missed = !cache;
            return cache;
        } finally {
            if (take && !missed && this._cachedImageLookups.get(key) === lookup) {
                this._cachedImageLookups.delete(key);
            }
        }
    }

    /**
     * Requests an image file for a lookup, sharing the request with the lookups of every requested MIME type (see
     * _imageFileRequests).
     * @param url The URL of the file
     * @returns The bytes of the file. Rejects with an UnreachableImageFileError when the file stays unreachable.
     */
    private async _requestImageFileAsync(url: string): Promise<ArrayBuffer> {
        if (this._failedImageFiles.get(url)) {
            throw new UnreachableImageFileError(`Image file ${url} is unreachable`);
        }
        let request = this._imageFileRequests.get(url);
        if (!request) {
            const retry = this._failedImageFiles.has(url);
            const created: Promise<ArrayBuffer> = Tools.LoadFileAsync(url).then(
                (data) => {
                    if (this._imageFileRequests.get(url) === created) {
                        this._imageFileRequests.delete(url);
                    }
                    this._failedImageFiles.delete(url);
                    return data;
                },
                (error) => {
                    if (this._imageFileRequests.get(url) === created) {
                        this._imageFileRequests.delete(url);
                    }
                    // A request that fails again marks the file as unreachable, without keeping the error, which holds the response
                    this._failedImageFiles.set(url, retry);
                    throw retry ? new UnreachableImageFileError(`Image file ${url} is unreachable`) : error;
                }
            );
            request = created;
            this._imageFileRequests.set(url, request);
        }
        return await request;
    }

    /**
     * Gets the key of the image bytes looked up for an internal texture (see _cachedImageLookups): the key of its image
     * (see _getImageKey), with the URL it was loaded from, which the engine can load another URL into, such as the
     * original URL of a texture whose selected KTX variant is missing, so that a lookup that found nothing before that
     * load does not hide the bytes of the other URL.
     * @param internalTexture The internal texture
     * @param requestedMimeType The MIME type the texture asks for, or "none"
     * @returns The key
     */
    private _getLookupKey(internalTexture: InternalTexture, requestedMimeType: string): string {
        const { key, isSource } = this._getImageKey(internalTexture, requestedMimeType);
        // The key of an image source holds its URL already
        return isSource ? key : `${key}|${internalTexture.url}`;
    }

    /**
     * Exports the image of a texture: the bytes it was loaded from, or else its texels read back.
     * @param babylonTexture The texture
     * @param preserveChannels Whether to read the texels with their channels as stored rather than as previewed
     * @param readbackScene The scene to render a texture without one in
     * @param expectedInternalTexture The image to export, if the caller decided for one: if the texture has another image, the
     * export rejects with a TextureSourceChangedError rather than export that one
     * @returns The image, and the internal texture it is the image of, which is another than the one the texture had when the
     * export started if the texture was given another image while it was read back
     */
    private async _exportTextureImageAsync(
        babylonTexture: BaseTexture,
        preserveChannels = false,
        readbackScene?: Scene,
        expectedInternalTexture?: InternalTexture
    ): Promise<{ index: number; internalTexture: InternalTexture }> {
        // TODO: Add an official way for users to export using a different mime type
        // than the one they loaded with (which is denoted by Texture.mimeType)
        const { internalTexture, requestedMimeType } = this._getImageSource(babylonTexture)!;
        if (expectedInternalTexture && internalTexture !== expectedInternalTexture) {
            throw new TextureSourceChangedError();
        }
        const images = (this._internalTextureToImage[internalTexture.uniqueId] ||= {});

        // Try to get the image from memory first, if applicable. The bytes are written as they are, so every export of
        // the texture, and of any internal texture loaded from the same image source, shares that image.
        let encoded = this._getEncodedImage(internalTexture, requestedMimeType);
        if (encoded === undefined) {
            let created: Promise<Nullable<number>> | undefined = undefined;
            created = (async () => {
                const cache = await this._lookUpCachedImageAsync(babylonTexture, internalTexture, requestedMimeType, true);
                if (cache === undefined) {
                    // A lookup that failed to get the bytes for the first time does not show that the texture has none to write,
                    // so a later export looks them up again
                    this._retryableEncodedImages.add(created!);
                    return null;
                }
                return cache ? await this._exportImageAsync(babylonTexture.name, new Blob([cache.data], { type: cache.mimeType })) : null;
            })();
            encoded = created;
            const { key, isSource } = this._getImageKey(internalTexture, requestedMimeType);
            if (isSource) {
                this._imageSourceToImage.set(key, encoded);
                const failed = encoded;
                failed.catch(() => this._imageSourceToImage.get(key) === failed && this._imageSourceToImage.delete(key));
            }
        }
        if (images[requestedMimeType] !== encoded) {
            images[requestedMimeType] = encoded;
            ForgetOnFailure(images, requestedMimeType, encoded);
        }
        const encodedIndex = await encoded;
        if (encodedIndex !== null) {
            return { index: encodedIndex, internalTexture };
        }

        // Otherwise read the texture back. Texels read with their channels kept can differ from texels read as
        // previewed, and are written as PNG, so keep their images apart.
        const readbackKey = preserveChannels ? "readback:channels" : `readback:${requestedMimeType}`;
        let readback = images[readbackKey];
        if (readback === undefined) {
            readback = (async () => {
                // Preserve texture mime type if defined, unless the channels are kept, which needs a lossless image
                const mimeType = preserveChannels ? ImageMimeType.PNG : this._getImageMimeType(babylonTexture);
                const size = babylonTexture.getSize();
                // GetTextureDataAsync reads compressed texels by drawing them into an RGBA target without blending, which writes their alpha
                // only while the engine writes color. Renderers that disable color writes enable them again before they return, so color
                // writes that are enabled both before and after the readback were enabled for its draw.
                const engine = internalTexture.getEngine();
                const colorWrite = _IsCompressedTextureFormat(babylonTexture.textureFormat) && engine.getColorWrite();
                // The texels read back are of the image the texture has, which can have been replaced, as while its bytes
                // were looked up, so they are kept as those of this image only if it is still the texture's.
                if (babylonTexture.getInternalTexture() !== internalTexture) {
                    throw new TextureSourceChangedError();
                }
                const pixels = await this._readTextureAsync(babylonTexture, !preserveChannels, readbackScene);
                if (babylonTexture.getInternalTexture() !== internalTexture) {
                    throw new TextureSourceChangedError();
                }
                const wroteAlpha = colorWrite && engine.getColorWrite();
                const imageData = await EncodeImageAsync(pixels, size.width, size.height, mimeType);

                const imageIndex = await this._exportImageAsync(babylonTexture.name, imageData);
                if (
                    wroteAlpha &&
                    mimeType === ImageMimeType.PNG &&
                    babylonTexture.getInternalTexture() === internalTexture &&
                    _IsCompressedTextureFormat(babylonTexture.textureFormat)
                ) {
                    this._alphaPreservingImages.add(imageIndex);
                }
                return imageIndex;
            })();
            images[readbackKey] = readback;
            ForgetOnFailure(images, readbackKey, readback);
        }
        try {
            return { index: (await readback)!, internalTexture };
        } catch (error) {
            // A readback of an image the texture no longer has drops it, and the image the texture now has is exported instead,
            // unless the caller decided for this one
            if (error instanceof TextureSourceChangedError && !expectedInternalTexture && this._getImageSource(babylonTexture)?.internalTexture !== internalTexture) {
                return await this._exportTextureImageAsync(babylonTexture, preserveChannels, readbackScene);
            }
            throw error;
        }
    }

    /**
     * Reads the texels of a texture back. A texture that must be rendered to be read, such as a compressed one, is
     * rendered in its scene, so a texture without one, as a texture created with an engine has, is read through a
     * texture of the given scene that shares its internal texture. Any other texture is read directly, as it is,
     * unless it is to be rendered whatever its format.
     * @param babylonTexture The texture
     * @param applyGammaCorrection Whether to read the texels as previewed rather than with their channels as stored
     * @param scene The scene to render a texture without one in
     * @param forceRTT Whether to render the texture to read it, as for float texels the engine cannot read back directly
     * @returns The texels, as RGBA bytes
     */
    private async _readTextureAsync(babylonTexture: BaseTexture, applyGammaCorrection: boolean, scene?: Scene, forceRTT = false): Promise<Uint8Array> {
        const internalTexture = babylonTexture.getInternalTexture();
        if (babylonTexture.getScene() || !scene || !internalTexture) {
            return await GetTextureDataAsync(babylonTexture, undefined, undefined, 0, 0, forceRTT, 0, applyGammaCorrection);
        }
        // Its format is known once it is loaded. Disposing it while it loads ends the wait, but it can also be disposed,
        // or given another internal texture, after it loads and before the read resumes.
        if (!babylonTexture.isReady()) {
            await WhenTextureReadyAsync(babylonTexture);
            if (babylonTexture.getInternalTexture() !== internalTexture) {
                throw new Error(`Texture ${babylonTexture.name} was disposed or given another internal texture while waiting for it to load.`);
            }
        }
        // Decided, and the internal texture held, before anything yields, so that the read does not wait on, or read
        // through, a texture disposed meanwhile.
        if (!forceRTT && !this._mustRenderToRead(babylonTexture)) {
            return await GetTextureDataAsync(babylonTexture, undefined, undefined, 0, 0, false, 0, applyGammaCorrection);
        }
        // The texture reading it holds a reference of its own, so that disposing it, here or with the scene while it
        // reads, leaves the internal texture to the texture.
        internalTexture.incrementReferences();
        const readable = new BaseTexture(scene, internalTexture);
        readable.name = babylonTexture.name;
        try {
            return await GetTextureDataAsync(readable, undefined, undefined, 0, 0, forceRTT, 0, applyGammaCorrection);
        } finally {
            readable.dispose();
        }
    }

    /**
     * Gets whether a loaded texture is read back by rendering it, which needs a scene, rather than read directly:
     * whether it is compressed or 3D, as GetTextureDataAsync decides for a read of the whole texture.
     * @param babylonTexture The texture, loaded
     * @returns Whether the texture is read back by rendering it
     */
    private _mustRenderToRead(babylonTexture: BaseTexture): boolean {
        return babylonTexture.is3D || !!babylonTexture.getInternalTexture()?.is3D || _IsCompressedTextureFormat(babylonTexture.textureFormat);
    }

    /**
     * Gets the key of the image bytes an internal texture was loaded from, for the texture's requested MIME type. An
     * internal texture loaded from a URL that keeps the buffer it was loaded from has the key of that image source: the
     * buffer object, the URL and whether it was flipped, which the glTF loader gives every internal texture it makes of
     * one image. Any other internal texture has a key of its own.
     * @param internalTexture The internal texture
     * @param requestedMimeType The MIME type the texture asks for, or "none"
     * @returns The key, and whether it is the key of an image source
     */
    private _getImageKey(internalTexture: InternalTexture, requestedMimeType: string): { key: string; isSource: boolean } {
        const buffer = internalTexture._buffer;
        if (internalTexture.source !== InternalTextureSource.Url || !buffer || !internalTexture.url) {
            return { key: `${internalTexture.uniqueId}|${requestedMimeType}`, isSource: false };
        }
        let bufferId = this._imageSourceBufferIds.get(buffer);
        if (bufferId === undefined) {
            bufferId = this._imageSourceBufferIds.size;
            this._imageSourceBufferIds.set(buffer, bufferId);
        }
        return { key: `source:${bufferId}|${internalTexture.invertY}|${requestedMimeType}|${internalTexture.url}`, isSource: true };
    }

    /**
     * Gets the image written, or being written, from the bytes an internal texture was loaded from, or from the same
     * image source (see _getImageKey).
     * @param internalTexture The internal texture
     * @param requestedMimeType The MIME type the texture asks for, or "none"
     * @returns The index of the image, or null when the bytes cannot be written as they are, or undefined when none is, or
     * when its lookup failed to get the bytes for the first time (see _retryableEncodedImages)
     */
    private _getEncodedImage(internalTexture: InternalTexture, requestedMimeType: string): Promise<Nullable<number>> | undefined {
        const image = this._internalTextureToImage[internalTexture.uniqueId]?.[requestedMimeType];
        if (image !== undefined && !this._retryableEncodedImages.has(image)) {
            return image;
        }
        const { key, isSource } = this._getImageKey(internalTexture, requestedMimeType);
        const sourceImage = isSource ? this._imageSourceToImage.get(key) : undefined;
        return sourceImage && !this._retryableEncodedImages.has(sourceImage) ? sourceImage : undefined;
    }

    private async _exportImageAsync(name: string, imageData: Blob): Promise<number> {
        const images = this._exporter._images;

        let image: IImage;
        if (this._exporter._shouldUseGlb) {
            image = {
                name: name,
                mimeType: imageData.type as ImageMimeType,
                bufferView: undefined, // Will be updated later by BufferManager
            };
            const data = await imageData.arrayBuffer();
            const bufferView = this._exporter._bufferManager.createBufferView(new Uint8Array(data));
            this._exporter._bufferManager.setBufferView(image, bufferView);
        } else {
            // Build a unique URI
            const baseName = name.replace(/\.\/|\/|\.\\|\\/g, "_");
            const extension = GetFileExtensionFromMimeType(imageData.type as ImageMimeType);
            let fileName = baseName + extension;
            if (images.some((image) => image.uri === fileName)) {
                fileName = `${baseName}_${Tools.RandomId()}${extension}`;
            }

            image = {
                name: name,
                uri: fileName,
            };
            this._exporter._imageData[fileName] = imageData; // Save image data to be written to file later
        }

        images.push(image);

        return images.length - 1;
    }

    private _exportTextureInfo(imageIndex: number, samplerIndex: number, coordinatesIndex?: number, internalTexture?: InternalTexture): ITextureInfo {
        const textures = this._exporter._textures;
        // An extension can hold the image of a texture instead of its source (see GetTextureImageSource).
        let textureIndex = textures.findIndex(
            (t, index) => t.sampler == samplerIndex && GetTextureImageSource(t) === imageIndex && this._textureInternalTextures.get(index) === internalTexture
        );
        if (textureIndex === -1) {
            textureIndex = textures.length;
            textures.push({
                source: imageIndex,
                sampler: samplerIndex,
            });
            if (internalTexture) {
                this._textureInternalTextures.set(textureIndex, internalTexture);
            }
        }

        const textureInfo: ITextureInfo = { index: textureIndex };
        if (coordinatesIndex) {
            textureInfo.texCoord = coordinatesIndex;
        }
        return textureInfo;
    }

    private _exportTextureSampler(texture: Nullable<BaseTexture>): number {
        return this._exportSampler(this._getTextureSampler(texture));
    }

    private _exportSampler(sampler: ISampler): number {
        // if a pre-existing sampler with identical parameters exists, then reuse the previous sampler
        const samplers = this._exporter._samplers;
        const samplerIndex = samplers.findIndex(
            (s) => s.minFilter === sampler.minFilter && s.magFilter === sampler.magFilter && s.wrapS === sampler.wrapS && s.wrapT === sampler.wrapT
        );
        if (samplerIndex !== -1) {
            return samplerIndex;
        }

        samplers.push(sampler);
        return samplers.length - 1;
    }
}
