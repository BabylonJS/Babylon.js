import { type ComputeEffect, type IComputeEffectCreationOptions } from "core/Compute/computeEffect";
import { ComputeShader } from "core/Compute/computeShader.pure";
import { type ComputeCompilationMessages } from "core/Engines/Extensions/engine.computeShader.pure";
import { RegisterEnginesWebGPUExtensionsEngineComputeShader } from "core/Engines/WebGPU/Extensions/engine.computeShader.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { Logger } from "core/Misc/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CompilationCallback = (messages: ComputeCompilationMessages | null) => void;

const computeSource = "@compute @workgroup_size(1) fn main() {}";

/**
 * Minimal engine stand-in: enough for a real ComputeEffect to load a "source:" shader and
 * hand its compilation callback to the test, which then decides when and how compilation ends.
 */
const createEngine = () => {
    const pendingCompilations: CompilationCallback[] = [];
    const engine = {
        _compiledComputeEffects: {} as { [key: string]: ComputeEffect },
        _features: { needShaderCodeInlining: false },
        supportsUniformBuffers: true,
        version: 1,
        shaderPlatformName: "WEBGPU",
        isNDCHalfZRange: true,
        useReverseDepthBuffer: false,
        getCaps: () => ({ supportComputeShaders: true }),
        createComputeContext: () => ({}),
        createComputeEffect: (...args: Parameters<WebGPUEngine["createComputeEffect"]>) =>
            WebGPUEngine.prototype.createComputeEffect.apply(engine as unknown as WebGPUEngine, args),
        getHostDocument: (): null => null,
        createComputePipelineContext: () => ({
            isAsync: false,
            isReady: false,
            _getComputeShaderCode: (): null => null,
            dispose: vi.fn(),
        }),
        _prepareComputePipelineContext: vi.fn(),
        _executeWhenComputeStateIsCompiled: (_context: unknown, callback: CompilationCallback) => {
            pendingCompilations.push(callback);
        },
        _deleteComputePipelineContext: vi.fn(),
    };

    const createComputeEffect = (options: Partial<IComputeEffectCreationOptions>): ComputeEffect =>
        WebGPUEngine.prototype.createComputeEffect.call(
            engine as unknown as WebGPUEngine,
            { computeSource },
            {
                defines: "",
                onCompiled: null,
                onError: null,
                ...options,
            }
        );

    const failCompilation = (text: string) => {
        expect(pendingCompilations).toHaveLength(1);
        pendingCompilations.shift()!({ numErrors: 1, messages: [{ type: "error", text }] });
    };

    const succeedCompilation = () => {
        expect(pendingCompilations).toHaveLength(1);
        pendingCompilations.shift()!(null);
    };

    /** What WebGPU device recovery does: recompile every cached effect in place, without recreating it. */
    const recoverDevice = () => WebGPUEngine.prototype._rebuildComputeEffects.call(engine as unknown as WebGPUEngine);

    return { engine: engine as unknown as WebGPUEngine, createComputeEffect, failCompilation, succeedCompilation, recoverDevice };
};

