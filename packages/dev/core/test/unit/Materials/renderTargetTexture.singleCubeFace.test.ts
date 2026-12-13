import { describe, expect, it, vi } from "vitest";
import { ThinWebGPUEngine } from "core/Engines/thinWebGPUEngine";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture.pure";

describe("Single-face cubemap rendering and WebGPU single-face mipgen", () => {
    it("ThinWebGPUEngine._generateMipmaps updates only the requested cube face when faceIndex is in 0..5", () => {
        const generateMipmaps = vi.fn();
        const generateCubeMipmaps = vi.fn();
        const engine = Object.create(ThinWebGPUEngine.prototype) as any;
        engine._renderEncoder = {};
        engine._lazyClearTarget = null;
        engine._endCurrentRenderPass = vi.fn();
        engine._textureHelper = { generateMipmaps, generateCubeMipmaps };

        const hw = {};
        const cubeTex = { isCube: true, is3D: false, width: 64, height: 64, depth: 1, _hardwareTexture: hw } as any;

        engine._generateMipmaps(cubeTex, undefined, 3);
        expect(generateMipmaps).toHaveBeenCalledTimes(1);
        expect(generateMipmaps).toHaveBeenCalledWith(hw, 7, 3, engine._renderEncoder);
        expect(generateCubeMipmaps).not.toHaveBeenCalled();

        engine._generateMipmaps(cubeTex);
        expect(generateCubeMipmaps).toHaveBeenCalledTimes(1);
        expect(generateCubeMipmaps).toHaveBeenCalledWith(hw, 7, engine._renderEncoder);
    });

    it("RenderTargetTexture._renderToTarget generates single-face mips on WebGPU without full 6-face regen on face 5", () => {
        const generateMipmaps = vi.fn();
        const generateMipMapsForCubemap = vi.fn();
        const fakeEngine = { isWebGPU: true, generateMipmaps, generateMipMapsForCubemap };
        const fakeScene = { getEngine: () => fakeEngine };

        const rtt = Object.create(RenderTargetTexture.prototype) as any;
        rtt.getScene = () => fakeScene;
        rtt._prepareFrame = vi.fn();
        rtt._objectRenderer = { render: vi.fn() };
        rtt._unbindFrameBuffer = vi.fn();
        rtt._texture = { isCube: true, generateMipMaps: true };

        rtt._singleCubeFaceIndex = 5;
        rtt._renderToTarget(5, false, false);
        expect(generateMipmaps).toHaveBeenCalledTimes(1);
        expect(generateMipmaps).toHaveBeenCalledWith(rtt._texture, 5);
        expect(generateMipMapsForCubemap).not.toHaveBeenCalled();

        rtt._singleCubeFaceIndex = -1;
        rtt._renderToTarget(5, false, false);
        expect(generateMipMapsForCubemap).toHaveBeenCalledTimes(1);
        expect(generateMipMapsForCubemap).toHaveBeenCalledWith(rtt._texture, true);
    });

    it("RenderTargetTexture._renderToTarget keeps full cubemap mipgen on face 5 for non-WebGPU engines", () => {
        const generateMipmaps = vi.fn();
        const generateMipMapsForCubemap = vi.fn();
        const fakeEngine = { isWebGPU: false, generateMipmaps, generateMipMapsForCubemap };
        const fakeScene = { getEngine: () => fakeEngine };

        const rtt = Object.create(RenderTargetTexture.prototype) as any;
        rtt.getScene = () => fakeScene;
        rtt._prepareFrame = vi.fn();
        rtt._objectRenderer = { render: vi.fn() };
        rtt._unbindFrameBuffer = vi.fn();
        rtt._texture = { isCube: true, generateMipMaps: true };

        rtt._singleCubeFaceIndex = 2;
        rtt._renderToTarget(2, false, false);
        expect(generateMipmaps).not.toHaveBeenCalled();
        expect(generateMipMapsForCubemap).not.toHaveBeenCalled();

        rtt._singleCubeFaceIndex = 5;
        rtt._renderToTarget(5, false, false);
        expect(generateMipMapsForCubemap).toHaveBeenCalledTimes(1);
    });
});
