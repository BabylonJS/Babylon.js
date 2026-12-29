/* eslint-disable @typescript-eslint/naming-convention */
import { type InternalTexture } from "../Materials/Textures/internalTexture";
import { type AbstractEngine } from "../Engines/abstractEngine";
import { Constants } from "../Engines/constants";
import { AutoReleaseWorkerPool } from "./workerPool";
import { Tools } from "./tools.pure";
import { type Nullable } from "../types";
import { type EngineCapabilities } from "../Engines/engineCapabilities";
import { Logger } from "./logger";
import { type ICompressedFormatCapabilities, type IDecodedData, type IKTX2DecoderOptions, EngineFormat, TranscodeTarget } from "core/Materials/Textures/ktx2decoderTypes";
import { type AllowedKeys, applyConfig, initializeWebWorker, workerFunction } from "./khronosTextureContainer2Worker";

declare let KTX2DECODER: any;

/**
 * Class that defines the default KTX2 decoder options.
 *
 * This class is useful for providing options to the KTX2 decoder to control how the source data is transcoded.
 */
export class DefaultKTX2DecoderOptions {
    private _isDirty = true;

    /**
     * Gets the dirty flag
     */
    public get isDirty() {
        return this._isDirty;
    }

    private _useRGBAIfASTCBC7NotAvailableWhenUASTC?: boolean;
    /**
     * force a (uncompressed) RGBA transcoded format if transcoding a UASTC source format and ASTC + BC7 are not available as a compressed transcoded format
     */
    public get useRGBAIfASTCBC7NotAvailableWhenUASTC() {
        return this._useRGBAIfASTCBC7NotAvailableWhenUASTC;
    }

    public set useRGBAIfASTCBC7NotAvailableWhenUASTC(value: boolean | undefined) {
        if (this._useRGBAIfASTCBC7NotAvailableWhenUASTC === value) {
            return;
        }
        this._useRGBAIfASTCBC7NotAvailableWhenUASTC = value;
        this._isDirty = true;
    }

    private _useRGBAIfOnlyBC1BC3AvailableWhenUASTC?: boolean = true;
    /**
     * force a (uncompressed) RGBA transcoded format if transcoding a UASTC source format and only BC1 or BC3 are available as a compressed transcoded format.
     * This property is true by default to favor speed over memory, because currently transcoding from UASTC to BC1/3 is slow because the transcoder transcodes
     * to uncompressed and then recompresses the texture
     */
    public get useRGBAIfOnlyBC1BC3AvailableWhenUASTC() {
        return this._useRGBAIfOnlyBC1BC3AvailableWhenUASTC;
    }

    public set useRGBAIfOnlyBC1BC3AvailableWhenUASTC(value: boolean | undefined) {
        if (this._useRGBAIfOnlyBC1BC3AvailableWhenUASTC === value) {
            return;
        }
        this._useRGBAIfOnlyBC1BC3AvailableWhenUASTC = value;
        this._isDirty = true;
    }

    private _forceRGBA?: boolean;
    /**
     * force to always use (uncompressed) RGBA for transcoded format
     */
    public get forceRGBA() {
        return this._forceRGBA;
    }

    public set forceRGBA(value: boolean | undefined) {
        if (this._forceRGBA === value) {
            return;
        }
        this._forceRGBA = value;
        this._isDirty = true;
    }

    private _forceR8?: boolean;
    /**
     * force to always use (uncompressed) R8 for transcoded format
     */
    public get forceR8() {
        return this._forceR8;
    }

    public set forceR8(value: boolean | undefined) {
        if (this._forceR8 === value) {
            return;
        }
        this._forceR8 = value;
        this._isDirty = true;
    }

    private _forceRG8?: boolean;
    /**
     * force to always use (uncompressed) RG8 for transcoded format
     */
    public get forceRG8() {
        return this._forceRG8;
    }

    public set forceRG8(value: boolean | undefined) {
        if (this._forceRG8 === value) {
            return;
        }
        this._forceRG8 = value;
        this._isDirty = true;
    }

    private _bypassTranscoders?: string[];
    /**
     * list of transcoders to bypass when looking for a suitable transcoder. The available transcoders are:
     *      UniversalTranscoder_UASTC_ASTC
     *      UniversalTranscoder_UASTC_BC7
     *      UniversalTranscoder_UASTC_RGBA_UNORM
     *      UniversalTranscoder_UASTC_RGBA_SRGB
     *      UniversalTranscoder_UASTC_R8_UNORM
     *      UniversalTranscoder_UASTC_RG8_UNORM
     *      MSCTranscoder
     */
    public get bypassTranscoders() {
        return this._bypassTranscoders;
    }

    public set bypassTranscoders(value: string[] | undefined) {
        if (this._bypassTranscoders === value) {
            return;
        }
        this._bypassTranscoders = value;
        this._isDirty = true;
    }

    private _ktx2DecoderOptions: IKTX2DecoderOptions = {};

