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
import { type PointerInfoBase, PointerEventTypes } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { Observable } from "core/Misc/observable";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection } from "core/XR/features/WebXRControllerPointerSelection";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";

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

/** How the layer is set up. */
type Layer = "an overlay layer (the default)" | "a keep-depth layer (the default one)" | "a depth-tested layer (as GUI3D sets it up)";
/** Where the pointer's ray lands when the press ends; the press began on the layer's mesh, and no move came in between. */
type Landing =
    | "still on the layer's mesh"
    | "on the layer's mesh, now behind a mesh of the main scene"
    | "on a mesh of the main scene, the layer's mesh having moved away"
    | "on nothing, the layer's mesh having moved away";
/** How the press ends. */
type Ending = "up" | "cancel" | "move";

/**
 * What the layer tells its scene and its pointer-out observers when a completed press ends at each landing, as it did before
 * a press could be canceled. A canceled press must produce the same notifications, each one marked as canceled, and a layer
 * that tracks the pointer's hover tells its consumer that the pointer left.
 */
const completed: Array<[Layer, Landing, string[]]> = [
    ["an overlay layer (the default)", "still on the layer's mesh", ["up"]],
    ["an overlay layer (the default)", "on the layer's mesh, now behind a mesh of the main scene", ["up"]],
    ["an overlay layer (the default)", "on a mesh of the main scene, the layer's mesh having moved away", ["up"]],
    ["an overlay layer (the default)", "on nothing, the layer's mesh having moved away", ["up"]],
    ["a keep-depth layer (the default one)", "still on the layer's mesh", ["up"]],
    ["a keep-depth layer (the default one)", "on the layer's mesh, now behind a mesh of the main scene", ["up"]],
    ["a keep-depth layer (the default one)", "on a mesh of the main scene, the layer's mesh having moved away", ["up"]],
    ["a keep-depth layer (the default one)", "on nothing, the layer's mesh having moved away", ["up"]],
    ["a depth-tested layer (as GUI3D sets it up)", "still on the layer's mesh", ["up"]],
    ["a depth-tested layer (as GUI3D sets it up)", "on the layer's mesh, now behind a mesh of the main scene", ["out", "up"]],
    ["a depth-tested layer (as GUI3D sets it up)", "on a mesh of the main scene, the layer's mesh having moved away", ["out", "up"]],
    ["a depth-tested layer (as GUI3D sets it up)", "on nothing, the layer's mesh having moved away", ["up"]],
];

