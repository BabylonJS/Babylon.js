import { Logger } from "@dev/core";
import { EmitTypeScriptFiles, type ITsEmitOutput } from "./tsEmit";

interface IEmitResponse {
    id: number;
    outputs?: Record<string, ITsEmitOutput>;
    error?: string;
}

/**
 * Client for off-main-thread TypeScript emit.
 */
export interface ITsCompilerClient {
    /**
     * Emits JS outputs for the provided TypeScript workspace files.
     *
     * @param files Workspace path-to-source map.
     * @returns Emitted JS outputs keyed by workspace path.
     */
    emitFilesAsync(files: Readonly<Record<string, string>>): Promise<Record<string, ITsEmitOutput>>;
    /**
     * Terminates any backing compiler worker and rejects pending requests.
     */
    dispose(): void;
}

let CachedTsCompilerPromise: Promise<typeof import("typescript")> | null = null;

async function LoadInProcessTsCompilerAsync(): Promise<typeof import("typescript")> {
    if (!CachedTsCompilerPromise) {
        // eslint-disable-next-line github/no-then
        CachedTsCompilerPromise = import("monaco-editor/languages/features/typescript/lib/typescriptServices").then(
            (m) => m.typescript,
            (err) => {
                CachedTsCompilerPromise = null;
                throw err;
            }
        );
    }
    return await CachedTsCompilerPromise;
}

/**
 * Creates a lightweight off-main-thread TypeScript compiler client for Playground
 * execution. Uses a dedicated module worker without Monaco's global `.d.ts`
 * declarations, falling back to in-process compilation in non-worker environments
 * (such as Node unit tests or restricted CSP iframes).
 *
 * @returns A disposable TypeScript compiler client.
 */
export function CreateTsCompilerClient(): ITsCompilerClient {
    let worker: Worker | null = null;
    let workerUnavailable = typeof Worker === "undefined";
    let nextId = 0;
    let disposed = false;
    const pending = new Map<number, { resolve: (outputs: Record<string, ITsEmitOutput>) => void; reject: (error: Error) => void }>();

    const rejectAll = (error: Error) => {
        for (const req of pending.values()) {
            req.reject(error);
        }
        pending.clear();
    };

    const tearDownWorker = (error?: Error) => {
        if (worker) {
            worker.terminate();
            worker = null;
        }
        if (error) {
            rejectAll(error);
        }
    };

    const ensureWorker = (): Worker | null => {
        if (disposed || workerUnavailable) {
            return null;
        }
        if (!worker) {
            try {
                worker = new Worker(new URL("./tsCompiler.worker.ts", import.meta.url), { type: "module" });
            } catch (error) {
                workerUnavailable = true;
                Logger.Warn(`Failed to start TypeScript compiler worker, falling back to in-process emit: ${error instanceof Error ? error.message : String(error)}`);
                return null;
            }
            worker.onmessage = (event: MessageEvent<IEmitResponse>) => {
                const req = pending.get(event.data.id);
                if (!req) {
                    return;
                }
                pending.delete(event.data.id);
                if (event.data.error) {
                    req.reject(new Error(event.data.error));
                } else if (event.data.outputs) {
                    req.resolve(event.data.outputs);
                } else {
                    req.reject(new Error("TypeScript compiler worker returned no output."));
                }
            };
            worker.onerror = (event) => {
                tearDownWorker(new Error(event.message || "TypeScript compiler worker failed."));
            };
            worker.onmessageerror = () => {
                tearDownWorker(new Error("TypeScript compiler worker returned an unreadable message."));
            };
        }
        return worker;
    };

    return {
        async emitFilesAsync(files: Readonly<Record<string, string>>): Promise<Record<string, ITsEmitOutput>> {
            if (disposed) {
                throw new Error("TypeScript compiler client was disposed.");
            }
            const activeWorker = ensureWorker();
            if (!activeWorker) {
                const ts = await LoadInProcessTsCompilerAsync();
                if (disposed) {
                    throw new Error("TypeScript compiler client was disposed.");
                }
                return EmitTypeScriptFiles(ts, files);
            }
            const id = ++nextId;
            return await new Promise<Record<string, ITsEmitOutput>>((resolve, reject) => {
                pending.set(id, { resolve, reject });
                try {
                    activeWorker.postMessage({ id, files });
                } catch (error) {
                    pending.delete(id);
                    reject(error instanceof Error ? error : new Error(String(error)));
                }
            });
        },
        dispose() {
            disposed = true;
            tearDownWorker(new Error("TypeScript compiler client was disposed."));
        },
    };
}
