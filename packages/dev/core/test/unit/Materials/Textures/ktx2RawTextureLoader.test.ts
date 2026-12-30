import { afterEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { _KTXTextureLoader } from "core/Materials/Textures/Loaders/ktxTextureLoader";
import { KhronosTextureContainer2 } from "core/Misc/khronosTextureContainer2";
import { WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { ThinEngine } from "core/Engines/thinEngine";
import { CubeMapToSphericalPolynomialTools } from "core/Misc/HighDynamicRange/cubemapToSphericalPolynomial";
import { CubeTexture } from "core/Materials/Textures/cubeTexture";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { Scene } from "core/scene";
import { Logger } from "core/Misc/logger";

const KTX2_IDENTIFIER = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];

const VK_FORMAT_R8G8B8A8_UNORM = 37;
const VK_FORMAT_R8G8B8A8_SRGB = 43;
const VK_FORMAT_R16G16B16A16_SFLOAT = 97;
const VK_FORMAT_R32G32B32A32_SFLOAT = 109;
const VK_FORMAT_BC1_RGB_UNORM_BLOCK = 131;
const VK_FORMAT_BC5_UNORM_BLOCK = 141;
const VK_FORMAT_BC6H_UFLOAT_BLOCK = 143;
const VK_FORMAT_BC7_UNORM_BLOCK = 145;
const VK_FORMAT_BC7_SRGB_BLOCK = 146;
const VK_FORMAT_ASTC_4x4_UNORM_BLOCK = 157;

interface IKtx2Options {
    vkFormat: number;
    width: number;
    height: number;
    /** The data of each level, first level first, with all its faces */
    levels: Uint8Array[];
    faceCount?: number;
    layerCount?: number;
    depth?: number;
    supercompressionScheme?: number;
    /** The level count of the header, if not the number of levels */
    levelCount?: number;
    /** Stores the levels last level first, as KTX2 writers usually do */
    smallestLevelFirst?: boolean;
}

/**
 * Writes a KTX2 file without a data format descriptor, which the loader does not read for formats it uploads as stored.
 * @param options the content of the file
 * @returns the bytes of the file
 */
function createKtx2(options: IKtx2Options): Uint8Array {
    const { vkFormat, width, height, levels, faceCount = 1, layerCount = 0, depth = 0, supercompressionScheme = 0 } = options;
    const indexEnd = 80 + levels.length * 24;
    const data = new Uint8Array(indexEnd + levels.reduce((total, level) => total + level.byteLength, 0));
    const view = new DataView(data.buffer);
    data.set(KTX2_IDENTIFIER);
    view.setUint32(12, vkFormat, true);
    view.setUint32(16, 1, true); // typeSize
    view.setUint32(20, width, true);
    view.setUint32(24, height, true);
    view.setUint32(28, depth, true);
    view.setUint32(32, layerCount, true);
    view.setUint32(36, faceCount, true);
    view.setUint32(40, options.levelCount ?? levels.length, true);
    view.setUint32(44, supercompressionScheme, true);

    const order = levels.map((_, level) => level);
    if (options.smallestLevelFirst) {
        order.reverse();
    }
    let offset = indexEnd;
    for (const level of order) {
        view.setUint32(80 + level * 24, offset, true); // byteOffset
        view.setUint32(80 + level * 24 + 8, levels[level].byteLength, true); // byteLength
        view.setUint32(80 + level * 24 + 16, levels[level].byteLength, true); // uncompressedByteLength
        data.set(levels[level], offset);
        offset += levels[level].byteLength;
    }
    return data;
}

/**
 * @param byteLength the length of the level
 * @param seed a value that makes the bytes of the level different from those of the other levels
 * @returns the bytes of a level
 */
const level = (byteLength: number, seed: number) => Uint8Array.from({ length: byteLength }, (_, i) => (i * 7 + seed * 31) & 0xff);

/**
 * @param file a KTX2 file
 * @param values the 32-bit values to write, by byte offset
 * @returns a copy of the file with the values written
 */
const patch = (file: Uint8Array, values: Array<[number, number]>) => {
    const copy = file.slice();
    const view = new DataView(copy.buffer);
    for (const [byteOffset, value] of values) {
        view.setUint32(byteOffset, value, true);
    }
    return copy;
};

// a single-level 8x8 RGBA8 texture: the header, the index of one level, then the 256 bytes of the level at byte 104
const rgba8File = () => createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 8, height: 8, levels: [level(256, 1)] });
// a 2x2 RGBA8 texture with its 2 levels: the index ends at byte 128, the first level is at byte 128 and the second at byte 144
const rgba8ChainFile = () => createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 2, height: 2, levels: [level(16, 1), level(4, 2)] });

// a full chain of an 8x8 BC7 texture: 2x2 blocks, then one block for each of the 4x4, 2x2 and 1x1 levels
const bc7Levels = () => [level(64, 1), level(16, 2), level(16, 3), level(16, 4)];

interface ILoadResult {
    width: number;
    height: number;
    loadMipmap: boolean;
    isCompressed: boolean;
    loadFailed: boolean;
}

