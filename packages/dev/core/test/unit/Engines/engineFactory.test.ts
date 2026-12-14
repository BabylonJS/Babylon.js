import { afterEach, describe, expect, it, vi } from "vitest";

import { Engine } from "core/Engines/engine.pure";
import { EngineFactory } from "core/Engines/engineFactory";
import { EngineStore } from "core/Engines/engineStore";
import { NullEngine } from "core/Engines/nullEngine.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";

// IsSupportedAsync requests a core WebGPU adapter, which resolves to null on
// compatibility-mode-only devices. EngineFactory must still honor an explicit
// featureLevel opt-in (e.g. "compatibility") instead of silently falling back,
// while leaving the no-opt-in fallback unchanged.
describe("EngineFactory.CreateAsync", () => {
    const canvas = {} as HTMLCanvasElement;

    afterEach(() => {
        vi.restoreAllMocks();
        for (const engine of EngineStore.Instances.slice()) {
            engine.dispose();
        }
    });

    function mockCoreAdapterUnsupported(): void {
        vi.spyOn(WebGPUEngine, "IsSupportedAsync", "get").mockReturnValue(Promise.resolve(false));
        vi.spyOn(Engine, "IsSupported", "get").mockReturnValue(false);
    }

    it("tries WebGPU when a featureLevel is explicitly requested", async () => {
        mockCoreAdapterUnsupported();
        const webgpuEngine = new NullEngine();
        const createAsync = vi.spyOn(WebGPUEngine, "CreateAsync").mockResolvedValue(webgpuEngine as unknown as WebGPUEngine);

        const engine = await EngineFactory.CreateAsync(canvas, { featureLevel: "compatibility" });

        expect(createAsync).toHaveBeenCalledWith(canvas, { featureLevel: "compatibility" });
        expect(engine).toBe(webgpuEngine);
    });

    it("falls back when no adapter exists at the requested featureLevel", async () => {
        mockCoreAdapterUnsupported();
        vi.spyOn(WebGPUEngine, "CreateAsync").mockRejectedValue(new Error("Could not retrieve a WebGPU adapter"));

        const engine = await EngineFactory.CreateAsync(canvas, { featureLevel: "compatibility" });

        expect(engine).toBeInstanceOf(NullEngine);
    });

    it("does not try WebGPU without an explicit featureLevel", async () => {
        mockCoreAdapterUnsupported();
        const createAsync = vi.spyOn(WebGPUEngine, "CreateAsync");

        const engine = await EngineFactory.CreateAsync(canvas);

        expect(createAsync).not.toHaveBeenCalled();
        expect(engine).toBeInstanceOf(NullEngine);
    });
});
