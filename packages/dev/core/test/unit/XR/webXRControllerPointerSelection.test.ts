/**
 * @vitest-environment happy-dom
 */

import { ActionManager, ExecuteCodeAction } from "core/Actions";
import { Ray } from "core/Culling/ray";
import { PickingInfo as RayPick } from "core/Collisions/pickingInfo";
import { NullEngine } from "core/Engines";
import { type Material } from "core/Materials/material";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { TransformNode } from "core/Meshes/transformNode";
import { Logger } from "core/Misc/logger";
import { Observable } from "core/Misc/observable";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { PointerEventTypes } from "core/Events/pointerEvents";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection, WebXRNearInteraction, WebXRSessionManager, type IWebXRControllerPointerSelectionOptions } from "core/XR";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
import "core/Sprites/spriteSceneComponent";
// The sprite renderer imports its shaders when it is created: loaded here, they are not loaded after a test that creates one ends
import "core/Shaders/sprites.vertex";
import "core/Shaders/sprites.fragment";

// jsdom does not provide PointerEvent; polyfill it for simulatePointerUp
if (typeof PointerEvent === "undefined") {
    (globalThis as any).PointerEvent = class PointerEvent extends MouseEvent {
        readonly pointerId: number;
        readonly pointerType: string;
        constructor(type: string, params: PointerEventInit = {}) {
            super(type, params);
            this.pointerId = params.pointerId ?? 0;
            this.pointerType = params.pointerType ?? "";
        }
    };
}

/**
 * Creates a minimal mock WebXRInput with an empty controllers array.
 */
function createMockXRInput() {
    return {
        controllers: [],
        xrCamera: {},
        onControllerAddedObservable: { add: vi.fn(), removeCallback: vi.fn() },
        onControllerRemovedObservable: { add: vi.fn(), removeCallback: vi.fn() },
    } as any;
}

/**
 * Creates a minimal mock controller data entry for use with _controllers map directly.
 */
function createMockController(uniqueId: string, handedness: XRHandedness) {
    return {
        uniqueId,
        inputSource: { handedness, targetRayMode: "tracked-pointer" as XRTargetRayMode },
        pointer: { position: { x: 0, y: 0, z: 0 } },
        grip: null,
    } as any;
}