describe("KTX2 textures uploaded as stored", () => {
    let engine: NullEngine;

    afterEach(() => {
        KhronosTextureContainer2.WorkerPool = undefined;
        (KhronosTextureContainer2 as any)._WorkerPoolPromise = undefined;
        (KhronosTextureContainer2 as any)._DecoderModulePromise = undefined;
        engine?.dispose();
        vi.restoreAllMocks();
    });

    // A decoder that fails each file: a file loads only if it does not need the decoder
    const failingDecoder = () => {
        const decodes: number[] = [];
        const worker = {
            listener: null as null | ((event: any) => void),
            addEventListener(type: string, listener: (event: any) => void) {
                if (type === "message") {
                    this.listener = listener;
                }
            },
            removeEventListener() {},
            postMessage(message: any) {
                if (message.action === "decode") {
                    decodes.push(message.data.byteLength);
                    queueMicrotask(() => this.listener?.({ data: { action: "decoded", success: false, msg: "no decoder in this test" } }));
                }
            },
        };
        KhronosTextureContainer2.WorkerPool = { push: (task: (worker: any, onComplete: () => void) => void) => task(worker, () => {}) } as any;
        return decodes;
    };

    const setup = (caps: Record<string, unknown> = {}) => {
        engine = new NullEngine();
        Object.assign(engine.getCaps(), { bptc: true, rgtc: true, s3tc: true, textureHalfFloat: true, textureFloat: true }, caps);
        const compressedUploads: Array<{ format: number; width: number; height: number; data: number[]; face: number; lod: number }> = [];
        const uploads: Array<{ width: number; height: number; data: number[]; face: number; lod: number; view: string }> = [];
        vi.spyOn(engine, "_uploadCompressedDataToTextureDirectly").mockImplementation((_texture, format, width, height, data, face = 0, lod = 0) => {
            compressedUploads.push({ format, width, height, data: Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), face, lod });
        });
        vi.spyOn(engine, "_uploadDataToTextureDirectly").mockImplementation((texture, data, face = 0, lod = 0) => {
            uploads.push({
                width: texture.width,
                height: texture.height,
                data: Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)),
                face,
                lod,
                view: data.constructor.name,
            });
        });
        const decodes = failingDecoder();
        const warnings: string[] = [];
        vi.spyOn(Logger, "Warn").mockImplementation((message) => {
            warnings.push(String(message));
        });
        return { compressedUploads, uploads, decodes, warnings };
    };

    // Loads a KTX2 file as the engine does: the texture has the mipmaps and sampling mode it asks for, the loader calls back once,
    // the engine reads the sampling mode of the texture, and it runs the upload it is given
    const load = async (data: Uint8Array, generateMipMaps = true, options?: object) => {
        const texture = new InternalTexture(engine, InternalTextureSource.Url);
        texture.generateMipMaps = generateMipMaps;
        texture.samplingMode = Constants.TEXTURE_TRILINEAR_SAMPLINGMODE;
        let samplingMode = -1;
        const result = await new Promise<ILoadResult>((resolve) => {
            new _KTXTextureLoader().loadData(
                data,
                texture,
                (width, height, loadMipmap, isCompressed, done, loadFailed) => {
                    samplingMode = texture.samplingMode;
                    if (!loadFailed) {
                        done();
                    }
                    resolve({ width, height, loadMipmap, isCompressed, loadFailed: !!loadFailed });
                },
                options
            );
        });
        return { texture, result, samplingMode };
    };

    it("uploads every level of a BC7 texture as stored, without the decoder", async () => {
        const { compressedUploads, uploads, decodes } = setup();
        const levels = bc7Levels();

        const { texture, result } = await load(createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels }));

        expect(result).toEqual({ width: 8, height: 8, loadMipmap: true, isCompressed: true, loadFailed: false });
        expect(compressedUploads).toEqual([
            { format: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM, width: 8, height: 8, data: Array.from(levels[0]), face: 0, lod: 0 },
            { format: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM, width: 4, height: 4, data: Array.from(levels[1]), face: 0, lod: 1 },
            { format: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM, width: 2, height: 2, data: Array.from(levels[2]), face: 0, lod: 2 },
            { format: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM, width: 1, height: 1, data: Array.from(levels[3]), face: 0, lod: 3 },
        ]);
        expect(uploads).toEqual([]);
        expect(decodes).toEqual([]);
        expect(texture.format).toBe(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM);
        expect(texture.generateMipMaps).toBe(true);
        expect(texture._gammaSpace).toBe(false);
        expect(texture.width).toBe(8);
        expect(texture.height).toBe(8);
    });

    it("reads each level from its offset, whatever order the levels are stored in", async () => {
        const { compressedUploads } = setup();
        const levels = bc7Levels();

        await load(createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels, smallestLevelFirst: true }));

        expect(compressedUploads.map((upload) => upload.data)).toEqual(levels.map((level) => Array.from(level)));
    });

    it("gives an sRGB format the format of its linear counterpart, in gamma space", async () => {
        const { compressedUploads, uploads } = setup();

        const bc7 = await load(createKtx2({ vkFormat: VK_FORMAT_BC7_SRGB_BLOCK, width: 4, height: 4, levels: [level(16, 1)] }));
        const rgba8 = await load(createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_SRGB, width: 1, height: 1, levels: [level(4, 1)] }));

        expect(compressedUploads.map((upload) => upload.format)).toEqual([Constants.TEXTUREFORMAT_COMPRESSED_RGBA_BPTC_UNORM]);
        expect(bc7.texture._gammaSpace).toBe(true);
        expect(uploads.length).toBe(1);
        expect(rgba8.texture.format).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect(rgba8.texture.type).toBe(Constants.TEXTURETYPE_UNSIGNED_BYTE);
        expect(rgba8.texture._gammaSpace).toBe(true);
    });

    it("loads a single level texture without mipmaps", async () => {
        const { compressedUploads } = setup();

        const { texture, result } = await load(createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels: [level(64, 1)] }));

        expect(result.loadMipmap).toBe(false);
        expect(texture.generateMipMaps).toBe(false);
        expect(compressedUploads.length).toBe(1);
    });

    it("uploads only the first level of a texture without mipmaps, and leaves it without mipmaps", async () => {
        const { compressedUploads } = setup();
        const levels = bc7Levels();

        const { texture, result } = await load(createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels }), false);

        expect(result.loadMipmap).toBe(false);
        expect(compressedUploads.map((upload) => [upload.lod, upload.data])).toEqual([[0, Array.from(levels[0])]]);
        expect(texture.generateMipMaps).toBe(false);
    });

    it.each([
        ["RGBA32F", VK_FORMAT_R32G32B32A32_SFLOAT, 16, { textureFloatLinearFiltering: false }],
        ["RGBA16F", VK_FORMAT_R16G16B16A16_SFLOAT, 8, { textureHalfFloatLinearFiltering: false }],
    ])("samples %s with the nearest texel when the device can't filter it, as raw textures do", async (_, vkFormat, texelByteLength, caps) => {
        const { uploads, warnings } = setup({ textureFloatLinearFiltering: true, textureHalfFloatLinearFiltering: true, ...caps });

        const mipmapped = await load(createKtx2({ vkFormat, width: 2, height: 2, levels: [level(4 * texelByteLength, 1), level(texelByteLength, 2)] }));
        const single = await load(createKtx2({ vkFormat, width: 2, height: 2, levels: [level(4 * texelByteLength, 1)] }));

        // the sampling mode the engine sets the texture up with
        expect(mipmapped.samplingMode).toBe(Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST);
        expect(single.samplingMode).toBe(Constants.TEXTURE_NEAREST_NEAREST);
        expect(uploads.length).toBe(3);
        expect(warnings).toEqual([expect.stringContaining("can't filter"), expect.stringContaining("can't filter")]);
    });

    it("keeps the sampling mode of float textures the device can filter", async () => {
        const { warnings } = setup({ textureFloatLinearFiltering: true, textureHalfFloatLinearFiltering: true });

        const rgba32f = await load(createKtx2({ vkFormat: VK_FORMAT_R32G32B32A32_SFLOAT, width: 1, height: 1, levels: [level(16, 1)] }));
        const rgba16f = await load(createKtx2({ vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT, width: 1, height: 1, levels: [level(8, 1)] }));

        expect([rgba32f.samplingMode, rgba16f.samplingMode]).toEqual([Constants.TEXTURE_TRILINEAR_SAMPLINGMODE, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE]);
        expect(warnings).toEqual([]);
    });

    it("fails a BC1 RGB texture on WebGPU only if it has texels that WebGPU would draw transparent", async () => {
        // the first color of a three-color block is not greater than its second, and its texels of index 3 are opaque black in BC1 RGB
        const threeColorBlock = Uint8Array.from([0x00, 0x00, 0xff, 0xff, 0x03, 0x00, 0x00, 0x00]);
        const threeColorBlockWithoutIndex3 = Uint8Array.from([0x00, 0x00, 0xff, 0xff, 0x02, 0x00, 0x00, 0x00]);
        const fourColorBlock = Uint8Array.from([0xff, 0xff, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff]);
        const bc1 = (block: Uint8Array) => createKtx2({ vkFormat: VK_FORMAT_BC1_RGB_UNORM_BLOCK, width: 4, height: 4, levels: [block] });

        // WebGL has an opaque BC1 RGB format
        setup();
        expect((await load(bc1(threeColorBlock))).result.loadFailed).toBe(false);
        engine.dispose();

        const { compressedUploads, warnings } = setup();
        Object.defineProperty(engine, "isWebGPU", { value: true });
        expect((await load(bc1(threeColorBlock))).result.loadFailed).toBe(true);
        expect((await load(bc1(threeColorBlockWithoutIndex3))).result.loadFailed).toBe(false);
        expect((await load(bc1(fourColorBlock))).result.loadFailed).toBe(false);
        expect(compressedUploads.map((upload) => upload.data)).toEqual([Array.from(threeColorBlockWithoutIndex3), Array.from(fourColorBlock)]);
        expect(warnings).toEqual([expect.stringContaining("transparent")]);
    });

    it("reports the format of the levels in the loader options as the decoder does, with no transcoder", async () => {
        setup();
        const rgba8Options = { transcodedFormat: 0, isInGammaSpace: false, hasAlpha: false, transcoderName: "a previous load" };
        const bc5Options = {};

        await load(createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_SRGB, width: 1, height: 1, levels: [level(4, 1)] }), true, rgba8Options);
        await load(createKtx2({ vkFormat: VK_FORMAT_BC5_UNORM_BLOCK, width: 4, height: 4, levels: [level(16, 1)] }), true, bc5Options);

        expect(rgba8Options).toEqual({ transcodedFormat: 0x8058, isInGammaSpace: true, hasAlpha: true, transcoderName: "none" });
        expect(bc5Options).toEqual({ transcodedFormat: Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2, isInGammaSpace: false, hasAlpha: false, transcoderName: "none" });
    });

    it("fails a mipmapped texture whose size is not a power of two on WebGL 1, which can't sample it", async () => {
        // a 12x8 BC7 texture with its full chain: 3x2 blocks, then 2x1 blocks, then one block for each of the 3x2 and 1x1 levels
        const file = createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 12, height: 8, levels: [level(96, 1), level(32, 2), level(16, 3), level(16, 4)] });

        // the null engine is a WebGL 1 engine
        const { compressedUploads, warnings } = setup();
        expect(engine.version).toBe(1);
        expect((await load(file)).result.loadFailed).toBe(true);
        expect(warnings).toEqual([expect.stringContaining("not a power of two")]);
        expect(compressedUploads).toEqual([]);
        // without mipmaps, it samples the first level
        expect((await load(file, false)).result.loadFailed).toBe(false);
        engine.dispose();

        const webGL2 = setup();
        Object.defineProperty(engine, "version", { value: 2 });
        expect((await load(file)).result.loadFailed).toBe(false);
        expect(webGL2.compressedUploads.length).toBe(4);
    });

    it("uploads the first level of a partial mip chain when the texture has no mipmaps, and still checks the other levels", async () => {
        const { uploads, warnings } = setup();
        // an 8x8 RGBA8 texture with 2 of its 4 levels
        const partial = createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 8, height: 8, levels: [level(256, 1), level(64, 2)] });

        const { texture, result } = await load(partial, false);

        expect(result).toEqual({ width: 8, height: 8, loadMipmap: false, isCompressed: true, loadFailed: false });
        expect(uploads.map((upload) => [upload.lod, upload.data])).toEqual([[0, Array.from(level(256, 1))]]);
        expect(texture.generateMipMaps).toBe(false);
        expect(warnings).toEqual([]);

        // with mipmaps, the texture needs the full chain
        expect((await load(partial)).result.loadFailed).toBe(true);
        // the levels that are not uploaded must still be in the file, and the chain can't be longer than the full one
        expect((await load(partial.subarray(0, partial.byteLength - 1), false)).result.loadFailed).toBe(true);
        const tooLong = createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 2, height: 2, levels: [level(16, 1), level(4, 2), level(4, 3)] });
        expect((await load(tooLong, false)).result.loadFailed).toBe(true);
        expect(uploads.length).toBe(1);
    });

    it("loads a file whose data format descriptor is outside its levels", async () => {
        const { uploads } = setup();
        // 44 bytes of data format descriptor after the level
        const file = new Uint8Array(rgba8File().byteLength + 44);
        file.set(rgba8File());

        const { result } = await load(
            patch(file, [
                [48, 360],
                [52, 44],
            ])
        );

        expect(result.loadFailed).toBe(false);
        expect(uploads.length).toBe(1);
    });

    it("checks only the texels within each level of a BC1 RGB texture on WebGPU, not the padding of the blocks of small levels", async () => {
        // a four-color block for the 4x4 level of a 4x4 texture, then a block for each of its 2x2 and 1x1 levels
        const fourColorBlock = Uint8Array.from([0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
        // three-color blocks: index 3 only outside the 2x2 texels at the top left, then at texel (1, 1), then at texel (0, 0)
        const indices3InPadding = Uint8Array.from([0x00, 0x00, 0xff, 0xff, 0x30, 0x30, 0xff, 0xff]);
        const index3In2x2 = Uint8Array.from([0x00, 0x00, 0xff, 0xff, 0x00, 0x0c, 0x00, 0x00]);
        const index3In1x1 = Uint8Array.from([0x00, 0x00, 0xff, 0xff, 0x03, 0x00, 0x00, 0x00]);
        const bc1 = (secondLevel: Uint8Array, lastLevel: Uint8Array) =>
            createKtx2({ vkFormat: VK_FORMAT_BC1_RGB_UNORM_BLOCK, width: 4, height: 4, levels: [fourColorBlock, secondLevel, lastLevel] });
        const { warnings } = setup();
        Object.defineProperty(engine, "isWebGPU", { value: true });

        expect((await load(bc1(indices3InPadding, indices3InPadding))).result.loadFailed).toBe(false);
        expect((await load(bc1(index3In2x2, indices3InPadding))).result.loadFailed).toBe(true);
        expect((await load(bc1(indices3InPadding, index3In1x1))).result.loadFailed).toBe(true);
        expect(warnings).toEqual([expect.stringContaining("transparent"), expect.stringContaining("transparent")]);
    });

    it("checks only the texels within the level in the blocks of the last column and row of a BC1 RGB level on WebGPU", async () => {
        const fourColorBlock = [0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        // a three-color block with index 3 at the texels given as [column, row], and 0 elsewhere
        const threeColorBlock = (...texels: number[][]) => {
            const block = [0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00];
            for (const [column, row] of texels) {
                block[4 + row] |= 3 << (2 * column);
            }
            return block;
        };
        // a 12x8 texture with its full chain: 3x2 blocks, then the 6x4 level in 2 blocks whose second has 2 columns within the
        // level, then the 3x2 level in a block with 3 columns and 2 rows within it, then the 1x1 level
        const bc1 = (secondLevel: number[][], thirdLevel: number[]) =>
            createKtx2({
                vkFormat: VK_FORMAT_BC1_RGB_UNORM_BLOCK,
                width: 12,
                height: 8,
                levels: [Uint8Array.from(Array(6).fill(fourColorBlock).flat()), Uint8Array.from(secondLevel.flat()), Uint8Array.from(thirdLevel), Uint8Array.from(fourColorBlock)],
            });
        setup();
        Object.defineProperty(engine, "isWebGPU", { value: true });

        // index 3 only past the right edge of the 6x4 level, and past the right and bottom edges of the 3x2 level
        expect((await load(bc1([fourColorBlock, threeColorBlock([2, 0], [3, 3])], threeColorBlock([3, 0], [0, 2], [2, 3])))).result.loadFailed).toBe(false);
        // index 3 within the level: in the first block, which is whole, then in the last column, then in the last row
        expect((await load(bc1([threeColorBlock([3, 0]), fourColorBlock], fourColorBlock))).result.loadFailed).toBe(true);
        expect((await load(bc1([fourColorBlock, threeColorBlock([1, 3])], fourColorBlock))).result.loadFailed).toBe(true);
        expect((await load(bc1([fourColorBlock, fourColorBlock], threeColorBlock([2, 1])))).result.loadFailed).toBe(true);
    });

    it("uploads BC5 with the RGTC2 format when the engine has the rgtc capability, and fails without it", async () => {
        const levels = [level(16, 1), level(16, 2), level(16, 3)];
        const file = createKtx2({ vkFormat: VK_FORMAT_BC5_UNORM_BLOCK, width: 4, height: 4, levels });

        const { compressedUploads } = setup();
        const { texture, result } = await load(file);
        expect(result.loadFailed).toBe(false);
        expect(texture.format).toBe(Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2);
        expect(compressedUploads.map((upload) => [upload.format, upload.width, upload.lod])).toEqual([
            [Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2, 4, 0],
            [Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2, 2, 1],
            [Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2, 1, 2],
        ]);
        engine.dispose();

        const withoutRGTC = setup({ rgtc: null });
        const failed = await load(file);
        expect(failed.result.loadFailed).toBe(true);
        expect(withoutRGTC.compressedUploads).toEqual([]);
        expect(withoutRGTC.decodes).toEqual([]);
        expect(withoutRGTC.warnings).toEqual([expect.stringContaining('needs the "rgtc" capability')]);
    });

    it("uploads each level of an RGBA16F texture as half floats with the size of the level, and keeps the size of the first level", async () => {
        const { uploads, compressedUploads } = setup();
        const levels = [level(4 * 2 * 8, 1), level(2 * 1 * 8, 2), level(1 * 1 * 8, 3)];

        const { texture, result } = await load(createKtx2({ vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT, width: 4, height: 2, levels }));

        expect(result).toEqual({ width: 4, height: 2, loadMipmap: true, isCompressed: true, loadFailed: false });
        expect(uploads).toEqual([
            { width: 4, height: 2, data: Array.from(levels[0]), face: 0, lod: 0, view: "Uint16Array" },
            { width: 2, height: 1, data: Array.from(levels[1]), face: 0, lod: 1, view: "Uint16Array" },
            { width: 1, height: 1, data: Array.from(levels[2]), face: 0, lod: 2, view: "Uint16Array" },
        ]);
        expect(compressedUploads).toEqual([]);
        expect(texture.format).toBe(Constants.TEXTUREFORMAT_RGBA);
        expect(texture.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
        expect(texture._gammaSpace).toBe(false);
        expect(texture.width).toBe(4);
        expect(texture.height).toBe(2);
    });

    it("uploads an RGBA32F texture as floats, from a copy when the file is not aligned for them", async () => {
        const { uploads } = setup();
        const file = createKtx2({ vkFormat: VK_FORMAT_R32G32B32A32_SFLOAT, width: 1, height: 1, levels: [level(16, 1)] });
        const unaligned = new Uint8Array(file.byteLength + 1);
        unaligned.set(file, 1);

        const { texture } = await load(unaligned.subarray(1));

        expect(uploads).toEqual([{ width: 1, height: 1, data: Array.from(level(16, 1)), face: 0, lod: 0, view: "Float32Array" }]);
        expect(texture.type).toBe(Constants.TEXTURETYPE_FLOAT);
    });

    it.each([
        ["a vkFormat it does not support", createKtx2({ vkFormat: VK_FORMAT_ASTC_4x4_UNORM_BLOCK, width: 4, height: 4, levels: [level(16, 1)] })],
        ["a block compressed size that is not a multiple of 4", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 6, height: 4, levels: [level(32, 1)] })],
        ["a partial mip chain", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels: bc7Levels().slice(0, 2) })],
        ["a level of the wrong length", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels: [level(48, 1)] })],
        ["a level past the end of the file", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels: [level(64, 1)] }).subarray(0, 120)],
        ["a header past the end of the file", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels: bc7Levels() }).subarray(0, 60)],
        ["a level index past the end of the file", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 8, height: 8, levels: bc7Levels() }).subarray(0, 100)],
        ["a cube texture", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 1, height: 1, faceCount: 6, levels: [level(24, 1)] })],
        ["an array texture", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 1, height: 1, layerCount: 2, levels: [level(8, 1)] })],
        ["an array texture of one layer", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 1, height: 1, layerCount: 1, levels: [level(4, 1)] })],
        ["a level over the header", patch(rgba8File(), [[80, 0]])],
        ["a level over the level index", patch(rgba8File(), [[80, 100]])],
        // the data format descriptor and the key/value data, at the byte offset and length their header fields give
        [
            "a level over the data format descriptor",
            patch(rgba8File(), [
                [48, 104],
                [52, 44],
            ]),
        ],
        [
            "a level over the key/value data",
            patch(rgba8File(), [
                [56, 300],
                [60, 16],
            ]),
        ],
        ["levels over each other", patch(rgba8ChainFile(), [[80 + 24, 128]])],
        ["a 3D texture", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 1, height: 1, depth: 2, levels: [level(8, 1)] })],
        // the null engine supports 512 pixels
        ["a size larger than the device supports", createKtx2({ vkFormat: VK_FORMAT_BC7_UNORM_BLOCK, width: 1024, height: 4, levels: [level(256 * 16, 1)] })],
    ])("fails a 2D texture with %s, without uploading or decoding it", async (_, file) => {
        const { compressedUploads, uploads, decodes, warnings } = setup();

        const { result } = await load(file);

        expect(result.loadFailed).toBe(true);
        expect(compressedUploads).toEqual([]);
        expect(uploads).toEqual([]);
        expect(decodes).toEqual([]);
        expect(warnings.length).toBe(1);
    });

    it("leaves Basis Universal and supercompressed files to the decoder", async () => {
        const { compressedUploads, uploads } = setup();
        const uploadAsync = vi.spyOn(KhronosTextureContainer2.prototype, "_uploadAsync").mockResolvedValue();

        await load(createKtx2({ vkFormat: 0, width: 4, height: 4, levels: [level(16, 1)] }));
        await load(createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 1, height: 1, supercompressionScheme: 2, levels: [level(4, 1)] }));

        expect(uploadAsync).toHaveBeenCalledTimes(2);
        expect(compressedUploads).toEqual([]);
        expect(uploads).toEqual([]);
    });

    // the half float bits of an RGBA color, which half floats store exactly
    const halfColor = (color: number[]) => color.map((value) => (value === 0 ? 0 : ((Math.log2(value) + 15) << 10) | 0));
    // the RGBA16F bytes of a level of each face of a cube, with the color of each face
    const cubeLevel = (size: number, faceColors: number[][]) =>
        new Uint8Array(Uint16Array.from(faceColors.flatMap((color) => Array.from({ length: size * size }, () => halfColor(color)).flat())).buffer);
    // a 2x2 RGBA16F cube texture with 2 levels: the faces of the first level are white, the second level is black
    const cubeFile = () =>
        createKtx2({
            vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT,
            width: 2,
            height: 2,
            faceCount: 6,
            levels: [cubeLevel(2, Array(6).fill([1, 0.5, 0.25, 1])), cubeLevel(1, Array(6).fill([0, 0, 0, 1]))],
        });

    const loadCube = (data: Uint8Array, createPolynomials = false, { generateMipMaps = true, prefiltered = false } = {}) => {
        const texture = new InternalTexture(engine, InternalTextureSource.Cube);
        texture.isCube = true;
        texture.generateMipMaps = generateMipMaps;
        texture._isPrefiltered = prefiltered;
        const onLoad = vi.fn();
        const onError = vi.fn();
        new _KTXTextureLoader().loadCubeData(data, texture, createPolynomials, onLoad, onError);
        return { texture, onLoad, onError };
    };

    it("uploads the six faces of each level of a cube texture, and samples its mipmaps", () => {
        const { uploads, decodes } = setup();
        const setCubeMapTextureParams = vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
        const levels = [level(2 * 2 * 8 * 6, 1), level(8 * 6, 2)];

        const { texture, onLoad, onError } = loadCube(createKtx2({ vkFormat: VK_FORMAT_R16G16B16A16_SFLOAT, width: 2, height: 2, faceCount: 6, levels }));

        expect(onError).not.toHaveBeenCalled();
        expect(uploads.map((upload) => [upload.lod, upload.face, upload.width, upload.data.length])).toEqual([
            ...[0, 1, 2, 3, 4, 5].map((face) => [0, face, 2, 32]),
            ...[0, 1, 2, 3, 4, 5].map((face) => [1, face, 1, 8]),
        ]);
        // the faces are stored one after the other in each level
        expect(uploads[1].data).toEqual(Array.from(levels[0].subarray(32, 64)));
        expect(uploads[7].data).toEqual(Array.from(levels[1].subarray(8, 16)));
        expect(setCubeMapTextureParams).toHaveBeenCalledExactlyOnceWith(texture, true, 1);
        expect(decodes).toEqual([]);
        expect(texture.isReady).toBe(true);
        expect(texture.width).toBe(2);
        expect(texture.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
        expect(texture._sphericalPolynomial).toBe(null);
        expect(onLoad).toHaveBeenCalledExactlyOnceWith({ texture, width: 2, info: { sphericalPolynomial: null } });
    });

    it("computes the spherical polynomial of a cube texture from its first level when asked", () => {
        setup();
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
        const white = Float32Array.from({ length: 2 * 2 * 4 }, (_, i) => [1, 0.5, 0.25, 1][i % 4]);
        const expected = CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({
            size: 2,
            right: white,
            left: white,
            up: white,
            down: white,
            front: white,
            back: white,
            format: Constants.TEXTUREFORMAT_RGBA,
            type: Constants.TEXTURETYPE_FLOAT,
            gammaSpace: false,
        });

        const { texture, onLoad } = loadCube(cubeFile(), true);

        expect(texture._sphericalPolynomial).toEqual(expected);
        // the second level is black: a polynomial of it would be zero
        expect(expected.xx.x).not.toBe(0);
        expect(onLoad).toHaveBeenCalledExactlyOnceWith({ texture, width: 2, info: { sphericalPolynomial: expected } });
    });

    it("loads a block compressed cube texture without a spherical polynomial, as its texels can't be read", () => {
        const { compressedUploads } = setup();
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});

        const { texture, onError } = loadCube(createKtx2({ vkFormat: VK_FORMAT_BC6H_UFLOAT_BLOCK, width: 4, height: 4, faceCount: 6, levels: [level(16 * 6, 1)] }), true);

        expect(onError).not.toHaveBeenCalled();
        expect(compressedUploads.map((upload) => [upload.format, upload.face])).toEqual(
            [0, 1, 2, 3, 4, 5].map((face) => [Constants.TEXTUREFORMAT_COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT, face])
        );
        expect(texture._sphericalPolynomial).toBe(null);
        expect(texture.isReady).toBe(true);
    });

    it.each([
        ["Basis Universal", createKtx2({ vkFormat: 0, width: 4, height: 4, faceCount: 6, levels: [level(96, 1)] })],
        ["a 2D texture", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 1, height: 1, levels: [level(4, 1)] })],
        ["a partial mip chain", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 4, height: 4, faceCount: 6, levels: [level(64 * 6, 1), level(16 * 6, 2)] })],
        ["rectangular faces", createKtx2({ vkFormat: VK_FORMAT_R8G8B8A8_UNORM, width: 2, height: 1, faceCount: 6, levels: [level(2 * 4 * 6, 1)] })],
    ])("fails a cube texture with %s, without uploading or decoding it", (_, file) => {
        const { compressedUploads, uploads, decodes } = setup();

        const { texture, onLoad, onError } = loadCube(file);

        expect(onError).toHaveBeenCalledTimes(1);
        expect(onLoad).not.toHaveBeenCalled();
        expect(texture.isReady).toBe(false);
        expect(compressedUploads).toEqual([]);
        expect(uploads).toEqual([]);
        expect(decodes).toEqual([]);
    });

    it("fails a cube texture larger than the device supports, without uploading it", () => {
        const { uploads } = setup({ maxCubemapTextureSize: 1 });

        const { onLoad, onError } = loadCube(cubeFile());

        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("larger than the 1 pixels"), expect.any(Error));
        expect(onLoad).not.toHaveBeenCalled();
        expect(uploads).toEqual([]);
    });

    it("uploads only the first level of a cube texture without mipmaps, and leaves it without mipmaps", () => {
        const { uploads } = setup();
        const setCubeMapTextureParams = vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});

        const { texture, onError } = loadCube(cubeFile(), false, { generateMipMaps: false });

        expect(onError).not.toHaveBeenCalled();
        expect(uploads.map((upload) => [upload.lod, upload.face])).toEqual([0, 1, 2, 3, 4, 5].map((face) => [0, face]));
        expect(setCubeMapTextureParams).toHaveBeenCalledExactlyOnceWith(texture, false, 0);
        expect(texture.generateMipMaps).toBe(false);
    });

    it("samples a float cube texture with the nearest texel when the device can't filter it", () => {
        const file = createKtx2({ vkFormat: VK_FORMAT_R32G32B32A32_SFLOAT, width: 2, height: 2, faceCount: 6, levels: [level(2 * 2 * 16 * 6, 1), level(16 * 6, 2)] });
        const loadWith = (textureFloatLinearFiltering: boolean) => {
            setup({ textureFloatLinearFiltering });
            vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
            const updateTextureSamplingMode = vi.spyOn(engine, "updateTextureSamplingMode").mockImplementation(() => {});
            const { texture, onError } = loadCube(file);
            expect(onError).not.toHaveBeenCalled();
            const calls = updateTextureSamplingMode.mock.calls.map(([samplingMode, sampled]) => [samplingMode, sampled === texture]);
            engine.dispose();
            return calls;
        };

        // after the cube texture parameters, which filter linearly
        expect(loadWith(false)).toEqual([[Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST, true]]);
        expect(loadWith(true)).toEqual([]);
    });

    it("never reads back block compressed faces for the spherical polynomial", () => {
        setup();
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
        const convert = vi.spyOn(CubeMapToSphericalPolynomialTools, "ConvertCubeMapTextureToSphericalPolynomial").mockReturnValue(null);

        const { texture, onError } = loadCube(createKtx2({ vkFormat: VK_FORMAT_BC6H_UFLOAT_BLOCK, width: 4, height: 4, faceCount: 6, levels: [level(16 * 6, 1)] }));
        const environment = new BaseTexture(engine, texture);

        expect(onError).not.toHaveBeenCalled();
        expect(environment.sphericalPolynomial).toBe(null);
        expect(convert).not.toHaveBeenCalled();
    });

    it("fails a prefiltered cube texture on an engine without textureLOD, which it could only sample through DDS data", () => {
        const { uploads } = setup({ textureLOD: false });
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});

        const prefiltered = loadCube(cubeFile(), false, { prefiltered: true });
        expect(prefiltered.onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("textureLOD"), undefined);
        expect(prefiltered.onLoad).not.toHaveBeenCalled();
        expect(uploads).toEqual([]);

        // a cube texture that is not prefiltered samples its levels with or without explicit LODs
        const plain = loadCube(cubeFile());
        expect(plain.onError).not.toHaveBeenCalled();
        expect(plain.onLoad).toHaveBeenCalledTimes(1);
    });

    it("reports an upload that throws through onError, and the engine disposes the texture", async () => {
        setup({ textureLOD: true });
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
        const failure = new Error("the upload failed");
        vi.spyOn(engine, "_uploadDataToTextureDirectly").mockImplementation(() => {
            throw failure;
        });
        // the WebGL engine binds the cube texture before the loader uploads to it
        (engine as any)._gl = { TEXTURE_CUBE_MAP: 0x8513 };
        const scene = new Scene(engine);
        const onLoad = vi.fn();
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");

        let cube!: CubeTexture;
        const error = await new Promise<{ message?: string; exception: any }>((resolve) => {
            cube = new CubeTexture("environment", scene, {
                forcedExtension: ".ktx2",
                buffer: cubeFile(),
                onLoad,
                onError: (message, exception) => resolve({ message, exception }),
            });
        });

        expect(error.message).toContain("the upload failed");
        expect(error.exception).toBe(failure);
        expect(onLoad).not.toHaveBeenCalled();
        const texture = cube.getInternalTexture()!;
        expect(texture.isReady).toBe(false);
        expect(releaseTexture).toHaveBeenCalledExactlyOnceWith(texture);
        scene.dispose();
    });

    it("keeps a cube texture loaded from a buffer when an observer of its load throws, and lets the error of the observer through", async () => {
        setup({ textureLOD: true });
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
        // the WebGL engine binds the cube texture before the loader uploads to it
        (engine as any)._gl = { TEXTURE_CUBE_MAP: 0x8513 };
        const scene = new Scene(engine);
        const onError = vi.fn();
        const releaseTexture = vi.spyOn(engine, "_releaseTexture");
        const failure = new Error("the observer failed");

        // the error of the observer is an unhandled rejection: catch it here instead of in the test runner
        const runnerListeners = process.listeners("unhandledRejection");
        process.removeAllListeners("unhandledRejection");
        const unhandledRejections: unknown[] = [];
        process.on("unhandledRejection", (reason) => unhandledRejections.push(reason));
        try {
            const cube = new CubeTexture("environment", scene, { forcedExtension: ".ktx2", buffer: cubeFile(), onError });
            cube.onLoadObservable.add(() => {
                throw failure;
            });

            await vi.waitFor(() => expect(unhandledRejections).toEqual([failure]));

            const texture = cube.getInternalTexture()!;
            expect(texture.isReady).toBe(true);
            expect(cube.isReady()).toBe(true);
            expect(onError).not.toHaveBeenCalled();
            expect(releaseTexture).not.toHaveBeenCalled();
            expect(texture._references).toBe(1);
        } finally {
            process.removeAllListeners("unhandledRejection");
            for (const listener of runnerListeners) {
                process.on("unhandledRejection", listener);
            }
        }
        scene.dispose();
    });

    it("loads a prefiltered CubeTexture from a buffer, with its authored mipmaps and the spherical polynomial of its first level", async () => {
        // a WebGL 2 engine samples the levels of a prefiltered texture by their LOD
        const { uploads } = setup({ textureLOD: true });
        vi.spyOn(engine, "_setCubeMapTextureParams").mockImplementation(() => {});
        // the WebGL engine binds the cube texture before the loader uploads to it
        (engine as any)._gl = { TEXTURE_CUBE_MAP: 0x8513 };
        const scene = new Scene(engine);

        const cube = await new Promise<CubeTexture>((resolve, reject) => {
            const created: CubeTexture = new CubeTexture("environment", scene, {
                forcedExtension: ".ktx2",
                buffer: cubeFile(),
                prefiltered: true,
                createPolynomials: true,
                lodScale: 0.5,
                onLoad: () => resolve(created),
                onError: (message) => reject(new Error(message)),
            });
        });
        const texture = cube.getInternalTexture()!;

        expect(uploads.length).toBe(12);
        expect(texture._source).toBe(InternalTextureSource.CubePrefiltered);
        expect(cube.lodGenerationScale).toBe(0.5);
        expect(cube.gammaSpace).toBe(false);
        // the irradiance of the first level, which has the same color in every direction; an empty polynomial would be black
        const irradiance = cube.sphericalPolynomial!.preScaledHarmonics.l00;
        expect([irradiance.x, irradiance.y, irradiance.z].map((value) => Math.round(value * 1000) / 1000)).toEqual([1, 0.5, 0.25]);
        expect(cube.sphericalPolynomial).toBe(texture._sphericalPolynomial);
        expect(cube.isReady()).toBe(true);
        scene.dispose();
    });

    it("maps the RGTC formats to the BC4 and BC5 WebGPU formats", () => {
        expect(WebGPUTextureHelper.GetWebGPUTextureFormat(Constants.TEXTURETYPE_UNSIGNED_BYTE, Constants.TEXTUREFORMAT_COMPRESSED_RED_RGTC1)).toBe("bc4-r-unorm");
        expect(WebGPUTextureHelper.GetWebGPUTextureFormat(Constants.TEXTURETYPE_UNSIGNED_BYTE, Constants.TEXTUREFORMAT_COMPRESSED_SIGNED_RED_RGTC1)).toBe("bc4-r-snorm");
        expect(WebGPUTextureHelper.GetWebGPUTextureFormat(Constants.TEXTURETYPE_UNSIGNED_BYTE, Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2)).toBe("bc5-rg-unorm");
        expect(WebGPUTextureHelper.GetWebGPUTextureFormat(Constants.TEXTURETYPE_UNSIGNED_BYTE, Constants.TEXTUREFORMAT_COMPRESSED_SIGNED_RED_GREEN_RGTC2)).toBe("bc5-rg-snorm");
    });
});

