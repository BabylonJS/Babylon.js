import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Shared scenarios for render targets drawn without image processing (RenderTargetTexture.disableImageProcessing) while SSAO2 draws the
 * scene through the prepass, run once per engine from the thin prePassImageProcessing.webgl2.test.ts / prePassImageProcessing.webgpu.test.ts
 * entry points.
 *
 * The scene is an unlit grey box (emissive 0.5) on a blue background. The scene applies no image processing by post-process, so its
 * materials output gamma space: 0.5, about 128. A render target drawn without image processing gets the linear color: 0.5^2.2, about 55.
 */

type EngineName = "webgl2" | "webgpu";

type Scenario = "createdOnceSSAO2Renders" | "drawnThroughPrePass";

type ScenarioResult = {
    prePassEnabled: boolean;
    targetPrePassEnabled: boolean;
    // after the target was created, then once it is ready
    notifications: number[];
    materialsMarkedDirty: number[];
    effectsCreated: number[];
    sceneCenterBefore: number[];
    sceneCenterAfter: number[];
    targetCenter: number[];
    targetCorner: number[];
};

// The frames rendered once the render target is ready, during which nothing may change.
const SteadyFrames = 10;

const runScenarioAsync = async (page: Page, scenario: Scenario): Promise<ScenarioResult> => {
    return await page.evaluate(
        async ({ scenario, steadyFrames }) => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const scene = new B.Scene(engine);
            // Renders a frame through the engine's render loop, which begins and ends each frame, and reads the center of the image during the
            // frame: a WebGPU canvas texture cannot be read once the frame is presented.
            const renderAsync = async () => {
                let center: Promise<ArrayBufferView> | null = null;
                await new Promise<void>((resolve, reject) => {
                    engine.runRenderLoop(() => {
                        engine.stopRenderLoop();
                        try {
                            scene.onAfterRenderObservable.addOnce(() => {
                                center = engine.readPixels(Math.floor(engine.getRenderWidth() / 2), Math.floor(engine.getRenderHeight() / 2), 1, 1);
                            });
                            scene.render();
                            resolve();
                        } catch (error) {
                            reject(error);
                        }
                    });
                });
                if (!center) {
                    throw new Error("The scene was not rendered");
                }
                const data: ArrayBufferView = await center;
                return Array.from(new Uint8Array(data.buffer, data.byteOffset, 4));
            };
            try {
                scene.clearColor = new B.Color4(0, 0, 1, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -4), scene);
                camera.setTarget(B.Vector3.Zero());
                const box = B.MeshBuilder.CreateBox("box", { size: 2 }, scene);
                const material = new B.StandardMaterial("grey", scene);
                material.disableLighting = true;
                material.emissiveColor = new B.Color3(0.5, 0.5, 0.5);
                box.material = material;
                new B.SSAO2RenderingPipeline("ssao", scene, 0.5, [camera]);

                await scene.whenReadyAsync();
                let sceneCenterBefore: number[] = [];
                for (let i = 0; i < 3; i++) {
                    sceneCenterBefore = await renderAsync();
                }

                const configuration = scene.imageProcessingConfiguration;
                let notifications = 0;
                configuration.onUpdateParameters.add(() => notifications++);
                let materialsMarkedDirty = 0;
                // (protected)
                const materialPrototype = B.Material.prototype as unknown as { _markAllSubMeshesAsImageProcessingDirty: () => void };
                const markDirty = materialPrototype._markAllSubMeshesAsImageProcessingDirty;
                materialPrototype._markAllSubMeshesAsImageProcessingDirty = function () {
                    materialsMarkedDirty++;
                    markDirty.call(this);
                };
                const effects = new Set<unknown>();
                const effectFactory = engine as unknown as { createEffect: (...args: unknown[]) => unknown };
                const createEffect = effectFactory.createEffect;
                effectFactory.createEffect = function (...args: unknown[]) {
                    const effect = createEffect.apply(this, args);
                    effects.add(effect);
                    return effect;
                };

                // (setting disableImageProcessing marks the materials as dirty: counted from its first render)
                const target = new B.RenderTargetTexture("withoutImageProcessing", 64, scene);
                target.renderList = [box];
                target.disableImageProcessing = true;
                target.useCameraPostProcesses = scenario === "drawnThroughPrePass";
                notifications = 0;
                materialsMarkedDirty = 0;
                scene.customRenderTargets.push(target);

                // Its first render compiles the effect of its pass.
                const counts = { notifications: [] as number[], materialsMarkedDirty: [] as number[], effectsCreated: [] as number[] };
                let sceneCenterAfter = await renderAsync();
                for (let i = 0; i < 100 && !target.isReadyForRendering(); i++) {
                    sceneCenterAfter = await renderAsync();
                }
                sceneCenterAfter = await renderAsync();
                counts.notifications.push(notifications);
                counts.materialsMarkedDirty.push(materialsMarkedDirty);
                counts.effectsCreated.push(effects.size);

                notifications = 0;
                materialsMarkedDirty = 0;
                effects.clear();
                for (let i = 0; i < steadyFrames; i++) {
                    sceneCenterAfter = await renderAsync();
                }
                counts.notifications.push(notifications);
                counts.materialsMarkedDirty.push(materialsMarkedDirty);
                counts.effectsCreated.push(effects.size);
                materialPrototype._markAllSubMeshesAsImageProcessingDirty = markDirty;
                effectFactory.createEffect = createEffect;

                const readTargetAsync = async (x: number, y: number) => {
                    const data = await target.readPixels(0, 0, null, true, false, x, y, 1, 1);
                    if (!data) {
                        throw new Error("The render target could not be read");
                    }
                    return Array.from(new Uint8Array(data.buffer, data.byteOffset, 4));
                };

                return {
                    prePassEnabled: !!scene.prePassRenderer?.enabled,
                    targetPrePassEnabled: !!target._prePassRenderTarget?.enabled,
                    ...counts,
                    sceneCenterBefore,
                    sceneCenterAfter,
                    targetCenter: await readTargetAsync(32, 32),
                    targetCorner: await readTargetAsync(0, 0),
                };
            } finally {
                scene.dispose();
            }
        },
        { scenario, steadyFrames: SteadyFrames }
    );
};

