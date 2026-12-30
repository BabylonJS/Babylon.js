import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { ThinEngine } from "core/Engines/thinEngine.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { type WebGLPipelineContext } from "core/Engines/WebGL/webGLPipelineContext";
import { Vector3 } from "core/Maths/math.vector";
import { DrawWrapper } from "core/Materials/drawWrapper";
import { Effect, type IEffectCreationOptions } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { EffectWrapper } from "core/Materials/effectRenderer";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";

const shaders = { vertexSource: "void main() { gl_Position = vec4(0.0); }", fragmentSource: "void main() { gl_FragColor = vec4(1.0); }" };

// Without it, the null engine compiles these sources before the effect constructor returns. Like the shader imports of the
// built-in materials, it keeps the effect compiling until the test awaits.
const deferCompilation = async () => {};

// Runs a full garbage collection: the unit tests run in node, which only exposes the collector once the flag is set
const collectGarbage = () => {
    setFlagsFromString("--expose-gc");
    (runInNewContext("gc") as () => void)();
};

type CreateEffect = typeof ThinEngine.prototype.createEffect;

// WebGPUEngine.createEffect runs on the null engine too: it only reads the effect cache and global defines of the engine
const engineVariants: [string, CreateEffect][] = [
    ["ThinEngine", ThinEngine.prototype.createEffect],
    ["WebGPUEngine", WebGPUEngine.prototype.createEffect as unknown as CreateEffect],
];

