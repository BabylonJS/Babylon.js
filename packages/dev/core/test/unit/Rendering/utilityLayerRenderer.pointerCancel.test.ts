/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { PickingInfo } from "core/Collisions/pickingInfo";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { type IPointerEvent } from "core/Events/deviceInputEvents";
import { type PointerInfoBase, PointerEventTypes } from "core/Events/pointerEvents";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";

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
 * a press could be canceled. A canceled press must produce the same notifications, each one marked as canceled.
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
        expect(endPress(kind, landing, "cancel")).toEqual(expected.map((notification) => `${notification} canceled`));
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
});
