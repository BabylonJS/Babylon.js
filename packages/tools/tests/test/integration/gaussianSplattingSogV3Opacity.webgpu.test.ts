import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "../playwright/publishedBuild.utils";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

// Real SOG v3 asset (4 splats, 1x4 lossless webp textures) whose sh0 alpha bytes are 102 / 153 / 204 / 255.
// v3 opacity is A = (byte / 204)^2: 0.25 / 0.5625 / 1 / 1.5625. The splats sit at x = -1.5, -0.5, 0.5, 1.5.
// A byte 255 splat must stay brighter than a byte 204 splat after Gaussian falloff, i.e. the over-unity
// coefficient survives until the final blend alpha is clamped. Byte 102 never clamps, so its radial profile is the
// reference: byte 153 / 204 / 255 must equal min(1, 2.25 / 4 / 6.25 * profile).
const ROOT = "https://sog-v3-opacity.invalid/";
const ramp = (from: number, to: number) => Array.from({ length: 256 }, (_, i) => Number((from + ((to - from) * i) / 255).toFixed(4)));
const FILES: Record<string, any> = {
    "lod-meta.json": {
        lodLevels: 1,
        filenames: ["fine/meta.json"],
        tree: {
            bound: { min: [-4, -1, -1], max: [4, 1, 1] },
            children: [{ bound: { min: [-4, -1, -1], max: [4, 1, 1] }, lods: { "0": { file: 0, offset: 0, count: 4 } } }],
        },
    },
    "fine/meta.json": {
        version: 3,
        asset: { generator: "sog v3 opacity regression" },
        count: 4,
        means: { mins: [-1.5, -0.1, -0.1], maxs: [1.5, 0.1, 0.1], files: ["means_l.webp", "means_u.webp"] },
        scales: { codebook: ramp(-3.912, -0.5108), files: ["scales.webp"] },
        quats: { files: ["quats.webp"] },
        sh0: { codebook: ramp(0, 1.7725), files: ["sh0.webp"] },
    },
    "fine/means_l.webp": "UklGRiIAAABXRUJQVlA4TBYAAAAvAwAAAB8QAoEU05zbMf9RBuoU0f8A",
    "fine/means_u.webp": "UklGRiYAAABXRUJQVlA4TBoAAAAvAwAAAB8wgGLB5I5pYOkP4PzHBgMoeUT/Aw==",
    "fine/scales.webp": "UklGRh4AAABXRUJQVlA4TBEAAAAvAwAAAAfQ3va2t/+BiOh/AAA=",
    "fine/quats.webp": "UklGRh4AAABXRUJQVlA4TBEAAAAvAwAAAAdQwAIWsP+BiOh/AAA=",
    "fine/sh0.webp": "UklGRiIAAABXRUJQVlA4TBUAAAAvAwAAEB8w//M//58xiwcAlDyi/wEA",
    // Same 4 splats in 8x1 textures; the 4 unused texels duplicate splat 0's position with alpha byte 255, so a padded draw slot
    // that is not culled would visibly brighten the first splat.
    "padded/meta.json": {
        version: 3,
        asset: { generator: "sog v3 opacity regression (padded textures)" },
        count: 4,
        means: { mins: [-1.5, -0.1, -0.1], maxs: [1.5, 0.1, 0.1], files: ["means_l.webp", "means_u.webp"] },
        scales: { codebook: ramp(-3.912, -0.5108), files: ["scales.webp"] },
        quats: { files: ["quats.webp"] },
        sh0: { codebook: ramp(0, 1.7725), files: ["sh0.webp"] },
    },
    "padded/means_l.webp": "UklGRiQAAABXRUJQVlA4TBcAAAAvBwAAAB8QAoEU05zbMf9RBu6kGtH/EAA=",
    "padded/means_u.webp": "UklGRiYAAABXRUJQVlA4TBoAAAAvBwAAAB8wgGLB5I5pYOkP4PzHBgMY8oj+Rw==",
    "padded/scales.webp": "UklGRh4AAABXRUJQVlA4TBEAAAAvBwAAAAfQ3va2t/+BiOh/AAA=",
    "padded/quats.webp": "UklGRh4AAABXRUJQVlA4TBEAAAAvBwAAAAdQwAIWsP+BiOh/AAA=",
    "padded/sh0.webp": "UklGRiIAAABXRUJQVlA4TBYAAAAvBwAAEB8w//M//58xiwcAnPw/ov8h",
};