describe("UtilityLayerRenderer and a canceled press", () => {
    const pointerEventInit: PointerEventInit = { pointerId: 200, pointerType: "xr" };
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        // The layer picks with the main scene's camera.
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function createLayer(kind: Layer): UtilityLayerRenderer {
        const layer = new UtilityLayerRenderer(scene);
        if (kind !== "an overlay layer (the default)") {
            layer.utilityLayerScene.autoClearDepthAndStencil = false;
        }
        if (kind === "a depth-tested layer (as GUI3D sets it up)") {
            layer.onlyCheckPointerDownEvents = false;
            layer.pickUtilitySceneFirst = false;
        }
        return layer;
    }

    function createBox(name: string, inScene: Scene): Mesh {
        const box = MeshBuilder.CreateBox(name, { size: 1 }, inScene);
        // With a material, a pick hits a triangle.
        box.material = new StandardMaterial(name, inScene);
        box.computeWorldMatrix(true);
        return box;
    }

    /**
     * A press that begins on the layer's mesh and ends at a landing with no move in between.
     * @param kind the layer
     * @param landing where the pointer's ray lands when the press ends
     * @param ending how the press ends
     * @returns what the layer told its scene and its pointer-out observers at the end of the press, in order
     */
    function endPress(kind: Layer, landing: Landing, ending: Ending): string[] {
        const layer = createLayer(kind);
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        if (kind === "a depth-tested layer (as GUI3D sets it up)") {
            // GUI3D recognizes the meshes of its controls.
            layer.mainSceneTrackerPredicate = (mesh) => mesh === layerMesh;
        }
        const ray = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
        // The pick of an XR pointer: the closest hit of the layer's scene and the main scene.
        const pick = (): PickingInfo => {
            const layerPick = layer.utilityLayerScene.pickWithRay(ray)!;
            const mainPick = scene.pickWithRay(ray)!;
            if (!layerPick.hit) {
                return mainPick;
            }
            return !mainPick.hit || layerPick.distance < mainPick.distance ? layerPick : mainPick;
        };

        const log: string[] = [];
        const label = (name: string, pointerInfo: PointerInfoBase | undefined) => (pointerInfo && (pointerInfo.event as IPointerEvent)._pressCanceled ? `${name} canceled` : name);
        layer.utilityLayerScene.onPointerObservable.add((pointerInfo) => {
            log.push(label(pointerInfo.type === PointerEventTypes.POINTERUP ? "up" : pointerInfo.type === PointerEventTypes.POINTERMOVE ? "move" : "down", pointerInfo));
        });
        layer.onPointerOutObservable.add((pointerId, eventState) => {
            expect(pointerId).toBe(200);
            log.push(label("out", eventState.userInfo));
        });

        const downPick = pick();
        expect(downPick.pickedMesh).toBe(layerMesh);
        scene.simulatePointerDown(downPick, pointerEventInit);
        expect(log).toEqual(["down"]);
        log.length = 0;

        const mainMesh = createBox("mainMesh", scene);
        switch (landing) {
            case "still on the layer's mesh":
                mainMesh.position.z = 3;
                break;
            case "on the layer's mesh, now behind a mesh of the main scene":
                mainMesh.position.z = -3;
                break;
            case "on a mesh of the main scene, the layer's mesh having moved away":
                mainMesh.position.z = 3;
                layerMesh.position.x = 10;
                break;
            case "on nothing, the layer's mesh having moved away":
                mainMesh.position.x = -10;
                layerMesh.position.x = 10;
                break;
        }
        mainMesh.computeWorldMatrix(true);
        layerMesh.computeWorldMatrix(true);

        const endPick = pick();
        if (ending === "up") {
            scene.simulatePointerUp(endPick, pointerEventInit);
        } else if (ending === "cancel") {
            scene._inputManager._simulatePointerCancel(endPick, pointerEventInit);
        } else {
            scene.simulatePointerMove(endPick, pointerEventInit);
        }
        layer.dispose();
        return log;
    }

    it.each(completed)("%s, pointer up %s: a completed press is forwarded as before", (kind, landing, expected) => {
        expect(endPress(kind, landing, "up")).toEqual(expected);
    });

    it.each(completed)("%s, press canceled %s: every notification of the layer says so", (kind, landing, expected) => {
        // A layer that tracks the pointer's hover (a depth-tested one) tells its consumer that the pointer left after the canceled
        // pointer up, wherever the press ends (Pointer Events: pointercancel, then pointerout).
        const notifications = kind === "a depth-tested layer (as GUI3D sets it up)" ? ["up", "out"] : expected;
        expect(endPress(kind, landing, "cancel")).toEqual(notifications.map((notification) => `${notification} canceled`));
    });

    it.each(completed)("%s, pointer moved %s while held: nothing is marked as canceled", (kind, landing, expected) => {
        expect(endPress(kind, landing, "move")).toEqual(expected.map((notification) => (notification === "up" ? "move" : notification)));
    });

    /**
     * A pointer up with an empty pick and no ray, the layer's mesh at the scene's screen coordinates. An ordinary one is
     * picked there, as before; an unpicked one (a canceled press, or a release with no target) picks nothing.
     */
    it.each([
        ["an ordinary pointer up", "up", ["up on layerMesh"]],
        ["an unpicked pointer up", "cancel", ["up canceled on nothing"]],
    ] as const)("%s without a ray, the layer's mesh under the screen coordinates: %j", (_, ending, expected) => {
        const layer = createLayer("an overlay layer (the default)");
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        layer.utilityLayerScene.activeCamera = scene.activeCamera;
        const log: string[] = [];
        layer.utilityLayerScene.onPointerObservable.add((pointerInfo) => {
            const canceled = (pointerInfo.event as IPointerEvent)._pressCanceled ? " canceled" : "";
            log.push(`up${canceled} on ${pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing"}`);
        }, PointerEventTypes.POINTERUP);
        // The camera looks along +z through the mesh: the center of the screen is on it.
        scene.pointerX = engine.getRenderWidth() / 2;
        scene.pointerY = engine.getRenderHeight() / 2;
        expect(scene.pick(scene.pointerX, scene.pointerY).pickedMesh).toBeNull();
        expect(layer.utilityLayerScene.pick(scene.pointerX, scene.pointerY).pickedMesh).toBe(layerMesh);

        const empty = new PickingInfo();
        if (ending === "up") {
            scene.simulatePointerUp(empty, pointerEventInit);
        } else {
            scene._inputManager._simulatePointerCancel(empty, pointerEventInit);
        }

        expect(log).toEqual(expected);
        layer.dispose();
    });

    /**
     * An overlay layer that forwards only the pointer events that hit it (onlyCheckPointerDownEvents off, pickUtilitySceneFirst
     * on). The press began on the layer's mesh, or on the main scene's; when it ends, the layer's mesh has moved away and
     * another mesh of the layer is under the scene's shared screen coordinates. A canceled press (with or without a ray) ends
     * at the layer that received its pointer down, on nothing; the main scene, which did not receive that pointer down, does
     * not hear it. An ordinary pointer up is forwarded only if it hits the layer, as before.
     */
    it.each([
        ["a press on the layer, canceled with no ray", "layer", "cancel", false, ["layer: up canceled on nothing"]],
        ["a press on the layer, canceled with a ray that misses it", "layer", "cancel", true, ["layer: up canceled on nothing"]],
        ["a press on the layer, released with no ray, as before", "layer", "up", false, ["layer: up on decoy"]],
        ["a press on the layer, released with a ray that misses it, as before", "layer", "up", true, ["main: up on nothing"]],
        ["a press on the main scene, canceled with no ray", "main", "cancel", false, ["main: up canceled on nothing"]],
    ] as const)("on an overlay layer that forwards only hits, %s", (_, pressedOn, ending, withRay, expected) => {
        const layer = createLayer("an overlay layer (the default)");
        layer.onlyCheckPointerDownEvents = false;
        layer.utilityLayerScene.activeCamera = scene.activeCamera;
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        const mainMesh = createBox("mainMesh", scene);
        mainMesh.position.y = 5;
        mainMesh.computeWorldMatrix(true);
        const log: string[] = [];
        const record = (where: string) => (pointerInfo: PointerInfoBase & { pickInfo: PickingInfo | null }) => {
            const canceled = (pointerInfo.event as IPointerEvent)._pressCanceled ? " canceled" : "";
            log.push(`${where}: up${canceled} on ${pointerInfo.pickInfo?.pickedMesh?.name ?? "nothing"}`);
        };
        layer.utilityLayerScene.onPointerObservable.add(record("layer"), PointerEventTypes.POINTERUP);
        scene.onPointerObservable.add(record("main"), PointerEventTypes.POINTERUP);

        const downRay = pressedOn === "layer" ? new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100) : new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100);
        const downPick = (pressedOn === "layer" ? layer.utilityLayerScene : scene).pickWithRay(downRay)!;
        expect(downPick.pickedMesh).toBe(pressedOn === "layer" ? layerMesh : mainMesh);
        scene.simulatePointerDown(downPick, pointerEventInit);

        layerMesh.position.x = 10;
        layerMesh.computeWorldMatrix(true);
        createBox("decoy", layer.utilityLayerScene);
        scene.pointerX = engine.getRenderWidth() / 2;
        scene.pointerY = engine.getRenderHeight() / 2;
        expect(layer.utilityLayerScene.pick(scene.pointerX, scene.pointerY).pickedMesh?.name).toBe("decoy");

        const endPick = withRay ? scene.pickWithRay(new Ray(new Vector3(0, -5, -5), new Vector3(0, 0, 1), 100))! : new PickingInfo();
        expect(endPick.hit).toBe(false);
        if (ending === "up") {
            scene.simulatePointerUp(endPick, pointerEventInit);
        } else {
            scene._inputManager._simulatePointerCancel(endPick, pointerEventInit);
        }

        expect(log).toEqual(expected);
        layer.dispose();
    });

    /**
     * A press of the layer, then a new pointer down of the same pointer on the layer's mesh that an earlier pre-pointer observer
     * consumes (the layer does not receive it), then a canceled pointer up. The layer's press was replaced by one it did not
     * receive: the canceled pointer up is not the layer's to end.
     */
    it.each([false, true])(
        "on an overlay layer that forwards only hits, a replacement pointer down consumed before the layer (cancel with a ray: %s) leaves the canceled pointer up to the main scene",
        (withRay) => {
            const layer = createLayer("an overlay layer (the default)");
            layer.onlyCheckPointerDownEvents = false;
            layer.utilityLayerScene.activeCamera = scene.activeCamera;
            createBox("layerMesh", layer.utilityLayerScene);
            const log: string[] = [];
            const record = (where: string) => (pointerInfo: PointerInfoBase & { pickInfo: PickingInfo | null }) => {
                const kind = pointerInfo.type === PointerEventTypes.POINTERDOWN ? "down" : "up";
                const canceled = (pointerInfo.event as IPointerEvent)._pressCanceled ? " canceled" : "";
                log.push(`${where}: ${kind}${canceled}`);
            };
            layer.utilityLayerScene.onPointerObservable.add(record("layer"), PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
            scene.onPointerObservable.add(record("main"), PointerEventTypes.POINTERDOWN | PointerEventTypes.POINTERUP);
            const layerRay = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            const downPick = () => layer.utilityLayerScene.pickWithRay(layerRay)!;

            scene.simulatePointerDown(downPick(), pointerEventInit);
            expect(log).toEqual(["layer: down"]);
            let consume = true;
            // Runs before the layer's own pre-pointer observer, and takes the next pointer down
            scene.onPrePointerObservable.add(
                (prePointerInfo) => {
                    if (consume && prePointerInfo.type === PointerEventTypes.POINTERDOWN) {
                        prePointerInfo.skipOnPointerObservable = true;
                        consume = false;
                    }
                },
                undefined,
                true
            );
            scene.simulatePointerDown(downPick(), pointerEventInit);
            expect(log).toEqual(["layer: down"]);

            const cancelPick = withRay ? scene.pickWithRay(new Ray(new Vector3(0, -5, -5), new Vector3(0, 0, 1), 100))! : new PickingInfo();
            expect(cancelPick.hit).toBe(false);
            scene._inputManager._simulatePointerCancel(cancelPick, pointerEventInit);

            expect(log).toEqual(["layer: down", "main: up canceled"]);
            expect([...(layer as any)._overlayPresses]).toEqual([]);
            layer.dispose();
        }
    );

    /**
     * A depth-tested layer (as GUI3D sets it up) that a pointer hovers. A canceled press of that pointer ends on the layer's
     * mesh (an aborted select: the XR pointer is still there), then the pointer moves onto a mesh of the main scene. The
     * layer's consumer hears the pointer leave once: right after the canceled pointer up (Pointer Events: pointercancel, then
     * pointerout), not never.
     */
    it("a depth-tested layer tells its consumer that the pointer of a press canceled on its mesh left, once, before the pointer moves onto the main scene", () => {
        const layer = createLayer("a depth-tested layer (as GUI3D sets it up)");
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        layer.mainSceneTrackerPredicate = (mesh) => mesh === layerMesh;
        const mainMesh = createBox("mainMesh", scene);
        mainMesh.position.y = 5;
        mainMesh.computeWorldMatrix(true);
        const log: string[] = [];
        layer.utilityLayerScene.onPointerObservable.add((pointerInfo) => {
            const kind = pointerInfo.type === PointerEventTypes.POINTERUP ? "up" : pointerInfo.type === PointerEventTypes.POINTERMOVE ? "move" : "down";
            log.push(`${kind}${(pointerInfo.event as IPointerEvent)._pressCanceled ? " canceled" : ""}`);
        });
        layer.onPointerOutObservable.add((pointerId, eventState) => {
            const pointerInfo = eventState.userInfo as PointerInfoBase | undefined;
            log.push(`out #${pointerId}${pointerInfo && (pointerInfo.event as IPointerEvent)._pressCanceled ? " canceled" : ""}`);
        });
        const onLayer = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
        expect(onLayer.pickedMesh).toBe(layerMesh);
        scene.simulatePointerMove(onLayer, pointerEventInit);
        scene.simulatePointerDown(onLayer, pointerEventInit);

        scene._inputManager._simulatePointerCancel(onLayer, pointerEventInit);
        const onMain = scene.pickWithRay(new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100))!;
        expect(onMain.pickedMesh).toBe(mainMesh);
        scene.simulatePointerMove(onMain, pointerEventInit);

        // The move onto the main scene still reaches the layer's scene, as before, with no second pointer-out
        expect(log).toEqual(["move", "down", "up canceled", "out #200 canceled", "move"]);
        layer.dispose();
    });

    it.each([
        ["on the layer's mesh, now behind a mesh of the main scene", -3, 0],
        ["on a mesh of the main scene, the layer's mesh having moved away", 3, 10],
    ] as const)(
        "a depth-tested layer still tells its consumer that the pointer of a press canceled %s left when an observer of the layer's pointer up throws, and the error surfaces",
        (_, mainZ, layerX) => {
            const layer = createLayer("a depth-tested layer (as GUI3D sets it up)");
            const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
            layer.mainSceneTrackerPredicate = (mesh) => mesh === layerMesh;
            const ray = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            const onLayer = layer.utilityLayerScene.pickWithRay(ray)!;
            expect(onLayer.pickedMesh).toBe(layerMesh);
            const failure = new Error("pointer up observer");
            layer.utilityLayerScene.onPointerObservable.add(() => {
                throw failure;
            }, PointerEventTypes.POINTERUP);
            const log: string[] = [];
            layer.onPointerOutObservable.add((pointerId, eventState) => {
                const pointerInfo = eventState.userInfo as PointerInfoBase | undefined;
                log.push(`out #${pointerId}${pointerInfo && (pointerInfo.event as IPointerEvent)._pressCanceled ? " canceled" : ""}`);
            });
            scene.simulatePointerMove(onLayer, pointerEventInit);
            scene.simulatePointerDown(onLayer, pointerEventInit);
            const mainMesh = createBox("mainMesh", scene);
            mainMesh.position.z = mainZ;
            mainMesh.computeWorldMatrix(true);
            layerMesh.position.x = layerX;
            layerMesh.computeWorldMatrix(true);
            const endPick = scene.pickWithRay(ray)!;
            expect(endPick.pickedMesh).toBe(mainMesh);

            expect(() => scene._inputManager._simulatePointerCancel(endPick, pointerEventInit)).toThrow(failure);

            expect(log).toEqual(["out #200 canceled"]);
            expect((layer as any)._lastPointerEvents[200]).toBeUndefined();
            expect(Object.keys((layer as any)._pointerCaptures)).toEqual([]);
            layer.dispose();
        }
    );

    /**
     * The layer keeps per-pointer state only while a press is on. XR pointer ids grow with every new input source, so a
     * scene kept across sessions sees many ids: each press below uses a new one, on each kind of layer, pressed on the
     * layer's mesh or on the main scene's (a depth-tested layer then captures it), or with the pointer captured by the scene.
     */
    it.each([
        ["an overlay layer (the default)", true],
        ["an overlay layer (the default)", false],
        ["a keep-depth layer (the default one)", true],
        ["a depth-tested layer (as GUI3D sets it up)", false],
    ] as const)("%s (onlyCheckPointerDownEvents %s) keeps no state for pointers whose press has ended", (kind, onlyCheckPointerDownEvents) => {
        const layer = createLayer(kind);
        layer.onlyCheckPointerDownEvents = onlyCheckPointerDownEvents;
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        const mainMesh = createBox("mainMesh", scene);
        mainMesh.position.y = 5;
        mainMesh.computeWorldMatrix(true);
        const onLayer = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
        const onMain = new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100);
        const endings = ["up", "cancel"] as const;
        const canceledIds: string[] = [];
        let pointerId = 1000;
        for (const ray of [onLayer, onMain]) {
            for (const ending of endings) {
                for (const captured of [false, true]) {
                    const init = { pointerId: pointerId++, pointerType: "xr" };
                    const downPick = ray === onLayer ? layer.utilityLayerScene.pickWithRay(ray)! : scene.pickWithRay(ray)!;
                    expect(downPick.pickedMesh).toBe(ray === onLayer ? layerMesh : mainMesh);
                    scene.simulatePointerDown(downPick, init);
                    if (captured) {
                        // The scene captures the pointer for the move (as a drag does): the layer leaves it to the scene.
                        (scene._inputManager as any)._pointerCaptures[init.pointerId] = true;
                        scene.simulatePointerMove(downPick, init);
                        delete (scene._inputManager as any)._pointerCaptures[init.pointerId];
                    }
                    if (ending === "up") {
                        scene.simulatePointerUp(downPick, init);
                    } else {
                        scene._inputManager._simulatePointerCancel(new PickingInfo(), init);
                        canceledIds.push(String(init.pointerId));
                    }
                }
            }
        }

        expect(Object.keys((layer as any)._pointerCaptures)).toEqual([]);
        expect([...(layer as any)._overlayPresses]).toEqual([]);
        // A pointer whose press completed still hovers; one whose press was canceled went away with it.
        expect(Object.keys((layer as any)._lastPointerEvents).filter((id) => canceledIds.includes(id))).toEqual([]);
        layer.dispose();
    });

    it("notifies onPointerOutObservable with undefined userInfo on pickless simulated pointer-out (never a non-PointerInfoPre object)", () => {
        const layer = createLayer("a depth-tested layer (as GUI3D sets it up)");
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        const mainMesh = createBox("mainMesh", scene);
        mainMesh.position.y = 5;
        mainMesh.computeWorldMatrix(true);

        const rayOnLayer = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
        const rayOnMain = new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100);
        const onLayer = layer.utilityLayerScene.pickWithRay(rayOnLayer)!;
        const onMain = scene.pickWithRay(rayOnMain)!;
        expect(onLayer.pickedMesh).toBe(layerMesh);
        expect(onMain.pickedMesh).toBe(mainMesh);

        const observedUserInfos: unknown[] = [];
        const observedPressCanceled: boolean[] = [];
        layer.onPointerOutObservable.add((_pointerId, eventState) => {
            observedUserInfos.push(eventState.userInfo);
            // Subscribers that guard `if (eventState.userInfo)` and read `.event` must never throw on pickless exit
            if (eventState.userInfo) {
                observedPressCanceled.push(Boolean(((eventState.userInfo as PointerInfoBase).event as IPointerEvent)._pressCanceled));
            }
        });

        const xrOwner = { kind: "xr-controller" };
        const xrSession = { kind: "xr-session" };
        const xrInit = { pointerId: 510, pointerType: "xr" };

        // 1. Pickless simulated pointer-out -> userInfo is undefined
        scene._inputManager._simulatePointerMove(onLayer, xrInit, xrOwner, xrSession);
        scene._inputManager._simulatePointerOut(xrInit.pointerId, xrOwner);
        expect(observedUserInfos).toEqual([undefined]);
        expect(observedPressCanceled).toEqual([]);

        // 2. Normal move off layer onto main scene -> userInfo is PointerInfoPre with .event
        scene._inputManager._simulatePointerMove(onLayer, xrInit, xrOwner, xrSession);
        scene._inputManager._simulatePointerMove(onMain, xrInit, xrOwner, xrSession);
        expect(observedUserInfos.length).toBe(2);
        expect((observedUserInfos[1] as PointerInfoBase).event).toBeDefined();
        expect(observedPressCanceled).toEqual([false]);

        layer.dispose();
    });

    it("only retires utility-scene hover established via forwarding, leaving independently driven utility-scene hovers intact", () => {
        const layer = createLayer("a depth-tested layer (as GUI3D sets it up)");
        const layerMesh = createBox("layerMesh", layer.utilityLayerScene);
        layerMesh.actionManager = new ActionManager(layer.utilityLayerScene);
        let layerMeshOutCount = 0;
        layerMesh.actionManager.registerAction(
            new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => {
                layerMeshOutCount++;
            })
        );
        const mainMesh = createBox("mainMesh", scene);
        mainMesh.position.y = 5;
        mainMesh.computeWorldMatrix(true);

        const rayOnLayer = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
        const onLayer = layer.utilityLayerScene.pickWithRay(rayOnLayer)!;
        const mainMissOnLayerRay = scene.pickWithRay(rayOnLayer)!;
        const onMain = scene.pickWithRay(new Ray(new Vector3(0, 5, -5), new Vector3(0, 0, 1), 100))!;
        const layerOuts: number[] = [];
        layer.onPointerOutObservable.add((id) => layerOuts.push(id));

        const xrOwner = { kind: "xr-controller" };
        const xrSession = { kind: "xr-session" };

        // Case 1: direct utility-scene hover while originalScene's XR pointer only hovers mainMesh (wasOverUtilityLayer === false)
        layer.utilityLayerScene.simulatePointerMove(onLayer, { pointerId: 601, pointerType: "mouse" });
        scene._inputManager._simulatePointerMove(onMain, { pointerId: 601, pointerType: "xr" }, xrOwner, xrSession);
        scene._inputManager._simulatePointerOut(601, xrOwner);
        expect((layer.utilityLayerScene._inputManager as any)._meshUnderPointerId[601]).toBe(layerMesh);
        expect(layerMeshOutCount).toBe(0);
        expect(layerOuts).toEqual([]);

        // Case 2: forwarded XR hover later taken over by a direct utilityLayerScene.simulatePointerMove with the same pointer id
        scene._inputManager._simulatePointerMove(mainMissOnLayerRay, { pointerId: 602, pointerType: "xr" }, xrOwner, xrSession);
        expect(layer.utilityLayerScene._inputManager._isHoverOwnedBy(602, layer)).toBe(true);
        layer.utilityLayerScene.simulatePointerMove(onLayer, { pointerId: 602, pointerType: "mouse" });
        expect(layer.utilityLayerScene._inputManager._isHoverOwnedBy(602, layer)).toBe(false);
        scene._inputManager._simulatePointerOut(602, xrOwner);
        expect((layer.utilityLayerScene._inputManager as any)._meshUnderPointerId[602]).toBe(layerMesh);
        expect(layerMeshOutCount).toBe(0);
        expect(layerOuts).toEqual([]);

        // Case 3: forwarded overlay hover survives a normal click (down+up still on layer) and retires on XR pointer-out without leaking
        const overlayLayer = createLayer("an overlay layer (the default)");
        const overlayMesh = createBox("overlayMesh", overlayLayer.utilityLayerScene);
        const onOverlay = overlayLayer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
        expect(onOverlay.pickedMesh).toBe(overlayMesh);
        const overlayOuts: Array<{ id: number; userInfo: unknown }> = [];
        overlayLayer.onPointerOutObservable.add((id, state) => overlayOuts.push({ id, userInfo: state.userInfo }));

        const overlayInit = { pointerId: 603, pointerType: "xr" };
        scene._inputManager._simulatePointerMove(onOverlay, overlayInit, xrOwner, xrSession);
        scene._inputManager._simulatePointerDown(onOverlay, overlayInit, xrSession);
        scene.simulatePointerUp(onOverlay, overlayInit);
        scene._inputManager._simulatePointerOut(603, xrOwner);

        expect(overlayOuts).toEqual([{ id: 603, userInfo: undefined }]);
        expect((overlayLayer as any)._forwardedHoverPointers.size).toBe(0);
        expect((overlayLayer.utilityLayerScene._inputManager as any)._simulatedHovers.size).toBe(0);

        // Case 4 (reverse order): direct utility-scene hover on mesh A, then forwarded XR move to utility mesh B,
        // then XR exit must NOT detach mesh A or fire mesh A's OnPointerOutTrigger.
        const layerMeshB = createBox("layerMeshB", layer.utilityLayerScene);
        layerMeshB.position.x = 4;
        layerMeshB.computeWorldMatrix(true);
        const rayOnLayerB = new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100);
        const mainMissOnLayerBRay = scene.pickWithRay(rayOnLayerB)!;
        layer.utilityLayerScene.simulatePointerMove(onLayer, { pointerId: 604, pointerType: "mouse" });
        expect((layer.utilityLayerScene._inputManager as any)._meshUnderPointerId[604]).toBe(layerMesh);
        scene._inputManager._simulatePointerMove(mainMissOnLayerBRay, { pointerId: 604, pointerType: "xr" }, xrOwner, xrSession);
        scene._inputManager._simulatePointerOut(604, xrOwner);
        expect((layer.utilityLayerScene._inputManager as any)._meshUnderPointerId[604]).toBe(layerMesh);
        expect(layerMeshOutCount).toBe(0);

        overlayLayer.dispose();
        layer.dispose();
    });

    it.each([
        ["an overlay layer (the default)", false],
        ["an overlay layer (the default)", true],
        ["a depth-tested layer (as GUI3D sets it up)", false],
    ] as const)(
        "%s (onlyCheckPointerDownEvents %s) retires forwarded hover state on unowned touch forwarded move -> hit-up -> terminal miss",
        (kind, onlyCheckPointerDownEvents) => {
            const layer = createLayer(kind);
            layer.onlyCheckPointerDownEvents = onlyCheckPointerDownEvents;
            createBox("touchLayerMesh", layer.utilityLayerScene);

            const hitRay = new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100);
            const missRay = new Ray(new Vector3(10, 0, -5), new Vector3(0, 0, 1), 100);
            const mainMissOnHitRay = scene.pickWithRay(hitRay)!;
            const mainMissOnMissRay = scene.pickWithRay(missRay)!;

            const touchInit = { pointerId: 710, pointerType: "touch" };
            // Forwarded unowned touch move -> ordinary hit-up -> terminal miss with the same pointer ID
            scene.simulatePointerMove(mainMissOnHitRay, touchInit);
            scene.simulatePointerUp(mainMissOnHitRay, touchInit);
            expect((layer as any)._forwardedHoverPointers.size).toBe(0);
            expect((layer.utilityLayerScene._inputManager as any)._simulatedHovers.size).toBe(0);
            expect((scene._inputManager as any)._simulatedHovers.size).toBe(0);

            scene.simulatePointerMove(mainMissOnMissRay, touchInit);
            expect((layer as any)._forwardedHoverPointers.size).toBe(0);
            expect((layer.utilityLayerScene._inputManager as any)._simulatedHovers.size).toBe(0);
            expect((scene._inputManager as any)._simulatedHovers.size).toBe(0);

            layer.dispose();
        }
    );

    it("keeps move delivery and hover ownership in sync across vetoed and accepted nested same-ID moves driven through far selection and detach", async () => {
        const meshA = createBox("nestedMeshA", scene);
        const meshB = createBox("nestedMeshB", scene);
        meshB.position.x = 4;
        meshA.computeWorldMatrix(true);
        meshB.computeWorldMatrix(true);

        const events: string[] = [];
        for (const [label, mesh] of [
            ["A", meshA],
            ["B", meshB],
        ] as const) {
            mesh.actionManager = new ActionManager(scene);
            mesh.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => events.push(`over:${label}`)));
            mesh.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => events.push(`out:${label}`)));
        }

        const pickB = scene.pickWithRay(new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100))!;
        expect(pickB.pickedMesh).toBe(meshB);

        const sessionManager = new WebXRSessionManager(scene);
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
        const frame = () => {
            sessionManager.inXRFrameLoop = true;
            try {
                sessionManager.onXRFrameObservable.notifyObservers({} as any);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }
        };

        const runTrackedCase = async (mode: "veto" | "accept") => {
            events.length = 0;
            await sessionManager.initializeSessionAsync("immersive-vr", {});
            const controllerPointer = new TransformNode(`nestedFarPointer_${mode}`, scene);
            controllerPointer.rotationQuaternion = Quaternion.Identity();
            const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
            const input = {
                uniqueId: `nested-far-input-${mode}`,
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
            const controller = (far as any)._controllers[`nested-far-input-${mode}`];
            const pointerId: number = controller.id;

            let inNested = false;
            const reentryObserver = scene.onPrePointerObservable.add((preInfo) => {
                if (preInfo.type !== PointerEventTypes.POINTERMOVE) {
                    return;
                }
                if (inNested) {
                    if (mode === "veto") {
                        preInfo.skipOnPointerObservable = true;
                    }
                    return;
                }
                inNested = true;
                try {
                    scene.simulatePointerMove(pickB, { pointerId: (preInfo.event as IPointerEvent).pointerId, pointerType: "mouse" });
                } finally {
                    inNested = false;
                }
            });

            // Drive a tracked far-selection frame aimed at meshA while the pre-pointer observer sends a nested move on meshB.
            frame();
            scene.onPrePointerObservable.remove(reentryObserver);

            const expectedBeforeDetachMesh = mode === "veto" ? meshA : meshB;
            const expectedAfterDetachMesh = mode === "veto" ? undefined : meshB;
            expect((scene._inputManager as any)._meshUnderPointerId[pointerId]).toBe(expectedBeforeDetachMesh);
            expect(scene._inputManager._isHoverOwnedBy(pointerId, controller)).toBe(mode === "veto");
            expect(events).toEqual([mode === "veto" ? "over:A" : "over:B"]);

            // far.detach() itself must retire A after a vetoed nested move and leave B alone after an accepted nested move
            // (assert before session shutdown so session end cannot mask a missing detach exit).
            far.detach();
            expect((scene._inputManager as any)._meshUnderPointerId[pointerId]).toBe(expectedAfterDetachMesh);
            expect(scene._inputManager._isHoverOwnedBy(pointerId, controller)).toBe(false);
            expect(events).toEqual(mode === "veto" ? ["over:A", "out:A"] : ["over:B"]);
            endListener?.();
            expect((scene._inputManager as any)._meshUnderPointerId[pointerId]).toBe(expectedAfterDetachMesh);
            expect(events).toEqual(mode === "veto" ? ["over:A", "out:A"] : ["over:B"]);
            if (mode === "accept") {
                scene._inputManager._simulatePointerOut(pointerId);
            }

            far.dispose();
            controllerPointer.dispose();
        };

        await runTrackedCase("veto");
        await runTrackedCase("accept");
        sessionManager.dispose();
    });

    it.each([
        { label: "listener registered after overlay", insertFirst: false, skipOuter: false },
        { label: "listener registered before overlay", insertFirst: true, skipOuter: false },
        { label: "listener dispatches accepted overlay move and skips outer event", insertFirst: true, skipOuter: true },
    ])("retires old main-scene XR hover on hit -> reentrant miss consumed by overlay -> detach ($label)", async ({ insertFirst, skipOuter }) => {
        const meshA = createBox("reentrantMissMainA", scene);
        meshA.computeWorldMatrix(true);
        const mainEvents: string[] = [];
        meshA.actionManager = new ActionManager(scene);
        meshA.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOverTrigger, () => mainEvents.push("over:A")));
        meshA.actionManager.registerAction(new ExecuteCodeAction(ActionManager.OnPointerOutTrigger, () => mainEvents.push("out:A")));

        const overlay = createLayer("an overlay layer (the default)");
        overlay.onlyCheckPointerDownEvents = false;
        const overlayMeshB = createBox("reentrantMissOverlayB", overlay.utilityLayerScene);
        overlayMeshB.position.x = 4;
        overlayMeshB.computeWorldMatrix(true);

        const overlayMoves: unknown[] = [];
        overlay.utilityLayerScene.onPointerObservable.add((pi) => {
            if (pi.type === PointerEventTypes.POINTERMOVE) {
                overlayMoves.push(pi.pickInfo?.pickedMesh ?? null);
            }
        });
        let overlayOuts = 0;
        overlay.onPointerOutObservable.add(() => {
            overlayOuts++;
        });

        const sessionManager = new WebXRSessionManager(scene);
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
        const frame = () => {
            sessionManager.inXRFrameLoop = true;
            try {
                sessionManager.onXRFrameObservable.notifyObservers({} as any);
            } finally {
                sessionManager.inXRFrameLoop = false;
            }
        };

        let rayX = 0;
        const controllerPointer = new TransformNode("reentrantMissFarPointer", scene);
        controllerPointer.rotationQuaternion = Quaternion.Identity();
        const component = { changes: {} as any, onButtonStateChangedObservable: new Observable<any>() };
        const input = {
            uniqueId: "reentrant-miss-far-input",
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
        const pointerId: number = (far as any)._controllers["reentrant-miss-far-input"].id;

        // Frame 1: XR ray hits main-scene meshA.
        rayX = 0;
        frame();
        expect(mainEvents).toEqual(["over:A"]);
        expect((scene._inputManager as any)._meshUnderPointerId[pointerId]).toBe(meshA);

        // Frame 2: XR ray misses both scenes while a pre-pointer observer dispatches a same-ID application move
        // consumed only by the overlay on overlayMeshB.
        const overlayPickRay = new Ray(new Vector3(4, 0, -5), new Vector3(0, 0, 1), 100);
        const mainMissOnOverlayB = scene.pickWithRay(overlayPickRay)!;
        let triggerOnce = true;
        const reentryObs = scene.onPrePointerObservable.add(
            (preInfo) => {
                if (triggerOnce && preInfo.type === PointerEventTypes.POINTERMOVE) {
                    triggerOnce = false;
                    scene.simulatePointerMove(mainMissOnOverlayB, {
                        pointerId: (preInfo.event as IPointerEvent).pointerId,
                        pointerType: "mouse",
                    });
                    if (skipOuter) {
                        preInfo.skipOnPointerObservable = true;
                    }
                }
            },
            undefined,
            insertFirst
        );

        rayX = 10;
        frame();
        scene.onPrePointerObservable.remove(reentryObs);

        // Main-scene meshA must be retired on the miss while the replacement overlay hover on B stays intact.
        expect(mainEvents).toEqual(["over:A", "out:A"]);
        expect((scene._inputManager as any)._meshUnderPointerId[pointerId]).toBeUndefined();
        expect(overlayMoves).toEqual([overlayMeshB]);
        expect((overlay as any)._forwardedHoverPointers.has(pointerId)).toBe(true);
        expect(overlayOuts).toBe(0);

        // Detach must not emit a duplicate out for A or disturb the replacement overlay hover on B
        // (assert immediately after far.detach(), before session shutdown).
        far.detach();
        expect(mainEvents).toEqual(["over:A", "out:A"]);
        expect((scene._inputManager as any)._meshUnderPointerId[pointerId]).toBeUndefined();
        expect((overlay as any)._forwardedHoverPointers.has(pointerId)).toBe(true);
        expect(overlayOuts).toBe(0);
        endListener?.();
        expect(mainEvents).toEqual(["over:A", "out:A"]);
        expect((overlay as any)._forwardedHoverPointers.has(pointerId)).toBe(true);
        expect(overlayOuts).toBe(0);

        far.dispose();
        controllerPointer.dispose();
        overlay.dispose();
        sessionManager.dispose();
    });

    it("reuses active-move slots in LIFO order and skips forwarded move context when utility scene has no pre-pointer listeners", () => {
        const layer = createLayer("an overlay layer (the default)");
        createBox("allocBox", scene);
        const pick = scene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100))!;
        const xrOwner = { kind: "xr-controller" };
        const xrSession = { kind: "xr-session" };

        const forwardSpy = vi.spyOn(layer.utilityLayerScene._inputManager, "_notifyForwardedPrePointerMove");
        expect(layer.utilityLayerScene.onPrePointerObservable.hasObservers()).toBe(false);

        scene._inputManager._simulatePointerMove(pick, { pointerId: 730, pointerType: "xr" }, xrOwner, xrSession);
        const firstSlot = (scene._inputManager as any)._activeMoves[0];
        expect(firstSlot).toBeDefined();
        expect((scene._inputManager as any)._activeMoves).toHaveLength(1);
        expect((scene._inputManager as any)._activeMoveDepth).toBe(0);
        expect(firstSlot.owner).toBeNull();

        // Steady repeated moves reuse the exact same depth-0 slot without growing the array or calling forwarded context.
        for (let i = 0; i < 5; i++) {
            scene._inputManager._simulatePointerMove(pick, { pointerId: 730, pointerType: "xr" }, xrOwner, xrSession);
        }
        expect((scene._inputManager as any)._activeMoves).toHaveLength(1);
        expect((scene._inputManager as any)._activeMoves[0]).toBe(firstSlot);
        expect((scene._inputManager as any)._activeMoveDepth).toBe(0);
        expect(firstSlot.owner).toBeNull();
        expect(forwardSpy).not.toHaveBeenCalled();

        // Nested move allocates depth-1 once and pops in LIFO order back to depth 0.
        let triggerNested = true;
        const nestObs = scene.onPrePointerObservable.add((preInfo) => {
            if (triggerNested && preInfo.type === PointerEventTypes.POINTERMOVE) {
                triggerNested = false;
                scene.simulatePointerMove(pick, { pointerId: 730, pointerType: "mouse" });
            }
        });
        scene._inputManager._simulatePointerMove(pick, { pointerId: 730, pointerType: "xr" }, xrOwner, xrSession);
        expect((scene._inputManager as any)._activeMoves).toHaveLength(2);
        expect((scene._inputManager as any)._activeMoves[0]).toBe(firstSlot);
        expect((scene._inputManager as any)._activeMoveDepth).toBe(0);
        expect((scene._inputManager as any)._activeMoves[0].owner).toBeNull();
        expect((scene._inputManager as any)._activeMoves[1].owner).toBeNull();

        scene.onPrePointerObservable.remove(nestObs);
        forwardSpy.mockRestore();
        layer.dispose();
    });
});
