import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { ThinPassCubePostProcess } from "core/PostProcesses/thinPassPostProcess";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("ThinPassCubePostProcess", () => {
    let engine: NullEngine;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
    });

    afterEach(() => {
        engine.dispose();
    });

    const cachedEffects = () => Object.values((engine as any)._compiledEffects as { [key: string]: Effect });

    it("keeps the effect of each face it showed, so that going back to a face does not create a new effect", async () => {
        const pass = new ThinPassCubePostProcess("passCube", engine);
        await pass.effect.whenCompiledAsync();
        const positiveX = pass.effect;
        pass.face = 1;
        await pass.effect.whenCompiledAsync();
        const negativeX = pass.effect;
        expect(negativeX).not.toBe(positiveX);

        // After the warm-up, the pass alternates between the two compiled effects
        const effectIds = new Set<number>();
        for (let i = 0; i < 6; i++) {
            pass.face = i % 2;
            await pass.effect.whenCompiledAsync();
            expect(pass.effect.isReady()).toBe(true);
            effectIds.add(pass.effect.uniqueId);
        }

        expect(effectIds).toEqual(new Set([positiveX.uniqueId, negativeX.uniqueId]));
        expect(positiveX.isDisposed).toBe(false);
        expect(negativeX.isDisposed).toBe(false);
        // One reference for the face, one for the current effect of the wrapper
        expect(positiveX._refCount).toBe(1);
        expect(negativeX._refCount).toBe(2);
        expect(new Set(cachedEffects())).toEqual(new Set([positiveX, negativeX]));

        pass.dispose();
        expect(positiveX.isDisposed).toBe(true);
        expect(negativeX.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("keeps a single reference when the face does not change", () => {
        const pass = new ThinPassCubePostProcess("passCube", engine);
        const effect = pass.effect;

        pass.face = 0;
        pass.face = 0;

        expect(pass.effect).toBe(effect);
        expect(effect._refCount).toBe(2);
        pass.dispose();
        expect(effect.isDisposed).toBe(true);
    });
});
