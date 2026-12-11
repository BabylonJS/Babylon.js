/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { PointerEventTypes } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection } from "core/XR/features/WebXRControllerPointerSelection";
import { WebXRNearInteraction } from "core/XR/features/WebXRNearInteraction";
import { WebXRExperienceHelper } from "core/XR/webXRExperienceHelper";
import { WebXRFeaturesManager } from "core/XR/webXRFeaturesManager";
import { WebXRInput } from "core/XR/webXRInput";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { WebXRState } from "core/XR/webXRTypes";

// Polyfill PointerEvent for the simulated pointer events where the environment lacks it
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
 * An XR session owns the simulated presses its features' controllers dispatch, and only those. When it ends, no frame follows: what waited for its next frame does not wait for a later session's, and a press of one of its
 * pointers still held is canceled once (WebXR Device API: an input source that goes away mid-action ends it with selectend and
 * no select; Pointer Events: pointercancel, never a click). The application's own presses go on.
 */
describe("WebXRSessionManager and the simulated presses of its session", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let target: Mesh;
    let log: string[];

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 256, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        sessionManager = new WebXRSessionManager(scene);
        target = MeshBuilder.CreateBox("target", { size: 1 }, scene);
        target.material = new StandardMaterial("target", scene);
        target.computeWorldMatrix(true);
        log = [];
        scene.onPointerObservable.add(
            (pointerInfo) => {
                const event = pointerInfo.event as IPointerEvent;
                const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : pointerInfo.type === PointerEventTypes.POINTERUP ? "up" : "tap";
                log.push(`${event.pointerType} ${event.pointerId} ${kind}${event._pressCanceled ? " canceled" : ""}`);
            },
            PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP | PointerEventTypes.POINTERTAP
        );
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    /** Starts a session the way an application does; `end` delivers the session's end event, with no frame before it. */
    async function startSession(manager: WebXRSessionManager = sessionManager) {
        let endListener: (() => void) | undefined;
        const session = {
            addEventListener: (type: string, listener: any) => {
                if (type === "end") {
                    endListener = listener;
                }
            },
            removeEventListener: () => {},
            end: vi.fn(async () => {}),
        };
        (manager as any)._xrNavigator = { xr: { requestSession: vi.fn().mockResolvedValue(session) } };
        await manager.initializeSessionAsync("immersive-vr", {});
        return { end: () => endListener!() };
    }

    /** Runs one XR frame. */
    function frame() {
        sessionManager.inXRFrameLoop = true;
        try {
            sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);
        } finally {
            sessionManager.inXRFrameLoop = false;
        }
    }

    /** An XR input as WebXRInput hands it to the features: a motion controller whose main button is the trigger. */
    function createInput(uniqueId: string) {
        const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
        const pointer = new TransformNode(`${uniqueId}-pointer`, scene);
        pointer.rotationQuaternion = Quaternion.Identity();
        const input = {
            uniqueId,
            inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
            pointer,
            grip: null,
            motionController: { getComponent: () => null, getMainComponent: () => component },
            onMotionControllerInitObservable: new Observable(),
            onDisposeObservable: new Observable(),
            _onDisposedObservable: new Observable(),
            // Along +z through the target
            getWorldPointerRayToRef: (ray: Ray) => {
                ray.origin.set(0, 0, -5);
                ray.direction.set(0, 0, 1);
                ray.length = 100;
            },
        } as any;
        const trigger = (pressed: boolean) => {
            sessionManager.inXRFrameLoop = true;
            try {
                component.changes = { pressed: { current: pressed, previous: !pressed } };
                component.onButtonStateChangedObservable.notifyObservers(component);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }
        };
        return { input, trigger };
    }

    function createXRInput(input: any) {
        return {
            controllers: [input],
            xrCamera: {},
            onControllerAddedObservable: new Observable<any>(),
            onControllerRemovedObservable: new Observable<any>(),
            _onControllerDisposedObservable: new Observable<any>(),
            _controllerBeingRemoved: null,
        } as any;
    }

    /** The pointer ids of the presses the scene holds. */
    const heldPointers = () => [...(scene._inputManager as any)._simulatedPresses.keys()];

    const mousePick = () => scene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;

    it("cancels the held presses its features dispatched, and no other: an application's press with an XR-like type, one that reuses a retired XR pointer id, and another manager's press on the same scene", async () => {
        const otherManager = new WebXRSessionManager(scene);
        const { end } = await startSession();
        const other = await startSession(otherManager);
        // Interleaved allocations: the other manager's pointer id falls between this one's
        const pointerId = sessionManager._allocatePointerId();
        const otherPointerId = otherManager._allocatePointerId();
        const retiredPointerId = sessionManager._allocatePointerId();
        const inputManager = scene._inputManager;
        inputManager._simulatePointerDown(mousePick(), { pointerId, pointerType: "xr" }, sessionManager);
        inputManager._simulatePointerDown(mousePick(), { pointerId: otherPointerId, pointerType: "xr" }, otherManager);
        inputManager._simulatePointerDown(mousePick(), { pointerId: retiredPointerId, pointerType: "xr" }, sessionManager);
        scene.simulatePointerUp(mousePick(), { pointerId: retiredPointerId, pointerType: "xr" });
        scene.simulatePointerDown(mousePick(), { pointerId: retiredPointerId, pointerType: "mouse" });
        scene.simulatePointerDown(mousePick(), { pointerId: 7, pointerType: "xr-custom" });
        log.length = 0;

        end();

        expect(log).toEqual([`xr ${pointerId} up canceled`]);
        expect(heldPointers()).toEqual([otherPointerId, retiredPointerId, 7]);
        scene.simulatePointerUp(mousePick(), { pointerId: retiredPointerId, pointerType: "mouse" });
        scene.simulatePointerUp(mousePick(), { pointerId: 7, pointerType: "xr-custom" });
        expect(log.slice(1)).toEqual([`mouse ${retiredPointerId} up`, `mouse ${retiredPointerId} tap`, "xr-custom 7 up", "xr-custom 7 tap"]);
        other.end();
        expect(log.slice(5)).toEqual([`xr ${otherPointerId} up canceled`]);
        expect(heldPointers()).toEqual([]);
        otherManager.dispose();
    });

    it("gives every controller of every feature a pointer id of its own", async () => {
        await startSession();
        const ids = [sessionManager._allocatePointerId(), sessionManager._allocatePointerId(), sessionManager._allocatePointerId()];
        expect(new Set(ids).size).toBe(3);
    });

    it("drops a runInXRFrame callback of a session that ends before its next frame, and keeps frames free of it once it has run", async () => {
        const first = await startSession();
        // An observer that has run its once is removed after the notification
        const frameObservers = () => sessionManager.onXRFrameObservable.observers.filter((observer: any) => !observer._willBeUnregistered).length;
        const observersBefore = frameObservers();
        const ran: string[] = [];
        sessionManager.runInXRFrame(() => ran.push("in the next frame"));
        frame();
        expect(ran).toEqual(["in the next frame"]);
        expect(frameObservers()).toBe(observersBefore);

        sessionManager.runInXRFrame(() => ran.push("left for a frame that never comes"));
        first.end();
        // Not in session: run first thing on the next one, as before
        sessionManager.runInXRFrame(() => ran.push("first thing on the next session"), false);
        await startSession();
        frame();
        frame();

        expect(ran).toEqual(["in the next frame", "first thing on the next session"]);
    });

    /**
     * runInXRFrame callbacks keep their places among the frame observers, whichever way they are queued, so that a callback
     * queued after a frame observer reads what that observer updated. The session's end drops only its own callbacks.
     */
    it.each([
        ["a callback, a frame observer, a callback", ["callback", "observer", "callback"]],
        ["a callback, a callback for the next session (in session), a callback", ["callback", "next session", "callback"]],
        ["a callback for the next session (in session), a frame observer, a callback", ["next session", "observer", "callback"]],
    ] as const)("runs %s queued between frames in the order they were queued, and the session's end drops only its own callbacks", async (_, kinds) => {
        const queue = (ran: string[]) => {
            kinds.forEach((kind, index) => {
                const name = `${String.fromCharCode(65 + index)} (${kind})`;
                if (kind === "observer") {
                    sessionManager.onXRFrameObservable.addOnce(() => ran.push(name));
                } else {
                    sessionManager.runInXRFrame(() => ran.push(name), kind === "callback");
                }
            });
        };
        const first = await startSession();
        const ran: string[] = [];
        queue(ran);
        frame();
        expect(ran).toEqual(kinds.map((kind, index) => `${String.fromCharCode(65 + index)} (${kind})`));

        const dropped: string[] = [];
        queue(dropped);
        first.end();
        await startSession();
        frame();
        expect(dropped).toEqual(kinds.flatMap((kind, index) => (kind === "callback" ? [] : [`${String.fromCharCode(65 + index)} (${kind})`])));
    });

    it("runs the runInXRFrame callbacks queued after one that throws on the next frame, once each", async () => {
        await startSession();
        const ran: string[] = [];
        const failure = new Error("callback");
        sessionManager.runInXRFrame(() => ran.push("first"));
        sessionManager.runInXRFrame(() => {
            ran.push("throws");
            throw failure;
        });
        sessionManager.runInXRFrame(() => ran.push("after it"));

        expect(() => frame()).toThrow(failure);
        frame();
        frame();

        expect(ran).toEqual(["first", "throws", "after it"]);
    });

    /**
     * A far pointer held by its trigger when the session ends, the features detached once XR is no longer active (as the
     * features manager does), and a mouse press held throughout. Session after session on the same scene: one canceled
     * pointer up each time, nothing left behind for the old pointer, and the mouse press goes on.
     */
    it("ends a far press held when the session ends once, on no target, session after session, and leaves a mouse press going", async () => {
        scene.simulatePointerDown(mousePick(), { pointerId: 1, pointerType: "mouse" });
        for (let session = 0; session < 3; session++) {
            const { end } = await startSession();
            const { input, trigger } = createInput(`input-${session}`);
            const feature = new WebXRControllerPointerSelection(sessionManager, {
                xrInput: createXRInput(input),
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            feature.attach();
            sessionManager.onXRSessionEnded.addOnce(() => feature.detach());
            frame();
            const farId: number = (feature as any)._controllers[`input-${session}`].id;
            log.length = 0;
            trigger(true);
            expect(log).toEqual([`xr ${farId} down`]);

            end();
            frame();

            expect(log).toEqual([`xr ${farId} down`, `xr ${farId} up canceled`]);
            expect(heldPointers()).toEqual([1]);
            feature.dispose();
        }
        log.length = 0;
        scene.simulatePointerUp(mousePick(), { pointerId: 1, pointerType: "mouse" });
        expect(log).toEqual(["mouse 1 up", "mouse 1 tap"]);
    });

    /**
     * A near touch held when near interaction is detached between frames, and the session ends with no frame in between. The
     * press ends once, at the session's end, on no target; the next session's frames deliver nothing more for it, and no tap.
     */
    it("ends a near touch whose feature is detached between frames once, when the session ends first, and the next session's frames deliver nothing more for it", async () => {
        const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
        nearTarget.position.x = 3;
        nearTarget.computeWorldMatrix(true);
        const { end } = await startSession();
        const { input } = createInput("input-0");
        const near = new WebXRNearInteraction(sessionManager, { xrInput: createXRInput(input), useUtilityLayer: false });
        near.attach();
        const nearId: number = (near as any)._controllers["input-0"].id;
        (near as any)._controllers["input-0"].touchCollisionMesh.isPickable = false;
        vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = nearTarget;
            pick.pickedPoint = new Vector3(2.5, 0, 0);
            pick.distance = 0.01;
            return pick;
        });
        frame();
        expect(log).toEqual([`xr-near ${nearId} down`]);

        near.detach();
        end();

        expect(log).toEqual([`xr-near ${nearId} down`, `xr-near ${nearId} up canceled`]);
        expect(heldPointers()).toEqual([]);
        await startSession();
        frame();
        frame();
        expect(log).toEqual([`xr-near ${nearId} down`, `xr-near ${nearId} up canceled`]);
        near.dispose();
    });
    /**
     * The session's real end path, with a features manager (two features, each holding a press) and an XR input listed after
     * it. An observer of the first canceled pointer up throws: the other feature is still detached and its press ended, the
     * input's sources are still removed and disposed, and the error surfaces once all is done.
     */
    it("finishes every end observer when an observer of a feature's canceled pointer up throws: the later feature and the XR input sources are cleaned up too", async () => {
        const featuresManager = new WebXRFeaturesManager(sessionManager);
        const { end } = await startSession();
        const nearInput = createInput("near-input");
        const farInput = createInput("far-input");
        const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
        nearTarget.position.x = 3;
        nearTarget.computeWorldMatrix(true);
        const near = featuresManager.enableFeature(WebXRNearInteraction.Name, "latest", {
            xrInput: createXRInput(nearInput.input),
            useUtilityLayer: false,
        }) as WebXRNearInteraction;
        const far = featuresManager.enableFeature(WebXRControllerPointerSelection.Name, "latest", {
            xrInput: createXRInput(farInput.input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        }) as WebXRControllerPointerSelection;
        expect(near.attached && far.attached).toBe(true);
        (near as any)._controllers["near-input"].touchCollisionMesh.isPickable = false;
        vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = nearTarget;
            pick.pickedPoint = new Vector3(2.5, 0, 0);
            pick.distance = 0.01;
            return pick;
        });
        // The XR input is created after the features manager, so its end observer comes after the features manager's
        const xrInput = new WebXRInput(sessionManager, {} as any, { disableOnlineControllerRepository: true });
        const source = { uniqueId: "source", inputSource: {}, updateFromXRFrame: () => {}, dispose: vi.fn() } as any;
        xrInput.controllers.push(source);
        frame();
        farInput.trigger(true);
        const nearId: number = (near as any)._controllers["near-input"].id;
        const farId: number = (far as any)._controllers["far-input"].id;
        expect(log).toEqual([`xr-near ${nearId} down`, `xr ${farId} down`]);
        const failure = new Error("pointer up observer");
        let thrown = false;
        scene.onPointerObservable.add((pointerInfo) => {
            if ((pointerInfo.event as IPointerEvent)._pressCanceled && !thrown) {
                thrown = true;
                throw failure;
            }
        }, PointerEventTypes.POINTERUP);

        expect(() => end()).toThrow(failure);

        expect(near.attached || far.attached).toBe(false);
        expect([...log].slice(2).sort()).toEqual([`xr ${farId} up canceled`, `xr-near ${nearId} up canceled`].sort());
        expect(heldPointers()).toEqual([]);
        expect(xrInput.controllers).toEqual([]);
        expect(source.dispose).toHaveBeenCalledTimes(1);
        xrInput.dispose();
        featuresManager.dispose();
    });
    /**
     * Near interaction detached inside a frame with two touches held, and a scene listener of mesh removal that throws while
     * the second controller's meshes are disposed. Every controller is still torn down and every touch ends once, and the
     * error surfaces afterwards.
     */
    it("tears down both near controllers and ends both touches once when a mesh removal listener throws during the teardown", async () => {
        await startSession();
        const first = createInput("input-0");
        const second = createInput("input-1");
        const xrInput = createXRInput(first.input);
        xrInput.controllers.push(second.input);
        const near = new WebXRNearInteraction(sessionManager, { xrInput, useUtilityLayer: false, enableNearInteractionOnAllControllers: true });
        near.attach();
        const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
        nearTarget.position.x = 3;
        nearTarget.computeWorldMatrix(true);
        const ids: number[] = [];
        for (const uniqueId of ["input-0", "input-1"]) {
            const controllerData = (near as any)._controllers[uniqueId];
            controllerData.touchCollisionMesh.isPickable = false;
            ids.push(controllerData.id);
        }
        const secondMeshes = [(near as any)._controllers["input-1"].touchCollisionMesh, (near as any)._controllers["input-1"].pickedPointVisualCue];
        vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = nearTarget;
            pick.pickedPoint = new Vector3(2.5, 0, 0);
            pick.distance = 0.01;
            return pick;
        });
        frame();
        expect(log).toEqual(ids.map((id) => `xr-near ${id} down`));
        const failure = new Error("mesh removal listener");
        scene.onMeshRemovedObservable.add((mesh) => {
            if (secondMeshes.includes(mesh)) {
                throw failure;
            }
        });

        sessionManager.inXRFrameLoop = true;
        try {
            expect(() => near.detach()).toThrow(failure);
        } finally {
            sessionManager.inXRFrameLoop = false;
        }

        expect(Object.keys((near as any)._controllers)).toEqual([]);
        expect(sessionManager.onWorldScaleFactorChangedObservable.hasObservers()).toBe(false);
        expect(log.slice(2)).toEqual(ids.map((id) => `xr-near ${id} up canceled`));
        expect(heldPointers()).toEqual([]);
        frame();
        expect(log.length).toBe(4);
        near.dispose();
    });
    /**
     * XR disposed while a near touch is held, with near interaction as the only feature: dispose() clears onXRSessionEnded
     * before the session ends, so nothing detaches the feature. The touch is the session's, and its end cancels it, once.
     */
    it("cancels a near touch held when XR is disposed, though no end observer detaches near interaction", async () => {
        const { end } = await startSession();
        const { input } = createInput("input-0");
        const near = new WebXRNearInteraction(sessionManager, { xrInput: createXRInput(input), useUtilityLayer: false });
        near.attach();
        sessionManager.onXRSessionEnded.add(() => near.detach());
        const nearId: number = (near as any)._controllers["input-0"].id;
        (near as any)._controllers["input-0"].touchCollisionMesh.isPickable = false;
        const nearTarget = MeshBuilder.CreateBox("nearTarget", { size: 1 }, scene);
        nearTarget.position.x = 3;
        nearTarget.computeWorldMatrix(true);
        vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = nearTarget;
            pick.pickedPoint = new Vector3(2.5, 0, 0);
            pick.distance = 0.01;
            return pick;
        });
        frame();
        expect(log).toEqual([`xr-near ${nearId} down`]);

        sessionManager.dispose();
        end();

        expect(near.attached).toBe(true);
        expect(log).toEqual([`xr-near ${nearId} down`, `xr-near ${nearId} up canceled`]);
        expect(heldPointers()).toEqual([]);
        near.dispose();
    });

    it("preserves public onXRSessionEnded scope, mask, and skipNextObservers while keeping internal teardown exception-safe", async () => {
        const { end } = await startSession();
        const owner = { label: "scoped-owner", seenThis: null as unknown };
        function scopedEndHandler(this: typeof owner) {
            owner.seenThis = this;
        }
        const maskZeroCalled = vi.fn();
        const throwingPublicError = new Error("public session-end failure");

        const scopedObs = sessionManager.onXRSessionEnded.add(scopedEndHandler, undefined, false, owner);
        const maskZeroObs = sessionManager.onXRSessionEnded.add(maskZeroCalled, 0);
        const throwingObs = sessionManager.onXRSessionEnded.add(() => {
            throw throwingPublicError;
        });

        const featuresManager = new WebXRFeaturesManager(sessionManager);
        const { input, trigger } = createInput("input-scoped");
        const far = featuresManager.enableFeature(WebXRControllerPointerSelection.Name, "latest", {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        }) as WebXRControllerPointerSelection;
        const xrInput = new WebXRInput(sessionManager, {} as any, { disableOnlineControllerRepository: true });
        const source = { uniqueId: "source-scoped", inputSource: {}, updateFromXRFrame: () => {}, dispose: vi.fn() } as any;
        xrInput.controllers.push(source);

        frame();
        trigger(true);
        const farId: number = (far as any)._controllers["input-scoped"].id;

        expect(() => end()).toThrow(throwingPublicError);
        expect(owner.seenThis).toBe(owner);
        expect(maskZeroCalled).not.toHaveBeenCalled();
        expect(far.attached).toBe(false);
        expect(xrInput.controllers).toEqual([]);
        expect(source.dispose).toHaveBeenCalledTimes(1);
        expect(log).toContain(`xr ${farId} up canceled`);
        expect(heldPointers()).toEqual([]);

        sessionManager.onXRSessionEnded.remove(scopedObs);
        sessionManager.onXRSessionEnded.remove(maskZeroObs);
        sessionManager.onXRSessionEnded.remove(throwingObs);

        // Verify skipNextObservers stops later public onXRSessionEnded observers while internal cleanup still runs
        const secondSession = await startSession();
        const afterSkip = vi.fn();
        const cleanupRan = vi.fn();
        sessionManager.onXRSessionEnded.add((_data, state) => {
            state.skipNextObservers = true;
        });
        sessionManager.onXRSessionEnded.add(afterSkip);
        sessionManager._onSessionCleanupObservable.addOnce(cleanupRan);
        secondSession.end();
        expect(afterSkip).not.toHaveBeenCalled();
        expect(cleanupRan).toHaveBeenCalledTimes(1);

        xrInput.dispose();
        featuresManager.dispose();
    });

    it("keeps a retiring near controller discoverable via getXRControllerByPointerId during its in-frame terminal cancel and removes it afterward", async () => {
        await startSession();
        const { input } = createInput("near-retiring");
        const near = new WebXRNearInteraction(sessionManager, { xrInput: createXRInput(input), useUtilityLayer: false });
        near.attach();
        const nearId: number = (near as any)._controllers["near-retiring"].id;
        (near as any)._controllers["near-retiring"].touchCollisionMesh.isPickable = false;
        const nearTarget = MeshBuilder.CreateBox("nearTargetRetire", { size: 1 }, scene);
        nearTarget.position.x = 3;
        nearTarget.computeWorldMatrix(true);
        vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = nearTarget;
            pick.pickedPoint = new Vector3(2.5, 0, 0);
            pick.distance = 0.01;
            return pick;
        });
        frame();
        expect(near.getXRControllerByPointerId(nearId)).toBe(input);

        let controllerSeenDuringCancel: unknown = "not-called";
        scene.onPointerObservable.add((pointerInfo) => {
            const event = pointerInfo.event as IPointerEvent;
            if (event.pointerId === nearId && event._pressCanceled) {
                controllerSeenDuringCancel = near.getXRControllerByPointerId(event.pointerId);
            }
        }, PointerEventTypes.POINTERUP);

        sessionManager.inXRFrameLoop = true;
        try {
            near.detach();
        } finally {
            sessionManager.inXRFrameLoop = false;
        }

        expect(controllerSeenDuringCancel).toBe(input);
        expect(near.getXRControllerByPointerId(nearId)).toBeNull();
        near.dispose();
    });

    it("does not cancel an application replacement press that reuses a detached near pointer ID before the next frame or session end", async () => {
        const { end } = await startSession();
        const { input } = createInput("near-reuse");
        const near = new WebXRNearInteraction(sessionManager, { xrInput: createXRInput(input), useUtilityLayer: false });
        near.attach();
        const nearId: number = (near as any)._controllers["near-reuse"].id;
        (near as any)._controllers["near-reuse"].touchCollisionMesh.isPickable = false;
        const nearTarget = MeshBuilder.CreateBox("nearTargetReuse", { size: 1 }, scene);
        nearTarget.position.x = 3;
        nearTarget.computeWorldMatrix(true);
        vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = nearTarget;
            pick.pickedPoint = new Vector3(2.5, 0, 0);
            pick.distance = 0.01;
            return pick;
        });
        frame();
        expect(log).toEqual([`xr-near ${nearId} down`]);

        // Detach near between frames, then app immediately reuses the same pointerId for its own simulated press
        near.detach();
        const appPick = new PickingInfo();
        appPick.hit = true;
        appPick.pickedMesh = nearTarget;
        scene.simulatePointerDown(appPick, { pointerId: nearId, pointerType: "mouse" });

        // Neither the next XR frame nor ending the session may cancel the app's replacement press
        frame();
        end();
        expect(log).toEqual([`xr-near ${nearId} down`, `mouse ${nearId} down`]);
        expect(heldPointers()).toEqual([nearId]);

        scene.simulatePointerUp(appPick, { pointerId: nearId, pointerType: "mouse" });
        expect(heldPointers()).toEqual([]);
        near.dispose();
    });

    it("detaches features, disposes XR inputs, and restores XR camera/state even when a first-inserted public onXRSessionEnded observer sets skipNextObservers", async () => {
        const originalCamera = scene.activeCamera!;
        let endListener: (() => void) | undefined;
        const inputSourcesChangeListeners: Array<(evt: any) => void> = [];
        const session: any = {
            addEventListener: (type: string, listener: any) => {
                if (type === "end") {
                    endListener = listener;
                } else if (type === "inputsourceschange") {
                    inputSourcesChangeListeners.push(listener);
                }
            },
            removeEventListener: vi.fn(),
            requestReferenceSpace: vi.fn().mockResolvedValue({}),
            updateRenderState: vi.fn(),
            end: vi.fn(async () => {
                endListener?.();
            }),
        };
        const prevXrDescriptor = Object.getOwnPropertyDescriptor(navigator, "xr");
        Object.defineProperty(navigator, "xr", {
            value: { isSessionSupported: vi.fn().mockResolvedValue(true), requestSession: vi.fn().mockResolvedValue(session) },
            configurable: true,
        });
        try {
            const experience = await WebXRExperienceHelper.CreateAsync(scene);
            const manager = experience.sessionManager;
            const xrInput = new WebXRInput(manager, experience.camera, { disableOnlineControllerRepository: true, doNotLoadControllerMeshes: true });
            const feature = new WebXRNearInteraction(manager, { xrInput, useUtilityLayer: false });
            (experience.featuresManager as any)._features["near-test"] = { featureImplementation: feature, enabled: true, version: 1 };

            vi.spyOn(manager, "runXRRenderLoop").mockImplementation(() => {});
            const renderTargetProvider = {
                initializeXRLayerAsync: vi.fn().mockResolvedValue({}),
                xrLayer: {},
                dispose: vi.fn(),
            } as any;

            await experience.enterXRAsync("immersive-vr", "local-floor", renderTargetProvider);
            expect(scene.activeCamera).toBe(experience.camera);
            expect(experience.state).toBe(WebXRState.ENTERING_XR);
            feature.attach();
            expect(feature.attached).toBe(true);

            const source = {
                handedness: "right",
                targetRayMode: "tracked-pointer",
                targetRaySpace: {},
                gripSpace: {},
                profiles: [],
            } as unknown as XRInputSource;
            inputSourcesChangeListeners.forEach((fn) => fn({ added: [source], removed: [] }));
            expect(xrInput.controllers.length).toBe(1);
            const disposeSpy = vi.spyOn(xrInput.controllers[0], "dispose");

            const publicEvents: string[] = [];
            // Public observer inserted FIRST (ahead of engine handlers) sets skipNextObservers
            manager.onXRSessionEnded.add(
                (_, eventState) => {
                    publicEvents.push("first-public");
                    eventState.skipNextObservers = true;
                },
                undefined,
                true
            );
            manager.onXRSessionEnded.add(() => {
                publicEvents.push("second-public");
            });

            endListener!();

            // Public short-circuiting still skips subsequent public observers
            expect(publicEvents).toEqual(["first-public"]);
            // Mandatory XR teardown still detaches features, disposes input sources, and restores camera/state
            expect(feature.attached).toBe(false);
            expect(xrInput.controllers.length).toBe(0);
            expect(disposeSpy).toHaveBeenCalledTimes(1);
            expect(experience.state).toBe(WebXRState.NOT_IN_XR);
            expect(scene.activeCamera).toBe(originalCamera);
            expect(scene.cameraToUseForPointers).toBeNull();

            feature.dispose();
            xrInput.dispose();
            experience.dispose();
        } finally {
            if (prevXrDescriptor) {
                Object.defineProperty(navigator, "xr", prevXrDescriptor);
            } else {
                delete (navigator as any).xr;
            }
        }
    });

    it("notifies late onXRSessionEnded listeners when notifyIfTriggered is enabled, with or without existing/throwing observers", async () => {
        const runSessionWithLateListener = async (configureObservers: (manager: WebXRSessionManager) => void, expectThrow: boolean) => {
            let endListener: (() => void) | undefined;
            const session: any = {
                addEventListener: (type: string, listener: any) => {
                    if (type === "end") {
                        endListener = listener;
                    }
                },
                removeEventListener: vi.fn(),
                requestReferenceSpace: vi.fn().mockResolvedValue({}),
                updateRenderState: vi.fn(),
                end: vi.fn(async () => {
                    endListener?.();
                }),
            };
            const prevXrDescriptor = Object.getOwnPropertyDescriptor(navigator, "xr");
            Object.defineProperty(navigator, "xr", {
                value: { isSessionSupported: vi.fn().mockResolvedValue(true), requestSession: vi.fn().mockResolvedValue(session) },
                configurable: true,
            });
            try {
                const manager = new WebXRSessionManager(scene);
                await manager.initializeAsync();
                manager.onXRSessionEnded.notifyIfTriggered = true;
                configureObservers(manager);
                await manager.initializeSessionAsync("immersive-vr");

                let thrownError: unknown = null;
                try {
                    endListener!();
                } catch (error) {
                    thrownError = error;
                }
                expect(thrownError instanceof Error ? thrownError.message : thrownError).toBe(expectThrow ? "observer boom" : null);

                const lateCalls: Array<unknown> = [];
                manager.onXRSessionEnded.add((data) => {
                    lateCalls.push(data);
                });
                expect(lateCalls).toEqual([null]);
                manager.dispose();
            } finally {
                if (prevXrDescriptor) {
                    Object.defineProperty(navigator, "xr", prevXrDescriptor);
                } else {
                    delete (navigator as any).xr;
                }
            }
        };

        // 1. Existing listener present (default manager mandatory listener + app listener).
        const existingCalls: Array<unknown> = [];
        await runSessionWithLateListener((manager) => {
            manager.onXRSessionEnded.add((data) => {
                existingCalls.push(data);
            });
        }, false);
        expect(existingCalls).toEqual([null]);

        // 2. Existing listener throws during session end.
        await runSessionWithLateListener((manager) => {
            manager.onXRSessionEnded.add(() => {
                throw new Error("observer boom");
            });
        }, true);

        // 3. Zero observers registered on onXRSessionEnded.
        await runSessionWithLateListener((manager) => {
            manager.onXRSessionEnded.clear();
        }, false);
    });
});
