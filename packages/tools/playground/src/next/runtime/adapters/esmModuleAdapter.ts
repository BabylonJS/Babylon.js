import { type EsmModuleEntry, type IRuntimeAdapter } from "../../contracts/runtime";

/** Runs a browser module without providing a framework, render loop, or Inspector. */
export const EsmModuleRuntimeAdapter: IRuntimeAdapter = {
    profile: "esm-module",
    /** @returns The capabilities of a runtime that leaves rendering to the entry module. */
    getCapabilitiesAsync: async () => ({ backends: [], inspector: false }),
    /** @returns A handle for the initialized module and its optional cleanup. */
    runAsync: async ({ canvas, entryModule, signal }) => {
        signal.throwIfAborted();
        if (typeof entryModule.default !== "function") {
            throw new Error('The "esm-module" entry must export a default function that receives { canvas, signal }.');
        }

        const run = entryModule.default as EsmModuleEntry;
        const cleanup = await run({ canvas, signal });
        if (cleanup !== undefined && typeof cleanup !== "function") {
            throw new Error('The "esm-module" default function must return a cleanup function or nothing.');
        }

        // Even after Stop, return the handle so the runner can dispose a late cleanup function.
        let disposal: Promise<void> | undefined;
        const cleanupAsync = async () => {
            await cleanup?.();
        };
        const disposeAsync = async () => await (disposal ??= cleanupAsync());
        return {
            backend: undefined,
            getFps: () => undefined,
            resize: () => {},
            dispose: disposeAsync,
        };
    },
};
