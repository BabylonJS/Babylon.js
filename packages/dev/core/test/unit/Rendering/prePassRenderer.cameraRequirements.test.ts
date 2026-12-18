import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { Constants } from "core/Engines/constants";
import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Color4 } from "core/Maths/math.color";
import { Vector3 } from "core/Maths/math.vector";
import { type Nullable } from "core/types";
import { ImageProcessingPostProcess } from "core/PostProcesses/imageProcessingPostProcess";
import { PostProcess } from "core/PostProcesses/postProcess";
import { type PrePassRenderer } from "core/Rendering/prePassRenderer";
import "core/Rendering/prePassRendererSceneComponent";
import { Scene } from "core/scene";
import "core/Shaders/pass.fragment";

describe("PrePassRenderer camera requirements", () => {
    let engine: NullEngine;
    let scene: Scene;
    let prePassRenderer: PrePassRenderer;

    beforeEach(() => {
        engine = new NullEngine();
        // The prepass renderer needs multiple draw buffers, which the null engine does not report.
        engine.getCaps().drawBuffersExtension = true;
        // The null engine cannot create the prepass textures and attachments, which follow the layout these tests check.
        vi.spyOn(PrePassRenderTarget.prototype, "updateCount").mockImplementation(() => {});
        vi.spyOn(engine, "buildTextureLayout").mockReturnValue([]);
        scene = new Scene(engine);
        scene.activeCamera = new FreeCamera("viewport", Vector3.Zero(), scene);
        prePassRenderer = scene.enablePrePassRenderer()!;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    const addEffect = (camera: Camera, name: string, texturesRequired: number[]) => {
        const postProcess = new PostProcess(name, "pass", null, null, 1, camera);
        postProcess._prePassEffectConfiguration = { name, enabled: false, texturesRequired };
        return postProcess;
    };

    it("allocates every texture of effects whose names contain the separators of other effects", () => {
        const depth = Constants.PREPASS_DEPTH_TEXTURE_TYPE;
        const velocity = Constants.PREPASS_VELOCITY_TEXTURE_TYPE;
        // A single effect requiring velocity, whose name reads like an effect requiring depth followed by another effect.
        const single = new FreeCamera("single", Vector3.Zero(), scene);
        addEffect(single, `a:${depth}|b`, [velocity]);
        // Two effects requiring depth and velocity respectively.
        const separate = new FreeCamera("separate", Vector3.Zero(), scene);
        addEffect(separate, "a", [depth]);
        addEffect(separate, "b", [velocity]);

        prePassRenderer._updateForCamera(single);
        expect(prePassRenderer.getIndex(depth)).toBe(-1);
        expect(prePassRenderer.getIndex(velocity)).not.toBe(-1);

        prePassRenderer._updateForCamera(separate);
        expect(prePassRenderer.getIndex(depth)).not.toBe(-1);
        expect(prePassRenderer.getIndex(velocity)).not.toBe(-1);
    });

    it("keeps the prepass when cameras whose post-processes need the same effects in another order alternate", () => {
        const depth = Constants.PREPASS_DEPTH_TEXTURE_TYPE;
        const velocity = Constants.PREPASS_VELOCITY_TEXTURE_TYPE;
        const material = new StandardMaterial("material", scene);
        const first = new FreeCamera("first", Vector3.Zero(), scene);
        addEffect(first, "a", [depth, velocity]);
        addEffect(first, "b", [velocity]);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        addEffect(second, "b", [velocity]);
        addEffect(second, "a", [depth, velocity]);
        addEffect(second, "b", [velocity]);

        prePassRenderer._updateForCamera(first);
        const markAsDirty = vi.spyOn(material, "markAsDirty");
        prePassRenderer._updateForCamera(second);
        prePassRenderer._updateForCamera(first);

        expect(markAsDirty).not.toHaveBeenCalled();
        expect(prePassRenderer.getIndex(depth)).not.toBe(-1);
        expect(prePassRenderer.getIndex(velocity)).not.toBe(-1);
    });

    it("keeps a clean disabled prepass when a new render target adds no requirement", () => {
        const material = new StandardMaterial("material", scene);
        prePassRenderer.update();
        expect(prePassRenderer.enabled).toBe(false);
        const markAsDirty = vi.spyOn(material, "markAsDirty");

        const target = new RenderTargetTexture("target", 16, scene);
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
        prePassRenderer.update();

        expect(markAsDirty).not.toHaveBeenCalled();
        expect(prePassRenderer.enabled).toBe(false);
        expect(target._prePassRenderTarget.enabled).toBe(false);
    });

    it("updates a clean disabled prepass for a material added since the last update when a new render target adds no requirement", () => {
        prePassRenderer.update();
        expect(prePassRenderer.enabled).toBe(false);
        // A material that needs the prepass, added without marking the prepass as dirty.
        const material = new StandardMaterial("material", scene);
        material.setPrePassRenderer = () => true;

        const target = new RenderTargetTexture("target", 16, scene);
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);

        expect(prePassRenderer.enabled).toBe(true);
        expect(prePassRenderer.defaultRT.enabled).toBe(true);
    });

    it("updates a clean disabled prepass for an existing render target whose camera changed when a new render target adds no requirement", () => {
        const effectCamera = new FreeCamera("effect", Vector3.Zero(), scene);
        addEffect(effectCamera, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const existing = new RenderTargetTexture("existing", 16, scene);
        existing.useCameraPostProcesses = true;
        existing._prePassRenderTarget = prePassRenderer._createRenderTarget("existing_prePassRTT", existing);
        prePassRenderer.update();
        expect(prePassRenderer.enabled).toBe(false);
        // Changing the camera of a render target does not mark the prepass as dirty.
        existing.activeCamera = effectCamera;

        const target = new RenderTargetTexture("target", 16, scene);
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);

        expect(prePassRenderer.enabled).toBe(true);
        expect(existing._prePassRenderTarget.enabled).toBe(true);
        expect(target._prePassRenderTarget.enabled).toBe(false);
    });

    it("keeps a clean disabled prepass and one requirement per render target when render targets are created and disposed", () => {
        const material = new StandardMaterial("material", scene);
        prePassRenderer.update();
        const markAsDirty = vi.spyOn(material, "markAsDirty");
        for (let i = 0; i < 3; i++) {
            const target = new RenderTargetTexture("target" + i, 16, scene);
            target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
            target.dispose();
        }
        const target = new RenderTargetTexture("target", 16, scene);
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);

        expect(markAsDirty).not.toHaveBeenCalled();
        expect(prePassRenderer.enabled).toBe(false);
        expect(prePassRenderer.renderTargets.length).toBe(2);
        expect(prePassRenderer["_cameraRequirements"].length).toBe(2);
    });

    it("updates the prepass at the next camera switch when a render target that needed an effect is disposed", () => {
        const effectCamera = new FreeCamera("effect", Vector3.Zero(), scene);
        addEffect(effectCamera, "effect", [Constants.PREPASS_VELOCITY_TEXTURE_TYPE]);
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target.activeCamera = effectCamera;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
        prePassRenderer.update();
        expect(prePassRenderer.enabled).toBe(true);

        target.dispose();
        prePassRenderer._updateForCamera(new FreeCamera("other", Vector3.Zero(), scene));

        expect(prePassRenderer.enabled).toBe(false);
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).toBe(-1);
    });

    it("updates the prepass for the same cameras when a render target that needed an effect is disposed", () => {
        const effectCamera = new FreeCamera("effect", Vector3.Zero(), scene);
        addEffect(effectCamera, "effect", [Constants.PREPASS_VELOCITY_TEXTURE_TYPE]);
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target.activeCamera = effectCamera;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
        prePassRenderer.update();
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).not.toBe(-1);

        target.dispose();
        prePassRenderer.update();

        expect(prePassRenderer.enabled).toBe(false);
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).toBe(-1);
    });

    it("keeps the attachments of a disposed render target that needed an effect until the next check before a clear", () => {
        const effectCamera = new FreeCamera("effect", Vector3.Zero(), scene);
        addEffect(effectCamera, "effect", [Constants.PREPASS_VELOCITY_TEXTURE_TYPE]);
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target.activeCamera = effectCamera;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
        prePassRenderer.update();

        // Disposed during a camera render, after the prepass was cleared: the draw that follows keeps the cleared attachments.
        target.dispose();
        prePassRenderer._beforeDraw();
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).not.toBe(-1);

        prePassRenderer.update();
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).toBe(-1);
    });

    it("updates the prepass for the same cameras when a render target whose post-process registers through a custom hook is disposed", () => {
        const hookCamera = new FreeCamera("hook", Vector3.Zero(), scene);
        // The hook enables velocity without an effect configuration on the post-process.
        const postProcess = new PostProcess("hook", "pass", null, null, 1, hookCamera);
        postProcess.setPrePassRenderer = (renderer) => {
            renderer.addEffectConfiguration({ name: "hookVelocity", enabled: false, texturesRequired: [Constants.PREPASS_VELOCITY_TEXTURE_TYPE] }).enabled = true;
            return true;
        };
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target.activeCamera = hookCamera;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
        prePassRenderer.update();
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).not.toBe(-1);

        target.dispose();
        prePassRenderer.update();

        expect(prePassRenderer.enabled).toBe(false);
        expect(prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE)).toBe(-1);
    });

    it("updates a clean disabled prepass when a new render target needs an effect", () => {
        const material = new StandardMaterial("material", scene);
        const targetCamera = new FreeCamera("target", Vector3.Zero(), scene);
        addEffect(targetCamera, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target.activeCamera = targetCamera;
        prePassRenderer.update();
        expect(prePassRenderer.enabled).toBe(false);
        const markAsDirty = vi.spyOn(material, "markAsDirty");

        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);

        expect(markAsDirty).toHaveBeenCalledWith(StandardMaterial.PrePassDirtyFlag);
        expect(prePassRenderer.enabled).toBe(true);
        expect(target._prePassRenderTarget.enabled).toBe(true);
        expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
    });

    it("keeps the prepass across frames of active cameras whose first camera is not the camera that a scene render target without a camera inherits", () => {
        const material = new StandardMaterial("material", scene);
        // The first camera's effect needs depth, and the second camera, active at the start of each frame after the first, has no effect.
        const first = new FreeCamera("first", Vector3.Zero(), scene);
        addEffect(first, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        scene.activeCameras = [first, second];
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        target.useCameraPostProcesses = true;
        scene.customRenderTargets.push(target);
        scene.render();
        scene.render();
        const markAsDirty = vi.spyOn(material, "markAsDirty");

        // The check after the render targets prepares the prepass for the camera the render target was drawn with, and the clear that follows
        // keeps it rather than checking the cameras again with the first camera.
        scene.render();
        scene.render();

        expect(markAsDirty).not.toHaveBeenCalled();
        expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
        expect(target._prePassRenderTarget?.enabled).toBe(false);
    });

    const recordFrameCameras = () => {
        const sceneInternals = scene as unknown as { _bindFrameBuffer: (camera: Nullable<Camera>) => void; _clearFrameBuffer: (camera: Nullable<Camera>) => void };
        const frame = { checked: [] as Nullable<Camera>[], bound: [] as Nullable<Camera>[], cleared: [] as Nullable<Camera>[], drawn: [] as Camera[] };
        vi.spyOn(sceneInternals, "_bindFrameBuffer").mockImplementation((camera) => {
            frame.bound.push(camera);
        });
        vi.spyOn(sceneInternals, "_clearFrameBuffer").mockImplementation((camera) => {
            frame.cleared.push(camera);
        });
        scene.onBeforeCameraRenderObservable.add((camera) => {
            frame.drawn.push(camera);
        });
        return frame;
    };

    const names = (cameras: Nullable<Camera>[]) => cameras.map((camera) => camera?.name);

    it("prepares, binds and clears the camera that an observer of the check after the render targets makes active, which then draws", () => {
        const viewport = scene.activeCamera!;
        viewport.outputRenderTarget = new RenderTargetTexture("viewportOutput", 16, scene);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const frame = recordFrameCameras();
        // Stands for an observer of a notification during the check, such as onUpdateParameters of the image processing configuration.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCamera = other;
        });

        scene.render();

        // The check runs again for the camera the observer made active, which then stays active.
        expect(names(frame.checked)).toEqual(["viewport", "other"]);
        expect(names(frame.drawn)).toEqual(["other"]);
        expect(names(frame.bound)).toEqual(["other"]);
        expect(names(frame.cleared)).toEqual(["other"]);
    });

    it.each([{ activeCameras: false }, { activeCameras: true }])(
        "binds and clears the output render target of a camera whose only prepass effect an image processing observer detaches during the check after the render targets (active cameras: $activeCameras)",
        ({ activeCameras }) => {
            // The viewport draws to an output render target, and has image processing and an effect that needs depth.
            const viewport = scene.activeCamera!;
            const output = new RenderTargetTexture("viewportOutput", 16, scene);
            output.clearColor = new Color4(1, 0, 0, 1);
            viewport.outputRenderTarget = output;
            new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
            const effect = addEffect(viewport, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
            if (activeCameras) {
                scene.activeCameras = [viewport];
            }
            // The null engine has no draw buffers to bind the prepass attachments to.
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            scene.render();
            expect(prePassRenderer.enabled).toBe(true);

            // A scene render target makes the check after the render targets update the prepass for the viewport. An observer of the notification
            // of that update detaches the effect, which the viewport alone needed, without switching cameras.
            const target = new RenderTargetTexture("target", 16, scene);
            target.renderList = [];
            scene.customRenderTargets.push(target);
            let detaching = false;
            target.onAfterRenderObservable.addOnce(() => {
                prePassRenderer.markAsDirty();
                detaching = true;
            });
            scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                if (detaching) {
                    detaching = false;
                    viewport.detachPostProcess(effect);
                }
            });
            // Whether the output render target is bound at each clear of it, and whether that clear includes the color.
            const clears: { bound: boolean; color: boolean }[] = [];
            const clear = engine.clear;
            vi.spyOn(engine, "clear").mockImplementation((color, backBuffer, depth, stencil) => {
                if (color === output.clearColor) {
                    clears.push({ bound: engine._currentRenderTarget === output.renderTarget, color: backBuffer });
                }
                clear.call(engine, color, backBuffer, depth, stencil);
            });
            const atDraw: boolean[] = [];
            scene.onBeforeCameraRenderObservable.add(() => {
                atDraw.push(prePassRenderer.enabled);
            });

            scene.render();

            // The check runs again for the viewport, whose prepass is disabled: its output render target is bound and its color cleared before it
            // draws.
            expect(viewport._postProcesses.indexOf(effect)).toBe(-1);
            expect(atDraw).toEqual([false]);
            expect(clears[0]).toEqual({ bound: true, color: true });
            expect(clears.every((entry) => entry.bound)).toBe(true);
        }
    );

    it("draws a camera that an image processing observer makes active during the check after the render targets with the prepass of its effect", () => {
        const viewport = scene.activeCamera!;
        // Image processing needs no prepass attachment, and the other camera's effect needs the normal and depth attachments, as SSAO2 does.
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        addEffect(other, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        scene.render();
        expect(prePassRenderer.enabled).toBe(false);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});

        // A scene render target makes the check after the render targets update the prepass for the viewport. That update sets whether image
        // processing is applied by a post-process, and an observer of the resulting notification makes the other camera active.
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        scene.customRenderTargets.push(target);
        let switching = false;
        target.onAfterRenderObservable.addOnce(() => {
            prePassRenderer.markAsDirty();
            switching = true;
        });
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (switching) {
                switching = false;
                scene.activeCamera = other;
            }
        });
        const atDraw: { camera: string; enabled: boolean; normal: boolean; depth: boolean }[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            atDraw.push({
                camera: camera.name,
                enabled: prePassRenderer.enabled,
                normal: prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                depth: prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
            });
        });

        scene.render();

        expect(atDraw).toEqual([{ camera: "other", enabled: true, normal: true, depth: true }]);
    });

    it("stops checking with a prepass renderer that an observer of the check after the render targets disables", () => {
        const viewport = scene.activeCamera!;
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        new ImageProcessingPostProcess("otherImageProcessing", 1, other);
        scene.render();

        // A scene render target makes the check after the render targets update the prepass for the viewport, which applies image processing by
        // post-process again. An observer of that change makes the other camera active and disables the prepass renderer.
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        scene.customRenderTargets.push(target);
        let switching = false;
        target.onAfterRenderObservable.addOnce(() => {
            prePassRenderer.markAsDirty();
            switching = true;
        });
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (switching && scene.imageProcessingConfiguration.applyByPostProcess) {
                switching = false;
                scene.activeCamera = other;
                scene.disablePrePassRenderer();
            }
        });
        const updateForFrame = vi.spyOn(prePassRenderer, "_updateForFrame");
        const frame = recordFrameCameras();

        scene.render();

        // The disposed renderer is not checked again for the other camera, which would reset the image processing it applies by post-process.
        expect(updateForFrame).toHaveBeenCalledTimes(1);
        expect(scene.prePassRenderer).toBeFalsy();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        expect(names(frame.drawn)).toEqual(["other"]);
        expect(names(frame.bound)).toEqual(["other"]);
        expect(names(frame.cleared)).toEqual(["other"]);
    });

    it("draws the camera when an image processing observer of the check after the render targets draws and disposes a helper that needs the camera's prepass effect and image processing", () => {
        // The viewport has image processing and an effect that needs depth.
        const viewport = scene.activeCamera!;
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        addEffect(viewport, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(prePassRenderer.enabled).toBe(true);

        // A scene render target makes the check after the render targets update the prepass for the viewport. From then on, an observer of each
        // update applying image processing by post-process draws and disposes a helper with the viewport's post-processes, which leaves the
        // prepass as the viewport needs it.
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        scene.customRenderTargets.push(target);
        let checking = false;
        target.onAfterRenderObservable.addOnce(() => {
            prePassRenderer.markAsDirty();
            checking = true;
        });
        let notifications = 0;
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (!checking || !scene.imageProcessingConfiguration.applyByPostProcess) {
                return;
            }
            notifications++;
            const helper = new RenderTargetTexture("helper", 16, scene);
            helper.renderList = [];
            helper.useCameraPostProcesses = true;
            helper.activeCamera = viewport;
            helper.render();
            helper.dispose();
        });
        const frame = recordFrameCameras();

        scene.render();

        // The helper's disposal does not make the scene check the viewport again, which would notify the observer again.
        expect(notifications).toBe(1);
        expect(names(frame.drawn)).toEqual(["viewport"]);
        expect(prePassRenderer.enabled).toBe(true);
        expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
    });

    it("prepares a render target for the camera it switched to before it draws when a render target that needed the effect of its former camera is disposed", () => {
        const depth = Constants.PREPASS_DEPTH_TEXTURE_TYPE;
        const normal = Constants.PREPASS_NORMAL_TEXTURE_TYPE;
        const depthCamera = new FreeCamera("depthCamera", Vector3.Zero(), scene);
        addEffect(depthCamera, "depthEffect", [depth]);
        const normalCamera = new FreeCamera("normalCamera", Vector3.Zero(), scene);
        addEffect(normalCamera, "normalEffect", [depth, normal]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        const createTarget = (name: string) => {
            const target = new RenderTargetTexture(name, 16, scene);
            target.renderList = [];
            target.useCameraPostProcesses = true;
            target.activeCamera = depthCamera;
            scene.customRenderTargets.push(target);
            return target;
        };
        const surviving = createTarget("surviving");
        const disposed = createTarget("disposed");
        scene.render();
        scene.render();
        expect(prePassRenderer.getIndex(depth)).not.toBe(-1);
        expect(prePassRenderer.getIndex(normal)).toBe(-1);

        // Changing the camera of a render target does not mark the prepass as dirty, and the requirement recorded for the other render target is
        // the one recorded for this one.
        surviving.activeCamera = normalCamera;
        disposed.dispose();
        let normalIndexAtDraw = -1;
        surviving.onBeforeRenderObservable.addOnce(() => {
            normalIndexAtDraw = prePassRenderer.getIndex(normal);
        });
        scene.render();

        expect(normalIndexAtDraw).not.toBe(-1);
        expect(surviving._prePassRenderTarget!.enabled).toBe(true);
    });

    it("applies image processing by post-process for the viewport at the next frame when a render target is disposed with its own image processing post-process", () => {
        // The viewport has image processing and no prepass effect, and applies the exposure only when image processing is applied by post-process.
        const viewport = scene.activeCamera!;
        const viewportImageProcessing = new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        scene.imageProcessingConfiguration.exposure = 2;
        // A render target with its own image processing post-process, which uses the scene's configuration too.
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        const targetImageProcessing = new ImageProcessingPostProcess("targetImageProcessing", 1, null, undefined, engine);
        target.addPostProcess(targetImageProcessing);
        scene.customRenderTargets.push(target);
        scene.render();
        scene.render();
        expect(targetImageProcessing.imageProcessingConfiguration).toBe(scene.imageProcessingConfiguration);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        expect(viewportImageProcessing.getEffect().defines).toContain("#define EXPOSURE");

        // Disposing its image processing post-process stops applying image processing by post-process.
        target.dispose();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        scene.render();

        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        expect(viewportImageProcessing.getEffect().defines).toContain("#define EXPOSURE");
    });

    it("draws the last camera checked after four camera switches by an observer of the check after the render targets, and selects the observer's camera after the frame", () => {
        const viewport = scene.activeCamera!;
        // The viewport draws to an output render target, whose render pass is the one its materials are read with.
        viewport.outputRenderTarget = new RenderTargetTexture("viewportOutput", 16, scene);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const frame = recordFrameCameras();
        // An observer that switches between the two cameras on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCamera = camera === viewport ? other : viewport;
        });
        const changes: (string | undefined)[] = [];
        let lastChange: { camera?: string; renderPassId: number } | undefined;
        scene.onActiveCameraChanged.add(() => {
            changes.push(scene.activeCamera?.name);
            lastChange = { camera: scene.activeCamera?.name, renderPassId: engine.currentRenderPassId };
        });
        const atTargetsEnd: { camera?: string; renderPassId: number }[] = [];
        // Its first notification is after the check, before the clear.
        scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
            atTargetsEnd.push({ camera: scene.activeCamera?.name, renderPassId: engine.currentRenderPassId });
        });

        expect(() => scene.render()).not.toThrow();

        // The camera the fourth check prepared is active for the frame, without a notification, and draws with the render pass it was bound
        // with. The viewport, which the observer selected last, becomes active at the end of the frame, with a notification and its render pass.
        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other"]);
        expect(atTargetsEnd).toEqual([{ camera: "other", renderPassId: other.renderPassId }]);
        expect(names(frame.drawn)).toEqual(["other"]);
        expect(names(frame.bound)).toEqual(["other"]);
        expect(names(frame.cleared)).toEqual(["other"]);
        expect(changes).toEqual(["other", "viewport", "other", "viewport", "viewport"]);
        expect(other.renderPassId).not.toBe(viewport.outputRenderTarget.renderPassId);
        expect(viewport.renderPassId).not.toBe(viewport.outputRenderTarget.renderPassId);
        expect(lastChange).toEqual({ camera: "viewport", renderPassId: viewport.outputRenderTarget.renderPassId });
        expect(scene.activeCamera).toBe(viewport);

        // The viewport's meshes draw in the next frame with the render pass its observers were notified with.
        vi.mocked(prePassRenderer._updateForFrame).mockRestore();
        const atDrawPhase: { camera?: string; renderPassId: number }[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => {
            atDrawPhase.push({ camera: scene.activeCamera?.name, renderPassId: engine.currentRenderPassId });
        });
        scene.render();
        expect(atDrawPhase).toEqual([lastChange]);
    });

    it("puts the last camera checked first in new active cameras for the frame when an observer of the check after the render targets keeps replacing the first one, and selects the observer's cameras after it", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        const withViewport = [viewport, second];
        const withOther = [other, second];
        scene.activeCameras = withViewport;
        const frame = recordFrameCameras();
        // An observer that switches the first active camera on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCameras = camera === viewport ? withOther : withViewport;
        });

        const drawnCameras: Nullable<Camera[]>[] = [];
        scene.onBeforeCameraRenderObservable.add(() => {
            drawnCameras.push(scene.activeCameras);
        });

        scene.render();

        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other"]);
        expect(names(frame.drawn)).toEqual(["other", "second"]);
        expect(names(frame.bound)).toEqual(["other", "second"]);
        expect(names(frame.cleared)).toEqual(["other"]);
        // The frame draws a new array, and the arrays the observer set are left as they were. The last one becomes active at the end of the frame.
        expect(drawnCameras[0]).not.toBe(withViewport);
        expect(drawnCameras[0]).not.toBe(withOther);
        expect(names(withViewport)).toEqual(["viewport", "second"]);
        expect(names(withOther)).toEqual(["other", "second"]);
        expect(scene.activeCameras).toBe(withViewport);

        // The next frame draws them, without the observer selecting them again.
        vi.mocked(prePassRenderer._updateForFrame).mockRestore();
        scene.render();
        expect(names(frame.drawn.slice(2))).toEqual(["viewport", "second"]);
    });

    it("moves the last camera checked to the front of the active cameras, which draw once each, when an observer of the check after the render targets keeps reordering them", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const viewportFirst = [viewport, other];
        const otherFirst = [other, viewport];
        scene.activeCameras = viewportFirst;
        const frame = recordFrameCameras();
        // An observer that swaps the two active cameras on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCameras = camera === viewport ? otherFirst : viewportFirst;
        });

        scene.render();

        // The fourth check prepares the other camera, which moves to the front for the frame: each camera draws once. The observer's last
        // order is active after the frame.
        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other"]);
        expect(names(frame.drawn)).toEqual(["other", "viewport"]);
        expect(names(frame.bound)).toEqual(["other", "viewport"]);
        expect(names(frame.cleared)).toEqual(["other"]);
        expect(scene.activeCameras).toBe(viewportFirst);
        expect(names(viewportFirst)).toEqual(["viewport", "other"]);
    });

    it("clears the output render target of a camera that follows the last camera checked in the active cameras without being active at the start of the frame", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const third = new FreeCamera("third", Vector3.Zero(), scene);
        const output = new RenderTargetTexture("thirdOutput", 16, scene);
        third.outputRenderTarget = output;
        // The third camera draws to its output render target in an earlier frame, which clears it.
        scene.activeCameras = [third];
        scene.render();
        expect(output._cleared).toBe(true);

        // The third camera is not active when the next frame starts.
        scene.activeCamera = viewport;
        scene.activeCameras = [viewport, other];
        // An observer that swaps the first two cameras on every check, and lists the third camera after the viewport on the fourth.
        const checked: Nullable<Camera>[] = [];
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCameras = camera === viewport ? [other, viewport] : checked.length === 4 ? [viewport, third] : [viewport, other];
        });
        const sceneInternals = scene as unknown as { _clearFrameBuffer: (camera: Nullable<Camera>) => void };
        const clearFrameBuffer = sceneInternals._clearFrameBuffer;
        const clears: { camera?: string; color: boolean }[] = [];
        vi.spyOn(sceneInternals, "_clearFrameBuffer").mockImplementation((camera) => {
            if (camera?.outputRenderTarget) {
                clears.push({ camera: camera.name, color: !camera.outputRenderTarget._cleared });
            }
            clearFrameBuffer.call(scene, camera);
        });
        const drawn: string[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            drawn.push(camera.name);
        });

        scene.render();

        // The other camera replaces the viewport at the front, and the third camera's output render target is cleared with its color.
        expect(names(checked)).toEqual(["viewport", "other", "viewport", "other"]);
        expect(drawn).toEqual(["other", "third"]);
        expect(clears).toEqual([{ camera: "third", color: true }]);
    });

    it("composes image processing for the last camera checked when it replaces the first of the active cameras", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        // The other camera's effect needs the prepass to compose image processing, as subsurface scattering does, and it has no image processing
        // post-process of its own.
        addEffect(other, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE])._prePassEffectConfiguration.needsImageProcessing = true;
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.activeCameras = [viewport, second];
        // An observer that switches the first active camera on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCameras = [camera === viewport ? other : viewport, second];
        });
        const atDraw: { camera: string; enabled: boolean; composed: boolean }[] = [];
        scene.onBeforeDrawPhaseObservable.add(() => {
            atDraw.push({ camera: scene.activeCamera!.name, enabled: prePassRenderer.enabled, composed: scene.imageProcessingConfiguration.applyByPostProcess });
        });

        scene.render();

        // The other camera draws first with its prepass, which composes image processing for it as for the first camera, and the second camera
        // still draws as a secondary camera.
        expect(atDraw).toEqual([
            { camera: "other", enabled: true, composed: true },
            { camera: "second", enabled: true, composed: false },
        ]);
    });

    it("keeps the last camera checked active when it throws as it draws after four camera switches by an observer of the check after the render targets", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        // An observer that switches between the two cameras on every check of the first frame, so that the check never settles.
        let switching = true;
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            if (switching) {
                scene.activeCamera = camera === viewport ? other : viewport;
            }
        });
        scene.onBeforeCameraRenderObservable.addOnce(() => {
            throw new Error("Camera observer error");
        });

        expect(() => scene.render()).toThrow("Camera observer error");

        // The frame does not reach its end, where the observer's last selection would become active: the camera that was drawing stays active,
        // and draws in the next frame.
        expect(scene.activeCamera).toBe(other);
        switching = false;
        const drawn: string[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            drawn.push(camera.name);
        });
        scene.render();
        expect(drawn).toEqual(["other"]);
    });

    it("checks and draws the camera selected when an observer disposes the last camera checked during the fourth check after the render targets", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const frame = recordFrameCameras();
        // An observer that switches between the two cameras on every check, and disposes the camera it replaces on the fourth.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCamera = camera === viewport ? other : viewport;
            if (frame.checked.length === 4) {
                camera!.dispose();
            }
        });

        scene.render();

        // The viewport is checked again before it draws, and the disposed camera that the observer selects then is not made active.
        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other", "viewport"]);
        expect(other.isDisposed()).toBe(true);
        expect(names(frame.drawn)).toEqual(["viewport"]);
        expect(names(frame.bound)).toEqual(["viewport"]);
        expect(names(frame.cleared)).toEqual(["viewport"]);
        expect(scene.activeCamera).toBe(viewport);
    });

    it("draws the last camera checked with its prepass when image processing observers keep switching cameras with different prepass requirements, and their last camera in the next frame", () => {
        const viewport = scene.activeCamera!;
        // The viewport has image processing and an effect that needs the normal and depth attachments, as SSAO2 does, and the other camera
        // has image processing only, which needs no prepass attachment.
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        addEffect(viewport, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        new ImageProcessingPostProcess("otherImageProcessing", 1, other);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).not.toBe(-1);

        // A scene render target makes the check after the render targets update the prepass for the viewport. Each update applies image
        // processing by post-process again, and an observer of that change switches to the other camera, until the render targets end.
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        scene.customRenderTargets.push(target);
        let switching = false;
        target.onAfterRenderObservable.addOnce(() => {
            prePassRenderer.markAsDirty();
            switching = true;
        });
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (switching && scene.imageProcessingConfiguration.applyByPostProcess) {
                scene.activeCamera = scene.activeCamera === viewport ? other : viewport;
            }
        });
        scene.onAfterRenderTargetsRenderObservable.add(() => {
            switching = false;
        });
        const updateForFrame = vi.spyOn(prePassRenderer, "_updateForFrame");
        const atDraw: { camera: string; enabled: boolean; normal: boolean; depth: boolean }[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            atDraw.push({
                camera: camera.name,
                enabled: prePassRenderer.enabled,
                normal: prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                depth: prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
            });
        });

        scene.render();

        // The fourth check prepares the other camera, which draws with its prepass. The observers selected the viewport last, which becomes
        // active at the end of the frame.
        expect(updateForFrame).toHaveBeenCalledTimes(4);
        expect(atDraw).toEqual([{ camera: "other", enabled: false, normal: false, depth: false }]);
        expect(scene.activeCamera).toBe(viewport);

        // The viewport draws in the next frame with its prepass, without being selected again.
        scene.render();

        expect(atDraw[1]).toEqual({ camera: "viewport", enabled: true, normal: true, depth: true });
    });

    const readPrePass = (camera: Camera) => ({
        camera: camera.name,
        enabled: prePassRenderer.enabled,
        normal: prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
        depth: prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
    });

    it.each([
        { label: "without late prepass invalidation", dirtyAfterRtt: false },
        { label: "when onAfterRenderTargetsRenderObservable marks the prepass dirty", dirtyAfterRtt: true },
    ])("draws in the next frame, with its prepass, a camera that an observer of the fourth check after the render targets selects once ($label)", ({ dirtyAfterRtt }) => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        // The requested camera's effect needs the normal and depth attachments, as SSAO2 does, and the other cameras need no prepass.
        const requested = new FreeCamera("requested", Vector3.Zero(), scene);
        addEffect(requested, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        // An observer that switches between the viewport and the other camera on the first three checks, and selects the requested camera once,
        // on the fourth. Nothing selects it again.
        const checked: Nullable<Camera>[] = [];
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            if (checked.length < 4) {
                scene.activeCamera = camera === viewport ? other : viewport;
            } else if (checked.length === 4) {
                scene.activeCamera = requested;
            }
        });
        let dirtiedOnce = false;
        const afterRttObserver = dirtyAfterRtt
            ? scene.onAfterRenderTargetsRenderObservable.add(() => {
                  if (!dirtiedOnce && !scene._intermediateRendering) {
                      dirtiedOnce = true;
                      prePassRenderer.markAsDirty();
                  }
              })
            : null;
        const atDraw: ReturnType<typeof readPrePass>[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            atDraw.push(readPrePass(camera));
        });

        scene.render();
        scene.render();
        if (afterRttObserver) {
            scene.onAfterRenderTargetsRenderObservable.remove(afterRttObserver);
        }

        // The other camera, which the fourth check prepared, draws in that frame, and the requested camera in the next,
        // even when an after-RTT callback triggers a layout-only prepass refresh on the first frame.
        expect(names(checked)).toEqual(dirtyAfterRtt ? ["viewport", "other", "viewport", "other", "other", "requested"] : ["viewport", "other", "viewport", "other", "requested"]);
        expect(atDraw).toEqual([
            { camera: "other", enabled: false, normal: false, depth: false },
            { camera: "requested", enabled: true, normal: true, depth: true },
        ]);
        expect(scene.activeCamera).toBe(requested);
    });

    it("does not draw a camera that an observer of the camera change disposes when the camera selected after the fourth check after the render targets becomes active", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        addEffect(other, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        const frame = recordFrameCameras();
        // An observer that switches between the two cameras on every check of the first frame, so that the check never settles.
        let switching = true;
        let armed = false;
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            if (switching) {
                scene.activeCamera = camera === viewport ? other : viewport;
                armed = frame.checked.length === 4;
            }
        });
        // An observer of the camera change that disposes the first camera made active after the fourth check.
        scene.onActiveCameraChanged.add(() => {
            if (armed) {
                armed = false;
                scene.activeCamera?.dispose();
            }
        });
        const atDraw: ReturnType<typeof readPrePass>[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            atDraw.push(readPrePass(camera));
        });

        scene.render();

        // The other camera, which the fourth check prepared, draws without a camera change. The viewport, which the observer selected last,
        // becomes active at the end of the frame and is disposed then, so the scene makes the other camera active again.
        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other"]);
        expect(names(frame.drawn)).toEqual(["other"]);
        expect(other.isDisposed()).toBe(false);
        expect(viewport.isDisposed()).toBe(true);
        expect(scene.activeCamera).toBe(other);

        switching = false;
        scene.render();

        expect(names(frame.drawn)).toEqual(["other", "other"]);
        expect(atDraw).toEqual([
            { camera: "other", enabled: true, normal: true, depth: true },
            { camera: "other", enabled: true, normal: true, depth: true },
        ]);
    });

    it("draws no camera in a frame whose eighth check after the render targets ends with a camera not checked, after an observer disposes each camera checked from the fourth on, and draws that camera with its prepass in the next frame", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        // The cameras that the observer selects from the fourth check on. The last one is selected on the eighth check, and its effect needs the
        // normal and depth attachments, as SSAO2 does, while the cameras checked need no prepass.
        const replacements = [0, 1, 2, 3, 4].map((index) => new FreeCamera(`replacement${index}`, Vector3.Zero(), scene));
        const last = replacements[4];
        addEffect(last, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        const frame = recordFrameCameras();
        // An observer that switches between the viewport and the other camera on the first three checks of the first frame. From the fourth on,
        // it selects a new camera and disposes the camera checked, so that no camera checked can draw.
        let switching = true;
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            if (!switching) {
                return;
            }
            const check = frame.checked.length;
            if (check < 4) {
                scene.activeCamera = camera === viewport ? other : viewport;
            } else {
                scene.activeCamera = replacements[check - 4];
                camera!.dispose();
            }
        });
        const atDraw: ReturnType<typeof readPrePass>[] = [];
        scene.onBeforeCameraRenderObservable.add((camera) => {
            atDraw.push(readPrePass(camera));
        });

        scene.render();

        // The checks stop after the eighth, and the camera selected then, which no check prepared, does not draw in that frame. It stays active.
        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other", "replacement0", "replacement1", "replacement2", "replacement3"]);
        expect(names(frame.drawn)).toEqual([]);
        expect(names(frame.bound)).toEqual([]);
        expect(names(frame.cleared)).toEqual([]);
        expect(scene.activeCamera).toBe(last);

        // The next frame checks it and draws it with its prepass.
        switching = false;
        scene.render();

        expect(atDraw).toEqual([{ camera: "replacement4", enabled: true, normal: true, depth: true }]);
    });

    it("keeps a camera selected during the frame, or the camera that drew, rather than a camera that an observer of the fourth check after the render targets selected", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        // The other camera draws to an output render target, whose render pass is the one its materials are read with.
        const otherOutput = new RenderTargetTexture("otherOutput", 16, scene);
        other.outputRenderTarget = otherOutput;
        const third = new FreeCamera("third", Vector3.Zero(), scene);
        // An observer that switches between the viewport and the other camera on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCamera = camera === viewport ? other : viewport;
        });

        // The fourth check prepares the other camera, and the observer selects the viewport. The application selects the third camera after the draw.
        scene.onAfterRenderObservable.addOnce(() => {
            scene.activeCamera = third;
        });
        scene.render();
        expect(scene.activeCamera).toBe(third);

        // The same switches from the viewport, which is disposed after the draw. The other camera, which drew, stays active, and the observers of
        // the camera change are notified of it rather than last hearing of the viewport.
        scene.activeCamera = viewport;
        scene.onAfterRenderObservable.addOnce(() => {
            viewport.dispose();
        });
        const notified: { camera: Nullable<Camera>; renderPassId: number }[] = [];
        scene.onActiveCameraChanged.add(() => {
            notified.push({ camera: scene.activeCamera, renderPassId: engine.currentRenderPassId });
        });
        scene.render();
        expect(scene.activeCamera).toBe(other);
        expect(other.renderPassId).not.toBe(otherOutput.renderPassId);
        expect(notified[notified.length - 1]).toEqual({ camera: other, renderPassId: otherOutput.renderPassId });
    });

    it("keeps active cameras changed in place during the frame rather than the cameras that an observer of the fourth check after the render targets selected", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const second = new FreeCamera("second", Vector3.Zero(), scene);
        const third = new FreeCamera("third", Vector3.Zero(), scene);
        const withViewport = [viewport, second];
        const withOther = [other, second];
        scene.activeCameras = withViewport;
        // An observer that switches the first active camera on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame;
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            updateForFrame.call(prePassRenderer, camera, inheritedCamera);
            scene.activeCameras = camera === viewport ? withOther : withViewport;
        });
        // The application adds a camera to the active cameras after the draw, in the array the frame drew.
        scene.onAfterRenderObservable.addOnce(() => {
            scene.activeCameras!.push(third);
        });

        scene.render();

        expect(scene.activeCameras).not.toBe(withViewport);
        expect(names(scene.activeCameras!)).toEqual(["other", "second", "third"]);
    });

    it("configures a new render target that inherits the scene's camera for the camera drawing it when it is rendered directly after a camera switch", () => {
        // The viewport's effect needs velocity, as object motion blur does, and the other camera's effect needs the normal and depth attachments,
        // as SSAO2 does.
        const viewport = scene.activeCamera!;
        addEffect(viewport, "velocity", [Constants.PREPASS_VELOCITY_TEXTURE_TYPE]);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        addEffect(other, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).toBe(-1);

        // The scene switches to the other camera, and a new render target using the scene camera's post-processes is rendered directly, before the
        // next frame: its first draw creates its prepass target.
        scene.activeCamera = other;
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        target.useCameraPostProcesses = true;
        let atDraw: (ReturnType<typeof readPrePass> & { target: boolean }) | undefined;
        target.onAfterRenderObservable.addOnce(() => {
            atDraw = { ...readPrePass(scene.activeCamera!), target: !!target._prePassRenderTarget?.enabled };
        });
        target.render();

        expect(atDraw).toEqual({ camera: "other", enabled: true, normal: true, depth: true, target: true });
    });

    it("keeps the prepass of existing render targets that inherit the scene's camera when a new one is rendered directly with another camera", () => {
        // The viewport's effect needs depth, and the other camera has no effect.
        const viewport = scene.activeCamera!;
        addEffect(viewport, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        const createTarget = (name: string) => {
            const target = new RenderTargetTexture(name, 16, scene);
            target.renderList = [];
            target.useCameraPostProcesses = true;
            return target;
        };
        scene.render();
        const existing = createTarget("existing");
        existing.render();
        expect(existing._prePassRenderTarget?.enabled).toBe(true);

        // A new render target is rendered directly with the other camera, then the existing one with the viewport.
        scene.activeCamera = other;
        const target = createTarget("target");
        target.render();
        expect(target._prePassRenderTarget?.enabled).toBe(false);
        scene.activeCamera = viewport;
        let existingAtDraw: boolean | undefined;
        existing.onAfterRenderObservable.addOnce(() => {
            existingAtDraw = existing._prePassRenderTarget?.enabled;
        });
        existing.render();

        expect(existingAtDraw).toBe(true);
    });

    it("updates the prepass at the next check for a new render target configured for another camera than the camera it inherits at that check", () => {
        // The camera that the render targets inherit, which is not the scene's first camera, has an effect that needs depth, and the camera
        // active when the render target is created has none.
        const viewport = scene.activeCamera!;
        const inherited = new FreeCamera("inherited", Vector3.Zero(), scene);
        addEffect(inherited, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        prePassRenderer._updateForFrame(viewport, inherited);
        expect(prePassRenderer.enabled).toBe(false);

        // Created while the other camera is active, as by a direct render(), the render target needs nothing and the prepass stays disabled.
        scene.activeCamera = other;
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
        expect(target._prePassRenderTarget.enabled).toBe(false);

        // The next check for the same cameras prepares it for the camera it inherits.
        prePassRenderer._updateForFrame(viewport, inherited);

        expect(prePassRenderer.enabled).toBe(true);
        expect(target._prePassRenderTarget.enabled).toBe(true);
    });

    it("keeps the prepass at the next check for a new render target configured for another camera that needs the same effects as the camera it inherits at that check", () => {
        // Both cameras have an effect that needs the normal and depth attachments, as SSAO2 does.
        const viewport = scene.activeCamera!;
        addEffect(viewport, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        addEffect(other, "effect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE, Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        const material = new StandardMaterial("material", scene);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(prePassRenderer.enabled).toBe(true);

        // A new render target using the scene camera's post-processes is rendered directly with the other camera, then the scene renders with
        // the viewport.
        scene.activeCamera = other;
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        target.useCameraPostProcesses = true;
        target.render();
        expect(target._prePassRenderTarget?.enabled).toBe(true);
        scene.activeCamera = viewport;
        const markAsDirty = vi.spyOn(material, "markAsDirty");

        scene.render();

        // The render target needs the same effects with the viewport, so the prepass and the materials stay as they are.
        expect(markAsDirty).not.toHaveBeenCalledWith(StandardMaterial.PrePassDirtyFlag);
        expect(prePassRenderer.enabled).toBe(true);
        expect(target._prePassRenderTarget?.enabled).toBe(true);
    });

    it("configures a new render target for the camera drawing it when an observer of its update creates another render target", () => {
        // The viewport has image processing, so the update for a new render target notifies the observers of the image processing configuration,
        // and the camera drawing the new render target has an effect that needs depth.
        const viewport = scene.activeCamera!;
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        const drawing = new FreeCamera("drawing", Vector3.Zero(), scene);
        addEffect(drawing, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        prePassRenderer.update();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);

        // An observer of that notification marks the prepass as dirty and creates another render target, which has no camera post-processes:
        // as the prepass is dirty, that render target is created without updating it.
        let inner: Nullable<PrePassRenderTarget> = null;
        scene.imageProcessingConfiguration.onUpdateParameters.addOnce(() => {
            prePassRenderer.markAsDirty();
            inner = prePassRenderer._createRenderTarget("inner_prePassRTT", new RenderTargetTexture("inner", 16, scene));
        });
        scene.activeCamera = drawing;
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);

        // The rest of the update still configures the new render target for the drawing camera.
        expect(inner).not.toBeNull();
        expect(target._prePassRenderTarget.enabled).toBe(true);
        expect(prePassRenderer.enabled).toBe(true);
        expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
    });

    it.each([{ dirty: false }, { dirty: true }])(
        "configures a render target that an observer of the update for a new render target draws before its draw, without starting another update (dirty: $dirty)",
        ({ dirty }) => {
            // The viewport has no post-process, and the drawing camera has image processing and an effect that needs depth: the update for a new
            // render target drawn with it applies image processing by post-process.
            const viewport = scene.activeCamera!;
            const drawing = new FreeCamera("drawing", Vector3.Zero(), scene);
            new ImageProcessingPostProcess("drawingImageProcessing", 1, drawing);
            addEffect(drawing, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
            // The null engine has no draw buffers to bind the prepass attachments to.
            vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
            scene.render();
            expect(prePassRenderer.enabled).toBe(false);
            expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);

            // The state of the prepass of each render target when it is cleared, before it draws.
            const atClear: { target: string; enabled: boolean; prePass: boolean; depth: boolean }[] = [];
            const createTarget = (name: string) => {
                const target = new RenderTargetTexture(name, 16, scene);
                target.renderList = [];
                target.useCameraPostProcesses = true;
                target.onClearObservable.add(() => {
                    atClear.push({
                        target: name,
                        enabled: !!target._prePassRenderTarget?.enabled,
                        prePass: prePassRenderer.enabled,
                        depth: prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
                    });
                });
                return target;
            };
            // An observer draws a new helper render target, using the scene camera's post-processes, whenever image processing becomes applied by
            // post-process. It stops after three, which another update for each helper would reach.
            const helpers: RenderTargetTexture[] = [];
            scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
                if (scene.imageProcessingConfiguration.applyByPostProcess && helpers.length < 3) {
                    const helper = createTarget(`helper${helpers.length}`);
                    helpers.push(helper);
                    helper.render();
                }
            });
            scene.activeCamera = drawing;
            const target = createTarget("target");
            if (dirty) {
                // The update then starts as the new render target is cleared, rather than as it is created.
                prePassRenderer.markAsDirty();
            }

            target.render();

            // The helper is configured for the drawing camera before it draws, and the update for the new render target, which applies image
            // processing once, is not started again.
            expect(helpers.length).toBe(1);
            expect(atClear).toEqual([
                { target: "helper0", enabled: true, prePass: true, depth: true },
                { target: "target", enabled: true, prePass: true, depth: true },
            ]);
            expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
            expect(viewport._postProcesses.length).toBe(0);
        }
    );

    it("configures a render target that an effect draws when the prepass creates its post-process before that draw", () => {
        // The viewport's effect needs depth. When the prepass creates its post-process, it draws a new render target with its own camera, whose
        // effect needs the normal attachment.
        const viewport = scene.activeCamera!;
        const configuration = addEffect(viewport, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE])._prePassEffectConfiguration;
        const helperCamera = new FreeCamera("helperCamera", Vector3.Zero(), scene);
        addEffect(helperCamera, "helperEffect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        let helper: Nullable<RenderTargetTexture> = null;
        // The state of the prepass when the helper is cleared, before it draws.
        const atClear: { enabled: boolean; prePass: boolean; normal: boolean; depth: boolean }[] = [];
        configuration.createPostProcess = () => {
            if (!helper) {
                const created = new RenderTargetTexture("helper", 16, scene);
                helper = created;
                created.renderList = [];
                created.useCameraPostProcesses = true;
                created.activeCamera = helperCamera;
                created.onClearObservable.add(() => {
                    atClear.push({
                        enabled: !!created._prePassRenderTarget?.enabled,
                        prePass: prePassRenderer.enabled,
                        normal: prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                        depth: prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
                    });
                });
                created.render();
            }
            return null as unknown as PostProcess;
        };

        scene.render();

        // The helper's first draw already has its prepass, with the attachments of both effects.
        expect(atClear).toEqual([{ enabled: true, prePass: true, normal: true, depth: true }]);

        // So does the next check for the same camera.
        prePassRenderer.update();

        expect(helper!._prePassRenderTarget!.enabled).toBe(true);
        expect(prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE)).not.toBe(-1);
        expect(prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE)).not.toBe(-1);
    });

    /**
     * Gives the viewport an effect that needs depth, whose factory draws a helper render target with its own camera, once armed. The helper
     * camera's effect needs the normal attachment.
     * @returns a function arming the factory, and the helper once drawn
     */
    const addDrawingEffectFactory = () => {
        const configuration = addEffect(scene.activeCamera!, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE])._prePassEffectConfiguration;
        const helperCamera = new FreeCamera("helperCamera", Vector3.Zero(), scene);
        addEffect(helperCamera, "helperEffect", [Constants.PREPASS_NORMAL_TEXTURE_TYPE]);
        const factory = { armed: false, helper: null as Nullable<RenderTargetTexture> };
        configuration.createPostProcess = () => {
            if (factory.armed && !factory.helper) {
                const helper = new RenderTargetTexture("helper", 16, scene);
                factory.helper = helper;
                helper.renderList = [];
                helper.useCameraPostProcesses = true;
                helper.activeCamera = helperCamera;
                helper.render();
            }
            return null as unknown as PostProcess;
        };
        return factory;
    };

    it("clears the prepass target of a render target whose clear updates the prepass when an effect factory draws a helper during that update", () => {
        const factory = addDrawingEffectFactory();
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        const target = new RenderTargetTexture("target", 16, scene);
        target.renderList = [];
        target.useCameraPostProcesses = true;
        target.render();
        expect(target._prePassRenderTarget).toBeTruthy();

        // The prepass is dirty as the target clears, so its clear updates it, and the effect factory draws the helper during that update.
        const atClear: boolean[] = [];
        target.onClearObservable.add(() => {
            atClear.push(prePassRenderer.getRenderTarget() === target._prePassRenderTarget);
        });
        factory.armed = true;
        prePassRenderer.markAsDirty();
        target.render();

        // The target's clear binds and clears its own prepass target, not the helper's.
        expect(factory.helper).not.toBeNull();
        expect(atClear).toEqual([true]);
    });

    it("applies image processing by post-process as the latest update sets it after an effect factory draws a helper without image processing", () => {
        // The viewport has image processing, and the helper camera's effect has none.
        const viewport = scene.activeCamera!;
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        const factory = addDrawingEffectFactory();
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);

        // The update started by the helper applies image processing by post-process for the viewport, and the helper's draw does not.
        factory.armed = true;
        prePassRenderer.markAsDirty();
        prePassRenderer.update();

        expect(factory.helper).not.toBeNull();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        prePassRenderer.update();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
    });

    it("does not notify an image processing observer again while a render target it draws as image processing stops being applied by post-process draws", () => {
        // The viewport has image processing, and the helper camera has an effect that needs depth and no image processing.
        const viewport = scene.activeCamera!;
        new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        const helperCamera = new FreeCamera("helperCamera", Vector3.Zero(), scene);
        addEffect(helperCamera, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);

        // An observer draws a new helper render target with the helper camera whenever image processing stops being applied by post-process. It
        // stops after four, which a notification during each helper draw would reach.
        const helpers: RenderTargetTexture[] = [];
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (!scene.imageProcessingConfiguration.applyByPostProcess && helpers.length < 4) {
                const helper = new RenderTargetTexture(`helper${helpers.length}`, 16, scene);
                helper.renderList = [];
                helper.useCameraPostProcesses = true;
                helper.activeCamera = helperCamera;
                helpers.push(helper);
                helper.render();
            }
        });

        prePassRenderer.markAsDirty();
        prePassRenderer.update();

        // One helper draws, and image processing is applied by post-process for the viewport after the update.
        expect(helpers.length).toBe(1);
        expect(helpers[0]._prePassRenderTarget?.enabled).toBe(true);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
    });

    it("applies image processing by post-process after an update when an observer of its notification creates a render target with image processing", () => {
        // The viewport has image processing, which is then detached.
        const viewport = scene.activeCamera!;
        const viewportImageProcessing = new ImageProcessingPostProcess("viewportImageProcessing", 1, viewport);
        scene.render();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        viewport.detachPostProcess(viewportImageProcessing);

        // An observer of the update that stops applying image processing by post-process creates a render target with an image processing
        // post-process of its own.
        let target: Nullable<RenderTargetTexture> = null;
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (!scene.imageProcessingConfiguration.applyByPostProcess && !target) {
                target = new RenderTargetTexture("target", 16, scene);
                target.addPostProcess(new ImageProcessingPostProcess("targetImageProcessing", 1, null, undefined, engine));
                target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);
            }
        });

        prePassRenderer.markAsDirty();
        prePassRenderer.update();

        // The update for that render target applies image processing by post-process, which stays so, also after the next check.
        expect(target).not.toBeNull();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        prePassRenderer.update();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
    });

    it("configures for the camera drawing it a render target that inherits the scene's camera and that a registration hook creates during the update for a new render target", () => {
        // The viewport has no effect, and the drawing camera has an effect that needs depth.
        const drawing = new FreeCamera("drawing", Vector3.Zero(), scene);
        addEffect(drawing, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(prePassRenderer.enabled).toBe(false);

        // A material's registration hook creates a render target that inherits the scene's camera, once armed.
        const material = new StandardMaterial("material", scene);
        let helper: Nullable<PrePassRenderTarget> = null;
        let armed = false;
        const setPrePassRenderer = material.setPrePassRenderer;
        material.setPrePassRenderer = (renderer: PrePassRenderer) => {
            if (armed && !helper) {
                const helperTexture = new RenderTargetTexture("helper", 16, scene);
                helperTexture.useCameraPostProcesses = true;
                helper = renderer._createRenderTarget("helper_prePassRTT", helperTexture);
            }
            return setPrePassRenderer.call(material, renderer);
        };

        // A new render target that inherits the scene's camera is drawn with the drawing camera, and its update runs the hook.
        armed = true;
        scene.activeCamera = drawing;
        const target = new RenderTargetTexture("target", 16, scene);
        target.useCameraPostProcesses = true;
        target._prePassRenderTarget = prePassRenderer._createRenderTarget("target_prePassRTT", target);

        // The hook's render target is drawn with the drawing camera too, and configured for it.
        expect(helper).not.toBeNull();
        expect(target._prePassRenderTarget.enabled).toBe(true);
        expect(helper!.enabled).toBe(true);
    });

    it("configures for the screenshot camera a render target that inherits the scene's camera and that a registration hook creates as the prepass is prepared for that camera", () => {
        // The viewport has no effect, and the screenshot camera has an effect that needs depth.
        const shot = new FreeCamera("shot", Vector3.Zero(), scene);
        addEffect(shot, "effect", [Constants.PREPASS_DEPTH_TEXTURE_TYPE]);
        // The null engine has no draw buffers to bind the prepass attachments to.
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        scene.render();
        expect(prePassRenderer.enabled).toBe(false);

        // A material's registration hook creates a render target that inherits the scene's camera, once armed.
        const material = new StandardMaterial("material", scene);
        let helper: Nullable<PrePassRenderTarget> = null;
        let armed = false;
        const setPrePassRenderer = material.setPrePassRenderer;
        material.setPrePassRenderer = (renderer: PrePassRenderer) => {
            if (armed && !helper) {
                const helperTexture = new RenderTargetTexture("helper", 16, scene);
                helperTexture.useCameraPostProcesses = true;
                helper = renderer._createRenderTarget("helper_prePassRTT", helperTexture);
            }
            return setPrePassRenderer.call(material, renderer);
        };

        // The screenshot readiness check prepares the prepass for the screenshot camera while the viewport is still active.
        armed = true;
        prePassRenderer._updateForCamera(shot);

        // The hook's render target inherits the screenshot camera during the capture, and is configured for it.
        expect(helper).not.toBeNull();
        expect(prePassRenderer.enabled).toBe(true);
        expect(helper!.enabled).toBe(true);
    });

    it("applies the image processing setting of the latest update when observers that switch cameras and update the prepass reach the notification limit", () => {
        // The viewport has no post-process, and the other camera has image processing, with an exposure that it applies only when image processing
        // is applied by post-process.
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const otherImageProcessing = new ImageProcessingPostProcess("otherImageProcessing", 1, other);
        scene.imageProcessingConfiguration.exposure = 2;
        scene.render();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
        expect(otherImageProcessing.getEffect().defines).not.toContain("#define EXPOSURE");

        // An observer that switches between the two cameras and updates the prepass on each of its first four notifications.
        let notifications = 0;
        scene.imageProcessingConfiguration.onUpdateParameters.add(() => {
            if (++notifications <= 4) {
                scene.activeCamera = scene.activeCamera === viewport ? other : viewport;
                prePassRenderer.update();
            }
        });

        scene.activeCamera = other;
        prePassRenderer.update();

        // The fourth notification is the last, and the update it started, for the other camera, sets whether image processing is applied by
        // post-process, also after the next check for that camera.
        expect(notifications).toBe(4);
        expect(scene.activeCamera).toBe(other);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        // The fourth notification was of the opposite setting. The image processing post-process is built for the setting that is applied
        // nonetheless: it applies the exposure.
        expect(otherImageProcessing.getEffect().defines).toContain("#define IMAGEPROCESSINGPOSTPROCESS");
        expect(otherImageProcessing.getEffect().defines).toContain("#define EXPOSURE");
        prePassRenderer.update();
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(true);
        expect(otherImageProcessing.getEffect().defines).toContain("#define EXPOSURE");
    });
});
