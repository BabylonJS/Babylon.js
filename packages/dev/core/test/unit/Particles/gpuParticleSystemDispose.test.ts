import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { GPUParticleSystem } from "core/Particles/gpuParticleSystem";
import { Scene } from "core/scene";

// Side-effect import to register the WebGL2ParticleSystem class
import "core/Particles/webgl2ParticleSystem";

describe("GPUParticleSystem releases what it creates", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const updateEffectRefs = () => {
        let refs = 0;
        const compiledEffects = (engine as unknown as { _compiledEffects: Record<string, { _refCount: number }> })._compiledEffects;
        for (const key in compiledEffects) {
            if (key.startsWith("gpuUpdateParticles+")) {
                refs += compiledEffects[key]._refCount;
            }
        }
        return refs;
    };

    it("releases its update effect and lines index buffer on dispose", () => {
        const ps = new GPUParticleSystem("test", { capacity: 100 }, scene);
        ps._recreateUpdateEffect();
        expect(updateEffectRefs()).toBe(1);
        const linesIndexBuffer = (ps as any)._linesIndexBufferUseInstancing;
        const releaseBuffer = vi.spyOn(engine, "_releaseBuffer");

        ps.dispose();

        expect(updateEffectRefs()).toBe(0);
        expect(releaseBuffer).toHaveBeenCalledWith(linesIndexBuffer);
    });

    it("releases the previous update effect when its defines change", () => {
        const ps = new GPUParticleSystem("test", { capacity: 100 }, scene);
        ps._recreateUpdateEffect();

        ps.addSizeGradient(0, 1);
        ps._recreateUpdateEffect();
        ps.removeSizeGradient(0);
        ps._recreateUpdateEffect();

        expect(updateEffectRefs()).toBe(1);
        ps.dispose();
        expect(updateEffectRefs()).toBe(0);
    });
});
