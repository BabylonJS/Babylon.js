import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";

/**
 * Shared scenarios for the scene prepass when the rendering camera changes, run once per engine from the thin
 * prePassCameraOutput.webgl2.test.ts / prePassCameraOutput.webgpu.test.ts entry points.
 *
 * Every scenario renders an emissive red box on a blue background with two cameras at the same place: "viewport", which
 * the render loop uses, and "capture", which takes screenshots or alternates with the viewport.
 */

type EngineName = "webgl2" | "webgpu";

type Scenario = "screenshot" | "screenshotTimeout" | "alternatingCameras" | "alternatingCamerasImageProcessing" | "alternatingCamerasCustomRegistration" | "inheritingRenderTarget";

type PrePassState = { enabled: boolean; sceneTarget: boolean; ssao: boolean };

type ScenarioResult = {
    center?: number[];
    corner?: number[];
    activeCamera?: string;
    captureHasPostProcesses?: boolean;
    timedOut?: boolean;
    prePassAfterTimeout?: PrePassState;
    prePassBeforeNextRender?: PrePassState;
    viewportSSAORendered?: boolean;
    renderedFrames?: string[];
    sameAttachments?: boolean[];
    alternatingPrePass?: PrePassState[];
    alternatingPostProcesses?: string[][];
    alternatingVelocity?: boolean[];
    inheritedTargetEnabledDuringCapture?: boolean[];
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

            const alternating = scenario === "alternatingCameras" || scenario === "alternatingCamerasImageProcessing" || scenario === "alternatingCamerasCustomRegistration";
            if (scenario === "alternatingCamerasImageProcessing") {
                // Image processing runs before SSAO2 on the viewport.
                new B.ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
            }
            const ssaoCameras = alternating ? [viewport, capture] : scenario === "inheritingRenderTarget" ? [capture] : [viewport];
            new B.SSAO2RenderingPipeline("ssao", scene, 0.5, ssaoCameras);
            if (scenario === "alternatingCamerasCustomRegistration") {
                // Both cameras declare the same effect, but the registration hook of the capture camera's post-process also registers velocity.
                const declareEffect = (postProcess: InstanceType<typeof B.PostProcess>) => {
                    postProcess._prePassEffectConfiguration = { name: "customEffect", enabled: false, texturesRequired: [B.Constants.PREPASS_DEPTH_TEXTURE_TYPE] };
                };
                declareEffect(new B.PassPostProcess("viewportCustom", 1, viewport));
                const capturePostProcess = new B.PassPostProcess("captureCustom", 1, capture);
                declareEffect(capturePostProcess);
                capturePostProcess.setPrePassRenderer = function (prePassRenderer) {
                    prePassRenderer.addEffectConfiguration({ name: "customVelocity", enabled: false, texturesRequired: [B.Constants.PREPASS_VELOCITY_TEXTURE_TYPE] }).enabled =
                        true;
                    return B.PostProcess.prototype.setPrePassRenderer.call(this, prePassRenderer);
                };
            }
            if (scenario === "alternatingCamerasImageProcessing") {
                // Image processing runs after SSAO2 on the capture camera.
                new B.ImageProcessingPostProcess("captureImageProcessing", 1, capture);
            }
            const prePassRenderer = scene.prePassRenderer!;
            const readPrePassState = (): PrePassState => ({
                enabled: prePassRenderer.enabled,
                sceneTarget: prePassRenderer.defaultRT.enabled,
                ssao: prePassRenderer.getEffectConfiguration("ssao2")?.enabled ?? false,
            });

            // A camera-inheriting render target: no camera of its own, and the post-processes of the camera rendering it.
            let inheritingTarget: RenderTargetTexture | undefined;
            if (scenario === "inheritingRenderTarget") {
                inheritingTarget = new B.RenderTargetTexture("inheriting", 64, scene);
                inheritingTarget.renderList = [box];
                inheritingTarget.useCameraPostProcesses = true;
                scene.customRenderTargets.push(inheritingTarget);
            }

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

            const frames: { camera: string; attachments: unknown[]; prePass: PrePassState; velocity: boolean }[] = [];
            let frameWaiters: { count: number; resolve: () => void }[] = [];
            const waitForFrames = (count: number) => new Promise<void>((resolve) => frameWaiters.push({ count: frames.length + count, resolve }));

            await scene.whenReadyAsync(true);
            let alternate = false;
            engine.runRenderLoop(() => {
                if (alternate) {
                    scene.activeCamera = scene.activeCamera === viewport ? capture : viewport;
                }
                scene.render();
                frames.push({
                    camera: scene.activeCamera!.name,
                    attachments: (prePassRenderer.defaultRT.textures ?? []).map((texture) => texture.getInternalTexture()),
                    prePass: readPrePassState(),
                    velocity: prePassRenderer.getIndex(B.Constants.PREPASS_VELOCITY_TEXTURE_TYPE) !== -1,
                });
                frameWaiters = frameWaiters.filter((waiter) => frames.length < waiter.count || (waiter.resolve(), false));
            });
            await waitForFrames(3);

            if (alternating) {
                // Both cameras use the same SSAO2 pipeline, so switching between them must keep the prepass attachments.
                const first = frames[frames.length - 1].attachments;
                if (first.length < 3) {
                    throw new Error("The SSAO2 prepass attachments are missing");
                }
                const start = frames.length;
                alternate = true;
                await waitForFrames(6);
                const alternatingFrames = frames.slice(start, start + 6);
                result.renderedFrames = alternatingFrames.map((frame) => frame.camera);
                result.sameAttachments = alternatingFrames.map(
                    (frame) => frame.attachments.length === first.length && frame.attachments.every((texture, index) => texture === first[index])
                );
                result.alternatingPrePass = alternatingFrames.map((frame) => frame.prePass);
                result.alternatingVelocity = alternatingFrames.map((frame) => frame.velocity);
                result.alternatingPostProcesses = [viewport, capture].map((camera) => camera._postProcesses.map((postProcess) => postProcess?.getClassName() ?? ""));
                return result;
            }

            if (inheritingTarget) {
                if (!inheritingTarget._prePassRenderTarget) {
                    throw new Error("The inheriting render target was not rendered by the viewport");
                }
                result.inheritedTargetEnabledDuringCapture = [];
                inheritingTarget.onAfterRenderObservable.add(() => {
                    if (scene.activeCamera === capture) {
                        result.inheritedTargetEnabledDuringCapture!.push(!!inheritingTarget._prePassRenderTarget?.enabled);
                    }
                });
            }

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

            if (ssaoCameras.includes(viewport)) {
                // The viewport SSAO2 combine pass must render again after the screenshot.
                const combine = viewport._postProcesses.find((postProcess) => postProcess?.name === "ssaoCombine");
                result.viewportSSAORendered = await new Promise<boolean>((resolve) => {
                    combine?.onAfterRenderObservable.addOnce(() => resolve(true));
                    void waitForFrames(30).then(() => resolve(false));
                });
            }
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
        expect(result.viewportSSAORendered).toBe(true);
    });

    test(`A screenshot timeout restores the viewport prepass on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "screenshotTimeout");

        expect(result.timedOut).toBe(true);
        expect(result.prePassAfterTimeout).toEqual(viewportPrePass);
        expect(result.prePassBeforeNextRender).toEqual(viewportPrePass);
        expect(result.viewportSSAORendered).toBe(true);
        expect(result.activeCamera).toBe("viewport");
    });

    test(`Alternating cameras that share SSAO2 keep the prepass attachments on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "alternatingCameras");

        expect(result.renderedFrames).toEqual(["capture", "viewport", "capture", "viewport", "capture", "viewport"]);
        expect(result.sameAttachments).toEqual([true, true, true, true, true, true]);
        expect(result.alternatingPrePass).toEqual(Array(6).fill(viewportPrePass));
    });

    test(`Alternating cameras that share SSAO2 with image processing in a different order keep the prepass attachments on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "alternatingCamerasImageProcessing");

        // The cameras run image processing before and after SSAO2 respectively, in the order they were set up.
        const [viewportPostProcesses, capturePostProcesses] = result.alternatingPostProcesses!;
        expect(viewportPostProcesses[0]).toBe("ImageProcessingPostProcess");
        expect(capturePostProcesses[capturePostProcesses.length - 1]).toBe("ImageProcessingPostProcess");
        expect(result.renderedFrames).toEqual(["capture", "viewport", "capture", "viewport", "capture", "viewport"]);
        expect(result.sameAttachments).toEqual([true, true, true, true, true, true]);
        expect(result.alternatingPrePass).toEqual(Array(6).fill(viewportPrePass));
    });

    test(`A camera post-process with a custom registration hook gets its attachments when cameras alternate on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "alternatingCamerasCustomRegistration");

        // Only the capture camera registers velocity, so its frames have the velocity attachment and the viewport frames do not.
        expect(result.renderedFrames).toEqual(["capture", "viewport", "capture", "viewport", "capture", "viewport"]);
        expect(result.alternatingVelocity).toEqual([true, false, true, false, true, false]);
    });

    test(`A camera-inheriting render target uses the screenshot camera prepass on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "inheritingRenderTarget");

        expect(result.inheritedTargetEnabledDuringCapture).toEqual([true]);
        expect(result.activeCamera).toBe("viewport");
    });
};
