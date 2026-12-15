import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders the environment reflection of an OpenPBR plane under an environment texture whose mip levels each have their own
 * red, with and without anisotropy, and checks that storing the LOD in alpha (lodLevelInAlpha) selects the mip level with
 * N.V: the same level head-on, and a sharper level, so less red, at a grazing angle.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREnvironmentLodInAlphaTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR selects the environment mip level with N.V when the LOD is in alpha (${engineName})`, async ({ page }) => {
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
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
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

                // An environment that is the same in every direction, with a red that grows with the mip level and a constant
                // green: the red of the reflection shows the mip level it is sampled at.
                const faceSize = 16;
                const mipLevels = Math.log2(faceSize) + 1;
                const createMip = (level: number) => {
                    const mipSize = faceSize >> level;
                    const texels = new Uint8Array(mipSize * mipSize * 4);
                    for (let texel = 0; texel < mipSize * mipSize; texel++) {
                        texels.set([level * 60, 128, 0, 255], texel * 4);
                    }
                    return texels;
                };
                // Created without data, so no mip level is generated from the first: each one is uploaded below.
                const environment = new BABYLON.RawCubeTexture(scene, null, faceSize, undefined, undefined, true);
                for (let level = 0; level < mipLevels; level++) {
                    const mip = createMip(level);
                    for (let face = 0; face < 6; face++) {
                        window.engine!._uploadArrayBufferViewToTexture(environment.getInternalTexture()!, mip, face, level);
                    }
                }
                // A brighter reflection, so the differences between mip levels show.
                environment.level = 4;
                // The LOD is log2(size * alphaG) times this scale, 0 by default for a texture that isn't prefiltered.
                environment.lodGenerationScale = 1;
                // No diffuse term to compute from the texture: only the specular reflection is rendered.
                environment.sphericalPolynomial = new BABYLON.SphericalPolynomial();
                scene.environmentTexture = environment;

                // The first shader compilation error, with the case that reported it. WebGPU reports an error once the shader modules
                // have compiled, which can be after the target was ready and rendered.
                let compilationError: string | null = null;
                const throwIfCompilationFailed = () => {
                    if (compilationError !== null) {
                        throw new Error(compilationError);
                    }
                };

                const render = async (lodLevelInAlpha: boolean, anisotropy: number, normalDotView: number) => {
                    environment.lodLevelInAlpha = lodLevelInAlpha;
                    // Turns the plane about the vertical axis, away from the view direction.
                    plane.rotation.y = Math.acos(normalDotView);
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // A black base leaves only the specular reflection of the environment.
                    material.baseColor = BABYLON.Color3.Black();
                    material.specularRoughness = 0.7;
                    material.specularRoughnessAnisotropy = anisotropy;
                    const renderCase = `lodLevelInAlpha ${lodLevelInAlpha}, anisotropy ${anisotropy}, N.V ${normalDotView} (view angle ${Math.round((plane.rotation.y * 180) / Math.PI)} degrees)`;
                    // Set before the effect is created, which takes the callback from the material.
                    material.onError = (_effect, errors) => {
                        compilationError ??= `Failed to compile with ${renderCase}: ${errors}`;
                    };
                    plane.material = material;
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    const deadline = performance.now() + 10000;
                    while (!target.isReadyForRendering()) {
                        throwIfCompilationFailed();
                        if (performance.now() > deadline) {
                            throw new Error(`Not ready after 10 s with ${renderCase}`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    throwIfCompilationFailed();
                    material.dispose();
                    return Array.from(pixel);
                };

                const renderAll = async (anisotropy: number) => ({
                    headOn: await render(false, anisotropy, 1),
                    headOnLodInAlpha: await render(true, anisotropy, 1),
                    // N.V = 0.25 lowers the LOD by log2(sqrt(0.25)), one mip level before the LOD generation scale.
                    grazing: await render(false, anisotropy, 0.25),
                    grazingLodInAlpha: await render(true, anisotropy, 0.25),
                });

                return { isotropic: await renderAll(0), anisotropic: await renderAll(0.5) };
            });

            const details = JSON.stringify({ pixels, errors });
            expect(errors, details).toEqual([]);
            const expectClose = (actual: number[], expected: number[], channels: number[], message: string) => {
                for (const channel of channels) {
                    expect(Math.abs(actual[channel] - expected[channel]), `${message}: ${details}`).toBeLessThanOrEqual(2);
                }
            };
            for (const [name, renders] of Object.entries(pixels)) {
                // The reflections must show a mip level above the sharpest, or the comparisons below prove nothing.
                expect(renders.headOn[0], `${name}: ${details}`).toBeGreaterThan(32);
                expect(renders.grazing[0], `${name}: ${details}`).toBeGreaterThan(32);
                expectClose(renders.headOnLodInAlpha, renders.headOn, [0, 1, 2], `${name}: head-on, N.V doesn't change the mip level`);
                expect(renders.grazingLodInAlpha[0], `${name}: at a grazing angle, N.V selects a sharper mip level: ${details}`).toBeLessThan(renders.grazing[0] - 16);
                expectClose(renders.grazingLodInAlpha, renders.grazing, [1], `${name}: at a grazing angle, only the mip level changes`);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