describe("KTX2 textures uploaded as stored, loaded by the engine", () => {
    let engine: NullEngine;

    afterEach(() => {
        engine?.dispose();
        vi.restoreAllMocks();
    });

    it("sets up the texture with the sampling mode the loader picks, and rebuilds it with the KTX2 loader whatever its url", async () => {
        engine = new NullEngine();
        Object.assign(engine.getCaps(), { textureFloat: true, textureFloatLinearFiltering: false });
        vi.spyOn(engine, "_uploadDataToTextureDirectly").mockImplementation(() => {});
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const file = createKtx2({ vkFormat: VK_FORMAT_R32G32B32A32_SFLOAT, width: 2, height: 2, levels: [level(64, 1), level(16, 2)] });

        // records how the engine sets the texture up, and runs the upload of the loader
        const prepared: Array<{ noMipmap: boolean; samplingMode: number }> = [];
        const prepareTexture = (
            texture: InternalTexture,
            extension: string,
            _scene: any,
            img: any,
            _invertY: boolean,
            noMipmap: boolean,
            _isCompressed: boolean,
            process: any,
            samplingMode: number
        ) => {
            prepared.push({ noMipmap, samplingMode });
            process(img.width, img.height, img, extension, texture, () => {});
            texture.isReady = true;
            texture.onLoadedObservable.notifyObservers(texture);
        };
        // an url without an extension, as for a blob or a buffer
        const texture = await new Promise<InternalTexture>((resolve, reject) => {
            const created: InternalTexture = (engine as any)._createTextureBase(
                "environment",
                false,
                true,
                null,
                Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
                () => resolve(created),
                (message: string) => reject(new Error(message)),
                prepareTexture,
                null,
                file,
                null,
                null,
                ".ktx2"
            );
        });

        expect(prepared).toEqual([{ noMipmap: false, samplingMode: Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST }]);
        expect(texture.samplingMode).toBe(Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST);

        const createTexture = vi.spyOn(engine, "createTexture").mockReturnValue(new InternalTexture(engine, InternalTextureSource.Url));
        texture._rebuild();
        // the forced extension of the texture the rebuild creates
        expect(createTexture.mock.calls[0][10]).toBe(".ktx2");
    });
});

