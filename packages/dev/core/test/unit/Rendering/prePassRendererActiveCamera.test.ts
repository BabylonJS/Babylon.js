import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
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
});
