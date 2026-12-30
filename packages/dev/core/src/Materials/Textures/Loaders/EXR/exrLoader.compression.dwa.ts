import { type Nullable } from "core/types";
import { FromHalfFloat } from "core/Misc/halfFloat";
import { HufUncompress } from "./exrLoader.compression.huf";
import { DecodeRunLength } from "./exrLoader.compression.rle";
import { type DataCursor, GetBytesPerValue, InterleaveScalar, ParseInt64, ParseNullTerminatedString, ParseUint16, ParseUint8, Predictor } from "./exrLoader.core";
import { ULONG_SIZE, type IEXRDecoder } from "./exrLoader.interfaces";

/**
 * Follows the DWA decoder of OpenEXR.
 * https://github.com/AcademySoftwareFoundation/openexr/blob/main/src/lib/OpenEXRCore/internal_dwa_decoder.h
 *
 * SPDX-License-Identifier: BSD-3-Clause
 * Copyright (c) Contributors to the OpenEXR Project.
 */

// FFlate access
// eslint-disable-next-line @typescript-eslint/naming-convention
declare const fflate: any;

/** How the values of a channel are stored */
enum ChannelScheme {
    /** Zip only, for channels without a rule */
    Unknown,
    /** Quantized cosine transform of blocks with 8x8 values, like in a JPEG file */
    LossyDct,
    /** Lossless run lengths */
    RunLength,
}

interface IChannelRule {
    suffix: string;
    pixelType: number;
    scheme: ChannelScheme;
    /** Position in a red, green and blue group, -1 for other channels */
    colorIndex: number;
}

interface IDwaChannel {
    pixelType: number;
    scheme: ChannelScheme;
    /** Position of the first value in a decompressed line */
    lineOffset: number;
}

/** Coefficients of all the channels with a cosine transform */
interface ICoefficients {
    /** First coefficient of each 8x8 block */
    dc: Uint16Array;
    dcOffset: number;
    /** The other coefficients, with run lengths for zeros */
    ac: Uint16Array;
    acOffset: number;
}

interface IDwaTables {
    halfToFloat: Float32Array;
    /** Converts the bits of a perceptual half float to the bits of the linear one */
    toLinear: Uint16Array;
    floatView: Float32Array;
    uint32View: Uint32Array;
}

let Tables: Nullable<IDwaTables> = null;

/**
 * Position in an 8x8 block of each stored coefficient
 */
const ZigZag = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37,
    44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// 0.5 * cos(n * PI / 16), with the digits OpenEXR uses to get the same values
const Cos1 = 0.4903927;
const Cos2 = 0.4619398;
const Cos3 = 0.4157349;
const Cos4 = 0.3535536;
const Cos5 = 0.2777855;
const Cos6 = 0.1913422;
const Cos7 = 0.09754573;

/**
 * Converts a number to the bits of the nearest half float, ToHalfFloat would always round towards zero
 * @param value defines the number to convert
 * @param tables defines the tables to use
 * @returns the bits of the half float
 */
function RoundToHalfFloat(value: number, tables: IDwaTables): number {
    tables.floatView[0] = value;
    const bits = tables.uint32View[0];
    const sign = (bits >>> 16) & 0x8000;
    const magnitude = bits & 0x7fffffff;

    if (magnitude < 0x38800000) {
        // Below the smallest normal half float: adding 0.5 leaves the bits of the subnormal one at the end
        tables.floatView[0] = Math.abs(value) + 0.5;
        return sign | (tables.uint32View[0] & 0xffff);
    }

    // Drop 13 bits, a tie goes to the even neighbor
    const isOdd = (magnitude >>> 13) & 1;
    return sign | Math.min((magnitude - 0x38000000 + 0x0fff + isOdd) >>> 13, 0x7c00);
}

function GetTables(): IDwaTables {
    if (Tables) {
        return Tables;
    }

    const floatView = new Float32Array(1);
    const tables = { halfToFloat: new Float32Array(65536), toLinear: new Uint16Array(65536), floatView, uint32View: new Uint32Array(floatView.buffer) };

    for (let i = 0; i < 65536; i++) {
        const value = FromHalfFloat(i);
        tables.halfToFloat[i] = value;

        // The lossy values have a gamma of 2.2 up to 1 and are logarithmic above, infinity and NaN become 0
        if ((i & 0x7c00) !== 0x7c00) {
            const magnitude = Math.abs(value);
            const linear = magnitude <= 1 ? Math.pow(magnitude, 2.2) : Math.exp(2.2 * (magnitude - 1));
            tables.toLinear[i] = RoundToHalfFloat(value < 0 ? -linear : linear, tables);
        }
    }

    Tables = tables;
    return tables;
}

/**
 * Inverse cosine transform of a row or column
 * @param values defines the block to change
 * @param start defines the position of the first value
 * @param step defines the distance between two values
 */
