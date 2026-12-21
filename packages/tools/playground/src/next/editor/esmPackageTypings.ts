import { Logger } from "core/Misc/logger";

import { type IResolutionSnapshot } from "../contracts/document";
import { type IResolverService } from "../contracts/services";
import { CreateThirdPartyCdnUrl, IsBarePackageSpecifier, IsReplayablePackagePin, PackageNameFromSpecifier } from "../resolve/resolutionPolicy";

const DeclarationExtension = /\.d\.(?:ts|mts|cts)$/;
const MaxConcurrentReads = 4;
const MaxPackageFiles = 128;
const MaxPackageBytes = 2 * 1024 * 1024;
const MaxCachedPackages = 8;
const FetchTimeoutMs = 10_000;

function AsRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function GetExportTarget(value: unknown): { runtime?: string; types?: string } {
    if (typeof value === "string") {
        return { runtime: value };
    }
    const conditions = AsRecord(value);
    if (!conditions) {
        return {};
    }
    const shared = GetExportTarget(conditions.types);
    const sharedTypes = shared.types ?? shared.runtime;
    let typesOnly: string | undefined;
    for (const condition of ["browser", "import", "default"]) {
        const branch = GetExportTarget(conditions[condition]);
        if (branch.runtime !== undefined) {
            return { runtime: branch.runtime, types: typesOnly ?? branch.types ?? sharedTypes };
        }
        typesOnly ??= branch.types;
    }
    return { types: sharedTypes ?? typesOnly };
}

function GetEntry(metadata: Record<string, unknown>, subpath: string): string | undefined {
    const exports = AsRecord(metadata.exports);
    const key = `.${subpath}`;
    const hasExactExport = exports !== undefined && Object.prototype.hasOwnProperty.call(exports, key);
    let target: unknown = hasExactExport ? exports[key] : key === "." ? metadata.exports : undefined;
    let wildcard: string | undefined;
    if (!hasExactExport && key !== ".") {
        const patterns = Object.keys(exports ?? {}).filter((pattern) => pattern.startsWith("./") && pattern.split("*").length === 2);
        for (const pattern of patterns.sort((left, right) => right.indexOf("*") - left.indexOf("*") || right.length - left.length)) {
            const [prefix, suffix] = pattern.split("*");
            if (key.startsWith(prefix) && key.endsWith(suffix) && key.length > prefix.length + suffix.length) {
                target = exports?.[pattern];
                wildcard = key.slice(prefix.length, key.length - suffix.length);
                break;
            }
        }
    }
    const expand = (path: string | undefined) => (wildcard === undefined ? path : path?.replaceAll("*", wildcard));
    const selected = GetExportTarget(target);
    const types = expand(selected.types);
    if (types !== undefined) {
        return types;
    }
    if (key === ".") {
        if (typeof metadata.types === "string") {
            return metadata.types;
        }
        if (typeof metadata.typings === "string") {
            return metadata.typings;
        }
    }
    const runtime = expand(selected.runtime);
    return runtime && (DeclarationExtension.test(runtime) ? runtime : GetDeclarationSibling(runtime));
}

function ResolveDeclarationPath(path: string, from: URL, packageBase: URL): URL | undefined {
    const url = URL.canParse(path, from) ? new URL(path, from) : undefined;
    if (url?.href.startsWith(packageBase.href) && !url.search && !url.hash && !/%2f|%5c/i.test(url.pathname)) {
        return url;
    }
    return undefined;
}

function GetDeclarationSibling(path: string): string | undefined {
    if (/\.[mc]js$/.test(path)) {
        return path.replace(/\.([mc])js$/, ".d.$1ts");
    }
    if (/\.jsx?$/.test(path)) {
        return path.replace(/\.jsx?$/, ".d.ts");
    }
    return undefined;
}

