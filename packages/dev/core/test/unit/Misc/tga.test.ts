import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { Logger } from "core/Misc/logger";
import { UploadContent } from "core/Misc/tga";

const TypeRleIndexed = 9;
const TypeRleRgb = 10;
const TypeRleGrey = 11;

const Red = [255, 0, 0, 255];
const Green = [0, 255, 0, 255];
const Blue = [0, 0, 255, 255];
const White = [255, 255, 255, 255];
const Black = [0, 0, 0, 255];

/**
 * Builds a 2x2 TGA file with a top left origin.
 */
function createTga(imageType: number, pixelSize: number, packets: number[], palette: number[] = []): Uint8Array {
    const paletteLength = palette.length / 3;
    const hasPalette = paletteLength > 0;
    // prettier-ignore
    const header = [
        0, hasPalette ? 1 : 0, imageType, // id length, color map type, image type
        0, 0, paletteLength, 0, hasPalette ? 24 : 0, // color map: first entry, length, entry size
        0, 0, 0, 0, // origin
        2, 0, 2, 0, // width, height
        pixelSize, 0x20, // bits per pixel, descriptor
    ];
    return new Uint8Array([...header, ...palette, ...packets]);
}

function decode(data: Uint8Array): number[] {
    let result: number[] = [];
    const engine = {
        _uploadDataToTextureDirectly: (_texture: InternalTexture, imageData: Uint8Array) => {
            result = Array.from(imageData);
        },
    };
    UploadContent({ getEngine: () => engine } as unknown as InternalTexture, data);
    return result;
}

describe("TGA run-length encoded images", () => {
    beforeEach(() => {
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("reads every packet of a color image", () => {
        // One raw packet of 4 BGR pixels
        const data = createTga(TypeRleRgb, 24, [3, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255]);

        expect(decode(data)).toEqual([...Red, ...Green, ...Blue, ...White]);
    });

    it("reads an indexed image whose color map is larger than its pixels", () => {
        // BGR color map: red, green. Two runs of 2 pixels
        const data = createTga(TypeRleIndexed, 8, [0x81, 0, 0x81, 1], [0, 0, 255, 0, 255, 0]);

        expect(decode(data)).toEqual([...Red, ...Red, ...Green, ...Green]);
    });

    it("reads a grey image that is smaller than the file header", () => {
        // A run of 3 pixels, then a raw packet of 1 pixel
        const data = createTga(TypeRleGrey, 8, [0x82, 10, 0, 20]);

        expect(decode(data)).toEqual([10, 10, 10, 255, 10, 10, 10, 255, 10, 10, 10, 255, 20, 20, 20, 255]);
    });

    it("stops at the end of a truncated file", () => {
        // A run of 2 pixels, the other 2 are missing
        const data = createTga(TypeRleGrey, 8, [0x81, 10]);

        expect(decode(data)).toEqual([10, 10, 10, 255, 10, 10, 10, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
    });

    it("stops at a run that is longer than the image", () => {
        // A run of 2 pixels, then a run of 5 pixels
        const data = createTga(TypeRleGrey, 8, [0x81, 10, 0x84, 20]);

        expect(decode(data)).toEqual([10, 10, 10, 255, 10, 10, 10, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
        expect(Logger.Error).toHaveBeenCalledOnce();
    });

    it("stops at a raw packet that is longer than the image", () => {
        // A run of 2 pixels, then a raw packet of 3 pixels
        const data = createTga(TypeRleGrey, 8, [0x81, 10, 2, 20, 30, 40]);

        expect(decode(data)).toEqual([10, 10, 10, 255, 10, 10, 10, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
        expect(Logger.Error).toHaveBeenCalledOnce();
    });

    it.each([
        ["run", [0x80, 0, 0, 255, 0x82, 0, 255]],
        ["raw packet", [0x80, 0, 0, 255, 2, 0, 255, 0, 0, 255]],
    ])("stops at a %s with missing data", (_name, packets) => {
        // A red pixel, then an incomplete packet of 3 pixels
        const data = createTga(TypeRleRgb, 24, packets);

        expect(decode(data)).toEqual([...Red, ...Black, ...Black, ...Black]);
        expect(Logger.Error).toHaveBeenCalledOnce();
    });
});
