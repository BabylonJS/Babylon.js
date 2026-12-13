import { describe, expect, it } from "vitest";
import { ThinWebGPUEngine } from "core/Engines/thinWebGPUEngine";

describe("ThinWebGPUEngine.enableGPUTimingMeasurements", () => {
    it("returns false and ignores writes before _timestampQuery is initialized", () => {
        const engine = Object.create(ThinWebGPUEngine.prototype) as ThinWebGPUEngine;

        expect(engine.enableGPUTimingMeasurements).toBe(false);
        expect(() => {
            engine.enableGPUTimingMeasurements = true;
            engine.enableGPUTimingMeasurements = false;
        }).not.toThrow();
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();
    });

    it("delegates get/set to _timestampQuery once initialized", () => {
        const engine = Object.create(ThinWebGPUEngine.prototype) as ThinWebGPUEngine & {
            _timestampQuery: { enable: boolean };
        };
        engine._timestampQuery = { enable: false };

        expect(engine.enableGPUTimingMeasurements).toBe(false);
        engine.enableGPUTimingMeasurements = true;
        expect(engine.enableGPUTimingMeasurements).toBe(true);
        expect(engine.gpuTimeInFrameForMainPass).toBeDefined();

        engine.enableGPUTimingMeasurements = false;
        expect(engine.enableGPUTimingMeasurements).toBe(false);
        expect(engine.gpuTimeInFrameForMainPass).toBeUndefined();
    });
});