describe("Compressed uploads with mipmaps", () => {
    it("allocates the levels with texStorage2D on WebGL 2 only, and uploads them one by one on WebGL 1", () => {
        const calls: string[] = [];
        const gl = {
            TEXTURE_2D: 0x0de1,
            texStorage2D: (_target: number, levels: number) => calls.push(`texStorage2D ${levels}`),
            compressedTexImage2D: (_target: number, lod: number) => calls.push(`compressedTexImage2D ${lod}`),
            compressedTexSubImage2D: (_target: number, lod: number) => calls.push(`compressedTexSubImage2D ${lod}`),
        };
        const upload = (webGLVersion: number) => {
            calls.length = 0;
            const texture = { isCube: false, generateMipMaps: true, _useSRGBBuffer: false, width: 8, height: 8, _hardwareTexture: { memoryAllocated: false } };
            for (let lod = 0; lod < 4; lod++) {
                const size = Math.max(1, 8 >> lod);
                ThinEngine.prototype._uploadCompressedDataToTextureDirectly.call(
                    { _gl: gl, webGLVersion, _caps: {} },
                    texture as any,
                    Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5,
                    size,
                    size,
                    new Uint8Array(16),
                    0,
                    lod
                );
            }
            return [...calls];
        };

        expect(upload(1)).toEqual(["compressedTexImage2D 0", "compressedTexImage2D 1", "compressedTexImage2D 2", "compressedTexImage2D 3"]);
        expect(upload(2)).toEqual(["texStorage2D 4", "compressedTexSubImage2D 0", "compressedTexSubImage2D 1", "compressedTexSubImage2D 2", "compressedTexSubImage2D 3"]);
    });
});