    /** @internal */
    public _getKTX2DecoderOptions(): IKTX2DecoderOptions {
        if (!this._isDirty) {
            return this._ktx2DecoderOptions;
        }

        this._isDirty = false;

        const options: IKTX2DecoderOptions = {};

        if (this._useRGBAIfASTCBC7NotAvailableWhenUASTC !== undefined) {
            options.useRGBAIfASTCBC7NotAvailableWhenUASTC = this._useRGBAIfASTCBC7NotAvailableWhenUASTC;
        }
        if (this._forceRGBA !== undefined) {
            options.forceRGBA = this._forceRGBA;
        }
        if (this._forceR8 !== undefined) {
            options.forceR8 = this._forceR8;
        }
        if (this._forceRG8 !== undefined) {
            options.forceRG8 = this._forceRG8;
        }
        if (this._bypassTranscoders !== undefined) {
            options.bypassTranscoders = this._bypassTranscoders;
        }

        if (this.useRGBAIfOnlyBC1BC3AvailableWhenUASTC) {
            options.transcodeFormatDecisionTree = {
                UASTC: {
                    transcodeFormat: [TranscodeTarget.BC1_RGB, TranscodeTarget.BC3_RGBA],
                    yes: {
                        transcodeFormat: TranscodeTarget.RGBA32,
                        engineFormat: EngineFormat.RGBA8Format,
                        roundToMultiple4: false,
                    },
                },
            };
        }

        this._ktx2DecoderOptions = options;

        return options;
    }
}

/**
 * How the engine stores a vkFormat that it uploads as stored, without transcoding
 * @internal
 */
export interface IKTX2RawFormat {
    /** The TEXTUREFORMAT_XXX constant of the format */
    format: number;
    /** The TEXTURETYPE_XXX constant of the format */
    type: number;
    /** Whether the format is block compressed, in 4x4 texel blocks */
    compressed: boolean;
    /** The number of bytes of a texel, or of a block if the format is block compressed */
    byteLength: number;
    /** Whether the format stores sRGB encoded colors */
    srgb: boolean;
    /** The engine capability the format needs, if any */
    cap: Nullable<keyof EngineCapabilities>;
    /** The sized internal format of the levels, which the loader reports as the transcoded format */
    internalFormat: number;
    /** Whether the format has an alpha channel */
    hasAlpha: boolean;
}

/**
 * The levels of a KTX2 file whose vkFormat the engine uploads as stored
 * @internal
 */
export interface IKTX2RawData {
    /** The format of the levels */
    format: IKTX2RawFormat;
    /** The width of the first level */
    width: number;
    /** The height of the first level */
    height: number;
    /** The images of each level to upload, first level first, with one image per face: only the first level if the texture has no mipmaps */
    levels: ArrayBufferView[][];
    /** The sampling mode the texture must use in place of the one it has, if the device can't filter the format */
    samplingMode: Nullable<number>;
}

const Uncompressed = (format: number, type: number, internalFormat: number, byteLength: number, srgb = false, cap: Nullable<keyof EngineCapabilities> = null): IKTX2RawFormat => ({
    format,
    type,
    compressed: false,
    byteLength,
    srgb,
    cap,
    internalFormat,
    hasAlpha: true,
});

const Compressed = (
    format: number,
    byteLength: number,
    cap: keyof EngineCapabilities,
    hasAlpha: boolean,
    srgb = false,
    type = Constants.TEXTURETYPE_UNSIGNED_BYTE
): IKTX2RawFormat => ({
    format,
    type,
    compressed: true,
    byteLength,
    srgb,
    cap,
    internalFormat: format,
    hasAlpha,
});

// The vkFormats the engine uploads as stored, by value. The sRGB formats use the format of their linear counterpart, with the
// texture in gamma space, as for the transcoded formats. Each row of an uncompressed level is a multiple of 4 bytes, as WebGL
// reads it by default.
const RawFormats: { [vkFormat: number]: IKTX2RawFormat } = {
    37: Uncompressed(Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, 0x8058, 4), // VK_FORMAT_R8G8B8A8_UNORM
    43: Uncompressed(Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, 0x8058, 4, true), // VK_FORMAT_R8G8B8A8_SRGB
    97: Uncompressed(Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_HALF_FLOAT, 0x881a, 8, false, "textureHalfFloat"), // VK_FORMAT_R16G16B16A16_SFLOAT
    109: Uncompressed(Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_FLOAT, 0x8814, 16, false, "textureFloat"), // VK_FORMAT_R32G32B32A32_SFLOAT
    131: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGB_S3TC_DXT1, 8, "s3tc", false), // VK_FORMAT_BC1_RGB_UNORM_BLOCK
    132: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGB_S3TC_DXT1, 8, "s3tc", false, true), // VK_FORMAT_BC1_RGB_SRGB_BLOCK
    133: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT1, 8, "s3tc", true), // VK_FORMAT_BC1_RGBA_UNORM_BLOCK
    134: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT1, 8, "s3tc", true, true), // VK_FORMAT_BC1_RGBA_SRGB_BLOCK
    135: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT3, 16, "s3tc", true), // VK_FORMAT_BC2_UNORM_BLOCK
    136: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT3, 16, "s3tc", true, true), // VK_FORMAT_BC2_SRGB_BLOCK
    137: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5, 16, "s3tc", true), // VK_FORMAT_BC3_UNORM_BLOCK
    138: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5, 16, "s3tc", true, true), // VK_FORMAT_BC3_SRGB_BLOCK
    139: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RED_RGTC1, 8, "rgtc", false), // VK_FORMAT_BC4_UNORM_BLOCK
    140: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_SIGNED_RED_RGTC1, 8, "rgtc", false), // VK_FORMAT_BC4_SNORM_BLOCK
    141: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2, 16, "rgtc", false), // VK_FORMAT_BC5_UNORM_BLOCK
    142: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_SIGNED_RED_GREEN_RGTC2, 16, "rgtc", false), // VK_FORMAT_BC5_SNORM_BLOCK
    143: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT, 16, "bptc", false, false, Constants.TEXTURETYPE_HALF_FLOAT), // VK_FORMAT_BC6H_UFLOAT_BLOCK
    144: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGB_BPTC_SIGNED_FLOAT, 16, "bptc", false, false, Constants.TEXTURETYPE_HALF_FLOAT), // VK_FORMAT_BC6H_SFLOAT_BLOCK
    145: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM, 16, "bptc", true), // VK_FORMAT_BC7_UNORM_BLOCK
    146: Compressed(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM, 16, "bptc", true, true), // VK_FORMAT_BC7_SRGB_BLOCK
};

