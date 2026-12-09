import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an OpenPBR plane lit by a rect area light that it reflects straight back to the camera, once without a coat
 * and once with a full coat over the same base, and checks that the coat adds its specular highlight.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRCoatAreaLightTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR coat reflects a rect area light (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const pixels = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 3), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                // The light emits along -Z from between the camera and the plane, so the center of the plane mirrors it to the camera.
                const light = new BABYLON.RectAreaLight("light", new BABYLON.Vector3(0, 0, 2), 1, 1, scene);
                light.intensity = 3;
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                // Face the plane toward the camera and the light.
                plane.rotation.y = Math.PI;

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                const renderCenter = async (coatWeight: number) => {
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // A dim dielectric base without its own specular lobe, so the highlight can only come from the coat.
                    material.baseColor = new BABYLON.Color3(0.1, 0.1, 0.1);
                    material.specularWeight = 0;
                    material.coatWeight = coatWeight;
                    material.coatRoughness = 0.1;
                    plane.material = material;
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    while (!target.isReadyForRendering()) {
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    material.dispose();
                    return Array.from(pixel);
                };

                return { uncoated: await renderCenter(0), coated: await renderCenter(1) };
            });

            // The base must be lit but not saturated, so the comparison below measures the coat.
            expect(pixels.uncoated[0], JSON.stringify(pixels)).toBeGreaterThan(0);
            expect(pixels.coated[0], JSON.stringify(pixels)).toBeLessThan(255);
            // The coat darkens the base it covers, so without its highlight the coated plane would be darker, not brighter.
            for (let channel = 0; channel < 3; channel++) {
                expect(pixels.coated[channel], `the coat adds its area-light highlight: ${JSON.stringify(pixels)}`).toBeGreaterThan(pixels.uncoated[channel] + 32);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
