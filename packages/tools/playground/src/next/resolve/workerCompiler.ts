interface ICompileResult {
    modules: Record<string, string>;
    sourceMaps: Record<string, string>;
}

interface ICompileResponse extends Partial<ICompileResult> {
    id: number;
    error?: { message: string; file?: string; line?: number; column?: number };
}

export interface IModuleCompiler {
    compileAsync(files: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ICompileResult>;
    dispose(): void;
}

/**
 * Creates the TypeScript compiler worker used by the resolver service.
 * @returns A disposable compiler client.
 */
export function CreateWorkerCompiler(): IModuleCompiler {
    const worker = new Worker(new URL("./compiler.worker.ts", import.meta.url), { type: "module" });
    let nextId = 0;
    let failure: Error | undefined;
    const pending = new Map<number, { resolve: (result: ICompileResult) => void; reject: (error: unknown) => void }>();

    const stop = (error: Error) => {
        if (failure) {
            return;
        }
        failure = error;
        worker.terminate();
        for (const request of pending.values()) {
            request.reject(error);
        }
        pending.clear();
    };

    worker.onmessage = (event: MessageEvent<ICompileResponse>) => {
        const request = pending.get(event.data.id);
        if (!request) {
            return;
        }
        pending.delete(event.data.id);
        const { error, modules, sourceMaps } = event.data;
        if (error) {
            request.reject(Object.assign(new Error(error.message), error));
        } else if (modules && sourceMaps) {
            request.resolve({ modules, sourceMaps });
        } else {
            request.reject(new Error("Resolver compiler worker did not return compiled modules and source maps."));
        }
    };
    worker.onerror = (event) => {
        stop(new Error(event.message || "Resolver compiler worker failed."));
    };

    return {
        compileAsync: async (files, signal) => {
            signal?.throwIfAborted();
            if (failure) {
                throw failure;
            }
            const id = ++nextId;
            return await new Promise<ICompileResult>((resolve, reject) => {
                const abort = () => {
                    pending.delete(id);
                    reject(signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
                };
                signal?.addEventListener("abort", abort, { once: true });
                const request = {
                    resolve: (result) => {
                        signal?.removeEventListener("abort", abort);
                        resolve(result);
                    },
                    reject: (error) => {
                        signal?.removeEventListener("abort", abort);
                        reject(error instanceof Error ? error : new Error(String(error)));
                    },
                } satisfies { resolve: (result: ICompileResult) => void; reject: (error: unknown) => void };
                pending.set(id, request);
                try {
                    worker.postMessage({ id, files });
                } catch (error) {
                    pending.delete(id);
                    request.reject(error);
                }
            });
        },
        dispose: () => {
            stop(new Error("Resolver compiler was disposed."));
        },
    };
}