// A BC1 block whose first color is not greater than its second has three colors, and its texels of index 3 are black: opaque in
// the BC1 RGB formats, transparent in BC1 RGBA, the only BC1 format of WebGPU. Index 3 is the only index with both bits set.
// Only the texels within the level count: the blocks of the last column and row of a level whose size isn't a multiple of 4 are padded.
const HasTransparentBC1Texels = (image: ArrayBufferView, width: number, height: number): boolean => {
    const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
    const blocksPerRow = Math.ceil(width / 4);
    const lastRowStart = image.byteLength / 8 - blocksPerRow;
    // the texels within the level of the blocks of the last column and of the last row, from 1 to 4
    const lastColumnWidth = width - (blocksPerRow - 1) * 4;
    const lastRowHeight = height - (Math.ceil(height / 4) - 1) * 4;
    for (let block = 0; block * 8 < image.byteLength; block++) {
        if (view.getUint16(block * 8, true) > view.getUint16(block * 8 + 2, true)) {
            continue;
        }
        const indices = view.getUint32(block * 8 + 4, true);
        let index3 = indices & (indices >>> 1) & 0x55555555;
        if (index3 !== 0 && (lastColumnWidth < 4 || lastRowHeight < 4)) {
            // the low bit of the index of each texel within the level, row by row
            const columns = block % blocksPerRow === blocksPerRow - 1 ? lastColumnWidth : 4;
            const rows = block >= lastRowStart ? lastRowHeight : 4;
            let texels = 0;
            for (let row = 0; row < rows; row++) {
                texels |= (0x55 >> (8 - 2 * columns)) << (8 * row);
            }
            index3 &= texels;
        }
        if (index3 !== 0) {
            return true;
        }
    }
    return false;
};

const IsPowerOfTwo = (value: number) => (value & (value - 1)) === 0;

// WebGL uploads the texels of a float format from an array of its own type: Uint16Array for half floats, Float32Array for floats
const ToTypedView = (image: Uint8Array, format: IKTX2RawFormat): ArrayBufferView => {
    const bytesPerElement = format.compressed ? 1 : format.type === Constants.TEXTURETYPE_HALF_FLOAT ? 2 : format.type === Constants.TEXTURETYPE_FLOAT ? 4 : 1;
    if (bytesPerElement === 1) {
        return image;
    }
    const aligned = image.byteOffset % bytesPerElement === 0 ? image : image.slice();
    const length = aligned.byteLength / bytesPerElement;
    return bytesPerElement === 2 ? new Uint16Array(aligned.buffer, aligned.byteOffset, length) : new Float32Array(aligned.buffer, aligned.byteOffset, length);
};

/**
 * Options for the KTX2 decoder
 */
export interface IKhronosTextureContainer2Options {
    /**
     * Number of workers to use for async operations. Specify `0` to disable web workers and run synchronously in the current context.
     */
    numWorkers?: number;
    /**
     * Worker pool to use for async operations. If set, `numWorkers` will be ignored.
     */
    workerPool?: AutoReleaseWorkerPool;
    /**
     * Optional container for the KTX2 decoder module and its dependencies. If set, the module will be used from this container and the URLs will be ignored.
     */
    // No need for | any here
    // eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents
    binariesAndModulesContainer?: { [key in AllowedKeys]?: ArrayBuffer | any };
}

/**
 * Class for loading KTX2 files
 */
export class KhronosTextureContainer2 {
    private static _WorkerPoolPromise?: Promise<AutoReleaseWorkerPool>;
    private static _DecoderModulePromise?: Promise<any>;
    private static _KTX2DecoderModule?: any;

