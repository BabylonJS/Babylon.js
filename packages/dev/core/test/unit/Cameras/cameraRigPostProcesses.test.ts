import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Cameras/RigModes/stereoscopicRigMode";

describe("Post-processes of the rig cameras", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("keeps the post-processes of the camera, and gives them to the new rig cameras, when the rig mode changes", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        const postProcess = new PassPostProcess("pass", 1, camera);
        const dispose = vi.spyOn(postProcess, "dispose");
        camera.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
        const previousRigCameras = camera.rigCameras.slice();
        for (const rigCamera of previousRigCameras) {
            expect(rigCamera._postProcesses).toEqual([postProcess]);
        }

        camera.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_OVERUNDER, { interaxialDistance: 0.0637 });

        expect(dispose).not.toHaveBeenCalled();
        expect(previousRigCameras.every((rigCamera) => rigCamera.isDisposed())).toBe(true);
        expect(camera._postProcesses).toEqual([postProcess]);
        expect(camera.rigCameras.length).toBe(2);
        for (const rigCamera of camera.rigCameras) {
            expect(rigCamera._postProcesses).toEqual([postProcess]);
        }

        camera.setCameraRigMode(Camera.RIG_MODE_NONE, {});

        expect(dispose).not.toHaveBeenCalled();
        expect(camera._postProcesses).toEqual([postProcess]);
    });

    it("disposes a post-process attached to a rig camera itself with the rig camera, and keeps it when the camera attaches another one", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        const shared = new PassPostProcess("shared", 1, camera);
        camera.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
        const [left] = camera.rigCameras;
        const own = new PassPostProcess("own", 1, left);
        const disposeShared = vi.spyOn(shared, "dispose");
        const disposeOwn = vi.spyOn(own, "dispose");

        const added = new PassPostProcess("added", 1, camera);
        expect(left._postProcesses).toEqual([shared, added, own]);

        camera.setCameraRigMode(Camera.RIG_MODE_NONE, {});

        expect(disposeOwn).toHaveBeenCalled();
        expect(disposeShared).not.toHaveBeenCalled();
        expect(camera._postProcesses).toEqual([shared, added]);
    });
});
