import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

// 12x20 pixels: R = 0.5 + x / 16, G = 0.5 + y / 16, B = 0.75 and A = x / 16 are HALF, ID is UINT
const DwaaImage =
    "di8xAQIAAABjaGFubmVscwBjaGxpc3QAXAAAAEEAAQAAAAAAAAABAAAAAQAAAEIAAQAAAAAAAAABAAAAAQAAAEcAAQAAAAAAAAABAAAAAQAAAElEAAAAAAAAAAAAAQAAAAEAAABSAAEAAAAAAAAAAQAAAAEAAAAAY29tcHJlc3Npb24AY29tcHJlc3Npb24AAQAAAAhkYXRhV2luZG93AGJveDJpABAAAAAAAAAAAAAAAAsAAAATAAAAZGlzcGxheVdpbmRvdwBib3gyaQAQAAAAAAAAAAAAAAALAAAAEwAAAGxpbmVPcmRlcgBsaW5lT3JkZXIAAQAAAABwaXhlbEFzcGVjdFJhdGlvAGZsb2F0AAQAAAAAAIA/c2NyZWVuV2luZG93Q2VudGVyAHYyZgAIAAAAAAAAAAAAAABzY3JlZW5XaW5kb3dXaWR0aABmbG9hdAAEAAAAAACAP3R5cGUAc3RyaW5nAA0AAABzY2FubGluZWltYWdlAIMBAAAAAAAAAAAAAKcDAAACAAAAAAAAAMADAAAAAAAAPAAAAAAAAACsAgAAAAAAAC8AAAAAAAAAJgAAAAAAAABpAQAAAAAAAOABAAAAAAAA7gAAAAAAAAASAAAAAAAAAAAAAAAAAAAAEgBSABQBRwAkAUIANAFBAAgBeNrtyjEBgDAMALB0RQgCkIIABCAFAQhCAFImYAJmY0dzB278OII3GMHV+Bp78iQ9OTfq16+/zp++FXUxAAAAABD/AAD7AQAA4QQAAAAAAAAP///////////////////////////////////+uG//////////////////////zB////0H////////6hP3kf95H/+R//kf///dB/7kf///NB/zkb///NB////////8of+pG/CR//////////+NH/6R///90H/zR/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////sBP///////+of////////qF////////6hv/kf/5G////Qb/5G////Qb95G/eRv//80H//////vG///9Qf8pG//////////90f8hG/yRv/////////+NH/ERv/////Fx////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9zEAFEFFFGIHH8HIHBsuT6SsChLbRiuafiA8LwNQEnGKxwgG6zEBR2vUjTt5y5Ps6UJbcl5vdfnHhefok4xWcgG7WijtuVTTxssv0lYMI7aMVMQGg+BqAczWODgnWYgIi9SNO3nLL9nWEduSk35xoPn6HM1nHBO1oiNyqaeN8r0ldI7aMk8Q4vgaNAsc4zrMOvUlU7yBXsxI7c05PyAvngILIDO0AXOpJ4AeF4BJADb/93Qaqi0qE14ItkwLchPdN2S00GBgYCAgGUAjIGCgGQZAXWOe1wbETl42uNg+NvA0MBBV7IRSDLoGBiZmJqZW1hYWtKb3TMQFgMAq2NV7Q==";
// 8x40 pixels: R = 0.00002, then 0.25 for 8 rows each, then 0.5 + (x + y) / 32 and G = 0.5 + y / 32 are FLOAT, Depth.R is UINT.
// The coefficients are packed with zip instead of a Huffman code.
const DwabImage =
    "di8xAQIAAABjaGFubmVscwBjaGxpc3QAPQAAAERlcHRoLlIAAAAAAAAAAAABAAAAAQAAAEcAAgAAAAAAAAABAAAAAQAAAFIAAgAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAACWRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAABwAAACcAAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAAcAAAAnAAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAHBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/dHlwZQBzdHJpbmcADQAAAHNjYW5saW5laW1hZ2UAZAEAAAAAAAAAAAAAigEAAAIAAAAAAAAAAAUAAAAAAACBAAAAAAAAAIgAAAAAAAAAHwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABiAAAAAAAAAAoAAAAAAAAAAQAAAAAAAAAKAFIAFAJHACQCeNqFw5sagwAAhuGd186D4WA4GA4Hw8FwMBwMwyAMwiDsAsIgDMIgDIMwCIMw6A7+732edwT+MIe3se7DDn4negovU92FDXzP9Bie5roNK/hc6CE0lroJC3g39AD28LfSM3hd6x5s4WejJ/C81R1Yw9dOj+Bxr1uwhI+DPgDABaZpeNo9jMENwjAMRZ+AHtiAERijIzFCR+iBA6pCFFBAOTYB7h2ih25jHCMqy1/W+0+G06cLjYTEeS/cEOjeXBvhR4KRF+rwpP+TQ6lO+zDiKjlmBiVxJTpLWQq+u+MnNektL6DbE3b2K+WUcW3ATdEcS7B16nhkHueRQa+BuBFibbdirUO+nhVMxHheARQA6/9gljnfzyNDmNfJy4GBgIBjmYSAgHD7Csk=";

