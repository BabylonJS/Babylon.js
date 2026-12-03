import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { GizmoManager } from "core/Gizmos/gizmoManager";
import { Vector3 } from "core/Maths/math.vector";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { WebXRControllerPointerSelection } from "core/XR/features/WebXRControllerPointerSelection";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { GUI3DManager } from "gui/3D/gui3DManager";

// GUI3DManager makes its utility layer the default one, and disposes it when the manager is disposed, while the scene
// may stay live.
describe("GUI3DManager and the default utility layer", () => {
    let engine: NullEngine;

    beforeEach(() => {
        engine = new NullEngine();
        UtilityLayerRenderer._DefaultUtilityLayer = null;
    });

    afterEach(() => {
        engine.dispose();
        UtilityLayerRenderer._DefaultUtilityLayer = null;
    });

    const createScene = (name: string) => {
        const scene = new Scene(engine);
        new FreeCamera(name, new Vector3(0, 0, -5), scene);
        return scene;
    };

    // Observable.remove() defers the removal: count the observers a notification still reaches
    const liveObservers = (scene: Scene) => scene.onDisposeObservable.observers.filter((observer) => !observer._willBeUnregistered).length;

    it("does not leave the layer of a disposed manager as the default of a live scene", () => {
        const scene = createScene("live");
        const manager = new GUI3DManager(scene);
        const layer = manager.utilityLayer!;
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBe(layer);

        manager.dispose();

        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
        const next = UtilityLayerRenderer.DefaultUtilityLayer;
        expect(next).not.toBe(layer);
        expect(next.utilityLayerScene.isDisposed).toBe(false);
        expect(next.originalScene).toBe(scene);
    });

    it("does not return a disposed manager's layer once the scene of the layer it replaced is disposed", () => {
        const sceneB = createScene("b");
        const sceneA = createScene("a");
        new GUI3DManager(sceneB);
        const managerA = new GUI3DManager(sceneA);
        const layerA = managerA.utilityLayer!;

        managerA.dispose();
        sceneB.dispose();

        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
        expect(UtilityLayerRenderer.DefaultUtilityLayer).not.toBe(layerA);
        expect(UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene.isDisposed).toBe(false);
    });

    it("keeps the layer of a live manager when another manager of the same scene is disposed", () => {
        const scene = createScene("live");
        const first = new GUI3DManager(scene);
        const second = new GUI3DManager(scene);

        first.dispose();

        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBe(second.utilityLayer);
        second.dispose();
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
    });

    it("leaves no observer on a live scene for the managers it created and disposed", () => {
        const scene = createScene("live");
        const observers = liveObservers(scene);

        for (let i = 0; i < 3; i++) {
            new GUI3DManager(scene).dispose();
        }

        expect(liveObservers(scene)).toBe(observers);
    });

    // The manager's layer is the default one until its teardown is over: a GizmoManager that shares it and is disposed
    // from that teardown must not dispose it a second time.
    it.each(["the manager", "the scene"])("tears its layer down once when %s is disposed and an observer of the teardown disposes a GizmoManager", (disposed) => {
        const scene = createScene("live");
        const manager = new GUI3DManager(scene);
        const layer = manager.utilityLayer!;
        const gizmoManager = new GizmoManager(scene);
        const sceneDispose = vi.spyOn(layer.utilityLayerScene, "dispose");
        const onTeardown = vi.fn(() => gizmoManager.dispose());
        layer.utilityLayerScene.onDisposeObservable.add(onTeardown);

        if (disposed === "the manager") {
            manager.dispose();
        } else {
            scene.dispose();
        }

        expect(onTeardown).toHaveBeenCalledOnce();
        expect(sceneDispose).toHaveBeenCalledOnce();
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
        UtilityLayerRenderer._DefaultKeepDepthUtilityLayer?.dispose();
    });

    // XR far picking runs every frame: once the GUI is gone, it must not bring an empty overlay (and its depth clear) back.
    it("does not get a replacement layer from XR far picking after the manager is disposed on a live XR scene", () => {
        const scene = createScene("xr");
        const feature = new WebXRControllerPointerSelection(new WebXRSessionManager(scene), {
            xrInput: { controllers: [], xrCamera: {} } as any,
            disableScenePointerVectorUpdate: true,
            disablePointerUpOnTouchOut: false,
            forceGazeMode: false,
        });
        const controller = {
            xrController: { uniqueId: "right", inputSource: { handedness: "right", targetRayMode: "tracked-pointer" }, pointer: {}, grip: null, getWorldPointerRayToRef: vi.fn() },
            laserPointer: { isVisible: false, material: { alpha: 0 }, scaling: {}, position: {} },
            selectionMesh: { isVisible: false, material: {} },
            meshUnderPointer: null,
            pick: null,
            tmpRay: {},
            disabledByNearInteraction: false,
            id: 200,
        };
        (feature as any)._controllers.right = controller;
        (feature as any)._attachedController = "right";
        const scenePick = vi.spyOn(scene, "pickWithRay").mockReturnValue(null);
        const manager = new GUI3DManager(scene);
        const layerPick = vi.spyOn(manager.utilityLayer!.utilityLayerScene, "pickWithRay").mockReturnValue(null);
        (feature as any)._onXRFrame({});
        expect(layerPick).toHaveBeenCalledOnce();
        const observers = scene.onAfterRenderCameraObservable.observers.filter((observer) => !observer._willBeUnregistered).length;
        const created = vi.spyOn(UtilityLayerRenderer, "_CreateDefaultUtilityLayerFromScene");

        manager.dispose();
        scenePick.mockClear();
        for (let i = 0; i < 3; i++) {
            (feature as any)._onXRFrame({});
        }

        expect(scenePick).toHaveBeenCalledTimes(3);
        expect(created).not.toHaveBeenCalled();
        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBeNull();
        expect(scene.onAfterRenderCameraObservable.observers.filter((observer) => !observer._willBeUnregistered).length).toBe(observers - 1);
    });
});
