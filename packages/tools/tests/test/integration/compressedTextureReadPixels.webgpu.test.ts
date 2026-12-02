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
                const bounds = [];
                for (const raw of [false, true]) {
                    const size = raw ? red.length : 4;
                    const storage = new Uint8Array(size + 2).fill(42);
                    const destination = storage.subarray(1, -1);
                    const result = await texture.readPixels(3, lastLevel, destination, false, raw, 1, 1, 1, 1);
                    const invalid = await Promise.allSettled([
                        texture.readPixels(3, lastLevel, null, false, raw, 2, 1, 1, 1),
                        texture.readPixels(3, lastLevel, null, false, raw, 0, 0, 3, 1),
                        texture.readPixels(3, lastLevel, destination.subarray(1), false, raw, 1, 1, 1, 1),
                    ]);
                    bounds.push({
                        sameView: result === destination,
                        bytes: Array.from(storage),
                        expected: [42, ...(raw ? red : [255, 0, 0, 255]), 42],
                        rejected: invalid.map((read) => read.status === "rejected" && read.reason instanceof RangeError),
                    });
                }
                return {
                    bounds,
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
        for (const region of readback.bounds) {
            expect(region.sameView).toBe(true);
            expect(region.bytes).toEqual(region.expected);
            expect(region.rejected).toEqual([true, true, true]);
        }
        expect(readback.length).toBe(readback.expectedLength);
        expect(readback.crop.slice(0, 12)).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255]);
        // Hardware sRGB decoding maps the half-intensity endpoint to linear. The BC1 endpoint uses 5 bits.
        expect(Math.abs(readback.crop[12] - (format === "astc-8x8-unorm-srgb" ? 55 : 59))).toBeLessThanOrEqual(1);
        expect(readback.crop.slice(13)).toEqual([0, 0, 255]);
        expect(readback.rawMatches).toBe(true);
        expect(readback.lastMip).toEqual([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
    });
}

test("decodes signed and HDR compressed texels to floats", async ({ page }) => {
    const { baseUrl } = getGlobalConfig();
    await page.goto(baseUrl + "/empty.html");
    await page.waitForFunction(() => window.BABYLON?.Tools);
    const supported = await page.evaluate(async () => (await navigator.gpu?.requestAdapter())?.features.has("texture-compression-bc"));
    test.skip(!supported, "Requires texture-compression-bc");
    await page.evaluate(evaluateInitEngineForVisualization, {
        engineName: "webgpu",
        useLargeWorldRendering: false,
        useReverseDepthBuffer: "false",
        useNonCompatibilityMode: "false",
        baseUrl,
    });
    const result = await page.evaluate(async () => {
        const engine = window.engine as import("core/Engines/webgpuEngine").WebGPUEngine;
        const device = engine._device;
        const pixels = [];
        const samples = [
            // BC4: signed endpoint -127, with every index selecting that endpoint.
            { format: "bc4-r-snorm", block: [129, 0, 0, 0, 0, 0, 0, 0] },
            // BC6H mode 11: both RGB endpoints have all ten bits set.
            { format: "bc6h-rgb-ufloat", block: [227, 255, 255, 255, 255, 255, 255, 255, 1, 0, 0, 0, 0, 0, 0, 0] },
        ] as const;
        device.pushErrorScope("validation");
        for (const { format, block } of samples) {
            const gpuTexture = device.createTexture({ size: [4, 4], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
            device.queue.writeTexture({ texture: gpuTexture }, Uint8Array.from(block), {}, [4, 4]);
            const texture = new window.BABYLON.BaseTexture(engine, engine.wrapWebGPUTexture(gpuTexture));
            try {
                const values = await texture.readPixels(0, 0, null, false, false, 3, 3, 1, 1);
                pixels.push({ float: values instanceof Float32Array, rgba: Array.from(values as Float32Array) });
            } finally {
                texture.dispose();
            }
        }
        return { pixels, error: (await device.popErrorScope())?.message };
    });
    expect(result.error).toBeUndefined();
    expect(result.pixels).toEqual([
        { float: true, rgba: [-1, 0, 0, 1] },
        { float: true, rgba: [65504, 65504, 65504, 1] },
    ]);
});
