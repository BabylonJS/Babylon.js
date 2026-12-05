import { typescript } from "monaco-editor/languages/features/register.all";
import type * as monaco from "monaco-editor/esm/vs/editor/editor.api";

import { Logger } from "core/Misc/logger";

import { type IFrameworkPin, type RuntimeProfile } from "../contracts/document";
import { type IBabylonTypingSet, GetBabylonTypingSet, LocalTypingsWarning } from "./babylonTypingSet";

const CompilerOptions = {
    allowJs: true,
    allowNonTsExtensions: true,
    allowSyntheticDefaultImports: true,
    allowUmdGlobalAccess: true,
    checkJs: true,
    esModuleInterop: true,
    lib: ["es2020", "dom", "dom.iterable"],
    module: typescript.ModuleKind.ESNext,
    moduleResolution: typescript.ModuleResolutionKind.NodeJs,
    noEmit: true,
    skipLibCheck: true,
    target: typescript.ScriptTarget.ESNext,
} satisfies typescript.CompilerOptions;

const DiagnosticsOptions = {
    noSemanticValidation: false,
    noSuggestionDiagnostics: false,
    noSyntaxValidation: false,
} satisfies typescript.DiagnosticsOptions;

/** Owns Monaco's JavaScript and TypeScript declarations for the active Playground document. */
export class BabylonTypeEnvironment {
    private _abortController: AbortController | undefined;
    private _disposables: monaco.IDisposable[] = [];
    private _generation = 0;
    private _failedRequestKey: string | undefined;
    private _loadedKey: string | undefined;
    private _pendingRequestKey: string | undefined;
    private _selectionKey: string | undefined;

    /** Configures the Monaco language workers for Playground snippets. */
    public constructor() {
        typescript.typescriptDefaults.setCompilerOptions(CompilerOptions);
        typescript.javascriptDefaults.setCompilerOptions(CompilerOptions);
        typescript.typescriptDefaults.setDiagnosticsOptions(DiagnosticsOptions);
        typescript.javascriptDefaults.setDiagnosticsOptions(DiagnosticsOptions);
        typescript.typescriptDefaults.setEagerModelSync(true);
        typescript.javascriptDefaults.setEagerModelSync(true);
    }

    /**
     * Replaces the active libraries when a document's runtime or framework changes.
     * @param runtime - The active runtime profile.
     * @param framework - The framework pin used by the document.
     * @param documentGeneration - Changes only when a document is reopened or replaced.
     */
    public update(runtime: RuntimeProfile, framework: Readonly<IFrameworkPin>, documentGeneration: number): void {
        const typingSet = GetBabylonTypingSet(runtime, framework);
        const selectionKey = typingSet?.key ?? `${runtime}:${framework.channel}:${framework.version ?? ""}:${framework.snapshot ?? ""}`;
        if (selectionKey !== this._selectionKey) {
            this._selectionKey = selectionKey;
            this._loadedKey = undefined;
            this._pendingRequestKey = undefined;
            this._failedRequestKey = undefined;
            this._abortController?.abort();
            this._disposeLibraries();
        }
        if (!typingSet) {
            if (runtime !== "esm-module" && framework.channel === "local" && this._failedRequestKey !== selectionKey) {
                Logger.Warn(LocalTypingsWarning);
                this._failedRequestKey = selectionKey;
            }
            return;
        }

        const requestKey = `${typingSet.key}:${documentGeneration}`;
        if (this._loadedKey === typingSet.key || this._pendingRequestKey === requestKey || this._failedRequestKey === requestKey) {
            return;
        }

        const generation = ++this._generation;
        this._abortController?.abort();
        const abortController = new AbortController();
        this._abortController = abortController;
        this._pendingRequestKey = requestKey;
        void this._loadAsync(typingSet, generation, requestKey, abortController.signal);
    }

    /** Cancels pending fetches and removes the registered declarations. */
    public dispose(): void {
        this._selectionKey = undefined;
        this._loadedKey = undefined;
        this._pendingRequestKey = undefined;
        this._failedRequestKey = undefined;
        this._generation++;
        this._abortController?.abort();
        this._abortController = undefined;
        this._disposeLibraries();
    }

    private async _loadAsync(typingSet: Readonly<IBabylonTypingSet>, generation: number, requestKey: string, signal: AbortSignal): Promise<void> {
        try {
            const results = await Promise.all(
                typingSet.declarationUrls.map(async (url) => {
                    try {
                        const response = await fetch(url, { signal });
                        if (!response.ok) {
                            return { error: `${url} (${response.status})`, url };
                        }
                        return { content: await response.text(), url };
                    } catch (error) {
                        if (signal.aborted) {
                            throw error;
                        }
                        return { error: `${url} (${error instanceof Error ? error.message : String(error)})`, url };
                    }
                })
            );
            if (signal.aborted || generation !== this._generation) {
                return;
            }

            const failures = results.flatMap((result) => (result.error === undefined ? [] : [result.error]));
            if (results[0].content === undefined) {
                this._failedRequestKey = requestKey;
                Logger.Warn(`Babylon.js IntelliSense core declarations could not be loaded: ${results[0].error}`);
                return;
            }
            if (failures.length) {
                Logger.Warn(`Some Babylon.js IntelliSense declarations could not be loaded: ${failures.join(", ")}`);
            }
            const libraries = results.flatMap((result, index) =>
                result.content !== undefined
                    ? [
                          {
                              content: result.content,
                              uri: `file:///playground-next/babylon/${index}/${new URL(result.url).pathname.split("/").pop()}`,
                          },
                      ]
                    : []
            );
            libraries.push({
                content: typingSet.runtimeDeclarations,
                uri: "file:///playground-next/babylon/runtime.d.ts",
            });
            for (const { content, uri } of libraries) {
                this._disposables.push(typescript.typescriptDefaults.addExtraLib(content, uri), typescript.javascriptDefaults.addExtraLib(content, uri));
            }
            this._loadedKey = typingSet.key;
            this._failedRequestKey = undefined;
        } catch (error) {
            if (!signal.aborted) {
                this._failedRequestKey = requestKey;
                Logger.Warn(`Babylon.js IntelliSense declarations could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
            }
        } finally {
            if (this._pendingRequestKey === requestKey) {
                this._pendingRequestKey = undefined;
            }
        }
    }

    private _disposeLibraries(): void {
        for (const disposable of this._disposables) {
            disposable.dispose();
        }
        this._disposables = [];
    }
}