    /**
     * URLs to use when loading the KTX2 decoder module as well as its dependencies
     * If a url is null, the default url is used (pointing to https://preview.babylonjs.com)
     * Note that jsDecoderModule can't be null and that the other dependencies will only be loaded if necessary
     * Urls you can change:
     *     URLConfig.jsDecoderModule
     *     URLConfig.wasmUASTCToASTC
     *     URLConfig.wasmUASTCToBC7
     *     URLConfig.wasmUASTCToRGBA_UNORM
     *     URLConfig.wasmUASTCToRGBA_SRGB
     *     URLConfig.wasmUASTCToR8_UNORM
     *     URLConfig.wasmUASTCToRG8_UNORM
     *     URLConfig.jsMSCTranscoder
     *     URLConfig.wasmMSCTranscoder
     *     URLConfig.wasmZSTDDecoder
     * You can see their default values in this PG: https://playground.babylonjs.com/#EIJH8L#29
     */
    public static URLConfig: {
        jsDecoderModule: string;
        wasmUASTCToASTC: Nullable<string>;
        wasmUASTCToBC7: Nullable<string>;
        wasmUASTCToRGBA_UNORM: Nullable<string>;
        wasmUASTCToRGBA_SRGB: Nullable<string>;
        wasmUASTCToR8_UNORM: Nullable<string>;
        wasmUASTCToRG8_UNORM: Nullable<string>;
        jsMSCTranscoder: Nullable<string>;
        wasmMSCTranscoder: Nullable<string>;
        wasmZSTDDecoder: Nullable<string>;
    } = {
        jsDecoderModule: "https://cdn.babylonjs.com/babylon.ktx2Decoder.js",
        wasmUASTCToASTC: null,
        wasmUASTCToBC7: null,
        wasmUASTCToRGBA_UNORM: null,
        wasmUASTCToRGBA_SRGB: null,
        wasmUASTCToR8_UNORM: null,
        wasmUASTCToRG8_UNORM: null,
        jsMSCTranscoder: null,
        wasmMSCTranscoder: null,
        wasmZSTDDecoder: null,
    };

    /**
     * If provided, this worker pool will be used instead of creating a new one.
     * This is useful when loading the WASM and the js modules on your own and
     * you want to use the ktxTextureLoader and not construct this class directly.
     */
    public static WorkerPool?: AutoReleaseWorkerPool;

    /**
     * Default number of workers used to handle data decoding
     */
    public static DefaultNumWorkers = KhronosTextureContainer2.GetDefaultNumWorkers();

    /**
     * Default configuration for the KTX2 decoder.
     * The options defined in this way have priority over those passed when creating a KTX2 texture with new Texture(...).
     */
    public static DefaultDecoderOptions = new DefaultKTX2DecoderOptions();

    private static GetDefaultNumWorkers(): number {
        if (typeof navigator !== "object" || !navigator.hardwareConcurrency) {
            return 1;
        }

        // Use 50% of the available logical processors but capped at 4.
        return Math.min(Math.floor(navigator.hardwareConcurrency * 0.5), 4);
    }

    private _engine: AbstractEngine;

    private static _Initialize(numWorkers: number): void {
        if (KhronosTextureContainer2._WorkerPoolPromise || KhronosTextureContainer2._DecoderModulePromise) {
            return;
        }

        const urls = {
            wasmBaseUrl: Tools.ScriptBaseUrl,
            jsDecoderModule: Tools.GetBabylonScriptURL(this.URLConfig.jsDecoderModule, true),
            wasmUASTCToASTC: Tools.GetBabylonScriptURL(this.URLConfig.wasmUASTCToASTC, true),
            wasmUASTCToBC7: Tools.GetBabylonScriptURL(this.URLConfig.wasmUASTCToBC7, true),
            wasmUASTCToRGBA_UNORM: Tools.GetBabylonScriptURL(this.URLConfig.wasmUASTCToRGBA_UNORM, true),
            wasmUASTCToRGBA_SRGB: Tools.GetBabylonScriptURL(this.URLConfig.wasmUASTCToRGBA_SRGB, true),
            wasmUASTCToR8_UNORM: Tools.GetBabylonScriptURL(this.URLConfig.wasmUASTCToR8_UNORM, true),
            wasmUASTCToRG8_UNORM: Tools.GetBabylonScriptURL(this.URLConfig.wasmUASTCToRG8_UNORM, true),
            jsMSCTranscoder: Tools.GetBabylonScriptURL(this.URLConfig.jsMSCTranscoder, true),
            wasmMSCTranscoder: Tools.GetBabylonScriptURL(this.URLConfig.wasmMSCTranscoder, true),
            wasmZSTDDecoder: Tools.GetBabylonScriptURL(this.URLConfig.wasmZSTDDecoder, true),
        };

        if (numWorkers && typeof Worker === "function" && typeof URL !== "undefined") {
            KhronosTextureContainer2._WorkerPoolPromise = new Promise((resolve) => {
                // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                const workerContent = `${applyConfig}(${workerFunction})()`;
                const workerBlobUrl = URL.createObjectURL(new Blob([workerContent], { type: "application/javascript" }));
                resolve(new AutoReleaseWorkerPool(numWorkers, async () => await initializeWebWorker(new Worker(workerBlobUrl), undefined, urls)));
            });
        } else {
            if (typeof KhronosTextureContainer2._KTX2DecoderModule === "undefined") {
                // eslint-disable-next-line github/no-then
                KhronosTextureContainer2._DecoderModulePromise = Tools.LoadBabylonScriptAsync(urls.jsDecoderModule).then(() => {
                    KhronosTextureContainer2._KTX2DecoderModule = KTX2DECODER;
                    KhronosTextureContainer2._KTX2DecoderModule.MSCTranscoder.UseFromWorkerThread = false;
                    KhronosTextureContainer2._KTX2DecoderModule.WASMMemoryManager.LoadBinariesFromCurrentThread = true;
                    applyConfig(urls, KhronosTextureContainer2._KTX2DecoderModule);
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
                    return new KhronosTextureContainer2._KTX2DecoderModule.KTX2Decoder();
                });
            } else {
                KhronosTextureContainer2._KTX2DecoderModule.MSCTranscoder.UseFromWorkerThread = false;
                KhronosTextureContainer2._KTX2DecoderModule.WASMMemoryManager.LoadBinariesFromCurrentThread = true;
                KhronosTextureContainer2._DecoderModulePromise = Promise.resolve(new KhronosTextureContainer2._KTX2DecoderModule.KTX2Decoder());
            }
        }
    }

