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
                const edge = (await texture.readPixels(3, 1, null, false, false, 1, 2)) as Uint8Array;
                const mipWidth = size / 2;
                const expectedEdge = texels.filter((_, index) => Math.floor(index / 4) % mipWidth >= 1 && Math.floor(index / (4 * mipWidth)) >= 2);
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
                    edgeMatches: edge.length === expectedEdge.length && edge.every((value, i) => value === expectedEdge[i]),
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
        expect(readback.edgeMatches).toBe(true);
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

test("computes irradiance and exports linear colors from the available mips of a wrapped cube", async ({ page }) => {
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
        device.pushErrorScope("validation");
        const coefficients = [];
        let rejected = false;
        let settled = false;
        let lateExportRejected = false;
        let suppliedPolynomialSurvived = false;
        let exportedCoefficient: number | undefined;
        let reloadedRed: number | undefined;
        let uniformLinearTerms: number[] = [];
        for (const [mipLevelCount, targetSize, format, uniform] of [
            [5, 1, "bc1-rgba-unorm-srgb", false],
            [3, 1, "bc1-rgba-unorm-srgb", false],
            [3, 4, "bc1-rgba-unorm-srgb", true],
            [3, 1, "bc1-rgba-unorm", false],
        ] as const) {
            const size = mipLevelCount === 5 ? 16 : 24;
            const gpuTexture = device.createTexture({
                size: [size, size, 6],
                format,
                mipLevelCount,
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
            });
            const internal = engine.wrapWebGPUTexture(gpuTexture);
            internal.isCube = true;
            internal.generateMipMaps = true;
            const texture = new window.BABYLON.BaseTexture(engine, internal);
            texture._sphericalPolynomialTargetSize = targetSize;
            try {
                // Only the last available level is red. Its logical face is 1x1 or 6x6.
                const mipLevel = mipLevelCount - 1;
                const extent = 4 * Math.ceil(Math.floor(size / 2 ** mipLevel) / 4);
                const blocks = new Uint8Array((extent / 4) ** 2 * 8);
                // For the 6x6 mip, only the first 4x4 block is red. Downsampling to 1x1
                // averages its 16 red texels with the 20 black texels at the edges.
                for (let block = 0; block < (uniform ? blocks.length : 8); block += 8) {
                    blocks[block + 1] = 128; // RGB565 red endpoint 16/31.
                }
                for (let face = 0; face < 6; face++) {
                    device.queue.writeTexture({ texture: gpuTexture, mipLevel, origin: [0, 0, face] }, blocks, { bytesPerRow: (extent / 4) * 8 }, [extent, extent]);
                }
                void texture.sphericalPolynomial;
                const polynomial = (await internal._sphericalPolynomialPromise)!;
                coefficients.push(polynomial.xx.x);
                if (uniform) {
                    uniformLinearTerms = [polynomial.x.x, polynomial.y.x, polynomial.z.x];
                }
                if (mipLevelCount === 5) {
                    const readPixels = texture.readPixels.bind(texture);
                    texture.forceSphericalPolynomialsRecompute();
                    const error = new Error("readback failed");
                    texture.readPixels = () => Promise.reject(error);
                    void texture.sphericalPolynomial;
                    try {
                        await internal._sphericalPolynomialPromise;
                    } catch (reason) {
                        rejected = reason === error;
                    }
                    settled = internal._sphericalPolynomialComputed && texture.sphericalPolynomial === null;
                    texture.readPixels = () => {
                        throw new Error("unexpected read after irradiance failed");
                    };
                    try {
                        await window.BABYLON.EnvironmentTextureTools.CreateEnvTextureAsync(texture);
                    } catch (reason) {
                        lateExportRejected = reason === error;
                    }

                    texture.forceSphericalPolynomialsRecompute();
                    let rejectFace!: (reason: Error) => void;
                    const face = new Promise<ArrayBufferView>((_, reject) => (rejectFace = reject));
                    texture.readPixels = () => face;
                    void texture.sphericalPolynomial;
                    const pending = internal._sphericalPolynomialPromise!;
                    texture.readPixels = readPixels;
                    const exporting = window.BABYLON.EnvironmentTextureTools.CreateEnvTextureAsync(texture);
                    const supplied = new window.BABYLON.SphericalPolynomial();
                    supplied.xx.x = 0.375;
                    texture.sphericalPolynomial = supplied;
                    rejectFace(error);
                    try {
                        await pending;
                    } catch {
                        suppliedPolynomialSurvived = texture.sphericalPolynomial === supplied && internal._sphericalPolynomialPromise === null;
                    }
                    const file = await exporting;
                    const env = window.BABYLON.EnvironmentTextureTools.GetEnvInfo(new Uint8Array(file));
                    exportedCoefficient = env?.irradiance?.xx[0];

                    // The specular mip in the file should retain the linear half-red sample.
                    const url = URL.createObjectURL(new Blob([file]));
                    const scene = new window.BABYLON.Scene(engine);
                    try {
                        const reloaded = await new Promise<InstanceType<typeof window.BABYLON.CubeTexture>>((resolve, reject) => {
                            const cube = new window.BABYLON.CubeTexture(url, scene, {
                                forcedExtension: ".env",
                                prefiltered: true,
                                onLoad: () => resolve(cube),
                                onError: reject,
                            });
                        });
                        reloadedRed = ((await reloaded.readPixels(0, mipLevel)) as Float32Array)[0];
                    } finally {
                        scene.dispose();
                        URL.revokeObjectURL(url);
                    }
                }
            } finally {
                texture.dispose();
            }
        }
        return {
            coefficients,
            uniformLinearTerms,
            rejected,
            settled,
            lateExportRejected,
            suppliedPolynomialSurvived,
            exportedCoefficient,
            reloadedRed,
            error: (await device.popErrorScope())?.message,
        };
    });
    expect(result.error).toBeUndefined();
    expect(result.coefficients[0]).toBeCloseTo(59 / 255, 2);
    expect(result.coefficients[1]).toBeCloseTo((59 / 255) * (16 / 36), 2);
    expect(result.coefficients[2]).toBeCloseTo(59 / 255, 2);
    for (const term of result.uniformLinearTerms) {
        expect(term).toBeCloseTo(0, 4);
    }
    expect(result.coefficients[3]).toBeCloseTo((132 / 255) ** 2.2 * (16 / 36), 3);
    expect(result.rejected).toBe(true);
    expect(result.settled).toBe(true);
    expect(result.lateExportRejected).toBe(true);
    expect(result.suppliedPolynomialSurvived).toBe(true);
    expect(result.exportedCoefficient).toBe(0.375);
    expect(result.reloadedRed).toBeCloseTo(59 / 255, 2);
});

