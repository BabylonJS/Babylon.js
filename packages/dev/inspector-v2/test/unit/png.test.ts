import { describe, expect, it } from "vitest";
import { crc32, deflateSync } from "node:zlib";
import { CreateSolidPng, DecodePng } from "../integration/png";

function Chunk(type: string, data: Buffer): Buffer {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])), 0);
    return Buffer.concat([header, data, crc]);
}

function Png(rawRows: Buffer, { width = 2, height = 2, end = true } = {}): Buffer {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2, 0, 0, 0], 8);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        Chunk("IHDR", header),
        Chunk("IDAT", deflateSync(rawRows)),
        ...(end ? [Chunk("IEND", Buffer.alloc(0))] : []),
    ]);
}

// Two 2-pixel RGB rows, each prefixed with filter type 0.
const ValidRows = Buffer.from([0, 1, 2, 3, 4, 5, 6, 0, 7, 8, 9, 10, 11, 12]);

describe("DecodePng", () => {
    it("decodes RGB pixels to RGBA and round-trips solid PNGs", () => {
        expect([...DecodePng(Png(ValidRows)).data]).toEqual([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]);
        const solid = DecodePng(CreateSolidPng(3, 2, [12, 34, 56, 200]));
        expect([solid.width, solid.height]).toEqual([3, 2]);
        expect([...solid.data.subarray(0, 4)]).toEqual([12, 34, 56, 200]);
    });

    it("rejects image data that is shorter than the declared dimensions", () => {
        expect(() => DecodePng(Png(ValidRows.subarray(0, 7)))).toThrow(/image data/);
    });

    it("rejects unknown filter types", () => {
        const rows = Buffer.from(ValidRows);
        rows[7] = 9;
        expect(() => DecodePng(Png(rows))).toThrow(/filter/);
    });

    it("rejects corrupt chunks and missing IEND", () => {
        const corrupt = Png(ValidRows);
        corrupt[corrupt.length - 20] ^= 0xff;
        expect(() => DecodePng(corrupt)).toThrow(/Corrupt PNG chunk/);
        expect(() => DecodePng(Png(ValidRows, { end: false }))).toThrow(/Incomplete PNG/);
        expect(() => DecodePng(Buffer.from("not a png"))).toThrow(/Not a PNG/);
    });
});
