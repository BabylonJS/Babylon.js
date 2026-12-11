import { FreeCamera } from "core/Cameras/freeCamera";
import { Camera } from "core/Cameras/camera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetWrapper } from "core/Engines/renderTargetWrapper";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Rendering/prePassRendererSceneComponent";
import "core/Engines/Extensions/engine.multiRender";
import "core/Shaders/pass.fragment";
import "core/Materials/standardMaterial";
import "core/Shaders/default.vertex";
import "core/Shaders/default.fragment";

// The prepass renders what the post-processes of the active camera read (PrePassRenderer._update). A pipeline can be attached to a camera
// that is not active yet, as one attached to the camera of an XR experience before the session starts: the session makes that camera
// active, and the prepass must then be updated for its post-processes (else they read textures the prepass never created).
describe("PrePassRenderer and the active camera", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        // multiple render targets, which the prepass needs (WebGL2)
        engine.getCaps().drawBuffersExtension = true;
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("updates what it renders when another camera becomes active", () => {
        stubMultiRenderTargets();
        const page = new FreeCamera("page", new Vector3(0, 0, -5), scene);
        const xr = new FreeCamera("xr", new Vector3(0, 0, -5), scene);
        const postProcess = new PassPostProcess("pagePass", 1, page);
        postProcess._prePassEffectConfiguration = { name: "reads depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
        scene.activeCamera = page;
        const prePassRenderer = scene.enablePrePassRenderer()!;
        scene.render();
        expect(prePassRenderer.defaultRT.enabled).toBe(true);
        const markAllMaterialsDirty = vi.spyOn(prePassRenderer as unknown as { _markAllMaterialsAsPrePassDirty: () => void }, "_markAllMaterialsAsPrePassDirty");

        scene.activeCamera = xr;
        scene.render();

        expect(prePassRenderer.defaultRT.enabled).toBe(false);
        expect(markAllMaterialsDirty).toHaveBeenCalledTimes(1);
    });

    it("stops following the active camera when it is disposed", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const prePassRenderer = scene.enablePrePassRenderer()!;
        const markAsDirty = vi.spyOn(prePassRenderer, "markAsDirty");

        scene.disablePrePassRenderer();
        scene.activeCamera = camera;

        expect(markAsDirty).not.toHaveBeenCalled();
    });

    // The scene changes its active camera while it renders a frame. None of that changes the camera the prepass is set up from (the first
    // of the active cameras, else the active camera): setting the prepass up again in each frame allocates its textures again in each frame.
    const steadyScenes: { name: string; setup: () => void }[] = [
        {
            name: "two active cameras",
            setup: () => {
                const first = new FreeCamera("first", new Vector3(0, 0, -5), scene);
                const second = new FreeCamera("second", new Vector3(0, 0, -5), scene);
                scene.activeCameras = [first, second];
            },
        },
        {
            name: "three active cameras, the active camera being the last one",
            setup: () => {
                const cameras = ["a", "b", "c"].map((name) => new FreeCamera(name, new Vector3(0, 0, -5), scene));
                scene.activeCameras = cameras;
                scene.activeCamera = cameras[2];
            },
        },
        {
            name: "a camera and a render target rendering from a camera of its own",
            setup: () => {
                scene.activeCamera = new FreeCamera("main", new Vector3(0, 0, -5), scene);
                const target = new RenderTargetTexture("target", 16, scene);
                target.activeCamera = new FreeCamera("other", new Vector3(0, 0, -5), scene);
                scene.customRenderTargets.push(target);
            },
        },
        {
            name: "two active cameras and a render target rendering from a camera of its own",
            setup: () => {
                const first = new FreeCamera("first", new Vector3(0, 0, -5), scene);
                const second = new FreeCamera("second", new Vector3(0, 0, -5), scene);
                scene.activeCameras = [first, second];
                const target = new RenderTargetTexture("target", 16, scene);
                target.activeCamera = new FreeCamera("other", new Vector3(0, 0, -5), scene);
                scene.customRenderTargets.push(target);
            },
        },
        {
            name: "a stereo rig rendering its eyes one at a time",
            setup: () => {
                const head = new FreeCamera("head", new Vector3(0, 0, -5), scene);
                head.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.06 });
                scene.activeCamera = head;
            },
        },
    ];

    for (const { name, setup } of steadyScenes) {
        it(`is not set up again while the scene renders: ${name}`, () => {
            setup();
            const prePassRenderer = scene.enablePrePassRenderer()!;
            scene.render();
            const markAsDirty = vi.spyOn(prePassRenderer, "markAsDirty");

            for (let frame = 0; frame < 4; frame++) {
                scene.render();
            }

            expect(markAsDirty).not.toHaveBeenCalled();
        });
    }

    it("is set up again when the first of the active cameras is replaced", () => {
        stubMultiRenderTargets();
        const first = new FreeCamera("first", new Vector3(0, 0, -5), scene);
        const second = new FreeCamera("second", new Vector3(0, 0, -5), scene);
        const xr = new FreeCamera("xr", new Vector3(0, 0, -5), scene);
        const postProcess = new PassPostProcess("firstPass", 1, first);
        postProcess._prePassEffectConfiguration = { name: "reads depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
        scene.activeCameras = [first, second];
        const prePassRenderer = scene.enablePrePassRenderer()!;
        scene.render();
        scene.render();
        expect(prePassRenderer.defaultRT.enabled).toBe(true);
        const markAllMaterialsDirty = vi.spyOn(prePassRenderer as unknown as { _markAllMaterialsAsPrePassDirty: () => void }, "_markAllMaterialsAsPrePassDirty");

        scene.activeCameras = [xr, second];
        scene.render();
        scene.render();

        expect(prePassRenderer.defaultRT.enabled).toBe(false);
        expect(markAllMaterialsDirty).toHaveBeenCalledTimes(1);
    });

    it("is set up again when the active camera changes, then settles, with a render target rendering from a camera of its own", () => {
        stubMultiRenderTargets();
        const main = new FreeCamera("main", new Vector3(0, 0, -5), scene);
        const xr = new FreeCamera("xr", new Vector3(0, 0, -5), scene);
        const postProcess = new PassPostProcess("mainPass", 1, main);
        postProcess._prePassEffectConfiguration = { name: "reads depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
        scene.activeCamera = main;
        const target = new RenderTargetTexture("target", 16, scene);
        target.activeCamera = new FreeCamera("other", new Vector3(0, 0, -5), scene);
        scene.customRenderTargets.push(target);
        const prePassRenderer = scene.enablePrePassRenderer()!;
        scene.render();
        expect(prePassRenderer.defaultRT.enabled).toBe(true);
        const markAllMaterialsDirty = vi.spyOn(prePassRenderer as unknown as { _markAllMaterialsAsPrePassDirty: () => void }, "_markAllMaterialsAsPrePassDirty");

        scene.activeCamera = xr;
        // (a setup done while the render target's camera is active is done again for the camera of the scene)
        scene.render();
        scene.render();
        expect(prePassRenderer.defaultRT.enabled).toBe(false);
        expect(markAllMaterialsDirty).toHaveBeenCalledTimes(1);
        markAllMaterialsDirty.mockClear();
        for (let frame = 0; frame < 4; frame++) {
            scene.render();
        }

        expect(markAllMaterialsDirty).not.toHaveBeenCalled();
    });

    // The scene leaves the last camera it rendered active. The list of the active cameras can then change without the active camera
    // changing (no onActiveCameraChanged): the camera the prepass is set up from is compared once in each frame, before the prepass of the
    // scene is updated.
    // multi render targets, which NullEngine does not create
    const stubMultiRenderTargets = () => {
        engine.getCaps().maxDrawBuffers = 8;
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        vi.spyOn(engine, "createMultipleRenderTarget").mockImplementation((size, options) => {
            const target = new RenderTargetWrapper(true, false, size, engine);
            target.setTextures(
                Array.from({ length: options.textureCount! + (options.generateDepthTexture ? 1 : 0) }, () => {
                    const texture = new InternalTexture(engine, InternalTextureSource.MultiRenderTarget);
                    texture.width = target.width;
                    texture.height = target.height;
                    return texture;
                })
            );
            return target;
        });
        vi.spyOn(engine, "unBindMultiColorAttachmentFramebuffer").mockImplementation((target, isCube, onBeforeUnbind) => engine.unBindFramebuffer(target, isCube, onBeforeUnbind));
        vi.spyOn(engine, "bindAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "clearAttachments").mockImplementation(() => {});
    };

    const listChanges: { name: string; change: (b: Camera) => void }[] = [
        { name: "[A, B] is replaced by [B]", change: (b) => (scene.activeCameras = [b]) },
        { name: "[A, B] is shortened in place to [B]", change: () => void scene.activeCameras!.shift() },
        { name: "[A, B] is replaced by no list, B being the active camera", change: () => (scene.activeCameras = null) },
        { name: "[A, B] is emptied in place, B being the active camera", change: () => void (scene.activeCameras!.length = 0) },
        { name: "[A, B] is reversed in place", change: () => void scene.activeCameras!.reverse() },
    ];
    // which of the cameras has a post-process reading a texture of the prepass: the depth for A, the normals for B
    const requirements = [
        { name: "A and B read different textures of the prepass", a: true, b: true },
        { name: "only A reads the prepass", a: true, b: false },
        { name: "only B reads the prepass", a: false, b: true },
    ];

    for (const { name, change } of listChanges) {
        for (const requirement of requirements) {
            it(`is set up from the new first camera when ${name} after a frame (${requirement.name}), once`, () => {
                stubMultiRenderTargets();
                const a = new FreeCamera("a", new Vector3(0, 0, -5), scene);
                const b = new FreeCamera("b", new Vector3(0, 0, -5), scene);
                const readPrePass = (camera: Camera, texture: number) => {
                    const postProcess = new PassPostProcess(`pass ${camera.name}`, 1, camera);
                    postProcess._prePassEffectConfiguration = { name: `reads ${texture}`, texturesRequired: [texture], enabled: true };
                };
                if (requirement.a) {
                    readPrePass(a, Constants.PREPASS_DEPTH_TEXTURE_TYPE);
                }
                if (requirement.b) {
                    readPrePass(b, Constants.PREPASS_NORMAL_TEXTURE_TYPE);
                }
                scene.activeCameras = [a, b];
                const prePassRenderer = scene.enablePrePassRenderer()!;
                const layout = () => ({
                    enabled: prePassRenderer.defaultRT.enabled,
                    depth: prePassRenderer.getIndex(Constants.PREPASS_DEPTH_TEXTURE_TYPE) !== -1,
                    normal: prePassRenderer.getIndex(Constants.PREPASS_NORMAL_TEXTURE_TYPE) !== -1,
                });
                scene.render();
                scene.render();
                // set up from A, the first of the active cameras; B rendered last and is the active camera
                expect(layout()).toEqual({ enabled: requirement.a, depth: requirement.a, normal: false });
                expect(scene.activeCamera).toBe(b);
                const activeCameraChanged = vi.fn();
                scene.onActiveCameraChanged.add(activeCameraChanged);
                const markAllMaterialsDirty = vi.spyOn(prePassRenderer as unknown as { _markAllMaterialsAsPrePassDirty: () => void }, "_markAllMaterialsAsPrePassDirty");

                change(b);
                scene.render();

                // (the active camera did not change: nothing told the prepass)
                expect(activeCameraChanged).not.toHaveBeenCalled();
                expect(layout()).toEqual({ enabled: requirement.b, depth: false, normal: requirement.b });
                expect(markAllMaterialsDirty).toHaveBeenCalledTimes(1);

                // and the new list is steady
                for (let frame = 0; frame < 4; frame++) {
                    scene.render();
                }
                expect(markAllMaterialsDirty).toHaveBeenCalledTimes(1);
                expect(layout()).toEqual({ enabled: requirement.b, depth: false, normal: requirement.b });
            });
        }
    }

    // The scene binds what the first camera renders into (its output, else the canvas) unless the prepass renders the scene, then updates the
    // prepass for the frame, then clears. When the update stops the prepass ([A, B] becomes [B], only A reading it), the first camera has to
    // be bound by then: a custom render target rendered before leaves the canvas bound, and B would clear and draw there.
    const outputs = [
        { name: "B renders into an output texture", output: true },
        { name: "B renders into the canvas", output: false },
    ];
    for (const { name, change } of listChanges) {
        for (const { name: outputName, output } of outputs) {
            it(`clears and draws into what the new first camera renders into when ${name} stops the prepass (${outputName})`, async () => {
                stubMultiRenderTargets();
                const a = new FreeCamera("a", new Vector3(0, 0, -5), scene);
                const b = new FreeCamera("b", new Vector3(0, 0, -5), scene);
                const postProcess = new PassPostProcess("pass a", 1, a);
                postProcess._prePassEffectConfiguration = { name: "reads depth", texturesRequired: [Constants.PREPASS_DEPTH_TEXTURE_TYPE], enabled: true };
                if (output) {
                    b.outputRenderTarget = new RenderTargetTexture("output b", 16, scene);
                }
                // a render target rendered before the cameras (it leaves the canvas bound)
                const target = new RenderTargetTexture("target", 16, scene);
                target.renderList = [CreateBox("wall", { size: 1 }, scene)];
                scene.customRenderTargets.push(target);
                CreateBox("box", { size: 1 }, scene);
                scene.activeCameras = [a, b];
                const prePassRenderer = scene.enablePrePassRenderer()!;
                // (the materials compile)
                await scene.whenReadyAsync();
                scene.render();
                scene.render();
                expect(prePassRenderer.defaultRT.enabled).toBe(true);

                change(b);
                // what is bound when the scene clears, and when the first camera draws
                const clears: unknown[] = [];
                const draws: unknown[] = [];
                const clear = engine.clear;
                vi.spyOn(engine, "clear").mockImplementation((...args) => {
                    clears.push(engine._currentRenderTarget);
                    clear.call(engine, ...args);
                });
                const drawElementsType = engine.drawElementsType;
                vi.spyOn(engine, "drawElementsType").mockImplementation((...args) => {
                    draws.push(engine._currentRenderTarget);
                    drawElementsType.call(engine, ...args);
                });
                let renderTargetsDone = false;
                scene.onAfterRenderTargetsRenderObservable.addOnce(() => {
                    renderTargetsDone = true;
                    clears.length = 0;
                    draws.length = 0;
                });
                let cameraClears: unknown[] = [];
                let cameraDraws: unknown[] = [];
                scene.onAfterCameraRenderObservable.addOnce(() => {
                    cameraClears = clears.slice();
                    cameraDraws = draws.slice();
                });
                scene.render();

                expect(renderTargetsDone).toBe(true);
                expect(prePassRenderer.defaultRT.enabled).toBe(false);
                const expected = output ? b.outputRenderTarget!.renderTarget : null;
                expect(cameraClears.length).toBeGreaterThan(0);
                expect(cameraClears[0]).toBe(expected);
                expect(cameraDraws.length).toBeGreaterThan(0);
                expect(cameraDraws[0]).toBe(expected);
            });
        }
    }

    it("is not set up again by an update of the prepass while a camera renders (an eye of a rig is then the active camera)", () => {
        const head = new FreeCamera("head", new Vector3(0, 0, -5), scene);
        head.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.06 });
        scene.activeCamera = head;
        const prePassRenderer = scene.enablePrePassRenderer()!;
        scene.render();
        const markAsDirty = vi.spyOn(prePassRenderer, "markAsDirty");
        // (as the post-processing of the eyes of a camera rendering both eyes at once updates it, in the frame)
        const activeCameras: string[] = [];
        scene.onBeforeCameraRenderObservable.add(() => {
            activeCameras.push(scene.activeCamera!.name);
            prePassRenderer.update();
        });

        for (let frame = 0; frame < 4; frame++) {
            scene.render();
        }

        expect(activeCameras.slice(0, 3)).toEqual(["head", head.rigCameras[0].name, head.rigCameras[1].name]);
        expect(markAsDirty).not.toHaveBeenCalled();
    });

    // Suspending the prepass for a camera makes every material prepare its prepass defines again. A camera that never renders both eyes
    // at once has no multiview state at all (undefined, not false): it must not count as a change on each of its frames.
    it.each([
        ["one camera", 1],
        ["two active cameras", 2],
    ])("leaves the materials alone on the frames of single view cameras: %s", (_name, cameraCount) => {
        const cameras = Array.from({ length: cameraCount }, (_unused, index) => new FreeCamera("camera" + index, new Vector3(0, 0, -5), scene));
        if (cameraCount > 1) {
            scene.activeCameras = cameras;
        } else {
            scene.activeCamera = cameras[0];
        }
        CreateBox("box", { size: 1 }, scene);
        const prePassRenderer = scene.enablePrePassRenderer()!;
        expect(cameras[0]._renderingMultiview).toBeFalsy();
        // the first frames set the prepass up and settle the active camera and default material
        scene.render();
        scene.render();
        const markAllMaterialsDirty = vi.spyOn(prePassRenderer as unknown as { _markAllMaterialsAsPrePassDirty: () => void }, "_markAllMaterialsAsPrePassDirty");
        const markMaterialsDirty = vi.spyOn(scene, "markAllMaterialsAsDirty");

        for (let frame = 0; frame < 3; frame++) {
            scene.render();
        }

        expect(markAllMaterialsDirty).not.toHaveBeenCalled();
        expect(markMaterialsDirty).not.toHaveBeenCalledWith(Constants.MATERIAL_PrePassDirtyFlag);
    });
});