    /**
     * Constructor
     * @param engine The engine to use
     * @param numWorkersOrOptions The number of workers for async operations. Specify `0` to disable web workers and run synchronously in the current context.
     */
    public constructor(engine: AbstractEngine, numWorkersOrOptions: number | IKhronosTextureContainer2Options = KhronosTextureContainer2.DefaultNumWorkers) {
        this._engine = engine;
        const workerPoolOption = (typeof numWorkersOrOptions === "object" && numWorkersOrOptions.workerPool) || KhronosTextureContainer2.WorkerPool;
        if (workerPoolOption) {
            KhronosTextureContainer2._WorkerPoolPromise = Promise.resolve(workerPoolOption);
        } else {
            // set the KTX2 decoder module
            if (typeof numWorkersOrOptions === "object") {
                KhronosTextureContainer2._KTX2DecoderModule = numWorkersOrOptions?.binariesAndModulesContainer?.jsDecoderModule;
            } else if (typeof KTX2DECODER !== "undefined") {
                KhronosTextureContainer2._KTX2DecoderModule = KTX2DECODER;
            }
            const numberOfWorkers = typeof numWorkersOrOptions === "number" ? numWorkersOrOptions : (numWorkersOrOptions.numWorkers ?? KhronosTextureContainer2.DefaultNumWorkers);
            KhronosTextureContainer2._Initialize(numberOfWorkers);
        }
    }

    /**
     * @internal
     */
    public async _uploadAsync(data: ArrayBufferView, internalTexture: InternalTexture, options?: IKTX2DecoderOptions & IDecodedData, ownsData = false): Promise<void> {
        const fromWorker = !!KhronosTextureContainer2._WorkerPoolPromise;
        const decodedData = await this._decodeAsync(data, options, ownsData);
        this._createTexture(decodedData, internalTexture, options);
        if (fromWorker) {
            // nothing else holds the levels a worker sent, and they are uploaded now: their memory is freed at once, not by a later GC
            for (const mipmap of decodedData.mipmaps) {
                const buffer = mipmap.data?.buffer as { detached?: boolean; transfer?: (newLength: number) => ArrayBuffer } | undefined;
                if (buffer?.transfer && !buffer.detached) {
                    buffer.transfer(0);
                }
            }
        }
    }

