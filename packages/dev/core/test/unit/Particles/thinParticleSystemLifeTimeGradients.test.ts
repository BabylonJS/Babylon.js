import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ParticleSystem } from "core/Particles/particleSystem";
import { Scene } from "core/scene";

vi.mock("core/Shaders/particles.vertex", () => ({}));
vi.mock("core/Shaders/particles.fragment", () => ({}));

describe("ParticleSystem lifeTime gradients", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function emitParticleAtFrame(ps: ParticleSystem, actualFrame: number) {
        ps.manualEmitCount = 1;
        ps.start();
        ps._actualFrame = actualFrame;
        ps.animate(true);
        expect(ps.particles).toHaveLength(1);
        return ps.particles[0];
    }

    it("computes a finite lifeTime with a single lifeTime gradient stop", () => {
        const ps = new ParticleSystem("single-stop", 10, scene);
        ps.targetStopDuration = 10;
        ps.addLifeTimeGradient(0.5, 2.5);

        const particle = emitParticleAtFrame(ps, 0);

        expect(particle.lifeTime).toBe(2.5);
        ps.dispose();
    });

    it("clamps lifeTime to the first stop when ratio is below the first gradient", () => {
        const ps = new ParticleSystem("below-first", 10, scene);
        ps.targetStopDuration = 10;
        ps.addLifeTimeGradient(0.2, 1.5);
        ps.addLifeTimeGradient(0.8, 4.5);

        const particle = emitParticleAtFrame(ps, 0);

        expect(particle.lifeTime).toBe(1.5);
        ps.dispose();
    });

    it("clamps lifeTime to the last stop when ratio is above the last gradient", () => {
        const ps = new ParticleSystem("above-last", 10, scene);
        ps.targetStopDuration = 10;
        ps.addLifeTimeGradient(0.2, 1.5);
        ps.addLifeTimeGradient(0.8, 4.5);

        const particle = emitParticleAtFrame(ps, 9);

        expect(particle.lifeTime).toBe(4.5);
        ps.dispose();
    });

    it("interpolates lifeTime between gradient stops", () => {
        const ps = new ParticleSystem("in-range", 10, scene);
        ps.targetStopDuration = 10;
        ps.addLifeTimeGradient(0.2, 1.5);
        ps.addLifeTimeGradient(0.8, 4.5);

        const particle = emitParticleAtFrame(ps, 5 - ps.updateSpeed * ps.preWarmStepOffset);

        expect(particle.lifeTime).toBeCloseTo(3.0, 5);
        ps.dispose();
    });

    it("keeps lifeTime within [factor1, factor2] when clamping a range gradient", () => {
        const ps = new ParticleSystem("range-stop", 10, scene);
        ps.targetStopDuration = 10;
        ps.addLifeTimeGradient(0.5, 2.0, 4.0);

        const particle = emitParticleAtFrame(ps, 0);

        expect(Number.isFinite(particle.lifeTime)).toBe(true);
        expect(particle.lifeTime).toBeGreaterThanOrEqual(2.0);
        expect(particle.lifeTime).toBeLessThanOrEqual(4.0);
        ps.dispose();
    });
});