function GetReferencePaths(reference: string): string[] {
    // Monaco does not have the JSON sources or a JSON module configuration for these declarations.
    if (reference.endsWith(".json")) {
        return [];
    }
    const declaration = DeclarationExtension.test(reference) ? reference : GetDeclarationSibling(reference);
    return declaration ? [declaration] : [`${reference}.d.ts`, `${reference.replace(/\/$/, "")}/index.d.ts`];
}

type DeclarationFile = { readonly uri: string; readonly content: string };
type LoadedFile = { readonly content: string; readonly bytes: number; readonly metadata?: Record<string, unknown> };
type DeclarationJob = { readonly urls: URL[]; readonly subpaths: string[]; required: boolean; loaded: boolean };
type ReadDeclarationReferences = NonNullable<IResolverService["readDeclarationReferencesAsync"]>;

async function CancelBodyAsync(body: Pick<ReadableStream, "cancel"> | null): Promise<void> {
    try {
        await body?.cancel();
    } catch {
        // The response may already be aborted or errored. Preserve the original failure.
    }
}

class PackageBudgetExceeded extends Error {}

class PinnedPackageTypings {
    private readonly _cache = new Map<string, LoadedFile | null>();
    private _cachedBytes = 0;

    public constructor(private readonly _base: URL) {}

    /**
     * @param subpaths The imported paths relative to this package name.
     * @param readReferencesAsync Reads local declaration references in the compiler worker.
     * @param callerSignal Cancels the graph when the editor no longer needs it.
     * @returns The entry declarations and their shared graph, or no typings if the graph is incomplete or over budget.
     */
    public async loadAsync(subpaths: readonly string[], readReferencesAsync: ReadDeclarationReferences, callerSignal: AbortSignal) {
        const controller = new AbortController();
        const signal = AbortSignal.any([callerSignal, controller.signal]);
        const reads = new Map<string, Promise<LoadedFile | null>>();
        let bytes = 0;
        const consume = (size: number) => {
            signal.throwIfAborted();
            bytes += size;
            if (bytes > MaxPackageBytes) {
                throw new PackageBudgetExceeded();
            }
        };
        const readAsync = async (url: URL) => {
            signal.throwIfAborted();
            let read = reads.get(url.href);
            if (!read) {
                if (reads.size >= MaxPackageFiles) {
                    throw new PackageBudgetExceeded();
                }
                const cached = this._cache.get(url.href);
                if (cached !== undefined) {
                    consume(cached?.bytes ?? 0);
                    read = Promise.resolve(cached);
                } else {
                    read = this._fetchAsync(url, consume, signal);
                }
                reads.set(url.href, read);
            }
            return await read;
        };

        const paths = new Map<string, string>();
        const libraries = new Map<string, DeclarationFile>();
        const queued = new Map<string, DeclarationJob>();
        const jobs: DeclarationJob[] = [];
        let incomplete = false;
        const enqueue = (candidates: string[], from: URL, subpath?: string) => {
            const urls = candidates.flatMap((candidate) => {
                const url = ResolveDeclarationPath(candidate, from, this._base);
                return url && DeclarationExtension.test(url.pathname) ? [url] : [];
            });
            if (!urls.length) {
                incomplete ||= subpath === undefined;
                return;
            }
            const key = urls.map((url) => url.href).join("\n");
            let job = queued.get(key);
            if (!job) {
                // Bound queued probes as well as requests: a single barrel can declare a huge fan-out.
                if (queued.size >= MaxPackageFiles) {
                    throw new PackageBudgetExceeded();
                }
                job = { urls, subpaths: [], required: false, loaded: false };
                queued.set(key, job);
                jobs.push(job);
            }
            if (subpath !== undefined) {
                job.subpaths.push(subpath);
            } else {
                job.required = true;
            }
        };

        const visitAsync = async (job: DeclarationJob) => {
            for (const url of job.urls) {
                // Prefer a declaration sibling before probing a directory index.
                // eslint-disable-next-line no-await-in-loop
                const file = await readAsync(url);
                signal.throwIfAborted();
                if (file) {
                    job.loaded = true;
                    const uri = `file:///playground-next/packages${url.pathname}`;
                    for (const subpath of job.subpaths) {
                        paths.set(subpath, uri);
                    }
                    if (!libraries.has(uri)) {
                        libraries.set(uri, { uri, content: file.content });
                        // eslint-disable-next-line no-await-in-loop
                        const references = await readReferencesAsync(file.content, signal);
                        signal.throwIfAborted();
                        for (const reference of references) {
                            enqueue(GetReferencePaths(reference), url);
                        }
                    }
                    return;
                }
            }
        };

        try {
            const metadata = (await readAsync(new URL("package.json", this._base)))?.metadata;
            if (metadata) {
                for (const subpath of subpaths) {
                    const path = GetEntry(metadata, subpath);
                    if (path) {
                        enqueue([path], this._base, subpath);
                    }
                }
            }
            for (let cursor = 0; cursor < jobs.length;) {
                const batch = jobs.slice(cursor, cursor + MaxConcurrentReads);
                cursor += batch.length;
                const pending = batch.map(visitAsync);
                try {
                    // eslint-disable-next-line no-await-in-loop
                    await Promise.all(pending);
                } catch (error) {
                    controller.abort();
                    // eslint-disable-next-line no-await-in-loop
                    await Promise.allSettled(pending);
                    throw error;
                }
            }
            if (!incomplete && jobs.every(({ required, loaded }) => !required || loaded)) {
                return { paths, libraries };
            }
            return undefined;
        } catch (error) {
            if (error instanceof PackageBudgetExceeded) {
                return undefined;
            }
            throw error;
        }
    }

