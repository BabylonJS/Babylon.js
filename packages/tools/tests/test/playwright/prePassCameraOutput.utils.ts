import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Shared scenarios for the scene prepass when the rendering camera changes, run once per engine from the thin
 * prePassCameraOutput.webgl2.test.ts / prePassCameraOutput.webgpu.test.ts entry points.
 *
 * Every scenario renders an emissive red box on a blue background with cameras at the same place: "viewport", which
 * the render loop uses, "capture", which takes screenshots or alternates with the viewport, and "target", the camera of
 * a custom render target that has one.
 */

type EngineName = "webgl2" | "webgpu";

type Scenario =
    | "screenshot"
    | "screenshotTimeout"
    | "alternatingCameras"
    | "alternatingCamerasImageProcessing"
    | "alternatingCamerasCustomRegistration"
    | "activeCamerasTargets"
    | "inheritingRenderTarget"
    | "inheritingAfterCameraTarget"
    | "inheritingCameraSwitch"
    | "sharedRenderTarget"
    | "cameraSharedTarget"
    | "cameraSharedTargetSecondSSAO"
    | "cameraSharedTargetSharedPostProcess"
    | "outputAfterDetach"
    | "updateDuringTarget"
    | "firstCameraReplaced"
    | "firstCameraReplacedWithoutPrePass"
    | "activeCameraRestored"
    | "imageProcessingSwitch"
    | "imageProcessingSwitchLimit";

type PrePassState = { enabled: boolean; sceneTarget: boolean; ssao: boolean };

type RenderTargetState = { name: string; camera: string; prePass: boolean };

