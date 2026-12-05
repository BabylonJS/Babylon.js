import { type IRuntimeAdapter, type IRuntimeRunHandle } from "../../src/next/contracts/runtime";
import { type IRunError } from "../../src/next/contracts/runner";
import { StartRunner } from "../../src/next/runtime/runner/runner";

const adapter: IRuntimeAdapter = {
    profile: "babylon-esm",
    getCapabilitiesAsync: async () => ({ backends: ["webgl2"], inspector: true }),
    runAsync: async ({ canvas, entryModule, signal }): Promise<IRuntimeRunHandle> => {
        if (entryModule.startFails) {
            throw { phase: "scene", message: "fixture scene failed", file: "index.js", line: 2 } satisfies IRunError;
        }
        canvas.dataset.run = String(entryModule.result);
        const listener = () => {};
        window.addEventListener("test-adapter", listener);
        console.info("fixture started", entryModule.result);
        if (entryModule.waitForAbort) {
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
        return {
            backend: "webgl2",
            getFps: () => 55,
            resize: () => {
                canvas.dataset.resized = "true";
            },
            setInspectorVisible: async (visible) => {
                canvas.dataset.inspector = String(visible);
            },
            dispose: async () => {
                window.removeEventListener("test-adapter", listener);
                if (!signal.aborted || entryModule.disposeFails) {
                    throw new Error("fixture disposal failed");
                }
            },
        };
    },
};

StartRunner([
    adapter,
    {
        profile: "esm-module",
        getCapabilitiesAsync: async () => ({ backends: [], inspector: false }),
        runAsync: async (context) => {
            const handle = await adapter.runAsync(context);
            return { ...handle, backend: undefined, getFps: () => undefined, setInspectorVisible: undefined };
        },
    },
]);