    private async _fetchAsync(url: URL, consume: (size: number) => void, signal: AbortSignal): Promise<LoadedFile | null> {
        const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(FetchTimeoutMs)]);
        const response = await fetch(url, { credentials: "omit", redirect: "error", signal: fetchSignal });
        fetchSignal.throwIfAborted();
        let file: LoadedFile | null = null;
        if (response.status === 404) {
            void CancelBodyAsync(response.body);
        } else {
            if (!response.ok || !response.body) {
                void CancelBodyAsync(response.body);
                throw new Error(`Could not load ${url.href} (${response.status}).`);
            }
            const decoder = new TextDecoder();
            let content = "";
            let bytes = 0;
            // Count decoded response bytes before retaining them, even without a Content-Length header.
            const reader = response.body.getReader();
            try {
                while (true) {
                    // eslint-disable-next-line no-await-in-loop
                    const { done, value } = await reader.read();
                    fetchSignal.throwIfAborted();
                    if (done) {
                        break;
                    }
                    consume(value.byteLength);
                    bytes += value.byteLength;
                    content += decoder.decode(value, { stream: true });
                }
            } catch (error) {
                void CancelBodyAsync(reader);
                throw error;
            } finally {
                reader.releaseLock();
            }
            content += decoder.decode();
            if (url.pathname === `${this._base.pathname}package.json`) {
                const metadata = AsRecord(JSON.parse(content));
                if (!metadata) {
                    throw new Error(`Invalid package metadata at ${url.href}.`);
                }
                file = { content: "", bytes, metadata };
            } else {
                file = { content, bytes };
            }
        }
        this._cache.set(url.href, file);
        this._cachedBytes += file?.bytes ?? 0;
        for (const [key, cached] of this._cache) {
            if (this._cache.size <= MaxPackageFiles && this._cachedBytes <= MaxPackageBytes) {
                break;
            }
            this._cache.delete(key);
            this._cachedBytes -= cached?.bytes ?? 0;
        }
        return file;
    }
}

/** Selects and caches declarations for immutable package pins produced by the generic ESM resolver. */
export class EsmPackageTypings {
    private readonly _packages = new Map<string, PinnedPackageTypings>();
    private _pending = Promise.resolve();

