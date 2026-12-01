import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Engines/Extensions/engine.multiRender";
import { NullEngine } from "core/Engines/nullEngine";
import { Constants } from "core/Engines/constants";
import { type Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { PrePassRenderTarget } from "core/Materials/Textures/prePassRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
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

    const addEffect = (camera: FreeCamera, name: string, texturesRequired: number[]) => {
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
        const updateForFrame = prePassRenderer._updateForFrame.bind(prePassRenderer);
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame(camera, inheritedCamera);
            scene.activeCamera = other;
        });

        scene.render();

        // The check runs again for the camera the observer made active, which then stays active.
        expect(names(frame.checked)).toEqual(["viewport", "other"]);
        expect(names(frame.drawn)).toEqual(["other"]);
        expect(names(frame.bound)).toEqual(["other"]);
        expect(names(frame.cleared)).toEqual(["other"]);
    });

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

    it("stops checking again after four camera switches by an observer of the check after the render targets, and draws the camera selected", () => {
        const viewport = scene.activeCamera!;
        const other = new FreeCamera("other", Vector3.Zero(), scene);
        const frame = recordFrameCameras();
        // An observer that switches between the two cameras on every check, so that the check never settles.
        const updateForFrame = prePassRenderer._updateForFrame.bind(prePassRenderer);
        vi.spyOn(prePassRenderer, "_updateForFrame").mockImplementation((camera, inheritedCamera) => {
            frame.checked.push(camera);
            updateForFrame(camera, inheritedCamera);
            scene.activeCamera = camera === viewport ? other : viewport;
        });

        expect(() => scene.render()).not.toThrow();

        expect(names(frame.checked)).toEqual(["viewport", "other", "viewport", "other"]);
        expect(names(frame.drawn)).toEqual(["viewport"]);
        expect(names(frame.bound)).toEqual(["viewport"]);
        expect(names(frame.cleared)).toEqual(["viewport"]);
    });
});
