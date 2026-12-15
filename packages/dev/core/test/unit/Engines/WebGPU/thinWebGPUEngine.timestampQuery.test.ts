import { describe, expect, it } from "vitest";
import { ThinWebGPUEngine } from "core/Engines/thinWebGPUEngine";

type TimestampQueryFixture = Pick<ThinWebGPUEngine, "enableGPUTimingMeasurements" | "gpuTimeInFrameForMainPass"> & {
    _timestampQuery?: { enable: boolean };
};

describe("ThinWebGPUEngine.enableGPUTimingMeasurements", () => {
    it("returns false and ignores (does not defer) writes before _timestampQuery is initialized", () => {
        const engine = Object.create(ThinWebGPUEngine.prototype) as TimestampQueryFixture;

        expect(engine.enableGPUTimingMeasurements).toBe(false);
        expect(() => {
            engine.enableGPUTimingMeasurements = true;
            engine.enableGPUTimingMeasurements = false;
            engine.enableGPUTimingMeasurements = true;
        }).not.toThrow();
        expect(engine.enableGPUTimingMeasurements).toBe(false);
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();

        // Once _timestampQuery is created later (e.g. during initAsync), prior writes are not replayed.
        engine._timestampQuery = { enable: false };
        expect(engine.enableGPUTimingMeasurements).toBe(false);
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();
    });

    it("delegates get/set to _timestampQuery once initialized", () => {
        const engine = Object.create(ThinWebGPUEngine.prototype) as TimestampQueryFixture;
        engine._timestampQuery = { enable: false };

        expect(engine.enableGPUTimingMeasurements).toBe(false);
        engine.enableGPUTimingMeasurements = true;
        expect(engine.enableGPUTimingMeasurements).toBe(true);
        const perfCounter = engine.gpuTimeInFrameForMainPass;
        expect(perfCounter).toBeDefined();

        // Re-assigning the same value is a no-op and preserves the existing counter.
        engine.enableGPUTimingMeasurements = true;
        expect(engine.gpuTimeInFrameForMainPass).toBe(perfCounter);

        engine.enableGPUTimingMeasurements = false;
        expect(engine.enableGPUTimingMeasurements).toBe(false);
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();
    });
});
