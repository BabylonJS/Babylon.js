import { describe, expect, it } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine";

describe("WebGPUEngine capabilities", () => {
    it("reports the color attachment bytes per sample of the device", () => {
        const engine = new WebGPUEngine({} as HTMLCanvasElement) as any;
        engine._device = {};
        engine._deviceEnabledExtensions = [];
        engine._deviceLimits = { maxColorAttachmentBytesPerSample: 64 };
        engine._initializeLimits();
        expect(engine.getCaps().maxColorAttachmentBytesPerSample).toBe(64);
    });
});
