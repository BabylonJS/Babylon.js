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
import { WebXRSessionManager } from "core/XR/webXRSessionManager";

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
 * An XR session owns the simulated presses of the pointer ids it gives its features' controllers, and only those. When it
 * ends, no frame follows: what waited for its next frame does not wait for a later session's, and a press of one of its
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
    async function startSession() {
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
        (sessionManager as any)._xrNavigator = { xr: { requestSession: vi.fn().mockResolvedValue(session) } };
        await sessionManager.initializeSessionAsync("immersive-vr", {});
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

    it("cancels a held press of a pointer id the session gave, and leaves an application's own press with an XR-like pointer type going", async () => {
        const { end } = await startSession();
        const pointerId = sessionManager._allocatePointerId();
        scene.simulatePointerDown(mousePick(), { pointerId, pointerType: "xr" });
        scene.simulatePointerDown(mousePick(), { pointerId: 7, pointerType: "xr-custom" });
        log.length = 0;

        end();

        expect(log).toEqual([`xr ${pointerId} up canceled`]);
        expect(heldPointers()).toEqual([7]);
        scene.simulatePointerUp(mousePick(), { pointerId: 7, pointerType: "xr-custom" });
        expect(log.slice(1)).toEqual(["xr-custom 7 up", "xr-custom 7 tap"]);
        expect(heldPointers()).toEqual([]);
    });

    it("gives every controller of every feature a pointer id of its own", async () => {
        await startSession();
        const ids = [sessionManager._allocatePointerId(), sessionManager._allocatePointerId(), sessionManager._allocatePointerId()];
        expect(new Set(ids).size).toBe(3);
    });

    it("drops a runInXRFrame callback of a session that ends before its next frame, and keeps frames free of its dispatch once callbacks have run", async () => {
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
});
