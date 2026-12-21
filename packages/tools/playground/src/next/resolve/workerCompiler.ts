interface ICompileResult {
    modules: Record<string, string>;
    sourceMaps: Record<string, string>;
}

interface ICompileResponse extends Partial<ICompileResult> {
    id: number;
    references?: string[];
    error?: { message: string; file?: string; line?: number; column?: number };
}

type CompilerRequest = { kind: "compile" | "imports" | "runtime-imports"; files: Readonly<Record<string, string>> } | { kind: "declaration"; source: string };

export interface IModuleCompiler {
    compileAsync(files: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<ICompileResult>;
    readSourceImportsAsync?(files: Readonly<Record<string, string>>, signal?: AbortSignal, runtimeOnly?: boolean): Promise<readonly string[]>;
    readDeclarationReferencesAsync?(source: string, signal?: AbortSignal): Promise<readonly string[]>;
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
    const pending = new Map<number, { resolve: (result: ICompileResponse) => void; reject: (error: unknown) => void }>();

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
        const { error } = event.data;
        if (error) {
            request.reject(Object.assign(new Error(error.message), error));
        } else {
            request.resolve(event.data);
        }
    };
    worker.onerror = (event) => {
        stop(new Error(event.message || "Resolver compiler worker failed."));
    };

    const requestAsync = async (input: CompilerRequest, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        if (failure) {
            throw failure;
        }
        const id = ++nextId;
        return await new Promise<ICompileResponse>((resolve, reject) => {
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
            } satisfies { resolve: (result: ICompileResponse) => void; reject: (error: unknown) => void };
            pending.set(id, request);
            try {
                worker.postMessage({ id, ...input });
            } catch (error) {
                pending.delete(id);
                request.reject(error);
            }
        });
    };

    const readReferencesAsync = async (input: CompilerRequest, signal?: AbortSignal) => {
        const { references } = await requestAsync(input, signal);
        if (!references) {
            throw new Error("Resolver compiler worker did not return references.");
        }
        return references;
    };

    return {
        compileAsync: async (files, signal) => {
            const { modules, sourceMaps } = await requestAsync({ kind: "compile", files }, signal);
            if (!modules || !sourceMaps) {
                throw new Error("Resolver compiler worker did not return compiled modules and source maps.");
            }
            return { modules, sourceMaps };
        },
        readSourceImportsAsync: async (files, signal, runtimeOnly) => await readReferencesAsync({ kind: runtimeOnly ? "runtime-imports" : "imports", files }, signal),
        readDeclarationReferencesAsync: async (source, signal) => await readReferencesAsync({ kind: "declaration", source }, signal),
        dispose: () => {
            stop(new Error("Resolver compiler was disposed."));
        },
    };
}
