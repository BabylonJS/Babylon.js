import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// The clear color, which no case renders: a plane that isn't drawn fails every check.
const ClearColor: [number, number, number] = [0, 0, 0.5];

/**
 * A material to render under the equirectangular environment.
 */
interface ICase {
    /** What the case renders. */
    name: string;
    /** The OpenPBRMaterial properties to set. */
    properties: Record<string, number>;
    /** The defines the effect must compile with, which show the path under test is taken. */
    defines: string[];
}

const Cases: ICase[] = [
    { name: "opaque", properties: {}, defines: [] },
    { name: "transmission", properties: { transmissionWeight: 1 }, defines: ["REFRACTED_ENVIRONMENT"] },
    { name: "transmission with dispersion", properties: { transmissionWeight: 1, transmissionDispersionScale: 1 }, defines: ["REFRACTED_ENVIRONMENT", "DISPERSION"] },
    { name: "thin-walled transmission", properties: { transmissionWeight: 1, geometryThinWalled: 1 }, defines: ["REFRACTED_ENVIRONMENT", "GEOMETRY_THIN_WALLED"] },
    { name: "anisotropic transmission", properties: { transmissionWeight: 1, specularRoughnessAnisotropy: 0.5 }, defines: ["REFRACTED_ENVIRONMENT", "ANISOTROPIC_BASE"] },
    { name: "fuzz", properties: { fuzzWeight: 1 }, defines: ["FUZZ", "FUZZENVIRONMENTBRDF"] },
];

