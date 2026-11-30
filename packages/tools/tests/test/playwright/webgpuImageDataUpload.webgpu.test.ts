import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";

// The nightly suites run these tests against the published build on the production CDN, which does not have this fix yet.
test.skip(!!process.env.CDN_BASE_URL?.startsWith("https://cdn.babylonjs.com"), "Tests a fix that is not in the published build yet");

test("WebGPU uploads decoded ImageData, with and without copyExternalImageToTexture", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
    await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });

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

            const loadTexture = async (invertY: boolean, source: () => unknown = createImageData) =>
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
                            null,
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
                    dynamic: await attempt(updateDynamicTexture),
                    halfFloat: await attempt(uploadHalfFloat),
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
            dynamic: { format: "rgba8unorm", pixels: [0, 128, 0, 128, 255, 0, 0, 255] },
            halfFloat: { format: "rgba16float", pixels: [255, 0, 0, 255, 0, 255, 0, 128] },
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
