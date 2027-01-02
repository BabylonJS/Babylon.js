import * as fs from "fs";
import * as path from "path";
import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// A browser global used inside page.evaluate. Core's webgpu.d.ts declares the WebGPU types but not this flag object.
declare const GPUTextureUsage: { readonly COPY_SRC: number; readonly COPY_DST: number; readonly TEXTURE_BINDING: number; readonly RENDER_ATTACHMENT: number };

test.beforeEach(async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
    await skipOnPublishedBuildsUpToAsync(page, "9.38.0");
    await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });
});

test("WebGPU uploads decoded ImageData, with and without copyExternalImageToTexture", async ({ page }) => {
    try {
        const result = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;
            const queue = engine._device.queue;

            // One column, two rows: red on top, green with alpha 128 below.
            const pixels = [255, 0, 0, 255, 0, 255, 0, 128];
            const createImageData = () => new ImageData(new Uint8ClampedArray(pixels), 1, 2);
            // The same pixels as a decoder record rather than a platform ImageData.
            const createRecord = () => ({ width: 1, height: 2, data: new Uint8ClampedArray(pixels), colorSpace: "srgb" });
            // A decoder record that also claims the ImageData tag, as polyfills can.
            const createTaggedRecord = () => ({ ...createRecord(), [Symbol.toStringTag]: "ImageData" });

            const fromHalfFloat = (value: number) => {
                const exponent = (value >> 10) & 0x1f;
                const mantissa = value & 0x3ff;
                const magnitude = exponent === 0 ? mantissa * 2 ** -24 : (1 + mantissa / 1024) * 2 ** (exponent - 15);
                return value & 0x8000 ? -magnitude : magnitude;
            };

            const read = async (texture: InternalTexture) => {
                const gpuTexture = texture._hardwareTexture!.underlyingResource as GPUTexture;
                const data = await engine._textureHelper.readPixels(gpuTexture, 0, 0, 1, 2, gpuTexture.format, 0, 0, null, true);
                if (gpuTexture.format === "rgba16float") {
                    return Array.from(new Uint16Array(data.buffer, data.byteOffset, 8), (value) => Math.round(fromHalfFloat(value) * 255));
                }
                return Array.from(new Uint8Array(data.buffer, data.byteOffset, 8));
            };

            // A host whose image decoder returns ImageData, through the engine's createImageBitmap hook. Each decode returns the next source.
            const withDecoder = async <T>(sources: (() => unknown)[], load: () => Promise<T>) => {
                const createImageBitmap = engine.createImageBitmap;
                let next = 0;
                engine.createImageBitmap = (async () => sources[Math.min(next++, sources.length - 1)]()) as unknown as typeof engine.createImageBitmap;
                try {
                    return await load();
                } finally {
                    engine.createImageBitmap = createImageBitmap;
                }
            };

            const loadTexture = async (invertY: boolean, source: () => unknown = createImageData, format: number | null = null) =>
                await withDecoder([source], async () => {
                    const texture = await new Promise<InternalTexture>((resolve, reject) => {
                        engine.createTexture(
                            "data:image/png;base64,AAAA",
                            true,
                            invertY,
                            null,
                            BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                            (loaded) => resolve(loaded),
                            (message) => reject(new Error(message)),
                            null,
                            null,
                            format,
                            ".png"
                        );
                    });
                    return { format: (texture._hardwareTexture!.underlyingResource as GPUTexture).format, pixels: await read(texture) };
                });

            // A source the upload rejects, followed by the fallback texture, which the same internal texture loads.
            const loadFallbackAfterRejectedSource = async () =>
                await withDecoder([() => new ImageData(new Uint8ClampedArray(pixels), 1, 2, { colorSpace: "display-p3" }), createImageData], async () => {
                    let rejection = "";
                    const texture = engine.createTexture(
                        "data:image/png;base64,AAAA",
                        true,
                        false,
                        null,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        null,
                        (_message, exception) => (rejection = String(exception)),
                        null,
                        null,
                        null,
                        ".png"
                    );
                    await new Promise<void>((resolve) => texture.onLoadedObservable.addOnce(() => resolve()));
                    return { rejection, format: (texture._hardwareTexture!.underlyingResource as GPUTexture).format, pixels: await read(texture) };
                });

            // Decoded pixels passed as the buffer of a texture without a URL, as the .env expansion passes a decoded face.
            const loadFromBuffer = async (invertY: boolean, source: () => unknown) => {
                const texture = await new Promise<InternalTexture>((resolve, reject) => {
                    setTimeout(() => reject(new Error("the texture did not load")), 5000);
                    engine.createTexture(
                        null,
                        true,
                        invertY,
                        null,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        (loaded) => resolve(loaded),
                        (message) => reject(new Error(message)),
                        source() as ImageBitmap
                    );
                });
                return { format: (texture._hardwareTexture!.underlyingResource as GPUTexture).format, pixels: await read(texture) };
            };

            // A dynamic texture updated from ImageData, flipped and premultiplied.
            const updateDynamicTexture = async () => {
                const texture = engine.createDynamicTexture(1, 2, false, BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
                engine.updateDynamicTexture(texture, createImageData(), true, true);
                return { format: (texture._hardwareTexture!.underlyingResource as GPUTexture).format, pixels: await read(texture) };
            };

            // The half float destination that RGBD expansion uses for decoded images.
            const uploadHalfFloat = async () => {
                const texture = engine.createRawTexture(
                    null,
                    1,
                    2,
                    BABYLON.Constants.TEXTUREFORMAT_RGBA,
                    false,
                    false,
                    BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                    null,
                    BABYLON.Constants.TEXTURETYPE_HALF_FLOAT
                );
                texture.invertY = false;
                engine._uploadImageToTexture(texture, createImageData() as unknown as ImageBitmap);
                return { format: (texture._hardwareTexture!.underlyingResource as GPUTexture).format, pixels: await read(texture) };
            };

            // A wrapped texture that writeTexture can fill but copyExternalImageToTexture can't, as it can't be rendered to.
            const updateWrappedTexture = async (source: () => unknown) => {
                const gpuTexture = engine._device.createTexture({
                    size: [1, 2],
                    format: "rgba8unorm",
                    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
                });
                try {
                    const texture = engine.wrapWebGPUTexture(gpuTexture);
                    engine.updateDynamicTexture(texture, source() as ImageData, false, false);
                    return { format: gpuTexture.format, pixels: await read(texture) };
                } finally {
                    gpuTexture.destroy();
                }
            };

            const run = async () => {
                engine._device.pushErrorScope("validation");
                // Each case reports its own failure, so one failing case doesn't hide the others.
                const attempt = async <T>(upload: () => Promise<T>) => {
                    try {
                        return await upload();
                    } catch (e) {
                        return { error: String(e) };
                    }
                };
                const results = {
                    upright: await attempt(async () => await loadTexture(false)),
                    flipped: await attempt(async () => await loadTexture(true)),
                    record: await attempt(async () => await loadTexture(false, createRecord)),
                    taggedRecord: await attempt(async () => await loadTexture(false, createTaggedRecord)),
                    // copyExternalImageToTexture can't write integer textures.
                    integer: await attempt(async () => await loadTexture(false, createImageData, BABYLON.Constants.TEXTUREFORMAT_RGBA_INTEGER)),
                    buffer: await attempt(async () => await loadFromBuffer(true, createImageData)),
                    bufferRecord: await attempt(async () => await loadFromBuffer(false, createRecord)),
                    dynamic: await attempt(updateDynamicTexture),
                    halfFloat: await attempt(uploadHalfFloat),
                    wrapped: await attempt(async () => await updateWrappedTexture(createImageData)),
                    wrappedRecord: await attempt(async () => await updateWrappedTexture(createRecord)),
                };
                const error = await engine._device.popErrorScope();
                return { ...results, error: error?.message ?? null };
            };

            const external = await run();

            // A display-p3 ImageData only the external copy converts, created in this realm and in an iframe's.
            const uploadDisplayP3 = async (imageDataClass: typeof ImageData) => {
                try {
                    const texture = engine.createDynamicTexture(1, 2, false, BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
                    engine.updateDynamicTexture(texture, new imageDataClass(new Uint8ClampedArray(pixels), 1, 2, { colorSpace: "display-p3" }), false, false);
                    return await read(texture);
                } catch (e) {
                    return String(e);
                }
            };
            const iframe = document.createElement("iframe");
            document.body.appendChild(iframe);
            const crossRealm = {
                sameRealm: await uploadDisplayP3(ImageData),
                otherRealm: await uploadDisplayP3((iframe.contentWindow as Window & typeof globalThis).ImageData),
            };
            iframe.remove();
            // Hide the method and the DOM image class, as on hosts without them.
            const htmlImageElement = window.HTMLImageElement;
            Object.defineProperty(queue, "copyExternalImageToTexture", { value: undefined, configurable: true });
            Object.defineProperty(window, "HTMLImageElement", { value: undefined, configurable: true, writable: true });
            try {
                return { external, crossRealm, decoded: await run(), fallback: await loadFallbackAfterRejectedSource() };
            } finally {
                Object.defineProperty(window, "HTMLImageElement", { value: htmlImageElement, configurable: true, writable: true });
                delete (queue as { copyExternalImageToTexture?: unknown }).copyExternalImageToTexture;
            }
        });

        const expected = {
            upright: { format: "rgba8unorm", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            flipped: { format: "rgba8unorm", pixels: [0, 255, 0, 128, 255, 0, 0, 255] },
            record: { format: "rgba8unorm", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            taggedRecord: { format: "rgba8unorm", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            integer: { format: "rgba8uint", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            buffer: { format: "rgba8unorm", pixels: [0, 255, 0, 128, 255, 0, 0, 255] },
            bufferRecord: { format: "rgba8unorm", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            dynamic: { format: "rgba8unorm", pixels: [0, 128, 0, 128, 255, 0, 0, 255] },
            halfFloat: { format: "rgba16float", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            wrapped: { format: "rgba8unorm", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            wrappedRecord: { format: "rgba8unorm", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
            error: null,
        };
        expect(result.external, "with copyExternalImageToTexture").toEqual(expected);
        expect(result.decoded, "without copyExternalImageToTexture").toEqual(expected);
        // An ImageData from another realm still goes to copyExternalImageToTexture.
        expect(Array.isArray(result.crossRealm.sameRealm), JSON.stringify(result.crossRealm)).toBe(true);
        expect(result.crossRealm.otherRealm).toEqual(result.crossRealm.sameRealm);
        // The rejected display-p3 source must not leave an empty GPU texture behind for the fallback.
        expect(result.fallback.rejection).toMatch(/display-p3/);
        expect(result.fallback.pixels).toEqual(expected.upright.pixels);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});

test("WebGPU expands .env faces that the host decodes to ImageData", async ({ page }) => {
    const envData = fs.readFileSync(path.resolve(__dirname, "../../../playground/public/textures/environment.env")).toString("base64");
    try {
        const result = await page.evaluate(async (envData) => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;
            const queue = engine._device.queue;
            const copyExternalImageToTexture = queue.copyExternalImageToTexture.bind(queue);
            const scene = new BABYLON.Scene(engine);
            const bytes = Uint8Array.from(atob(envData), (c) => c.charCodeAt(0));

            // A host decoder: the bytes of the decoded image, exactly, as ImageData.
            const decodeToImageData = async (blob: Blob, options?: ImageBitmapOptions) => {
                const bitmap = await createImageBitmap(blob, options);
                const { width, height } = bitmap;
                const gpuTexture = engine._device.createTexture({
                    size: [width, height],
                    format: "rgba8unorm",
                    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
                });
                copyExternalImageToTexture({ source: bitmap }, { texture: gpuTexture }, [width, height]);
                const data = await engine._textureHelper.readPixels(gpuTexture, 0, 0, width, height, "rgba8unorm", 0, 0, null, true);
                gpuTexture.destroy();
                bitmap.close();
                return new ImageData(new Uint8ClampedArray(new Uint8Array(data.buffer, data.byteOffset, width * height * 4)), width, height);
            };

            // Loads the .env file and reads back each face of its first mip level.
            const loadEnv = async (decodeToPixels: boolean) => {
                const createImageBitmapOfEngine = engine.createImageBitmap;
                if (decodeToPixels) {
                    engine.createImageBitmap = decodeToImageData as unknown as typeof engine.createImageBitmap;
                }
                try {
                    const texture = await new Promise<InstanceType<typeof BABYLON.CubeTexture>>((resolve, reject) => {
                        setTimeout(() => reject(new Error("the .env texture did not load")), 10000);
                        const cubeTexture: InstanceType<typeof BABYLON.CubeTexture> = new BABYLON.CubeTexture("environment.env", scene, {
                            buffer: bytes,
                            prefiltered: true,
                            forcedExtension: ".env",
                            onLoad: () => resolve(cubeTexture),
                            onError: (message, exception) => reject(new Error(`${message}: ${String(exception)}`)),
                        });
                    });
                    const faces: number[][] = [];
                    for (let face = 0; face < 6; face++) {
                        faces.push(Array.from((await texture.readPixels(face, 0)) as Float32Array));
                    }
                    texture.dispose();
                    return faces;
                } finally {
                    engine.createImageBitmap = createImageBitmapOfEngine;
                }
            };

            // The faces the browser's own ImageBitmap decoding gives.
            const expected = await loadEnv(false);
            const compare = async () => {
                try {
                    const decoded = await loadEnv(true);
                    return {
                        // Each face has light in it, so matching faces are not two empty ones. The decoding writes an alpha of 1 even where there's no light.
                        lit: expected.map((face) => face.some((value, i) => i % 4 !== 3 && value > 0)),
                        mismatches: decoded.map((face, index) => face.filter((value, i) => value !== expected[index][i]).length),
                    };
                } catch (e) {
                    return { error: String(e) };
                }
            };

            const external = await compare();
            // Hide the method, as on hosts without it: the decoded faces are uploaded as raw data.
            Object.defineProperty(queue, "copyExternalImageToTexture", { value: undefined, configurable: true });
            try {
                return { external, decoded: await compare() };
            } finally {
                delete (queue as { copyExternalImageToTexture?: unknown }).copyExternalImageToTexture;
                scene.dispose();
            }
        }, envData);

        const expected = { lit: [true, true, true, true, true, true], mismatches: [0, 0, 0, 0, 0, 0] };
        expect(result.external, "with copyExternalImageToTexture").toEqual(expected);
        expect(result.decoded, "without copyExternalImageToTexture").toEqual(expected);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});

test("WebGPU rebuilds textures of decoded pixels after the device is lost", async ({ page }) => {
    try {
        const result = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;

            // One column, two rows: red on top, green with alpha 128 below.
            const pixels = [255, 0, 0, 255, 0, 255, 0, 128];
            const createImageData = () => new ImageData(new Uint8ClampedArray(pixels), 1, 2);
            const createRecord = () => ({ width: 1, height: 2, data: new Uint8ClampedArray(pixels) });

            const read = async (texture: InternalTexture) => {
                const gpuTexture = texture._hardwareTexture!.underlyingResource as GPUTexture;
                const data = await engine._textureHelper.readPixels(gpuTexture, 0, 0, 1, 2, gpuTexture.format, 0, 0, null, true);
                return Array.from(new Uint8Array(data.buffer, data.byteOffset, 8));
            };

            const load = async (url: string | null, buffer: unknown) =>
                await new Promise<InternalTexture>((resolve, reject) => {
                    setTimeout(() => reject(new Error("the texture did not load")), 5000);
                    engine.createTexture(
                        url,
                        true,
                        false,
                        null,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        (loaded) => resolve(loaded),
                        (message) => reject(new Error(message)),
                        buffer as ImageBitmap
                    );
                });

            // A blob URL the host decodes to ImageData: the texture keeps the decoded image to rebuild from, and the URL is revoked.
            const loadBlob = async () => {
                const url = URL.createObjectURL(new Blob(["decoded by the host"]));
                const createImageBitmap = engine.createImageBitmap;
                engine.createImageBitmap = (async () => createImageData()) as unknown as typeof engine.createImageBitmap;
                try {
                    return await load(url, null);
                } finally {
                    engine.createImageBitmap = createImageBitmap;
                    URL.revokeObjectURL(url);
                }
            };

            const textures = {
                imageData: await load(null, createImageData()),
                record: await load(null, createRecord()),
                blob: await loadBlob(),
            };
            const readAll = async () => {
                const results: Record<string, number[] | string> = {};
                for (const [name, texture] of Object.entries(textures)) {
                    try {
                        // The rebuild reloads each texture into a proxy, and swaps it in once loaded.
                        await new Promise<void>((resolve, reject) => {
                            setTimeout(() => reject(new Error("the texture was not rebuilt")), 5000);
                            const check = () => (texture.isReady ? resolve() : setTimeout(check, 10));
                            check();
                        });
                        results[name] = await read(texture);
                    } catch (e) {
                        results[name] = String(e);
                    }
                }
                return results;
            };

            const beforeLoss = await readAll();
            const restored = new Promise<void>((resolve) => engine.onContextRestoredObservable.addOnce(() => resolve()));
            engine._device.destroy();
            await restored;
            return { beforeLoss, afterRestoration: await readAll() };
        });

        const pixels = [255, 0, 0, 255, 0, 255, 0, 128];
        const expected = { imageData: pixels, record: pixels, blob: pixels };
        expect(result.beforeLoss, "before the device is lost").toEqual(expected);
        expect(result.afterRestoration, "after the device is restored").toEqual(expected);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});

test("WebGPU reports decoded-pixel buffers it can't upload as failed loads", async ({ page }) => {
    try {
        const result = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine as WebGPUEngine;
            const scene = new BABYLON.Scene(engine);

            const load = async (url: string | null, buffer: unknown) => {
                const callbacks: string[] = [];
                try {
                    const texture = engine.createTexture(
                        url,
                        true,
                        false,
                        scene,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                        () => callbacks.push("onLoad"),
                        (message, exception) => callbacks.push(`onError: ${message}: ${String(exception)}`),
                        buffer as ImageBitmap
                    );
                    // The fallback texture loads in place of the rejected pixels, and the scene stops waiting for it.
                    await new Promise<void>((resolve, reject) => {
                        setTimeout(() => reject(new Error("the fallback texture did not load")), 5000);
                        const check = () => (texture.isReady && scene.getWaitingItemsCount() === 0 ? resolve() : setTimeout(check, 10));
                        check();
                    });
                    return { callbacks, fallbackWidth: (texture._hardwareTexture!.underlyingResource as GPUTexture).width };
                } catch (e) {
                    return { callbacks, error: String(e) };
                }
            };

            engine._device.pushErrorScope("validation");
            const results = {
                // Fewer bytes than the width and height need.
                short: await load(null, { width: 2, height: 2, data: new Uint8Array(4) }),
                // The same, named by a data URL, as Texture.LoadFromDataString names its buffers.
                shortNamed: await load("data:face.png", { width: 2, height: 2, data: new Uint8Array(4) }),
                // No pixels at all, which WebGPU can't make a texture of.
                empty: await load(null, { width: 0, height: 1, data: new Uint8Array(0) }),
                // A width that is not an integer.
                fractional: await load(null, { width: 1.5, height: 2, data: new Uint8Array(12) }),
            };
            const error = await engine._device.popErrorScope();

            // An onLoad callback that throws once the pixels are uploaded is not a failed upload.
            const callbacks: string[] = [];
            let thrown = "";
            let loadedTexture: InternalTexture | null = null;
            try {
                engine.createTexture(
                    null,
                    true,
                    false,
                    scene,
                    BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                    (loaded) => {
                        loadedTexture = loaded;
                        callbacks.push("onLoad");
                        throw new Error("onLoad failed");
                    },
                    (message) => callbacks.push(`onError: ${message}`),
                    new ImageData(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128]), 1, 2) as unknown as ImageBitmap
                );
            } catch (e) {
                thrown = String(e);
            }
            // Give a fallback load, if one were started, the time to replace the pixels.
            await new Promise((resolve) => setTimeout(resolve, 500));
            const uploaded = loadedTexture as InternalTexture | null;
            const throwingOnLoad = {
                callbacks,
                thrown,
                width: uploaded ? (uploaded._hardwareTexture!.underlyingResource as GPUTexture).width : null,
                loadError: uploaded?._loadError ?? null,
            };

            scene.dispose();
            return { ...results, error: error?.message ?? null, throwingOnLoad };
        });

        expect(result.short.callbacks, JSON.stringify(result)).toEqual([
            "onError: Unable to upload the decoded pixels - Fallback texture was used: Error: Decoded pixels of 2x2 need 16 values, not 4.",
        ]);
        expect(result.shortNamed.callbacks, JSON.stringify(result)).toEqual(result.short.callbacks);
        expect(result.empty.callbacks, JSON.stringify(result)).toEqual([
            "onError: Unable to upload the decoded pixels - Fallback texture was used: Error: Decoded pixels need a positive integer width and height, not 0x1.",
        ]);
        expect(result.fractional.callbacks, JSON.stringify(result)).toEqual([
            "onError: Unable to upload the decoded pixels - Fallback texture was used: Error: Decoded pixels need a positive integer width and height, not 1.5x2.",
        ]);
        expect(result.short.fallbackWidth).toBeGreaterThan(0);
        expect(result.shortNamed.fallbackWidth).toBeGreaterThan(0);
        expect(result.empty.fallbackWidth).toBeGreaterThan(0);
        expect(result.fractional.fallbackWidth).toBeGreaterThan(0);
        expect(result.error).toBeNull();
        // The callback's error reaches the caller, and the uploaded texture stays as it is, without a fallback load or onError.
        expect(result.throwingOnLoad).toEqual({ callbacks: ["onLoad"], thrown: "Error: onLoad failed", width: 1, loadError: null });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});