// Images with Y = 0.5 + y / 64 that OpenEXR wrote from the last line to the first one. Blocks have 32 lines with PIZ and DWAA, and 256 with DWAB
const DecreasingLines = {
    // 1x40 pixels
    PIZ: "di8xAQIAAABjaGFubmVscwBjaGxpc3QAEwAAAFkAAQAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAABGRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAAAAAAACcAAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAAAAAAAnAAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAXBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/dHlwZQBzdHJpbmcADQAAAHNjYW5saW5laW1hZ2UAWgEAAAAAAABCAQAAAAAAACAAAAAQAAAAADwQPCA8MDxAPFA8YDxwPAAAAABAAAAAADggOEA4YDiAOKA4wDjgOAA5IDlAOWA5gDmgOcA54DkAOiA6QDpgOoA6oDrAOuA6ADsgO0A7YDuAO6A7wDvgOw==",
    // 16x56 pixels
    DWAA: "di8xAQIAAABjaGFubmVscwBjaGxpc3QAEwAAAFkAAQAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAACGRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAADwAAADcAAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAA8AAAA3AAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAXBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/dHlwZQBzdHJpbmcADQAAAHNjYW5saW5laW1hZ2UAtAMAAAAAAABCAQAAAAAAACAAAABqAgAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA9QEAAAAAAAAXAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADIAAAAAAAAABgAAAAAAAAAAAAAAAAAAAAYAWQAEAQAAAAAL/wAAyQEAAMAAAAAAAAAAD//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////OBP///////+oX////////qE////QX///9Bf//////////lF/+RP////////////////////////////x0X+ZF/2Rf////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////mA/Q/BAxQIYGZHDYYGZHDYVc3Wwq5uthEw+KwiYfFXheAQwA8/8YgLWAr4BMgICAgIAkfgXJAAAAAH4CAAACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFAgAAAAAAABsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQgAAAAAAAAAIAAAAAAAAAAAAAAAAAAAABgBZAAQBAAAAAAv/AADPAQAACgEAAAAAAAAP/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////84F////////6hf///////+oT////////qE/+Rf/kX//////////5Rf/kX85F/eRf//////////////////////////Uhf1EX9xF/iRf///////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9IP0PwUQUq355Hqt+eR6qDzAYLVQeYDBapflmNUvyzGqH5JjVD8kxgHheARAA7/8egBiACYD+gAmAgICBgICAM+QGyA==",
    // 8x40 pixels
    DWAB: "di8xAQIAAABjaGFubmVscwBjaGxpc3QAEwAAAFkAAQAAAAAAAAABAAAAAQAAAABjb21wcmVzc2lvbgBjb21wcmVzc2lvbgABAAAACWRhdGFXaW5kb3cAYm94MmkAEAAAAAAAAAAAAAAABwAAACcAAABkaXNwbGF5V2luZG93AGJveDJpABAAAAAAAAAAAAAAAAcAAAAnAAAAbGluZU9yZGVyAGxpbmVPcmRlcgABAAAAAXBpeGVsQXNwZWN0UmF0aW8AZmxvYXQABAAAAAAAgD9zY3JlZW5XaW5kb3dDZW50ZXIAdjJmAAgAAAAAAAAAAAAAAHNjcmVlbldpbmRvd1dpZHRoAGZsb2F0AAQAAAAAAIA/dHlwZQBzdHJpbmcADQAAAHNjYW5saW5laW1hZ2UAOgEAAAAAAAAAAAAAbwIAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPwBAAAAAAAAFQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAqAAAAAAAAAAUAAAAAAAAAAAAAAAAAAAAGAFkABAEAAAAAC/8AANEBAACyAAAAAAAAAA//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////zgX////////qF////////6hP///0G////QX/5G/+Rv///////+ob/5G/+RvzkX95F////////////////////////+cX9pF/URf3EX+JF////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0g/Q/BBBax+eQtVk5hwDqp+LJdUvxJLqgnDHAGAeF4BCgD1/x4YCf7broCBgIEW1ATJ",
};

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

