/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { PointerEventTypes, PointerInfo } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Quaternion, Vector2, Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Observable } from "core/Misc/observable";
import { TransformNode } from "core/Meshes/transformNode";
import { ActionManager } from "core/Actions/actionManager";
import { ExecuteCodeAction } from "core/Actions/directActions";
import { Scene } from "core/scene";
import { WebXRNearInteraction } from "core/XR/features/WebXRNearInteraction";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { AdvancedDynamicTexture } from "gui/2D/advancedDynamicTexture";
import { Button } from "gui/2D/controls/button";
import { type Control } from "gui/2D/controls/control";
import { Rectangle } from "gui/2D/controls/rectangle";
import { Slider } from "gui/2D/controls/sliders/slider";
import { StackPanel } from "gui/2D/controls/stackPanel";
import { VirtualKeyboard } from "gui/2D/controls/virtualKeyboard";
import { Button3D } from "gui/3D/controls/button3D";
import { MeshButton3D } from "gui/3D/controls/meshButton3D";
import { TouchButton3D } from "gui/3D/controls/touchButton3D";
import { GUI3DManager } from "gui/3D/gui3DManager";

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
 * A press canceled by the scene (IPointerEvent._pressCanceled: its XR input went away, or near interaction ended it on no
 * target) is not a click and is not picked again (Pointer Events: pointercancel, never a click). Only shared input code is
 * used here: the scene's simulated pointer down and its canceled pointer up.
 */
