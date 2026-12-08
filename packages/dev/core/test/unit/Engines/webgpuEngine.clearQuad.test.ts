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
