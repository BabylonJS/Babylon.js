import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { UncompressPIZ, UncompressPXR } from "core/Materials/Textures/Loaders/EXR/exrLoader.compression";
import { CompressionCodes, ParseFloat16 } from "core/Materials/Textures/Loaders/EXR/exrLoader.core";
import { ScanData } from "core/Materials/Textures/Loaders/EXR/exrLoader.decoder";
import { GetExrHeader } from "core/Materials/Textures/Loaders/EXR/exrLoader.header";
import { type IEXRDecoder } from "core/Materials/Textures/Loaders/EXR/exrLoader.interfaces";
import { _ExrTextureLoader, ReadExrDataAsync } from "core/Materials/Textures/Loaders/exrTextureLoader";
import { FromHalfFloat, ToHalfFloat } from "core/Misc/halfFloat";
import { Logger } from "core/Misc/logger";
import { Tools } from "core/Misc/tools";

const UintPixelType = 0;
const HalfPixelType = 1;

// Small images written with OpenEXR. R, G and B are HALF, A and Z are FLOAT, ID is UINT.
// R = 0.5 + x / 16, G = 0.5 + y / 16, B = 0.75, A = 0.5
const MixedTypes = {
    ZIP: "di8xAQIAAABjaGFubmVscwBjaGxpc3QAbgAAAEEAAgAAAAAAAAABAAAAAQAAAEIAAQAAAAAAAAABAAAAAQAAAEcAAQAAAAAAAAABAAAAAQAAAElEAAAAAAAAAAAAAQAAAAEAAABSAAEAAAAAAAAAAQAAAAEAAABaAAIAAAAAAAAAAQAAAAEAAAAAY29tcHJlc3Npb24AY29tcHJlc3Npb24AAQAAAANkYXRhV2luZG93AGJveDJpABAAAAAAAAAAAAAAAAcAAAAHAAAAZGlzcGxheVdpbmRvdwBib3gyaQAQAAAAAAAAAAAAAAAHAAAABwAAAGxpbmVPcmRlcgBsaW5lT3JkZXIAAQAAAABwaXhlbEFzcGVjdFJhdGlvAGZsb2F0AAQAAAAAAIA/c2NyZWVuV2luZG93Q2VudGVyAHYyZgAIAAAAAAAAAAAAAABzY3JlZW5XaW5kb3dXaWR0aABmbG9hdAAEAAAAAACAP3R5cGUAc3RyaW5nAA0AAABzY2FubGluZWltYWdlAJUBAAAAAAAAAAAAAGEAAAB4XmNoIBEwwIHAB4UHBhccDgRsSFhQMAGL0oaGhgYGNBoOSDQHJyDRnFH34DeHZPfsd0SB1VDldVC6xWUPCtzR0AiGrmj60CG1zamH0s2DxBwYaBok5jTCaDqbAwAfohPe",
    PIZ: "di8xAQIAAABjaGFubmVscwBjaGxpc3QAbgAAAEEAAgAAAAAAAAABAAAAAQAAAEIAAQAAAAAAAAABAAAAAQAAAEcAAQAAAAAAAAABAAAAAQAAAElEAAAAAAAAAAAAAQAAAAEAAABSAAEAAAAAAAAAAQAAAAEAAABaAAIAAAAAAAAAAQAAAAEAAAAAY29tcHJlc3Npb24AY29tcHJlc3Npb24AAQAAAARkYXRhV2luZG93AGJveDJpABAAAAAAAAAAAAAAAAMAAAAfAAAAZGlzcGxheVdpbmRvdwBib3gyaQAQAAAAAAAAAAAAAAADAAAAHwAAAGxpbmVPcmRlcgBsaW5lT3JkZXIAAQAAAABwaXhlbEFzcGVjdFJhdGlvAGZsb2F0AAQAAAAAAIA/c2NyZWVuV2luZG93Q2VudGVyAHYyZgAIAAAAAAAAAAAAAABzY3JlZW5XaW5kb3dXaWR0aABmbG9hdAAEAAAAAACAP3R5cGUAc3RyaW5nAA0AAABzY2FubGluZWltYWdlAJUBAAAAAAAAAAAAAKsDAAAABxwIAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAEAAAAAAAAAAQABAAEAAQABAAAAAAAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABhgIAAAAAAAAAAAEAzAEAAC8FAAAAAAAABAF7FJ7FJ8J8J7FAIF9I8I/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////IcAQIgJIKPEgo8SCjxIKPEgo8SCjxIKPEgo6L//i//4v/+L//i//4v/+L//i//4e2fbAHbPtgHtn2wF2z7YD7Z9sC7YPg4OB9s+2Cds+2OCjw4KPDgo8OCjw4KPDgo8OCjw4KPBTft8Kb9vhTft8Kb9vhTft8Kb9vhTft8Kb9vy2d/+9/5bO//e/8tnf/vf+Wzv/3v/LZ3/73/ls7/97/y2d/+9/5bO//e/4=",
    PXR24: "di8xAQIAAABjaGFubmVscwBjaGxpc3QAbgAAAEEAAgAAAAAAAAABAAAAAQAAAEIAAQAAAAAAAAABAAAAAQAAAEcAAQAAAAAAAAABAAAAAQAAAElEAAAAAAAAAAAAAQAAAAEAAABSAAEAAAAAAAAAAQAAAAEAAABaAAIAAAAAAAAAAQAAAAEAAAAAY29tcHJlc3Npb24AY29tcHJlc3Npb24AAQAAAAVkYXRhV2luZG93AGJveDJpABAAAAAAAAAAAAAAAAcAAAAHAAAAZGlzcGxheVdpbmRvdwBib3gyaQAQAAAAAAAAAAAAAAAHAAAABwAAAGxpbmVPcmRlcgBsaW5lT3JkZXIAAQAAAABwaXhlbEFzcGVjdFJhdGlvAGZsb2F0AAQAAAAAAIA/c2NyZWVuV2luZG93Q2VudGVyAHYyZgAIAAAAAAAAAAAAAABzY3JlZW5XaW5kb3dXaWR0aABmbG9hdAAEAAAAAACAP3R5cGUAc3RyaW5nAA0AAABzY2FubGluZWltYWdlAJUBAAAAAAAAAAAAAE8AAAB4XsWPsQ3AIBDEMsKNkwQkVrvRqZ7Cgg4ed36QrGvPnB/+wkmFj/+2bbuFSpKkeI47WfWNe3C6/8FJVv/WfjrJ6t/aX+Akq797fwf7NTCt",
};