const FACTORS = [1, 2.25, 4, 6.25];

for (const engineName of ["webgl2", "webgpu"] as const) {
    for (const variant of ["cpu", "raw", "raw-padded", "stream"] as const) {
        test(`${engineName} ${variant} SOG v3 opacity keeps over-unity alpha through Gaussian falloff`, async ({ page }) => {
            test.setTimeout(90000);
            const config = getGlobalConfig();
            const errors: string[] = [];
            page.on("pageerror", (error) => errors.push(error.message));
            page.on("console", (message) => {
                if (message.type() === "error") {
                    errors.push(message.text());
                }
            });
            await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
            await page.route(ROOT + "**", (route) => {
                const entry = FILES[route.request().url().substring(ROOT.length)];
                if (entry === undefined) {
                    return route.fulfill({ status: 404 });
                }
                return typeof entry === "string"
                    ? route.fulfill({ status: 200, contentType: "image/webp", body: Buffer.from(entry, "base64") })
                    : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(entry) });
            });
            await page.goto(config.baseUrl + "/empty.html");
            await page.waitForFunction(() => window.BABYLON?.Tools);
            if (engineName === "webgpu") {
                const supported = await page.evaluate(async () => !!navigator.gpu && !!(await navigator.gpu.requestAdapter()));
                test.skip(!supported, "WebGPU is not available");
            }
            await page.evaluate(evaluateInitEngineForVisualization, {
                engineName,
                useLargeWorldRendering: false,
                useReverseDepthBuffer: "false",
                useNonCompatibilityMode: "false",
                baseUrl: config.baseUrl,
            });

            const result = await page.evaluate(
                async (args: { variant: string; root: string; lodMeta: any }) => {
                    const B = window.BABYLON as any;
                    const engine = window.engine!;
                    const width = 800;
                    const height = 200;
                    engine.setSize(width, height);
                    const scene = new B.Scene(engine);
                    scene.clearColor = new B.Color4(0, 0, 0, 1);
                    // 100 px per world unit at z = 0, so the splats land near pixels 100 / 300 / 500 / 700.
                    const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
                    camera.setTarget(B.Vector3.Zero());
                    camera.fovMode = B.Camera.FOVMODE_VERTICAL_FIXED;
                    camera.fov = 2 * Math.atan(0.2);
                    camera.minZ = 0.1;
                    camera.maxZ = 100;

                    let sourceSplats = 0;
                    if (args.variant === "stream") {
                        const stream = new B.GaussianSplattingStream("stream", args.lodMeta, args.root, scene, {});
                        // Streams are flipped by default; reset so the splats face the camera like the single meshes.
                        stream.rotation.x = 0;
                        await stream.whenSettledAsync();
                    } else {
                        const result = await B.ImportMeshAsync(args.root + (args.variant === "raw-padded" ? "padded" : "fine") + "/meta.json", scene, {
                            pluginOptions: { splat: { useSogTextures: args.variant.startsWith("raw") } },
                        });
                        const mesh = result.meshes[0];
                        mesh.disableDepthSort = true;
                        sourceSplats = mesh.splatCount ?? 0;
                    }
                    await scene.whenReadyAsync();

                    // Streamed decode and GPU uploads complete asynchronously (slower under load), so render until all four
                    // splats are visible and the middle row is unchanged between two reads instead of using a fixed frame count.
                    const renderAndRead = async () => {
                        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                        engine.beginFrame();
                        scene.render();
                        engine.endFrame();
                        // Read in the same task as the render: the WebGL drawing buffer is cleared once the frame is presented.
                        return (await engine.readPixels(0, 0, width, height)) as Uint8Array;
                    };
                    const middleRow = (data: Uint8Array) => data.slice((height >> 1) * width * 4, ((height >> 1) + 1) * width * 4);
                    let pixels = await renderAndRead();
                    let previous: Uint8Array | undefined;
                    for (let frame = 0; frame < 600; frame++) {
                        const row = middleRow(pixels);
                        const allVisible = [100, 300, 500, 700].every((x) => row[x * 4 + 1] > 0);
                        if (allVisible && previous && row.every((v, i) => v === previous![i]) && frame >= 20) {
                            break;
                        }
                        previous = row;
                        pixels = await renderAndRead();
                    }

                    // Splats are 200 px apart around pixels 100 / 300 / 500 / 700 on the middle row. Locate each splat horizontally from
                    // the centroid of its row values (symmetric even when clamped), then sample the vertical profile through it.
                    const row = height >> 1;
                    const value = (x: number, y: number) => pixels[(y * width + x) * 4 + 1];
                    const profiles: number[][] = [];
                    for (let i = 0; i < 4; i++) {
                        const approx = 100 + 200 * i;
                        let sum = 0;
                        let weighted = 0;
                        for (let x = approx - 70; x <= approx + 70; x++) {
                            sum += value(x, row);
                            weighted += value(x, row) * x;
                        }
                        const center = Math.round(weighted / sum);
                        const profile: number[] = [];
                        for (let d = 0; d < 60; d++) {
                            profile.push((value(center, row - d) + value(center, row + d)) / 2);
                        }
                        profiles.push(profile);
                    }
                    return { profiles, sourceSplats };
                },
                { variant, root: ROOT, lodMeta: FILES["lod-meta.json"] }
            );

            expect(errors).toEqual([]);
            const [p0, p1, p2, p3] = result.profiles;
            // Peaks: byte 102 -> 0.25, byte 153 -> 0.5625, bytes 204 / 255 clamp to 1.
            expect(p0[0] / 255).toBeCloseTo(0.25, 1);
            expect(p1[0] / 255).toBeCloseTo(0.5625, 1);
            expect(p2[0]).toBeGreaterThanOrEqual(250);
            expect(p3[0]).toBeGreaterThanOrEqual(250);

            // Falloff: scale the unclamped byte 102 profile by each v3 factor and compare where it is above the 8-bit noise.
            const profileValues = [p1, p2, p3];
            let compared = 0;
            for (let d = 0; d < p0.length; d++) {
                if (p0[d] < 10) {
                    continue;
                }
                for (let k = 0; k < 3; k++) {
                    const expected = Math.min(255, p0[d] * FACTORS[k + 1]);
                    expect(Math.abs(profileValues[k][d] - expected), `splat ${k + 1} radius ${d}: ${profileValues[k][d]} vs ${expected}`).toBeLessThanOrEqual(8 + expected * 0.06);
                }
                compared++;
            }
            expect(compared).toBeGreaterThan(5);

            // A clamped-at-decode regression makes byte 255 identical to byte 204; it must instead stay saturated further out.
            const saturatedRadius = (profile: number[]) => profile.findIndex((v) => v < 250);
            expect(saturatedRadius(p3)).toBeGreaterThan(saturatedRadius(p2) + 8);
        });
    }
}

