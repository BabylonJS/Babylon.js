import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBRMaterial is not ready until its blue noise texture loads. Serve a one pixel stand-in, so the test does not
// depend on the asset host: none of these cases samples it.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an alpha-tested OpenPBR plane whose geometry opacity texture holds an alpha of 0.6 over one half and 1 over the
 * other, read from the alpha channel, with a geometry opacity of 0.5 and the default cutoff of 0.4. The color pass
 * discards the first half (0.3 < 0.4) and keeps the second (0.5). The outline renderer's overlay must keep the same half,
 * and the glow, highlight, selection outline and volumetric light scattering passes must compile their alpha test.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRAuxiliaryAlphaTestTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR alpha tests the outline, glow, highlight, selection outline and light scattering passes as its color pass (${engineName})`, async ({ page }) => {
        const consoleErrors: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "error") {
                consoleErrors.push(message.text());
            }
        });
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const result = await page.evaluate(async () => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const gpuErrors: string[] = [];
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                // Record the effects of the passes under test, to check that their alpha test compiles.
                const passEffects: { name: string; effect: InstanceType<typeof B.Effect> }[] = [];
                const passNames = ["outline", "glowMapGeneration", "selection", "volumetricLightScatteringPass"];
                const createEffect = engine.createEffect.bind(engine) as (...args: unknown[]) => InstanceType<typeof B.Effect>;
                engine.createEffect = ((...args: unknown[]) => {
                    const effect = createEffect(...args);
                    const name = typeof args[0] === "string" ? args[0] : "";
                    if (passNames.includes(name)) {
                        passEffects.push({ name, effect });
                    }
                    return effect;
                }) as typeof engine.createEffect;

                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(1, 1, 1, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -2), scene);
                camera.setTarget(B.Vector3.Zero());

                // Left texel: alpha 0.6 (153); right texel: alpha 1. The red channel is 1 in both, so a pass that read it
                // would keep the whole plane.
                const opacity = B.RawTexture.CreateRGBATexture(new Uint8Array([255, 0, 0, 153, 255, 0, 0, 255]), 2, 1, scene, false, false, B.Texture.NEAREST_SAMPLINGMODE);
                opacity.hasAlpha = true;
                const material = new B.OpenPBRMaterial("material", scene);
                material.transparencyMode = B.Material.MATERIAL_ALPHATEST;
                material.geometryOpacity = 0.5;
                material.geometryOpacityTexture = opacity;
                material.useGeometryOpacityFromTextureAlpha = true;
                material.baseColor = B.Color3.Black();
                material.specularWeight = 0;
                const plane = B.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                plane.material = material;

                const width = engine.getRenderWidth();
                const height = engine.getRenderHeight();
                const points = [
                    { x: Math.round(width / 4), y: Math.round(height / 2) },
                    { x: Math.round((3 * width) / 4), y: Math.round(height / 2) },
                ];
                // Render a few frames through the engine's render loop, and read the canvas during the last one: a WebGPU
                // canvas texture cannot be read once the frame is presented.
                const renderAndReadAsync = async (frames: number) => {
                    let framesLeft = frames;
                    let reads: Promise<ArrayBufferView>[] | null = null;
                    await new Promise<void>((resolve, reject) => {
                        engine.runRenderLoop(() => {
                            try {
                                if (--framesLeft === 0) {
                                    scene.onAfterRenderObservable.addOnce(() => {
                                        reads = points.map(({ x, y }) => engine.readPixels(x, y, 1, 1));
                                    });
                                }
                                scene.render();
                                if (framesLeft === 0) {
                                    engine.stopRenderLoop();
                                    resolve();
                                }
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const pixels = await Promise.all(reads!);
                    return pixels.map((data) => Array.from(new Uint8Array(data.buffer, data.byteOffset, 4)));
                };
                const waitForReadyAsync = async () => {
                    const deadline = performance.now() + 10000;
                    while (!scene.isReady() || passEffects.some(({ effect }) => !effect.isReady() && !effect.getCompilationError())) {
                        if (performance.now() > deadline) {
                            throw new Error("The scene was not ready after 10 s");
                        }
                        await renderAndReadAsync(1);
                    }
                };

                await waitForReadyAsync();
                const colorPass = await renderAndReadAsync(3);

                // A green overlay drawn by the outline renderer, over the half of the plane its alpha test keeps.
                plane.renderOverlay = true;
                plane.overlayColor = new B.Color3(0, 1, 0);
                plane.overlayAlpha = 1;
                await waitForReadyAsync();
                const overlay = await renderAndReadAsync(3);
                plane.renderOverlay = false;

                // The other passes that alpha test the material with getAlphaTestTexture().
                new B.GlowLayer("glow", scene);
                new B.HighlightLayer("highlight", scene).addMesh(plane, B.Color3.Red());
                new B.SelectionOutlineLayer("selection", scene).addSelection(plane);
                new B.VolumetricLightScatteringPostProcess("scattering", 1, camera, undefined, 4, B.Texture.BILINEAR_SAMPLINGMODE, engine, false, scene);
                await waitForReadyAsync();
                await renderAndReadAsync(3);

                return {
                    colorPass,
                    overlay,
                    gpuErrors,
                    effects: passEffects.map(({ name, effect }) => ({
                        name,
                        alphaTest: effect.defines.includes("#define ALPHATEST"),
                        ready: effect.isReady(),
                        error: effect.getCompilationError() ?? "",
                    })),
                };
            });

            const message = JSON.stringify(result);
            // Read in RGBA or BGRA: compare red with blue only through their sum.
            const isBackground = (pixel: number[]) => pixel[0] > 200 && pixel[1] > 200 && pixel[2] > 200;
            const isPlane = (pixel: number[]) => pixel[1] < 60;
            const isOverlay = (pixel: number[]) => pixel[1] > 200 && pixel[0] + pixel[2] < 120;
            // The color pass discards exactly one half of the plane; the cut-out half is the one with an alpha of 0.6.
            const cutOut = result.colorPass.findIndex(isBackground);
            const kept = 1 - cutOut;
            expect(cutOut, message).not.toBe(-1);
            expect(isPlane(result.colorPass[kept]), message).toBe(true);
            // The overlay keeps the same half: it draws over the kept half, as a positive control, and not over the other.
            expect(isOverlay(result.overlay[kept]), message).toBe(true);
            expect(isBackground(result.overlay[cutOut]), message).toBe(true);

            // Every pass compiled its alpha test variant.
            for (const name of ["outline", "glowMapGeneration", "selection", "volumetricLightScatteringPass"]) {
                const effects = result.effects.filter((effect) => effect.name === name && effect.alphaTest);
                expect(effects.length, `${name}: ${message}`).toBeGreaterThan(0);
                for (const effect of effects) {
                    expect(effect.error, `${name}: ${message}`).toBe("");
                    expect(effect.ready, `${name}: ${message}`).toBe(true);
                }
            }
            expect(result.gpuErrors, message).toEqual([]);
            expect(
                consoleErrors.filter((text) => /shader|WGSL|compile|effect/i.test(text)),
                message
            ).toEqual([]);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