// Small images written with OpenEXR. R = 1 + x / 1024 and G = 1 + y / 1024 are HALF.
const HalfPIZ =
    "di8xAQIAAABjaGFubmVscwBjaGxpc3QAJQAAAEcAAQAAAAAAAAABAAAAAQAAAFIAAQAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAABGRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAABwAAAB8AAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAAcAAAAfAAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAHBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/dHlwZQBzdHJpbmcADQAAAHNjYW5saW5laW1hZ2UATAEAAAAAAAAAAAAARQIAAIAHgwf/////OQIAAAAAAAAAAAEAxQEAAP4CAAAAAAAAB8F/AR/wEf8BH/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////cQAMIcD/bbPPbbH+22ee22A/ttnnttj/bbPPbbA/22zz22x/ttnnttgv7bZ57bY/22zz22wpRS/9tv/S0v/bb/hSil/7bf+lpf+23/ClFL/22/9LS/9tv+FKKX/tt/6Wl/7bf8";
const HalfPXR24 =
    "di8xAQIAAABjaGFubmVscwBjaGxpc3QAJQAAAEcAAQAAAAAAAAABAAAAAQAAAFIAAQAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAABWRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAABwAAAAcAAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAAcAAAAHAAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAHBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/dHlwZQBzdHJpbmcADQAAAHNjYW5saW5laW1hZ2UATAEAAAAAAAAAAAAAKAAAAHhes2FABTYwBiMEwPiMBOSZCMgzE5BnISDPSkCejYA8Ow55ACIeBBU=";

