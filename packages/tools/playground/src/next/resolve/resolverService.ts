import { type IDisposable } from "core/index";
import { init, parse } from "es-module-lexer";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";

import {
    ResolverServiceIdentity,
    type DeepReadonly,
    type IExecutionSnapshot,
    type IPlaygroundDocument,
    type IResolutionSnapshot,
    type IResolverService,
    type IRunError,
} from "../contracts";
import { CreateClassicSnapshot } from "../runtime/adapters/classic/classicSnapshot";
import { ResolveDependenciesAsync, ResolveTypingPinsAsync, type IResolutionOptions, type PackageVersionResolver } from "./resolutionPolicy";
import { CreateWorkerCompiler, type IModuleCompiler } from "./workerCompiler";

const HistoricalAssetBaseUrl = "https://playground.babylonjs.com/";

const ResolvePackageVersionAsync: PackageVersionResolver = async (packageName, signal) => {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, { credentials: "omit", signal });
    if (!response.ok) {
        throw new Error(`Unable to resolve '${packageName}' (${response.status} ${response.statusText}).`);
    }
    const metadata = (await response.json()) as { version?: unknown };
    if (typeof metadata.version !== "string") {
        throw new Error(`Registry metadata for '${packageName}' did not contain a version.`);
    }
    return metadata.version;
};

function RunError(phase: "compile" | "resolve", error: unknown): IRunError {
    const detail = error as Partial<IRunError> | null | undefined;
    return {
        phase,
        message: typeof detail?.message === "string" ? detail.message : String(error),
        file: typeof detail?.file === "string" ? detail.file : undefined,
        line: typeof detail?.line === "number" ? detail.line : undefined,
        column: typeof detail?.column === "number" ? detail.column : undefined,
        stack: error instanceof Error ? error.stack : undefined,
    };
}

export class ResolverService implements IResolverService, IDisposable {
    // The import map object survives source edits but is replaced when another document is opened.
    private readonly _packageVersions = new WeakMap<IPlaygroundDocument["imports"], Map<string, Promise<string>>>();

    public constructor(
        private readonly _compiler: IModuleCompiler = CreateWorkerCompiler(),
        private readonly _resolvePackageVersion: PackageVersionResolver = ResolvePackageVersionAsync,
        private readonly _options: Readonly<IResolutionOptions> = {}
    ) {}

    public async createSnapshotAsync(document: DeepReadonly<IPlaygroundDocument>, signal?: AbortSignal): Promise<IExecutionSnapshot> {
        let compiled;
        try {
            signal?.throwIfAborted();
            compiled = await this._compiler.compileAsync(document.files, signal);
            signal?.throwIfAborted();
            if (!Object.prototype.hasOwnProperty.call(compiled.modules, document.entry)) {
                throw { message: `Playground entry '${document.entry}' did not compile to an executable module.`, file: document.entry };
            }
        } catch (error) {
            throw RunError("compile", error);
        }

        if (document.runtime === "classic") {
            await init;
            const [imports, exports] = parse(compiled.modules[document.entry], document.entry);
            if (Object.keys(compiled.modules).length !== 1 || imports.some(({ d }) => d < 0) || exports.length > 0) {
                throw RunError("compile", {
                    message:
                        "Classic Playground execution does not support module imports or exports yet. For a saved legacy snippet, use the Classic link to open its saved revision. Local edits stay in the preview.",
                    file: document.entry,
                });
            }
            const snapshot = CreateClassicSnapshot(document, compiled.modules[document.entry]);
            if (imports.some(({ d }) => d >= 0)) {
                snapshot.hasUnverifiedImports = true;
            }
            return snapshot;
        }

        try {
            const resolvePackageVersion = document.runtime === "esm-module" ? this._getDocumentVersionResolver(document.imports) : this._resolvePackageVersion;
            const resolved = await ResolveDependenciesAsync(document, compiled.modules, resolvePackageVersion, this._options, signal);
            signal?.throwIfAborted();
            return {
                runtime: document.runtime,
                backend: document.backend,
                framework: { ...document.framework },
                entry: document.entry,
                modules: compiled.modules,
                sourceMaps: compiled.sourceMaps,
                importMap: resolved.importMap,
                resolution: resolved.resolution,
                assetBase: new URL(document.assetBase ?? HistoricalAssetBaseUrl, globalThis.location?.href ?? HistoricalAssetBaseUrl).href,
            };
        } catch (error) {
            throw RunError("resolve", error);
        }
    }

    public dispose(): void {
        this._compiler.dispose();
    }

    /**
     * Resolves editor pins from authored imports, including imports erased during compilation.
     * @param document The generic ESM document.
     * @param signal Cancels the pending resolution.
     * @returns The package pins the editor can use.
     */
    public async resolveTypingPinsAsync(document: DeepReadonly<IPlaygroundDocument>, signal?: AbortSignal): Promise<IResolutionSnapshot> {
        const compiler = this._compiler;
        if (!compiler.readSourceImportsAsync) {
            throw new Error("The Playground compiler does not support authored imports.");
        }
        const readImportsAsync = compiler.readSourceImportsAsync.bind(compiler, document.files, signal);
        const imports = await readImportsAsync();
        return await ResolveTypingPinsAsync(document, imports, this._getDocumentVersionResolver(document.imports), async () => await readImportsAsync(true), signal);
    }

    /**
     * Reads declaration references in the compiler worker.
     * @param source The declaration file contents.
     * @param signal Cancels the pending worker request.
     * @returns The local declaration references found in the file.
     */
    public async readDeclarationReferencesAsync(source: string, signal?: AbortSignal): Promise<readonly string[]> {
        if (!this._compiler.readDeclarationReferencesAsync) {
            throw new Error("The Playground compiler does not support declaration references.");
        }
        return await this._compiler.readDeclarationReferencesAsync(source, signal);
    }

    private _getDocumentVersionResolver(imports: Readonly<IPlaygroundDocument["imports"]>): PackageVersionResolver {
        const versions = this._packageVersions.get(imports) ?? new Map<string, Promise<string>>();
        this._packageVersions.set(imports, versions);
        return async (name, signal) => {
            signal?.throwIfAborted();
            let version = versions.get(name);
            if (!version) {
                const lookupAsync = async () => {
                    try {
                        return await this._resolvePackageVersion(name, AbortSignal.timeout(10_000));
                    } catch (error) {
                        versions.delete(name);
                        throw error;
                    }
                };
                version = lookupAsync();
                versions.set(name, version);
            }
            if (!signal) {
                return await version;
            }
            let abort: (() => void) | undefined;
            const aborted = new Promise<never>((_, reject) => {
                abort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
                signal.addEventListener("abort", abort, { once: true });
            });
            try {
                return await Promise.race([version, aborted]);
            } finally {
                if (abort) {
                    signal.removeEventListener("abort", abort);
                }
            }
        };
    }
}

export const ResolverServiceDefinition: ServiceDefinition<[IResolverService], []> = {
    friendlyName: "Playground Resolver Service",
    produces: [ResolverServiceIdentity],
    factory: () => new ResolverService(),
};
