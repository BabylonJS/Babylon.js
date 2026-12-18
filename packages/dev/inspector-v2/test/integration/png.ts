import { crc32, deflateSync, inflateSync } from "node:zlib";

/** A decoded PNG with 8-bit RGBA pixel data. */
export interface IDecodedPng {
    width: number;
    height: number;
    data: Buffer;
}

const ChannelCounts: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function Paeth(left: number, up: number, upLeft: number): number {
    const p = left + up - upLeft;
    const pa = Math.abs(p - left);
    const pb = Math.abs(p - up);
    const pc = Math.abs(p - upLeft);
    return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
}

const Signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Decodes a non-interlaced, 8-bit PNG (as produced by browsers and Playwright screenshots). Malformed
 * input (bad signature or chunk CRC, missing IHDR/IDAT/IEND, unknown filters, or image data of the
 * wrong size) throws instead of producing fabricated pixels.
 * @param png The PNG file contents.
 * @returns The image dimensions and RGBA pixels.
 */
export function DecodePng(png: Buffer): IDecodedPng {
    if (png.length < Signature.length || !png.subarray(0, Signature.length).equals(Signature)) {
        throw new Error("Not a PNG file.");
    }
    let offset = Signature.length;
    let header: Buffer | undefined;
    let palette: Buffer | undefined;
    let transparency: Buffer | undefined;
    let ended = false;
    const imageData: Buffer[] = [];
    while (offset < png.length) {
        if (offset + 12 > png.length) {
            throw new Error("Truncated PNG chunk.");
        }
        const length = png.readUInt32BE(offset);
        const end = offset + 8 + length;
        if (end + 4 > png.length) {
            throw new Error("Truncated PNG chunk.");
        }
        const type = png.toString("latin1", offset + 4, offset + 8);
        const chunk = png.subarray(offset + 8, end);
        if (png.readUInt32BE(end) !== crc32(png.subarray(offset + 4, end))) {
            throw new Error(`Corrupt PNG chunk ${type}.`);
        }
        if (type === "IHDR") {
            header = chunk;
        } else if (type === "PLTE") {
            palette = chunk;
        } else if (type === "tRNS") {
            transparency = chunk;
        } else if (type === "IDAT") {
            imageData.push(chunk);
        } else if (type === "IEND") {
            ended = true;
            break;
        }
        offset = end + 4;
    }
    if (!header || header.length !== 13 || imageData.length === 0 || !ended) {
        throw new Error("Incomplete PNG: missing IHDR, IDAT or IEND.");
    }

    const width = header.readUInt32BE(0);
    const height = header.readUInt32BE(4);
    const colorType = header[9];
    const channels = ChannelCounts[colorType];
    if (header[8] !== 8 || header[12] !== 0 || channels === undefined || (colorType === 3 && !palette)) {
        throw new Error("Only non-interlaced 8-bit PNGs are supported.");
    }
    const stride = width * channels;
    const raw = inflateSync(Buffer.concat(imageData));
    if (raw.length !== (stride + 1) * height) {
        throw new Error(`PNG image data has ${raw.length} bytes; expected ${(stride + 1) * height}.`);
    }
    const pixels = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        if (filter > 4) {
            throw new Error(`Invalid PNG filter type ${filter}.`);
        }
        for (let x = 0; x < stride; x++) {
            const value = raw[y * (stride + 1) + 1 + x];
            const left = x >= channels ? pixels[y * stride + x - channels] : 0;
            const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
            const upLeft = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
            const predictor = [0, left, up, (left + up) >> 1, Paeth(left, up, upLeft)][filter];
            pixels[y * stride + x] = (value + predictor) & 0xff;
        }
    }

    const data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const source = pixels.subarray(i * channels, (i + 1) * channels);
        let rgba: number[];
        if (colorType === 3) {
            const index = source[0];
            if (index * 3 + 2 >= palette!.length) {
                throw new Error(`PNG palette index ${index} is out of range.`);
            }
            rgba = [palette![index * 3], palette![index * 3 + 1], palette![index * 3 + 2], transparency?.[index] ?? 255];
        } else if (colorType === 0 || colorType === 4) {
            rgba = [source[0], source[0], source[0], colorType === 4 ? source[1] : 255];
        } else {
            rgba = [source[0], source[1], source[2], colorType === 6 ? source[3] : 255];
        }
        data.set(rgba, i * 4);
    }
    return { width, height, data };
}

/**
 * Drops the alpha channel of RGBA pixels.
 * @param rgba RGBA pixels.
 * @returns RGB pixels.
 */
export function RemoveAlpha(rgba: Buffer): Buffer {
    const rgb = Buffer.alloc((rgba.length / 4) * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        rgb[j] = rgba[i];
        rgb[j + 1] = rgba[i + 1];
        rgb[j + 2] = rgba[i + 2];
    }
    return rgb;
}

function Chunk(type: string, data: Buffer): Buffer {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])), 0);
    return Buffer.concat([header, data, crc]);
}

/**
 * Encodes a PNG filled with a single RGBA color.
 * @param width The image width.
 * @param height The image height.
 * @param color The RGBA color (0-255 per channel).
 * @returns The PNG file contents.
 */
export function CreateSolidPng(width: number, height: number, color: [number, number, number, number]): Buffer {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 6, 0, 0, 0], 8);
    const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4).map((_, i) => color[i % 4])]);
    const raw = Buffer.concat(Array.from({ length: height }, () => row));
    return Buffer.concat([Signature, Chunk("IHDR", header), Chunk("IDAT", deflateSync(raw)), Chunk("IEND", Buffer.alloc(0))]);
}
