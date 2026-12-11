/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ActionManager } from "core/Actions/actionManager";
import { ExecuteCodeAction } from "core/Actions/directActions";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Ray } from "core/Culling/ray";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
// The sprite renderer imports its shaders when it is created: loaded here, they are not loaded after a test that creates one ends
import "core/Shaders/sprites.vertex";
import "core/Shaders/sprites.fragment";
import { NullEngine } from "core/Engines/nullEngine";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SubMesh } from "core/Meshes/subMesh";
// The sphere pick projects the fingertip onto the triangles of each mesh: SubMesh.projectToRef, which needs the mesh to have a material
import "core/Meshes/subMesh.project";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { PointerEventTypes } from "core/Events/pointerEvents";
import { Observable } from "core/Misc/observable";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { type IWebXRNearInteractionOptions, WebXRNearControllerMode, WebXRNearInteraction } from "core/XR/features/WebXRNearInteraction";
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
            vi.spyOn(scene._inputManager, "_simulatePointerMove").mockImplementation(record("move"));
            vi.spyOn(scene._inputManager, "_simulatePointerDown").mockImplementation((pick: any, _init, _owner, onPressCreated) => {
                const press = {};
                onPressCreated?.(press);
                record("down")(pick);
                return press;
            });
            vi.spyOn(scene, "simulatePointerUp").mockImplementation(record("up"));
            // A release that ends a press without completing it: no picking, no click
            vi.spyOn(scene._inputManager, "_simulatePointerCancel").mockImplementation((pick: any) => {
                events.push("up " + (pick?.pickedMesh?.name ?? "nothing") + " canceled");
            });
            // Runs a frame and returns the events it sent
            return () => {
                events.length = 0;
                frame();
                sessionManager.onXRFrameObservable.notifyObservers({} as any);
                return events.slice();
            };
        }

        // A pointer that is down gets its pointer up before another pointer down: the press of the disposed mesh ends with a pointer up that targets no mesh,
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
            expect(frame()).toEqual(["up nothing canceled", "move B", "down B"]);
            expect(frame()).toEqual(["move B"]);

            // Pulling away from B ends its touch, once
            b!.isNearPickable = false;
            expect(frame()).toEqual(["move hovered", "up B"]);
            expect(frame()).toEqual(["move hovered"]);
        });

        it.each([
            { name: "another mesh of the scene", other: true, expected: ["up nothing canceled", "move B", "down B"] },
            { name: "nothing", other: false, expected: ["up nothing canceled"] },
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

        it("ends the press of a disposed mesh without targeting the mesh the fingertip moved onto before it was disposed", () => {
            const a = touching("A", scene);
            const frame = preparePointerEvents(false);
            expect(frame()).toEqual(["move A", "down A"]);

            // The fingertip slides onto B without leaving touch range: A still owns the press
            a.isNearPickable = false;
            touching("B", scene);
            expect(frame()).toEqual(["move B"]);

            // B never got a pointer down, so it must not get the pointer up of A's press
            a.dispose();
            expect(frame()).toEqual(["up nothing canceled", "move B", "down B"]);
            expect(frame()).toEqual(["move B"]);
        });

        // A pointer observer of the app, added now (after the observers already there): the near pointer events it sees, in order.
        // A pointer up that ends a press without completing it (no picking, no click) is marked "canceled".
        function recordPointerEvents(withPointerId = false): string[] {
            const names: { [type: number]: string } = { [PointerEventTypes.POINTERDOWN]: "down", [PointerEventTypes.POINTERUP]: "up", [PointerEventTypes.POINTERMOVE]: "move" };
            const events: string[] = [];
            scene.onPointerObservable.add((pointerInfo) => {
                const event = pointerInfo.event as IPointerEvent;
                if (names[pointerInfo.type] && event.pointerType === "xr-near") {
                    events.push(
                        (withPointerId ? event.pointerId + " " : "") +
                            names[pointerInfo.type] +
                            " " +
                            (pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing") +
                            (event._pressCanceled ? " canceled" : "")
                    );
                }
            });
            return events;
        }

        // A feature attached as the features manager attaches it, with one tracked-pointer controller, sending real pointer events
        // With `hand`, a tracked hand instead: its index fingertip is the touch point, and its pinch sends the session's select events
        // `options` adds to or overrides the feature's options
        function prepareAttachedFeature(hand = false, options: Partial<IWebXRNearInteractionOptions> = {}) {
            const inputSource: any = hand
                ? { handedness: "right", targetRayMode: "tracked-pointer", hand: new Map([["index-finger-tip", {}]]) }
                : { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} };
            const sessionListeners: { [type: string]: (event: any) => void } = {};
            if (hand) {
                sessionManager.session = {
                    addEventListener: (type: string, listener: (event: any) => void) => (sessionListeners[type] = listener),
                    removeEventListener: (type: string) => delete sessionListeners[type],
                } as any;
            }
            const xrFrame: any = {
                getJointPose: () => ({ transform: { position: { x: fingertip.x, y: fingertip.y, z: fingertip.z }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }),
            };
            const xrController: any = {
                uniqueId: "right",
                inputSource,
                pointer: { position: fingertip.clone(), rotationQuaternion: Quaternion.Identity() },
                onMotionControllerInitObservable: new Observable(),
                // The grip button, as the motion controller reports its changes during the XR frame
                motionController: { getComponent: (id: string) => (id === "grasp" ? grasp : null) },
            };
            const grasp: any = { onButtonStateChangedObservable: new Observable() };
            const xrInput: any = {
                controllers: [xrController],
                xrCamera: {},
                onControllerAddedObservable: new Observable(),
                onControllerRemovedObservable: new Observable(),
            };
            const feature = new WebXRNearInteraction(sessionManager, {
                xrInput,
                useUtilityLayer: false,
                enableNearInteractionOnAllControllers: true,
                nearInteractionControllerMode: WebXRNearControllerMode.CENTERED_ON_CONTROLLER,
                motionControllerOrbMaterial: new StandardMaterial("orb", scene),
                ...options,
            });
            vi.spyOn(feature as any, "_handleTransitionAnimation").mockImplementation(() => {});
            expect(feature.attach()).toBe(true);
            const events = recordPointerEvents();
            // Runs an XR frame and returns the pointer events it sent
            const frame = () => {
                events.length = 0;
                sessionManager.inXRFrameLoop = true;
                try {
                    sessionManager.onXRFrameObservable.notifyObservers(xrFrame);
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
                return events.slice();
            };
            // The hand's pinch: the session's select event of that type ("selectstart" or "selectend"), sent between XR frames
            frame.select = (type: string) => {
                events.length = 0;
                sessionListeners[type]?.({ inputSource });
                return events.slice();
            };
            frame.squeeze = (pressed: boolean) => {
                events.length = 0;
                sessionManager.inXRFrameLoop = true;
                try {
                    grasp.onButtonStateChangedObservable.notifyObservers({ changes: { pressed: { current: pressed } } });
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
                return events.slice();
            };
            frame.feature = feature;
            frame.xrInput = xrInput;
            return frame;
        }

        // Code of the app, run by a pointer observer, that detaches the feature (or removes the controller) once
        function detachOn(type: number, feature: WebXRNearInteraction, how: () => void = () => feature.detach()) {
            const observer = scene.onPointerObservable.add((pointerInfo) => {
                if (pointerInfo.type === type) {
                    scene.onPointerObservable.remove(observer);
                    how();
                }
            });
        }

        it.each([
            { name: "detaches the feature", detach: (feature: WebXRNearInteraction) => feature.detach() },
            {
                name: "removes the controller",
                detach: (feature: WebXRNearInteraction, xrInput: any) => xrInput.onControllerRemovedObservable.notifyObservers(xrInput.controllers[0]),
            },
        ])("sends one pointer up and nothing more when the observer of the release of a disposed mesh $name", ({ detach }) => {
            const a = touching("A", scene);
            const frame = prepareAttachedFeature();
            expect(frame()).toEqual(["move A", "down A"]);

            a.dispose();
            touching("B", scene);
            detachOn(PointerEventTypes.POINTERUP, frame.feature, () => detach(frame.feature, frame.xrInput));
            expect(frame()).toEqual(["up nothing canceled"]);
            expect(frame()).toEqual([]);
        });

        it("sends nothing to the mesh under the fingertip once the observer of the release of a disposed mesh disposes it", () => {
            const a = touching("A", scene);
            const frame = prepareAttachedFeature();
            expect(frame()).toEqual(["move A", "down A"]);

            a.dispose();
            const b = touching("B", scene);
            detachOn(PointerEventTypes.POINTERUP, frame.feature, () => b.dispose());
            expect(frame()).toEqual(["up nothing canceled"]);
            expect(frame()).toEqual([]);
        });

        it("sends one pointer up when the observer of the pull-away release detaches the feature", () => {
            const a = touching("A", scene);
            const frame = prepareAttachedFeature();
            expect(frame()).toEqual(["move A", "down A"]);

            a.isNearPickable = false;
            detachOn(PointerEventTypes.POINTERUP, frame.feature);
            expect(frame()).toEqual(["up A"]);
            expect(frame()).toEqual([]);
        });

        it("pairs the pointer down with one pointer up when the observer of the pointer down detaches the feature", () => {
            touching("A", scene);
            const frame = prepareAttachedFeature();
            detachOn(PointerEventTypes.POINTERDOWN, frame.feature);
            expect(frame()).toEqual(["move A", "down A", "up nothing canceled"]);
            expect(frame()).toEqual([]);
        });

        it("sends no pointer down when the observer of the pointer move detaches the feature", () => {
            touching("A", scene);
            const frame = prepareAttachedFeature();
            detachOn(PointerEventTypes.POINTERMOVE, frame.feature);
            expect(frame()).toEqual(["move A"]);
            expect(frame()).toEqual([]);
        });

        it.each([
            { name: "pointer down", type: PointerEventTypes.POINTERDOWN, onPress: ["down A", "up nothing canceled"], onRelease: [] },
            { name: "pointer up", type: PointerEventTypes.POINTERUP, onPress: ["down A"], onRelease: ["up A"] },
        ])("pairs the grab's pointer down with one pointer up when the observer of the $name detaches the feature", ({ type, onPress, onRelease }) => {
            const a = hoverOnly("A", scene);
            a.isNearGrabbable = true;
            const frame = prepareAttachedFeature();
            expect(frame()).toEqual(["move A"]);

            detachOn(type, frame.feature);
            expect(frame.squeeze(true)).toEqual(onPress);
            expect(frame.squeeze(false)).toEqual(onRelease);
            expect(frame()).toEqual([]);
        });

        // Every observer of a pointer event sees it before the release a detach sends from inside it: an app observer added after the
        // one that detaches sees the event, then one pointer up, never an up ahead of the event it is still being sent.
        describe("when an earlier observer of an event detaches the feature", () => {
            const detachAndAttach = (feature: WebXRNearInteraction) => {
                feature.detach();
                feature.attach();
            };
            it.each([
                { name: "the touch's pointer down", type: PointerEventTypes.POINTERDOWN, pressFirst: false, expected: ["move A", "down A", "up nothing canceled"] },
                { name: "a pointer move while touching", type: PointerEventTypes.POINTERMOVE, pressFirst: true, expected: ["move A", "up nothing canceled"] },
                { name: "a pointer move before touching", type: PointerEventTypes.POINTERMOVE, pressFirst: false, expected: ["move A"] },
            ])("$name: a later observer sees it, then at most one pointer up", ({ type, pressFirst, expected }) => {
                const a = touching("A", scene);
                const frame = prepareAttachedFeature();
                if (pressFirst) {
                    expect(frame()).toEqual(["move A", "down A"]);
                }
                detachOn(type, frame.feature);
                const later = recordPointerEvents();
                frame();
                expect(later).toEqual(expected);
                later.length = 0;
                a.dispose();
                expect(frame()).toEqual([]);
                expect(later).toEqual([]);
            });

            it("the grab's pointer down: a later observer sees it, then one pointer up", () => {
                hoverOnly("A", scene).isNearGrabbable = true;
                const frame = prepareAttachedFeature();
                expect(frame()).toEqual(["move A"]);
                detachOn(PointerEventTypes.POINTERDOWN, frame.feature);
                const later = recordPointerEvents();
                frame.squeeze(true);
                expect(later).toEqual(["down A", "up nothing canceled"]);
                frame.squeeze(false);
                frame();
                expect(later).toEqual(["down A", "up nothing canceled"]);
            });

            it.each([
                { name: "the touch's pointer down", grab: false, type: PointerEventTypes.POINTERDOWN, pressFirst: false },
                { name: "the grab's pointer down", grab: true, type: PointerEventTypes.POINTERDOWN, pressFirst: false },
                { name: "a pointer move while touching", grab: false, type: PointerEventTypes.POINTERMOVE, pressFirst: true },
            ])("detached and attached again from $name: the old pointer's event ends, then its press, before the new pointer presses", ({ grab, type, pressFirst }) => {
                const a = grab ? hoverOnly("A", scene) : touching("A", scene);
                a.isNearGrabbable = grab;
                const frame = prepareAttachedFeature();
                if (grab || pressFirst) {
                    frame();
                }
                detachOn(type, frame.feature, () => detachAndAttach(frame.feature));
                const later = recordPointerEvents(true);
                const oldId = (frame.feature as any)._controllers.right.id;
                if (grab) {
                    frame.squeeze(true);
                } else {
                    frame();
                }
                const newId = (frame.feature as any)._controllers.right.id;
                expect(newId).not.toBe(oldId);
                const event = type === PointerEventTypes.POINTERDOWN ? "down A" : "move A";
                // The new controller sends its own events from the next frame (or the rest of this one), never between the old
                // pointer's event and the pointer up that ends its press
                const ended = later.indexOf(`${oldId} up nothing canceled`);
                expect(later.slice(0, ended + 1).filter((e) => !e.startsWith(`${oldId} move`) || type === PointerEventTypes.POINTERMOVE)).toEqual([
                    `${oldId} ${event}`,
                    `${oldId} up nothing canceled`,
                ]);
                frame();
                // After that pointer up, only the new pointer: it presses the touched mesh once (a grab waits for its own squeeze)
                expect(later.slice(ended + 1).every((e) => e.startsWith(`${newId} `))).toBe(true);
                expect(later.slice(ended + 1).filter((e) => !e.includes(" move "))).toEqual(grab ? [] : [`${newId} down A`]);
            });
        });

        // The release of a press that ends without completing it (its mesh disposed, or its controller detached) picks nothing: not a
        // sprite or a utility layer mesh at the scene's stored pointer coordinates, where an ordinary pointer up with no mesh picks.
        describe("a press that ends without completing", () => {
            function setUpUnrelatedTargets() {
                new FreeCamera("camera", new Vector3(0, 0, -10), scene);
                const manager = new SpriteManager("sprites", "", 1, 64, scene);
                const sprite = new Sprite("unrelated", manager);
                sprite.isPickable = true;
                const spriteActions = vi.fn();
                sprite.actionManager = new ActionManager(scene);
                sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickUpTrigger, spriteActions));
                sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickTrigger, spriteActions));
                vi.spyOn(scene, "pickSprite").mockImplementation(() => {
                    const pick = new PickingInfo();
                    pick.hit = true;
                    pick.pickedSprite = sprite;
                    return pick;
                });
                const layer = new UtilityLayerRenderer(scene);
                layer.utilityLayerScene.activeCamera = new FreeCamera("layerCamera", new Vector3(0, 0, -10), layer.utilityLayerScene);
                const layerMesh = MeshBuilder.CreateBox("layerMesh", { size: 1 }, layer.utilityLayerScene);
                vi.spyOn(layer.utilityLayerScene, "pick").mockImplementation(() => {
                    const pick = new PickingInfo();
                    pick.hit = true;
                    pick.distance = 1;
                    pick.pickedMesh = layerMesh;
                    return pick;
                });
                // What the utility layer picks for the pointer events it is sent
                const layerEvents = vi.fn();
                layer.utilityLayerScene.onPointerObservable.add((pointerInfo) => {
                    if (pointerInfo.pickInfo?.hit) {
                        layerEvents(pointerInfo.type);
                    }
                });
                return {
                    expectUntouched: () => {
                        expect(spriteActions).not.toHaveBeenCalled();
                        expect(layerEvents).not.toHaveBeenCalled();
                        layer.dispose();
                    },
                };
            }

            // Detached as an XR frame's code would detach it (inside the frame loop)
            const detachInFrame = (feature: WebXRNearInteraction) => {
                sessionManager.inXRFrameLoop = true;
                try {
                    feature.detach();
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
            };

            it.each([
                { name: "the touched mesh is disposed", grab: false, end: (_feature: WebXRNearInteraction, a: AbstractMesh) => a.dispose() },
                { name: "the touching controller is detached", grab: false, end: detachInFrame },
                { name: "the grabbing controller is detached", grab: true, end: detachInFrame },
                { name: "an observer of the touch's pointer down detaches the controller", grab: false, end: undefined },
            ])("when $name: one pointer up reaches the listeners, and no sprite or utility layer target is picked or clicked", ({ grab, end }) => {
                const a = grab ? hoverOnly("A", scene) : touching("A", scene);
                a.isNearGrabbable = grab;
                const frame = prepareAttachedFeature();
                if (end) {
                    expect(frame()).toEqual(grab ? ["move A"] : ["move A", "down A"]);
                    if (grab) {
                        expect(frame.squeeze(true)).toEqual(["down A"]);
                    }
                } else {
                    detachOn(PointerEventTypes.POINTERDOWN, frame.feature);
                }
                const unrelated = setUpUnrelatedTargets();
                const seen = recordPointerEvents();
                if (end) {
                    end(frame.feature, a);
                }
                frame();
                frame();
                expect(seen.filter((event) => !event.startsWith("move"))).toEqual(end ? ["up nothing canceled"] : ["down A", "up nothing canceled"]);
                unrelated.expectUntouched();
            });
        });

        // A hand's pinch ends only the grab it began: a pinch while touching a mesh that cannot be grabbed sends no pointer up, so the
        // touch's press keeps its single pointer up for when the fingertip pulls away.
        it.each([
            { name: "while touching a mesh that cannot be grabbed", grabbable: false, start: [], end: [] },
            { name: "on a grabbable mesh", grabbable: true, start: ["down A"], end: ["up A"] },
        ])("sends one pointer up for each pointer down when a hand pinches $name", ({ grabbable, start, end }) => {
            // within a hand's touch radius (0.02)
            const a = grabbable ? hoverOnly("A", scene) : box("A", scene, 0.01, 0.05);
            a.isNearGrabbable = grabbable;
            const frame = prepareAttachedFeature(true);
            expect(frame()).toEqual(grabbable ? ["move A"] : ["move A", "down A"]);
            expect(frame.select("selectstart")).toEqual(start);
            expect(frame()).toEqual(["move A"]);
            expect(frame.select("selectend")).toEqual(end);
            // pulling away ends a touch's press, once
            a.isNearPickable = false;
            a.isPickable = false;
            const after = [...frame(), ...frame()].filter((event) => event.startsWith("up"));
            expect(after).toEqual(grabbable ? [] : ["up A"]);
        });

        // An overlay layer that forwards only the pointer events that hit it (onlyCheckPointerDownEvents off) receives the near pointer
        // down of its mesh; the press's canceled pointer up, which picks nothing, still reaches that layer (and only that layer).
        it.each([
            { name: "the touched mesh is disposed", end: (_feature: WebXRNearInteraction, mesh: AbstractMesh) => mesh.dispose() },
            { name: "the touching controller is detached", end: (feature: WebXRNearInteraction) => feature.detach() },
        ])("delivers the canceled pointer up of a near press to the overlay layer that received its pointer down when $name", ({ end }) => {
            new FreeCamera("camera", new Vector3(0, 0, -10), scene);
            const layer = new UtilityLayerRenderer(scene);
            layer.onlyCheckPointerDownEvents = false;
            layer.utilityLayerScene.activeCamera = new FreeCamera("layerCamera", new Vector3(0, 0, -10), layer.utilityLayerScene);
            const layerEvents: string[] = [];
            layer.utilityLayerScene.onPointerObservable.add((pointerInfo) => {
                const event = pointerInfo.event as IPointerEvent;
                const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up";
                layerEvents.push(`${event.pointerId} ${kind} ${pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing"}${event._pressCanceled ? " canceled" : ""}`);
            }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
            const mainEvents = recordPointerEvents();
            const onLayer = touching("L", layer.utilityLayerScene);
            const frame = prepareAttachedFeature(false, { useUtilityLayer: true, customUtilityLayerScene: layer.utilityLayerScene });
            const pointerId: number = (frame.feature as any)._controllers.right.id;
            frame();
            expect(layerEvents).toEqual([`${pointerId} down L`]);

            sessionManager.inXRFrameLoop = true;
            try {
                end(frame.feature, onLayer);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }
            frame();

            expect(layerEvents).toEqual([`${pointerId} down L`, `${pointerId} up nothing canceled`]);
            // The main scene's observers got neither event of the layer's press
            expect(mainEvents.filter((event) => !event.startsWith("move"))).toEqual([]);
            expect([...(layer as any)._overlayPresses]).toEqual([]);
            layer.dispose();
        });

        // The session's end marks XR inactive, then the features manager detaches the features: no frame comes after that. A press still
        // on ends then, on no target, once; another pointer's press goes on. On the same scene, the next session presses again.
        describe("when the session ends during a press", () => {
            function startSession(frame: ReturnType<typeof prepareAttachedFeature>) {
                sessionManager.inXRSession = true;
                frame.feature.attach();
            }
            // As the session manager's cleanup does: the end observers (the features manager detaches the features), then the
            // cleanup observers
            function endSession() {
                sessionManager.inXRSession = false;
                try {
                    sessionManager.onXRSessionEnded.notifyObservers(null);
                } finally {
                    sessionManager._onSessionCleanupObservable.notifyObservers();
                }
            }
            const pressedMeshes = () => (scene._inputManager as any)._simulatedPressedMeshes as Map<number, unknown>;

            it.each([
                { name: "the controller stays until the session ends", removeFirst: false },
                { name: "the controller is removed between frames, and the session ends before the next frame", removeFirst: true },
            ])("ends the press once, on no target, session after session ($name)", ({ removeFirst }) => {
                const a = touching("A", scene);
                // Another pointer's press, not one of the session's
                scene.simulatePointerDown(scene.pickWithRay(new Ray(new Vector3(0, 1, -5), new Vector3(0, 0, 1)))!, { pointerId: 999, pointerType: "mouse" });
                sessionManager.inXRSession = true;
                const frame = prepareAttachedFeature();
                // The features manager detaches the features at the session's end
                sessionManager.onXRSessionEnded.add(() => frame.feature.detach());
                const seen = recordPointerEvents(true);
                for (let session = 0; session < 3; session++) {
                    if (session > 0) {
                        startSession(frame);
                    }
                    const pointerId: number = (frame.feature as any)._controllers.right.id;
                    frame();
                    expect(seen.filter((event) => !event.includes("move"))).toEqual([`${pointerId} down A`]);
                    expect(pressedMeshes().get(pointerId)).toBe(a);

                    if (removeFirst) {
                        frame.xrInput.onControllerRemovedObservable.notifyObservers(frame.xrInput.controllers[0]);
                    }
                    endSession();

                    expect(seen.filter((event) => !event.includes("move"))).toEqual([`${pointerId} down A`, `${pointerId} up nothing canceled`]);
                    expect([...pressedMeshes().keys()]).toEqual([999]);
                    seen.length = 0;
                    // A frame of the next session sends nothing more for this pointer
                    sessionManager.onXRFrameObservable.notifyObservers({} as any);
                    expect(seen.filter((event) => event.startsWith(`${pointerId} `))).toEqual([]);
                    seen.length = 0;
                }
            });
        });

        it("tears down every controller when the session ends with two presses on, releases each press once even though an observer of the first release throws, and surfaces that error", () => {
            const a = touching("A", scene);
            sessionManager.inXRSession = true;
            const frame = prepareAttachedFeature();
            const second: any = { ...frame.xrInput.controllers[0], uniqueId: "left", inputSource: { handedness: "left", targetRayMode: "tracked-pointer", gamepad: {} } };
            frame.xrInput.controllers.push(second);
            frame.xrInput.onControllerAddedObservable.notifyObservers(second);
            const controllers = (frame.feature as any)._controllers;
            const ids: number[] = [controllers.right.id, controllers.left.id];
            const seen = recordPointerEvents(true);
            frame();
            expect(seen.filter((event) => event.includes("down"))).toEqual([`${ids[0]} down A`, `${ids[1]} down A`]);
            const failure = new Error("pointer up observer");
            const observer = scene.onPointerObservable.add((pointerInfo) => {
                if ((pointerInfo.event as IPointerEvent)._pressCanceled) {
                    scene.onPointerObservable.remove(observer);
                    throw failure;
                }
            }, PointerEventTypes.POINTERUP);
            // The features manager detaches the features at the session's end, once XR is no longer active
            sessionManager.onXRSessionEnded.addOnce(() => frame.feature.detach());
            seen.length = 0;

            sessionManager.inXRSession = false;
            expect(() => sessionManager.onXRSessionEnded.notifyObservers(null)).toThrow(failure);

            expect(seen).toEqual([`${ids[0]} up nothing canceled`, `${ids[1]} up nothing canceled`]);
            expect(Object.keys(controllers)).toEqual([]);
            expect(sessionManager.onWorldScaleFactorChangedObservable.hasObservers()).toBe(false);
            expect([...(scene._inputManager as any)._simulatedPressedMeshes.keys()]).toEqual([]);
            expect(a.isDisposed()).toBe(false);
        });

        it("hands the press to the attached-again controller when the observer of the release detaches and attaches the feature", () => {
            const a = touching("A", scene);
            const frame = prepareAttachedFeature();
            expect(frame()).toEqual(["move A", "down A"]);

            a.dispose();
            touching("B", scene);
            detachOn(PointerEventTypes.POINTERUP, frame.feature, () => {
                frame.feature.detach();
                frame.feature.attach();
            });
            // The old controller stops after its release; the new one, attached during that release, presses B on its own, once
            expect(frame()).toEqual(["up nothing canceled", "move B", "down B"]);
            expect(frame()).toEqual(["move B"]);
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

        it("cancels the new grab press when a throwing grab-down listener detaches the feature while a touch is already held", () => {
            const target = touching("grabbable", scene);
            target.isNearGrabbable = true;
            const frame = prepareAttachedFeature(false);
            // Frame 1: touch starts and holds an active touch press token on controllerData
            expect(frame()).toEqual(["move grabbable", "down grabbable"]);
            const controllers = (frame.feature as any)._controllers;
            const controllerData = controllers[Object.keys(controllers)[0]];
            const pointerId: number = controllerData.id;
            const touchPress = controllerData.activePress;
            expect(touchPress).toBeTruthy();

            const events: string[] = [];
            const grabFailure = new Error("grab down listener failed");
            const cancelFailure = new Error("canceled up listener failed");
            let sawGrabDown = false;
            const downObserver = scene.onPointerObservable.add((pi) => {
                if ((pi.event as IPointerEvent).pointerId !== pointerId) {
                    return;
                }
                if (pi.type === PointerEventTypes.POINTERDOWN && !sawGrabDown) {
                    sawGrabDown = true;
                    events.push("grab-down");
                    // Detach the feature while inside the grab-down dispatch, then throw before _simulatePointerDown returns
                    frame.feature.detach();
                    throw grabFailure;
                }
                if (pi.type === PointerEventTypes.POINTERUP) {
                    events.push((pi.event as IPointerEvent)._pressCanceled ? "up-canceled" : "up");
                    throw cancelFailure;
                }
            });

            // Trigger squeeze while already touching the grabbable mesh: cancellation must still run, while the original
            // grab-down error surfaces instead of being masked by the secondary canceled-up error.
            expect(() => {
                frame.squeeze(true);
            }).toThrow(grabFailure);

            scene.onPointerObservable.remove(downObserver);
            // Deferred detach must cancel the newly installed grab press (not skip cancellation due to stale touch token)
            expect(events).toEqual(["grab-down", "up-canceled"]);
            expect((scene._inputManager as any)._simulatedPresses.has(pointerId)).toBe(false);
        });
    });
});
