import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders a red OpenPBR plane into a target cleared to transparent blue and reads back the pixel it leaves, for each
 * transparency mode and opacity: an opaque material must draw opaque red whatever its opacity, an alpha-tested one
 * opaque red or nothing, and a blended one a mix with the blue.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRTransparencyModeTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR follows an explicit transparency mode (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const pixels = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());

                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.clearColor = new BABYLON.Color4(0, 0, 1, 0);
                target.renderList = [plane];

                // Geometry opacity textures, read from red, and a base color texture with an alpha of one quarter.
                const opacityTextures = {
                    64: BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([64, 255, 255, 255]), 1, 1, scene),
                    191: BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([191, 255, 255, 255]), 1, 1, scene),
                };
                const quarterAlpha = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 64]), 1, 1, scene);
                quarterAlpha.hasAlpha = true;

                const render = async (options: {
                    transparencyMode: number | null;
                    opacityTexture?: 64 | 191;
                    geometryOpacity?: number;
                    baseColorAlpha?: boolean;
                    visibility?: number;
                    // Blend whatever the transparency mode, as an application can to fade a mesh with its visibility.
                    forceBlending?: boolean;
                }) => {
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // Unlit by the scene, which has no light or environment: the plane shows its emission alone.
                    material.baseColor = BABYLON.Color3.Black();
                    material.specularWeight = 0;
                    material.emissionColor = new BABYLON.Color3(1, 0, 0);
                    material.alphaCutOff = 0.5;
                    material.transparencyMode = options.transparencyMode;
                    material.geometryOpacity = options.geometryOpacity ?? 1;
                    material.geometryOpacityTexture = options.opacityTexture ? opacityTextures[options.opacityTexture] : null;
                    if (options.baseColorAlpha) {
                        material.baseColorTexture = quarterAlpha;
                        material._useAlphaFromBaseColorTexture = true;
                    }
                    if (options.forceBlending) {
                        material.needAlphaBlendingForMesh = () => true;
                    }
                    plane.material = material;
                    plane.visibility = options.visibility ?? 1;

                    const deadline = performance.now() + 10000;
                    while (!target.isReadyForRendering()) {
                        if (performance.now() > deadline) {
                            throw new Error(`Not ready after 10 s: ${JSON.stringify(options)}`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    if (!read) {
                        throw new Error(`No readback: ${JSON.stringify(options)}`);
                    }
                    plane.material = null;
                    plane.visibility = 1;
                    material.dispose();
                    return Array.from(pixel);
                };

                const { MATERIAL_OPAQUE, MATERIAL_ALPHATEST, MATERIAL_ALPHABLEND, MATERIAL_ALPHATESTANDBLEND } = BABYLON.Material;
                return {
                    // Left unset, opacity blends.
                    unset: await render({ transparencyMode: null, opacityTexture: 191 }),
                    blend: await render({ transparencyMode: MATERIAL_ALPHABLEND, opacityTexture: 191 }),
                    // Opaque, whatever the opacity.
                    opaqueWithOpacityTexture: await render({ transparencyMode: MATERIAL_OPAQUE, opacityTexture: 64 }),
                    opaqueWithOpacity: await render({ transparencyMode: MATERIAL_OPAQUE, geometryOpacity: 0.25 }),
                    opaqueWithBaseColorAlpha: await render({ transparencyMode: MATERIAL_OPAQUE, baseColorAlpha: true }),
                    // Alpha tested with a cutoff of 0.5: what passes is opaque.
                    alphaTestPassed: await render({ transparencyMode: MATERIAL_ALPHATEST, opacityTexture: 191 }),
                    alphaTestCutOut: await render({ transparencyMode: MATERIAL_ALPHATEST, opacityTexture: 64 }),
                    // The test reads the composed opacity: 0.75 from the texture times 0.5 is below the cutoff.
                    alphaTestComposedCutOut: await render({ transparencyMode: MATERIAL_ALPHATEST, opacityTexture: 191, geometryOpacity: 0.5 }),
                    alphaTestBaseColorAlphaCutOut: await render({ transparencyMode: MATERIAL_ALPHATEST, baseColorAlpha: true }),
                    alphaTestAndBlendPassed: await render({ transparencyMode: MATERIAL_ALPHATESTANDBLEND, opacityTexture: 191 }),
                    alphaTestAndBlendCutOut: await render({ transparencyMode: MATERIAL_ALPHATESTANDBLEND, opacityTexture: 64 }),
                    // The mesh visibility fades only a material that blends.
                    unsetAtHalfVisibility: await render({ transparencyMode: null, visibility: 0.5 }),
                    blendAtHalfVisibility: await render({ transparencyMode: MATERIAL_ALPHABLEND, visibility: 0.5 }),
                    opaqueAtHalfVisibility: await render({ transparencyMode: MATERIAL_OPAQUE, visibility: 0.5 }),
                    alphaTestAtHalfVisibility: await render({ transparencyMode: MATERIAL_ALPHATEST, opacityTexture: 191, visibility: 0.5 }),
                    forcedBlendOpaqueAtHalfVisibility: await render({ transparencyMode: MATERIAL_OPAQUE, opacityTexture: 64, visibility: 0.5, forceBlending: true }),
                };
            });

            const message = JSON.stringify(pixels);
            const expectPixel = (actual: number[], expected: number[]) => {
                for (let i = 0; i < 4; i++) {
                    expect(Math.abs(actual[i] - expected[i]), message).toBeLessThanOrEqual(3);
                }
            };
            const red = [255, 0, 0, 255];
            const clear = [0, 0, 255, 0];
            // Three quarters red over the blue, with the alpha that blending leaves over a transparent target.
            const blended = [191, 0, 64, 191];
            expectPixel(pixels.unset, blended);
            expectPixel(pixels.blend, blended);
            expectPixel(pixels.opaqueWithOpacityTexture, red);
            expectPixel(pixels.opaqueWithOpacity, red);
            expectPixel(pixels.opaqueWithBaseColorAlpha, red);
            expectPixel(pixels.alphaTestPassed, red);
            expectPixel(pixels.alphaTestCutOut, clear);
            expectPixel(pixels.alphaTestComposedCutOut, clear);
            expectPixel(pixels.alphaTestBaseColorAlphaCutOut, clear);
            expectPixel(pixels.alphaTestAndBlendPassed, blended);
            expectPixel(pixels.alphaTestAndBlendCutOut, clear);
            // Half red over the blue.
            const halfFaded = [128, 0, 128, 128];
            expectPixel(pixels.unsetAtHalfVisibility, halfFaded);
            expectPixel(pixels.blendAtHalfVisibility, halfFaded);
            expectPixel(pixels.opaqueAtHalfVisibility, red);
            expectPixel(pixels.alphaTestAtHalfVisibility, red);
            // Blended only to fade: the surface stays opaque, so it fades by the visibility alone, not its opacity texture.
            expectPixel(pixels.forcedBlendOpaqueAtHalfVisibility, halfFaded);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
