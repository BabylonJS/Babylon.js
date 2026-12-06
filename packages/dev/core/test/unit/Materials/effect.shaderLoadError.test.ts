import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { EngineFunctionContext } from "core/Engines/abstractEngine.functions";
import { Effect } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { Logger } from "core/Misc/logger";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUCacheRenderPipelineTree } from "core/Engines/WebGPU/webgpuCacheRenderPipelineTree";
import { type WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import { type WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorGLSL } from "core/Engines/WebGPU/webgpuShaderProcessorsGLSL";

type LoadFile = NonNullable<typeof EngineFunctionContext.loadFile>;

describe("Effect shader file loading", () => {
    let engine: NullEngine;
    let previousLoadFile: typeof EngineFunctionContext.loadFile;
    let pendingRequests: Array<() => void>;

    beforeEach(() => {
        engine = new NullEngine();
        previousLoadFile = EngineFunctionContext.loadFile;
        pendingRequests = [];
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        EngineFunctionContext.loadFile = previousLoadFile;
        engine.dispose();
        vi.restoreAllMocks();
    });

    // Serves the given shader files and answers anything else with a 404, asynchronously like a real request.
    function useLoader(files: Record<string, string>) {
        const loadFile = vi.fn<LoadFile>((url, onSuccess, _onProgress, _offline, _useArrayBuffer, onError) => {
            if (url in files) {
                pendingRequests.push(() => onSuccess(files[url]));
            } else {
                pendingRequests.push(() => onError?.({ status: 404 } as any, new Error("Not Found") as any));
            }
            return {} as any;
        });
        EngineFunctionContext.loadFile = loadFile;
        return loadFile;
    }

    function settleRequests() {
        const requests = pendingRequests;
        pendingRequests = [];
        for (const request of requests) {
            request();
        }
    }

    function createEffect(fallbacks?: EffectFallbacks) {
        return new Effect(
            { vertex: "./missing", fragment: "./present" },
            { attributes: [], uniformsNames: [], samplers: [], defines: "#define OPTIONAL", fallbacks } as any,
            engine
        );
    }

    it("reports a shader file that fails to load through the effect's error path", async () => {
        const loadFile = useLoader({ "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }" });
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const reduce = vi.spyOn(fallbacks, "reduce");
        const engineError = vi.fn();
        engine.onEffectErrorObservable.add(engineError);
        const onError = vi.fn();

        const effect = createEffect(fallbacks);
        effect.onErrorObservable.add(onError);
        await vi.waitFor(() => expect(loadFile).toHaveBeenCalledTimes(2));
        settleRequests();

        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        expect(engineError).toHaveBeenCalledOnce();
        expect(effect.getCompilationError()).toContain('Unable to load vertex shader "./missing.vertex.fx" (status 404): Not Found');
        expect(effect.isReady()).toBe(false);
        expect(effect.allFallbacksProcessed()).toBe(true);
        expect(reduce).not.toHaveBeenCalled();
    });

    it("reports once when both shader files fail to load", async () => {
        const loadFile = useLoader({});
        const onError = vi.fn();

        const effect = createEffect();
        effect.onErrorObservable.add(onError);
        await vi.waitFor(() => expect(loadFile).toHaveBeenCalledTimes(2));
        settleRequests();

        await vi.waitFor(() => expect(onError).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(onError).toHaveBeenCalledOnce();
        expect(effect.getCompilationError()).toContain("vertex shader");
    });

    it("stays silent when the effect was disposed before the load failed", async () => {
        const loadFile = useLoader({});
        const engineError = vi.fn();
        engine.onEffectErrorObservable.add(engineError);

        const effect = createEffect();
        await vi.waitFor(() => expect(loadFile).toHaveBeenCalledTimes(2));
        effect.dispose();
        settleRequests();

        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(engineError).not.toHaveBeenCalled();
        expect(effect.getCompilationError()).toBe("");
    });

    it("is not compiled from empty sources when the context is restored while the failed effect is still used", async () => {
        const loadFile = useLoader({ "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }" });
        const onError = vi.fn();

        const effect = engine.createEffect({ vertex: "./missing", fragment: "./present" }, { attributes: [], uniformsNames: [], samplers: [], defines: "" } as any, engine);
        effect.onErrorObservable.add(onError);
        await vi.waitFor(() => expect(loadFile).toHaveBeenCalledTimes(2));
        settleRequests();
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        const loadError = effect.getCompilationError();
        expect(loadError).toContain("status 404");

        const prepareEffect = vi.spyOn(effect, "_prepareEffect");
        (engine as any)._rebuildEffects();

        expect(prepareEffect).not.toHaveBeenCalled();
        expect(effect.getPipelineContext()).toBeNull();
        expect(effect.getCompilationError()).toBe(loadError);
        expect(onError).toHaveBeenCalledOnce();
        effect.dispose();
    });

    it("is rebuilt on context restore after a failed reprocessing followed by a successful one", async () => {
        const files = {
            "./missing.vertex.fx": "void main() { gl_Position = vec4(0.0); }",
            "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }",
        };
        useLoader(files);
        const onError = vi.fn();
        const effect = engine.createEffect({ vertex: "./missing", fragment: "./present" }, { attributes: [], uniformsNames: [], samplers: [], defines: "" } as any, engine);
        effect.onErrorObservable.add(onError);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        // Reprocessing the same effect (as WebGPU does when vertex formats change) while the vertex file is unavailable
        useLoader({ "./present.fragment.fx": files["./present.fragment.fx"] });
        void effect._processShaderCodeAsync(null, true);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        expect(effect._shaderSourceLoadFailed).toBe(true);

        // The file is back: a successful reprocessing ends the failed state
        useLoader(files);
        void effect._processShaderCodeAsync(null, true);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect._shaderSourceLoadFailed).toBe(false));
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        const prepareEffect = vi.spyOn(effect, "_prepareEffect");
        (engine as any)._rebuildEffects();
        expect(prepareEffect).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        expect(onError).toHaveBeenCalledOnce();
        effect.dispose();
    });

    it("is rebuilt from the sources it was compiled from when only a reprocessing failed", async () => {
        const files = {
            "./missing.vertex.fx": "void main() { gl_Position = vec4(0.0); }",
            "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }",
        };
        useLoader(files);
        const effect = engine.createEffect({ vertex: "./missing", fragment: "./present" }, { attributes: [], uniformsNames: [], samplers: [], defines: "" } as any, engine);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));

        useLoader({ "./present.fragment.fx": files["./present.fragment.fx"] });
        void effect._processShaderCodeAsync(null, true);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect._shaderSourceLoadFailed).toBe(true));

        const prepareEffect = vi.spyOn(effect, "_prepareEffect");
        (engine as any)._rebuildEffects();
        expect(prepareEffect).toHaveBeenCalledOnce();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        effect.dispose();
    });

    it("rebuilds from the sources and the processing context they were processed with when a reprocessing failed", async () => {
        // WebGPU fills the processing context with the binding metadata of the sources it processes, and builds the pipeline layout
        // from it: a reprocessing for new vertex formats gets a new context, which stays empty if a shader file fails to load.
        // The sources go through the real WebGPU GLSL shader processor; only the GPU device is a mock, which records the bind group
        // layouts the engine's real render pipeline cache creates for the restored pipeline context.
        const files = {
            "./missing.vertex.fx": "attribute vec3 position; void main() { gl_Position = vec4(position, 1.0); }",
            "./present.fragment.fx": "uniform sampler2D textureSampler; void main() { gl_FragColor = texture2D(textureSampler, vec2(0.5)); }",
        };
        const webgpuEngine = Object.create(WebGPUEngine.prototype);
        webgpuEngine._shaderProcessor = new WebGPUShaderProcessorGLSL();
        const processingContexts: WebGPUShaderProcessingContext[] = [];
        const newProcessingContext = () => {
            const context = WebGPUEngine.prototype._getShaderProcessingContext.call(webgpuEngine, ShaderLanguage.GLSL, false) as WebGPUShaderProcessingContext;
            processingContexts.push(context);
            return context;
        };
        vi.spyOn(engine, "_getShaderProcessor").mockImplementation((language) => WebGPUEngine.prototype._getShaderProcessor.call(webgpuEngine, language));
        vi.spyOn(engine, "_getShaderProcessingContext").mockImplementation(newProcessingContext);
        const createPipelineContext = vi.spyOn(engine, "createPipelineContext");
        useLoader(files);
        const effect = engine.createEffect(
            { vertex: "./missing", fragment: "./present" },
            { attributes: ["position"], uniformsNames: [], samplers: ["textureSampler"], defines: "" } as any,
            engine
        );
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        const compiledContext = processingContexts[0];
        expect(createPipelineContext).toHaveBeenLastCalledWith(compiledContext);
        const compiledVertex = effect.vertexSourceCode;

        useLoader({ "./present.fragment.fx": files["./present.fragment.fx"] });
        void effect._processShaderCodeAsync(null, true, newProcessingContext());
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect._shaderSourceLoadFailed).toBe(true));

        createPipelineContext.mockClear();
        (engine as any)._rebuildEffects();
        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        expect(effect.vertexSourceCode).toBe(compiledVertex);
        expect(createPipelineContext).toHaveBeenCalledExactlyOnceWith(compiledContext);

        // The pipeline layout WebGPU creates for the restored pipeline context still binds the texture and its sampler
        const device = {
            limits: { maxVertexBufferArrayStride: 2048, maxVertexAttributes: 16 },
            createBindGroupLayout: vi.fn((descriptor: GPUBindGroupLayoutDescriptor) => descriptor),
            createPipelineLayout: vi.fn(() => ({})),
        } as unknown as GPUDevice;
        WebGPUCacheRenderPipelineTree.ResetCache();
        const pipelineCache = new WebGPUCacheRenderPipelineTree(device, {} as any);
        const restoredContext = createPipelineContext.mock.calls[0][0] as WebGPUShaderProcessingContext;
        const pipelineContext = WebGPUEngine.prototype.createPipelineContext.call(webgpuEngine, restoredContext) as WebGPUPipelineContext;
        (pipelineCache as any)._createPipelineLayout(pipelineContext);
        const layoutEntries = (device.createBindGroupLayout as any).mock.calls.flatMap(([descriptor]: [GPUBindGroupLayoutDescriptor]) => [...descriptor.entries]);
        expect(layoutEntries.filter((entry: GPUBindGroupLayoutEntry) => entry.texture)).toHaveLength(1);
        expect(layoutEntries.filter((entry: GPUBindGroupLayoutEntry) => entry.sampler)).toHaveLength(1);
        effect.dispose();
    });

    it("still compiles shaders that load", async () => {
        useLoader({
            "./missing.vertex.fx": "void main() { gl_Position = vec4(0.0); }",
            "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }",
        });
        const onError = vi.fn();

        const effect = createEffect();
        effect.onErrorObservable.add(onError);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();

        await vi.waitFor(() => expect(effect.isReady()).toBe(true));
        expect(onError).not.toHaveBeenCalled();
    });
});