    /**
     * Decodes a KTX2 file and returns the decoded data, without uploading it to a texture.
     * Kept separate from _uploadAsync so consumers that build their own texture (2D array textures, for eg)
     * can reuse the worker pool, decoder module and url configuration handled here.
     * @param data defines the KTX2 file content
     * @param options defines the options to use when decoding
     * @param transferData defines whether nothing else holds data, so a worker can get its buffer instead of a copy
     * @returns a promise resolved with the decoded data
     * @internal
     */
    public async _decodeAsync(data: ArrayBufferView, options?: IKTX2DecoderOptions, transferData = false): Promise<IDecodedData> {
        const caps = this._engine.getCaps();

        const compressedTexturesCaps: ICompressedFormatCapabilities = {
            astc: !!caps.astc,
            bptc: !!caps.bptc,
            s3tc: !!caps.s3tc,
            pvrtc: !!caps.pvrtc,
            etc2: !!caps.etc2,
            etc1: !!caps.etc1,
        };

        if (KhronosTextureContainer2._WorkerPoolPromise) {
            const workerPool = await KhronosTextureContainer2._WorkerPoolPromise;
            return await new Promise((resolve, reject) => {
                workerPool.push((worker, onComplete) => {
                    const onError = (error: ErrorEvent) => {
                        worker.removeEventListener("error", onError);
                        worker.removeEventListener("message", onMessage);
                        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                        reject(error);
                        onComplete();
                    };

                    const onMessage = (message: MessageEvent) => {
                        if (message.data.action === "decoded") {
                            worker.removeEventListener("error", onError);
                            worker.removeEventListener("message", onMessage);
                            if (!message.data.success) {
                                // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                                reject({ message: message.data.msg });
                            } else {
                                resolve(message.data.decodedData);
                            }
                            onComplete();
                        }
                    };

                    worker.addEventListener("error", onError);
                    worker.addEventListener("message", onMessage);
                    worker.postMessage({ action: "setDefaultDecoderOptions", options: KhronosTextureContainer2.DefaultDecoderOptions._getKTX2DecoderOptions() });

                    // a buffer that holds only data is transferred; otherwise the worker gets a copy
                    let workerData: Uint8Array;
                    if (transferData && data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
                        workerData = new Uint8Array(data.buffer);
                    } else {
                        workerData = new Uint8Array(data.byteLength);
                        workerData.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
                    }

                    worker.postMessage({ action: "decode", data: workerData, caps: compressedTexturesCaps, options }, [workerData.buffer]);
                });
            });
        } else if (KhronosTextureContainer2._DecoderModulePromise) {
            const decoder = await KhronosTextureContainer2._DecoderModulePromise;
            if (KhronosTextureContainer2.DefaultDecoderOptions.isDirty) {
                KhronosTextureContainer2._KTX2DecoderModule.KTX2Decoder.DefaultDecoderOptions = KhronosTextureContainer2.DefaultDecoderOptions._getKTX2DecoderOptions();
            }
            return await new Promise((resolve, reject) => {
                decoder
                    .decode(data, caps, options)
                    // eslint-disable-next-line github/no-then
                    .then((decodedData: IDecodedData) => {
                        resolve(decodedData);
                    })
                    // eslint-disable-next-line github/no-then
                    .catch((reason: any) => {
                        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
                        reject({ message: reason });
                    });
            });
        }

        throw new Error("KTX2 decoder module is not available");
    }

    protected _createTexture(data: IDecodedData, internalTexture: InternalTexture, options?: IKTX2DecoderOptions & IDecodedData): void {
        // The decoder can now return array textures (one mipmap entry per layer per level), but this
        // upload path is 2D only: it binds gl.TEXTURE_2D and walks mipmaps as if each entry were a
        // distinct level. Fail loudly rather than silently uploading layer data as mip levels.
        if ((data.layerCount ?? 1) > 1) {
            throw new Error("KTX2 container - array textures are not supported by this texture loader.");
        }

        const oglTexture2D = 3553; // gl.TEXTURE_2D

        this._engine._bindTextureDirectly(oglTexture2D, internalTexture);

        if (options) {
            // return back some information about the decoded data
            options.transcodedFormat = data.transcodedFormat;
            options.isInGammaSpace = data.isInGammaSpace;
            options.hasAlpha = data.hasAlpha;
            options.transcoderName = data.transcoderName;
        }

        let isUncompressedFormat = true;

        switch (data.transcodedFormat) {
            case 0x8058 /* RGBA8 */:
                internalTexture.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
                internalTexture.format = Constants.TEXTUREFORMAT_RGBA;
                break;
            case 0x8229 /* R8 */:
                internalTexture.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
                internalTexture.format = Constants.TEXTUREFORMAT_R;
                break;
            case 0x822b /* RG8 */:
                internalTexture.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
                internalTexture.format = Constants.TEXTUREFORMAT_RG;
                break;
            default:
                internalTexture.format = data.transcodedFormat;
                isUncompressedFormat = false;
                break;
        }

        internalTexture._gammaSpace = data.isInGammaSpace;
        internalTexture.generateMipMaps = data.mipmaps.length > 1;
        internalTexture.width = data.mipmaps[0].width;
        internalTexture.height = data.mipmaps[0].height;

        if (data.errors) {
            throw new Error("KTX2 container - could not transcode the data. " + data.errors);
        }

        for (let t = 0; t < data.mipmaps.length; ++t) {
            const mipmap = data.mipmaps[t];

            if (!mipmap || !mipmap.data) {
                throw new Error("KTX2 container - could not transcode one of the image");
            }

            if (isUncompressedFormat) {
                // uncompressed RGBA / R8 / RG8
                internalTexture.width = mipmap.width; // need to set width/height so that the call to _uploadDataToTextureDirectly uses the right dimensions
                internalTexture.height = mipmap.height;

                this._engine._uploadDataToTextureDirectly(internalTexture, mipmap.data, 0, t, undefined, true);
            } else {
                this._engine._uploadCompressedDataToTextureDirectly(internalTexture, data.transcodedFormat, mipmap.width, mipmap.height, mipmap.data, 0, t);
            }
        }

        // the uncompressed uploads above leave the size of the last level, the texture has the size of the first one
        internalTexture.width = data.mipmaps[0].width;
        internalTexture.height = data.mipmaps[0].height;

        internalTexture._extension = ".ktx2";
        internalTexture.isReady = true;

        this._engine._bindTextureDirectly(oglTexture2D, null);
    }

