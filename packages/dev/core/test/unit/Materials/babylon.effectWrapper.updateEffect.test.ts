import { NullEngine } from "core/Engines/nullEngine";
import { EngineFunctionContext } from "core/Engines/abstractEngine.functions";
import { Effect } from "core/Materials/effect";
import { EffectWrapper } from "core/Materials/effectRenderer";
import { Logger } from "core/Misc/logger";

// EffectWrapper.updateEffect replaces the effect of the wrapper: the replaced one must give back the reference the wrapper took, so
// that it leaves the engine's compiled effects once nothing uses it (#19130)
describe("EffectWrapper.updateEffect", () => {
    const shaderName = "effectWrapperUpdateEffectTest";
    let engine: NullEngine;

    beforeAll(() => {
        Effect.ShadersStore[shaderName + "VertexShader"] = "attribute vec2 position; void main() { gl_Position = vec4(position, 0., 1.); }";
        Effect.ShadersStore[shaderName + "PixelShader"] = "void main() { gl_FragColor = vec4(1.); }";
    });

    afterAll(() => {
        delete Effect.ShadersStore[shaderName + "VertexShader"];
        delete Effect.ShadersStore[shaderName + "PixelShader"];
    });

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        engine.dispose();
    });

    const createWrapper = (defines: string, useShaderStore = true) =>
        new EffectWrapper({
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            defines,
            useShaderStore,
        });

    const cachedEffects = () => Object.values((engine as any)._compiledEffects as { [key: string]: Effect });

    it("releases the replaced effect when the defines change", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_B");
        const second = wrapper.effect;
        wrapper.updateEffect("#define VARIANT_C");

        expect(second).not.toBe(first);
        expect(first.isDisposed).toBe(true);
        expect(second.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([wrapper.effect]);
        expect(wrapper.effect._refCount).toBe(1);

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("keeps the effect with a single reference when the defines did not change", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_A");
        wrapper.updateEffect("#define VARIANT_A");

        expect(wrapper.effect).toBe(first);
        expect(first.isDisposed).toBe(false);
        expect(first._refCount).toBe(1);

        wrapper.dispose(true);
        expect(first.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("does not release an effect another wrapper still uses", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const other = createWrapper("#define VARIANT_A");
        const shared = wrapper.effect;
        expect(other.effect).toBe(shared);

        wrapper.updateEffect("#define VARIANT_B");

        expect(shared.isDisposed).toBe(false);
        expect(shared._refCount).toBe(1);
        expect(cachedEffects()).toContain(shared);

        other.dispose(true);
        expect(shared.isDisposed).toBe(true);
        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("can go back to the defines of a released effect", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_B");
        wrapper.updateEffect("#define VARIANT_A");

        expect(wrapper.effect).not.toBe(first);
        expect(wrapper.effect.isDisposed).toBe(false);
        expect(wrapper.effect.defines).toContain("VARIANT_A");
        expect(cachedEffects()).toEqual([wrapper.effect]);

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("releases the replaced effect when the wrapper does not use the shader store", () => {
        const wrapper = createWrapper("#define VARIANT_A", false);
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_A");

        expect(wrapper.effect).not.toBe(first);
        expect(first.isDisposed).toBe(true);
        expect(wrapper.effect.isDisposed).toBe(false);

        wrapper.dispose(true);
        expect(wrapper.effect).toBeFalsy();
    });

    it("calls a synchronous onCompiled once the new effect replaced the previous one, so that it can update the effect again", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const other = createWrapper("#define VARIANT_A");
        const shared = wrapper.effect;

        const created: Effect[] = [];
        wrapper.onEffectCreatedObservable.add((effect) => created.push(effect));
        // The observable notifies a new observer with the current effect
        created.length = 0;
        // The observable gives a new observer the last effect it notified
        created.length = 0;
        const compiled: Effect[] = [];
        const wrapperEffects: Effect[] = [];
        const receivers: unknown[] = [];
        // The null engine compiles a new effect synchronously, so the effect constructor calls onCompiled before it returns.
        // A regular function still gets the effect as its receiver, as when the effect calls it as its own method.
        wrapper.updateEffect("#define VARIANT_B", null, null, undefined, function (this: unknown, effect: Effect) {
            receivers.push(this);
            compiled.push(effect);
            wrapperEffects.push(wrapper.effect);
            if (compiled.length === 1) {
                wrapper.updateEffect("#define VARIANT_C");
            }
        });
        const last = wrapper.effect;

        expect(compiled.length).toBe(1);
        expect(compiled[0].defines).toContain("VARIANT_B");
        expect(wrapperEffects).toEqual(compiled);
        expect(receivers).toEqual(compiled);
        expect(compiled[0].isDisposed).toBe(true);
        expect(last.defines).toContain("VARIANT_C");
        expect(created).toEqual([last]);
        // The other wrapper still draws with the shared effect, and every effect has one reference per user
        expect(other.effect).toBe(shared);
        expect(shared.isDisposed).toBe(false);
        expect(shared._refCount).toBe(1);
        expect(last._refCount).toBe(1);
        expect(new Set(cachedEffects())).toEqual(new Set([shared, last]));

        wrapper.dispose(true);
        other.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("calls an onCompiled that compiles later with the effect as its receiver", async () => {
        let endInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => (endInitialization = resolve));
        const wrapper = new EffectWrapper({
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            defines: "#define VARIANT_A",
            useShaderStore: true,
            extraInitializationsAsync: async () => await initialization,
        });
        const receivers: unknown[] = [];
        wrapper.updateEffect("#define VARIANT_B", null, null, undefined, function (this: unknown) {
            receivers.push(this);
        });
        const effect = wrapper.effect;
        expect(receivers).toEqual([]);

        endInitialization();
        await effect.whenCompiledAsync();

        expect(receivers).toEqual([effect]);
        wrapper.dispose(true);
    });

    it("calls a synchronous onError once the failed effect replaced the previous one, so that it can update the effect again", () => {
        // Variants defining FAIL fail synchronously while the effect is created
        const prepare = engine._preparePipelineContextAsync.bind(engine);
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation((...args: Parameters<typeof prepare>) => {
            if (args[7]?.includes("FAIL")) {
                throw new Error("synchronous compilation failure");
            }
            return prepare(...args);
        });
        vi.spyOn(Logger, "Error").mockImplementation(() => {});

        const wrapper = createWrapper("#define VARIANT_A");
        const other = createWrapper("#define VARIANT_A");
        const shared = wrapper.effect;
        expect(other.effect).toBe(shared);

        const failed: Effect[] = [];
        const wrapperEffects: Effect[] = [];
        const receivers: unknown[] = [];
        wrapper.updateEffect("#define FAIL", null, null, undefined, undefined, function (this: unknown, effect: Effect) {
            receivers.push(this);
            failed.push(effect);
            wrapperEffects.push(wrapper.effect);
            wrapper.updateEffect("#define VARIANT_C");
        });
        const last = wrapper.effect;

        expect(failed.length).toBe(1);
        expect(failed[0].getCompilationError()).toContain("synchronous compilation failure");
        // The callback ran with the failed effect committed, and its update is the one the wrapper keeps
        expect(wrapperEffects).toEqual(failed);
        expect(receivers).toEqual(failed);
        expect(last.defines).toContain("VARIANT_C");
        expect(last.isReady()).toBe(true);
        expect(failed[0].isDisposed).toBe(true);
        // The other wrapper still draws with the shared effect, which kept one reference
        expect(other.effect).toBe(shared);
        expect(shared.isDisposed).toBe(false);
        expect(shared._refCount).toBe(1);
        expect(last._refCount).toBe(1);
        expect(new Set(cachedEffects())).toEqual(new Set([shared, last]));

        wrapper.dispose(true);
        other.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("keeps the update an engine error observer makes while the failed effect is created", () => {
        // Variants defining FAIL fail synchronously while the effect is created
        const prepare = engine._preparePipelineContextAsync.bind(engine);
        vi.spyOn(engine, "_preparePipelineContextAsync").mockImplementation((...args: Parameters<typeof prepare>) => {
            if (args[7]?.includes("FAIL")) {
                throw new Error("synchronous compilation failure");
            }
            return prepare(...args);
        });
        vi.spyOn(Logger, "Error").mockImplementation(() => {});

        const wrapper = createWrapper("#define VARIANT_A");
        const other = createWrapper("#define VARIANT_A");
        const shared = wrapper.effect;

        // The engine-wide observer runs before the deferred local handler, and installs C when the failure was not handled locally
        let handled = false;
        const observerWrapperEffects: Effect[] = [];
        engine.onEffectErrorObservable.add(({ effect }) => {
            if (effect.defines.includes("FAIL") && !handled) {
                observerWrapperEffects.push(wrapper.effect);
                wrapper.updateEffect("#define VARIANT_C");
            }
        });
        const failed: Effect[] = [];
        const created: Effect[] = [];
        wrapper.onEffectCreatedObservable.add((effect) => created.push(effect));
        // The observable notifies a new observer with the current effect
        created.length = 0;
        wrapper.updateEffect("#define FAIL", null, null, undefined, undefined, (effect: Effect) => {
            handled = true;
            failed.push(effect);
        });
        const last = wrapper.effect;

        // The observer reentered while the wrapper still had the shared effect, and its update stands
        expect(observerWrapperEffects).toEqual([shared]);
        expect(failed.length).toBe(1);
        expect(failed[0].getCompilationError()).toContain("synchronous compilation failure");
        expect(last.defines).toContain("VARIANT_C");
        expect(last.isReady()).toBe(true);
        expect(created).toEqual([last]);
        expect(failed[0].isDisposed).toBe(true);
        // The shared effect was given back once: the other wrapper keeps it
        expect(other.effect).toBe(shared);
        expect(shared.isDisposed).toBe(false);
        expect(shared._refCount).toBe(1);
        expect(last._refCount).toBe(1);
        expect(new Set(cachedEffects())).toEqual(new Set([shared, last]));

        wrapper.dispose(true);
        other.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    // A shader processing hook that updates the wrapper once, while the effect of an outer update is created
    const updateOnceFromShaderProcessing = (wrapper: EffectWrapper, defines: string) => {
        let updated = false;
        EffectWrapper.RegisterShaderCodeProcessing(shaderName, {
            processFinalCode: (_name, _shaderType, code) => {
                if (!updated) {
                    updated = true;
                    wrapper.updateEffect(defines);
                }
                return code;
            },
        });
    };

    it("lets the callbacks of an update superseded by a shader processing hook use their effect before it is released", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;
        try {
            updateOnceFromShaderProcessing(wrapper, "#define VARIANT_C");
            const compiled: Effect[] = [];
            const states: { disposed: boolean; ready: boolean; hasPipelineContext: boolean; wrapperEffect: Effect }[] = [];
            wrapper.updateEffect("#define VARIANT_B", null, null, undefined, (effect: Effect) => {
                compiled.push(effect);
                states.push({
                    disposed: effect.isDisposed,
                    ready: effect.isReady(),
                    hasPipelineContext: !!effect.getPipelineContext(),
                    wrapperEffect: wrapper.effect,
                });
            });
            const last = wrapper.effect;

            // B compiled while C, installed by the hook, became the effect of the wrapper: its callback can still use B
            expect(compiled.length).toBe(1);
            expect(compiled[0].defines).toContain("VARIANT_B");
            expect(states).toEqual([{ disposed: false, ready: true, hasPipelineContext: true, wrapperEffect: last }]);
            expect(last.defines).toContain("VARIANT_C");
            // Then B, which nothing else uses, was released
            expect(compiled[0].isDisposed).toBe(true);
            expect(first.isDisposed).toBe(true);
            expect(last._refCount).toBe(1);
            expect(cachedEffects()).toEqual([last]);
        } finally {
            EffectWrapper.RegisterShaderCodeProcessing(shaderName);
        }

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("keeps the effect a shader processing hook created for the same defines cached for the next requests", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        let other: EffectWrapper | undefined;
        try {
            updateOnceFromShaderProcessing(wrapper, "#define VARIANT_B");
            wrapper.updateEffect("#define VARIANT_B");
            const winner = wrapper.effect;

            expect(winner.defines).toContain("VARIANT_B");
            expect(winner.isDisposed).toBe(false);
            expect(winner._refCount).toBe(1);
            // The effect the hook created stays the cached one for its key
            expect(cachedEffects()).toEqual([winner]);

            // The next requests with the same defines reuse it instead of compiling the variant again
            other = createWrapper("#define VARIANT_B");
            expect(other.effect).toBe(winner);
            wrapper.updateEffect("#define VARIANT_B");
            expect(wrapper.effect).toBe(winner);
            expect(winner._refCount).toBe(2);
            expect(cachedEffects()).toEqual([winner]);
        } finally {
            EffectWrapper.RegisterShaderCodeProcessing(shaderName);
        }

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([other!.effect]);
        other!.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("evicts a replaced effect whose shader file fails to load, without a readiness timeout", async () => {
        vi.useFakeTimers();
        const previousLoadFile = EngineFunctionContext.loadFile;
        try {
            vi.spyOn(Logger, "Error").mockImplementation(() => {});
            // The vertex shader file is missing for the requests made while failVertex is set; requests complete when the test says so
            let failVertex = true;
            const pendingRequests: (() => void)[] = [];
            const loadFile = vi.fn<NonNullable<typeof EngineFunctionContext.loadFile>>((url, onSuccess, _onProgress, _offline, _useArrayBuffer, onLoadError) => {
                if (url.endsWith(".vertex.fx") && failVertex) {
                    pendingRequests.push(() => onLoadError?.({ status: 404 } as any, new Error("Not Found") as any));
                } else if (url.endsWith(".vertex.fx")) {
                    pendingRequests.push(() => onSuccess("attribute vec2 position; void main() { gl_Position = vec4(position, 0., 1.); }"));
                } else {
                    pendingRequests.push(() => onSuccess("void main() { gl_FragColor = vec4(1.); }"));
                }
                return {} as any;
            });
            EngineFunctionContext.loadFile = loadFile;
            const settleRequests = () => {
                for (const request of pendingRequests.splice(0)) {
                    request();
                }
            };
            const waitForRequests = async (count: number) => {
                for (let i = 0; i < 100 && loadFile.mock.calls.length < count; i++) {
                    await vi.advanceTimersByTimeAsync(0);
                }
                expect(loadFile).toHaveBeenCalledTimes(count);
            };

            const wrapper = new EffectWrapper({
                engine,
                name: "effectWrapperShaderFile",
                vertexShader: "./effectWrapperShaderFile",
                fragmentShader: "./effectWrapperShaderFile",
                attributeNames: ["position"],
                uniformNames: [],
                samplerNames: [],
                defines: "#define VARIANT_A",
                useShaderStore: true,
            });
            const first = wrapper.effect;
            const firstErrors: string[] = [];
            engine.onEffectErrorObservable.add(({ effect, errors }) => {
                if (effect === first) {
                    firstErrors.push(errors);
                }
            });
            await waitForRequests(2);

            // Replaced while its shader files load: the reference goes back once its compilation settles
            failVertex = false;
            wrapper.updateEffect("#define VARIANT_B");
            await waitForRequests(4);
            expect(first.isDisposed).toBe(false);
            settleRequests();
            await vi.advanceTimersByTimeAsync(0);

            expect(firstErrors.length).toBe(1);
            expect(firstErrors[0]).toContain("status 404");
            expect(first.isDisposed).toBe(true);
            await wrapper.effect.whenCompiledAsync();
            expect(wrapper.effect.isReady()).toBe(true);
            expect(cachedEffects()).toEqual([wrapper.effect]);

            // No readiness watchdog left to report a timeout for the failed effect
            await vi.advanceTimersByTimeAsync(130000);
            expect(firstErrors.length).toBe(1);

            wrapper.dispose(true);
            expect(cachedEffects()).toEqual([]);
        } finally {
            EngineFunctionContext.loadFile = previousLoadFile;
            vi.useRealTimers();
        }
    });

    it("stops the compilation wait of a shared effect armed before its shader file failed to load", async () => {
        vi.useFakeTimers();
        const previousLoadFile = EngineFunctionContext.loadFile;
        try {
            vi.spyOn(Logger, "Error").mockImplementation(() => {});
            const pendingRequests: (() => void)[] = [];
            const loadFile = vi.fn<NonNullable<typeof EngineFunctionContext.loadFile>>((url, onSuccess, _onProgress, _offline, _useArrayBuffer, onLoadError) => {
                if (url.endsWith(".vertex.fx")) {
                    pendingRequests.push(() => onLoadError?.({ status: 404 } as any, new Error("Not Found") as any));
                } else {
                    pendingRequests.push(() => onSuccess("void main() { gl_FragColor = vec4(1.); }"));
                }
                return {} as any;
            });
            EngineFunctionContext.loadFile = loadFile;
            const createFileWrapper = (defines: string) =>
                new EffectWrapper({
                    engine,
                    name: "effectWrapperSharedShaderFile",
                    vertexShader: "./effectWrapperSharedShaderFile",
                    fragmentShader: "./effectWrapperSharedShaderFile",
                    attributeNames: ["position"],
                    uniformNames: [],
                    samplerNames: [],
                    defines,
                    useShaderStore: true,
                });
            const wrapper = createFileWrapper("#define VARIANT_A");
            const other = createFileWrapper("#define VARIANT_A");
            const shared = wrapper.effect;
            expect(other.effect).toBe(shared);
            const sharedErrors: string[] = [];
            engine.onEffectErrorObservable.add(({ effect, errors }) => {
                if (effect === shared) {
                    sharedErrors.push(errors);
                }
            });
            for (let i = 0; i < 100 && loadFile.mock.calls.length < 2; i++) {
                await vi.advanceTimersByTimeAsync(0);
            }
            expect(loadFile).toHaveBeenCalledTimes(2);

            // A caller waits for the compilation before the files answer, then the wrapper retires its reference
            const compiled = vi.fn();
            const failed = vi.fn();
            void shared.whenCompiledAsync().then(compiled, failed);
            wrapper.updateEffect("#define VARIANT_B");
            for (const request of pendingRequests.splice(0)) {
                request();
            }
            await vi.advanceTimersByTimeAsync(0);

            expect(sharedErrors.length).toBe(1);
            expect(sharedErrors[0]).toContain("status 404");
            expect(shared.isDisposed).toBe(false);
            expect(shared._refCount).toBe(1);

            // The wait does not keep polling: no timeout error replaces the load failure
            await vi.advanceTimersByTimeAsync(130000);
            expect(sharedErrors.length).toBe(1);
            expect(shared.getCompilationError()).toContain("status 404");
            expect(shared.getCompilationError()).not.toContain("timeout");
            expect(compiled).not.toHaveBeenCalled();
            // The wait settles with the load failure instead
            expect(failed).toHaveBeenCalledTimes(1);
            expect(String(failed.mock.calls[0][0])).toContain("status 404");

            for (const request of pendingRequests.splice(0)) {
                request();
            }
            wrapper.dispose(true);
            other.dispose(true);
            expect(shared.isDisposed).toBe(true);
        } finally {
            EngineFunctionContext.loadFile = previousLoadFile;
            vi.useRealTimers();
        }
    });

    it("does not report a second error for a shared effect that failed after a wrapper replaced it", async () => {
        vi.useFakeTimers();
        try {
            vi.spyOn(Logger, "Error").mockImplementation(() => {});
            let failInitialization!: (error: Error) => void;
            const initialization = new Promise<void>((_, reject) => (failInitialization = reject));
            const createPendingWrapper = () =>
                new EffectWrapper({
                    engine,
                    name: shaderName,
                    vertexShader: shaderName,
                    fragmentShader: shaderName,
                    attributeNames: ["position"],
                    uniformNames: [],
                    samplerNames: [],
                    defines: "#define VARIANT_A",
                    useShaderStore: true,
                    extraInitializationsAsync: async () => await initialization,
                });
            const wrapper = createPendingWrapper();
            const other = createPendingWrapper();
            const shared = wrapper.effect;
            expect(other.effect).toBe(shared);
            const sharedErrors: string[] = [];
            engine.onEffectErrorObservable.add(({ effect, errors }) => {
                if (effect === shared) {
                    sharedErrors.push(errors);
                }
            });

            wrapper.updateEffect("#define VARIANT_B");
            failInitialization(new Error("initialization failed"));
            await vi.advanceTimersByTimeAsync(0);

            expect(sharedErrors.length).toBe(1);
            expect(sharedErrors[0]).toContain("initialization failed");
            // The retired reference went back once the compilation settled, the other wrapper keeps the effect
            expect(shared.isDisposed).toBe(false);
            expect(shared._refCount).toBe(1);

            // No readiness watchdog left to time out and replace the real cause
            await vi.advanceTimersByTimeAsync(130000);
            expect(sharedErrors.length).toBe(1);
            expect(shared.getCompilationError()).toContain("initialization failed");

            wrapper.dispose(true);
            other.dispose(true);
            expect(shared.isDisposed).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it("lets the compilation waits of a replaced effect still preparing its shaders settle", async () => {
        let endInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => (endInitialization = resolve));
        const wrapper = new EffectWrapper({
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            defines: "#define VARIANT_A",
            useShaderStore: true,
            extraInitializationsAsync: async () => await initialization,
        });
        const first = wrapper.effect;
        expect(first.isReady()).toBe(false);
        const firstCompiled = first.whenCompiledAsync();

        wrapper.updateEffect("#define VARIANT_B");
        expect(first.isDisposed).toBe(false);
        endInitialization();

        const settled = await Promise.race([firstCompiled, new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 1000))]);
        expect(settled).toBe(first);
        // Released once its compilation settled
        expect(first.isDisposed).toBe(true);
        await wrapper.effect.whenCompiledAsync();
        expect(wrapper.effect.isReady()).toBe(true);
        expect(cachedEffects()).toEqual([wrapper.effect]);

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("gives back each reference once the effects it switched between while they compiled settle", async () => {
        let endInitialization!: () => void;
        const initialization = new Promise<void>((resolve) => (endInitialization = resolve));
        const wrapper = new EffectWrapper({
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            defines: "#define VARIANT_A",
            useShaderStore: true,
            extraInitializationsAsync: async () => await initialization,
        });
        const first = wrapper.effect;
        wrapper.updateEffect("#define VARIANT_B");
        const second = wrapper.effect;
        for (let i = 0; i < 3; i++) {
            wrapper.updateEffect("#define VARIANT_A");
            expect(wrapper.effect).toBe(first);
            wrapper.updateEffect("#define VARIANT_B");
            expect(wrapper.effect).toBe(second);
        }
        expect(first.isDisposed).toBe(false);

        endInitialization();
        await first.whenCompiledAsync();
        await second.whenCompiledAsync();

        expect(first.isDisposed).toBe(true);
        expect(second.isDisposed).toBe(false);
        expect(second._refCount).toBe(1);
        expect(cachedEffects()).toEqual([second]);

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });
});
