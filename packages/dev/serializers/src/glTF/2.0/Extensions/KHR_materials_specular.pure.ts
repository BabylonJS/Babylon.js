import { type IMaterial, type IKHRMaterialsSpecular, type IEXTMaterialsSpecularEdgeColor } from "babylonjs-gltf2interface";
import { type IGLTFExporterExtensionV2 } from "../glTFExporterExtension";
import { GLTFExporter } from "../glTFExporter";
import { type Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type Texture } from "core/Materials/Textures/texture";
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
 * Captures how a source texture is sampled, which a texture baked from it gets: its UV set, wrapping and transform, and
 * the filtering it is sampled with. The export gives the baked texture what it captured before the bake, rather than
 * what the bake copies from the source, which can change while it bakes, so that the baked texture is sampled as the
 * key it is kept under says. A baked texture can only be shared by sources that are sampled and filtered identically.
 * @param texture The source texture
 * @returns The key of a texture baked from the source with this sampling, its sampling mode, and a function that gives
 * a baked texture this sampling
 */
function CaptureBakedSampling(texture: BaseTexture): { key: string; samplingMode: number; applyTo: (baked: ProceduralTexture) => void } {
    const samplingMode = GetEffectiveSamplingMode(texture);
    // The UV set, wrapping and transform, as a bake of a single texture copies them.
    const { coordinatesIndex, wrapU, wrapV } = texture;
    const source = texture as BaseTexture & Partial<Texture>;
    const transform: Partial<Texture> = {
        uOffset: source.uOffset ?? 0,
        vOffset: source.vOffset ?? 0,
        uScale: source.uScale ?? 1,
        vScale: source.vScale ?? 1,
        uAng: source.uAng ?? 0,
        vAng: source.vAng ?? 0,
        wAng: source.wAng ?? 0,
        uRotationCenter: source.uRotationCenter ?? 0.5,
        vRotationCenter: source.vRotationCenter ?? 0.5,
        wRotationCenter: source.wRotationCenter ?? 0.5,
        homogeneousRotationInUVTransform: source.homogeneousRotationInUVTransform ?? false,
    };
    return {
        key: `${GetSampledTextureKey(texture, `${texture.uniqueId}`)}:${samplingMode}`,
        samplingMode,
        applyTo: (baked) => {
            baked.coordinatesIndex = coordinatesIndex;
            baked.wrapU = wrapU;
            baked.wrapV = wrapV;
            Object.assign(baked, transform);
            baked.updateSamplingMode(samplingMode);
        },
    };
}

/**
 * Gets whether a texture has an image or a URL to load one from. A texture without either, such as a texture created
 * without a URL, may still be given one later, as the glTF loader does once it has the image, or never be.
 * @param texture The texture
 * @returns Whether the texture has a source
 */
