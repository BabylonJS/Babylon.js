import { Constants } from "core/Engines/constants";
import { Engine } from "core/Engines/engine";
import "core/Engines/Extensions/engine.rawTexture";
import { DDSTools } from "core/Misc/dds";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { CreateMockWebGL2Canvas } from "./mockWebGL2Canvas";

// The WEBGL_compressed_texture_s3tc formats, which are the TEXTUREFORMAT_COMPRESSED_RGB*_S3TC_* constants
const S3TC = {
    COMPRESSED_RGB_S3TC_DXT1_EXT: Constants.TEXTUREFORMAT_COMPRESSED_RGB_S3TC_DXT1,
    COMPRESSED_RGBA_S3TC_DXT1_EXT: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT1,
    COMPRESSED_RGBA_S3TC_DXT3_EXT: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT3,
    COMPRESSED_RGBA_S3TC_DXT5_EXT: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5,
};

/**
 * Creates a 4x4 DXT5 DDS file with one level.
 * @returns the file
 */
function CreateDXT5DDS(): Uint8Array {
    const header = new Int32Array(32);
    header[0] = 0x20534444; // magic
    header[1] = 124; // header size
    header[2] = 0x1 | 0x2 | 0x4 | 0x1000; // caps, height, width, pixel format
    header[3] = 4; // height
    header[4] = 4; // width
    header[19] = 32; // pixel format size
    header[20] = 0x4; // FourCC
    header[21] = 0x35545844; // "DXT5"
    header[27] = 0x1000; // texture
    const file = new Uint8Array(128 + 16);
    file.set(new Uint8Array(header.buffer));
    return file;
}

describe("InternalTexture._uploadedCompressedFormat", () => {
    const engines: Engine[] = [];

    beforeEach(() => {
        vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
    });

    afterEach(() => {
        for (const engine of engines.splice(0)) {
            engine.dispose();
        }
        vi.unstubAllGlobals();
    });

    function createEngine(doNotHandleContextLost: boolean): Engine {
        const { canvas, context, getExtension } = CreateMockWebGL2Canvas();
        (getExtension as unknown as Mock<(name: string) => unknown>).mockImplementation((name: string) => (name === "WEBGL_compressed_texture_s3tc" ? S3TC : null));
        Object.assign(context, { createTexture: () => ({}) });
        const engine = new Engine(canvas, false, { doNotHandleContextLost });
        engines.push(engine);
        return engine;
    }

    it.each([false, true])(
        "records the compression of a raw texture's last update, whether or not context loss is handled (doNotHandleContextLost: %s)",
        (doNotHandleContextLost) => {
            const engine = createEngine(doNotHandleContextLost);
            const texture = engine.createRawTexture(new Uint8Array(64), 4, 4, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
            expect(texture._uploadedCompressedFormat).toBeNull();

            engine.updateRawTexture(texture, new Uint8Array(16), Constants.TEXTUREFORMAT_RGBA, false, "COMPRESSED_RGBA_S3TC_DXT5_EXT", Constants.TEXTURETYPE_UNSIGNED_BYTE, false);
            expect(texture._uploadedCompressedFormat).toBe(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5);
            // Its format still describes the uncompressed texels
            expect(texture.format).toBe(Constants.TEXTUREFORMAT_RGBA);

            engine.updateRawTexture(texture, new Uint8Array(64), Constants.TEXTUREFORMAT_RGBA, false);
            expect(texture._uploadedCompressedFormat).toBeNull();
        }
    );

    it("records the compression of a DDS file's texels, which does not change the texture's format", () => {
        const engine = createEngine(false);
        const texture = engine.createRawTexture(null, 4, 4, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        const file = CreateDXT5DDS();
        DDSTools.UploadDDSLevels(engine, texture, file, DDSTools.GetDDSInfo(file), false, 1);

        expect(texture._uploadedCompressedFormat).toBe(Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5);
        expect(texture.format).toBe(Constants.TEXTUREFORMAT_RGBA);
    });
});
