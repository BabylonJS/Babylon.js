import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "core/Cameras/RigModes/stereoscopicRigMode";
import { AnaglyphFreeCamera } from "core/Cameras/Stereoscopic/anaglyphFreeCamera";
import { type PostProcess } from "core/PostProcesses/postProcess";
import "core/Shaders/anaglyph.fragment";
import "core/Shaders/pass.fragment";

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

    // An anaglyph rig: the left eye ends with a pass (its passthrough), whose output the anaglyph of the right eye samples. The left eye is
    // intermediate (its view stays in the input of its pass, nothing is drawn) only when its pass is the only post-process of its chain.
    it.each([
        ["no post-process", { camera: false, left: false, right: false }, true],
        ["a post-process of the camera", { camera: true, left: false, right: false }, false],
        ["a post-process of the left eye only", { camera: false, left: true, right: false }, false],
        ["a post-process of the right eye only", { camera: false, left: false, right: true }, true],
        ["post-processes of the camera and of the left eye", { camera: true, left: true, right: false }, false],
    ])("runs the post-processes of the left eye of an anaglyph rig before its passthrough, with %s", async (_name, attached, intermediate) => {
        const camera = new AnaglyphFreeCamera("anaglyph", new Vector3(0, 0, -5), 0.0637, scene);
        scene.activeCamera = camera;
        const [left, right] = camera.rigCameras;
        const passthrough = left._rigPostProcess!;
        const anaglyph = right._rigPostProcess!;
        const ofCamera = attached.camera ? new PassPostProcess("ofCamera", 1, camera) : null;
        // attached to an eye after its rig post-process: it runs before it
        const ofLeft = attached.left ? new PassPostProcess("ofLeft", 1, left) : null;
        const ofRight = attached.right ? new PassPostProcess("ofRight", 1, right) : null;

        const chain = (eye: typeof left) => eye._postProcesses.filter((postProcess) => !!postProcess).map((postProcess) => postProcess!.name);
        const names = (...postProcesses: (PostProcess | null)[]) => postProcesses.filter((postProcess) => !!postProcess).map((postProcess) => postProcess!.name);
        expect(chain(left)).toEqual(names(ofCamera, ofLeft, passthrough));
        expect(chain(right)).toEqual(names(ofCamera, ofRight, anaglyph));
        expect(left.isIntermediate).toBe(intermediate);

        // the left eye draws its chain (its pass included) unless it is intermediate, before the right eye samples the output of its pass
        const frames: { camera: string; doNotPresent: boolean }[] = [];
        const finalizeFrame = scene.postProcessManager._finalizeFrame.bind(scene.postProcessManager);
        vi.spyOn(scene.postProcessManager, "_finalizeFrame").mockImplementation((...args) => {
            frames.push({ camera: scene.activeCamera!.name, doNotPresent: !!args[0] });
            return finalizeFrame(...args);
        });
        await scene.whenReadyAsync();
        scene.render();
        expect(frames).toEqual([
            { camera: left.name, doNotPresent: intermediate },
            { camera: right.name, doNotPresent: false },
        ]);
    });
});
