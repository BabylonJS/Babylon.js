import { init, parse } from "es-module-lexer";

import { type DeepReadonly, type IFrameworkPin, type IPlaygroundDocument, type IResolutionSnapshot, type IResolvedDependency } from "../contracts";

/** Current resolver policy. Increment when generated URLs or pinning rules change. */
export const ResolutionPolicyVersion = 1;

const EsmCdnBase = "https://esm.sh/";
const ExactVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/;
const FrameworkBundleNames = new Map<string, string>([
    ["@babylonjs/addons", "babylonjs.addons.esm.js"],
    ["@babylonjs/core", "babylon.esm.js"],
    ["@babylonjs/gui", "babylon.gui.esm.js"],
    ["@babylonjs/inspector", "babylon.inspector-v2.esm.js"],
    ["@babylonjs/loaders", "babylonjs.loaders.esm.js"],
    ["@babylonjs/materials", "babylonjs.materials.esm.js"],
    ["@babylonjs/post-processes", "babylonjs.postProcess.esm.js"],
    ["@babylonjs/procedural-textures", "babylonjs.proceduralTextures.esm.js"],
    ["@babylonjs/serializers", "babylonjs.serializers.esm.js"],
]);
const NodeBuiltins = new Set([
    "assert",
    "async_hooks",
    "buffer",
    "child_process",
    "cluster",
    "console",
    "constants",
    "crypto",
    "dgram",
    "diagnostics_channel",
    "dns",
    "domain",
    "events",
    "fs",
    "http",
    "http2",
    "https",
    "inspector",
    "module",
    "net",
    "os",
    "path",
    "perf_hooks",
    "process",
    "punycode",
    "querystring",
    "readline",
    "repl",
    "stream",
    "string_decoder",
    "sys",
    "timers",
    "tls",
    "trace_events",
    "tty",
    "url",
    "util",
    "v8",
    "vm",
    "wasi",
    "worker_threads",
    "zlib",
]);

export interface IResolutionResult {
    importMap: Record<string, string>;
    resolution: IResolutionSnapshot;
}

export interface IResolutionOptions {
    /** Base served by the local bundle prototype. */
    localFrameworkBaseUrl?: string;
}

export type PackageVersionResolver = (packageName: string, signal?: AbortSignal) => Promise<string>;

function PackageNameFromSpecifier(specifier: string): string {
    if (specifier.startsWith("@")) {
        return specifier.split("/").slice(0, 2).join("/");
    }
    return specifier.split("/")[0];
}

function PackageSubpath(specifier: string, packageName: string): string {
    return specifier.slice(packageName.length);
}

function IsAbsoluteUrl(specifier: string): boolean {
    return /^(?:https?:|data:|blob:)/i.test(specifier);
}

function ParseImportUrl(specifier: string, value: string): URL {
    if (IsAbsoluteUrl(value)) {
        try {
            return new URL(value);
        } catch {
            // Report the originating import instead of the URL constructor's generic error.
        }
    }
    throw new Error(`Import '${specifier}' must resolve to a valid absolute browser URL; got '${value}'.`);
}

function IsRelativeImport(specifier: string): boolean {
    return specifier.startsWith("./") || specifier.startsWith("../");
}

function ResolveLocalPath(fromPath: string, specifier: string, files: Readonly<Record<string, string>>): string | undefined {
    const parts = fromPath.split("/");
    parts.pop();
    for (const part of specifier.split("/")) {
        if (!part || part === ".") {
            continue;
        }
        if (part === "..") {
            if (!parts.length) {
                return undefined;
            }
            parts.pop();
        } else {
            parts.push(part);
        }
    }
    const path = parts.join("/");
    return [path, `${path}.ts`, `${path}.tsx`, `${path}.js`, `${path}.jsx`, `${path}/index.ts`, `${path}/index.tsx`, `${path}/index.js`].find((candidate) =>
        Object.prototype.hasOwnProperty.call(files, candidate)
    );
}

