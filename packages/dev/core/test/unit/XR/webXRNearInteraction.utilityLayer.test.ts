import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SubMesh } from "core/Meshes/subMesh";
// The sphere pick projects the fingertip onto the triangles of each mesh: SubMesh.projectToRef, which needs the mesh to have a material
import "core/Meshes/subMesh.project";
import "core/Materials/standardMaterial";
import { Observable } from "core/Misc/observable";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { WebXRNearControllerMode, WebXRNearInteraction } from "core/XR/features/WebXRNearInteraction";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";

// Near picking looks for utility content in the layer that exists; only what renders into the default layer creates it.
describe("WebXRNearInteraction and the default utility layer", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        UtilityLayerRenderer._DefaultUtilityLayer = null;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        UtilityLayerRenderer._DefaultUtilityLayer?.dispose();
        UtilityLayerRenderer._DefaultUtilityLayer = null;
        scene.dispose();
        engine.dispose();
    });

    // A feature with one motion controller, as attaching it sets it up, and the scenes each frame picks in.
    function prepareFrame(useUtilityLayer: boolean, customUtilityLayerScene?: Scene, realPicking = false) {
        const feature = new WebXRNearInteraction(sessionManager, {
            xrInput: { controllers: [], xrCamera: {} } as any,
            useUtilityLayer,
            customUtilityLayerScene,
            enableNearInteractionOnAllControllers: true,
            nearInteractionControllerMode: WebXRNearControllerMode.CENTERED_ON_CONTROLLER,
        });
        const controllerData: any = {
            xrController: {
                uniqueId: "right",
                inputSource: { handedness: "right", gamepad: {} },
                pointer: { position: new Vector3(0, 1, 0), rotationQuaternion: Quaternion.Identity() },
            },
            id: 200,
            pick: null,
            stalePick: null,
            meshUnderPointer: null,
            grabRay: new Ray(Vector3.Zero(), Vector3.Forward()),
            touchCollisionMesh: { position: new Vector3() },
            pickedPointVisualCue: { position: new Vector3(), isVisible: false },
            grabInteraction: false,
            hoverInteraction: false,
            nearInteraction: false,
        };
        (feature as any)._controllers.right = controllerData;
        vi.spyOn(feature as any, "_handleTransitionAnimation").mockImplementation(() => {});
        const pickWithSphere = vi.spyOn(feature as any, "_pickWithSphere");
        if (!realPicking) {
            pickWithSphere.mockReturnValue(null);
        }
        // Runs a frame and returns the scenes it picked in, in order
        const frame = () => {
            pickWithSphere.mockClear();
            (feature as any)._onXRFrame({});
            return pickWithSphere.mock.calls.map((call) => call[2] as Scene);
        };
        // The same, with every pick returning what `pick` makes
        frame.withPicks = (pick: () => PickingInfo) => {
            pickWithSphere.mockImplementation(pick);
            try {
                return frame();
            } finally {
                pickWithSphere.mockReturnValue(null);
            }
        };
        frame.controllerData = controllerData;
        frame.feature = feature;
        // The number of picks made so far in the frame that is running
        frame.picks = () => pickWithSphere.mock.calls.length;
        return frame;
    }

    it("picks the scene without creating a utility layer, and includes one created between frames", () => {
        const frame = prepareFrame(true);
        expect(frame()).toEqual([scene]);
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();

        const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
        expect(frame()).toEqual([layer.utilityLayerScene, scene]);
    });

    // What GUI3DManager.dispose() does on a live XR scene: the next frames must not bring an empty overlay back.
    it("does not create a replacement utility layer once the default one is disposed", () => {
        const frame = prepareFrame(true);
        const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
        expect(frame()).toEqual([layer.utilityLayerScene, scene]);
        const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");

        layer.dispose();
        for (let i = 0; i < 3; i++) {
            expect(frame()).toEqual([scene]);
        }

        expect(created).not.toHaveBeenCalled();
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
    });

    it("picks the custom utility scene instead of the default", () => {
        const customScene = new Scene(engine);
        try {
            UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            expect(prepareFrame(true, customScene)()).toEqual([customScene, scene]);
        } finally {
            customScene.dispose();
        }
    });

    it("does not pick a utility scene when the feature does not use the utility layer", () => {
        UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
        expect(prepareFrame(false)()).toEqual([scene]);
    });

    // The touch pass runs only after a hover hit: the scenes it picks, over steady frames.
    describe("with a hover hit", () => {
        const hit = () => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedPoint = new Vector3(0, 1, 0.05);
            pick.distance = 0.05;
            return pick;
        };

        it.each([
            { name: "the default layer", useUtilityLayer: true, custom: false, expected: (layerScene: Scene, _custom: Scene) => [layerScene, scene, layerScene, scene] },
            { name: "a custom utility scene", useUtilityLayer: true, custom: true, expected: (_layerScene: Scene, custom: Scene) => [custom, scene, custom, scene] },
            { name: "no utility layer in use", useUtilityLayer: false, custom: false, expected: () => [scene, scene] },
        ])("hover then touch pick $name on every frame, creating nothing", ({ useUtilityLayer, custom, expected }) => {
            const customScene = new Scene(engine);
            try {
                const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
                const frame = prepareFrame(useUtilityLayer, custom ? customScene : undefined);
                const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");
                for (let i = 0; i < 5; i++) {
                    const scenes = frame.withPicks(hit);
                    expect(scenes).toEqual(expected(layer.utilityLayerScene, customScene));
                }
                expect(created).not.toHaveBeenCalled();
                expect(UtilityLayerRenderer._DefaultUtilityLayer).toBe(layer);
            } finally {
                customScene.dispose();
            }
        });

        it("touch picks only the scene once there is no utility layer, without creating one", () => {
            const frame = prepareFrame(true);
            for (let i = 0; i < 3; i++) {
                expect(frame.withPicks(hit)).toEqual([scene, scene]);
            }
            expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
        });
    });

    // Picking a mesh can compute its world matrix, which runs the observers of onAfterWorldMatrixUpdateObservable:
    // user code that can dispose or replace the default utility layer between the hover pass and the touch pass.
    describe("when picking runs code that changes the default utility layer", () => {
        const fingertip = new Vector3(0, 1, 0);

        function box(name: string, inScene: Scene, distance: number, size: number): AbstractMesh {
            const mesh = MeshBuilder.CreateBox(name, { size }, inScene);
            mesh.isNearPickable = true;
            mesh.position.set(fingertip.x + distance + size / 2, fingertip.y, fingertip.z);
            mesh.computeWorldMatrix(true);
            return mesh;
        }
        // Within the hover radius (0.1), out of the touch radius (0.03)
        const hoverOnly = (name: string, inScene: Scene) => box(name, inScene, 0.07, 0.02);
        const touching = (name: string, inScene: Scene) => box(name, inScene, 0.02, 0.05);
        // Moves the mesh a little: the next pick of it computes its world matrix again and notifies
        function moved(mesh: AbstractMesh): AbstractMesh {
            mesh.position.y += 0.0001;
            mesh.getScene().incrementRenderId();
            return mesh;
        }

        // Runs a frame with the real sphere picking
        function prepareRealFrame(useUtilityLayer = true) {
            const frame = prepareFrame(useUtilityLayer, undefined, true);
            const run = () => {
                run.scenes = frame();
                return frame.controllerData;
            };
            run.scenes = [] as Scene[];
            return run;
        }

        it("picks with triangle projection: distances are those of the surfaces to the fingertip", () => {
            expect((SubMesh.prototype.projectToRef as any).__isSideEffectStub).toBeUndefined();
            const near = touching("near", scene);
            hoverOnly("far", scene);
            expect(near.subMeshes[0].getMaterial()).toBeTruthy();

            const controllerData = prepareRealFrame()();

            expect(controllerData.pick.pickedMesh === near).toBe(true);
            expect(controllerData.pick.distance).toBeCloseTo(0.02, 5);
            expect(controllerData.pick.pickedPoint.x).toBeCloseTo(0.02, 5);
        });

        it("touches a mesh of the layer that replaced the default one during the hover pass, in the same frame", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const hovered = moved(hoverOnly("hovered", scene));
            let replacementMesh: AbstractMesh | undefined;
            hovered.onAfterWorldMatrixUpdateObservable.addOnce(() => {
                oldLayer.dispose();
                const replacement = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
                replacementMesh = touching("replacement", replacement.utilityLayerScene);
            });
            const frame = prepareRealFrame();

            const controllerData = frame();

            expect(replacementMesh).toBeDefined();
            expect(controllerData.hoverInteraction).toBe(true);
            expect(controllerData.nearInteraction).toBe(true);
            expect(controllerData.pick.pickedMesh === replacementMesh).toBe(true);
            // The fingertip projected onto the near face of the replacement mesh, not coordinates left over from another pick
            expect(controllerData.pick.pickedPoint.x).toBeCloseTo(0.02, 5);
            expect(controllerData.pick.pickedPoint.y).toBeCloseTo(1, 5);
            expect(controllerData.pick.distance).toBeCloseTo(0.02, 5);
            expect(frame.scenes).toEqual([oldLayer.utilityLayerScene, scene, replacementMesh!.getScene(), scene]);
        });

        it("touches a mesh of the layer created during the hover pass, in the same frame", () => {
            const hovered = moved(hoverOnly("hovered", scene));
            let createdMesh: AbstractMesh | undefined;
            hovered.onAfterWorldMatrixUpdateObservable.addOnce(() => {
                createdMesh = touching("created", UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene);
            });

            const controllerData = prepareRealFrame()();

            expect(controllerData.nearInteraction).toBe(true);
            expect(controllerData.pick.pickedMesh === createdMesh).toBe(true);
        });

        it("does not touch pick the layer disposed during the hover pass, and does not create one", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            touching("utility", oldLayer.utilityLayerScene);
            const hovered = moved(hoverOnly("hovered", scene));
            hovered.onAfterWorldMatrixUpdateObservable.addOnce(() => oldLayer.dispose());
            const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");
            const frame = prepareRealFrame();

            const controllerData = frame();

            expect(frame.scenes).toEqual([oldLayer.utilityLayerScene, scene, scene]);
            expect(controllerData.pick.pickedMesh === hovered).toBe(true);
            expect(controllerData.nearInteraction).toBe(false);
            expect(created).not.toHaveBeenCalled();
            expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
        });

        it("does not report a utility mesh whose layer was disposed by its own hover pick", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const utilityMesh = moved(touching("utility", oldLayer.utilityLayerScene));
            utilityMesh.onAfterWorldMatrixUpdateObservable.addOnce(() => oldLayer.dispose());

            const controllerData = prepareRealFrame()();

            expect(utilityMesh.isDisposed()).toBe(true);
            expect(controllerData.pick).toBeNull();
            expect(controllerData.meshUnderPointer).toBeNull();
            expect(controllerData.hoverInteraction).toBe(false);
            expect(controllerData.nearInteraction).toBe(false);
        });

        // The utility hits are closer to the fingertip (0.02) than the scene's hover hit (0.07): the hover and touch picks select them,
        // then the touch pass disposes them. The scene's hover hit, found before, is what is left under the fingertip.
        it("keeps the scene's hover pick when the closer utility hit is disposed during the touch pass", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            // Picked in this order: the hover pick of `trigger` moves `late`, whose world matrix is then computed by its touch pick,
            // after the touch pick of `first` has hit
            const first = touching("first", oldLayer.utilityLayerScene);
            const late = touching("late", oldLayer.utilityLayerScene);
            const trigger = moved(touching("trigger", oldLayer.utilityLayerScene));
            trigger.onAfterWorldMatrixUpdateObservable.addOnce(() => {
                moved(late);
                late.onAfterWorldMatrixUpdateObservable.addOnce(() => oldLayer.dispose());
            });
            const hovered = hoverOnly("hovered", scene);
            const frame = prepareRealFrame();

            const controllerData = frame();

            expect(first.isDisposed()).toBe(true);
            expect(controllerData.pick.pickedMesh === hovered).toBe(true);
            expect(controllerData.pick.distance).toBeGreaterThan(0.06);
            expect(controllerData.meshUnderPointer === hovered).toBe(true);
            expect(controllerData.hoverInteraction).toBe(true);
            expect(controllerData.nearInteraction).toBe(false);
            // The hits already found are used: nothing is picked a second time
            expect(frame.scenes).toEqual([oldLayer.utilityLayerScene, scene, oldLayer.utilityLayerScene, scene]);
        });

        it("keeps the scene's hover pick when the closer utility hit is disposed by the scene's hover pick", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const utilityMesh = touching("utility", oldLayer.utilityLayerScene);
            const hovered = moved(hoverOnly("hovered", scene));
            hovered.onAfterWorldMatrixUpdateObservable.addOnce(() => oldLayer.dispose());
            const frame = prepareRealFrame();

            const controllerData = frame();

            expect(utilityMesh.isDisposed()).toBe(true);
            expect(controllerData.pick.pickedMesh === hovered).toBe(true);
            expect(controllerData.hoverInteraction).toBe(true);
            expect(controllerData.nearInteraction).toBe(false);
        });

        it("keeps the scene's touch pick when the closer touch hit is a mesh disposed during the touch pass", () => {
            const customScene = new Scene(engine);
            try {
                // A custom utility scene that stays alive: one of its meshes is disposed by the scene's touch pick, after it was hit
                const closer = box("closer", customScene, 0.01, 0.05);
                const touched = moved(touching("touched", scene));
                const frame = prepareFrame(true, customScene, true);
                // The scene's touch pick is the fourth pick of the frame: its world matrix update disposes `closer`, hit by the third
                touched.onAfterWorldMatrixUpdateObservable.add(() => {
                    if (frame.picks() === 4) {
                        closer.dispose();
                    } else {
                        moved(touched);
                    }
                });

                const scenes = frame();
                const controllerData = frame.controllerData;

                expect(closer.isDisposed()).toBe(true);
                expect(controllerData.pick.pickedMesh === touched).toBe(true);
                expect(controllerData.hoverInteraction).toBe(true);
                expect(controllerData.nearInteraction).toBe(true);
                expect(scenes).toEqual([customScene, scene, customScene, scene]);
            } finally {
                customScene.dispose();
            }
        });

        it("reports nothing when the only hover and touch picks were in the utility layer disposed during the touch pass", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const late = touching("late", oldLayer.utilityLayerScene);
            const trigger = moved(touching("trigger", oldLayer.utilityLayerScene));
            trigger.onAfterWorldMatrixUpdateObservable.addOnce(() => {
                moved(late);
                late.onAfterWorldMatrixUpdateObservable.addOnce(() => oldLayer.dispose());
            });

            const controllerData = prepareRealFrame()();

            expect(late.isDisposed()).toBe(true);
            expect(controllerData.pick).toBeNull();
            expect(controllerData.hoverInteraction).toBe(false);
            expect(controllerData.nearInteraction).toBe(false);
        });

        // The pointer events of the controller, as its frame observer sends them after each frame's picks
        function preparePointerEvents(useUtilityLayer = true) {
            const frame = prepareFrame(useUtilityLayer, undefined, true);
            const controllerData = frame.controllerData;
            controllerData.xrController.onMotionControllerInitObservable = new Observable();
            controllerData.nearInteractionTargetMesh = null;
            controllerData.downTriggered = false;
            (frame.feature as any)._attachNearInteractionMode(controllerData.xrController);
            const events: string[] = [];
            const record = (type: string) => (pick: any) => {
                events.push(type + " " + (pick?.pickedMesh?.name ?? "nothing"));
                return scene;
            };
            vi.spyOn(scene, "simulatePointerMove").mockImplementation(record("move"));
            vi.spyOn(scene, "simulatePointerDown").mockImplementation(record("down"));
            vi.spyOn(scene, "simulatePointerUp").mockImplementation(record("up"));
            // Runs a frame and returns the events it sent
            return () => {
                events.length = 0;
                frame();
                sessionManager.onXRFrameObservable.notifyObservers({} as any);
                return events.slice();
            };
        }

        // A pointer that is down gets its pointer up before another pointer down: the mesh that was touched is told the touch is over,
        // and what is under the fingertip now is pressed without the user having to pull away first.
        it("ends the touch of a mesh disposed with its layer before the replacement layer's mesh under the fingertip gets its pointer down", () => {
            const oldLayer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            touching("A", oldLayer.utilityLayerScene);
            const hovered = hoverOnly("hovered", scene);
            const frame = preparePointerEvents();

            expect(frame()).toEqual(["move A", "down A"]);
            expect(frame()).toEqual(["move A"]);

            let b: AbstractMesh | undefined;
            moved(hovered).onAfterWorldMatrixUpdateObservable.addOnce(() => {
                oldLayer.dispose();
                b = touching("B", UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene).utilityLayerScene);
            });
            expect(frame()).toEqual(["up A", "move B", "down B"]);
            expect(frame()).toEqual(["move B"]);

            // Pulling away from B ends its touch, once
            b!.isNearPickable = false;
            expect(frame()).toEqual(["move hovered", "up B"]);
            expect(frame()).toEqual(["move hovered"]);
        });

        it.each([
            { name: "another mesh of the scene", other: true, expected: ["up A", "move B", "down B"] },
            { name: "nothing", other: false, expected: ["up A"] },
        ])("ends the touch of a mesh disposed between frames, once, with $name under the fingertip", ({ other, expected }) => {
            const a = touching("A", scene);
            const frame = preparePointerEvents(false);
            expect(frame()).toEqual(["move A", "down A"]);

            a.dispose();
            if (other) {
                touching("B", scene);
            }
            expect(frame().filter((event) => event !== "move nothing")).toEqual(expected);
            expect(frame().filter((event) => event !== "move nothing")).toEqual(other ? ["move B"] : []);
        });

        it("sends one pointer down and no pointer up while the same mesh stays touched", () => {
            const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const a = touching("A", layer.utilityLayerScene);
            const isDisposed = vi.spyOn(a, "isDisposed");
            const frame = preparePointerEvents();
            expect(frame()).toEqual(["move A", "down A"]);
            isDisposed.mockClear();
            for (let i = 0; i < 5; i++) {
                expect(frame()).toEqual(["move A"]);
            }
            // Per frame: the check of the frame's pick and the check of the touched mesh, nothing else
            expect(isDisposed).toHaveBeenCalledTimes(10);
        });

        it("touches a mesh of a layer that is left alone on every frame (no change without the scenario)", () => {
            const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const utilityMesh = touching("utility", layer.utilityLayerScene);
            hoverOnly("hovered", scene);
            const frame = prepareRealFrame();
            for (let i = 0; i < 3; i++) {
                const controllerData = frame();
                expect(controllerData.nearInteraction).toBe(true);
                expect(controllerData.pick.pickedMesh === utilityMesh).toBe(true);
                expect(frame.scenes).toEqual([layer.utilityLayerScene, scene, layer.utilityLayerScene, scene]);
            }
        });

        it("ignores a default layer created during the hover pass when the feature does not use the utility layer", () => {
            const hovered = moved(hoverOnly("hovered", scene));
            hovered.onAfterWorldMatrixUpdateObservable.addOnce(() => {
                touching("created", UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene);
            });
            const frame = prepareRealFrame(false);

            const controllerData = frame();

            expect(frame.scenes).toEqual([scene, scene]);
            expect(controllerData.pick.pickedMesh === hovered).toBe(true);
            expect(controllerData.nearInteraction).toBe(false);
        });
    });
});