type SharedTargetDraw = { camera: string; prePass: boolean; ssaoAttachments: boolean; sameTextures: boolean };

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
    targetsDuringFrames?: RenderTargetState[];
    targetsDuringCapture?: RenderTargetState[];
    sharedTargetDraws?: SharedTargetDraw[];
    sharedTargetAttachmentsWritten?: { depth: boolean; normal: boolean };
    outputFrame?: { boundToOutput: boolean; prePass: boolean };
    replacedOutputCorner?: number[];
    prePassAtViewportDraw?: PrePassState;
    prePassAtTargetCameraDraw?: PrePassState;
    attachmentsAtViewportDraw?: { depth: boolean; normal: boolean };
    draws?: { camera: string; prePass: PrePassState; depth: boolean; normal: boolean }[];
    activeCameraAfterSwitch?: string;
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

            const targetCamera = new B.FreeCamera("target", viewport.position.clone(), scene);
            targetCamera.setTarget(B.Vector3.Zero());
            const firstCameraReplaced = scenario === "firstCameraReplaced" || scenario === "firstCameraReplacedWithoutPrePass";
            const cameraShared = scenario === "cameraSharedTarget" || scenario === "cameraSharedTargetSecondSSAO" || scenario === "cameraSharedTargetSharedPostProcess";

            const alternating = scenario === "alternatingCameras" || scenario === "alternatingCamerasImageProcessing" || scenario === "alternatingCamerasCustomRegistration";
            if (scenario === "alternatingCamerasImageProcessing") {
                // Image processing runs before SSAO2 on the viewport.
                new B.ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
            }
            let ssaoCameras = [viewport];
            if (alternating) {
                ssaoCameras = [viewport, capture];
            } else if (scenario === "inheritingRenderTarget" || scenario === "inheritingCameraSwitch" || scenario === "sharedRenderTarget") {
                ssaoCameras = [capture];
            } else if (scenario === "inheritingAfterCameraTarget") {
                ssaoCameras = [viewport, targetCamera];
            } else if (scenario === "firstCameraReplaced") {
                ssaoCameras = [targetCamera];
            } else if (scenario === "cameraSharedTargetSecondSSAO") {
                ssaoCameras = [capture];
            }
            const prePassRenderer = scene.enablePrePassRenderer()!;
            // With several custom render targets, SSAO2 is added after they rendered (below), so that they have prepass targets before the prepass is enabled.
            const delaySSAO = scenario === "inheritingAfterCameraTarget" || scenario === "activeCamerasTargets" || cameraShared;
            const createSSAO = () => new B.SSAO2RenderingPipeline("ssao", scene, 0.5, ssaoCameras);
            if (!delaySSAO) {
                createSSAO();
            }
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
            const readPrePassState = (): PrePassState => ({
                enabled: prePassRenderer.enabled,
                sceneTarget: prePassRenderer.defaultRT.enabled,
                ssao: prePassRenderer.getEffectConfiguration("ssao2")?.enabled ?? false,
            });

            // Custom render targets using camera post-processes: "explicit" with SSAO2 on its own camera, "inheriting" without a camera, and
            // "viewportOwned" / "captureOwned" without a camera in the custom render targets of a camera.
            const createTarget = (name: string, camera: typeof targetCamera | null, targets = scene.customRenderTargets) => {
                const target = new B.RenderTargetTexture(name, 64, scene);
                target.renderList = [box];
                target.useCameraPostProcesses = true;
                target.activeCamera = camera;
                targets.push(target);
                return target;
            };
            const customTargets: RenderTargetTexture[] = [];
            if (scenario === "inheritingAfterCameraTarget") {
                customTargets.push(createTarget("explicit", targetCamera));
            }
            if (scenario === "updateDuringTarget") {
                // A render target with its own camera, without post-processes.
                createTarget("explicit", targetCamera);
            }
            let viewportOutput: RenderTargetTexture | null = null;
            let targetOutput: RenderTargetTexture | null = null;
            if (firstCameraReplaced) {
                // The viewport renders first, to its output render target, and a scene render target without post-processes renders before it. The
                // viewport has SSAO2 when the target camera replacing it has none, and none when the target camera has SSAO2.
                viewportOutput = new B.RenderTargetTexture("viewportOutput", 64, scene);
                viewport.outputRenderTarget = viewportOutput;
                // The target camera draws to an output render target of its own, cleared to yellow.
                targetOutput = new B.RenderTargetTexture("targetOutput", 64, scene);
                targetOutput.clearColor = new B.Color4(1, 1, 0, 1);
                targetCamera.outputRenderTarget = targetOutput;
                createTarget("replacing", null).useCameraPostProcesses = false;
                // Without the prepass, the target camera draws first in the first frames, so its output render target was cleared in an earlier frame.
                scene.activeCameras = scenario === "firstCameraReplaced" ? [viewport, capture] : [targetCamera, capture];
            }
            if (
                scenario === "inheritingRenderTarget" ||
                scenario === "inheritingAfterCameraTarget" ||
                scenario === "inheritingCameraSwitch" ||
                scenario === "activeCamerasTargets"
            ) {
                customTargets.push(createTarget("inheriting", null));
            }
            if (scenario === "activeCamerasTargets") {
                // The viewport, with SSAO2, determines the scene prepass and the capture camera renders after it.
                customTargets.push(createTarget("viewportOwned", null, viewport.customRenderTargets), createTarget("captureOwned", null, capture.customRenderTargets));
                scene.activeCameras = [viewport, capture];
            }
            if (scenario === "sharedRenderTarget") {
                // A target without a camera listed by the scene and by the viewport, the only active camera: the screenshot draws it with the capture camera.
                const shared = createTarget("shared", null);
                viewport.customRenderTargets.push(shared);
                customTargets.push(shared);
                scene.activeCameras = [viewport];
            }
            let cameraSharedTarget: RenderTargetTexture | null = null;
            if (cameraShared) {
                // A target without a camera in the render targets of both active cameras, so each of them draws it in every frame, with its own
                // post-processes. Only the viewport, which renders first, has SSAO2, or only the capture camera. Each draw clears the target to a
                // color of its own, which shows which draw the target holds.
                const target = (cameraSharedTarget = createTarget("shared", null, viewport.customRenderTargets));
                capture.customRenderTargets.push(target);
                scene.activeCameras = [viewport, capture];
                target.onBeforeRenderObservable.add(() => {
                    target.clearColor = scene.activeCamera === viewport ? new B.Color4(1, 1, 0, 1) : new B.Color4(1, 0, 1, 1);
                });
                if (scenario === "cameraSharedTargetSharedPostProcess") {
                    // Both cameras start with the same post-process, which only the viewport follows with SSAO2 (created below, after it).
                    const sharedPass = new B.PassPostProcess("sharedPass", 1, viewport);
                    capture.attachPostProcess(sharedPass);
                }
            }
            if (scenario === "outputAfterDetach") {
                // The viewport, with SSAO2, renders first to its output render target, and a scene render target without post-processes renders before it.
                viewportOutput = new B.RenderTargetTexture("viewportOutput", 64, scene);
                viewport.outputRenderTarget = viewportOutput;
                createTarget("detaching", null).useCameraPostProcesses = false;
                scene.activeCameras = [viewport, capture];
            }
            if (scenario === "imageProcessingSwitch") {
                // The capture camera, with image processing and no prepass effect, renders first, and a scene render target without post-processes
                // renders before it.
                new B.ImageProcessingPostProcess("captureImageProcessing", 1, capture);
                createTarget("refreshing", null).useCameraPostProcesses = false;
                scene.activeCamera = capture;
            }
            if (scenario === "imageProcessingSwitchLimit") {
                // The viewport, with SSAO2 and image processing, renders first, and the capture camera has image processing only, which needs no
                // prepass. A scene render target without post-processes renders before them.
                new B.ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
                new B.ImageProcessingPostProcess("captureImageProcessing", 1, capture);
                createTarget("refreshing", null).useCameraPostProcesses = false;
            }
            if (scenario === "activeCameraRestored") {
                // The viewport, with SSAO2, renders first to its output render target, and the capture camera, without post-processes, after it.
                viewportOutput = new B.RenderTargetTexture("viewportOutput", 64, scene);
                viewport.outputRenderTarget = viewportOutput;
                scene.activeCameras = [viewport, capture];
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
            if (delaySSAO) {
                createSSAO();
                await waitForFrames(3);
            }

            if (scenario === "activeCamerasTargets") {
                // Each render target must have the prepass state that the camera drawing it needs, frame after frame.
                let recording = true;
                result.targetsDuringFrames = [];
                for (const target of customTargets) {
                    target.onAfterRenderObservable.add(() => {
                        if (recording) {
                            result.targetsDuringFrames!.push({ name: target.name, camera: scene.activeCamera!.name, prePass: !!target._prePassRenderTarget?.enabled });
                        }
                    });
                }
                await waitForFrames(2);
                recording = false;
                return result;
            }

            if (cameraSharedTarget) {
                // Each draw of the target must have the prepass state of the camera drawing it, with the SSAO2 attachments for the camera with
                // SSAO2, without replacing the textures of its prepass from draw to draw.
                const target = cameraSharedTarget;
                const prePassTarget = target._prePassRenderTarget;
                if (!prePassTarget) {
                    throw new Error("The shared render target has no prepass target");
                }
                const firstTextures = prePassTarget.textures.map((texture) => texture.getInternalTexture());
                const draws: SharedTargetDraw[] = [];
                target.onAfterRenderObservable.add(() => {
                    const textures = prePassTarget.textures.map((texture) => texture.getInternalTexture());
                    draws.push({
                        camera: scene.activeCamera!.name,
                        prePass: prePassTarget.enabled,
                        ssaoAttachments:
                            prePassTarget.enabled &&
                            prePassRenderer.getIndex(B.Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1 &&
                            prePassRenderer.getIndex(B.Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                        sameTextures: textures.length === firstTextures.length && textures.every((texture, index) => texture === firstTextures[index]),
                    });
                });
                // Two frames, rendered here so that their errors fail the test. The target is then read as the capture camera, which draws it
                // last, left it, before another frame can render it.
                engine.stopRenderLoop();
                let rendered = 0;
                await new Promise<void>((resolve, reject) =>
                    engine.runRenderLoop(() => {
                        try {
                            scene.render();
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error instanceof Error ? error : new Error(String(error)));
                            return;
                        }
                        if (++rendered === 2) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    })
                );
                result.sharedTargetDraws = draws;
                const size = target.getSize();
                const rgba = (await target.readPixels()) as Uint8Array;
                const center = (Math.floor(size.height / 2) * size.width + Math.floor(size.width / 2)) * 4;
                result.center = Array.from(rgba.slice(center, center + 4));
                result.corner = Array.from(rgba.slice(0, 4));
                // An attachment written by the draw with SSAO2 has the box at the center, and its clear value of 0 in the corner. Only the color
                // channels are compared, as a single channel texture can be read with an alpha of 1.
                const isWritten = async (type: number) => {
                    const index = prePassRenderer.getIndex(type);
                    const texture = index === -1 ? undefined : prePassTarget.textures[index];
                    if (!texture) {
                        return false;
                    }
                    const textureSize = texture.getSize();
                    // The attachments have float or half float values, or bytes.
                    const data = (await texture.readPixels()) as Float32Array | Uint16Array | Uint8Array | null;
                    if (!data) {
                        throw new Error("The attachment could not be read");
                    }
                    const channels = data.length / (textureSize.width * textureSize.height);
                    const centerTexel = (Math.floor(textureSize.height / 2) * textureSize.width + Math.floor(textureSize.width / 2)) * channels;
                    let centerSet = false;
                    let cornerCleared = true;
                    for (let i = 0; i < Math.min(channels, 3); i++) {
                        centerSet ||= data[centerTexel + i] !== 0;
                        cornerCleared &&= data[i] === 0;
                    }
                    return centerSet && cornerCleared;
                };
                result.sharedTargetAttachmentsWritten = {
                    depth: await isWritten(B.Constants.PREPASS_DEPTH_TEXTURE_TYPE),
                    normal: await isWritten(B.Constants.PREPASS_NORMAL_TEXTURE_TYPE),
                };
                return result;
            }

            if (scenario === "updateDuringTarget") {
                // The prepass is updated while the render target draws, with its camera active, so the viewport needs it checked again in that frame.
                let dirtied = false;
                scene.customRenderTargets[0].onBeforeRenderObservable.addOnce(() => {
                    prePassRenderer.markAsDirty();
                    dirtied = true;
                });
                await new Promise<void>((resolve) =>
                    scene.onBeforeDrawPhaseObservable.add(() => {
                        if (dirtied && scene.activeCamera === viewport && !result.prePassAtViewportDraw) {
                            result.prePassAtViewportDraw = readPrePassState();
                            resolve();
                        }
                    })
                );
                return result;
            }

            if (firstCameraReplaced) {
                // The scene render target makes the target camera the first camera, so it must draw with its own prepass state, to its own output
                // render target, in that frame.
                const output = targetOutput!;
                if (scene.activeCameras![0] === targetCamera) {
                    // A frame drawn by the viewport, which leaves the target camera's output render target as cleared in an earlier frame.
                    scene.activeCameras![0] = viewport;
                    await waitForFrames(1);
                }
                let replaced = false;
                scene.customRenderTargets[0].onAfterRenderObservable.addOnce(() => {
                    scene.activeCameras![0] = targetCamera;
                    // New clear colors show whether the output render targets are cleared in that frame: the target camera's must be, the viewport's not.
                    output.clearColor = new B.Color4(1, 0, 1, 1);
                    viewportOutput!.clearColor = new B.Color4(0, 1, 0, 1);
                    replaced = true;
                });
                scene.onBeforeDrawPhaseObservable.add(() => {
                    if (replaced && scene.activeCamera === targetCamera && !result.outputFrame) {
                        result.prePassAtTargetCameraDraw = readPrePassState();
                        result.outputFrame = { boundToOutput: engine._currentRenderTarget === output.renderTarget, prePass: scene.prePass };
                    }
                });
                // Reads the output render targets as left by that frame, before another frame can render them.
                await new Promise<void>((resolve) =>
                    scene.onAfterRenderObservable.add(() => {
                        if (replaced) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    })
                );
                const size = output.getSize();
                const rgba = (await output.readPixels()) as Uint8Array;
                const center = (Math.floor(size.height / 2) * size.width + Math.floor(size.width / 2)) * 4;
                result.center = Array.from(rgba.slice(center, center + 4));
                result.corner = Array.from(rgba.slice(0, 4));
                result.replacedOutputCorner = Array.from(((await viewportOutput!.readPixels()) as Uint8Array).slice(0, 4));
                return result;
            }

            if (scenario === "activeCameraRestored") {
                // The scene makes the viewport, the first of the active cameras, active again after the previous frame left the capture camera
                // active. An observer of that change makes the capture camera active instead, without changing the active cameras, so the viewport
                // still draws first and must have its prepass and output render target in that frame.
                const output = viewportOutput!;
                let restored = false;
                scene.onActiveCameraChanged.add(() => {
                    if (scene.activeCamera === viewport) {
                        // A new clear color shows whether the viewport cleared its output render target in that frame.
                        output.clearColor = new B.Color4(1, 0, 1, 1);
                        restored = true;
                        scene.activeCamera = capture;
                    }
                });
                scene.onBeforeDrawPhaseObservable.add(() => {
                    if (restored && scene.activeCamera === viewport && !result.prePassAtViewportDraw) {
                        result.prePassAtViewportDraw = readPrePassState();
                    }
                });
                // Reads the output render target as left by that frame, before another frame can render it.
                await new Promise<void>((resolve) =>
                    scene.onAfterRenderObservable.add(() => {
                        if (restored) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    })
                );
                const size = output.getSize();
                const rgba = (await output.readPixels()) as Uint8Array;
                const center = (Math.floor(size.height / 2) * size.width + Math.floor(size.width / 2)) * 4;
                result.center = Array.from(rgba.slice(center, center + 4));
                result.corner = Array.from(rgba.slice(0, 4));
                return result;
            }

            if (scenario === "imageProcessingSwitch") {
                // The scene render target makes the prepass check after the render targets update the prepass for the capture camera. That
                // update sets whether image processing is applied by a post-process, and an observer of the image processing configuration
                // makes the viewport, with SSAO2, active then: the viewport must draw in that frame with the SSAO2 depth and normal attachments.
                if (prePassRenderer.enabled) {
                    throw new Error("The capture camera has no prepass effect, but the prepass is enabled");
                }
                // The frames are rendered here from now on, so that the frame of the switch must render completely and its errors fail the test.
                engine.stopRenderLoop();
                let switching = false;
                let switched = false;
                scene.customRenderTargets[0].onAfterRenderObservable.addOnce(() => {
                    prePassRenderer.markAsDirty();
                    switching = true;
                });
                scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                    if (switching) {
                        switching = false;
                        switched = true;
                        scene.activeCamera = viewport;
                    }
                });
                scene.onBeforeDrawPhaseObservable.add(() => {
                    if (switched && scene.activeCamera === viewport && !result.prePassAtViewportDraw) {
                        result.prePassAtViewportDraw = readPrePassState();
                        result.attachmentsAtViewportDraw = {
                            depth: prePassRenderer.getIndex(B.Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
                            normal: prePassRenderer.getIndex(B.Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                        };
                    }
                });
                // Resolves once the scene render of the switch returns, after its SSAO2 post-processes ran.
                await new Promise<void>((resolve, reject) =>
                    engine.runRenderLoop(() => {
                        try {
                            scene.render();
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error instanceof Error ? error : new Error(String(error)));
                            return;
                        }
                        if (switched) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    })
                );
                return result;
            }

            if (scenario === "imageProcessingSwitchLimit") {
                // The scene render target makes the prepass check after the render targets update the prepass for the viewport. Each update applies
                // image processing by post-process again, and an observer of the image processing configuration switches between the two cameras
                // then, until the render targets end: the checks stop after the fourth, which prepares the capture camera, and the observer selects
                // the viewport again, once. The capture camera must draw in that frame with its prepass, and the viewport, which becomes active at
                // the end of that frame without being selected again, with SSAO2 in the next frame.
                if (!prePassRenderer.enabled) {
                    throw new Error("The viewport has SSAO2, but the prepass is disabled");
                }
                // The frames are rendered here from now on, so that the frames of the switch must render completely and their errors fail the test.
                engine.stopRenderLoop();
                let switching = false;
                let switchFrame = false;
                scene.customRenderTargets[0].onAfterRenderObservable.addOnce(() => {
                    prePassRenderer.markAsDirty();
                    switching = true;
                    switchFrame = true;
                });
                scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                    if (switching && scene.imageProcessingConfiguration.applyByPostProcess) {
                        scene.activeCamera = scene.activeCamera === viewport ? capture : viewport;
                    }
                });
                scene.onAfterRenderTargetsRenderObservable.add(() => {
                    switching = false;
                });
                const draws: NonNullable<ScenarioResult["draws"]> = [];
                scene.onBeforeDrawPhaseObservable.add(() => {
                    if (switchFrame) {
                        draws.push({
                            camera: scene.activeCamera!.name,
                            prePass: readPrePassState(),
                            depth: prePassRenderer.getIndex(B.Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
                            normal: prePassRenderer.getIndex(B.Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                        });
                    }
                });
                // Resolves once the scene render of the frame after the switch returns, after its SSAO2 post-processes ran.
                await new Promise<void>((resolve, reject) =>
                    engine.runRenderLoop(() => {
                        try {
                            scene.render();
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error instanceof Error ? error : new Error(String(error)));
                            return;
                        }
                        if (switchFrame && result.activeCameraAfterSwitch === undefined) {
                            result.activeCameraAfterSwitch = scene.activeCamera?.name;
                        } else if (switchFrame) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    })
                );
                result.draws = draws;
                return result;
            }

            if (scenario === "outputAfterDetach") {
                // The scene render target detaches SSAO2 from the viewport after the prepass was updated for the frame, so the viewport no longer
                // needs the prepass and must draw to its output render target in that frame.
                const output = viewportOutput!;
                let detached = false;
                scene.customRenderTargets[0].onAfterRenderObservable.addOnce(() => {
                    scene.postProcessRenderPipelineManager.detachCamerasFromRenderPipeline("ssao", viewport);
                    // A new clear color shows whether the viewport cleared its output render target in that frame.
                    output.clearColor = new B.Color4(0, 1, 0, 1);
                    detached = true;
                });
                scene.onBeforeDrawPhaseObservable.add(() => {
                    if (detached && scene.activeCamera === viewport && !result.outputFrame) {
                        result.outputFrame = { boundToOutput: engine._currentRenderTarget === output.renderTarget, prePass: scene.prePass };
                    }
                });
                // Reads the output render target as left by that frame, before another frame can render it.
                await new Promise<void>((resolve) =>
                    scene.onAfterRenderObservable.add(() => {
                        if (detached) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    })
                );
                const size = output.getSize();
                const rgba = (await output.readPixels()) as Uint8Array;
                const center = (Math.floor(size.height / 2) * size.width + Math.floor(size.width / 2)) * 4;
                result.center = Array.from(rgba.slice(center, center + 4));
                result.corner = Array.from(rgba.slice(0, 4));
                return result;
            }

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

            if (customTargets.length) {
                // Records the camera and prepass state of each custom render target drawn in a scene render with the capture camera.
                let capturing = false;
                scene.onBeforeRenderObservable.add(() => {
                    capturing = scene.activeCamera === capture;
                });
                result.targetsDuringCapture = [];
                for (const target of customTargets) {
                    if (!target._prePassRenderTarget) {
                        throw new Error(`The ${target.name} render target was not rendered by the viewport`);
                    }
                    target.onAfterRenderObservable.add(() => {
                        if (capturing) {
                            result.targetsDuringCapture!.push({ name: target.name, camera: scene.activeCamera!.name, prePass: !!target._prePassRenderTarget?.enabled });
                        }
                    });
                }
            }

            if (scenario === "inheritingCameraSwitch") {
                // The render loop switches to the capture camera, which has SSAO2, without taking a screenshot.
                scene.activeCamera = capture;
                await waitForFrames(2);
                return result;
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
                // The viewport SSAO2 combine pass must render again after the screenshot, for the viewport itself rather than a render target.
                const combine = viewport._postProcesses.find((postProcess) => postProcess?.name === "ssaoCombine");
                result.viewportSSAORendered = await new Promise<boolean>((resolve) => {
                    const observer = combine?.onAfterRenderObservable.add(() => {
                        if (scene.activeCamera === viewport && !scene._intermediateRendering) {
                            observer?.remove();
                            resolve(true);
                        }
                    });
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

    test(`Render targets of a multi-camera scene use the prepass of the camera drawing them on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "activeCamerasTargets");

        // The scene's target is drawn with the camera left active by the previous frame, and the camera targets with their camera.
        const frame = [
            { name: "inheriting", camera: "capture", prePass: false },
            { name: "viewportOwned", camera: "viewport", prePass: true },
            { name: "captureOwned", camera: "capture", prePass: false },
        ];
        expect(result.targetsDuringFrames).toEqual([...frame, ...frame]);
    });

    // A render target without a camera or post-processes of its own in the render targets of two cameras is drawn by each of them, with the
    // post-processes of that camera: only the draw of the camera with SSAO2 uses the prepass, with the SSAO2 attachments, and the other one
    // draws into the target itself.
    const sharedTargetFrames = (ssaoCamera: "viewport" | "capture") => {
        const frame = ["viewport", "capture"].map((camera) => ({ camera, prePass: camera === ssaoCamera, ssaoAttachments: camera === ssaoCamera, sameTextures: true }));
        return [...frame, ...frame];
    };

    test(`A render target in the render targets of two cameras uses the prepass only for the camera with SSAO2 on ${engineName}`, async ({ page }) => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await runScenarioAsync(page, "cameraSharedTarget");

        expect(result.sharedTargetDraws).toEqual(sharedTargetFrames("viewport"));
        // The capture camera, without post-processes, draws last, into the target, cleared to magenta.
        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([255, 0, 255, 255]);
        // The draw of the viewport, with SSAO2, wrote the depth and the normals that SSAO2 reads.
        expect(result.sharedTargetAttachmentsWritten).toEqual({ depth: true, normal: true });
    });

    test(`A render target in the render targets of two cameras gets the SSAO2 attachments when the second camera draws it on ${engineName}`, async ({ page }) => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await runScenarioAsync(page, "cameraSharedTargetSecondSSAO");

        expect(result.sharedTargetDraws).toEqual(sharedTargetFrames("capture"));
        expect(result.sharedTargetAttachmentsWritten).toEqual({ depth: true, normal: true });
        // The capture camera draws last, cleared to magenta, through SSAO2 into the target.
        expect(result.corner).toEqual([255, 0, 255, 255]);
    });

    test(`A render target in the render targets of two cameras with the same first post-process is drawn by each of them on ${engineName}`, async ({ page }) => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await runScenarioAsync(page, "cameraSharedTargetSharedPostProcess");

        // Only the viewport, which has SSAO2 after the shared post-process, draws the target with the prepass. The capture camera's draw, cleared
        // to magenta, is the one the shared post-process reads into the target, not the prepass output of the viewport's draw.
        expect(result.sharedTargetDraws).toEqual(sharedTargetFrames("viewport"));
        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([255, 0, 255, 255]);
    });

    test(`A camera-inheriting render target uses the screenshot camera prepass on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "inheritingRenderTarget");

        expect(result.targetsDuringCapture).toEqual([{ name: "inheriting", camera: "capture", prePass: true }]);
        expect(result.activeCamera).toBe("viewport");
    });

    test(`A camera-inheriting render target uses the prepass of the camera the scene switched to on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "inheritingCameraSwitch");

        expect(result.targetsDuringCapture).toEqual([
            { name: "inheriting", camera: "capture", prePass: true },
            { name: "inheriting", camera: "capture", prePass: true },
        ]);
    });

    test(`A render target listed by the scene and by the viewport uses the screenshot camera prepass on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "sharedRenderTarget");

        // The screenshot draws the target once, from the scene's list, with the capture camera and its SSAO2.
        expect(result.targetsDuringCapture).toEqual([{ name: "shared", camera: "capture", prePass: true }]);
        expect(result.activeCamera).toBe("viewport");
    });

    test(`The first camera draws to its output render target when a render target removes its prepass effect on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "outputAfterDetach");

        expect(result.outputFrame).toEqual({ boundToOutput: true, prePass: false });
        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([0, 255, 0, 255]);
    });

    test(`The viewport keeps its prepass when it is updated while a render target with its own camera draws on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "updateDuringTarget");

        expect(result.prePassAtViewportDraw).toEqual(viewportPrePass);
    });

    test(`A first camera set by a render target draws with its prepass in the same frame on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "firstCameraReplaced");

        expect(result.prePassAtTargetCameraDraw).toEqual(viewportPrePass);
        // The target camera's output render target has the post-processed image, on its new clear color.
        // With the prepass sized to the 64x64 output (32x32 SSAO2), slight ambient occlusion darkening of the red box is expected.
        expect(result.center![0]).toBeGreaterThan(200);
        expect(result.center!.slice(1)).toEqual([0, 0, 255]);
        expect(result.corner).toEqual([255, 0, 255, 255]);
        expect(result.replacedOutputCorner).not.toEqual([0, 255, 0, 255]);
    });

    test(`A first camera without post-processes set by a render target draws to its output render target in the same frame on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "firstCameraReplacedWithoutPrePass");

        expect(result.outputFrame).toEqual({ boundToOutput: true, prePass: false });
        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([255, 0, 255, 255]);
        // The replaced viewport's output render target is not cleared in that frame.
        expect(result.replacedOutputCorner).not.toEqual([0, 255, 0, 255]);
    });

    test(`The first of the active cameras draws with its prepass when an observer makes another camera active on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "activeCameraRestored");

        expect(result.prePassAtViewportDraw).toEqual(viewportPrePass);
        // The viewport's output render target has the post-processed image, on its new clear color.
        // With the prepass sized to the 64x64 output (32x32 SSAO2), slight ambient occlusion darkening of the red box is expected.
        expect(result.center![0]).toBeGreaterThan(200);
        expect(result.center!.slice(1)).toEqual([0, 0, 255]);
        expect(result.corner).toEqual([255, 0, 255, 255]);
    });

    test(`A camera with SSAO2 made active by an image processing observer during the prepass check draws with its prepass on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "imageProcessingSwitch");

        expect(result.prePassAtViewportDraw).toEqual(viewportPrePass);
        expect(result.attachmentsAtViewportDraw).toEqual({ depth: true, normal: true });
    });

    test(`Observers switching cameras on every prepass check draw the camera checked last with its prepass, and their last camera in the next frame on ${engineName}`, async ({
        page,
    }) => {
        const result = await runScenarioAsync(page, "imageProcessingSwitchLimit");

        // The capture camera, prepared by the fourth check, draws in the frame of the switch, and the viewport, which the observer selected last,
        // becomes active at the end of that frame and draws in the next frame with SSAO2.
        expect(result.draws).toEqual([
            { camera: "capture", prePass: { enabled: false, sceneTarget: false, ssao: false }, depth: false, normal: false },
            { camera: "viewport", prePass: viewportPrePass, depth: true, normal: true },
        ]);
        expect(result.activeCameraAfterSwitch).toBe("viewport");
    });

    test(`A camera-inheriting render target after one with its own SSAO2 camera uses the screenshot camera on ${engineName}`, async ({ page }) => {
        const result = await runScenarioAsync(page, "inheritingAfterCameraTarget");

        expect(result.targetsDuringCapture).toEqual([
            { name: "explicit", camera: "target", prePass: true },
            { name: "inheriting", camera: "capture", prePass: false },
        ]);
        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([0, 0, 255, 255]);
        expect(result.captureHasPostProcesses).toBe(false);
        expect(result.activeCamera).toBe("viewport");
        expect(result.viewportSSAORendered).toBe(true);
    });
};
