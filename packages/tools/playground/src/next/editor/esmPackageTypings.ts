import { Logger } from "core/Misc/logger";

import { type IResolutionSnapshot } from "../contracts/document";
import { type IResolverService } from "../contracts/services";
import { CreateThirdPartyCdnUrl, IsReplayablePackagePin, PackageNameFromSpecifier } from "../resolve/resolutionPolicy";

const DeclarationExtension = /\.d\.(?:ts|mts|cts)$/;
const PackageSpecifier = /^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*$/;

function AsRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function GetTypesCondition(value: unknown): string | undefined {
    const conditions = AsRecord(value);
    if (!conditions) {
        return undefined;
    }
    if (typeof conditions.types === "string") {
        return conditions.types;
    }
    for (const condition of ["browser", "import", "default"]) {
        const types = GetTypesCondition(conditions[condition]);
        if (types !== undefined) {
            return types;
        }
    }
    return undefined;
}

function GetEntry(metadata: Record<string, unknown> | undefined, subpath: string): string | undefined {
    if (!metadata) {
        return undefined;
    }
    const exports = AsRecord(metadata.exports);
    const key = `.${subpath}`;
    const hasExactExport = exports !== undefined && Object.prototype.hasOwnProperty.call(exports, key);
    const exact = hasExactExport ? GetTypesCondition(exports[key]) : key === "." ? GetTypesCondition(exports) : undefined;
    if (exact !== undefined) {
        return exact;
    }
    if (key === ".") {
        return typeof metadata.types === "string" ? metadata.types : typeof metadata.typings === "string" ? metadata.typings : undefined;
    }
    if (hasExactExport) {
        return undefined;
    }
    const patterns = Object.keys(exports ?? {}).filter((pattern) => pattern.startsWith("./") && pattern.split("*").length === 2);
    for (const pattern of patterns.sort((left, right) => right.indexOf("*") - left.indexOf("*") || right.length - left.length)) {
        const [prefix, suffix] = pattern.split("*");
        if (key.startsWith(prefix) && key.endsWith(suffix) && key.length > prefix.length + suffix.length) {
            return GetTypesCondition(exports?.[pattern])?.replaceAll("*", key.slice(prefix.length, key.length - suffix.length));
        }
    }
    return undefined;
}

function ResolveDeclarationPath(path: string, from: URL, packageBase: URL): URL | undefined {
    const url = URL.canParse(path, from) ? new URL(path, from) : undefined;
    if (url?.href.startsWith(packageBase.href) && !url.search && !url.hash && !/%2f|%5c/i.test(url.pathname)) {
        return url;
    }
    return undefined;
}

function GetReferencePaths(reference: string): string[] {
    if (DeclarationExtension.test(reference)) {
        return [reference];
    }
    if (/\.[mc]js$/.test(reference)) {
        return [reference.replace(/\.([mc])js$/, ".d.$1ts")];
    }
    if (/\.jsx?$/.test(reference)) {
        return [reference.replace(/\.jsx?$/, ".d.ts")];
    }
    return [`${reference}.d.ts`, `${reference.replace(/\/$/, "")}/index.d.ts`];
}

type DeclarationFile = { readonly uri: string; readonly content: string };
type ReadDeclarationReferences = NonNullable<IResolverService["readDeclarationReferencesAsync"]>;

class PinnedPackageTypings {
    private readonly _metadata: Promise<Record<string, unknown> | undefined>;
    private readonly _files = new Map<string, Promise<DeclarationFile | undefined>>();
    private readonly _entries = new Map<string, Promise<readonly DeclarationFile[]>>();

    public constructor(
        private readonly _base: URL,
        private readonly _readReferencesAsync: ReadDeclarationReferences
    ) {
        this._metadata = this._readAsync(new URL("package.json", _base), async (response) => AsRecord(await response.json()));
    }

    /**
     * @param subpath The imported path relative to the package name.
     * @returns The entry declaration followed by its local dependencies.
     */
    public async getAsync(subpath: string): Promise<readonly DeclarationFile[]> {
        const cached = this._entries.get(subpath);
        if (cached) {
            return await cached;
        }
        const entry = this._loadAsync(subpath);
        this._entries.set(subpath, entry);
        return await entry;
    }

