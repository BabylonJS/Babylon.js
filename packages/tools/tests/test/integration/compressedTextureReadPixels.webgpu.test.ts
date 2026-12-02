import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

for (const format of ["astc-8x8-unorm-srgb", "bc1-rgba-unorm-srgb"] as const) {
    test(`reads decoded texels and raw blocks from a compressed cube face and mip (${format})`, async ({ page }) => {
        const { baseUrl } = getGlobalConfig();
        await page.goto(baseUrl + "/empty.html");
        await page.waitForFunction(() => window.BABYLON?.Tools);
        const feature = format === "astc-8x8-unorm-srgb" ? "texture-compression-astc" : "texture-compression-bc";
        const supported = await page.evaluate(async (feature) => (await navigator.gpu?.requestAdapter())?.features.has(feature), feature);
        test.skip(!supported, `Requires ${feature}`);
        await page.evaluate(evaluateInitEngineForVisualization, {
            engineName: "webgpu",
            useLargeWorldRendering: false,
            useReverseDepthBuffer: "false",
            useNonCompatibilityMode: "false",
            baseUrl,
        });

        const readback = await page.evaluate(async (format) => {
            const engine = window.engine as import("core/Engines/webgpuEngine").WebGPUEngine;
            const device = engine._device;
            const astc = format === "astc-8x8-unorm-srgb";
            const blockWidth = astc ? 8 : 4;
            // ASTC constant-color blocks and BC1 blocks with a single RGB565 endpoint.
            const red = astc ? [252, 253, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255] : [0, 248, 0, 0, 0, 0, 0, 0];
            const green = astc ? [252, 253, 255, 255, 255, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255] : [224, 7, 0, 0, 0, 0, 0, 0];
            const halfRed = astc ? [252, 253, 255, 255, 255, 255, 255, 255, 128, 128, 0, 0, 0, 0, 255, 255] : [0, 128, 0, 0, 0, 0, 0, 0];
            const blocks = Uint8Array.from([...red, ...green, ...green, ...halfRed]);
            const size = 5 * blockWidth;
            const lastLevel = Math.log2(blockWidth) + 1; // 5 blocks across reduce to 2 texels at this mip.
            device.pushErrorScope("validation");
            const gpuTexture = device.createTexture({
                size: [size, size, 6],
                format,
                mipLevelCount: lastLevel + 1,
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
            });
            device.queue.writeTexture({ texture: gpuTexture, origin: [0, 0, 3], mipLevel: 1 }, blocks, { bytesPerRow: 2 * red.length }, [2 * blockWidth, 2 * blockWidth]);
            device.queue.writeTexture({ texture: gpuTexture, origin: [0, 0, 3], mipLevel: lastLevel }, Uint8Array.from(red), {}, [blockWidth, blockWidth]);
            const internal = engine.wrapWebGPUTexture(gpuTexture);
            internal.isCube = true;
            const texture = new window.BABYLON.BaseTexture(engine, internal);
            try {
                const texels = (await texture.readPixels(3, 1)) as Uint8Array;
                const raw = (await texture.readPixels(3, 1, null, false, true, 0, 0, 2 * blockWidth, 2 * blockWidth)) as Uint8Array;
                // The center 2 x 2 texels touch all four blocks.
                const crop = (await texture.readPixels(3, 1, null, false, false, blockWidth - 1, blockWidth - 1, 2, 2)) as Uint8Array;
                const lastMip = (await texture.readPixels(3, lastLevel)) as Uint8Array;
                return {
                    lastMip: Array.from(lastMip),
                    length: texels.length,
                    expectedLength: (size / 2) ** 2 * 4,
                    crop: Array.from(crop),
                    rawMatches: raw.length === blocks.length && raw.every((v, i) => v === blocks[i]),
                    error: (await device.popErrorScope())?.message,
                };
            } finally {
                texture.dispose();
            }
        }, format);

        expect(readback.error).toBeUndefined();
        expect(readback.length).toBe(readback.expectedLength);
        expect(readback.crop.slice(0, 12)).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]);
        // Hardware sRGB decoding maps the half-intensity endpoint to linear. The BC1 endpoint uses 5 bits.
        expect(Math.abs(readback.crop[12] - (format === "astc-8x8-unorm-srgb" ? 55 : 59))).toBeLessThanOrEqual(1);
        expect(readback.crop.slice(13)).toEqual([0, 0, 255]);
        expect(readback.rawMatches).toBe(true);
        expect(readback.lastMip).toEqual([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
    });
}