test("uses the sampled cube's color space when its URL changes during a face read", async ({ page }) => {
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
    const red = await page.evaluate(async () => {
        const engine = window.engine as import("core/Engines/webgpuEngine").WebGPUEngine;
        const scene = new window.BABYLON.Scene(engine);
        const device = engine._device;
        const cubes = (["bc1-rgba-unorm", "bc1-rgba-unorm-srgb"] as const).map((format) => {
            const gpu = device.createTexture({
                size: [4, 4, 6],
                mipLevelCount: 3,
                format,
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
            });
            const block = new Uint8Array([0, 128, 0, 0, 0, 0, 0, 0]);
            for (let face = 0; face < 6; face++) {
                device.queue.writeTexture({ texture: gpu, origin: [0, 0, face] }, block, { bytesPerRow: 8 }, [4, 4]);
            }
            const internal = engine.wrapWebGPUTexture(gpu);
            internal.url = format;
            internal.isCube = true;
            internal.generateMipMaps = true;
            engine.getLoadedTexturesCache().push(internal);
            return internal;
        });
        let url: string | undefined;
        try {
            const texture = new window.BABYLON.CubeTexture(cubes[0].url, scene);
            texture.sphericalPolynomial = new window.BABYLON.SphericalPolynomial();
            const readPixels = texture.readPixels.bind(texture);
            let resume!: () => void;
            const gate = new Promise<void>((resolve) => (resume = resolve));
            texture.readPixels = async (...args) => {
                texture.readPixels = readPixels;
                const pixels = await readPixels(...args)!;
                await gate;
                return pixels;
            };
            const exporting = window.BABYLON.EnvironmentTextureTools.CreateEnvTextureAsync(texture, { imageType: "image/png" });
            texture.updateURL(cubes[1].url);
            resume();
            url = URL.createObjectURL(new Blob([await exporting]));
            const reloaded = await new Promise<InstanceType<typeof window.BABYLON.CubeTexture>>((resolve, reject) => {
                const cube = new window.BABYLON.CubeTexture(url!, scene, { forcedExtension: ".env", prefiltered: true, onLoad: () => resolve(cube), onError: reject });
            });
            const first = (await reloaded.readPixels(0)) as Float32Array;
            const second = (await reloaded.readPixels(1)) as Float32Array;
            return [first[0], second[0]];
        } finally {
            scene.dispose();
            for (const cube of cubes) {
                cube.dispose();
            }
            if (url) {
                URL.revokeObjectURL(url);
            }
        }
    });
    expect(red[0]).toBeCloseTo((132 / 255) ** 2.2, 2);
    expect(red[1]).toBeCloseTo(59 / 255, 2);
});