function InverseDct(values: Float32Array, start: number, step: number): void {
    const v0 = values[start];
    const v1 = values[start + step];
    const v2 = values[start + 2 * step];
    const v3 = values[start + 3 * step];
    const v4 = values[start + 4 * step];
    const v5 = values[start + 5 * step];
    const v6 = values[start + 6 * step];
    const v7 = values[start + 7 * step];

    const sum = Cos4 * (v0 + v4);
    const difference = Cos4 * (v0 - v4);
    const outer = Cos2 * v2 + Cos6 * v6;
    const inner = Cos6 * v2 - Cos2 * v6;

    const even0 = sum + outer;
    const even1 = difference + inner;
    const even2 = difference - inner;
    const even3 = sum - outer;
    const odd0 = Cos1 * v1 + Cos3 * v3 + Cos5 * v5 + Cos7 * v7;
    const odd1 = Cos3 * v1 - Cos7 * v3 - Cos1 * v5 - Cos5 * v7;
    const odd2 = Cos5 * v1 - Cos1 * v3 + Cos7 * v5 + Cos3 * v7;
    const odd3 = Cos7 * v1 - Cos5 * v3 + Cos3 * v5 - Cos1 * v7;

    values[start] = even0 + odd0;
    values[start + step] = even1 + odd1;
    values[start + 2 * step] = even2 + odd2;
    values[start + 3 * step] = even3 + odd3;
    values[start + 4 * step] = even3 - odd3;
    values[start + 5 * step] = even2 - odd2;
    values[start + 6 * step] = even1 - odd1;
    values[start + 7 * step] = even0 - odd0;
}

/**
 * Decodes channels with a cosine transform
 * @param channels defines a single channel, or the red, green and blue ones which are stored as luma and chroma
 * @param coefficients defines where to read, it moves on to the next channel
 * @param decoder defines the decoder to use
 * @param output defines where to write the values
 */
function DecodeLossyChannels(channels: IDwaChannel[], coefficients: ICoefficients, decoder: IEXRDecoder, output: DataView): void {
    const tables = GetTables();
    const { halfToFloat, toLinear } = tables;
    const { ac, dc } = coefficients;
    const { width, lines, bytesPerLine } = decoder;
    const blocksPerLine = Math.ceil(width / 8);
    const blockCount = blocksPerLine * Math.ceil(lines / 8);
    const blocks = channels.map(() => new Float32Array(64));

    for (let blockIndex = 0; blockIndex < blockCount; blockIndex++) {
        for (let c = 0; c < channels.length; c++) {
            const block = blocks[c];
            block.fill(0);
            block[0] = halfToFloat[dc[coefficients.dcOffset + c * blockCount + blockIndex]];

            let lastRow = -1;
            for (let i = 1; i < 64;) {
                const value = ac[coefficients.acOffset++];
                if (value === 0xff00) {
                    // the other coefficients are 0
                    break;
                } else if (value >> 8 === 0xff) {
                    i += value & 0xff;
                } else {
                    const position = ZigZag[i++];
                    block[position] = halfToFloat[value];
                    lastRow = Math.max(lastRow, position >> 3);
                }
            }

            if (lastRow < 0) {
                block.fill(Cos4 * Cos4 * block[0]);
                continue;
            }

            for (let row = 0; row <= lastRow; row++) {
                InverseDct(block, row * 8, 1);
            }
            for (let column = 0; column < 8; column++) {
                InverseDct(block, column, 8);
            }
        }

        if (channels.length === 3) {
            const [red, green, blue] = blocks;
            for (let i = 0; i < 64; i++) {
                const y = red[i];
                const cb = green[i];
                const cr = blue[i];

                red[i] = y + 1.5747 * cr;
                green[i] = y - 0.1873 * cb - 0.4682 * cr;
                blue[i] = y + 1.8556 * cb;
            }
        }

        // The blocks at the right and at the bottom can be larger than the image
        const startX = (blockIndex % blocksPerLine) * 8;
        const startY = Math.floor(blockIndex / blocksPerLine) * 8;
        const columns = Math.min(8, width - startX);
        const rows = Math.min(8, lines - startY);

        for (let c = 0; c < channels.length; c++) {
            const { lineOffset, pixelType } = channels[c];
            for (let y = 0; y < rows; y++) {
                const line = (startY + y) * bytesPerLine + lineOffset;
                for (let x = 0; x < columns; x++) {
                    const half = toLinear[RoundToHalfFloat(blocks[c][y * 8 + x], tables)];
                    if (pixelType === 1) {
                        output.setUint16(line + (startX + x) * 2, half, true);
                    } else {
                        output.setFloat32(line + (startX + x) * 4, halfToFloat[half], true);
                    }
                }
            }
        }
    }

    coefficients.dcOffset += channels.length * blockCount;
}

