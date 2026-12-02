type FrameworkManifest = ReadonlyMap<string, Record<string, unknown>>;
const Manifests = new Map<string, FrameworkManifest>();

function IsRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ParseFrameworkManifest(data: unknown): FrameworkManifest {
    if (!IsRecord(data) || data.schemaVersion !== 1) {
        throw new Error("Unsupported Babylon.js bundle manifest schema; expected schemaVersion 1.");
    }
    if (!Array.isArray(data.bundles)) {
        throw new Error("Invalid Babylon.js bundle manifest: expected a list of bundles.");
    }

    const packages = new Map<string, Record<string, unknown>>();
    for (const bundle of data.bundles) {
        if (!IsRecord(bundle) || typeof bundle.packageName !== "string" || packages.has(bundle.packageName) || !IsRecord(bundle.subpathExports)) {
            throw new Error("Invalid Babylon.js bundle manifest: expected one subpath export table per package.");
        }
        packages.set(bundle.packageName, bundle.subpathExports);
    }
    return packages;
}

/**
 * Loads the bundle manifest, revalidating mutable builds on each resolution.
 * @param url Manifest URL for the selected framework build.
 * @param immutable Whether the build is pinned to an immutable version.
 * @param signal Optional cancellation signal.
 * @returns The parsed manifest.
 */
export async function LoadFrameworkManifestAsync(url: string, immutable: boolean, signal?: AbortSignal): Promise<FrameworkManifest> {
    signal?.throwIfAborted();
    const cached = immutable ? Manifests.get(url) : undefined;
    if (cached) {
        return cached;
    }
    try {
        const response = await fetch(url, { cache: immutable ? "default" : "no-cache", credentials: "omit", signal });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const manifest = ParseFrameworkManifest(await response.json());
        signal?.throwIfAborted();
        if (immutable) {
            Manifests.set(url, manifest);
        }
        return manifest;
    } catch (error) {
        signal?.throwIfAborted();
        throw new Error(`Unable to load Babylon.js bundle manifest at '${url}': ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
}

/**
 * Creates a module that exposes the public exports of one framework subpath.
 * @param manifest Manifest for the selected framework build.
 * @param packageName Package the snippet imports.
 * @param specifier Deep import as authored in the snippet.
 * @param bundleUrl Canonical URL of the shared package bundle.
 * @returns A module URL that the isolated runner can import.
 */
export function CreateFrameworkShimUrl(manifest: FrameworkManifest, packageName: string, specifier: string, bundleUrl: string): string {
    const table = manifest.get(packageName);
    if (!table) {
        throw new Error(`Babylon.js bundle manifest does not describe '${packageName}'.`);
    }
    const path = specifier.slice(packageName.length + 1).replace(/\.js$/, "");
    if (!Object.prototype.hasOwnProperty.call(table, path)) {
        throw new Error(`Unresolved Babylon.js deep import '${specifier}' in the pinned bundle manifest.`);
    }
    const exports = table[path];
    if (!IsRecord(exports)) {
        throw new Error(`Invalid Babylon.js bundle manifest: expected exports for '${specifier}'.`);
    }
    const bindings = Object.entries(exports).map(([name, alias]) => {
        if (typeof alias !== "string") {
            throw new Error(`Invalid Babylon.js bundle manifest: expected an export name for '${name}' from '${specifier}'.`);
        }
        return `${JSON.stringify(alias)} as ${JSON.stringify(name)}`;
    });
    // Unlike a host-created blob URL, a data URL can cross into the isolated runner.
    return `data:text/javascript,${encodeURIComponent(`export { ${bindings.join(", ")} } from ${JSON.stringify(bundleUrl)};`)}`;
}