// A hosted over-unity SOG v3 stream must stay unfiltered (unbounded opacity range) when another compound part has an opacity range.
for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`${engineName} hosted SOG v3 stream keeps over-unity opacity while another part is opacity filtered`, async ({ page }) => {
        test.setTimeout(90000);
        const config = getGlobalConfig();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(message.text());
            }
        });
        await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
        await page.route(ROOT + "**", (route) => {
            const entry = FILES[route.request().url().substring(ROOT.length)];
            if (entry === undefined) {
                return route.fulfill({ status: 404 });
            }
            return typeof entry === "string"
                ? route.fulfill({ status: 200, contentType: "image/webp", body: Buffer.from(entry, "base64") })
                : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(entry) });
        });
        await page.goto(config.baseUrl + "/empty.html");
        await page.waitForFunction(() => window.BABYLON?.Tools);
        if (engineName === "webgpu") {
            const supported = await page.evaluate(async () => !!navigator.gpu && !!(await navigator.gpu.requestAdapter()));
            test.skip(!supported, "WebGPU is not available");
        }
        await page.evaluate(evaluateInitEngineForVisualization, {
            engineName,
            useLargeWorldRendering: false,
            useReverseDepthBuffer: "false",
            useNonCompatibilityMode: "false",
            baseUrl: config.baseUrl,
        });

        const result = await page.evaluate(
            async (args: { root: string; lodMeta: any }) => {
                const B = window.BABYLON as any;
                const engine = window.engine!;
                const width = 800;
                const height = 200;
                engine.setSize(width, height);
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
                camera.setTarget(B.Vector3.Zero());
                camera.fovMode = B.Camera.FOVMODE_VERTICAL_FIXED;
                camera.fov = 2 * Math.atan(0.2);

                // Plain part (opacity 1) above the stream's row of splats: filtered out by its own range.
                const plain = new B.GaussianSplattingMesh("plain", null, scene, true);
                const data = new ArrayBuffer(32);
                new Float32Array(data).set([0, 0.8, 0, 0.1, 0.1, 0.1]);
                new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
                plain.updateData(data, undefined, { flipY: false, opacityScale: 1 });
                const compound = new B.GaussianSplattingCompoundMesh("compound", null, scene, true);
                const partIndex: number = compound.addParts([plain], true)[0].partIndex;

                const render = async () => {
                    let pixels: Uint8Array = new Uint8Array(0);
                    for (let frame = 0; frame < 60; frame++) {
                        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                        engine.beginFrame();
                        scene.render();
                        engine.endFrame();
                        pixels = (await engine.readPixels(0, 0, width, height)) as Uint8Array;
                    }
                    return pixels;
                };

                const stream = B.AddGaussianSplattingStreamPart(compound, "hosted", args.lodMeta, args.root, {});
                let settled = false;
                stream.whenSettledAsync().then(() => (settled = true));
                for (let frame = 0; frame < 600 && !settled; frame++) {
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                }

                const dbg = new B.GaussianSplattingDebugger();
                dbg.addMesh(compound);
                dbg.setPartOptions(compound, partIndex, { opacityCulling: { min: 0, max: 0.1 } });
                const pixels = await render();
                const value = (x: number, y: number) => pixels[(y * width + x) * 4 + 1];
                // Max brightness inside the plain part's window (x = 0 -> ~pixel 400, y = 0.8 -> 80 px from the middle row; far from the stream splats) and the vertical radius where the 255 splat stays saturated.
                let plainMax = 0;
                for (let y = 0; y < height; y++) {
                    if (Math.abs(y - height / 2) > 70) {
                        for (let x = 360; x <= 440; x++) {
                            plainMax = Math.max(plainMax, value(x, y));
                        }
                    }
                }
                const radius = (cx: number) => {
                    let best = 0;
                    for (let x = cx - 70; x <= cx + 70; x++) {
                        let d = 0;
                        while (d < 60 && value(x, height / 2 - d) >= 250) {
                            d++;
                        }
                        best = Math.max(best, d);
                    }
                    return best;
                };
                return { settled, plainMax, peak: Math.max(...Array.from({ length: 141 }, (_, i) => value(630 + i, height / 2))), radius255: radius(700), radius204: radius(500) };
            },
            { root: ROOT, lodMeta: FILES["lod-meta.json"] }
        );

        expect(errors).toEqual([]);
        expect(result.settled).toBe(true);
        expect(result.plainMax).toBeLessThan(10);
        expect(result.peak).toBeGreaterThanOrEqual(250);
        expect(result.radius255).toBeGreaterThan(result.radius204 + 8);
    });
}

