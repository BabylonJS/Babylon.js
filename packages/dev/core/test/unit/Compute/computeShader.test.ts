import { ComputeShader } from "core/Compute/computeShader.pure";
import { ComputeBindingType } from "core/Engines/Extensions/engine.computeShader.pure";
import { afterEach, describe, expect, it, vi } from "vitest";

type TestComputeShader = {
    name: string;
    _effect: {
        getCompilationError: () => string;
        isReady: () => boolean;
    };
};

const createComputeShader = (dispatch: () => boolean, getCompilationError: () => string = () => "", isReady: () => boolean = () => false) => {
    const computeShader = Object.create(ComputeShader.prototype) as ComputeShader;
    const testComputeShader = computeShader as unknown as TestComputeShader;
    testComputeShader.name = "test";
    testComputeShader._effect = { getCompilationError, isReady };
    const dispatchSpy = vi.spyOn(computeShader, "dispatch").mockImplementation(dispatch);

    return { computeShader, dispatchSpy };
};

describe("ComputeShader context invalidation", () => {
    it.each([
        // An explicit trigger makes fast mode check the context once. Only a changed binding rebuilds it.
        { fastMode: true, trigger: true, changed: false, clears: [], checks: 1 },
        { fastMode: true, trigger: true, changed: true, clears: [false], checks: 1 },
        { fastMode: true, trigger: false, changed: true, clears: [], checks: 0 },
        { fastMode: false, trigger: true, changed: false, clears: [], checks: 3 },
        { fastMode: false, trigger: true, changed: true, clears: [false], checks: 3 },
        { fastMode: false, trigger: false, changed: true, clears: [true], checks: 3 },
        { fastMode: false, trigger: false, changed: false, clears: [], checks: 3 },
    ])("clears the context only for a changed binding (fastMode=$fastMode, trigger=$trigger, changed=$changed)", ({ fastMode, trigger, changed, clears, checks }) => {
        const computeShader = Object.create(ComputeShader.prototype) as ComputeShader;
        const clear = vi.fn();
        const isReady = vi.fn(() => true);
        Object.assign(computeShader, {
            fastMode,
            triggerContextRebuild: trigger,
            _bindings: { data: { type: ComputeBindingType.DataBuffer, object: {} } },
            _contextIsDirty: changed,
            _context: { clear },
            _options: { bindingsMapping: { data: { group: 0, binding: 0 } } },
            _engine: { computeDispatch: vi.fn() },
            isReady,
        });
        for (let i = 0; i < 3; ++i) {
            expect(computeShader.dispatch(1)).toBe(true);
        }
        expect(clear.mock.calls).toEqual(clears.map((reuseMatchingGroups) => [reuseMatchingGroups]));
        expect(isReady).toHaveBeenCalledTimes(checks);
        expect(computeShader.triggerContextRebuild).toBe(false);
    });
});

describe("ComputeShader context check with a uniform buffer", () => {
    it.each([
        // A uniform buffer that switched to another GPU buffer keeps the groups that still match, whether the check was triggered or not.
        { fastMode: true, trigger: true, replaced: false, switched: true, clears: [true] },
        { fastMode: false, trigger: true, replaced: false, switched: true, clears: [true] },
        { fastMode: false, trigger: false, replaced: false, switched: true, clears: [true] },
        // A binding replaced through a setter drops them on a triggered check, with or without a buffer switch.
        { fastMode: true, trigger: true, replaced: true, switched: true, clears: [false] },
        { fastMode: true, trigger: true, replaced: true, switched: false, clears: [false] },
        { fastMode: false, trigger: false, replaced: true, switched: true, clears: [true] },
        { fastMode: true, trigger: true, replaced: false, switched: false, clears: [] },
    ])(
        "keeps matching groups unless a binding was replaced (fastMode=$fastMode, trigger=$trigger, replaced=$replaced, switched=$switched)",
        ({ fastMode, trigger, replaced, switched, clears }) => {
            const computeShader = Object.create(ComputeShader.prototype) as ComputeShader;
            const clear = vi.fn();
            const first = {};
            const second = {};
            const ubo = { getBuffer: () => (switched ? second : first) };
            Object.assign(computeShader, {
                fastMode,
                triggerContextRebuild: trigger,
                _bindings: { params: { type: ComputeBindingType.UniformBuffer, object: ubo, buffer: first } },
                _contextIsDirty: replaced,
                _context: { clear },
                _options: { bindingsMapping: { params: { group: 0, binding: 0 } } },
                _engine: { computeDispatch: vi.fn() },
                isReady: () => true,
            });
            expect(computeShader.dispatch(1)).toBe(true);
            expect(clear.mock.calls).toEqual(clears.map((reuseMatchingGroups) => [reuseMatchingGroups]));
            expect(computeShader.triggerContextRebuild).toBe(false);
        }
    );
});

