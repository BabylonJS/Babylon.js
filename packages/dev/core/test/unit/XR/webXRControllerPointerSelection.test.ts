/**
 * @vitest-environment jsdom
 */

import { NullEngine } from "core/Engines";
import { type Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { PointerEventTypes } from "core/Events/pointerEvents";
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
            const pointerDown = vi.spyOn(scene, "simulatePointerDown").mockImplementation(() => scene);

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

            /**
             * A feature attached in a running session with one input source of the given kind. Input arrives the way the
             * runtime delivers it: frames and button changes inside the XR frame loop, select events and input-source
             * changes between frames. Pointer events go through the real scene to an application pointer observer.
             */
            async function setUpInput(path: InputPath, overrides?: Partial<IWebXRControllerPointerSelectionOptions>) {
                const { sessionListeners, fireEnd } = await startSession();
                const { feature, xrInput } = createAttachedFeature(overrides);
                const inputSource = createInputSource("input-0", "right");
                inputSource.getWorldPointerRayToRef = vi.fn();
                inputSource.onDisposeObservable = new Observable();
                const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                if (path === "gamepad button") {
                    inputSource.motionController = { getComponent: () => null, getMainComponent: () => component };
                } else {
                    inputSource.inputSource.gamepad = undefined;
                    if (path === "screen touch") {
                        inputSource.inputSource.targetRayMode = "screen";
                    }
                }
                xrInput.controllers.push(inputSource);
                xrInput.onControllerAddedObservable.notifyObservers(inputSource);
                const pointerId: number = (feature as any)._controllers["input-0"].id;

                const inFrameLoop = (callback: () => void) => {
                    sessionManager.inXRFrameLoop = true;
                    try {
                        callback();
                    } finally {
                        sessionManager.inXRFrameLoop = false;
                    }
                };
                const frame = () => inFrameLoop(() => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame));
                const button = (pressed: boolean) =>
                    inFrameLoop(() => {
                        component.changes = { pressed: { current: pressed, previous: !pressed } };
                        component.onButtonStateChangedObservable.notifyObservers(component);
                    });
                const select = (type: string) => sessionListeners.get(type)?.({ inputSource: inputSource.inputSource });
                /** Removes the input source the way WebXRInput does: removed notification, then disposal. */
                const removeInput = () => {
                    const index = xrInput.controllers.indexOf(inputSource);
                    if (index === -1) {
                        return;
                    }
                    xrInput.controllers.splice(index, 1);
                    xrInput.onControllerRemovedObservable.notifyObservers(inputSource);
                    inputSource.onDisposeObservable.notifyObservers(inputSource);
                };

                if (path !== "screen touch") {
                    // A first frame computes the pick that a button press or select uses.
                    frame();
                }
                const press = () => {
                    switch (path) {
                        case "gamepad button":
                            return button(true);
                        case "select events":
                            select("selectstart");
                            return frame();
                        case "screen touch":
                            // A touch is down from its first frame.
                            return frame();
                    }
                };
                const release = () => {
                    switch (path) {
                        case "gamepad button":
                            return button(false);
                        case "select events":
                            select("selectend");
                            return frame();
                        case "screen touch":
                            // The touch ends: the input source goes away.
                            removeInput();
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
                    delivered.push({ type, pointerId: (pointerInfo.event as PointerEvent).pointerId, nested: dispatchDepth > 0 });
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
                const count = (type: number) => delivered.filter((event) => event.pointerId === pointerId && event.type === type).length;

                return { feature, fireEnd, frame, select, press, release, removeInput, onNext, count, delivered, inputSource, pointerId };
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

            it("does not send the release to a scene an application's end observer disposed", async () => {
                const setup = await setUpInput("select events");
                setup.press();
                setup.feature.detach();
                const pointerUp = vi.spyOn(scene, "simulatePointerUp");
                sessionManager.onXRSessionEnded.add(() => scene.dispose());
                setup.fireEnd();
                expect(pointerUp).not.toHaveBeenCalled();
            });
        });
    });
});