/**
 * Builds an uncompressed EXR file with one row of pixels.
 * @param channels defines the values of each channel, a Uint32Array is stored as UINT and the others as HALF. The names must be in alphabetical order
 * @param compression defines the compression named in the header, the pixels are never compressed
 * @returns the content of the file
 */
function createExr(channels: Record<string, number[] | Uint32Array>, compression = CompressionCodes.NO_COMPRESSION): Uint8Array {
    const names = Object.keys(channels);
    const width = channels[names[0]].length;
    const bytes: number[] = [];

    const int32 = (...values: number[]) => bytes.push(...new Uint8Array(new Int32Array(values).buffer));
    const text = (value: string) => bytes.push(...new TextEncoder().encode(value), 0);
    const attribute = (name: string, type: string, size: number) => {
        text(name);
        text(type);
        int32(size);
    };

    int32(20000630, 2); // magic number, version

    attribute("channels", "chlist", names.length * 18 + 1);
    for (const name of names) {
        text(name);
        int32(channels[name] instanceof Uint32Array ? UintPixelType : HalfPixelType, 0, 1, 1); // type, linear, sampling
    }
    bytes.push(0);

    attribute("compression", "compression", 1);
    bytes.push(compression);

    attribute("dataWindow", "box2i", 16);
    int32(0, 0, width - 1, 0);

    attribute("lineOrder", "lineOrder", 1);
    bytes.push(0);

    bytes.push(0); // end of the header

    int32(bytes.length + 8, 0); // offset of the row
    const row = Object.values(channels).flatMap((values) => [...new Uint8Array((values instanceof Uint32Array ? values : new Uint16Array(values.map(ToHalfFloat))).buffer)]);
    int32(0, row.length); // line number, size
    bytes.push(...row);

    return new Uint8Array(bytes);
}

/**
 * Loads a file into a texture.
 * @param file defines the content of the file
 * @returns the texture and the half float pixels it got
 */
async function loadTextureAsync(file: Uint8Array): Promise<{ texture: InternalTexture; width: number; height: number; pixels: number[] }> {
    const engine = new NullEngine();
    const texture = new InternalTexture(engine, InternalTextureSource.Url);
    const upload = vi.spyOn(engine, "_uploadDataToTextureDirectly");

    return await new Promise((resolve) => {
        new _ExrTextureLoader().loadData(file, texture, (width, height, _loadMipmap, _isCompressed, done) => {
            done();
            resolve({ texture, width, height, pixels: Array.from(upload.mock.calls[0][1] as Uint16Array).map(FromHalfFloat) });
            engine.dispose();
        });
    });
}

