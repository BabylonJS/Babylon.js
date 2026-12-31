import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { SelectionOutlineLayer } from "core/Layers/selectionOutlineLayer";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { ThinHighlightLayer } from "core/Layers/thinHighlightLayer";
import { type ThinEffectLayer } from "core/Layers/thinEffectLayer";
import { type Effect } from "core/Materials/effect";
import { type EffectWrapper } from "core/Materials/effectRenderer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Color3 } from "core/Maths/math.color";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import "core/Layers/effectLayerSceneComponent";

// The thin layer owns the blur/pass wrappers it creates (the effect layer only lends them to its post processes),
// so it must release their effects, else they stay in the engine's compiled effects for good
describe("Effect layer post process wrappers", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        scene.dispose();
        engine.dispose();
    });

    // Number of wrappers using each effect
    const usesByEffect = (wrappers: EffectWrapper[]) => {
        const uses = new Map<Effect, number>();
        for (const wrapper of wrappers) {
            uses.set(wrapper.effect, (uses.get(wrapper.effect) ?? 0) + 1);
        }
        return uses;
    };
    const compiledEffects = () => Object.values((engine as any)._compiledEffects as { [key: string]: Effect });

    it.each([
        { name: "GlowLayer", create: () => new GlowLayer("glow", scene) },
        { name: "HighlightLayer", create: () => new HighlightLayer("highlight", scene) },
    ])("$name releases the effects of its wrappers when disposed", ({ create }) => {
        const layer = create();
        const wrappers = [...((layer as any)._thinEffectLayer as ThinEffectLayer)._postProcesses];
        const effects = [...usesByEffect(wrappers).keys()];
        expect(effects.length).toBeGreaterThan(0);

        layer.dispose();

        for (const effect of effects) {
            expect(effect.isDisposed).toBe(true);
            expect(compiledEffects()).not.toContain(effect);
        }
    });

    it.each([
        { name: "ThinGlowLayer", create: () => new ThinGlowLayer("glow", scene, undefined, true) },
        { name: "ThinHighlightLayer", create: () => new ThinHighlightLayer("highlight", scene, undefined, true) },
    ])("$name releases the wrappers it replaces and reuses their effects", ({ create }) => {
        const layer = create();
        const previousUses = usesByEffect(layer._postProcesses);

        // Called again by the effect layer when the size of its textures changes
        layer._createTextureAndPostProcesses();

        const uses = usesByEffect(layer._postProcesses);
        expect([...uses.keys()]).toEqual([...previousUses.keys()]);
        for (const [effect, count] of uses) {
            expect(effect.isDisposed).toBe(false);
            expect(effect._refCount).toBe(count);
        }

        layer.dispose();

        for (const effect of uses.keys()) {
            expect(effect.isDisposed).toBe(true);
        }
    });
});

describe("Disposed effect layers", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        box = CreateBox("box", {}, scene);
    });

    afterEach(async () => {
        await vi.dynamicImportSettled();
        scene.dispose();
        engine.dispose();
    });

    it.each([
        { name: "GlowLayer", create: () => new GlowLayer("glow", scene) },
        { name: "HighlightLayer", create: () => new HighlightLayer("highlight", scene) },
        { name: "SelectionOutlineLayer", create: () => new SelectionOutlineLayer("outline", scene) },
    ])("$name leaves no object renderer in the scene", ({ create }) => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        const renderers = scene.objectRenderers.slice();

        const layer = create();
        expect(scene.objectRenderers.filter((renderer) => renderer.name.startsWith("ObjectRenderer for thin effect layer"))).toHaveLength(1);
        expect((layer as any)._mainTexture.renderPassId).toBe((layer as any)._thinEffectLayer.objectRenderer.renderPassId);

        layer.dispose();
        expect(scene.objectRenderers).toEqual(renderers);
        camera.dispose();
    });

    it("renders the layer with the camera of its options", () => {
        const camera = new FreeCamera("camera", Vector3.Zero(), scene);
        for (const layer of [new GlowLayer("glow", scene, { camera }), new HighlightLayer("highlight", scene, { camera }), new ThinGlowLayer("thin", scene, { camera }, true)]) {
            const thinLayer: ThinEffectLayer = layer instanceof ThinGlowLayer ? layer : (layer as any)._thinEffectLayer;
            expect(thinLayer.objectRenderer.activeCamera).toBe(camera);
            layer.dispose();
        }
    });

    it("HighlightLayer stops observing a mesh when the mesh is removed and when the layer is disposed", () => {
        vi.useFakeTimers();
        try {
            const observables = [box.onDisposeObservable, box.onBeforeBindObservable, box.onAfterRenderObservable];
            const counts = () => {
                // the observers are removed in a timer
                vi.runAllTimers();
                return observables.map((observable) => observable.observers.length);
            };
            const initialCounts = counts();
            const layer = new HighlightLayer("highlight", scene);
            for (let i = 0; i < 3; i++) {
                layer.addMesh(box, Color3.Red());
                layer.removeMesh(box);
            }
            expect(counts()).toEqual(initialCounts);

            layer.addMesh(box, Color3.Red());
            expect(counts()).not.toEqual(initialCounts);
            layer.dispose();
            expect(counts()).toEqual(initialCounts);
        } finally {
            vi.useRealTimers();
        }
    });

    it("GlowLayer stops observing a mesh that uses its own material", () => {
        vi.useFakeTimers();
        try {
            const count = () => {
                vi.runAllTimers();
                return box.onDisposeObservable.observers.length;
            };
            const initialCount = count();
            const layer = new GlowLayer("glow", scene);
            layer.referenceMeshToUseItsOwnMaterial(box);
            layer.referenceMeshToUseItsOwnMaterial(box);
            expect(count()).toBe(initialCount + 1);
            layer.unReferenceMeshFromUsingItsOwnMaterial(box);
            expect(count()).toBe(initialCount);

            layer.referenceMeshToUseItsOwnMaterial(box);
            layer.dispose();
            expect(count()).toBe(initialCount);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        { name: "GlowLayer", observe: () => new GlowLayer("glow", scene).referenceMeshToUseItsOwnMaterial(box) },
        { name: "HighlightLayer", observe: () => new HighlightLayer("highlight", scene).addMesh(box, Color3.Red()) },
    ])("$name doesn't keep the other observers from the disposal of a mesh", ({ observe }) => {
        const onDispose = vi.fn();
        observe();
        box.onDisposeObservable.add(onDispose);

        box.dispose();

        expect(onDispose).toHaveBeenCalledOnce();
    });

    it("GlowLayer forgets the disposed meshes that use their own material", () => {
        const layer = new GlowLayer("glow", scene);
        layer.referenceMeshToUseItsOwnMaterial(box);
        const thinLayer = (layer as any)._thinEffectLayer;
        expect(thinLayer._meshesUsingTheirOwnMaterials).toEqual([box.uniqueId]);
        box.dispose();
        expect(thinLayer._meshesUsingTheirOwnMaterials).toEqual([]);
    });
});