test("exporting byte faces leaves shared cube gamma metadata unset", async ({ page }) => {
    const { baseUrl } = getGlobalConfig();
    await page.goto(baseUrl + "/empty.html");
    await page.waitForFunction(() => window.BABYLON?.Tools);
    const supported = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()));
    test.skip(!supported, "Requires WebGPU");
    await page.evaluate(evaluateInitEngineForVisualization, {
        engineName: "webgpu",
        useLargeWorldRendering: false,
        useReverseDepthBuffer: "false",
        useNonCompatibilityMode: "false",
        baseUrl,
    });
    const gamma = await page.evaluate(async () => {
        const engine = window.engine as import("core/Engines/webgpuEngine").WebGPUEngine;
        const internal = engine.wrapWebGPUTexture(
            engine._device.createTexture({
                size: [1, 1, 6],
                format: "rgba8unorm",
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
            })
        );
        internal.isCube = true;
        const texture = new window.BABYLON.BaseTexture(engine, internal);
        texture.sphericalPolynomial = new window.BABYLON.SphericalPolynomial();
        try {
            const before = internal._gammaSpace;
            const pixel = await texture.readPixels(0);
            await window.BABYLON.EnvironmentTextureTools.CreateEnvTextureAsync(texture, { imageType: "image/png" });
            return { before, after: internal._gammaSpace, byteFace: pixel instanceof Uint8Array };
        } finally {
            texture.dispose();
        }
    });
    expect(gamma).toEqual({ before: null, after: null, byteFace: true });
});

test("preserves a float cube's overridden gammaSpace getter during environment export", async ({ page }) => {
    const { baseUrl } = getGlobalConfig();
    await page.goto(baseUrl + "/empty.html");
    await page.waitForFunction(() => window.BABYLON?.Tools);
    const supported = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()));
    test.skip(!supported, "Requires WebGPU");
    await page.evaluate(evaluateInitEngineForVisualization, {
        engineName: "webgpu",
        useLargeWorldRendering: false,
        useReverseDepthBuffer: "false",
        useNonCompatibilityMode: "false",
        baseUrl,
    });
    const result = await page.evaluate(async () => {
        const engine = window.engine as import("core/Engines/webgpuEngine").WebGPUEngine;
        const scene = new window.BABYLON.Scene(engine);
        const device = engine._device;
        const gpu = device.createTexture({
            size: [2, 2, 6],
            mipLevelCount: 2,
            format: "rgba32float",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
        });
        for (let face = 0; face < 6; face++) {
            device.queue.writeTexture({ texture: gpu, mipLevel: 1, origin: [0, 0, face] }, new Float32Array([0.5, 0, 0, 1]), {}, [1, 1]);
        }
        const internal = engine.wrapWebGPUTexture(gpu);
        internal.isCube = true;
        internal.generateMipMaps = true;
        class LinearTexture extends window.BABYLON.BaseTexture {
            public override get gammaSpace() {
                return false;
            }
        }
        const texture = new LinearTexture(engine, internal);
        texture.sphericalPolynomial = new window.BABYLON.SphericalPolynomial();
        let url: string | undefined;
        try {
            const file = await window.BABYLON.EnvironmentTextureTools.CreateEnvTextureAsync(texture, { imageType: "image/png" });
            url = URL.createObjectURL(new Blob([file]));
            const reloaded = await new Promise<InstanceType<typeof window.BABYLON.CubeTexture>>((resolve, reject) => {
                const cube = new window.BABYLON.CubeTexture(url!, scene, { forcedExtension: ".env", prefiltered: true, onLoad: () => resolve(cube), onError: reject });
            });
            return ((await reloaded.readPixels(0, 1)) as Float32Array)[0];
        } finally {
            texture.dispose();
            scene.dispose();
            if (url) {
                URL.revokeObjectURL(url);
            }
        }
    });
    expect(result).toBeCloseTo(0.5, 2);
});
