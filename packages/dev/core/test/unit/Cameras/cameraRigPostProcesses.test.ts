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

    // A reusable post-process can run several times in a chain. A rig camera tells the post-processes its parent gave it from the ones
    // attached to it by occurrence: one its parent gave can be attached again to one eye, which then runs it once more than the other.
    type Rig = { camera: Camera; left: Camera; right: Camera; reusable: PostProcess; other: PostProcess; single: PostProcess };
    const Occurrences: { name: string; steps: (rig: Rig) => void; left: string[]; right: string[] }[] = [
        {
            name: "given by the camera, then attached again to the right eye",
            steps: ({ camera, right, reusable }) => {
                camera.attachPostProcess(reusable);
                right.attachPostProcess(reusable);
            },
            left: ["reusable"],
            right: ["reusable", "reusable"],
        },
        {
            name: "attached to the right eye, then given by the camera",
            steps: ({ camera, right, reusable }) => {
                right.attachPostProcess(reusable);
                camera.attachPostProcess(reusable);
            },
            left: ["reusable"],
            right: ["reusable", "reusable"],
        },
        {
            name: "given by the camera and attached again to the right eye, before the camera attaches another one",
            steps: ({ camera, right, reusable, other }) => {
                camera.attachPostProcess(reusable);
                right.attachPostProcess(reusable);
                camera.attachPostProcess(other);
            },
            left: ["reusable", "other"],
            right: ["reusable", "other", "reusable"],
        },
        {
            name: "given twice by the camera, and attached again to the right eye",
            steps: ({ camera, right, reusable }) => {
                camera.attachPostProcess(reusable);
                camera.attachPostProcess(reusable);
                right.attachPostProcess(reusable);
            },
            left: ["reusable", "reusable"],
            right: ["reusable", "reusable", "reusable"],
        },
        {
            name: "attached twice to the right eye only",
            steps: ({ right, reusable }) => {
                right.attachPostProcess(reusable);
                right.attachPostProcess(reusable);
            },
            left: [],
            right: ["reusable", "reusable"],
        },
        {
            name: "attached again to the right eye, then detached from it once",
            steps: ({ camera, right, reusable, other }) => {
                camera.attachPostProcess(reusable);
                right.attachPostProcess(reusable);
                right.detachPostProcess(reusable);
                camera.attachPostProcess(other);
            },
            left: ["reusable", "other"],
            right: ["reusable", "other"],
        },
        {
            name: "attached again to the right eye, then detached from the camera",
            steps: ({ camera, right, reusable }) => {
                camera.attachPostProcess(reusable);
                right.attachPostProcess(reusable);
                camera.detachPostProcess(reusable);
            },
            left: [],
            right: ["reusable"],
        },
        {
            name: "not reusable: attached to the right eye, then given by the camera, it runs once",
            steps: ({ camera, right, single }) => {
                right.attachPostProcess(single);
                camera.attachPostProcess(single);
            },
            left: ["single"],
            right: ["single"],
        },
    ];
    const Rigs: [string, (scene: Scene) => Camera][] = [
        [
            "a side by side rig",
            (scene) => {
                const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
                camera.setCameraRigMode(Camera.RIG_MODE_STEREOSCOPIC_SIDEBYSIDE_PARALLEL, { interaxialDistance: 0.0637 });
                return camera;
            },
        ],
        ["an anaglyph rig (the eyes end with their rig post-process)", (scene) => new AnaglyphFreeCamera("anaglyph", new Vector3(0, 0, -5), 0.0637, scene)],
    ];

    for (const [rigName, createRig] of Rigs) {
        const createRigWithPostProcesses = (): Rig => {
            const camera = createRig(scene);
            scene.activeCamera = camera;
            const [left, right] = camera.rigCameras;
            return {
                camera,
                left,
                right,
                reusable: new PassPostProcess("reusable", 1, null, undefined, engine, true),
                other: new PassPostProcess("other", 1, null, undefined, engine),
                single: new PassPostProcess("single", 1, null, undefined, engine),
            };
        };
        // the chain of an eye, without holes and without its rig post-process
        const chain = (eye: Camera) => eye._postProcesses.filter((postProcess) => !!postProcess && postProcess !== eye._rigPostProcess).map((postProcess) => postProcess!.name);

        for (const { name, steps, left, right } of Occurrences) {
            it(`runs a post-process as many times as it is given and attached, on ${rigName}: ${name}`, async () => {
                const rig = createRigWithPostProcesses();

                steps(rig);

                expect(chain(rig.left)).toEqual(left);
                expect(chain(rig.right)).toEqual(right);
                // the rig post-process still ends the chain
                for (const eye of [rig.left, rig.right]) {
                    if (eye._rigPostProcess) {
                        expect(eye._postProcesses[eye._postProcesses.length - 1]).toBe(eye._rigPostProcess);
                    }
                }

                // each eye applies the reusable post-process once for each of its occurrences
                const applied: Record<string, number> = {};
                rig.reusable.onApplyObservable.add(() => {
                    const eye = scene.activeCamera!.name;
                    applied[eye] = (applied[eye] ?? 0) + 1;
                });
                await scene.whenReadyAsync();
                // (the scene waits for the post-processes of its camera, not for the ones attached to an eye only)
                await vi.waitFor(() => expect(rig.reusable.isReady()).toBe(true));
                scene.render();
                const count = (names: string[]) => names.filter((postProcess) => postProcess === "reusable").length;
                expect(applied[rig.left.name] ?? 0).toBe(count(left));
                expect(applied[rig.right.name] ?? 0).toBe(count(right));
            });
        }

        if (rigName !== "a side by side rig") {
            continue;
        }

        it(`keeps a reusable post-process the camera still uses when an eye it was attached to again is disposed, on ${rigName}`, () => {
            const rig = createRigWithPostProcesses();
            rig.camera.attachPostProcess(rig.reusable);
            rig.right.attachPostProcess(rig.reusable);
            const own = new PassPostProcess("own", 1, rig.right);
            const disposeReusable = vi.spyOn(rig.reusable, "dispose");
            const disposeOwn = vi.spyOn(own, "dispose");

            rig.camera.setCameraRigMode(Camera.RIG_MODE_NONE, {});

            expect(disposeOwn).toHaveBeenCalled();
            expect(disposeReusable).not.toHaveBeenCalled();
            expect(rig.camera._postProcesses).toEqual([rig.reusable]);
        });

        it(`disposes a reusable post-process attached to an eye only with the eye, on ${rigName}`, () => {
            const rig = createRigWithPostProcesses();
            rig.right.attachPostProcess(rig.reusable);
            rig.right.attachPostProcess(rig.reusable);
            const disposeReusable = vi.spyOn(rig.reusable, "dispose");

            rig.camera.setCameraRigMode(Camera.RIG_MODE_NONE, {});

            expect(disposeReusable).toHaveBeenCalledTimes(1);
        });
    }
});
