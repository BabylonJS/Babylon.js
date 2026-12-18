/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionManager } from "core/Actions/actionManager";
import { ExecuteCodeAction } from "core/Actions/directActions";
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
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
import "core/Sprites/spriteSceneComponent";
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
        const targetOuts: number[] = [];
        target.actionManager = new ActionManager(scene);
        target.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, (evt) => {
                targetOuts.push((evt.additionalData as { pointerId?: number } | undefined)?.pointerId ?? -1);
            })
        );
        for (let session = 0; session < 3; session++) {
            targetOuts.length = 0;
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
            expect((scene._inputManager as any)._meshUnderPointerId[farId]).toBe(target);
            log.length = 0;
            trigger(true);
            expect(log).toEqual([`xr ${farId} down`]);

            end();
            frame();

            expect(log).toEqual([`xr ${farId} down`, `xr ${farId} up canceled`]);
            expect(targetOuts).toEqual([farId]);
            expect((scene._inputManager as any)._meshUnderPointerId[farId]).toBeUndefined();
            expect((scene._inputManager as any)._simulatedHovers.has(farId)).toBe(false);
            expect((sessionManager as any)._sessionPointerIds.has(farId)).toBe(false);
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
        const nearId: number = (near as any)._controllers["near-input"].id;
        // Advance the session manager's pointer id allocator past nearId so both features always use distinct ids, even in isolation
        let allocated = sessionManager._allocatePointerId();
        while (allocated < nearId) {
            allocated = sessionManager._allocatePointerId();
        }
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
        const farId: number = (far as any)._controllers["far-input"].id;
        expect(farId).not.toBe(nearId);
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

    it("preserves onXRSessionEnded scope, mask, unregisterOnNextCall, and skipNextObservers while still completing teardown after a throwing listener", async () => {
        const { end } = await startSession();
        const events: string[] = [];
        const scope = {
            tag: "scoped-handler",
            onEnd() {
                events.push(this.tag);
            },
        };
        const failure = new Error("end observer failure");
        sessionManager.onXRSessionEnded.add(scope.onEnd, -1, false, scope);
        sessionManager.onXRSessionEnded.add(() => events.push("mask-zero"), 0);
        sessionManager.onXRSessionEnded.addOnce(() => events.push("once"));
        sessionManager.onXRSessionEnded.add(() => {
            events.push("throws");
            throw failure;
        });
        sessionManager.onXRSessionEnded.add((_, eventState) => {
            events.push("skips");
            eventState.skipNextObservers = true;
        });
        sessionManager.onXRSessionEnded.add(() => events.push("after-skip"));

        expect(() => end()).toThrow(failure);
        expect(events).toEqual(["scoped-handler", "once", "throws", "skips"]);

        // unregisterOnNextCall observer was removed and does not fire on a second session end
        events.length = 0;
        const second = await startSession();
        expect(() => second.end()).toThrow(failure);
        expect(events).toEqual(["scoped-handler", "throws", "skips"]);
    });

    it("does not cancel an application press that reuses a detached near controller's pointer id before the session ends", async () => {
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

        // Detach near between frames, then the application reuses nearId before session end
        near.detach();
        scene.simulatePointerDown(mousePick(), { pointerId: nearId, pointerType: "mouse" });
        log.length = 0;

        end();

        expect(log).toEqual([]);
        expect(heldPointers()).toEqual([nearId]);
        scene.simulatePointerUp(mousePick(), { pointerId: nearId, pointerType: "mouse" });
        expect(log).toEqual([`mouse ${nearId} up`, `mouse ${nearId} tap`]);
        expect(heldPointers()).toEqual([]);
        near.dispose();
    });

    it("detaches features and disposes XR input sources even when a first-inserted public onXRSessionEnded observer sets skipNextObservers", async () => {
        const featuresManager = new WebXRFeaturesManager(sessionManager);
        const xrInput = new WebXRInput(sessionManager, scene.activeCamera as any, { disableOnlineControllerRepository: true, doNotLoadControllerMeshes: true });
        const feature = new WebXRNearInteraction(sessionManager, { xrInput, useUtilityLayer: false });
        (featuresManager as any)._features["near-test"] = { featureImplementation: feature, enabled: true, version: 1 };

        const { end } = await startSession();
        const session = sessionManager.session;
        feature.attach();
        expect(feature.attached).toBe(true);

        const source = {
            handedness: "right",
            targetRayMode: "tracked-pointer",
            targetRaySpace: {},
            gripSpace: {},
            profiles: [],
        } as unknown as XRInputSource;
        const inputSourcesChangeListeners: Array<(evt: any) => void> = [];
        const origAdd = session.addEventListener;
        const removedListeners: Array<(evt: any) => void> = [];
        session.addEventListener = ((type: string, listener: any, opts?: any) => {
            if (type === "inputsourceschange") {
                inputSourcesChangeListeners.push(listener);
            }
            return origAdd.call(session, type, listener, opts);
        }) as any;
        const origRemove = session.removeEventListener;
        session.removeEventListener = ((type: string, listener: any, opts?: any) => {
            if (type === "inputsourceschange") {
                removedListeners.push(listener);
            }
            return origRemove.call(session, type, listener, opts);
        }) as any;
        // Re-emit session init to hook WebXRInput's inputsourceschange listener on this session
        sessionManager.onXRSessionInit.notifyObservers(session);
        inputSourcesChangeListeners.forEach((fn) => fn({ added: [source], removed: [] }));
        expect(xrInput.controllers.length).toBe(1);
        const controller = xrInput.controllers[0];
        const disposeSpy = vi.spyOn(controller, "dispose");

        const publicEvents: string[] = [];
        // Public observer inserted FIRST short-circuits public observers
        sessionManager.onXRSessionEnded.add(
            (_, eventState) => {
                publicEvents.push("first-public");
                eventState.skipNextObservers = true;
            },
            undefined,
            true
        );
        sessionManager.onXRSessionEnded.add(() => {
            publicEvents.push("second-public");
        });

        end();

        // Public short-circuiting still skips subsequent public observers
        expect(publicEvents).toEqual(["first-public"]);
        // Mandatory XR teardown still detaches features and disposes input sources
        expect(feature.attached).toBe(false);
        expect(xrInput.controllers.length).toBe(0);
        expect(disposeSpy).toHaveBeenCalledTimes(1);
        expect(removedListeners.length).toBeGreaterThanOrEqual(1);
        expect(scene.cameraToUseForPointers).toBeNull();

        feature.dispose();
        xrInput.dispose();
        featuresManager.dispose();
    });

    it("schedules far controller mesh disposal even when inline mid-frame _simulatePointerOut throws during detach", async () => {
        const { end } = await startSession();
        const { input, trigger } = createInput("far-throw-detach");
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const controllerData = (far as any)._controllers["far-throw-detach"];
        const laserPointer = controllerData.laserPointer;
        const selectionMesh = controllerData.selectionMesh;

        // Hover and press down on the target
        frame();
        trigger(true);

        const outError = new Error("pointer-out listener boom");
        const outObs = scene._inputManager._onSimulatedPointerOutObservable.addOnce(() => {
            throw outError;
        });

        // Detach mid-frame so runInXRFrame runs inline: pointer-up succeeds, pointer-out throws, meshes must still be disposed
        sessionManager.inXRFrameLoop = true;
        try {
            expect(() => far.detach()).toThrow(outError);
        } finally {
            sessionManager.inXRFrameLoop = false;
            scene._inputManager._onSimulatedPointerOutObservable.remove(outObs);
        }

        // Next render frame runs the scheduled teardown observer and disposes both controller meshes
        scene.onBeforeRenderObservable.notifyObservers(scene);
        expect(laserPointer.isDisposed()).toBe(true);
        expect(selectionMesh.isDisposed()).toBe(true);

        end();
        far.dispose();
    });

    it("does not retire an application hover that reuses an XR pointer id in onXRSessionEnded", async () => {
        const { end } = await startSession();
        const { input } = createInput("reuse-hover-input");
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["reuse-hover-input"].id;
        frame();
        expect((scene._inputManager as any)._meshUnderPointerId[xrPointerId]).toBe(target);

        const appTarget = MeshBuilder.CreateBox("appTarget", { size: 1 }, scene);
        appTarget.position.set(0, 5, 0);
        appTarget.computeWorldMatrix(true);
        const appPick = new PickingInfo();
        appPick.hit = true;
        appPick.pickedMesh = appTarget;
        appPick.pickedPoint = appTarget.position.clone();

        sessionManager.onXRSessionEnded.addOnce(() => {
            far.detach();
            // Application takes over the retired pointer id for its own hover before session cleanup finishes
            scene.simulatePointerMove(appPick, { pointerId: xrPointerId, pointerType: "mouse" });
        });

        end();
        expect((scene._inputManager as any)._meshUnderPointerId[xrPointerId]).toBe(appTarget);

        far.dispose();
        appTarget.dispose();
    });

    it("does not leave a mesh hovered when onPrePointerObservable detaches far selection on the controller's first move", async () => {
        const { end } = await startSession();
        const { input } = createInput("first-move-detach-input");
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["first-move-detach-input"].id;
        expect((scene._inputManager as any)._simulatedHovers.has(xrPointerId)).toBe(false);

        let detached = false;
        const preObserver = scene.onPrePointerObservable.add((pi) => {
            if (pi.type === PointerEventTypes.POINTERMOVE && pi.event.pointerId === xrPointerId && !detached) {
                detached = true;
                far.detach();
            }
        });

        frame();

        expect(detached).toBe(true);
        expect((scene._inputManager as any)._meshUnderPointerId[xrPointerId]).toBeUndefined();
        expect((scene._inputManager as any)._simulatedHovers.has(xrPointerId)).toBe(false);
        expect((sessionManager as any)._sessionPointerIds.has(xrPointerId)).toBe(false);

        scene.onPrePointerObservable.remove(preObserver);
        end();
        far.dispose();
    });

    it("does not clear an existing app-owned hover when onPrePointerObservable vetoes and detaches a missed XR move", async () => {
        const appTarget = MeshBuilder.CreateBox("appHoverB", { size: 1 }, scene);
        appTarget.position.set(10, 0, 0);
        appTarget.computeWorldMatrix(true);
        const appOuts: number[] = [];
        appTarget.actionManager = new ActionManager(scene);
        appTarget.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, (evt) => {
                appOuts.push((evt.additionalData as { pointerId?: number } | undefined)?.pointerId ?? -1);
            })
        );

        const { end } = await startSession();
        const { input } = createInput("missed-first-move-detach");
        // Aim XR ray away from every mesh so the XR move is a miss.
        input.getWorldPointerRayToRef = (ray: Ray) => {
            ray.origin.set(0, 50, -5);
            ray.direction.set(0, 1, 0);
            ray.length = 100;
        };
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["missed-first-move-detach"].id;

        // App establishes hover on B using the same pointer id before the XR move runs.
        const appPick = new PickingInfo();
        appPick.hit = true;
        appPick.pickedMesh = appTarget;
        scene.simulatePointerMove(appPick, { pointerId: xrPointerId, pointerType: "mouse" });
        expect((scene._inputManager as any)._meshUnderPointerId[xrPointerId]).toBe(appTarget);

        let detached = false;
        const preObserver = scene.onPrePointerObservable.add((pi) => {
            if (pi.type === PointerEventTypes.POINTERMOVE && pi.event.pointerId === xrPointerId && !detached) {
                detached = true;
                pi.skipOnPointerObservable = true;
                far.detach();
            }
        });

        frame();

        expect(detached).toBe(true);
        expect(appOuts).toEqual([]);
        expect((scene._inputManager as any)._meshUnderPointerId[xrPointerId]).toBe(appTarget);

        scene.onPrePointerObservable.remove(preObserver);
        end();
        far.dispose();
        appTarget.dispose();
    });

    it("preserves a far hover across an idle same-ID near detach and retires it when manager dispose ends the session", async () => {
        const targetOuts: number[] = [];
        target.actionManager = new ActionManager(scene);
        target.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, (evt) => {
                targetOuts.push((evt.additionalData as { pointerId?: number } | undefined)?.pointerId ?? -1);
            })
        );

        const { end } = await startSession();
        const { input } = createInput("shared-id-input");
        const xrInput = createXRInput(input);
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput,
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const farId: number = (far as any)._controllers["shared-id-input"].id;

        // Simulate two features sharing a numeric pointer id on the session manager so per-owner unregistration is exercised.
        const allocateSpy = vi.spyOn(sessionManager, "_allocatePointerId").mockImplementation((owner?: object) => {
            sessionManager._registerSessionPointerId(farId, owner);
            return farId;
        });
        const near = new WebXRNearInteraction(sessionManager, { xrInput, useUtilityLayer: false });
        try {
            near.attach();
        } finally {
            allocateSpy.mockRestore();
        }
        const nearId: number = (near as any)._controllers["shared-id-input"].id;
        expect(nearId).toBe(farId);
        // Keep near idle (no hover/touch hits) so only far hovers target.
        vi.spyOn(near as any, "_pickWithSphere").mockReturnValue(new PickingInfo());
        (near as any)._controllers["shared-id-input"].touchCollisionMesh.isPickable = false;

        frame();
        expect((scene._inputManager as any)._meshUnderPointerId[farId]).toBe(target);
        expect((scene._inputManager as any)._simulatedHovers.has(farId)).toBe(true);

        // Idle near detach must not remove far's registration or disturb far's hover.
        near.detach();
        expect(targetOuts).toEqual([]);
        expect((scene._inputManager as any)._meshUnderPointerId[farId]).toBe(target);
        expect((sessionManager as any)._sessionPointerIds.has(farId)).toBe(true);

        // Manager dispose starts async session cleanup without detaching far; session end must retire far's hover.
        sessionManager.dispose();
        end();
        expect(targetOuts).toEqual([farId]);
        expect((scene._inputManager as any)._meshUnderPointerId[farId]).toBeUndefined();
        expect((scene._inputManager as any)._simulatedHovers.has(farId)).toBe(false);

        near.dispose();
        far.dispose();
    });

    it("unregisters transient XR pointer ids once their detach cleanup finishes while retaining ids with pending cleanup", async () => {
        const { end } = await startSession();
        const xrInput = {
            controllers: [] as any[],
            xrCamera: {},
            onControllerAddedObservable: new Observable<any>(),
            onControllerRemovedObservable: new Observable<any>(),
            _onControllerDisposedObservable: new Observable<any>(),
            _controllerBeingRemoved: null,
        } as any;
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput,
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();

        // Repeated transient inputs without held presses must not accumulate in _sessionPointerIds
        for (let i = 0; i < 10; i++) {
            const { input } = createInput(`transient-idle-${i}`);
            xrInput.controllers.push(input);
            xrInput.onControllerAddedObservable.notifyObservers(input);
            const id: number = (far as any)._controllers[`transient-idle-${i}`].id;
            expect((sessionManager as any)._sessionPointerIds.has(id)).toBe(true);

            frame();
            xrInput.controllers.pop();
            xrInput.onControllerRemovedObservable.notifyObservers(input);
            scene.onBeforeRenderObservable.notifyObservers(scene);
            expect((sessionManager as any)._sessionPointerIds.has(id)).toBe(false);
        }
        expect((sessionManager as any)._sessionPointerIds.size).toBe(0);

        // A transient input removed while holding a press outside an XR frame retains its id until the deferred frame cleanup runs
        const { input: heldInput, trigger: heldTrigger } = createInput("transient-held");
        xrInput.controllers.push(heldInput);
        xrInput.onControllerAddedObservable.notifyObservers(heldInput);
        const heldId: number = (far as any)._controllers["transient-held"].id;
        frame();
        heldTrigger(true);
        expect((far as any)._controllers["transient-held"].pointerDownTriggered).toBe(true);
        xrInput.controllers.pop();
        xrInput.onControllerRemovedObservable.notifyObservers(heldInput);
        heldInput._onDisposedObservable.notifyObservers(heldInput);
        expect((sessionManager as any)._sessionPointerIds.has(heldId)).toBe(true);

        frame();
        expect((sessionManager as any)._sessionPointerIds.has(heldId)).toBe(false);
        expect((sessionManager as any)._sessionPointerIds.size).toBe(0);

        end();
        far.dispose();
    });

    it("stops an aborted XR move and leaves no hover ownership record when a sprite pointer-over action detaches the controller", async () => {
        const spriteManager = new SpriteManager("xrSprites", "", 1, 64, scene);
        await vi.waitUntil(() => (spriteManager.spriteRenderer as any)._shadersLoaded === true);
        (scene as any)._registerTransientComponents();
        const sprite = new Sprite("xrSprite", spriteManager);
        sprite.actionManager = new ActionManager(scene);

        const { end } = await startSession();
        const { input } = createInput("sprite-detach-input");
        // Aim XR ray away from meshes so the move misses meshes and falls back to sprite picking.
        input.getWorldPointerRayToRef = (ray: Ray) => {
            ray.origin.set(0, 50, -5);
            ray.direction.set(0, 1, 0);
            ray.length = 100;
        };
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["sprite-detach-input"].id;

        vi.spyOn(scene, "pickSprite").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedSprite = sprite;
            return pick;
        });

        let detached = false;
        sprite.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far.detach();
                }
            })
        );

        const deliveredMoves: number[] = [];
        const moveObserver = scene.onPointerObservable.add((pi) => {
            deliveredMoves.push((pi.event as IPointerEvent).pointerId);
        }, PointerEventTypes.POINTERMOVE);

        frame();

        expect(detached).toBe(true);
        expect(deliveredMoves).toEqual([]);
        expect((scene._inputManager as any)._simulatedHovers.has(xrPointerId)).toBe(false);
        expect((sessionManager as any)._sessionPointerIds.has(xrPointerId)).toBe(false);

        end();
        expect((scene._inputManager as any)._simulatedHovers.has(xrPointerId)).toBe(false);
        expect((sessionManager as any)._sessionPointerIds.has(xrPointerId)).toBe(false);

        scene.onPointerObservable.remove(moveObserver);
        far.dispose();
        spriteManager.dispose();
    });

    it("retires the previous sprite hover when a mesh pointer-over action detaches the far controller without clearing a replacement hover", async () => {
        const spriteManager = new SpriteManager("xrTransitionSprites", "", 2, 64, scene);
        await vi.waitUntil(() => (spriteManager.spriteRenderer as any)._shadersLoaded === true);
        (scene as any)._registerTransientComponents();
        const spriteA = new Sprite("spriteA", spriteManager);
        spriteA.actionManager = new ActionManager(scene);
        const spriteC = new Sprite("spriteC", spriteManager);
        spriteC.actionManager = new ActionManager(scene);

        let spriteAOutCount = 0;
        spriteA.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                spriteAOutCount++;
            })
        );

        const meshB = MeshBuilder.CreateBox("meshB", { size: 2 }, scene);
        meshB.position.set(5, 0, 0);
        meshB.isPickable = true;
        meshB.computeWorldMatrix(true);
        meshB.actionManager = new ActionManager(scene);

        const { end } = await startSession();
        const { input } = createInput("sprite-to-mesh-input");
        let aimAtMesh = false;
        input.getWorldPointerRayToRef = (ray: Ray) => {
            if (aimAtMesh) {
                ray.origin.set(5, 0, -5);
                ray.direction.set(0, 0, 1);
                ray.length = 100;
            } else {
                ray.origin.set(0, 50, -5);
                ray.direction.set(0, 1, 0);
                ray.length = 100;
            }
        };
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["sprite-to-mesh-input"].id;

        vi.spyOn(scene, "pickSprite").mockImplementation(() => {
            const pick = new PickingInfo();
            if (!aimAtMesh) {
                pick.hit = true;
                pick.pickedSprite = spriteA;
            }
            return pick;
        });

        let detached = false;
        meshB.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far.detach();
                }
            })
        );

        // Frame 1: tracked far pointer hovers sprite A.
        frame();
        expect(scene.getPointerOverSprite()).toBe(spriteA);
        expect(spriteAOutCount).toBe(0);

        const deliveredMoves: number[] = [];
        const moveObserver = scene.onPointerObservable.add((pi) => {
            deliveredMoves.push((pi.event as IPointerEvent).pointerId);
        }, PointerEventTypes.POINTERMOVE);

        // Frame 2: tracked far pointer hits mesh B, whose OnPointerOverTrigger detaches far selection.
        aimAtMesh = true;
        frame();

        expect(detached).toBe(true);
        expect(spriteAOutCount).toBe(1);
        expect(scene.getPointerOverSprite()).toBeNull();
        expect(deliveredMoves).toEqual([]);
        expect((scene._inputManager as any)._simulatedHovers.has(xrPointerId)).toBe(false);
        expect((sessionManager as any)._sessionPointerIds.has(xrPointerId)).toBe(false);

        // Also verify a replacement sprite hover installed during mesh B's pointer-over detach is preserved.
        const far2 = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far2.attach();
        aimAtMesh = false;
        detached = false;
        spriteAOutCount = 0;
        frame();
        expect(scene.getPointerOverSprite()).toBe(spriteA);

        meshB.actionManager = new ActionManager(scene);
        meshB.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far2.detach();
                    scene.setPointerOverSprite(spriteC);
                }
            })
        );

        deliveredMoves.length = 0;
        aimAtMesh = true;
        frame();
        expect(detached).toBe(true);
        expect(spriteAOutCount).toBe(1);
        expect(scene.getPointerOverSprite()).toBe(spriteC);
        expect(deliveredMoves).toEqual([]);

        // Also verify installing sprite C via a synchronous move inside sprite A's pointer-out action
        // fires A's out once, enters C once, and keeps C hovered after retirement returns.
        const far3 = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far3.attach();
        let pickTargetSprite: Sprite | null = spriteA;
        vi.mocked(scene.pickSprite).mockImplementation(() => {
            const pick = new PickingInfo();
            if (pickTargetSprite) {
                pick.hit = true;
                pick.pickedSprite = pickTargetSprite;
            }
            return pick;
        });
        scene.setPointerOverSprite(null);
        aimAtMesh = false;
        detached = false;
        spriteAOutCount = 0;
        let spriteCOverCount = 0;
        let moveToSpriteCOnOut = false;
        spriteC.actionManager = new ActionManager(scene);
        spriteC.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                spriteCOverCount++;
            })
        );
        spriteA.actionManager = new ActionManager(scene);
        spriteA.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                spriteAOutCount++;
                if (moveToSpriteCOnOut) {
                    moveToSpriteCOnOut = false;
                    pickTargetSprite = spriteC;
                    scene.simulatePointerMove(new PickingInfo(), { pointerId: 1, pointerType: "mouse" });
                }
            })
        );
        meshB.actionManager = new ActionManager(scene);
        meshB.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far3.detach();
                }
            })
        );

        frame();
        expect(scene.getPointerOverSprite()).toBe(spriteA);

        deliveredMoves.length = 0;
        moveToSpriteCOnOut = true;
        pickTargetSprite = null;
        aimAtMesh = true;
        frame();

        expect(detached).toBe(true);
        expect(spriteAOutCount).toBe(1);
        expect(spriteCOverCount).toBe(1);
        expect(scene.getPointerOverSprite()).toBe(spriteC);
        expect(deliveredMoves).toEqual([1]);

        end();
        scene.onPointerObservable.remove(moveObserver);
        far.dispose();
        far2.dispose();
        far3.dispose();
        meshB.dispose();
        spriteManager.dispose();
    });

    it("retires the previous sprite hover when a mesh pointer-over detach sends a same-ID move consumed by a fullscreen GUI control", async () => {
        const spriteManager = new SpriteManager("xrGuiSupersededSprites", "", 1, 64, scene);
        await vi.waitUntil(() => (spriteManager.spriteRenderer as any)._shadersLoaded === true);
        (scene as any)._registerTransientComponents();
        const spriteA = new Sprite("spriteA", spriteManager);
        spriteA.actionManager = new ActionManager(scene);

        let spriteAOutCount = 0;
        spriteA.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                spriteAOutCount++;
            })
        );

        const meshB = MeshBuilder.CreateBox("meshBGui", { size: 2 }, scene);
        meshB.position.set(5, 0, 0);
        meshB.isPickable = true;
        meshB.computeWorldMatrix(true);
        meshB.actionManager = new ActionManager(scene);

        const { end } = await startSession();
        const { input } = createInput("sprite-to-mesh-gui-input");
        let aimAtMesh = false;
        input.getWorldPointerRayToRef = (ray: Ray) => {
            if (aimAtMesh) {
                ray.origin.set(5, 0, -5);
                ray.direction.set(0, 0, 1);
                ray.length = 100;
            } else {
                ray.origin.set(0, 50, -5);
                ray.direction.set(0, 1, 0);
                ray.length = 100;
            }
        };
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["sprite-to-mesh-gui-input"].id;

        vi.spyOn(scene, "pickSprite").mockImplementation(() => {
            const pick = new PickingInfo();
            if (!aimAtMesh) {
                pick.hit = true;
                pick.pickedSprite = spriteA;
            }
            return pick;
        });

        // Simulate a fullscreen GUI control that consumes the replacement same-ID move via onPrePointerObservable
        // (marking the outer aborted XR move superseded without touching sprite hover) and listens for simulated pointer-out.
        let consumeReplacementGuiMove = false;
        let guiHoveredPointerId: number | null = null;
        let guiHoverGeneration = -1;
        let guiOutCount = 0;
        const guiPreObserver = scene.onPrePointerObservable.add((pi) => {
            if (consumeReplacementGuiMove && pi.type === PointerEventTypes.POINTERMOVE && pi.event.pointerId === xrPointerId) {
                consumeReplacementGuiMove = false;
                guiHoveredPointerId = xrPointerId;
                guiHoverGeneration = (scene._inputManager as any)._hoverGeneration;
                scene._inputManager._claimSimulatedHover(xrPointerId);
                pi.skipOnPointerObservable = true;
            }
        });
        const guiOutObserver = (scene._inputManager as any)._onSimulatedPointerOutObservable.add((pid: number, state: any) => {
            if (pid === guiHoveredPointerId && (typeof state?.userInfo !== "number" || guiHoverGeneration < state.userInfo)) {
                guiHoveredPointerId = null;
                guiOutCount++;
            }
        });

        let detached = false;
        meshB.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far.detach();
                    consumeReplacementGuiMove = true;
                    scene.simulatePointerMove(new PickingInfo(), { pointerId: xrPointerId, pointerType: "mouse" });
                }
            })
        );

        // Frame 1: tracked far pointer hovers sprite A.
        frame();
        expect(scene.getPointerOverSprite()).toBe(spriteA);
        expect(spriteAOutCount).toBe(0);

        const deliveredMoves: number[] = [];
        const moveObserver = scene.onPointerObservable.add((pi) => {
            deliveredMoves.push((pi.event as IPointerEvent).pointerId);
        }, PointerEventTypes.POINTERMOVE);

        // Frame 2: tracked far pointer hits mesh B, detaches, and dispatches a same-ID move consumed by fullscreen GUI.
        aimAtMesh = true;
        frame();

        expect(detached).toBe(true);
        expect(spriteAOutCount).toBe(1);
        expect(scene.getPointerOverSprite()).toBeNull();
        expect(deliveredMoves).toEqual([]);
        expect(guiHoveredPointerId).toBe(xrPointerId);
        expect(guiOutCount).toBe(0);

        scene.onPrePointerObservable.remove(guiPreObserver);
        (scene._inputManager as any)._onSimulatedPointerOutObservable.remove(guiOutObserver);
        scene.onPointerObservable.remove(moveObserver);
        end();
        far.dispose();
        meshB.dispose();
        spriteManager.dispose();
    });

    it.each([
        { label: "different pointerId (mouse)", useControllerPointerId: false },
        { label: "same numeric pointerId (application move)", useControllerPointerId: true },
    ])("leaves an application-established sprite hover intact ($label) when an XR controller's first move hits a mesh and detaches", async ({ useControllerPointerId }) => {
        const spriteManager = new SpriteManager("xrMixedInputSprites", "", 1, 64, scene);
        await vi.waitUntil(() => (spriteManager.spriteRenderer as any)._shadersLoaded === true);
        (scene as any)._registerTransientComponents();
        const spriteA = new Sprite("spriteA", spriteManager);
        spriteA.actionManager = new ActionManager(scene);

        let spriteAOutCount = 0;
        spriteA.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                spriteAOutCount++;
            })
        );

        const meshB = MeshBuilder.CreateBox("meshBMixed", { size: 2 }, scene);
        meshB.position.set(5, 0, 0);
        meshB.isPickable = true;
        meshB.computeWorldMatrix(true);
        meshB.actionManager = new ActionManager(scene);

        const { end } = await startSession();
        const { input } = createInput("mixed-input-xr");
        input.getWorldPointerRayToRef = (ray: Ray) => {
            ray.origin.set(5, 0, -5);
            ray.direction.set(0, 0, 1);
            ray.length = 100;
        };
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();
        const xrPointerId: number = (far as any)._controllers["mixed-input-xr"].id;

        vi.spyOn(scene, "pickSprite").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedSprite = spriteA;
            return pick;
        });

        // Application move establishes hover on sprite A before the controller's first frame.
        const appPointerId = useControllerPointerId ? xrPointerId : 1;
        scene.simulatePointerMove(new PickingInfo(), { pointerId: appPointerId, pointerType: "mouse" });
        expect(scene.getPointerOverSprite()).toBe(spriteA);
        expect(spriteAOutCount).toBe(0);

        let detached = false;
        meshB.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far.detach();
                }
            })
        );

        const deliveredMoves: number[] = [];
        const moveObserver = scene.onPointerObservable.add((pi) => {
            deliveredMoves.push((pi.event as IPointerEvent).pointerId);
        }, PointerEventTypes.POINTERMOVE);

        // Far controller's first move hits mesh B and detaches during mesh pointer-over:
        // the aborted XR move must not retire the application's hover on sprite A.
        frame();

        expect(detached).toBe(true);
        expect(spriteAOutCount).toBe(0);
        expect(scene.getPointerOverSprite()).toBe(spriteA);
        expect(deliveredMoves).toEqual([]);

        scene.onPointerObservable.remove(moveObserver);
        end();
        far.dispose();
        meshB.dispose();
        spriteManager.dispose();
    });

    it("preserves sprite hover without firing out or duplicate over when a detach callback moves another pointer onto the already-hovered sprite", async () => {
        const spriteManager = new SpriteManager("xrRenewSameSprite", "", 1, 64, scene);
        await vi.waitUntil(() => (spriteManager.spriteRenderer as any)._shadersLoaded === true);
        (scene as any)._registerTransientComponents();
        const spriteA = new Sprite("spriteA", spriteManager);
        spriteA.actionManager = new ActionManager(scene);

        let spriteAOverCount = 0;
        let spriteAOutCount = 0;
        spriteA.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                spriteAOverCount++;
            })
        );
        spriteA.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                spriteAOutCount++;
            })
        );

        const meshB = MeshBuilder.CreateBox("meshBRenewSame", { size: 2 }, scene);
        meshB.position.set(5, 0, 0);
        meshB.isPickable = true;
        meshB.computeWorldMatrix(true);
        meshB.actionManager = new ActionManager(scene);

        const { end } = await startSession();
        const { input } = createInput("renew-same-sprite-xr");
        let aimAtMesh = false;
        input.getWorldPointerRayToRef = (ray: Ray) => {
            if (aimAtMesh) {
                ray.origin.set(5, 0, -5);
                ray.direction.set(0, 0, 1);
                ray.length = 100;
            } else {
                ray.origin.set(0, 50, -5);
                ray.direction.set(0, 1, 0);
                ray.length = 100;
            }
        };
        const far = new WebXRControllerPointerSelection(sessionManager, {
            xrInput: createXRInput(input),
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        far.attach();

        vi.spyOn(scene, "pickSprite").mockImplementation(() => {
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedSprite = spriteA;
            return pick;
        });

        // Frame 1: tracked far controller establishes hover on sprite A.
        frame();
        expect(scene.getPointerOverSprite()).toBe(spriteA);
        expect(spriteAOverCount).toBe(1);
        expect(spriteAOutCount).toBe(0);

        let detached = false;
        meshB.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => {
                if (!detached) {
                    detached = true;
                    far.detach();
                    // A mouse move synchronously picks the already-hovered sprite A.
                    scene.simulatePointerMove(new PickingInfo(), { pointerId: 1, pointerType: "mouse" });
                }
            })
        );

        const deliveredMoves: number[] = [];
        const moveObserver = scene.onPointerObservable.add((pi) => {
            deliveredMoves.push((pi.event as IPointerEvent).pointerId);
        }, PointerEventTypes.POINTERMOVE);

        // Frame 2: tracked far controller hits mesh B, detaches, and mouse move picks already-hovered sprite A.
        aimAtMesh = true;
        frame();

        expect(detached).toBe(true);
        expect(scene.getPointerOverSprite()).toBe(spriteA);
        expect(spriteAOutCount).toBe(0);
        expect(spriteAOverCount).toBe(1);
        expect(deliveredMoves).toEqual([1]);

        scene.onPointerObservable.remove(moveObserver);
        end();
        far.dispose();
        meshB.dispose();
        spriteManager.dispose();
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
