import { describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { type EnvironmentTextureInfo } from "core/Misc/environmentTextureTools";
import { Scene } from "core/scene";
import { UploadEnvLevelsAsync, UploadIrradianceLevelsAsync, UploadRadianceLevelsAsync } from "core/Misc/environmentTextureTools";
import { _ENVTextureLoader } from "core/Materials/Textures/Loaders/envTextureLoader";
import "core/Shaders/postprocess.vertex";
import "core/Shaders/rgbdDecode.fragment";

describe("UploadRadianceLevelsAsync", () => {
    it("settles and releases its temporary textures when no scene is left to decode with", async () => {
        const engine = new NullEngine();
        // Take the path that decodes each face through a post process, as WebGL2 and WebGPU do.
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);

        const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
        texture.isCube = true;
        texture.width = texture.height = 2;
        const createTexture = vi.spyOn(engine, "createTexture");
        const createObjectURL = vi.spyOn(URL, "createObjectURL");
        const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");
        const swapAndDie = vi.spyOn(RenderTargetWrapper.prototype, "_swapAndDie");
        const rttDispose = vi.spyOn(RenderTargetWrapper.prototype, "dispose");
        const faces = () => Array.from({ length: 6 }, () => new Uint8Array(4));

        // No scene exists, as when the scene that loaded the environment is disposed while its images are decoding.
        const upload = UploadRadianceLevelsAsync(texture, [faces(), faces()]);
        // Disposing that scene also disposed the texture being uploaded to.
        texture.dispose();
        const settled = await Promise.race([upload.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))]);

        expect(settled).toBe(true);
        // One temporary texture and one blob URL per face and level, all released; the decode post process is disposed.
        expect(createTexture).toHaveBeenCalledTimes(12);
        for (const result of createTexture.mock.results) {
            expect((result.value as InternalTexture)._references).toBe(0);
        }
        expect(revokeObjectURL).toHaveBeenCalledTimes(createObjectURL.mock.calls.length);
        expect(engine.postProcesses.length).toBe(0);
        // The decoded data is not swapped into the disposed texture (which would revive it); the render target is released instead.
        expect(swapAndDie).not.toHaveBeenCalled();
        expect(rttDispose).toHaveBeenCalledTimes(1);
        engine.dispose();
    });
});

describe("UploadRadianceLevelsAsync without a scene", () => {
    it("rejects and leaves a texture still in use not ready, without swapping undecoded data into it", async () => {
        vi.restoreAllMocks();
        const engine = new NullEngine();
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);

        // A cube texture created with the engine, before any scene: it stays in use while its images decode
        const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
        texture.isCube = true;
        texture.width = texture.height = 2;
        const createTexture = vi.spyOn(engine, "createTexture");
        const createObjectURL = vi.spyOn(URL, "createObjectURL");
        const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");
        const swapAndDie = vi.spyOn(RenderTargetWrapper.prototype, "_swapAndDie");
        const rttDispose = vi.spyOn(RenderTargetWrapper.prototype, "dispose");
        const faces = () => Array.from({ length: 6 }, () => new Uint8Array(4));

        await expect(UploadRadianceLevelsAsync(texture, [faces(), faces()])).rejects.toThrow("needs a scene");

        expect(texture.isReady).toBe(false);
        expect(swapAndDie).not.toHaveBeenCalled();
        // the temporary textures, blob URLs, render target and post process are released
        expect(createTexture).toHaveBeenCalledTimes(12);
        for (const result of createTexture.mock.results) {
            expect((result.value as InternalTexture)._references).toBe(0);
        }
        expect(revokeObjectURL).toHaveBeenCalledTimes(createObjectURL.mock.calls.length);
        expect(rttDispose).toHaveBeenCalledTimes(1);
        expect(engine.postProcesses.length).toBe(0);
        engine.dispose();
    });
});

describe("UploadRadianceLevelsAsync with its engine disposed", () => {
    it("settles quietly and releases its temporary textures when the engine is disposed while the images decode", async () => {
        vi.restoreAllMocks();
        const engine = new NullEngine();
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);
        new Scene(engine);

        // A texture still referenced (like one an application keeps) when the engine is disposed, as when a viewer is removed
        const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
        texture.isCube = true;
        texture.width = texture.height = 2;
        const swapAndDie = vi.spyOn(RenderTargetWrapper.prototype, "_swapAndDie");
        const rttDispose = vi.spyOn(RenderTargetWrapper.prototype, "dispose");
        const faces = () => Array.from({ length: 6 }, () => new Uint8Array(4));

        const upload = UploadRadianceLevelsAsync(texture, [faces(), faces()]);
        engine.dispose();
        await expect(upload).resolves.toBeUndefined();

        expect(swapAndDie).not.toHaveBeenCalled();
        expect(rttDispose).toHaveBeenCalledTimes(1);
        expect(texture.isReady).toBe(false);
    });
});