function HasTextureSource(texture: BaseTexture): boolean {
    return !!texture.getInternalTexture() || !!(texture as { url?: Nullable<string> }).url;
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

    /** Aborted when the extension is disposed, which happens before the bakes and waits in flight finish when an export fails */
    private readonly _disposal = new AbortController();

    /** The specular textures of the OpenPBR materials being exported that were disposed during the export */
    private readonly _disposedSources = new Set<BaseTexture>();

    constructor(exporter: GLTFExporter) {
        this._exporter = exporter;
    }

    /** Dispose */
    public dispose() {
        // Stop waiting for textures, which would keep the export reachable from their observers.
        this._disposal.abort(new Error(`${NAME}: the export was disposed.`));
        this._disposedSources.clear();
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

    private get _isDisposed() {
        return this._disposal.signal.aborted;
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
            // Read the textures before exporting any, so that a change to the material while they export cannot pair the
            // weight with another color texture.
            const colorSource = babylonMaterial.specularColorTexture;
            const weightSource = GetOpenPBRSpecularWeightSource(babylonMaterial);
            // Note the textures disposed from now on, as a disposed texture never gets ready.
            const disposalObservers = [colorSource, weightSource?.texture].map(
                (texture) => texture && { texture, observer: texture.onDisposeObservable.add(() => this._disposedSources.add(texture)) }
            );
            let colorTexture: Nullable<BaseTexture>;
            let specularTexture: Nullable<BaseTexture>;
            try {
                colorTexture = await this._exportedOpenPBRSpecularColorTextureAsync(babylonMaterial, colorSource);
                specularTexture = await this._exportedOpenPBRSpecularTextureAsync(babylonMaterial, weightSource, colorSource, colorTexture);
            } finally {
                for (const disposalObserver of disposalObservers) {
                    disposalObserver?.texture.onDisposeObservable.remove(disposalObserver.observer);
                }
            }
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
     * @param texture The specular color texture of the material
     * @returns The texture, or null when the material has no specular color texture
     */
    private async _exportedOpenPBRSpecularColorTextureAsync(material: OpenPBRMaterial, texture: Nullable<BaseTexture>): Promise<Nullable<BaseTexture>> {
        if (!texture) {
            return null;
        }
        // The encoded texture takes its size and texels from the source, so wait for it to load.
        await this._whenTextureReadyAsync(texture, material, "color");
        if (texture.gammaSpace || texture.getInternalTexture()?._useSRGBBuffer) {
            return texture;
        }
        // The copy takes the UV set, wrapping and transform of the source, and the filtering it is sampled with, as
        // they are before the bake.
        const sampling = CaptureBakedSampling(texture);
        const encoded = this._encodedSpecularColorTextures.get(sampling.key);
        if (encoded) {
            return encoded;
        }
        if (this._isDisposed) {
            return null;
        }
        const source = CreateTextureOperand(texture);
        const output = await ExtractChannelAsync("SpecularColorTexture", source, TextureChannel.RGBA, material.getScene(), TextureColorSpace.SRGB, undefined, {
            samplingMode: sampling.samplingMode,
        });
        const baked = output.texture as ProceduralTexture;
        sampling.applyTo(baked);
        return this._keepBakedTexture(this._encodedSpecularColorTextures, sampling.key, baked);
    }

    /**
     * Gets the texture to export as the glTF specular texture of an OpenPBR material, whose alpha channel holds the
     * specular weight: the texture the material reads the weight from when that is alpha (the exported specular color
     * texture when the weight is packed there), or else a copy repacked with the weight in alpha.
     * @param material The OpenPBR material
     * @param weightSource The texture the material reads its specular weight from, and whether from alpha
     * @param colorSource The specular color texture of the material
     * @param colorTexture The texture exported as the glTF specular color texture of the material
     * @returns The texture, or null when the material has no specular weight texture
     */
    private async _exportedOpenPBRSpecularTextureAsync(
        material: OpenPBRMaterial,
        weightSource: ReturnType<typeof GetOpenPBRSpecularWeightSource>,
        colorSource: Nullable<BaseTexture>,
        colorTexture: Nullable<BaseTexture>
    ): Promise<Nullable<BaseTexture>> {
        if (!weightSource) {
            return null;
        }
        if (weightSource.inAlpha && weightSource.texture === colorSource) {
            return colorTexture;
        }
        // The repacked texture takes its size and texels from the source, and the exporter reads the image of a
        // texture exported as is, so wait for it to load.
        await this._whenTextureReadyAsync(weightSource.texture, material, "weight");
        if (weightSource.inAlpha) {
            return weightSource.texture;
        }
        // glTF reads the specular weight from alpha, so copy a weight read from red into every channel.
        const sampling = CaptureBakedSampling(weightSource.texture);
        const repacked = this._repackedSpecularWeightTextures.get(sampling.key);
        if (repacked) {
            return repacked;
        }
        if (this._isDisposed) {
            return null;
        }
        const weight = CreateTextureInput(weightSource.texture, 0);
        const merged = await MergeTexturesAsync("SpecularWeightTexture", CreateRGBAConfiguration(weight, weight, weight, weight), material.getScene());
        // The merge renders with nearest filtering; export the filtering of the source instead.
        sampling.applyTo(merged);
        return this._keepBakedTexture(this._repackedSpecularWeightTextures, sampling.key, merged);
    }

    /**
     * Waits for a specular texture of an OpenPBR material to load. A texture without an image or a URL is waited for
     * too, as it can still be given one, but with a warning: the export waits until it loads, and fails if it is
     * disposed first. The wait ends when the extension is disposed.
     * A disposed texture never gets ready, so it fails the export rather than being waited for: one disposed since the
     * export read it is noted then, and one disposed before has no scene any more, as disposing a texture detaches it
     * from its scene, while a texture that can still load keeps the scene it was created in.
     * @param texture The texture
     * @param material The OpenPBR material
     * @param slot The specular texture of the material the texture is
     */
    private async _whenTextureReadyAsync(texture: BaseTexture, material: OpenPBRMaterial, slot: "color" | "weight"): Promise<void> {
        if (this._disposedSources.has(texture) || (!texture.isReady() && !texture.getScene())) {
            throw new Error(`${NAME}: the specular ${slot} texture ${texture.name} of ${material.name} was disposed, so it cannot be exported.`);
        }
        if (!HasTextureSource(texture)) {
            Logger.Warn(`${NAME}: the specular ${slot} texture ${texture.name} of ${material.name} has nothing to load yet; the export waits until it loads or is disposed.`);
        }
        await WhenTextureReadyAsync(texture, this._disposal.signal);
    }

    /**
     * Keeps a texture baked for the export, to be disposed with the extension, or disposes it right away when the
     * extension was disposed while it baked, as when the export failed, or when the same texture was baked meanwhile.
     * @param cache The baked textures to keep it in
     * @param key The key to keep it under
     * @param texture The baked texture
     * @returns The texture kept under the key, or null when the extension was disposed
     */
    private _keepBakedTexture(cache: Map<string, ProceduralTexture>, key: string, texture: ProceduralTexture): Nullable<ProceduralTexture> {
        const kept = this._isDisposed ? null : (cache.get(key) ?? texture);
        if (kept !== texture) {
            texture.dispose();
        }
        if (kept) {
            cache.set(key, kept);
        }
        return kept;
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
