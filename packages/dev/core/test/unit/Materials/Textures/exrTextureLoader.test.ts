import { afterEach, describe, expect, it, vi } from "vitest";

import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { CompressionCodes } from "core/Materials/Textures/Loaders/EXR/exrLoader.core";
import { _ExrTextureLoader, ReadExrDataAsync } from "core/Materials/Textures/Loaders/exrTextureLoader";
import { FromHalfFloat, ToHalfFloat } from "core/Misc/halfFloat";
import { Logger } from "core/Misc/logger";

const HalfPixelType = 1;

/**
 * Builds an uncompressed EXR file with one row of half float pixels.
 * @param channels defines the values of each channel, the names must be in alphabetical order
 * @param compression defines the compression named in the header, the pixels are never compressed
 * @returns the content of the file
 */
function createExr(channels: Record<string, number[]>, compression = CompressionCodes.NO_COMPRESSION): Uint8Array {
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
        int32(HalfPixelType, 0, 1, 1); // type, linear, sampling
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
    int32(0, names.length * width * 2); // line number, size
    for (const name of names) {
        bytes.push(...new Uint8Array(new Uint16Array(channels[name].map(ToHalfFloat)).buffer));
    }

    return new Uint8Array(bytes);
}

describe("EXR texture loader", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([
        ["Y", { Y: [0.25, 4] }, Constants.TEXTUREFORMAT_R, [0.25, 4]],
        ["R", { R: [0.25, 4] }, Constants.TEXTUREFORMAT_R, [0.25, 4]],
        ["RG", { G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RG, [0.25, 0.5, 4, 2]],
        ["RGB", { B: [8, 1], G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RGBA, [0.25, 0.5, 8, 1, 4, 2, 1, 1]],
        ["RGBA", { A: [0, 0.5], B: [8, 1], G: [0.5, 2], R: [0.25, 4] }, Constants.TEXTUREFORMAT_RGBA, [0.25, 0.5, 8, 0, 4, 2, 1, 0.5]],
    ])("uploads %s files as linear data with a matching format", async (_name, channels, format, pixels) => {
        const engine = new NullEngine();
        const texture = new InternalTexture(engine, InternalTextureSource.Url);
        const upload = vi.spyOn(engine, "_uploadDataToTextureDirectly");

        await new Promise<void>((resolve) => {
            new _ExrTextureLoader().loadData(createExr(channels), texture, (width, height, _loadMipmap, _isCompressed, done) => {
                expect([width, height]).toEqual([2, 1]);
                done();
                resolve();
            });
        });

        expect(texture.format).toBe(format);
        expect(texture.type).toBe(Constants.TEXTURETYPE_HALF_FLOAT);
        expect(texture._gammaSpace).toBe(false);
        expect(Array.from(upload.mock.calls[0][1] as Uint16Array).map(FromHalfFloat)).toEqual(pixels);
        engine.dispose();
    });

    it("reports files it can't decode", async () => {
        const engine = new NullEngine();
        const texture = new InternalTexture(engine, InternalTextureSource.Url);
        const logError = vi.spyOn(Logger, "Error").mockImplementation(() => {});
        const file = createExr({ R: [0.25, 4] }, CompressionCodes.DWAA_COMPRESSION);

        const failedLoading = await new Promise((resolve) => {
            new _ExrTextureLoader().loadData(file, texture, (_width, _height, _loadMipmap, _isCompressed, _done, failed) => resolve(failed));
        });

        expect(failedLoading).toBe(true);
        expect(logError).toHaveBeenLastCalledWith([expect.any(String), new Error("DWAA_COMPRESSION is unsupported")]);

        expect((await ReadExrDataAsync(file.buffer as ArrayBuffer)).data).toBeNull();
        expect(logError).toHaveBeenCalledTimes(2);
        expect(logError).toHaveBeenLastCalledWith([expect.any(String), new Error("DWAA_COMPRESSION is unsupported")]);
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
