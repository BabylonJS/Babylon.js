import { typescript } from "monaco-editor/languages/features/register.all";
import type * as monaco from "monaco-editor/esm/vs/editor/editor.api";

import { Logger } from "core/Misc/logger";

import { type DeepReadonly, type IFrameworkPin, type IPlaygroundDocument, type RuntimeProfile } from "../contracts/document";
import { type IResolverService } from "../contracts/services";
import { type IBabylonTypingSet, GetBabylonTypingSet, GetBabylonTypingSetKey } from "./babylonTypingSet";
import { EsmPackageTypings } from "./esmPackageTypings";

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
    private readonly _esmTypings = new EsmPackageTypings();
    private _esmDocumentGeneration: number | undefined;
    private _esmDocument: DeepReadonly<IPlaygroundDocument> | undefined;
    private _esmController: AbortController | undefined;
    private _esmTimer: ReturnType<typeof setTimeout> | undefined;
    private _esmKey: string | undefined;
    private _esmPending: { key: string; controller: AbortController } | undefined;
    private _abortController: AbortController | undefined;
    private _disposables: monaco.IDisposable[] = [];
    private _generation = 0;
    private _failedRequestKey: string | undefined;
    private _loadedKey: string | undefined;
    private _pendingRequestKey: string | undefined;
    private _selectionKey: string | undefined;
    private _selectionInputs:
        | {
              readonly framework: Readonly<IFrameworkPin>;
              readonly imports: Readonly<Record<string, string>>;
              readonly localCdnPort: number;
              readonly localHostname: string;
              readonly runtime: RuntimeProfile;
          }
        | undefined;

    /**
     * Configures the Monaco language workers for Playground snippets.
     * @param _setStatus - Reports a subtle typing availability status.
     */
    public constructor(private readonly _setStatus: (status: string | undefined) => void) {
        this._setCompilerOptions(CompilerOptions);
        typescript.typescriptDefaults.setDiagnosticsOptions(DiagnosticsOptions);
        typescript.javascriptDefaults.setDiagnosticsOptions(DiagnosticsOptions);
        typescript.typescriptDefaults.setEagerModelSync(true);
        typescript.javascriptDefaults.setEagerModelSync(true);
    }

    /**
     * Replaces the active libraries when the document's typing set changes.
     * @param document - The document whose runtime and dependency pins are active.
     * @param documentGeneration - Changes only when a document is reopened or replaced.
     * @param resolver - Provides the same execution pins used by Run and Save.
     */
    public update(document: DeepReadonly<IPlaygroundDocument>, documentGeneration: number, resolver?: IResolverService): void {
        if (document.runtime !== "esm-module") {
            this._clearEsm();
        }
        this._updateBabylon(document.runtime, document.framework, document.imports, documentGeneration);
        if (document.runtime !== "esm-module") {
            return;
        }
        if (documentGeneration !== this._esmDocumentGeneration) {
            this._clearEsm();
            this._esmDocumentGeneration = documentGeneration;
        }
        if (this._esmDocument === document || !resolver?.readDeclarationReferencesAsync || !resolver.resolveTypingPinsAsync) {
            return;
        }
        this._esmDocument = document;
        this._stopEsmRequest();
        const controller = new AbortController();
        this._esmController = controller;
        const readReferencesAsync = resolver.readDeclarationReferencesAsync.bind(resolver);
        const resolvePinsAsync = resolver.resolveTypingPinsAsync.bind(resolver);
        this._esmTimer = setTimeout(() => void this._loadEsmAsync(resolvePinsAsync, document, controller.signal, readReferencesAsync), 200);
    }

    private _updateBabylon(runtime: RuntimeProfile, framework: Readonly<IFrameworkPin>, imports: Readonly<Record<string, string>>, documentGeneration: number): void {
        const configuredCdnPort: unknown = Reflect.get(globalThis, "__CDN_PORT__");
        const localCdnPort = typeof configuredCdnPort === "number" ? configuredCdnPort : 1337;
        const localHostname = globalThis.location?.hostname || "localhost";
        const previousInputs = this._selectionInputs;
        const selectionChanged =
            previousInputs?.runtime !== runtime ||
            previousInputs.framework !== framework ||
            previousInputs.imports !== imports ||
            previousInputs.localCdnPort !== localCdnPort ||
            previousInputs.localHostname !== localHostname;
        const selectionKey = selectionChanged ? GetBabylonTypingSetKey(runtime, framework, imports, localCdnPort, localHostname) : this._selectionKey;
        if (selectionChanged) {
            this._selectionInputs = { runtime, framework, imports, localCdnPort, localHostname };
        }
        if (selectionKey !== this._selectionKey) {
            this._selectionKey = selectionKey;
            this._loadedKey = undefined;
            this._pendingRequestKey = undefined;
            this._failedRequestKey = undefined;
            this._abortController?.abort();
            this._disposeLibraries();
            this._setStatus(undefined);
        }
        if (!selectionKey) {
            return;
        }

        const requestKey = `${selectionKey}:${documentGeneration}`;
        if (this._loadedKey === selectionKey || this._pendingRequestKey === requestKey || this._failedRequestKey === requestKey) {
            return;
        }

        const typingSet = GetBabylonTypingSet(runtime, framework, imports, localCdnPort, localHostname)!;
        const generation = ++this._generation;
        this._abortController?.abort();
        const abortController = new AbortController();
        this._abortController = abortController;
        this._pendingRequestKey = requestKey;
        void this._loadAsync(typingSet, generation, requestKey, abortController.signal);
    }

    /** Cancels pending fetches and removes the registered declarations. */
    public dispose(): void {
        this._clearEsm();
        this._selectionInputs = undefined;
        this._selectionKey = undefined;
        this._loadedKey = undefined;
        this._pendingRequestKey = undefined;
        this._failedRequestKey = undefined;
        this._generation++;
        this._abortController?.abort();
        this._abortController = undefined;
        this._disposeLibraries();
        this._setStatus(undefined);
    }

    private async _loadEsmAsync(
        resolvePinsAsync: NonNullable<IResolverService["resolveTypingPinsAsync"]>,
        document: DeepReadonly<IPlaygroundDocument>,
        signal: AbortSignal,
        readReferencesAsync: NonNullable<IResolverService["readDeclarationReferencesAsync"]>
    ): Promise<void> {
        let resolution: Awaited<ReturnType<typeof resolvePinsAsync>>;
        try {
            resolution = await resolvePinsAsync(document, signal);
        } catch (error) {
            if (!signal.aborted) {
                Logger.Warn(`Playground IntelliSense could not resolve package pins: ${error instanceof Error ? error.message : String(error)}`);
            }
            return;
        }
        if (signal.aborted) {
            return;
        }

        const pins = EsmPackageTypings.Select(resolution);
        const key = JSON.stringify(pins);
        if (this._esmPending?.key === key) {
            return;
        }
        this._esmPending?.controller.abort();
        this._esmPending = undefined;
        if (key === this._esmKey) {
            return;
        }
        const pending = { key, controller: new AbortController() };
        this._esmPending = pending;
        const typingSignal = pending.controller.signal;
        try {
            const { paths, libraries, retry } = await this._esmTypings.loadAsync(pins, readReferencesAsync, typingSignal);
            if (typingSignal.aborted) {
                return;
            }
            this._disposeLibraries();
            this._setCompilerOptions({ ...CompilerOptions, paths });
            this._addLibraries(libraries);
            this._esmKey = retry ? undefined : key;
        } catch (error) {
            if (!typingSignal.aborted) {
                Logger.Warn(`Playground IntelliSense declarations could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
            }
        } finally {
            if (this._esmPending === pending) {
                this._esmPending = undefined;
            }
        }
    }

    private _stopEsmRequest(): void {
        clearTimeout(this._esmTimer);
        this._esmController?.abort();
    }

    private _clearEsm(): void {
        this._stopEsmRequest();
        this._esmPending?.controller.abort();
        this._esmPending = undefined;
        if (this._esmDocumentGeneration !== undefined) {
            this._disposeLibraries();
            this._setCompilerOptions(CompilerOptions);
            this._esmKey = undefined;
        }
        this._esmDocumentGeneration = undefined;
        this._esmDocument = undefined;
    }

    private _setCompilerOptions(options: typescript.CompilerOptions): void {
        typescript.typescriptDefaults.setCompilerOptions(options);
        typescript.javascriptDefaults.setCompilerOptions(options);
    }

    private _addLibraries(libraries: readonly { content: string; uri: string }[]): void {
        for (const { content, uri } of libraries) {
            this._disposables.push(typescript.typescriptDefaults.addExtraLib(content, uri), typescript.javascriptDefaults.addExtraLib(content, uri));
        }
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
                if (typingSet.local) {
                    this._setStatus("Local typings unavailable");
                }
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
                              uri: `file:///playground-next/babylon/${index}/${new URL(result.url, globalThis.location?.href ?? "http://localhost").pathname.split("/").pop()}`,
                          },
                      ]
                    : []
            );
            libraries.push({
                content: typingSet.runtimeDeclarations,
                uri: "file:///playground-next/babylon/runtime.d.ts",
            });
            this._addLibraries(libraries);
            this._loadedKey = typingSet.key;
            this._failedRequestKey = undefined;
            this._setStatus(undefined);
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
