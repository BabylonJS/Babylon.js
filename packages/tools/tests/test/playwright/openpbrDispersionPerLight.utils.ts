import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each render may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// Allowed relative difference between two renders that should match: the target holds half floats.
const RelativeTolerance = 0.005;

/**
 * Renders a dispersive OpenPBR plane lit from behind, so only light transmitted through it reaches the camera, by one light
 * and by two identical lights of half the intensity. Direct lighting adds linearly over the lights, so both must match: each
 * light must spread the dispersion IORs from the material's own, not from what the previous light left.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRDispersionPerLightTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR spreads the dispersion of each light the same way (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const results = await page.evaluate(async (readyTimeoutMs) => {
                const BABYLON = window.BABYLON;
                // The transmitted lobe can exceed 1, so it is read from a half float target. Bytes would clip it.
                if (!window.engine!.getCaps().textureHalfFloatRender) {
                    return { unsupported: "Requires half float render targets" };
                }
                const targetSize = 16;

                const render = async (lightCount: number, dispersionScale: number) => {
                    const scene = new BABYLON.Scene(window.engine!);
                    // A clear color the plane doesn't render, so a plane that isn't drawn fails the comparisons.
                    scene.clearColor = new BABYLON.Color4(0, 0, 0.5, 1);
                    // Write linear values: image processing is left to a post process that this render target doesn't run.
                    scene.imageProcessingConfiguration.applyByPostProcess = true;
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());
                    // The plane faces -Z, toward the camera. The lights shine from behind it, a little off the view axis, so the
                    // transmitted lobe at the center depends on the refraction index of each channel.
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                    for (let index = 0; index < lightCount; index++) {
                        const light = new BABYLON.DirectionalLight(`light${index}`, new BABYLON.Vector3(0.3, 0, -1), scene);
                        // Off the view axis the transmitted lobe is faint, so brighten it well above the readback noise.
                        light.intensity = 100 / lightCount;
                    }

                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    material.baseColor = new BABYLON.Color3(1, 1, 1);
                    material.specularRoughness = 0.3;
                    material.transmissionWeight = 1;
                    material.transmissionDispersionScale = dispersionScale;
                    plane.material = material;

                    const target = new BABYLON.RenderTargetTexture("target", targetSize, scene, false, true, BABYLON.Constants.TEXTURETYPE_HALF_FLOAT);
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    const label = `${lightCount} light(s), dispersion scale ${dispersionScale}`;
                    const deadline = performance.now() + readyTimeoutMs;
                    while (!target.isReadyForRendering() || !scene.isReady()) {
                        if (performance.now() > deadline) {
                            throw new Error(`${label} did not become ready within ${readyTimeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Float32Array(4);
                    // A failed read leaves the buffer zeroed, so fail explicitly rather than compare zeros.
                    if (!(await target.readPixels(0, 0, pixel, true, false, targetSize / 2, targetSize / 2, 1, 1))) {
                        throw new Error(`${label} could not read its pixel`);
                    }
                    // The path under test: the lights are refracted, with dispersion when its scale is set.
                    const defines = plane.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect?.defines ?? "";
                    scene.dispose();
                    return {
                        pixel: Array.from(pixel.slice(0, 3)),
                        refractedLights: defines.includes("#define REFRACTED_LIGHTS\n"),
                        dispersion: defines.includes("#define DISPERSION\n"),
                    };
                };

                return {
                    oneLight: await render(1, 1),
                    twoLights: await render(2, 1),
                    oneLightWithoutDispersion: await render(1, 0),
                };
            }, ReadyTimeoutMs);
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            const message = JSON.stringify(results);
            const { oneLight, twoLights, oneLightWithoutDispersion } = results;
            expect(oneLight.refractedLights && twoLights.refractedLights, message).toBe(true);
            expect(oneLight.dispersion && twoLights.dispersion, message).toBe(true);
            expect(oneLightWithoutDispersion.dispersion, message).toBe(false);
            // The transmitted light is visible, and dispersion changes its red and blue channels: the spread reaches the pixel,
            // so a spread that grows with the lights would show.
            expect(Math.min(...oneLight.pixel), message).toBeGreaterThan(0.05);
            const dispersionEffect = Math.max(...[0, 2].map((channel) => Math.abs(oneLight.pixel[channel] - oneLightWithoutDispersion.pixel[channel]) / oneLight.pixel[channel]));
            expect(dispersionEffect, `dispersion changes the red or blue channel: ${message}`).toBeGreaterThan(0.05);
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(twoLights.pixel[channel] - oneLight.pixel[channel]), `channel ${channel}: ${message}`).toBeLessThanOrEqual(
                    RelativeTolerance * oneLight.pixel[channel] + 1e-4
                );
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
