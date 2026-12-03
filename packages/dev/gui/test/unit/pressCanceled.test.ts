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
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { AdvancedDynamicTexture } from "gui/2D/advancedDynamicTexture";
import { Button } from "gui/2D/controls/button";
import { type Control } from "gui/2D/controls/control";
import { MeshButton3D } from "gui/3D/controls/meshButton3D";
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
    });
});
