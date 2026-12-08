import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { EngineFunctionContext } from "core/Engines/abstractEngine.functions";
import { Effect } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { Logger } from "core/Misc/logger";
import { FileToolsOptions, LoadFile } from "core/Misc/fileTools.pure";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUCacheRenderPipelineTree } from "core/Engines/WebGPU/webgpuCacheRenderPipelineTree";
import { type WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import { type WebGPUShaderProcessingContext } from "core/Engines/WebGPU/webgpuShaderProcessingContext";
import { WebGPUShaderProcessorGLSL } from "core/Engines/WebGPU/webgpuShaderProcessorsGLSL";

type LoadFile = NonNullable<typeof EngineFunctionContext.loadFile>;

// A real Error without a stack (some engines leave it out), with a cause
function StacklessTypeError() {
    const error = new TypeError("processFinalCode got a bad uniform", { cause: "the cause" });
    delete error.stack;
    return error;
}

// A Proxy whose traps all throw, instanceof included
function RevokedProxy() {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
}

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
        expect(effect.getCompilationError()).toContain('Unable to load vertex shader "/missing.vertex.fx" (status 404)');
        // The loader text is not forwarded
        expect(effect.getCompilationError()).not.toContain("Not Found");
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
        expect(effect._loadError).toBeTruthy();

        // The file is back: a successful reprocessing ends the failed state
        useLoader(files);
        void effect._processShaderCodeAsync(null, true);
        await vi.waitFor(() => expect(pendingRequests).toHaveLength(2));
        settleRequests();
        await vi.waitFor(() => expect(effect._loadError).toBeNull());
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
        await vi.waitFor(() => expect(effect._loadError).toBeTruthy());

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
        await vi.waitFor(() => expect(effect._loadError).toBeTruthy());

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

    it("rejects pending and later whenCompiledAsync calls with the load error, without a timeout or fallback", async () => {
        vi.useFakeTimers();
        try {
            const loadFile = useLoader({ "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }" });
            const fallbacks = new EffectFallbacks();
            fallbacks.addFallback(0, "OPTIONAL");
            const reduce = vi.spyOn(fallbacks, "reduce");
            const onError = vi.fn();
            const compiled = vi.fn();

            const effect = createEffect(fallbacks);
            effect.onErrorObservable.add(onError);
            const pending = effect.whenCompiledAsync();
            const pendingResult = pending.then(
                () => "resolved",
                (error: Error) => error
            );
            effect.executeWhenCompiled(compiled);
            await vi.advanceTimersByTimeAsync(0);
            expect(loadFile).toHaveBeenCalledTimes(2);
            settleRequests();

            const pendingError = await pendingResult;
            expect(pendingError).toBeInstanceOf(Error);
            expect((pendingError as Error).message).toContain('Unable to load vertex shader "/missing.vertex.fx" (status 404)');
            await expect(effect.whenCompiledAsync()).rejects.toBe(pendingError);

            // Past the 120 s readiness timeout: no second error, no fallback, the load error is kept
            await vi.advanceTimersByTimeAsync(130000);
            expect(onError).toHaveBeenCalledOnce();
            expect(reduce).not.toHaveBeenCalled();
            expect(compiled).not.toHaveBeenCalled();
            expect(effect.getCompilationError()).toContain("Unable to load vertex shader");
            expect(effect.onErrorObservable.observers).toHaveLength(1);
            expect(effect.onCompileObservable.observers).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("rejects a pending whenCompiledAsync call even when an earlier error listener stops the propagation", async () => {
        const loadFile = useLoader({ "./present.fragment.fx": "void main() { gl_FragColor = vec4(1.0); }" });
        const later = vi.fn();

        const effect = createEffect();
        effect.onErrorObservable.add((_effect, eventState) => {
            eventState.skipNextObservers = true;
        });
        const result = effect.whenCompiledAsync().then(
            () => "resolved",
            (error: Error) => error
        );
        effect.onErrorObservable.add(later);
        await vi.waitFor(() => expect(loadFile).toHaveBeenCalledTimes(2));
        settleRequests();

        const error = await result;
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('Unable to load vertex shader "/missing.vertex.fx" (status 404)');
        expect(later).not.toHaveBeenCalled();
        // Observers are unregistered on the next tick
        await vi.waitFor(() => expect(effect.onCompileObservable.observers).toHaveLength(0));
    });

    describe("through the file loader", () => {
        // A minimal XMLHttpRequest answering each request when the test says so
        class FakeXhr {
            public static readonly DONE = 4;
            public static Requests: FakeXhr[] = [];
            public readyState = 0;
            public status = 0;
            public statusText = "";
            public responseText = "";
            public response: unknown = null;
            public responseURL = "";
            public responseType = "";
            public url = "";
            private _listeners: Record<string, Array<() => void>> = {};
            public open(_method: string, url: string) {
                this.url = url;
            }
            public send() {
                FakeXhr.Requests.push(this);
            }
            public setRequestHeader() {}
            public getResponseHeader() {
                return null;
            }
            public abort() {}
            public addEventListener(type: string, listener: () => void) {
                (this._listeners[type] ??= []).push(listener);
            }
            public removeEventListener(type: string, listener: () => void) {
                this._listeners[type] = (this._listeners[type] ?? []).filter((l) => l !== listener);
            }
            public respond(status: number, text: string) {
                this.status = status;
                this.statusText = status === 200 ? "OK" : "Not Found";
                this.responseText = this.response = text;
                this.responseURL = this.url;
                this.readyState = 4;
                for (const type of ["readystatechange", "loadend"]) {
                    for (const listener of [...(this._listeners[type] ?? [])]) {
                        listener();
                    }
                }
            }
        }

        let previousPreprocessUrl: typeof FileToolsOptions.PreprocessUrl;

        beforeEach(() => {
            FakeXhr.Requests = [];
            vi.stubGlobal("XMLHttpRequest", FakeXhr);
            previousPreprocessUrl = FileToolsOptions.PreprocessUrl;
            EngineFunctionContext.loadFile = LoadFile as LoadFile;
        });

        afterEach(() => {
            FileToolsOptions.PreprocessUrl = previousPreprocessUrl;
            vi.unstubAllGlobals();
        });

        it.each([
            ["an absolute", "https://user:password@cdn.example.com/shaders/missing", 'vertex shader "/shaders/missing.vertex.fx" (status 404)'],
            ["a scheme-relative", "//user:password@cdn.example.com/shaders/missing", 'vertex shader "/shaders/missing.vertex.fx" (status 404)'],
            // The query and the fragment of the original URL hold the ".vertex.fx" suffix: only the parsed path is shown
            [
                "a query and fragment in the",
                "https://user:password@cdn.example.com/shaders/missing?token=QUERY-SECRET#FRAGMENT-SECRET",
                'vertex shader "/shaders/missing" (status 404)',
            ],
            // Not parsable (the port would be "pass"): no path is shown
            ["an unparsable (unencoded credentials)", "//user:pass/word?#x@cdn.example.com/shaders/missing", "vertex shader (status 404)"],
        ])("does not report the credentials, query, fragment or PreprocessUrl signature of %s shader URL", async (_kind, vertexUrl, expected) => {
            FileToolsOptions.PreprocessUrl = (url) => url + "?sig=DUMMY-SECRET&expires=1#frag-SECRET";
            const onError = vi.fn();

            const effect = new Effect(
                { vertex: vertexUrl, fragment: "https://cdn.example.com/shaders/present" },
                { attributes: [], uniformsNames: [], samplers: [], defines: "" } as any,
                engine
            );
            effect.onErrorObservable.add(onError);
            await vi.waitFor(() => expect(FakeXhr.Requests).toHaveLength(2));
            expect(FakeXhr.Requests[0].url).toContain("sig=DUMMY-SECRET");
            FakeXhr.Requests[0].respond(404, "");

            await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
            const logged = vi
                .mocked(Logger.Error)
                .mock.calls.map((call) => String(call[0]))
                .join("\n");
            for (const text of [effect.getCompilationError(), logged]) {
                expect(text).toContain(`Unable to load ${expected}`);
                for (const secret of ["SECRET", "user", "pass", "word", "cdn.example.com", "token", "?", "#"]) {
                    expect(text).not.toContain(secret);
                }
            }
        });

        it.each([
            ["an Error", new Error("processFinalCode failed on the vertex stage"), "processFinalCode failed on the vertex stage"],
            // The diagnostic falls back to its message: the original error is kept (type and cause)
            ["a stackless TypeError", StacklessTypeError(), "processFinalCode got a bad uniform"],
            ["a non-Error object with a numeric message", { message: 404 }, "404"],
            ["a string", "processFinalCode failed", "processFinalCode failed"],
            ["a Symbol", Symbol("processFinalCode failed"), "Symbol(processFinalCode failed)"],
            // String() throws for an object without a prototype: a fixed message is used
            ["an object whose message cannot be converted", { message: Object.create(null) }, "Shader processing failed"],
            // An empty message would read as no compilation error: a fixed message is used
            ["an empty string", "", "Shader processing failed"],
            ["an object with an empty message", { message: "" }, "Shader processing failed"],
            // instanceof throws for a revoked Proxy: a fixed message is used
            ["a revoked Proxy", RevokedProxy(), "Shader processing failed"],
        ])("reports a processing error of loaded files (%s thrown) as a string, not as a failed file load", async (_kind, processingError, expectedText) => {
            const onError = vi.fn();
            const onErrorCallback = vi.fn();

            const effect = new Effect(
                { vertex: "./loaded", fragment: "./alsoLoaded" },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "",
                    onError: onErrorCallback,
                    processFinalCode: (type: string, code: string) => {
                        if (type === "vertex") {
                            throw processingError;
                        }
                        return code;
                    },
                } as any,
                engine
            );
            effect.onErrorObservable.add(onError);
            const result = effect.whenCompiledAsync().catch((error: Error) => error);
            await vi.waitFor(() => expect(FakeXhr.Requests).toHaveLength(2));
            FakeXhr.Requests[0].respond(200, "void main() { gl_Position = vec4(0.0); }");
            // The fragment file arrives last: the processing runs (and throws) in its success callback
            FakeXhr.Requests[1].respond(200, "void main() { gl_FragColor = vec4(1.0); }");

            await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
            const rejection = await result;
            if (!(rejection instanceof Error)) {
                throw new Error("whenCompiledAsync did not reject with an Error");
            }
            expect(rejection.message).toBe(expectedText);
            expect(onError).toHaveBeenCalledOnce();
            // A real Error is kept intact, any other thrown value is wrapped
            const isRealError = _kind === "an Error" || _kind === "a stackless TypeError";
            expect(rejection === processingError).toBe(isRealError);
            // The kept error keeps its type and cause
            expect(rejection.constructor).toBe(_kind === "a stackless TypeError" ? TypeError : Error);
            expect(rejection.cause).toBe(_kind === "a stackless TypeError" ? "the cause" : undefined);
            const error = effect.getCompilationError();
            expect(typeof error).toBe("string");
            expect(error).toContain(expectedText);
            expect(effect.isSupported).toBe(false);
            // The error callback of the effect options receives the same string
            expect(onErrorCallback).toHaveBeenCalledExactlyOnceWith(effect, error);
            expect(error).not.toContain("Unable to load");
            expect(error).not.toContain("status 200");
        });

        it("reads the diagnostic of a kept stackless Error once (a message getter that throws on the next read)", async () => {
            const thrown = new TypeError("unused", { cause: "the cause" });
            delete thrown.stack;
            let reads = 0;
            Object.defineProperty(thrown, "message", {
                get() {
                    reads++;
                    if (reads > 1) {
                        throw new Error("message read again");
                    }
                    return "processFinalCode got a bad uniform";
                },
            });
            const onError = vi.fn();
            const onErrorCallback = vi.fn();

            const effect = new Effect(
                { vertex: "./loaded", fragment: "./alsoLoaded" },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "",
                    onError: onErrorCallback,
                    processFinalCode: (type: string, code: string) => {
                        if (type === "vertex") {
                            throw thrown;
                        }
                        return code;
                    },
                } as any,
                engine
            );
            effect.onErrorObservable.add(onError);
            const result = effect.whenCompiledAsync().catch((error: unknown) => error);
            await vi.waitFor(() => expect(FakeXhr.Requests).toHaveLength(2));
            FakeXhr.Requests[0].respond(200, "void main() { gl_Position = vec4(0.0); }");
            FakeXhr.Requests[1].respond(200, "void main() { gl_FragColor = vec4(1.0); }");

            await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
            // The rejection is the thrown error itself; its message is not read here
            expect(await result).toBe(thrown);
            const error = effect.getCompilationError();
            expect(error).toContain("processFinalCode got a bad uniform");
            expect(effect.isSupported).toBe(false);
            expect(onErrorCallback).toHaveBeenCalledExactlyOnceWith(effect, error);
            expect(reads).toBe(1);
        });

        it.each([
            ["a shader file that fails to load", undefined, 'Unable to load vertex shader "/missing.vertex.fx" (status 404)'],
            ["a thrown string", "processFinalCode failed", "processFinalCode failed"],
        ])("keeps the message of %s in the diagnostic when the stack of a new Error omits it (Firefox)", async (_kind, thrown, expectedText) => {
            const frames = "LoadShader@effect.functions.ts:1:1";
            // Firefox gives a stack of frames only, while the effect diagnostic prefers the stack over the message
            class FramesOnlyError extends Error {
                constructor(message?: string) {
                    super(message);
                    this.stack = frames;
                }
            }
            vi.stubGlobal("Error", FramesOnlyError);
            const onError = vi.fn();

            const effect = new Effect(
                { vertex: "./missing", fragment: "./present" },
                {
                    attributes: [],
                    uniformsNames: [],
                    samplers: [],
                    defines: "",
                    processFinalCode: (type: string, code: string) => {
                        if (type === "vertex") {
                            throw thrown;
                        }
                        return code;
                    },
                } as any,
                engine
            );
            effect.onErrorObservable.add(onError);
            await vi.waitFor(() => expect(FakeXhr.Requests).toHaveLength(2));
            if (thrown) {
                FakeXhr.Requests[0].respond(200, "void main() { gl_Position = vec4(0.0); }");
                FakeXhr.Requests[1].respond(200, "void main() { gl_FragColor = vec4(1.0); }");
            } else {
                FakeXhr.Requests[0].respond(404, "");
            }

            await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
            const logged = vi
                .mocked(Logger.Error)
                .mock.calls.map((call) => String(call[0]))
                .join("\n");
            for (const text of [effect.getCompilationError(), logged]) {
                expect(text).toContain(expectedText);
                expect(text).not.toContain(frames);
            }
        });
    });
});