    /**
     * Reads the levels of a KTX2 file whose vkFormat the engine uploads as stored, without the decoder, and checks that the engine of
     * the texture can upload and sample them. Only the first level is kept if the texture has no mipmaps.
     * @param data defines the KTX2 file content
     * @param texture defines the texture the levels are for
     * @param faceCount defines the number of faces of the texture: 1 for a 2D texture, 6 for a cube texture
     * @returns the levels, or null if the file needs the decoder: its vkFormat is VK_FORMAT_UNDEFINED (Basis Universal) or its levels are supercompressed
     * @internal
     */
    public static _ReadRawData(data: ArrayBufferView, texture: InternalTexture, faceCount: number): Nullable<IKTX2RawData> {
        // a file too short to tell is left to the decoder, which reports it
        if (data.byteLength < 48) {
            return null;
        }
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const vkFormat = view.getUint32(12, true);
        const supercompressionScheme = view.getUint32(44, true);
        if (vkFormat === 0 || supercompressionScheme !== 0) {
            return null;
        }

        const headerByteLength = 80;
        if (data.byteLength < headerByteLength) {
            throw new Error(`KTX2 container - the file is too short (${data.byteLength} bytes) for a header.`);
        }

        const engine = texture.getEngine();
        const caps = engine.getCaps();
        const format = RawFormats[vkFormat];
        if (!format) {
            throw new Error(`KTX2 container - vkFormat ${vkFormat} is not supported.`);
        }
        if (format.cap && !caps[format.cap]) {
            throw new Error(`KTX2 container - vkFormat ${vkFormat} needs the "${format.cap}" capability, which the engine does not have.`);
        }

        const width = view.getUint32(20, true);
        const height = view.getUint32(24, true);
        const depth = view.getUint32(28, true);
        const layerCount = view.getUint32(32, true);
        const fileFaceCount = view.getUint32(36, true);
        // a layer count of 1 is an array texture of one layer
        if (width === 0 || height === 0 || depth !== 0 || layerCount !== 0 || fileFaceCount !== faceCount) {
            throw new Error(
                `KTX2 container - expected a ${faceCount === 6 ? "cube" : "2D"} texture, not ${width}x${height}x${depth} with ${layerCount} layers and ${fileFaceCount} faces.`
            );
        }
        const maxSize = faceCount === 6 ? caps.maxCubemapTextureSize : caps.maxTextureSize;
        if (faceCount === 6 && width !== height) {
            throw new Error(`KTX2 container - the faces of a cube texture must be square, not ${width}x${height}.`);
        }
        if (width > maxSize || height > maxSize) {
            throw new Error(`KTX2 container - a ${width}x${height} texture is larger than the ${maxSize} pixels the device supports.`);
        }
        // the first level of a block compressed texture is a whole number of blocks
        if (format.compressed && (width % 4 !== 0 || height % 4 !== 0)) {
            throw new Error(`KTX2 container - the size of a block compressed texture must be a multiple of 4, not ${width}x${height}.`);
        }

        const levelCount = Math.max(1, view.getUint32(40, true));
        const fullChainLevelCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
        if (levelCount > fullChainLevelCount) {
            throw new Error(`KTX2 container - a ${width}x${height} texture has at most ${fullChainLevelCount} levels, not ${levelCount}.`);
        }
        // a texture with mipmaps has storage for the full chain: missing levels would be undefined. Without mipmaps, only the first level is used
        if (texture.generateMipMaps && levelCount !== 1 && levelCount !== fullChainLevelCount) {
            throw new Error(
                `KTX2 container - a ${width}x${height} texture with mipmaps needs 1 level or ${fullChainLevelCount} levels, not ${levelCount}. Load it without mipmaps to use its first level.`
            );
        }
        const indexByteLength = headerByteLength + levelCount * 24;
        if (data.byteLength < indexByteLength) {
            throw new Error(`KTX2 container - the file is too short (${data.byteLength} bytes) for the index of ${levelCount} levels.`);
        }

        const readUint64 = (byteOffset: number) => view.getUint32(byteOffset, true) + view.getUint32(byteOffset + 4, true) * 0x100000000;
        // the byte ranges a level can't overlap: the header and the level index, the data format descriptor, the key/value data, the
        // supercompression global data, then each level read before it
        const ranges = [
            [0, indexByteLength],
            [view.getUint32(48, true), view.getUint32(48, true) + view.getUint32(52, true)],
            [view.getUint32(56, true), view.getUint32(56, true) + view.getUint32(60, true)],
            [readUint64(64), readUint64(64) + readUint64(72)],
        ];
        const levels: ArrayBufferView[][] = [];
        for (let level = 0; level < levelCount; level++) {
            const levelWidth = Math.max(1, width >> level);
            const levelHeight = Math.max(1, height >> level);
            const imageByteLength = format.compressed ? Math.ceil(levelWidth / 4) * Math.ceil(levelHeight / 4) * format.byteLength : levelWidth * levelHeight * format.byteLength;
            const levelByteOffset = readUint64(headerByteLength + level * 24);
            const levelByteLength = readUint64(headerByteLength + level * 24 + 8);
            if (levelByteLength !== imageByteLength * faceCount || levelByteOffset + levelByteLength > data.byteLength) {
                throw new Error(
                    `KTX2 container - level ${level} has ${levelByteLength} bytes at offset ${levelByteOffset} of a ${data.byteLength} bytes file, and needs ${imageByteLength * faceCount} bytes.`
                );
            }
            const levelByteEnd = levelByteOffset + levelByteLength;
            if (ranges.some(([start, end]) => levelByteOffset < end && start < levelByteEnd)) {
                throw new Error(
                    `KTX2 container - level ${level}, at bytes ${levelByteOffset} to ${levelByteEnd}, overlaps the header, the level index, the other data of the file or another level.`
                );
            }
            ranges.push([levelByteOffset, levelByteEnd]);
            const images: ArrayBufferView[] = [];
            for (let face = 0; face < faceCount; face++) {
                images.push(ToTypedView(new Uint8Array(data.buffer, data.byteOffset + levelByteOffset + face * imageByteLength, imageByteLength), format));
            }
            levels.push(images);
        }

        // without mipmaps, the texture has the first level only
        if (!texture.generateMipMaps) {
            levels.length = 1;
        }

        // WebGL 1 samples a texture with mipmaps only if its size is a power of two
        if (levels.length > 1 && !engine.isWebGPU && engine.version < 2 && !(IsPowerOfTwo(width) && IsPowerOfTwo(height))) {
            throw new Error(`KTX2 container - WebGL 1 can't sample the mipmaps of a ${width}x${height} texture, whose size is not a power of two. Load it without mipmaps.`);
        }

        if (
            engine.isWebGPU &&
            format.format === Constants.TEXTUREFORMAT_COMPRESSED_RGB_S3TC_DXT1 &&
            levels.some((images, level) => images.some((image) => HasTransparentBC1Texels(image, Math.max(1, width >> level), Math.max(1, height >> level))))
        ) {
            throw new Error(`KTX2 container - vkFormat ${vkFormat} has opaque black texels that WebGPU would draw transparent. Store the texture as BC1 RGBA instead.`);
        }

        // as for raw textures, a format the device can't filter is sampled with the nearest texel
        const filterable =
            format.compressed ||
            (format.type === Constants.TEXTURETYPE_FLOAT
                ? caps.textureFloatLinearFiltering
                : format.type === Constants.TEXTURETYPE_HALF_FLOAT
                  ? caps.textureHalfFloatLinearFiltering
                  : true);
        let samplingMode: Nullable<number> = null;
        if (!filterable) {
            samplingMode = levels.length > 1 ? Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST : Constants.TEXTURE_NEAREST_NEAREST;
            Logger.Warn(`KTX2 container - the device can't filter vkFormat ${vkFormat}: the texture is sampled with the nearest texel.`);
        }

        return { format, width, height, levels, samplingMode };
    }

