import { typescript } from "monaco-editor/languages/features/register.all";
import type * as monaco from "monaco-editor/esm/vs/editor/editor.api";

import { Logger } from "core/Misc/logger";

import { type IFrameworkPin, type RuntimeProfile } from "../contracts/document";
import { type IBabylonTypingSet, GetBabylonTypingSet } from "./babylonTypingSet";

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
    private _key: string | undefined;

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
     */
    public update(runtime: RuntimeProfile, framework: Readonly<IFrameworkPin>): void {
        const typingSet = GetBabylonTypingSet(runtime, framework);
        if (typingSet?.key === this._key) {
            return;
        }

        this._key = typingSet?.key;
        const generation = ++this._generation;
        this._abortController?.abort();
        this._disposeLibraries();
        if (!typingSet) {
            return;
        }

        const abortController = new AbortController();
        this._abortController = abortController;
        void this._loadAsync(typingSet, generation, abortController.signal);
    }

    /** Cancels pending fetches and removes the registered declarations. */
    public dispose(): void {
        this._key = undefined;
        this._generation++;
        this._abortController?.abort();
        this._abortController = undefined;
        this._disposeLibraries();
    }

    private async _loadAsync(typingSet: Readonly<IBabylonTypingSet>, generation: number, signal: AbortSignal): Promise<void> {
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
        } catch (error) {
            if (!signal.aborted) {
                Logger.Warn(`Babylon.js IntelliSense declarations could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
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
