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
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SceneLoader } from "core/Loading/sceneLoader";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection, WebXRNearInteraction, WebXRSessionManager } from "core/XR";
import { AdvancedDynamicTexture } from "gui/2D/advancedDynamicTexture";
import { Button } from "gui/2D/controls/button";
import { ColorPicker } from "gui/2D/controls/colorpicker";
import { InputText } from "gui/2D/controls/inputText";
import { type Control } from "gui/2D/controls/control";
import { Slider } from "gui/2D/controls/sliders/slider";
import { ToggleButton } from "gui/2D/controls/toggleButton";
import { VirtualKeyboard } from "gui/2D/controls/virtualKeyboard";
import { type Control3D } from "gui/3D/controls/control3D";
import { HolographicButton } from "gui/3D/controls/holographicButton";
import { MeshButton3D } from "gui/3D/controls/meshButton3D";
import { type TouchButton3D } from "gui/3D/controls/touchButton3D";
import { TouchHolographicButton } from "gui/3D/controls/touchHolographicButton";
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
        // An application's frame observer, added before the controller arrives: it runs after the feature picked for the
        // frame and before the controller's pointer move.
        let duringFrame: (() => void) | undefined;
        sessionManager.onXRFrameObservable.add(() => {
            const callback = duringFrame;
            duringFrame = undefined;
            callback?.();
        });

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
            _onDisposedObservable: new Observable(),
            getWorldPointerRayToRef: (ray: Ray) => {
                ray.origin.set(0, 0, -5);
                ray.direction.set(0, 0, 1);
                ray.length = 1000;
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
        /**
         * Ends the press from inside a frame, after the frame's pick and before its pointer move: the press ends with a
         * pick that no move announced.
         * @param ending how the press ends
         */
        const endDuringFrame = async (ending: Exclude<Ending, "the trigger is released">) => {
            let pickAtTheEnd: PickingInfo | undefined;
            duringFrame = () => {
                pickAtTheEnd = pick();
                switch (ending) {
                    case "the XR session ends":
                        sessionManager.onXRSessionEnded.add(() => feature.detach());
                        return endListener!();
                    case "the feature is detached during the session":
                        return feature.detach();
                    case "XR is disposed":
                        sessionManager.dispose();
                }
            };
            frame();
            if (ending === "XR is disposed") {
                await vi.waitFor(() => expect(sessionManager.inXRSession).toBe(false));
            }
            return pickAtTheEnd!;
        };
        return { frame, trigger, end, endDuringFrame, pick, sessionManager, xrInput, feature, controller };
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

    /**
     * The far pointer hovers button A, unpressed, and near interaction takes the input over (its own pointer id). What the far
     * pointer hovered hears that it left, before near interaction's events: A is not left lit, also when near interaction's
     * pointer lands on A itself. When the fingertip leaves, what near interaction's pointer hovered hears that it left too.
     */
    describe("GUI3D hover when near interaction takes the input over", () => {
        let manager: GUI3DManager;

        beforeEach(() => {
            manager = new GUI3DManager(scene);
        });

        afterEach(() => {
            manager.dispose();
        });

        function createButton(name: string, x: number) {
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            const mesh = MeshBuilder.CreateBox(name, { size: 1 }, utilityLayerScene);
            mesh.material = new StandardMaterial(name, utilityLayerScene);
            mesh.position.x = x;
            mesh.computeWorldMatrix(true);
            const button = new MeshButton3D(mesh, name);
            manager.addControl(button);
            const heard: string[] = [];
            button.onPointerEnterObservable.add(() => heard.push("enter"));
            button.onPointerOutObservable.add(() => heard.push("out"));
            button.onPointerClickObservable.add(() => heard.push("click"));
            return { mesh, button, heard };
        }

        it.each([
            ["another button", "B"],
            ["the button the far pointer hovered", "A"],
        ] as const)("near interaction's pointer lands on %s: the far pointer's hover of A ends first, and every hover ends when the fingertip leaves", async (_, landing) => {
            const a = createButton("A", 0);
            const b = createButton("B", 3);
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            expect(xr.pick().pickedMesh).toBe(a.mesh);
            expect(a.heard).toEqual(["enter"]);

            // A motion controller's interaction point is in front of its pointer
            xr.controller.pointer.rotationQuaternion = Quaternion.Identity();
            const near = new WebXRNearInteraction(xr.sessionManager, {
                xrInput: xr.xrInput,
                farInteractionFeature: xr.feature,
                useUtilityLayer: true,
                customUtilityLayerScene: manager.utilityLayer!.utilityLayerScene,
            });
            near.attach();
            const nearData = (near as any)._controllers["controller"];
            nearData.touchCollisionMesh.isPickable = false;
            const landingMesh = landing === "A" ? a.mesh : b.mesh;
            let reach = true;
            vi.spyOn(near as any, "_pickWithSphere").mockImplementation((...args: unknown[]) => {
                // A hover of the landing button, in the utility layer only
                if (!reach || args[2] !== manager.utilityLayer!.utilityLayerScene || (args[1] as number) < 0.1) {
                    return null;
                }
                const pick = new PickingInfo();
                pick.hit = true;
                pick.pickedMesh = landingMesh;
                // Off the origin, which near interaction takes for no point
                pick.pickedPoint = landingMesh.position.add(new Vector3(0, 0.25, 0));
                pick.distance = 0.05;
                pick.originMesh = nearData.touchCollisionMesh;
                return pick;
            });

            xr.frame();
            xr.frame();

            expect((xr.feature as any)._controllers["controller"].disabledByNearInteraction).toBe(true);
            const landedOnA = landing === "A";
            expect({ a: a.heard, aEnterCount: (a.button as any)._enterCount, b: b.heard }).toEqual({
                a: landedOnA ? ["enter", "out", "enter"] : ["enter", "out"],
                aEnterCount: landedOnA ? 1 : 0,
                b: landedOnA ? [] : ["enter"],
            });

            reach = false;
            xr.frame();

            // No pointer is over either button (-1: never entered)
            expect((a.button as any)._enterCount).toBe(0);
            expect((b.button as any)._enterCount).toBe(landing === "A" ? -1 : 0);
            expect(a.heard.filter((entry) => entry === "out").length).toBe(landing === "A" ? 2 : 1);
            expect(b.heard).toEqual(landing === "A" ? [] : ["enter", "out"]);
            expect(Object.keys(manager._lastControlOver)).toEqual([]);
            near.dispose();
        });
    });

    /** Where the pointer's ray lands when the press ends; the press began on the control, and no move came in between. */
    type Landing =
        | "the control, now behind a mesh of the main scene"
        | "a mesh of the main scene, the control having moved away"
        | "nothing, the control having moved away"
        | "another control"
        | "a mesh of the utility layer that is not a control";
    const landings: Landing[] = [
        "the control, now behind a mesh of the main scene",
        "a mesh of the main scene, the control having moved away",
        "nothing, the control having moved away",
        "another control",
        "a mesh of the utility layer that is not a control",
    ];

    describe("GUI3D: a press that ends away from the control it holds, with no pointer move in between", () => {
        type Kind = "a mesh button" | "a touch mesh toggle button" | "a holographic button" | "a touch holographic toggle button";
        const kinds: Kind[] = ["a mesh button", "a touch mesh toggle button", "a holographic button", "a touch holographic toggle button"];
        const cases = kinds.flatMap((kind) => landings.map((landing) => [kind, landing] as [Kind, Landing]));
        const pointerEventInit: PointerEventInit = { pointerId: 200, pointerType: "xr" };
        let manager: GUI3DManager;
        let utilityLayerScene: Scene;
        let pointer: TransformNode;

        beforeEach(() => {
            // A touch holographic button loads its front plate; the test does not need it.
            vi.spyOn(SceneLoader, "ImportMeshAsync").mockReturnValue(new Promise(() => {}));
            manager = new GUI3DManager(scene);
            utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            pointer = new TransformNode("pointer", scene);
            pointer.position.z = -5;
        });

        afterEach(() => {
            manager.dispose();
        });

        function createBox(name: string, inScene: Scene): Mesh {
            const box = MeshBuilder.CreateBox(name, { size: 1 }, inScene);
            // With a material, a pick hits a triangle and has a picked point.
            box.material = new StandardMaterial(name, inScene);
            return box;
        }

        /**
         * Creates a control at the origin, its front to the pointer.
         * @param kind the control
         * @returns the control, the node that moves it, and whether it is a toggle button
         */
        function createControl(kind: Kind): { control: Control3D; node: TransformNode; toggle: TouchButton3D | null } {
            switch (kind) {
                case "a mesh button": {
                    const mesh = createBox("button", utilityLayerScene);
                    const control = new MeshButton3D(mesh, "button");
                    manager.addControl(control);
                    return { control, node: mesh, toggle: null };
                }
                case "a touch mesh toggle button": {
                    const mesh = createBox("toggle", utilityLayerScene);
                    // A touch button only takes a press from in front of it: turn its front to the pointer.
                    mesh.rotation.y = Math.PI;
                    mesh.computeWorldMatrix(true);
                    const control = new TouchMeshButton3D(mesh, "toggle");
                    manager.addControl(control);
                    control.isToggleButton = true;
                    return { control, node: mesh, toggle: control };
                }
                case "a holographic button": {
                    const control = new HolographicButton("holographic");
                    manager.addControl(control);
                    return { control, node: control.node!, toggle: null };
                }
                case "a touch holographic toggle button": {
                    const control = new TouchHolographicButton("touchHolographic");
                    manager.addControl(control);
                    control.isToggleButton = true;
                    return { control, node: control.node!, toggle: control };
                }
            }
        }

        /**
         * A press that begins on a control and ends at a landing, with no pointer move in between.
         * @param kind the control
         * @param landing where the pointer's ray lands when the press ends
         * @param canceled whether the press is canceled or completed
         * @param secondPointerHolds whether a second pointer presses the control too, and goes on holding it
         * @returns what the control heard, what is left held, and how to release the second pointer on the control
         */
        function endPress(kind: Kind, landing: Landing, canceled: boolean, secondPointerHolds = false) {
            const { control, node, toggle } = createControl(kind);
            const counts = observe3D(control);
            const toggles: boolean[] = [];
            toggle?.onToggleObservable.add((state) => toggles.push(state));
            const refresh = (moved: TransformNode) => {
                moved.computeWorldMatrix(true);
                for (const child of moved.getChildMeshes()) {
                    child.computeWorldMatrix(true);
                }
            };
            refresh(node);

            const ray = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            // The pick of an XR pointer: the closest hit of the utility layer's scene and the main scene.
            const pick = (): PickingInfo => {
                const utilityPick = utilityLayerScene.pickWithRay(ray)!;
                const mainPick = scene.pickWithRay(ray)!;
                const closest = !utilityPick.hit ? mainPick : !mainPick.hit || utilityPick.distance < mainPick.distance ? utilityPick : mainPick;
                closest.originMesh = pointer as unknown as AbstractMesh;
                return closest;
            };

            // The pointer moves onto the control, then presses it.
            scene.simulatePointerMove(pick(), pointerEventInit);
            scene.simulatePointerDown(pick(), pointerEventInit);
            expect(counts).toEqual({ down: 1, up: 0, click: 0 });
            expect(manager._lastControlDown[200]).toBe(control);
            const secondPointerEventInit: PointerEventInit = { pointerId: 201, pointerType: "xr" };
            const secondPick = pick();
            if (secondPointerHolds) {
                scene.simulatePointerMove(secondPick, secondPointerEventInit);
                scene.simulatePointerDown(secondPick, secondPointerEventInit);
                expect(counts).toEqual({ down: 1, up: 0, click: 0 });
                expect(manager._lastControlDown[201]).toBe(control);
            }

            switch (landing) {
                case "the control, now behind a mesh of the main scene":
                    createBox("mainMesh", scene).position.z = -3;
                    break;
                case "a mesh of the main scene, the control having moved away":
                    createBox("mainMesh", scene).position.z = 3;
                    node.position.x = 10;
                    break;
                case "nothing, the control having moved away":
                    node.position.x = 10;
                    break;
                case "another control": {
                    const other = new MeshButton3D(createBox("other", utilityLayerScene), "other");
                    manager.addControl(other);
                    other.position.z = -3;
                    refresh(other.node!);
                    break;
                }
                case "a mesh of the utility layer that is not a control":
                    createBox("notAControl", utilityLayerScene).position.z = -3;
                    break;
            }
            for (const mesh of scene.meshes) {
                mesh.computeWorldMatrix(true);
            }
            refresh(node);

            const endPick = pick();
            if (canceled) {
                scene._inputManager._simulatePointerCancel(endPick, pointerEventInit);
            } else {
                scene.simulatePointerUp(endPick, pointerEventInit);
            }
            return {
                counts,
                toggles,
                isToggled: () => (toggle ? toggle.isToggled : false),
                held: () => Object.keys(manager._lastControlDown),
                // The second pointer's pick has not changed: its pointer up is for the control.
                releaseSecondPointer: () => scene.simulatePointerUp(secondPick, secondPointerEventInit),
            };
        }

        it.each(cases)("%s whose completed press ends on %s is released as before", (kind, landing) => {
            const result = endPress(kind, landing, false);

            // As before this change: a release on another control clicks; where the release moves the pointer out of the
            // control first, there is no click, and a toggle button toggles on the pointer up all the same. A release on a
            // utility mesh that is not a control force-releases the held control, which clicks if the pointer still counts
            // as over it (the holographic button does not).
            const clicksAsBefore = landing === "another control" || (landing === "a mesh of the utility layer that is not a control" && kind !== "a holographic button") ? 1 : 0;
            expect(result.counts).toEqual({ down: 1, up: 1, click: clicksAsBefore });
            const isToggle = kind === "a touch mesh toggle button" || kind === "a touch holographic toggle button";
            expect(result.toggles).toEqual(isToggle ? [true] : []);
            expect(result.isToggled()).toBe(isToggle);
            expect(result.held()).toEqual([]);
        });

        it.each(cases)("%s whose canceled press ends on %s is released without a click and does not toggle", (kind, landing) => {
            const result = endPress(kind, landing, true);

            expect(result.counts).toEqual({ down: 1, up: 1, click: 0 });
            expect(result.toggles).toEqual([]);
            expect(result.isToggled()).toBe(false);
            expect(result.held()).toEqual([]);
        });

        const twoPointerCases = (["a mesh button", "a touch mesh toggle button"] as Kind[]).flatMap((kind) => landings.map((landing) => [kind, landing] as [Kind, Landing]));
        it.each(twoPointerCases)("%s that a second pointer holds too stays down when the first pointer's canceled press ends on %s", (kind, landing) => {
            const result = endPress(kind, landing, true, true);

            // Only the canceled pointer let go.
            expect(result.counts).toEqual({ down: 1, up: 0, click: 0 });
            expect(result.toggles).toEqual([]);
            expect(result.held()).toEqual(["201"]);

            // The second pointer's release is the control's release, and completes its press.
            result.releaseSecondPointer();
            expect(result.counts).toEqual({ down: 1, up: 1, click: 1 });
            const isToggle = kind === "a touch mesh toggle button";
            expect(result.toggles).toEqual(isToggle ? [true] : []);
            expect(result.held()).toEqual([]);
        });

        it("a canceled pointer that the control no longer counts as down (forcePointerUp released it) takes nothing from another pointer's press", () => {
            const { control } = createControl("a mesh button");
            const counts = observe3D(control);
            control._onPointerDown(control, Vector3.Zero(), 200, 0);
            control.forcePointerUp();
            expect(counts).toEqual({ down: 1, up: 1, click: 1 });
            control._onPointerDown(control, Vector3.Zero(), 201, 0);
            expect(counts).toEqual({ down: 2, up: 1, click: 1 });

            control._cancelPointerDown(200);

            // The second pointer still holds the control, and its release is the control's release.
            expect(counts).toEqual({ down: 2, up: 1, click: 1 });
            control._onPointerUp(control, Vector3.Zero(), 201, 0, true);
            expect(counts).toEqual({ down: 2, up: 2, click: 2 });
        });

        /**
         * A layer set up as an overlay that forwards only the pointer events that hit it (onlyCheckPointerDownEvents off,
         * pickUtilitySceneFirst on). The press began on the control; when it is canceled, the control has moved away and
         * another control is at the scene's shared screen coordinates, where an ordinary rayless pointer up is picked.
         */
        it.each([
            ["with no ray and an empty pick", false],
            ["with a ray that no longer reaches the control", true],
        ] as const)("on an overlay layer that forwards only hits, a canceled press %s releases the control that received its pointer down once, without a click", (_, withRay) => {
            manager.utilityLayer!.pickUtilitySceneFirst = true;
            const { control, node } = createControl("a mesh button");
            const counts = observe3D(control);
            node.computeWorldMatrix(true);
            const ray = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            const downPick = utilityLayerScene.pickWithRay(ray)!;
            expect(downPick.pickedMesh).toBe(node);
            downPick.originMesh = pointer as unknown as AbstractMesh;
            scene.simulatePointerMove(downPick, pointerEventInit);
            scene.simulatePointerDown(downPick, pointerEventInit);
            expect(counts).toEqual({ down: 1, up: 0, click: 0 });

            node.position.x = 10;
            node.computeWorldMatrix(true);
            const other = new MeshButton3D(createBox("other", utilityLayerScene), "other");
            manager.addControl(other);
            other.node!.computeWorldMatrix(true);
            const otherCounts = observe3D(other);
            const mainSceneUps = vi.fn();
            scene.onPointerObservable.add(mainSceneUps, PointerEventTypes.POINTERUP);
            scene.pointerX = engine.getRenderWidth() / 2;
            scene.pointerY = engine.getRenderHeight() / 2;
            expect(utilityLayerScene.pick(scene.pointerX, scene.pointerY).pickedMesh).toBe(other.node);

            const endPick = withRay ? utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100))! : new PickingInfo();
            expect(endPick.hit).toBe(false);
            scene._inputManager._simulatePointerCancel(endPick, pointerEventInit);

            expect(counts).toEqual({ down: 1, up: 1, click: 0 });
            expect(otherCounts).toEqual({ down: 0, up: 0, click: 0 });
            expect(Object.keys(manager._lastControlDown)).toEqual([]);
            // The main scene received neither the pointer down nor its pointer up.
            expect(mainSceneUps).not.toHaveBeenCalled();
        });

        it("a pointer-out notification without a pointer info releases the held control as before", () => {
            const { control, toggle } = createControl("a touch mesh toggle button");
            const counts = observe3D(control);
            control.node!.computeWorldMatrix(true);
            const pick = manager.utilityLayer!.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
            pick.originMesh = pointer as unknown as AbstractMesh;
            scene.simulatePointerMove(pick, pointerEventInit);
            scene.simulatePointerDown(pick, pointerEventInit);
            expect(counts).toEqual({ down: 1, up: 0, click: 0 });

            manager.utilityLayer!.onPointerOutObservable.notifyObservers(200);

            expect(counts).toEqual({ down: 1, up: 1, click: 0 });
            expect(toggle!.isToggled).toBe(true);
            expect(Object.keys(manager._lastControlDown)).toEqual([]);
        });
    });

    describe("GUI3D: an XR press that ends inside a frame, after the frame's pick and before its pointer move", () => {
        const canceledEndings = endings.filter(([, expected]) => !expected.click).map(([ending]) => ending) as Array<Exclude<Ending, "the trigger is released">>;
        const xrLandings = landings.filter((landing) => landing !== "another control" && landing !== "a mesh of the utility layer that is not a control");
        const cases = canceledEndings.flatMap((ending) => xrLandings.map((landing) => [ending, landing] as [Exclude<Ending, "the trigger is released">, Landing]));
        let manager: GUI3DManager;
        let buttonMesh: Mesh;

        beforeEach(() => {
            manager = new GUI3DManager(scene);
            const utilityLayerScene = manager.utilityLayer!.utilityLayerScene;
            buttonMesh = MeshBuilder.CreateBox("toggle", { size: 1 }, utilityLayerScene);
            buttonMesh.material = new StandardMaterial("toggleMaterial", utilityLayerScene);
            // A touch button only takes a press from in front of it: turn its front to the controller.
            buttonMesh.rotation.y = Math.PI;
            buttonMesh.computeWorldMatrix(true);
        });

        afterEach(() => {
            manager.dispose();
        });

        it.each(cases)("a held toggle button does not toggle or click when %s with the pick on %s", async (ending, landing) => {
            const button = new TouchMeshButton3D(buttonMesh, "toggle");
            manager.addControl(button);
            button.isToggleButton = true;
            const counts = observe3D(button);
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);
            expect(counts.down).toBe(1);

            let mainMesh: Mesh | undefined;
            if (landing !== "nothing, the control having moved away") {
                mainMesh = MeshBuilder.CreateBox("mainMesh", { size: 1 }, scene);
                mainMesh.material = new StandardMaterial("mainMaterial", scene);
                mainMesh.position.z = landing === "the control, now behind a mesh of the main scene" ? -3 : 3;
                mainMesh.computeWorldMatrix(true);
            }
            if (landing !== "the control, now behind a mesh of the main scene") {
                buttonMesh.position.x = 10;
                buttonMesh.computeWorldMatrix(true);
            }

            const pickAtTheEnd = await xr.endDuringFrame(ending);

            // The press ended with the frame's pick, which no pointer move had announced.
            expect(pickAtTheEnd.pickedMesh ?? undefined).toBe(mainMesh);
            expect(counts).toEqual({ down: 1, up: 1, click: 0 });
            expect(button.isToggled).toBe(false);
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

        const sliderCases = endings.flatMap(([ending, expected]) =>
            [false, true].map((offTheMesh) => [ending, offTheMesh ? "off the mesh" : "on the slider", expected.click, offTheMesh] as const)
        );
        it.each(sliderCases)("a slider that captured an XR pointer lets go of it when %s %s", async (ending, _, click, offTheMesh) => {
            const slider = new Slider("slider");
            texture.addControl(slider);
            fill(slider);
            const counts = observe2D(slider);
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);
            expect(counts.down).toBe(1);
            expect(Object.keys(texture._capturingControl)).toHaveLength(1);

            if (offTheMesh) {
                // The mesh moves out of the ray right before the end: no pointer move announces it.
                plane.position.x = 10;
                plane.computeWorldMatrix(true);
            }
            if (ending === "the trigger is released" || !offTheMesh) {
                await xr.end(ending);
            } else {
                await xr.endDuringFrame(ending);
            }

            expect(counts.up).toBe(1);
            expect(counts.click).toBe(click ? 1 : 0);
            expect(Object.keys(texture._capturingControl)).toEqual([]);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
        });

        /**
         * The held controls of a mesh-attached texture, each with what its release does: whether a completed release off
         * the mesh does it (as before), and how to read it.
         */
        type OffMeshKind = "a button" | "a toggle button" | "a virtual keyboard key" | "a slider" | "a color picker" | "an input text";
        function createHeld(kind: OffMeshKind): { control: Control; acted: () => boolean } {
            switch (kind) {
                case "a button": {
                    const button = new Button("button");
                    texture.addControl(button);
                    let clicked = false;
                    button.onPointerClickObservable.add(() => (clicked = true));
                    return { control: button, acted: () => clicked };
                }
                case "a toggle button": {
                    const toggle = new ToggleButton("toggle");
                    texture.addControl(toggle);
                    return { control: toggle, acted: () => toggle.isActive };
                }
                case "a virtual keyboard key": {
                    const keyboard = new VirtualKeyboard("keyboard");
                    texture.addControl(keyboard);
                    keyboard.addKeysRow(["a"]);
                    const typed: string[] = [];
                    keyboard.onKeyPressObservable.add((key) => typed.push(key));
                    fill(keyboard);
                    const row = keyboard.children[0] as unknown as { children: Control[] } & Control;
                    fill(row);
                    return { control: row.children[0], acted: () => typed.length > 0 };
                }
                case "a slider": {
                    const slider = new Slider("slider");
                    texture.addControl(slider);
                    let clicked = false;
                    slider.onPointerClickObservable.add(() => (clicked = true));
                    return { control: slider, acted: () => clicked };
                }
                case "a color picker": {
                    const picker = new ColorPicker("picker");
                    texture.addControl(picker);
                    let clicked = false;
                    picker.onPointerClickObservable.add(() => (clicked = true));
                    return { control: picker, acted: () => clicked };
                }
                case "an input text": {
                    const input = new InputText("input");
                    texture.addControl(input);
                    let clicked = false;
                    input.onPointerClickObservable.add(() => (clicked = true));
                    return { control: input, acted: () => clicked };
                }
            }
        }

        const offMeshKinds: OffMeshKind[] = ["a button", "a toggle button", "a virtual keyboard key", "a slider", "a color picker", "an input text"];
        const offMeshCases = offMeshKinds.flatMap((kind) =>
            endings.flatMap(([ending, expected]) =>
                (["after a pointer move off the mesh", "with no pointer move"] as const)
                    .filter((leaving) => leaving === "after a pointer move off the mesh" || ending !== "the trigger is released")
                    .map((leaving) => [kind, ending, leaving, expected.click] as const)
            )
        );
        it.each(offMeshCases)(
            "%s held by an XR trigger, then the mesh leaves the ray: when %s %s, its pointer up carries the cancellation",
            async (kind, ending, leaving, completed) => {
                const { control, acted } = createHeld(kind);
                fill(control);
                // The pointer info each pointer up of the held control carries.
                const ups: Array<{ canceled: boolean } | null> = [];
                control.onPointerUpObservable.add((_, eventState) => {
                    const pointerInfo = eventState.userInfo as PointerInfo | undefined;
                    ups.push(pointerInfo ? { canceled: !!(pointerInfo.event as IPointerEvent)._pressCanceled } : null);
                });
                const xr = await enterXR();
                xr.frame();
                xr.frame();
                xr.trigger(true);
                expect(texture._lastControlDown[Object.keys(texture._lastControlDown)[0] as unknown as number]).toBe(control);
                const actedBefore = acted();

                // The mesh leaves the ray while the trigger is held.
                plane.position.x = 10;
                plane.computeWorldMatrix(true);
                if (leaving === "after a pointer move off the mesh") {
                    xr.frame();
                    xr.frame();
                    await xr.end(ending);
                } else {
                    await xr.endDuringFrame(ending as Exclude<Ending, "the trigger is released">);
                }

                // One pointer up, with the pointer info that ended the press: canceled unless the trigger was released.
                expect(ups).toEqual([{ canceled: !completed }]);
                // A canceled press does nothing a release would (no click, no toggle, no key).
                expect(completed || acted() === actedBefore).toBe(true);
                expect(Object.keys(texture._lastControlDown)).toEqual([]);
                expect(Object.keys(texture._capturingControl)).toEqual([]);
            }
        );

        const capturingCases = (["a slider", "a color picker", "an input text"] as const).flatMap((kind) =>
            endings.map(([ending, expected]) => [kind, ending, expected.click] as const)
        );
        it.each(capturingCases)("%s that captured an XR pointer on the mesh: when %s, its pointer up carries the cancellation", async (kind, ending, completed) => {
            const { control } = createHeld(kind);
            fill(control);
            const ups: Array<{ canceled: boolean } | null> = [];
            control.onPointerUpObservable.add((_, eventState) => {
                const pointerInfo = eventState.userInfo as PointerInfo | undefined;
                ups.push(pointerInfo ? { canceled: !!(pointerInfo.event as IPointerEvent)._pressCanceled } : null);
            });
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);
            expect(Object.values(texture._capturingControl)).toEqual([control]);

            await xr.end(ending);

            expect(ups).toEqual([{ canceled: !completed }]);
            expect(Object.keys(texture._capturingControl)).toEqual([]);
            expect(Object.keys(texture._lastControlDown)).toEqual([]);
        });

        it("a virtual keyboard key held by an XR trigger types once when the trigger is released after the pointer left the mesh, as before", async () => {
            const { control, acted } = createHeld("a virtual keyboard key");
            fill(control);
            const xr = await enterXR();
            xr.frame();
            xr.frame();
            xr.trigger(true);
            plane.position.x = 10;
            plane.computeWorldMatrix(true);
            xr.frame();
            await xr.end("the trigger is released");
            expect(acted()).toBe(true);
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