describe("GUI and a pointer up whose press was canceled", () => {
    const pointer = { pointerId: 300, pointerType: "xr-near" };
    const otherPointer = { pointerId: 301, pointerType: "xr-near" };
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 256, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    function createBox(name: string, inScene: Scene): Mesh {
        const box = MeshBuilder.CreateBox(name, { size: 1 }, inScene);
        // With a material, a pick hits a triangle and has a picked point.
        box.material = new StandardMaterial(name, inScene);
        box.computeWorldMatrix(true);
        return box;
    }

    function observe2D(control: Control) {
        const heard: string[] = [];
        const label = (name: string) => (_: unknown, eventState: { userInfo?: any }) =>
            heard.push(eventState.userInfo && (eventState.userInfo.event as IPointerEvent)?._pressCanceled ? `${name} canceled` : name);
        control.onPointerDownObservable.add(label("down"));
        control.onPointerUpObservable.add(label("up"));
        control.onPointerClickObservable.add(label("click"));
        control.onPointerEnterObservable.add(label("enter"));
        control.onPointerOutObservable.add(label("out"));
        return heard;
    }

    describe("a fullscreen texture", () => {
        let texture: AdvancedDynamicTexture;
        let button: Button;
        let heard: string[];
        let mainMesh: Mesh;
        let mainHeard: string[];

        beforeEach(() => {
            texture = AdvancedDynamicTexture.CreateFullscreenUI("ui", true, scene);
            // The button covers the left half of the screen, without rendering
            texture.rootContainer._currentMeasure.copyFromFloats(0, 0, 256, 256);
            button = Button.CreateSimpleButton("button", "button");
            texture.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, 128, 256);
            heard = observe2D(button);
            mainMesh = createBox("mainMesh", scene);
            mainHeard = [];
            scene.onPointerObservable.add((pointerInfo) => {
                const event = pointerInfo.event as IPointerEvent;
                const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up";
                mainHeard.push(`${kind}#${event.pointerId}${event._pressCanceled ? " canceled" : ""}`);
            }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
        });

        afterEach(() => {
            texture.dispose();
        });

        /** Moves the scene's shared pointer coordinates over the button, or off it (another pointer moved them). */
        function pointerCoordinates(overButton: boolean) {
            scene.pointerX = overButton ? 64 : 192;
            scene.pointerY = 128;
        }

        const mainPick = () => scene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;

        it("a main-scene press canceled while the pointer coordinates are over a control: the scene hears the canceled pointer up, and the control hears nothing", () => {
            pointerCoordinates(false);
            expect(mainPick().pickedMesh).toBe(mainMesh);
            scene.simulatePointerDown(mainPick(), pointer);
            expect(mainHeard).toEqual(["down#300"]);

            pointerCoordinates(true);
            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(mainHeard).toEqual(["down#300", "up#300 canceled"]);
            expect(heard).toEqual([]);
        });

        it("a press the control took from the scene, canceled with the pointer coordinates off it: released without a click, and its pointer up stays with the texture", () => {
            pointerCoordinates(true);
            scene.simulatePointerMove(mainPick(), pointer);
            scene.simulatePointerDown(mainPick(), pointer);
            expect(heard).toEqual(["enter", "down"]);
            expect(mainHeard).toEqual([]);

            pointerCoordinates(false);
            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            expect(mainHeard).toEqual([]);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
            expect(Object.keys(texture._lastControlOver)).toEqual([]);
            expect([...(texture as any)._pointerDownsTakenFromScene]).toEqual([]);
        });

        it("another pointer's press of a control is left alone by a cancel picked over that control", () => {
            pointerCoordinates(false);
            scene.simulatePointerDown(mainPick(), pointer);
            pointerCoordinates(true);
            scene.simulatePointerDown(mainPick(), otherPointer);
            expect(texture._lastControlDown[otherPointer.pointerId]).toBe(button);

            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);
            expect(texture._lastControlDown[otherPointer.pointerId]).toBe(button);
            expect(heard).toEqual(["enter", "down"]);

            scene.simulatePointerUp(mainPick(), otherPointer);
            expect(heard).toEqual(["enter", "down", "click", "up"]);
            expect(mainHeard).toEqual(["down#300", "up#300 canceled"]);
        });

        /** What the texture still holds for a pointer: routing, capture and hover state. */
        function heldFor(pointerId: number) {
            return {
                down: texture._lastControlDown[pointerId]?.name ?? null,
                capturing: texture._capturingControl[pointerId]?.name ?? null,
                over: texture._lastControlOver[pointerId]?.name ?? null,
                captured: texture._capturedPointerIds.has(pointerId),
                takenFromScene: (texture as any)._pointerDownsTakenFromScene.has(pointerId) as boolean,
            };
        }
        const nothingHeld = { down: null, capturing: null, over: null, captured: false, takenFromScene: false };

        it("a canceled press whose control's pointer up observer throws: the texture keeps nothing of it, the control still hears the pointer leave, and the error surfaces", () => {
            pointerCoordinates(true);
            scene.simulatePointerMove(mainPick(), pointer);
            scene.simulatePointerDown(mainPick(), pointer);
            expect(heldFor(pointer.pointerId)).toEqual({ down: "button", capturing: null, over: "button", captured: true, takenFromScene: true });
            const failure = new Error("pointer up observer");
            button.onPointerUpObservable.add(() => {
                throw failure;
            });

            expect(() => scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer)).toThrow(failure);

            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            expect(heldFor(pointer.pointerId)).toEqual(nothingHeld);
            expect(mainHeard).toEqual([]);
        });

        it("a button's canceled pointer up that starts a slider press of the same pointer: the slider keeps its capture and goes on hearing the pointer's moves", () => {
            const slider = new Slider("slider");
            texture.addControl(slider);
            // The slider covers the right half of the screen
            slider._currentMeasure.copyFromFloats(128, 0, 128, 256);
            const sliderHeard = observe2D(slider);
            const sliderMoves = vi.spyOn(slider, "_onPointerMove");
            pointerCoordinates(true);
            scene.simulatePointerMove(mainPick(), pointer);
            scene.simulatePointerDown(mainPick(), pointer);
            button.onPointerUpObservable.addOnce(() => {
                pointerCoordinates(false);
                scene.simulatePointerMove(mainPick(), pointer);
                scene.simulatePointerDown(mainPick(), pointer);
            });

            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            expect(sliderHeard).toEqual(["enter", "down"]);
            expect(heldFor(pointer.pointerId)).toEqual({ down: "slider", capturing: "slider", over: "slider", captured: true, takenFromScene: true });
            sliderMoves.mockClear();
            scene.pointerX = 200;
            scene.simulatePointerMove(mainPick(), pointer);
            expect(sliderMoves).toHaveBeenCalledTimes(1);
            scene.simulatePointerUp(mainPick(), pointer);
            expect(sliderHeard).toEqual(["enter", "down", "click", "up"]);
            expect(texture._capturingControl[pointer.pointerId]).toBeUndefined();
        });

        it("a button's canceled pointer up that moves onto and presses the same button again: the renewed hover stays, and the new press clicks on its own pointer up", () => {
            pointerCoordinates(true);
            scene.simulatePointerMove(mainPick(), pointer);
            scene.simulatePointerDown(mainPick(), pointer);
            button.onPointerUpObservable.addOnce(() => {
                scene.simulatePointerMove(mainPick(), pointer);
                scene.simulatePointerDown(mainPick(), pointer);
            });

            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(heard).toEqual(["enter", "down", "up canceled", "down"]);
            expect(heldFor(pointer.pointerId)).toEqual({ down: "button", capturing: null, over: "button", captured: true, takenFromScene: true });
            scene.simulatePointerUp(mainPick(), pointer);
            expect(heard).toEqual(["enter", "down", "up canceled", "down", "click", "up"]);
        });
    });

    describe("a texture on a mesh", () => {
        let plane: Mesh;
        let texture: AdvancedDynamicTexture;
        let left: Button;
        let right: Button;

        beforeEach(() => {
            plane = MeshBuilder.CreatePlane("plane", { size: 2 }, scene);
            plane.material = new StandardMaterial("plane", scene);
            plane.computeWorldMatrix(true);
            texture = AdvancedDynamicTexture.CreateForMesh(plane, 1024, 1024);
            texture.rootContainer._currentMeasure.copyFromFloats(0, 0, 1024, 1024);
            left = Button.CreateSimpleButton("left", "left");
            right = Button.CreateSimpleButton("right", "right");
            texture.addControl(left);
            texture.addControl(right);
            left._currentMeasure.copyFromFloats(0, 0, 512, 1024);
            right._currentMeasure.copyFromFloats(512, 0, 512, 1024);
        });

        afterEach(() => {
            texture.dispose();
        });

        /** The pick of a ray along +z through the plane at x: the left half of the texture for x < 0. */
        const planePick = (x: number) => scene.pickWithRay(new Ray(new Vector3(x, 0, -5), new Vector3(0, 0, 1), 100))!;

        it.each([
            ["with no pick (its controller went away)", () => new PickingInfo()],
            ["with a pick on another control of the mesh", () => planePick(0.5)],
        ])("a button held on the mesh, its press canceled %s: released without a click, and no other control is picked", (_, cancelPick) => {
            const leftHeard = observe2D(left);
            const rightHeard = observe2D(right);
            const downPick = planePick(-0.5);
            expect(downPick.pickedMesh).toBe(plane);
            scene.simulatePointerMove(downPick, pointer);
            scene.simulatePointerDown(downPick, pointer);
            expect(leftHeard).toEqual(["enter", "down"]);
            expect(cancelPick() instanceof PickingInfo).toBe(true);

            scene._inputManager._simulatePointerCancel(cancelPick(), pointer);

            expect(leftHeard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            expect(rightHeard).toEqual([]);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
            expect(Object.keys(texture._lastControlOver)).toEqual([]);
        });
    });

    describe("GUI3D", () => {
        it("one of two near pointers that hold a control is canceled: no click, and the other pointer's press goes on until its own pointer up", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const counts = { down: 0, up: 0, click: 0 };
            control.onPointerDownObservable.add(() => counts.down++);
            control.onPointerUpObservable.add(() => counts.up++);
            control.onPointerClickObservable.add(() => counts.click++);
            const pick = () => utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            for (const init of [pointer, otherPointer]) {
                scene.simulatePointerMove(pick(), init);
                scene.simulatePointerDown(pick(), init);
            }
            expect(manager._lastControlDown[pointer.pointerId]).toBe(control);
            expect(manager._lastControlDown[otherPointer.pointerId]).toBe(control);

            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(counts).toEqual({ down: 1, up: 0, click: 0 });
            expect(Object.keys(manager._lastControlDown)).toEqual([String(otherPointer.pointerId)]);
            scene.simulatePointerUp(pick(), otherPointer);
            expect(counts).toEqual({ down: 1, up: 1, click: 1 });
            manager.dispose();
        });

        it("a canceled press whose pointer up observer starts a new press of the same pointer: the cancel ends only the press it found, and the new press goes on until its own pointer up", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const counts = { down: 0, up: 0, click: 0 };
            control.onPointerDownObservable.add(() => counts.down++);
            control.onPointerClickObservable.add(() => counts.click++);
            const pick = () => utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            // Presses again on every pointer up, up to a bound, so that a cancel that ends the new press too is seen to repeat
            control.onPointerUpObservable.add(() => {
                if (++counts.up <= 3) {
                    scene.simulatePointerMove(pick(), pointer);
                    scene.simulatePointerDown(pick(), pointer);
                }
            });
            scene.simulatePointerMove(pick(), pointer);
            scene.simulatePointerDown(pick(), pointer);

            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(counts).toEqual({ down: 2, up: 1, click: 0 });
            expect(manager._lastControlDown[pointer.pointerId]).toBe(control);
            expect((control as any)._downPointerIds[pointer.pointerId]).toBe(1);
            control.onPointerUpObservable.clear();
            control.onPointerUpObservable.add(() => counts.up++);
            scene.simulatePointerUp(pick(), pointer);
            expect(counts).toEqual({ down: 2, up: 2, click: 1 });
            expect(manager._lastControlDown[pointer.pointerId]).toBeUndefined();
            manager.dispose();
        });

        it("a press canceled on the control (its pick still on it) whose pointer up observer starts a new press of the same pointer: the new press goes on, and its own pointer up completes it", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const counts = { down: 0, up: 0, click: 0 };
            control.onPointerDownObservable.add(() => counts.down++);
            control.onPointerClickObservable.add(() => counts.click++);
            const pick = () => utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            control.onPointerUpObservable.addOnce(() => {
                counts.up++;
                scene.simulatePointerMove(pick(), pointer);
                scene.simulatePointerDown(pick(), pointer);
            });
            scene.simulatePointerMove(pick(), pointer);
            scene.simulatePointerDown(pick(), pointer);

            scene._inputManager._simulatePointerCancel(pick(), pointer);

            expect(counts).toEqual({ down: 2, up: 1, click: 0 });
            expect(manager._lastControlDown[pointer.pointerId]).toBe(control);
            control.onPointerUpObservable.add(() => counts.up++);
            scene.simulatePointerUp(pick(), pointer);
            expect(counts).toEqual({ down: 2, up: 2, click: 1 });
            expect(manager._lastControlDown[pointer.pointerId]).toBeUndefined();
            manager.dispose();
        });
    });

    describe("GUI3D hover", () => {
        it("an XR press canceled on a control (an aborted select, the pointer still there) ends the control's hover, and the pointer's move onto a main-scene mesh leaves nothing behind", () => {
            const xrPointer = { pointerId: 302, pointerType: "xr" };
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const mainMesh = createBox("mainMesh", scene);
            mainMesh.position.y = 5;
            mainMesh.computeWorldMatrix(true);
            const heard: string[] = [];
            control.onPointerEnterObservable.add(() => heard.push("enter"));
            control.onPointerOutObservable.add(() => heard.push("out"));
            control.onPointerClickObservable.add(() => heard.push("click"));
            const onControl = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            scene.simulatePointerMove(onControl, xrPointer);
            scene.simulatePointerDown(onControl, xrPointer);
            expect(manager._lastControlOver[xrPointer.pointerId]).toBe(control);

            scene._inputManager._simulatePointerCancel(onControl, xrPointer);
            scene.simulatePointerMove(scene.pickWithRay(new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100))!, xrPointer);

            expect(heard).toEqual(["enter", "out"]);
            expect(manager._lastControlOver[xrPointer.pointerId]).toBeUndefined();
            expect(manager._lastControlDown[xrPointer.pointerId]).toBeUndefined();
            manager.dispose();
        });
    });

    /**
     * An XR session that ends while a press its input dispatched is held, the pointer down consumed by a GUI control before the
     * scene saw it: the session's cleanup cancels the press all the same (the press is the session's from its pointer down),
     * once, so the control is released without a click and the GUI keeps nothing of the pointer; the next session replays
     * nothing.
     */
    describe("an XR session that ends with a press a GUI control consumed", () => {
        let sessionManager: WebXRSessionManager;

        beforeEach(() => {
            sessionManager = new WebXRSessionManager(scene);
        });

        /** Starts a session; `end` delivers the session's end event, with no frame before it. */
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

        function frame() {
            sessionManager.inXRFrameLoop = true;
            try {
                sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }
        }

        it("a fullscreen blocking button pressed by a near touch whose feature is detached between frames: one canceled pointer up when the session ends, no click, and nothing after re-entry", async () => {
            const texture = AdvancedDynamicTexture.CreateFullscreenUI("ui", true, scene);
            texture.rootContainer._currentMeasure.copyFromFloats(0, 0, 256, 256);
            const button = Button.CreateSimpleButton("button", "button");
            texture.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, 256, 256);
            const heard = observe2D(button);
            const sceneHeard: string[] = [];
            scene.onPointerObservable.add((pointerInfo) => {
                const event = pointerInfo.event as IPointerEvent;
                sceneHeard.push(`${pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up"}${event._pressCanceled ? " canceled" : ""}`);
            }, PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
            scene.pointerX = 64;
            scene.pointerY = 128;
            const nearTarget = createBox("nearTarget", scene);
            nearTarget.position.x = 3;
            nearTarget.computeWorldMatrix(true);
            const { end } = await startSession();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const controllerPointer = new TransformNode("pointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const input = {
                uniqueId: "input",
                inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
                pointer: controllerPointer,
                grip: null,
                motionController: { getComponent: () => null, getMainComponent: () => component },
                onMotionControllerInitObservable: new Observable(),
                onDisposeObservable: new Observable(),
                _onDisposedObservable: new Observable(),
                getWorldPointerRayToRef: (ray: Ray) => {
                    ray.origin.set(0, 0, -5);
                    ray.direction.set(0, 0, 1);
                    ray.length = 100;
                },
            } as any;
            const xrInput = {
                controllers: [input],
                xrCamera: {},
                onControllerAddedObservable: new Observable<any>(),
                onControllerRemovedObservable: new Observable<any>(),
                _onControllerDisposedObservable: new Observable<any>(),
                _controllerBeingRemoved: null,
            } as any;
            const near = new WebXRNearInteraction(sessionManager, { xrInput, useUtilityLayer: false });
            near.attach();
            (near as any)._controllers["input"].touchCollisionMesh.isPickable = false;
            vi.spyOn(near as any, "_pickWithSphere").mockImplementation(() => {
                const pick = new PickingInfo();
                pick.hit = true;
                pick.pickedMesh = nearTarget;
                pick.pickedPoint = new Vector3(2.5, 0, 0);
                pick.distance = 0.01;
                return pick;
            });
            frame();
            expect(heard).toEqual(["enter", "down"]);
            expect(sceneHeard).toEqual([]);

            near.detach();
            end();

            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            expect(sceneHeard).toEqual([]);
            expect(texture._lastControlDown[(near as any)._controllers["input"]?.id ?? 0]).toBeUndefined();
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
            expect(Object.keys(texture._lastControlOver)).toEqual([]);
            expect([...(texture as any)._pointerDownsTakenFromScene]).toEqual([]);
            expect((scene._inputManager as any)._simulatedPresses.size).toBe(0);
            await startSession();
            frame();
            frame();
            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            near.dispose();
            texture.dispose();
        });

        it("a GUI3D button on its utility layer whose pointer down the layer consumed: one canceled pointer up when the session ends, no click, and the manager keeps nothing of the pointer", async () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const counts = { down: 0, up: 0, click: 0 };
            control.onPointerDownObservable.add(() => counts.down++);
            control.onPointerUpObservable.add(() => counts.up++);
            control.onPointerClickObservable.add(() => counts.click++);
            const pick = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            const { end } = await startSession();
            const xrPointer = { pointerId: sessionManager._allocatePointerId(), pointerType: "xr-near" };
            // As an XR feature dispatches it
            scene.simulatePointerMove(pick, xrPointer);
            scene._inputManager._simulatePointerDown(pick, xrPointer, sessionManager);
            expect(counts).toEqual({ down: 1, up: 0, click: 0 });

            end();

            expect(counts).toEqual({ down: 1, up: 1, click: 0 });
            expect(manager._lastControlDown[xrPointer.pointerId]).toBeUndefined();
            expect((manager.utilityLayer as any)._overlayPresses.size).toBe(0);
            expect((scene._inputManager as any)._simulatedPresses.size).toBe(0);
            manager.dispose();
        });
    });

    /**
     * A pointer that leaves everything without a pick (InputManager._simulatePointerOut, e.g. an XR controller whose input
     * another feature took over): each hover owner retires that pointer's hover directly, whatever picking would find.
     */
    describe("a pointer out without a pick", () => {
        it("a GUI3D control hovered through a utility layer with its own render camera hears the pointer leave, and the layer and manager keep nothing of it", () => {
            const manager = new GUI3DManager(scene);
            const layer = manager.utilityLayer!;
            const renderCamera = new FreeCamera("renderCamera", new Vector3(0, 0, -10), scene);
            layer.setRenderCamera(renderCamera);
            const utilityLayerScene = layer.utilityLayerScene;
            const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const heard: string[] = [];
            control.onPointerEnterObservable.add(() => heard.push("enter"));
            control.onPointerOutObservable.add(() => heard.push("out"));
            // The layer picks through its render camera at the scene's pointer coordinates: the center of the screen, on the control
            scene.pointerX = 128;
            scene.pointerY = 128;
            scene.simulatePointerMove(utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!, pointer);
            expect(heard).toEqual(["enter"]);
            expect(manager._lastControlOver[pointer.pointerId]).toBe(control);

            scene._inputManager._simulatePointerOut(pointer.pointerId);

            expect(heard).toEqual(["enter", "out"]);
            expect(manager._lastControlOver[pointer.pointerId]).toBeUndefined();
            expect((layer as any)._lastPointerEvents[pointer.pointerId]).toBeUndefined();
            // Another pointer's hover is not touched
            scene._inputManager._simulatePointerOut(otherPointer.pointerId);
            expect(heard).toEqual(["enter", "out"]);
            manager.dispose();
        });

        it("a main-scene mesh and a control of a texture on a mesh, hovered by the pointer, each hear it leave once", () => {
            const plane = MeshBuilder.CreatePlane("plane", { size: 2 }, scene);
            plane.material = new StandardMaterial("plane", scene);
            plane.computeWorldMatrix(true);
            const texture = AdvancedDynamicTexture.CreateForMesh(plane, 1024, 1024);
            texture.rootContainer._currentMeasure.copyFromFloats(0, 0, 1024, 1024);
            const button = Button.CreateSimpleButton("button", "button");
            texture.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, 1024, 1024);
            const heard = observe2D(button);
            const meshHeard: string[] = [];
            plane.actionManager = new ActionManager(scene);
            plane.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => meshHeard.push("out")));
            scene.simulatePointerMove(scene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!, pointer);
            expect(heard).toEqual(["enter"]);
            expect(scene._inputManager.getMeshUnderPointerByPointerId(pointer.pointerId)).toBe(plane);

            scene._inputManager._simulatePointerOut(pointer.pointerId);
            scene._inputManager._simulatePointerOut(pointer.pointerId);

            expect(heard).toEqual(["enter", "out"]);
            expect(meshHeard).toEqual(["out"]);
            expect(texture._lastControlOver[pointer.pointerId]).toBeUndefined();
            expect(scene._inputManager.getMeshUnderPointerByPointerId(pointer.pointerId)).toBeNull();
            texture.dispose();
        });

        it("keeps a 2D control hovered when only one of two hovering pointers leaves via _simulatePointerOut, so the other still clicks", () => {
            const texture = AdvancedDynamicTexture.CreateFullscreenUI("uiTwoPtrs", true, scene);
            texture.rootContainer._currentMeasure.copyFromFloats(0, 0, 256, 256);
            const button = Button.CreateSimpleButton("twoPtrBtn", "twoPtrBtn");
            texture.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, 256, 256);
            const heard = observe2D(button);

            const pick = new PickingInfo();
            scene.pointerX = 128;
            scene.pointerY = 128;
            // Pointer A (pointer) and Pointer B (otherPointer) both hover the button
            scene.simulatePointerMove(pick, pointer);
            scene.simulatePointerMove(pick, otherPointer);
            expect(texture._lastControlOver[pointer.pointerId]).toBe(button);
            expect(texture._lastControlOver[otherPointer.pointerId]).toBe(button);

            // Pointer B presses, then pointer A leaves via _simulatePointerOut: button must stay hovered for B
            scene.simulatePointerDown(pick, otherPointer);
            scene._inputManager._simulatePointerOut(pointer.pointerId);
            expect(texture._lastControlOver[pointer.pointerId]).toBeUndefined();
            expect(texture._lastControlOver[otherPointer.pointerId]).toBe(button);
            expect(heard).not.toContain("out");

            // Pointer B releases normally and clicks
            scene.simulatePointerUp(pick, otherPointer);
            expect(heard).toContain("click");

            // When the last pointer (B) leaves, pointer-out fires once
            scene._inputManager._simulatePointerOut(otherPointer.pointerId);
            expect(heard.filter((e) => e === "out")).toHaveLength(1);
            texture.dispose();
        });

        it("removes the previous simulated pointer-out observer when attachToMesh is called twice so dispose leaks no listeners", () => {
            const plane1 = MeshBuilder.CreatePlane("plane1", { size: 2 }, scene);
            const plane2 = MeshBuilder.CreatePlane("plane2", { size: 2 }, scene);
            const liveSimOut = () => scene._inputManager._onSimulatedPointerOutObservable.observers.filter((o) => !o._willBeUnregistered).length;
            const liveCanvasOut = () => engine.onCanvasPointerOutObservable.observers.filter((o) => !o._willBeUnregistered).length;
            const beforeSimOut = liveSimOut();
            const beforeCanvasOut = liveCanvasOut();

            const texture = AdvancedDynamicTexture.CreateForMesh(plane1, 512, 512);
            texture.attachToMesh(plane2);

            expect(liveSimOut()).toBe(beforeSimOut + 1);
            expect(liveCanvasOut()).toBe(beforeCanvasOut + 1);

            texture.dispose();
            expect(liveSimOut()).toBe(beforeSimOut);
            expect(liveCanvasOut()).toBe(beforeCanvasOut);
        });

        it("does not let a pointer-blocking child keep its exposed parent container hovered on simulated pointer-out", () => {
            const texture = AdvancedDynamicTexture.CreateFullscreenUI("uiBlockingChild", true, scene);
            texture.rootContainer._currentMeasure.copyFromFloats(0, 0, 256, 256);

            const container = new Rectangle("exposedContainer");
            container.isPointerBlocker = false;
            container.isHitTestVisible = true;
            texture.addControl(container);
            container._currentMeasure.copyFromFloats(0, 0, 256, 256);

            const childButton = Button.CreateSimpleButton("blockingChild", "blockingChild");
            childButton.isPointerBlocker = true;
            container.addControl(childButton);
            childButton._currentMeasure.copyFromFloats(128, 0, 128, 256);

            const containerHeard = observe2D(container);
            const buttonHeard = observe2D(childButton);

            const pick = new PickingInfo();
            // Pointer A hovers the exposed left half of container
            scene.pointerX = 32;
            scene.pointerY = 128;
            scene.simulatePointerMove(pick, pointer);
            expect(texture._lastControlOver[pointer.pointerId]).toBe(container);
            expect(containerHeard).toEqual(["enter"]);

            // Pointer B hovers the blocking child button on the right half (enter stops at button)
            scene.pointerX = 200;
            scene.pointerY = 128;
            scene.simulatePointerMove(pick, otherPointer);
            expect(texture._lastControlOver[otherPointer.pointerId]).toBe(childButton);
            expect(buttonHeard).toEqual(["enter"]);

            // Pointer A leaves via _simulatePointerOut: blocking child B must NOT keep container hovered
            scene._inputManager._simulatePointerOut(pointer.pointerId);
            expect(containerHeard).toEqual(["enter", "out"]);
            expect(buttonHeard).toEqual(["enter"]);

            // Pointer B leaving clears the button
            scene._inputManager._simulatePointerOut(otherPointer.pointerId);
            expect(buttonHeard).toEqual(["enter", "out"]);
            texture.dispose();
        });

        it("still delivers the same canvas-out event to a second texture when the first disposes inside its out handler", () => {
            const texture1 = AdvancedDynamicTexture.CreateFullscreenUI("uiCanvasOut1", true, scene);
            texture1.rootContainer._currentMeasure.copyFromFloats(0, 0, 256, 256);
            const button1 = Button.CreateSimpleButton("btnCanvasOut1", "btn1");
            texture1.addControl(button1);
            button1._currentMeasure.copyFromFloats(0, 0, 128, 256);

            const texture2 = AdvancedDynamicTexture.CreateFullscreenUI("uiCanvasOut2", true, scene);
            texture2.rootContainer._currentMeasure.copyFromFloats(0, 0, 256, 256);
            const button2 = Button.CreateSimpleButton("btnCanvasOut2", "btn2");
            texture2.addControl(button2);
            button2._currentMeasure.copyFromFloats(128, 0, 128, 256);

            const heard1 = observe2D(button1);
            const heard2 = observe2D(button2);
            button1.onPointerOutObservable.add(() => {
                texture1.dispose();
            });

            const pick = new PickingInfo();
            scene.pointerX = 32;
            scene.pointerY = 128;
            scene.simulatePointerMove(pick, pointer);
            expect(texture1._lastControlOver[pointer.pointerId]).toBe(button1);

            scene.pointerX = 200;
            scene.pointerY = 128;
            scene.simulatePointerMove(pick, pointer);
            expect(texture2._lastControlOver[pointer.pointerId]).toBe(button2);

            // Manually hover pointer on texture1 as well so both textures hold hover for the same pointerId
            texture1._lastControlOver[pointer.pointerId] = button1;

            engine.onCanvasPointerOutObservable.notifyObservers({ pointerId: pointer.pointerId } as PointerEvent);

            expect(heard1).toContain("out");
            expect(heard2).toContain("out");
            expect(texture2._lastControlOver[pointer.pointerId]).toBeUndefined();
            texture2.dispose();
        });
    });

    describe("TouchButton3D near-cancel and mobile xr replacement click", () => {
        it("clears TouchButton3D.isActiveNearInteraction when a near press is canceled with no pick", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const touchButton = new TouchButton3D("touchBtn");
            manager.addControl(touchButton);
            const mesh = MeshBuilder.CreateBox("touchMesh", { size: 1 }, utilityLayerScene);
            mesh.computeWorldMatrix(true);
            touchButton.collisionMesh = mesh;
            touchButton.collidableFrontDirection = new Vector3(0, 0, -1);

            const origin = MeshBuilder.CreateSphere("finger", { diameter: 0.1 }, utilityLayerScene);
            origin.position.set(0, 0, -0.5);
            origin.computeWorldMatrix(true);

            // Near press down on the front of the button sets isActiveNearInteraction = true
            const pick = new PickingInfo();
            pick.hit = true;
            pick.pickedMesh = mesh;
            pick.pickedPoint = Vector3.Zero();
            pick.originMesh = origin;
            scene.simulatePointerMove(pick, pointer);
            scene.simulatePointerDown(pick, pointer);
            expect(touchButton.isActiveNearInteraction).toBe(true);

            // Cancel with no pick (controller removal / session end) must clear isActiveNearInteraction
            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);
            expect(touchButton.isActiveNearInteraction).toBe(false);
            manager.dispose();
        });

        it("does not let a canceled pointer-up toggle a TouchButton3D after a nested completed press runs during its up observers", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const touchButton = new TouchButton3D("nestedToggleBtn");
            manager.addControl(touchButton);
            const mesh = MeshBuilder.CreateBox("nestedToggleMesh", { size: 1 }, utilityLayerScene);
            mesh.computeWorldMatrix(true);
            touchButton.collisionMesh = mesh;
            touchButton.collidableFrontDirection = new Vector3(0, 0, -1);

            const origin = MeshBuilder.CreateSphere("nestedFinger", { diameter: 0.1 }, utilityLayerScene);
            origin.position.set(0, 0, -0.5);
            origin.computeWorldMatrix(true);
            const frontPick = () => {
                const pick = new PickingInfo();
                pick.hit = true;
                pick.pickedMesh = mesh;
                pick.pickedPoint = Vector3.Zero();
                pick.originMesh = origin;
                return pick;
            };

            // Register before setting isToggleButton = true so this observer runs before TouchButton3D's toggle callback.
            touchButton.onPointerUpObservable.addOnce(() => {
                scene.simulatePointerMove(frontPick(), otherPointer);
                scene.simulatePointerDown(frontPick(), otherPointer);
                scene.simulatePointerUp(frontPick(), otherPointer);
            });
            touchButton.isToggleButton = true;
            const toggles: boolean[] = [];
            touchButton.onToggleObservable.add((state) => toggles.push(state));

            // Start a press and cancel it: the nested completed press toggles once, while the outer canceled up must not toggle.
            scene.simulatePointerMove(frontPick(), pointer);
            scene.simulatePointerDown(frontPick(), pointer);
            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(toggles).toEqual([true]);
            expect(touchButton.isToggled).toBe(true);

            // A subsequent normal press still toggles back cleanly.
            scene.simulatePointerMove(frontPick(), pointer);
            scene.simulatePointerDown(frontPick(), pointer);
            scene.simulatePointerUp(frontPick(), pointer);
            expect(toggles).toEqual([true, false]);
            expect(touchButton.isToggled).toBe(false);
            manager.dispose();
        });

        it("lets a replacement press started during a mobile xr canceled pointer-up click on its own up without an extra move", () => {
            const origIsMobile = engine.hostInformation.isMobile;
            engine.hostInformation.isMobile = true;
            const manager = new GUI3DManager(scene);
            try {
                const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
                const control = new Button3D("mobileXrBtn");
                manager.addControl(control);
                control.mesh!.computeWorldMatrix(true);
                const pickOnControl = () => {
                    const pick = new PickingInfo();
                    pick.hit = true;
                    pick.pickedMesh = control.mesh!;
                    pick.pickedPoint = Vector3.Zero();
                    return pick;
                };
                vi.spyOn(utilityLayerScene, "pick").mockImplementation(() => pickOnControl());
                const xrPointer: PointerEventInit = { pointerId: 301, pointerType: "xr" };

                const clicks: number[] = [];
                control.onPointerClickObservable.add(() => clicks.push(1));
                let replaced = false;
                control.onPointerUpObservable.add(() => {
                    if (!replaced) {
                        replaced = true;
                        scene.simulatePointerMove(pickOnControl(), xrPointer);
                        scene.simulatePointerDown(pickOnControl(), xrPointer);
                    }
                });

                scene.simulatePointerMove(pickOnControl(), xrPointer);
                scene.simulatePointerDown(pickOnControl(), xrPointer);
                // Canceled up hits the control; its listener moves back onto the control and starts a replacement press
                scene._inputManager._simulatePointerCancel(pickOnControl(), xrPointer);
                expect(replaced).toBe(true);
                expect(clicks).toEqual([]);
                expect(manager._lastControlDown[xrPointer.pointerId!]).toBe(control);
                expect(manager._lastControlOver[xrPointer.pointerId!]).toBe(control);

                // Replacement press completes with a click on its own up without needing another move
                scene.simulatePointerUp(pickOnControl(), xrPointer);
                expect(clicks).toEqual([1]);
                expect(manager._lastControlDown[xrPointer.pointerId!]).toBeUndefined();
                expect(manager._lastControlOver[xrPointer.pointerId!]).toBeUndefined();
                expect(manager._lastControlOverGeneration[xrPointer.pointerId!]).toBeUndefined();
            } finally {
                manager.dispose();
                engine.hostInformation.isMobile = origIsMobile;
            }
        });

        it("clears hover on mobile xr after a rejected back-side TouchButton3D press and keeps hover-generation bounded", () => {
            const origIsMobile = engine.hostInformation.isMobile;
            engine.hostInformation.isMobile = true;
            const manager = new GUI3DManager(scene);
            try {
                const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
                const touchButton = new TouchButton3D("mobileBackSideBtn");
                manager.addControl(touchButton);
                const mesh = MeshBuilder.CreateBox("mobileBackSideMesh", { size: 1 }, utilityLayerScene);
                mesh.computeWorldMatrix(true);
                touchButton.collisionMesh = mesh;
                touchButton.collidableFrontDirection = new Vector3(0, 0, -1);

                // Finger is BEHIND the button (z > 0 when front direction is (0, 0, -1)), so press is rejected
                const backFinger = MeshBuilder.CreateSphere("backFinger", { diameter: 0.1 }, utilityLayerScene);
                backFinger.position.set(0, 0, 0.5);
                backFinger.computeWorldMatrix(true);
                const backPick = () => {
                    const pick = new PickingInfo();
                    pick.hit = true;
                    pick.pickedMesh = mesh;
                    pick.pickedPoint = Vector3.Zero();
                    pick.originMesh = backFinger;
                    return pick;
                };
                vi.spyOn(utilityLayerScene, "pick").mockImplementation(() => backPick());

                const xrPointer: PointerEventInit = { pointerId: 350, pointerType: "xr" };
                scene.simulatePointerMove(backPick(), xrPointer);
                expect(manager._lastControlOver[350]).toBe(touchButton);

                // Down is swallowed into POINTERMOVE; up is also downgraded into POINTERMOVE by TouchButton3D
                // but must NOT count as a reentrant hover renewal, so mobile XR pointer-out still clears hover.
                scene.simulatePointerDown(backPick(), xrPointer);
                scene.simulatePointerUp(backPick(), xrPointer);
                expect(manager._lastControlOver[350]).toBeUndefined();
                expect(manager._lastControlOverGeneration[350]).toBeUndefined();

                // Repeated fresh XR pointer IDs hovering and leaving must leave the generation table empty
                for (let id = 400; id < 415; id++) {
                    const p: PointerEventInit = { pointerId: id, pointerType: "xr" };
                    scene.simulatePointerMove(backPick(), p);
                    expect(manager._lastControlOver[id]).toBe(touchButton);
                    scene.simulatePointerUp(backPick(), p);
                    expect(manager._lastControlOver[id]).toBeUndefined();
                    expect(manager._lastControlOverGeneration[id]).toBeUndefined();
                }
                expect(Object.keys(manager._lastControlOverGeneration)).toHaveLength(0);
            } finally {
                manager.dispose();
                engine.hostInformation.isMobile = origIsMobile;
            }
        });
    });

    describe("a parsed virtual keyboard", () => {
        /** A keyboard whose key buttons come from parsed content, as VirtualKeyboard._parseFromContent wires them. */
        function parsedKeyboard() {
            const texture = AdvancedDynamicTexture.CreateFullscreenUI("ui", true, scene);
            const keyboard = new VirtualKeyboard("keyboard");
            texture.addControl(keyboard);
            const row = new StackPanel("row");
            const key = Button.CreateSimpleButton("a", "a");
            row.addControl(key);
            keyboard.addControl(row);
            keyboard._parseFromContent({}, texture);
            const typed: string[] = [];
            keyboard.onKeyPressObservable.add((typedKey) => typed.push(typedKey));
            return { texture, key, typed };
        }

        const release = (key: Control, canceled: boolean) => {
            const pointerInfo = new PointerInfo(PointerEventTypes.POINTERUP, { pointerId: pointer.pointerId, _pressCanceled: canceled } as IPointerEvent, null);
            key._onPointerDown(key, new Vector2(0, 0), pointer.pointerId, 0, null);
            key._onPointerUp(key, new Vector2(0, 0), pointer.pointerId, 0, !canceled, pointerInfo);
        };

        it("types the key's name at the time of the release: a renamed key types its new name, and a canceled release types nothing", () => {
            const { texture, key, typed } = parsedKeyboard();
            release(key, false);
            expect(typed).toEqual(["a"]);

            // An application remaps the layout by renaming the parsed button
            key.name = "b";
            release(key, false);
            release(key, true);

            expect(typed).toEqual(["a", "b"]);
            texture.dispose();
        });
    });
});
