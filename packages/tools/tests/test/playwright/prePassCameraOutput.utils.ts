import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";

/**
 * Shared scenarios for the scene prepass when the rendering camera changes, run once per engine from the thin
 * prePassCameraOutput.webgl2.test.ts / prePassCameraOutput.webgpu.test.ts entry points.
 *
 * Every scenario renders an emissive red box on a blue background with two cameras at the same place: "viewport", which
 * the render loop uses, and "capture", which takes screenshots.
 */

type EngineName = "webgl2" | "webgpu";

type Scenario = "screenshot" | "screenshotTimeout";

type PrePassState = { enabled: boolean; sceneTarget: boolean; ssao: boolean };

type ScenarioResult = {
    center?: number[];
    corner?: number[];
    activeCamera?: string;
    captureHasPostProcesses?: boolean;
    timedOut?: boolean;
    prePassAfterTimeout?: PrePassState;
    prePassBeforeNextRender?: PrePassState;
};

const runScenarioAsync = async (page: Page, scenario: Scenario): Promise<ScenarioResult> => {
    return await page.evaluate(async (scenario) => {
        const B = window.BABYLON;
        const engine = window.engine!;
        const scene = new B.Scene(engine);
        const result: ScenarioResult = {};
        try {
            scene.clearColor = new B.Color4(0, 0, 1, 1);
            const viewport = new B.FreeCamera("viewport", new B.Vector3(0, 0, -6), scene);
            viewport.setTarget(B.Vector3.Zero());
            const capture = new B.FreeCamera("capture", viewport.position.clone(), scene);
            capture.setTarget(B.Vector3.Zero());
            scene.activeCamera = viewport;

            const box = B.MeshBuilder.CreateBox("box", { size: 2 }, scene);
            const material = new B.StandardMaterial("red", scene);
            material.emissiveColor = new B.Color3(1, 0, 0);
            box.material = material;

            new B.SSAO2RenderingPipeline("ssao", scene, 0.5, [viewport]);
            const prePassRenderer = scene.prePassRenderer!;
            const readPrePassState = (): PrePassState => ({
                enabled: prePassRenderer.enabled,
                sceneTarget: prePassRenderer.defaultRT.enabled,
                ssao: prePassRenderer.getEffectConfiguration("ssao2")?.enabled ?? false,
            });

            // Records the prepass state at the start of the first scene render once armed, before the scene can refresh it.
            let armed = false;
            scene.onBeforeRenderObservable.add(() => {
                if (armed && scene.activeCamera === viewport && !result.prePassBeforeNextRender) {
                    result.prePassBeforeNextRender = readPrePassState();
                }
            });
            scene.onAfterRenderObservable.add(() => {
                if (scene.activeCamera === capture) {
                    armed = true;
                }
            });

            let frames = 0;
            let frameWaiters: { count: number; resolve: () => void }[] = [];
            const waitForFrames = (count: number) => new Promise<void>((resolve) => frameWaiters.push({ count: frames + count, resolve }));

            await scene.whenReadyAsync(true);
            engine.runRenderLoop(() => {
                scene.render();
                frames++;
                frameWaiters = frameWaiters.filter((waiter) => frames < waiter.count || (waiter.resolve(), false));
            });
            await waitForFrames(3);

            const size = 128;
            const timeout = scenario === "screenshotTimeout";
            await new Promise<void>((resolve, reject) =>
                B.CreateScreenshotUsingRenderTarget(
                    engine,
                    capture,
                    { width: size, height: size },
                    undefined,
                    "image/png",
                    1,
                    false,
                    undefined,
                    false,
                    true,
                    true,
                    undefined,
                    (texture) => {
                        if (timeout) {
                            // The screenshot never becomes ready, so it times out after preparing the capture camera.
                            texture.isReadyForRendering = () => false;
                        }
                    },
                    (width, height, data) => {
                        const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
                        const rgba = data as Uint8Array;
                        result.center = Array.from(rgba.slice(center, center + 4));
                        result.corner = Array.from(rgba.slice(0, 4));
                        resolve();
                    },
                    timeout ? 100 : 10000,
                    () => {
                        if (!timeout) {
                            reject(new Error("Screenshot did not become ready"));
                            return;
                        }
                        result.timedOut = true;
                        result.prePassAfterTimeout = readPrePassState();
                        armed = true;
                        resolve();
                    }
                )
            );

            await waitForFrames(2);
            result.activeCamera = scene.activeCamera?.name;
            result.captureHasPostProcesses = capture._postProcesses.some(Boolean);
            return result;
        } finally {
            engine.stopRenderLoop();
            scene.dispose();
        }
    }, scenario);
};

/**
 * Registers the prepass camera scenarios for one engine.
 * @param engineName the engine of the Playwright project running the scenarios
 */
export const evaluatePrePassCameraOutputTests = (engineName: EngineName) => {
    test.beforeEach(async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForFunction(() => window.BABYLON?.SSAO2RenderingPipeline);
        if (engineName === "webgpu") {
            const supported = await page.evaluate(() => window.BABYLON.WebGPUEngine.IsSupportedAsync);
            test.skip(!supported, "WebGPU is not available");
        }
        await page.evaluate(evaluateInitEngine, { engineName });
    });

    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    const viewportPrePass: PrePassState = { enabled: true, sceneTarget: true, ssao: true };

    test(`A screenshot camera renders when SSAO2 is attached to the viewport on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "screenshot");

        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([0, 0, 255, 255]);
        expect(result.captureHasPostProcesses).toBe(false);
        expect(result.activeCamera).toBe("viewport");
        expect(result.prePassBeforeNextRender).toEqual(viewportPrePass);
    });

    test(`A screenshot timeout restores the viewport prepass on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "screenshotTimeout");

        expect(result.timedOut).toBe(true);
        expect(result.prePassAfterTimeout).toEqual(viewportPrePass);
        expect(result.prePassBeforeNextRender).toEqual(viewportPrePass);
        expect(result.activeCamera).toBe("viewport");
    });
};
