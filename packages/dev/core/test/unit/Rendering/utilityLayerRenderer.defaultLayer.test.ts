import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { GizmoManager } from "core/Gizmos/gizmoManager";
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

    // Observable.remove() defers the removal: count the observers a notification still reaches
    const liveObservers = (scene: Scene) => scene.onDisposeObservable.observers.filter((observer) => !observer._willBeUnregistered).length;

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

            // What GUI3DManager.dispose() does: it disposes its layer while the scene stays live
            it("stops being the default when it is disposed while its scene stays live, and the lazy getter then creates a live layer", () => {
                const scene = createScene("live");
                const layer = kind.create(scene);

                layer.dispose();

                expect(kind.current()).toBeNull();
                const next = kind.lazy();
                expect(next).not.toBe(layer);
                expect(next.utilityLayerScene.isDisposed).toBe(false);
                expect(next.originalScene).toBe(scene);
                expect(kind.current()).toBe(next);
            });

            it("does not keep a layer disposed while its scene stays live as the default once the scene of the layer it replaced is disposed", () => {
                const sceneB = createScene("b");
                const sceneA = createScene("a");
                kind.create(sceneB);
                const layerA = kind.create(sceneA);

                layerA.dispose();
                sceneB.dispose();

                expect(kind.current()).toBeNull();
                const next = kind.lazy();
                expect(next).not.toBe(layerA);
                expect(next.utilityLayerScene.isDisposed).toBe(false);
            });

            it("does not clear a later default when a former default is disposed again", () => {
                const sceneB = createScene("b");
                const sceneA = createScene("a");
                const layerB = kind.create(sceneB);
                layerB.dispose();
                const layerA = kind.create(sceneA);

                layerB.dispose();
                sceneB.dispose();

                expect(kind.current()).toBe(layerA);
                expect(layerA.utilityLayerScene.isDisposed).toBe(false);
            });

            it("leaves no observer on a live scene for the default layers it created and disposed", () => {
                const scene = createScene("live");
                const observers = liveObservers(scene);

                for (let i = 0; i < 3; i++) {
                    kind.create(scene).dispose();
                }

                expect(liveObservers(scene)).toBe(observers);
                expect(kind.current()).toBeNull();
            });

            // While a default layer is torn down it is still the shared one: code that runs from its teardown and compares
            // against the default (GizmoManager.dispose() disposes the layers it holds that are not the default ones) must
            // not take it for its own and dispose it again.
            describe("teardown", () => {
                const triggers: { name: string; run: (layer: UtilityLayerRenderer, scene: Scene) => void }[] = [
                    { name: "the layer is disposed", run: (layer) => layer.dispose() },
                    { name: "its scene is disposed", run: (_layer, scene) => scene.dispose() },
                ];
                const cleanups: { name: string; prepare: (layer: UtilityLayerRenderer, scene: Scene) => () => void }[] = [
                    {
                        name: "disposes a GizmoManager that uses the default layers",
                        prepare: (_layer, scene) => {
                            const gizmoManager = new GizmoManager(scene);
                            return () => gizmoManager.dispose();
                        },
                    },
                    { name: "disposes the layer", prepare: (layer) => () => layer.dispose() },
                ];
                const cases = triggers.flatMap((trigger) =>
                    cleanups.map((cleanup) => ({ trigger, cleanup, name: `${trigger.name} and an observer of its teardown ${cleanup.name}` }))
                );

                it.each(cases)("tears the layer down once when $name", ({ trigger, cleanup }) => {
                    const scene = createScene("live");
                    const layer = kind.create(scene);
                    // The other default layer (GizmoManager uses both) is not involved and must stay.
                    const other = Kinds.find((otherKind) => otherKind !== kind)!;
                    const otherLayer = other.create(scene);
                    const run = cleanup.prepare(layer, scene);
                    const sceneDispose = vi.spyOn(layer.utilityLayerScene, "dispose");
                    let defaultDuringTeardown: Nullable<UtilityLayerRenderer> = null;
                    const onTeardown = vi.fn(() => {
                        defaultDuringTeardown = kind.current();
                        run();
                    });
                    layer.utilityLayerScene.onDisposeObservable.add(onTeardown);

                    trigger.run(layer, scene);

                    expect(onTeardown).toHaveBeenCalledOnce();
                    expect(sceneDispose).toHaveBeenCalledOnce();
                    expect(defaultDuringTeardown).toBe(layer);
                    expect(layer.utilityLayerScene.isDisposed).toBe(true);
                    expect(kind.current()).toBeNull();
                    if (trigger.name === "the layer is disposed") {
                        expect(other.current()).toBe(otherLayer);
                        expect(otherLayer.utilityLayerScene.isDisposed).toBe(false);
                    }
                });

                it("keeps a default layer created from the teardown of the one it replaces", () => {
                    const scene = createScene("live");
                    const layer = kind.create(scene);
                    let replacement: Nullable<UtilityLayerRenderer> = null;
                    layer.utilityLayerScene.onDisposeObservable.add(() => {
                        replacement = kind.create(scene);
                    });

                    layer.dispose();

                    expect(replacement).not.toBeNull();
                    expect(kind.current()).toBe(replacement);
                    expect(replacement!.utilityLayerScene.isDisposed).toBe(false);
                });

                it("clears the slot when the teardown throws, and can be disposed again", () => {
                    const scene = createScene("live");
                    const layer = kind.create(scene);
                    vi.spyOn(layer.utilityLayerScene, "dispose").mockImplementationOnce(() => {
                        throw new Error("teardown failed");
                    });

                    expect(() => layer.dispose()).toThrow("teardown failed");
                    expect(kind.current()).toBeNull();

                    layer.dispose();
                    expect(layer.utilityLayerScene.isDisposed).toBe(true);
                });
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
