import { Logger } from "@dev/core";
import { EmitTypeScriptFiles, type ITsEmitOutput } from "./tsEmit";

interface IEmitResponse {
    type?: "ready" | "result";
    id?: number;
    outputs?: Record<string, ITsEmitOutput>;
    error?: string;
}

interface IPendingEmitRequest {
    id: number;
    files: Readonly<Record<string, string>>;
    signal?: AbortSignal;
    onAbort?: () => void;
    resolve: (outputs: Record<string, ITsEmitOutput>) => void;
    reject: (error: Error) => void;
}

/**
 * Client for off-main-thread TypeScript emit.
 */
export interface ITsCompilerClient {
    /**
     * Emits JS outputs for the provided TypeScript workspace files.
     *
     * @param files Workspace path-to-source map.
     * @param signal Optional abort signal to cancel compilation and recycle a stalled worker.
     * @returns Emitted JS outputs keyed by workspace path.
     */
    emitFilesAsync(files: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<Record<string, ITsEmitOutput>>;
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

function CreateAbortError(signal?: AbortSignal): Error {
    if (signal?.reason instanceof Error) {
        return signal.reason;
    }
    const err = new Error(typeof signal?.reason === "string" && signal.reason ? signal.reason : "TypeScript compilation was aborted.");
    err.name = "AbortError";
    return err;
}

/**
 * Creates a lightweight off-main-thread TypeScript compiler client for Playground
 * execution. Uses a dedicated module worker without Monaco's global `.d.ts`
 * declarations, falling back to in-process compilation in non-worker environments
 * or when worker startup fails (synchronously or asynchronously).
 *
 * @returns A disposable TypeScript compiler client.
 */
export function CreateTsCompilerClient(): ITsCompilerClient {
    let worker: Worker | null = null;
    let workerReady = false;
    let workerUnavailable = typeof Worker === "undefined";
    let nextId = 0;
    let disposed = false;
    const pending = new Map<number, IPendingEmitRequest>();

    const cleanupRequest = (req: IPendingEmitRequest) => {
        if (req.signal && req.onAbort) {
            req.signal.removeEventListener("abort", req.onAbort);
            req.onAbort = undefined;
        }
    };

    const runInProcessAsync = async (files: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<Record<string, ITsEmitOutput>> => {
        if (disposed) {
            throw new Error("TypeScript compiler client was disposed.");
        }
        if (signal?.aborted) {
            throw CreateAbortError(signal);
        }
        const ts = await LoadInProcessTsCompilerAsync();
        if (disposed) {
            throw new Error("TypeScript compiler client was disposed.");
        }
        if (signal?.aborted) {
            throw CreateAbortError(signal);
        }
        return EmitTypeScriptFiles(ts, files);
    };

    const terminateWorker = () => {
        if (worker) {
            worker.terminate();
            worker = null;
        }
        workerReady = false;
    };

    const rejectAll = (error: Error) => {
        const requests = Array.from(pending.values());
        pending.clear();
        for (const req of requests) {
            cleanupRequest(req);
            req.reject(error);
        }
    };

    const retryPendingInProcess = (reason: string) => {
        workerUnavailable = true;
        Logger.Warn(`TypeScript compiler worker failed during startup, falling back to in-process emit: ${reason}`);
        terminateWorker();

        const requests = Array.from(pending.values());
        pending.clear();
        for (const req of requests) {
            cleanupRequest(req);
            if (req.signal?.aborted) {
                req.reject(CreateAbortError(req.signal));
                continue;
            }
            // eslint-disable-next-line github/no-then
            runInProcessAsync(req.files, req.signal).then(req.resolve, (err) => {
                req.reject(err instanceof Error ? err : new Error(String(err)));
            });
        }
    };

    const handleWorkerFailure = (currentWorker: Worker, message: string) => {
        if (worker !== currentWorker) {
            return;
        }
        if (!workerReady) {
            retryPendingInProcess(message);
            return;
        }
        terminateWorker();
        rejectAll(new Error(message));
    };

    const ensureWorker = (): Worker | null => {
        if (disposed || workerUnavailable) {
            return null;
        }
        if (!worker) {
            let created: Worker;
            try {
                created = new Worker(new URL("./tsCompiler.worker.ts", import.meta.url), { type: "module" });
            } catch (error) {
                workerUnavailable = true;
                Logger.Warn(`Failed to start TypeScript compiler worker, falling back to in-process emit: ${error instanceof Error ? error.message : String(error)}`);
                return null;
            }
            worker = created;
            workerReady = false;

            created.onmessage = (event: MessageEvent<IEmitResponse>) => {
                if (worker !== created) {
                    return;
                }
                workerReady = true;
                if (event.data?.type === "ready") {
                    return;
                }
                const id = event.data?.id;
                if (id === undefined) {
                    return;
                }
                const req = pending.get(id);
                if (!req) {
                    return;
                }
                pending.delete(id);
                cleanupRequest(req);
                if (event.data.error) {
                    req.reject(new Error(event.data.error));
                } else if (event.data.outputs) {
                    req.resolve(event.data.outputs);
                } else {
                    req.reject(new Error("TypeScript compiler worker returned no output."));
                }
            };
            created.onerror = (event) => {
                handleWorkerFailure(created, event.message || "TypeScript compiler worker failed.");
            };
            created.onmessageerror = () => {
                handleWorkerFailure(created, "TypeScript compiler worker returned an unreadable message.");
            };
        }
        return worker;
    };

    const dispatchRequest = (req: IPendingEmitRequest) => {
        if (disposed) {
            cleanupRequest(req);
            req.reject(new Error("TypeScript compiler client was disposed."));
            return;
        }
        if (req.signal?.aborted) {
            cleanupRequest(req);
            req.reject(CreateAbortError(req.signal));
            return;
        }

        const activeWorker = ensureWorker();
        if (!activeWorker) {
            cleanupRequest(req);
            // eslint-disable-next-line github/no-then
            runInProcessAsync(req.files, req.signal).then(req.resolve, (err) => {
                req.reject(err instanceof Error ? err : new Error(String(err)));
            });
            return;
        }

        pending.set(req.id, req);
        try {
            activeWorker.postMessage({ id: req.id, files: req.files });
        } catch (error) {
            pending.delete(req.id);
            cleanupRequest(req);
            req.reject(error instanceof Error ? error : new Error(String(error)));
        }
    };

    const cancelRequestAndRecycleWorker = (req: IPendingEmitRequest) => {
        if (!pending.delete(req.id)) {
            return;
        }
        cleanupRequest(req);
        req.reject(CreateAbortError(req.signal));

        // Terminate the worker running the abandoned compile so subsequent runs do not
        // queue behind it, then safely re-dispatch any other still-active pending requests.
        const remaining = Array.from(pending.values());
        pending.clear();
        terminateWorker();

        for (const other of remaining) {
            dispatchRequest(other);
        }
    };

    return {
        async emitFilesAsync(files: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<Record<string, ITsEmitOutput>> {
            if (disposed) {
                throw new Error("TypeScript compiler client was disposed.");
            }
            if (signal?.aborted) {
                throw CreateAbortError(signal);
            }
            const activeWorker = ensureWorker();
            if (!activeWorker) {
                return await runInProcessAsync(files, signal);
            }
            const id = ++nextId;
            return await new Promise<Record<string, ITsEmitOutput>>((resolve, reject) => {
                const req: IPendingEmitRequest = { id, files, signal, resolve, reject };
                if (signal) {
                    req.onAbort = () => cancelRequestAndRecycleWorker(req);
                    signal.addEventListener("abort", req.onAbort, { once: true });
                }
                dispatchRequest(req);
            });
        },
        dispose() {
            disposed = true;
            terminateWorker();
            rejectAll(new Error("TypeScript compiler client was disposed."));
        },
    };
}
