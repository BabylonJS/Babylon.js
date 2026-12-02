/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { type PickingInfo } from "core/Collisions/pickingInfo";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { PointerEventTypes, PointerInfo } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection, WebXRSessionManager } from "core/XR";
import { AdvancedDynamicTexture } from "gui/2D/advancedDynamicTexture";
import { Button } from "gui/2D/controls/button";
import { type Control } from "gui/2D/controls/control";
import { VirtualKeyboard } from "gui/2D/controls/virtualKeyboard";
import { type Control3D } from "gui/3D/controls/control3D";
import { MeshButton3D } from "gui/3D/controls/meshButton3D";
import { TouchMeshButton3D } from "gui/3D/controls/touchMeshButton3D";
import { GUI3DManager } from "gui/3D/gui3DManager";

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

/** How a press that is held on a control ends. */
type Ending = "the trigger is released" | "the XR session ends" | "the feature is detached during the session" | "XR is disposed";
const endings: Array<[Ending, { click: boolean }]> = [
    ["the trigger is released", { click: true }],
    ["the XR session ends", { click: false }],
    ["the feature is detached during the session", { click: false }],
    ["XR is disposed", { click: false }],
];

describe("GUI controls and a canceled XR press", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        // The utility layer picks with the main scene's camera.
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        vi.restoreAllMocks();
    });

    /**
     * An XR session with pointer selection and one controller whose ray runs along +z from z = -5, through the origin.
     * Its trigger is a gamepad button; input arrives the way the runtime delivers it, inside the XR frame loop.
     */
    async function enterXR() {
        const sessionManager = new WebXRSessionManager(scene);
        let endListener: (() => void) | undefined;
        const session = {
            addEventListener: (type: string, listener: any) => {
                if (type === "end") {
                    endListener = listener;
                }
            },
            removeEventListener: () => {},
            // A runtime delivers the end event later, not from inside end().
            end: vi.fn(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
                endListener?.();
            }),
        };
        (sessionManager as any)._xrNavigator = { xr: { requestSession: vi.fn().mockResolvedValue(session) } };
        await sessionManager.initializeSessionAsync("immersive-vr", {});

        const xrInput = { controllers: [] as any[], xrCamera: {}, onControllerAddedObservable: new Observable<any>(), onControllerRemovedObservable: new Observable<any>() } as any;
        const feature = new WebXRControllerPointerSelection(sessionManager, {
            xrInput,
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
            disableScenePointerVectorUpdate: true,
        });
        feature.attach();

        const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
        const pointer = new TransformNode("pointer", scene);
        pointer.position.z = -5;
        const controller = {
            uniqueId: "controller",
            inputSource: { handedness: "right", targetRayMode: "tracked-pointer", gamepad: {} },
            pointer,
            grip: null,
            motionController: { getComponent: () => null, getMainComponent: () => component },
            onMotionControllerInitObservable: new Observable(),
            onDisposeObservable: new Observable(),
            getWorldPointerRayToRef: (ray: Ray) => {
                ray.origin.set(0, 0, -5);
                ray.direction.set(0, 0, 1);
            },
        } as any;
        xrInput.controllers.push(controller);
        xrInput.onControllerAddedObservable.notifyObservers(controller);

        const inFrameLoop = (callback: () => void) => {
            sessionManager.inXRFrameLoop = true;
            try {
                callback();
            } finally {
                sessionManager.inXRFrameLoop = false;
            }
        };
        const frame = () => inFrameLoop(() => sessionManager.onXRFrameObservable.notifyObservers({} as XRFrame));
        const trigger = (pressed: boolean) =>
            inFrameLoop(() => {
                component.changes = { pressed: { current: pressed, previous: !pressed } };
                component.onButtonStateChangedObservable.notifyObservers(component);
            });
        const end = async (ending: Ending) => {
            switch (ending) {
                case "the trigger is released":
                    return trigger(false);
                case "the XR session ends":
                    // As the features manager does.
                    sessionManager.onXRSessionEnded.add(() => feature.detach());
                    return endListener!();
                case "the feature is detached during the session":
                    feature.detach();
                    return frame();
                case "XR is disposed":
                    sessionManager.dispose();
                    await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
            }
        };
        const pick = (): PickingInfo => (feature as any)._controllers["controller"].pick;
        return { frame, trigger, end, pick };
    }

    /** Counts a 3D control's pointer notifications. */
    function observe3D(control: Control3D) {
        const counts = { down: 0, up: 0, click: 0 };
        control.onPointerDownObservable.add(() => counts.down++);
        control.onPointerUpObservable.add(() => counts.up++);
        control.onPointerClickObservable.add(() => counts.click++);
        return counts;
    }

    describe("GUI3D", () => {
        let manager: GUI3DManager;
        let buttonMesh: Mesh;

        beforeEach(() => {
            manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            buttonMesh = MeshBuilder.CreateBox("button", { size: 1 }, utilityLayerScene);
            // With a material, a pick hits a triangle and has a picked point.
            buttonMesh.material = new StandardMaterial("buttonMaterial", utilityLayerScene);
        });

        afterEach(() => {
            manager.dispose();
        });

        it.each(endings)("a button held by an XR trigger hears the pointer up when %s, and a click only if the trigger was released", async (ending, expected) => {
            const button = new MeshButton3D(buttonMesh, "button");
            manager.addControl(button);
            const counts = observe3D(button);
            const xr = await enterXR();

            // The pointer moves onto the button, then the trigger is pressed.
            xr.frame();
            expect(xr.pick().pickedMesh).toBe(buttonMesh);
            xr.frame();
            xr.trigger(true);
            expect(counts).toEqual({ down: 1, up: 0, click: 0 });

            await xr.end(ending);

            expect(counts).toEqual({ down: 1, up: 1, click: expected.click ? 1 : 0 });
            // The button is released for the manager too: nothing is left to release later.
            expect(Object.keys(manager._lastControlDown)).toEqual([]);
        });

        it.each(endings)("a toggle button held by an XR trigger toggles when %s only if the trigger was released", async (ending, expected) => {
            // A touch button only takes a press from in front of it: turn its front to the controller.
            buttonMesh.rotation.y = Math.PI;
            buttonMesh.computeWorldMatrix(true);
            const button = new TouchMeshButton3D(buttonMesh, "toggle");
            manager.addControl(button);
            button.isToggleButton = true;
            const counts = observe3D(button);
            const xr = await enterXR();

            xr.frame();
            xr.frame();
            xr.trigger(true);
            expect(counts.down).toBe(1);

            await xr.end(ending);

            expect(counts.up).toBe(1);
            expect(counts.click).toBe(expected.click ? 1 : 0);
            expect(button.isToggled).toBe(expected.click);
        });

        it.each(endings)("a button the pointer left while held is released without a click when %s", async (ending) => {
            const button = new MeshButton3D(buttonMesh, "button");
            manager.addControl(button);
            const counts = observe3D(button);
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);

            // The button moves out of the ray while the trigger is held.
            buttonMesh.position.x = 10;
            buttonMesh.computeWorldMatrix(true);
            xr.frame();
            xr.frame();
            await xr.end(ending);

            expect(counts.click).toBe(0);
            expect(counts.up).toBe(1);
            expect(Object.keys(manager._lastControlDown)).toEqual([]);
        });
    });

    describe("2D GUI on a mesh", () => {
        let plane: Mesh;
        let texture: AdvancedDynamicTexture;

        /** Gives a control the whole texture without rendering it. */
        function fill(control: Control) {
            control._currentMeasure.copyFromFloats(0, 0, 1024, 1024);
        }

        function observe2D(control: Control) {
            const counts = { down: 0, up: 0, click: 0 };
            control.onPointerDownObservable.add(() => counts.down++);
            control.onPointerUpObservable.add(() => counts.up++);
            control.onPointerClickObservable.add(() => counts.click++);
            return counts;
        }

        beforeEach(() => {
            plane = MeshBuilder.CreatePlane("plane", { size: 2 }, scene);
            plane.computeWorldMatrix(true);
            texture = new AdvancedDynamicTexture("gui", 1024, 1024, scene);
            texture.attachToMesh(plane);
            fill(texture.rootContainer);
        });

        afterEach(() => {
            texture.dispose();
        });

        it.each(endings)("a button held by an XR trigger hears the pointer up when %s, and a click only if the trigger was released", async (ending, expected) => {
            const button = new Button("button");
            texture.addControl(button);
            fill(button);
            const counts = observe2D(button);
            const xr = await enterXR();

            xr.frame();
            expect(xr.pick().pickedMesh).toBe(plane);
            xr.frame();
            xr.trigger(true);
            expect(counts).toEqual({ down: 1, up: 0, click: 0 });

            await xr.end(ending);

            expect(counts).toEqual({ down: 1, up: 1, click: expected.click ? 1 : 0 });
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
        });

        it.each([
            ["canceled", true],
            ["completed", false],
        ])("with clicks on taps, a %s press is released on its pointer up if no tap will follow it", (_, canceled) => {
            texture.usePointerTapForClickEvent = true;
            const button = new Button("button");
            texture.addControl(button);
            const counts = observe2D(button);
            const info = (type: number, pressCanceled = false) => new PointerInfo(type, { pointerId: 7, _pressCanceled: pressCanceled } as IPointerEvent, null);

            button._processObservables(PointerEventTypes.POINTERDOWN, 1, 1, info(PointerEventTypes.POINTERDOWN), 7, 0);
            expect(texture._lastControlDown[7]).toBe(button);
            button._processObservables(PointerEventTypes.POINTERUP, 1, 1, info(PointerEventTypes.POINTERUP, canceled), 7, 0);

            // A completed press waits for its tap, which clicks; a canceled press has none coming.
            expect(texture._lastControlDown[7]).toBe(canceled ? undefined : button);
            expect(counts.click).toBe(0);
            button._processObservables(PointerEventTypes.POINTERTAP, 1, 1, info(PointerEventTypes.POINTERTAP), 7, 0);
            expect(counts.click).toBe(canceled ? 0 : 1);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
        });

        it.each(endings)("a button held by an XR trigger after the pointer left the mesh is released without a click when %s", async (ending) => {
            const button = new Button("button");
            texture.addControl(button);
            fill(button);
            const counts = observe2D(button);
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);

            // The mesh moves out of the ray while the trigger is held. The pointer never left the button itself.
            plane.position.x = 10;
            plane.computeWorldMatrix(true);
            vi.spyOn(button, "_onPointerOut").mockImplementation(() => {});
            xr.frame();
            xr.frame();
            const clicksBefore = counts.click;
            await xr.end(ending);

            // A release off the mesh clicked a button the pointer had not left before this change too; a cancel never does.
            expect(counts.click - clicksBefore).toBe(ending === "the trigger is released" ? 1 : 0);
            expect(counts.up).toBe(1);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
        });

        it.each(endings)("a virtual keyboard key held by an XR trigger types when %s only if the trigger was released", async (ending, expected) => {
            const keyboard = new VirtualKeyboard("keyboard");
            texture.addControl(keyboard);
            keyboard.addKeysRow(["a"]);
            const typed: string[] = [];
            keyboard.onKeyPressObservable.add((key) => typed.push(key));
            // The row and its key fill the texture.
            fill(keyboard);
            for (const row of keyboard.children) {
                fill(row);
                for (const key of (row as any).children as Control[]) {
                    fill(key);
                }
            }
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);

            await xr.end(ending);

            expect(typed).toEqual(expected.click ? ["a"] : []);
        });
    });
});
