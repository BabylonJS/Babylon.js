import { Logger } from "core/Misc/logger";
import { init, parse } from "es-module-lexer";

import { type DeepReadonly, type IFrameworkPin, type IPlaygroundDocument, type IResolutionSnapshot, type IResolvedDependency } from "../contracts";
import { CreateFrameworkShimUrl, LoadFrameworkManifestAsync } from "./frameworkManifest";
import { IsRelativeImport, ResolveLocalSpecifier } from "./localModules";

/** Current resolver policy. Increment when generated URLs or pinning rules change. */
export const ResolutionPolicyVersion = 3;

const EsmCdnBase = "https://esm.sh/";
const PackageSpecifier = /^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*$/;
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

/**
 * @param specifier The authored import.
 * @returns Whether it names an npm package or package subpath for IntelliSense.
 */
export function IsBarePackageSpecifier(specifier: string): boolean {
    return PackageSpecifier.test(specifier) && !specifier.split("/").some((part) => part === "." || part === "..");
}

/**
 * @internal
 * @param specifier The bare package import, optionally with a subpath.
 * @returns The package name including its scope, if any.
 */
export function PackageNameFromSpecifier(specifier: string): string {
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

interface IFrameworkDelivery {
    baseUrl: string;
    version?: string;
    immutable: boolean;
}

function FrameworkBaseUrl(framework: Readonly<IFrameworkPin>, options: Readonly<IResolutionOptions>): IFrameworkDelivery {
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

/**
 * @internal
 * @param specifier The bare package import.
 * @param version The exact package version.
 * @returns The package or subpath URL on the ESM CDN.
 */
export function CreateThirdPartyCdnUrl(specifier: string, version: string): string {
    const packageName = PackageNameFromSpecifier(specifier);
    const subpath = PackageSubpath(specifier, packageName);
    return `${EsmCdnBase}${packageName}@${version}${subpath}`;
}

/**
 * Checks whether a saved dependency can supply an exact npm version for replay.
 * @param specifier The dependency map key.
 * @param dependency The saved dependency.
 * @returns Whether the dependency is a canonical immutable package pin.
 */
export function IsReplayablePackagePin(specifier: string, dependency: IResolvedDependency): dependency is IResolvedDependency & { version: string } {
    const { immutable, version, url } = dependency;
    return immutable && !IsAbsoluteUrl(specifier) && !!version && ExactVersion.test(version) && url === CreateThirdPartyCdnUrl(specifier, version);
}

function AssertCompatibleBabylonMapping(specifier: string, url: URL, framework: IFrameworkDelivery, frameworkBundle?: string): void {
    const packagePath = url.pathname.match(/(?:^|\/)(@babylonjs\/[^/@]+)(?:@([^/]+))?(?:\/|$)/);
    const urlBundle = (packagePath && FrameworkBundleNames.get(packagePath[1])) || [...FrameworkBundleNames.values()].find((file) => url.pathname.endsWith(`/${file}`));
    const bundle = frameworkBundle ?? urlBundle;
    if (!bundle) {
        return;
    }
    const urlVersion = (url.hostname === "cdn.babylonjs.com" && url.pathname.match(/^\/v([^/]+)\//)?.[1]) || packagePath?.[2];
    if (framework.version && urlVersion && urlVersion !== framework.version) {
        throw new Error(`Mixed Babylon.js core versions are not supported: framework ${framework.version}, but '${specifier}' maps to ${urlVersion}.`);
    }
    if (url.href !== ParseImportUrl(specifier, framework.baseUrl + bundle).href) {
        throw new Error(`Import '${specifier}' must use the pinned Babylon.js bundle '${bundle}' to preserve one framework instance.`);
    }
}

function SavedPackageVersions(document: DeepReadonly<IPlaygroundDocument>, specifiers: ReadonlySet<string>) {
    const active = new Map<string, Set<string>>();
    const unused = new Map<string, Set<string>>();
    for (const [specifier, dependency] of Object.entries(document.resolution?.dependencies ?? {})) {
        if (!IsReplayablePackagePin(specifier, dependency)) {
            continue;
        }
        const packageName = PackageNameFromSpecifier(specifier);
        const versions = specifiers.has(specifier) && !Object.prototype.hasOwnProperty.call(document.imports, specifier) ? active : unused;
        const saved = versions.get(packageName) ?? new Set<string>();
        saved.add(dependency.version);
        versions.set(packageName, saved);
    }
    return { active, unused };
}

async function ResolvePackagePinAsync(
    specifier: string,
    saved: ReturnType<typeof SavedPackageVersions>,
    resolvePackageVersion: PackageVersionResolver,
    signal?: AbortSignal
): Promise<IResolvedDependency> {
    const packageName = PackageNameFromSpecifier(specifier);
    const versions = saved.active.get(packageName);
    if (versions && versions.size > 1) {
        throw new Error(`Conflicting saved versions for '${packageName}': ${[...versions].sort().join(", ")}.`);
    }
    const fallback = saved.unused.get(packageName);
    const version = versions ? [...versions][0] : fallback?.size === 1 ? [...fallback][0] : await resolvePackageVersion(packageName, signal);
    if (!ExactVersion.test(version)) {
        throw new Error(`Unable to resolve '${packageName}' to an exact npm version.`);
    }
    if (!versions) {
        saved.active.set(packageName, new Set([version]));
    }
    return { specifier, version, url: CreateThirdPartyCdnUrl(specifier, version), immutable: true };
}

/**
 * Resolves authored package imports independently of local compilation and runtime validation.
 * @param document Document whose saved pins and overrides apply.
 * @param imports Specifiers collected from authored files.
 * @param resolvePackageVersion Resolves an npm package to an exact version.
 * @param readRuntimeImportsAsync Reads imports that survive TypeScript emit if saved pins disagree.
 * @param signal Optional cancellation signal.
 * @returns Canonical package pins for the editor.
 */
export async function ResolveTypingPinsAsync(
    document: DeepReadonly<IPlaygroundDocument>,
    imports: readonly string[],
    resolvePackageVersion: PackageVersionResolver,
    readRuntimeImportsAsync: () => Promise<readonly string[]>,
    signal?: AbortSignal
): Promise<IResolutionSnapshot> {
    const specifiers = new Set(
        imports.filter(
            (specifier) =>
                IsBarePackageSpecifier(specifier) && !NodeBuiltins.has(PackageNameFromSpecifier(specifier)) && !Object.prototype.hasOwnProperty.call(document.imports, specifier)
        )
    );
    const saved = SavedPackageVersions(document, specifiers);
    let runtimePackages: Set<string> | undefined;
    let runtimeSaved: ReturnType<typeof SavedPackageVersions> | undefined;
    if ([...saved.active].some(([name, versions]) => new Set([...versions, ...(saved.unused.get(name) ?? [])]).size > 1)) {
        const runtimeImports = new Set((await readRuntimeImportsAsync()).filter((specifier) => !Object.prototype.hasOwnProperty.call(document.imports, specifier)));
        runtimePackages = new Set([...runtimeImports].map(PackageNameFromSpecifier));
        runtimeSaved = SavedPackageVersions(document, runtimeImports);
    }
    const dependencies: Record<string, IResolvedDependency> = Object.create(null);
    const failed = new Set<string>();
    for (const specifier of specifiers) {
        signal?.throwIfAborted();
        const packageName = PackageNameFromSpecifier(specifier);
        if (failed.has(packageName)) {
            continue;
        }
        try {
            // Match the runtime resolver's sequential registry lookup.
            // eslint-disable-next-line no-await-in-loop
            dependencies[specifier] = await ResolvePackagePinAsync(
                specifier,
                runtimeSaved && runtimePackages?.has(packageName) ? runtimeSaved : saved,
                resolvePackageVersion,
                signal
            );
        } catch (error) {
            signal?.throwIfAborted();
            failed.add(packageName);
            Logger.Warn(`Playground IntelliSense could not resolve '${packageName}': ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return { policyVersion: ResolutionPolicyVersion, dependencies };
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
                if (!ResolveLocalSpecifier(path, specifier, (candidate) => Object.prototype.hasOwnProperty.call(modules, candidate))) {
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
    if (framework) {
        // The adapter creates the engine and loads Inspector lazily through the same import map as the snippet.
        specifiers.add("@babylonjs/core");
        specifiers.add("@babylonjs/inspector");
    }
    const saved = SavedPackageVersions(document, specifiers);
    let manifest: Awaited<ReturnType<typeof LoadFrameworkManifestAsync>> | undefined;

    for (const specifier of specifiers) {
        signal?.throwIfAborted();
        const packageName = PackageNameFromSpecifier(specifier);
        const frameworkBundle = FrameworkBundleNames.get(packageName);
        if (specifier.startsWith("node:") || NodeBuiltins.has(packageName)) {
            throw new Error(`Node builtin '${specifier}' is unavailable in the browser Playground.`);
        }

        const urlOverride = Object.prototype.hasOwnProperty.call(document.imports, specifier) ? ParseImportUrl(specifier, document.imports[specifier]) : undefined;
        if (urlOverride && framework) {
            AssertCompatibleBabylonMapping(specifier, urlOverride, framework, frameworkBundle);
        }
        if (framework && frameworkBundle) {
            if (specifier.endsWith("/")) {
                throw new Error(`Babylon.js import '${specifier}' must not end with '/'. Remove the trailing slash.`);
            }
            const bundleUrl = urlOverride?.href ?? new URL(frameworkBundle, framework.baseUrl).href;
            if (PackageSubpath(specifier, packageName)) {
                // eslint-disable-next-line no-await-in-loop
                manifest ??= await LoadFrameworkManifestAsync(new URL("manifest.json", framework.baseUrl).href, framework.immutable, signal);
                importMap[specifier] = CreateFrameworkShimUrl(manifest, packageName, specifier, bundleUrl);
            } else {
                importMap[specifier] = bundleUrl;
            }
            dependencies[specifier] = urlOverride
                ? { specifier, url: bundleUrl, immutable: false }
                : { specifier, url: bundleUrl, version: framework.version, immutable: framework.immutable };
            continue;
        }

        if (urlOverride) {
            importMap[specifier] = urlOverride.href;
            dependencies[specifier] = { specifier, url: urlOverride.href, immutable: false };
            continue;
        }

        if (IsAbsoluteUrl(specifier)) {
            const url = ParseImportUrl(specifier, specifier);
            if (framework) {
                AssertCompatibleBabylonMapping(specifier, url, framework);
            }
            dependencies[specifier] = { specifier, url: url.href, immutable: false };
            continue;
        }

        // Package resolutions are independent, but sequential lookup avoids bursting the registry for small snippets.
        // eslint-disable-next-line no-await-in-loop
        const pin = await ResolvePackagePinAsync(specifier, saved, resolvePackageVersion, signal);
        importMap[specifier] = pin.url;
        dependencies[specifier] = pin;
    }

    return {
        importMap,
        resolution: {
            policyVersion: ResolutionPolicyVersion,
            dependencies,
        },
    };
}
