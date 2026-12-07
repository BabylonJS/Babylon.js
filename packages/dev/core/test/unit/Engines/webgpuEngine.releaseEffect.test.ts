import { describe, expect, it, vi } from "vitest";

import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Observable } from "core/Misc/observable";
import { WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import type { WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import type { Effect } from "core/Materials/effect";
import type { UniformBuffer } from "core/Materials/uniformBuffer";

// Only the members WebGPUEngine._releaseEffect() and _deletePipelineContext() use, so the real methods can run without a GPU.
function CreateEngine(compiledEffects: { [key: string]: Effect } = {}): WebGPUEngine {
    return {
        _compiledEffects: compiledEffects,
        _deletePipelineContext: WebGPUEngine.prototype._deletePipelineContext,
        _releaseEffect: WebGPUEngine.prototype._releaseEffect,
        releaseEffects: WebGPUEngine.prototype.releaseEffects,
        onReleaseEffectsObservable: new Observable(),
    } as unknown as WebGPUEngine;
}

// A real WebGPUPipelineContext whose left-over uniform buffer is a spy.
function CreatePipelineContext(engine: WebGPUEngine): { pipelineContext: WebGPUPipelineContext; disposeLeftOver: ReturnType<typeof vi.fn> } {
    const pipelineContext = new WebGPUPipelineContext({} as WebGPUShaderProcessingContext, engine);
    const disposeLeftOver = vi.fn();
    pipelineContext.uniformBuffer = { dispose: disposeLeftOver } as unknown as UniformBuffer;
    return { pipelineContext, disposeLeftOver };
}

function CreateEffect(key: string, pipelineContext: WebGPUPipelineContext | undefined): Effect {
    return { _key: key, getPipelineContext: () => pipelineContext } as unknown as Effect;
}

function ReleaseEffect(engine: WebGPUEngine, effect: Effect): void {
    WebGPUEngine.prototype._releaseEffect.call(engine, effect);
}

describe("WebGPUEngine._releaseEffect", () => {
    it("disposes the pipeline context of an effect that is not in the compiled effects cache", () => {
        // e.g. an EffectWrapper with useShaderStore: false builds its effect with new Effect(...), which is never cached
        const engine = CreateEngine();
        const { pipelineContext, disposeLeftOver } = CreatePipelineContext(engine);

        ReleaseEffect(engine, CreateEffect("uncached", pipelineContext));

        expect(disposeLeftOver).toHaveBeenCalledOnce();
    });

    it("removes a cached effect from the cache and disposes its pipeline context", () => {
        const compiledEffects: { [key: string]: Effect } = {};
        const engine = CreateEngine(compiledEffects);
        const { pipelineContext, disposeLeftOver } = CreatePipelineContext(engine);
        const effect = CreateEffect("cached", pipelineContext);
        compiledEffects["cached"] = effect;

        ReleaseEffect(engine, effect);

        expect(compiledEffects["cached"]).toBeUndefined();
        expect(disposeLeftOver).toHaveBeenCalledOnce();
    });

    it("does nothing for an effect that has no pipeline context yet", () => {
        const engine = CreateEngine();

        expect(() => ReleaseEffect(engine, CreateEffect("not-compiled", undefined))).not.toThrow();
    });
});

describe("WebGPUEngine._deletePipelineContext", () => {
    it("disposes the left-over uniform buffer of the pipeline context", () => {
        // also called by Effect for the previous pipeline context when an effect is rebuilt
        const engine = CreateEngine();
        const { pipelineContext, disposeLeftOver } = CreatePipelineContext(engine);

        engine._deletePipelineContext(pipelineContext);

        expect(disposeLeftOver).toHaveBeenCalledOnce();
    });
});

describe("WebGPUEngine.releaseEffects", () => {
    // Effect registers this observer in its constructor: releaseEffects() force-disposes every effect, which calls _releaseEffect()
    function CreateObservedEffect(engine: WebGPUEngine, key: string, pipelineContext: WebGPUPipelineContext): Effect {
        const effect = CreateEffect(key, pipelineContext);
        engine.onReleaseEffectsObservable.addOnce(() => ReleaseEffect(engine, effect));
        return effect;
    }

    it("keeps the left-over uniform buffers of the effects it releases, which can still be in use", () => {
        // a ShaderMaterial keeps rendering with its released effect, the clear quad and snapshot bundles keep referencing its buffer
        const compiledEffects: { [key: string]: Effect } = {};
        const engine = CreateEngine(compiledEffects);
        const cached = CreatePipelineContext(engine);
        const uncached = CreatePipelineContext(engine);
        compiledEffects["cached"] = CreateObservedEffect(engine, "cached", cached.pipelineContext);
        CreateObservedEffect(engine, "uncached", uncached.pipelineContext);

        engine.releaseEffects();

        expect(Object.keys((engine as unknown as { _compiledEffects: object })._compiledEffects)).toHaveLength(0);
        expect(cached.disposeLeftOver).not.toHaveBeenCalled();
        expect(uncached.disposeLeftOver).not.toHaveBeenCalled();
        expect(cached.pipelineContext.isDisposed).toBe(false);
    });

    it("still disposes the pipeline context of an effect disposed on its own afterwards", () => {
        const engine = CreateEngine();
        engine.releaseEffects();
        const { pipelineContext, disposeLeftOver } = CreatePipelineContext(engine);

        ReleaseEffect(engine, CreateEffect("later", pipelineContext));

        expect(disposeLeftOver).toHaveBeenCalledOnce();
    });
});

describe("WebGPUEngine._preparePipelineContextAsync", () => {
    function CreateShaderModule(messages: Partial<GPUCompilationMessage>[] = []): GPUShaderModule {
        return { getCompilationInfo: async () => ({ messages }) } as unknown as GPUShaderModule;
    }

    function CreateStages(vertexModule = CreateShaderModule(), fragmentModule = CreateShaderModule()) {
        return { vertexStage: { module: vertexModule, entryPoint: "main" }, fragmentStage: { module: fragmentModule, entryPoint: "main" } };
    }

    // A GLSL effect waits for glslang and twgsl to load before its stages are compiled and onReady() builds its resources
    function CreateLoadingEngine(): { engine: WebGPUEngine; translatorsLoaded: () => void; compileStages: ReturnType<typeof vi.fn> } {
        let translatorsLoaded!: () => void;
        const loading = new Promise<void>((resolve) => (translatorsLoaded = resolve));
        const compileStages = vi.fn(() => CreateStages());
        const engine = {
            _compiledEffects: {},
            _deletePipelineContext: WebGPUEngine.prototype._deletePipelineContext,
            _glslangAndTintAreFullyLoaded: false,
            prepareGlslangAndTintAsync: async () => await loading,
            dbgShowShaderCode: false,
            _compilePipelineStageDescriptor: compileStages,
            _pendingPipelineContextPreparations: 0,
        } as unknown as WebGPUEngine;
        return { engine, translatorsLoaded, compileStages };
    }

    function CreateWGSLEngine(stages: ReturnType<typeof CreateStages>): WebGPUEngine {
        return {
            dbgShowShaderCode: false,
            _isDisposed: false,
            _pendingPipelineContextPreparations: 0,
            _compilePipelineStageDescriptor: () => stages,
            _getWGSLShader: (WebGPUEngine.prototype as unknown as { _getWGSLShader: unknown })._getWGSLShader,
        } as unknown as WebGPUEngine;
    }

    // A shader module whose compilation completes when the test says so
    function CreatePendingShaderModule(): { module: GPUShaderModule; compiled: () => void } {
        let compiled!: () => void;
        const compiling = new Promise<void>((resolve) => (compiled = resolve));
        const module = {
            getCompilationInfo: async () => {
                await compiling;
                return { messages: [] };
            },
        } as unknown as GPUShaderModule;
        return { module, compiled };
    }

    async function PrepareAsync(
        engine: WebGPUEngine,
        pipelineContext: WebGPUPipelineContext,
        onReady: () => void,
        vertex = "vertex",
        fragment = "fragment",
        defines: string | null = null
    ): Promise<void> {
        await WebGPUEngine.prototype._preparePipelineContextAsync.call(engine, pipelineContext, vertex, fragment, false, "", "", null, defines, null, "", onReady);
    }

    function CreateGLSLPipelineContext(engine: WebGPUEngine): WebGPUPipelineContext {
        return new WebGPUPipelineContext({ shaderLanguage: ShaderLanguage.GLSL } as WebGPUShaderProcessingContext, engine);
    }

    function CreateWGSLPipelineContext(engine: WebGPUEngine): WebGPUPipelineContext {
        return new WebGPUPipelineContext({ shaderLanguage: ShaderLanguage.WGSL } as WebGPUShaderProcessingContext, engine);
    }

    it("does not complete the compilation of an effect released while the shader translators are loading", async () => {
        const { engine, translatorsLoaded, compileStages } = CreateLoadingEngine();
        const pipelineContext = CreateGLSLPipelineContext(engine);
        const onReady = vi.fn();

        const preparation = PrepareAsync(engine, pipelineContext, onReady);
        // Effect.dispose() -> _releaseEffect(): the context has no left-over uniform buffer yet
        ReleaseEffect(engine, CreateEffect("pending", pipelineContext));
        translatorsLoaded();
        await preparation;

        expect(pipelineContext.isDisposed).toBe(true);
        expect(compileStages).not.toHaveBeenCalled();
        expect(onReady).not.toHaveBeenCalled(); // onReady -> _fillEffectInformation() would build the left-over uniform buffer
    });

    it("completes the compilation once the shader translators are loaded", async () => {
        const { engine, translatorsLoaded, compileStages } = CreateLoadingEngine();
        const pipelineContext = CreateGLSLPipelineContext(engine);
        const onReady = vi.fn();

        const preparation = PrepareAsync(engine, pipelineContext, onReady);
        translatorsLoaded();
        await preparation;

        expect(compileStages).toHaveBeenCalledOnce();
        expect(onReady).toHaveBeenCalledOnce();
    });

    it("does not report ready and rejects with the errors of the stage when a module fails to compile", async () => {
        const vertexModule = CreateShaderModule([{ type: "warning", message: "unused variable", lineNum: 1, linePos: 1 }]);
        const fragmentModule = CreateShaderModule([{ type: "error", message: "unresolved call target 'mixx'", lineNum: 4, linePos: 12 }]);
        const engine = CreateWGSLEngine(CreateStages(vertexModule, fragmentModule));
        const pipelineContext = CreateWGSLPipelineContext(engine);
        const onReady = vi.fn();

        // The defines are prepended as comments to the code of the modules, which shifts the lines the compiler reports
        const preparation = PrepareAsync(engine, pipelineContext, onReady, "vertex code", "fn main() {\n    return mixx(a, b);\n}", "#define A\n#define B");

        await expect(preparation).rejects.toThrow("FRAGMENT SHADER ERROR: 4:12: unresolved call target 'mixx'\nOffending line [4] in fragment code:     return mixx(a, b);");
        await expect(preparation).rejects.not.toThrow("VERTEX");
        expect(pipelineContext.stages).toBeFalsy();
        expect(pipelineContext.isReady).toBe(false);
        expect(onReady).not.toHaveBeenCalled();
    });

    it("reports ready once the modules compiled with warnings only", async () => {
        const vertexModule = CreateShaderModule([{ type: "warning", message: "unused variable", lineNum: 1, linePos: 1 }]);
        const engine = CreateWGSLEngine(CreateStages(vertexModule));
        const pipelineContext = CreateWGSLPipelineContext(engine);
        const onReady = vi.fn(() => expect(pipelineContext.isReady).toBe(true));

        await PrepareAsync(engine, pipelineContext, onReady);

        expect(onReady).toHaveBeenCalledOnce();
    });

    it("does not complete the compilation of an effect released while its modules compile", async () => {
        let compiled!: () => void;
        const compiling = new Promise<void>((resolve) => (compiled = resolve));
        const fragmentModule = {
            getCompilationInfo: async () => {
                await compiling;
                return { messages: [{ type: "error", message: "unresolved call target 'mixx'", lineNum: 1, linePos: 1 }] };
            },
        } as unknown as GPUShaderModule;
        const engine = CreateWGSLEngine(CreateStages(undefined, fragmentModule));
        const pipelineContext = CreateWGSLPipelineContext(engine);
        const onReady = vi.fn();

        const preparation = PrepareAsync(engine, pipelineContext, onReady);
        pipelineContext.dispose();
        compiled();

        await expect(preparation).resolves.toBeUndefined();
        expect(pipelineContext.stages).toBeFalsy();
        expect(onReady).not.toHaveBeenCalled();
    });

    it("does not complete the compilation of an effect whose engine is disposed while its modules compile", async () => {
        // releaseEffects(), called by the engine's disposal, does not dispose the pipeline contexts of the effects it releases
        const { module, compiled } = CreatePendingShaderModule();
        const engine = CreateWGSLEngine(CreateStages(undefined, module));
        const pipelineContext = CreateWGSLPipelineContext(engine);
        const onReady = vi.fn();

        const preparation = PrepareAsync(engine, pipelineContext, onReady);
        (engine as unknown as { _isDisposed: boolean })._isDisposed = true;
        compiled();
        await preparation;

        expect(pipelineContext.isDisposed).toBe(false);
        expect(onReady).not.toHaveBeenCalled();
    });

    it("counts the preparation as pending while the modules compile", async () => {
        const { module, compiled } = CreatePendingShaderModule();
        const engine = CreateWGSLEngine(CreateStages(undefined, module));
        const pending = () => (engine as unknown as { _pendingPipelineContextPreparations: number })._pendingPipelineContextPreparations;

        const preparation = PrepareAsync(engine, CreateWGSLPipelineContext(engine), vi.fn());
        expect(pending()).toBe(1);
        compiled();
        await preparation;

        expect(pending()).toBe(0);
    });

    it("counts the preparation as pending while the shader translators load", async () => {
        const { engine, translatorsLoaded } = CreateLoadingEngine();
        const pending = () => (engine as unknown as { _pendingPipelineContextPreparations: number })._pendingPipelineContextPreparations;

        const preparation = PrepareAsync(engine, CreateGLSLPipelineContext(engine), vi.fn());
        expect(pending()).toBe(1);
        translatorsLoaded();
        await preparation;

        expect(pending()).toBe(0);
    });

    it("updates the stages of a compiled context specialized again synchronously, for the draw that builds its pipeline right after", () => {
        // checkNonFloatVertexBuffers() prepares the context of the effect again, then the draw reads its stages to build its pipeline
        const { module } = CreatePendingShaderModule();
        const stages = CreateStages(module, module);
        const engine = CreateWGSLEngine(stages);
        const pipelineContext = CreateWGSLPipelineContext(engine);
        pipelineContext.stages = CreateStages();
        const onReady = vi.fn();

        void PrepareAsync(engine, pipelineContext, onReady);

        expect(pipelineContext.stages).toBe(stages);
        expect(onReady).toHaveBeenCalledOnce();
    });
});