function FrameworkBaseUrl(framework: Readonly<IFrameworkPin>, options: Readonly<IResolutionOptions>): { baseUrl: string; version?: string; immutable: boolean } {
    switch (framework.channel) {
        case "stable":
            if (!framework.version || !ExactVersion.test(framework.version)) {
                throw new Error("Stable Babylon.js ESM resolution requires an exact framework version.");
            }
            return { baseUrl: `https://cdn.babylonjs.com/v${framework.version}/esm/`, version: framework.version, immutable: true };
        case "preview":
            return { baseUrl: "https://preview.babylonjs.com/esm/", immutable: false };
        case "snapshot":
            if (!framework.snapshot) {
                throw new Error("Snapshot Babylon.js ESM resolution requires a snapshot reference.");
            }
            if (framework.snapshot.split("/").some((segment) => segment === "..") || !/^[A-Za-z0-9._/-]+$/.test(framework.snapshot)) {
                throw new Error(`Invalid snapshot reference '${framework.snapshot}'.`);
            }
            return {
                baseUrl: `https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/${framework.snapshot.replace(/^\/+/, "")}/esm/`,
                immutable: false,
            };
        case "local": {
            const hostname = typeof location === "undefined" ? "127.0.0.1" : location.hostname;
            const baseUrl = options.localFrameworkBaseUrl ?? `http://${hostname}:1374/esm/`;
            return { baseUrl: baseUrl.replace(/\/*$/, "/"), immutable: false };
        }
    }
}

function CreateThirdPartyCdnUrl(specifier: string, version: string): string {
    const packageName = PackageNameFromSpecifier(specifier);
    const subpath = PackageSubpath(specifier, packageName);
    return `${EsmCdnBase}${packageName}@${version}${subpath}`;
}

function AssertCompatibleBabylonMapping(specifier: string, mappedUrl: string, version: string): void {
    const url = new URL(mappedUrl);
    const match = url.hostname === "cdn.babylonjs.com" ? url.pathname.match(/^\/v([^/]+)\//) : url.pathname.match(/@babylonjs\/[^/@]+@([^/]+)/);
    if (match && match[1] !== version) {
        throw new Error(`Mixed Babylon.js core versions are not supported: framework ${version}, but '${specifier}' maps to ${match[1]}.`);
    }
}

async function CollectImports(modules: Readonly<Record<string, string>>): Promise<Set<string>> {
    await init;
    const imports = new Set<string>();
    for (const [path, source] of Object.entries(modules)) {
        const [entries] = parse(source);
        for (const entry of entries) {
            if (!entry.n) {
                if (entry.d >= 0) {
                    throw new Error(`Dynamic import expressions in '${path}' must use a string literal.`);
                }
                continue;
            }
            const specifier = entry.n;
            if (specifier.startsWith("/")) {
                throw new Error(`Nonportable local import '${specifier}' in '${path}'. Use a relative path.`);
            }
            if (IsRelativeImport(specifier)) {
                if (!ResolveLocalPath(path, specifier, modules)) {
                    throw new Error(`Unresolved local import '${specifier}' in '${path}'.`);
                }
                continue;
            }
            imports.add(specifier);
        }
    }
    return imports;
}

/**
 * Resolves compiled modules to exact, browser-loadable dependency URLs.
 * @param document Document whose dependency policy is applied.
 * @param modules Compiled modules to inspect.
 * @param resolvePackageVersion Resolves an npm package to an exact version.
 * @param options Resolver configuration.
 * @param signal Optional cancellation signal.
 * @returns The import map and captured resolution snapshot.
 */
export async function ResolveDependenciesAsync(
    document: DeepReadonly<IPlaygroundDocument>,
    modules: Readonly<Record<string, string>>,
    resolvePackageVersion: PackageVersionResolver,
    options: Readonly<IResolutionOptions> = {},
    signal?: AbortSignal
): Promise<IResolutionResult> {
    const specifiers = await CollectImports(modules);
    const importMap: Record<string, string> = Object.create(null);
    const dependencies: Record<string, IResolvedDependency> = Object.create(null);
    const framework = document.runtime === "babylon-esm" ? FrameworkBaseUrl(document.framework, options) : undefined;

    for (const specifier of specifiers) {
        const packageName = PackageNameFromSpecifier(specifier);
        const frameworkBundle = FrameworkBundleNames.get(packageName);
        if (specifier.startsWith("node:") || NodeBuiltins.has(packageName)) {
            throw new Error(`Node builtin '${specifier}' is unavailable in the browser Playground.`);
        }

        if (Object.prototype.hasOwnProperty.call(document.imports, specifier)) {
            const explicitMapping = document.imports[specifier];
            ParseImportUrl(specifier, explicitMapping);
            if (frameworkBundle && framework?.version) {
                AssertCompatibleBabylonMapping(specifier, explicitMapping, framework.version);
            }
            importMap[specifier] = explicitMapping;
            dependencies[specifier] = { specifier, url: explicitMapping, immutable: false };
            continue;
        }

        if (IsAbsoluteUrl(specifier)) {
            ParseImportUrl(specifier, specifier);
            dependencies[specifier] = { specifier, url: specifier, immutable: false };
            continue;
        }

        if (frameworkBundle && framework) {
            const url = framework.baseUrl + frameworkBundle;
            importMap[specifier] = url;
            dependencies[specifier] = {
                specifier,
                version: framework.version,
                url,
                immutable: framework.immutable,
            };
            continue;
        }

        const pinned = document.resolution?.dependencies[specifier];
        if (pinned?.immutable && pinned.version && ExactVersion.test(pinned.version) && pinned.url === CreateThirdPartyCdnUrl(specifier, pinned.version)) {
            importMap[specifier] = pinned.url;
            dependencies[specifier] = { ...pinned };
            continue;
        }

        // Package resolutions are independent, but sequential lookup avoids bursting the registry for small snippets.
        // eslint-disable-next-line no-await-in-loop
        const version = await resolvePackageVersion(packageName, signal);
        if (!ExactVersion.test(version)) {
            throw new Error(`Unable to resolve '${packageName}' to an exact npm version.`);
        }
        const url = CreateThirdPartyCdnUrl(specifier, version);
        importMap[specifier] = url;
        dependencies[specifier] = { specifier, version, url, immutable: true };
    }

    return {
        importMap,
        resolution: {
            policyVersion: ResolutionPolicyVersion,
            dependencies,
        },
    };
}
