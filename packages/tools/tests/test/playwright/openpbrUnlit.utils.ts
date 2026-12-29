import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each render may take to compile its shaders and load its textures before the test fails.
const ReadyTimeoutMs = 10000;

// The base color of every case, in linear RGB.
const BaseColor: [number, number, number] = [0.6, 0.3, 0.1];

// The clear color, which no case renders: a plane that isn't drawn fails every check.
const ClearColor: [number, number, number] = [0, 0, 0.5];

// Allowed difference from the expected linear value. The target holds half floats, so this only absorbs their rounding.
const Tolerance = 2e-3;

/**
 * One rendering of the plane.
 */
interface ICase {
    /** What the case checks. */
    name: string;
    /** Whether the plane is lit by a directional light and a uniform environment. */
    lit: boolean;
    /** The emission color, in linear RGB. */
    emission?: [number, number, number];
    /** The coat weight. */
    coatWeight?: number;
    /** The geometry opacity, which blends the plane over the clear color. */
    opacity?: number;
}

/**
 * Renders an unlit OpenPBRMaterial plane, with and without a directional light and an environment, and checks that it shows
 * its base color, plus its emission, blended by its opacity, as an unlit PBRMaterial does with its albedo and emissive color.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRUnlitTests(engineName: "webgl2" | "webgpu") {
    test(`Unlit OpenPBR materials show their base color whatever the lights and environment (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        const cases: ICase[] = [
            { name: "no lights", lit: false },
            { name: "a light and an environment", lit: true },
            { name: "emission under a coat", lit: true, emission: [0.1, 0.2, 0.3], coatWeight: 1 },
            { name: "half opacity", lit: true, opacity: 0.5 },
        ];

        try {
            const results = await page.evaluate(
                async ({ cases, baseColor, clearColor, readyTimeoutMs }) => {
                    const BABYLON = window.BABYLON;
                    // The lit plane exceeds 1, so it is read from a half float target: bytes would clip it, and 32-bit float
                    // targets can't blend the half-opaque case on every engine.
                    if (!window.engine!.getCaps().textureHalfFloatRender) {
                        return { unsupported: "Requires half float render targets" };
                    }
                    const targetSize = 16;

                    const run = async (testCase: (typeof cases)[number]) => {
                        const scene = new BABYLON.Scene(window.engine!);
                        scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
                        // Write linear values: image processing is left to a post process that this render target doesn't run.
                        scene.imageProcessingConfiguration.applyByPostProcess = true;
                        const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                        camera.setTarget(BABYLON.Vector3.Zero());
                        // The plane faces -Z, toward the camera.
                        const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);

                        if (testCase.lit) {
                            const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                            light.intensity = 3;
                            const size = 4;
                            const face = new Float32Array(size * size * 4).fill(2);
                            scene.environmentTexture = new BABYLON.RawCubeTexture(
                                scene,
                                [face, face, face, face, face, face],
                                size,
                                BABYLON.Constants.TEXTUREFORMAT_RGBA,
                                BABYLON.Constants.TEXTURETYPE_FLOAT,
                                false,
                                false,
                                BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                            );
                        }

                        const openpbr = new BABYLON.OpenPBRMaterial("openpbr", scene);
                        openpbr.baseColor = BABYLON.Color3.FromArray(baseColor);
                        openpbr.specularRoughness = 0.2;
                        openpbr.emissionColor = BABYLON.Color3.FromArray(testCase.emission ?? [0, 0, 0]);
                        openpbr.coatWeight = testCase.coatWeight ?? 0;
                        openpbr.geometryOpacity = testCase.opacity ?? 1;

                        // An unlit PBRMaterial with the same colors, as the reference.
                        const pbr = new BABYLON.PBRMaterial("pbr", scene);
                        pbr.albedoColor = BABYLON.Color3.FromArray(baseColor);
                        pbr.emissiveColor = BABYLON.Color3.FromArray(testCase.emission ?? [0, 0, 0]);
                        pbr.alpha = testCase.opacity ?? 1;
                        pbr.unlit = true;

                        const target = new BABYLON.RenderTargetTexture("target", targetSize, scene, false, true, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT);
                        target.activeCamera = camera;
                        target.renderList = [plane];

                        const renderCenter = async (label: string) => {
                            const deadline = performance.now() + readyTimeoutMs;
                            while (!target.isReadyForRendering() || !scene.isReady()) {
                                if (performance.now() > deadline) {
                                    throw new Error(`"${testCase.name}" (${label}) did not become ready within ${readyTimeoutMs} ms`);
                                }
                                await new Promise((resolve) => setTimeout(resolve, 16));
                            }
                            target.render();
                            const pixel = new Float32Array(4);
                            // A failed read leaves the buffer zeroed, so fail explicitly rather than compare zeros.
                            if (!(await target.readPixels(0, 0, pixel, true, false, targetSize / 2, targetSize / 2, 1, 1))) {
                                throw new Error(`"${testCase.name}" (${label}) could not read its pixel`);
                            }
                            return Array.from(pixel.slice(0, 3));
                        };

                        plane.material = pbr;
                        const pbrUnlit = await renderCenter("PBR unlit");
                        // Unlit, then lit, then unlit again: the lit render shows the lights reach the plane, and switching back
                        // shows the unlit shader replaces the lit one rather than only applying to the first compilation.
                        plane.material = openpbr;
                        openpbr.unlit = true;
                        const unlit = await renderCenter("unlit");
                        openpbr.unlit = false;
                        const lit = await renderCenter("lit");
                        openpbr.unlit = true;
                        const unlitAgain = await renderCenter("unlit again");
                        scene.dispose();
                        return { pbrUnlit, unlit, lit, unlitAgain };
                    };

                    const results = [];
                    for (const testCase of cases) {
                        results.push({ name: testCase.name, ...(await run(testCase)) });
                    }
                    return { results };
                },
                { cases, baseColor: BaseColor, clearColor: ClearColor, readyTimeoutMs: ReadyTimeoutMs }
            );
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            results.results.forEach((result, index) => {
                const testCase = cases[index];
                const message = `${result.name}: ${JSON.stringify(result)}`;
                const opacity = testCase.opacity ?? 1;
                const emission = testCase.emission ?? [0, 0, 0];
                const expected = BaseColor.map((base, channel) => (base + emission[channel]) * opacity + ClearColor[channel] * (1 - opacity));
                for (let channel = 0; channel < 3; channel++) {
                    expect(Math.abs(result.unlit[channel] - expected[channel]), `unlit, channel ${channel}; ${message}`).toBeLessThanOrEqual(Tolerance);
                    expect(Math.abs(result.unlitAgain[channel] - expected[channel]), `unlit again, channel ${channel}; ${message}`).toBeLessThanOrEqual(Tolerance);
                    expect(Math.abs(result.unlit[channel] - result.pbrUnlit[channel]), `unlit PBRMaterial, channel ${channel}; ${message}`).toBeLessThanOrEqual(Tolerance);
                }
                // The lit render draws the plane, so the check below can't pass on the clear color.
                expect(
                    result.lit.some((value, channel) => Math.abs(value - ClearColor[channel]) > 0.01),
                    `lit draws the plane; ${message}`
                ).toBe(true);
                if (testCase.lit) {
                    // The lights and environment change the lit plane, or the unlit checks above would prove nothing.
                    const difference = Math.max(...result.lit.map((value, channel) => Math.abs(value - expected[channel])));
                    expect(difference, `lit; ${message}`).toBeGreaterThan(0.05);
                }
            });
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`Unlit OpenPBR materials compile with every layer and debug mode (${engineName})`, async ({ page }) => {
        const errors: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(message.text().split("\n")[0].substring(0, 300));
            }
        });
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        // No debug mode, then the modes that show the environment lighting, which unlit materials don't compute, and the
        // lighting modes.
        const debugModes = [0, 41, 50, 51, 54, 83];
        try {
            const results = await page.evaluate(
                async ({ debugModes, baseColor, clearColor, readyTimeoutMs }) => {
                    const BABYLON = window.BABYLON;
                    if (!window.engine!.getCaps().textureHalfFloatRender) {
                        return { unsupported: "Requires half float render targets" };
                    }
                    const targetSize = 16;
                    const scene = new BABYLON.Scene(window.engine!);
                    scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
                    scene.imageProcessingConfiguration.applyByPostProcess = true;
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                    new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                    const size = 4;
                    const face = new Float32Array(size * size * 4).fill(1);
                    scene.environmentTexture = new BABYLON.RawCubeTexture(
                        scene,
                        [face, face, face, face, face, face],
                        size,
                        BABYLON.Constants.TEXTUREFORMAT_RGBA,
                        BABYLON.Constants.TEXTURETYPE_FLOAT,
                        false,
                        false,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                    );
                    const target = new BABYLON.RenderTargetTexture("target", targetSize, scene, false, true, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT);
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    const results = [];
                    for (const debugMode of debugModes) {
                        const material = new BABYLON.OpenPBRMaterial(`debug mode ${debugMode}`, scene);
                        let error: string | null = null;
                        material.onError = (_effect, errors) => {
                            error ??= errors;
                        };
                        material.unlit = true;
                        material.debugMode = debugMode;
                        material.baseColor = BABYLON.Color3.FromArray(baseColor);
                        material.coatWeight = 1;
                        material.fuzzWeight = 0.5;
                        material.thinFilmWeight = 1;
                        material.transmissionWeight = 0.5;
                        material.transmissionDispersionScale = 1;
                        material.subsurfaceWeight = 0.5;
                        material.specularRoughnessAnisotropy = 0.5;
                        plane.material = material;
                        const deadline = performance.now() + readyTimeoutMs;
                        while (!target.isReadyForRendering() && error === null) {
                            if (performance.now() > deadline) {
                                throw new Error(`Debug mode ${debugMode} did not become ready within ${readyTimeoutMs} ms`);
                            }
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        const pixel = new Float32Array(4);
                        if (error === null) {
                            target.render();
                            if (!(await target.readPixels(0, 0, pixel, true, false, targetSize / 2, targetSize / 2, 1, 1))) {
                                throw new Error(`Debug mode ${debugMode} could not read its pixel`);
                            }
                        }
                        results.push({ debugMode, error, pixel: Array.from(pixel.slice(0, 3)) });
                        material.dispose();
                    }
                    // WebGPU reports a shader error once the modules have compiled, which can be after the last render.
                    await new Promise((resolve) => setTimeout(resolve, 500));
                    scene.dispose();
                    return { results };
                },
                { debugModes, baseColor: BaseColor, clearColor: ClearColor, readyTimeoutMs: ReadyTimeoutMs }
            );
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            const details = JSON.stringify({ errors, results });
            expect(errors, details).toEqual([]);
            for (const { debugMode, error, pixel } of results.results) {
                expect(error, `debug mode ${debugMode}: ${details}`).toBeNull();
                // Every mode draws the plane over the clear color.
                expect(
                    pixel.some((value, channel) => Math.abs(value - ClearColor[channel]) > 0.01),
                    `debug mode ${debugMode} draws the plane: ${details}`
                ).toBe(true);
                if (debugMode === 0) {
                    // The layers above the base don't change an unlit material.
                    for (let channel = 0; channel < 3; channel++) {
                        expect(Math.abs(pixel[channel] - BaseColor[channel]), `channel ${channel}: ${details}`).toBeLessThanOrEqual(Tolerance);
                    }
                }
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
