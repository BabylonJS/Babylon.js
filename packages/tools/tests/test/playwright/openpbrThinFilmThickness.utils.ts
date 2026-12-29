import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each render may take to compile its shaders and load its textures before the test fails.
const ReadyTimeoutMs = 10000;

// The green channel of the thickness texture, as an 8-bit value. The texture holds linear data.
const ThicknessTexel = 128;

// The thickness range, in micrometers. Halfway, the minimum moves the thickness well away from maximum * texel.
const ThicknessMin = 0.3;
const ThicknessMax = 0.8;

// Allowed difference between two renders of the same thickness. The target holds half floats.
const Tolerance = 2e-3;

/**
 * Renders a thin film OpenPBR plane whose thickness comes from a texture, and checks that it matches the same plane given
 * the thickness KHR_materials_iridescence defines, mix(thinFilmThicknessMin, thinFilmThickness, texture.g), as a constant.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRThinFilmThicknessTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR interpolates the thin film thickness texture between the minimum and maximum thickness (${engineName})`, async ({ page }) => {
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
                async ({ texel, thicknessMin, thicknessMax, readyTimeoutMs }) => {
                    const BABYLON = window.BABYLON;
                    // The reflection exceeds 1 at places, so it is read from a half float target. Bytes would clip it.
                    if (!window.engine!.getCaps().textureHalfFloatRender) {
                        return { unsupported: "Requires half float render targets" };
                    }
                    const targetSize = 16;
                    const scene = new BABYLON.Scene(window.engine!);
                    // A clear color no render matches, so a plane that isn't drawn fails the comparisons.
                    scene.clearColor = new BABYLON.Color4(0, 0, 0.5, 1);
                    // Write linear values: image processing is left to a post process that this render target doesn't run.
                    scene.imageProcessingConfiguration.applyByPostProcess = true;
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());
                    // The plane faces -Z, toward the camera, and the light shines along +Z: the film is seen and lit head-on.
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
                    const thicknessTexture = BABYLON.RawTexture.CreateRGBATexture(
                        new Uint8Array([0, texel, 0, 255]),
                        1,
                        1,
                        scene,
                        false,
                        false,
                        BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                    );

                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    material.baseColor = new BABYLON.Color3(0.2, 0.2, 0.2);
                    material.specularRoughness = 0.2;
                    material.thinFilmWeight = 1;
                    material.thinFilmIor = 1.8;
                    plane.material = material;

                    const target = new BABYLON.RenderTargetTexture("target", targetSize, scene, false, true, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT);
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    const renderCenter = async (label: string) => {
                        const deadline = performance.now() + readyTimeoutMs;
                        while (!target.isReadyForRendering() || !scene.isReady()) {
                            if (performance.now() > deadline) {
                                throw new Error(`"${label}" did not become ready within ${readyTimeoutMs} ms`);
                            }
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                        const pixel = new Float32Array(4);
                        // A failed read leaves the buffer zeroed, so fail explicitly rather than compare zeros.
                        if (!(await target.readPixels(0, 0, pixel, true, false, targetSize / 2, targetSize / 2, 1, 1))) {
                            throw new Error(`"${label}" could not read its pixel`);
                        }
                        return Array.from(pixel.slice(0, 3));
                    };

                    // The film with a constant thickness, in micrometers.
                    const renderConstant = async (thickness: number) => {
                        material.thinFilmThicknessTexture = null;
                        material.thinFilmThicknessMin = 0;
                        material.thinFilmThickness = thickness;
                        return await renderCenter(`constant ${thickness} um`);
                    };
                    // The film with the thickness texture, between the given minimum and the maximum.
                    const renderTextured = async (minimum: number) => {
                        material.thinFilmThicknessTexture = thicknessTexture;
                        material.thinFilmThicknessMin = minimum;
                        material.thinFilmThickness = thicknessMax;
                        return await renderCenter(`textured, minimum ${minimum} um`);
                    };

                    const t = texel / 255;
                    const expectedThickness = thicknessMin + (thicknessMax - thicknessMin) * t;
                    const minimumIgnoredThickness = thicknessMax * t;
                    // The minimum is set, cleared and set again: it is a uniform, so each change must reach the shader.
                    const textured = await renderTextured(thicknessMin);
                    const texturedWithoutMinimum = await renderTextured(0);
                    const texturedAgain = await renderTextured(thicknessMin);
                    const expected = await renderConstant(expectedThickness);
                    const minimumIgnored = await renderConstant(minimumIgnoredThickness);
                    scene.dispose();
                    return { expectedThickness, minimumIgnoredThickness, textured, texturedWithoutMinimum, texturedAgain, expected, minimumIgnored };
                },
                { texel: ThicknessTexel, thicknessMin: ThicknessMin, thicknessMax: ThicknessMax, readyTimeoutMs: ReadyTimeoutMs }
            );
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            const message = JSON.stringify(results);
            // The two thicknesses must give visibly different films, or the comparisons below prove nothing.
            const separation = Math.max(...results.expected.map((value, channel) => Math.abs(value - results.minimumIgnored[channel])));
            expect(separation, `the expected and minimum-ignored thicknesses differ: ${message}`).toBeGreaterThan(0.01);
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(results.textured[channel] - results.expected[channel]), `textured, channel ${channel}: ${message}`).toBeLessThanOrEqual(Tolerance);
                expect(Math.abs(results.texturedAgain[channel] - results.expected[channel]), `textured again, channel ${channel}: ${message}`).toBeLessThanOrEqual(Tolerance);
                // Without a minimum, the texture scales the maximum, as it always did.
                expect(
                    Math.abs(results.texturedWithoutMinimum[channel] - results.minimumIgnored[channel]),
                    `textured without a minimum, channel ${channel}: ${message}`
                ).toBeLessThanOrEqual(Tolerance);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
