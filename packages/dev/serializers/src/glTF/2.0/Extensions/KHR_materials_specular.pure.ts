import { type IMaterial, type IKHRMaterialsSpecular, type IEXTMaterialsSpecularEdgeColor, type ITextureInfo } from "babylonjs-gltf2interface";
import { type IGLTFExporterExtensionV2 } from "../glTFExporterExtension";
import { GLTFExporter } from "../glTFExporter";
import { type Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial.pure";
import { Logger } from "core/Misc/logger";
import { type Nullable } from "core/types";

const NAME = "KHR_materials_specular";

// The exports of a PBR material's specular textures. A slot whose texture is not exported has none.
type ExportedSpecularTextures = {
    specularColorTexture: Nullable<ITextureInfo>;
    specularTexture: Nullable<ITextureInfo>;
};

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

    // The specular textures each PBR material was exported with, which the material refers to even if it changes meanwhile
    private _exportedTextures = new Map<Material, ExportedSpecularTextures>();

    constructor(exporter: GLTFExporter) {
        this._exporter = exporter;
    }

    /** Dispose */
    public dispose() {}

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
                const { metallicReflectanceTexture, reflectanceTexture } = babylonMaterial;
                const exported: ExportedSpecularTextures = { specularColorTexture: null, specularTexture: null };
                this._exportedTextures.set(babylonMaterial, exported);
                // The textures are exported here rather than returned, so that neither is drawn or written from texels the engine
                // cannot read back
                const materialExporter = this._exporter._materialExporter;
                if (reflectanceTexture) {
                    // glTF reads the specular color texture as sRGB, so a reflectance texture that stores linear RGB is encoded as sRGB
                    exported.specularColorTexture = await materialExporter._exportVerifiedTextureAsync(reflectanceTexture, true);
                }
                // glTF reads the specular texture from alpha, which the encoding keeps, so a metallic reflectance texture
                // that is also the reflectance texture is exported once, as the color texture
                if (metallicReflectanceTexture) {
                    exported.specularTexture =
                        metallicReflectanceTexture === reflectanceTexture
                            ? exported.specularColorTexture
                            : await materialExporter._exportVerifiedTextureAsync(metallicReflectanceTexture);
                }
                for (const [slot, texture, textureInfo] of [
                    ["specularColorTexture", reflectanceTexture, exported.specularColorTexture],
                    ["specularTexture", metallicReflectanceTexture, exported.specularTexture],
                ] as const) {
                    if (texture && !textureInfo) {
                        Logger.Warn(`Material "${babylonMaterial.name}" is exported without its ${NAME} ${slot}, since texture "${texture.name}" is not exported.`);
                    }
                }
                return additionalTextures;
            }
        }

        return additionalTextures;
    }

    private _isExtensionEnabled(mat: PBRMaterial): boolean {
        // This extension must not be used on a material that also uses KHR_materials_unlit
        if (mat.unlit) {
            return false;
        }
        return this._hasFactors(mat) || this._hasTexturesExtension(mat);
    }

    private _hasFactors(mat: PBRMaterial): boolean {
        return (
            (mat.metallicF0Factor != undefined && mat.metallicF0Factor != 1.0) ||
            (mat.metallicReflectanceColor != undefined && !mat.metallicReflectanceColor.equalsFloats(1.0, 1.0, 1.0))
        );
    }

    private _hasTexturesExtension(mat: PBRMaterial): boolean {
        return mat.metallicReflectanceTexture != null || mat.reflectanceTexture != null;
    }

    /**
     * Gets the specular textures a PBR material was exported with. A slot whose texture is not exported is empty.
     * @param mat the material
     * @returns the textures, or null if the material does not use this extension: it has no exported texture and default factors
     */
    private _getExportedTextures(mat: PBRMaterial): Nullable<Pick<IKHRMaterialsSpecular, "specularColorTexture" | "specularTexture">> {
        if (mat.unlit) {
            return null;
        }
        const materialExporter = this._exporter._materialExporter;
        // The exports recorded before, which the material refers to even if it changes meanwhile, if the textures were exported
        const exported = this._exportedTextures.get(mat);
        const specularColorTexture = (exported ? exported.specularColorTexture : materialExporter.getTextureInfo(mat.reflectanceTexture, true)) ?? undefined;
        const specularTexture =
            (exported
                ? exported.specularTexture
                : mat.metallicReflectanceTexture === mat.reflectanceTexture
                  ? specularColorTexture
                  : materialExporter.getTextureInfo(mat.metallicReflectanceTexture)) ?? undefined;
        return specularColorTexture || specularTexture || this._hasFactors(mat) ? { specularColorTexture, specularTexture } : null;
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
            const exportedTextures = babylonMaterial instanceof PBRMaterial ? this._getExportedTextures(babylonMaterial) : null;
            if (babylonMaterial instanceof PBRMaterial && exportedTextures) {
                this._wasUsed = true;

                node.extensions = node.extensions || {};

                const { specularColorTexture: reflectanceTexture, specularTexture: metallicReflectanceTexture } = exportedTextures;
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

                if (reflectanceTexture || metallicReflectanceTexture) {
                    this._exporter._materialNeedsUVsSet.add(babylonMaterial);
                }

                node.extensions[NAME] = specularInfo;
            } else if (babylonMaterial instanceof OpenPBRMaterial) {
                node.extensions = node.extensions || {};

                const specularWeightTexture = this._exporter._materialExporter.getTextureInfo(babylonMaterial.specularWeightTexture) ?? undefined;
                const specularColorTexture = this._exporter._materialExporter.getTextureInfo(babylonMaterial.specularColorTexture) ?? undefined;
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