describe("WebGPUEngine.createComputeEffect cache hits", () => {
    beforeEach(() => {
        RegisterEnginesWebGPUExtensionsEngineComputeShader();
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("reports a compilation error to a caller that hit the cache while the effect was compiling", () => {
        const { createComputeEffect, failCompilation } = createEngine();
        const firstOnError = vi.fn();
        const secondOnError = vi.fn();
        const secondOnCompiled = vi.fn();

        const first = createComputeEffect({ onError: firstOnError });
        const second = createComputeEffect({ onError: secondOnError, onCompiled: secondOnCompiled });
        expect(second).toBe(first);

        failCompilation("notDefinedAnywhere is not defined");

        expect(first.getCompilationError()).toEqual(expect.stringContaining("notDefinedAnywhere is not defined"));
        expect(firstOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnCompiled).not.toHaveBeenCalled();
        expect(first.onCompileObservable.hasObservers()).toBe(false);
        expect(first.onErrorObservable.hasObservers()).toBe(false);
    });

    it("reports a successful compilation to a caller that hit the cache while the effect was compiling", () => {
        const { createComputeEffect, succeedCompilation } = createEngine();
        const firstOnCompiled = vi.fn();
        const secondOnCompiled = vi.fn();
        const secondOnError = vi.fn();

        const first = createComputeEffect({ onCompiled: firstOnCompiled });
        createComputeEffect({ onCompiled: secondOnCompiled, onError: secondOnError });

        succeedCompilation();

        expect(firstOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnCompiled).toHaveBeenCalledExactlyOnceWith(first);
        expect(secondOnError).not.toHaveBeenCalled();
        expect(first.onCompileObservable.hasObservers()).toBe(false);
        expect(first.onErrorObservable.hasObservers()).toBe(false);
    });

    it("reports an earlier compilation error to a caller that hits the cache afterwards", () => {
        const { createComputeEffect, failCompilation } = createEngine();
        const first = createComputeEffect({ onError: vi.fn() });
        failCompilation("notDefinedAnywhere is not defined");

        const secondOnError = vi.fn();
        const secondOnCompiled = vi.fn();
        createComputeEffect({ onError: secondOnError, onCompiled: secondOnCompiled });

        expect(secondOnError).toHaveBeenCalledExactlyOnceWith(first, first.getCompilationError());
        expect(secondOnCompiled).not.toHaveBeenCalled();
        expect(first.onErrorObservable.hasObservers()).toBe(false);
    });

    it.each([false, true])("does not call the same callbacks twice on a cache hit (releaseCallbacksOnSettle: %s)", (releaseCallbacksOnSettle) => {
        const { createComputeEffect, failCompilation } = createEngine();
        const onError = vi.fn();
        const onCompiled = vi.fn();

        createComputeEffect({ onError, onCompiled, releaseCallbacksOnSettle });
        createComputeEffect({ onError, onCompiled });

        failCompilation("notDefinedAnywhere is not defined");

        expect(onError).toHaveBeenCalledOnce();
        expect(onCompiled).not.toHaveBeenCalled();
    });

    it("releases the creating caller's callbacks once compilation succeeds when asked to", () => {
        const { createComputeEffect, succeedCompilation } = createEngine();
        const onCompiled = vi.fn();
        const effect = createComputeEffect({ onCompiled, onError: vi.fn(), releaseCallbacksOnSettle: true });

        succeedCompilation();

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(onCompiled.mock.contexts[0]).toBe(effect);
        expect(effect.onCompiled).toBeNull();
        expect(effect.onError).toBeNull();
    });

    it("releases the creating caller's callbacks once compilation fails when asked to", () => {
        const { createComputeEffect, failCompilation } = createEngine();
        const onError = vi.fn();
        const effect = createComputeEffect({ onCompiled: vi.fn(), onError, releaseCallbacksOnSettle: true });

        failCompilation("notDefinedAnywhere is not defined");

        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.contexts[0]).toBe(effect);
        expect(effect.onCompiled).toBeNull();
        expect(effect.onError).toBeNull();
    });

    it.each(["success", "failure"])("reads getter-backed callbacks once on a cache miss and releases both on %s", (result) => {
        const { engine, succeedCompilation, failCompilation } = createEngine();
        const getOnCompiled = vi.fn(() => vi.fn());
        const getOnError = vi.fn(() => vi.fn());
        const effect = engine.createComputeEffect(
            { computeSource },
            {
                defines: "",
                releaseCallbacksOnSettle: true,
                get onCompiled() {
                    return getOnCompiled();
                },
                get onError() {
                    return getOnError();
                },
            }
        );
        const { onCompiled, onError } = effect;

        if (result === "success") {
            succeedCompilation();
        } else {
            failCompilation("compilation failed");
        }

        expect(onCompiled).toHaveBeenCalledTimes(result === "success" ? 1 : 0);
        expect(onError).toHaveBeenCalledTimes(result === "failure" ? 1 : 0);
        expect(getOnCompiled).toHaveBeenCalledOnce();
        expect(getOnError).toHaveBeenCalledOnce();
        expect(effect.onCompiled).toBeNull();
        expect(effect.onError).toBeNull();
    });

    it.each([
        { timing: "before", reuse: false },
        { timing: "before", reuse: true },
        { timing: "after", reuse: false },
        { timing: "after", reuse: true },
    ])("keeps handlers assigned $timing settlement across rebuilds (reuse creation callbacks: $reuse)", ({ timing, reuse }) => {
        const { createComputeEffect, succeedCompilation, failCompilation, recoverDevice } = createEngine();
        const onCompiled = vi.fn();
        const onError = vi.fn();
        const effect = createComputeEffect({ onCompiled, onError, releaseCallbacksOnSettle: true });
        const assignedOnCompiled = reuse ? onCompiled : vi.fn();
        const assignedOnError = reuse ? onError : vi.fn();

        if (timing === "after") {
            succeedCompilation();
        }
        effect.onCompiled = assignedOnCompiled;
        effect.onError = assignedOnError;
        if (timing === "before") {
            succeedCompilation();
        }
        expect(timing === "before" ? assignedOnCompiled : onCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(effect.onCompiled).toBe(assignedOnCompiled);
        expect(effect.onError).toBe(assignedOnError);

        assignedOnCompiled.mockClear();
        recoverDevice();
        succeedCompilation();
        expect(assignedOnCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(assignedOnCompiled.mock.contexts[0]).toBe(effect);
        expect(effect.onError).toBe(assignedOnError);

        recoverDevice();
        failCompilation("compilation failed");
        expect(assignedOnError).toHaveBeenCalledExactlyOnceWith(effect, effect.getCompilationError());
        expect(assignedOnError.mock.contexts[0]).toBe(effect);
        expect(effect.onCompiled).toBe(assignedOnCompiled);
        expect(onError).toHaveBeenCalledTimes(reuse ? 1 : 0);
    });

    it("keeps the creating caller's callbacks while compilation is pending", () => {
        const { createComputeEffect } = createEngine();
        const onCompiled = vi.fn();
        const onError = vi.fn();

        const effect = createComputeEffect({ onCompiled, onError });

        expect(effect.onCompiled).toBe(onCompiled);
        expect(effect.onError).toBe(onError);
    });

    it("keeps the callbacks by default so a recompile of the settled effect reports again", () => {
        const { createComputeEffect, succeedCompilation, failCompilation, recoverDevice } = createEngine();
        const onCompiled = vi.fn(function (this: unknown) {});
        const onError = vi.fn(function (this: unknown) {});
        const effect = createComputeEffect({ onCompiled, onError });

        succeedCompilation();
        expect(onCompiled).toHaveBeenCalledOnce();
        expect(onCompiled.mock.contexts[0]).toBe(effect);
        expect(effect.onCompiled).toBe(onCompiled);
        expect(effect.onError).toBe(onError);

        recoverDevice();
        succeedCompilation();
        expect(onCompiled).toHaveBeenCalledTimes(2);

        recoverDevice();
        failCompilation("notDefinedAnywhere is not defined");
        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.contexts[0]).toBe(effect);
    });
});

describe("ComputeShader callback release", () => {
    beforeEach(() => {
        RegisterEnginesWebGPUExtensionsEngineComputeShader();
        vi.spyOn(Logger, "Error").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const createShader = (options: { releaseCallbacksOnSettle?: boolean }) => {
        const harness = createEngine();
        const shader = new ComputeShader("shader", harness.engine, { computeSource }, { bindingsMapping: {}, ...options });
        const onCompiled = vi.fn();
        const onError = vi.fn();
        shader.onCompiled = onCompiled;
        shader.onError = onError;
        shader.isReady();
        const effect = Object.values(harness.engine._compiledComputeEffects)[0];
        return { ...harness, shader, effect, onCompiled, onError };
    };

    it("drops the creation callbacks from the cached effect after settlement when asked to", () => {
        const { succeedCompilation, effect, onCompiled } = createShader({ releaseCallbacksOnSettle: true });

        succeedCompilation();

        expect(onCompiled).toHaveBeenCalledExactlyOnceWith(effect);
        expect(effect.onCompiled).toBeNull();
        expect(effect.onError).toBeNull();
    });

    it("drops the creation callbacks from the cached effect after a failed compilation when asked to", () => {
        const { failCompilation, effect, onError } = createShader({ releaseCallbacksOnSettle: true });

        failCompilation("notDefinedAnywhere is not defined");

        expect(onError).toHaveBeenCalledExactlyOnceWith(effect, effect.getCompilationError());
        expect(effect.onCompiled).toBeNull();
        expect(effect.onError).toBeNull();
    });

    it("keeps the callbacks on the cached effect by default", () => {
        const { succeedCompilation, effect, onCompiled, onError } = createShader({});

        succeedCompilation();

        expect(effect.onCompiled).toBe(onCompiled);
        expect(effect.onError).toBe(onError);
    });
});