// A WebGPU device that is created without a limit only has 32 bytes per sample for its color attachments.
// The four textures of a stream take 40, so its colors must be written in a pass of their own, with the same result.
for (const hosted of [false, true]) {
    test(`webgpu ${hosted ? "hosted " : ""}SOG v3 stream is the same with the default limits and with the maximum ones`, async ({ page }) => {
        test.setTimeout(120000);
        await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
        await page.route(ROOT + "**", (route) => {
            const entry = FILES[route.request().url().substring(ROOT.length)];
            if (entry === undefined) {
                return route.fulfill({ status: 404 });
            }
            return typeof entry === "string"
                ? route.fulfill({ status: 200, contentType: "image/webp", body: Buffer.from(entry, "base64") })
                : route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(entry) });
        });
        await page.goto(getGlobalConfig().baseUrl + "/empty.html");
        await page.waitForFunction(() => window.BABYLON?.Tools);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const supported = await page.evaluate(async () => !!navigator.gpu && !!(await navigator.gpu.requestAdapter()));
        test.skip(!supported, "WebGPU is not available");

        const result = await page.evaluate(
            async (args: { hosted: boolean; root: string; lodMeta: any }) => {
                const B = window.BABYLON as any;
                const width = 800;
                const height = 200;
                const errors: string[] = [];

                const drawAsync = async (options: any) => {
                    const canvas = document.body.appendChild(document.createElement("canvas"));
                    const engine = new B.WebGPUEngine(canvas, { antialias: false, ...options });
                    await engine.initAsync();
                    engine._device.addEventListener("uncapturederror", (event: any) => errors.push(event.error.message));
                    engine.setSize(width, height);
                    const scene = new B.Scene(engine);
                    scene.clearColor = new B.Color4(0, 0, 0, 1);
                    const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
                    camera.setTarget(B.Vector3.Zero());
                    camera.fov = 2 * Math.atan(0.2);

                    const createPart = (name: string, count: number) => {
                        const data = new ArrayBuffer(32 * count);
                        for (let i = 0; i < count; i++) {
                            new Float32Array(data, 32 * i, 6).set([-1.8 + (3.6 * i) / count, 0.8, 0, 0.02, 0.02, 0.02]);
                            new Uint8Array(data, 32 * i + 24, 8).set([255, 0, 0, 255, 255, 128, 128, 128]);
                        }
                        const part = new B.GaussianSplattingMesh(name, null, scene, true);
                        part.updateData(data, undefined, { flipY: false });
                        return part;
                    };
                    const renderAsync = async (isDone: (frame: number) => boolean) => {
                        for (let frame = 0; frame < 600 && !isDone(frame); frame++) {
                            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                            engine.beginFrame();
                            scene.render();
                            engine.endFrame();
                        }
                    };
                    const captureAsync = async () => {
                        await renderAsync((frame) => frame === 30);
                        engine.beginFrame();
                        scene.render();
                        engine.endFrame();
                        return Array.from((await engine.readPixels(0, 0, width, height)) as Uint8Array);
                    };

                    // The stream keeps its state in the nodes of the metadata, so each one needs its own
                    const lodMeta = structuredClone(args.lodMeta);
                    const compound = args.hosted ? new B.GaussianSplattingCompoundMesh("compound", null, scene, true) : null;
                    compound?.addParts([createPart("first", 10)], true);
                    const stream = compound
                        ? B.AddGaussianSplattingStreamPart(compound, "hosted", lodMeta, args.root, {})
                        : new B.GaussianSplattingStream("stream", lodMeta, args.root, scene, {});
                    let settled = false;
                    stream.whenSettledAsync().then(() => (settled = true));
                    await renderAsync(() => settled);
                    const images = [await captureAsync()];
                    if (compound) {
                        // A larger atlas: the stream copies its splats out of the old one and into the new one
                        const oldHeight = compound.centersTexture.getSize().height;
                        compound.addParts([createPart("second", 20000)], true);
                        if (compound.centersTexture.getSize().height <= oldHeight) {
                            errors.push("The atlas did not grow");
                        }
                        images.push(await captureAsync());
                    }
                    const limit: number = engine.currentLimits.maxColorAttachmentBytesPerSample;
                    engine.dispose();
                    canvas.remove();
                    return { images, limit };
                };

                const expected = await drawAsync({ setMaximumLimits: true });
                const actual = await drawAsync({});
                // The splats of the stream are on the middle rows, the ones of the other parts are above them
                const countPixels = (image: number[]) => {
                    let count = 0;
                    for (let i = 70 * width * 4; i < 130 * width * 4; i += 4) {
                        count += image[i + 1] > 20 ? 1 : 0;
                    }
                    return count;
                };
                return {
                    errors,
                    limit: actual.limit,
                    pixels: expected.images.map(countPixels),
                    differences: actual.images.map((image, n) => image.filter((value, i) => Math.abs(value - expected.images[n][i]) > 1).length),
                };
            },
            { hosted, root: ROOT, lodMeta: FILES["lod-meta.json"] }
        );

        expect(result.errors).toEqual([]);
        expect(result.limit).toBe(32);
        for (const pixels of result.pixels) {
            expect(pixels).toBeGreaterThan(1000);
        }
        expect(result.differences).toEqual(result.pixels.map(() => 0));
    });
}