    private async _loadAsync(subpath: string): Promise<readonly DeclarationFile[]> {
        const path = GetEntry(await this._metadata, subpath);
        const entry = path && ResolveDeclarationPath(path, this._base, this._base);
        if (!entry || !DeclarationExtension.test(entry.pathname)) {
            return [];
        }
        const root = await this._getFileAsync(entry);
        if (!root) {
            return [];
        }

        const declarations = new Map([[root.uri, root]]);
        const visitAsync = async (url: URL, file: DeclarationFile): Promise<void> => {
            const references = await this._readReferencesAsync(file.content);
            await Promise.all(
                references.map(async (referencePath) => {
                    for (const path of GetReferencePaths(referencePath)) {
                        const reference = ResolveDeclarationPath(path, url, this._base);
                        if (!reference) {
                            return;
                        }
                        // Match Node module resolution: prefer a declaration file to a directory index.
                        // eslint-disable-next-line no-await-in-loop
                        const file = await this._getFileAsync(reference);
                        if (file) {
                            if (!declarations.has(file.uri)) {
                                declarations.set(file.uri, file);
                                // eslint-disable-next-line no-await-in-loop
                                await visitAsync(reference, file);
                            }
                            return;
                        }
                    }
                })
            );
        };
        await visitAsync(entry, root);
        return [...declarations.values()];
    }

    private async _getFileAsync(url: URL): Promise<DeclarationFile | undefined> {
        let file = this._files.get(url.href);
        if (!file) {
            file = this._readAsync(url, async (response) => ({ uri: `file:///playground-next/packages${url.pathname}`, content: await response.text() }));
            this._files.set(url.href, file);
        }
        return await file;
    }

    private async _readAsync<T>(url: URL, readAsync: (response: Response) => Promise<T>): Promise<T | undefined> {
        try {
            const response = await fetch(url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10_000) });
            if (response.ok) {
                return await readAsync(response);
            }
            if (response.status !== 404) {
                Logger.Warn(`Playground IntelliSense could not load ${url.href} (${response.status}).`);
            }
        } catch (error) {
            Logger.Warn(`Playground IntelliSense could not load ${url.href}: ${error instanceof Error ? error.message : String(error)}`);
        }
        return undefined;
    }
}

/** Selects and caches declarations for immutable package pins produced by the generic ESM resolver. */
export class EsmPackageTypings {
    private readonly _packages = new Map<string, PinnedPackageTypings>();

    /**
     * Selects only canonical pins, never authored overrides or arbitrary URLs.
     * @param resolution The active execution resolution.
     * @returns The pins in stable order for deduplicating editor updates.
     */
    public static Select(resolution: Readonly<IResolutionSnapshot>) {
        return Object.entries(resolution.dependencies)
            .flatMap(([specifier, dependency]) =>
                PackageSpecifier.test(specifier) && IsReplayablePackagePin(specifier, dependency) ? [{ specifier, version: dependency.version }] : []
            )
            .sort((left, right) => left.specifier.localeCompare(right.specifier));
    }

    /**
     * Gets the declaration files and maps bare imports to their exact pinned entry.
     * @param pins The selected pins for the active document.
     * @param readReferencesAsync Reads local declaration references in the compiler worker.
     * @returns The Monaco paths and extra libraries for those pins.
     */
    public async loadAsync(
        pins: ReturnType<typeof EsmPackageTypings.Select>,
        readReferencesAsync: ReadDeclarationReferences
    ): Promise<{ paths: Record<string, string[]>; libraries: readonly DeclarationFile[] }> {
        const entries = await Promise.all(
            pins.map(async ({ specifier, version }) => {
                const name = PackageNameFromSpecifier(specifier);
                const base = `${CreateThirdPartyCdnUrl(name, version)}/`;
                let typings = this._packages.get(base);
                if (!typings) {
                    typings = new PinnedPackageTypings(new URL(base), readReferencesAsync);
                    this._packages.set(base, typings);
                }
                return { specifier, files: await typings.getAsync(specifier.slice(name.length)) };
            })
        );
        const paths: Record<string, string[]> = Object.create(null);
        const libraries = new Map<string, DeclarationFile>();
        const untyped: string[] = [];
        for (const { specifier, files } of entries) {
            const [root] = files;
            if (root) {
                paths[specifier] = [root.uri];
                for (const file of files) {
                    libraries.set(file.uri, file);
                }
            } else {
                untyped.push(`declare module ${JSON.stringify(specifier)};`);
            }
        }
        if (untyped.length) {
            const uri = "file:///playground-next/packages/untyped.d.ts";
            libraries.set(uri, { uri, content: untyped.join("\n") });
        }
        return { paths, libraries: [...libraries.values()] };
    }
}
