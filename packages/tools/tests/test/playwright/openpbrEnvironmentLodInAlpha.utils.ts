import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders the environment reflection of an OpenPBR plane under an environment texture that stores its LOD in alpha, with
 * and without anisotropy, and checks that it matches the reflection without that flag: the environment is one color, so the
 * mip level it is sampled at makes no difference.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREnvironmentLodInAlphaTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR reflects an environment texture with its LOD in alpha (${engineName})`, async ({ page }) => {
        // A shader that fails to compile logs its source with the error: keep the lines that name the error.
        const errors: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "error") {
                for (const line of message.text().split("\n")) {
                    if (/error/i.test(line)) {
                        errors.push(line);
                    }
                }
            }
        });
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
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                // A gray environment, the same in every direction and at every mip level.
                const faceSize = 4;
                const face = new Uint8Array(faceSize * faceSize * 4).fill(128);
                const environment = new BABYLON.RawCubeTexture(scene, [face, face, face, face, face, face], faceSize, undefined, undefined, true);
                // No diffuse term to compute from the texture: only the specular reflection is rendered.
                environment.sphericalPolynomial = new BABYLON.SphericalPolynomial();
                scene.environmentTexture = environment;

                const render = async (lodLevelInAlpha: boolean, anisotropy: number) => {
                    environment.lodLevelInAlpha = lodLevelInAlpha;
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // A black base leaves only the specular reflection of the environment.
                    material.baseColor = BABYLON.Color3.Black();
                    material.specularRoughness = 0.5;
                    material.specularRoughnessAnisotropy = anisotropy;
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

                return {
                    isotropic: await render(false, 0),
                    isotropicLodInAlpha: await render(true, 0),
                    anisotropic: await render(false, 0.5),
                    anisotropicLodInAlpha: await render(true, 0.5),
                };
            });

            const details = JSON.stringify({ pixels, errors });
            expect(errors, details).toEqual([]);
            // The reflection must be visible, or the comparisons below prove nothing.
            expect(pixels.isotropic[0], details).toBeGreaterThan(8);
            expect(pixels.anisotropic[0], details).toBeGreaterThan(8);
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(pixels.isotropicLodInAlpha[channel] - pixels.isotropic[channel]), `isotropic: ${details}`).toBeLessThanOrEqual(2);
                expect(Math.abs(pixels.anisotropicLodInAlpha[channel] - pixels.anisotropic[channel]), `anisotropic: ${details}`).toBeLessThanOrEqual(2);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
