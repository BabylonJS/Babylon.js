import { describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { UploadRadianceLevelsAsync } from "core/Misc/environmentTextureTools";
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