describe("UploadIrradianceLevelsAsync with its engine disposed", () => {
    it("uploads no missing mipmap and generates none when the engine is disposed while the images decode", async () => {
        vi.restoreAllMocks();
        const engine = new NullEngine();
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);
        new Scene(engine);

        const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
        texture.isCube = true;
        texture.width = texture.height = 2;
        const uploadArrayBufferView = vi.spyOn(engine, "_uploadArrayBufferViewToTexture");
        const generateMipMapsForCubemap = vi.spyOn(engine, "generateMipMapsForCubemap").mockImplementation(() => {});
        const swapAndDie = vi.spyOn(RenderTargetWrapper.prototype, "_swapAndDie");

        // a single level of a 2x2 irradiance texture: its second level is one to fill
        const upload = UploadIrradianceLevelsAsync(
            texture,
            Array.from({ length: 6 }, () => new Uint8Array(4)),
            2
        );
        engine.dispose();
        await expect(upload).resolves.toBeUndefined();

        expect(uploadArrayBufferView).not.toHaveBeenCalled();
        expect(generateMipMapsForCubemap).not.toHaveBeenCalled();
        expect(swapAndDie).not.toHaveBeenCalled();
        expect(texture._irradianceTexture!.getInternalTexture()!.isReady).toBe(false);
    });
});

describe("_ENVTextureLoader with its engine disposed", () => {
    it("neither flags the texture ready nor notifies its load when the engine is disposed while the images decode", async () => {
        vi.restoreAllMocks();
        const engine = new NullEngine();
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        const decoded = vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);
        new Scene(engine);

        // A 2x2 .env file: magic bytes, its manifest, then two specular levels of six one-byte faces
        const manifest = JSON.stringify({
            version: 2,
            width: 2,
            imageType: "image/png",
            specular: { mipmaps: Array.from({ length: 12 }, (_, index) => ({ position: index, length: 1 })), lodGenerationScale: 0.8 },
        });
        const data = new Uint8Array([0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36, ...Array.from(manifest, (c) => c.charCodeAt(0)), 0, ...new Uint8Array(12)]);
        // A texture still referenced when the engine is disposed, as when a viewer is removed
        const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
        texture.isCube = true;
        const loaded = vi.fn();
        texture.onLoadedObservable.add(loaded);
        const onLoad = vi.fn();
        const onError = vi.fn();

        new _ENVTextureLoader().loadCubeData(data, texture, false, onLoad, onError);
        engine.dispose();
        await vi.waitFor(() => expect(decoded).toHaveBeenCalledTimes(12));
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(texture.isReady).toBe(false);
        expect(loaded).not.toHaveBeenCalled();
        expect(onLoad).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
        expect(texture.onLoadedObservable.hasObservers()).toBe(false);
    });
});

describe("UploadEnvLevelsAsync", () => {
    it("does not create the irradiance texture again when the environment texture is released while decoding", async () => {
        const engine = new NullEngine();
        const caps = engine.getCaps();
        caps.textureLOD = true;
        caps.textureHalfFloatRender = true;
        caps.textureHalfFloatLinearFiltering = true;
        engine._features.supportRenderAndCopyToLodForFloatTextures = true;
        engine._features.forceBitmapOverHTMLImageElement = true;
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue({ width: 1, height: 1, close: () => {} } as ImageBitmap);
        new Scene(engine);

        // A 2x2 .env with an irradiance texture: two specular levels and one irradiance level of six one-byte faces each
        const face = (index: number) => ({ position: index, length: 1 });
        const info = {
            version: 2,
            width: 2,
            imageType: "image/png",
            binaryDataPosition: 0,
            specular: { mipmaps: Array.from({ length: 12 }, (_, index) => face(index)), lodGenerationScale: 0.8 },
            irradiance: { irradianceTexture: { size: 2, faces: Array.from({ length: 6 }, (_, index) => face(12 + index)) } },
        } as unknown as EnvironmentTextureInfo;
        const texture = new InternalTexture(engine, InternalTextureSource.CubeRaw);
        texture.isCube = true;
        texture.width = texture.height = 2;
        const generateMipMapsForCubemap = vi.spyOn(engine, "generateMipMapsForCubemap").mockImplementation(() => {});

        const upload = UploadEnvLevelsAsync(texture, new Uint8Array(18), info);
        const irradianceTexture = texture._irradianceTexture!;
        const irradiance = irradianceTexture.getInternalTexture()!;
        // Disposing the scene that loaded the environment releases the texture, and the engine its irradiance texture (the NullEngine
        // does not)
        texture.dispose();
        irradianceTexture.dispose();
        expect(irradiance._references).toBe(0);
        await upload;

        expect(generateMipMapsForCubemap).not.toHaveBeenCalled();
        expect(irradiance.isReady).toBe(false);
        engine.dispose();
    });
});
