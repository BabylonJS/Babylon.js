import { type IMaterial, type IKHRMaterialsSpecular, type IEXTMaterialsSpecularEdgeColor } from "babylonjs-gltf2interface";
import { type IGLTFExporterExtensionV2 } from "../glTFExporterExtension";
import { GLTFExporter } from "../glTFExporter";
import { type Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial.pure";
import { type ProceduralTexture } from "core/Materials/Textures/Procedurals/proceduralTexture";
import { MergeTexturesAsync, CreateRGBAConfiguration, CreateTextureInput } from "core/Materials/Textures/textureMerger";
import { CreateTextureOperand, ExtractChannelAsync, TextureChannel, TextureColorSpace } from "core/Materials/Textures/textureProcessor";
import { WhenTextureReadyAsync } from "core/Misc/textureTools";
import { Logger } from "core/Misc/logger";
import { Constants } from "core/Engines/constants";
import { type Nullable } from "core/types";
import { GetSampledTextureKey } from "../glTFUtilities";

const NAME = "KHR_materials_specular";

/**
 * Gets the texture an OpenPBR material reads its specular weight from, as the renderer does: the alpha channel of
 * the specular color texture when the weight is packed there, or else the specular weight texture.
 * @param material The OpenPBR material
 * @returns The texture and whether the weight is in its alpha channel (rather than red), or null without a weight texture
 */
function GetOpenPBRSpecularWeightSource(material: OpenPBRMaterial): Nullable<{ texture: BaseTexture; inAlpha: boolean }> {
    if (material.specularColorTexture && material._useSpecularWeightFromSpecularColorTexture) {
        return { texture: material.specularColorTexture, inAlpha: true };
    }
    if (material.specularWeightTexture) {
        return { texture: material.specularWeightTexture, inAlpha: material._useSpecularWeightFromAlpha };
    }
    return null;
}

/**
 * Gets the key of a texture baked from a source texture: a specular weight repacked from red, or a specular color
 * encoded as sRGB. The baked texture copies the sampling and filtering of its source, so it can only be shared by
 * sources that are sampled and filtered identically.
 * @param texture The source texture
 * @returns The key of the baked texture
 */
function GetBakedTextureKey(texture: BaseTexture): string {
    return `${GetSampledTextureKey(texture, `${texture.uniqueId}`)}:${texture.samplingMode}`;
}

/** The sampling modes with a mipmap filter, and the mode a texture without mipmaps is sampled with instead. */
const SamplingModesWithoutMipmaps: { [samplingMode: number]: number } = {
    [Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST]: Constants.TEXTURE_NEAREST_NEAREST,
    [Constants.TEXTURE_NEAREST_NEAREST_MIPLINEAR]: Constants.TEXTURE_NEAREST_NEAREST,
    [Constants.TEXTURE_NEAREST_LINEAR_MIPNEAREST]: Constants.TEXTURE_NEAREST_LINEAR,
    [Constants.TEXTURE_NEAREST_LINEAR_MIPLINEAR]: Constants.TEXTURE_NEAREST_LINEAR,
    [Constants.TEXTURE_LINEAR_NEAREST_MIPNEAREST]: Constants.TEXTURE_LINEAR_NEAREST,
    [Constants.TEXTURE_LINEAR_NEAREST_MIPLINEAR]: Constants.TEXTURE_LINEAR_NEAREST,
    [Constants.TEXTURE_LINEAR_LINEAR_MIPNEAREST]: Constants.TEXTURE_LINEAR_LINEAR,
    [Constants.TEXTURE_LINEAR_LINEAR_MIPLINEAR]: Constants.TEXTURE_LINEAR_LINEAR,
};

/**
 * Gets the sampling mode a texture is sampled with, which a texture baked from it is exported with: the engine
 * ignores the mipmap filter of the sampling mode of a texture without mipmaps.
 * @param texture The texture
 * @returns The sampling mode
 */
function GetEffectiveSamplingMode(texture: BaseTexture): number {
    const samplingMode = texture.samplingMode;
    return texture.getInternalTexture()?.useMipMaps ? samplingMode : (SamplingModesWithoutMipmaps[samplingMode] ?? samplingMode);
}

/**
 * Gets whether a texture has a source to load or has loaded, rather than being a placeholder that nothing loads,
 * such as a texture created without a URL, whose readiness cannot be waited for.
 * @param texture The texture
 * @returns Whether the texture has a source
 */
function HasTextureSource(texture: BaseTexture): boolean {
    return !!texture.getInternalTexture() || !!(texture as { url?: Nullable<string> }).url;
}

/**
 * Gets whether two textures sample the same image the same way, so one glTF texture reference can stand for both:
 * the glTF loader creates a texture for each slot that references a glTF texture, and with hardware sRGB the color
 * one has an internal texture of its own.
 * @param a The first texture
 * @param b The second texture
 * @returns Whether the textures are interchangeable on export
 */
function IsSameSampledImage(a: BaseTexture, b: BaseTexture): boolean {
    const imageA = a.getInternalTexture();
    const imageB = b.getInternalTexture();
    if (!imageA || !imageB) {
        return false;
    }
    const sameImage =
        imageA === imageB ||
        (imageA.source === InternalTextureSource.Url &&
            imageB.source === InternalTextureSource.Url &&
            !!imageA.url &&
            imageA.url === imageB.url &&
            imageA._buffer === imageB._buffer &&
            imageA.invertY === imageB.invertY);
    return (
        sameImage &&
        a.coordinatesIndex === b.coordinatesIndex &&
        a.wrapU === b.wrapU &&
        a.wrapV === b.wrapV &&
        a.getTextureMatrix().equals(b.getTextureMatrix()) &&
        GetEffectiveSamplingMode(a) === GetEffectiveSamplingMode(b)
    );
}

/**
 * [Specification](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_materials_specular/README.md)
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export class KHR_materials_specular implements IGLTFExporterExtensionV2 {
    /** Name of this extension */
    public readonly name = NAME;

    /** Defines whether this extension is enabled */
    public enabled = true;

    /** Defines whether this extension is required */
    public required = false;

    private _exporter: GLTFExporter;

    private _wasUsed = false;

    /** OpenPBR specular weight textures read from red, repacked with the weight in alpha as glTF stores it */
    private _repackedSpecularWeightTextures = new Map<string, ProceduralTexture>();

    /** OpenPBR specular color textures that store linear RGB, encoded as sRGB as glTF stores it */
    private _encodedSpecularColorTextures = new Map<string, ProceduralTexture>();

    /** The textures exported as the glTF specular color and specular textures of each OpenPBR material */
    private _openPBRSpecularTextures = new Map<Material, { colorTexture: Nullable<BaseTexture>; specularTexture: Nullable<BaseTexture> }>();

    /** Whether the extension was disposed, which happens before bakes still in flight finish when an export fails */
    private _isDisposed = false;

    constructor(exporter: GLTFExporter) {
        this._exporter = exporter;
    }

    /** Dispose */
    public dispose() {
        this._isDisposed = true;
        for (const texture of this._repackedSpecularWeightTextures.values()) {
            texture.dispose();
        }
        this._repackedSpecularWeightTextures.clear();
        for (const texture of this._encodedSpecularColorTextures.values()) {
            texture.dispose();
        }
        this._encodedSpecularColorTextures.clear();
        this._openPBRSpecularTextures.clear();
    }

    /** @internal */
    public get wasUsed() {
        return this._wasUsed;
    }

    /**
     * After exporting a material, deal with the additional textures
     * @param context GLTF context of the material
     * @param node exported GLTF node
     * @param babylonMaterial corresponding babylon material
     * @returns array of additional textures to export
     */
    public async postExportMaterialAdditionalTexturesAsync?(context: string, node: IMaterial, babylonMaterial: Material): Promise<BaseTexture[]> {
        const additionalTextures: BaseTexture[] = [];

        if (babylonMaterial instanceof PBRMaterial) {
            if (this._isExtensionEnabled(babylonMaterial)) {
                if (babylonMaterial.metallicReflectanceTexture) {
                    additionalTextures.push(babylonMaterial.metallicReflectanceTexture);
                }
                if (babylonMaterial.reflectanceTexture) {
                    additionalTextures.push(babylonMaterial.reflectanceTexture);
                }
                return additionalTextures;
            }
        } else if (babylonMaterial instanceof OpenPBRMaterial) {
            const colorTexture = await this._exportedOpenPBRSpecularColorTextureAsync(babylonMaterial);
            const specularTexture = await this._exportedOpenPBRSpecularTextureAsync(babylonMaterial, colorTexture);
            // Keep the selection for postExportMaterialAsync, as the source sampling can change while textures export.
            this._openPBRSpecularTextures.set(babylonMaterial, { colorTexture, specularTexture });
            if (colorTexture) {
                additionalTextures.push(colorTexture);
            }
            // A weight packed in the specular color texture is exported with it: the textures are exported
            // concurrently, so a second request for the same texture could create a duplicate glTF texture.
            if (specularTexture && specularTexture !== colorTexture) {
                additionalTextures.push(specularTexture);
            }
        }

        return additionalTextures;
    }

    /**
     * Gets the texture to export as the glTF specular color texture of an OpenPBR material. glTF reads it as sRGB, but
     * the exporter writes texels as stored, so a texture that stores linear RGB is encoded into a copy that keeps its
     * alpha (which can hold the specular weight) unchanged, and the UV set, wrapping, transform and filtering of the
     * source. A texture in gamma space or in a hardware sRGB buffer already stores sRGB bytes and is exported as is.
     * @param material The OpenPBR material
     * @returns The texture, or null when the material has no specular color texture
     */
    private async _exportedOpenPBRSpecularColorTextureAsync(material: OpenPBRMaterial): Promise<Nullable<BaseTexture>> {
        const texture = material.specularColorTexture;
        if (!texture || !this._hasSource(texture, material, "color")) {
            return null;
        }
        // The encoded texture takes its size and texels from the source, so wait for it to load.
        await WhenTextureReadyAsync(texture);
        if (texture.gammaSpace || texture.getInternalTexture()?._useSRGBBuffer) {
            return texture;
        }
        const encoded = this._encodedSpecularColorTextures.get(GetBakedTextureKey(texture));
        if (encoded) {
            return encoded;
        }
        if (this._isDisposed) {
            return null;
        }
        const source = CreateTextureOperand(texture);
        const outputOptions = { samplingMode: GetEffectiveSamplingMode(texture) };
        const output = await ExtractChannelAsync("SpecularColorTexture", source, TextureChannel.RGBA, material.getScene(), TextureColorSpace.SRGB, undefined, outputOptions);
        // The copy takes the UV set, wrapping and transform the source has once it is rendered; give it the filtering
        // the source has then too, and cache it under that sampling.
        (output.texture as ProceduralTexture).updateSamplingMode(GetEffectiveSamplingMode(texture));
        return this._keepBakedTexture(this._encodedSpecularColorTextures, GetBakedTextureKey(texture), output.texture as ProceduralTexture);
    }

    /**
     * Gets the texture to export as the glTF specular texture of an OpenPBR material, whose alpha channel holds the
     * specular weight: the texture the material reads the weight from when that is alpha (the exported specular color
     * texture when the weight is packed there), or else a copy repacked with the weight in alpha.
     * @param material The OpenPBR material
     * @param colorTexture The texture exported as the glTF specular color texture of the material
     * @returns The texture, or null when the material has no specular weight texture
     */
    private async _exportedOpenPBRSpecularTextureAsync(material: OpenPBRMaterial, colorTexture: Nullable<BaseTexture>): Promise<Nullable<BaseTexture>> {
        const weightSource = GetOpenPBRSpecularWeightSource(material);
        if (!weightSource) {
            return null;
        }
        if (weightSource.inAlpha && weightSource.texture === material.specularColorTexture) {
            return colorTexture;
        }
        if (!this._hasSource(weightSource.texture, material, "weight")) {
            return null;
        }
        if (weightSource.inAlpha) {
            // A weight map loaded from the same glTF texture as the color texture shares its image and reference.
            return colorTexture && IsSameSampledImage(weightSource.texture, material.specularColorTexture!) ? colorTexture : weightSource.texture;
        }
        // The repacked texture takes its size and texels from the source, so wait for it to load.
        await WhenTextureReadyAsync(weightSource.texture);
        // glTF reads the specular weight from alpha, so copy a weight read from red into every channel.
        const key = GetBakedTextureKey(weightSource.texture);
        const repacked = this._repackedSpecularWeightTextures.get(key);
        if (repacked) {
            return repacked;
        }
        if (this._isDisposed) {
            return null;
        }
        const weight = CreateTextureInput(weightSource.texture, 0);
        const merged = await MergeTexturesAsync("SpecularWeightTexture", CreateRGBAConfiguration(weight, weight, weight, weight), material.getScene());
        // The merge renders with nearest filtering; export the filtering of the source instead.
        merged.updateSamplingMode(GetEffectiveSamplingMode(weightSource.texture));
        return this._keepBakedTexture(this._repackedSpecularWeightTextures, key, merged);
    }

    /**
     * Gets whether a specular texture of an OpenPBR material has a source to export, and warns that it is not
     * exported when it does not.
     * @param texture The texture
     * @param material The OpenPBR material
     * @param slot The specular texture of the material the texture is
     * @returns Whether the texture has a source
     */
    private _hasSource(texture: BaseTexture, material: OpenPBRMaterial, slot: "color" | "weight"): boolean {
        if (HasTextureSource(texture)) {
            return true;
        }
        Logger.Warn(`${NAME}: the specular ${slot} texture ${texture.name} of ${material.name} has nothing to load, so it is not exported.`);
        return false;
    }

    /**
     * Keeps a texture baked for the export, to be disposed with the extension, or disposes it right away when the
     * extension was disposed while it baked, as when the export failed.
     * @param cache The baked textures to keep it in
     * @param key The key to keep it under
     * @param texture The baked texture
     * @returns The texture, or null when it was disposed
     */
    private _keepBakedTexture(cache: Map<string, ProceduralTexture>, key: string, texture: ProceduralTexture): Nullable<ProceduralTexture> {
        if (this._isDisposed) {
            texture.dispose();
            return null;
        }
        cache.set(key, texture);
        return texture;
    }

    private _isExtensionEnabled(mat: PBRMaterial): boolean {
        // This extension must not be used on a material that also uses KHR_materials_unlit
        if (mat.unlit) {
            return false;
        }
        return (
            (mat.metallicF0Factor != undefined && mat.metallicF0Factor != 1.0) ||
            (mat.metallicReflectanceColor != undefined && !mat.metallicReflectanceColor.equalsFloats(1.0, 1.0, 1.0)) ||
            this._hasTexturesExtension(mat)
        );
    }

    private _hasTexturesExtension(mat: PBRMaterial): boolean {
        return mat.metallicReflectanceTexture != null || mat.reflectanceTexture != null;
    }

    /**
     * After exporting a material
     * @param context GLTF context of the material
     * @param node exported GLTF node
     * @param babylonMaterial corresponding babylon material
     * @returns promise, resolves with the material
     */
    // eslint-disable-next-line no-restricted-syntax
    public postExportMaterialAsync?(context: string, node: IMaterial, babylonMaterial: Material): Promise<IMaterial> {
        return new Promise((resolve) => {
            if (babylonMaterial instanceof PBRMaterial && this._isExtensionEnabled(babylonMaterial)) {
                this._wasUsed = true;

                node.extensions = node.extensions || {};

                const metallicReflectanceTexture = this._exporter._materialExporter.getTextureInfo(babylonMaterial.metallicReflectanceTexture) ?? undefined;
                const reflectanceTexture = this._exporter._materialExporter.getTextureInfo(babylonMaterial.reflectanceTexture) ?? undefined;
                const metallicF0Factor = babylonMaterial.metallicF0Factor == 1.0 ? undefined : babylonMaterial.metallicF0Factor;
                const metallicReflectanceColor = babylonMaterial.metallicReflectanceColor.equalsFloats(1.0, 1.0, 1.0)
                    ? undefined
                    : babylonMaterial.metallicReflectanceColor.asArray();

                const specularInfo: IKHRMaterialsSpecular = {
                    specularFactor: metallicF0Factor,
                    specularTexture: metallicReflectanceTexture,
                    specularColorFactor: metallicReflectanceColor,
                    specularColorTexture: reflectanceTexture,
                };

                if (this._hasTexturesExtension(babylonMaterial)) {
                    this._exporter._materialNeedsUVsSet.add(babylonMaterial);
                }

                node.extensions[NAME] = specularInfo;
            } else if (babylonMaterial instanceof OpenPBRMaterial) {
                node.extensions = node.extensions || {};

                const exportedTextures = this._openPBRSpecularTextures.get(babylonMaterial);
                const specularWeightTexture = this._exporter._materialExporter.getTextureInfo(exportedTextures?.specularTexture ?? null) ?? undefined;
                const specularColorTexture = this._exporter._materialExporter.getTextureInfo(exportedTextures?.colorTexture ?? null) ?? undefined;
                const specularWeight = babylonMaterial.specularWeight == 1.0 ? undefined : babylonMaterial.specularWeight;
                const specularColor = babylonMaterial.specularColor.equalsFloats(1.0, 1.0, 1.0) ? undefined : babylonMaterial.specularColor.asArray();

                if (!specularColorTexture && !specularWeightTexture && specularWeight === undefined && specularColor === undefined) {
                    return resolve(node);
                }
                this._wasUsed = true;

                const specularEdgeColorInfo: IEXTMaterialsSpecularEdgeColor = {
                    specularEdgeColorEnabled: true,
                };

                const specularInfo: IKHRMaterialsSpecular = {
                    specularFactor: specularWeight,
                    specularTexture: specularWeightTexture,
                    specularColorFactor: specularColor,
                    specularColorTexture: specularColorTexture,
                    extensions: {},
                };

                specularInfo.extensions!["EXT_materials_specular_edge_color"] = specularEdgeColorInfo;
                this._exporter._glTF.extensionsUsed ||= [];
                if (this._exporter._glTF.extensionsUsed.indexOf("EXT_materials_specular_edge_color") === -1) {
                    this._exporter._glTF.extensionsUsed.push("EXT_materials_specular_edge_color");
                }

                if (specularWeightTexture || specularColorTexture) {
                    this._exporter._materialNeedsUVsSet.add(babylonMaterial);
                }

                node.extensions[NAME] = specularInfo;
            }
            resolve(node);
        });
    }
}

let _Registered = false;
/**
 * Registers the KHR_materials_specular glTF serializer extension with the {@link GLTFExporter}.
 * Safe to call multiple times; only the first call has an effect.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export function RegisterKHR_materials_specular(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    GLTFExporter.RegisterExtension(NAME, (exporter) => new KHR_materials_specular(exporter));
}
