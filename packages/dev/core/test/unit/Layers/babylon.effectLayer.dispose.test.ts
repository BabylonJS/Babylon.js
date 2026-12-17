import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { GlowLayer } from "core/Layers/glowLayer";
import { HighlightLayer } from "core/Layers/highlightLayer";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { ThinHighlightLayer } from "core/Layers/thinHighlightLayer";
import { type ThinEffectLayer } from "core/Layers/thinEffectLayer";
import { type Effect } from "core/Materials/effect";
import { type EffectWrapper } from "core/Materials/effectRenderer";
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
