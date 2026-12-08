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
import { Color3 } from "core/Maths/math.color";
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
import { GetCachedImageAsync, GetFileExtensionFromMimeType } from "../../exportImageUtils";
import { CopyTextureSampling, GetSampledTextureKey, GetTextureImageSource } from "./glTFUtilities";
import { type ProceduralTexture } from "core/Materials/Textures/Procedurals/proceduralTexture";

const Epsilon = 1e-6;
const DielectricSpecular = new Color3(0.04, 0.04, 0.04) as DeepImmutable<Color3>;
const MaxSpecularPower = 1024;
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

    // The texture info an occlusion texture is bound with when a metallic-roughness texture merged with it holds it,
    // by the occlusion texture, apart from _textureMap, which keeps the export of the texture as it is.
    private _packedOcclusionTextureMap = new Map<BaseTexture, ITextureInfo>();

    // Mapping of internal textures to images to avoid exporting duplicate images. Under the requested MIME type is the
    // image written from the bytes the texture was loaded from, or null when it has none to write as they are, which
    // every export of the texture shares; under "readback:" keys are the images written from texels read back instead.
    private _internalTextureToImage: { [uniqueId: number]: { [key: string]: Promise<Nullable<number>> } } = {};

    // The image bytes looked up for an image not written yet, by image key (see _getImageKey), which the image writer
    // takes, so that the bytes of a texture loaded from a URL without keeping them are loaded only once, and so that
    // the internal textures loaded from one image source write the bytes a check looked up for any of them. The writer
    // drops a lookup once it has it, so that the bytes are not kept for the rest of the export.
    private _cachedImageLookups = new Map<string, Promise<Nullable<{ data: ArrayBuffer; mimeType: ImageMimeType }>>>();

    // The image a check approved for each texture (see _canWriteImageWithoutReadbackAsync): its internal texture and
    // requested MIME type, which later checks and the image writer use, so that the writer writes the image the check
    // approved even when the texture is given another image meanwhile, as with updateURL or replaceImage.
    private _checkedImageSources = new Map<BaseTexture, { internalTexture: InternalTexture; requestedMimeType: string }>();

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

    // The texture infos of the metallic-roughness textures merged with an occlusion texture, which holds occlusion in red.
    private _occlusionMetallicRoughnessTextureInfos = new Set<ITextureInfo>();

    constructor(private readonly _exporter: GLTFExporter) {}

    public getTextureInfo(babylonTexture: Nullable<BaseTexture>): Nullable<ITextureInfo> {
        return babylonTexture ? (this._textureMap.get(babylonTexture.uniqueId ?? babylonTexture) ?? this._packedOcclusionTextureMap.get(babylonTexture) ?? null) : null;
    }

    /**
     * Gets the texture info a KHR_interactivity graph resolves a texture to: the texture exported for the graph (see
     * _exportTextureForGraphAsync), or else the texture exported for a material, unless the texture was left out of
     * the graph.
     * @param babylonTexture The texture
     * @returns The texture info, or null when the texture was not exported, or left out of the graph
     * @internal
     */
    public _getTextureInfoForGraph(babylonTexture: BaseTexture): Nullable<ITextureInfo> {
        // A texture left out of the graph does not resolve to its export for a material either.
        return this._graphTextureMap.has(babylonTexture) ? this._graphTextureMap.get(babylonTexture)! : this.getTextureInfo(babylonTexture);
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
        const internalTexture = this._getImageSource(babylonTexture)?.internalTexture;
        let imageIndex: number;
        try {
            imageIndex = await this._exportTextureImageAsync(babylonTexture, true, scene);
        } catch (e) {
            this._leaveTextureOutOfGraph(babylonTexture);
            return e ?? new Error(`Failed to export the image of texture ${babylonTexture.name}.`);
        }
        if (!this._graphTextureMap.get(babylonTexture)) {
            await this._exportTextureInfoAsync(babylonTexture, (textureInfo) => this._graphTextureMap.set(babylonTexture, textureInfo), {
                sampler,
                image: { index: imageIndex, internalTexture },
            });
        }
        return undefined;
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
                        // The merge bakes input transforms, so the cache key must include each input's sampling state
                        const mergedId = `baseColorOpacity|${GetSampledTextureKey(albedoTexture, "none")}|${GetSampledTextureKey(babylonPBRMaterial.geometryOpacityTexture, "none")}`;
                        const glTFTexture = this._textureMap.get(mergedId);
                        if (glTFTexture) {
                            glTFPbrMetallicRoughness.baseColorTexture = glTFTexture;
                        } else {
                            promises.push(
                                MergeTexturesAsync(
                                    "baseColorOpacityTexture",
                                    {
                                        ...CreateRGBAConfiguration(
                                            albedoTexture ? CreateTextureInput(albedoTexture, 0) : CreateConstantInput(1.0),
                                            albedoTexture ? CreateTextureInput(albedoTexture, 1) : CreateConstantInput(1.0),
                                            albedoTexture ? CreateTextureInput(albedoTexture, 2) : CreateConstantInput(1.0),
                                            CreateTextureInput(babylonPBRMaterial.geometryOpacityTexture, 0)
                                        ),
                                        sharedSampling: true,
                                    },
                                    babylonPBRMaterial.getScene()
                                ).then(async (mergedTexture) => {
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

        if (!metallicRoughness.baseColor.equalsWithEpsilon(White, Epsilon) || !Scalar.WithinEpsilon(babylonPBRMaterial.alpha, 1, Epsilon)) {
            glTFPbrMetallicRoughness.baseColorFactor = [metallicRoughness.baseColor.r, metallicRoughness.baseColor.g, metallicRoughness.baseColor.b, babylonPBRMaterial.alpha];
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
        const alpha = babylonOpenPBRMaterial.geometryOpacity;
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

    public async exportTextureAsync(babylonTexture: BaseTexture, overrideId: Nullable<number | string> = null): Promise<Nullable<ITextureInfo>> {
        const textureInfo = this._textureMap.get(overrideId ?? babylonTexture.uniqueId ?? babylonTexture);
        if (textureInfo) {
            return textureInfo;
        }

        return await this._exportTextureInfoAsync(babylonTexture, (textureInfo) => this._textureMap.set(overrideId ?? babylonTexture.uniqueId ?? babylonTexture, textureInfo));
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
        options?: { sampler?: ISampler; image?: { index: number; internalTexture: InternalTexture | undefined } }
    ): Promise<ITextureInfo> {
        const samplerIndex = this._exportSampler(options?.sampler ?? this._getTextureSampler(babylonTexture));
        let image = options?.image;
        if (!image) {
            // The image writer exports the image of this internal texture, which it gets the same way.
            const internalTexture = this._getImageSource(babylonTexture)?.internalTexture;
            image = { index: await this._exportTextureImageAsync(babylonTexture), internalTexture };
        }

        const textureInfo = this._exportTextureInfo(image.index, samplerIndex, babylonTexture.coordinatesIndex, image.internalTexture);
        keep(textureInfo);
        this._exporter._extensionsPostExportTextures("exporter", textureInfo, babylonTexture);
        return textureInfo;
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
        const { internalTexture, requestedMimeType } = source;
        const image = this._getEncodedImage(internalTexture, requestedMimeType);
        const key = this._getImageKey(internalTexture, requestedMimeType).key;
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
            this._checkedImageSources.set(babylonTexture, source);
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
     * The lookup is kept until the image writer takes it (see _cachedImageLookups).
     * @param babylonTexture The texture
     * @param internalTexture The internal texture of the texture whose image bytes to look up
     * @param requestedMimeType The MIME type the texture asks for, or "none"
     * @param take Whether the image writer takes the lookup, which drops it
     * @returns The bytes and their MIME type, or null when the exporter reads the texture back
     */
    private async _lookUpCachedImageAsync(
        babylonTexture: BaseTexture,
        internalTexture: InternalTexture,
        requestedMimeType: string,
        take = false
    ): Promise<Nullable<{ data: ArrayBuffer; mimeType: ImageMimeType }>> {
        const { key } = this._getImageKey(internalTexture, requestedMimeType);
        let lookup = this._cachedImageLookups.get(key);
        if (!lookup) {
            lookup = (async () => {
                const cache = await GetCachedImageAsync(babylonTexture, internalTexture);
                if (cache && IsSupportedMimeType(cache.mimeType) && (requestedMimeType === "none" || cache.mimeType === requestedMimeType)) {
                    return { data: cache.data, mimeType: cache.mimeType };
                }
                return null;
            })();
            this._cachedImageLookups.set(key, lookup);
        }
        try {
            return await lookup;
        } finally {
            if (take) {
                this._cachedImageLookups.delete(key);
            }
        }
    }

    private async _exportTextureImageAsync(babylonTexture: BaseTexture, preserveChannels = false, readbackScene?: Scene): Promise<number> {
        // TODO: Add an official way for users to export using a different mime type
        // than the one they loaded with (which is denoted by Texture.mimeType)
        const { internalTexture, requestedMimeType } = this._getImageSource(babylonTexture)!;
        const images = (this._internalTextureToImage[internalTexture.uniqueId] ||= {});

        // Try to get the image from memory first, if applicable. The bytes are written as they are, so every export of
        // the texture, and of any internal texture loaded from the same image source, shares that image.
        let encoded = this._getEncodedImage(internalTexture, requestedMimeType);
        if (encoded === undefined) {
            encoded = (async () => {
                const cache = await this._lookUpCachedImageAsync(babylonTexture, internalTexture, requestedMimeType, true);
                return cache ? await this._exportImageAsync(babylonTexture.name, new Blob([cache.data], { type: cache.mimeType })) : null;
            })();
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
            return encodedIndex;
        }

        // Otherwise read the texture back. Texels read with their channels kept can differ from texels read as
        // previewed, and are written as PNG, so keep their images apart.
        const readbackKey = preserveChannels ? "readback:channels" : `readback:${requestedMimeType}`;
        let readback = images[readbackKey];
        if (readback === undefined) {
            readback = (async () => {
                // Preserve texture mime type if defined, unless the channels are kept, which needs a lossless image
                let mimeType = ImageMimeType.PNG;
                if (requestedMimeType !== "none" && !preserveChannels) {
                    if (IsSupportedMimeType(requestedMimeType)) {
                        mimeType = requestedMimeType;
                    } else {
                        mimeType = ImageMimeType.PNG;
                        Tools.Warn(`Unsupported media type: ${requestedMimeType}. Exporting texture as PNG.`);
                    }
                }

                const size = babylonTexture.getSize();
                const pixels = await this._readTextureAsync(babylonTexture, !preserveChannels, readbackScene);
                const imageData = await EncodeImageAsync(pixels, size.width, size.height, mimeType);

                return await this._exportImageAsync(babylonTexture.name, imageData);
            })();
            images[readbackKey] = readback;
            ForgetOnFailure(images, readbackKey, readback);
        }
        return (await readback)!;
    }

    /**
     * Reads the texels of a texture back. A texture that must be rendered to be read, such as a compressed one, is
     * rendered in its scene, so a texture without one, as a texture created with an engine has, is read through a
     * texture of the given scene that shares its internal texture. Any other texture is read directly, as it is.
     * @param babylonTexture The texture
     * @param applyGammaCorrection Whether to read the texels as previewed rather than with their channels as stored
     * @param scene The scene to render a texture without one in
     * @returns The texels, as RGBA bytes
     */
    private async _readTextureAsync(babylonTexture: BaseTexture, applyGammaCorrection: boolean, scene?: Scene): Promise<Uint8Array> {
        const internalTexture = babylonTexture.getInternalTexture();
        if (babylonTexture.getScene() || !scene || !internalTexture) {
            return await GetTextureDataAsync(babylonTexture, undefined, undefined, 0, 0, false, 0, applyGammaCorrection);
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
        if (!this._mustRenderToRead(babylonTexture)) {
            return await GetTextureDataAsync(babylonTexture, undefined, undefined, 0, 0, false, 0, applyGammaCorrection);
        }
        // The texture reading it holds a reference of its own, so that disposing it, here or with the scene while it
        // reads, leaves the internal texture to the texture.
        internalTexture.incrementReferences();
        const readable = new BaseTexture(scene, internalTexture);
        readable.name = babylonTexture.name;
        try {
            return await GetTextureDataAsync(readable, undefined, undefined, 0, 0, false, 0, applyGammaCorrection);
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
     * @returns The index of the image, or null when the bytes cannot be written as they are, or undefined when none is
     */
    private _getEncodedImage(internalTexture: InternalTexture, requestedMimeType: string): Promise<Nullable<number>> | undefined {
        const image = this._internalTextureToImage[internalTexture.uniqueId]?.[requestedMimeType];
        if (image !== undefined) {
            return image;
        }
        const { key, isSource } = this._getImageKey(internalTexture, requestedMimeType);
        return isSource ? this._imageSourceToImage.get(key) : undefined;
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