    /**
     * Selects only canonical pins, never authored overrides or arbitrary URLs.
     * @param resolution The active execution resolution.
     * @returns The pins in stable order for deduplicating editor updates.
     */
    public static Select(resolution: Readonly<IResolutionSnapshot>) {
        return Object.entries(resolution.dependencies)
            .flatMap(([specifier, dependency]) =>
                IsBarePackageSpecifier(specifier) && IsReplayablePackagePin(specifier, dependency) ? [{ specifier, version: dependency.version }] : []
            )
            .sort((left, right) => left.specifier.localeCompare(right.specifier));
    }

    /**
     * Gets the declaration files and maps bare imports to their exact pinned entry.
     * @param pins The selected pins for the active document.
     * @param readReferencesAsync Reads local declaration references in the compiler worker.
     * @param signal Cancels declaration reads when the typing selection changes.
     * @returns The Monaco paths and extra libraries, with a retry flag for transient failures.
     */
    public async loadAsync(
        pins: ReturnType<typeof EsmPackageTypings.Select>,
        readReferencesAsync: ReadDeclarationReferences,
        signal: AbortSignal
    ): Promise<{ paths: Record<string, string[]>; libraries: readonly DeclarationFile[]; retry: boolean }> {
        const previous = this._pending;
        let release: (() => void) | undefined;
        this._pending = new Promise<void>((resolve) => {
            release = resolve;
        });
        try {
            await previous;
            return await this._loadAsync(pins, readReferencesAsync, signal);
        } finally {
            release?.();
        }
    }

    private async _loadAsync(pins: ReturnType<typeof EsmPackageTypings.Select>, readReferencesAsync: ReadDeclarationReferences, signal: AbortSignal) {
        const packages = new Map<string, Map<string, string>>();
        for (const { specifier, version } of pins) {
            const name = PackageNameFromSpecifier(specifier);
            const base = `${CreateThirdPartyCdnUrl(name, version)}/`;
            let subpaths = packages.get(base);
            if (!subpaths) {
                subpaths = new Map<string, string>();
                packages.set(base, subpaths);
            }
            subpaths.set(specifier.slice(name.length), specifier);
        }
        const paths: Record<string, string[]> = Object.create(null);
        const libraries = new Map<string, DeclarationFile>();
        const untyped: string[] = [];
        let retry = false;
        signal.throwIfAborted();
        for (const [base, subpaths] of packages) {
            const typings = this._packages.get(base) ?? new PinnedPackageTypings(new URL(base));
            this._packages.delete(base);
            this._packages.set(base, typings);
            if (this._packages.size > MaxCachedPackages) {
                const oldest = this._packages.keys().next();
                if (!oldest.done) {
                    this._packages.delete(oldest.value);
                }
            }
            let result: Awaited<ReturnType<PinnedPackageTypings["loadAsync"]>>;
            try {
                // Process one package at a time so many imports cannot multiply the fetch concurrency.
                // eslint-disable-next-line no-await-in-loop
                result = await typings.loadAsync([...subpaths.keys()], readReferencesAsync, signal);
            } catch (error) {
                signal.throwIfAborted();
                retry = true;
                Logger.Warn(`Playground IntelliSense could not load declarations for ${base}: ${error instanceof Error ? error.message : String(error)}`);
            }
            for (const [subpath, specifier] of subpaths) {
                const uri = result?.paths.get(subpath);
                if (uri) {
                    paths[specifier] = [uri];
                } else {
                    untyped.push(`declare module ${JSON.stringify(specifier)};`);
                }
            }
            for (const [uri, file] of result?.libraries ?? []) {
                libraries.set(uri, file);
            }
        }
        signal.throwIfAborted();
        if (untyped.length) {
            const uri = "file:///playground-next/packages/untyped.d.ts";
            libraries.set(uri, { uri, content: untyped.join("\n") });
        }
        return { paths, libraries: [...libraries.values()], retry };
    }
}
