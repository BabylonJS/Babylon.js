import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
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
});