/**
 * Registers the scenarios for one engine.
 * @param engineName the engine of the Playwright project running the scenarios
 */
export const evaluatePrePassImageProcessingTests = (engineName: EngineName) => {
    test.beforeEach(async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForFunction(() => window.BABYLON?.SSAO2RenderingPipeline);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        if (engineName === "webgpu") {
            const supported = await page.evaluate(() => window.BABYLON.WebGPUEngine.IsSupportedAsync);
            test.skip(!supported, "WebGPU is not available");
        }
        await page.evaluate(evaluateInitEngine, { engineName });
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    const expectLinearTarget = (result: ScenarioResult) => {
        // linear grey 0.5^2.2 (a target applying the image processing of the scene gets about 128), on the blue background
        expect(result.targetCenter[0]).toBeGreaterThanOrEqual(45);
        expect(result.targetCenter[0]).toBeLessThanOrEqual(65);
        expect(result.targetCenter[1]).toBe(result.targetCenter[0]);
        expect(result.targetCorner).toEqual([0, 0, 255, 255]);
    };

    test(`A render target drawn without image processing, created while SSAO2 renders, is linear and leaves the materials and the scene image unchanged on ${engineName}`, async ({
        page,
    }) => {
        const result = await runScenarioAsync(page, "createdOnceSSAO2Renders");

        expect(result.prePassEnabled).toBe(true);
        expectLinearTarget(result);
        // the gamma space grey of the scene, unchanged
        expect(result.sceneCenterBefore[0]).toBeGreaterThan(100);
        expect(result.sceneCenterAfter).toEqual(result.sceneCenterBefore);
        // Creating the prepass target of the render target during its first render notifies no observer and marks no material as dirty.
        expect(result.notifications).toEqual([0, 0]);
        expect(result.materialsMarkedDirty).toEqual([0, 0]);
        expect(result.effectsCreated[1]).toBe(0);
    });

    test(`A render target drawing SSAO2 through its prepass without image processing marks no material as dirty in each frame on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "drawnThroughPrePass");

        expect(result.prePassEnabled).toBe(true);
        expect(result.targetPrePassEnabled).toBe(true);
        expectLinearTarget(result);
        expect(result.sceneCenterBefore[0]).toBeGreaterThan(100);
        expect(result.sceneCenterAfter).toEqual(result.sceneCenterBefore);
        // once its pass is ready, the frames create no effect and notify nothing
        expect(result.notifications[1]).toBe(0);
        expect(result.materialsMarkedDirty[1]).toBe(0);
        expect(result.effectsCreated[1]).toBe(0);
    });
};
