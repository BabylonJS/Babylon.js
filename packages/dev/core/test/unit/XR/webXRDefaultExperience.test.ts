// @vitest-environment happy-dom

import { ActionManager } from "core/Actions/actionManager";
import { ExecuteCodeAction } from "core/Actions/directActions";
import { NullEngine } from "core/Engines/nullEngine";
import { PointerEventTypes } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Ray } from "core/Culling/ray.core";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import "core/Helpers/sceneHelpers";
import { WebXRLayers } from "core/XR/features/WebXRLayers";
import { WebXRDefaultExperience } from "core/XR/webXRDefaultExperience";
import { WebGPUXRSessionNotSupportedErrorMessage } from "core/XR/webXRGraphicsBinding";
import { WebXRState } from "core/XR/webXRTypes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// jsdom does not provide PointerEvent; polyfill it for the simulated pointer events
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

describe("WebXRDefaultExperience", () => {
    let engine: NullEngine;
    let scene: Scene;
    let canvas: HTMLCanvasElement;
    const originalXr = (navigator as any).xr;
    const originalGPUBinding = (globalThis as any).XRGPUBinding;
    const originalGPUSubImage = (globalThis as any).XRGPUSubImage;

    beforeEach(() => {
        canvas = document.createElement("canvas");
        document.body.appendChild(canvas);
        engine = new NullEngine();
        vi.spyOn(engine, "getInputElement").mockReturnValue(canvas);
        scene = new Scene(engine);
        (navigator as any).xr = {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            isSessionSupported: vi.fn().mockResolvedValue(true),
        };
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        canvas.remove();
        (navigator as any).xr = originalXr;
        (globalThis as any).XRGPUBinding = originalGPUBinding;
        (globalThis as any).XRGPUSubImage = originalGPUSubImage;
    });

    it("registers its default features and displays the entry UI when imported directly", async () => {
        const teleportationMaterial = new StandardMaterial("teleportationMaterial", scene);
        const experience = await WebXRDefaultExperience.CreateAsync(scene, {
            floorMeshes: [],
            inputOptions: {
                disableOnlineControllerRepository: true,
                doNotLoadControllerMeshes: true,
            },
            teleportationOptions: {
                useUtilityLayer: false,
                defaultTargetMeshOptions: {
                    teleportationCircleMaterial: teleportationMaterial,
                },
            },
        });

        expect(experience.baseExperience).toBeDefined();
        expect(experience.input).toBeDefined();
        expect(experience.pointerSelection).toBeDefined();
        expect(experience.teleportation).toBeDefined();
        expect(experience.nearInteraction).toBeDefined();
        expect(experience.enterExitUI.overlay.querySelector(".babylonVRicon")).not.toBeNull();
        expect(() => scene.pickWithRay(new Ray(Vector3.Zero(), Vector3.Forward()))).not.toThrow();
    });

    it("passes a rejected WebGPU XR session request to the default UI error callback", async () => {
        const onError = vi.fn();
        const experience = await scene.createDefaultXRExperienceAsync({
            disablePointerSelection: true,
            disableNearInteraction: true,
            disableHandTracking: true,
            uiOptions: { onError },
        });
        const button = experience.enterExitUI.overlay.querySelector<HTMLButtonElement>(".babylonVRicon");
        expect(button).not.toBeNull();

        const binding = vi.fn();
        binding.prototype.createProjectionLayer = vi.fn();
        binding.prototype.getViewSubImage = vi.fn();
        binding.prototype.getPreferredColorFormat = vi.fn();
        (globalThis as any).XRGPUBinding = binding;
        const subImage = vi.fn();
        subImage.prototype.getViewDescriptor = vi.fn();
        (globalThis as any).XRGPUSubImage = subImage;
        (engine as any)._isWebGPU = true;
        (engine as any)._options = { xrCompatible: true };
        experience.baseExperience.featuresManager.enableFeature(WebXRLayers.Name);

        const rejection = new DOMException("layers not granted", "NotSupportedError");
        const requestSession = vi.fn().mockRejectedValue(rejection);
        (navigator as any).xr.requestSession = requestSession;

        button!.click();
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());

        const error = onError.mock.calls[0][0];
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ message: WebGPUXRSessionNotSupportedErrorMessage, cause: rejection });
        expect(requestSession).toHaveBeenCalledWith(
            "immersive-vr",
            expect.objectContaining({
                requiredFeatures: expect.arrayContaining(["webgpu"]),
                optionalFeatures: expect.arrayContaining(["layers"]),
            })
        );
        expect(experience.baseExperience.state).toBe(WebXRState.NOT_IN_XR);
        expect(experience.baseExperience.sessionManager.inXRSession).toBe(false);
        expect(button!.classList.contains("xr-error")).toBe(true);
    });

    describe("a screen touch held on a mesh", () => {
        /**
         * The default experience in a running session (real WebXRInput, features manager and pointer selection), with a
         * screen touch held on a mesh that has an OnPick action. The runtime's session is a mock.
         * @param targetRayMode "gaze" holds a gaze still on the mesh instead, which presses it after a dwell
         * @param allControllers every input source selects (enablePointerSelectionOnAllControllers)
         */
        async function holdTouch(targetRayMode: "screen" | "gaze" = "screen", allControllers = false) {
            if (targetRayMode === "gaze") {
                // Every frame the gaze holds still counts as a full dwell.
                vi.spyOn(engine, "getDeltaTime").mockReturnValue(1000000);
            }
            const target = MeshBuilder.CreateBox("target", { size: 1 }, scene);
            // With a material, a pick hits a triangle and has a picked point.
            target.material = new StandardMaterial("targetMaterial", scene);
            target.position.z = 3;
            target.computeWorldMatrix(true);
            const delivered = { ups: 0, onPick: 0, picks: 0, taps: 0 };
            target.actionManager = new ActionManager(scene);
            target.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickTrigger, () => delivered.onPick++));
            scene.onPointerObservable.add(() => delivered.ups++, PointerEventTypes.POINTERUP);
            scene.onPointerObservable.add(() => delivered.picks++, PointerEventTypes.POINTERPICK);
            scene.onPointerObservable.add(() => delivered.taps++, PointerEventTypes.POINTERTAP);

            const experience = await WebXRDefaultExperience.CreateAsync(scene, {
                disableDefaultUI: true,
                disableTeleportation: true,
                disableNearInteraction: true,
                disableHandTracking: true,
                inputOptions: { disableOnlineControllerRepository: true, doNotLoadControllerMeshes: true },
                pointerSelectionOptions: { disableScenePointerVectorUpdate: true, timeToSelect: 100, enablePointerSelectionOnAllControllers: allControllers },
            });
            const sessionManager = experience.baseExperience.sessionManager;

            const listeners = new Map<string, (event?: any) => void>();
            let ending = false;
            const session = {
                addEventListener: (type: string, listener: any) => listeners.set(type, listener),
                removeEventListener: (type: string) => listeners.delete(type),
                // As a runtime does: the end event is delivered later, and a session that is already ending rejects.
                end: vi.fn(async () => {
                    if (ending) {
                        throw new DOMException("The session has already ended.", "InvalidStateError");
                    }
                    ending = true;
                    await new Promise((resolve) => setTimeout(resolve, 0));
                    listeners.get("end")?.();
                }),
            };
            (sessionManager as any)._xrNavigator = { xr: { requestSession: vi.fn().mockResolvedValue(session) } };
            await sessionManager.initializeSessionAsync("immersive-ar", {});
            (experience.baseExperience as any)._setState(WebXRState.IN_XR);

            const frame = () => {
                sessionManager.inXRFrameLoop = true;
                try {
                    sessionManager.onXRFrameObservable.notifyObservers({ getPose: () => null, getViewerPose: () => null } as any);
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
                // The scene renders right after the XR frame's observers.
                scene.onBeforeRenderObservable.notifyObservers(scene);
            };
            // The touch: the runtime adds a screen input source, whose ray (the pointer's, along +z) hits the target.
            const touch = { targetRayMode, handedness: "none", profiles: [] } as any;
            listeners.get("inputsourceschange")!({ added: [touch], removed: [] });
            frame();
            frame();
            expect(experience.pointerSelection.getMeshUnderPointer(experience.input.controllers[0].uniqueId)).toBe(target);

            /** The touch ends: the runtime removes the input source. */
            const endTouch = () => listeners.get("inputsourceschange")!({ added: [], removed: [touch] });
            const disposed = async () => await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
            /** The runtime adds another screen input source. */
            const addTouch = () => listeners.get("inputsourceschange")!({ added: [{ targetRayMode, handedness: "none", profiles: [] }], removed: [] });
            return { experience, delivered, frame, endTouch, addTouch, fireEnd: () => listeners.get("end")!(), disposed };
        }

        type Held = Awaited<ReturnType<typeof holdTouch>>;
        const endings: Array<[string, "completed" | "canceled", (held: Held) => Promise<void>]> = [
            [
                "the touch ends and a frame follows",
                "completed",
                async (held) => {
                    held.endTouch();
                    held.frame();
                },
            ],
            [
                "the touch ends and the default experience is disposed before another frame",
                "completed",
                async (held) => {
                    held.endTouch();
                    held.experience.dispose();
                    await held.disposed();
                },
            ],
            [
                "the default experience is disposed while the touch is held",
                "canceled",
                async (held) => {
                    // dispose() starts the session's shutdown, clears the session manager's observables and then disposes
                    // the input sources, without reporting their removal, before the session has ended.
                    held.experience.dispose();
                    await held.disposed();
                },
            ],
            [
                "the session ends while the touch is held",
                "canceled",
                async (held) => {
                    held.fireEnd();
                },
            ],
        ];

        it.each(endings)("when %s, the press is %s", async (_, kind, end) => {
            const held = await holdTouch();
            expect(held.delivered).toEqual({ ups: 0, onPick: 0, picks: 0, taps: 0 });

            await end(held);

            const clicks = kind === "completed" ? 1 : 0;
            expect(held.delivered).toEqual({ ups: 1, onPick: clicks, picks: clicks, taps: clicks });
            // Whichever way it ended, the touch's controller is gone, and its meshes with it.
            expect(Object.keys((held.experience.pointerSelection as any)._controllers)).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
        });

        // An observer that throws during the session's end interrupts the end observers after it: when the features manager
        // detaches pointer selection, WebXRInput's own end observer comes later. The input sources are removed all the same.
        const throwingObservers: Array<[string, (held: Held, error: Error) => void]> = [
            [
                "an application observer of the canceled pointer up",
                (_, error) =>
                    scene.onPointerObservable.add(() => {
                        throw error;
                    }, PointerEventTypes.POINTERUP),
            ],
            [
                "an application observer of each controller's removal",
                (held, error) =>
                    held.experience.input.onControllerRemovedObservable.add(() => {
                        throw error;
                    }),
            ],
        ];

        it.each(throwingObservers)("when %s throws as the session ends, every input source is still removed and disposed, and the first error surfaces", async (_, arrange) => {
            const held = await holdTouch();
            held.addTouch();
            held.frame();
            const sources = [...held.experience.input.controllers];
            expect(sources.length).toBe(2);
            const removed: unknown[] = [];
            held.experience.input.onControllerRemovedObservable.add((source) => removed.push(source));
            const error = new Error("application observer failed");
            arrange(held, error);

            expect(() => held.fireEnd()).toThrow(error);

            // The touch held on the mesh was canceled, once.
            expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
            // Every input source is reported removed, once, and disposed with its pointer.
            expect(held.experience.input.controllers).toEqual([]);
            expect(removed).toEqual(sources);
            for (const source of sources) {
                expect(source.pointer.isDisposed()).toBe(true);
            }
            expect(Object.keys((held.experience.pointerSelection as any)._controllers)).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
            // The scene is kept, and the session is over.
            expect(scene.isDisposed).toBe(false);
            expect(held.experience.baseExperience.sessionManager.inXRSession).toBe(false);
        });

        it("when a gaze held on the mesh ends during the session and an observer of its pointer up throws, a later subscriber of the removal still hears of it first", async () => {
            const held = await holdTouch("gaze");
            const pointerId = (held.experience.pointerSelection as any)._controllers[held.experience.input.controllers[0].uniqueId].id;
            // The dwell pressed the mesh.
            expect((scene._inputManager as any)._simulatedPressedMeshes.has(pointerId)).toBe(true);
            const source = held.experience.input.controllers[0];
            const order: string[] = [];
            // An application subscriber of the removal, after pointer selection's own (which runs first).
            held.experience.input.onControllerRemovedObservable.add((removed) => order.push(removed === source ? "removed" : "other removed"));
            const error = new Error("pointer-up observer failed");
            scene.onPointerObservable.add(() => {
                order.push("up");
                throw error;
            }, PointerEventTypes.POINTERUP);

            expect(() => held.endTouch()).toThrow(error);

            expect(order).toEqual(["removed", "up"]);
            // The gaze's release is the input's own: it completes the press, once (the throwing observer stops the tap).
            expect(held.delivered).toMatchObject({ ups: 1, onPick: 1, picks: 1 });
            expect(held.experience.input.controllers).toEqual([]);
            expect(source.pointer.isDisposed()).toBe(true);
            held.frame();
            expect(held.delivered.ups).toBe(1);
            expect(Object.keys((held.experience.pointerSelection as any)._controllers)).toEqual([]);
            expect(held.experience.baseExperience.sessionManager.inXRSession).toBe(true);
        });

        it("when the input is disposed inside an XR frame with two touches held and an observer of the first canceled pointer up throws, both sources are disposed and the input unsubscribes, in the live session", async () => {
            const held = await holdTouch("screen", true);
            held.addTouch();
            held.frame();
            const sessionManager = held.experience.baseExperience.sessionManager;
            const pressed = (scene._inputManager as any)._simulatedPressedMeshes as Map<number, unknown>;
            expect(pressed.size).toBe(2);
            const sources = [...held.experience.input.controllers];
            expect(sources.length).toBe(2);
            const removed = vi.fn();
            held.experience.input.onControllerRemovedObservable.add(removed);
            const error = new Error("pointer-up observer failed");
            let ups = 0;
            scene.onPointerObservable.add(() => {
                if (ups++ === 0) {
                    throw error;
                }
            }, PointerEventTypes.POINTERUP);
            // Removed observers leave the list on the next tick; until then they are marked.
            const live = (observable: { observers: Array<{ _willBeUnregistered: boolean }> }) => observable.observers.filter((observer) => !observer._willBeUnregistered).length;
            const frameObservers = live(sessionManager.onXRFrameObservable);
            const endedObservers = live(sessionManager.onXRSessionEnded);

            sessionManager.inXRFrameLoop = true;
            try {
                expect(() => held.experience.input.dispose()).toThrow(error);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }

            // Both touches were canceled (the first touch's up threw), and both sources are disposed; no removal is reported.
            expect(held.delivered).toMatchObject({ onPick: 0, picks: 0, taps: 0 });
            expect(ups).toBe(2);
            expect(pressed.size).toBe(0);
            for (const source of sources) {
                expect(source.pointer.isDisposed()).toBe(true);
            }
            expect(removed).not.toHaveBeenCalled();
            // The input no longer observes the session's frames or end, and the session goes on.
            expect(live(sessionManager.onXRFrameObservable)).toBeLessThan(frameObservers);
            expect(live(sessionManager.onXRSessionEnded)).toBe(endedObservers - 1);
            expect(sessionManager.inXRSession).toBe(true);
            held.frame();
            expect(ups).toBe(2);
        });
    });
});
