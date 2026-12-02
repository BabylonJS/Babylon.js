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
        expect(requestSession).toHaveBeenCalledWith("immersive-vr", expect.objectContaining({ requiredFeatures: expect.arrayContaining(["layers", "webgpu"]) }));
        expect(experience.baseExperience.state).toBe(WebXRState.NOT_IN_XR);
        expect(experience.baseExperience.sessionManager.inXRSession).toBe(false);
        expect(button!.classList.contains("xr-error")).toBe(true);
    });

    describe("a screen touch held on a mesh", () => {
        /**
         * The default experience in a running session (real WebXRInput, features manager and pointer selection), with a
         * screen touch held on a mesh that has an OnPick action. The runtime's session is a mock.
         */
        async function holdTouch() {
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
                pointerSelectionOptions: { disableScenePointerVectorUpdate: true },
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
            const touch = { targetRayMode: "screen", handedness: "none", profiles: [] } as any;
            listeners.get("inputsourceschange")!({ added: [touch], removed: [] });
            frame();
            frame();
            expect(experience.pointerSelection.getMeshUnderPointer(experience.input.controllers[0].uniqueId)).toBe(target);

            /** The touch ends: the runtime removes the input source. */
            const endTouch = () => listeners.get("inputsourceschange")!({ added: [], removed: [touch] });
            const disposed = async () => await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
            /** The runtime adds another screen input source. */
            const addTouch = () => listeners.get("inputsourceschange")!({ added: [{ targetRayMode: "screen", handedness: "none", profiles: [] }], removed: [] });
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
    });
});
