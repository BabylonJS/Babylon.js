import { type IMaterial, type IKHRMaterialsSpecular, type IEXTMaterialsSpecularEdgeColor } from "babylonjs-gltf2interface";
import { type IGLTFExporterExtensionV2 } from "../glTFExporterExtension";
import { GLTFExporter } from "../glTFExporter";
import { type Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial.pure";
import { type ProceduralTexture } from "core/Materials/Textures/Procedurals/proceduralTexture";
import { MergeTexturesAsync, CreateRGBAConfiguration, CreateTextureInput } from "core/Materials/Textures/textureMerger";
import { CreateTextureOperand, ExtractChannelAsync, TextureChannel, TextureColorSpace } from "core/Materials/Textures/textureProcessor";
import { WhenTextureReadyAsync } from "core/Misc/textureTools";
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

    constructor(exporter: GLTFExporter) {
        this._exporter = exporter;
    }

    /** Dispose */
    public dispose() {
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
        if (!texture) {
            return null;
        }
        // The encoded texture takes its size and texels from the source, so wait for it to load.
        await WhenTextureReadyAsync(texture);
        if (texture.gammaSpace || texture.getInternalTexture()?._useSRGBBuffer) {
            return texture;
        }
        let encoded = this._encodedSpecularColorTextures.get(GetBakedTextureKey(texture));
        if (!encoded) {
            const source = CreateTextureOperand(texture);
            const outputOptions = { samplingMode: texture.samplingMode };
            const output = await ExtractChannelAsync("SpecularColorTexture", source, TextureChannel.RGBA, material.getScene(), TextureColorSpace.SRGB, undefined, outputOptions);
            encoded = output.texture as ProceduralTexture;
            // The copy takes the UV set, wrapping and transform the source has once it is rendered; give it the filtering
            // the source has then too, and cache it under that sampling.
            encoded.updateSamplingMode(texture.samplingMode);
            this._encodedSpecularColorTextures.set(GetBakedTextureKey(texture), encoded);
        }
        return encoded;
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
        if (weightSource.inAlpha) {
            return weightSource.texture === material.specularColorTexture ? colorTexture : weightSource.texture;
        }
        // The repacked texture takes its size and texels from the source, so wait for it to load.
        await WhenTextureReadyAsync(weightSource.texture);
        // glTF reads the specular weight from alpha, so copy a weight read from red into every channel.
        const key = GetBakedTextureKey(weightSource.texture);
        let repacked = this._repackedSpecularWeightTextures.get(key);
        if (!repacked) {
            const weight = CreateTextureInput(weightSource.texture, 0);
            repacked = await MergeTexturesAsync("SpecularWeightTexture", CreateRGBAConfiguration(weight, weight, weight, weight), material.getScene());
            // The merge renders with nearest filtering; export the filtering of the source instead.
            repacked.updateSamplingMode(weightSource.texture.samplingMode);
            this._repackedSpecularWeightTextures.set(key, repacked);
        }
        return repacked;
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