/**
 * Renders OpenPBR planes with transmission and fuzz under a 2D equirectangular environment, which is green toward +Z and
 * red toward -Z. Each case must compile and draw, and smooth transmission seen head-on must show the side of the
 * environment behind the plane. A 2D environment without an irradiance texture gives no diffuse light, which caps the
 * fuzz's environment light, so the fuzz case only checks that it compiles and draws.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREquirectangularEnvironmentTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR transmission and fuzz compile and render under an equirectangular environment (${engineName})`, async ({ page }) => {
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
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const results = await page.evaluate(
                async ({ cases, clearColor, readyTimeoutMs }) => {
                    const BABYLON = window.BABYLON;
                    if (!window.engine!.getCaps().textureHalfFloatRender) {
                        return { unsupported: "Requires half float render targets" };
                    }
                    const targetSize = 16;

                    // Renders a case with the camera on the -Z side looking toward +Z, or on the +Z side looking toward -Z.
                    const render = async (testCase: (typeof cases)[number], lookTowardPositiveZ: boolean) => {
                        const scene = new BABYLON.Scene(window.engine!);
                        scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
                        // Write linear values: image processing is left to a post process that this render target doesn't run.
                        scene.imageProcessingConfiguration.applyByPostProcess = true;
                        const side = lookTowardPositiveZ ? -1 : 1;
                        const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 2 * side), scene);
                        camera.setTarget(BABYLON.Vector3.Zero());
                        // The plane faces the camera.
                        const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                        if (!lookTowardPositiveZ) {
                            plane.rotation.y = Math.PI;
                        }

                        // An equirectangular map whose u from 0.5 to 1 (longitudes toward +Z) is green and the rest is red.
                        const width = 8;
                        const height = 4;
                        const texels = new Float32Array(width * height * 4);
                        for (let y = 0; y < height; y++) {
                            for (let x = 0; x < width; x++) {
                                const texel = (y * width + x) * 4;
                                const positiveZ = x >= width / 2;
                                texels.set(positiveZ ? [0.1, 1, 0.1, 1] : [1, 0.1, 0.1, 1], texel);
                            }
                        }
                        const environment = new BABYLON.RawTexture(
                            texels,
                            width,
                            height,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            false,
                            false,
                            BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                            BABYLON.Constants.TEXTURETYPE_FLOAT
                        );
                        environment.coordinatesMode = BABYLON.Texture.EQUIRECTANGULAR_MODE;
                        scene.environmentTexture = environment;

                        const material = new BABYLON.OpenPBRMaterial(testCase.name, scene);
                        let error: string | null = null;
                        material.onError = (_effect, errors) => {
                            error ??= errors;
                        };
                        material.baseColor = new BABYLON.Color3(0.5, 0.5, 0.5);
                        // Smooth, so the transmission samples the environment along the refracted view direction only.
                        material.specularRoughness = 0;
                        const settable = material as unknown as Record<string, number>;
                        for (const [property, value] of Object.entries(testCase.properties)) {
                            settable[property] = value;
                        }
                        plane.material = material;

                        const target = new BABYLON.RenderTargetTexture("target", targetSize, scene, false, true, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT);
                        target.activeCamera = camera;
                        target.renderList = [plane];

                        const deadline = performance.now() + readyTimeoutMs;
                        while (!target.isReadyForRendering() && error === null) {
                            if (performance.now() > deadline) {
                                throw new Error(`"${testCase.name}" did not become ready within ${readyTimeoutMs} ms`);
                            }
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        const pixel = new Float32Array(4);
                        if (error === null) {
                            target.render();
                            // A failed read leaves the buffer zeroed, so fail explicitly rather than compare zeros.
                            if (!(await target.readPixels(0, 0, pixel, true, false, targetSize / 2, targetSize / 2, 1, 1))) {
                                throw new Error(`"${testCase.name}" could not read its pixel`);
                            }
                        }
                        const defines = plane.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect?.defines ?? "";
                        scene.dispose();
                        return { error, pixel: Array.from(pixel.slice(0, 3)), defines };
                    };

                    const results = [];
                    for (const testCase of cases) {
                        const towardPositiveZ = await render(testCase, true);
                        const towardNegativeZ = await render(testCase, false);
                        results.push({ name: testCase.name, towardPositiveZ, towardNegativeZ });
                    }
                    // WebGPU reports a shader error once the modules have compiled, which can be after the last render.
                    await new Promise((resolve) => setTimeout(resolve, 500));
                    return { results };
                },
                { cases: Cases, clearColor: ClearColor, readyTimeoutMs: ReadyTimeoutMs }
            );
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            // The pixels and errors, without the defines, which the checks below report by name.
            const details = JSON.stringify({
                errors,
                results: results.results.map(({ name, towardPositiveZ, towardNegativeZ }) => ({
                    name,
                    towardPositiveZ: { error: towardPositiveZ.error, pixel: towardPositiveZ.pixel },
                    towardNegativeZ: { error: towardNegativeZ.error, pixel: towardNegativeZ.pixel },
                })),
            });
            expect(errors, details).toEqual([]);
            const pixelOf = (name: string, towardPositiveZ: boolean) => {
                const result = results.results.find((result) => result.name === name)!;
                return (towardPositiveZ ? result.towardPositiveZ : result.towardNegativeZ).pixel;
            };
            results.results.forEach((result, index) => {
                const testCase = Cases[index];
                for (const render of [result.towardPositiveZ, result.towardNegativeZ]) {
                    expect(render.error, `${result.name}: ${details}`).toBeNull();
                    // The 2D map, not a cube.
                    for (const define of ["REFLECTION", "REFLECTIONMAP_EQUIRECTANGULAR", ...testCase.defines]) {
                        expect(render.defines.includes(`#define ${define}\n`), `${result.name} compiles with ${define}: ${details}`).toBe(true);
                    }
                    expect(render.defines.includes("#define REFLECTIONMAP_3D\n"), `${result.name}: ${details}`).toBe(false);
                    expect(
                        render.pixel.some((value, channel) => Math.abs(value - ClearColor[channel]) > 0.01),
                        `${result.name} draws the plane: ${details}`
                    ).toBe(true);
                }
            });
            // Smooth transmission seen head-on shows the environment behind the plane: green looking toward +Z, red toward -Z.
            for (const name of ["transmission", "transmission with dispersion", "thin-walled transmission"]) {
                const towardPositiveZ = pixelOf(name, true);
                const towardNegativeZ = pixelOf(name, false);
                expect(towardPositiveZ[1], `${name} toward +Z is green: ${details}`).toBeGreaterThan(2 * towardPositiveZ[0]);
                expect(towardNegativeZ[0], `${name} toward -Z is red: ${details}`).toBeGreaterThan(2 * towardNegativeZ[1]);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
