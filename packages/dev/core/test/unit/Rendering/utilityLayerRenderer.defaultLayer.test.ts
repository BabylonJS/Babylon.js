import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { UtilityLayerRenderer } from "core/Rendering/utilityLayerRenderer";
import { Scene } from "core/scene";
import { type Nullable } from "core/types";

interface IDefaultLayerKind {
    name: string;
    create: (scene: Scene) => UtilityLayerRenderer;
    current: () => Nullable<UtilityLayerRenderer>;
    lazy: () => UtilityLayerRenderer;
}

const Kinds: IDefaultLayerKind[] = [
    {
        name: "default layer",
        create: (scene) => UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(scene),
        current: () => UtilityLayerRenderer._DefaultUtilityLayer,
        lazy: () => UtilityLayerRenderer.DefaultUtilityLayer,
    },
    {
        name: "keep depth layer",
        create: (scene) => UtilityLayerRenderer._CreateDefaultKeepUtilityLayerFromScene(scene),
        current: () => UtilityLayerRenderer._DefaultKeepDepthUtilityLayer,
        lazy: () => UtilityLayerRenderer.DefaultKeepDepthUtilityLayer,
    },
];

describe("UtilityLayerRenderer default layers and scene disposal", () => {
    let engine: NullEngine;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        UtilityLayerRenderer._DefaultUtilityLayer = null;
        UtilityLayerRenderer._DefaultKeepDepthUtilityLayer = null;
    });

    afterEach(() => {
        engine.dispose();
        UtilityLayerRenderer._DefaultUtilityLayer = null;
        UtilityLayerRenderer._DefaultKeepDepthUtilityLayer = null;
    });

    const createScene = (name: string) => {
        const scene = new Scene(engine);
        new FreeCamera(name, new Vector3(0, 0, -5), scene);
        return scene;
    };

    // The pick an XR pointer does on the default layer: a ray against the meshes of the layer's scene
    const pickOnLayer = (layer: Nullable<UtilityLayerRenderer>) => {
        if (!layer) {
            return null;
        }
        const picked = layer.utilityLayerScene.pickWithRay(new Ray(new Vector3(0, 0, -5), new Vector3(0, 0, 1), 100));
        return picked && picked.hit ? picked.pickedMesh : null;
    };

    for (const kind of Kinds) {
        describe(kind.name, () => {
            it("keeps the layer of a live scene when the scene of the layer it replaced is disposed", () => {
                const sceneB = createScene("b");
                const sceneA = createScene("a");
                const layerB = kind.create(sceneB);
                const layerA = kind.create(sceneA);
                const target = CreateBox("target", { size: 1 }, layerA.utilityLayerScene);
                target.computeWorldMatrix(true);

                expect(kind.current()).toBe(layerA);
                expect(pickOnLayer(kind.current())).toBe(target);

                sceneB.dispose();

                expect(kind.current()).toBe(layerA);
                expect(pickOnLayer(kind.current())).toBe(target);
                // The lazy getter must not replace the live layer with a new, empty one
                expect(kind.lazy()).toBe(layerA);
                expect(layerB).not.toBe(layerA);
            });

            it("clears the layer when its own scene is disposed, with or without a replaced one", () => {
                const sceneB = createScene("b");
                const sceneA = createScene("a");
                kind.create(sceneB);
                const layerA = kind.create(sceneA);

                sceneA.dispose();
                expect(kind.current()).toBeNull();
                expect(layerA.utilityLayerScene.isDisposed).toBe(true);

                // The scene that owned the replaced layer has nothing to clear any more
                sceneB.dispose();
                expect(kind.current()).toBeNull();
            });

            it("clears a single default layer when its scene is disposed", () => {
                const scene = createScene("only");
                const layer = kind.create(scene);
                expect(kind.current()).toBe(layer);

                scene.dispose();
                expect(kind.current()).toBeNull();
            });

            it("keeps a layer created for the same scene after an earlier one", () => {
                const scene = createScene("same");
                kind.create(scene);
                const second = kind.create(scene);
                const other = createScene("other");
                const third = kind.create(other);

                scene.dispose();
                expect(kind.current()).toBe(third);
                expect(second).not.toBe(third);
            });
        });
    }

    it("clears each kind independently", () => {
        const sceneB = createScene("b");
        const sceneA = createScene("a");
        UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(sceneB);
        const keepDepthB = UtilityLayerRenderer._CreateDefaultKeepUtilityLayerFromScene(sceneB);
        const defaultA = UtilityLayerRenderer._CreateDefaultUtilityLayerFromScene(sceneA);

        expect(UtilityLayerRenderer._DefaultKeepDepthUtilityLayer).toBe(keepDepthB);

        sceneB.dispose();

        expect(UtilityLayerRenderer._DefaultUtilityLayer).toBe(defaultA);
        expect(UtilityLayerRenderer._DefaultKeepDepthUtilityLayer).toBeNull();
    });
});