/**
 * Reads a base64 encoded EXR file.
 * @param base64 defines the content of the file
 * @returns the bytes of the file
 */
function decodeFile(base64: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/**
 * Lists the values of an image, starting with the bottom row like the loader.
 * @param width defines the width of the image
 * @param height defines the height of the image
 * @param getPixel defines the values of a pixel, y = 0 is the top row
 * @returns the values of all pixels
 */
function createPixels(width: number, height: number, getPixel: (x: number, y: number) => number[]): number[] {
    const pixels: number[] = [];
    for (let y = height - 1; y >= 0; y--) {
        for (let x = 0; x < width; x++) {
            pixels.push(...getPixel(x, y));
        }
    }
    return pixels;
}

/**
 * Changes the number of AC coefficients in a DWAA file to a value that is far too high.
 * @returns the bytes of the file
 */
function createExrWithWrongAcCount(): Uint8Array<ArrayBuffer> {
    const file = decodeFile(DwaaImage);
    const viewer = new DataView(file.buffer);
    const offset = { value: 0 };
    GetExrHeader(viewer, offset);
    const block = Number(viewer.getBigUint64(offset.value, true));
    // The number of AC coefficients is the ninth of the 64-bit values after the line and the size of the block
    viewer.setBigUint64(block + 8 + 8 * 8, BigInt(2 ** 31), true);
    return file;
}

describe("EXR texture loader", () => {
    beforeEach(() => {
        vi.spyOn(Tools, "LoadScriptAsync").mockResolvedValue();
        vi.stubGlobal("fflate", { unzlibSync: (data: Uint8Array) => Uint8Array.from(inflateSync(data)) });
    });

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
        const file = decodeFile(base64);

        const { width, height, data } = await ReadExrDataAsync(file.buffer);

        const pixels = createPixels(width, height, (x, y) => [0.5 + x / 16, 0.5 + y / 16, 0.75, 0.5]);
        expect(Array.from(data!)).toEqual(pixels);
        expect((await loadTextureAsync(file)).pixels).toEqual(pixels);
    });

    it.each([
        ["DWAA", DwaaImage, (x: number, y: number) => [0.5 + x / 16, 0.5 + y / 16, 0.75, x / 16]],
        ["DWAB", DwabImage, (x: number, y: number) => [y < 8 ? 0.00002 : y < 16 ? 0.25 : 0.5 + (x + y) / 32, 0.5 + y / 32]],
    ])("reads images with %s compression", async (_compression, base64, getPixel) => {
        const { width, height, data } = await ReadExrDataAsync(decodeFile(base64).buffer);

        const pixels = createPixels(width, height, getPixel);
        expect(data).toHaveLength(pixels.length);
        // The compression is lossy
        expect(Math.max(...pixels.map((value, i) => Math.abs(value - data![i])))).toBeLessThan(0.01);
    });

    it.each(Object.entries(DecreasingLines))("reads %s blocks that are stored from the bottom up", async (_compression, base64) => {
        const { width, height, data } = await ReadExrDataAsync(decodeFile(base64).buffer);

        const pixels = createPixels(width, height, (_x, y) => [0.5 + y / 64]);
        expect(data).toHaveLength(pixels.length);
        // DWA compression is lossy, but a pixel must be closer to its own line than to the next one
        expect(Math.max(...pixels.map((value, i) => Math.abs(value - data![i])))).toBeLessThan(1 / 128);
    });

    it.each([
        ["PIZ", HalfPIZ, UncompressPIZ, 32],
        ["PXR24", HalfPXR24, UncompressPXR, 8],
    ])("reads %s data with a decoder that has one type for all channels", (_compression, base64, uncompress, height) => {
        const array = decodeFile(base64);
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
        ["with an unsupported compression", createExr({ R: [0.25, 4] }, CompressionCodes.B44_COMPRESSION), "B44_COMPRESSION is unsupported"],
        ["with UINT channels only", createExr({ R: new Uint32Array([1, 2]) }), "EXRLoader.parse: file contains unsupported data channels."],
        ["with too many AC coefficients in a DWAA block", createExrWithWrongAcCount(), "DWA compressed block has too many AC coefficients"],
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
