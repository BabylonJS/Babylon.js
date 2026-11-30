/**
 * @vitest-environment jsdom
 */

import { NullEngine } from "core/Engines";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection, WebXRSessionManager, type IWebXRControllerPointerSelectionOptions } from "core/XR";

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

        /** A feature attached the way the features manager attaches it, with input observables that really notify. */
        function createAttachedFeature(overrides?: Partial<IWebXRControllerPointerSelectionOptions>) {
            const xrInput = {
                controllers: [],
                xrCamera: {},
                onControllerAddedObservable: new Observable<any>(),
                onControllerRemovedObservable: new Observable<any>(),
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
            const sessionListeners = new Map<string, (event: any) => void>();
            const session = {
                addEventListener: (type: string, listener: any) => {
                    if (type === "end") {
                        endListener = listener;
                    } else {
                        sessionListeners.set(type, listener);
                    }
                },
                removeEventListener: (type: string, listener: any) => {
                    if (sessionListeners.get(type) === listener) {
                        sessionListeners.delete(type);
                    }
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
            return { sessionListeners, fireEnd: () => endListener!() };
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
            const pointerDown = vi.spyOn(scene, "simulatePointerDown").mockImplementation(() => scene);
            const pointerUp = vi.spyOn(scene, "simulatePointerUp").mockImplementation(() => scene);
            const frame = () => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);

            // While attached, a select is applied on the next frame.
            sessionListeners.get("selectstart")!({ inputSource: inputSource.inputSource });
            frame();
            expect(pointerDown).toHaveBeenCalledTimes(1);

            // A select queued just before the controller is detached and the session ends...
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
            const pointerDown = vi.spyOn(scene, "simulatePointerDown").mockImplementation(() => scene);
            const pointerUp = vi.spyOn(scene, "simulatePointerUp").mockImplementation(() => scene);
            const frame = () => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);

            // A touch puts the pointer down on the next frame.
            frame();
            expect(pointerDown).toHaveBeenCalledTimes(1);

            // The touch ends: WebXRInput removes the input source and disposes it, and the session ends before another frame.
            xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
            inputSource.onDisposeObservable.notifyObservers(inputSource);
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
    });
});
