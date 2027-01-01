import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RawCubeTexture } from "core/Materials/Textures/rawCubeTexture";
import { Scene } from "core/scene";
import "core/Shaders/postprocess.vertex";
import "core/Shaders/rgbdDecode.fragment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const faces = (value: number) => Array.from({ length: 6 }, () => new Uint8Array(16).fill(value));

describe("RawCubeTexture after the context is restored", () => {
    let engine: NullEngine;
    let scene: Scene;

    // What a restored context does to the textures
    const rebuildTextures = () => (engine as any)._rebuildInternalTextures();

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        vi.spyOn(engine, "createRawCubeTexture").mockImplementation((data, size, format, type, generateMipMaps, invertY, samplingMode) => {
            const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
            texture.isCube = true;
            texture.width = texture.height = size;
            texture.format = format;
            texture.type = type;
            texture.generateMipMaps = generateMipMaps;
            texture.invertY = invertY;
            texture.samplingMode = samplingMode;
            texture._bufferViewArray = data;
            texture._hardwareTexture = { setUsage: () => {} } as any;
            texture.isReady = true;
            return texture;
        });
        vi.spyOn(engine, "updateRawCubeTexture").mockImplementation((texture, data) => {
            texture._bufferViewArray = data;
        });
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    it("is created again with its last data, after each loss", () => {
        const texture = new RawCubeTexture(scene, faces(1), 2);
        const internalTexture = texture.getInternalTexture()!;
        const updated = faces(2);
        texture.update(updated, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE, false);

        for (let loss = 1; loss <= 2; loss++) {
            const lost = internalTexture._hardwareTexture;
            rebuildTextures();

            expect(engine.createRawCubeTexture).toHaveBeenCalledTimes(1 + loss);
            expect(vi.mocked(engine.createRawCubeTexture).mock.lastCall![0]).toBe(updated);
            expect(internalTexture._hardwareTexture).not.toBe(lost);
            expect(internalTexture.isReady).toBe(true);
        }
    });

    it("decodes its RGBD data again", async () => {
        // Decode each face through a post process, as WebGL2 and WebGPU do
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);
        const createRenderTarget = vi.spyOn(engine, "createRenderTargetCubeTexture");
        const decoded = () => createRenderTarget.mock.results.map((result) => result.value);

        const texture = new RawCubeTexture(scene, null, 2);
        const internalTexture = texture.getInternalTexture()!;
        await texture.updateRGBDAsync([faces(1), faces(1)]);
        // The data is decoded for the texture only, and not for a second one that waits for a loss
        expect(decoded()).toHaveLength(1);

        for (let loss = 1; loss <= 2; loss++) {
            const lost = internalTexture._hardwareTexture;
            rebuildTextures();
            expect(internalTexture.isReady).toBe(false);
            await vi.waitFor(() => expect(internalTexture.isReady).toBe(true));

            expect(decoded()).toHaveLength(1 + loss);
            expect(internalTexture._hardwareTexture).not.toBe(lost);
        }
    });
});
