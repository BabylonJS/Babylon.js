import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// Browser globals used inside page.evaluate. Core's webgpu.d.ts declares the WebGPU types but not these flag objects.
declare const GPUTextureUsage: { readonly COPY_SRC: number; readonly COPY_DST: number };
declare const GPUBufferUsage: { readonly COPY_DST: number; readonly MAP_READ: number };
declare const GPUMapMode: { readonly READ: number };

test("WebGPU writes and reads back an aligned compressed mip through the default upload path", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
    await skipOnPublishedBuildsUpToAsync(page, "9.38.0");
    await page.evaluate(async () => {
        const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
        window.engine = await window.BABYLON.WebGPUEngine.CreateAsync(canvas, { antialias: false, enableAllFeatures: true });
    });
    try {
        const result = await page.evaluate(async () => {
            const engine = window.engine as WebGPUEngine;
            const device = engine._device;
            const format = device.features.has("texture-compression-bc")
                ? "bc3-rgba-unorm"
                : device.features.has("texture-compression-etc2")
                  ? "etc2-rgba8unorm"
                  : device.features.has("texture-compression-astc")
                    ? "astc-4x4-unorm"
                    : null;
            if (!format) {
                return null;
            }

            // Three supported formats, each with 16 bytes per 4x4 block. Mip 1 has two 256-byte block rows.
            const texture = device.createTexture({ size: [128, 16, 2], mipLevelCount: 2, format, usage: GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
            const readback = device.createBuffer({ size: 512, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
            const upload = new Uint8Array(528).subarray(8, 520);
            for (let i = 0; i < upload.length; i++) {
                upload[i] = (i * 29 + 7) % 251;
            }

            const queue = device.queue;
            const writeTexture = queue.writeTexture;
            let writes = 0;
            queue.writeTexture = (...args) => {
                writes++;
                Reflect.apply(writeTexture, queue, args);
            };
            try {
                let error: GPUError | null;
                device.pushErrorScope("validation");
                try {
                    engine._textureHelper.updateTexture(upload, texture, 64, 8, 1, format, 1, 1);
                    const encoder = device.createCommandEncoder();
                    encoder.copyTextureToBuffer({ texture, mipLevel: 1, origin: [0, 0, 1] }, { buffer: readback, bytesPerRow: 256 }, [64, 8, 1]);
                    queue.submit([encoder.finish()]);
                } finally {
                    error = await device.popErrorScope();
                }
                if (error) {
                    throw new Error(error.message);
                }
                await readback.mapAsync(GPUMapMode.READ);
                return { writes, bytes: Array.from(new Uint8Array(readback.getMappedRange())) };
            } finally {
                queue.writeTexture = writeTexture;
                readback.destroy();
                texture.destroy();
            }
        });
        test.skip(result === null, "No supported block-compression feature on this adapter");
        expect(result?.writes).toBe(1);
        expect(result?.bytes).toEqual(Array.from({ length: 512 }, (_, i) => (i * 29 + 7) % 251));
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});