describe("WebXRControllerPointerSelection", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function createFeature(overrides?: Partial<IWebXRControllerPointerSelectionOptions>): WebXRControllerPointerSelection {
        const options: IWebXRControllerPointerSelectionOptions = {
            xrInput: createMockXRInput(),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
            ...overrides,
        };
        return new WebXRControllerPointerSelection(sessionManager, options);
    }

    /**
     * Injects mock controllers directly into the feature's internal _controllers map
     * and sets the _attachedController. This avoids needing a full XR session.
     */
    function injectControllers(feature: WebXRControllerPointerSelection, controllers: Array<{ uniqueId: string; handedness: XRHandedness }>, attachedId: string) {
        const controllersMap = (feature as any)._controllers;
        for (const c of controllers) {
            controllersMap[c.uniqueId] = {
                xrController: createMockController(c.uniqueId, c.handedness),
                laserPointer: { isVisible: false, material: { alpha: 0 }, dispose: vi.fn() },
                selectionMesh: { isVisible: false, material: {}, dispose: vi.fn() },
                meshUnderPointer: null,
                pick: null,
                tmpRay: {},
                disabledByNearInteraction: false,
                id: 200 + controllers.indexOf(c),
                pointerDownTriggered: false,
                finalPointerUpTriggered: false,
            };
        }
        (feature as any)._attachedController = attachedId;
    }

    describe("setAttachedController", () => {
        it("switches active controller by handedness", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            expect(feature.attachedControllerId).toBe("ctrl-left");

            const result = feature.setAttachedController("right");

            expect(result).toBe(true);
            expect(feature.attachedControllerId).toBe("ctrl-right");
        });

        it("switches active controller by unique id", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            const result = feature.setAttachedController("ctrl-right");

            expect(result).toBe(true);
            expect(feature.attachedControllerId).toBe("ctrl-right");
        });

        it("returns false when the target controller is already attached", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            const result = feature.setAttachedController("left");

            expect(result).toBe(false);
            expect(feature.attachedControllerId).toBe("ctrl-left");
        });

        it("returns false when no controller matches the handedness", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            const result = feature.setAttachedController("right");

            expect(result).toBe(false);
            expect(feature.attachedControllerId).toBe("ctrl-left");
        });

        it("returns false when no controller matches the unique id", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            const result = feature.setAttachedController("nonexistent-id");

            expect(result).toBe(false);
        });

        it("is a no-op when enablePointerSelectionOnAllControllers is true", () => {
            const feature = createFeature({ enablePointerSelectionOnAllControllers: true });
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            const result = feature.setAttachedController("right");

            expect(result).toBe(false);
            expect(feature.attachedControllerId).toBe("ctrl-left");
        });

        it("updates preferredHandedness when switching by handedness", () => {
            const feature = createFeature({ preferredHandedness: "left" });
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            feature.setAttachedController("right");

            expect((feature as any)._options.preferredHandedness).toBe("right");
        });

        it("updates preferredHandedness when switching by unique id", () => {
            const feature = createFeature({ preferredHandedness: "left" });
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            feature.setAttachedController("ctrl-right");

            expect((feature as any)._options.preferredHandedness).toBe("right");
        });

        it("simulates pointer up on previous controller if pointer was down", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            // Simulate that the left controller has a pointer down in progress
            const leftData = (feature as any)._controllers["ctrl-left"];
            leftData.pointerDownTriggered = true;
            leftData.finalPointerUpTriggered = false;

            const simulatePointerUpSpy = vi.spyOn(scene, "simulatePointerUp");
            const isPointerCapturedSpy = vi.spyOn(scene, "isPointerCaptured").mockReturnValue(true);

            feature.setAttachedController("right");

            expect(simulatePointerUpSpy).toHaveBeenCalledTimes(1);
            expect(leftData.pointerDownTriggered).toBe(false);
            expect(leftData.finalPointerUpTriggered).toBe(true);

            simulatePointerUpSpy.mockRestore();
            isPointerCapturedSpy.mockRestore();
        });

        it("does not simulate pointer up if no pointer was down on previous controller", () => {
            const feature = createFeature();
            injectControllers(
                feature,
                [
                    { uniqueId: "ctrl-left", handedness: "left" },
                    { uniqueId: "ctrl-right", handedness: "right" },
                ],
                "ctrl-left"
            );

            const simulatePointerUpSpy = vi.spyOn(scene, "simulatePointerUp");

            feature.setAttachedController("right");

            expect(simulatePointerUpSpy).not.toHaveBeenCalled();

            simulatePointerUpSpy.mockRestore();
        });
    });

    describe("attachedControllerId", () => {
        it("returns empty string when no controller is attached", () => {
            const feature = createFeature();
            // No controllers injected, _attachedController is undefined by default
            // but the getter returns empty string per the public contract
            expect(feature.attachedControllerId).toBe("");
        });

        it("returns the unique id of the attached controller", () => {
            const feature = createFeature();
            injectControllers(feature, [{ uniqueId: "ctrl-left", handedness: "left" }], "ctrl-left");

            expect(feature.attachedControllerId).toBe("ctrl-left");
        });
    });

    describe("controller removal", () => {
        /**
         * An input source as WebXRInput hands it to the feature: a real pointer node to parent the
         * laser to, and a gamepad so selection is wired through the motion controller observable.
         */
        function createInputSource(uniqueId: string, handedness: XRHandedness) {
            return {
                uniqueId,
                inputSource: { handedness, targetRayMode: "tracked-pointer" as XRTargetRayMode, gamepad: {} },
                pointer: new TransformNode(`${uniqueId}-pointer`, scene),
                grip: null,
                motionController: null,
                onMotionControllerInitObservable: new Observable(),
                onDisposeObservable: new Observable(),
                _onDisposedObservable: new Observable(),
            } as any;
        }

        /** Add an input source and remove it again, as happens whenever a hand loses and regains tracking. */
        function addAndRemoveInputSource(feature: WebXRControllerPointerSelection, uniqueId: string) {
            const inputSource = createInputSource(uniqueId, "right");
            (feature as any)._attachController(inputSource);
            (feature as any)._detachController(uniqueId);
            // The meshes are disposed on the next frame.
            scene.onBeforeRenderObservable.notifyObservers(scene);
            inputSource.pointer.dispose();
        }

        it("disposes the materials it gave the laser pointer and selection mesh", () => {
            const feature = createFeature();
            (feature as any)._attachController(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            expect(scene.materials).toContain(laserPointerMaterial);
            expect(scene.materials).toContain(selectionMeshMaterial);

            (feature as any)._detachController("ctrl-right");
            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(scene.materials).not.toContain(laserPointerMaterial);
            expect(scene.materials).not.toContain(selectionMeshMaterial);
        });

        it("leaves no meshes or materials behind when input sources come and go", () => {
            const feature = createFeature();
            const meshesBefore = scene.meshes.length;
            const materialsBefore = scene.materials.length;

            for (let i = 0; i < 5; i++) {
                addAndRemoveInputSource(feature, `ctrl-${i}`);
            }

            expect(scene.meshes.length).toBe(meshesBefore);
            expect(scene.materials.length).toBe(materialsBefore);
        });

        it("does not dispose a material the application assigned to the laser pointer", () => {
            const feature = createFeature();
            (feature as any)._attachController(createInputSource("ctrl-right", "right"));
            const { laserPointer } = (feature as any)._controllers["ctrl-right"];
            const featureMaterial = laserPointer.material;
            const applicationMaterial = new StandardMaterial("applicationMaterial", scene);
            laserPointer.material = applicationMaterial;

            (feature as any)._detachController("ctrl-right");
            scene.onBeforeRenderObservable.notifyObservers(scene);

            // A real material, so a teardown that disposed it (or threw part way) fails here instead of being swallowed.
            expect(scene.materials).toContain(applicationMaterial);
            expect(scene.materials).not.toContain(featureMaterial);
        });

        /**
         * A feature attached the way the features manager attaches it, with input observables that really notify, and
         * WebXRInput's internal members for announcing a removal and telling of its end.
         */
        function createAttachedFeature(overrides?: Partial<IWebXRControllerPointerSelectionOptions>) {
            const xrInput = {
                controllers: [],
                xrCamera: {},
                onControllerAddedObservable: new Observable<any>(),
                onControllerRemovedObservable: new Observable<any>(),
                _onControllerDisposedObservable: new Observable<any>(),
                _controllerBeingRemoved: null,
            } as any;
            const feature = createFeature({ xrInput, ...overrides });
            feature.attach();
            return { feature, xrInput };
        }

        /** Counts scene material-removal notifications for each material. */
        function countMaterialRemovals() {
            const removals = new Map<Material, number>();
            scene.onMaterialRemovedObservable.add((material) => {
                removals.set(material, (removals.get(material) ?? 0) + 1);
            });
            return removals;
        }

        /**
         * Starts a session the way an application does. The session's `end()` resolves either after delivering the
         * session's end event, or without it, in which case the manager's own cleanup runs once `end()` settles.
         */
        async function startSession(endFiresEvent = true) {
            let endListener: (() => void) | undefined;
            // The last listener added for each type, and every listener of each type (a session dispatches to all of them).
            const sessionListeners = new Map<string, (event: any) => void>();
            const allSessionListeners = new Map<string, Set<(event: any) => void>>();
            const session = {
                addEventListener: (type: string, listener: any) => {
                    if (type === "end") {
                        endListener = listener;
                    } else {
                        sessionListeners.set(type, listener);
                        if (!allSessionListeners.has(type)) {
                            allSessionListeners.set(type, new Set());
                        }
                        allSessionListeners.get(type)!.add(listener);
                    }
                },
                removeEventListener: (type: string, listener: any) => {
                    if (sessionListeners.get(type) === listener) {
                        sessionListeners.delete(type);
                    }
                    allSessionListeners.get(type)?.delete(listener);
                },
                // A runtime delivers the end event later, not from inside end().
                end: vi.fn(async () => {
                    await new Promise((resolve) => setTimeout(resolve, 0));
                    if (endFiresEvent) {
                        endListener?.();
                    }
                }),
            };
            (sessionManager as any)._xrNavigator = { xr: { requestSession: vi.fn().mockResolvedValue(session) } };
            await sessionManager.initializeSessionAsync("immersive-vr", {});
            const dispatchSessionEvent = (type: string, event: any) => {
                for (const listener of [...(allSessionListeners.get(type) ?? [])]) {
                    listener(event);
                }
            };
            return { sessionListeners, dispatchSessionEvent, fireEnd: () => endListener!() };
        }

        /** Spies on the disposal of a controller's two meshes. */
        function spyOnMeshDisposal(controllerData: { laserPointer: any; selectionMesh: any }) {
            return [vi.spyOn(controllerData.laserPointer, "dispose"), vi.spyOn(controllerData.selectionMesh, "dispose")];
        }

        it("disposes each material once when the input source is removed and the feature detaches before the next frame", () => {
            const { feature, xrInput } = createAttachedFeature();
            sessionManager.inXRSession = true;
            const inputSource = createInputSource("ctrl-right", "right");
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            // Both lifecycle signals before a single frame.
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            feature.detach();
            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
            expect(scene.materials).not.toContain(laserPointerMaterial);
            expect(scene.materials).not.toContain(selectionMeshMaterial);
        });

        it("releases the meshes and materials when the session ends without another frame", () => {
            const { feature, xrInput } = createAttachedFeature();
            sessionManager.inXRSession = true;
            const inputSource = createInputSource("ctrl-right", "right");
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();
            const meshDisposals = spyOnMeshDisposal({ laserPointer, selectionMesh });

            // The input source goes away during the session, so its teardown waits for the next frame...
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            expect(scene.materials).toContain(laserPointerMaterial);

            // ...but the session ends first, and the application stops rendering. No frame is delivered from here on.
            sessionManager.inXRSession = false;
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            feature.detach();

            expect(scene.meshes).not.toContain(laserPointer);
            expect(scene.meshes).not.toContain(selectionMesh);
            expect(scene.materials).not.toContain(laserPointerMaterial);
            expect(scene.materials).not.toContain(selectionMeshMaterial);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);

            // A frame that does come later finds nothing left to do.
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
            for (const dispose of meshDisposals) {
                expect(dispose).toHaveBeenCalledTimes(1);
            }
        });

        it("releases the meshes and materials when the feature detaches during the session and the session ends without another frame", async () => {
            const { fireEnd } = await startSession();
            const { feature, xrInput } = createAttachedFeature();
            const inputSource = createInputSource("ctrl-right", "right");
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();
            const meshDisposals = spyOnMeshDisposal({ laserPointer, selectionMesh });

            // Detached during the session: the teardown waits for the next frame, and the feature hears of no more input sources.
            feature.detach();
            expect(scene.materials).toContain(laserPointerMaterial);

            // The session ends first, and the application stops rendering.
            fireEnd();

            expect(scene.meshes).not.toContain(laserPointer);
            expect(scene.meshes).not.toContain(selectionMesh);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);

            // A frame that does come later finds nothing left to do.
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
            for (const dispose of meshDisposals) {
                expect(dispose).toHaveBeenCalledTimes(1);
            }
        });

        it.each([
            ["the session's end event", true],
            ["the manager's own cleanup, without an end event", false],
        ])("releases the meshes and materials when XR is disposed during the session, through %s", async (_, endFiresEvent) => {
            await startSession(endFiresEvent);
            const { feature, xrInput } = createAttachedFeature();
            xrInput.onControllerAddedObservable.notifyObservers(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();
            const meshDisposals = spyOnMeshDisposal({ laserPointer, selectionMesh });

            // Detached during the session, then the application disposes XR, keeps the scene and renders no more frames.
            // dispose() clears the session manager's observables before the asynchronous session end completes.
            feature.detach();
            sessionManager.dispose();
            await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));

            expect(scene.meshes).not.toContain(laserPointer);
            expect(scene.meshes).not.toContain(selectionMesh);
            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
            for (const dispose of meshDisposals) {
                expect(dispose).toHaveBeenCalledTimes(1);
            }
        });

        it("drops a select queued for the next frame when the controller is detached, but keeps the final pointer up", async () => {
            const { sessionListeners, fireEnd } = await startSession();
            const { feature, xrInput } = createAttachedFeature();
            // Without a gamepad, a tracked pointer selects through the session's select events.
            const inputSource = createInputSource("ctrl-right", "right");
            inputSource.inputSource.gamepad = undefined;
            inputSource.getWorldPointerRayToRef = vi.fn();
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const controllerData = (feature as any)._controllers["ctrl-right"];
            controllerData.pick = new PickingInfo();
            const pointerDown = vi.spyOn(scene._inputManager, "_simulatePointerDown").mockImplementation(() => {});
            const pointerUp = vi.spyOn(scene, "simulatePointerUp").mockImplementation(() => scene);
            const frame = () => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);

            // While attached, a select is applied on the next frame.
            sessionListeners.get("selectstart")!({ inputSource: inputSource.inputSource });
            frame();
            expect(pointerDown).toHaveBeenCalledTimes(1);

            // A select queued just before the controller is detached and the session ends...
            sessionListeners.get("select")!({ inputSource: inputSource.inputSource });
            sessionListeners.get("selectend")!({ inputSource: inputSource.inputSource });
            sessionListeners.get("selectstart")!({ inputSource: inputSource.inputSource });
            feature.detach();
            fireEnd();

            // ...is not applied by a later frame. The pointer the controller held down is released once, by the detach,
            // when the session ends rather than in the first frame of a later session.
            expect(pointerUp).toHaveBeenCalledTimes(1);
            frame();
            frame();
            expect(pointerDown).toHaveBeenCalledTimes(1);
            expect(pointerUp).toHaveBeenCalledTimes(1);
        });

        it("releases a screen pointer removed during the session when the session ends, not in a later session's frame", async () => {
            const { fireEnd } = await startSession();
            const { feature, xrInput } = createAttachedFeature();
            const inputSource = createInputSource("screen-0", "none");
            inputSource.inputSource.targetRayMode = "screen";
            inputSource.inputSource.gamepad = undefined;
            inputSource.onDisposeObservable = new Observable();
            inputSource.getWorldPointerRayToRef = vi.fn();
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const controllerData = (feature as any)._controllers["screen-0"];
            controllerData.pick = new PickingInfo();
            const pointerDown = vi.spyOn(scene._inputManager, "_simulatePointerDown").mockImplementation(() => {});
            const pointerUp = vi.spyOn(scene, "simulatePointerUp").mockImplementation(() => scene);
            const frame = () => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);

            // A touch puts the pointer down on the next frame.
            frame();
            expect(pointerDown).toHaveBeenCalledTimes(1);

            // The touch ends: WebXRInput removes the input source and disposes it, and the session ends before another frame.
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            inputSource._onDisposedObservable.notifyObservers(inputSource);
            fireEnd();
            expect(pointerUp).toHaveBeenCalledTimes(1);

            // A later frame releases nothing again.
            frame();
            expect(pointerUp).toHaveBeenCalledTimes(1);
            feature.dispose();
        });

        it("disposes only the old gaze pair when the feature is detached and attached again before the next frame", () => {
            const gazeCamera = new TransformNode("gazeCamera", scene) as any;
            sessionManager.inXRSession = true;
            const { feature } = createAttachedFeature({ gazeCamera });
            const oldPair = (feature as any)._controllers["camera"];

            // The old pair's teardown is still waiting for a frame when the new pair takes its place.
            feature.detach();
            feature.attach();
            const newPair = (feature as any)._controllers["camera"];
            expect(newPair.laserPointer).not.toBe(oldPair.laserPointer);

            scene.onBeforeRenderObservable.notifyObservers(scene);

            expect(oldPair.laserPointer.isDisposed()).toBe(true);
            expect(oldPair.selectionMesh.isDisposed()).toBe(true);
            expect(newPair.laserPointer.isDisposed()).toBe(false);
            expect(newPair.selectionMesh.isDisposed()).toBe(false);
            expect((feature as any)._controllers["camera"]).toBe(newPair);
        });

        it("disposes each material once when the scene is disposed", () => {
            const { feature, xrInput } = createAttachedFeature();
            xrInput.onControllerAddedObservable.notifyObservers(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            scene.dispose();

            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
        });

        it("disposes each material once when a mesh is disposed together with its material", () => {
            const { feature, xrInput } = createAttachedFeature();
            xrInput.onControllerAddedObservable.notifyObservers(createInputSource("ctrl-right", "right"));
            const { laserPointer, selectionMesh } = (feature as any)._controllers["ctrl-right"];
            const laserPointerMaterial = laserPointer.material;
            const selectionMeshMaterial = selectionMesh.material;
            const removals = countMaterialRemovals();

            laserPointer.dispose(false, true);
            selectionMesh.dispose(false, true);

            expect(removals.get(laserPointerMaterial)).toBe(1);
            expect(removals.get(selectionMeshMaterial)).toBe(1);
        });

        it.each([
            ["the input source is removed", false],
            ["the feature is detached", true],
        ])("disposes each mesh once when %s during the session and an application's end observer disposes the scene", async (_, detachFeature) => {
            const { fireEnd } = await startSession();
            const { feature, xrInput } = createAttachedFeature();
            const inputSource = createInputSource("ctrl-right", "right");
            xrInput.onControllerAddedObservable.notifyObservers(inputSource);
            const meshDisposals = spyOnMeshDisposal((feature as any)._controllers["ctrl-right"]);

            // The teardown waits for the next frame or the session's cleanup...
            if (detachFeature) {
                feature.detach();
            } else {
                xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            }
            // ...and an application observer registered after the feature disposes the scene when the session ends.
            sessionManager.onXRSessionEnded.add(() => scene.dispose());
            fireEnd();

            for (const dispose of meshDisposals) {
                expect(dispose).toHaveBeenCalledTimes(1);
            }
        });

        it("queues a select for the next frame only on the controller whose input source sent it, and applies the pick of that frame", async () => {
            const { sessionListeners } = await startSession();
            const { feature, xrInput } = createAttachedFeature({ enablePointerSelectionOnAllControllers: true });
            const listeners: Array<Map<string, (event: any) => void>> = [];
            const inputSources = ["left", "right"].map((handedness) => {
                const inputSource = createInputSource(`ctrl-${handedness}`, handedness as XRHandedness);
                inputSource.inputSource.gamepad = undefined;
                inputSource.getWorldPointerRayToRef = vi.fn();
                xrInput.onControllerAddedObservable.notifyObservers(inputSource);
                // The mock session keeps the last listener per type, so collect each controller's own.
                listeners.push(new Map(sessionListeners));
                return inputSource;
            });
            const frameObservers = () => sessionManager.onXRFrameObservable.observers.length;
            const observersBefore = frameObservers();
            const pointerDown = vi.spyOn(scene._inputManager, "_simulatePointerDown").mockImplementation(() => {});

            // A select from the left input source reaches both controllers' listeners; only the left one waits for a frame.
            for (const controllerListeners of listeners) {
                controllerListeners.get("selectstart")!({ inputSource: inputSources[0].inputSource });
            }
            expect(frameObservers()).toBe(observersBefore + 1);
            expect((feature as any)._controllers["ctrl-left"].pendingSelectObservers.size).toBe(1);
            expect((feature as any)._controllers["ctrl-right"].pendingSelectObservers.size).toBe(0);

            // The pick is read when the frame applies the select, after the frame updated it: there was none at the event.
            const leftData = (feature as any)._controllers["ctrl-left"];
            expect(leftData.pick).toBeNull();
            sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);
            expect(pointerDown).toHaveBeenCalledTimes(1);
            expect(pointerDown.mock.calls[0][0]).toBe(leftData.pick);
            expect(pointerDown.mock.calls[0][1]).toMatchObject({ pointerId: leftData.id });
            expect(leftData.pendingSelectObservers.size).toBe(0);
        });

        describe("pointer release when the feature is torn down", () => {
            type InputPath = "gamepad button" | "select events" | "screen touch";
            const inputPaths: InputPath[] = ["gamepad button", "select events", "screen touch"];

            /** Pointer events the scene delivered to application observers, and whether each arrived inside another one. */
            type DeliveredEvent = { type: number; pointerId: number; nested: boolean };

            /** Aims an input source's ray along +z from z = -5, through the origin. */
            const aimThroughOrigin = (ray: Ray) => {
                ray.origin.set(0, 0, -5);
                ray.direction.set(0, 0, 1);
            };

            /**
             * A feature attached in a running session with input sources of the given kind. Input arrives the way the
             * runtime delivers it: frames and button changes inside the XR frame loop, select events and input-source
             * changes between frames. Pointer events go through the real scene to an application pointer observer.
             * @param path the kind of input; "gaze dwell" selects by holding a gaze-mode pointer still on a hit
             * @param overrides feature options
             * @param extra inputCount: the number of input sources (all active); aim: sets each input's ray (by default it
             * hits nothing); deferProfile: the gamepad's motion controller initializes only when loadProfile() is called
             */
            async function setUpInput(
                path: InputPath | "gaze dwell",
                overrides?: Partial<IWebXRControllerPointerSelectionOptions>,
                extra: { inputCount?: number; aim?: (ray: Ray) => void; deferProfile?: boolean } = {}
            ) {
                const inputCount = extra.inputCount ?? 1;
                const { dispatchSessionEvent, fireEnd } = await startSession();
                const { feature, xrInput } = createAttachedFeature(inputCount > 1 ? { enablePointerSelectionOnAllControllers: true, ...overrides } : overrides);
                if (path === "gaze dwell") {
                    // Every frame the gaze holds still counts as a full dwell.
                    vi.spyOn(engine, "getDeltaTime").mockReturnValue(1000000);
                }
                const inputs = Array.from({ length: inputCount }, (_, index) => {
                    const inputSource = createInputSource(`input-${index}`, index % 2 ? "left" : "right");
                    inputSource.getWorldPointerRayToRef = extra.aim ?? vi.fn();
                    inputSource.onDisposeObservable = new Observable();
                    const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                    const motionController = { getComponent: () => null, getMainComponent: () => component };
                    if (path === "gamepad button") {
                        inputSource.motionController = extra.deferProfile ? null : motionController;
                    } else {
                        inputSource.inputSource.gamepad = undefined;
                        if (path === "screen touch") {
                            inputSource.inputSource.targetRayMode = "screen";
                        } else if (path === "gaze dwell") {
                            inputSource.inputSource.targetRayMode = "gaze";
                        }
                    }
                    xrInput.controllers.push(inputSource);
                    xrInput.onControllerAddedObservable.notifyObservers(inputSource);
                    const pointerId: number = (feature as any)._controllers[`input-${index}`].id;
                    /** The profile finishes loading: the motion controller initializes. */
                    const loadProfile = () => {
                        inputSource.motionController = motionController;
                        inputSource.onMotionControllerInitObservable.notifyObservers(motionController);
                    };
                    return { inputSource, component, pointerId, loadProfile };
                });
                const { inputSource, component, pointerId } = inputs[0];

                const inFrameLoop = (callback: () => void) => {
                    sessionManager.inXRFrameLoop = true;
                    try {
                        callback();
                    } finally {
                        sessionManager.inXRFrameLoop = false;
                    }
                };
                const frame = () => inFrameLoop(() => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame));
                const button = (pressed: boolean, index = 0) =>
                    inFrameLoop(() => {
                        const inputComponent = inputs[index].component;
                        inputComponent.changes = { pressed: { current: pressed, previous: !pressed } };
                        inputComponent.onButtonStateChangedObservable.notifyObservers(inputComponent);
                    });
                /**
                 * A select event of the input source. A selectend is that of a completed primary action, which the runtime
                 * reports with select first; with `aborted`, of one that did not complete: selectend alone.
                 */
                const select = (type: string, index = 0, aborted = false) => {
                    const event = { inputSource: inputs[index].inputSource.inputSource };
                    if (type === "selectend" && !aborted) {
                        dispatchSessionEvent("select", event);
                    }
                    dispatchSessionEvent(type, event);
                };
                /**
                 * Removes the input source the way WebXRInput does: it announces the removal, notifies it, disposes the
                 * source and tells of the removal's end, each step whatever the one before threw; the first error surfaces.
                 */
                const removeInput = (index = 0) => {
                    const removed = inputs[index].inputSource;
                    const controllerIndex = xrInput.controllers.indexOf(removed);
                    if (controllerIndex === -1) {
                        return;
                    }
                    xrInput.controllers.splice(controllerIndex, 1);
                    const errors: unknown[] = [];
                    const attempt = (step: () => void) => {
                        try {
                            step();
                        } catch (error) {
                            errors.push(error);
                        }
                    };
                    xrInput._controllerBeingRemoved = xrInput._controllerBeingRemoved || removed;
                    attempt(() => xrInput.onControllerRemovedObservable.notifyObservers(removed));
                    attempt(() => removed._onDisposedObservable.notifyObservers(removed));
                    if (xrInput._controllerBeingRemoved === removed) {
                        xrInput._controllerBeingRemoved = null;
                    }
                    attempt(() => xrInput._onControllerDisposedObservable.notifyObservers(removed));
                    if (errors.length) {
                        throw errors[0];
                    }
                };

                /** Disposes every input source the way WebXRInput.dispose() does: no removal is reported first. */
                const disposeInputs = () => {
                    for (const input of inputs) {
                        input.inputSource._onDisposedObservable.notifyObservers(input.inputSource);
                    }
                };

                if (path !== "screen touch") {
                    // A first frame computes the pick that a button press or select uses (and starts a gaze's dwell).
                    frame();
                }
                const press = (index = 0) => {
                    switch (path) {
                        case "gamepad button":
                            return button(true, index);
                        case "select events":
                            select("selectstart", index);
                            return frame();
                        case "screen touch":
                        case "gaze dwell":
                            // A touch is down from its first frame; a gaze held still is down after a dwell.
                            return frame();
                    }
                };
                const release = (index = 0) => {
                    switch (path) {
                        case "gamepad button":
                            return button(false, index);
                        case "select events":
                            select("selectend", index);
                            return frame();
                        case "screen touch":
                        case "gaze dwell":
                            // The touch ends: the input source goes away.
                            removeInput(index);
                            return frame();
                    }
                };

                const delivered: DeliveredEvent[] = [];
                let dispatchDepth = 0;
                let onEvent: ((type: number) => void) | null = null;
                scene.onPointerObservable.add((pointerInfo) => {
                    const type = pointerInfo.type;
                    if (type !== PointerEventTypes.POINTERDOWN && type !== PointerEventTypes.POINTERUP && type !== PointerEventTypes.POINTERMOVE) {
                        return;
                    }
                    delivered.push({ type, pointerId: (pointerInfo.event as IPointerEvent).pointerId, nested: dispatchDepth > 0 });
                    dispatchDepth++;
                    try {
                        onEvent?.(type);
                    } finally {
                        dispatchDepth--;
                    }
                });
                /** Runs the action once, from the application's observer of the first pointer event of the given type. */
                const onNext = (type: number, action: () => void) => {
                    onEvent = (deliveredType) => {
                        if (deliveredType === type) {
                            onEvent = null;
                            action();
                        }
                    };
                };
                const countFor = (id: number, type: number) => delivered.filter((event) => event.pointerId === id && event.type === type).length;
                const count = (type: number, index = 0) => countFor(inputs[index].pointerId, type);

                return {
                    feature,
                    xrInput,
                    fireEnd,
                    frame,
                    select,
                    press,
                    release,
                    removeInput,
                    disposeInputs,
                    onNext,
                    count,
                    countFor,
                    delivered,
                    inputs,
                    inputSource,
                    component,
                    pointerId,
                };
            }

            type Setup = Awaited<ReturnType<typeof setUpInput>>;
            const teardowns: Array<[string, (setup: Setup) => void]> = [
                ["the feature is detached", ({ feature }) => feature.detach()],
                [
                    "the feature is detached and attached again",
                    ({ feature }) => {
                        feature.detach();
                        feature.attach();
                    },
                ],
                ["the input source is removed", ({ removeInput }) => removeInput()],
                ["the feature is disposed", ({ feature }) => feature.dispose()],
            ];

            /** No pointer event was delivered from inside another one, and the pointer ends up released exactly once. */
            async function expectReleasedOnce(setup: Setup) {
                expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                // Later frames and the end of the session release nothing again.
                setup.frame();
                setup.frame();
                setup.fireEnd();
                setup.frame();
                expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
            }

            const pathsAndTeardowns = inputPaths.flatMap((path) => teardowns.map(([name, teardown]) => [path, name, teardown] as const));

            it.each(pathsAndTeardowns)("%s: when a pointer-down observer tears down (%s), the press is released once, after the down", async (path, _, teardown) => {
                const setup = await setUpInput(path);
                setup.onNext(PointerEventTypes.POINTERDOWN, () => teardown(setup));
                if (path === "select events") {
                    // A tap: both select events are waiting for the same frame, so the teardown drops the queued selectend.
                    setup.select("selectstart");
                    setup.select("selectend");
                    setup.frame();
                } else {
                    setup.press();
                }
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                await expectReleasedOnce(setup);
            });

            it.each(pathsAndTeardowns)(
                "%s: when a pointer-move observer tears down (%s) while the pointer is held, it is released once, after the move",
                async (path, _, teardown) => {
                    const setup = await setUpInput(path);
                    setup.press();
                    setup.onNext(PointerEventTypes.POINTERMOVE, () => teardown(setup));
                    setup.frame();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    await expectReleasedOnce(setup);
                }
            );

            it.each(pathsAndTeardowns)("%s: when a pointer-up observer tears down (%s), no second release follows", async (path, _, teardown) => {
                const setup = await setUpInput(path);
                setup.press();
                setup.onNext(PointerEventTypes.POINTERUP, () => teardown(setup));
                setup.release();
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                await expectReleasedOnce(setup);
            });

            it.each(pathsAndTeardowns)("%s: when the pointer was already released and then %s, no second release follows", async (path, _, teardown) => {
                const setup = await setUpInput(path, path === "screen touch" ? { disablePointerUpOnTouchOut: true } : undefined);
                setup.press();
                // A screen touch with disablePointerUpOnTouchOut is released right after its down.
                if (path !== "screen touch") {
                    setup.release();
                }
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                teardown(setup);
                await expectReleasedOnce(setup);
            });

            const sessionEndOrders: Array<[string, (setup: Setup) => Promise<void>]> = [
                [
                    "the session ends and its end observers remove the input source and detach the feature",
                    async (setup) => {
                        // As WebXRInput and the features manager do.
                        sessionManager.onXRSessionEnded.add(() => {
                            setup.removeInput();
                            setup.feature.detach();
                        });
                        setup.fireEnd();
                    },
                ],
                [
                    "the feature is detached, then the session ends",
                    async (setup) => {
                        setup.feature.detach();
                        setup.fireEnd();
                    },
                ],
                [
                    "the feature is detached, then XR is disposed",
                    async (setup) => {
                        setup.feature.detach();
                        sessionManager.dispose();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                    },
                ],
                [
                    "XR is disposed while the feature is attached",
                    async () => {
                        // dispose() clears onXRSessionEnded, so neither WebXRInput nor the features manager detach anything.
                        sessionManager.dispose();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                    },
                ],
                [
                    "the session ends, then the feature is disposed",
                    async (setup) => {
                        setup.fireEnd();
                        setup.feature.dispose();
                    },
                ],
                [
                    "XR is disposed and then its input sources, without a removal notification (as the default experience is disposed)",
                    async (setup) => {
                        // WebXRDefaultExperience.dispose(): the session is still shutting down when the inputs are disposed.
                        sessionManager.dispose();
                        setup.disposeInputs();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                    },
                ],
            ];

            it.each(inputPaths.flatMap((path) => sessionEndOrders.map(([name, end]) => [path, name, end] as const)))(
                "%s: a held pointer is released once when %s, without another frame",
                async (path, _, end) => {
                    const setup = await setUpInput(path);
                    setup.press();
                    if (path === "select events") {
                        // The selectend is waiting for a frame when the exit begins.
                        setup.select("selectend");
                    }
                    await end(setup);
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                    setup.frame();
                    setup.frame();
                    expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                }
            );

            it.each(inputPaths.flatMap((path) => [[path, "between frames", false] as const, [path, "from a pointer-down observer", true] as const]))(
                "%s: a feature detached and attached again %s keeps selecting with the input source",
                async (path, _, fromObserver) => {
                    const setup = await setUpInput(path);
                    const reattach = () => {
                        setup.feature.detach();
                        setup.feature.attach();
                    };
                    if (fromObserver) {
                        setup.onNext(PointerEventTypes.POINTERDOWN, reattach);
                        setup.press();
                    } else {
                        reattach();
                    }
                    const controllerData = (setup.feature as any)._controllers["input-0"];
                    expect(controllerData.detached).toBeFalsy();
                    expect(controllerData.id).not.toBe(setup.pointerId);

                    // The old pair's teardown runs on the next frame and leaves the new one alone.
                    scene.onBeforeRenderObservable.notifyObservers(scene);
                    expect((setup.feature as any)._controllers["input-0"]).toBe(controllerData);
                    expect(controllerData.laserPointer.isDisposed()).toBe(false);
                    expect(controllerData.selectionMesh.isDisposed()).toBe(false);

                    if (path !== "screen touch") {
                        // A computed pick for the new controller, then a new press. A screen touch is down from its first frame.
                        setup.frame();
                        setup.release();
                    }
                    setup.press();
                    const downs = setup.delivered.filter((event) => event.type === PointerEventTypes.POINTERDOWN && event.pointerId === controllerData.id);
                    expect(downs.length).toBe(1);
                }
            );

            /** Presses that wait for the session's end to be released, and whether that release completes or cancels them. */
            const waitingReleases: Array<[string, InputPath, "completed" | "canceled", (setup: Setup) => void]> = [
                ["a button still held", "gamepad button", "canceled", () => {}],
                ["a select still held", "select events", "canceled", () => {}],
                ["a select whose selectend waits for a frame", "select events", "completed", (setup) => setup.select("selectend")],
                ["a touch still held", "screen touch", "canceled", () => {}],
                ["a touch that ended and waits for a frame", "screen touch", "completed", (setup) => setup.removeInput()],
            ];

            it.each(waitingReleases.flatMap(([name, path, kind, prepare]) => [[name, path, kind, false, prepare] as const, [name, path, kind, true, prepare] as const]))(
                "%s (%s) when the feature is detached and the session ends: its release (%s) reaches the scene only if no end observer disposed it (disposed: %s)",
                async (_, path, kind, disposeScene, prepare) => {
                    const setup = await setUpInput(path);
                    setup.press();
                    prepare(setup);
                    setup.feature.detach();
                    const completed = vi.spyOn(scene, "simulatePointerUp");
                    const canceled = vi.spyOn(scene._inputManager, "_simulatePointerCancel");
                    if (disposeScene) {
                        sessionManager.onXRSessionEnded.add(() => scene.dispose());
                    }

                    setup.fireEnd();

                    // The release takes the path its kind says; a disposed scene gets neither.
                    expect(completed).toHaveBeenCalledTimes(!disposeScene && kind === "completed" ? 1 : 0);
                    expect(canceled).toHaveBeenCalledTimes(!disposeScene && kind === "canceled" ? 1 : 0);
                    // Either way the pointer is no longer held.
                    expect(scene.isDisposed).toBe(disposeScene);
                }
            );

            /** Ends the session without another frame in the two ways the feature's own session cleanup releases held pointers. */
            const cleanupEnds: Array<[string, (setup: Setup) => Promise<void>]> = [
                ["the session ends", async (setup) => setup.fireEnd()],
                [
                    "XR is disposed",
                    async () => {
                        sessionManager.dispose();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                    },
                ],
            ];

            it.each(inputPaths.flatMap((path) => cleanupEnds.map(([name, end]) => [path, name, end] as const)))(
                "%s: when %s with two pointers held and the first release's observer detaches the feature, both are released once and later cleanup still runs",
                async (path, _, end) => {
                    const setup = await setUpInput(path, undefined, { inputCount: 2 });
                    setup.press(0);
                    setup.press(1);
                    const laterCleanup = vi.fn();
                    sessionManager._onSessionCleanupObservable.add(laterCleanup);
                    setup.onNext(PointerEventTypes.POINTERUP, () => setup.feature.detach());

                    await end(setup);

                    expect(laterCleanup).toHaveBeenCalledTimes(1);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                    for (const index of [0, 1]) {
                        expect(setup.count(PointerEventTypes.POINTERDOWN, index)).toBe(1);
                        expect(setup.count(PointerEventTypes.POINTERUP, index)).toBe(1);
                    }
                    // The session is over, so the detach released every controller's meshes without waiting for a frame.
                    expect(Object.keys((setup.feature as any)._controllers)).toEqual([]);
                }
            );

            it.each(inputPaths.flatMap((path) => sessionEndOrders.map(([name, end]) => [path, name, end] as const)))(
                "%s: when %s, the release's observers can still find the controller by its pointer id",
                async (path, _, end) => {
                    const setup = await setUpInput(path);
                    setup.press();
                    let found: unknown = "not released";
                    setup.onNext(PointerEventTypes.POINTERUP, () => {
                        found = setup.feature.getXRControllerByPointerId(setup.pointerId);
                    });

                    await end(setup);

                    expect(found).toBe(setup.inputSource);
                }
            );

            /** Returns what the callback throws, or undefined. */
            function captureError(callback: () => void): unknown {
                try {
                    callback();
                } catch (error) {
                    return error;
                }
                return undefined;
            }

            const applicationError = new Error("application pointer-up observer failed");
            /**
             * Ways the session ends, first, while two pointers are held. Each returns the error the application sees, and says
             * which controllers it tears down.
             */
            const throwingEnds: Array<[string, (setup: Setup) => Promise<unknown>, { tornDown: number[] }]> = [
                [
                    "the session ends and its end observers detach the feature",
                    async (setup) => {
                        sessionManager.onXRSessionEnded.add(() => setup.feature.detach());
                        return captureError(() => setup.fireEnd());
                    },
                    { tornDown: [0, 1] },
                ],
                [
                    "the session ends and its end observers remove the input sources, then detach the feature",
                    async (setup) => {
                        // As WebXRInput and the features manager do. The throwing release interrupts this observer itself: the
                        // second input source is not removed and the feature is not detached by it.
                        sessionManager.onXRSessionEnded.add(() => {
                            setup.removeInput(0);
                            setup.removeInput(1);
                            setup.feature.detach();
                        });
                        return captureError(() => setup.fireEnd());
                    },
                    { tornDown: [0, 1] },
                ],
                [
                    "the feature is detached, then the session ends",
                    async (setup) => {
                        setup.feature.detach();
                        return captureError(() => setup.fireEnd());
                    },
                    { tornDown: [0, 1] },
                ],
                [
                    "XR is disposed while the feature is attached",
                    async () => {
                        // exitXRAsync catches the failed session end and reports it as a warning.
                        const warn = vi.spyOn(Logger, "Warn");
                        sessionManager.dispose();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                        return warn.mock.calls.some(([message]: unknown[]) => message === "Could not end XR session.") ? applicationError : undefined;
                    },
                    { tornDown: [0, 1] },
                ],
                [
                    "XR is disposed and then its input sources, without a removal notification (as the default experience is disposed)",
                    async (setup) => {
                        const warn = vi.spyOn(Logger, "Warn");
                        sessionManager.dispose();
                        setup.disposeInputs();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                        return warn.mock.calls.some(([message]: unknown[]) => message === "Could not end XR session.") ? applicationError : undefined;
                    },
                    { tornDown: [0, 1] },
                ],
            ];

            it.each(inputPaths.flatMap((path) => throwingEnds.map(([name, end, expected]) => [path, name, end, expected] as const)))(
                "%s: when %s and the first release's observer throws, the other pointer is still released, teardown completes and the error surfaces",
                async (path, _, end, expected) => {
                    const setup = await setUpInput(path, undefined, { inputCount: 2 });
                    setup.press(0);
                    setup.press(1);
                    const records = [0, 1].map((index) => (setup.feature as any)._controllers[`input-${index}`]);
                    setup.onNext(PointerEventTypes.POINTERUP, () => {
                        throw applicationError;
                    });

                    const surfaced = await end(setup);

                    expect(surfaced).toBe(applicationError);
                    for (const index of [0, 1]) {
                        expect(setup.count(PointerEventTypes.POINTERUP, index)).toBe(1);
                    }
                    for (const index of expected.tornDown) {
                        expect(records[index].laserPointer.isDisposed()).toBe(true);
                        expect(records[index].selectionMesh.isDisposed()).toBe(true);
                        expect((setup.feature as any)._controllers[`input-${index}`]).not.toBe(records[index]);
                    }
                    // The session is over, so the feature holds no controller, whichever observer the error interrupted.
                    expect(Object.keys((setup.feature as any)._controllers)).toEqual([]);
                    // The scene is kept, and no frame is needed to finish: later frames release nothing again.
                    expect(scene.isDisposed).toBe(false);
                    setup.frame();
                    setup.frame();
                    for (const index of [0, 1]) {
                        expect(setup.count(PointerEventTypes.POINTERDOWN, index)).toBe(1);
                        expect(setup.count(PointerEventTypes.POINTERUP, index)).toBe(1);
                    }
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                }
            );

            /** Ways the session ends, first, while two pointers are held: the ones above, and both controllers in one teardown. */
            const twoPointerEnds: Array<[string, (setup: Setup) => Promise<void>]> = [
                ...sessionEndOrders,
                [
                    "the session ends and its end observers detach the feature",
                    async (setup) => {
                        sessionManager.onXRSessionEnded.add(() => setup.feature.detach());
                        setup.fireEnd();
                    },
                ],
                [
                    "the session ends and its end observers remove both input sources, then detach the feature",
                    async (setup) => {
                        sessionManager.onXRSessionEnded.add(() => {
                            setup.removeInput(0);
                            setup.removeInput(1);
                            setup.feature.detach();
                        });
                        setup.fireEnd();
                    },
                ],
            ];

            it.each(
                inputPaths.flatMap((path) =>
                    twoPointerEnds.flatMap(([name, end]) => [[path, name, "does nothing", end, false] as const, [path, name, "detaches the feature", end, true] as const])
                )
            )(
                "%s: when %s with two pointers held and the first release's observer %s, each pointer is released and its meshes disposed before the next one's release starts",
                async (path, _, __, end, reentrant) => {
                    const setup = await setUpInput(path, undefined, { inputCount: 2 });
                    setup.press(0);
                    setup.press(1);
                    const feature = setup.feature as any;
                    const pointerIds = setup.inputs.map((input) => input.pointerId);
                    // What the application sees, in order: "up#0", "dispose#0", ...
                    const log: string[] = [];
                    scene.onPointerObservable.add((pointerInfo) => {
                        log.push(`up#${pointerIds.indexOf((pointerInfo.event as IPointerEvent).pointerId)}`);
                    }, PointerEventTypes.POINTERUP);
                    setup.inputs.forEach((input, index) => {
                        expect(input.pointerId).toBe(pointerIds[index]);
                        feature._controllers[`input-${index}`].laserPointer.onDisposeObservable.add(() => log.push(`dispose#${index}`));
                    });
                    // The number of held pointers whose release has started and not returned yet.
                    let releasing = 0;
                    let mostReleasingAtOnce = 0;
                    const releaseHeldPointer = feature._releaseHeldPointer;
                    feature._releaseHeldPointer = (controllerData: { pointerDownTriggered?: boolean }) => {
                        if (!controllerData.pointerDownTriggered) {
                            return releaseHeldPointer.call(feature, controllerData);
                        }
                        mostReleasingAtOnce = Math.max(mostReleasingAtOnce, ++releasing);
                        try {
                            return releaseHeldPointer.call(feature, controllerData);
                        } finally {
                            releasing--;
                        }
                    };
                    if (reentrant) {
                        setup.onNext(PointerEventTypes.POINTERUP, () => setup.feature.detach());
                    }

                    await end(setup);

                    expect(log).toEqual(["up#0", "dispose#0", "up#1", "dispose#1"]);
                    expect(mostReleasingAtOnce).toBe(1);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                }
            );

            /** Counts the button observers that will still be notified. */
            const liveObserverCount = (observable: Observable<any>) => observable.observers.filter((observer) => !observer._willBeUnregistered).length;

            it.each([
                ["detached and attached again", 1],
                ["detached and attached again twice", 2],
            ])("gamepad button: a feature %s before the input's profile loads selects once, with the live pointer", async (_, reattachments) => {
                const setup = await setUpInput("gamepad button", undefined, { deferProfile: true });
                for (let i = 0; i < reattachments; i++) {
                    setup.feature.detach();
                    setup.feature.attach();
                }
                setup.inputs[0].loadProfile();
                setup.frame();
                const live = (setup.feature as any)._controllers["input-0"];

                expect(liveObserverCount(setup.component.onButtonStateChangedObservable)).toBe(1);
                setup.press();
                const downs = setup.delivered.filter((event) => event.type === PointerEventTypes.POINTERDOWN);
                expect(downs.map((event) => event.pointerId)).toEqual([live.id]);
            });

            it("gamepad button: a feature detached before the input's profile loads does not subscribe to the button", async () => {
                const setup = await setUpInput("gamepad button", undefined, { deferProfile: true });
                setup.feature.detach();
                setup.inputs[0].loadProfile();

                expect(liveObserverCount(setup.component.onButtonStateChangedObservable)).toBe(0);
                setup.press();
                expect(setup.delivered.filter((event) => event.type === PointerEventTypes.POINTERDOWN)).toEqual([]);
            });

            /** A mesh the inputs' rays hit, with an OnPick action, and the picks and taps the scene delivers. */
            function setUpHitTarget() {
                const target = MeshBuilder.CreateBox("target", { size: 1 }, scene);
                // With a material, a pick hits a triangle and has a picked point (a gaze dwells on that point).
                target.material = new StandardMaterial("targetMaterial", scene);
                target.computeWorldMatrix(true);
                const onPick = vi.fn();
                target.actionManager = new ActionManager(scene);
                target.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickTrigger, onPick));
                const picks = vi.fn();
                const taps = vi.fn();
                scene.onPointerObservable.add(picks, PointerEventTypes.POINTERPICK);
                scene.onPointerObservable.add(taps, PointerEventTypes.POINTERTAP);
                return { target, onPick, picks, taps };
            }

            it.each(inputPaths.flatMap((path) => sessionEndOrders.map(([name, end]) => [path, name, end] as const)))(
                "%s: a press still held on a hit when %s is canceled: released once, without an OnPick action, POINTERPICK or POINTERTAP",
                async (path, _, end) => {
                    const hit = setUpHitTarget();
                    const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin });
                    setup.press();
                    expect((setup.feature as any)._controllers["input-0"].pick.pickedMesh).toBe(hit.target);

                    await end(setup);

                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(hit.onPick).not.toHaveBeenCalled();
                    expect(hit.picks).not.toHaveBeenCalled();
                    expect(hit.taps).not.toHaveBeenCalled();
                }
            );

            it.each(
                inputPaths.flatMap((path) =>
                    teardowns
                        // A screen touch whose input source is removed has ended: its release completes the press (see below).
                        .filter(([name]) => !(path === "screen touch" && name === "the input source is removed"))
                        .map(([name, teardown]) => [path, name, teardown] as const)
                )
            )(
                "%s: a press still held on a hit when %s during the session is canceled: released once, without an OnPick action, POINTERPICK or POINTERTAP",
                async (path, _, teardown) => {
                    const hit = setUpHitTarget();
                    const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin });
                    setup.press();

                    teardown(setup);
                    setup.frame();

                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(hit.onPick).not.toHaveBeenCalled();
                    expect(hit.picks).not.toHaveBeenCalled();
                    expect(hit.taps).not.toHaveBeenCalled();
                }
            );

            const completedReleases: Array<[string, InputPath, (setup: Setup) => Promise<void>]> = [
                ["the button is released", "gamepad button", async (setup) => setup.release()],
                [
                    "a selectend waits for a frame when the feature is detached and the session ends",
                    "select events",
                    async (setup) => {
                        setup.select("selectend");
                        setup.feature.detach();
                        setup.fireEnd();
                    },
                ],
                [
                    "a selectend and a new selectstart wait for a frame when the feature is detached and the session ends",
                    "select events",
                    async (setup) => {
                        setup.select("selectend");
                        setup.select("selectstart");
                        setup.feature.detach();
                        setup.fireEnd();
                    },
                ],
                [
                    "a selectend waits for a frame when XR is disposed",
                    "select events",
                    async (setup) => {
                        setup.select("selectend");
                        sessionManager.dispose();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                    },
                ],
                ["the touch ends", "screen touch", async (setup) => setup.release()],
                [
                    "the touch ends and the session ends before another frame",
                    "screen touch",
                    async (setup) => {
                        setup.removeInput();
                        setup.fireEnd();
                    },
                ],
            ];

            it.each(completedReleases)("a release the input made completes the press when %s (%s): one OnPick action, POINTERPICK and POINTERTAP", async (_, path, finish) => {
                const hit = setUpHitTarget();
                const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin });
                setup.press();

                await finish(setup);

                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                expect(hit.onPick).toHaveBeenCalledTimes(1);
                expect(hit.picks).toHaveBeenCalledTimes(1);
                expect(hit.taps).toHaveBeenCalledTimes(1);
            });

            /**
             * Ways a touch or a gaze-dwell press stops being delivered. It is the input that released the press only when
             * WebXRInput reported its input source removed while the session was running.
             */
            const inputEndings: Array<[string, (setup: Setup) => Promise<void>, "completed" | "canceled"]> = [
                [
                    "the input source is removed during the session",
                    async (setup) => {
                        setup.removeInput();
                        setup.frame();
                    },
                    "completed",
                ],
                [
                    "the input source is disposed during the session without a removal notification",
                    async (setup) => {
                        setup.disposeInputs();
                        setup.frame();
                    },
                    "canceled",
                ],
                [
                    "the session ends and its end observers remove the input source and detach the feature",
                    async (setup) => {
                        sessionManager.onXRSessionEnded.add(() => {
                            setup.removeInput();
                            setup.feature.detach();
                        });
                        setup.fireEnd();
                    },
                    "canceled",
                ],
                [
                    "XR is disposed and then its input sources, without a removal notification (as the default experience is disposed)",
                    async (setup) => {
                        sessionManager.dispose();
                        setup.disposeInputs();
                        await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
                    },
                    "canceled",
                ],
            ];

            it.each((["screen touch", "gaze dwell"] as const).flatMap((path) => inputEndings.map(([name, end, kind]) => [path, name, kind, end] as const)))(
                "%s: a press held on a hit when %s is %s",
                async (path, _, kind, end) => {
                    const hit = setUpHitTarget();
                    const setup = await setUpInput(path, path === "gaze dwell" ? { timeToSelect: 100 } : undefined, { aim: aimThroughOrigin });
                    setup.press();
                    expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);

                    await end(setup);

                    const clicks = kind === "completed" ? 1 : 0;
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                    expect(hit.picks).toHaveBeenCalledTimes(clicks);
                    expect(hit.taps).toHaveBeenCalledTimes(clicks);
                    // Nothing more is delivered for the pointer afterwards.
                    setup.frame();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);
                }
            );

            const { POINTERDOWN: DOWN, POINTERUP: UP, POINTERMOVE: MOVE } = PointerEventTypes;
            /** Each step, then the events delivered for the gaze pointer so far (before any further frame). */
            type GazeStep = [(setup: Setup) => void, number[]];
            const gazeDisposals: Array<[string, Partial<IWebXRControllerPointerSelectionOptions>, GazeStep[]]> = [
                [
                    "the dwell-down's observer removes the input source",
                    {},
                    [
                        [
                            (setup) => {
                                setup.onNext(DOWN, () => setup.removeInput());
                                setup.press();
                            },
                            [DOWN, UP],
                        ],
                    ],
                ],
                [
                    "the dwell-down's observer disposes the input source",
                    {},
                    [
                        [
                            (setup) => {
                                setup.onNext(DOWN, () => setup.inputSource._onDisposedObservable.notifyObservers(setup.inputSource));
                                setup.press();
                            },
                            [DOWN, UP],
                        ],
                    ],
                ],
                [
                    "the dwell-down's observer removes the input source, with the pointer up right after the down",
                    { disablePointerUpOnTouchOut: true },
                    [
                        [
                            (setup) => {
                                setup.onNext(DOWN, () => setup.removeInput());
                                setup.press();
                            },
                            [DOWN, UP],
                        ],
                    ],
                ],
                [
                    // Released at once, as before: the gaze's release does not wait for a frame.
                    "the input source is removed between frames after the dwell-down",
                    {},
                    [
                        [(setup) => setup.press(), [DOWN, MOVE]],
                        [(setup) => setup.removeInput(), [DOWN, MOVE, UP]],
                    ],
                ],
                [
                    // Detaching ends a gaze's press as it ends any held press: canceled, right after the down. The removal
                    // that follows has nothing left to release.
                    "the dwell-down's observer detaches the feature, then the input source is removed",
                    {},
                    [
                        [
                            (setup) => {
                                setup.onNext(DOWN, () => setup.feature.detach());
                                setup.press();
                            },
                            [DOWN, UP],
                        ],
                        [(setup) => setup.removeInput(), [DOWN, UP]],
                    ],
                ],
            ];

            it.each(gazeDisposals)("gaze dwell: when %s, the pointer up follows the down, never inside it", async (_, options, steps) => {
                setUpHitTarget();
                const setup = await setUpInput("gaze dwell", { timeToSelect: 100, ...options }, { aim: aimThroughOrigin });
                const start = setup.delivered.length;
                const eventsSoFar = () => setup.delivered.slice(start).filter((event) => event.pointerId === setup.pointerId);

                for (const [step, expected] of steps) {
                    step(setup);
                    expect(eventsSoFar().map((event) => event.type)).toEqual(expected);
                }
                // Later frames deliver nothing more for the input source.
                setup.frame();
                setup.frame();
                expect(eventsSoFar().map((event) => event.type)).toEqual(steps[steps.length - 1][1]);
                expect(eventsSoFar().filter((event) => event.nested)).toEqual([]);
            });

            type AnyPath = InputPath | "gaze dwell";
            const everyPath: AnyPath[] = [...inputPaths, "gaze dwell"];
            const touchOrGaze = (path: AnyPath) => path === "screen touch" || path === "gaze dwell";
            /** Whether the scene still holds a simulated press for the pointer (see InputManager._simulatePointerCancel). */
            const scenePressHeld = (pointerId: number) => (scene._inputManager as any)._simulatedPressedMeshes.has(pointerId) as boolean;

            /** A press of the given kind of input, held on a hit with an OnPick action. */
            async function holdOnHit(path: AnyPath) {
                const hit = setUpHitTarget();
                const setup = await setUpInput(path, path === "gaze dwell" ? { timeToSelect: 100 } : undefined, { aim: aimThroughOrigin });
                setup.press();
                expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);
                expect((setup.feature as any)._controllers["input-0"].pick.pickedMesh).toBe(hit.target);
                expect(scenePressHeld(setup.pointerId)).toBe(true);
                return { hit, setup };
            }

            /** Asserts one pointer up for the held press, completed or canceled, and that nothing more follows. */
            function expectEndedOnce(hit: ReturnType<typeof setUpHitTarget>, setup: Setup, kind: "completed" | "canceled") {
                const clicks = kind === "completed" ? 1 : 0;
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                expect(hit.picks).toHaveBeenCalledTimes(clicks);
                expect(hit.taps).toHaveBeenCalledTimes(clicks);
                expect(scenePressHeld(setup.pointerId)).toBe(false);
                expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                setup.frame();
                setup.frame();
                expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(1);
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
            }

            /**
             * Teardowns that end a press still held, during the session or as it ends. Each one cancels it, except the removal
             * of a touch's or a gaze's input source during the session: that is the input's own release, and completes it.
             */
            const forcedEndings: Array<[string, (setup: Setup) => Promise<void>, (path: AnyPath) => "completed" | "canceled"]> = [
                [
                    "the feature is detached",
                    async (setup) => {
                        setup.feature.detach();
                    },
                    () => "canceled",
                ],
                [
                    "the feature is detached and attached again",
                    async (setup) => {
                        setup.feature.detach();
                        setup.feature.attach();
                    },
                    () => "canceled",
                ],
                ["the feature is disposed", async (setup) => setup.feature.dispose(), () => "canceled"],
                ["the input source is disposed without a removal notification", async (setup) => setup.disposeInputs(), () => "canceled"],
                ["the input source is removed", async (setup) => setup.removeInput(), (path) => (touchOrGaze(path) ? "completed" : "canceled")],
                ["the session ends, with the feature attached and the input source kept", async (setup) => setup.fireEnd(), () => "canceled"],
                [
                    "the session ends and its end observers remove the input source and detach the feature",
                    async (setup) => {
                        sessionManager.onXRSessionEnded.add(() => {
                            setup.removeInput();
                            setup.feature.detach();
                        });
                        setup.fireEnd();
                    },
                    () => "canceled",
                ],
            ];

            it.each(everyPath.flatMap((path) => forcedEndings.map(([name, end, kind]) => [path, name, kind(path), end] as const)))(
                "%s: a press held on a hit when %s is %s, once, and the scene holds no press for its pointer afterwards",
                async (path, _, kind, end) => {
                    const { hit, setup } = await holdOnHit(path);

                    await end(setup);
                    setup.frame();

                    expectEndedOnce(hit, setup, kind);
                }
            );

            /**
             * Removals of the input source while its press is held, as WebXRInput reports them: the removal notification, then
             * the source's disposal. The feature's removal observer runs first; the release must not run inside it.
             */
            const heldRemovals: Array<[string, (setup: Setup) => void, (path: AnyPath) => "completed" | "canceled"]> = [
                [
                    "during the session, with a frame after it",
                    (setup) => {
                        setup.removeInput();
                        setup.frame();
                    },
                    (path) => (touchOrGaze(path) ? "completed" : "canceled"),
                ],
                [
                    "by an end observer of the session, before the feature is detached",
                    (setup) => {
                        sessionManager.onXRSessionEnded.add(() => setup.removeInput(), undefined, true, undefined, true);
                        setup.fireEnd();
                    },
                    () => "canceled",
                ],
            ];

            it.each(everyPath.flatMap((path) => heldRemovals.map(([name, remove, kind]) => [path, name, kind(path), remove] as const)))(
                "%s: when the input source of a held press is removed %s and an observer of its %s pointer up throws, a later subscriber of the removal still hears of it, before the up",
                async (path, _, kind, remove) => {
                    const { hit, setup } = await holdOnHit(path);
                    const order: string[] = [];
                    const removedSource = setup.inputSource;
                    // An application subscriber of the removal, after the feature's own (which runs first).
                    const xrInput = (setup.feature as any)._options.xrInput;
                    xrInput.onControllerRemovedObservable.add((source: unknown) => order.push(source === removedSource ? "removed" : "other removed"));
                    const error = new Error("pointer-up observer failed");
                    scene.onPointerObservable.add((pointerInfo) => {
                        if ((pointerInfo.event as IPointerEvent).pointerId === setup.pointerId) {
                            order.push("up");
                            throw error;
                        }
                    }, PointerEventTypes.POINTERUP);

                    let surfaced: unknown;
                    try {
                        remove(setup);
                    } catch (caught) {
                        surfaced = caught;
                    }

                    expect(surfaced).toBe(error);
                    expect(order).toEqual(["removed", "up"]);
                    // (The throwing observer stops the tap that a completed release would deliver after it.)
                    const clicks = kind === "completed" ? 1 : 0;
                    expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                    expect(hit.picks).toHaveBeenCalledTimes(clicks);
                    expect(scenePressHeld(setup.pointerId)).toBe(false);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                    // Nothing more follows, and the controller and its meshes are gone once the scene renders.
                    setup.frame();
                    scene.onBeforeRenderObservable.notifyObservers(scene);
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect((setup.feature as any)._controllers["input-0"]).toBeUndefined();
                }
            );

            it.each(everyPath)("%s: a removal reported without the source's disposal still releases the press once, before the meshes go", async (path) => {
                const { hit, setup } = await holdOnHit(path);
                const xrInput = (setup.feature as any)._options.xrInput;
                const { laserPointer } = (setup.feature as any)._controllers["input-0"];
                let meshAliveAtUp: boolean | undefined;
                scene.onPointerObservable.add(() => (meshAliveAtUp ??= !laserPointer.isDisposed()), PointerEventTypes.POINTERUP);

                xrInput.onControllerRemovedObservable.notifyObservers(setup.inputSource);
                setup.frame();
                scene.onBeforeRenderObservable.notifyObservers(scene);

                expectEndedOnce(hit, setup, touchOrGaze(path) ? "completed" : "canceled");
                expect(meshAliveAtUp).toBe(true);
                expect(laserPointer.isDisposed()).toBe(true);
            });

            /**
             * A removal that nothing is certain to follow: the input does not announce it (another input implementation, or
             * an application notifying the observable itself) and never disposes the source. Every pointer down still gets
             * its one pointer up or cancel, as a DOM pointer does. Outside a session no frame, session cleanup or disposal
             * can be waited for, so the release comes with the removal; during one it waits for the frame or the cleanup.
             */
            const unannouncedRemovals: Array<[string, (setup: Setup, reportRemoval: () => void) => void, (path: AnyPath) => "completed" | "canceled", (path: AnyPath) => number]> =
                [
                    [
                        "as the session ends, and then the feature is detached",
                        (setup, reportRemoval) => {
                            sessionManager.onXRSessionEnded.addOnce(() => {
                                reportRemoval();
                                setup.feature.detach();
                            });
                            setup.fireEnd();
                        },
                        () => "canceled",
                        () => 1,
                    ],
                    [
                        "as the session ends, after the feature was detached",
                        (setup, reportRemoval) => {
                            sessionManager.onXRSessionEnded.addOnce(() => {
                                setup.feature.detach();
                                reportRemoval();
                            });
                            setup.fireEnd();
                        },
                        () => "canceled",
                        () => 1,
                    ],
                    [
                        "during the session, and the feature is detached before the session ends without another frame",
                        (setup, reportRemoval) => {
                            reportRemoval();
                            setup.feature.detach();
                            setup.fireEnd();
                        },
                        (path) => (touchOrGaze(path) ? "completed" : "canceled"),
                        () => 0,
                    ],
                    [
                        "during the session, after the feature was detached, and the session ends without another frame",
                        (setup, reportRemoval) => {
                            setup.feature.detach();
                            reportRemoval();
                            setup.fireEnd();
                        },
                        () => "canceled",
                        // The detach released a gaze at once, as before; any other waits for a frame or the cleanup.
                        (path) => (path === "gaze dwell" ? 1 : 0),
                    ],
                ];

            it.each(everyPath.flatMap((path) => unannouncedRemovals.map(([name, end, kind, upsByThen]) => [path, name, kind(path), end, upsByThen(path)] as const)))(
                "%s: when a removal is reported without being announced or followed by the source's disposal, %s, the held press is %s exactly once and its meshes are released",
                async (path, _, kind, end, upsWhenReported) => {
                    const { hit, setup } = await holdOnHit(path);
                    const xrInput = (setup.feature as any)._options.xrInput;
                    let upsAfterRemoval = -1;
                    const reportRemoval = () => {
                        xrInput.onControllerRemovedObservable.notifyObservers(setup.inputSource);
                        upsAfterRemoval = setup.count(PointerEventTypes.POINTERUP);
                    };

                    end(setup, reportRemoval);

                    // Outside a session the release does not wait: the pointer is up when the removal has been reported. During
                    // one it waits for the frame or, here, the session's cleanup.
                    expect(upsAfterRemoval).toBe(upsWhenReported);
                    expect(sessionManager.inXRSession).toBe(false);
                    expect(Object.keys((setup.feature as any)._controllers)).toEqual([]);
                    expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
                    expect(setup.inputSource._onDisposedObservable.hasObservers()).toBe(false);
                    expectEndedOnce(hit, setup, kind);
                }
            );

            it.each(everyPath)(
                "%s: during the session, a removal that is not announced still leaves the press held until the next frame, after a later subscriber of the removal",
                async (path) => {
                    const { hit, setup } = await holdOnHit(path);
                    const xrInput = (setup.feature as any)._options.xrInput;
                    const laterSubscriber = vi.fn(() => expect(setup.count(PointerEventTypes.POINTERUP)).toBe(0));
                    xrInput.onControllerRemovedObservable.add(laterSubscriber);

                    xrInput.onControllerRemovedObservable.notifyObservers(setup.inputSource);

                    expect(laterSubscriber).toHaveBeenCalledTimes(1);
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(0);
                    scene.onBeforeRenderObservable.notifyObservers(scene);
                    expectEndedOnce(hit, setup, touchOrGaze(path) ? "completed" : "canceled");
                }
            );

            const gazeSwitches: Array<[string, (setup: Setup, padId: string, pressPad: () => void) => void]> = [
                ["the gamepad's button is pressed (switch on click)", (_, __, pressPad) => pressPad()],
                // The dwell's press is a simulated pointer down, which captures nothing.
                ["the application calls setAttachedController", (setup, padId) => expect(setup.feature.setAttachedController(padId)).toBe(true)],
                [
                    "the application calls setAttachedController while the scene has the gaze's pointer captured",
                    (setup, padId) => {
                        vi.spyOn(scene, "isPointerCaptured").mockReturnValue(true);
                        expect(setup.feature.setAttachedController(padId)).toBe(true);
                    },
                ],
            ];

            it.each(gazeSwitches)("gaze dwell: when selection switches from a held gaze to a gamepad because %s, the gaze press is canceled, not tapped", async (_, doSwitch) => {
                const { hit, setup } = await holdOnHit("gaze dwell");
                // A gamepad controller joins; the gaze stays the attached one.
                const pad = createInputSource("pad", "left");
                pad.getWorldPointerRayToRef = vi.fn();
                const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                pad.motionController = { getComponent: () => null, getMainComponent: () => component };
                const xrInput = (setup.feature as any)._options.xrInput;
                xrInput.controllers.push(pad);
                xrInput.onControllerAddedObservable.notifyObservers(pad);
                // The pad is not the attached controller, so it has no pick: its press switches selection to it.
                expect(setup.feature.attachedControllerId).toBe("input-0");
                const pressPad = () => {
                    sessionManager.inXRFrameLoop = true;
                    try {
                        component.changes = { pressed: { current: true, previous: false } };
                        component.onButtonStateChangedObservable.notifyObservers(component);
                    } finally {
                        sessionManager.inXRFrameLoop = false;
                    }
                };

                doSwitch(setup, "pad", pressPad);

                expect(setup.feature.attachedControllerId).toBe("pad");
                expectEndedOnce(hit, setup, "canceled");
                // The session's end has nothing left to release for the gaze.
                setup.fireEnd();
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
            });

            /** A tracked pointer's press held on a hit, and a second gamepad that selection can switch to. */
            async function holdGamepadWithSecondPad(path: "gamepad button" | "select events" = "gamepad button") {
                const hit = setUpHitTarget();
                const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin });
                setup.press();
                const pad = createInputSource("pad", "left");
                pad.getWorldPointerRayToRef = vi.fn();
                const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                pad.motionController = { getComponent: () => null, getMainComponent: () => component };
                const xrInput = (setup.feature as any)._options.xrInput;
                xrInput.controllers.push(pad);
                xrInput.onControllerAddedObservable.notifyObservers(pad);
                setup.frame();
                return { hit, setup };
            }

            it("gamepad button: when setAttachedController switches away from a held gamepad whose pointer the scene has captured, the press is released as before", async () => {
                const { hit, setup } = await holdGamepadWithSecondPad();
                vi.spyOn(scene, "isPointerCaptured").mockReturnValue(true);

                expect(setup.feature.setAttachedController("pad")).toBe(true);

                // A completed release with the last pick: one OnPick action, as before.
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                expect(hit.onPick).toHaveBeenCalledTimes(1);
                expect(scenePressHeld(setup.pointerId)).toBe(false);
            });

            it("gamepad button: when setAttachedController switches away from a held gamepad (a simulated press, not captured), the press is canceled once and nothing stays held", async () => {
                const { hit, setup } = await holdGamepadWithSecondPad();
                expect(scene.isPointerCaptured(setup.pointerId)).toBeFalsy();

                expect(setup.feature.setAttachedController("pad")).toBe(true);

                // Nothing is picked or tapped, as before; the press no longer stays held on the controller that is not selected.
                expectEndedOnce(hit, setup, "canceled");
                // The trigger's release and the session's end have nothing left to release.
                setup.release();
                setup.fireEnd();
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                expect(hit.onPick).not.toHaveBeenCalled();
            });

            it.each(["gamepad button", "select events"] as const)(
                "%s: a press that setAttachedController canceled is not completed when selection is switched back before the trigger is released",
                async (path) => {
                    const { hit, setup } = await holdGamepadWithSecondPad(path);
                    expect(setup.feature.setAttachedController("pad")).toBe(true);
                    setup.frame();
                    expect(setup.feature.setAttachedController("input-0")).toBe(true);
                    // The pointer has a pick again, on the target.
                    setup.frame();

                    setup.release();

                    expectEndedOnce(hit, setup, "canceled");
                    // The next press of the same trigger is an ordinary one.
                    setup.press();
                    setup.release();
                    expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(2);
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(2);
                    expect(hit.onPick).toHaveBeenCalledTimes(1);
                }
            );

            it.each(["gamepad button", "select events"] as const)(
                "%s: when a pre-pointer observer of the pointer down calls setAttachedController, the press is canceled after its down and nothing stays held",
                async (path) => {
                    const hit = setUpHitTarget();
                    const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin });
                    const pad = createInputSource("pad", "left");
                    pad.getWorldPointerRayToRef = vi.fn();
                    const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                    pad.motionController = { getComponent: () => null, getMainComponent: () => component };
                    const xrInput = (setup.feature as any)._options.xrInput;
                    xrInput.controllers.push(pad);
                    xrInput.onControllerAddedObservable.notifyObservers(pad);
                    setup.frame();
                    const order: string[] = [];
                    // Runs before the scene's input manager records the press.
                    const prePointer = scene.onPrePointerObservable.add(() => {
                        scene.onPrePointerObservable.remove(prePointer);
                        order.push("pre-pointer down");
                        expect(setup.feature.setAttachedController("pad")).toBe(true);
                    }, PointerEventTypes.POINTERDOWN);
                    scene.onPointerObservable.add(
                        (pointerInfo) => order.push(pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up"),
                        PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP
                    );

                    setup.press();

                    expect(order).toEqual(["pre-pointer down", "down", "up"]);
                    expect(setup.feature.attachedControllerId).toBe("pad");
                    expectEndedOnce(hit, setup, "canceled");
                    // The trigger's release and the session's end have nothing left to release.
                    setup.release();
                    setup.fireEnd();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(hit.onPick).not.toHaveBeenCalled();
                }
            );

            it.each(["gamepad button", "select events"] as const)(
                "%s: when a subscriber of a held controller's removal calls setAttachedController, the switch delivers nothing inside the removal: the press is canceled once, after the later subscribers",
                async (path) => {
                    const { hit, setup } = await holdGamepadWithSecondPad(path);
                    const xrInput = (setup.feature as any)._options.xrInput;
                    const order: string[] = [];
                    xrInput.onControllerRemovedObservable.add(() => {
                        order.push("subscriber switches selection");
                        expect(setup.feature.setAttachedController("pad")).toBe(true);
                    });
                    xrInput.onControllerRemovedObservable.add(() => order.push("later subscriber"));
                    const error = new Error("pointer-up observer failed");
                    scene.onPointerObservable.add(() => {
                        order.push("up");
                        throw error;
                    }, PointerEventTypes.POINTERUP);

                    // The removal completes; the release follows on the next frame, as for any removal during the session.
                    setup.removeInput();
                    expect(order).toEqual(["subscriber switches selection", "later subscriber"]);
                    expect(() => setup.frame()).toThrow(error);

                    expect(order).toEqual(["subscriber switches selection", "later subscriber", "up"]);
                    expect(hit.onPick).not.toHaveBeenCalled();
                    expect(scenePressHeld(setup.pointerId)).toBe(false);
                    setup.fireEnd();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                }
            );

            /**
             * A completed select (select, then selectend) whose release waits for the next frame when selection is switched.
             * The release stays that frame's: it is delivered once, with the pick of that frame, as without the switch.
             */
            const queuedReleases: Array<[string, boolean, boolean, "completed" | "released on nothing"]> = [
                ["and back before the next frame, the pointer still on the pressed mesh", true, false, "completed"],
                ["and back before the next frame, after the pressed mesh moved off the ray", true, true, "released on nothing"],
                // A controller that is not selected has no pick: its release clicks nothing.
                ["and selection stays there", false, false, "released on nothing"],
            ];

            it.each(queuedReleases)(
                "select events: when a completed select's release is waiting for its frame and setAttachedController switches away %s, the press is released once in that frame with that frame's pick",
                async (_, back, moveTarget, kind) => {
                    const { hit, setup } = await holdGamepadWithSecondPad("select events");
                    expect(scene.isPointerCaptured(setup.pointerId)).toBeFalsy();
                    // A controller that selection stays switched away from has no pick: its release has no target, and picks
                    // nothing at the scene's screen coordinates either.
                    const unrelated = back ? null : await setUpUnrelatedTargets();

                    // The input completes the action (select, then selectend); the release waits for the next frame.
                    setup.select("selectend");
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(0);
                    expect(setup.feature.setAttachedController("pad")).toBe(true);
                    if (back) {
                        setup.feature.setAttachedController("input-0");
                    }
                    expect(setup.feature.attachedControllerId).toBe(back ? "input-0" : "pad");
                    // The switch delivered nothing: not a click on the last frame's hit, and no cancel.
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(0);
                    if (moveTarget) {
                        hit.target.position.x = 10;
                        hit.target.computeWorldMatrix(true);
                    }
                    setup.frame();

                    const clicks = kind === "completed" ? 1 : 0;
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                    expect(hit.picks).toHaveBeenCalledTimes(clicks);
                    if (unrelated) {
                        unrelated.expectUntouched();
                        expect(hit.taps).not.toHaveBeenCalled();
                    }
                    expect(scenePressHeld(setup.pointerId)).toBe(false);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                    setup.frame();
                    setup.fireEnd();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                    expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                }
            );

            /** A selectend without select: the primary action was aborted (e.g. the source went away mid-press), not completed. */
            const abortedSelects: Array<[string, (setup: Setup) => void]> = [
                [
                    "setAttachedController switches away",
                    (setup) => {
                        expect(setup.feature.setAttachedController("pad")).toBe(true);
                        // Canceled by the switch, as a press still held is.
                        expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                        setup.frame();
                    },
                ],
                [
                    "setAttachedController switches away and back before the next frame",
                    (setup) => {
                        expect(setup.feature.setAttachedController("pad")).toBe(true);
                        expect(setup.feature.setAttachedController("input-0")).toBe(true);
                        setup.frame();
                    },
                ],
                ["its frame comes", (setup) => setup.frame()],
                [
                    "the feature is detached before its frame",
                    (setup) => {
                        setup.feature.detach();
                        setup.frame();
                    },
                ],
                ["the session ends before its frame", (setup) => setup.fireEnd()],
            ];

            it.each(abortedSelects)(
                "select events: a selectend without select does not complete the press: when %s, it is canceled once and nothing is clicked",
                async (_, finish) => {
                    const { hit, setup } = await holdGamepadWithSecondPad("select events");

                    setup.select("selectend", 0, true);
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(0);
                    finish(setup);

                    expectEndedOnce(hit, setup, "canceled");
                    setup.fireEnd();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                }
            );

            /**
             * Presses or releases the second controller's trigger (see holdGamepadWithSecondPad): pressed while it has no pick,
             * the click switches selection to it. Its own release afterwards is that controller's ordinary pointer up.
             */
            function clickPad(setup: Setup, pressed: boolean) {
                const pad = (setup.feature as any)._options.xrInput.controllers.find((controller: any) => controller.uniqueId === "pad");
                const component = pad.motionController.getMainComponent();
                sessionManager.inXRFrameLoop = true;
                try {
                    component.changes = { pressed: { current: pressed, previous: !pressed } };
                    component.onButtonStateChangedObservable.notifyObservers(component);
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
            }

            /**
             * Two primary actions of the same source before the next frame: A, held, is aborted (selectend alone), then B starts
             * and completes (selectstart, select, selectend). B's completion is B's: it does not release A, which is still held.
             */
            const abortedThenCompleted: Array<[string, (setup: Setup) => void]> = [
                [
                    "setAttachedController switches away",
                    (setup) => {
                        expect(setup.feature.setAttachedController("pad")).toBe(true);
                        expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                        setup.frame();
                    },
                ],
                [
                    "another controller's click switches selection",
                    (setup) => {
                        clickPad(setup, true);
                        expect(setup.feature.attachedControllerId).toBe("pad");
                        expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                        setup.frame();
                    },
                ],
                [
                    "the feature is detached",
                    (setup) => {
                        setup.feature.detach();
                        setup.frame();
                    },
                ],
                [
                    "the input source is disposed without a removal notification",
                    (setup) => {
                        setup.disposeInputs();
                        setup.frame();
                    },
                ],
                ["the session ends", (setup) => setup.fireEnd()],
            ];

            it.each(abortedThenCompleted)(
                "select events: when a held action is aborted and a second action of the same source completes before the next frame, and then %s, the held press is canceled once and nothing is clicked",
                async (_, finish) => {
                    const { hit, setup } = await holdGamepadWithSecondPad("select events");

                    setup.select("selectend", 0, true);
                    setup.select("selectstart");
                    setup.select("selectend");
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(0);
                    finish(setup);

                    expectEndedOnce(hit, setup, "canceled");
                    setup.fireEnd();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                }
            );

            it("select events: when a held action is aborted and a second action completes before the next frame, that frame cancels the first press and delivers the second as an ordinary click", async () => {
                const { hit, setup } = await holdGamepadWithSecondPad("select events");
                const ups: boolean[] = [];
                scene.onPointerObservable.add((pointerInfo) => ups.push(!!(pointerInfo.event as any)._pressCanceled), PointerEventTypes.POINTERUP);

                setup.select("selectend", 0, true);
                setup.select("selectstart");
                setup.select("selectend");
                setup.frame();

                // The first press is canceled, then the second is pressed and released on the target.
                expect(ups).toEqual([true, false]);
                expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(2);
                expect(hit.onPick).toHaveBeenCalledTimes(1);
                expect(hit.picks).toHaveBeenCalledTimes(1);
                expect(scenePressHeld(setup.pointerId)).toBe(false);
                setup.frame();
                setup.fireEnd();
                expect(ups).toEqual([true, false]);
            });

            /** Ways a held press can end before the next frame while its completed release waits for that frame. */
            const switchesOnClick: Array<[string, (setup: Setup) => void, "completed" | "aborted"]> = [
                ["a completed select", (setup) => setup.select("selectend"), "completed"],
                ["an aborted select", (setup) => setup.select("selectend", 0, true), "aborted"],
            ];

            it.each(switchesOnClick)(
                "select events: when %s's release is waiting for its frame and another controller's click switches selection, the press ends once and nothing is clicked or picked",
                async (_, end, kind) => {
                    const { hit, setup } = await holdGamepadWithSecondPad("select events");
                    const unrelated = await setUpUnrelatedTargets();

                    end(setup);
                    clickPad(setup, true);
                    expect(setup.feature.attachedControllerId).toBe("pad");
                    // A completed release stays its frame's; a press still held (aborted, not yet applied) is ended by the switch.
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(kind === "completed" ? 0 : 1);
                    setup.frame();

                    expectEndedOnce(hit, setup, "canceled");
                    unrelated.expectUntouched();
                }
            );

            /**
             * Targets the switched-away pointer's release must not reach: a sprite and a utility layer mesh, both under the
             * scene's screen coordinates, where an ordinary pointer up without a mesh picks.
             */
            async function setUpUnrelatedTargets() {
                const manager = new SpriteManager("sprites", "", 1, 64, scene);
                // The renderer loads its shaders asynchronously; let it finish before the test ends.
                await vi.waitUntil(() => (manager.spriteRenderer as any)._shadersLoaded === true);
                // The scene registers a new component's pointer stages the next time it renders: register the sprite
                // component's now, so that an ordinary pointer up reaches scene.pickSprite (see the control case below).
                (scene as any)._registerTransientComponents();
                const sprite = new Sprite("unrelated", manager);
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
                const layerHits = vi.fn();
                layer.utilityLayerScene.onPointerObservable.add((pointerInfo) => {
                    if (pointerInfo.pickInfo?.hit) {
                        layerHits(pointerInfo.type);
                    }
                });
                return {
                    expectUntouched: () => {
                        expect(spriteActions).not.toHaveBeenCalled();
                        expect(layerHits).not.toHaveBeenCalled();
                        layer.dispose();
                    },
                    expectReached: () => {
                        // OnPickUpTrigger and OnPickTrigger
                        expect(spriteActions).toHaveBeenCalledTimes(2);
                        expect(layerHits).toHaveBeenCalledWith(PointerEventTypes.POINTERUP);
                        layer.dispose();
                    },
                };
            }

            it("control case: an ordinary pointer up with an empty pick and no ray reaches the unrelated sprite and utility layer mesh at the screen coordinates", async () => {
                const unrelated = await setUpUnrelatedTargets();

                scene.simulatePointerUp(new PickingInfo(), { pointerId: 999, pointerType: "xr" });

                unrelated.expectReached();
            });

            it.each(["gamepad button", "select events"] as const)(
                "%s: when near interaction takes over a held pointer and the input then releases it, the press ends once on no target: nothing is clicked or picked",
                async (path) => {
                    const { hit, setup } = await holdOnHit(path);
                    const unrelated = await setUpUnrelatedTargets();
                    setup.feature._setPointerSelectionDisabledByPointerId(setup.pointerId, true);
                    setup.frame();
                    expect((setup.feature as any)._controllers["input-0"].pick).toBeNull();

                    setup.release();

                    expectEndedOnce(hit, setup, "canceled");
                    unrelated.expectUntouched();
                    setup.fireEnd();
                    expect(setup.count(PointerEventTypes.POINTERUP)).toBe(1);
                }
            );

            /**
             * Far and near interaction on the same input, both features attached. Near interaction is the real feature, its
             * sphere picks stubbed so that the test decides when the input touches or only hovers a near target. Each feature's
             * controller has a pointer id of its own (see WebXRSessionManager._allocatePointerId); the handoff is matched by
             * the input source. Logged: every pointer down and up the scene delivers, by pointer type ("xr" is this feature's,
             * "xr-near" near interaction's).
             */
            async function setUpFarAndNear(path: "gamepad button" | "select events") {
                const hit = setUpHitTarget();
                const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin });
                const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
                // Off the far ray, which runs along +z through the origin.
                nearTarget.position.x = 3;
                nearTarget.computeWorldMatrix(true);
                if (path === "gamepad button") {
                    // A motion controller's interaction point is in front of its pointer.
                    setup.inputSource.pointer.rotationQuaternion = Quaternion.Identity();
                } else {
                    // A tracked hand, which selects with select events; no joint pose is needed, the sphere picks are stubbed.
                    setup.inputSource.inputSource.hand = new Map();
                }
                const near = new WebXRNearInteraction(sessionManager, { xrInput: setup.xrInput, farInteractionFeature: setup.feature, useUtilityLayer: false });
                near.attach();
                // Without a utility layer, near interaction's touch sphere is in the scene, at the controller, on the far ray.
                (near as any)._controllers["input-0"].touchCollisionMesh.isPickable = false;
                let reach: "nothing" | "hover" | "touch" = "nothing";
                vi.spyOn(near as any, "_pickWithSphere").mockImplementation((...args: unknown[]) => {
                    // The hover sphere is the largest; a touch reaches the near pick sphere too.
                    if (reach === "touch" || (reach === "hover" && (args[1] as number) >= 0.1)) {
                        const pick = new PickingInfo();
                        pick.hit = true;
                        pick.pickedMesh = nearTarget;
                        pick.pickedPoint = new Vector3(2.5, 0, 0);
                        pick.distance = 0.01;
                        return pick;
                    }
                    return null;
                });
                const log: string[] = [];
                scene.onPointerObservable.add((pointerInfo) => {
                    const event = pointerInfo.event as IPointerEvent;
                    const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up";
                    log.push(`${event.pointerType} ${kind}${event._pressCanceled ? " canceled" : ""} on ${pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing"}`);
                }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
                const run = (step: HandoffStep) => {
                    switch (step) {
                        case "far press":
                            return setup.press();
                        case "far release":
                            return setup.release();
                        case "near touch":
                        case "near hover":
                            reach = step === "near touch" ? "touch" : "hover";
                            return setup.frame();
                        case "near leaves":
                            reach = "nothing";
                            setup.frame();
                            // The far pointer picks again from the frame after the one in which near interaction let it go.
                            return setup.frame();
                        case "session ends":
                            return setup.fireEnd();
                    }
                };
                const nearPointerId: number = (near as any)._controllers["input-0"].id;
                return { hit, setup, log, run, nearPointerId };
            }

            type HandoffStep = "far press" | "far release" | "near touch" | "near hover" | "near leaves" | "session ends";
            /**
             * The handoffs between a far press and a near touch of the same input. Each press gets exactly one pointer up, for
             * the target its pointer down was for (Pointer Events); a far press that near interaction takes over is canceled
             * before the near pointer down, with no target, and its later release delivers nothing.
             */
            const handoffs: Array<[string, HandoffStep[], string[]]> = [
                [
                    "far press, near touch, far release, near leaves",
                    ["far press", "near touch", "far release", "near leaves"],
                    ["xr down on target", "xr up canceled on nothing", "xr-near down on nearTarget", "xr-near up on nearTarget"],
                ],
                [
                    "far press, near touch, near leaves, far release, then an ordinary far click",
                    ["far press", "near touch", "near leaves", "far release", "far press", "far release"],
                    ["xr down on target", "xr up canceled on nothing", "xr-near down on nearTarget", "xr-near up on nearTarget", "xr down on target", "xr up on target"],
                ],
                [
                    "near touch, far press, far release, near leaves",
                    ["near touch", "far press", "far release", "near leaves"],
                    ["xr-near down on nearTarget", "xr-near up on nearTarget"],
                ],
                [
                    "near touch, far press, near leaves, far release, then an ordinary far click",
                    ["near touch", "far press", "near leaves", "far release", "far press", "far release"],
                    ["xr-near down on nearTarget", "xr-near up on nearTarget", "xr down on target", "xr up on target"],
                ],
                [
                    "far press, near hover (no near press), far release, near leaves",
                    ["far press", "near hover", "far release", "near leaves"],
                    ["xr down on target", "xr up canceled on nothing"],
                ],
                [
                    "far press, near touch, session ends",
                    ["far press", "near touch", "session ends"],
                    ["xr down on target", "xr up canceled on nothing", "xr-near down on nearTarget"],
                ],
                ["near touch, far press, session ends", ["near touch", "far press", "session ends"], ["xr-near down on nearTarget"]],
            ];

            it.each((["gamepad button", "select events"] as const).flatMap((path) => handoffs.map(([name, steps, expected]) => [path, name, steps, expected] as const)))(
                "%s with near interaction: %s: each press is ended once, for its own target",
                async (path, _, steps, expected) => {
                    const { hit, setup, log, run } = await setUpFarAndNear(path);
                    for (const step of steps) {
                        run(step);
                    }
                    setup.frame();

                    // This feature's pointer events ("xr") are checked in full. Near interaction's are checked in full on the
                    // gamepad path during the session; on the select path it also ends its touch on any selectend, and at the
                    // session's end it tears down on its own: there, only the order matters, a far cancel before the near down.
                    const far = (entries: readonly string[]) => entries.filter((entry) => entry.startsWith("xr "));
                    expect(far(log)).toEqual(far(expected));
                    if (path === "gamepad button" && !steps.includes("session ends")) {
                        expect(log).toEqual(expected);
                    }
                    const nearDown = log.indexOf("xr-near down on nearTarget");
                    expect(nearDown).toBe(expected.indexOf("xr-near down on nearTarget"));
                    // A far press that was canceled clicked nothing; an ordinary far click clicked its target once.
                    expect(hit.onPick).toHaveBeenCalledTimes(far(expected).filter((entry) => entry === "xr up on target").length);
                    if (!steps.includes("session ends")) {
                        expect(scenePressHeld(setup.pointerId)).toBe(false);
                    }
                }
            );

            it("gamepad button with near interaction: releasing the far trigger while the near target is still held leaves the near press held, and the near target's release completes it", async () => {
                const { setup, log, run, nearPointerId } = await setUpFarAndNear("gamepad button");
                expect(nearPointerId).not.toBe(setup.pointerId);
                run("far press");
                run("near touch");
                const nearPress = (scene._inputManager as any)._simulatedPressedMeshes.get(nearPointerId);
                expect(nearPress?.name).toBe("nearTarget");

                run("far release");
                setup.frame();

                expect(log).toEqual(["xr down on target", "xr up canceled on nothing", "xr-near down on nearTarget"]);
                expect((scene._inputManager as any)._simulatedPressedMeshes.get(nearPointerId)).toBe(nearPress);
                run("near leaves");
                expect(log.slice(3)).toEqual(["xr-near up on nearTarget"]);
            });

            /**
             * Far selection and near interaction on two inputs, near interaction enabled on both. When each feature numbered its
             * own pointers, the first input's near pointer could get the second input's far pointer id (after earlier sessions,
             * or a feature attached again): `nearIdOffset` sets near interaction's old counter that way (with the default, the
             * first input's near id would be the second input's far id). The session now gives every controller an id of its
             * own, and the old counter is unused. `reach` decides, per input, what the near spheres find: nothing, a hover or a
             * touch. Logged: every pointer down and up the scene delivers, with its pointer type and id.
             */
            async function setUpTwoInputsWithNear(path: "gamepad button" | "select events", nearIdOffset = 1) {
                const hit = setUpHitTarget();
                const setup = await setUpInput(path, undefined, { aim: aimThroughOrigin, inputCount: 2 });
                const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
                nearTarget.position.x = 3;
                nearTarget.computeWorldMatrix(true);
                for (const input of setup.inputs) {
                    if (path === "gamepad button") {
                        input.inputSource.pointer.rotationQuaternion = Quaternion.Identity();
                    } else {
                        input.inputSource.inputSource.hand = new Map();
                    }
                }
                (WebXRNearInteraction as any)._IdCounter = setup.inputs[0].pointerId + nearIdOffset;
                const near = new WebXRNearInteraction(sessionManager, {
                    xrInput: setup.xrInput,
                    farInteractionFeature: setup.feature,
                    useUtilityLayer: false,
                    enableNearInteractionOnAllControllers: true,
                });
                near.attach();
                const nearIds: number[] = setup.inputs.map((_, index) => {
                    const controllerData = (near as any)._controllers[`input-${index}`];
                    controllerData.touchCollisionMesh.isPickable = false;
                    return controllerData.id;
                });
                const reach: Array<"nothing" | "hover" | "touch"> = setup.inputs.map(() => "nothing");
                vi.spyOn(near as any, "_pickWithSphere").mockImplementation((...args: unknown[]) => {
                    const inputReach = reach[nearIds.indexOf((args[0] as { id: number }).id)];
                    if (inputReach === "touch" || (inputReach === "hover" && (args[1] as number) >= 0.1)) {
                        const pick = new PickingInfo();
                        pick.hit = true;
                        pick.pickedMesh = nearTarget;
                        pick.pickedPoint = new Vector3(2.5, 0, 0);
                        pick.distance = 0.01;
                        return pick;
                    }
                    return null;
                });
                const log: string[] = [];
                scene.onPointerObservable.add((pointerInfo) => {
                    const event = pointerInfo.event as IPointerEvent;
                    const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up";
                    log.push(`${event.pointerType} ${event.pointerId} ${kind}${event._pressCanceled ? " canceled" : ""} on ${pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing"}`);
                }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
                return { hit, setup, near, nearIds, reach, log };
            }

            it.each(["gamepad button", "select events"] as const)(
                "%s with near interaction on two inputs: every controller dispatches with a pointer id of its own, so a far press held on one input and a near touch of the other are released independently",
                async (path) => {
                    const { hit, setup, nearIds, reach, log } = await setUpTwoInputsWithNear(path);
                    const farIds = setup.inputs.map((input) => input.pointerId);
                    expect(new Set([...farIds, ...nearIds]).size).toBe(4);
                    const farControllers = (setup.feature as any)._controllers;
                    const pressedMeshes = (scene._inputManager as any)._simulatedPressedMeshes as Map<number, { name: string } | null>;
                    setup.press(1);

                    // The first input's near touch, while the second input's far press is held
                    reach[0] = "touch";
                    setup.frame();

                    expect(farControllers["input-0"].disabledByNearInteraction).toBe(true);
                    expect(farControllers["input-1"].disabledByNearInteraction).toBe(false);
                    expect(log).toEqual([`xr ${farIds[1]} down on target`, `xr-near ${nearIds[0]} down on nearTarget`]);
                    expect(pressedMeshes.get(farIds[1])?.name).toBe("target");
                    expect(pressedMeshes.get(nearIds[0])?.name).toBe("nearTarget");

                    // The far release completes the far press only
                    setup.release(1);
                    setup.frame();
                    expect(log.slice(2)).toEqual([`xr ${farIds[1]} up on target`]);
                    expect(hit.onPick).toHaveBeenCalledTimes(1);
                    expect(pressedMeshes.get(nearIds[0])?.name).toBe("nearTarget");

                    // The near touch ends when the fingertip leaves
                    reach[0] = "nothing";
                    setup.frame();
                    setup.frame();
                    expect(log.slice(3)).toEqual([`xr-near ${nearIds[0]} up on nearTarget`]);
                    expect(pressedMeshes.size).toBe(0);
                    expect(farControllers["input-0"].disabledByNearInteraction).toBe(false);
                }
            );

            it.each(["gamepad button", "select events"] as const)(
                "%s with near interaction on two inputs: an observer of the far cancel that the first handoff sends detaches near interaction, and the frame goes on without it",
                async (path) => {
                    const { setup, near, reach, log } = await setUpTwoInputsWithNear(path, 0);
                    const farId = setup.inputs[0].pointerId;
                    setup.press(0);
                    scene.onPointerObservable.add((pointerInfo) => {
                        if ((pointerInfo.event as IPointerEvent)._pressCanceled) {
                            near.detach();
                        }
                    }, PointerEventTypes.POINTERUP);

                    reach[0] = "hover";
                    reach[1] = "hover";
                    expect(() => setup.frame()).not.toThrow();
                    setup.frame();

                    expect(near.attached).toBe(false);
                    expect(log).toEqual([`xr ${farId} down on target`, `xr ${farId} up canceled on nothing`]);
                }
            );

            /**
             * A select whose select and selectend arrived before the frame in which near interaction takes the pointer over: the
             * input completed the press, so it completes, on the far pointer's pick of that frame, and is a click if that pick is
             * on its target. An aborted action (selectend alone) is canceled, as a press still held is. Also when the takeover
             * comes while a pointer event of the far feature is being delivered (an observer of its pointer move).
             */
            it.each([
                ["a completed select", false, false, ["xr down on target", "xr up on target"], 1],
                ["an aborted select", true, false, ["xr down on target", "xr up canceled on nothing"], 0],
                ["a completed select (the takeover during a far pointer move)", false, true, ["xr down on target", "xr up on target"], 1],
                ["an aborted select (the takeover during a far pointer move)", true, true, ["xr down on target", "xr up canceled on nothing"], 0],
            ] as const)(
                "select events with near interaction: %s, its selectend waiting for the frame in which near interaction takes the pointer over",
                async (_, aborted, duringMove, expected, clicks) => {
                    const { hit, setup, log, run } = await setUpFarAndNear("select events");
                    run("far press");
                    setup.select("selectend", 0, aborted);
                    if (duringMove) {
                        const xrController = setup.inputSource;
                        setup.onNext(PointerEventTypes.POINTERMOVE, () => setup.feature._setPointerSelectionDisabledByPointerId(setup.pointerId, true, xrController));
                    }

                    run("near hover");
                    setup.frame();

                    expect(log).toEqual(expected);
                    expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                }
            );

            /**
             * The same completed select, near interaction running first in the frame: this feature was attached again after it
             * (or near interaction was attached first), so the far pointer's last pick at the takeover is the previous frame's.
             * The target moved off the ray in between. The completion is resolved against the ray of the takeover frame: it
             * picks nothing there, and is not a click on the target it left.
             */
            it.each([
                ["its target moved off the ray", true, ["xr down on target", "xr up on nothing"], 0],
                ["its target still on the ray", false, ["xr down on target", "xr up on target"], 1],
            ] as const)(
                "select events with near interaction running first in the frame: a completed select whose selectend waits for the takeover frame, %s, completes on that frame's pick",
                async (_, moveTarget, expected, clicks) => {
                    const { hit, setup, log, run } = await setUpFarAndNear("select events");
                    // This feature attached again: its frame observer now runs after near interaction's
                    setup.feature.detach();
                    setup.feature.attach();
                    setup.frame();
                    run("far press");
                    setup.select("selectend");
                    if (moveTarget) {
                        const target = scene.getMeshByName("target")!;
                        target.position.x = 10;
                        target.computeWorldMatrix(true);
                    }

                    run("near hover");
                    setup.frame();

                    expect(log).toEqual(expected);
                    expect(hit.onPick).toHaveBeenCalledTimes(clicks);
                    expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
                }
            );

            it("select events with near interaction running first in the frame: a selection predicate that detaches this feature during the takeover's repick leaves the press its one pointer up", async () => {
                const { hit, setup, log, run } = await setUpFarAndNear("select events");
                setup.feature.detach();
                setup.feature.attach();
                setup.frame();
                run("far press");
                setup.select("selectend");
                let detachDuringPick = false;
                setup.feature.raySelectionPredicate = () => {
                    if (detachDuringPick) {
                        detachDuringPick = false;
                        setup.feature.detach();
                    }
                    return true;
                };
                detachDuringPick = true;

                run("near hover");
                setup.frame();
                setup.frame();

                expect(setup.feature.attached).toBe(false);
                expect(log.filter((entry) => entry.startsWith("xr up"))).toHaveLength(1);
                expect(log[0]).toBe("xr down on target");
                expect(hit.onPick.mock.calls.length).toBeLessThanOrEqual(1);
                expect(scenePressHeld(setup.pointerId)).toBe(false);
            });

            it("gamepad button with near interaction: a near touch held when the session ends gets one canceled pointer up and leaves no press behind, session after session on the same scene", async () => {
                const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
                nearTarget.position.x = 3;
                nearTarget.computeWorldMatrix(true);
                const log: string[] = [];
                scene.onPointerObservable.add((pointerInfo) => {
                    const event = pointerInfo.event as IPointerEvent;
                    const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up";
                    log.push(`${event.pointerType} ${event.pointerId} ${kind}${event._pressCanceled ? " canceled" : ""}`);
                }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
                const inputManager = scene._inputManager as any;

                for (let session = 0; session < 3; session++) {
                    const { fireEnd } = await startSession();
                    const { feature, xrInput } = createAttachedFeature();
                    const inputSource = createInputSource(`input-${session}`, "right");
                    inputSource.getWorldPointerRayToRef = vi.fn();
                    inputSource.pointer.rotationQuaternion = Quaternion.Identity();
                    const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                    inputSource.motionController = { getComponent: () => null, getMainComponent: () => component };
                    xrInput.controllers.push(inputSource);
                    xrInput.onControllerAddedObservable.notifyObservers(inputSource);
                    const near = new WebXRNearInteraction(sessionManager, { xrInput, farInteractionFeature: feature, useUtilityLayer: false });
                    near.attach();
                    const nearId: number = (near as any)._controllers[`input-${session}`].id;
                    (near as any)._controllers[`input-${session}`].touchCollisionMesh.isPickable = false;
                    vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
                        const pick = new PickingInfo();
                        pick.hit = true;
                        pick.pickedMesh = nearTarget;
                        pick.pickedPoint = new Vector3(2.5, 0, 0);
                        pick.distance = 0.01;
                        return pick;
                    });
                    // The features manager detaches the features when the session ends: XR is no longer active by then.
                    sessionManager.onXRSessionEnded.addOnce(() => {
                        near.detach();
                        feature.detach();
                    });
                    sessionManager.inXRFrameLoop = true;
                    sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);
                    sessionManager.inXRFrameLoop = false;
                    expect(log).toEqual([`xr-near ${nearId} down`]);
                    expect(inputManager._simulatedPressedMeshes.get(nearId)).toBe(nearTarget);

                    fireEnd();

                    expect(log).toEqual([`xr-near ${nearId} down`, `xr-near ${nearId} up canceled`]);
                    expect(inputManager._simulatedPressedMeshes.size).toBe(0);
                    expect(inputManager._simulatedPresses.size).toBe(0);
                    log.length = 0;
                    near.dispose();
                    feature.dispose();
                }
            });

            it("retires utility-layer hover on near takeover even when the far ray missed, and re-enables far selection if pointer-out detaches near", async () => {
                await startSession();
                const { feature, xrInput } = createAttachedFeature({
                    enablePointerSelectionOnAllControllers: true,
                    disableScenePointerVectorUpdate: true,
                });
                const controller = createInputSource("handoff-0", "right");
                controller.getWorldPointerRayToRef = (ray) => {
                    ray.origin.set(0, 0, -5);
                    ray.direction.set(0, 0, 1);
                    ray.length = 100;
                };
                controller.pointer.rotationQuaternion = Quaternion.Identity();
                (controller.inputSource as any).gamepad = {};
                const triggerComponent = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                controller.motionController = { getComponent: () => null, getMainComponent: () => triggerComponent } as any;
                const unrelated = createInputSource("handoff-1", "left");
                // Leave unrelated without a gamepad so near interaction does not own its inhibition state
                (unrelated.inputSource as any).gamepad = null;
                unrelated.getWorldPointerRayToRef = (ray) => {
                    ray.origin.set(10, 0, -5);
                    ray.direction.set(0, 0, 1);
                    ray.length = 100;
                };
                unrelated.pointer.rotationQuaternion = Quaternion.Identity();
                xrInput.controllers.push(controller, unrelated);
                xrInput.onControllerAddedObservable.notifyObservers(controller);
                xrInput.onControllerAddedObservable.notifyObservers(unrelated);

                const near = new WebXRNearInteraction(sessionManager, {
                    xrInput,
                    farInteractionFeature: feature,
                    enableNearInteractionOnAllControllers: true,
                    useUtilityLayer: false,
                });
                near.attach();
                const farId: number = (feature as any)._controllers["handoff-0"].id;
                const unrelatedNearId: number = (near as any)._controllers["handoff-1"].id;
                (near as any)._controllers["handoff-0"].touchCollisionMesh.isPickable = false;
                (near as any)._controllers["handoff-1"].touchCollisionMesh.isPickable = false;

                const utilityLayer = new UtilityLayerRenderer(scene, true);
                const utilityCamera = new FreeCamera("utilCam", new Vector3(0, 0, -5), utilityLayer.utilityLayerScene);
                utilityLayer.setRenderCamera(utilityCamera);
                utilityLayer.onlyCheckPointerDownEvents = false;
                utilityLayer.utilityLayerScene.autoClearDepthAndStencil = false;
                utilityLayer.pickUtilitySceneFirst = false;
                const utilMesh = MeshBuilder.CreateBox("utilHoverBox", { size: 2 }, utilityLayer.utilityLayerScene);
                utilMesh.computeWorldMatrix(true);
                const utilOuts: number[] = [];
                let detachNearOnOut = false;
                // A real utility-layer consumer enters hover from the routed POINTERMOVE on utilityLayerScene
                // (without seeding utilityLayerScene._inputManager) and retires hover on simulated pointer-out.
                const hoveredByUtilityConsumer = new Map<number, unknown>();
                utilityLayer.utilityLayerScene.onPointerObservable.add((pi) => {
                    if (pi.type === PointerEventTypes.POINTERMOVE && pi.pickInfo?.hit && pi.pickInfo.pickedMesh) {
                        hoveredByUtilityConsumer.set((pi.event as IPointerEvent).pointerId, pi.pickInfo.pickedMesh);
                    }
                });
                utilityLayer.utilityLayerScene._inputManager._onSimulatedPointerOutObservable.add((pointerId) => {
                    if (hoveredByUtilityConsumer.delete(pointerId)) {
                        utilOuts.push(pointerId);
                        if (detachNearOnOut && pointerId === farId) {
                            near.detach();
                        }
                    }
                });
                const utilPick = new PickingInfo();
                utilPick.hit = true;
                utilPick.pickedMesh = utilMesh;
                utilPick.pickedPoint = Vector3.Zero();
                vi.spyOn(utilityLayer.utilityLayerScene, "pick").mockReturnValue(utilPick);

                const missPick = new PickingInfo();
                missPick.hit = false;
                const farTarget = MeshBuilder.CreateBox("farTargetAfterDetach", { size: 2 }, scene);
                farTarget.position.set(0, 0, 0);
                farTarget.computeWorldMatrix(true);
                const hitPick = new PickingInfo();
                hitPick.hit = true;
                hitPick.pickedMesh = farTarget;
                hitPick.pickedPoint = Vector3.Zero();

                let mainPick: PickingInfo = missPick;
                vi.spyOn(scene, "pickWithRay").mockImplementation(() => mainPick);

                // Inhibit unrelated controller independently of handoff-0's near record
                feature._setPointerSelectionDisabledByPointerId(unrelatedNearId, true, unrelated);

                let nearHits = false;
                vi.spyOn(near as any, "_pickWithSphere").mockImplementation((controllerData: any) => {
                    const pick = new PickingInfo();
                    if (nearHits && controllerData?.xrController?.uniqueId !== "handoff-1") {
                        pick.hit = true;
                        pick.pickedMesh = farTarget;
                        pick.pickedPoint = new Vector3(1, 0, 0);
                        pick.distance = 0.05;
                    }
                    return pick;
                });

                const runFrame = () => {
                    sessionManager.inXRFrameLoop = true;
                    try {
                        sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);
                    } finally {
                        sessionManager.inXRFrameLoop = false;
                    }
                };

                // Frame 1: near misses, far dispatches move with pick.hit === false, routed move hovers utility consumer naturally
                runFrame();
                expect((utilityLayer as any)._lastPointerEvents[farId]).toBe(true);
                expect(hoveredByUtilityConsumer.get(farId)).toBe(utilMesh);
                expect(utilOuts).toEqual([]);

                // Frame 2: near takes over handoff-0 -> utility consumer receives pointer-out even though far pick missed,
                // and detaching near from pointer-out re-enables far selection for handoff-0 while keeping unrelated disabled
                nearHits = true;
                detachNearOnOut = true;
                runFrame();

                expect(utilOuts).toEqual([farId]);
                expect((utilityLayer as any)._lastPointerEvents[farId]).toBeUndefined();
                expect(hoveredByUtilityConsumer.has(farId)).toBe(false);
                expect(near.attached).toBe(false);
                expect((feature as any)._controllers["handoff-0"].disabledByNearInteraction).toBe(false);
                expect((feature as any)._controllers["handoff-1"].disabledByNearInteraction).toBe(true);

                // Frame 3: far selection moves and selects again on handoff-0
                mainPick = hitPick;
                const farEvents: number[] = [];
                scene.onPointerObservable.add((pi) => {
                    if ((pi.event as IPointerEvent).pointerId === farId) {
                        farEvents.push(pi.type);
                    }
                });
                runFrame();
                sessionManager.inXRFrameLoop = true;
                try {
                    triggerComponent.changes = { pressed: { current: true, previous: false } };
                    triggerComponent.onButtonStateChangedObservable.notifyObservers(triggerComponent);
                    triggerComponent.changes = { pressed: { current: false, previous: true } };
                    triggerComponent.onButtonStateChangedObservable.notifyObservers(triggerComponent);
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
                expect(farEvents).toContain(PointerEventTypes.POINTERMOVE);
                expect(farEvents).toContain(PointerEventTypes.POINTERDOWN);
                expect(farEvents).toContain(PointerEventTypes.POINTERUP);

                utilityLayer.dispose();
                near.dispose();
                feature.dispose();
            });

            it("select events: after a reported selectend completed the press on a switch away and back, the next press of the same trigger is an ordinary one", async () => {
                const { hit, setup } = await holdGamepadWithSecondPad("select events");
                setup.select("selectend");
                expect(setup.feature.setAttachedController("pad")).toBe(true);
                expect(setup.feature.setAttachedController("input-0")).toBe(true);
                setup.frame();
                setup.frame();

                setup.press();
                setup.release();

                expect(setup.count(PointerEventTypes.POINTERDOWN)).toBe(2);
                expect(setup.count(PointerEventTypes.POINTERUP)).toBe(2);
                expect(hit.onPick).toHaveBeenCalledTimes(2);
                expect(setup.delivered.filter((event) => event.nested)).toEqual([]);
            });

            it("gamepad button: the press that switches selection to a controller delivers no pointer down, and its release a pointer up, as before", async () => {
                const hit = setUpHitTarget();
                const setup = await setUpInput("gamepad button", undefined, { aim: aimThroughOrigin });
                const pad = createInputSource("pad", "left");
                pad.getWorldPointerRayToRef = aimThroughOrigin;
                const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                pad.motionController = { getComponent: () => null, getMainComponent: () => component };
                const xrInput = (setup.feature as any)._options.xrInput;
                xrInput.controllers.push(pad);
                xrInput.onControllerAddedObservable.notifyObservers(pad);
                setup.frame();
                const padPointerId: number = (setup.feature as any)._controllers["pad"].id;
                const pressPad = (pressed: boolean) => {
                    sessionManager.inXRFrameLoop = true;
                    try {
                        component.changes = { pressed: { current: pressed, previous: !pressed } };
                        component.onButtonStateChangedObservable.notifyObservers(component);
                    } finally {
                        sessionManager.inXRFrameLoop = false;
                    }
                };

                pressPad(true);
                expect(setup.feature.attachedControllerId).toBe("pad");
                setup.frame();
                pressPad(false);

                expect(setup.countFor(padPointerId, PointerEventTypes.POINTERDOWN)).toBe(0);
                expect(setup.countFor(padPointerId, PointerEventTypes.POINTERUP)).toBe(1);
                expect(hit.onPick).toHaveBeenCalledTimes(1);
            });

            /** Releases the input made before a teardown that comes ahead of the next frame: each completes its press. */
            const releasedThenTornDown: Array<[string, AnyPath, (setup: Setup) => Promise<void>]> = [
                [
                    "a selectend waits for a frame and the feature is detached",
                    "select events",
                    async (setup) => {
                        setup.select("selectend");
                        setup.feature.detach();
                    },
                ],
                [
                    "a selectend waits for a frame and the input source is disposed without a removal notification",
                    "select events",
                    async (setup) => {
                        setup.select("selectend");
                        setup.disposeInputs();
                    },
                ],
                [
                    "the touch ends and the feature is detached",
                    "screen touch",
                    async (setup) => {
                        setup.removeInput();
                        setup.feature.detach();
                    },
                ],
                [
                    "the gaze's input source is removed and the feature is detached",
                    "gaze dwell",
                    async (setup) => {
                        setup.removeInput();
                        setup.feature.detach();
                    },
                ],
            ];

            it.each(releasedThenTornDown)("when %s before the next frame (%s), the press completes once", async (_, path, end) => {
                const { hit, setup } = await holdOnHit(path);

                await end(setup);
                setup.frame();

                expectEndedOnce(hit, setup, "completed");
            });

            describe("a camera gaze", () => {
                /**
                 * A camera gaze in a running session, aimed at a target with an OnPick action. The scene is kept throughout.
                 * Every frame the gaze holds still counts as a full dwell.
                 */
                async function setUpCameraGaze() {
                    const hit = setUpHitTarget();
                    const { fireEnd } = await startSession();
                    vi.spyOn(engine, "getDeltaTime").mockReturnValue(1000000);
                    const aim = { x: 0, onTarget: true };
                    const gazeCamera = new TransformNode("gazeCamera", scene) as any;
                    gazeCamera.getForwardRayToRef = (ray: Ray) => {
                        ray.origin.set(aim.x, 0, -5);
                        ray.direction.set(0, aim.onTarget ? 0 : 1, aim.onTarget ? 1 : 0);
                    };
                    // There is no controller for the gaze to be the attached one of: select on every pointer.
                    const { feature } = createAttachedFeature({ gazeCamera, timeToSelect: 100, enablePointerSelectionOnAllControllers: true });
                    const frame = () => {
                        sessionManager.inXRFrameLoop = true;
                        try {
                            sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);
                        } finally {
                            sessionManager.inXRFrameLoop = false;
                        }
                    };
                    const events: Array<{ type: number; pointerId: number }> = [];
                    scene.onPointerObservable.add((pointerInfo) => {
                        if (pointerInfo.type === PointerEventTypes.POINTERDOWN || pointerInfo.type === PointerEventTypes.POINTERUP) {
                            events.push({ type: pointerInfo.type, pointerId: (pointerInfo.event as IPointerEvent).pointerId });
                        }
                    });
                    const count = (type: number, pointerId: number) => events.filter((event) => event.type === type && event.pointerId === pointerId).length;
                    return {
                        hit,
                        feature,
                        fireEnd,
                        frame,
                        aim,
                        count,
                        pointerId: () => (feature as any)._controllers["camera"].id as number,
                        /** The gaze holds still on the target: one frame starts the dwell, the next one presses. */
                        dwell: () => {
                            frame();
                            frame();
                        },
                    };
                }
                type CameraGaze = Awaited<ReturnType<typeof setUpCameraGaze>>;

                const retirements: Array<[string, (gaze: CameraGaze) => void]> = [
                    [
                        "the feature is detached and attached again",
                        (gaze) => {
                            gaze.feature.detach();
                            gaze.feature.attach();
                        },
                    ],
                    [
                        // As before, a gaze that leaves every mesh sends no pointer up: the press is still held when it retires.
                        "the gaze leaves every mesh, then the feature is detached and attached again",
                        (gaze) => {
                            gaze.aim.onTarget = false;
                            gaze.frame();
                            gaze.aim.onTarget = true;
                            gaze.feature.detach();
                            gaze.feature.attach();
                        },
                    ],
                ];

                it.each(retirements)("when %s after each delivered down, each retired pointer's press is canceled once and the scene holds none of them", async (_, retire) => {
                    const gaze = await setUpCameraGaze();
                    const retired: number[] = [];
                    for (let cycle = 0; cycle < 3; cycle++) {
                        const pointerId = gaze.pointerId();
                        gaze.dwell();
                        expect(gaze.count(PointerEventTypes.POINTERDOWN, pointerId)).toBe(1);

                        retire(gaze);
                        retired.push(pointerId);

                        expect(gaze.pointerId()).not.toBe(pointerId);
                        for (const retiredId of retired) {
                            expect(gaze.count(PointerEventTypes.POINTERDOWN, retiredId)).toBe(1);
                            expect(gaze.count(PointerEventTypes.POINTERUP, retiredId)).toBe(1);
                        }
                        expect((scene._inputManager as any)._simulatedPressedMeshes.size).toBe(0);
                    }
                    expect(gaze.hit.onPick).not.toHaveBeenCalled();
                    expect(gaze.hit.picks).not.toHaveBeenCalled();
                    expect(gaze.hit.taps).not.toHaveBeenCalled();
                });

                it("when the session ends with the feature attached, a held dwell is canceled once, and the gaze moving on releases nothing again", async () => {
                    const gaze = await setUpCameraGaze();
                    const pointerId = gaze.pointerId();
                    gaze.dwell();

                    gaze.fireEnd();

                    expect(gaze.count(PointerEventTypes.POINTERUP, pointerId)).toBe(1);
                    expect((scene._inputManager as any)._simulatedPressedMeshes.size).toBe(0);
                    // The feature keeps its gaze pair. Moving to another point of the target no longer owes a pointer up.
                    expect(gaze.pointerId()).toBe(pointerId);
                    gaze.aim.x = 0.3;
                    gaze.frame();
                    gaze.frame();
                    expect(gaze.count(PointerEventTypes.POINTERUP, pointerId)).toBe(1);
                    expect(gaze.hit.onPick).not.toHaveBeenCalled();
                    expect(gaze.hit.taps).not.toHaveBeenCalled();
                });
            });
        });

        it.each([
            ["an end observer throws", true, false],
            ["a cleanup observer throws", false, true],
            ["an end observer and a cleanup observer throw", true, true],
        ])("runs every session cleanup observer when %s, and surfaces the first error", async (_, endThrows, cleanupThrows) => {
            const { fireEnd } = await startSession();
            const endError = new Error("end observer failed");
            const cleanupError = new Error("cleanup observer failed");
            if (endThrows) {
                sessionManager.onXRSessionEnded.add(() => {
                    throw endError;
                });
            }
            if (cleanupThrows) {
                sessionManager._onSessionCleanupObservable.add(() => {
                    throw cleanupError;
                });
            }
            const laterCleanup = vi.fn();
            sessionManager._onSessionCleanupObservable.add(laterCleanup);

            let surfaced: unknown;
            try {
                fireEnd();
            } catch (error) {
                surfaced = error;
            }

            expect(surfaced).toBe(endThrows ? endError : cleanupError);
            expect(laterCleanup).toHaveBeenCalledTimes(1);
            expect(sessionManager.inXRSession).toBe(false);
            // Once only: the observers registered with addOnce are gone.
            fireEnd();
            expect(laterCleanup).toHaveBeenCalledTimes(1);
        });
    });

    describe("a canceled press", () => {
        it.each([
            ["a pointer up completes it", false, { onPickUp: 1, onPick: 1, onPickOut: 0, picks: 1, taps: 1 }],
            ["a cancel ends it", true, { onPickUp: 0, onPick: 0, onPickOut: 1, picks: 0, taps: 0 }],
        ])("on a hit: %s", (_, canceled, expected) => {
            const target = MeshBuilder.CreateBox("target", { size: 1 }, scene);
            target.computeWorldMatrix(true);
            const triggers = { onPickUp: vi.fn(), onPick: vi.fn(), onPickOut: vi.fn() };
            target.actionManager = new ActionManager(scene);
            target.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickUpTrigger, triggers.onPickUp));
            target.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickTrigger, triggers.onPick));
            target.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickOutTrigger, triggers.onPickOut));
            const ups = vi.fn();
            const picks = vi.fn();
            const taps = vi.fn();
            scene.onPointerObservable.add(ups, PointerEventTypes.POINTERUP);
            scene.onPointerObservable.add(picks, PointerEventTypes.POINTERPICK);
            scene.onPointerObservable.add(taps, PointerEventTypes.POINTERTAP);
            const hit = scene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1)))!;
            expect(hit.pickedMesh).toBe(target);
            const pointerEventInit = { pointerId: 7, pointerType: "xr" };

            scene.simulatePointerDown(hit, pointerEventInit);
            if (canceled) {
                scene._inputManager._simulatePointerCancel(hit, pointerEventInit);
            } else {
                scene.simulatePointerUp(hit, pointerEventInit);
            }

            // Observers always hear that the pointer is up, with the pick.
            expect(ups).toHaveBeenCalledTimes(1);
            expect(ups.mock.calls[0][0].pickInfo).toBe(hit);
            expect(triggers.onPickUp).toHaveBeenCalledTimes(expected.onPickUp);
            expect(triggers.onPick).toHaveBeenCalledTimes(expected.onPick);
            expect(triggers.onPickOut).toHaveBeenCalledTimes(expected.onPickOut);
            expect(picks).toHaveBeenCalledTimes(expected.picks);
            expect(taps).toHaveBeenCalledTimes(expected.taps);
        });
    });

    describe("utility scene picking", () => {
        function createPick(distance: number) {
            const pick = new RayPick();
            pick.hit = true;
            pick.distance = distance;
            return pick;
        }

        function prepareFrame(customUtilityLayerScene?: Scene) {
            const feature = createFeature({ customUtilityLayerScene });
            injectControllers(feature, [{ uniqueId: "right", handedness: "right" }], "right");
            const data = (feature as any)._controllers.right;
            data.xrController.getWorldPointerRayToRef = vi.fn();
            data.laserPointer.scaling = {};
            data.laserPointer.position = {};
            return () => {
                (feature as any)._onXRFrame({});
                return data.pick;
            };
        }

        it("picks the scene without creating a utility layer, and includes one created between frames", () => {
            const frame = prepareFrame();
            const main = createPick(2);
            vi.spyOn(scene, "pickWithRay").mockReturnValue(main);
            expect(frame()).toBe(main);
            expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();

            const utility = createPick(1);
            vi.spyOn(UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene, "pickWithRay").mockReturnValue(utility);
            expect(frame()).toBe(utility);
            utility.distance = 3;
            expect(frame()).toBe(main);
        });

        // What GUI3DManager.dispose() does on a live XR scene: the next frames must not bring an empty overlay back.
        it("does not create a replacement utility layer once the default one is disposed", () => {
            const frame = prepareFrame();
            const main = createPick(2);
            vi.spyOn(scene, "pickWithRay").mockReturnValue(main);
            const layer = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene);
            const utility = createPick(1);
            const utilityPick = vi.spyOn(layer.utilityLayerScene, "pickWithRay").mockReturnValue(utility);
            expect(frame()).toBe(utility);
            const afterCameraRenderObservers = scene.onAfterRenderCameraObservable.observers.length;
            const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");

            layer.dispose();
            utilityPick.mockClear();
            for (let i = 0; i < 3; i++) {
                expect(frame()).toBe(main);
            }

            expect(created).not.toHaveBeenCalled();
            expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
            expect(utilityPick).not.toHaveBeenCalled();
            expect(scene.onAfterRenderCameraObservable.observers.filter((observer) => !observer._willBeUnregistered).length).toBe(afterCameraRenderObservers - 1);
        });

        it("picks the custom utility scene instead of the default", () => {
            const defaultPick = vi.spyOn(UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene, "pickWithRay");
            const customScene = new Scene(engine);
            try {
                const custom = createPick(1);
                vi.spyOn(customScene, "pickWithRay").mockReturnValue(custom);
                vi.spyOn(scene, "pickWithRay").mockReturnValue(null);
                expect(prepareFrame(customScene)()).toBe(custom);
                expect(defaultPick).not.toHaveBeenCalled();
            } finally {
                customScene.dispose();
            }
        });

        // The default layers are shared by every scene and are drawn over the scene they were created for.
        describe("with a second scene", () => {
            let otherScene: Scene;
            let lateScene: Scene | undefined;

            beforeEach(() => {
                otherScene = new Scene(engine);
                lateScene = undefined;
            });

            afterEach(() => {
                otherScene.dispose();
                lateScene?.dispose();
                UtilityLayerRenderer._DefaultUtilityLayer?.dispose();
                UtilityLayerRenderer._DefaultUtilityLayer = null;
                UtilityLayerRenderer._DefaultKeepDepthUtilityLayer?.dispose();
                UtilityLayerRenderer._DefaultKeepDepthUtilityLayer = null;
            });

            const defaultLayerFor = (owner: Scene) => UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(owner);
            const keepDepthLayerFor = (owner: Scene) => UtilityLayerRenderer._CreateDefaultKeepUtilityLayerFromScene(owner);

            interface IUtilityLayerCase {
                name: string;
                /** Sets up the layers after the XR scene has processed a frame, and returns the utility scene that holds the closer hit. */
                arrange: (xrScene: Scene, other: Scene) => Scene;
                /** A custom utility scene passed to the feature: the hit is placed there instead. */
                custom?: (xrScene: Scene, other: Scene) => Scene;
                picked: "utility scene" | "XR scene";
            }

            const cases: IUtilityLayerCase[] = [
                { name: "the default layer of the XR scene", arrange: (xrScene) => defaultLayerFor(xrScene).utilityLayerScene, picked: "utility scene" },
                {
                    name: "the default layer an app gets from the getter after creating another scene",
                    arrange: () => {
                        // the lazy default layer is created for the last scene created
                        lateScene = new Scene(engine);
                        const layer = UtilityLayerRenderer.DefaultUtilityLayer;
                        expect(layer.originalScene).toBe(lateScene);
                        return layer.utilityLayerScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default keep-depth layer of the XR scene, which pointer selection never picked",
                    arrange: (xrScene) => keepDepthLayerFor(xrScene).utilityLayerScene,
                    picked: "XR scene",
                },
                { name: "the default keep-depth layer of another scene", arrange: (_xrScene, other) => keepDepthLayerFor(other).utilityLayerScene, picked: "XR scene" },
                {
                    name: "both default layers of another scene",
                    arrange: (_xrScene, other) => {
                        vi.spyOn(keepDepthLayerFor(other).utilityLayerScene, "pickWithRay").mockReturnValue(createPick(0.5));
                        return defaultLayerFor(other).utilityLayerScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default layer of the XR scene, disposed and created again for another scene",
                    arrange: (xrScene, other) => {
                        defaultLayerFor(xrScene).dispose();
                        return defaultLayerFor(other).utilityLayerScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default layer of another scene, disposed and created again for the XR scene",
                    arrange: (xrScene, other) => {
                        defaultLayerFor(other).dispose();
                        return defaultLayerFor(xrScene).utilityLayerScene;
                    },
                    picked: "utility scene",
                },
                {
                    name: "the default layer of another scene that is disposed mid-session",
                    arrange: (_xrScene, other) => {
                        const utilityScene = defaultLayerFor(other).utilityLayerScene;
                        other.dispose();
                        return utilityScene;
                    },
                    picked: "XR scene",
                },
                {
                    name: "the default layer of the XR scene after another scene is disposed mid-session",
                    arrange: (xrScene, other) => {
                        const utilityScene = defaultLayerFor(xrScene).utilityLayerScene;
                        other.dispose();
                        return utilityScene;
                    },
                    picked: "utility scene",
                },
                {
                    name: "a custom utility scene, while the default layer belongs to the XR scene",
                    arrange: (xrScene) => defaultLayerFor(xrScene).utilityLayerScene,
                    custom: () => new Scene(engine),
                    picked: "utility scene",
                },
                {
                    name: "a custom utility scene that is another scene's default layer: the explicit option wins",
                    arrange: (_xrScene, other) => defaultLayerFor(other).utilityLayerScene,
                    custom: () => UtilityLayerRenderer._DefaultUtilityLayer!.utilityLayerScene,
                    picked: "utility scene",
                },
            ];

            for (const { name, arrange, custom, picked } of cases) {
                it(`${name}, with the closer hit: picks the ${picked}`, () => {
                    const main = createPick(2);
                    vi.spyOn(scene, "pickWithRay").mockReturnValue(main);

                    // The XR scene has already processed a frame without any utility layer.
                    const firstFrame = prepareFrame();
                    expect(firstFrame()).toBe(main);
                    expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
                    expect(UtilityLayerRenderer._DefaultKeepDepthUtilityLayer).toBeNull();

                    const implicitScene = arrange(scene, otherScene);
                    const implicitPick = vi.spyOn(implicitScene, "pickWithRay").mockReturnValue(createPick(1));
                    const customScene = custom?.(scene, otherScene);
                    const closer = createPick(1);
                    const closerPick = vi.spyOn(customScene ?? implicitScene, "pickWithRay").mockReturnValue(closer);
                    const defaultLayer = UtilityLayerRenderer._DefaultUtilityLayer;
                    const keepDepthLayer = UtilityLayerRenderer._DefaultKeepDepthUtilityLayer;
                    const sceneCount = engine.scenes.length + engine._virtualScenes.length;

                    const frame = customScene ? prepareFrame(customScene) : firstFrame;
                    expect(frame()).toBe(picked === "utility scene" ? closer : main);
                    expect(closerPick).toHaveBeenCalledTimes(picked === "utility scene" ? 1 : 0);
                    // an explicit utility scene replaces the default layer, it does not add to it
                    const picksImplicitScene = picked === "utility scene" && (!customScene || customScene === implicitScene);
                    expect(implicitPick).toHaveBeenCalledTimes(picksImplicitScene ? 1 : 0);

                    // picking neither creates nor replaces a layer
                    expect(UtilityLayerRenderer._DefaultUtilityLayer).toBe(defaultLayer);
                    expect(UtilityLayerRenderer._DefaultKeepDepthUtilityLayer).toBe(keepDepthLayer);
                    expect(engine.scenes.length + engine._virtualScenes.length).toBe(sceneCount);

                    if (customScene && customScene !== implicitScene) {
                        customScene.dispose();
                    }
                });
            }

            it("survives a default layer that was disposed without its scene", () => {
                const main = createPick(2);
                vi.spyOn(scene, "pickWithRay").mockReturnValue(main);
                const frame = prepareFrame();
                defaultLayerFor(scene).dispose();

                // the disposed layer is no longer the default one, and picking does not create another
                expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
                expect(frame()).toBe(main);
                expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
            });
        });
    });

    describe("scene pointer coordinates", () => {
        function prepareFrame() {
            const xrInput = createMockXRInput();
            xrInput.xrCamera = {
                viewport: { toGlobalToRef: vi.fn() },
                rigCameras: [{}],
                getTransformationMatrix: vi.fn(),
            };
            const feature = createFeature({ xrInput, disableScenePointerVectorUpdate: false });
            injectControllers(feature, [{ uniqueId: "right", handedness: "right" }], "right");
            const data = (feature as any)._controllers.right;
            data.xrController.getWorldPointerRayToRef = vi.fn();
            data.laserPointer.scaling = {};
            data.laserPointer.position = {};
            vi.spyOn(scene, "pickWithRay").mockReturnValue(null);
            return { data, frame: () => (feature as any)._onXRFrame({}) };
        }

        function projectTo(x: number, y: number) {
            vi.spyOn(Vector3, "ProjectToRef").mockImplementation((_v, _w, _t, _vp, result) => {
                result.set(x, y, 0);
                return result;
            });
        }

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("stores finite screen coordinates", () => {
            const { data, frame } = prepareFrame();
            projectTo(12, 34);
            frame();
            expect(data.screenCoordinates).toEqual({ x: 12, y: 34 });
            expect(scene.pointerX).toBe(12);
            expect(scene.pointerY).toBe(34);
        });

        it.each([
            [-Infinity, 5],
            [5, -Infinity],
            [Infinity, 5],
            [NaN, 5],
        ])("ignores non-finite screen coordinates (%s, %s) and keeps the last finite ones", (x, y) => {
            const { data, frame } = prepareFrame();
            projectTo(1, 2);
            frame();
            projectTo(x, y);
            frame();
            expect(data.screenCoordinates).toEqual({ x: 1, y: 2 });
            expect(scene.pointerX).toBe(1);
            expect(scene.pointerY).toBe(2);
        });
    });
});
