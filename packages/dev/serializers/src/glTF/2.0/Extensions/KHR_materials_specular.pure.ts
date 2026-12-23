import { type IMaterial, type IKHRMaterialsSpecular, type IEXTMaterialsSpecularEdgeColor, type ITextureInfo } from "babylonjs-gltf2interface";
import { type IGLTFExporterExtensionV2 } from "../glTFExporterExtension";
import { GLTFExporter } from "../glTFExporter";
import { type Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { Texture } from "core/Materials/Textures/texture.pure";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial.pure";
import { WhenTextureReadyAsync } from "core/Misc/textureTools";
import { Logger } from "core/Misc/logger";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine.pure";
import { type InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { type Nullable } from "core/types";
import { type Scene } from "core/scene";
import { GetSampledTextureKey } from "../glTFUtilities";
import { DecodeSRGBByte, StoresHardwareSRGB, TextureSourceChangedError } from "../../../exportImageUtils";

const NAME = "KHR_materials_specular";

// The exports of a PBR material's specular textures. A slot whose texture is not exported has none.
type ExportedSpecularTextures = {
    specularColorTexture: Nullable<ITextureInfo>;
    specularTexture: Nullable<ITextureInfo>;
};

/**
 * How long the export waits, once nothing is loading into its scene, for an application to give its image to a
 * specular map that has nothing to load, in milliseconds.
 */
const NoSourceTextureWaitTime = 10000;

/**
 * How many times the image of a specular map can be replaced while it is baked, before the export fails.
 */
const MaxSourceChanges = 3;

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
 * the filtering it is sampled with. The export gives the baked texture what it captured before the bake, as the source
 * can change while its texels are read back, so that the baked texture is sampled as the key it is kept under says. A
 * baked texture can only be shared by sources that are sampled and filtered identically.
 * @param texture The source texture
 * @returns The key of a texture baked from the source with this sampling, and a function that creates a texture
 * without an image, which carries this sampling to the export of the baked texels
 */
function CaptureBakedSampling(texture: BaseTexture): { key: string; createTexture: (name: string, scene: Scene) => Texture } {
    const samplingMode = GetEffectiveSamplingMode(texture);
    // The UV set, wrapping and transform of the source.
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
        createTexture: (name, scene) => {
            // A texture without an image is sampled with the sampling mode it was created with.
            const baked = new Texture(null, scene, true, false, samplingMode);
            baked.name = name;
            baked.coordinatesIndex = coordinatesIndex;
            baked.wrapU = wrapU;
            baked.wrapV = wrapV;
            Object.assign(baked, transform);
            return baked;
        },
    };
}

/**
 * Repacks the specular weight that RGBA texels hold in red into every channel, as glTF reads it from alpha: the weight
 * the renderer samples, which the GPU decodes from texels that store sRGB in hardware.
 * @param texels RGBA bytes, repacked in place
 * @param decodeSRGB Whether the texels store sRGB that the GPU decodes as it samples them
 */
function RepackWeightFromRed(texels: Uint8Array, decodeSRGB: boolean): void {
    for (let i = 0; i < texels.length; i += 4) {
        const weight = decodeSRGB ? DecodeSRGBByte(texels[i]) : texels[i];
        texels[i] = weight;
        texels[i + 1] = weight;
        texels[i + 2] = weight;
        texels[i + 3] = weight;
    }
}

/**
 * Gets whether a texture is known to have no image and nothing to load one from: a texture of the Texture class itself,
 * not a subclass, created without a URL and not given one yet, which only loads once it is given a URL, as the glTF
 * loader does with updateURL. Other textures without an internal texture yet, such as a video texture that creates it
 * once the video can play, or a subclass that supplies its own image, load on their own.
 * @param texture The texture
 * @returns Whether the texture has no source
 */
function HasNoSource(texture: BaseTexture): texture is Texture {
    return Object.getPrototypeOf(texture) === Texture.prototype && !(texture as Texture).url && !texture.getInternalTexture();
}

/**
 * Gets the video a texture makes its image from, as a video texture does.
 * @param texture The texture
 * @returns The video element, or null when the texture has none
 */
function GetVideoElement(texture: BaseTexture): Nullable<HTMLVideoElement> {
    const video = (texture as { video?: unknown }).video;
    return typeof HTMLVideoElement !== "undefined" && video instanceof HTMLVideoElement ? video : null;
}

/**
 * Creates the error an export fails with for a specular texture whose video failed to load.
 * @param description The description of the texture
 * @param video The video of the texture
 * @returns The error
 */
function VideoFailedError(description: string, video: HTMLVideoElement): Error {
    const reason = video.error?.message ? `: ${video.error.message}` : "";
    return new Error(`${NAME}: the video of ${description} failed to load${reason}, so it cannot be exported.`);
}

/**
 * Creates the error an export fails with for a specular texture that was disposed, which can no longer load.
 * @param description The description of the texture
 * @returns The error
 */
function DisposedTextureError(description: string): Error {
    return new Error(`${NAME}: ${description} was disposed, so it cannot be exported.`);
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

    /**
     * How long the export waits, once nothing is loading into the scene, for an application to give its image to an
     * OpenPBR specular map that has nothing to load, in milliseconds.
     * @internal
     */
    public static _NoSourceTextureWaitTime = NoSourceTextureWaitTime;

    private _exporter: GLTFExporter;

    private _wasUsed = false;

    // The specular textures each PBR material was exported with, which the material refers to even if it changes meanwhile
    private _exportedTextures = new Map<Material, ExportedSpecularTextures>();

    /**
     * The textures baked from OpenPBR specular maps, by kind and by the key of the source and its sampling (see
     * CaptureBakedSampling): weight maps read from red, repacked with the weight in alpha as glTF stores it, and color
     * maps that store linear RGB, encoded as sRGB as glTF stores it. A bake resolves to null when the extension is
     * disposed before it finishes.
     */
    private _bakes = new Map<string, Promise<Nullable<Texture>>>();

    /** The textures made for the bakes, which carry their sampling, disposed with the extension */
    private _bakedTextures: Texture[] = [];

    /** The textures exported as the glTF specular color and specular textures of each OpenPBR material */
    private _openPBRSpecularTextures = new Map<
        Material,
        {
            colorTexture: Nullable<BaseTexture>;
            /** The export of a color texture exported as stored, of the image it was exported for */
            colorInfo?: ITextureInfo;
            specularTexture: Nullable<BaseTexture>;
            /** The names of the specular textures of the material, for warnings */
            sourceNames: { color?: string; weight?: string };
            hasTextures: boolean;
        }
    >();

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
        for (const texture of this._bakedTextures) {
            texture.dispose();
        }
        this._bakedTextures.length = 0;
        this._bakes.clear();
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
        } else if (babylonMaterial instanceof OpenPBRMaterial) {
            // Read the textures before exporting any, so that a change to the material while they export cannot pair the
            // weight with another color texture. Which textures are exported, and which are bound to the material, also
            // depends on which of the primitives using the material have the UV set of each:
            // - Without a KHR_interactivity graph, a texture that none of them can sample with the UV set it has now is
            //   left out rather than waited for, baked and exported, so nothing of it is exported. Another texture is
            //   bound to the material, and the primitives that cannot sample it with the UV set it is exported with get a
            //   copy of the material without it (see GLTFExporter._getOpenPBRSpecularMaterialForPrimitive).
            // - With a graph, which can reference a texture itself, every texture is exported. The graph references a
            //   material through its one glTF material, which every primitive using it must share, so a texture that not
            //   all of them can sample with the UV set it is exported with is not bound to a material the graph
            //   references, with a warning (see postExportMaterialAsync). A texture can change its UV set while the export
            //   waits for it to load, so this is decided from the exported texture info.
            const hasGraph = this._exporter._hasInteractivityGraph();
            const isExported = (texture: Nullable<BaseTexture>): texture is BaseTexture =>
                !!texture && (hasGraph || this._exporter._getPrimitivesWithUVSet(babylonMaterial, texture.coordinatesIndex) !== "none");
            const colorSource = isExported(babylonMaterial.specularColorTexture) ? babylonMaterial.specularColorTexture : null;
            const weight = GetOpenPBRSpecularWeightSource(babylonMaterial);
            // A weight in the specular color texture is exported with it.
            const isWeightExported = weight?.texture === babylonMaterial.specularColorTexture ? !!colorSource : isExported(weight?.texture ?? null);
            const weightSource = isWeightExported ? weight : null;
            const sourceNames = { color: babylonMaterial.specularColorTexture?.name, weight: weight?.texture.name };
            const hasTextures = !!(babylonMaterial.specularColorTexture || weight);
            // Note the textures disposed from now on, as a disposed texture never gets ready.
            const disposalObservers = [colorSource, weightSource?.texture].map(
                (texture) => texture && { texture, observer: texture.onDisposeObservable.add(() => this._disposedSources.add(texture)) }
            );
            let colorTexture: Nullable<BaseTexture>;
            let colorInfo: ITextureInfo | undefined;
            let specularTexture: Nullable<BaseTexture>;
            // The textures found to need a bake, whether baked or, on a NullEngine, left out, as decided then.
            const bakeSources = new Set<BaseTexture>();
            try {
                const color = await this._exportedOpenPBRSpecularColorTextureAsync(babylonMaterial, colorSource, bakeSources);
                colorTexture = color?.texture ?? null;
                colorInfo = color?.info;
                specularTexture = await this._exportedOpenPBRSpecularTextureAsync(babylonMaterial, weightSource, colorSource, colorTexture, bakeSources);
            } finally {
                for (const disposalObserver of disposalObservers) {
                    disposalObserver?.texture.onDisposeObservable.remove(disposalObserver.observer);
                }
            }
            // A graph references a map through the texture itself, which resolves to the glTF texture exported for it. A
            // copy baked from a map has other channels or encoding, so a map that needs a bake (a linear color map, or a
            // weight map read from red) is also exported as it is when the graph may reference it, whether the material
            // binds the copy or, on a NullEngine, leaves the map out.
            if (hasGraph && !this._isDisposed) {
                const originals = new Map<BaseTexture, "color" | "weight">();
                for (const [source, slot] of [
                    [colorSource, "color"],
                    [weightSource?.texture, "weight"],
                ] as const) {
                    if (
                        source &&
                        !originals.has(source) &&
                        source !== colorTexture &&
                        source !== specularTexture &&
                        bakeSources.has(source) &&
                        this._exporter._mayInteractivityGraphReferenceTexture(source)
                    ) {
                        originals.set(source, slot);
                    }
                }
                await Promise.all(Array.from(originals, async ([source, slot]) => await this._exportOriginalForGraphAsync(babylonMaterial, source, slot)));
            }
            // Keep the textures to bind for postExportMaterialAsync, as the source sampling can change while textures export.
            this._openPBRSpecularTextures.set(babylonMaterial, { colorTexture, colorInfo, specularTexture, sourceNames, hasTextures });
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
     * source. A texture in gamma space, in a hardware sRGB buffer or in an sRGB format already stores sRGB bytes and is
     * exported as is, with the image it is decided for (see GLTFMaterialExporter._exportTextureOfImageAsync).
     * @param material The OpenPBR material
     * @param texture The specular color texture of the material
     * @param bakeSources The textures found to need a bake, which this adds the texture to when it does
     * @param sourceChanges How many times the image of the texture was replaced while it was baked or exported
     * @returns The texture, with its texture info if it is exported as is, or null when the material has no specular color texture
     */
    private async _exportedOpenPBRSpecularColorTextureAsync(
        material: OpenPBRMaterial,
        texture: Nullable<BaseTexture>,
        bakeSources: Set<BaseTexture>,
        sourceChanges = 0
    ): Promise<Nullable<{ texture: BaseTexture; info?: ITextureInfo }>> {
        if (!texture) {
            return null;
        }
        const linear = "stores linear RGB, which glTF reads as sRGB";
        // Whether the texture stores sRGB is known before it loads once it has an internal texture.
        const internalTexture = texture.getInternalTexture();
        const isKnownLinear = !texture.gammaSpace && !!internalTexture && !internalTexture._useSRGBBuffer;
        if (isKnownLinear) {
            bakeSources.add(texture);
        }
        if (!(await this._canExportWithoutRenderingAsync(texture, material, "color", isKnownLinear ? linear : null, false))) {
            return null;
        }
        // The encoded texture takes its size and texels from the source, so wait for it to load.
        await this._whenTextureReadyAsync(texture, material, "color");
        // The image the export writes for the texture, which a check can have approved before the texture was given another
        // one, whether it stores sRGB, its sampler, and the UV set and UV transform of the texture: the decision, the checks,
        // the lookup of the exports of the texture and the writing of its image and texture info are all for them. A texture
        // in an sRGB format reads back as the sRGB bytes it stores. The image this is decided for is the one baked.
        const materialExporter = this._exporter._materialExporter;
        const snapshot = materialExporter._captureTextureImage(texture);
        const image = snapshot?.internalTexture ?? null;
        const isSRGB = !!snapshot?.storesSRGB;
        if (!isSRGB) {
            bakeSources.add(texture);
        }
        if (!(await this._canExportWithoutRenderingAsync(texture, material, "color", isSRGB ? null : linear, true))) {
            return null;
        }
        try {
            if (isSRGB) {
                return { texture, info: await materialExporter._exportTextureOfImageAsync(texture, snapshot!) };
            }
            const baked = await this._bakeAsync("SpecularColorTexture", texture, image, material);
            return baked && { texture: baked };
        } catch (error) {
            // Export the image that replaced the one read back or decided for, which can store sRGB or not.
            if (error instanceof TextureSourceChangedError && sourceChanges < MaxSourceChanges) {
                return await this._exportedOpenPBRSpecularColorTextureAsync(material, texture, bakeSources, sourceChanges + 1);
            }
            throw error;
        }
    }

    /**
     * Gets the texture to export as the glTF specular texture of an OpenPBR material, whose alpha channel holds the
     * specular weight: the texture the material reads the weight from when that is alpha (the exported specular color
     * texture when the weight is packed there), or else a copy repacked with the weight in alpha.
     * @param material The OpenPBR material
     * @param weightSource The texture the material reads its specular weight from, and whether from alpha
     * @param colorSource The specular color texture of the material
     * @param colorTexture The texture exported as the glTF specular color texture of the material
     * @param bakeSources The textures found to need a bake, which this adds the weight texture to when it does
     * @param sourceChanges How many times the image of the weight texture was replaced while it was baked
     * @returns The texture, or null when the material has no specular weight texture
     */
    private async _exportedOpenPBRSpecularTextureAsync(
        material: OpenPBRMaterial,
        weightSource: ReturnType<typeof GetOpenPBRSpecularWeightSource>,
        colorSource: Nullable<BaseTexture>,
        colorTexture: Nullable<BaseTexture>,
        bakeSources: Set<BaseTexture>,
        sourceChanges = 0
    ): Promise<Nullable<BaseTexture>> {
        if (!weightSource) {
            return null;
        }
        // On a NullEngine, a specular color texture that stores linear RGB is left out, but its alpha holds the weight
        // as glTF reads it, so it is exported as is as the specular texture, if it has image data to write as it is.
        const isColorLeftOut = !colorTexture && this._isNullEngine(material) && !this._isDisposed;
        if (weightSource.inAlpha && weightSource.texture === colorSource && !isColorLeftOut) {
            return colorTexture;
        }
        const bakeReason = weightSource.inAlpha ? null : "stores the weight in red, which glTF reads from alpha";
        if (bakeReason) {
            bakeSources.add(weightSource.texture);
        }
        if (!(await this._canExportWithoutRenderingAsync(weightSource.texture, material, "weight", bakeReason, false))) {
            return null;
        }
        // The repacked texture takes its size and texels from the source, and the exporter reads the image of a
        // texture exported as is, so wait for it to load.
        await this._whenTextureReadyAsync(weightSource.texture, material, "weight");
        if (!(await this._canExportWithoutRenderingAsync(weightSource.texture, material, "weight", bakeReason, true))) {
            return null;
        }
        if (weightSource.inAlpha) {
            return weightSource.texture;
        }
        // glTF reads the specular weight from alpha, so copy a weight read from red into every channel.
        try {
            return await this._bakeAsync("SpecularWeightTexture", weightSource.texture, weightSource.texture.getInternalTexture(), material);
        } catch (error) {
            // Bake the image that replaced the one read back.
            if (error instanceof TextureSourceChangedError && sourceChanges < MaxSourceChanges) {
                return await this._exportedOpenPBRSpecularTextureAsync(material, weightSource, colorSource, colorTexture, bakeSources, sourceChanges + 1);
            }
            throw error;
        }
    }

    /**
     * Bakes a specular map of an OpenPBR material into the texture glTF reads, on the CPU, from the texels of the map
     * read back: a color map that stores linear RGB, encoded as sRGB, or a weight map read from red, repacked into
     * every channel. The bake draws nothing, so the state of the engine does not affect it, and a failure to read the
     * texels back or write their image fails the export. Texels the engine cannot read back directly, such as
     * compressed ones, are read back by rendering them, as the export reads any texture (see
     * GLTFMaterialExporter._readTexelsAsync). The baked texture takes the UV set, wrapping and transform of the map,
     * and the filtering it is sampled with, as they are when the bake starts, and is shared by the materials that
     * sample the map the same way. The bake is of the image the caller decided it for: if the map has another image
     * when the bake starts, or gets one before its texels are read, the bake rejects with a TextureSourceChangedError,
     * and is not kept, so that the caller decides again for the new image.
     * @param name The kind of bake, which the baked texture and its image are named after
     * @param source The specular map, loaded
     * @param image The image of the map to bake
     * @param material The OpenPBR material
     * @returns The baked texture, whose texture info the exporter has, or null when the extension was disposed
     */
    private async _bakeAsync(
        name: "SpecularColorTexture" | "SpecularWeightTexture",
        source: BaseTexture,
        image: Nullable<InternalTexture>,
        material: OpenPBRMaterial
    ): Promise<Nullable<Texture>> {
        if (!image) {
            throw new Error(`${NAME}: ${source.name} has no image to bake.`);
        }
        if (source.getInternalTexture() !== image) {
            throw new TextureSourceChangedError();
        }
        // The key and whether the GPU decodes the image from sRGB are those of the image baked.
        const sampling = CaptureBakedSampling(source);
        const decodeSRGB = StoresHardwareSRGB(source);
        const key = `${name}:${sampling.key}`;
        let bake = this._bakes.get(key);
        if (!bake) {
            if (this._isDisposed) {
                return null;
            }
            const scene = material.getScene();
            const baked = sampling.createTexture(name, scene);
            this._bakedTextures.push(baked);
            let created: Promise<Nullable<Texture>> | undefined = undefined;
            created = (async () => {
                const materialExporter = this._exporter._materialExporter;
                const isColor = name === "SpecularColorTexture";
                let read;
                try {
                    read = await materialExporter._readTexelsAsync(source, image, isColor, scene);
                } catch (error) {
                    // The texels of a replaced image are not baked, so neither the bake nor its texture is kept.
                    if (error instanceof TextureSourceChangedError) {
                        if (this._bakes.get(key) === created) {
                            this._bakes.delete(key);
                        }
                        const index = this._bakedTextures.indexOf(baked);
                        if (index !== -1) {
                            this._bakedTextures.splice(index, 1);
                            baked.dispose();
                        }
                    }
                    throw error;
                }
                const { texels, width, height } = read;
                if (!isColor) {
                    RepackWeightFromRed(texels, decodeSRGB);
                }
                if (this._isDisposed) {
                    return null;
                }
                await materialExporter._exportTexelsAsync(baked, texels, width, height);
                return this._isDisposed ? null : baked;
            })();
            bake = created;
            this._bakes.set(key, bake);
        }
        return await bake;
    }

    /**
     * Waits for a specular texture of an OpenPBR material to load, or fails the export when it cannot load.
     * A texture keeps its internal texture while it loads and once it has loaded, until it is disposed, whether it
     * belongs to a scene or only to an engine, so the export waits for a texture that has one. A texture without one:
     * - Without a scene, cannot load, as a texture loads an image it is given into its scene, so the export fails.
     *   Disposing a texture releases its internal texture and detaches it from its scene, so this is also how a
     *   texture disposed before the export fails it.
     * - With a scene, and known to have nothing to load (see HasNoSource), can still be given an image while
     *   something loads into the scene, as the glTF loader does once it has the image of a texture it created without
     *   one: the scene loader keeps the scene loading until the glTF loader has given its textures their images and
     *   they have loaded. An application can also give it an image without loading anything into the scene. So the
     *   export waits, with a warning, until the texture loads or fails to, and fails if the texture still has no
     *   image once the scene has been idle for a while (see _whenGivenImageAsync).
     * - With a scene, otherwise, makes its internal texture itself, as a video texture does, so the export waits for
     *   it to load.
     * A texture disposed since the export read it fails the export too. Every wait ends when the extension is disposed.
     * The export only gets here once the scene is ready, unless it does not wait for it (exportWithoutWaitingForScene).
     * A video texture whose video fails to load reports no load error (loadingError), so its material is not ready
     * while it is blocking, and an export that waits for the scene never starts; it must be nonblocking to fail here.
     * @param texture The texture
     * @param material The OpenPBR material
     * @param slot The specular texture of the material the texture is
     */
    private async _whenTextureReadyAsync(texture: BaseTexture, material: OpenPBRMaterial, slot: "color" | "weight"): Promise<void> {
        const description = `the specular ${slot} texture ${texture.name} of ${material.name}`;
        if (this._disposedSources.has(texture)) {
            throw DisposedTextureError(description);
        }
        // isReady() also starts the load of a texture whose loading is delayed, which gives it an internal texture.
        if (!texture.isReady() && !texture.getInternalTexture()) {
            const scene = texture.getScene();
            if (!scene) {
                throw new Error(`${NAME}: ${description} was disposed, or has no image and no scene to load one into, so it cannot be exported.`);
            }
            if (HasNoSource(texture)) {
                await this._whenGivenImageAsync(texture, scene, description);
                // The texture can be disposed as the scene finishes loading.
                if (this._disposedSources.has(texture)) {
                    throw DisposedTextureError(description);
                }
            }
        }
        const video = GetVideoElement(texture);
        if (video && !texture.isReady()) {
            await this._whenVideoTextureReadyAsync(texture, video, description);
        } else {
            await WhenTextureReadyAsync(texture, this._disposal.signal);
        }
    }

    /**
     * Waits for a texture that makes its image from a video to load, and fails the export if the video failed to load
     * or fails to while the export waits, as the texture then never loads and reports nothing.
     * A video loads from its src, or else tries its source elements in turn, as a video texture created from several
     * URLs does. A src that fails sets the error of the video and raises error on it. A source that fails raises error
     * on that source instead, and the video tries the next one; once every source has failed, the video waits for
     * another to be added, with networkState NETWORK_NO_SOURCE, and raises nothing more.
     * @param texture The texture
     * @param video The video of the texture
     * @param description The description of the texture in errors
     */
    private async _whenVideoTextureReadyAsync(texture: BaseTexture, video: HTMLVideoElement, description: string): Promise<void> {
        if (video.error) {
            throw VideoFailedError(description, video);
        }
        const signal = this._disposal.signal;
        signal.throwIfAborted();
        // Ends the wait for the texture and removes the listeners of the video once either settles, or the export ends.
        const stop = new AbortController();
        const onAbort = () => stop.abort(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        const sourcesFailed = () => video.networkState === video.NETWORK_NO_SOURCE && !video.hasAttribute("src") && !!video.querySelector("source");
        try {
            await Promise.race([
                WhenTextureReadyAsync(texture, stop.signal),
                new Promise<never>((_, reject) => {
                    const fail = () => reject(VideoFailedError(description, video));
                    // The error of a source does not bubble, so listen while it is captured.
                    const onError = (event: Event) => {
                        const sources = video.querySelectorAll("source");
                        if (event.target === video || event.target === sources[sources.length - 1] || sourcesFailed()) {
                            fail();
                        }
                    };
                    video.addEventListener("error", onError, { capture: true, signal: stop.signal });
                    // Sources that all failed before the wait raise nothing more. A video also has networkState
                    // NETWORK_NO_SOURCE while it starts to select a source, until the task that started it ends, so
                    // check again after that.
                    if (sourcesFailed()) {
                        const timer = setTimeout(() => sourcesFailed() && fail(), 0);
                        stop.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
                    }
                }),
            ]);
        } finally {
            signal.removeEventListener("abort", onAbort);
            stop.abort();
        }
    }

    /**
     * Waits for a texture that has nothing to load to be given an image and load it, or fail to. Something loading
     * into the scene can give it one, and a texture given an image keeps the scene loading until the image loads, but
     * unrelated data can keep it loading longer. When the scene finishes loading, the outcome is decided once every
     * observer has been notified, as one can give the texture its image or start loading more data into the scene.
     * An application can also give the texture an image without loading anything into the scene, so once the scene
     * is idle, the export waits for it for a bounded time (_NoSourceTextureWaitTime), counted again each time the
     * scene finishes loading, and fails if the texture still has no image then.
     * @param texture The texture, which has no source
     * @param scene The scene of the texture
     * @param description The description of the texture in errors and warnings
     */
    private async _whenGivenImageAsync(texture: Texture, scene: Scene, description: string): Promise<void> {
        const waitTime = KHR_materials_specular._NoSourceTextureWaitTime;
        const noImage = () =>
            new Error(`${NAME}: ${description} has no image, and nothing gave it one while the scene loaded or within ${waitTime} ms after, so it cannot be exported.`);
        const signal = this._disposal.signal;
        signal.throwIfAborted();
        // Once the texture loads or fails to, the caller reads the outcome from it.
        await new Promise<void>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const settle = (error: Nullable<Error>) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                scene.onDataLoadedObservable.remove(onDataLoaded);
                texture.onLoadObservable.remove(onLoad);
                Texture.OnTextureLoadErrorObservable.remove(onError);
                texture.onDisposeObservable.remove(onDispose);
                signal.removeEventListener("abort", onAbort);
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            };
            // The texture has its image once it has an internal texture. Otherwise, once the scene is idle, wait for the
            // bound, and fail if the scene is still idle then. Each time the scene finishes loading, the wait restarts.
            const decide = (sceneFinishedLoading: boolean) => {
                if (settled) {
                    return;
                }
                if (sceneFinishedLoading) {
                    clearTimeout(timer);
                    timer = undefined;
                }
                if (texture.getInternalTexture()) {
                    settle(null);
                } else if (!scene.isLoading && timer === undefined) {
                    timer = setTimeout(() => {
                        timer = undefined;
                        if (texture.getInternalTexture()) {
                            settle(null);
                        } else if (!scene.isLoading) {
                            settle(noImage());
                        }
                    }, waitTime);
                }
            };
            // The scene notifies the observers synchronously, so decide once they have all run.
            const onDataLoaded = scene.onDataLoadedObservable.add(() => queueMicrotask(() => decide(true)));
            const onLoad = texture.onLoadObservable.add(() => settle(null));
            const onError = Texture.OnTextureLoadErrorObservable.add((failed) => {
                if (failed === texture) {
                    settle(null);
                }
            });
            const onDispose = texture.onDisposeObservable.add(() => settle(DisposedTextureError(description)));
            const onAbort = () => settle(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
            // Warn once subscribed, as a logging callback runs synchronously and can give the texture its image or
            // finish loading the scene, then check what it did.
            Logger.Warn(`${NAME}: ${description} has no image yet; the export waits for it to load, and fails if it has none ${waitTime} ms after the scene has finished loading.`);
            decide(false);
        });
    }

    /**
     * Gets whether the export of an OpenPBR material runs on a NullEngine, which cannot read a texture back, which a bake
     * needs.
     * @param material The OpenPBR material
     * @returns Whether the engine of the material is a NullEngine
     */
    private _isNullEngine(material: OpenPBRMaterial): boolean {
        return material.getScene().getEngine() instanceof NullEngine;
    }

    /**
     * Gets whether a specular texture of an OpenPBR material can be exported. On a NullEngine, the exporter can only
     * write a texture as the image bytes it was loaded from, so a texture that needs a bake, or that has no such bytes,
     * is left out with a warning rather than failing the export. On any other engine, every texture can be exported.
     * The export checks before it waits for the texture to load, as a texture known to need a bake, or with an internal
     * texture not loaded from a URL, such as a raw texture, which a NullEngine never makes ready, cannot be exported
     * whether it loads or not. Once the texture has loaded, it also checks that the exporter can write its image
     * without reading it back, which the exporter then writes. That check ends, rejecting, when the extension is
     * disposed, so that a failed export does not wait for the image bytes it looks up.
     * @param texture The texture
     * @param material The OpenPBR material
     * @param slot The specular texture of the material the texture is
     * @param bakeReason Why the texture needs a bake, or null when it is exported as is or that is not known yet
     * @param hasLoaded Whether the texture has loaded
     * @returns Whether the texture can be exported
     */
    private async _canExportWithoutRenderingAsync(
        texture: BaseTexture,
        material: OpenPBRMaterial,
        slot: "color" | "weight",
        bakeReason: Nullable<string>,
        hasLoaded: boolean
    ): Promise<boolean> {
        if (!this._isNullEngine(material)) {
            return true;
        }
        const description = `${NAME}: the specular ${slot} texture ${texture.name} of ${material.name}`;
        if (bakeReason) {
            Logger.Warn(`${description} ${bakeReason}; the export converts it from its texels, which a NullEngine cannot read back, so it is not exported.`);
            return false;
        }
        const internalTexture = texture.getInternalTexture();
        const isNotFromURL = !!internalTexture && internalTexture.source !== InternalTextureSource.Url;
        if (isNotFromURL || (hasLoaded && !(await this._exporter._materialExporter._canWriteImageWithoutReadbackAsync(texture, this._disposal.signal)))) {
            Logger.Warn(`${description} has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported.`);
            return false;
        }
        return true;
    }

    /**
     * Exports a specular map of an OpenPBR material as it is, for a KHR_interactivity graph that may reference it, when
     * the material binds a copy baked from it, or leaves it out on a NullEngine: its texels with their channels as
     * stored, written losslessly when they are read back, and the filtering it is sampled with, as for a bake. On a
     * NullEngine, a map without image bytes the export can write as they are is left out with a warning; a map whose
     * loading is delayed starts loading first, as it gets an internal texture with the URL of its bytes only then. A
     * map without a scene, as a map created with an engine, is read back in the scene of the material, as it is baked.
     * The material binds the baked copy whether or not the map is exported, so a map whose image fails to be read back
     * or written is left out of the graph with a warning rather than failing the export. A map left out of the graph
     * resolves to nothing there.
     * @param material The OpenPBR material
     * @param texture The specular map
     * @param slot The specular texture of the material the map is
     */
    private async _exportOriginalForGraphAsync(material: OpenPBRMaterial, texture: BaseTexture, slot: "color" | "weight"): Promise<void> {
        texture.delayLoad();
        const description = `${NAME}: the specular ${slot} texture ${texture.name} of ${material.name}, which KHR_interactivity may reference,`;
        if (this._isNullEngine(material) && !(await this._exporter._materialExporter._canWriteImageWithoutReadbackAsync(texture, this._disposal.signal))) {
            Logger.Warn(`${description} has no image data the export can write as it is, and a NullEngine cannot read a texture back, so it is not exported for the graph.`);
            this._exporter._materialExporter._leaveTextureOutOfGraph(texture);
            return;
        }
        const error = await this._exporter._materialExporter._exportTextureForGraphAsync(texture, GetEffectiveSamplingMode(texture), material.getScene());
        // An export that failed otherwise meanwhile has its own error.
        if (error !== undefined && !this._isDisposed) {
            Logger.Warn(`${description} is not exported for the graph, as its image could not be exported: ${error instanceof Error ? error.message : String(error)}`);
        }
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

                const exportedTextures = this._openPBRSpecularTextures.get(babylonMaterial);
                // The texture info of an exported texture, unless a KHR_interactivity graph references the material and
                // not all of its primitives can sample the texture with the UV set it was exported with.
                const materialExporter = this._exporter._materialExporter;
                const bind = (info: Nullable<ITextureInfo>, slot: "color" | "weight") => {
                    if (
                        !info ||
                        !this._exporter._hasInteractivityGraph() ||
                        this._exporter._canEveryPrimitiveSample(babylonMaterial, info) ||
                        !this._exporter._isReferencedByInteractivityGraph(babylonMaterial)
                    ) {
                        return info ?? undefined;
                    }
                    Logger.Warn(
                        `${NAME}: the specular ${slot} texture ${exportedTextures!.sourceNames[slot]} of ${babylonMaterial.name} is not bound to the material, as KHR_interactivity references the material and some of its primitives lack the UV set of the texture.`
                    );
                    return undefined;
                };
                const specularColorTexture = bind(exportedTextures?.colorInfo ?? materialExporter.getTextureInfo(exportedTextures?.colorTexture ?? null), "color");
                // A weight packed in the specular color texture is bound with it.
                const specularWeightTexture =
                    exportedTextures?.specularTexture === exportedTextures?.colorTexture
                        ? specularColorTexture
                        : bind(materialExporter.getTextureInfo(exportedTextures?.specularTexture ?? null), "weight");
                const specularWeight = babylonMaterial.specularWeight == 1.0 ? undefined : babylonMaterial.specularWeight;
                const specularColor = babylonMaterial.specularColor.equalsFloats(1.0, 1.0, 1.0) ? undefined : babylonMaterial.specularColor.asArray();

                // A material with specular textures keeps the specular model (EXT_materials_specular_edge_color) when they
                // are left out or not bound, as the glTF material of a primitive that cannot sample them does.
                if (!exportedTextures?.hasTextures && !specularColorTexture && !specularWeightTexture && specularWeight === undefined && specularColor === undefined) {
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