    /**
     * Uploads the levels of a KTX2 file read by _ReadRawData to a texture, and sets the format, type, color space and mipmaps of the texture from them.
     * The texture must be bound if the engine needs it.
     * @param texture defines the texture to upload the levels to
     * @param data defines the levels to upload
     * @internal
     */
    public static _UploadRawData(texture: InternalTexture, data: IKTX2RawData): void {
        const engine = texture.getEngine();
        const format = data.format;

        texture.format = format.format;
        texture.type = format.type;
        texture._gammaSpace = format.srgb;
        texture.generateMipMaps = data.levels.length > 1;
        // a block compressed texture allocates the storage of its mipmaps from the size of the texture
        texture.width = data.width;
        texture.height = data.height;

        for (let level = 0; level < data.levels.length; level++) {
            const width = Math.max(1, data.width >> level);
            const height = Math.max(1, data.height >> level);
            for (let face = 0; face < data.levels[level].length; face++) {
                const image = data.levels[level][face];
                if (format.compressed) {
                    engine._uploadCompressedDataToTextureDirectly(texture, format.format, width, height, image, face, level);
                } else {
                    // the size of an uncompressed upload is the size of the texture
                    texture.width = width;
                    texture.height = height;
                    engine._uploadDataToTextureDirectly(texture, image, face, level, undefined, true);
                }
            }
        }

        texture.width = data.width;
        texture.height = data.height;
        // a rebuild after a context loss loads the texture again with the KTX2 loader, whatever its url
        texture._extension = ".ktx2";
    }

    /**
     * Checks if the given data starts with a KTX2 file identifier.
     * @param data the data to check
     * @returns true if the data is a KTX2 file or false otherwise
     */
    public static IsValid(data: ArrayBufferView): boolean {
        if (data.byteLength >= 12) {
            // '«', 'K', 'T', 'X', ' ', '2', '0', '»', '\r', '\n', '\x1A', '\n'
            const identifier = new Uint8Array(data.buffer, data.byteOffset, 12);
            if (
                identifier[0] === 0xab &&
                identifier[1] === 0x4b &&
                identifier[2] === 0x54 &&
                identifier[3] === 0x58 &&
                identifier[4] === 0x20 &&
                identifier[5] === 0x32 &&
                identifier[6] === 0x30 &&
                identifier[7] === 0xbb &&
                identifier[8] === 0x0d &&
                identifier[9] === 0x0a &&
                identifier[10] === 0x1a &&
                identifier[11] === 0x0a
            ) {
                return true;
            }
        }

        return false;
    }
}
