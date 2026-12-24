import { expect, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

type Ssao2EpsilonCapture = {
    epsilon: number;
    // the SSAO effect drawn in the capture is the effect of the first capture
    sameEffect: boolean;
    pixels: number[];
};

export type Ssao2EpsilonResults = {
    captures: Ssao2EpsilonCapture[];
    // engine.createEffect calls after the first capture
    createdEffects: string[];
    clearColor: number[];
    gpuErrors: string[];
    unsupported?: string;
};

/**
 * Renders a box on a ground with SSAO2, then changes epsilon between captures: a small epsilon (default), one larger than any
 * depth difference (no sample can occlude), and the default again.
 * @param page the Playwright page running Babylon.js
 * @param engineName "webgl2" or "webgpu"
 * @returns the captured pixels, whether each capture drew the SSAO effect of the first one, and the effects created after it
 */
export const renderSsao2EpsilonAsync = async (page: Page, engineName: string): Promise<Ssao2EpsilonResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => window.BABYLON?.Engine !== undefined);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));
            if (!B.SSAO2RenderingPipeline.IsSupported) {
                return { captures: [], createdEffects: [], clearColor: [], gpuErrors, unsupported: "SSAO2 is not supported" };
            }

            const size = 64;
            engine.setSize(size, size);
            const scene = new B.Scene(engine);
            const clearColor = [0.2, 0.3, 0.5];
            scene.clearColor = new B.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
            const camera = new B.ArcRotateCamera("camera", -Math.PI / 2, 1.1, 4, new B.Vector3(0, 0.4, 0), scene);
            camera.minZ = 0.1;
            camera.maxZ = 50;
            const light = new B.HemisphericLight("light", new B.Vector3(0, 1, 0), scene);
            light.groundColor = new B.Color3(1, 1, 1);
            const material = new B.StandardMaterial("white", scene);
            material.diffuseColor = new B.Color3(0.8, 0.8, 0.8);
            material.specularColor = new B.Color3(0, 0, 0);
            const ground = B.MeshBuilder.CreateGround("ground", { width: 6, height: 6 }, scene);
            ground.material = material;
            const box = B.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            box.position.y = 0.5;
            box.material = material;

            const pipeline = new B.SSAO2RenderingPipeline("ssao", scene, { ssaoRatio: 1, blurRatio: 1 }, [camera]);
            pipeline.radius = 1;
            pipeline.totalStrength = 2;
            pipeline.samples = 16;
            pipeline.bypassBlur = true;
            const ssaoEffect = () =>
                (pipeline as unknown as { _thinSSAORenderingPipeline: { _ssaoPostProcess: { drawWrapper: { effect: unknown } } } })._thinSSAORenderingPipeline._ssaoPostProcess
                    .drawWrapper.effect;

            const createdEffects: string[] = [];
            let countEffects = false;
            const effectFactory = engine as unknown as { createEffect: (...args: unknown[]) => unknown };
            const createEffect = effectFactory.createEffect;
            effectFactory.createEffect = function (this: unknown, ...args: unknown[]) {
                if (countEffects) {
                    const [baseName] = args;
                    createdEffects.push(typeof baseName === "string" ? baseName : JSON.stringify(baseName));
                }
                return createEffect.apply(this, args);
            };

            const captureAsync = async (): Promise<number[]> => {
                const readback: { promise: Promise<ArrayBufferView> | null } = { promise: null };
                await new Promise<void>((resolve, reject) => {
                    let readyFrames = 0;
                    let frames = 0;
                    engine.runRenderLoop(() => {
                        try {
                            frames++;
                            const effect = ssaoEffect() as { isReady(): boolean } | null;
                            readyFrames = scene.isReady() && pipeline.isReady() && !!effect?.isReady() ? readyFrames + 1 : 0;
                            const capture = readyFrames >= 3;
                            if (capture) {
                                scene.onAfterRenderObservable.addOnce(() => {
                                    readback.promise = engine.readPixels(0, 0, size, size);
                                });
                            }
                            scene.render();
                            if (capture) {
                                engine.stopRenderLoop();
                                resolve();
                            } else if (frames >= 300) {
                                engine.stopRenderLoop();
                                reject(
                                    new Error(
                                        `Timed out waiting for SSAO2 (scene ready: ${scene.isReady()}, pipeline ready: ${pipeline.isReady()}, SSAO effect ready: ${!!effect?.isReady()})`
                                    )
                                );
                            }
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error);
                        }
                    });
                });
                if (!readback.promise) {
                    throw new Error("No readback");
                }
                const data = await readback.promise;
                if (!data) {
                    throw new Error("Null readback");
                }
                return Array.from(new Uint8Array(data.buffer, data.byteOffset, size * size * 4));
            };

            const captures: Ssao2EpsilonCapture[] = [];
            const defaultEpsilon = pipeline.epsilon;
            const pixels = await captureAsync();
            const firstEffect = ssaoEffect();
            captures.push({ epsilon: defaultEpsilon, sameEffect: true, pixels });
            countEffects = true;
            for (const epsilon of [1000, defaultEpsilon]) {
                pipeline.epsilon = epsilon;
                const pixels = await captureAsync();
                captures.push({ epsilon, sameEffect: ssaoEffect() === firstEffect, pixels });
            }
            countEffects = false;
            effectFactory.createEffect = createEffect;

            pipeline.dispose();
            scene.dispose();
            return { captures, createdEffects, clearColor, gpuErrors };
        });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

const luminance = (pixels: number[], index: number) => pixels[index] + pixels[index + 1] + pixels[index + 2];

/**
 * Checks that epsilon changes the SSAO2 output without building a new effect.
 * @param results the results of renderSsao2EpsilonAsync
 */
export const expectSsao2Epsilon = (results: Ssao2EpsilonResults) => {
    expect(results.gpuErrors).toEqual([]);
    const [occluded, unoccluded, restored] = results.captures;
    expect(results.captures).toHaveLength(3);

    // something was drawn over the clear color
    const clear = results.clearColor.map((value) => Math.round(value * 255));
    let geometryPixels = 0;
    for (let i = 0; i < occluded.pixels.length; i += 4) {
        if (Math.abs(occluded.pixels[i] - clear[0]) + Math.abs(occluded.pixels[i + 1] - clear[1]) + Math.abs(occluded.pixels[i + 2] - clear[2]) > 12) {
            geometryPixels++;
        }
    }
    expect(geometryPixels).toBeGreaterThan(occluded.pixels.length / 8);

    // no new SSAO effect for a new epsilon
    expect(unoccluded.sameEffect).toBe(true);
    expect(restored.sameEffect).toBe(true);
    expect(results.createdEffects).toEqual([]);

    // an epsilon larger than any depth difference removes the occlusion; the default value brings it back
    let lighterPixels = 0;
    let darkerPixels = 0;
    let restoredDifferences = 0;
    for (let i = 0; i < occluded.pixels.length; i += 4) {
        const difference = luminance(unoccluded.pixels, i) - luminance(occluded.pixels, i);
        if (difference > 24) {
            lighterPixels++;
        } else if (difference < -6) {
            darkerPixels++;
        }
        if (Math.abs(luminance(restored.pixels, i) - luminance(occluded.pixels, i)) > 6) {
            restoredDifferences++;
        }
    }
    expect(lighterPixels).toBeGreaterThan(occluded.pixels.length / 4 / 16);
    expect(darkerPixels).toBe(0);
    expect(restoredDifferences).toBe(0);
};
