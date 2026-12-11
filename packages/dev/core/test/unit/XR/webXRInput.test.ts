/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { WebXRCamera } from "core/XR/webXRCamera";
import { WebXRInput } from "core/XR/webXRInput";
import { ActionManager } from "core/Actions/actionManager";
import { ExecuteCodeAction } from "core/Actions/directActions";
import { PointerEventTypes } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { type WebXRInputSource } from "core/XR/webXRInputSource";
import { WebXRFeatureName, WebXRFeaturesManager } from "core/XR/webXRFeaturesManager";
import { type WebXRControllerPointerSelection } from "core/XR/features/WebXRControllerPointerSelection";
import "core/XR/features/WebXRControllerPointerSelection";
import "core/Culling/ray";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

// happy-dom may not provide PointerEvent; polyfill it for the simulated pointer events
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
 * Creates a minimal mock XRInputSource.
 */
function createMockInputSource(overrides: Partial<XRInputSource> = {}): XRInputSource {
    return {
        handedness: "right",
        targetRayMode: "tracked-pointer",
        targetRaySpace: {} as XRSpace,
        gripSpace: {} as XRSpace,
        profiles: ["generic-trigger"],
        gamepad: null as any,
        ...overrides,
    } as XRInputSource;
}

describe("WebXRInput", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let xrCamera: WebXRCamera;
    let xrInput: WebXRInput;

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
        xrCamera = new WebXRCamera("testXRCamera", scene, sessionManager);
        xrInput = new WebXRInput(sessionManager, xrCamera, {
            doNotLoadControllerMeshes: true,
            disableOnlineControllerRepository: true,
        });
    });

    afterEach(() => {
        xrInput.dispose();
        scene.dispose();
        engine.dispose();
    });

    describe("construction", () => {
        it("starts with empty controllers array", () => {
            expect(xrInput.controllers).toEqual([]);
        });

        it("stores the session manager", () => {
            expect(xrInput.xrSessionManager).toBe(sessionManager);
        });

        it("stores the xr camera", () => {
            expect(xrInput.xrCamera).toBe(xrCamera);
        });

        it("has onControllerAddedObservable", () => {
            expect(xrInput.onControllerAddedObservable).toBeDefined();
        });

        it("has onControllerRemovedObservable", () => {
            expect(xrInput.onControllerRemovedObservable).toBeDefined();
        });
    });

    describe("controller management via session events", () => {
        it("adds a skipRendering controller when inputsourceschange fires with added sources", () => {
            const addedCallback = vi.fn();
            xrInput.onControllerAddedObservable.add(addedCallback);

            const mockInputSource = createMockInputSource({ skipRendering: true });

            // Simulate session init so the event listener is registered
            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;

            sessionManager.onXRSessionInit.notifyObservers(mockSession);

            // Get the inputsourceschange handler
            const addEventListenerCall = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange");
            expect(addEventListenerCall).toBeDefined();
            const handler = addEventListenerCall[1];

            // Simulate adding a controller
            handler({ added: [mockInputSource], removed: [] });

            expect(xrInput.controllers.length).toBe(1);
            expect(xrInput.controllers[0].inputSource).toBe(mockInputSource);
            expect(addedCallback).toHaveBeenCalledTimes(1);
        });

        it("removes a skipRendering controller when inputsourceschange fires with removed sources", () => {
            const removedCallback = vi.fn();
            xrInput.onControllerRemovedObservable.add(removedCallback);

            const mockInputSource = createMockInputSource({ skipRendering: true });

            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;

            sessionManager.onXRSessionInit.notifyObservers(mockSession);

            const addEventListenerCall = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange");
            const handler = addEventListenerCall[1];

            // Add then remove
            handler({ added: [mockInputSource], removed: [] });
            expect(xrInput.controllers.length).toBe(1);

            handler({ added: [], removed: [mockInputSource] });
            expect(xrInput.controllers.length).toBe(0);
            expect(removedCallback).toHaveBeenCalledTimes(1);
        });

        it("does not add duplicate input sources", () => {
            const mockInputSource = createMockInputSource();

            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;

            sessionManager.onXRSessionInit.notifyObservers(mockSession);
            const handler = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange")[1];

            // Add same source twice
            handler({ added: [mockInputSource], removed: [] });
            handler({ added: [mockInputSource], removed: [] });

            expect(xrInput.controllers.length).toBe(1);
        });

        it("can handle multiple controllers simultaneously", () => {
            const leftSource = createMockInputSource({ handedness: "left" });
            const rightSource = createMockInputSource({ handedness: "right" });

            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;

            sessionManager.onXRSessionInit.notifyObservers(mockSession);
            const handler = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange")[1];

            handler({ added: [leftSource, rightSource], removed: [] });

            expect(xrInput.controllers.length).toBe(2);
        });
    });

    describe("session lifecycle", () => {
        it("clears controllers when session ends", () => {
            const mockInputSource = createMockInputSource();
            const removedCallback = vi.fn();
            xrInput.onControllerRemovedObservable.add(removedCallback);

            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;

            sessionManager.onXRSessionInit.notifyObservers(mockSession);
            const handler = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange")[1];

            handler({ added: [mockInputSource], removed: [] });
            expect(xrInput.controllers.length).toBe(1);

            // Simulate session end
            sessionManager.onXRSessionEnded.notifyObservers(null);

            expect(xrInput.controllers.length).toBe(0);
            expect(removedCallback).toHaveBeenCalledTimes(1);
        });
    });

    describe("dispose", () => {
        it("clears all controllers", () => {
            const mockInputSource = createMockInputSource();

            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;

            sessionManager.onXRSessionInit.notifyObservers(mockSession);
            const handler = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange")[1];

            handler({ added: [mockInputSource], removed: [] });

            xrInput.dispose();

            expect(xrInput.onControllerAddedObservable.hasObservers()).toBe(false);
            expect(xrInput.onControllerRemovedObservable.hasObservers()).toBe(false);
        });

        // A source's disposal can deliver a pointer up synchronously (pointer selection cancels a held press inside an XR
        // frame), and an application observer of that up can throw.
        it.each([
            ["the first source's disposal observer throws", [true, false]],
            ["the second source's disposal observer throws", [false, true]],
            ["both sources' disposal observers throw", [true, true]],
        ])("when %s during an explicit dispose in a live session, every source is disposed and every subscription removed, then the first error surfaces", (_, throws) => {
            const mockSession = {
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            } as any;
            sessionManager.onXRSessionInit.notifyObservers(mockSession);
            const handler = mockSession.addEventListener.mock.calls.find((call: any[]) => call[0] === "inputsourceschange")[1];
            handler({ added: [createMockInputSource({ skipRendering: true, handedness: "left" }), createMockInputSource({ skipRendering: true })], removed: [] });
            const sources = [...xrInput.controllers];
            expect(sources.length).toBe(2);
            const removed = vi.fn();
            xrInput.onControllerRemovedObservable.add(removed);
            const errors = throws.map((_, index) => new Error(`observer of source ${index} failed`));
            const disposed: number[] = [];
            sources.forEach((source, index) =>
                source.onDisposeObservable.addOnce(() => {
                    disposed.push(index);
                    if (throws[index]) {
                        throw errors[index];
                    }
                })
            );
            // Removed observers leave the list on the next tick; until then they are marked.
            const live = (observable: { observers: Array<{ _willBeUnregistered: boolean }> }) => observable.observers.filter((observer) => !observer._willBeUnregistered).length;
            const observerCounts = () => ({
                frame: live(sessionManager.onXRFrameObservable),
                init: live(sessionManager.onXRSessionInit),
                ended: live(sessionManager.onXRSessionEnded),
                cleanup: live(sessionManager._onSessionCleanupObservable),
            });
            const before = observerCounts();

            let surfaced: unknown;
            sessionManager.inXRFrameLoop = true;
            try {
                xrInput.dispose();
            } catch (error) {
                surfaced = error;
            } finally {
                sessionManager.inXRFrameLoop = false;
            }

            expect(surfaced).toBe(errors[throws.indexOf(true)]);
            expect(disposed).toEqual([0, 1]);
            // The input owner's frame and session subscriptions are gone, and so is its listener on the live session.
            expect(observerCounts()).toEqual({ frame: before.frame - 1, init: before.init - 1, ended: before.ended - 1, cleanup: before.cleanup - 1 });
            expect(mockSession.removeEventListener).toHaveBeenCalledWith("inputsourceschange", handler);
            expect(xrInput.onControllerAddedObservable.hasObservers()).toBe(false);
            expect(xrInput.onControllerRemovedObservable.hasObservers()).toBe(false);
            // An explicit disposal reports no removal.
            expect(removed).not.toHaveBeenCalled();
        });

        /**
         * Pointer selection on this input, in a running session, with a screen touch held on a mesh that has an OnPick
         * action. The input was created before the features manager, so at the session's end it removes its controllers
         * before the feature is detached: the feature hears of the removal first, and waits for the input to finish the
         * removal before it releases the touch.
         * @param touches the number of touches held (each its own input source and pointer)
         */
        async function holdTouchWithPointerSelection(touches = 1) {
            const target = MeshBuilder.CreateBox("target", { size: 1 }, scene);
            target.material = new StandardMaterial("targetMaterial", scene);
            target.position.z = 3;
            target.computeWorldMatrix(true);
            const delivered = { ups: 0, onPick: 0, picks: 0, taps: 0 };
            target.actionManager = new ActionManager(scene);
            target.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPickTrigger, () => delivered.onPick++));
            scene.onPointerObservable.add(() => delivered.ups++, PointerEventTypes.POINTERUP);
            scene.onPointerObservable.add(() => delivered.picks++, PointerEventTypes.POINTERPICK);
            scene.onPointerObservable.add(() => delivered.taps++, PointerEventTypes.POINTERTAP);

            const featuresManager = new WebXRFeaturesManager(sessionManager);
            const pointerSelection = featuresManager.enableFeature(WebXRFeatureName.POINTER_SELECTION, "latest", {
                xrInput,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
                enablePointerSelectionOnAllControllers: true,
            }) as WebXRControllerPointerSelection;

            const listeners = new Map<string, (event?: any) => void>();
            const session = {
                addEventListener: (type: string, listener: any) => listeners.set(type, listener),
                removeEventListener: (type: string) => listeners.delete(type),
                end: vi.fn(async () => {}),
            };
            (sessionManager as any)._xrNavigator = { xr: { requestSession: vi.fn().mockResolvedValue(session) } };
            await sessionManager.initializeSessionAsync("immersive-ar", {});
            expect(pointerSelection.attached).toBe(true);

            const frames = { count: 0 };
            const frame = () => {
                frames.count++;
                sessionManager.inXRFrameLoop = true;
                try {
                    sessionManager.onXRFrameObservable.notifyObservers({ getPose: () => null, getViewerPose: () => null } as any);
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }
                scene.onBeforeRenderObservable.notifyObservers(scene);
            };
            // The touch: a screen input source, whose ray (the pointer's, along +z) hits the target.
            listeners.get("inputsourceschange")!({ added: Array.from({ length: touches }, () => ({ targetRayMode: "screen", handedness: "none", profiles: [] })), removed: [] });
            frame();
            frame();
            const sources = [...xrInput.controllers];
            expect(sources.length).toBe(touches);
            const pointerIds: number[] = sources.map((touch) => (pointerSelection as any)._controllers[touch.uniqueId].id);
            const pressed = (scene._inputManager as any)._simulatedPressedMeshes as Map<number, unknown>;
            for (const id of pointerIds) {
                expect(pressed.get(id)).toBe(target);
            }
            expect(delivered.ups).toBe(0);
            const [source] = sources;
            const [pointerId] = pointerIds;
            return { featuresManager, pointerSelection, source, pointerId, sources, pointerIds, pressed, delivered, frames, frame, fireEnd: () => listeners.get("end")!() };
        }

        type HeldTouch = Awaited<ReturnType<typeof holdTouchWithPointerSelection>>;
        // What can go wrong between the removal notification and the end of the removal, where the touch is released.
        const abortedDisposals: Array<[string, (held: HeldTouch, error: Error) => void]> = [
            [
                "an earlier observer of the source's disposal throws",
                (held, error) =>
                    held.source.onDisposeObservable.add(() => {
                        throw error;
                    }),
            ],
            [
                "an observer of the disposal of the source's pointer mesh throws",
                (held, error) =>
                    held.source.pointer.onDisposeObservable.add(() => {
                        throw error;
                    }),
            ],
            [
                "a later subscriber of the removal detaches the feature and an earlier observer of the source's disposal throws",
                (held, error) => {
                    xrInput.onControllerRemovedObservable.add(() => held.pointerSelection.detach());
                    held.source.onDisposeObservable.add(() => {
                        throw error;
                    });
                },
            ],
            [
                "a subscriber of the removal in WebXRInput.onControllerRemovedObservable throws",
                (_, error) =>
                    xrInput.onControllerRemovedObservable.add(() => {
                        throw error;
                    }),
            ],
        ];

        it.each(abortedDisposals)(
            "when the session ends with a touch held, the input removes its controllers first and %s, the touch is canceled once and its meshes are released, with no further frame",
            async (_, arrange) => {
                const held = await holdTouchWithPointerSelection();
                const error = new Error("disposal observer failed");
                const removed: WebXRInputSource[] = [];
                xrInput.onControllerRemovedObservable.add((source) => removed.push(source));
                arrange(held, error);
                const framesBefore = held.frames.count;

                expect(() => held.fireEnd()).toThrow(error);

                // The held touch was canceled, once: nothing was picked or tapped, and the scene holds no press for it.
                expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
                expect(held.pressed.has(held.pointerId)).toBe(false);
                // The controller's record and its meshes (with their materials) are gone, although the scene is kept and
                // renders no further frame.
                expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
                expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
                expect(scene.materials.filter((material) => material.name === "laserPointerMat" || material.name === "targetMat")).toEqual([]);
                expect(removed).toEqual([held.source]);
                expect(xrInput.controllers).toEqual([]);
                expect(held.source.pointer.isDisposed()).toBe(true);
                expect(scene.isDisposed).toBe(false);
                expect(sessionManager.inXRSession).toBe(false);
                expect(held.frames.count).toBe(framesBefore);

                held.featuresManager.dispose();
                expect(held.delivered.ups).toBe(1);
            }
        );

        it("when the input is disposed in a live session with a touch held and an earlier observer of the source's disposal throws, pointer selection still lets go of the source and cancels the touch once", async () => {
            const held = await holdTouchWithPointerSelection();
            const error = new Error("disposal observer failed");
            held.source.onDisposeObservable.add(() => {
                throw error;
            });

            sessionManager.inXRFrameLoop = true;
            try {
                expect(() => xrInput.dispose()).toThrow(error);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }

            expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
            expect(held.pressed.has(held.pointerId)).toBe(false);
            expect(sessionManager.inXRSession).toBe(true);
            // The feature no longer selects with the disposed source; its meshes go on the next frame, as for any detach.
            expect((held.pointerSelection as any)._controllers[held.source.uniqueId].detached).toBe(true);
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
            held.fireEnd();
            expect(held.delivered.ups).toBe(1);
            held.featuresManager.dispose();
        });

        it("when a subscriber of the removal detaches pointer selection as the session ends with a touch held, the subscribers after it hear of the removal before the touch's pointer up, whose observer throws", async () => {
            const held = await holdTouchWithPointerSelection();
            const error = new Error("pointer up observer failed");
            const order: string[] = [];
            xrInput.onControllerRemovedObservable.add(() => {
                order.push("removal subscriber detaches the feature");
                held.pointerSelection.detach();
            });
            xrInput.onControllerRemovedObservable.add(() => order.push("later removal subscriber"));
            held.source.onDisposeObservable.add(() => order.push("source disposed"));
            scene.onPointerObservable.add(() => {
                order.push("pointer up");
                throw error;
            }, PointerEventTypes.POINTERUP);
            const framesBefore = held.frames.count;

            expect(() => held.fireEnd()).toThrow(error);

            expect(order).toEqual(["removal subscriber detaches the feature", "later removal subscriber", "source disposed", "pointer up"]);
            // Canceled once; the record and its meshes are gone with no further frame.
            expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
            expect(held.pressed.has(held.pointerId)).toBe(false);
            expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
            expect(scene.materials.filter((material) => material.name === "laserPointerMat" || material.name === "targetMat")).toEqual([]);
            expect(xrInput.controllers).toEqual([]);
            expect(held.frames.count).toBe(framesBefore);
            held.featuresManager.dispose();
            expect(held.delivered.ups).toBe(1);
        });

        /**
         * Two releases are waiting when a subscriber of the first removal tears more down: the removed source's, and one
         * the subscriber caused. Neither may be delivered inside the removal notification: an observer of the pointer up
         * that throws would keep the subscribers after that one from hearing of the removal. The input tells when it has
         * finished the removal (the notification and the disposal attempt), and both are delivered then.
         */
        const teardownsInsideARemoval: Array<[string, number, (held: HeldTouch) => void, (held: HeldTouch, removed: WebXRInputSource) => void]> = [
            ["with two touches held, detaches pointer selection", 2, () => {}, (held) => held.pointerSelection.detach()],
            [
                "with two touches held, detaches pointer selection, and the application had disposed the first source before",
                2,
                (held) => {
                    // The first touch is canceled on the next frame; the input still lists its source and removes it at the end.
                    held.sources[0].dispose();
                    held.frame();
                    expect(held.delivered.ups).toBe(1);
                },
                (held) => held.pointerSelection.detach(),
            ],
            ["with two touches held, disposes the other touch's source", 2, () => {}, (held) => held.sources[1].dispose()],
            ["with one touch held, disposes the removed source itself", 1, () => {}, (_, removed) => removed.dispose()],
        ];

        it.each(teardownsInsideARemoval)(
            "when a subscriber of the first removal, as the session ends %s, the subscribers after it hear of the removal before any pointer up, and the last touch's pointer up observer throws",
            async (_, touches, arrange, tearDown) => {
                const held = await holdTouchWithPointerSelection(touches);
                arrange(held);
                const upsBefore = held.delivered.ups;
                const error = new Error("pointer up observer failed");
                const order: string[] = [];
                const index = (source: WebXRInputSource) => held.sources.indexOf(source);
                xrInput.onControllerRemovedObservable.add((source) => {
                    if (index(source) === 0) {
                        order.push("removal 0: subscriber tears down");
                        tearDown(held, source);
                    }
                });
                xrInput.onControllerRemovedObservable.add((source) => order.push(`removal ${index(source)}: later subscriber`));
                const lastPointerId = held.pointerIds[touches - 1];
                scene.onPointerObservable.add((pointerInfo) => {
                    const id = (pointerInfo.event as PointerEvent).pointerId;
                    order.push(`pointer up ${held.pointerIds.indexOf(id)}`);
                    if (id === lastPointerId) {
                        throw error;
                    }
                }, PointerEventTypes.POINTERUP);
                const framesBefore = held.frames.count;

                expect(() => held.fireEnd()).toThrow(error);

                // Every touch still held gets its one pointer up, after the first removal's subscribers have all run.
                const stillHeld = held.pointerIds.map((_, touch) => `pointer up ${touch}`).slice(touches - (held.delivered.ups - upsBefore));
                expect(order.slice(0, 2 + stillHeld.length)).toEqual(["removal 0: subscriber tears down", "removal 0: later subscriber", ...stillHeld]);
                expect(order.filter((entry) => entry.startsWith("pointer up")).length).toBe(stillHeld.length);
                expect(order.filter((entry) => entry.endsWith("later subscriber")).length).toBe(touches);
                // Each canceled once; no record, mesh or material is left, with no further frame.
                expect(held.delivered).toEqual({ ups: touches, onPick: 0, picks: 0, taps: 0 });
                for (const id of held.pointerIds) {
                    expect(held.pressed.has(id)).toBe(false);
                }
                expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
                expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
                expect(scene.materials.filter((material) => material.name === "laserPointerMat" || material.name === "targetMat")).toEqual([]);
                expect(xrInput.controllers).toEqual([]);
                expect(xrInput._controllerBeingRemoved).toBeNull();
                expect(xrInput._onControllerDisposedObservable.observers.filter((observer) => !observer._willBeUnregistered)).toEqual([]);
                expect(held.frames.count).toBe(framesBefore);
                held.featuresManager.dispose();
                expect(held.delivered.ups).toBe(touches);
            }
        );

        it("when the application reports a removal on WebXRInput.onControllerRemovedObservable itself as the session ends, without disposing the source, the held touch is canceled once: with that report, since nothing is certain to follow it", async () => {
            const held = await holdTouchWithPointerSelection();
            let upsAfterReport = -1;
            // The first end observer, ahead of the input's own removal of its controllers.
            sessionManager.onXRSessionEnded.add(
                () => {
                    xrInput.onControllerRemovedObservable.notifyObservers(held.source);
                    upsAfterReport = held.delivered.ups;
                    // The source was not disposed, and the input has not removed it.
                    expect(held.source.pointer.isDisposed()).toBe(false);
                    expect(xrInput.controllers).toEqual([held.source]);
                },
                undefined,
                true
            );
            const framesBefore = held.frames.count;

            held.fireEnd();

            expect(upsAfterReport).toBe(1);
            expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
            expect(held.pressed.has(held.pointerId)).toBe(false);
            expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
            expect(held.frames.count).toBe(framesBefore);
            held.featuresManager.dispose();
            expect(held.delivered.ups).toBe(1);
        });

        it.each([
            ["between frames", false],
            ["inside an XR frame", true],
        ])(
            "when the application disposes a held source itself %s, in a session that stays live, and an earlier once-only observer of the disposal throws, pointer selection still lets go of the source and cancels the touch once",
            async (_, inFrame) => {
                const held = await holdTouchWithPointerSelection();
                const error = new Error("disposal observer failed");
                // Ahead of every observer registered so far, pointer selection's included, and removed by its first call.
                held.source.onDisposeObservable.add(
                    () => {
                        throw error;
                    },
                    undefined,
                    true,
                    undefined,
                    true
                );
                const laterObserver = vi.fn();
                held.source.onDisposeObservable.add(laterObserver);

                sessionManager.inXRFrameLoop = inFrame;
                try {
                    expect(() => held.source.dispose()).toThrow(error);
                } finally {
                    sessionManager.inXRFrameLoop = false;
                }

                // The public notification stopped at the throwing observer, as before; the feature heard of the disposal anyway.
                expect(laterObserver).not.toHaveBeenCalled();
                const record = (held.pointerSelection as any)._controllers[held.source.uniqueId];
                expect(record.detached).toBe(true);
                // Inside a frame the touch is canceled at once; between frames, on the next one.
                expect(held.delivered.ups).toBe(inFrame ? 1 : 0);
                // A retry has nothing left to do.
                expect(() => held.source.dispose()).not.toThrow();
                // The application removes what it disposed from the input's list.
                xrInput.controllers.splice(xrInput.controllers.indexOf(held.source), 1);
                held.frame();

                expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
                expect(held.pressed.has(held.pointerId)).toBe(false);
                expect(sessionManager.inXRSession).toBe(true);
                expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
                expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
                held.frame();
                held.fireEnd();
                expect(held.delivered.ups).toBe(1);
                held.featuresManager.dispose();
            }
        );

        it("when the application disposes a held source inside an XR frame and an observer of the canceled pointer up detaches and attaches pointer selection again, the source that is being disposed gets no new pointer", async () => {
            const held = await holdTouchWithPointerSelection();
            let downs = 0;
            scene.onPointerObservable.add(() => downs++, PointerEventTypes.POINTERDOWN);
            const upObserver = scene.onPointerObservable.add(() => {
                scene.onPointerObservable.remove(upObserver);
                // The input still lists the source: its disposal is in progress.
                expect(xrInput.controllers).toEqual([held.source]);
                held.pointerSelection.detach();
                held.pointerSelection.attach();
            }, PointerEventTypes.POINTERUP);
            const records = () => Object.values((held.pointerSelection as any)._controllers as Record<string, { detached?: boolean }>);

            sessionManager.inXRFrameLoop = true;
            try {
                held.source.dispose();
            } finally {
                sessionManager.inXRFrameLoop = false;
            }

            // The touch was canceled once, and the feature, attached again, made no record for the disposed source.
            expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
            expect(held.pointerSelection.attached).toBe(true);
            expect(records().filter((record) => !record.detached)).toEqual([]);
            expect(held.source._onDisposedObservable.hasObservers()).toBe(false);
            // The source stays listed until the input removes it. No frame presses it again, and no meshes are left.
            held.frame();
            held.frame();
            expect(downs).toBe(0);
            expect(records()).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
            expect(held.pressed.has(held.pointerId)).toBe(false);
            held.fireEnd();
            expect(held.delivered.ups).toBe(1);
            expect(downs).toBe(0);
            held.featuresManager.dispose();
        });

        it("when the session ends with a touch held and no observer throws, the touch is canceled once, as before", async () => {
            const held = await holdTouchWithPointerSelection();

            held.fireEnd();

            expect(held.delivered).toEqual({ ups: 1, onPick: 0, picks: 0, taps: 0 });
            expect(Object.keys((held.pointerSelection as any)._controllers)).toEqual([]);
            expect(scene.meshes.filter((mesh) => mesh.name === "laserPointer" || mesh.name === "gazeTracker")).toEqual([]);
            held.featuresManager.dispose();
        });

        it("clears observables", () => {
            xrInput.onControllerAddedObservable.add(vi.fn());
            xrInput.onControllerRemovedObservable.add(vi.fn());

            xrInput.dispose();

            expect(xrInput.onControllerAddedObservable.hasObservers()).toBe(false);
            expect(xrInput.onControllerRemovedObservable.hasObservers()).toBe(false);
        });
    });
});
