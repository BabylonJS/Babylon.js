import { FreeCamera } from "core/Cameras/freeCamera";
import { Camera } from "core/Cameras/camera";
import { NullEngine } from "core/Engines/nullEngine";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Rendering/prePassRendererSceneComponent";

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
        scene.dispose();
        engine.dispose();
    });

    it("updates what it renders when another camera becomes active", () => {
        const page = new FreeCamera("page", new Vector3(0, 0, -5), scene);
        const xr = new FreeCamera("xr", new Vector3(0, 0, -5), scene);
        scene.activeCamera = page;
        const prePassRenderer = scene.enablePrePassRenderer()!;
        const markAsDirty = vi.spyOn(prePassRenderer, "markAsDirty");

        scene.activeCamera = xr;

        expect(markAsDirty).toHaveBeenCalledTimes(1);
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
        const first = new FreeCamera("first", new Vector3(0, 0, -5), scene);
        const second = new FreeCamera("second", new Vector3(0, 0, -5), scene);
        const xr = new FreeCamera("xr", new Vector3(0, 0, -5), scene);
        scene.activeCameras = [first, second];
        const prePassRenderer = scene.enablePrePassRenderer()!;
        scene.render();
        const markAsDirty = vi.spyOn(prePassRenderer, "markAsDirty");

        scene.activeCameras = [xr, second];
        scene.render();
        scene.render();

        expect(markAsDirty).toHaveBeenCalledTimes(1);
    });

    it("is set up again when the active camera changes, then settles, with a render target rendering from a camera of its own", () => {
        const main = new FreeCamera("main", new Vector3(0, 0, -5), scene);
        const xr = new FreeCamera("xr", new Vector3(0, 0, -5), scene);
        scene.activeCamera = main;
        const target = new RenderTargetTexture("target", 16, scene);
        target.activeCamera = new FreeCamera("other", new Vector3(0, 0, -5), scene);
        scene.customRenderTargets.push(target);
        const prePassRenderer = scene.enablePrePassRenderer()!;
        scene.render();
        const markAsDirty = vi.spyOn(prePassRenderer, "markAsDirty");

        scene.activeCamera = xr;
        expect(markAsDirty).toHaveBeenCalledTimes(1);
        // (a setup done while the render target's camera is active is done again for the camera of the scene)
        scene.render();
        scene.render();
        markAsDirty.mockClear();
        for (let frame = 0; frame < 4; frame++) {
            scene.render();
        }

        expect(markAsDirty).not.toHaveBeenCalled();
    });
});
