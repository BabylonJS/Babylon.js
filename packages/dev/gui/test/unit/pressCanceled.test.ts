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
import { PointerEventTypes, PointerInfo } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Quaternion, Vector2, Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Observable } from "core/Misc/observable";
import "core/Misc/observable.extensions";
import { TransformNode } from "core/Meshes/transformNode";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import "core/Sprites/spriteSceneComponent";
import { Sprite } from "core/Sprites/sprite";
import { SpriteManager } from "core/Sprites/spriteManager";
import { WebXRControllerPointerSelection } from "core/XR/features/WebXRControllerPointerSelection";
import { WebXRNearInteraction } from "core/XR/features/WebXRNearInteraction";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { AdvancedDynamicTexture } from "gui/2D/advancedDynamicTexture";
import { Button } from "gui/2D/controls/button";
import { type Control } from "gui/2D/controls/control";
import { Rectangle } from "gui/2D/controls/rectangle";
import { Slider } from "gui/2D/controls/sliders/slider";
import { StackPanel } from "gui/2D/controls/stackPanel";
import { VirtualKeyboard } from "gui/2D/controls/virtualKeyboard";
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

        it("on mobile, a canceled far XR press whose pointer up observer moves back onto the control and starts a replacement press clicks on its own pointer up without an extra move", () => {
            const hostInfo = engine.hostInformation;
            const prevMobile = hostInfo.isMobile;
            hostInfo.isMobile = true;
            const manager = new GUI3DManager(scene);
            try {
                const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
                const control = new MeshButton3D(createBox("button", utilityLayerScene), "button");
                manager.addControl(control);
                control.node!.computeWorldMatrix(true);
                const xrPointer = { pointerId: 305, pointerType: "xr" };
                const counts = { down: 0, up: 0, click: 0, out: 0 };
                control.onPointerDownObservable.add(() => counts.down++);
                control.onPointerClickObservable.add(() => counts.click++);
                control.onPointerOutObservable.add(() => counts.out++);
                const pick = () => utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                control.onPointerUpObservable.addOnce(() => {
                    counts.up++;
                    scene.simulatePointerMove(pick(), xrPointer);
                    scene.simulatePointerDown(pick(), xrPointer);
                });
                scene.simulatePointerMove(pick(), xrPointer);
                scene.simulatePointerDown(pick(), xrPointer);

                scene._inputManager._simulatePointerCancel(pick(), xrPointer);

                expect(counts).toEqual({ down: 2, up: 1, click: 0, out: 0 });
                expect(manager._lastControlOver[xrPointer.pointerId]).toBe(control);
                expect(manager._lastControlDown[xrPointer.pointerId]).toBe(control);
                control.onPointerUpObservable.add(() => counts.up++);
                scene.simulatePointerUp(pick(), xrPointer);
                expect(counts).toEqual({ down: 2, up: 2, click: 1, out: 1 });
                expect(manager._lastControlDown[xrPointer.pointerId]).toBeUndefined();
                expect(manager._lastControlOver[xrPointer.pointerId]).toBeUndefined();
            } finally {
                manager.dispose();
                hostInfo.isMobile = prevMobile;
            }
        });

        it("TouchButton3D clears isActiveNearInteraction when a near press is canceled with no pick", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const box = createBox("touchButton", utilityLayerScene);
            const control = new TouchButton3D("touchButton", box);
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const finger = createBox("finger", utilityLayerScene);
            finger.position.set(0, 0, 1);
            finger.computeWorldMatrix(true);
            const nearPick = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            nearPick.originMesh = finger;

            scene.simulatePointerMove(nearPick, pointer);
            scene.simulatePointerDown(nearPick, pointer);
            expect(control.isActiveNearInteraction).toBe(true);

            scene._inputManager._simulatePointerCancel(new PickingInfo(), pointer);

            expect(control.isActiveNearInteraction).toBe(false);
            expect(manager._lastControlDown[pointer.pointerId]).toBeUndefined();
            // A subsequent far interaction does not see stale near-contact state
            const farPick = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            scene.simulatePointerMove(farPick, { pointerId: 306, pointerType: "xr" });
            scene.simulatePointerDown(farPick, { pointerId: 306, pointerType: "xr" });
            expect(control.isActiveNearInteraction).toBe(false);
            manager.dispose();
        });

        it("TouchButton3D keeps isActiveNearInteraction active when an unrelated ordinary pointer releases", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const box = createBox("touchButtonUnrelated", utilityLayerScene);
            const control = new TouchButton3D("touchButtonUnrelated", box);
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const finger = createBox("fingerUnrelated", utilityLayerScene);
            finger.position.set(0, 0, 1);
            finger.computeWorldMatrix(true);
            const farPick = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            const nearPick = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            nearPick.originMesh = finger;

            const mousePointer = { pointerId: 1, pointerType: "mouse" };
            const nearPointer = { pointerId: 307, pointerType: "xr-near" };

            // Ordinary mouse presses the button while a near pointer moves into front contact
            scene.simulatePointerMove(farPick, mousePointer);
            scene.simulatePointerDown(farPick, mousePointer);
            scene.simulatePointerMove(nearPick, nearPointer);
            expect(control.isActiveNearInteraction).toBe(true);

            // Releasing the unrelated mouse pointer drops _downCount to 0 but must not clear the live near pointer's state
            scene.simulatePointerUp(farPick, mousePointer);
            expect(control.isActiveNearInteraction).toBe(true);

            // When the near pointer leaves the control, near-contact state clears
            scene.simulatePointerMove(new PickingInfo(), nearPointer);
            expect(control.isActiveNearInteraction).toBe(false);
            manager.dispose();
        });

        it("preserves the outer canceled no-toggle guard when a release observer triggers a nested click", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new TouchButton3D("nestedToggleButton", createBox("nestedToggleBox", utilityLayerScene));

            let toggles = 0;
            control.onToggleObservable.add(() => toggles++);

            const xrPointer = { pointerId: 308, pointerType: "xr" };
            const mousePointer = { pointerId: 1, pointerType: "mouse" };
            const onControl = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;

            let triggerNestedClick = false;
            // Register BEFORE setting isToggleButton = true so the nested click runs BEFORE TouchButton3D's toggle callback
            // (verifying that an unconditional reset of _cancelNextToggle would toggle twice instead of once).
            const nestedObserver = control.onPointerUpObservable.add(() => {
                if (triggerNestedClick) {
                    triggerNestedClick = false;
                    scene.simulatePointerDown(onControl, mousePointer);
                    scene.simulatePointerUp(onControl, mousePointer);
                }
            });
            control.isToggleButton = true;
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);

            // Press with XR pointer, then during its canceled release synchronously click with mouse
            scene.simulatePointerMove(onControl, xrPointer);
            scene.simulatePointerDown(onControl, xrPointer);
            triggerNestedClick = true;

            scene._inputManager._simulatePointerCancel(new PickingInfo(), xrPointer);
            control.onPointerUpObservable.remove(nestedObserver);

            // Only the nested mouse click toggles once; the outer canceled release must not also toggle
            expect(toggles).toBe(1);
            expect(control.isToggled).toBe(true);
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
            expect(manager._lastControlOverGeneration[xrPointer.pointerId]).toBeUndefined();
            expect(manager._lastControlDown[xrPointer.pointerId]).toBeUndefined();
            manager.dispose();
        });

        it("does not retain hover-generation entries after repeated fresh pointer IDs leave the GUI3D layer", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("boundedButton", utilityLayerScene), "boundedButton");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            const onControl = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;

            for (let id = 400; id < 420; id++) {
                const xrPointer = { pointerId: id, pointerType: "xr" };
                scene.simulatePointerMove(onControl, xrPointer);
                expect(manager._lastControlOver[id]).toBe(control);
                expect(manager._lastControlOverGeneration[id]).toBeDefined();
                scene.simulatePointerMove(new PickingInfo(), xrPointer);
                expect(manager._lastControlOver[id]).toBeUndefined();
                expect(manager._lastControlOverGeneration[id]).toBeUndefined();
            }

            expect(Object.keys(manager._lastControlOver)).toHaveLength(0);
            expect(Object.keys(manager._lastControlOverGeneration)).toHaveLength(0);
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
                sessionManager.onXRFrameObservable.notifyObservers({} as any);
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

        it("a fullscreen blocking button pressed by a far trigger when the session ends without another frame: one canceled pointer up, no click, and nothing after re-entry", async () => {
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
            const { end } = await startSession();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const controllerPointer = new TransformNode("pointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const input = {
                uniqueId: "far-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            sessionManager.onXRSessionEnded.addOnce(() => far.detach());
            frame();
            component.changes = { pressed: { current: true, previous: false } };
            component.onButtonStateChangedObservable.notifyObservers(component);
            expect(heard).toEqual(["enter", "down"]);
            expect(sceneHeard).toEqual([]);

            end();

            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            expect(sceneHeard).toEqual([]);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
            expect(Object.keys(texture._lastControlOver)).toEqual([]);
            expect([...(texture as any)._pointerDownsTakenFromScene]).toEqual([]);
            expect((scene._inputManager as any)._simulatedPresses.size).toBe(0);
            await startSession();
            frame();
            frame();
            expect(heard).toEqual(["enter", "down", "up canceled", "out canceled"]);
            far.dispose();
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

        it.each([
            { name: "pulls away to a miss on the next near-interaction frame", removeController: false },
            { name: "is removed while hovering", removeController: true },
        ])("clears TouchButton3D near-contact state when a hover-only near pointer $name", async ({ removeController }) => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const collisionMesh = createBox("touchCollision", utilityLayerScene);
            const control = new TouchButton3D("hoverOnlyTouch", collisionMesh);
            control.collidableFrontDirection = new Vector3(0, 0, -1);
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);
            collisionMesh.computeWorldMatrix(true);
            collisionMesh.isNearPickable = true;

            const heard: string[] = [];
            control.onPointerEnterObservable.add(() => heard.push("enter"));
            control.onPointerOutObservable.add(() => heard.push("out"));
            control.onPointerUpObservable.add(() => heard.push("up"));
            control.onPointerClickObservable.add(() => heard.push("click"));

            const { end } = await startSession();
            const controllerPointer = new TransformNode("nearHoverPointer", scene);
            controllerPointer.position.set(0, 0, -0.7);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            controllerPointer.computeWorldMatrix(true);
            const input = {
                uniqueId: "near-hover-input",
                inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
                pointer: controllerPointer,
                grip: null,
                motionController: {
                    getComponent: () => null,
                    getMainComponent: () => ({ changes: {}, onButtonStateChangedObservable: new Observable<any>() }),
                },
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
            const near = new WebXRNearInteraction(sessionManager, {
                xrInput,
                useUtilityLayer: true,
                customUtilityLayerScene: utilityLayerScene,
            });
            near.attach();
            const controllerData = (near as any)._controllers["near-hover-input"];
            controllerData.touchCollisionMesh.isPickable = false;
            controllerData.touchCollisionMesh.position.set(0, 0, -0.7);

            // Frame 1: hover sphere hits the button in front (within hover radius, outside touch radius)
            let hoverHits = true;
            vi.spyOn(near as any, "_pickWithSphere").mockImplementation((_cd: any, radius: any, targetScene: any) => {
                const pick = new PickingInfo();
                // Only hit on the hover pass (larger radius) in the utility scene, never the touch pass
                if (hoverHits && targetScene === utilityLayerScene && radius > 0.05) {
                    pick.hit = true;
                    pick.pickedMesh = collisionMesh;
                    pick.pickedPoint = new Vector3(0, 0, -0.5);
                    pick.originMesh = controllerData.touchCollisionMesh;
                    pick.distance = 0.08;
                }
                return pick;
            });

            frame();
            expect(control.isActiveNearInteraction).toBe(true);
            expect(heard).toEqual(["enter"]);
            expect(manager._lastControlOver[controllerData.id]).toBe(control);
            expect(manager._lastControlOverGeneration[controllerData.id]).toBeDefined();

            if (removeController) {
                xrInput.onControllerRemovedObservable.notifyObservers(input);
            } else {
                hoverHits = false;
                frame();
            }

            expect(control.isActiveNearInteraction).toBe(false);
            expect(heard).toEqual(["enter", "out"]);
            expect(manager._lastControlOver[controllerData.id]).toBeUndefined();
            expect(manager._lastControlOverGeneration[controllerData.id]).toBeUndefined();

            end();
            near.dispose();
            manager.dispose();
        });

        it("retires hover-only far XR controllers across session end and re-entry without accumulating generations while keeping the same-ID replacement guard", async () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const control = new MeshButton3D(createBox("sessionHoverButton", utilityLayerScene), "sessionHoverButton");
            manager.addControl(control);
            control.node!.computeWorldMatrix(true);

            const heard: string[] = [];
            control.onPointerEnterObservable.add(() => heard.push("enter"));
            control.onPointerOutObservable.add(() => heard.push("out"));

            const controllerPointer = new TransformNode("farHoverPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "far-hover-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });

            const seenPointerIds = new Set<number>();
            for (let sessionIndex = 0; sessionIndex < 3; sessionIndex++) {
                const { end } = await startSession();
                far.attach();
                sessionManager.onXRSessionEnded.addOnce(() => far.detach());

                const pointerId: number = (far as any)._controllers["far-hover-input"].id;
                seenPointerIds.add(pointerId);

                // Hover only: no trigger press
                frame();
                expect(manager._lastControlOver[pointerId]).toBe(control);
                expect(manager._lastControlOverGeneration[pointerId]).toBeDefined();

                // End XR session without pressing or moving off the control
                end();
                expect(manager._lastControlOver[pointerId]).toBeUndefined();
                expect(manager._lastControlOverGeneration[pointerId]).toBeUndefined();
                expect(Object.keys(manager._lastControlOver)).toHaveLength(0);
                expect(Object.keys(manager._lastControlOverGeneration)).toHaveLength(0);
            }

            expect(seenPointerIds.size).toBe(3);
            expect(heard).toEqual(["enter", "out", "enter", "out", "enter", "out"]);

            // Same-ID replacement guard still protects a replacement hover started synchronously inside a mobile-XR pointer up
            const previousIsMobile = scene.getEngine().hostInformation.isMobile;
            scene.getEngine().hostInformation.isMobile = true;
            try {
                const sameIdPointer = { pointerId: 777, pointerType: "xr" };
                const onControl = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                scene.simulatePointerMove(onControl, sameIdPointer);
                scene.simulatePointerDown(onControl, sameIdPointer);
                const replacementObserver = control.onPointerUpObservable.addOnce(() => {
                    scene.simulatePointerMove(onControl, sameIdPointer);
                });
                scene.simulatePointerUp(onControl, sameIdPointer);
                control.onPointerUpObservable.remove(replacementObserver);

                expect(manager._lastControlOver[sameIdPointer.pointerId]).toBe(control);
                expect(manager._lastControlOverGeneration[sameIdPointer.pointerId]).toBeDefined();
            } finally {
                scene.getEngine().hostInformation.isMobile = previousIsMobile;
            }

            far.dispose();
            manager.dispose();
        });

        it("forwards pickless simulated pointer-out to UtilityLayerRenderer.onPointerOutObservable and mesh-bound 2D ADT controls on utility-layer meshes", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;
            const adtMesh = createBox("utilityAdtMesh", utilityLayerScene);
            adtMesh.computeWorldMatrix(true);
            const adt = AdvancedDynamicTexture.CreateForMesh(adtMesh, 128, 128, true);
            adt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
            const button = Button.CreateSimpleButton("utilityBtn", "Utility");
            adt.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, 128, 128);

            const layerPointerOuts: number[] = [];
            utilityLayer.onPointerOutObservable.add((id) => layerPointerOuts.push(id));
            const adtEvents: string[] = [];
            button.onPointerEnterObservable.add(() => adtEvents.push("enter"));
            button.onPointerOutObservable.add(() => adtEvents.push("out"));

            const xrPointer = { pointerId: 309, pointerType: "xr" };
            const hit = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            expect(hit.pickedMesh).toBe(adtMesh);
            scene.simulatePointerMove(hit, xrPointer);
            expect(adtEvents).toEqual(["enter"]);

            // Pickless simulated pointer-out on originalScene must notify both layer.onPointerOutObservable and the mesh-bound 2D ADT
            scene._inputManager._simulatePointerOut(xrPointer.pointerId);
            expect(layerPointerOuts).toEqual([xrPointer.pointerId]);
            expect(adtEvents).toEqual(["enter", "out"]);
            expect((adt as any)._lastControlOver[xrPointer.pointerId]).toBeUndefined();

            adt.dispose();
            manager.dispose();
        });

        it("releases a held GUI3D control on a manually notified pointer out without pointer info", () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                const mesh = createBox("manualPointerOut", layer.utilityLayerScene);
                const button = new MeshButton3D(mesh, "button");
                manager.addControl(button);
                mesh.computeWorldMatrix(true);
                const pick = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pointer = { pointerId: 315, pointerType: "xr" };
                const up = vi.fn();
                button.onPointerUpObservable.add(up);
                scene.simulatePointerMove(pick, pointer);
                scene.simulatePointerDown(pick, pointer);
                expect((manager as any)._lastControlDown[pointer.pointerId]).toBe(button);

                layer.onPointerOutObservable.notifyObservers(pointer.pointerId);

                expect(up).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[pointer.pointerId]).toBeUndefined();
            } finally {
                manager.dispose();
            }
        });

        it("keeps outer pickless XR hover-out separate from a nested manual pointer-out so the outer held control stays down until its own up", () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                const meshA = createBox("nestedOutOuter", layer.utilityLayerScene);
                const meshB = createBox("nestedOutInner", layer.utilityLayerScene);
                meshB.position.x = 4;
                meshA.computeWorldMatrix(true);
                meshB.computeWorldMatrix(true);

                const buttonA = new MeshButton3D(meshA, "buttonA");
                const buttonB = new MeshButton3D(meshB, "buttonB");
                manager.addControl(buttonA);
                manager.addControl(buttonB);

                const pickA = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pickB = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
                const outerPointer = { pointerId: 316, pointerType: "xr" };
                const innerPointer = { pointerId: 317, pointerType: "xr" };
                const xrOwner = { kind: "xr-controller" };
                const xrSession = { kind: "xr-session" };

                const outA = vi.fn();
                const upA = vi.fn();
                const upB = vi.fn();
                buttonA.onPointerOutObservable.add(outA);
                buttonA.onPointerUpObservable.add(upA);
                buttonB.onPointerUpObservable.add(upB);

                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);
                scene.simulatePointerMove(pickB, innerPointer);
                scene.simulatePointerDown(pickB, innerPointer);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBe(buttonB);

                // Earlier public observer fires a nested manual pointer-out for a different pointer ID
                layer.onPointerOutObservable.add(
                    (pointerId) => {
                        if (pointerId === outerPointer.pointerId) {
                            layer.onPointerOutObservable.notifyObservers(innerPointer.pointerId);
                        }
                    },
                    -1,
                    true
                );

                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                // Inner manual pointer-out released buttonB; outer pickless XR exit retired hover only and kept buttonA held
                expect(upB).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBeUndefined();
                expect(outA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlOver[outerPointer.pointerId]).toBeUndefined();
                expect(upA).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                // Outer pointer's own pointer-up releases buttonA normally
                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();
            } finally {
                manager.dispose();
            }
        });

        it("keeps outer manual and canceled pointer-outs intact across nested pickless or manual notifications", () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                const meshA = createBox("reverseOutOuter", layer.utilityLayerScene);
                const meshB = createBox("reverseOutInner", layer.utilityLayerScene);
                meshB.position.x = 4;
                meshA.computeWorldMatrix(true);
                meshB.computeWorldMatrix(true);

                const buttonA = new MeshButton3D(meshA, "buttonA");
                const buttonB = new MeshButton3D(meshB, "buttonB");
                manager.addControl(buttonA);
                manager.addControl(buttonB);

                const pickA = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pickB = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
                const outerPointer = { pointerId: 318, pointerType: "xr" };
                const innerPointer = { pointerId: 319, pointerType: "xr" };
                const xrOwner = { kind: "xr-controller" };
                const xrSession = { kind: "xr-session" };

                const upA = vi.fn();
                const clickA = vi.fn();
                const upB = vi.fn();
                buttonA.onPointerUpObservable.add(upA);
                buttonA.onPointerClickObservable.add(clickA);
                buttonB.onPointerUpObservable.add(upB);

                // Part 1: outer manual out (even with target = layer) with nested pickless XR exit
                scene.simulatePointerMove(pickA, outerPointer);
                scene.simulatePointerDown(pickA, outerPointer);
                scene._inputManager._simulatePointerMove(pickB, innerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickB, innerPointer);

                const reverseObs = layer.onPointerOutObservable.add(
                    (pointerId) => {
                        if (pointerId === outerPointer.pointerId) {
                            scene._inputManager._simulatePointerOut(innerPointer.pointerId, xrOwner);
                        }
                    },
                    -1,
                    true
                );

                layer.onPointerOutObservable.notifyObservers(outerPointer.pointerId, -1, layer);

                expect(upA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();
                expect(upB).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBe(buttonB);

                layer.onPointerOutObservable.remove(reverseObs);
                scene.simulatePointerUp(pickB, innerPointer);
                expect(upB).toHaveBeenCalledTimes(1);

                // Part 2: outer canceled press pointer-out with nested manual out must preserve eventState.userInfo (_pressCanceled)
                const mainBox = createBox("mainOccluder", scene);
                mainBox.position.x = -4;
                mainBox.computeWorldMatrix(true);
                const mainPick = scene.pickWithRay(new Ray(new Vector3(-4, 0, -5), new Vector3(0, 0, 1), 100))!;
                expect(mainPick.pickedMesh).toBe(mainBox);

                const coHolder = { pointerId: 320, pointerType: "xr" };
                scene.simulatePointerMove(pickA, outerPointer);
                scene.simulatePointerDown(pickA, outerPointer);
                scene.simulatePointerMove(pickA, coHolder);
                scene.simulatePointerDown(pickA, coHolder);
                scene.simulatePointerMove(pickB, innerPointer);
                scene.simulatePointerDown(pickB, innerPointer);
                expect((buttonA as any)._downCount).toBe(2);

                let outerUserInfoAfterNested: unknown = null;
                layer.onPointerOutObservable.add(
                    (pointerId) => {
                        if (pointerId === outerPointer.pointerId) {
                            layer.onPointerOutObservable.notifyObservers(innerPointer.pointerId);
                        }
                    },
                    -1,
                    true
                );
                layer.onPointerOutObservable.add((pointerId, eventState) => {
                    if (pointerId === outerPointer.pointerId) {
                        outerUserInfoAfterNested = eventState.userInfo;
                    }
                });

                scene._inputManager._simulatePointerCancel(mainPick, outerPointer);

                expect(upB).toHaveBeenCalledTimes(2);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBeUndefined();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();
                // _cancelPointerDown decrements only outerPointer, leaving coHolder's press intact (forcePointerUp would clear _downCount to 0)
                expect((buttonA as any)._downCount).toBe(1);
                expect((manager as any)._lastControlDown[coHolder.pointerId]).toBe(buttonA);
                expect((outerUserInfoAfterNested as any)?.event?._pressCanceled).toBe(true);
                expect(clickA).not.toHaveBeenCalled();
            } finally {
                manager.dispose();
            }
        });

        it("preserves pickless pointer-out provenance across in-flight observable replacement and plain Observable fallback", () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                const meshA = createBox("replaceObsOuter", layer.utilityLayerScene);
                const meshB = createBox("replaceObsInner", layer.utilityLayerScene);
                meshB.position.x = 4;
                meshA.computeWorldMatrix(true);
                meshB.computeWorldMatrix(true);

                const buttonA = new MeshButton3D(meshA, "buttonA");
                const buttonB = new MeshButton3D(meshB, "buttonB");
                manager.addControl(buttonA);
                manager.addControl(buttonB);

                const pickA = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pickB = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
                const outerPointer = { pointerId: 321, pointerType: "xr" };
                const innerPointer = { pointerId: 322, pointerType: "xr" };
                const xrOwner = { kind: "xr-controller" };
                const xrSession = { kind: "xr-session" };

                const outA = vi.fn();
                const upA = vi.fn();
                const upB = vi.fn();
                buttonA.onPointerOutObservable.add(outA);
                buttonA.onPointerUpObservable.add(upA);
                buttonB.onPointerUpObservable.add(upB);

                // Part 1: earlier listener replaces layer.onPointerOutObservable with a clone mid-dispatch
                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);

                const replaceObs = layer.onPointerOutObservable.add(
                    () => {
                        layer.onPointerOutObservable = layer.onPointerOutObservable.clone();
                    },
                    -1,
                    true
                );

                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                expect(outA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlOver[outerPointer.pointerId]).toBeUndefined();
                expect(upA).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();

                // Part 2: plain Observable replacement preserves pickless provenance while keeping nested manual outs separate
                layer.onPointerOutObservable.remove(replaceObs);
                const plainObservable = new Observable<number>();
                for (const obs of layer.onPointerOutObservable.observers) {
                    if (!obs._willBeUnregistered) {
                        plainObservable.observers.push(obs);
                    }
                }
                layer.onPointerOutObservable = plainObservable;

                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);
                scene.simulatePointerMove(pickB, innerPointer);
                scene.simulatePointerDown(pickB, innerPointer);

                plainObservable.add(
                    (pointerId) => {
                        if (pointerId === outerPointer.pointerId) {
                            plainObservable.notifyObservers(innerPointer.pointerId);
                        }
                    },
                    -1,
                    true
                );

                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                expect(upB).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBeUndefined();
                expect(upA).toHaveBeenCalledTimes(1); // still 1 from Part 1; not forced up by Part 2's pickless exit
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(2);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();
            } finally {
                manager.dispose();
            }
        });

        it("keeps Promise-based manual pointer-out separate from pickless dispatch even with notifyIfTriggered enabled", async () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                layer.onPointerOutObservable.notifyIfTriggered = true;
                const meshA = createBox("promiseOutOuter", layer.utilityLayerScene);
                const meshB = createBox("promiseOutInner", layer.utilityLayerScene);
                meshB.position.x = 4;
                meshA.computeWorldMatrix(true);
                meshB.computeWorldMatrix(true);

                const buttonA = new MeshButton3D(meshA, "buttonA");
                const buttonB = new MeshButton3D(meshB, "buttonB");
                manager.addControl(buttonA);
                manager.addControl(buttonB);

                const pickA = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pickB = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
                const outerPointer = { pointerId: 323, pointerType: "xr" };
                const innerPointer = { pointerId: 324, pointerType: "xr" };
                const xrOwner = { kind: "xr-controller" };
                const xrSession = { kind: "xr-session" };

                const upA = vi.fn();
                const upB = vi.fn();
                buttonA.onPointerUpObservable.add(upA);
                buttonB.onPointerUpObservable.add(upB);

                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);
                scene.simulatePointerMove(pickB, innerPointer);
                scene.simulatePointerDown(pickB, innerPointer);

                let nestedPromise: Promise<number> | undefined;
                layer.onPointerOutObservable.add(
                    (pointerId) => {
                        if (pointerId === outerPointer.pointerId) {
                            nestedPromise = layer.onPointerOutObservable.notifyObserversWithPromise(innerPointer.pointerId);
                        }
                    },
                    -1,
                    true
                );

                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                expect(nestedPromise).toBeDefined();
                expect(upA).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                await nestedPromise;

                expect(upB).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBeUndefined();
                expect(upA).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();
            } finally {
                manager.dispose();
            }
        });

        it("reuses synchronous onPointerOutObservable EventState by depth, clears metadata and marker on unwind, and keeps async state separate", async () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                const mesh = createBox("reuseStateBox", layer.utilityLayerScene);
                const button = new MeshButton3D(mesh, "button");
                manager.addControl(button);
                mesh.computeWorldMatrix(true);

                const pick = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const ptrA = { pointerId: 325, pointerType: "xr" };
                const ptrB = { pointerId: 326, pointerType: "xr" };
                const xrOwner = { kind: "xr-controller" };
                const xrSession = { kind: "xr-session" };
                const up = vi.fn();
                button.onPointerUpObservable.add(up);

                const states: Array<{ id: number; state: unknown; target: unknown; userInfo: unknown; isSimulated: boolean }> = [];
                let triggerNested = true;
                layer.onPointerOutObservable.add(
                    (pointerId, eventState) => {
                        states.push({
                            id: pointerId,
                            state: eventState,
                            target: eventState.target,
                            userInfo: eventState.userInfo,
                            isSimulated: layer._isSimulatedPointerOutEvent(eventState),
                        });
                        if (triggerNested && pointerId === ptrA.pointerId) {
                            triggerNested = false;
                            layer.onPointerOutObservable.notifyObservers(ptrB.pointerId);
                        }
                    },
                    -1,
                    true
                );

                // First pickless simulated out (depth 0) with nested manual out (depth 1)
                scene._inputManager._simulatePointerMove(pick, ptrA, xrOwner, xrSession);
                scene.simulatePointerDown(pick, ptrA);
                scene._inputManager._simulatePointerOut(ptrA.pointerId, xrOwner);

                // Subsequent manual out at depth 0 must reuse the depth-0 state with cleared metadata and marker
                layer.onPointerOutObservable.notifyObservers(ptrA.pointerId);

                // Async Promise notification must use a separate state from the synchronous pool
                await layer.onPointerOutObservable.notifyObserversWithPromise(ptrB.pointerId);

                expect(states).toHaveLength(4);
                const [firstOuter, nestedInner, secondOuter, asyncEntry] = states;
                expect(firstOuter.isSimulated).toBe(true);
                expect(firstOuter.target).toBe(layer);
                expect(nestedInner.state).not.toBe(firstOuter.state);
                expect(nestedInner.isSimulated).toBe(false);
                // Reused depth-0 state with cleared metadata & marker
                expect(secondOuter.state).toBe(firstOuter.state);
                expect(secondOuter.target).toBeUndefined();
                expect(secondOuter.userInfo).toBeUndefined();
                expect(secondOuter.isSimulated).toBe(false);
                expect(up).toHaveBeenCalledTimes(1);
                // Separate async state
                expect(asyncEntry.state).not.toBe(firstOuter.state);
                expect(asyncEntry.state).not.toBe(nestedInner.state);
                expect(asyncEntry.isSimulated).toBe(false);
            } finally {
                manager.dispose();
            }
        });

        it("preserves notifyIfTriggered replay and subclass notifyObservers overrides on a replacement onPointerOutObservable", async () => {
            const manager = new GUI3DManager(scene);
            try {
                const layer = manager.utilityLayer!;
                const meshA = createBox("replayObsOuter", layer.utilityLayerScene);
                const meshB = createBox("replayObsInner", layer.utilityLayerScene);
                const meshC = createBox("replayObsPromise", layer.utilityLayerScene);
                meshB.position.x = 4;
                meshC.position.x = -4;
                meshA.computeWorldMatrix(true);
                meshB.computeWorldMatrix(true);
                meshC.computeWorldMatrix(true);

                const buttonA = new MeshButton3D(meshA, "buttonA");
                const buttonB = new MeshButton3D(meshB, "buttonB");
                const buttonC = new MeshButton3D(meshC, "buttonC");
                manager.addControl(buttonA);
                manager.addControl(buttonB);
                manager.addControl(buttonC);

                const pickA = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pickB = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
                const pickC = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(-4, 0, -5), new Vector3(0, 0, 1), 100))!;
                const outerPointer = { pointerId: 327, pointerType: "xr" };
                const innerPointer = { pointerId: 328, pointerType: "xr" };
                const promisePointer = { pointerId: 329, pointerType: "xr" };
                const xrOwner = { kind: "xr-controller" };
                const xrSession = { kind: "xr-session" };

                const upA = vi.fn();
                const upB = vi.fn();
                const upC = vi.fn();
                buttonA.onPointerUpObservable.add(upA);
                buttonB.onPointerUpObservable.add(upB);
                buttonC.onPointerUpObservable.add(upC);

                // Part 1: plain Observable replacement with notifyIfTriggered = true, listeners before and after exit
                const plainReplay = new Observable<number>(undefined, true);
                for (const obs of layer.onPointerOutObservable.observers) {
                    if (!obs._willBeUnregistered) {
                        plainReplay.observers.push(obs);
                    }
                }
                layer.onPointerOutObservable = plainReplay;
                // Record an older pointer ID first so a missed update would replay the stale ID instead
                plainReplay.notifyObservers(999);

                const preExitHeard: number[] = [];
                let nestedPromise: Promise<number> | undefined;
                plainReplay.add(
                    (pointerId) => {
                        preExitHeard.push(pointerId);
                        if (pointerId === outerPointer.pointerId) {
                            plainReplay.notifyObservers(innerPointer.pointerId);
                            nestedPromise = plainReplay.notifyObserversWithPromise(promisePointer.pointerId);
                        }
                    },
                    -1,
                    true
                );

                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);
                scene.simulatePointerMove(pickB, innerPointer);
                scene.simulatePointerDown(pickB, innerPointer);
                scene.simulatePointerMove(pickC, promisePointer);
                scene.simulatePointerDown(pickC, promisePointer);

                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                expect(preExitHeard).toContain(outerPointer.pointerId);
                expect(upB).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBeUndefined();
                expect(upA).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                await nestedPromise;
                expect(upC).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[promisePointer.pointerId]).toBeUndefined();
                expect(upA).not.toHaveBeenCalled();
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                // A listener added after the pickless exit must replay outerPointer (not stale 999)
                // Note: the nested manual notifyObservers(innerPointer) updated lastNotifiedValue during the outer exit,
                // so also test a clean pickless exit with no nested notification right after.
                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(1);

                const cleanReplay = new Observable<number>(undefined, true);
                cleanReplay.observers.push((manager as any)._pointerOutObserver);
                layer.onPointerOutObservable = cleanReplay;
                cleanReplay.notifyObservers(888);

                const cleanPreExit: number[] = [];
                cleanReplay.add((pointerId) => cleanPreExit.push(pointerId), -1, true);
                expect(cleanPreExit).toEqual([888]);

                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);
                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                expect(cleanPreExit).toEqual([888, outerPointer.pointerId]);
                expect(upA).toHaveBeenCalledTimes(1);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);

                const postExitReplayed: number[] = [];
                cleanReplay.add((pointerId) => postExitReplayed.push(pointerId));
                expect(postExitReplayed).toEqual([outerPointer.pointerId]);

                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(2);

                // Part 2: replacement Observable subclass overriding notifyObservers must have its override called,
                // keep the provenance hook scoped to A even when the override flushes a queued manual out for B before
                // forwarding A, and clear A's mark before returning the pooled EventState so a subsequent manual out
                // for C still releases C's held control.
                const subclassCalls: number[] = [];
                let queuedManualBefore: number | null = innerPointer.pointerId;
                let queuedManualAfter: number | null = promisePointer.pointerId;
                class TrackingObservable extends Observable<number> {
                    public override notifyObservers(eventData: number, mask?: number, target?: any, currentTarget?: any, userInfo?: any): boolean {
                        subclassCalls.push(eventData);
                        if (eventData === outerPointer.pointerId && queuedManualBefore !== null) {
                            const flushedBefore = queuedManualBefore;
                            queuedManualBefore = null;
                            super.notifyObservers(flushedBefore);
                        }
                        const result = super.notifyObservers(eventData, mask, target, currentTarget, userInfo);
                        if (eventData === outerPointer.pointerId && queuedManualAfter !== null) {
                            const flushedAfter = queuedManualAfter;
                            queuedManualAfter = null;
                            super.notifyObservers(flushedAfter);
                        }
                        return result;
                    }
                }
                const customObs = new TrackingObservable();
                customObs._usePerDepthEventState = true;
                let stateForA: unknown = null;
                let stateForC: unknown = null;
                customObs.add((pointerId, state) => {
                    if (pointerId === outerPointer.pointerId) {
                        stateForA = state;
                    } else if (pointerId === promisePointer.pointerId) {
                        stateForC = state;
                    }
                });
                customObs.observers.push((manager as any)._pointerOutObserver);
                layer.onPointerOutObservable = customObs;

                scene._inputManager._simulatePointerMove(pickA, outerPointer, xrOwner, xrSession);
                scene.simulatePointerDown(pickA, outerPointer);
                scene.simulatePointerMove(pickB, innerPointer);
                scene.simulatePointerDown(pickB, innerPointer);
                scene.simulatePointerMove(pickC, promisePointer);
                scene.simulatePointerDown(pickC, promisePointer);

                scene._inputManager._simulatePointerOut(outerPointer.pointerId, xrOwner);

                expect(subclassCalls).toEqual([outerPointer.pointerId]);
                // Manual pre-flush B must release B without consuming A's provenance hook.
                expect(upB).toHaveBeenCalledTimes(2);
                expect((manager as any)._lastControlDown[innerPointer.pointerId]).toBeUndefined();
                // Engine simulated out A must still be marked so GUI3D preserves A's held control.
                expect(upA).toHaveBeenCalledTimes(2);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBe(buttonA);
                // Manual post-flush C must reuse A's exact pooled EventState (now unmarked) and release C.
                expect(stateForA).not.toBeNull();
                expect(stateForC).toBe(stateForA);
                expect(upC).toHaveBeenCalledTimes(2);
                expect((manager as any)._lastControlDown[promisePointer.pointerId]).toBeUndefined();

                scene.simulatePointerUp(pickA, outerPointer);
                expect(upA).toHaveBeenCalledTimes(3);
                expect((manager as any)._lastControlDown[outerPointer.pointerId]).toBeUndefined();
            } finally {
                manager.dispose();
            }
        });

        it("delivers pickless GUI3D pointer-out once so a synchronous replacement move and press onto another control stays intact", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const meshA = createBox("gui3dA", utilityLayerScene);
            const meshB = createBox("gui3dB", utilityLayerScene);
            meshB.position.x = 4;
            meshA.computeWorldMatrix(true);
            meshB.computeWorldMatrix(true);

            const buttonA = new MeshButton3D(meshA, "buttonA");
            const buttonB = new MeshButton3D(meshB, "buttonB");
            manager.addControl(buttonA);
            manager.addControl(buttonB);

            const onA = utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            const onB = utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
            expect(onA.pickedMesh).toBe(meshA);
            expect(onB.pickedMesh).toBe(meshB);

            const ptr = { pointerId: 315, pointerType: "xr" };
            const xrOwner = { kind: "xr-controller" };
            const xrSession = { kind: "xr-session" };

            let aOutCount = 0;
            let bOutCount = 0;
            let bClickCount = 0;
            buttonA.onPointerOutObservable.add(() => {
                aOutCount++;
                // Synchronously re-enter and press buttonB with the same pointerId during buttonA's pointer-out
                scene.simulatePointerMove(onB, ptr);
                scene.simulatePointerDown(onB, ptr);
            });
            buttonB.onPointerOutObservable.add(() => bOutCount++);
            buttonB.onPointerClickObservable.add(() => bClickCount++);

            scene._inputManager._simulatePointerMove(onA, ptr, xrOwner, xrSession);
            expect((manager as any)._lastControlOver[ptr.pointerId]).toBe(buttonA);

            // Pickless exit must retire buttonA once via UtilityLayerRenderer.onPointerOutObservable and leave buttonB hovered+pressed
            scene._inputManager._simulatePointerOut(ptr.pointerId, xrOwner);
            expect(aOutCount).toBe(1);
            expect(bOutCount).toBe(0);
            expect((manager as any)._lastControlOver[ptr.pointerId]).toBe(buttonB);

            // Completing the click on buttonB succeeds because no duplicate simulated pointer-out tore down its press/hover
            scene.simulatePointerUp(onB, ptr);
            expect(bClickCount).toBe(1);

            manager.dispose();
        });

        it("tracks hover ownership for fullscreen 2D ADT moves that block main-scene pointer observables", () => {
            const adt = AdvancedDynamicTexture.CreateFullscreenUI("fullscreenAdt", true, scene);
            const size = adt.getSize();
            adt.rootContainer._currentMeasure.copyFromFloats(0, 0, size.width, size.height);
            const button = Button.CreateSimpleButton("fsBtn", "FS");
            button.isPointerBlocker = true;
            adt.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, size.width, size.height);

            const events: string[] = [];
            button.onPointerEnterObservable.add(() => events.push("enter"));
            button.onPointerOutObservable.add(() => events.push("out"));

            const xrOwner = { kind: "xr-controller" };
            const xrSession = { kind: "xr-session" };
            const emptyPick = new PickingInfo();

            // 1. XR hovers a pointer-blocking 2D fullscreen button (skipOnPointerObservable = true): XR retirement still clears hover
            scene._inputManager._simulatePointerMove(emptyPick, { pointerId: 320, pointerType: "xr", clientX: 10, clientY: 10 }, xrOwner, xrSession);
            expect(events).toEqual(["enter"]);
            expect(scene._inputManager._isHoverOwnedBy(320, xrOwner)).toBe(true);

            scene._inputManager._simulatePointerOut(320, xrOwner);
            expect(events).toEqual(["enter", "out"]);

            // 2. App takes over the same pointer id on the pointer-blocking 2D button: XR retirement must not clear app's hover
            scene._inputManager._simulatePointerMove(emptyPick, { pointerId: 321, pointerType: "xr", clientX: 10, clientY: 10 }, xrOwner, xrSession);
            scene.simulatePointerMove(emptyPick, { pointerId: 321, pointerType: "mouse", clientX: 10, clientY: 10 });
            expect(scene._inputManager._isHoverOwnedBy(321, xrOwner)).toBe(false);
            scene._inputManager._simulatePointerOut(321, xrOwner);
            expect((adt as any)._lastControlOver[321]).toBe(button);

            // 3. Nested same-ID replacement app move inside the blocking button's move listener: outer XR dispatch must NOT reclaim ownership
            button.onPointerMoveObservable.addOnce(() => {
                scene.simulatePointerMove(emptyPick, { pointerId: 322, pointerType: "mouse", clientX: 10, clientY: 10 });
            });
            scene._inputManager._simulatePointerMove(emptyPick, { pointerId: 322, pointerType: "xr", clientX: 10, clientY: 10 }, xrOwner, xrSession);
            expect(scene._inputManager._isHoverOwnedBy(322, xrOwner)).toBe(false);
            scene._inputManager._simulatePointerOut(322, xrOwner);
            expect((adt as any)._lastControlOver[322]).toBe(button);

            adt.dispose();
        });

        it("clears GUI3D hover on pickless XR exit even when an inserted-first public onPointerOutObservable listener skips or throws", () => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;
            const mesh = createBox("gui3dPublicGuard", utilityLayerScene);
            mesh.computeWorldMatrix(true);
            const button = new MeshButton3D(mesh, "guardBtn");
            manager.addControl(button);

            const ray = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            const mainMissOnButton = scene.pickWithRay(ray)!;
            const xrOwner = { kind: "xr-controller" };
            const xrSession = { kind: "xr-session" };
            let outCount = 0;
            button.onPointerOutObservable.add(() => outCount++);

            // 1. Inserted-first public listener sets skipNextObservers = true
            const skipObs = utilityLayer.onPointerOutObservable.add(
                (_id, state) => {
                    state.skipNextObservers = true;
                },
                -1,
                true
            );
            scene._inputManager._simulatePointerMove(mainMissOnButton, { pointerId: 325, pointerType: "xr" }, xrOwner, xrSession);
            expect((manager as any)._lastControlOver[325]).toBe(button);
            scene._inputManager._simulatePointerOut(325, xrOwner);
            expect(outCount).toBe(1);
            expect((manager as any)._lastControlOver[325]).toBeUndefined();
            utilityLayer.onPointerOutObservable.remove(skipObs);

            // 2. Inserted-first public listener throws
            const boom = new Error("public layer out boom");
            const throwObs = utilityLayer.onPointerOutObservable.add(
                () => {
                    throw boom;
                },
                -1,
                true
            );
            scene._inputManager._simulatePointerMove(mainMissOnButton, { pointerId: 326, pointerType: "xr" }, xrOwner, xrSession);
            expect((manager as any)._lastControlOver[326]).toBe(button);
            expect(() => scene._inputManager._simulatePointerOut(326, xrOwner)).toThrow(boom);
            expect(outCount).toBe(2);
            expect((manager as any)._lastControlOver[326]).toBeUndefined();
            utilityLayer.onPointerOutObservable.remove(throwObs);

            manager.dispose();
        });

        it.each([
            { label: "strictly closer main-scene hit caps the ray before utility repick", mainZ: -2, buttonZ: 0, expectEntered: false },
            { label: "equal-distance main-scene hit reaches the depth-tested fallback utility hit", mainZ: -2, buttonZ: -2, expectEntered: true },
        ])("handles GUI3D hover through far-selection frame and detach when a $label", async ({ mainZ, buttonZ, expectEntered }) => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;
            const buttonMesh = createBox("occludedGui3dBtn", utilityLayerScene);
            buttonMesh.position.z = buttonZ;
            buttonMesh.computeWorldMatrix(true);
            const button = new MeshButton3D(buttonMesh, "occludedBtn");
            manager.addControl(button);

            const mainBox = createBox("closerMainBox", scene);
            mainBox.position.z = mainZ;
            mainBox.computeWorldMatrix(true);

            const events: string[] = [];
            button.onPointerEnterObservable.add(() => events.push("enter"));
            button.onPointerOutObservable.add(() => events.push("out"));
            button.onPointerUpObservable.add(() => events.push("up"));
            button.onPointerClickObservable.add(() => events.push("click"));

            const { end } = await startSession();
            const controllerPointer = new TransformNode("farOccludedPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "far-occluded-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                customUtilityLayerScene: utilityLayerScene,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["far-occluded-input"].id;

            frame();
            expect(events).toEqual(expectEntered ? ["enter"] : []);
            expect(manager._lastControlOver[pointerId]).toBe(expectEntered ? button : undefined);

            far.detach();
            end();

            expect(events).toEqual(expectEntered ? ["enter", "out"] : []);
            expect(manager._lastControlOver[pointerId]).toBeUndefined();
            expect(Object.keys(manager._lastControlOver)).toEqual([]);
            expect((utilityLayer as any)._forwardedHoverPointers.size).toBe(0);
            expect((utilityLayerScene._inputManager as any)._simulatedHovers.size).toBe(0);
            expect((scene._inputManager as any)._simulatedHovers.size).toBe(0);

            far.dispose();
            mainBox.dispose();
            manager.dispose();
        });

        it("retires a mesh-bound 2D ADT on a hit-only overlay layer across far-selection hit -> miss -> detach without a press", async () => {
            const overlay = new UtilityLayerRenderer(scene);
            overlay.onlyCheckPointerDownEvents = false;
            overlay.pickUtilitySceneFirst = true;
            const overlayMesh = createBox("overlayAdtMesh", overlay.utilityLayerScene);
            overlayMesh.computeWorldMatrix(true);
            const adt = AdvancedDynamicTexture.CreateForMesh(overlayMesh, 128, 128, true);
            adt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
            const button = Button.CreateSimpleButton("overlayBtn", "Overlay");
            adt.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, 128, 128);

            const heard = observe2D(button);

            const { end } = await startSession();
            const controllerPointer = new TransformNode("farOverlayPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            let rayX = 0;
            const input = {
                uniqueId: "far-overlay-input",
                inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
                pointer: controllerPointer,
                grip: null,
                motionController: { getComponent: () => null, getMainComponent: () => component },
                onMotionControllerInitObservable: new Observable(),
                onDisposeObservable: new Observable(),
                _onDisposedObservable: new Observable(),
                getWorldPointerRayToRef: (ray: Ray) => {
                    ray.origin.set(rayX, 0, -5);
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                customUtilityLayerScene: overlay.utilityLayerScene,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["far-overlay-input"].id;

            // Frame 1: far-selection ray hits overlay mesh -> button enters
            rayX = 0;
            frame();
            expect(heard).toEqual(["enter"]);
            expect((adt as any)._lastControlOver[pointerId]).toBe(button);

            // Frame 2: far-selection ray misses both scenes -> button receives one out, no up or click
            rayX = 10;
            frame();
            expect(heard).toEqual(["enter", "out"]);
            expect((adt as any)._lastControlOver[pointerId]).toBeUndefined();

            // Detach without pressing -> no duplicate out, no up, no click, and no hover state remains
            far.detach();
            end();
            expect(heard).toEqual(["enter", "out"]);
            expect((adt as any)._lastControlOver[pointerId]).toBeUndefined();
            expect((overlay as any)._forwardedHoverPointers.size).toBe(0);
            expect((overlay.utilityLayerScene._inputManager as any)._simulatedHovers.size).toBe(0);
            expect((scene._inputManager as any)._simulatedHovers.size).toBe(0);

            far.dispose();
            adt.dispose();
            overlay.dispose();
        });

        it("tracks hover ownership for a pointer-blocking fullscreen 2D ADT attached to a utility layer scene", () => {
            const layer = new UtilityLayerRenderer(scene);
            const adt = AdvancedDynamicTexture.CreateFullscreenUI("utilityFsAdt", true, layer.utilityLayerScene);
            const size = adt.getSize();
            adt.rootContainer._currentMeasure.copyFromFloats(0, 0, size.width, size.height);
            const button = Button.CreateSimpleButton("utilFsBtn", "UtilFS");
            button.isPointerBlocker = true;
            adt.addControl(button);
            button._currentMeasure.copyFromFloats(0, 0, size.width, size.height);

            const events: string[] = [];
            button.onPointerEnterObservable.add(() => events.push("enter"));
            button.onPointerOutObservable.add(() => events.push("out"));

            const xrOwner = { kind: "xr-controller" };
            const xrSession = { kind: "xr-session" };
            const emptyPick = new PickingInfo();

            // 1. XR hovers blocking fullscreen ADT on utilityLayerScene: originalScene records ownership and retires hover on XR exit
            scene._inputManager._simulatePointerMove(emptyPick, { pointerId: 330, pointerType: "xr", clientX: 10, clientY: 10 }, xrOwner, xrSession);
            expect(events).toEqual(["enter"]);
            expect(scene._inputManager._isHoverOwnedBy(330, xrOwner)).toBe(true);

            scene._inputManager._simulatePointerOut(330, xrOwner);
            expect(events).toEqual(["enter", "out"]);
            expect((adt as any)._lastControlOver[330]).toBeUndefined();

            // 2. App takes over the same pointer id on the utility-scene fullscreen ADT: XR retirement leaves app hover intact
            scene._inputManager._simulatePointerMove(emptyPick, { pointerId: 331, pointerType: "xr", clientX: 10, clientY: 10 }, xrOwner, xrSession);
            scene.simulatePointerMove(emptyPick, { pointerId: 331, pointerType: "mouse", clientX: 10, clientY: 10 });
            expect(scene._inputManager._isHoverOwnedBy(331, xrOwner)).toBe(false);
            scene._inputManager._simulatePointerOut(331, xrOwner);
            expect((adt as any)._lastControlOver[331]).toBe(button);

            adt.dispose();
            layer.dispose();
        });

        it("retires GUI3D hover on pickless XR detach even when a public onPointerOutObservable listener re-enters onto an ordinary utility mesh", async () => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;

            const buttonMesh = createBox("gui3dReentryBtn", utilityLayerScene);
            buttonMesh.computeWorldMatrix(true);
            const button = new MeshButton3D(buttonMesh, "reentryBtn");
            manager.addControl(button);

            // An ordinary utility-scene mesh with no GUI3D control attached
            const plainUtilityMesh = createBox("plainUtilityMesh", utilityLayerScene);
            plainUtilityMesh.position.x = 4;
            plainUtilityMesh.computeWorldMatrix(true);

            const heard: string[] = [];
            button.onPointerEnterObservable.add(() => heard.push("enter"));
            button.onPointerOutObservable.add(() => heard.push("out"));

            const utilityMoves: unknown[] = [];
            utilityLayerScene.onPointerObservable.add((pi) => {
                if (pi.type === PointerEventTypes.POINTERMOVE) {
                    utilityMoves.push(pi.pickInfo?.pickedMesh ?? null);
                }
            });

            const { end } = await startSession();
            const controllerPointer = new TransformNode("farGui3dReentryPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "far-gui3d-reentry-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["far-gui3d-reentry-input"].id;

            // Hover the GUI3D button through a real tracked far-selection frame
            frame();
            expect(heard).toEqual(["enter"]);
            expect((manager as any)._lastControlOver[pointerId]).toBe(button);

            // Public utilityLayer.onPointerOutObservable listener moves the same pointer ID onto the ordinary utility mesh
            const plainHitRay = new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100);
            const mainMissOnPlainRay = scene.pickWithRay(plainHitRay)!;
            let publicOutCalled = false;
            utilityLayer.onPointerOutObservable.add((id) => {
                publicOutCalled = true;
                scene.simulatePointerMove(mainMissOnPlainRay, { pointerId: id, pointerType: "mouse" });
            });

            // Detach XR controller: GUI3D hover must still retire even though the public out callback re-entered onto plainUtilityMesh
            far.detach();
            end();
            expect(publicOutCalled).toBe(true);
            expect(heard).toEqual(["enter", "out"]);
            expect((manager as any)._lastControlOver[pointerId]).toBeUndefined();
            expect(utilityMoves[utilityMoves.length - 1]).toBe(plainUtilityMesh);

            far.dispose();
            manager.dispose();
        });

        it("retires an old mesh-bound 2D ADT hover on XR detach even when a GUI3D control's out callback re-enters onto a fullscreen ADT, while preserving the fullscreen hover", async () => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;

            const buttonMesh = createBox("gui3dAndMeshAdtBtn", utilityLayerScene);
            buttonMesh.computeWorldMatrix(true);
            const button3d = new MeshButton3D(buttonMesh, "gui3dAndMeshAdtControl");
            manager.addControl(button3d);

            // Mesh-bound 2D ADT sharing the same utility-scene mesh as the GUI3D button
            const meshAdt = AdvancedDynamicTexture.CreateForMesh(buttonMesh, 128, 128, true);
            meshAdt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
            const meshBtn = Button.CreateSimpleButton("meshAdtBtn", "Mesh");
            meshAdt.addControl(meshBtn);
            meshBtn._currentMeasure.copyFromFloats(0, 0, 128, 128);

            // Fullscreen 2D ADT on the same utility layer scene; starts invisible so frame 1 hovers button3d + meshBtn
            const fsAdt = AdvancedDynamicTexture.CreateFullscreenUI("utilityFsReplacement", true, utilityLayerScene);
            const fsSize = fsAdt.getSize();
            fsAdt.rootContainer._currentMeasure.copyFromFloats(0, 0, fsSize.width, fsSize.height);
            const fsBtn = Button.CreateSimpleButton("fsReplacementBtn", "FS");
            fsBtn.isPointerBlocker = true;
            fsBtn.isVisible = false;
            fsAdt.addControl(fsBtn);
            fsBtn._currentMeasure.copyFromFloats(0, 0, fsSize.width, fsSize.height);

            const heard3d: string[] = [];
            button3d.onPointerEnterObservable.add(() => heard3d.push("enter"));
            button3d.onPointerOutObservable.add(() => heard3d.push("out"));
            const heardMesh2d = observe2D(meshBtn);
            const heardFs2d = observe2D(fsBtn);

            const { end } = await startSession();
            const controllerPointer = new TransformNode("farGui3dControlReentryPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "far-gui3d-control-reentry-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                customUtilityLayerScene: utilityLayerScene,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["far-gui3d-control-reentry-input"].id;

            // Frame 1: XR far selection hovers both button3d (GUI3D) and meshBtn (mesh-bound 2D ADT).
            scene.pointerX = 64;
            scene.pointerY = 64;
            frame();
            expect(heard3d).toEqual(["enter"]);
            expect(heardMesh2d).toEqual(["enter"]);
            expect(heardFs2d).toEqual([]);
            expect((manager as any)._lastControlOver[pointerId]).toBe(button3d);
            expect((meshAdt as any)._lastControlOver[pointerId]).toBe(meshBtn);

            // Re-enter from button3d's own out callback onto the fullscreen ADT, restoring the layer's routing marker
            // without reaching meshAdt (because fsBtn is a pointer blocker in utilityLayerScene.onPrePointerObservable).
            let publicLayerOuts = 0;
            utilityLayer.onPointerOutObservable.add(() => {
                publicLayerOuts++;
            });
            button3d.onPointerOutObservable.add(() => {
                fsBtn.isVisible = true;
                scene.simulatePointerMove(new PickingInfo(), { pointerId, pointerType: "mouse", clientX: 64, clientY: 64 });
            });

            // Detach XR controller: assert immediately after far.detach() (before end() can run the session sweep)
            // that the old mesh-bound 2D control received one out and the replacement fullscreen control received none.
            far.detach();
            expect(heard3d).toEqual(["enter", "out"]);
            expect(heardMesh2d).toEqual(["enter", "out"]);
            expect(heardFs2d).toEqual(["enter"]);
            expect((manager as any)._lastControlOver[pointerId]).toBeUndefined();
            expect((meshAdt as any)._lastControlOver[pointerId]).toBeUndefined();
            expect((meshAdt as any)._lastControlOverGeneration[pointerId]).toBeUndefined();
            expect((fsAdt as any)._lastControlOver[pointerId]).toBe(fsBtn);
            expect(publicLayerOuts).toBe(0);

            end();
            expect(heard3d).toEqual(["enter", "out"]);
            expect(heardMesh2d).toEqual(["enter", "out"]);
            expect(heardFs2d).toEqual(["enter"]);
            expect((fsAdt as any)._lastControlOver[pointerId]).toBe(fsBtn);
            expect(publicLayerOuts).toBe(0);

            far.dispose();
            fsAdt.dispose();
            meshAdt.dispose();
            manager.dispose();
        });

        it.each([
            { label: "nested move reaches lower overlay", skipOuter: false, stopNestedAfterHigher: false },
            { label: "nested move reaches lower overlay and skips outer miss", skipOuter: true, stopNestedAfterHigher: false },
            { label: "nested move stops before lower overlay", skipOuter: false, stopNestedAfterHigher: true },
        ])(
            "retires a lower hit-only overlay's mesh-bound ADT hover independently when a reentrant miss hits a higher hit-only overlay ($label)",
            async ({ skipOuter, stopNestedAfterHigher }) => {
                const lowerOverlay = new UtilityLayerRenderer(scene, true, true);
                lowerOverlay.onlyCheckPointerDownEvents = false;
                lowerOverlay.pickUtilitySceneFirst = true;
                const lowerMesh = createBox("lowerOverlayAdtMesh", lowerOverlay.utilityLayerScene);
                lowerMesh.computeWorldMatrix(true);
                const lowerAdt = AdvancedDynamicTexture.CreateForMesh(lowerMesh, 128, 128, true);
                lowerAdt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
                const lowerBtn = Button.CreateSimpleButton("lowerOverlayBtn", "Lower");
                lowerAdt.addControl(lowerBtn);
                lowerBtn._currentMeasure.copyFromFloats(0, 0, 128, 128);

                const higherOverlay = new UtilityLayerRenderer(scene, true, true);
                higherOverlay.onlyCheckPointerDownEvents = false;
                higherOverlay.pickUtilitySceneFirst = true;
                const higherMesh = createBox("higherOverlayAdtMesh", higherOverlay.utilityLayerScene);
                higherMesh.position.x = 4;
                higherMesh.computeWorldMatrix(true);
                const higherAdt = AdvancedDynamicTexture.CreateForMesh(higherMesh, 128, 128, true);
                higherAdt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
                const higherBtn = Button.CreateSimpleButton("higherOverlayBtn", "Higher");
                higherAdt.addControl(higherBtn);
                higherBtn._currentMeasure.copyFromFloats(0, 0, 128, 128);

                const heardLower = observe2D(lowerBtn);
                const heardHigher = observe2D(higherBtn);

                const { end } = await startSession();
                let rayX = 0;
                const controllerPointer = new TransformNode("twoOverlayFarPointer", scene);
                controllerPointer.rotationQuaternion = Quaternion.Identity();
                const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
                const input = {
                    uniqueId: "two-overlay-far-input",
                    inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
                    pointer: controllerPointer,
                    grip: null,
                    motionController: { getComponent: () => null, getMainComponent: () => component },
                    onMotionControllerInitObservable: new Observable(),
                    onDisposeObservable: new Observable(),
                    _onDisposedObservable: new Observable(),
                    getWorldPointerRayToRef: (ray: Ray) => {
                        ray.origin.set(rayX, 0, -5);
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
                const far = new WebXRControllerPointerSelection(sessionManager, {
                    xrInput,
                    customUtilityLayerScene: lowerOverlay.utilityLayerScene,
                    disablePointerUpOnTouchOut: false,
                    forceGazeMode: false,
                    disableScenePointerVectorUpdate: true,
                });
                far.attach();
                const pointerId: number = (far as any)._controllers["two-overlay-far-input"].id;

                // Frame 1: far pointer hovers lowerBtn on the lower hit-only overlay.
                rayX = 0;
                frame();
                expect(heardLower).toEqual(["enter"]);
                expect(heardHigher).toEqual([]);
                expect((lowerAdt as any)._lastControlOver[pointerId]).toBe(lowerBtn);

                // Frame 2: far pointer misses both overlays while a pre-pointer listener replaces the miss with a
                // same-ID move hitting higherBtn on the higher hit-only overlay.
                const higherRay = new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100);
                const mainMissOnHigherRay = scene.pickWithRay(higherRay)!;
                let stopObserver: ReturnType<typeof scene.onPrePointerObservable.add> = null;
                if (stopNestedAfterHigher) {
                    // Place right after higherOverlay (before lowerOverlay) so the nested move stops before lowerOverlay runs.
                    const lowerIdx = scene.onPrePointerObservable.observers.indexOf((lowerOverlay as any)._originalPointerObserver);
                    stopObserver = scene.onPrePointerObservable.add((pi, state) => {
                        if (pi.type === PointerEventTypes.POINTERMOVE && pi.skipOnPointerObservable) {
                            state.skipNextObservers = true;
                        }
                    });
                    if (stopObserver && lowerIdx >= 0) {
                        const arr = scene.onPrePointerObservable.observers;
                        arr.pop();
                        arr.splice(lowerIdx, 0, stopObserver);
                    }
                }
                let triggerOnce = true;
                const reentryObs = scene.onPrePointerObservable.add(
                    (preInfo) => {
                        if (triggerOnce && preInfo.type === PointerEventTypes.POINTERMOVE) {
                            triggerOnce = false;
                            scene.simulatePointerMove(mainMissOnHigherRay, {
                                pointerId: (preInfo.event as IPointerEvent).pointerId,
                                pointerType: "mouse",
                            });
                            if (skipOuter) {
                                preInfo.skipOnPointerObservable = true;
                            }
                        }
                    },
                    undefined,
                    true
                );

                rayX = 10;
                frame();
                scene.onPrePointerObservable.remove(reentryObs);
                if (stopObserver) {
                    scene.onPrePointerObservable.remove(stopObserver);
                }

                // Lower overlay's ADT must have retired with one out; higher overlay's ADT must remain hovered with zero outs.
                expect(heardLower).toEqual(["enter", "out"]);
                expect((lowerAdt as any)._lastControlOver[pointerId]).toBeUndefined();
                expect((lowerOverlay as any)._forwardedHoverPointers.has(pointerId)).toBe(false);
                expect(heardHigher).toEqual(["enter"]);
                expect((higherAdt as any)._lastControlOver[pointerId]).toBe(higherBtn);
                expect((higherOverlay as any)._forwardedHoverPointers.has(pointerId)).toBe(true);

                // Detach must not emit a duplicate out on lowerBtn or disturb higherBtn (assert before session end).
                far.detach();
                expect(heardLower).toEqual(["enter", "out"]);
                expect((lowerAdt as any)._lastControlOver[pointerId]).toBeUndefined();
                expect(heardHigher).toEqual(["enter"]);
                expect((higherAdt as any)._lastControlOver[pointerId]).toBe(higherBtn);

                end();
                expect(heardLower).toEqual(["enter", "out"]);
                expect(heardHigher).toEqual(["enter"]);
                expect((higherAdt as any)._lastControlOver[pointerId]).toBe(higherBtn);

                far.dispose();
                higherAdt.dispose();
                higherOverlay.dispose();
                lowerAdt.dispose();
                lowerOverlay.dispose();
            }
        );

        it("keeps the public utility-layer out guard active when a GUI3D out callback moves the pointer directly onto another utility-scene mesh", async () => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;

            const buttonMesh = createBox("gui3dDirectReentryBtn", utilityLayerScene);
            buttonMesh.computeWorldMatrix(true);
            const button3d = new MeshButton3D(buttonMesh, "gui3dDirectReentryControl");
            manager.addControl(button3d);

            const otherUtilityMesh = createBox("otherUtilitySceneMesh", utilityLayerScene);
            otherUtilityMesh.position.x = 4;
            otherUtilityMesh.computeWorldMatrix(true);
            const otherMeshEvents: string[] = [];
            otherUtilityMesh.actionManager = new ActionManager(utilityLayerScene);
            otherUtilityMesh.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => otherMeshEvents.push("over")));
            otherUtilityMesh.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => otherMeshEvents.push("out")));

            const heard3d: string[] = [];
            button3d.onPointerEnterObservable.add(() => heard3d.push("enter"));
            button3d.onPointerOutObservable.add(() => heard3d.push("out"));

            const { end } = await startSession();
            const controllerPointer = new TransformNode("farGui3dDirectReentryPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "far-gui3d-direct-reentry-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                customUtilityLayerScene: utilityLayerScene,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["far-gui3d-direct-reentry-input"].id;

            // Frame 1: XR far selection hovers button3d.
            frame();
            expect(heard3d).toEqual(["enter"]);
            expect((manager as any)._lastControlOver[pointerId]).toBe(button3d);

            let publicLayerOuts = 0;
            utilityLayer.onPointerOutObservable.add(() => {
                publicLayerOuts++;
            });

            // GUI3D button's out callback moves the same pointer directly onto otherUtilityMesh via utilityLayerScene.simulatePointerMove
            // (setting neither _lastPointerEvents nor _forwardedHoverPointers on utilityLayer).
            const otherPick = utilityLayerScene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
            expect(otherPick.pickedMesh).toBe(otherUtilityMesh);
            button3d.onPointerOutObservable.add(() => {
                utilityLayerScene.simulatePointerMove(otherPick, { pointerId, pointerType: "mouse" });
            });

            // Detach XR controller: assert immediately before end() that otherUtilityMesh stays hovered and no public layer out fires.
            far.detach();
            expect(heard3d).toEqual(["enter", "out"]);
            expect((manager as any)._lastControlOver[pointerId]).toBeUndefined();
            expect(otherMeshEvents).toEqual(["over"]);
            expect(utilityLayerScene._inputManager.getMeshUnderPointerByPointerId(pointerId)).toBe(otherUtilityMesh);
            expect(publicLayerOuts).toBe(0);

            end();
            expect(otherMeshEvents).toEqual(["over"]);
            expect(utilityLayerScene._inputManager.getMeshUnderPointerByPointerId(pointerId)).toBe(otherUtilityMesh);
            expect(publicLayerOuts).toBe(0);

            far.dispose();
            manager.dispose();
        });

        it("preserves a lower overlay's replacement hover when its utility-scene pre-pointer observer reenters after an upper overlay consumed the outer move", async () => {
            const lowerOverlay = new UtilityLayerRenderer(scene, true, true);
            lowerOverlay.onlyCheckPointerDownEvents = false;
            lowerOverlay.pickUtilitySceneFirst = true;
            const lowerMesh = createBox("lowerPreReentryMesh", lowerOverlay.utilityLayerScene);
            lowerMesh.computeWorldMatrix(true);
            const lowerAdt = AdvancedDynamicTexture.CreateForMesh(lowerMesh, 128, 128, true);
            lowerAdt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
            const lowerBtn = Button.CreateSimpleButton("lowerPreReentryBtn", "Lower");
            lowerAdt.addControl(lowerBtn);
            lowerBtn._currentMeasure.copyFromFloats(0, 0, 128, 128);

            const higherOverlay = new UtilityLayerRenderer(scene, true, true);
            higherOverlay.onlyCheckPointerDownEvents = false;
            higherOverlay.pickUtilitySceneFirst = true;
            const higherMesh = createBox("higherPreReentryMesh", higherOverlay.utilityLayerScene);
            higherMesh.position.x = 4;
            higherMesh.computeWorldMatrix(true);
            const higherAdt = AdvancedDynamicTexture.CreateForMesh(higherMesh, 128, 128, true);
            higherAdt.rootContainer._currentMeasure.copyFromFloats(0, 0, 128, 128);
            const higherBtn = Button.CreateSimpleButton("higherPreReentryBtn", "Higher");
            higherAdt.addControl(higherBtn);
            higherBtn._currentMeasure.copyFromFloats(0, 0, 128, 128);

            const heardLower = observe2D(lowerBtn);
            const heardHigher = observe2D(higherBtn);

            const { end } = await startSession();
            const controllerPointer = new TransformNode("lowerPreReentryPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "lower-pre-reentry-input",
                inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
                pointer: controllerPointer,
                grip: null,
                motionController: { getComponent: () => null, getMainComponent: () => component },
                onMotionControllerInitObservable: new Observable(),
                onDisposeObservable: new Observable(),
                _onDisposedObservable: new Observable(),
                getWorldPointerRayToRef: (ray: Ray) => {
                    ray.origin.set(4, 0, -5);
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                customUtilityLayerScene: higherOverlay.utilityLayerScene,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["lower-pre-reentry-input"].id;

            // When higherOverlay consumes the outer move, lowerOverlay's utility-scene pre-pointer observer
            // synchronously sends a same-ID replacement move hitting lowerMesh on lowerOverlay.
            const lowerRay = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            const mainMissOnLowerRay = scene.pickWithRay(lowerRay)!;
            let triggerOnce = true;
            const lowerPreObs = lowerOverlay.utilityLayerScene.onPrePointerObservable.add((preInfo) => {
                if (triggerOnce && preInfo.type === PointerEventTypes.POINTERMOVE && preInfo.skipOnPointerObservable) {
                    triggerOnce = false;
                    scene.simulatePointerMove(mainMissOnLowerRay, {
                        pointerId: (preInfo.event as IPointerEvent).pointerId,
                        pointerType: "mouse",
                    });
                }
            });

            frame();
            lowerOverlay.utilityLayerScene.onPrePointerObservable.remove(lowerPreObs);

            // Resuming the outer move on lowerOverlay must not retire the replacement hover it just established.
            expect(triggerOnce).toBe(false);
            expect(heardHigher).toEqual(["enter", "out"]);
            expect((higherAdt as any)._lastControlOver[pointerId]).toBeUndefined();
            expect(heardLower).toEqual(["enter"]);
            expect((lowerAdt as any)._lastControlOver[pointerId]).toBe(lowerBtn);
            expect((lowerOverlay as any)._forwardedHoverPointers.has(pointerId)).toBe(true);

            // Detach must not disturb the replacement hover on lowerOverlay (assert before end()).
            far.detach();
            expect(heardLower).toEqual(["enter"]);
            expect((lowerAdt as any)._lastControlOver[pointerId]).toBe(lowerBtn);
            expect((lowerOverlay as any)._forwardedHoverPointers.has(pointerId)).toBe(true);

            end();
            expect(heardLower).toEqual(["enter"]);
            expect((lowerAdt as any)._lastControlOver[pointerId]).toBe(lowerBtn);

            far.dispose();
            higherAdt.dispose();
            higherOverlay.dispose();
            lowerAdt.dispose();
            lowerOverlay.dispose();
        });

        it.each([
            { label: "sprite hit suppresses public layer out", spriteX: 0, expectSpriteOver: true, expectedPublicOuts: 0 },
            { label: "true miss still emits public layer out", spriteX: 50, expectSpriteOver: false, expectedPublicOuts: 1 },
        ])("distinguishes a direct utility-scene sprite hit from a true miss during GUI3D pointer-out ($label)", async ({ spriteX, expectSpriteOver, expectedPublicOuts }) => {
            const manager = new GUI3DManager(scene);
            const utilityLayer = manager.utilityLayer!;
            const utilityLayerScene = utilityLayer.utilityLayerScene;

            const buttonMesh = createBox("gui3dSpriteOutBtn", utilityLayerScene);
            buttonMesh.computeWorldMatrix(true);
            const button3d = new MeshButton3D(buttonMesh, "gui3dSpriteOutControl");
            manager.addControl(button3d);

            const spriteManager = new SpriteManager("utilitySpriteMgr", "", 1, 64, utilityLayerScene);
            await vi.waitUntil(() => (spriteManager.spriteRenderer as any)._shadersLoaded === true);
            (utilityLayerScene as any)._registerTransientComponents();
            spriteManager.isPickable = true;
            const sprite = new Sprite("utilitySprite", spriteManager);
            sprite.position.set(spriteX, 0, 0);
            sprite.size = 2;
            sprite.isPickable = true;
            const spriteEvents: string[] = [];
            sprite.actionManager = new ActionManager(utilityLayerScene);
            sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => spriteEvents.push("over")));
            sprite.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => spriteEvents.push("out")));

            const heard3d: string[] = [];
            button3d.onPointerEnterObservable.add(() => heard3d.push("enter"));
            button3d.onPointerOutObservable.add(() => heard3d.push("out"));

            const { end } = await startSession();
            const controllerPointer = new TransformNode("farSpriteOutPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "far-sprite-out-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                customUtilityLayerScene: utilityLayerScene,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["far-sprite-out-input"].id;

            // Place screen pointer at viewport center (over sprite when spriteX === 0, miss when spriteX === 50).
            utilityLayerScene.updateTransformMatrix(true);
            scene.pointerX = 128;
            scene.pointerY = 128;
            utilityLayerScene.pointerX = 128;
            utilityLayerScene.pointerY = 128;
            (utilityLayerScene._inputManager as any)._unTranslatedPointerX = 128;
            (utilityLayerScene._inputManager as any)._unTranslatedPointerY = 128;

            frame();
            expect(heard3d).toEqual(["enter"]);
            expect((manager as any)._lastControlOver[pointerId]).toBe(button3d);

            let publicLayerOuts = 0;
            utilityLayer.onPointerOutObservable.add(() => {
                publicLayerOuts++;
            });

            // Simulate a mesh-miss move on utilityLayerScene so the existing _pointerMoveStage resolves the sprite pick.
            button3d.onPointerOutObservable.add(() => {
                utilityLayerScene.simulatePointerMove(new PickingInfo(), { pointerId, pointerType: "mouse" });
            });

            far.detach();
            expect(heard3d).toEqual(["enter", "out"]);
            expect((manager as any)._lastControlOver[pointerId]).toBeUndefined();
            expect(spriteEvents).toEqual(expectSpriteOver ? ["over"] : []);
            expect(utilityLayerScene.getPointerOverSprite() ?? null).toBe(expectSpriteOver ? sprite : null);
            expect(publicLayerOuts).toBe(expectedPublicOuts);

            end();
            expect(publicLayerOuts).toBe(expectedPublicOuts);

            far.dispose();
            spriteManager.dispose();
            manager.dispose();
        });

        it("does not let a resumed XR move reclaim ownership when onMeshUnderPointerUpdatedObservable hands off the same pointer to another mesh", async () => {
            const meshA = createBox("meshUpdatedHandoffA", scene);
            meshA.computeWorldMatrix(true);
            const heardA: string[] = [];
            meshA.actionManager = new ActionManager(scene);
            meshA.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => heardA.push("over")));
            meshA.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => heardA.push("out")));

            const meshB = createBox("meshUpdatedHandoffB", scene);
            meshB.position.x = 4;
            meshB.computeWorldMatrix(true);
            const heardB: string[] = [];
            meshB.actionManager = new ActionManager(scene);
            meshB.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => heardB.push("over")));
            meshB.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => heardB.push("out")));

            const { end } = await startSession();
            const controllerPointer = new TransformNode("meshUpdatedHandoffPointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "mesh-updated-handoff-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["mesh-updated-handoff-input"].id;

            const pickB = scene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
            expect(pickB.pickedMesh).toBe(meshB);

            let handedOff = false;
            const updatedObs = scene.onMeshUnderPointerUpdatedObservable.add((info) => {
                if (!handedOff && info.pointerId === pointerId && info.mesh === meshA) {
                    handedOff = true;
                    scene.simulatePointerMove(pickB, { pointerId, pointerType: "mouse" });
                }
            });

            frame();
            scene.onMeshUnderPointerUpdatedObservable.remove(updatedObs);

            expect(handedOff).toBe(true);
            expect(heardA).toEqual(["over", "out"]);
            expect(heardB).toEqual(["over"]);
            expect(scene.meshUnderPointer).toBe(meshB);
            expect(scene._inputManager._hasHoverOwner(pointerId)).toBe(false);

            // Detaching the XR pointer selection before session end must not clear the application-owned hover on B.
            far.detach();
            expect(heardA).toEqual(["over", "out"]);
            expect(heardB).toEqual(["over"]);
            expect(scene.meshUnderPointer).toBe(meshB);

            end();
            expect(heardB).toEqual(["over"]);
            expect(scene.meshUnderPointer).toBe(meshB);

            far.dispose();
        });

        it("lets an incoming application move onto B succeed when its pre-pointer callback detaches the old XR owner hovering A", async () => {
            const meshA = createBox("detachDuringAppMoveA", scene);
            meshA.computeWorldMatrix(true);
            const heardA: string[] = [];
            meshA.actionManager = new ActionManager(scene);
            meshA.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => heardA.push("over")));
            meshA.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => heardA.push("out")));

            const meshB = createBox("detachDuringAppMoveB", scene);
            meshB.position.x = 4;
            meshB.computeWorldMatrix(true);
            const heardB: string[] = [];
            meshB.actionManager = new ActionManager(scene);
            meshB.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => heardB.push("over")));
            meshB.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => heardB.push("out")));

            const { end } = await startSession();
            const controllerPointer = new TransformNode("detachDuringAppMovePointer", scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: "detach-during-app-move-input",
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
            const far = new WebXRControllerPointerSelection(sessionManager, {
                xrInput,
                disablePointerUpOnTouchOut: false,
                forceGazeMode: false,
                disableScenePointerVectorUpdate: true,
            });
            far.attach();
            const pointerId: number = (far as any)._controllers["detach-during-app-move-input"].id;

            // Tracked frame establishes XR hover on A.
            frame();
            expect(heardA).toEqual(["over"]);
            expect(heardB).toEqual([]);
            expect(scene.meshUnderPointer).toBe(meshA);

            const pickB = scene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
            expect(pickB.pickedMesh).toBe(meshB);

            // Detaching `far` from the pre-pointer callback of a same-ID application move onto B must retire A once
            // without suppressing the incoming application move onto B.
            let detached = false;
            const preObs = scene.onPrePointerObservable.add((pi) => {
                if (!detached && pi.type === PointerEventTypes.POINTERMOVE && (pi.event as IPointerEvent).pointerId === pointerId) {
                    detached = true;
                    far.detach();
                }
            });

            scene.simulatePointerMove(pickB, { pointerId, pointerType: "mouse" });
            scene.onPrePointerObservable.remove(preObs);

            expect(detached).toBe(true);
            expect(heardA).toEqual(["over", "out"]);
            expect(heardB).toEqual(["over"]);
            expect(scene.meshUnderPointer).toBe(meshB);
            expect(scene._inputManager._hasHoverOwner(pointerId)).toBe(false);

            end();
            expect(heardA).toEqual(["over", "out"]);
            expect(heardB).toEqual(["over"]);
            expect(scene.meshUnderPointer).toBe(meshB);

            far.dispose();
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
});
