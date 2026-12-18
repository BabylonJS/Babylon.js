import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an OpenPBR plane with full transmission under a cube environment that is black except for its green +Z face, which
 * the camera looks at through the plane. Checks that a thin-walled plane with dispersion transmits that face as it does without
 * dispersion, and that a volumetric plane with dispersion transmits it too.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRThinWalledDispersionTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR transmits the environment through a thin wall with dispersion (${engineName})`, async ({ page }) => {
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
                // Blue shows where nothing was drawn.
                scene.clearColor = new BABYLON.Color4(0, 0, 1, 1);
                // The camera looks along +Z at a plane that faces it.
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                // A black environment except for its green +Z face, which only the light transmitted through the plane reaches:
                // the reflection off the plane's front looks toward -Z.
                const faceSize = 4;
                const createFace = (color: number[]) => {
                    const texels = new Uint8Array(faceSize * faceSize * 4);
                    for (let texel = 0; texel < faceSize * faceSize; texel++) {
                        texels.set([...color, 255], texel * 4);
                    }
                    return texels;
                };
                // The faces in +X, -X, +Y, -Y, +Z, -Z order.
                const environment = new BABYLON.RawCubeTexture(
                    scene,
                    [0, 1, 2, 3, 4, 5].map((face) => createFace(face === 4 ? [0, 255, 0] : [0, 0, 0])),
                    faceSize,
                    BABYLON.Constants.TEXTUREFORMAT_RGBA,
                    BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                    false,
                    false,
                    BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                );
                // No diffuse term to compute from the texture: only the transmitted environment is rendered.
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

                const render = async (transmissionWeight: number, geometryThinWalled: number, transmissionDispersionScale: number) => {
                    const renderCase = `transmissionWeight ${transmissionWeight}, geometryThinWalled ${geometryThinWalled}, transmissionDispersionScale ${transmissionDispersionScale}`;
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    material.transmissionWeight = transmissionWeight;
                    material.geometryThinWalled = geometryThinWalled;
                    material.transmissionDispersionScale = transmissionDispersionScale;
                    // A sharp transmission, read from the face's own texels.
                    material.specularRoughness = 0;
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
                    const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    if (!read) {
                        throw new Error(`No pixel read back with ${renderCase}`);
                    }
                    throwIfCompilationFailed();
                    material.dispose();
                    return Array.from(pixel);
                };

                return {
                    opaque: await render(0, 1, 0),
                    thinWalled: await render(1, 1, 0),
                    thinWalledDispersion: await render(1, 1, 1),
                    volumeDispersion: await render(1, 0, 1),
                };
            });

            const details = JSON.stringify({ pixels, errors });
            expect(errors, details).toEqual([]);
            // Without transmission, the plane reflects only the black faces of the environment: it is drawn, but not green.
            expect(pixels.opaque[2], `the plane is drawn over the clear color: ${details}`).toBeLessThan(32);
            expect(pixels.opaque[1], `the plane doesn't transmit without transmission: ${details}`).toBeLessThan(32);
            for (const name of ["thinWalled", "thinWalledDispersion", "volumeDispersion"] as const) {
                expect(pixels[name][1], `${name}: the plane transmits the green face: ${details}`).toBeGreaterThan(128);
                expect(Math.max(pixels[name][0], pixels[name][2]), `${name}: the plane transmits the green face: ${details}`).toBeLessThan(32);
            }
            // A thin wall doesn't refract, so dispersion changes nothing.
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(pixels.thinWalledDispersion[channel] - pixels.thinWalled[channel]), `dispersion doesn't change a thin wall: ${details}`).toBeLessThanOrEqual(2);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
