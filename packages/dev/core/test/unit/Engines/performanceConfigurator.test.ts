import { NullEngine } from "core/Engines/nullEngine";
import { PerformanceConfigurator } from "core/Engines/performanceConfigurator";
import { Matrix } from "core/Maths/math.vector";
import { describe, expect, it } from "vitest";

// Created before any engine, like the module level temporary matrices of the library
const EarlyMatrix = new Matrix();

describe("PerformanceConfigurator.SetMatrixPrecision", () => {
    it("tracks the matrices created before the first engine weakly, so that the ones dropped can be collected", () => {
        const tracked = PerformanceConfigurator.MatrixTrackedMatrices!;
        expect(tracked).not.toContain(EarlyMatrix);
        expect(tracked.some((entry) => entry.deref() === EarlyMatrix)).toBe(true);
    });

    it("switches the matrices created before the first engine to 64 bits when a 64 bits engine follows a 32 bits one", () => {
        const engine32 = new NullEngine();
        expect(EarlyMatrix.m).toBeInstanceOf(Float32Array);

        const engine64 = new NullEngine({ renderWidth: 256, renderHeight: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1, useHighPrecisionMatrix: true });
        expect(PerformanceConfigurator.MatrixUse64Bits).toBe(true);
        expect(EarlyMatrix.m).not.toBeInstanceOf(Float32Array);

        EarlyMatrix.setTranslationFromFloats(1e9 + 0.25, 0, 0);
        expect(EarlyMatrix.m[12]).toBe(1e9 + 0.25);

        engine64.dispose();
        engine32.dispose();
    });
});
