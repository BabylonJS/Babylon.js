/**
 * @vitest-environment happy-dom
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { EngineStore } from "core/Engines/engineStore";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { type Effect } from "core/Materials/effect.pure";
import { Deferred } from "core/Misc/deferred";
import { Logger } from "core/Misc/logger";
import { Observable } from "core/Misc/observable.pure";

// A shader module that compiles without messages
function CreateShaderModule(): GPUShaderModule {
    return { getCompilationInfo: async () => ({ messages: [] }) } as unknown as GPUShaderModule;
}

function MockWebGPU() {
    const device = {
        features: new Set(),
        limits: {},
        addEventListener: vi.fn(),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
        createCommandEncoder: vi.fn(),
        createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn() })),
        createSampler: vi.fn(),
        createShaderModule: vi.fn((_descriptor: GPUShaderModuleDescriptor) => CreateShaderModule()),
        destroy: vi.fn(),
        queue: { writeBuffer: vi.fn() },
    };
    vi.stubGlobal("navigator", {
        userAgent: navigator.userAgent,
        gpu: {
            getPreferredCanvasFormat: () => "bgra8unorm",
            requestAdapter: vi.fn().mockResolvedValue({ features: new Set(), limits: {}, info: {}, requestDevice: vi.fn().mockResolvedValue(device) }),
        },
    });
    return device;
}

function CreateEngineWithoutSwapChain(): WebGPUEngine {
    const engine = new WebGPUEngine(document.createElement("canvas"));
    return Object.assign(engine, { _initializeContextAndSwapChain: vi.fn(), _initializeMainAttachments: vi.fn(), resize: vi.fn() });
}

describe("WebGPUEngine clear quad initialization", () => {
    afterEach(() => {
        for (const engine of EngineStore.Instances.slice()) {
            engine.dispose();
        }
        vi.doUnmock("core/ShadersWGSL/clearQuad.vertex");
        vi.unstubAllGlobals();
    });

    it("waits for the clear quad shaders before completing initAsync", async () => {
        const shaderImportStarted = new Deferred<void>();
        const finishShaderImport = new Deferred<void>();
        vi.doMock("core/ShadersWGSL/clearQuad.vertex", async (importOriginal) => {
            shaderImportStarted.resolve();
            await finishShaderImport.promise;
            return await importOriginal();
        });

        const device = MockWebGPU();
        const engine = CreateEngineWithoutSwapChain();

        const initialized = vi.fn();
        const initialization = (async () => {
            await engine.initAsync();
            initialized();
        })();
        try {
            await shaderImportStarted.promise;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(initialized).not.toHaveBeenCalled();
        } finally {
            finishShaderImport.resolve();
            await initialization;
        }

        expect(device.createShaderModule).toHaveBeenCalledWith(expect.objectContaining({ label: "vertex" }));
        expect(device.createShaderModule).toHaveBeenCalledWith(expect.objectContaining({ label: "fragment" }));
    });

    it("completes initAsync when the clear effect becomes ready during error observer registration", async () => {
        MockWebGPU();
        const engine = CreateEngineWithoutSwapChain();
        const becameReady = vi.fn();
        vi.spyOn(engine, "createEffect").mockImplementation((...args) => {
            const effect = WebGPUEngine.prototype.createEffect.call(engine, ...args);
            // Report the synchronously compiled WGSL effect as pending until observer setup.
            const isReady = vi.spyOn(effect, "isReady").mockReturnValue(false);
            effect.onErrorObservable = new Observable<Effect>(() => {
                isReady.mockRestore();
                effect.onCompileObservable.notifyObservers(effect);
                effect.onCompileObservable.clear();
                becameReady();
            });
            return effect;
        });

        await engine.initAsync();

        expect(becameReady).toHaveBeenCalledOnce();
    });

    it("rejects creation and releases the engine when clear quad preparation fails", async () => {
        const device = MockWebGPU();
        device.createShaderModule.mockImplementation(({ label }) => {
            if (label === "vertex") {
                throw new Error("clear quad shader failed");
            }
            return CreateShaderModule();
        });

        await expect(WebGPUEngine.CreateAsync(document.createElement("canvas"))).rejects.toThrow("clear quad shader failed");

        expect(device.destroy).toHaveBeenCalledOnce();
        expect(EngineStore.Instances).toHaveLength(0);
    });
});

describe("WebGPUEngine context restoration", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // The members _flagContextRestored() uses, after the effects were rebuilt for the restored device (their modules still compiling)
    function CreateRestoredEngine(whenClearQuadReadyAsync: () => Promise<void>) {
        const engine = Object.create(WebGPUEngine.prototype) as WebGPUEngine;
        const restored = vi.fn();
        Object.assign(engine, {
            _device: {},
            _isDisposed: false,
            _contextWasLost: true,
            _clearQuad: { whenReadyAsync: whenClearQuadReadyAsync },
            onContextRestoredObservable: new Observable<WebGPUEngine>(),
        });
        engine.onContextRestoredObservable.add(restored);
        const flagContextRestored = () => (engine as unknown as { _flagContextRestored: () => void })._flagContextRestored();
        return { engine, restored, flagContextRestored };
    }

    it("resumes rendering once the rebuilt clear quad effect is ready, which a clear in onContextRestoredObservable draws with", async () => {
        const clearQuadReady = new Deferred<void>();
        const { engine, restored, flagContextRestored } = CreateRestoredEngine(async () => await clearQuadReady.promise);
        vi.spyOn(Logger, "Warn").mockImplementation(() => {});

        flagContextRestored();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(restored).not.toHaveBeenCalled();
        expect((engine as unknown as { _contextWasLost: boolean })._contextWasLost).toBe(true);

        clearQuadReady.resolve();
        await vi.waitFor(() => expect(restored).toHaveBeenCalledOnce());
        expect((engine as unknown as { _contextWasLost: boolean })._contextWasLost).toBe(false);
    });

    it("does not flag the context restored when the rebuilt clear quad effect fails to compile", async () => {
        const { restored, flagContextRestored } = CreateRestoredEngine(async () => await Promise.reject(new Error("clear quad shader failed")));
        const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});

        flagContextRestored();

        await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("clear quad shader failed")));
        expect(restored).not.toHaveBeenCalled();
    });
});