function ReadRules(viewer: DataView, offset: DataCursor): IChannelRule[] {
    const rules: IChannelRule[] = [];
    const start = offset.value;
    const end = start + ParseUint16(viewer, offset);

    while (offset.value < end) {
        const suffix = ParseNullTerminatedString(viewer.buffer, offset);
        const flags = ParseUint8(viewer, offset);
        const pixelType = ParseUint8(viewer, offset);
        rules.push({ suffix, pixelType, scheme: (flags >> 2) & 3, colorIndex: (flags >> 4) - 1 });
    }

    return rules;
}

/**
 * DWAA and DWAB compression
 * @param decoder defines the decoder to use
 * @returns a decompressed data view
 */
export function UncompressDwa(decoder: IEXRDecoder): DataView {
    const { array, bytesPerLine, inputChannels, lines, viewer, width } = decoder;
    const offset: DataCursor = { value: decoder.offset.value };

    const version = ParseInt64(viewer, offset);
    offset.value += ULONG_SIZE; // uncompressed size of the channels without a rule
    const unknownSize = ParseInt64(viewer, offset);
    const acSize = ParseInt64(viewer, offset);
    const dcSize = ParseInt64(viewer, offset);
    const runLengthSize = ParseInt64(viewer, offset);
    offset.value += 2 * ULONG_SIZE; // sizes of the run lengths without zip and of the values
    const acCount = ParseInt64(viewer, offset);
    offset.value += ULONG_SIZE; // number of DC coefficients
    const isAcHuffman = ParseInt64(viewer, offset) === 0;

    if (version < 2) {
        throw new Error("DWA compression version " + version + " is unsupported");
    }

    if (!inputChannels) {
        throw new Error("DWA compression needs the channels of the file");
    }

    const rules = ReadRules(viewer, offset);

    const unzip = (size: number): Uint8Array => {
        const start = offset.value;
        offset.value += size;
        return size ? fflate.unzlibSync(array.subarray(start, start + size)) : new Uint8Array(0);
    };

    // Channels without a rule, e.g. depth or IDs, are not part of the texture
    offset.value += unknownSize;

    let ac: Uint16Array;
    if (isAcHuffman && acSize) {
        // Each block of 8x8 pixels has at most 63 AC coefficients per channel
        const maxAcCount = 63 * Math.ceil(width / 8) * Math.ceil(lines / 8) * inputChannels.length;
        if (acCount > maxAcCount) {
            throw new Error("DWA compressed block has too many AC coefficients");
        }

        ac = new Uint16Array(acCount);
        HufUncompress(array, viewer, { value: offset.value }, acSize, ac, acCount);
        offset.value += acSize;
    } else {
        ac = new Uint16Array(unzip(acSize).buffer);
    }

    const dcBytes = unzip(dcSize);
    const dc = new Uint8Array(dcBytes.length);
    Predictor(dcBytes);
    InterleaveScalar(dcBytes, dc);

    const runLengthBytes = DecodeRunLength(unzip(runLengthSize).buffer);

    const channels: IDwaChannel[] = [];
    const layers: { [name: string]: IDwaChannel[] } = {};
    let lineOffset = 0;
    for (const { name, pixelType } of inputChannels) {
        const suffix = name.substring(name.lastIndexOf(".") + 1);
        const rule = rules.find((rule) => rule.suffix === suffix && rule.pixelType === pixelType);
        const channel = { pixelType, scheme: rule ? rule.scheme : ChannelScheme.Unknown, lineOffset };
        channels.push(channel);
        lineOffset += width * GetBytesPerValue(pixelType);

        if (rule && rule.colorIndex >= 0) {
            const layer = name.substring(0, name.length - suffix.length);
            layers[layer] = layers[layer] || [];
            layers[layer][rule.colorIndex] = channel;
        }
    }

    const output = new DataView(new ArrayBuffer(lines * bytesPerLine));

    // The red, green and blue channels of each layer come first, then the other ones with a cosine transform
    const coefficients: ICoefficients = { dc: new Uint16Array(dc.buffer), dcOffset: 0, ac, acOffset: 0 };
    const colorGroups = Object.keys(layers)
        .map((name) => layers[name])
        .filter(([red, green, blue]) => red && green && blue);
    for (const group of colorGroups) {
        DecodeLossyChannels(group, coefficients, decoder, output);
    }
    for (const channel of channels) {
        if (channel.scheme === ChannelScheme.LossyDct && !colorGroups.some((group) => group.includes(channel))) {
            DecodeLossyChannels([channel], coefficients, decoder, output);
        }
    }

    // The run lengths have the lowest bytes of all values of a channel first, then the next ones
    let runLengthOffset = 0;
    for (const channel of channels) {
        if (channel.scheme !== ChannelScheme.RunLength) {
            continue;
        }

        const size = GetBytesPerValue(channel.pixelType);
        for (let byte = 0; byte < size; byte++) {
            for (let y = 0; y < lines; y++) {
                const line = y * bytesPerLine + channel.lineOffset + byte;
                for (let x = 0; x < width; x++) {
                    output.setUint8(line + x * size, runLengthBytes[runLengthOffset++]);
                }
            }
        }
    }

    return output;
}