describe("ComputeShader.dispatchWhenReady", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("resolves after a successful first dispatch", async () => {
        const { computeShader, dispatchSpy } = createComputeShader(() => true);

        await expect(computeShader.dispatchWhenReady(1, 2, 3)).resolves.toBeUndefined();

        expect(dispatchSpy).toHaveBeenCalledExactlyOnceWith(1, 2, 3);
    });

    it("resolves after a successful retry and stops polling", async () => {
        vi.useFakeTimers();
        const { computeShader, dispatchSpy } = createComputeShader(vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));

        const promise = computeShader.dispatchWhenReady(1, undefined, undefined, 10);
        await vi.advanceTimersByTimeAsync(10);

        await expect(promise).resolves.toBeUndefined();
        expect(dispatchSpy).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("rejects a compilation error produced by the first dispatch without scheduling retries", async () => {
        vi.useFakeTimers();
        let compilationError = "";
        const { computeShader, dispatchSpy } = createComputeShader(
            () => {
                compilationError = "first compilation failed";
                return false;
            },
            () => compilationError
        );

        await expect(computeShader.dispatchWhenReady(1)).rejects.toThrow("Compute shader 'test' compilation failed: first compilation failed");

        expect(dispatchSpy).toHaveBeenCalledOnce();
        expect(vi.getTimerCount()).toBe(0);
    });

    it("waits for an unready resource when a previous valid pipeline survives a recompile failure", async () => {
        vi.useFakeTimers();
        const { computeShader, dispatchSpy } = createComputeShader(
            vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true),
            () => "existing compilation failed",
            () => true
        );

        const promise = computeShader.dispatchWhenReady(1, undefined, undefined, 10);
        await vi.advanceTimersByTimeAsync(10);

        await expect(promise).resolves.toBeUndefined();
        expect(dispatchSpy).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("rejects a compilation error discovered while polling and stops polling", async () => {
        vi.useFakeTimers();
        let compilationError = "";
        let dispatchCount = 0;
        const { computeShader, dispatchSpy } = createComputeShader(
            () => {
                dispatchCount++;
                if (dispatchCount === 2) {
                    compilationError = "asynchronous compilation failed";
                }
                return false;
            },
            () => compilationError
        );

        const promise = computeShader.dispatchWhenReady(1, undefined, undefined, 10);
        await Promise.all([expect(promise).rejects.toThrow("Compute shader 'test' compilation failed: asynchronous compilation failed"), vi.advanceTimersByTimeAsync(10)]);
        expect(dispatchSpy).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("rejects exceptions thrown by a retry and stops polling", async () => {
        vi.useFakeTimers();
        const retryError = new Error("retry failed");
        const { computeShader, dispatchSpy } = createComputeShader(
            vi
                .fn()
                .mockReturnValueOnce(false)
                .mockImplementationOnce(() => {
                    throw retryError;
                })
        );

        const promise = computeShader.dispatchWhenReady(1, undefined, undefined, 10);
        await Promise.all([expect(promise).rejects.toBe(retryError), vi.advanceTimersByTimeAsync(10)]);
        expect(dispatchSpy).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("rejects when readiness times out and stops polling", async () => {
        vi.useFakeTimers();
        const { computeShader } = createComputeShader(() => false);
        const promise = computeShader.dispatchWhenReady(1, undefined, undefined, 1000);
        await Promise.all([expect(promise).rejects.toThrow("Operation timed out after maximum retries."), vi.advanceTimersByTimeAsync(31000)]);

        expect(vi.getTimerCount()).toBe(0);
    });

    it("compiles the requested variant while a resource is loading instead of rejecting with an obsolete variant's error", async () => {
        vi.useFakeTimers();
        const createdEffects: { defines: string; isReady: () => boolean; getCompilationError: () => string }[] = [];
        const engine = {
            createComputeEffect: vi.fn((_: unknown, options: { defines: string }) => {
                const failed = options.defines.includes("BROKEN");
                const effect = {
                    defines: options.defines,
                    isReady: () => !failed,
                    getCompilationError: () => (failed ? "obsolete variant failed" : ""),
                };
                createdEffects.push(effect);
                return effect;
            }),
            computeDispatch: vi.fn(),
        };
        let textureReady = true;
        const computeShader = Object.create(ComputeShader.prototype) as ComputeShader;
        Object.assign(computeShader, {
            name: "test",
            _engine: engine,
            _shaderPath: "test",
            _options: { entryPoint: "main", defines: ["#define BROKEN"], bindingsMapping: { tex: { group: 0, binding: 0 } } },
            _bindings: { tex: { type: ComputeBindingType.TextureWithoutSampler, object: { isReady: () => textureReady } } },
            _samplers: {},
            _context: { clear: vi.fn() },
            _contextIsDirty: false,
            fastMode: false,
            triggerContextRebuild: false,
        });

        await expect(computeShader.dispatchWhenReady(1)).rejects.toThrow("obsolete variant failed");

        (computeShader as unknown as { _options: { defines: string[] } })._options.defines = ["#define FIXED"];
        textureReady = false;
        const promise = computeShader.dispatchWhenReady(1, undefined, undefined, 10);
        await vi.advanceTimersByTimeAsync(10);
        textureReady = true;
        await vi.advanceTimersByTimeAsync(10);

        await expect(promise).resolves.toBeUndefined();
        expect(createdEffects.map((effect) => effect.defines.includes("FIXED"))).toEqual([false, true]);
        expect(engine.computeDispatch).toHaveBeenCalledOnce();
        expect(engine.computeDispatch.mock.calls[0][0]).toBe(createdEffects[1]);
    });
});
