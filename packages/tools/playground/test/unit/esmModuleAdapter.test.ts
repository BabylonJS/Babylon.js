/** @vitest-environment happy-dom */

import { describe, expect, it, vi } from "vitest";

import { type IRuntimeRunContext } from "../../src/next/contracts/runtime";
import { EsmModuleRuntimeAdapter } from "../../src/next/runtime/adapters/esmModuleAdapter";

function RunContext(entryModule: Record<string, unknown>, signal = new AbortController().signal): IRuntimeRunContext {
    return { canvas: document.createElement("canvas"), entryModule, backend: "webgpu", signal };
}

describe("generic ESM runtime adapter", () => {
    it("passes only the canvas and cancellation signal to the default entry, without engine capabilities", async () => {
        const run = vi.fn();
        const context = RunContext({ default: run });
        const handle = await EsmModuleRuntimeAdapter.runAsync(context);

        expect(run).toHaveBeenCalledExactlyOnceWith({ canvas: context.canvas, signal: context.signal });
        expect(await EsmModuleRuntimeAdapter.getCapabilitiesAsync()).toEqual({ backends: [], inspector: false });
        expect(handle.backend).toBeUndefined();
        expect(handle.getFps()).toBeUndefined();
        expect(handle.setInspectorVisible).toBeUndefined();
        await handle.dispose();
    });

    it("makes async cleanup available when initialization finishes after cancellation and runs it once", async () => {
        const abort = new AbortController();
        const initialize = Promise.withResolvers<() => Promise<void>>();
        const dispose = Promise.withResolvers<void>();
        const cleanup = vi.fn(() => dispose.promise);
        const starting = EsmModuleRuntimeAdapter.runAsync(RunContext({ default: () => initialize.promise }, abort.signal));

        abort.abort();
        initialize.resolve(cleanup);
        const handle = await starting;
        const stopping = handle.dispose();
        const stoppingAgain = handle.dispose();
        dispose.resolve();
        await Promise.all([stopping, stoppingAgain]);
        expect(cleanup).toHaveBeenCalledOnce();
    });

    it("rejects a missing default export or an invalid cleanup result", async () => {
        await expect(EsmModuleRuntimeAdapter.runAsync(RunContext({ createScene: vi.fn() }))).rejects.toThrow("must export a default function");
        await expect(EsmModuleRuntimeAdapter.runAsync(RunContext({ default: () => ({}) }))).rejects.toThrow("must return a cleanup function or nothing");
    });
});
