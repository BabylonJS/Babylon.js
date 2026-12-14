import { afterEach, describe, expect, it, vi } from "vitest";

import { Engine } from "core/Engines/engine.pure";
import { EngineFactory } from "core/Engines/engineFactory";
import { EngineStore } from "core/Engines/engineStore";
import { NullEngine } from "core/Engines/nullEngine.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";

// IsSupportedAsync requests a core WebGPU adapter, which resolves to null on
// compatibility-mode-only devices. EngineFactory must still honor an explicit
// featureLevel opt-in (e.g. "compatibility") instead of silently falling back,
// while leaving the no-opt-in fallback unchanged. The opt-in path probes for
// the requested adapter before constructing an engine, so an adapter miss
// falls back cleanly and a late initialization failure propagates.
describe("EngineFactory.CreateAsync", () => {
    const canvas = {} as HTMLCanvasElement;

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        for (const engine of EngineStore.Instances.slice()) {
            engine.dispose();
        }
    });

    function mockCoreAdapterUnsupported(requestAdapter: ReturnType<typeof vi.fn>): void {
        vi.spyOn(WebGPUEngine, "IsSupportedAsync", "get").mockReturnValue(Promise.resolve(false));
        vi.spyOn(Engine, "IsSupported", "get").mockReturnValue(false);
        vi.stubGlobal("navigator", { gpu: { requestAdapter } });
    }

    it("probes for the requested adapter and tries WebGPU when it exists", async () => {
        const requestAdapter = vi.fn().mockResolvedValue({});
        mockCoreAdapterUnsupported(requestAdapter);
        const webgpuEngine = new NullEngine();
        const createAsync = vi.spyOn(WebGPUEngine, "CreateAsync").mockResolvedValue(webgpuEngine as unknown as WebGPUEngine);

        const engine = await EngineFactory.CreateAsync(canvas, { featureLevel: "compatibility" });

        expect(requestAdapter).toHaveBeenCalledWith({ featureLevel: "compatibility" });
        expect(createAsync).toHaveBeenCalledWith(canvas, { featureLevel: "compatibility" });
        expect(engine).toBe(webgpuEngine);
    });

    it("falls back without constructing a WebGPU engine when no adapter exists at the requested featureLevel", async () => {
        const requestAdapter = vi.fn().mockResolvedValue(null);
        mockCoreAdapterUnsupported(requestAdapter);
        const createAsync = vi.spyOn(WebGPUEngine, "CreateAsync");
        const onDisposed = vi.fn();
        const observer = EngineStore.OnEnginesDisposedObservable.add(onDisposed);
        const options = { featureLevel: "compatibility" };

        try {
            const engine = await EngineFactory.CreateAsync(canvas, options);

            expect(requestAdapter).toHaveBeenCalledWith({ featureLevel: "compatibility" });
            expect(createAsync).not.toHaveBeenCalled();
            expect(engine).toBeInstanceOf(NullEngine);
            // No temporary WebGPU engine was registered and disposed, and the
            // caller's options did not inherit WebGPU defaults (e.g. antialias).
            expect(onDisposed).not.toHaveBeenCalled();
            expect(options).toEqual({ featureLevel: "compatibility" });
        } finally {
            observer.remove();
        }
    });

    it("propagates a late WebGPU initialization failure instead of falling back", async () => {
        const requestAdapter = vi.fn().mockResolvedValue({});
        mockCoreAdapterUnsupported(requestAdapter);
        const failure = new Error("GPUCanvasContext.configure() failed");
        vi.spyOn(WebGPUEngine, "CreateAsync").mockRejectedValue(failure);

        await expect(EngineFactory.CreateAsync(canvas, { featureLevel: "compatibility" })).rejects.toBe(failure);
    });

    it("does not probe or try WebGPU without an explicit featureLevel", async () => {
        const requestAdapter = vi.fn().mockResolvedValue({});
        mockCoreAdapterUnsupported(requestAdapter);
        const createAsync = vi.spyOn(WebGPUEngine, "CreateAsync");

        const engine = await EngineFactory.CreateAsync(canvas);

        expect(requestAdapter).not.toHaveBeenCalled();
        expect(createAsync).not.toHaveBeenCalled();
        expect(engine).toBeInstanceOf(NullEngine);
    });
});