describe.each(engineVariants)("%s.createEffect cache hits", (_name, createEffect) => {
    let engine: NullEngine;

    const baseOptions = (): IEffectCreationOptions => ({
        attributes: [],
        uniformsNames: [],
        samplers: [],
        defines: "",
        fallbacks: null,
        onCompiled: null,
        onError: null,
        extraInitializationsAsync: deferCompilation,
    });

    const createWithOptions = (options: Partial<IEffectCreationOptions> = {}): Effect => createEffect.call(engine, shaders, { ...baseOptions(), ...options }, engine);

    const createWithArguments = (onCompiled: (effect: Effect) => void, onError: (effect: Effect, errors: string) => void): Effect =>
        createEffect.call(engine, shaders, [], [], [], "", undefined, onCompiled, onError, undefined, ShaderLanguage.GLSL, deferCompilation);

    const expectCalledWith = (callback: ReturnType<typeof vi.fn>, times: number, effect: Effect) => {
        expect(callback).toHaveBeenCalledTimes(times);
        for (const call of callback.mock.calls) {
            expect(call).toHaveLength(1);
            expect(call[0]).toBe(effect);
        }
    };

    const getContext = (effect: Effect) => effect.getPipelineContext() as WebGLPipelineContext | null;

    // Makes the engine compile like a WebGL engine with KHR_parallel_shader_compile: once completed is set, the compilation completes in the next
    // readiness check (WebGLPipelineContext.isReady), like in a browser
    const useParallelCompilation = () => {
        const parallelShaderCompile = { COMPLETION_STATUS_KHR: 0x91b1 };
        const compilation = {
            completed: false,
            // Once set, a compilation that completes fails with it, like shaders the driver does not compile
            error: "",
            getProgramParameter: vi.fn((_program: unknown, name: number) =>
                name === parallelShaderCompile.COMPLETION_STATUS_KHR ? compilation.completed : name !== gl.LINK_STATUS || !compilation.error
            ),
            expectCompletedByReadinessCheck: () => expect(compilation.getProgramParameter).toHaveBeenCalledWith(expect.anything(), parallelShaderCompile.COMPLETION_STATUS_KHR),
            // The null engine has no WebGL context to release
            restore: () => Object.assign(engine, { _gl: undefined }),
        };
        const gl = {
            LINK_STATUS: 0x8b82,
            COMPILE_STATUS: 0x8b81,
            getExtension: () => parallelShaderCompile,
            getProgramParameter: compilation.getProgramParameter,
            getShaderParameter: () => !compilation.error,
            getShaderInfoLog: () => compilation.error,
            deleteShader: () => {},
            deleteProgram: () => {},
        };
        engine.getCaps().parallelShaderCompile = parallelShaderCompile;
        Object.assign(engine, { _gl: gl });
        return compilation;
    };

    // Whether an object holds another one by strong references, other than through the engine
    const holds = (holder: object, target: object) => {
        const visited = new Set<unknown>([engine]);
        const pending: unknown[] = [holder];
        while (pending.length) {
            const value = pending.pop();
            if (value === target) {
                return true;
            }
            if (typeof value !== "object" || value === null || visited.has(value)) {
                continue;
            }
            visited.add(value);
            pending.push(...Object.values(Object.getOwnPropertyDescriptors(value)).map((property) => property.value));
            if (value instanceof Map || value instanceof Set) {
                pending.push(...value);
            }
        }
        return false;
    };

    beforeEach(() => {
        engine = new NullEngine();
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("calls the creation options onCompiled of a caller that hits the cache once the effect is ready", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        const secondOnCompiled = vi.fn();
        const second = createWithOptions({ onCompiled: secondOnCompiled });

        expect(second).toBe(first);
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("calls the creation options onCompiled of a caller that hit the cache while the effect was compiling", async () => {
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();

        const first = createWithOptions({ onCompiled: firstOnCompiled });
        const second = createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        expect(second).toBe(first);
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("calls the onCompiled argument of a caller that hit the cache while the effect was compiling", async () => {
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();

        const first = createWithArguments(firstOnCompiled, vi.fn());
        createWithArguments(secondOnCompiled, vi.fn());
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("reports a compilation error to a caller that hit the cache while the effect was compiling", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const firstOnError = vi.fn();
        const secondOnError = vi.fn();
        const secondOnCompiled = vi.fn();

        const first = createWithOptions({ onError: firstOnError });
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        expect(first.getCompilationError()).toBe("");

        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        expect(first.getCompilationError()).toEqual(expect.stringContaining("Shader stage creation failed"));
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnCompiled).not.toHaveBeenCalled();
    });

    it("reports the compilation error right away to a caller that hits the cache after the effect failed", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const firstOnError = vi.fn();
        const first = createWithOptions({ onError: firstOnError });
        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        const secondOnError = vi.fn();
        const secondOnCompiled = vi.fn();
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });

        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnCompiled).not.toHaveBeenCalled();
    });

    it("waits for the fallbacks of a failed compilation before calling a caller that hits the cache", async () => {
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        let compileFallback: (() => void) | undefined;
        vi.spyOn(engine, "_preparePipelineContextAsync")
            .mockImplementationOnce(() => {
                throw new Error("Optional shader feature is unsupported");
            })
            .mockImplementationOnce((...args) => {
                compileFallback = () => ThinEngine.prototype._preparePipelineContextAsync.apply(engine, args);
            });

        const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks });
        await vi.waitFor(() => expect(compileFallback).toBeDefined());
        expect(first.getCompilationError()).toEqual(expect.stringContaining("Optional shader feature is unsupported"));

        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        createWithOptions({ defines: "#define OPTIONAL", fallbacks, onCompiled: secondOnCompiled, onError: secondOnError });
        expect(secondOnError).not.toHaveBeenCalled();

        compileFallback!();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("does not call the callbacks of the cached effect a second time when its creator looks it up again while it is compiling", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("keeps the cached effect when the callback of a caller that hits the cache releases the other reference to it", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        // Like a replacement material that disposes the material it replaces once it is compiled
        const second = createWithOptions({ onCompiled: () => first.dispose() });

        expect(second).toBe(first);
        expect(second.isDisposed).toBe(false);
    });

    it("calls the later callers that hit the cache while the effect was compiling when the onCompiled of an earlier one throws", async () => {
        const failure = new Error("Callback failure");
        const firstOnCompiled = vi.fn();
        const thirdOnCompiled = vi.fn();
        const thirdOnError = vi.fn();

        const first = createWithOptions({ onCompiled: firstOnCompiled });
        createWithOptions({
            onCompiled: () => {
                throw failure;
            },
        });
        createWithOptions({ onCompiled: thirdOnCompiled, onError: thirdOnError });

        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

        expect(thirdOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(thirdOnError).not.toHaveBeenCalled();
        expect(first.getCompilationError()).toBe("");
        // The thrown value is given to the logger as is
        expect(Logger.Error).toHaveBeenCalledWith([expect.any(String), failure]);
    });

    it("reports the compilation error to the later callers that hit the cache while the effect was compiling when the onError of an earlier one throws", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const failure = new Error("Callback failure");
        const engineOnError = vi.fn();
        engine.onEffectErrorObservable.add(engineOnError);
        const firstOnError = vi.fn();
        const thirdOnError = vi.fn();

        const first = createWithOptions({ onError: firstOnError });
        createWithOptions({
            onError: () => {
                throw failure;
            },
        });
        createWithOptions({ onCompiled: vi.fn(), onError: thirdOnError });

        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalled());

        expect(first.getCompilationError()).toEqual(expect.stringContaining("Shader stage creation failed"));
        expect(firstOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(thirdOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(engineOnError).toHaveBeenCalledOnce();
        expect(engineOnError.mock.calls[0][0]).toEqual({ effect: first, errors: first.getCompilationError() });
        expect(Logger.Error).toHaveBeenCalledWith([expect.any(String), failure]);
    });

    it("calls the later callers and keeps the result of the compilation when reporting the failure of a callback throws", async () => {
        // The logger itself, whose hook throws, given a thrown value that cannot be turned into a string
        vi.mocked(Logger.Error).mockRestore();
        const onNewCacheEntry = Logger.OnNewCacheEntry;
        Logger.OnNewCacheEntry = () => {
            throw new Error("Log hook failure");
        };
        const unprintable = {
            get stack(): string {
                throw new Error("Unreadable stack");
            },
            toString(): string {
                throw new Error("Unprintable value");
            },
        };
        try {
            const firstOnCompiled = vi.fn();
            const firstOnError = vi.fn();
            const compileObserver = vi.fn();
            const thirdOnCompiled = vi.fn();
            const thirdOnError = vi.fn();

            const first = createWithOptions({ onCompiled: firstOnCompiled, onError: firstOnError });
            first.onCompileObservable.add(compileObserver);
            createWithOptions({
                onCompiled: () => {
                    throw unprintable;
                },
            });
            createWithOptions({ onCompiled: thirdOnCompiled, onError: thirdOnError });

            await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

            expect(thirdOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(thirdOnError).not.toHaveBeenCalled();
            // The shader result is the one of the compilation: the effect is ready and its own callbacks and observers are called
            expect(first.isReady()).toBe(true);
            expect(first.getCompilationError()).toBe("");
            expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(firstOnError).not.toHaveBeenCalled();
            expect(compileObserver).toHaveBeenCalledOnce();
            expect(compileObserver.mock.calls[0][0]).toBe(first);
        } finally {
            Logger.OnNewCacheEntry = onNewCacheEntry;
        }
    });

    it("calls each request once when its requester looks the effect up again in every frame until it is compiled", async () => {
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        const thirdOnCompiled = vi.fn();
        // Like the materials that keep their previous effect while the new one compiles (shader hot swapping): the lookups of a
        // material for a draw wrapper are retries of one request
        const firstRequester = new DrawWrapper(engine);
        const secondRequester = new DrawWrapper(engine);
        const lookUpInFrame = () => {
            createWithOptions({ onCompiled: firstOnCompiled, requester: firstRequester });
            createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError, requester: secondRequester });
        };

        const first = createWithOptions({ onCompiled: firstOnCompiled, requester: firstRequester });
        lookUpInFrame();
        lookUpInFrame();
        lookUpInFrame();
        createWithOptions({ onCompiled: thirdOnCompiled });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        lookUpInFrame();

        expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
        expect(thirdOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("reports the compilation error once to each request when its requester looks the effect up again in every frame", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const firstOnError = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        const firstRequester = new DrawWrapper(engine);
        const secondRequester = new DrawWrapper(engine);
        const lookUpInFrame = () => {
            createWithOptions({ onError: firstOnError, requester: firstRequester });
            createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError, requester: secondRequester });
        };

        const first = createWithOptions({ onError: firstOnError, requester: firstRequester });
        lookUpInFrame();
        lookUpInFrame();
        await vi.waitFor(() => expect(first.allFallbacksProcessed()).toBe(true));
        lookUpInFrame();
        lookUpInFrame();

        expect(firstOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnCompiled).not.toHaveBeenCalled();
    });

    it("calls a handler once for each independent request that hits the cache of a ready effect", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const onCompiled = vi.fn();

        // Each lookup without requester is a request of its own, and so is each requester
        createWithArguments(onCompiled, vi.fn());
        createWithArguments(onCompiled, vi.fn());
        createWithOptions({ onCompiled });
        createWithOptions({ onCompiled, requester: new DrawWrapper(engine) });
        createWithOptions({ onCompiled, requester: new DrawWrapper(engine) });

        expectCalledWith(onCompiled, 5, first);
    });

    it("calls a handler once for each independent request that hit the cache while the effect was compiling", async () => {
        const firstOnCompiled = vi.fn();
        const onCompiled = vi.fn();
        const onError = vi.fn();

        const first = createWithOptions({ onCompiled: firstOnCompiled });
        createWithArguments(onCompiled, onError);
        createWithArguments(onCompiled, onError);
        createWithOptions({ onCompiled, onError, requester: new DrawWrapper(engine) });
        createWithOptions({ onCompiled, onError, requester: new DrawWrapper(engine) });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

        expectCalledWith(onCompiled, 4, first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("does not call a request whose requester no longer waits for the effect, also once the calls of the compilation have started", async () => {
        const firstOnCompiled = vi.fn();
        const thirdOnCompiled = vi.fn();
        const fourthOnCompiled = vi.fn();
        const thirdRequester = new DrawWrapper(engine);
        const fourthRequester = new DrawWrapper(engine);

        createWithOptions({ onCompiled: firstOnCompiled });
        // Like a material that disposes the material it replaces once it is compiled
        createWithOptions({ onCompiled: () => thirdRequester.dispose(), requester: new DrawWrapper(engine) });
        createWithOptions({ onCompiled: thirdOnCompiled, requester: thirdRequester });
        createWithOptions({ onCompiled: fourthOnCompiled, requester: fourthRequester });
        fourthRequester.dispose();

        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

        expect(thirdOnCompiled).not.toHaveBeenCalled();
        expect(fourthOnCompiled).not.toHaveBeenCalled();
    });

    it("calls both callbacks when the same live wrapper updates to the same cached shader twice while it is compiling", async () => {
        Object.assign(engine, { createEffect });
        Effect.RegisterShader("cacheHitWrapper", shaders.fragmentSource, shaders.vertexSource);
        try {
            const createWrapper = (onCompiled: (effect: Effect) => void) =>
                new EffectWrapper({
                    engine,
                    name: "wrapper",
                    vertexShader: "cacheHitWrapper",
                    fragmentShader: "cacheHitWrapper",
                    useShaderStore: true,
                    onCompiled,
                    extraInitializationsAsync: deferCompilation,
                });
            const initialOnCompiled = vi.fn();
            const secondOnCompiled = vi.fn();
            const thirdOnCompiled = vi.fn();

            const wrapper = createWrapper(initialOnCompiled);
            // A second wrapper keeps the effect alive through its reference
            const keeper = createWrapper(vi.fn());
            const effect = wrapper.effect;
            expect(keeper.effect).toBe(effect);
            expect(effect.isReady()).toBe(false);

            wrapper.updateEffect(null, null, null, undefined, secondOnCompiled);
            wrapper.updateEffect(null, null, null, undefined, thirdOnCompiled);
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(thirdOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            keeper.dispose();
        } finally {
            delete Effect.ShadersStore["cacheHitWrapperPixelShader"];
            delete Effect.ShadersStore["cacheHitWrapperVertexShader"];
        }
    });

    it("calls both callbacks when the same live wrapper updates to the same cached shader twice after it is ready", async () => {
        Object.assign(engine, { createEffect });
        Effect.RegisterShader("cacheHitWrapper", shaders.fragmentSource, shaders.vertexSource);
        try {
            const createWrapper = (onCompiled: (effect: Effect) => void) =>
                new EffectWrapper({
                    engine,
                    name: "wrapper",
                    vertexShader: "cacheHitWrapper",
                    fragmentShader: "cacheHitWrapper",
                    useShaderStore: true,
                    onCompiled,
                    extraInitializationsAsync: deferCompilation,
                });
            const initialOnCompiled = vi.fn();
            const wrapper = createWrapper(initialOnCompiled);
            const keeper = createWrapper(vi.fn());
            const effect = wrapper.effect;
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            const firstOnCompiled = vi.fn();
            const secondOnCompiled = vi.fn();
            wrapper.updateEffect(null, null, null, undefined, firstOnCompiled);
            wrapper.updateEffect(null, null, null, undefined, secondOnCompiled);

            expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            keeper.dispose();
        } finally {
            delete Effect.ShadersStore["cacheHitWrapperPixelShader"];
            delete Effect.ShadersStore["cacheHitWrapperVertexShader"];
        }
    });

    it("does not call the callback of an effect wrapper disposed while the effect it got from the engine cache is compiling", async () => {
        // The effect wrappers look their effect up in the engine
        Object.assign(engine, { createEffect });
        Effect.RegisterShader("cacheHitWrapper", shaders.fragmentSource, shaders.vertexSource);
        try {
            const createWrapper = (onCompiled: (effect: Effect) => void) =>
                new EffectWrapper({
                    engine,
                    name: "wrapper",
                    vertexShader: "cacheHitWrapper",
                    fragmentShader: "cacheHitWrapper",
                    useShaderStore: true,
                    onCompiled,
                    extraInitializationsAsync: deferCompilation,
                });
            const onCompiled = vi.fn();
            const disposedOnCompiled = vi.fn();

            const wrapper = createWrapper(onCompiled);
            const disposed = createWrapper(disposedOnCompiled);
            const effect = wrapper.effect;
            expect(disposed.effect).toBe(effect);
            expect(effect.isReady()).toBe(false);
            disposed.dispose();
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));

            expect(onCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(disposedOnCompiled).not.toHaveBeenCalled();
        } finally {
            delete Effect.ShadersStore["cacheHitWrapperPixelShader"];
            delete Effect.ShadersStore["cacheHitWrapperVertexShader"];
        }
    });

    it("does not keep a disposed effect wrapper alive through the callbacks the cached effect keeps for it", async () => {
        Object.assign(engine, { createEffect });
        Effect.RegisterShader("cacheHitWrapper", shaders.fragmentSource, shaders.vertexSource);
        try {
            const createWrapper = (onCompiled: (effect: Effect) => void, extraInitializationsAsync?: () => Promise<void>) =>
                new EffectWrapper({
                    engine,
                    name: "wrapper",
                    vertexShader: "cacheHitWrapper",
                    fragmentShader: "cacheHitWrapper",
                    useShaderStore: true,
                    onCompiled,
                    extraInitializationsAsync,
                });
            const keeperOnCompiled = vi.fn();
            const wrapperOnCompiled = vi.fn();
            const updateOnCompiled = vi.fn();

            // The keeper owns the compiling effect, so that it keeps the callbacks of the other wrappers after they are disposed. The
            // compilation waits for the test, because the effect forgets the callbacks once it is compiled
            let releaseCompilation = () => {};
            const compilationGate = new Promise<void>((resolve) => (releaseCompilation = resolve));
            const keeper = createWrapper(keeperOnCompiled, async () => await compilationGate);
            const effect = keeper.effect;
            expect(effect.isReady()).toBe(false);
            // The wrapper only gets the effect: it passes no extra initialization, whose closure holds the wrapper by design
            const disposed = new WeakRef(
                (() => {
                    const wrapper = createWrapper(wrapperOnCompiled);
                    expect(wrapper.effect).toBe(effect);
                    wrapper.updateEffect(null, null, null, undefined, updateOnCompiled);
                    wrapper.dispose();
                    return wrapper;
                })()
            );
            // A WeakRef keeps its target alive until the end of the current job
            await new Promise((resolve) => setTimeout(resolve, 0));
            collectGarbage();

            expect(disposed.deref()).toBeUndefined();
            expect(effect.isReady()).toBe(false);
            releaseCompilation();
            await vi.waitFor(() => expect(effect.isReady()).toBe(true));
            expect(keeperOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(wrapperOnCompiled).not.toHaveBeenCalled();
            expect(updateOnCompiled).not.toHaveBeenCalled();
            keeper.dispose();
        } finally {
            delete Effect.ShadersStore["cacheHitWrapperPixelShader"];
            delete Effect.ShadersStore["cacheHitWrapperVertexShader"];
        }
    });

    it("keeps the effect another wrapper uses when the wrapper that updates to an effect that compiles in its lookup is disposed by an earlier waiter of that effect", async () => {
        Object.assign(engine, { createEffect });
        Effect.RegisterShader("cacheHitWrapper", shaders.fragmentSource, shaders.vertexSource);
        const compilation = useParallelCompilation();
        try {
            const createWrapper = (defines: string, onCompiled: (effect: Effect) => void) =>
                new EffectWrapper({
                    engine,
                    name: "wrapper",
                    vertexShader: "cacheHitWrapper",
                    fragmentShader: "cacheHitWrapper",
                    useShaderStore: true,
                    defines,
                    onCompiled,
                    extraInitializationsAsync: deferCompilation,
                });
            const variantA = "#define VARIANT_A";
            const variantB = "#define VARIANT_B";
            const updatingOnCompiled = vi.fn();

            // Two wrappers share the ready effect A
            compilation.completed = true;
            const live = createWrapper(variantA, vi.fn());
            const updating = createWrapper(variantA, vi.fn());
            const effectA = live.effect;
            expect(updating.effect).toBe(effectA);
            await vi.waitFor(() => expect(effectA.isReady()).toBe(true));
            expect(effectA._refCount).toBe(2);

            // An earlier waiter of the compiling effect B disposes the updating wrapper when B is compiled
            compilation.completed = false;
            const waiter = createWrapper(variantB, () => updating.dispose());
            const effectB = waiter.effect;
            await vi.waitFor(() => expect(getContext(effectB)?.onCompiled).toBeDefined());
            expect(effectB.isReady()).toBe(false);

            // The lookup of the update completes the compilation of B (like WebGL with parallel shader compilation) and runs the waiter
            compilation.completed = true;
            updating.updateEffect(variantB, null, null, undefined, updatingOnCompiled);

            expect(effectB.isReady()).toBe(true);
            // The live wrapper keeps A, and the disposed one neither draws with B nor keeps a reference to it
            expect(live.effect).toBe(effectA);
            expect(effectA.isDisposed).toBe(false);
            expect(effectA._refCount).toBe(1);
            expect(updating.drawWrapper.effect).toBeNull();
            expect(effectB.isDisposed).toBe(false);
            expect(effectB._refCount).toBe(1);
            expect(updatingOnCompiled).not.toHaveBeenCalled();

            waiter.dispose();
            expect(effectB.isDisposed).toBe(true);
            live.dispose();
            expect(effectA.isDisposed).toBe(true);
        } finally {
            compilation.restore();
            delete Effect.ShadersStore["cacheHitWrapperPixelShader"];
            delete Effect.ShadersStore["cacheHitWrapperVertexShader"];
        }
    });

    it("does not call a request whose requester goes back to a ready effect it created before the effect of the request is compiled", async () => {
        const onCompiled = vi.fn();
        const requester = new DrawWrapper(engine);
        const created = createWithOptions({ defines: "#define CREATED", onCompiled, requester });
        await vi.waitFor(() => expect(created.isReady()).toBe(true));

        // Like a material that switches to a variant another material is compiling, then back to its own: the effect it goes back to calls
        // the callbacks it was created with itself, so that lookup requests no callback
        const replacement = createWithOptions({ defines: "#define REPLACEMENT" });
        createWithOptions({ defines: "#define REPLACEMENT", onCompiled, requester });
        expect(createWithOptions({ defines: "#define CREATED", onCompiled, requester })).toBe(created);
        expect(replacement.isReady()).toBe(false);
        await vi.waitFor(() => expect(replacement.isReady()).toBe(true));

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(created);
    });

    it("does not call the pending request of a requester for a cached effect once the requester switches to an uncached variant", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);
        const cached = createWithOptions({ defines: "#define CACHED" });

        // Like a material that waits for a variant another material is compiling, then switches to a variant the engine has not cached
        createWithOptions({ defines: "#define CACHED", onCompiled, onError, requester });
        const uncached = createWithOptions({ defines: "#define UNCACHED", onCompiled, onError, requester });
        expect(uncached).not.toBe(cached);
        expect(cached.isReady()).toBe(false);
        await vi.waitFor(() => expect(cached.isReady() && uncached.isReady()).toBe(true));

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(uncached);
        expect(onError).not.toHaveBeenCalled();
    });

    it("does not report the compilation error of a cached effect to the pending request of a requester once the requester switches to an uncached variant", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);
        const cached = createWithOptions({ defines: "#define CACHED" });

        createWithOptions({ defines: "#define CACHED", onCompiled, onError, requester });
        const uncached = createWithOptions({ defines: "#define UNCACHED", onCompiled, onError, requester });
        expect(uncached).not.toBe(cached);
        expect(cached.allFallbacksProcessed()).toBe(false);
        await vi.waitFor(() => expect(cached.allFallbacksProcessed() && uncached.allFallbacksProcessed()).toBe(true));

        expect(onError).toHaveBeenCalledExactlyOnceWith(uncached, uncached.getCompilationError());
        expect(onCompiled).not.toHaveBeenCalled();
    });

    it("still calls the original pending callback when the replacement miss throws synchronously on its options", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        // The original effect is a cache miss (the first creation)
        const original = createWithOptions();
        expect(original.isReady()).toBe(false);

        // The requester waits for the original through a cache hit
        createWithOptions({ onCompiled, onError, requester });
        expect(requester._pendingEffect).toBe(original);

        // A replacement miss whose options.fallbacks throws: the cancellation in the constructor must not have cleared the callback
        const failure = new Error("Fallbacks getter throws");
        const throwingOptions: IEffectCreationOptions = {
            ...baseOptions(),
            defines: "#define REPLACEMENT",
            onCompiled: vi.fn(),
            onError: vi.fn(),
            requester,
        };
        Object.defineProperty(throwingOptions, "fallbacks", {
            get: () => {
                throw failure;
            },
        });
        expect(() => createEffect.call(engine, shaders, throwingOptions, engine)).toThrow(failure);

        // The original callback must still fire: the cancellation must not have taken effect
        await vi.waitFor(() => expect(original.isReady()).toBe(true));
        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(original);
        expect(onError).not.toHaveBeenCalled();
    });

    it("does not call a request that an earlier one cancels while the readiness check of its lookup completes the compilation", async () => {
        const compilation = useParallelCompilation();
        try {
            const cancelledOnCompiled = vi.fn();
            const liveOnCompiled = vi.fn();
            const cancelledRequester = new DrawWrapper(engine);
            const liveRequester = new DrawWrapper(engine);

            const first = createWithOptions();
            createWithOptions({ onCompiled: () => cancelledRequester.dispose(), requester: new DrawWrapper(engine) });
            createWithOptions({ onCompiled: cancelledOnCompiled, requester: cancelledRequester });
            createWithOptions({ onCompiled: liveOnCompiled, requester: liveRequester });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());
            createWithOptions({ onCompiled: cancelledOnCompiled, requester: cancelledRequester });
            expect(first["_isReady"]).toBe(false);

            compilation.completed = true;
            compilation.getProgramParameter.mockClear();
            createWithOptions({ onCompiled: cancelledOnCompiled, requester: cancelledRequester });

            // The lookup of the cancelled request completed the compilation
            compilation.expectCompletedByReadinessCheck();
            expect(getContext(first)?.onCompiled).toBeUndefined();
            expect(first["_isReady"]).toBe(true);
            expect(cancelledOnCompiled).not.toHaveBeenCalled();
            expect(liveOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            createWithOptions({ onCompiled: liveOnCompiled, requester: liveRequester });
            expect(liveOnCompiled).toHaveBeenCalledOnce();
        } finally {
            compilation.restore();
        }
    });

    it("does not call a new request that a waiting one cancels while the readiness check of its lookup completes the compilation", async () => {
        const compilation = useParallelCompilation();
        try {
            const cancelledOnCompiled = vi.fn();
            const liveOnCompiled = vi.fn();
            const cancelledRequester = new DrawWrapper(engine);

            const first = createWithOptions();
            createWithOptions({ onCompiled: () => cancelledRequester.dispose(), requester: new DrawWrapper(engine) });
            createWithOptions({ onCompiled: liveOnCompiled });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());

            compilation.completed = true;
            compilation.getProgramParameter.mockClear();
            createWithOptions({ onCompiled: cancelledOnCompiled, requester: cancelledRequester });

            compilation.expectCompletedByReadinessCheck();
            expect(first["_isReady"]).toBe(true);
            expect(cancelledOnCompiled).not.toHaveBeenCalled();
            expect(liveOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        } finally {
            compilation.restore();
        }
    });

    it("calls a request once when the readiness check of its lookup completes the compilation", async () => {
        const compilation = useParallelCompilation();
        try {
            const onCompiled = vi.fn();
            const requester = new DrawWrapper(engine);

            const first = createWithOptions();
            createWithOptions({ onCompiled, requester });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());

            compilation.completed = true;
            compilation.getProgramParameter.mockClear();
            createWithOptions({ onCompiled, requester });

            compilation.expectCompletedByReadinessCheck();
            expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        } finally {
            compilation.restore();
        }
    });

    it("calls neither callback when an earlier waiter looks the effect up for the requester with only onError while the readiness check of its lookup completes the compilation", async () => {
        const compilation = useParallelCompilation();
        try {
            const onCompiled = vi.fn();
            const nestedOnError = vi.fn();
            const requester = new DrawWrapper(engine);
            let nested: Effect | undefined;

            const first = createWithOptions();
            // Called before the request of the requester: its lookup for the requester with only onError removes onCompiled from the request
            createWithOptions({
                onCompiled: () => {
                    nested = createWithOptions({ onError: nestedOnError, requester });
                },
            });
            createWithOptions({ onCompiled, requester });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());

            compilation.completed = true;
            compilation.getProgramParameter.mockClear();
            createWithOptions({ onCompiled, requester });

            // The lookup of the requester completed the compilation, whose callbacks made the nested lookup before it resumed
            compilation.expectCompletedByReadinessCheck();
            expect(first["_isReady"]).toBe(true);
            expect(nested).toBe(first);
            expect(onCompiled).not.toHaveBeenCalled();
            expect(nestedOnError).not.toHaveBeenCalled();
        } finally {
            compilation.restore();
        }
    });

    it("calls the onCompiled a requester gives after it hit the cache of a ready effect with only onError", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        createWithOptions({ onError, requester });
        createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("calls the onCompiled a requester gives after it waited for the compilation with only onError", async () => {
        const first = createWithOptions();
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        createWithOptions({ onError, requester });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("calls the onCompiled the creator of a ready effect gives after it created the effect with only onError", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions({ onError, requester });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        createWithOptions({ onError, requester });
        createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("calls the onCompiled the creator of an effect gives while it is compiling after it created the effect with only onError", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions({ onError, requester });
        createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });
        expect(first.isReady()).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        createWithOptions({ onCompiled, onError, requester });

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("calls another onCompiled the creator of an effect gives than the one it created the effect with", async () => {
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions({ onCompiled: firstOnCompiled, requester });
        createWithOptions({ onCompiled: secondOnCompiled, requester });
        createWithOptions({ onCompiled: secondOnCompiled, requester });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        createWithOptions({ onCompiled: secondOnCompiled, requester });

        // The effect calls the callbacks it was created with itself
        expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("reports the compilation error to the onError a requester or the creator gives after the effect failed without it", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const creatorOnCompiled = vi.fn();
        const creatorOnError = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        const creator = new DrawWrapper(engine);
        const secondRequester = new DrawWrapper(engine);

        const first = createWithOptions({ onCompiled: creatorOnCompiled, requester: creator });
        await vi.waitFor(() => expect(first.allFallbacksProcessed()).toBe(true));
        createWithOptions({ onCompiled: creatorOnCompiled, requester: creator });
        createWithOptions({ onCompiled: secondOnCompiled, requester: secondRequester });
        for (let i = 0; i < 2; i++) {
            createWithOptions({ onCompiled: creatorOnCompiled, onError: creatorOnError, requester: creator });
            createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError, requester: secondRequester });
        }

        expect(creatorOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(creatorOnCompiled).not.toHaveBeenCalled();
        expect(secondOnCompiled).not.toHaveBeenCalled();
    });

    it("does not call the callbacks of its creator a second time without keeping the draw wrapper of its creator", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });
        expect(first.isReady()).toBe(false);
        expect(holds(first, requester)).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        createWithOptions({ onCompiled, onError, requester });

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
        expect(holds(first, requester)).toBe(false);
    });

    it("keeps the pending request of a requester whose lookup of another effect throws", async () => {
        const failure = new Error("Callback failure");
        const onCompiled = vi.fn();
        const requester = new DrawWrapper(engine);
        const ready = createWithOptions({ defines: "#define READY" });
        await vi.waitFor(() => expect(ready.isReady()).toBe(true));

        const compiling = createWithOptions({ defines: "#define COMPILING" });
        createWithOptions({ defines: "#define COMPILING", onCompiled, requester });
        const lookUpReady = () =>
            createWithOptions({
                defines: "#define READY",
                onCompiled: () => {
                    throw failure;
                },
                requester,
            });
        expect(lookUpReady).toThrow(failure);
        expect(lookUpReady).toThrow(failure);
        expect(compiling.isReady()).toBe(false);
        await vi.waitFor(() => expect(compiling.isReady()).toBe(true));

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(compiling);
        expect(ready._refCount).toBe(1);
    });

    it("does not keep the pending request of a requester that is disposed or waits for another effect when its lookup throws", async () => {
        const failure = new Error("Callback failure");
        const disposedOnCompiled = vi.fn();
        const movedOnCompiled = vi.fn();
        const lastOnCompiled = vi.fn();
        const disposedRequester = new DrawWrapper(engine);
        const movedRequester = new DrawWrapper(engine);
        const ready = createWithOptions({ defines: "#define READY" });
        await vi.waitFor(() => expect(ready.isReady()).toBe(true));

        const compiling = createWithOptions({ defines: "#define COMPILING" });
        const last = createWithOptions({ defines: "#define LAST" });
        createWithOptions({ defines: "#define COMPILING", onCompiled: disposedOnCompiled, requester: disposedRequester });
        createWithOptions({ defines: "#define COMPILING", onCompiled: movedOnCompiled, requester: movedRequester });
        expect(() =>
            createWithOptions({
                defines: "#define READY",
                onCompiled: () => {
                    disposedRequester.dispose();
                    throw failure;
                },
                requester: disposedRequester,
            })
        ).toThrow(failure);
        expect(() =>
            createWithOptions({
                defines: "#define READY",
                onCompiled: () => {
                    createWithOptions({ defines: "#define LAST", onCompiled: lastOnCompiled, requester: movedRequester });
                    throw failure;
                },
                requester: movedRequester,
            })
        ).toThrow(failure);
        await vi.waitFor(() => expect(compiling.isReady() && last.isReady()).toBe(true));

        expect(disposedOnCompiled).not.toHaveBeenCalled();
        expect(movedOnCompiled).not.toHaveBeenCalled();
        expect(lastOnCompiled).toHaveBeenCalledExactlyOnceWith(last);
    });

    it("does not keep the pending request of a requester whose lookup throws after a nested lookup of the same effect for the requester succeeded", async () => {
        const failure = new Error("Callback failure");
        const cancelledOnCompiled = vi.fn();
        const requester = new DrawWrapper(engine);
        const ready = createWithOptions({ defines: "#define READY" });
        await vi.waitFor(() => expect(ready.isReady()).toBe(true));

        const compiling = createWithOptions({ defines: "#define COMPILING" });
        createWithOptions({ defines: "#define COMPILING", onCompiled: cancelledOnCompiled, requester });
        let nested: Effect | undefined;
        expect(() =>
            createWithOptions({
                defines: "#define READY",
                onCompiled: () => {
                    // The handle then belongs to the nested lookup, although it refers to the same effect
                    nested = createWithOptions({ defines: "#define READY", onCompiled: vi.fn(), requester });
                    throw failure;
                },
                requester,
            })
        ).toThrow(failure);
        expect(nested).toBe(ready);
        expect(compiling.isReady()).toBe(false);
        await vi.waitFor(() => expect(compiling.isReady()).toBe(true));

        expect(cancelledOnCompiled).not.toHaveBeenCalled();
        expect(requester._pendingEffect).toBe(ready);
        expect(ready._refCount).toBe(2);
    });

    it("keeps the pending request of a requester whose lookup throws after a nested lookup for the requester threw", async () => {
        const failure = new Error("Callback failure");
        const nestedFailure = new Error("Nested callback failure");
        const onCompiled = vi.fn();
        const requester = new DrawWrapper(engine);
        const ready = createWithOptions({ defines: "#define READY" });
        const other = createWithOptions({ defines: "#define OTHER" });
        await vi.waitFor(() => expect(ready.isReady() && other.isReady()).toBe(true));

        const compiling = createWithOptions({ defines: "#define COMPILING" });
        createWithOptions({ defines: "#define COMPILING", onCompiled, requester });
        const lookUpOther = () =>
            createWithOptions({
                defines: "#define OTHER",
                onCompiled: () => {
                    throw nestedFailure;
                },
                requester,
            });
        expect(() =>
            createWithOptions({
                defines: "#define READY",
                onCompiled: () => {
                    // The nested lookup is undone: the handle belongs to this lookup again
                    expect(lookUpOther).toThrow(nestedFailure);
                    throw failure;
                },
                requester,
            })
        ).toThrow(failure);
        expect(compiling.isReady()).toBe(false);
        await vi.waitFor(() => expect(compiling.isReady()).toBe(true));

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(compiling);
    });

    it("does not retain the effect of a callback-free cache hit after switching to a new variant and releasing the previous one", async () => {
        const requester = new DrawWrapper(engine);
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        // Callback-free hit: the handle does not retain the effect
        createWithOptions({ requester });

        // Switch to a new uncached variant and release the reference the cache hit took
        const variant = createWithOptions({ defines: "#define VARIANT" });
        requester.effect = variant;
        first.dispose();

        // The wrapper does not hold the old effect through the handle
        expect(holds(requester, first)).toBe(false);
    });

    it("reuses the record of a waiting request when its requester looks the effect up again", async () => {
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions();
        createWithOptions({ onCompiled, onError, requester });
        const record = first["_cacheHits"]!.get(requester);
        expect(record).toBeDefined();
        createWithOptions({ onCompiled, onError, requester });
        createWithOptions({ onCompiled, onError, requester });

        expect(first["_cacheHits"]!.get(requester)).toBe(record);
        expect(first["_cacheHits"]!.size).toBe(1);
        expect(first.isReady()).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(onError).not.toHaveBeenCalled();
    });

    it("updates the record of a waiting request when its requester looks the effect up again with other callbacks", async () => {
        const replacedOnCompiled = vi.fn();
        const onCompiled = vi.fn();
        const removedOnCompiled = vi.fn();
        const requester = new DrawWrapper(engine);
        const removedRequester = new DrawWrapper(engine);

        const first = createWithOptions();
        createWithOptions({ onCompiled: replacedOnCompiled, requester });
        createWithOptions({ onCompiled: removedOnCompiled, requester: removedRequester });
        const record = first["_cacheHits"]!.get(requester);
        createWithOptions({ onCompiled, requester });
        createWithOptions({ requester: removedRequester });

        expect(first["_cacheHits"]!.get(requester)).toBe(record);
        expect(first.isReady()).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(replacedOnCompiled).not.toHaveBeenCalled();
        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(removedOnCompiled).not.toHaveBeenCalled();
    });

    it("calls the callbacks a requester gives in the lookup whose readiness check completes the compilation", async () => {
        const compilation = useParallelCompilation();
        try {
            const replacedOnCompiled = vi.fn();
            const onCompiled = vi.fn();
            const requester = new DrawWrapper(engine);

            const first = createWithOptions();
            createWithOptions({ onCompiled: replacedOnCompiled, requester });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());

            compilation.completed = true;
            compilation.getProgramParameter.mockClear();
            createWithOptions({ onCompiled, requester });

            compilation.expectCompletedByReadinessCheck();
            expect(replacedOnCompiled).not.toHaveBeenCalled();
            expect(onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        } finally {
            compilation.restore();
        }
    });

    it("calls the waiting request of a requester once when an earlier waiter looks the effect up for the requester with a callback that throws", async () => {
        const failure = new Error("Callback failure");
        const originalOnCompiled = vi.fn();
        const replacementOnCompiled = vi.fn(() => {
            throw failure;
        });
        const requester = new DrawWrapper(engine);
        let thrown: unknown;

        const first = createWithOptions();
        // Called before the request of the requester, which still waits when the earlier waiter looks the effect up
        createWithOptions({
            onCompiled: () => {
                try {
                    createWithOptions({ onCompiled: replacementOnCompiled, requester });
                } catch (e) {
                    thrown = e;
                }
            },
        });
        createWithOptions({ onCompiled: originalOnCompiled, requester });
        expect(first.isReady()).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(thrown).toBe(failure);
        expect(replacementOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(originalOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("reports the compilation error to the waiting request of a requester once when an earlier waiter looks the effect up for the requester with a callback that throws", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const failure = new Error("Callback failure");
        const originalOnError = vi.fn();
        const replacementOnError = vi.fn(() => {
            throw failure;
        });
        const requester = new DrawWrapper(engine);
        let thrown: unknown;

        const first = createWithOptions();
        createWithOptions({
            onError: () => {
                try {
                    createWithOptions({ onError: replacementOnError, requester });
                } catch (e) {
                    thrown = e;
                }
            },
        });
        createWithOptions({ onError: originalOnError, requester });
        await vi.waitFor(() => expect(first.allFallbacksProcessed()).toBe(true));

        expect(thrown).toBe(failure);
        expect(replacementOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(originalOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
    });

    it("does not call the waiting request of a requester when an earlier waiter removes its callback by looking the effect up for the requester", async () => {
        const originalOnCompiled = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions();
        // Called before the request of the requester, which still waits when the earlier waiter looks the effect up
        createWithOptions({
            onCompiled: () => {
                // Looks up the same effect for the requester with no callback (removal)
                createWithOptions({ requester });
            },
        });
        createWithOptions({ onCompiled: originalOnCompiled, requester });
        expect(first.isReady()).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(originalOnCompiled).not.toHaveBeenCalled();
    });

    it("does not report the compilation error to the waiting request of a requester when an earlier waiter removes its callback by looking the effect up for the requester", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const originalOnError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions();
        createWithOptions({
            onError: () => {
                createWithOptions({ requester });
            },
        });
        createWithOptions({ onError: originalOnError, requester });
        await vi.waitFor(() => expect(first.allFallbacksProcessed()).toBe(true));

        expect(originalOnError).not.toHaveBeenCalled();
    });

    it("does not call the old error handler when an earlier waiter updates the requester to onCompiled only on the error path", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const originalOnError = vi.fn();
        const replacementOnCompiled = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions();
        createWithOptions({
            onError: () => {
                // Update the requester's callbacks to onCompiled only (no onError): not a delivery for a failure,
                // but the queued record must reflect it so that the dispatcher does not call the old onError
                createWithOptions({ onCompiled: replacementOnCompiled, requester });
            },
        });
        createWithOptions({ onError: originalOnError, requester });
        await vi.waitFor(() => expect(first.allFallbacksProcessed()).toBe(true));

        expect(originalOnError).not.toHaveBeenCalled();
        expect(replacementOnCompiled).not.toHaveBeenCalled();
    });

    it("keeps a record for each waiting lookup without requester", async () => {
        const onCompiled = vi.fn();

        const first = createWithOptions();
        createWithOptions({ onCompiled });
        createWithOptions({ onCompiled });
        createWithArguments(onCompiled, vi.fn());

        expect(first["_cacheHits"]!.size).toBe(3);
        expect(first.isReady()).toBe(false);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expectCalledWith(onCompiled, 3, first);
    });

    it("waits for the rebuild of an effect that failed before calling a caller that hits the cache", async () => {
        let compileRebuild: (() => void) | undefined;
        vi.spyOn(engine, "_preparePipelineContextAsync")
            .mockImplementationOnce(() => {
                throw new Error("Shader stage creation failed");
            })
            .mockImplementationOnce((...args) => {
                compileRebuild = () => ThinEngine.prototype._preparePipelineContextAsync.apply(engine, args);
            });
        const firstOnError = vi.fn();
        const first = createWithOptions({ onError: firstOnError });
        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        // Restoring the context compiles the cached effects again
        const restored = vi.fn();
        engine.onContextRestoredObservable.add(restored);
        engine["_restoreEngineAfterContextLost"](async () => {});
        await vi.waitFor(() => expect(restored).toHaveBeenCalledOnce());
        expect(compileRebuild).toBeDefined();

        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        expect(secondOnError).not.toHaveBeenCalled();

        compileRebuild!();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("does not call a caller that hit the cache when the effect is disposed before its compilation completes", async () => {
        let completeCompilation: (() => void) | undefined;
        vi.spyOn(engine, "_executeWhenRenderingStateIsCompiled").mockImplementationOnce((_pipelineContext, action) => {
            completeCompilation = action;
        });
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();

        const first = createWithOptions();
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        await vi.waitFor(() => expect(completeCompilation).toBeDefined());
        first.dispose();
        first.dispose();
        expect(first.isDisposed).toBe(true);

        // The compilation still completes on the disposed effect
        completeCompilation!();
        expect(first.isReady()).toBe(true);

        expect(secondOnCompiled).not.toHaveBeenCalled();
        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("calls a caller that hits the cache after the compile observers of the effect were cleared", async () => {
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();
        const thirdOnCompiled = vi.fn();

        const first = createWithOptions({ onCompiled: firstOnCompiled });
        createWithOptions({ onCompiled: secondOnCompiled });
        // The observables of the effect are public: their users can clear them
        first.onCompileObservable.clear();
        createWithOptions({ onCompiled: thirdOnCompiled });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(thirdOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("reports the compilation error to a caller that hits the cache after the error observers of the effect were cleared", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const firstOnError = vi.fn();
        const secondOnError = vi.fn();
        const thirdOnError = vi.fn();

        const first = createWithOptions({ onError: firstOnError });
        createWithOptions({ onError: secondOnError });
        first.onErrorObservable.clear();
        createWithOptions({ onError: thirdOnError });

        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(thirdOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
    });

    it("throws the exception of the onCompiled argument of a caller that hits the cache of a ready effect without keeping its reference", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const failure = new Error("Callback failure");
        const onCompiled = () => {
            throw failure;
        };

        expect(() => createWithArguments(onCompiled, vi.fn())).toThrow(failure);
        expect(first._refCount).toBe(1);

        // The lookup that threw is undone: the next lookup calls the callback again
        expect(() => createWithArguments(onCompiled, vi.fn())).toThrow(failure);
        expect(first._refCount).toBe(1);
        expect(first.isDisposed).toBe(false);
    });

    it("calls the callback of a requester again after a lookup of the requester threw", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const failure = new Error("Callback failure");
        const onCompiled = vi.fn(() => {
            throw failure;
        });
        const requester = new DrawWrapper(engine);

        expect(() => createWithOptions({ onCompiled, requester })).toThrow(failure);
        expect(() => createWithOptions({ onCompiled, requester })).toThrow(failure);

        expect(onCompiled).toHaveBeenCalledTimes(2);
        expect(first._refCount).toBe(1);
    });

    it("leaves the reference count unchanged when reading the callbacks from the creation options of a caller that hits the cache throws", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const failure = new Error("Getter failure");
        const options = baseOptions();
        Object.defineProperty(options, "onCompiled", {
            get: () => {
                throw failure;
            },
        });

        expect(() => createEffect.call(engine, shaders, options, engine)).toThrow(failure);

        expect(first._refCount).toBe(1);
        expect(first.isDisposed).toBe(false);
    });

    it("gives back the reference of a lookup that threw in persistent mode, so that its owner releases the effect after restoring normal mode", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const failure = new Error("Callback failure");

        Effect.PersistentMode = true;
        try {
            expect(() =>
                createWithArguments(() => {
                    throw failure;
                }, vi.fn())
            ).toThrow(failure);

            // The persistent effect is not evicted
            expect(first.isDisposed).toBe(false);
            expect(first._refCount).toBe(1);
        } finally {
            Effect.PersistentMode = false;
        }

        first.dispose();
        expect(first.isDisposed).toBe(true);
    });

    it("releases the cached effect when the onCompiled argument of a caller that hits the cache of a ready effect releases the other reference and throws", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const failure = new Error("Callback failure");

        expect(() =>
            createWithArguments(() => {
                first.dispose();
                throw failure;
            }, vi.fn())
        ).toThrow(failure);

        expect(first.isDisposed).toBe(true);
    });

    it("calls a caller that hit the cache while the effect was compiling when the onCompiled of the effect throws", async () => {
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();

        const first = createWithOptions({
            onCompiled: () => {
                throw new Error("Callback failure");
            },
        });
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(secondOnCompiled.mock.calls.length + secondOnError.mock.calls.length).toBe(1));

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("calls a caller whose readiness check completes the compilation when the onCompiled of the effect throws", async () => {
        let completeCompilation: (() => void) | undefined;
        vi.spyOn(engine, "_executeWhenRenderingStateIsCompiled").mockImplementationOnce((_pipelineContext, action) => {
            completeCompilation = action;
        });
        const first = createWithOptions({
            onCompiled: () => {
                throw new Error("Callback failure");
            },
        });
        await vi.waitFor(() => expect(completeCompilation).toBeDefined());

        // Like a parallel compilation (WebGL), the compilation completes when the readiness of the effect is checked
        Object.defineProperty(first.getPipelineContext()!, "isReady", {
            get: () => {
                const complete = completeCompilation;
                completeCompilation = undefined;
                complete?.();
                return true;
            },
        });
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
    });

    // A delayed validation (WebGPU validates the shader modules once they compiled) can reject after draw readiness.
    // The mock simulates the WebGPU preparation: onReady fires synchronously (provisional readiness), then
    // the returned promise settles once the validation completes.

    // The engine validates the shader modules once they compiled, and reports their errors after the readiness, like WebGPU (see Effect._getFromCache)
    const likeWebGPU = () => vi.spyOn(engine, "isWebGPU", "get").mockReturnValue(true);

    // Helper: mock _preparePipelineContextAsync to call onReady synchronously (provisional readiness),
    // then reject with the given error after one tick
    const failAfterProvisionalReadiness = (error: string) => {
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            throw new Error(error);
        });
    };

    it("reports a delayed validation error to a caller that hit the cache before provisional readiness", async () => {
        failAfterProvisionalReadiness("FRAGMENT SHADER ERROR: 4:12: unresolved call target 'mixx'");
        const firstOnError = vi.fn();
        const secondOnError = vi.fn();

        const first = createWithOptions({ onError: firstOnError });
        // Cache hit while the effect is still loading (before provisional readiness)
        createWithOptions({ onError: secondOnError });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        expect(first.getCompilationError()).toContain("unresolved call target");
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
    });

    it("reports a delayed validation error to a caller that hits the cache after provisional readiness", async () => {
        let rejectValidation!: (error: Error) => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((_resolve, reject) => {
                rejectValidation = reject;
            });
        });
        const firstOnError = vi.fn();
        const first = createWithOptions({ onError: firstOnError });
        // Wait for provisional readiness (effect appears ready for drawing)
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        // Cache hit after provisional readiness: the effect looks ready
        const secondOnError = vi.fn();
        createWithOptions({ onError: secondOnError });

        // Validation fails
        rejectValidation(new Error("WGSL compilation error"));
        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        expect(first.getCompilationError()).toContain("WGSL compilation error");
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
    });

    it("does not call the error callback of a cache-hit caller when delayed validation succeeds (before provisional readiness)", async () => {
        let resolveValidation!: () => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((resolve) => {
                resolveValidation = resolve;
            });
        });
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();

        const first = createWithOptions({ onCompiled: firstOnCompiled });
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        expect(first.isReady()).toBe(false);

        // Provisional readiness fires both onCompiled callbacks
        await vi.waitFor(() => expect(firstOnCompiled).toHaveBeenCalledOnce());
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

        // Validation succeeds
        resolveValidation();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        expect(secondOnError).not.toHaveBeenCalled();
        expect(first.isReady()).toBe(true);
    });

    it("does not call the error callback of a cache-hit caller when delayed validation succeeds (after provisional readiness)", async () => {
        let resolveValidation!: () => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((resolve) => {
                resolveValidation = resolve;
            });
        });
        const firstOnCompiled = vi.fn();
        const first = createWithOptions({ onCompiled: firstOnCompiled });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        // Cache hit after provisional readiness
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError });
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

        // Validation succeeds
        resolveValidation();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        expect(secondOnError).not.toHaveBeenCalled();
        expect(first.isReady()).toBe(true);
    });

    it("reports a delayed validation error to a requester that hit the cache with both callbacks before provisional readiness", async () => {
        failAfterProvisionalReadiness("WGSL compile error");
        const firstOnError = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        const requester = new DrawWrapper(engine);

        const first = createWithOptions({ onError: firstOnError });
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError, requester });
        expect(first.isReady()).toBe(false);

        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        // onCompiled was called during provisional readiness, and onError after validation failed
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
    });

    it("reports a delayed validation error to a requester that hits the cache with both callbacks after provisional readiness", async () => {
        let rejectValidation!: (error: Error) => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((_resolve, reject) => {
                rejectValidation = reject;
            });
        });
        const firstOnError = vi.fn();
        const first = createWithOptions({ onError: firstOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        const requester = new DrawWrapper(engine);
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError, requester });
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

        rejectValidation(new Error("WGSL compile error"));
        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
    });

    it("does not report a delayed validation error to a requester that was disposed before validation failed", async () => {
        let rejectValidation!: (error: Error) => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((_resolve, reject) => {
                rejectValidation = reject;
            });
        });
        const firstOnError = vi.fn();
        const first = createWithOptions({ onError: firstOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        const secondOnError = vi.fn();
        const requester = new DrawWrapper(engine);
        createWithOptions({ onError: secondOnError, requester });
        // The requester is disposed: its _pendingEffect is cleared
        requester.dispose();

        rejectValidation(new Error("WGSL compile error"));
        await vi.waitFor(() => expect(firstOnError).toHaveBeenCalledOnce());

        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("does not call the error callback of a requester that hit the cache with both callbacks when delayed validation succeeds", async () => {
        let resolveValidation!: () => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((resolve) => {
                resolveValidation = resolve;
            });
        });
        const firstOnCompiled = vi.fn();
        const first = createWithOptions({ onCompiled: firstOnCompiled });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();
        const requester = new DrawWrapper(engine);
        createWithOptions({ onCompiled: secondOnCompiled, onError: secondOnError, requester });
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

        resolveValidation();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        expect(secondOnError).not.toHaveBeenCalled();
    });

    it("clears the pending error entries from _cacheHits when delayed validation succeeds (anonymous caller)", async () => {
        let resolveValidation!: () => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((resolve) => {
                resolveValidation = resolve;
            });
        });
        const first = createWithOptions({ onCompiled: vi.fn() });
        createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        resolveValidation();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        // The [null, onError] entries preserved for validation must be cleared so they do not retain the callbacks
        expect(first["_cacheHits"]?.size ?? 0).toBe(0);
    });

    it("clears the pending error entries from _cacheHits when delayed validation succeeds (requester)", async () => {
        let resolveValidation!: () => void;
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            (args[10] as () => void)();
            return new Promise<void>((resolve) => {
                resolveValidation = resolve;
            });
        });
        const first = createWithOptions({ onCompiled: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        const requester = new DrawWrapper(engine);
        createWithOptions({ onError: vi.fn(), requester });

        resolveValidation();
        await new Promise<void>((resolve) => setTimeout(resolve, 10));

        expect(first["_cacheHits"]?.size ?? 0).toBe(0);
    });

    // Prepares the pipeline context like WebGPU (see WebGPUEngine._preparePipelineContextAsync): the engine reports the context ready for
    // drawing (onReady) in the call, or, when the readiness is gated (like while the GLSL translators load), once the call returned its
    // promise. The promise settles once the shader modules are validated.
    const prepareLikeWebGPU = ({ gateReadiness = false } = {}) => {
        const preparation: { readiness?: () => void; pass?: () => void; fail?: (error: Error) => void } = {};
        likeWebGPU();
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            if (gateReadiness) {
                await new Promise<void>((resolve) => (preparation.readiness = resolve));
            }
            (args[10] as () => void)();
            await new Promise<void>((resolve, reject) => {
                preparation.pass = resolve;
                preparation.fail = reject;
            });
        });
        return preparation;
    };

    // Runs the reactions of the settled promises
    const settle = async () => await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const expectNothingKeptForValidation = (effect: Effect) => {
        expect(effect["_pendingValidation"]).toBeFalsy();
        expect(effect["_cacheHits"]?.size ?? 0).toBe(0);
    };

    it.each([
        ["fails", true],
        ["succeeds", false],
    ])(
        "reports the result of a delayed validation that %s to the callers that hit the cache before and after a readiness the engine reports once its preparation returned",
        async (_result, fails) => {
            const preparation = prepareLikeWebGPU({ gateReadiness: true });
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            const compilingOnError = vi.fn();
            createWithOptions({ onError: compilingOnError });
            await vi.waitFor(() => expect(preparation.readiness).toBeDefined());

            // The preparation returned its promise, and the translators still load
            const loadingRequester = new DrawWrapper(engine);
            const loadingOnCompiled = vi.fn();
            const loadingOnError = vi.fn();
            createWithOptions({ onCompiled: loadingOnCompiled, onError: loadingOnError, requester: loadingRequester });
            expect(first.isReady()).toBe(false);

            preparation.readiness!();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const readyOnError = vi.fn();
            const readyRequester = new DrawWrapper(engine);
            const readyRequesterOnError = vi.fn();
            createWithOptions({ onError: readyOnError });
            createWithOptions({ onError: readyRequesterOnError, requester: readyRequester });
            expect(loadingOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

            if (fails) {
                preparation.fail!(new Error("WGSL validation error"));
            } else {
                preparation.pass!();
            }
            await settle();

            const errorCallbacks = [creatorOnError, compilingOnError, loadingOnError, readyOnError, readyRequesterOnError];
            for (const onError of errorCallbacks) {
                expect(onError.mock.calls).toEqual(fails ? [[first, first.getCompilationError()]] : []);
            }
            expect(first.getCompilationError()).toMatch(fails ? /WGSL validation error/ : /^$/);
            expect(loadingOnCompiled).toHaveBeenCalledOnce();
            expectNothingKeptForValidation(first);
        }
    );

    it.each([
        ["in the preparation, fails", false, true],
        ["in the preparation, succeeds", false, false],
        ["once the preparation returned, fails", true, true],
        ["once the preparation returned, succeeds", true, false],
    ])(
        "reports the result of a delayed validation to the callers that hit the cache in the readiness notification when the engine reports the readiness %s",
        async (_order, gateReadiness, fails) => {
            const preparation = prepareLikeWebGPU({ gateReadiness });
            const nested = {
                fromCreator: { onCompiled: vi.fn(), onError: vi.fn(), requesterOnCompiled: vi.fn(), requesterOnError: vi.fn(), requester: new DrawWrapper(engine) },
                fromWaiter: { onCompiled: vi.fn(), onError: vi.fn(), requesterOnCompiled: vi.fn(), requesterOnError: vi.fn(), requester: new DrawWrapper(engine) },
            };
            const lookUp = (callbacks: typeof nested.fromCreator) => {
                createWithOptions({ onCompiled: callbacks.onCompiled, onError: callbacks.onError });
                createWithOptions({ onCompiled: callbacks.requesterOnCompiled, onError: callbacks.requesterOnError, requester: callbacks.requester });
            };

            // The creator's onCompiled runs after the waiters are called, in the same notification
            const first = createWithOptions({ onCompiled: () => lookUp(nested.fromCreator), onError: vi.fn() });
            createWithOptions({ onCompiled: () => lookUp(nested.fromWaiter), onError: vi.fn() });
            // The readiness comes once the engine returned its promise, or in the call
            await vi.waitFor(() => expect(!gateReadiness || preparation.readiness).toBeTruthy());
            preparation.readiness?.();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            for (const callbacks of Object.values(nested)) {
                expect(callbacks.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(callbacks.requesterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            }

            if (fails) {
                preparation.fail!(new Error("WGSL validation error"));
            } else {
                preparation.pass!();
            }
            await settle();

            for (const callbacks of Object.values(nested)) {
                for (const onError of [callbacks.onError, callbacks.requesterOnError]) {
                    expect(onError.mock.calls).toEqual(fails ? [[first, first.getCompilationError()]] : []);
                }
                expect(callbacks.onCompiled).toHaveBeenCalledOnce();
                expect(callbacks.requesterOnCompiled).toHaveBeenCalledOnce();
            }
            expectNothingKeptForValidation(first);
        }
    );

    it.each([
        ["keeps", true],
        ["replaces", false],
    ])(
        "reports the delayed validation error of a second preparation that %s the pipeline context once the first preparation fulfilled",
        async (_context, keepExistingPipelineContext) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            const waitingOnCompiled = vi.fn();
            const waitingOnError = vi.fn();
            const waitingRequester = new DrawWrapper(engine);
            createWithOptions({ onCompiled: waitingOnCompiled, onError: waitingOnError, requester: waitingRequester });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const context = first.getPipelineContext();
            // A caller that hits the cache while the first preparation validates, and a requester that waited for the compilation and
            // looks the effect up again while it validates, like a material in every frame
            const earlierOnError = vi.fn();
            createWithOptions({ onError: earlierOnError });
            createWithOptions({ onCompiled: waitingOnCompiled, onError: waitingOnError, requester: waitingRequester });

            const secondPreparation = prepareLikeWebGPU();
            // Like the specialization of a ready effect for non-float vertex buffers, which WebGPU prepares again in the same context
            first._prepareEffect(keepExistingPipelineContext);
            expect(first.getPipelineContext() === context).toBe(keepExistingPipelineContext);
            expect(first.isReady()).toBe(true);
            const laterRequester = new DrawWrapper(engine);
            const laterOnError = vi.fn();
            createWithOptions({ onError: laterOnError, requester: laterRequester });

            // The first preparation fulfills once it sees that its stages were superseded
            firstPreparation.pass!();
            await settle();
            expect(first["_pendingValidation"]).toBeTruthy();
            expect(earlierOnError).not.toHaveBeenCalled();
            expect(laterOnError).not.toHaveBeenCalled();

            secondPreparation.fail!(new Error("WGSL validation error"));
            await settle();

            expect(creatorOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
            expect(earlierOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
            expect(laterOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
            expect(waitingOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
            // Its request got the readiness once: the second preparation does not call it again
            expect(waitingOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expectNothingKeptForValidation(first);
        }
    );

    it.each([
        ["before", true],
        ["after", false],
    ])("ignores the rejection of a superseded preparation of the same pipeline context %s the new preparation fulfills", async (_order, rejectFirst) => {
        const firstPreparation = prepareLikeWebGPU();
        const creatorOnError = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const hitOnError = vi.fn();
        createWithOptions({ onError: hitOnError });
        const secondPreparation = prepareLikeWebGPU();
        first._prepareEffect(true);

        if (rejectFirst) {
            firstPreparation.fail!(new Error("Stale validation error"));
            await settle();
        }
        secondPreparation.pass!();
        await settle();
        if (!rejectFirst) {
            firstPreparation.fail!(new Error("Stale validation error"));
            await settle();
        }

        expect(creatorOnError).not.toHaveBeenCalled();
        expect(hitOnError).not.toHaveBeenCalled();
        expect(first.isReady()).toBe(true);
        expect(first.getCompilationError()).toBe("");
        expectNothingKeptForValidation(first);
    });

    // The lookup a callback makes for a requester replaces (other callbacks), removes (only onCompiled) or cancels (no callback) its request
    const replacements = [
        ["replaces the error callback", true, true],
        ["removes the error callback", true, false],
        ["cancels the request", false, false],
    ] as const;

    it.each(replacements)(
        "reports a delayed validation error only to the live error callback when an earlier waiter %s of a later one during the readiness notification",
        async (_change, withOnCompiled, withOnError) => {
            const preparation = prepareLikeWebGPU();
            const requester = new DrawWrapper(engine);
            const originalOnCompiled = vi.fn();
            const originalOnError = vi.fn();
            const replacementOnCompiled = vi.fn();
            const replacementOnError = vi.fn();

            const first = createWithOptions({ onError: vi.fn() });
            // Called before the request of the requester, which still waits when the earlier waiter looks the effect up
            createWithOptions({
                onCompiled: () => {
                    createWithOptions({ onCompiled: withOnCompiled ? replacementOnCompiled : null, onError: withOnError ? replacementOnError : null, requester });
                },
            });
            createWithOptions({ onCompiled: originalOnCompiled, onError: originalOnError, requester });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));

            preparation.fail!(new Error("WGSL validation error"));
            await settle();

            expect(originalOnCompiled).not.toHaveBeenCalled();
            expect(originalOnError).not.toHaveBeenCalled();
            expect(replacementOnCompiled).toHaveBeenCalledTimes(withOnCompiled ? 1 : 0);
            expect(replacementOnError.mock.calls).toEqual(withOnError ? [[first, first.getCompilationError()]] : []);
            expectNothingKeptForValidation(first);
        }
    );

    it.each(replacements)(
        "reports a delayed validation error only to the live error callback when the callback of a ready hit %s of its requester",
        async (_change, withOnCompiled, withOnError) => {
            const preparation = prepareLikeWebGPU();
            const first = createWithOptions({ onError: vi.fn() });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const requester = new DrawWrapper(engine);
            const outerOnError = vi.fn();
            const nestedOnCompiled = vi.fn();
            const nestedOnError = vi.fn();
            const outerOnCompiled = vi.fn(() => {
                createWithOptions({ onCompiled: withOnCompiled ? nestedOnCompiled : null, onError: withOnError ? nestedOnError : null, requester });
            });

            createWithOptions({ onCompiled: outerOnCompiled, onError: outerOnError, requester });
            expect(outerOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

            preparation.fail!(new Error("WGSL validation error"));
            await settle();

            expect(outerOnError).not.toHaveBeenCalled();
            // The request already got the result the effect was ready with
            expect(nestedOnCompiled).not.toHaveBeenCalled();
            expect(nestedOnError.mock.calls).toEqual(withOnError ? [[first, first.getCompilationError()]] : []);
            expectNothingKeptForValidation(first);
        }
    );

    it.each([
        ["without requester", false],
        ["with a requester", true],
    ])("calls once the onError of a cache hit %s that a waiter makes while a delayed validation error is reported", async (_kind, withRequester) => {
        const preparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const nestedOnError = vi.fn();
        createWithOptions({
            onError: () => {
                createWithOptions({ onError: nestedOnError, requester: withRequester ? new DrawWrapper(engine) : undefined });
            },
        });

        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(nestedOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["without requester", false],
        ["with a requester", true],
    ])("reports a failed delayed validation right away to a cache hit %s after it, and keeps nothing for it", async (_kind, withRequester) => {
        const preparation = prepareLikeWebGPU();
        const creatorOnError = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        preparation.fail!(new Error("WGSL validation error"));
        await settle();
        expect(creatorOnError).toHaveBeenCalledOnce();

        const onCompiled = vi.fn();
        const onError = vi.fn();
        createWithOptions({ onCompiled, onError, requester: withRequester ? new DrawWrapper(engine) : undefined });

        expect(onError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(onCompiled).not.toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["synchronously", false],
        ["in parallel, completed by a readiness check", true],
    ])("makes no copy of the error callbacks of the callers that hit the cache, and keeps none, when a WebGL compilation completes %s", async (_mode, parallel) => {
        const compilation = parallel ? useParallelCompilation() : undefined;
        try {
            const anonymousOnError = vi.fn();
            const requesterOnError = vi.fn();
            const anonymousOnCompiled = vi.fn();
            const requesterOnCompiled = vi.fn();
            const errorCallbacks: unknown[] = [anonymousOnError, requesterOnError];
            const set = vi.spyOn(Map.prototype, "set");

            const first = createWithOptions();
            createWithOptions({ onCompiled: anonymousOnCompiled, onError: anonymousOnError });
            createWithOptions({ onCompiled: requesterOnCompiled, onError: requesterOnError, requester: new DrawWrapper(engine) });
            // A parallel compilation completes in the readiness check of the render loop
            await vi.waitFor(() => expect(compilation ? getContext(first)?.onCompiled : first.isReady()).toBeTruthy());
            if (compilation) {
                compilation.completed = true;
                set.mockClear();
            }
            expect(first.isReady()).toBe(true);
            const copies = set.mock.calls.filter(([, value]) => Array.isArray(value) && value.some((callback) => errorCallbacks.includes(callback)));
            set.mockRestore();

            expect(anonymousOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(requesterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            // The records the lookups made while the effect compiled, but no copy once the compilation completed
            expect(copies).toHaveLength(compilation ? 0 : 2);
            expectNothingKeptForValidation(first);
        } finally {
            compilation?.restore();
        }
    });

    it("keeps nothing, even during the readiness notification, for the callers that hit the cache before or in the readiness notification of a synchronous WebGL compilation", async () => {
        const nestedOnCompiled = vi.fn();
        const nestedOnError = vi.fn();
        const waiterOnCompiled = vi.fn();
        const waiterOnError = vi.fn();
        const duringNotification: unknown[] = [];
        const first = createWithOptions({
            onCompiled: (effect) => {
                const set = vi.spyOn(Map.prototype, "set");
                createWithOptions({ onCompiled: nestedOnCompiled, onError: nestedOnError });
                createWithOptions({ onCompiled: nestedOnCompiled, onError: nestedOnError, requester: new DrawWrapper(engine) });
                const records = set.mock.calls.filter(([, value]) => Array.isArray(value) && value.includes(nestedOnError));
                set.mockRestore();
                duringNotification.push(effect["_cacheHits"]?.size ?? 0, records.length);
            },
        });
        // Notified before the creator's onCompiled
        createWithOptions({ onCompiled: waiterOnCompiled, onError: waiterOnError, requester: new DrawWrapper(engine) });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(nestedOnCompiled).toHaveBeenCalledTimes(2);
        expect(waiterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(nestedOnError).not.toHaveBeenCalled();
        expect(waiterOnError).not.toHaveBeenCalled();
        expect(duringNotification).toEqual([0, 0]);
        expectNothingKeptForValidation(first);
    });

    it("does not report a delayed validation error to a requester that moved to another effect", async () => {
        const preparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const requester = new DrawWrapper(engine);
        const onError = vi.fn();
        createWithOptions({ onError, requester });
        // The requester selects another variant, which is not in the engine cache
        const other = createWithOptions({ defines: "#define OTHER_VARIANT", requester });
        expect(other).not.toBe(first);

        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(onError).not.toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    it("calls no callback once the effect is disposed while its delayed validation is pending", async () => {
        const preparation = prepareLikeWebGPU();
        const creatorOnError = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const anonymousOnError = vi.fn();
        const requesterOnError = vi.fn();
        createWithOptions({ onError: anonymousOnError });
        createWithOptions({ onError: requesterOnError, requester: new DrawWrapper(engine) });

        first.dispose(true);
        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(creatorOnError).not.toHaveBeenCalled();
        expect(anonymousOnError).not.toHaveBeenCalled();
        expect(requesterOnError).not.toHaveBeenCalled();
        expect(first["_cacheHits"]?.size ?? 0).toBe(0);
    });

    it("reports a delayed validation error to a waiter whose onCompiled threw in the readiness notification, and to the later waiters", async () => {
        const preparation = prepareLikeWebGPU();
        const throwingOnError = vi.fn();
        const laterOnCompiled = vi.fn();
        const laterOnError = vi.fn();
        const first = createWithOptions({ onError: vi.fn() });
        createWithOptions({
            onCompiled: () => {
                throw new Error("Callback failure");
            },
            onError: throwingOnError,
            requester: new DrawWrapper(engine),
        });
        createWithOptions({ onCompiled: laterOnCompiled, onError: laterOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        expect(laterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);

        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(throwingOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(laterOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expectNothingKeptForValidation(first);
    });

    it("reports the failure of an asynchronous preparation whose readiness notification throws to the callers that hit the cache before", async () => {
        prepareLikeWebGPU();
        const waiterOnCompiled = vi.fn();
        const waiterOnError = vi.fn();
        const creatorOnError = vi.fn();
        // The exception of the creator's onCompiled rejects the preparation of an engine whose preparation is asynchronous (WebGPU)
        const first = createWithOptions({
            onCompiled: () => {
                throw new Error("Callback failure");
            },
            onError: creatorOnError,
        });
        createWithOptions({ onCompiled: waiterOnCompiled, onError: waiterOnError });
        await vi.waitFor(() => expect(creatorOnError).toHaveBeenCalledOnce());

        expect(waiterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(waiterOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["replaces", true],
        ["removes", false],
    ])("reports a delayed validation error to the last lookup of a requester that %s its error callback while the validation is pending", async (_change, withOnError) => {
        const preparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const requester = new DrawWrapper(engine);
        const firstOnError = vi.fn();
        const lastOnError = vi.fn();
        const lastOnCompiled = vi.fn();
        createWithOptions({ onError: firstOnError, requester });
        createWithOptions({ onCompiled: lastOnCompiled, onError: withOnError ? lastOnError : null, requester });

        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(firstOnError).not.toHaveBeenCalled();
        expect(lastOnError).toHaveBeenCalledTimes(withOnError ? 1 : 0);
        // The first lookup gave no onCompiled to call with the readiness: the last one gets it
        expect(lastOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expectNothingKeptForValidation(first);
    });

    it("does not report the delayed validation error of a later preparation to the requests a successful validation settled", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const onCompiled = vi.fn();
        const onError = vi.fn();
        createWithOptions({ onCompiled, onError, requester: new DrawWrapper(engine) });
        firstPreparation.pass!();
        await settle();
        expectNothingKeptForValidation(first);

        const secondPreparation = prepareLikeWebGPU();
        first._prepareEffect(true);
        secondPreparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(onCompiled).toHaveBeenCalledOnce();
        expect(onError).not.toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    it("keeps nothing during a delayed validation for a waiter whose requester was disposed before the readiness", async () => {
        const preparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        const disposedRequester = new DrawWrapper(engine);
        const disposedOnError = vi.fn();
        createWithOptions({ onCompiled: vi.fn(), onError: disposedOnError, requester: disposedRequester });
        disposedRequester.dispose();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(first["_cacheHits"]?.has(disposedRequester) ?? false).toBe(false);
        preparation.fail!(new Error("WGSL validation error"));
        await settle();
        expect(disposedOnError).not.toHaveBeenCalled();
    });

    it("reports the pending validation of the restored context when a later preparation fails before the effect is ready", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const creatorOnError = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        // The later preparation fails before it reports the context ready (like a shader stage that fails to compile)
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
            throw new Error("Stage creation error");
        });
        first._prepareEffect(true);
        await settle();
        expect(creatorOnError).toHaveBeenCalledOnce();
        expect(first.isReady()).toBe(true);
        const onError = vi.fn();
        createWithOptions({ onError });

        firstPreparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(creatorOnError).toHaveBeenCalledTimes(2);
        expect(first.getCompilationError()).toContain("WGSL validation error");
        expect(first.isReady()).toBe(false);
        expect(onError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expectNothingKeptForValidation(first);
    });

    it("keeps nothing during a delayed validation for a requester that its ready hit disposes, or that looks the effect up again with no callback", async () => {
        prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const disposedRequester = new DrawWrapper(engine);
        createWithOptions({ onCompiled: () => disposedRequester.dispose(), onError: vi.fn(), requester: disposedRequester });
        const cancelledRequester = new DrawWrapper(engine);
        createWithOptions({ onError: vi.fn(), requester: cancelledRequester });
        expect(first["_cacheHits"]?.has(cancelledRequester)).toBe(true);
        createWithOptions({ requester: cancelledRequester });

        expect(first["_pendingValidation"]).toBeTruthy();
        expect(first["_cacheHits"]?.size ?? 0).toBe(0);
    });

    it("keeps nothing for the callers that hit the cache of a ready effect without delayed validation", async () => {
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const onCompiled = vi.fn();
        const onError = vi.fn();
        createWithOptions({ onCompiled, onError });
        createWithOptions({ onCompiled, onError, requester: new DrawWrapper(engine) });

        expect(onCompiled).toHaveBeenCalledTimes(2);
        expect(onError).not.toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["failed", true],
        ["passed", false],
    ])(
        "applies the delayed validation of the restored context that %s while a later preparation ran, once that preparation fails before the effect is ready",
        async (_result, fails) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            let failLaterPreparation!: () => void;
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
                await new Promise<void>((resolve) => (failLaterPreparation = resolve));
                throw new Error("Stage creation error");
            });
            first._prepareEffect(true);
            if (fails) {
                firstPreparation.fail!(new Error("WGSL validation error"));
            } else {
                firstPreparation.pass!();
            }
            await settle();
            expect(creatorOnError).not.toHaveBeenCalled();

            failLaterPreparation();
            await settle();
            const onError = vi.fn();
            createWithOptions({ onError });

            expect(creatorOnError).toHaveBeenCalledTimes(fails ? 2 : 1);
            expect(first.getCompilationError()).toContain(fails ? "WGSL validation error" : "Stage creation error");
            expect(first.isReady()).toBe(!fails);
            expect(onError.mock.calls).toEqual(fails ? [[first, first.getCompilationError()]] : []);
            expectNothingKeptForValidation(first);
        }
    );

    it("keeps nothing for a validation once a synchronous preparation of a ready effect throws", async () => {
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
            throw new Error("Stage creation error");
        });

        first._prepareEffect(true);
        createWithOptions({ onError: vi.fn() });

        expect(first.isReady()).toBe(true);
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["disposes its requester", (requester: DrawWrapper) => requester.dispose()],
        ["moves its requester to another effect", (requester: DrawWrapper) => createWithOptions({ defines: "#define OTHER_VARIANT", requester })],
    ])("keeps nothing during a delayed validation for a waiter whose onCompiled %s in the readiness notification", async (_change, change) => {
        const preparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        const requester = new DrawWrapper(engine);
        const onError = vi.fn();
        createWithOptions({ onCompiled: () => change(requester), onError, requester });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));

        expect(first["_pendingValidation"]).toBeTruthy();
        expect(first["_cacheHits"]?.size ?? 0).toBe(0);
        preparation.fail!(new Error("WGSL validation error"));
        await settle();
        expect(onError).not.toHaveBeenCalled();
    });

    it("reports the failure of a synchronous WebGL compilation whose readiness throws before the waiters are notified to the callers that hit the cache", async () => {
        vi.spyOn(engine, "_onEffectCompiled").mockImplementationOnce(() => {
            throw new Error("Sampler binding error");
        });
        const creatorOnError = vi.fn();
        const anonymousOnError = vi.fn();
        const requesterOnError = vi.fn();
        const onCompiled = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        createWithOptions({ onCompiled, onError: anonymousOnError });
        createWithOptions({ onCompiled, onError: requesterOnError, requester: new DrawWrapper(engine) });

        await vi.waitFor(() => expect(creatorOnError).toHaveBeenCalledOnce());

        expect(first.getCompilationError()).toContain("Sampler binding error");
        expect(onCompiled).not.toHaveBeenCalled();
        expect(anonymousOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(requesterOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["fails", true],
        ["passes", false],
    ])(
        "reports the error of a later preparation that fails before the effect is ready, then the result of the restored validation, which %s, to the callers that hit the cache for it or in the error callbacks, like to the creator",
        async (_result, fails) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const nested = { onCompiled: vi.fn(), onError: vi.fn(), requesterOnCompiled: vi.fn(), requesterOnError: vi.fn() };
            let lookedUp = false;
            const first = createWithOptions({
                onError: (effect, errors) => {
                    creatorOnError(effect, errors);
                    if (!lookedUp) {
                        lookedUp = true;
                        createWithOptions({ onCompiled: nested.onCompiled, onError: nested.onError });
                        createWithOptions({ onCompiled: nested.requesterOnCompiled, onError: nested.requesterOnError, requester: new DrawWrapper(engine) });
                    }
                },
            });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const anonymousOnError = vi.fn();
            const requesterOnError = vi.fn();
            createWithOptions({ onError: anonymousOnError });
            createWithOptions({ onError: requesterOnError, requester: new DrawWrapper(engine) });
            // The later preparation fails before it reports the context ready: the effect keeps the previous context and its pending validation
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
                throw new Error("Stage creation error");
            });
            first._prepareEffect(true);
            await settle();
            const laterError = first.getCompilationError();
            expect(laterError).toContain("Stage creation error");
            expect(first.isReady()).toBe(true);

            if (fails) {
                firstPreparation.fail!(new Error("WGSL validation error"));
            } else {
                firstPreparation.pass!();
            }
            await settle();

            const errors = fails
                ? [
                      [first, laterError],
                      [first, first.getCompilationError()],
                  ]
                : [[first, laterError]];
            expect(first.getCompilationError()).toMatch(fails ? /WGSL validation error/ : /Stage creation error/);
            for (const onError of [creatorOnError, anonymousOnError, requesterOnError]) {
                expect(onError.mock.calls).toEqual(errors);
            }
            expect(nested.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(nested.requesterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(nested.onError.mock.calls).toEqual(errors.slice(1));
            expect(nested.requesterOnError.mock.calls).toEqual(errors.slice(1));
            expect(first.isReady()).toBe(!fails);
            expectNothingKeptForValidation(first);
        }
    );

    it("keeps nothing for the validation of the previous context when a later preparation that fails before the effect is ready falls back", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const creatorOnError = vi.fn();
        const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const onError = vi.fn();
        createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError });
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
            throw new Error("Stage creation error");
        });

        first._prepareEffect(true);
        await vi.waitFor(() => expect(creatorOnError).toHaveBeenCalledOnce());
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        firstPreparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(creatorOnError).toHaveBeenCalledOnce();
        expect(onError).toHaveBeenCalledExactlyOnceWith(first, expect.stringContaining("Stage creation error"));
        expect(first.isReady()).toBe(true);
        expectNothingKeptForValidation(first);
    });

    it("reports the error of the restored preparation after the one of a later preparation that fails before the effect is ready, and not the result of a superseded one, when three preparations overlap", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const creatorOnError = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const onError = vi.fn();
        createWithOptions({ onError });
        // A second preparation of the same context is ready with its own pending validation
        const secondPreparation = prepareLikeWebGPU();
        first._prepareEffect(true);
        expect(first.isReady()).toBe(true);
        // A third one fails before it is ready, once both validations failed
        let failThirdPreparation!: () => void;
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
            await new Promise<void>((resolve) => (failThirdPreparation = resolve));
            throw new Error("Stage creation error");
        });
        first._prepareEffect(true);
        firstPreparation.fail!(new Error("Superseded validation error"));
        secondPreparation.fail!(new Error("WGSL validation error"));
        await settle();
        expect(creatorOnError).not.toHaveBeenCalled();

        failThirdPreparation();
        await settle();

        const errors = creatorOnError.mock.calls.map(([, errors]) => errors);
        expect(errors).toEqual([expect.stringContaining("Stage creation error"), expect.stringContaining("WGSL validation error")]);
        expect(onError.mock.calls).toEqual(creatorOnError.mock.calls);
        expect(first.isReady()).toBe(false);
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["passed", false, false],
        ["failed", true, false],
        ["failed, and the callback throws again for its error", true, true],
    ])(
        "applies the result of the restored validation when the error callback of the effect throws once a later preparation fails before the effect is ready, and the validation %s while that preparation ran",
        async (_result, fails, throwsAgain) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const lookupOnError = vi.fn();
            const callbackError = new Error("Error callback failed");
            const resultCallbackError = new Error("Error callback failed again");
            let throwing = false;
            const first = createWithOptions({
                onError: (effect, errors) => {
                    creatorOnError(effect, errors);
                    if (!throwing) {
                        return;
                    }
                    if (creatorOnError.mock.calls.length > 1) {
                        throw resultCallbackError;
                    }
                    throwing = throwsAgain;
                    // A cache hit of the ready effect, kept for the pending validation, then the callback throws
                    createWithOptions({ onError: lookupOnError });
                    throw callbackError;
                },
            });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            // The later preparation fails before it reports the context ready. Its promise records what the handlers of the effect let out
            // (with a plain promise, the error of the callback is an unhandled rejection)
            const letOut: unknown[] = [];
            class ObservedPromise extends Promise<void> {
                public override then<TResult1 = void, TResult2 = never>(
                    onFulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
                    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
                ): Promise<TResult1 | TResult2> {
                    const handled = super.then(onFulfilled, onRejected);
                    Promise.prototype.then.call(handled, undefined, (error: unknown) => letOut.push(error));
                    return handled;
                }
            }
            let failLaterPreparation!: (error: Error) => void;
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => new ObservedPromise((_resolve, reject) => (failLaterPreparation = reject)));
            first._prepareEffect(true);
            // The validation of the previous context settles while the later preparation runs: its result is kept for a restoration
            if (fails) {
                firstPreparation.fail!(new Error("WGSL validation error"));
            } else {
                firstPreparation.pass!();
            }
            await settle();
            expect(creatorOnError).not.toHaveBeenCalled();

            throwing = true;
            failLaterPreparation(new Error("Stage creation error"));
            await settle();

            // The first error of the callback is let out as is, an error it throws for the result is logged, and the restored validation applies
            // its result to the callers like with no throw
            expect(letOut).toEqual([callbackError]);
            const reported = vi.mocked(Logger.Error).mock.calls.filter(([message]) => Array.isArray(message));
            expect(reported.map(([message]) => (message as unknown[])[1])).toEqual(throwsAgain ? [resultCallbackError] : []);
            const laterError = [first, expect.stringContaining("Stage creation error")];
            const validationError = [first, expect.stringContaining("WGSL validation error")];
            expect(creatorOnError.mock.calls).toEqual(fails ? [laterError, validationError] : [laterError]);
            expect(lookupOnError.mock.calls).toEqual(fails ? [validationError] : []);
            expect(first.isReady()).toBe(!fails);
            expectNothingKeptForValidation(first);
        }
    );

    it("does not report a delayed validation error to a waiter whose requester an earlier waiter disposes while the error is reported", async () => {
        const preparation = prepareLikeWebGPU();
        const first = createWithOptions({ onError: vi.fn() });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const disposedRequester = new DrawWrapper(engine);
        const disposedOnError = vi.fn();
        createWithOptions({ onError: () => disposedRequester.dispose(), requester: new DrawWrapper(engine) });
        createWithOptions({ onError: disposedOnError, requester: disposedRequester });

        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(disposedOnError).not.toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    // A cache-hit waiter that gets the error of a later preparation that failed before the effect was ready looks the effect up from its
    // error callback. The requests waiting when the error is reported get it; a request made by the callback waits for the restored validation
    const nestedLookups: [string, (laterRequester: DrawWrapper, nested: { onCompiled: Mock; onError: Mock }) => void, "both" | "validation" | "none", boolean, number][] = [
        // [lookup, made by, the errors the lookup gets, whether the later waiter keeps its request, onCompiled calls of the lookup]
        ["without requester", (_later, nested) => createWithOptions({ onCompiled: nested.onCompiled, onError: nested.onError }), "validation", true, 1],
        ["for a new requester", (_later, nested) => createWithOptions({ onError: nested.onError, requester: new DrawWrapper(engine) }), "validation", true, 0],
        [
            "that registers a later waiter again once it cancelled it",
            (later, nested) => {
                createWithOptions({ requester: later });
                createWithOptions({ onError: nested.onError, requester: later });
            },
            "validation",
            false,
            0,
        ],
        ["that replaces the error callback of a later waiter", (later, nested) => createWithOptions({ onError: nested.onError, requester: later }), "both", false, 0],
        ["that cancels a later waiter", (later) => createWithOptions({ requester: later }), "none", false, 0],
    ];

    it.each(
        nestedLookups.flatMap(([lookup, lookUp, ...expected]) => [[lookup, "fails", true, lookUp, ...expected] as const, [lookup, "passes", false, lookUp, ...expected] as const])
    )(
        "reports to a lookup %s that a cache-hit waiter makes for the error of a later preparation that fails before the effect is ready only what the requests waiting for that error get, and the restored validation, which %s",
        async (_lookup, _result, fails, lookUp, nestedErrors, laterKept, nestedCompiled) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const nested = { onCompiled: vi.fn(), onError: vi.fn() };
            const later = { requester: new DrawWrapper(engine), onError: vi.fn() };
            const waiterOnError = vi.fn();
            createWithOptions({
                onError: (effect, errors) => {
                    waiterOnError(effect, errors);
                    if (waiterOnError.mock.calls.length === 1) {
                        lookUp(later.requester, nested);
                    }
                },
            });
            createWithOptions({ onError: later.onError, requester: later.requester });
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
                throw new Error("Stage creation error");
            });

            first._prepareEffect(true);
            await settle();
            const laterError = first.getCompilationError();
            expect(laterError).toContain("Stage creation error");
            expect(first.isReady()).toBe(true);
            expect(nested.onError.mock.calls).toEqual(nestedErrors === "both" ? [[first, laterError]] : []);

            if (fails) {
                firstPreparation.fail!(new Error("WGSL validation error"));
            } else {
                firstPreparation.pass!();
            }
            await settle();

            const validationErrors = fails ? [[first, first.getCompilationError()]] : [];
            const errors = [[first, laterError], ...validationErrors];
            expect(creatorOnError.mock.calls).toEqual(errors);
            expect(waiterOnError.mock.calls).toEqual(errors);
            expect(later.onError.mock.calls).toEqual(laterKept ? errors : []);
            expect(nested.onError.mock.calls).toEqual({ both: errors, validation: validationErrors, none: [] }[nestedErrors]);
            expect(nested.onCompiled).toHaveBeenCalledTimes(nestedCompiled);
            expect(first.isReady()).toBe(!fails);
            expectNothingKeptForValidation(first);
        }
    );

    // A callback that force-disposes the effect while its validation is pending (like releaseEffects()) ends the validation: nothing is kept
    // for it, neither right away nor once it settles, and no caller is called once the effect is disposed
    const disposals: [string, (dispose: (effect: Effect) => void, onError: Mock, late: () => void) => Promise<Effect>][] = [
        [
            "the onCompiled of a ready hit that a waiter makes in the readiness notification",
            async (dispose, onError, late) => {
                const first = createWithOptions({ onCompiled: late, onError });
                createWithOptions({ onCompiled: () => createWithOptions({ onCompiled: dispose, onError }), onError });
                createWithOptions({ onError });
                return first;
            },
        ],
        [
            "the onCompiled of a waiter in the readiness notification",
            async (dispose, onError, late) => {
                const first = createWithOptions({ onCompiled: late, onError });
                createWithOptions({ onCompiled: dispose, onError });
                createWithOptions({ onError, requester: new DrawWrapper(engine) });
                return first;
            },
        ],
        [
            "the onCompiled of the creator in the readiness notification",
            async (dispose, onError, _late) => {
                const first = createWithOptions({ onCompiled: dispose, onError });
                createWithOptions({ onError, requester: new DrawWrapper(engine) });
                return first;
            },
        ],
        [
            "the onCompiled of a ready hit",
            async (dispose, onError, late) => {
                const first = createWithOptions({ onCompiled: late, onError });
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                createWithOptions({ onError, requester: new DrawWrapper(engine) });
                createWithOptions({ onCompiled: dispose, onError, requester: new DrawWrapper(engine) });
                return first;
            },
        ],
        [
            "the onError of a waiter for the error of a later preparation that fails before the effect is ready",
            async (dispose, onError, late) => {
                const first = createWithOptions({ onCompiled: late, onError: late });
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                createWithOptions({ onError: dispose });
                createWithOptions({ onError, requester: new DrawWrapper(engine) });
                vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
                    throw new Error("Stage creation error");
                });
                first._prepareEffect(true);
                return first;
            },
        ],
    ];

    it.each(disposals.flatMap(([where, setUp]) => [[where, "fails", true, setUp] as const, [where, "passes", false, setUp] as const]))(
        "keeps nothing for a pending validation, and calls no caller nor the callbacks of the effect, once %s force-disposes the effect, also once the validation %s",
        async (_where, _result, fails, setUp) => {
            const preparation = prepareLikeWebGPU();
            const onError = vi.fn();
            let disposed = 0;
            // The callbacks of the effect, and the error report of the engine, once the effect is disposed
            const calledAfterDisposal = vi.fn();
            const late = () => disposed && calledAfterDisposal();
            engine.onEffectErrorObservable.add(late);
            const first = await setUp(
                (effect) => {
                    disposed++;
                    effect.dispose(true);
                },
                onError,
                late
            );
            await vi.waitFor(() => expect(disposed).toBe(1));
            expect(first.isDisposed).toBe(true);
            expectNothingKeptForValidation(first);

            if (fails) {
                preparation.fail!(new Error("WGSL validation error"));
            } else {
                preparation.pass!();
            }
            await settle();

            expect(onError).not.toHaveBeenCalled();
            expect(calledAfterDisposal).not.toHaveBeenCalled();
            expectNothingKeptForValidation(first);
        }
    );

    it("reports nothing more, prepares no fallback, and keeps nothing, once a waiter force-disposes the effect from the error callback of a later preparation that fails before the effect is ready", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const creatorOnError = vi.fn();
        const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const disposingOnError = vi.fn((effect: Effect) => effect.dispose(true));
        createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: disposingOnError });
        prepare.mockImplementationOnce(async () => {
            throw new Error("Stage creation error");
        });

        first._prepareEffect(true);
        await settle();
        expect(disposingOnError).toHaveBeenCalledOnce();
        firstPreparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(prepare).toHaveBeenCalledTimes(2);
        expect(creatorOnError).not.toHaveBeenCalled();
        expect(first.isDisposed).toBe(true);
        expectNothingKeptForValidation(first);
    });

    it("prepares no fallback, and keeps nothing, once the error callback of the effect force-disposes it for a later preparation that fails before the effect is ready", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const creatorOnError = vi.fn((effect: Effect) => effect.dispose(true));
        const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        prepare.mockImplementationOnce(async () => {
            throw new Error("Stage creation error");
        });

        first._prepareEffect(true);
        await settle();
        expect(creatorOnError).toHaveBeenCalledOnce();
        firstPreparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(prepare).toHaveBeenCalledTimes(2);
        expect(creatorOnError).toHaveBeenCalledOnce();
        expect(first.isDisposed).toBe(true);
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["fails", true],
        ["passes", false],
    ])(
        "reports a delayed validation error only to the error callback a waiter gives when it looks the effect up again in the readiness notification, which %s",
        async (_result, fails) => {
            const preparation = prepareLikeWebGPU();
            const requester = new DrawWrapper(engine);
            const replacedOnError = vi.fn();
            const onError = vi.fn();
            const onCompiled = vi.fn();
            const first = createWithOptions({ onError: vi.fn() });
            createWithOptions({
                onCompiled: () => createWithOptions({ onCompiled, onError, requester }),
                onError: replacedOnError,
                requester,
            });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));

            if (fails) {
                preparation.fail!(new Error("WGSL validation error"));
            } else {
                preparation.pass!();
            }
            await settle();

            expect(replacedOnError).not.toHaveBeenCalled();
            expect(onCompiled).not.toHaveBeenCalled();
            expect(onError.mock.calls).toEqual(fails ? [[first, first.getCompilationError()]] : []);
            expectNothingKeptForValidation(first);
        }
    );

    it("calls no later waiter nor the callbacks of the effect, and keeps nothing, once a waiter force-disposes the effect from the error callback of a failed delayed validation", async () => {
        const preparation = prepareLikeWebGPU();
        const creatorOnError = vi.fn();
        const first = createWithOptions({ onError: creatorOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const disposingOnError = vi.fn((effect: Effect) => effect.dispose(true));
        const laterOnError = vi.fn();
        createWithOptions({ onError: disposingOnError });
        createWithOptions({ onError: laterOnError, requester: new DrawWrapper(engine) });

        preparation.fail!(new Error("WGSL validation error"));
        await settle();

        expect(disposingOnError).toHaveBeenCalledOnce();
        expect(laterOnError).not.toHaveBeenCalled();
        expect(creatorOnError).not.toHaveBeenCalled();
        expect(first.isDisposed).toBe(true);
        expectNothingKeptForValidation(first);
    });

    // A later preparation whose context compiles in parallel and never gets ready: its readiness poll times out
    const prepareStuck = () => {
        const stuck: { ready?: () => void; settle?: (error?: Error) => void } = {};
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async (...args: unknown[]) => {
            const context = args[0] as { isParallelCompiled: boolean };
            context.isParallelCompiled = true;
            // Gets ready late: the engine reports it once it compiled
            stuck.ready = () => {
                context.isParallelCompiled = false;
                (args[10] as () => void)();
            };
            await new Promise<void>((resolve, reject) => (stuck.settle = (error) => (error ? reject(error) : resolve())));
        });
        return stuck;
    };
    const timeOut = (start: () => void) => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            start();
            vi.advanceTimersByTime(121000);
        } finally {
            vi.useRealTimers();
        }
    };

    it.each([
        ["fails", true, false],
        ["passes", false, false],
        ["fails, with a second readiness poll,", true, true],
        ["passes, with a second readiness poll,", false, true],
    ])(
        "reports a later preparation that times out before the effect is ready like one that fails, then only the restored validation, which %s, and nothing once the preparation settles",
        async (_result, fails, secondPoll) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const onError = vi.fn();
            createWithOptions({ onError, requester: new DrawWrapper(engine) });
            const anonymousOnError = vi.fn();
            createWithOptions({ onError: anonymousOnError });
            const stuck = prepareStuck();

            timeOut(() => {
                first._prepareEffect();
                if (secondPoll) {
                    first.executeWhenCompiled(() => {});
                }
            });
            const timeoutError = first.getCompilationError();
            expect(timeoutError).toMatch(/timed out/);
            expect(first.isReady()).toBe(true);
            if (fails) {
                firstPreparation.fail!(new Error("WGSL validation error"));
            } else {
                firstPreparation.pass!();
            }
            await settle();
            stuck.settle!(new Error("Late stage creation error"));
            await settle();

            const errors = fails
                ? [
                      [first, timeoutError],
                      [first, expect.stringContaining("WGSL validation error")],
                  ]
                : [[first, timeoutError]];
            for (const callback of [creatorOnError, onError, anonymousOnError]) {
                expect(callback.mock.calls).toEqual(errors);
            }
            expect(first.isReady()).toBe(!fails);
            expectNothingKeptForValidation(first);
        }
    );

    it("reports a first preparation that times out once, also with a second readiness poll, and nothing once the preparation settles", async () => {
        likeWebGPU();
        const stuck = prepareStuck();
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            const onError = vi.fn();
            createWithOptions({ onError, requester: new DrawWrapper(engine) });
            for (let i = 0; i < 20 && !stuck.settle; i++) {
                await settle();
            }
            first.executeWhenCompiled(() => {});
            vi.advanceTimersByTime(121000);
            stuck.settle!(new Error("Late stage creation error"));
            await settle();
            vi.advanceTimersByTime(121000);

            const errors = [[first, expect.stringMatching(/timed out/)]];
            expect(creatorOnError.mock.calls).toEqual(errors);
            expect(onError.mock.calls).toEqual(errors);
            expect(first.isReady()).toBe(false);
            expectNothingKeptForValidation(first);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["fails, while the restored validation is pending", true, true],
        ["passes, once the restored validation passed", false, false],
    ])(
        "reports the validation of a later preparation that gets ready after its readiness poll timed out, which %s, to the lookups made since",
        async (_result, fails, restoredPending) => {
            const firstPreparation = prepareLikeWebGPU();
            const creatorOnError = vi.fn();
            const first = createWithOptions({ onError: creatorOnError });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const stuck = prepareStuck();
            timeOut(() => first._prepareEffect());
            const timeoutError = first.getCompilationError();
            if (!restoredPending) {
                firstPreparation.pass!();
                await settle();
            }

            stuck.ready!();
            expect(first.isReady()).toBe(true);
            const onError = vi.fn();
            createWithOptions({ onError, requester: new DrawWrapper(engine) });
            stuck.settle!(fails ? new Error("WGSL validation error") : undefined);
            await settle();
            // The restored validation no longer describes the effect
            firstPreparation.fail?.(new Error("Superseded validation error"));
            await settle();

            const errors = fails ? [[first, expect.stringContaining("WGSL validation error")]] : [];
            expect(onError.mock.calls).toEqual(errors);
            expect(creatorOnError.mock.calls).toEqual([[first, timeoutError], ...errors]);
            expect(first.isReady()).toBe(!fails);
            expectNothingKeptForValidation(first);
        }
    );

    it("releases the context of a preparation that gets ready after its readiness poll timed out once a fallback replaced it, and keeps the fallback", async () => {
        prepareLikeWebGPU();
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const creatorOnCompiled = vi.fn();
        const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onCompiled: creatorOnCompiled });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const stuck = prepareStuck();
        const fallbackPreparation = prepareLikeWebGPU({ gateReadiness: true });
        const deleteContext = vi.spyOn(engine, "_deletePipelineContext");
        let stuckContext: unknown;
        timeOut(() => {
            first._prepareEffect();
            stuckContext = first["_pipelineContext"];
        });
        await vi.waitFor(() => expect(fallbackPreparation.readiness).toBeDefined());

        stuck.ready!();
        expect(deleteContext).toHaveBeenCalledWith(stuckContext);
        expect(creatorOnCompiled).toHaveBeenCalledOnce();
        fallbackPreparation.readiness!();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        fallbackPreparation.pass!();
        stuck.settle!(new Error("WGSL validation error"));
        await settle();

        expect(first["_pipelineContext"]).not.toBe(stuckContext);
        expect(first.defines).not.toContain("OPTIONAL");
        expect(creatorOnCompiled).toHaveBeenCalledTimes(2);
        expect(first.isReady()).toBe(true);
        expectNothingKeptForValidation(first);
    });

    it("prepares no fallback, keeps the defines, and releases the mesh of the fallbacks, once the error callback of the effect disposes it for a later preparation that fails before the effect is ready", async () => {
        prepareLikeWebGPU();
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const unBindMesh = vi.spyOn(fallbacks, "unBindMesh");
        const disposingOnError = vi.fn((effect: Effect) => effect.dispose(true));
        const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: disposingOnError });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        unBindMesh.mockClear();
        const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");
        prepare.mockClear();
        prepare.mockImplementationOnce(async () => {
            throw new Error("Stage creation error");
        });

        first._prepareEffect(true);
        await vi.waitFor(() => expect(disposingOnError).toHaveBeenCalledOnce());
        await settle();

        expect(first.isDisposed).toBe(true);
        expect(prepare).toHaveBeenCalledOnce();
        expect(first.defines).toContain("OPTIONAL");
        expect(fallbacks.hasMoreFallbacks).toBe(true);
        expect(unBindMesh).toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["before", true],
        ["after", false],
    ])(
        "reports the errors of a later preparation and of its fallback that both fail before the effect is ready once each, and keeps nothing, when the validation of the replaced context fails %s the later preparation fails",
        async (_when, rejectsFirst) => {
            const firstPreparation = prepareLikeWebGPU();
            const fallbacks = new EffectFallbacks();
            fallbacks.addFallback(0, "OPTIONAL");
            const creatorOnError = vi.fn();
            const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: creatorOnError });
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const onError = vi.fn();
            createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError, requester: new DrawWrapper(engine) });
            let failLater!: () => void;
            vi.spyOn(engine, "_preparePipelineContextAsync")
                .mockImplementationOnce(async () => {
                    await new Promise<void>((resolve) => (failLater = resolve));
                    throw new Error("Stage creation error");
                })
                .mockImplementationOnce(async () => {
                    throw new Error("Fallback stage creation error");
                });

            first._prepareEffect(true);
            if (rejectsFirst) {
                firstPreparation.fail!(new Error("WGSL validation error"));
                await settle();
            }
            failLater();
            await vi.waitFor(() => expect(first.getCompilationError()).toMatch(/Fallback stage creation error/));
            if (!rejectsFirst) {
                firstPreparation.fail!(new Error("WGSL validation error"));
            }
            await settle();

            // The fallback replaced the context the validation was for, and failed too: the effect is not ready, and the result of the
            // validation no longer applies. A request gets the first error, like when the fallback succeeds
            const errors = [
                [first, expect.stringContaining("Stage creation error")],
                [first, expect.stringContaining("Fallback stage creation error")],
            ];
            expect(onError.mock.calls).toEqual(errors.slice(0, 1));
            expect(creatorOnError.mock.calls).toEqual(errors);
            expect(first["_pipelineContext"]).toBeNull();
            expect(first.isReady()).toBe(false);
            expect(first.allFallbacksProcessed()).toBe(true);
            expectNothingKeptForValidation(first);
        }
    );

    it("still clears the compilation observers, rejects the pending whenCompiledAsync calls, and releases the mesh of the fallbacks, once a waiter disposes the effect in the readiness notification", async () => {
        const preparation = prepareLikeWebGPU({ gateReadiness: true });
        const fallbacks = new EffectFallbacks();
        const unBindMesh = vi.spyOn(fallbacks, "unBindMesh");
        const creatorOnCompiled = vi.fn();
        const first = createWithOptions({ fallbacks, onCompiled: creatorOnCompiled });
        await vi.waitFor(() => expect(preparation.readiness).toBeDefined());
        const disposingOnCompiled = vi.fn((effect: Effect) => effect.dispose(true));
        createWithOptions({ onCompiled: disposingOnCompiled });
        const compiledObserver = vi.fn();
        first.onCompileObservable.add(compiledObserver);
        const compiled = first.whenCompiledAsync().then(
            () => "compiled",
            (error: Error) => error.message
        );

        preparation.readiness!();
        await vi.waitFor(() => expect(disposingOnCompiled).toHaveBeenCalledOnce());

        expect(first.isDisposed).toBe(true);
        expect(creatorOnCompiled).not.toHaveBeenCalled();
        expect(compiledObserver).not.toHaveBeenCalled();
        expect(first.onCompileObservable.hasObservers()).toBe(false);
        expect(first["_loadWaiters"]).toBeNull();
        expect(await compiled).toBe("The effect was disposed");
        expect(unBindMesh).toHaveBeenCalled();
    });

    it.each([
        ["once the fallbacks are exhausted", "exhausted"],
        ["once a later preparation fails before the effect is ready", "restored"],
        ["without fallback to try", "final"],
    ])(
        "still clears the error observers and releases the mesh of the fallbacks, and prepares no fallback, once a waiter disposes the effect from its error callback %s",
        async (_when, path) => {
            const fallbacks = new EffectFallbacks();
            if (path === "restored") {
                fallbacks.addFallback(0, "OPTIONAL");
            }
            const unBindMesh = vi.spyOn(fallbacks, "unBindMesh");
            // Unless a later preparation fails, the error comes while the requests wait for the compilation
            const preparation = prepareLikeWebGPU({ gateReadiness: path !== "restored" });
            const creatorOnError = vi.fn();
            const first = createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: creatorOnError });
            if (path === "restored") {
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
            } else {
                await vi.waitFor(() => expect(preparation.readiness).toBeDefined());
            }
            unBindMesh.mockClear();
            const errorObserver = vi.fn();
            first.onErrorObservable.add(errorObserver);
            const disposingOnError = vi.fn((effect: Effect) => effect.dispose(true));
            createWithOptions({ defines: "#define OPTIONAL", fallbacks, onError: disposingOnError });
            const prepare = vi.spyOn(engine, "_preparePipelineContextAsync");
            prepare.mockClear();
            if (path === "restored") {
                prepare.mockImplementationOnce(async () => {
                    throw new Error("Stage creation error");
                });
                first._prepareEffect(true);
                await vi.waitFor(() => expect(disposingOnError).toHaveBeenCalledOnce());
            } else {
                first._processCompilationErrors(new Error("Stage creation error"), null, path === "exhausted");
            }
            await settle();

            expect(disposingOnError).toHaveBeenCalledOnce();
            expect(first.isDisposed).toBe(true);
            expect(creatorOnError).not.toHaveBeenCalled();
            expect(errorObserver).not.toHaveBeenCalled();
            expect(prepare).toHaveBeenCalledTimes(path === "restored" ? 1 : 0);
            expect(unBindMesh).toHaveBeenCalled();
            if (path === "exhausted") {
                expect(first.onErrorObservable.hasObservers()).toBe(false);
            }
        }
    );

    it("reports that no callback disposed the effect when no request waits, and keeps no result of a superseded preparation once the effect is disposed", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        expect(first["_notifyCacheHitWaiters"](true)).toBe(false);
        expect(first["_notifyCacheHitWaiters"](false)).toBe(false);

        const firstAttempt = first["_pendingValidation"]!;
        prepareLikeWebGPU();
        first._prepareEffect(true);
        expect(first["_pendingValidation"]).not.toBe(firstAttempt);
        first.dispose(true);
        firstPreparation.pass!();
        await settle();

        expect(firstAttempt.settle).toBeUndefined();
        expectNothingKeptForValidation(first);
    });

    // Holds an object weakly, to see whether something else still holds it once the garbage is collected. Node has WeakRef, which the
    // libraries of the test configuration do not declare
    const holdWeakly = <T extends object>(target: T) => new (globalThis as unknown as { WeakRef: new (target: T) => { deref(): T | undefined } }).WeakRef(target);

    it.each([
        ["validates", "validates"],
        ["fails its validation once the effect is ready", "rejected"],
        ["gets ready and validates once its readiness poll timed out", "late"],
        ["is still pending when the effect is disposed", "disposed"],
    ] as const)("holds neither the context nor the validation a later preparation replaced once that preparation %s", async (_outcome, outcome) => {
        const firstPreparation = prepareLikeWebGPU();
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const replacedContext = holdWeakly(first.getPipelineContext()!);
        const replacedValidation = holdWeakly(first["_pendingValidation"]!);
        // The later preparation replaces the context of the effect while its validation is pending, like a shader rebuild
        const stuck = outcome === "late" ? prepareStuck() : undefined;
        const laterPreparation = stuck ? undefined : prepareLikeWebGPU();
        if (stuck) {
            timeOut(() => first._prepareEffect());
        } else {
            first._prepareEffect();
        }
        firstPreparation.pass!();
        await settle();
        if (stuck) {
            stuck.ready!();
            stuck.settle!();
            // The test no longer holds the arguments of the stuck preparation
            stuck.ready = stuck.settle = undefined;
        } else if (outcome === "rejected") {
            laterPreparation!.fail!(new Error("WGSL validation error"));
        } else {
            if (outcome === "disposed") {
                first.dispose(true);
            }
            laterPreparation!.pass!();
        }
        await settle();
        expect(first.getCompilationError()).toMatch(outcome === "rejected" ? /WGSL validation error/ : /^$/);
        expectNothingKeptForValidation(first);
        // The mocked engine records the contexts it prepared, and their callbacks
        vi.mocked(engine._preparePipelineContextAsync).mockClear();
        // A WeakRef keeps its target alive until the end of the current job
        await new Promise((resolve) => setTimeout(resolve, 0));
        collectGarbage();

        expect(replacedContext.deref()).toBeUndefined();
        expect(replacedValidation.deref()).toBeUndefined();
    });

    it.each([
        ["in the call that prepares it", false],
        ["once that call returned", true],
    ])(
        "keeps no failure handler, nor the validation it replaced, for a later preparation that the engine reports ready %s while its validation is pending",
        async (_when, gateReadiness) => {
            const firstPreparation = prepareLikeWebGPU();
            const first = createWithOptions();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            const replacedValidation = holdWeakly(first["_pendingValidation"]!);
            const laterPreparation = prepareLikeWebGPU({ gateReadiness });
            first._prepareEffect();
            firstPreparation.pass!();
            await settle();
            laterPreparation.readiness?.();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));

            // Ready: a failure no longer restores the replaced context, and only the validation of this preparation is pending
            expect(first["_pendingValidation"]).toEqual({});
            vi.mocked(engine._preparePipelineContextAsync).mockClear();
            await new Promise((resolve) => setTimeout(resolve, 0));
            collectGarbage();
            expect(replacedValidation.deref()).toBeUndefined();
            laterPreparation.pass!();
            await settle();
            expectNothingKeptForValidation(first);
        }
    );

    it.each([
        ["synchronously", false],
        ["in parallel", true],
    ])("gives no failure handler to a WebGL preparation, which no validation follows, when it compiles %s", async (_mode, parallel) => {
        const compilation = parallel ? useParallelCompilation() : undefined;
        try {
            const prepare = engine._preparePipelineContextAsync;
            // The compilation starts once the test awaits
            const first = createWithOptions();
            let attempt: object | null | undefined;
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(function (this: NullEngine, ...args: Parameters<typeof prepare>) {
                attempt = first["_pendingValidation"];
                return prepare.apply(this, args);
            });
            await vi.waitFor(() => expect(compilation ? getContext(first)?.onCompiled : attempt).toBeTruthy());
            if (compilation) {
                compilation.completed = true;
            }
            await vi.waitFor(() => expect(first.isReady()).toBe(true));

            expect(attempt).toEqual({});
            expectNothingKeptForValidation(first);
        } finally {
            compilation?.restore();
        }
    });

    // Counts the entries read from the map of the requests that wait for an effect, by a copy of the map or by an iteration
    const countReads = (effect: Effect) => {
        const requests = effect["_cacheHits"]!;
        const reads = { count: 0 };
        Object.defineProperty(requests, Symbol.iterator, {
            value: () => {
                const iterator = Map.prototype.entries.call(requests);
                return {
                    next: () => {
                        reads.count++;
                        return iterator.next();
                    },
                    [Symbol.iterator]() {
                        return this;
                    },
                };
            },
        });
        return reads;
    };

    // Counts the weak sets and maps created from now on: an effect creates one to record the requesters it called with a result (see
    // Effect._callCacheHit), and nothing else these lookups and notifications run creates one
    const countRecordSets = () => {
        const sets = { count: 0 };
        vi.stubGlobal(
            "WeakSet",
            class extends WeakSet<object> {
                constructor(values?: readonly object[] | null) {
                    super(values);
                    sets.count++;
                }
            }
        );
        vi.stubGlobal(
            "WeakMap",
            class extends WeakMap<object, unknown> {
                constructor(entries?: readonly (readonly [object, unknown])[] | null) {
                    super(entries);
                    sets.count++;
                }
            }
        );
        return sets;
    };

    it.each([
        ["is ready", "ready"],
        ["is ready while its validation is pending (WebGPU)", "pending"],
        ["failed", "failed"],
    ] as const)(
        "records the requesters it calls right away in a record it creates once a requester gets a callback, not for a lookup with no callback for the result nor for one without requester, when the effect %s",
        async (_case, path) => {
            const preparation = path === "pending" ? prepareLikeWebGPU() : undefined;
            const failed = path === "failed";
            if (failed) {
                vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
                    throw new Error("Shader stage creation failed");
                });
            }
            const first = createWithOptions();
            await vi.waitFor(() => {
                if (!(failed ? first.allFallbacksProcessed() : first.isReady())) {
                    throw new Error("The compilation did not complete");
                }
            });
            const requesters = [new DrawWrapper(engine), new DrawWrapper(engine), new DrawWrapper(engine)];
            const called = vi.fn();
            const notCalled = vi.fn();
            // The callback for the result, and the other one
            const forResult = (callback: Mock) => (failed ? { onCompiled: notCalled, onError: callback } : { onCompiled: callback, onError: notCalled });
            const sets = countRecordSets();

            // No callback for the result, like a material that gives only onError: nothing to call, nor to record
            createWithOptions({ ...(failed ? { onCompiled: notCalled } : { onError: notCalled }), requester: requesters[0] });
            // Without requester, each lookup is a request of its own: nothing to record
            createWithArguments(failed ? notCalled : called, failed ? called : notCalled);
            createWithOptions(forResult(called));
            expect(called).toHaveBeenCalledTimes(2);
            expect(sets.count).toBe(0);

            // A requester that gets a callback: one record keeps the requesters called with the result
            createWithOptions({ ...forResult(called), requester: requesters[1] });
            createWithOptions({ ...forResult(called), requester: requesters[1] });
            createWithOptions({ ...forResult(called), requester: requesters[2] });
            expect(called).toHaveBeenCalledTimes(4);
            expect(sets.count).toBe(1);
            expect(notCalled).not.toHaveBeenCalled();
            for (const call of called.mock.calls) {
                expect(call[0]).toBe(first);
            }
            preparation?.pass?.();
            await settle();
            expect(notCalled).not.toHaveBeenCalled();
            expectNothingKeptForValidation(first);
        }
    );

    it("records nothing for a lookup whose requester a callback of the readiness check of the lookup cancels", async () => {
        const compilation = useParallelCompilation();
        try {
            const cancelledOnCompiled = vi.fn();
            const cancelledRequester = new DrawWrapper(engine);
            const first = createWithOptions();
            // A request without requester, which the notification does not record either
            const waiterOnCompiled = vi.fn(() => cancelledRequester.dispose());
            createWithOptions({ onCompiled: waiterOnCompiled });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());
            compilation.completed = true;
            compilation.getProgramParameter.mockClear();
            const sets = countRecordSets();
            createWithOptions({ onCompiled: cancelledOnCompiled, requester: cancelledRequester });

            // The readiness check of the lookup completed the compilation, whose notification cancelled the request of the lookup
            compilation.expectCompletedByReadinessCheck();
            expect(first["_isReady"]).toBe(true);
            expect(waiterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(cancelledOnCompiled).not.toHaveBeenCalled();
            expect(sets.count).toBe(0);
        } finally {
            compilation.restore();
        }
    });

    it.each(
        (
            [
                ["a synchronous WebGL compilation completes", "synchronous"],
                ["a parallel WebGL compilation completes in a readiness check", "parallel"],
                ["a WebGL compilation fails", "failed"],
                ["WebGPU reports the effect ready while its validation is pending", "provisional"],
                ["a later WebGPU preparation fails before the effect is ready and restores the context", "restored"],
            ] as const
        ).flatMap(([description, path]) => [
            [description, "no waiting requester gets a callback", path, false] as const,
            [description, "waiting requesters get a callback", path, true] as const,
        ])
    )("records the requesters a notification calls in a record it creates once a requester gets a callback, when %s and %s", async (_case, _kind, path, withRequesters) => {
        const compilation = path === "parallel" ? useParallelCompilation() : undefined;
        try {
            const webGPU = path === "provisional" || path === "restored";
            const firstPreparation = webGPU ? prepareLikeWebGPU() : undefined;
            if (path === "failed") {
                vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
                    throw new Error("Compilation error");
                });
            }
            const first = createWithOptions();
            let failLater: (() => void) | undefined;
            if (path === "restored") {
                await vi.waitFor(() => {
                    if (!first.isReady()) {
                        throw new Error("The effect is not ready");
                    }
                });
                // A later preparation, which fails before the effect is ready once the test lets it: the error restores the context
                vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(
                    async () => await new Promise<void>((_resolve, reject) => (failLater = () => reject(new Error("Preparation error"))))
                );
                first._prepareEffect();
            }
            const errors = path === "failed" || path === "restored";
            const called = vi.fn();
            const notCalled = vi.fn();
            const forResult = (callback: Mock) => (errors ? { onCompiled: notCalled, onError: callback } : { onCompiled: callback, onError: notCalled });
            // Requests the notification records nothing for: without requester, with no callback for the result, or cancelled
            createWithOptions(forResult(called));
            createWithArguments(errors ? notCalled : called, errors ? called : notCalled);
            createWithOptions({ ...(errors ? { onCompiled: notCalled } : { onError: notCalled }), requester: new DrawWrapper(engine) });
            const cancelled = new DrawWrapper(engine);
            createWithOptions({ ...forResult(notCalled), requester: cancelled });
            cancelled.dispose();
            if (withRequesters) {
                createWithOptions({ ...forResult(called), requester: new DrawWrapper(engine) });
                createWithOptions({ ...forResult(called), requester: new DrawWrapper(engine) });
            }
            expect(called).not.toHaveBeenCalled();
            const sets = countRecordSets();
            failLater?.();
            // A parallel compilation completes in the readiness check of the render loop
            await vi.waitFor(() => expect(!compilation || getContext(first)?.onCompiled).toBeTruthy());
            if (compilation) {
                compilation.completed = true;
                first.isReady();
            }
            await vi.waitFor(() => expect(called).toHaveBeenCalledTimes(withRequesters ? 4 : 2));
            firstPreparation?.pass?.();
            await settle();

            expect(called).toHaveBeenCalledTimes(withRequesters ? 4 : 2);
            for (const call of called.mock.calls) {
                expect(call[0]).toBe(first);
            }
            expect(notCalled).not.toHaveBeenCalled();
            expect(sets.count).toBe(withRequesters ? 1 : 0);
            expectNothingKeptForValidation(first);
        } finally {
            compilation?.restore();
        }
    });

    it("reports the compilation error once to a requester that a callback of the error notification without requester looks the effect up for, before the notification reaches its waiting request", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const originalOnError = vi.fn();
        const replacementOnError = vi.fn();
        const requester = new DrawWrapper(engine);
        const first = createWithOptions();
        // Called before the request of the requester, with no requester of its own: the notification records no requester before it
        createWithOptions({ onError: () => createWithOptions({ onError: replacementOnError, requester }) });
        createWithOptions({ onError: originalOnError, requester });
        const sets = countRecordSets();
        await vi.waitFor(() => expect(first.allFallbacksProcessed()).toBe(true));

        // The lookup reported the error right away, and the notification then found the requester recorded with the same result
        expect(replacementOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(originalOnError).not.toHaveBeenCalled();
        expect(sets.count).toBe(1);
        // The error is final: the notification dropped the request, also the callbacks the lookup gave it
        expectNothingKeptForValidation(first);
    });

    it("gives the result a readiness notification reports once to a requester that a callback without requester looks the effect up for before it prepares the effect again and looks it up again, before the notification reaches the waiting request", async () => {
        const firstPreparation = prepareLikeWebGPU({ gateReadiness: true });
        const first = createWithOptions();
        const requester = new DrawWrapper(engine);
        const originalOnCompiled = vi.fn();
        const readyOnCompiled = vi.fn();
        const retryOnCompiled = vi.fn();
        const onError = vi.fn();
        let secondPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
        // Called before the request of the requester, with no requester of its own: the notification records no requester before it
        createWithOptions({
            onCompiled: () => {
                // The effect is ready: the lookup calls the requester right away, and the waiting request keeps only its error callback
                createWithOptions({ onCompiled: readyOnCompiled, onError, requester });
                // Prepared again, like for a shader rebuild: the lookup that follows updates the waiting request, which the notification reaches
                secondPreparation = prepareLikeWebGPU({ gateReadiness: true });
                first._prepareEffect();
                createWithOptions({ onCompiled: retryOnCompiled, onError, requester });
            },
        });
        createWithOptions({ onCompiled: originalOnCompiled, onError, requester });
        await vi.waitFor(() => {
            if (!firstPreparation.readiness) {
                throw new Error("The preparation did not start");
            }
        });
        firstPreparation.readiness!();
        await vi.waitFor(() => expect(readyOnCompiled).toHaveBeenCalled());

        // The notification reached the request with the result the lookup already gave the requester
        expect(readyOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(retryOnCompiled).not.toHaveBeenCalled();
        expect(originalOnCompiled).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(secondPreparation?.readiness).toBeDefined());
        secondPreparation!.readiness!();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        firstPreparation.pass!();
        secondPreparation!.pass!();
        await settle();
        expect(readyOnCompiled).toHaveBeenCalledOnce();
        // The retry, made once the callback prepared the effect again, gets the result of that preparation
        expect(retryOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(originalOnCompiled).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
    });

    it.each([
        ["", false],
        [" in a lookup whose callback throws", true],
    ])(
        "gives the result a readiness notification reports once to a requester that a callback without requester looks the effect up for, and that gets the result of a preparation the callback then starts%s, before the notification reaches the waiting request",
        async (_case, throws) => {
            const firstPreparation = prepareLikeWebGPU({ gateReadiness: true });
            const first = createWithOptions();
            const requester = new DrawWrapper(engine);
            const originalOnCompiled = vi.fn();
            const readyOnCompiled = vi.fn();
            const thrown = new Error("Callback error");
            const laterOnCompiled = vi.fn(() => {
                if (throws) {
                    throw thrown;
                }
            });
            const retryOnCompiled = vi.fn();
            const onError = vi.fn();
            let lookupError: unknown;
            let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
            let lastPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
            // Called before the request of the requester, with no requester of its own: the notification records no requester before it
            createWithOptions({
                onCompiled: () => {
                    // The effect is ready: the lookup calls the requester right away, and the waiting request keeps only its error callback
                    createWithOptions({ onCompiled: readyOnCompiled, onError, requester });
                    // Prepared again by an engine that reports the readiness in the call: the lookup that follows gets that result right away
                    laterPreparation = prepareLikeWebGPU();
                    first._prepareEffect();
                    try {
                        createWithOptions({ onCompiled: laterOnCompiled, onError, requester });
                    } catch (e) {
                        lookupError = e;
                    }
                    // Prepared again, and looked up again: the waiting request, which the notification reaches, gets the new callback
                    lastPreparation = prepareLikeWebGPU({ gateReadiness: true });
                    first._prepareEffect();
                    createWithOptions({ onCompiled: retryOnCompiled, onError, requester });
                },
            });
            createWithOptions({ onCompiled: originalOnCompiled, onError, requester });
            await vi.waitFor(() => {
                if (!firstPreparation.readiness) {
                    throw new Error("The preparation did not start");
                }
            });
            firstPreparation.readiness!();
            await vi.waitFor(() => expect(readyOnCompiled).toHaveBeenCalled());

            // The notification reached the request with the result the first lookup already gave the requester
            expect(readyOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(laterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(lookupError).toBe(throws ? thrown : undefined);
            expect(retryOnCompiled).not.toHaveBeenCalled();
            expect(originalOnCompiled).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(lastPreparation?.readiness).toBeDefined());
            lastPreparation!.readiness!();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            firstPreparation.pass!();
            laterPreparation!.pass!();
            lastPreparation!.pass!();
            await settle();
            expect(readyOnCompiled).toHaveBeenCalledOnce();
            expect(laterOnCompiled).toHaveBeenCalledOnce();
            // The retry, made once the callback prepared the effect again, gets the result of the last preparation
            expect(retryOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(originalOnCompiled).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
        }
    );

    it("drops the request of a requester that a callback of the readiness notification gave the result and then cancelled, when the notification reaches it", async () => {
        const firstPreparation = prepareLikeWebGPU({ gateReadiness: true });
        const first = createWithOptions();
        const requester = new DrawWrapper(engine);
        const originalOnCompiled = vi.fn();
        const readyOnCompiled = vi.fn();
        const onError = vi.fn();
        // Called before the request of the requester, with no requester of its own
        createWithOptions({
            onCompiled: () => {
                // The effect is ready: the lookup calls the requester right away, and the waiting request keeps only its error callback
                createWithOptions({ onCompiled: readyOnCompiled, onError, requester });
                // Then the requester is disposed, which cancels its request
                requester.dispose();
            },
        });
        createWithOptions({ onCompiled: originalOnCompiled, onError, requester });
        await vi.waitFor(() => {
            if (!firstPreparation.readiness) {
                throw new Error("The preparation did not start");
            }
        });
        firstPreparation.readiness!();
        await vi.waitFor(() => expect(readyOnCompiled).toHaveBeenCalled());

        // The notification reached the cancelled request: it keeps nothing of it, although the validation is still pending
        expect(first["_cacheHits"]?.has(requester) ?? false).toBe(false);
        firstPreparation.fail!(new Error("WGSL validation error"));
        await settle();
        expect(readyOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(originalOnCompiled).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
    });

    it.each(
        (
            [
                ["WebGPU reports the effect ready while its validation is pending", "provisional"],
                ["a parallel WebGL compilation completes", "parallel"],
            ] as const
        ).flatMap(([description, path]) => [
            [description, "that a callback without requester looked the effect up for before", path, true] as const,
            [description, "that no lookup called before", path, false] as const,
        ])
    )(
        "calls once a requester that looks the effect up again once a callback of the readiness notification prepared it again, when %s, for a requester %s",
        async (_case, _kind, path, hitFirst) => {
            const compilation = path === "parallel" ? useParallelCompilation() : undefined;
            try {
                const firstPreparation = compilation ? undefined : prepareLikeWebGPU({ gateReadiness: true });
                const first = createWithOptions();
                const requester = new DrawWrapper(engine);
                const originalOnCompiled = vi.fn();
                const readyOnCompiled = vi.fn();
                const retryOnCompiled = vi.fn();
                const onError = vi.fn();
                let secondPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
                // Called before the request of the requester, with no requester of its own
                createWithOptions({
                    onCompiled: () => {
                        if (hitFirst) {
                            // The effect is ready: the lookup calls the requester right away
                            createWithOptions({ onCompiled: readyOnCompiled, onError, requester });
                        }
                        // Prepared again, like for a shader rebuild, by an engine that completes the preparation once the test lets it
                        if (compilation) {
                            compilation.completed = false;
                        } else {
                            secondPreparation = prepareLikeWebGPU({ gateReadiness: true });
                        }
                        first._prepareEffect();
                        // Looked up again while the effect is prepared again
                        createWithOptions({ onCompiled: retryOnCompiled, onError, requester });
                    },
                });
                createWithOptions({ onCompiled: originalOnCompiled, onError, requester });
                await vi.waitFor(() => {
                    if (!(compilation ? getContext(first)?.onCompiled : firstPreparation!.readiness)) {
                        throw new Error("The preparation did not start");
                    }
                });
                if (compilation) {
                    compilation.completed = true;
                } else {
                    firstPreparation!.readiness!();
                }
                await vi.waitFor(() => expect(hitFirst ? readyOnCompiled : retryOnCompiled).toHaveBeenCalled());

                // A requester that got the result keeps the retry for the new preparation; one that did not gets the result with the callback of
                // the retry, as the notification reports the result to the requests made before it, with the callbacks a callback gave them
                expect(first.isReady()).toBe(false);
                expect(readyOnCompiled.mock.calls).toEqual(hitFirst ? [[first]] : []);
                expect(retryOnCompiled.mock.calls).toEqual(hitFirst ? [] : [[first]]);
                await vi.waitFor(() => {
                    if (!compilation && !secondPreparation?.readiness) {
                        throw new Error("The second preparation did not start");
                    }
                });
                if (compilation) {
                    compilation.completed = true;
                } else {
                    secondPreparation!.readiness!();
                }
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                firstPreparation?.pass!();
                secondPreparation?.pass!();
                await settle();

                expect(readyOnCompiled.mock.calls).toEqual(hitFirst ? [[first]] : []);
                expect(retryOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(originalOnCompiled).not.toHaveBeenCalled();
                expect(onError).not.toHaveBeenCalled();
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    // Prepares a ready effect again, like for a shader rebuild, with a preparation that fails once the test lets it
    const prepareAgainFailing = (first: Effect, compilation: ReturnType<typeof useParallelCompilation> | undefined) => {
        let failLater: (() => void) | undefined;
        if (compilation) {
            compilation.completed = false;
        } else {
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(
                async () => await new Promise<void>((_resolve, reject) => (failLater = () => reject(new Error("Preparation error"))))
            );
        }
        first._prepareEffect();
        return () => {
            if (compilation) {
                compilation.error = "Preparation error";
                compilation.completed = true;
            } else {
                failLater!();
            }
        };
    };

    const restoringPaths = [
        ["WebGPU rejects the later preparation", "provisional"],
        ["a later parallel WebGL compilation fails", "parallel"],
    ] as const;

    it.each(restoringPaths)(
        "calls a requester that got the error of a later preparation that restored the context once it looks the effect up again, when %s",
        async (_case, path) => {
            const compilation = path === "parallel" ? useParallelCompilation() : undefined;
            try {
                const firstPreparation = compilation ? undefined : prepareLikeWebGPU();
                if (compilation) {
                    compilation.completed = true;
                }
                const first = createWithOptions();
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                firstPreparation?.pass!();
                await settle();
                const fail = prepareAgainFailing(first, compilation);
                const requester = new DrawWrapper(engine);
                const waiting = { onCompiled: vi.fn(), onError: vi.fn() };
                createWithOptions({ ...waiting, requester });
                fail();
                await vi.waitFor(() => expect(waiting.onError).toHaveBeenCalled());
                // The error restored the previous context: the effect is ready for drawing, which is another result than the error
                expect(first.isReady()).toBe(true);
                expect(waiting.onCompiled).not.toHaveBeenCalled();

                // Looked up again, like in the next frame
                createWithOptions({ ...waiting, requester });
                createWithOptions({ ...waiting, requester });
                expect(waiting.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(waiting.onError).toHaveBeenCalledExactlyOnceWith(first, expect.stringContaining("Preparation error"));
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    it.each(restoringPaths)(
        "calls a requester that got the error of a later preparation that restored the context, like a new requester, when a later callback of the error looks the effect up for it before the fallback, when %s",
        async (_case, path) => {
            const compilation = path === "parallel" ? useParallelCompilation() : undefined;
            try {
                const firstPreparation = compilation ? undefined : prepareLikeWebGPU();
                if (compilation) {
                    compilation.completed = true;
                }
                const fallbacks = new EffectFallbacks();
                fallbacks.addFallback(0, "OPTIONAL");
                // A lookup with other defines would get another effect
                const options = { defines: "#define OPTIONAL", fallbacks };
                const first = createWithOptions(options);
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                firstPreparation?.pass!();
                await settle();
                const fail = prepareAgainFailing(first, compilation);
                const earlier = { onCompiled: vi.fn(), onError: vi.fn() };
                const requester = new DrawWrapper(engine);
                const retryOnCompiled = vi.fn();
                const newOnCompiled = vi.fn();
                let readyInCallback: boolean | undefined;
                createWithOptions({ ...options, ...earlier, requester });
                createWithOptions({
                    ...options,
                    onError: () => {
                        readyInCallback = first.isReady();
                        if (compilation) {
                            // The fallback compiles
                            compilation.error = "";
                        }
                        // Looked up again for the requester that got the error, and by a new requester
                        createWithOptions({ ...options, onCompiled: retryOnCompiled, requester });
                        createWithOptions({ ...options, onCompiled: newOnCompiled, requester: new DrawWrapper(engine) });
                    },
                    requester: new DrawWrapper(engine),
                });
                fail();
                await vi.waitFor(() => expect(readyInCallback).toBeDefined());

                // The restored context is ready for drawing while the error is reported, before the fallback replaces it: both get it
                expect(readyInCallback).toBe(true);
                expect(earlier.onError).toHaveBeenCalledExactlyOnceWith(first, expect.stringContaining("Preparation error"));
                expect(newOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(retryOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                await settle();
                expect(retryOnCompiled).toHaveBeenCalledOnce();
                expect(earlier.onCompiled).not.toHaveBeenCalled();
                expect(earlier.onError).toHaveBeenCalledOnce();
            } finally {
                compilation?.restore();
            }
        }
    );

    it.each([
        ["WebGPU", "provisional"],
        ["a parallel WebGL compilation", "parallel"],
    ] as const)(
        "calls a requester that got the error of a first preparation whose readiness poll timed out once it looks the effect up again after the preparation got ready, with %s",
        async (_case, path) => {
            const compilation = path === "parallel" ? useParallelCompilation() : undefined;
            let stuck: ReturnType<typeof prepareStuck> | undefined;
            if (!compilation) {
                likeWebGPU();
                stuck = prepareStuck();
            }
            const requester = new DrawWrapper(engine);
            const waiting = { onCompiled: vi.fn(), onError: vi.fn() };
            let first: Effect | undefined;
            vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
            try {
                first = createWithOptions();
                createWithOptions({ ...waiting, requester });
                for (let i = 0; i < 20 && !(compilation ? getContext(first)?.onCompiled : stuck!.settle); i++) {
                    await settle();
                }
                vi.advanceTimersByTime(121000);
            } finally {
                vi.useRealTimers();
            }
            try {
                expect(waiting.onError).toHaveBeenCalledExactlyOnceWith(first, expect.stringMatching(/timed out/));
                expect(first.isReady()).toBe(false);

                // The preparation gets ready late
                if (compilation) {
                    compilation.completed = true;
                } else {
                    stuck!.ready!();
                    stuck!.settle!();
                    await settle();
                }
                createWithOptions({ ...waiting, requester });
                createWithOptions({ ...waiting, requester });
                expect(first.isReady()).toBe(true);
                expect(waiting.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(waiting.onError).toHaveBeenCalledOnce();
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    it("calls once a requester that looked the effect up once a timeout restored the context, also once the preparation that timed out gets ready", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        firstPreparation.pass!();
        await settle();
        const stuck = prepareStuck();
        const requester = new DrawWrapper(engine);
        const waiting = { onCompiled: vi.fn(), onError: vi.fn() };
        timeOut(() => {
            first._prepareEffect();
            createWithOptions({ ...waiting, requester });
        });
        expect(waiting.onError).toHaveBeenCalledExactlyOnceWith(first, expect.stringMatching(/timed out/));
        expect(first.isReady()).toBe(true);
        createWithOptions({ ...waiting, requester });
        expect(waiting.onCompiled).toHaveBeenCalledExactlyOnceWith(first);

        // The preparation that timed out gets ready and replaces the restored context: the effect is still ready, which is the same result
        stuck.ready!();
        stuck.settle!();
        await settle();
        createWithOptions({ ...waiting, requester });
        expect(first.isReady()).toBe(true);
        expect(waiting.onCompiled).toHaveBeenCalledOnce();
        expect(waiting.onError).toHaveBeenCalledOnce();
        expectNothingKeptForValidation(first);
    });

    // Counts the operations of the maps on some keys from now on, like the record of a requester (see Effect._cacheHits) and the number of the
    // last result it got (see Effect._callCacheHit): the returned function stops counting and gives the counts of each key
    const countKeyOperations = (...keys: object[]) => {
        const spy = (prototype: object, method: string) => vi.spyOn(prototype as Record<string, (...args: unknown[]) => unknown>, method);
        const methods = ["get", "has", "set", "delete"];
        const spies = [
            ...methods.map((method) => [`Map.${method}`, spy(Map.prototype, method)] as const),
            ...methods.map((method) => [`WeakMap.${method}`, spy(WeakMap.prototype, method)] as const),
        ];
        return () => {
            const counts = keys.map(() => ({}) as Record<string, number>);
            for (const [name, mock] of spies) {
                for (const call of mock.mock.calls) {
                    const index = keys.indexOf(call[0] as object);
                    if (index >= 0) {
                        counts[index][name] = (counts[index][name] ?? 0) + 1;
                    }
                }
                mock.mockRestore();
            }
            return counts;
        };
    };

    it("reads the record of a requester before and after the readiness check while the effect compiles and once after the callbacks of a settled lookup, and the number of the last result it got once per delivery and once more after a throwing callback", async () => {
        createWithOptions();
        // A request without requester creates the map of the waiting requests, and an earlier requester the record of the called requesters
        createWithOptions({ onCompiled: vi.fn() });
        createWithOptions({ onCompiled: vi.fn(), requester: new DrawWrapper(engine) });
        const requester = new DrawWrapper(engine);
        const onCompiled = vi.fn();

        // While the effect compiles, a lookup reads the record before the readiness check, for a retry, and after it, whose callbacks can change it
        let stop = countKeyOperations(requester);
        createWithOptions({ onCompiled, requester });
        expect(stop()).toEqual([{ "Map.get": 2, "Map.set": 1 }]);
        // A retry updates the record it read before the readiness check, and reads it again after it
        stop = countKeyOperations(requester);
        createWithOptions({ onCompiled, requester });
        expect(stop()).toEqual([{ "Map.get": 2 }]);
        // A lookup with no callback reads the record once, to drop it
        const dropped = new DrawWrapper(engine);
        const droppedOnCompiled = vi.fn();
        createWithOptions({ onCompiled: droppedOnCompiled, requester: dropped });
        stop = countKeyOperations(dropped);
        createWithOptions({ requester: dropped });
        expect(stop()).toEqual([{ "Map.get": 1, "Map.delete": 1 }]);

        // The readiness notification reads the number of the last result the requester got once
        stop = countKeyOperations(requester);
        await vi.waitFor(() => expect(onCompiled).toHaveBeenCalledOnce());
        expect(stop()).toEqual([{ "Map.delete": 1, "WeakMap.get": 1, "WeakMap.set": 1 }]);

        // A lookup of the ready effect reads the number once, before the callback, and the record once the callback ran: for a requester that
        // got the result, for one that did not, and for a lookup with no callback
        const other = new DrawWrapper(engine);
        const otherOnCompiled = vi.fn();
        stop = countKeyOperations(requester, other);
        createWithOptions({ onCompiled, requester });
        createWithOptions({ onCompiled: otherOnCompiled, requester: other });
        createWithOptions({ requester: other });
        expect(stop()).toEqual([
            { "Map.get": 1, "WeakMap.get": 1 },
            { "Map.get": 2, "WeakMap.get": 1, "WeakMap.set": 1 },
        ]);

        // A throwing callback: the number is read once before the callback, and once after it, to keep a newer delivery made by a nested lookup
        const thrower = new DrawWrapper(engine);
        stop = countKeyOperations(thrower);
        expect(() =>
            createWithOptions({
                onCompiled: () => {
                    throw new Error("Callback error");
                },
                requester: thrower,
            })
        ).toThrow("Callback error");
        expect(stop()).toEqual([{ "WeakMap.get": 2, "WeakMap.set": 1, "WeakMap.delete": 1 }]);
        expect(onCompiled).toHaveBeenCalledOnce();
        expect(otherOnCompiled).toHaveBeenCalledOnce();
        expect(droppedOnCompiled).not.toHaveBeenCalled();
    });

    it("reads the number of the last result a requester got once when the error notification calls it, and not for a requester with no error callback", async () => {
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation(() => {
            throw new Error("Shader stage creation failed");
        });
        const first = createWithOptions();
        // An earlier requester creates the record of the called requesters
        createWithOptions({ onError: vi.fn(), requester: new DrawWrapper(engine) });
        const requester = new DrawWrapper(engine);
        const other = new DrawWrapper(engine);
        const onError = vi.fn();
        const otherOnCompiled = vi.fn();
        createWithOptions({ onError, requester });
        createWithOptions({ onCompiled: otherOnCompiled, requester: other });

        const stop = countKeyOperations(requester, other);
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        expect(stop()).toEqual([{ "Map.delete": 1, "WeakMap.get": 1, "WeakMap.set": 1 }, { "Map.delete": 1 }]);
        expect(first.allFallbacksProcessed()).toBe(true);
        expect(otherOnCompiled).not.toHaveBeenCalled();
    });

    it("reads the number of the last result a requester got once when the validation is pending (WebGPU), for the readiness that keeps its record and for a later error", async () => {
        const preparation = prepareLikeWebGPU({ gateReadiness: true });
        createWithOptions();
        // An earlier requester creates the record of the called requesters
        createWithOptions({ onCompiled: vi.fn(), requester: new DrawWrapper(engine) });
        const requester = new DrawWrapper(engine);
        const onCompiled = vi.fn();
        const onError = vi.fn();
        createWithOptions({ onCompiled, onError, requester });
        await vi.waitFor(() => expect(preparation.readiness).toBeDefined());

        // The readiness keeps the record for the validation: no operation of the map of the records
        let stop = countKeyOperations(requester);
        preparation.readiness!();
        await vi.waitFor(() => expect(onCompiled).toHaveBeenCalledOnce());
        expect(stop()).toEqual([{ "WeakMap.get": 1, "WeakMap.set": 1 }]);

        stop = countKeyOperations(requester);
        preparation.fail!(new Error("WGSL validation error"));
        await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
        expect(stop()).toEqual([{ "Map.delete": 1, "WeakMap.get": 1, "WeakMap.set": 1 }]);
    });

    it("reads the number of the last result a requester got once more when the readiness notification reaches the record a lookup made by an earlier callback kept for the validation (WebGPU)", async () => {
        const preparation = prepareLikeWebGPU({ gateReadiness: true });
        createWithOptions();
        const requester = new DrawWrapper(engine);
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const nestedOnCompiled = vi.fn();
        // An earlier requester creates the record of the called requesters, and an earlier waiter looks the effect up for the requester
        createWithOptions({ onCompiled: vi.fn(), requester: new DrawWrapper(engine) });
        createWithOptions({ onCompiled: () => createWithOptions({ onCompiled: nestedOnCompiled, onError, requester }) });
        createWithOptions({ onCompiled, onError, requester });
        await vi.waitFor(() => expect(preparation.readiness).toBeDefined());

        // The lookup reads the number before its callback and the record once it ran; the notification then reads the number once to leave
        // the record, which waits for the validation
        const stop = countKeyOperations(requester);
        preparation.readiness!();
        await vi.waitFor(() => expect(nestedOnCompiled).toHaveBeenCalledOnce());
        expect(stop()).toEqual([{ "Map.get": 1, "WeakMap.get": 2, "WeakMap.set": 1 }]);
        expect(onCompiled).not.toHaveBeenCalled();
    });

    it("reads nothing for a requester that no longer waits when the readiness notification reaches its record", async () => {
        createWithOptions();
        // An earlier requester creates the record of the called requesters
        createWithOptions({ onCompiled: vi.fn(), requester: new DrawWrapper(engine) });
        const cancelled = new DrawWrapper(engine);
        const cancelledOnCompiled = vi.fn();
        const laterOnCompiled = vi.fn();
        createWithOptions({ onCompiled: cancelledOnCompiled, requester: cancelled });
        createWithOptions({ onCompiled: laterOnCompiled });
        cancelled.dispose();

        const stop = countKeyOperations(cancelled);
        await vi.waitFor(() => expect(laterOnCompiled).toHaveBeenCalledOnce());
        expect(stop()).toEqual([{ "Map.delete": 1 }]);
        expect(cancelledOnCompiled).not.toHaveBeenCalled();
    });

    it("calls a requester again for the preparation a callback of the creator starts once the readiness check of a retry completed the compilation, as the lookup reads the record again after that check", async () => {
        const compilation = useParallelCompilation();
        try {
            const requester = new DrawWrapper(engine);
            const onCompiled = vi.fn();
            let prepared = false;
            const first: Effect = createWithOptions({
                onCompiled: () => {
                    if (!prepared) {
                        prepared = true;
                        compilation.completed = false;
                        first._prepareEffect();
                        throw new Error("Creator callback failure");
                    }
                },
            });
            createWithOptions({ onCompiled: vi.fn(), requester });
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());

            // The readiness check of the retry completes the compilation: the notification gives the requester the result and drops its
            // record, then the callback of the creator prepares the effect again and throws. The retry waits for that preparation in a new record
            compilation.completed = true;
            createWithOptions({ onCompiled, requester });
            expectCalledWith(onCompiled, 1, first);
            expect(first["_cacheHits"]?.get(requester)?.[0]).toBe(onCompiled);

            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeDefined());
            compilation.completed = true;
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            expectCalledWith(onCompiled, 2, first);
        } finally {
            compilation.restore();
        }
    });

    it.each([
        ["a synchronous WebGL compilation completes", "synchronous"],
        ["a parallel WebGL compilation completes in a readiness check", "parallel"],
        ["a WebGL compilation fails", "failed"],
        ["WebGPU reports the effect ready while its validation is pending", "provisional"],
        ["a later WebGPU preparation fails before the effect is ready and restores the context", "restored"],
    ] as const)(
        "calls each waiting request before it reads the next one, with no copy of the requests, and reads none of the requests its callbacks make, which wait for what follows, when %s",
        async (_case, path) => {
            const compilation = path === "parallel" ? useParallelCompilation() : undefined;
            try {
                const webGPU = path === "provisional" || path === "restored";
                const firstPreparation = webGPU ? prepareLikeWebGPU() : undefined;
                if (path === "failed") {
                    vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(() => {
                        throw new Error("Compilation error");
                    });
                }
                const first = createWithOptions();
                if (path === "restored") {
                    // Once WebGPU reported the effect ready, the requests keep their error callback for the pending validation
                    await vi.waitFor(() => {
                        if (!first.isReady()) {
                            throw new Error("The effect is not ready");
                        }
                    });
                }
                const readsAtCalls: number[] = [];
                let reads = { count: 0 };
                // The first callback makes several requests (for new requesters, and without requester): WebGPU keeps their error callbacks for the
                // pending validation
                const laterOnError = vi.fn();
                const call = () => {
                    readsAtCalls.push(reads.count);
                    if (readsAtCalls.length === 1) {
                        for (const requester of [new DrawWrapper(engine), undefined, new DrawWrapper(engine)]) {
                            createWithOptions({ onError: laterOnError, requester });
                        }
                    }
                };
                const errors = path === "failed" || path === "restored";
                for (const requester of [new DrawWrapper(engine), undefined, new DrawWrapper(engine)]) {
                    createWithOptions({ onCompiled: errors ? null : call, onError: errors ? call : null, requester });
                }
                reads = countReads(first);
                if (path === "restored") {
                    vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(async () => {
                        throw new Error("Preparation error");
                    });
                    first._prepareEffect(true);
                }
                // A parallel compilation completes in the readiness check of the render loop
                await vi.waitFor(() => expect(!compilation || getContext(first)?.onCompiled).toBeTruthy());
                if (compilation) {
                    compilation.completed = true;
                    first.isReady();
                }
                await vi.waitFor(() => expect(readsAtCalls).toHaveLength(3));

                expect(readsAtCalls).toEqual([1, 2, 3]);
                // Then one read: the end of the map, or the first request made by a callback, where the notification stops
                expect(reads.count).toBe(4);
                // WebGL reports its result right away to the requests made by a callback, WebGPU once the validation fails
                expect(laterOnError).toHaveBeenCalledTimes(path === "failed" ? 3 : 0);
                firstPreparation?.fail?.(new Error("WGSL validation error"));
                await settle();
                expect(laterOnError).toHaveBeenCalledTimes(path === "synchronous" || path === "parallel" ? 0 : 3);
                for (const [effect, message] of laterOnError.mock.calls) {
                    expect(effect).toBe(first);
                    expect(message).toContain(webGPU ? "WGSL validation error" : "Compilation error");
                }
                // The waiting requests of a restored context keep their error callback for its validation too
                expect(readsAtCalls).toHaveLength(path === "restored" ? 6 : 3);
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    it.each([
        ["passes", false],
        ["fails", true],
    ])(
        "releases the context of a later preparation that gets ready once its readiness poll timed out and the effect was disposed, keeps nothing, and releases the restored context once, when its validation %s",
        async (_result, fails) => {
            const firstPreparation = prepareLikeWebGPU();
            const first = createWithOptions();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            firstPreparation.pass!();
            await settle();
            const restored = first.getPipelineContext();
            const stuck = prepareStuck();
            timeOut(() => first._prepareEffect());
            expect(first.getPipelineContext()).toBe(restored);
            const late = vi.mocked(engine._preparePipelineContextAsync).mock.calls.at(-1)![0];
            const deleted = vi.spyOn(engine, "_deletePipelineContext");
            first.dispose(true);
            stuck.ready!();
            expect(first["_pendingValidation"]).toBeFalsy();
            stuck.settle!(fails ? new Error("WGSL validation error") : undefined);
            await settle();

            expectNothingKeptForValidation(first);
            expect(deleted.mock.calls.filter(([context]) => context === restored)).toHaveLength(1);
            expect(deleted.mock.calls.filter(([context]) => context === late)).toHaveLength(1);
        }
    );

    it.each([["the effect was disposed"], ["a later preparation replaced it"], ["its error callback prepared the effect again"]])(
        "releases once the context that an effect without fallback kept when the readiness poll of its first preparation timed out, once %s and that preparation gets ready",
        async (when) => {
            const stuck = prepareStuck();
            let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
            const prepareAgain = (effect: Effect) => {
                laterPreparation = prepareLikeWebGPU();
                effect._prepareEffect();
            };
            const deleted = vi.spyOn(engine, "_deletePipelineContext");
            vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
            let effect!: Effect;
            try {
                effect = createWithOptions({ onError: when === "its error callback prepared the effect again" ? prepareAgain : null });
                for (let i = 0; i < 20 && !stuck.settle; i++) {
                    await settle();
                }
                // A second readiness poll, which times out
                effect.executeWhenCompiled(() => {});
                vi.advanceTimersByTime(121000);
            } finally {
                vi.useRealTimers();
            }
            const kept = vi.mocked(engine._preparePipelineContextAsync).mock.calls[0][0];
            if (when === "the effect was disposed") {
                effect.dispose(true);
            } else if (when === "a later preparation replaced it") {
                prepareAgain(effect);
            }
            stuck.ready!();
            stuck.settle!();
            laterPreparation?.pass?.();
            await settle();
            stuck.ready = stuck.settle = undefined;

            expect(effect.getPipelineContext() === kept).toBe(when === "the effect was disposed");
            expect(deleted.mock.calls.filter(([context]) => context === kept)).toHaveLength(1);
            expectNothingKeptForValidation(effect);
        }
    );

    it.each([
        ["passes", false],
        ["fails", true],
    ])(
        "ends an error notification once a callback prepared the effect again, so the requests it did not reach wait for that preparation, whose validation %s",
        async (_result, fails) => {
            const firstPreparation = prepareLikeWebGPU();
            const first = createWithOptions();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
            const prepareAgain = vi.fn(() => {
                laterPreparation = prepareLikeWebGPU();
                first._prepareEffect();
            });
            const later = { onCompiled: vi.fn(), onError: vi.fn() };
            createWithOptions({ onError: prepareAgain, requester: new DrawWrapper(engine) });
            createWithOptions({ ...later, requester: new DrawWrapper(engine) });
            expect(later.onCompiled).toHaveBeenCalledOnce();
            firstPreparation.fail!(new Error("WGSL validation error"));
            await settle();

            expect(prepareAgain).toHaveBeenCalledOnce();
            expect(first.isReady()).toBe(true);
            expect(later.onError).not.toHaveBeenCalled();
            if (fails) {
                laterPreparation!.fail!(new Error("Later WGSL validation error"));
            } else {
                laterPreparation!.pass!();
            }
            await settle();
            expect(later.onError.mock.calls).toEqual(fails ? [[first, first.getCompilationError()]] : []);
            expect(first.getCompilationError()).toMatch(fails ? /Later WGSL validation error/ : /^$/);
            expectNothingKeptForValidation(first);
        }
    );

    it("still reports to its callbacks and to the engine the error of an effect disposed before its asynchronous shader preparation failed", async () => {
        let failPreparation = (_error: Error) => {};
        const onError = vi.fn();
        const engineObserver = vi.fn();
        engine.onEffectErrorObservable.add(engineObserver);
        const first = createWithOptions({ onError, extraInitializationsAsync: async () => await new Promise<void>((_resolve, reject) => (failPreparation = reject)) });
        first.dispose();
        failPreparation(new Error("Preparation error"));
        await vi.waitFor(() => expect(engineObserver).toHaveBeenCalledOnce());

        expect(onError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(first.getCompilationError()).toMatch(/Preparation error/);
    });

    it("makes a request that a callback of the readiness notification makes once it prepared the effect again wait for that preparation", async () => {
        const compilation = useParallelCompilation();
        try {
            const first = createWithOptions();
            const nestedOnCompiled = vi.fn();
            const laterOnCompiled = vi.fn();
            const prepare = engine._preparePipelineContextAsync;
            let prepareLater = () => {};
            createWithOptions({
                requester: new DrawWrapper(engine),
                onCompiled: () => {
                    // Prepared again, like for a shader rebuild, by an engine that compiles once the test lets it
                    vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(function (this: NullEngine, ...args: Parameters<typeof prepare>) {
                        prepareLater = () => prepare.apply(this, args);
                    });
                    first._prepareEffect();
                    createWithOptions({ onCompiled: nestedOnCompiled });
                },
            });
            createWithOptions({ onCompiled: laterOnCompiled, requester: new DrawWrapper(engine) });
            // The compilation completes in the readiness check of the render loop
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeTruthy());
            compilation.completed = true;
            first.isReady();

            expect(laterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(first.isReady()).toBe(false);
            expect(nestedOnCompiled).not.toHaveBeenCalled();
            prepareLater();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            expect(nestedOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(laterOnCompiled).toHaveBeenCalledOnce();
        } finally {
            compilation.restore();
        }
    });

    it("calls a request made before the readiness notification, with the callback that a callback of the notification gives it once it prepared the effect again, and the requests after it", async () => {
        const compilation = useParallelCompilation();
        try {
            const first = createWithOptions();
            const laterRequester = new DrawWrapper(engine);
            const laterOnCompiled = vi.fn();
            const updatedOnCompiled = vi.fn();
            const lastOnCompiled = vi.fn();
            const prepare = engine._preparePipelineContextAsync;
            let prepareLater: (() => void) | undefined;
            let calledByLookup: number | undefined;
            createWithOptions({
                requester: new DrawWrapper(engine),
                onCompiled: () => {
                    // Prepared again by an engine that compiles once the test lets it, then the later request is looked up again with another callback
                    vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(function (this: NullEngine, ...args: Parameters<typeof prepare>) {
                        prepareLater = () => prepare.apply(this, args);
                    });
                    first._prepareEffect();
                    createWithOptions({ onCompiled: updatedOnCompiled, requester: laterRequester });
                    // The effect is not ready: the lookup updates the waiting request instead of calling it
                    calledByLookup = updatedOnCompiled.mock.calls.length;
                },
            });
            createWithOptions({ onCompiled: laterOnCompiled, requester: laterRequester });
            createWithOptions({ onCompiled: lastOnCompiled, requester: new DrawWrapper(engine) });
            // The compilation completes in the readiness check of the render loop
            await vi.waitFor(() => expect(getContext(first)?.onCompiled).toBeTruthy());
            compilation.completed = true;
            first.isReady();

            expect(prepareLater).toBeDefined();
            expect(first.isReady()).toBe(false);
            expect(calledByLookup).toBe(0);
            // The lookup updated the request in place: the notification calls it in its place, before the request made after it
            expect(updatedOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(lastOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
            expect(updatedOnCompiled.mock.invocationCallOrder[0]).toBeLessThan(lastOnCompiled.mock.invocationCallOrder[0]);
            expect(laterOnCompiled).not.toHaveBeenCalled();
            prepareLater!();
            await vi.waitFor(() => expect(first.isReady()).toBe(true));
            expect(updatedOnCompiled).toHaveBeenCalledOnce();
            expect(lastOnCompiled).toHaveBeenCalledOnce();
            expect(first["_cacheHits"]?.size ?? 0).toBe(0);
        } finally {
            compilation.restore();
        }
    });

    it.each(
        (
            [
                ["a parallel WebGL compilation completes", "compiled"],
                ["a parallel WebGL compilation fails", "failed"],
                ["WebGPU reports the effect ready and its validation passes", "passed"],
                ["WebGPU reports the effect ready and its validation fails", "rejected"],
                ["a WebGPU preparation fails before the effect is ready and restores the context", "restored"],
            ] as const
        ).flatMap(([description, path]) => [
            [description, "with a requester", path, true] as const,
            // The notification then records no requester before the preparation the callback starts
            [description, "without requester", path, false] as const,
        ])
    )(
        "gives a request that the readiness notification calls once a callback prepared the effect again, and that is looked up again, the result of that preparation when %s, for the callback of a request %s",
        async (_case, _kind, path, preparedByRequester) => {
            const webGPU = path === "passed" || path === "rejected" || path === "restored";
            const compilation = webGPU ? undefined : useParallelCompilation();
            try {
                const firstPreparation = webGPU ? prepareLikeWebGPU({ gateReadiness: true }) : undefined;
                const first = createWithOptions();
                const laterRequester = new DrawWrapper(engine);
                const laterOnCompiled = vi.fn();
                const laterOnError = vi.fn();
                const retryOnCompiled = vi.fn();
                const retryOnError = vi.fn();
                let completeLater: (() => void) | undefined;
                let secondPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
                let firstContext: unknown = null;
                createWithOptions({
                    requester: preparedByRequester ? new DrawWrapper(engine) : undefined,
                    onCompiled: () => {
                        firstContext = first.getPipelineContext();
                        // Prepared again, like for a shader rebuild, by an engine that completes the preparation once the test lets it
                        if (compilation) {
                            compilation.completed = false;
                            completeLater = () => {
                                compilation.error = path === "failed" ? "Compilation error" : "";
                                compilation.completed = true;
                            };
                        } else if (path === "restored") {
                            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(
                                async () => await new Promise<void>((_resolve, reject) => (completeLater = () => reject(new Error("Preparation error"))))
                            );
                        } else {
                            secondPreparation = prepareLikeWebGPU({ gateReadiness: true });
                        }
                        first._prepareEffect();
                    },
                });
                createWithOptions({ onCompiled: laterOnCompiled, onError: laterOnError, requester: laterRequester });
                await vi.waitFor(() => {
                    if (!(compilation ? getContext(first)?.onCompiled : firstPreparation!.readiness)) {
                        throw new Error("The preparation did not start");
                    }
                });
                if (compilation) {
                    // The compilation completes in the readiness poll, which ends: only the poll of the next preparation reports its error
                    compilation.completed = true;
                } else {
                    firstPreparation!.readiness!();
                }
                await vi.waitFor(() => expect(laterOnCompiled).toHaveBeenCalled());

                // The callback prepared the effect again before the notification called the later request with the result it reports
                expect(first.isReady()).toBe(false);
                expect(laterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
                // Looked up again, the later request waits for the preparation that runs
                createWithOptions({ onCompiled: retryOnCompiled, onError: retryOnError, requester: laterRequester });
                expect(retryOnCompiled).not.toHaveBeenCalled();
                expect(retryOnError).not.toHaveBeenCalled();
                (completeLater ?? secondPreparation!.readiness)!();
                // An error restores the context of the first preparation
                const fails = path === "failed" || path === "restored";
                await vi.waitFor(() => {
                    if (!(fails ? first.getCompilationError() : first.isReady())) {
                        throw new Error("The preparation did not complete");
                    }
                });
                if (path === "rejected") {
                    secondPreparation!.fail!(new Error("WGSL validation error"));
                }
                (fails ? firstPreparation : secondPreparation)?.pass?.();
                await settle();
                expect(first.getPipelineContext() === firstContext).toBe(fails);

                const error = path === "failed" ? "Compilation error" : path === "restored" ? "Preparation error" : "WGSL validation error";
                expect(retryOnCompiled.mock.calls).toEqual(fails ? [] : [[first]]);
                const errorCalls = path === "compiled" || path === "passed" ? 0 : 1;
                expect(retryOnError.mock.calls).toEqual(new Array(errorCalls).fill([first, expect.stringContaining(error)]));
                expect(laterOnCompiled).toHaveBeenCalledOnce();
                expect(laterOnError).not.toHaveBeenCalled();
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    it.each([
        ["a parallel WebGL compilation completes", false],
        ["WebGPU reports the effect ready while its validation is pending", true],
    ])(
        "calls a waiting request with the readiness the notification reports once a callback of the notification looked the effect up for its requester, and the callback called right away prepared the effect again and threw, when %s",
        async (_case, webGPU) => {
            const compilation = webGPU ? undefined : useParallelCompilation();
            try {
                const firstPreparation = webGPU ? prepareLikeWebGPU({ gateReadiness: true }) : undefined;
                const first = createWithOptions();
                const requester = new DrawWrapper(engine);
                // WebGPU keeps the error callback of the waiting request for the pending validation
                const waiting = { onCompiled: vi.fn(), onError: vi.fn() };
                const thrown = new Error("Callback error");
                let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
                const throwingOnCompiled = vi.fn(() => {
                    // Prepared again, by an engine that completes the preparation once the test lets it
                    if (compilation) {
                        compilation.completed = false;
                    } else {
                        laterPreparation = prepareLikeWebGPU({ gateReadiness: true });
                    }
                    first._prepareEffect();
                    throw thrown;
                });
                let lookupError: unknown;
                createWithOptions({
                    requester: new DrawWrapper(engine),
                    onCompiled: () => {
                        try {
                            createWithOptions({ onCompiled: throwingOnCompiled, requester });
                        } catch (e) {
                            lookupError = e;
                        }
                    },
                });
                createWithOptions({ ...waiting, requester });
                await vi.waitFor(() => {
                    if (!(compilation ? getContext(first)?.onCompiled : firstPreparation!.readiness)) {
                        throw new Error("The first preparation did not start");
                    }
                });
                if (compilation) {
                    // The compilation completes in the readiness check of the render loop
                    compilation.completed = true;
                    first.isReady();
                } else {
                    firstPreparation!.readiness!();
                }
                await vi.waitFor(() => {
                    if (!lookupError) {
                        throw new Error("The lookup did not throw");
                    }
                });

                expect(lookupError).toBe(thrown);
                expect(throwingOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(first.isReady()).toBe(false);
                // The lookup is undone: the waiting request gets the readiness the notification reports
                expect(waiting.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
                if (compilation) {
                    compilation.completed = true;
                } else {
                    laterPreparation!.readiness!();
                }
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                laterPreparation?.pass?.();
                await settle();
                expect(waiting.onCompiled).toHaveBeenCalledOnce();
                expect(waiting.onError).not.toHaveBeenCalled();
                expect(throwingOnCompiled).toHaveBeenCalledOnce();
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    it("undoes only the call of a lookup whose callback threw once it prepared the effect again, which got ready, and looked the effect up for the requester", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const first = createWithOptions();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        const requester = new DrawWrapper(engine);
        const thrown = new Error("Callback error");
        const nestedOnCompiled = vi.fn();
        const retryOnCompiled = vi.fn();
        let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
        const throwingOnCompiled = vi.fn(() => {
            // Prepared again by an engine that reports the readiness in the call: the lookup that follows gets the new result right away
            laterPreparation = prepareLikeWebGPU();
            first._prepareEffect();
            createWithOptions({ onCompiled: nestedOnCompiled, requester });
            throw thrown;
        });
        expect(() => createWithOptions({ onCompiled: throwingOnCompiled, requester })).toThrow(thrown);

        expect(first.isReady()).toBe(true);
        expect(nestedOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        // The requester already got the new result: a retry does not get it again
        createWithOptions({ onCompiled: retryOnCompiled, requester });
        expect(retryOnCompiled).not.toHaveBeenCalled();
        firstPreparation.pass!();
        laterPreparation!.pass!();
        await settle();
        expect(throwingOnCompiled).toHaveBeenCalledOnce();
        expect(nestedOnCompiled).toHaveBeenCalledOnce();
        expect(retryOnCompiled).not.toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });

    it.each([
        ["a parallel WebGL compilation fails", "webgl"],
        ["a parallel WebGL compilation of an effect with a fallback fails", "fallback"],
        ["a WebGPU preparation fails before the effect is ready", "webgpu"],
    ] as const)(
        "makes the requests that the notification of a restored context did not reach, and the later ones, wait for the preparation a callback of the notification starts, with no fallback nor stale error, when %s",
        async (_case, path) => {
            const compilation = path === "webgpu" ? undefined : useParallelCompilation();
            try {
                const firstPreparation = compilation ? undefined : prepareLikeWebGPU();
                const fallbacks = new EffectFallbacks();
                fallbacks.addFallback(0, "OPTIONAL");
                // A lookup with other defines would get another effect
                const options = path === "fallback" ? { defines: "#define OPTIONAL", fallbacks } : {};
                const first = createWithOptions(options);
                await vi.waitFor(() => {
                    if (!(compilation ? getContext(first)?.onCompiled : first.isReady())) {
                        throw new Error("The first preparation did not start");
                    }
                });
                if (compilation) {
                    // The compilation completes in the readiness poll, which ends: only the poll of the next preparation reports its error
                    compilation.completed = true;
                }
                await vi.waitFor(() => {
                    if (!first._isReady) {
                        throw new Error("The first preparation did not complete");
                    }
                });
                firstPreparation?.pass?.();
                await settle();
                expect(first.isReady()).toBe(true);
                const firstContext = first.getPipelineContext();
                const defines = first.defines;
                // A later preparation, which fails before the effect is ready once the test lets it
                let failLater: (() => void) | undefined;
                if (compilation) {
                    compilation.completed = false;
                    failLater = () => {
                        compilation.error = "Compilation error";
                        compilation.completed = true;
                    };
                } else {
                    vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(
                        async () => await new Promise<void>((_resolve, reject) => (failLater = () => reject(new Error("Preparation error"))))
                    );
                }
                first._prepareEffect();
                let completeLater: (() => void) | undefined;
                let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
                let contextAtError: unknown = null;
                const prepareAgain = vi.fn(() => {
                    contextAtError = first.getPipelineContext();
                    // Prepared again, by an engine that completes the preparation once the test lets it
                    if (compilation) {
                        compilation.error = "";
                        compilation.completed = false;
                        completeLater = () => (compilation.completed = true);
                    } else {
                        laterPreparation = prepareLikeWebGPU({ gateReadiness: true });
                        completeLater = () => laterPreparation!.readiness!();
                    }
                    first._prepareEffect();
                });
                createWithOptions({ ...options, onError: prepareAgain, requester: new DrawWrapper(engine) });
                const requester = new DrawWrapper(engine);
                const waiting = { onCompiled: vi.fn(), onError: vi.fn() };
                createWithOptions({ ...options, ...waiting, requester });
                failLater!();
                await vi.waitFor(() => {
                    if (!prepareAgain.mock.calls.length) {
                        throw new Error("The error was not reported");
                    }
                });
                await settle();
                // Looked up again, like in the next frame, and by a new requester, while the effect compiles again
                createWithOptions({ ...options, ...waiting, requester });
                const laterOnCompiled = vi.fn();
                createWithOptions({ ...options, onCompiled: laterOnCompiled, requester: new DrawWrapper(engine) });

                expect(prepareAgain).toHaveBeenCalledOnce();
                // The error restored the context of the first preparation before it reported its error
                expect(contextAtError).toBe(firstContext);
                expect(first.isReady()).toBe(false);
                expect(first.defines).toBe(defines);
                expect(waiting.onError).not.toHaveBeenCalled();
                expect(waiting.onCompiled).not.toHaveBeenCalled();
                expect(laterOnCompiled).not.toHaveBeenCalled();
                completeLater!();
                await vi.waitFor(() => expect(first.isReady()).toBe(true));
                laterPreparation?.pass?.();
                await settle();
                expect(waiting.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(laterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
                expect(waiting.onError).not.toHaveBeenCalled();
                expect(first.defines).toBe(defines);
                expectNothingKeptForValidation(first);
            } finally {
                compilation?.restore();
            }
        }
    );

    it("makes the lookups wait for the preparation that the error callback of the effect starts once an error restored the context, with no fallback nor stale error", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        // A lookup with other defines would get another effect
        const options = { defines: "#define OPTIONAL", fallbacks };
        let laterPreparation: ReturnType<typeof prepareLikeWebGPU> | undefined;
        const prepareAgain = vi.fn((effect: Effect) => {
            laterPreparation = prepareLikeWebGPU({ gateReadiness: true });
            effect._prepareEffect();
        });
        const first = createWithOptions({ ...options, onError: prepareAgain });
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        firstPreparation.pass!();
        await settle();
        const defines = first.defines;
        let failLater: (() => void) | undefined;
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(
            async () => await new Promise<void>((_resolve, reject) => (failLater = () => reject(new Error("Preparation error"))))
        );
        first._prepareEffect();
        const requester = new DrawWrapper(engine);
        const waiting = { onCompiled: vi.fn(), onError: vi.fn() };
        createWithOptions({ ...options, ...waiting, requester });
        failLater!();
        await settle();

        // The waiting request got the error before the error callback of the effect prepared it again
        expect(prepareAgain).toHaveBeenCalledOnce();
        expect(waiting.onError).toHaveBeenCalledExactlyOnceWith(first, expect.stringContaining("Preparation error"));
        // Looked up again, like in the next frame, and by a new requester, while the effect compiles again
        createWithOptions({ ...options, ...waiting, requester });
        const laterOnCompiled = vi.fn();
        createWithOptions({ ...options, onCompiled: laterOnCompiled, requester: new DrawWrapper(engine) });
        expect(waiting.onError).toHaveBeenCalledOnce();
        expect(first.isReady()).toBe(false);
        expect(first.defines).toBe(defines);
        laterPreparation!.readiness!();
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        laterPreparation!.pass!();
        await settle();
        expect(waiting.onCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(laterOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(waiting.onError).toHaveBeenCalledOnce();
        expect(first.defines).toBe(defines);
        expectNothingKeptForValidation(first);
    });

    it("releases the mesh of the fallbacks, and prepares no fallback, once a callback of the notification of a restored context prepared the effect again and disposed it", async () => {
        const firstPreparation = prepareLikeWebGPU();
        const fallbacks = new EffectFallbacks();
        fallbacks.addFallback(0, "OPTIONAL");
        const unBindMesh = vi.spyOn(fallbacks, "unBindMesh");
        const options = { defines: "#define OPTIONAL", fallbacks };
        const first = createWithOptions(options);
        await vi.waitFor(() => expect(first.isReady()).toBe(true));
        firstPreparation.pass!();
        await settle();
        unBindMesh.mockClear();
        const defines = first.defines;
        let failLater: (() => void) | undefined;
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce(
            async () => await new Promise<void>((_resolve, reject) => (failLater = () => reject(new Error("Preparation error"))))
        );
        first._prepareEffect();
        const prepareAgainAndDispose = vi.fn(() => {
            prepareLikeWebGPU({ gateReadiness: true });
            first._prepareEffect();
            first.dispose(true);
        });
        createWithOptions({ ...options, onError: prepareAgainAndDispose, requester: new DrawWrapper(engine) });
        const laterOnError = vi.fn();
        createWithOptions({ ...options, onError: laterOnError, requester: new DrawWrapper(engine) });
        failLater!();
        await settle();

        expect(prepareAgainAndDispose).toHaveBeenCalledOnce();
        expect(first.isDisposed).toBe(true);
        expect(laterOnError).not.toHaveBeenCalled();
        expect(first.defines).toBe(defines);
        expect(unBindMesh).toHaveBeenCalled();
        expectNothingKeptForValidation(first);
    });
});

describe("Material.onCompiled with an effect from the engine cache", () => {
    let engine: NullEngine;
    let scene: Scene;

    const createMaterial = (name: string, onCompiled: (effect: Effect) => void) => {
        const material = new ShaderMaterial(
            name,
            scene,
            shaders,
            { attributes: ["position"], uniforms: ["worldViewProjection"], extraInitializationsAsync: deferCompilation },
            false
        );
        material.onCompiled = onCompiled;
        return material;
    };

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("is called for a material that gets the effect another material compiled", async () => {
        const mesh = CreateBox("box", {}, scene);
        const first = createMaterial("first", vi.fn());
        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));

        const secondOnCompiled = vi.fn();
        const second = createMaterial("second", secondOnCompiled);
        second.isReady(mesh);

        expect(second.getEffect()).toBe(first.getEffect());
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first.getEffect());
    });

    it("is called for a material that got the effect while another material was compiling it", async () => {
        const mesh = CreateBox("box", {}, scene);
        const first = createMaterial("first", vi.fn());
        const secondOnCompiled = vi.fn();
        const second = createMaterial("second", secondOnCompiled);
        expect(first.isReady(mesh)).toBe(false);
        expect(second.isReady(mesh)).toBe(false);
        expect(second.getEffect()).toBe(first.getEffect());

        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));

        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first.getEffect());
    });

    it("keeps the effect of a material whose onCompiled disposes the material that compiled the effect", async () => {
        const mesh = CreateBox("box", {}, scene);
        const first = createMaterial("first", vi.fn());
        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));
        const effect = first.getEffect()!;

        // Like a replacement material that disposes the material it replaces once it is compiled
        const second = createMaterial("second", () => first.dispose());
        expect(second.isReady(mesh)).toBe(true);

        expect(second.getEffect()).toBe(effect);
        expect(effect.isDisposed).toBe(false);
    });

    it("is not called for a material disposed while the effect it got from the engine cache is compiling", async () => {
        const mesh = CreateBox("box", {}, scene);
        const firstOnCompiled = vi.fn();
        const first = createMaterial("first", firstOnCompiled);
        const secondOnCompiled = vi.fn();
        const second = createMaterial("second", secondOnCompiled);
        expect(first.isReady(mesh)).toBe(false);
        expect(second.isReady(mesh)).toBe(false);
        const effect = first.getEffect()!;
        expect(second.getEffect()).toBe(effect);

        second.dispose();
        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));

        expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(secondOnCompiled).not.toHaveBeenCalled();
        expect(effect.isDisposed).toBe(false);
    });

    it("is not called for a material that the onCompiled of another material disposes once the effect is compiled", async () => {
        const mesh = CreateBox("box", {}, scene);
        const firstOnCompiled = vi.fn();
        const first = createMaterial("first", firstOnCompiled);
        const thirdOnCompiled = vi.fn();
        // Like a material that disposes the material it replaces once it is compiled
        const secondOnCompiled = vi.fn(() => third.dispose());
        const second = createMaterial("second", secondOnCompiled);
        const third = createMaterial("third", thirdOnCompiled);
        expect(first.isReady(mesh)).toBe(false);
        expect(second.isReady(mesh)).toBe(false);
        expect(third.isReady(mesh)).toBe(false);
        const effect = first.getEffect()!;
        expect(third.getEffect()).toBe(effect);

        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));

        expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(thirdOnCompiled).not.toHaveBeenCalled();
    });

    it("is called for a material that passed the same function as a material disposed while the effect was compiling", async () => {
        const mesh = CreateBox("box", {}, scene);
        const first = createMaterial("first", vi.fn());
        const sharedOnCompiled = vi.fn();
        const second = createMaterial("second", sharedOnCompiled);
        const third = createMaterial("third", sharedOnCompiled);
        expect(first.isReady(mesh)).toBe(false);
        expect(second.isReady(mesh)).toBe(false);
        expect(third.isReady(mesh)).toBe(false);

        third.dispose();
        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));

        expect(second.getEffect()).toBe(first.getEffect());
        expect(sharedOnCompiled).toHaveBeenCalledExactlyOnceWith(first.getEffect());
    });

    it("is called for each of two materials that passed the same function and got the effect while it was compiling", async () => {
        const mesh = CreateBox("box", {}, scene);
        const first = createMaterial("first", vi.fn());
        const sharedOnCompiled = vi.fn();
        const second = createMaterial("second", sharedOnCompiled);
        const third = createMaterial("third", sharedOnCompiled);
        expect(first.isReady(mesh)).toBe(false);
        expect(second.isReady(mesh)).toBe(false);
        expect(third.isReady(mesh)).toBe(false);
        const effect = first.getEffect()!;

        await vi.waitFor(() => expect(first.isReady(mesh)).toBe(true));

        expect(sharedOnCompiled).toHaveBeenCalledTimes(2);
        expect(sharedOnCompiled.mock.calls[0][0]).toBe(effect);
        expect(sharedOnCompiled.mock.calls[1][0]).toBe(effect);
    });

    it("is called for a material that assigned it before going back to a variant it compiled with only onError", async () => {
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        const mesh = CreateBox("mesh", {}, scene);
        const otherMesh = CreateBox("otherMesh", {}, scene);
        const material = new StandardMaterial("material", scene);
        const other = new StandardMaterial("other", scene);
        mesh.material = material;
        otherMesh.material = other;
        const isReadyInFrame = (box: typeof mesh, boxMaterial: StandardMaterial) => {
            scene.incrementRenderId();
            return boxMaterial.isReadyForSubMesh(box, box.subMeshes[0], false);
        };
        const onCompiled = vi.fn();
        const onError = vi.fn();
        material.onError = onError;
        await vi.waitFor(() => expect(isReadyInFrame(mesh, material)).toBe(true));
        const effect = mesh.subMeshes[0].effect!;
        // Keeps the variant in the cache of the engine
        await vi.waitFor(() => expect(isReadyInFrame(otherMesh, other)).toBe(true));
        expect(otherMesh.subMeshes[0].effect).toBe(effect);

        material.pointsCloud = true;
        await vi.waitFor(() => expect(isReadyInFrame(mesh, material)).toBe(true));
        expect(mesh.subMeshes[0].effect).not.toBe(effect);
        material.onCompiled = onCompiled;
        material.pointsCloud = false;
        await vi.waitFor(() => expect(isReadyInFrame(mesh, material)).toBe(true));

        expect(mesh.subMeshes[0].effect).toBe(effect);
        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(onError).not.toHaveBeenCalled();
    });

    describe("with shader hot swapping", () => {
        let mesh: ReturnType<typeof CreateBox>;
        let ownerMesh: ReturnType<typeof CreateBox>;
        let material: StandardMaterial;
        let owner: StandardMaterial;

        const isMaterialReadyInFrame = () => {
            scene.incrementRenderId();
            return material.isReadyForSubMesh(mesh, mesh.subMeshes[0], false);
        };

        const isOwnerReadyInFrame = () => {
            scene.incrementRenderId();
            return owner.isReadyForSubMesh(ownerMesh, ownerMesh.subMeshes[0], false);
        };

        afterEach(() => {
            vi.restoreAllMocks();
        });

        // Gets a material whose effect is ready to look up the effect of another variant while another material (its owner) compiles it.
        // Returns that effect, the previous effect of the material, and the function that compiles that effect. The material is given its
        // callback before it creates its previous effect if createdWithCallback is true, else after
        const lookUpVariantCompiledByOwner = async (ownerOnCompiled: () => void, materialOnCompiled: () => void, createdWithCallback = false) => {
            new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            mesh = CreateBox("mesh", {}, scene);
            ownerMesh = CreateBox("ownerMesh", {}, scene);
            material = new StandardMaterial("material", scene);
            owner = new StandardMaterial("owner", scene);
            if (createdWithCallback) {
                material.onCompiled = materialOnCompiled;
            }
            mesh.material = material;
            ownerMesh.material = owner;
            await vi.waitFor(() => expect(isMaterialReadyInFrame()).toBe(true));
            const previousEffect = mesh.subMeshes[0].effect!;

            // Once its shaders are loaded, the null engine compiles a new effect before the constructor returns: the compilation is held
            let compile: (() => void) | undefined;
            vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementationOnce((...args) => {
                compile = () => ThinEngine.prototype._preparePipelineContextAsync.apply(engine, args);
            });
            owner.onCompiled = ownerOnCompiled;
            material.onCompiled = materialOnCompiled;
            owner.pointsCloud = true;
            material.pointsCloud = true;
            expect(isOwnerReadyInFrame()).toBe(false);
            const effect = ownerMesh.subMeshes[0].effect!;
            await vi.waitFor(() => expect(compile).toBeDefined());
            expect(effect.isReady()).toBe(false);

            isMaterialReadyInFrame();
            // The material got the effect of the owner from the engine cache, and keeps its previous effect while it compiles
            expect(effect._refCount).toBe(2);
            expect(mesh.subMeshes[0].effect).toBe(previousEffect);
            expect(effect).not.toBe(previousEffect);
            return { effect, previousEffect, compile: () => compile!() };
        };

        it("is called once for a material that looks the effect up again in every frame until it is compiled", async () => {
            const ownerOnCompiled = vi.fn();
            const materialOnCompiled = vi.fn();
            const { effect, compile } = await lookUpVariantCompiledByOwner(ownerOnCompiled, materialOnCompiled);
            isMaterialReadyInFrame();
            isMaterialReadyInFrame();

            compile();
            await vi.waitFor(() => expect(isOwnerReadyInFrame()).toBe(true));
            expect(isMaterialReadyInFrame()).toBe(true);

            expect(mesh.subMeshes[0].effect).toBe(effect);
            expect(ownerOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(materialOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        });

        it("is not called for a material disposed while the effect that replaces its effect is compiling", async () => {
            const ownerOnCompiled = vi.fn();
            const materialOnCompiled = vi.fn();
            const { effect, compile } = await lookUpVariantCompiledByOwner(ownerOnCompiled, materialOnCompiled);

            material.dispose();
            compile();
            await vi.waitFor(() => expect(isOwnerReadyInFrame()).toBe(true));

            expect(ownerOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(materialOnCompiled).not.toHaveBeenCalled();
        });

        it("is not called with the effect that replaces its effect for a material that goes back to its effect before that one is compiled", async () => {
            const ownerOnCompiled = vi.fn();
            const materialOnCompiled = vi.fn();
            const { effect, previousEffect, compile } = await lookUpVariantCompiledByOwner(ownerOnCompiled, materialOnCompiled, true);
            expect(materialOnCompiled).toHaveBeenCalledExactlyOnceWith(previousEffect);

            // The previous effect calls the callback the material created it with itself, so going back to it requests no callback
            material.pointsCloud = false;
            expect(isMaterialReadyInFrame()).toBe(true);
            expect(mesh.subMeshes[0].effect).toBe(previousEffect);
            compile();
            await vi.waitFor(() => expect(isOwnerReadyInFrame()).toBe(true));

            expect(ownerOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
            expect(materialOnCompiled).toHaveBeenCalledExactlyOnceWith(previousEffect);
            expect(isMaterialReadyInFrame()).toBe(true);
            expect(mesh.subMeshes[0].effect).toBe(previousEffect);
        });
    });
});