describe("EXR texture loader", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it.each([
        ["Y", { Y: [0.25, 4] }, Constants.TEXTUREFORMAT_R, [0.25, 4]],
        ["R", { R: [0.25, 4] }, Constants.TEXTUREFORMAT_R, [0.25, 4]],
        ["RG", { G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RG, [0.25, 0.5, 4, 2]],
        ["RGB", { B: [8, 1], G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RGBA, [0.25, 0.5, 8, 1, 4, 2, 1, 1]],
        ["RGBA", { A: [0, 0.5], B: [8, 1], G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RGBA, [0.25, 0.5, 8, 0, 4, 2, 1, 0.5]],
        ["RGB + UINT A", { A: new Uint32Array([0, 7]), B: [8, 1], G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RGBA, [0.25, 0.5, 8, 1, 4, 2, 1, 1]],
        ["RGB + UINT Y", { B: [8, 1], G: [0.5, 2], R: [0.25, 4], Y: new Uint32Array([0, 7]) }, Constants.TEXTUREFORMAT_RGBA, [0.25, 0.5, 8, 1, 4, 2, 1, 1]],
        ["Y + UINT R", { R: new Uint32Array([0, 7]), Y: [0.25, 4] }, Constants.TEXTUREFORMAT_R, [0.25, 4]],
    ])("uploads %s files as linear data with a matching format", async (_name, channels, format, pixels) => {
        const result = await loadTextureAsync(createExr(channels));

        expect([result.width, result.height]).toEqual([2, 1]);
        expect(result.texture.format).toBe(format);
        expect(result.texture.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
        expect(result.texture._gammaSpace).toBe(false);
        expect(result.pixels).toEqual(pixels);
    });

    it.each(Object.entries(MixedTypes))("reads channels of different types with %s compression", async (_compression, base64) => {
        vi.spyOn(Tools, "LoadScriptAsync").mockResolvedValue();
        vi.stubGlobal("fflate", { unzlibSync: inflateSync });
        const file = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

        const { width, height, data } = await ReadExrDataAsync(file.buffer);

        const expected: number[] = [];
        for (let y = height - 1; y >= 0; y--) {
            for (let x = 0; x < width; x++) {
                expected.push(0.5 + x / 16, 0.5 + y / 16, 0.75, 0.5);
            }
        }
        expect(Array.from(data!)).toEqual(expected);
        expect((await loadTextureAsync(file)).pixels).toEqual(expected);
    });

    it.each([
        ["PIZ", HalfPIZ, UncompressPIZ, 32],
        ["PXR24", HalfPXR24, UncompressPXR, 8],
    ])("reads %s data with a decoder that has one type for all channels", (_compression, base64, uncompress, height) => {
        vi.stubGlobal("fflate", { unzlibSync: inflateSync });
        const array = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const viewer = new DataView(array.buffer);
        const offset = { value: 0 };
        const header = GetExrHeader(viewer, offset);
        offset.value += 8; // offset of the only block
        const width = 8;

        // All fields a decoder had before `inputChannels` and `channelGetters` were added
        const decoder: IEXRDecoder = {
            size: 0,
            viewer,
            array,
            byteArray: new Float32Array(width * height * 2),
            offset,
            width,
            height,
            channels: 2,
            channelLineOffsets: { G: 0, R: width * 2 },
            scanOrder: (y) => y,
            bytesPerLine: width * 4,
            outLineWidth: width * 2,
            lines: height,
            scanlineBlockSize: height,
            inputSize: 2,
            type: HalfPixelType,
            uncompress,
            getter: ParseFloat16,
            format: Constants.TEXTUREFORMAT_RG,
            outputChannels: 2,
            decodeChannels: { R: 0, G: 1 },
            blockCount: 1,
            linearSpace: true,
            textureType: Constants.TEXTURETYPE_FLOAT,
        };
        ScanData(decoder, header, viewer, offset);

        const expected: number[] = [];
        for (let y = height - 1; y >= 0; y--) {
            for (let x = 0; x < width; x++) {
                expected.push(1 + x / 1024, 1 + y / 1024);
            }
        }
        expect(Array.from(decoder.byteArray!)).toEqual(expected);
    });

    it.each([
        ["with an unsupported compression", createExr({ R: [0.25, 4] }, CompressionCodes.DWAA_COMPRESSION), "DWAA_COMPRESSION is unsupported"],
        ["with UINT channels only", createExr({ R: new Uint32Array([1, 2]) }), "EXRLoader.parse: file contains unsupported data channels."],
    ])("reports files %s", async (_name, file, message) => {
        const engine = new NullEngine();
        const texture = new InternalTexture(engine, InternalTextureSource.Url);
        const logError = vi.spyOn(Logger, "Error").mockImplementation(() => {});

        const failedLoading = await new Promise((resolve) => {
            new _ExrTextureLoader().loadData(file, texture, (_width, _height, _loadMipmap, _isCompressed, _done, failed) => resolve(failed));
        });

        expect(failedLoading).toBe(true);
        expect(logError).toHaveBeenLastCalledWith([expect.any(String), new Error(message)]);

        expect((await ReadExrDataAsync(file.buffer as ArrayBuffer)).data).toBeNull();
        expect(logError).toHaveBeenCalledTimes(2);
        expect(logError).toHaveBeenLastCalledWith([expect.any(String), new Error(message)]);
        engine.dispose();
    });

    it("rejects files that end within their header", () => {
        const engine = new NullEngine();
        const texture = new InternalTexture(engine, InternalTextureSource.Url);
        const file = createExr({ R: [0.25, 4] }).slice(0, 12);

        expect(() => new _ExrTextureLoader().loadData(file, texture, vi.fn())).toThrow();
        engine.dispose();
    });
});
