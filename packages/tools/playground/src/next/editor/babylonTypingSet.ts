import { GetPackageNamespace, GetPackageNamespaceOverrides } from "@dev/build-tools/dist/packageNamespaceMapping";

import { type IFrameworkPin, type RuntimeProfile } from "../contracts/document";

const DeclarationPaths = [
    "babylon.d.ts",
    "gui/babylon.gui.d.ts",
    "loaders/babylonjs.loaders.d.ts",
    "materialsLibrary/babylonjs.materials.d.ts",
    "nodeEditor/babylon.nodeEditor.d.ts",
    "postProcessesLibrary/babylonjs.postProcess.d.ts",
    "proceduralTexturesLibrary/babylonjs.proceduralTextures.d.ts",
    "serializers/babylonjs.serializers.d.ts",
    "inspector/babylon.inspector.d.ts",
    "inspector/babylon.inspector-v2.d.ts",
    "accessibility/babylon.accessibility.d.ts",
    "addons/babylonjs.addons.d.ts",
    "glTF2Interface/babylon.glTF2Interface.d.ts",
] as const;

const BabylonPackages = [
    ["@babylonjs/core", "core", "babylon.esm.js"],
    ["@babylonjs/gui", "gui", "babylon.gui.esm.js"],
    ["@babylonjs/loaders", "loaders", "babylonjs.loaders.esm.js"],
    ["@babylonjs/materials", "materials", "babylonjs.materials.esm.js"],
    ["@babylonjs/node-editor", "node-editor", "babylon.nodeEditor.js"],
    ["@babylonjs/post-processes", "post-processes", "babylonjs.postProcess.esm.js"],
    ["@babylonjs/procedural-textures", "procedural-textures", "babylonjs.proceduralTextures.esm.js"],
    ["@babylonjs/serializers", "serializers", "babylonjs.serializers.esm.js"],
    ["@babylonjs/inspector", "inspector", "babylon.inspector-v2.esm.js"],
    ["@babylonjs/accessibility", "accessibility", "babylon.accessibility.js"],
    ["@babylonjs/addons", "addons", "babylonjs.addons.esm.js"],
    ["babylonjs-gltf2interface", "babylonjs-gltf2interface", "babylon.glTF2Interface.js"],
] as const;

const ClassicGlobals = "declare var engine: BABYLON.Engine;\ndeclare var canvas: HTMLCanvasElement;";

/** Browser assets and ambient declarations for one runtime and framework pin. */
export interface IBabylonTypingSet {
    /** Identifies equivalent typing sets across edits. */
    readonly key: string;
    /** URLs of the framework's published declaration files. */
    readonly declarationUrls: readonly string[];
    /** Globals or package adapters for the active runtime. */
    readonly runtimeDeclarations: string;
    /** Whether declarations are expected from the local development CDN. */
    readonly local: boolean;
}

function GetFrameworkBaseUrl(framework: Readonly<IFrameworkPin>, localCdnPort: number, localHostname: string): string | undefined {
    switch (framework.channel) {
        case "stable":
            return framework.version ? `https://cdn.babylonjs.com/v${encodeURIComponent(framework.version)}` : undefined;
        case "preview":
            return "https://preview.babylonjs.com";
        case "snapshot":
            return framework.snapshot ? `https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/${framework.snapshot.split("/").map(encodeURIComponent).join("/")}` : undefined;
        case "local":
            return `//${localHostname}:${localCdnPort}`;
    }
}

function NormalizeModuleSpecifier(specifier: string): string {
    return specifier
        .replace(/\.js$/, "")
        .replace(/\/index$/, "")
        .replace(/\.pure$/, "");
}

function GetModuleSpecifierVariants(specifier: string): readonly string[] {
    const normalized = NormalizeModuleSpecifier(specifier);
    return [normalized, `${normalized}.js`, `${normalized}/index`, `${normalized}/index.js`, `${normalized}.pure`, `${normalized}.pure.js`];
}

function IsKnownBabylonMapping(bundleName: string, mapping: string, baseUrl: string): boolean {
    const normalizedMapping = baseUrl.startsWith("//") ? mapping.replace(/^https?:/, "") : mapping;
    return normalizedMapping === `${baseUrl}/${bundleName}` || normalizedMapping === `${baseUrl}/esm/${bundleName}`;
}

function GetExcludedModuleSpecifiers(runtime: RuntimeProfile, imports: Readonly<Record<string, string>>, baseUrl: string): readonly string[] {
    if (runtime !== "classic") {
        return [];
    }
    return Object.entries(imports)
        .filter(([specifier, mapping]) =>
            BabylonPackages.some(
                ([packageName, , bundleName]) =>
                    (specifier === packageName || (specifier.startsWith(`${packageName}/`) && !specifier.endsWith("/") && !specifier.includes("*"))) &&
                    !IsKnownBabylonMapping(bundleName, mapping, baseUrl)
            )
        )
        .map(([specifier]) => specifier)
        .sort();
}

function CreateTypingKey(runtime: RuntimeProfile, baseUrl: string, excludedModuleSpecifiers: readonly string[]): string {
    return JSON.stringify([runtime, baseUrl, excludedModuleSpecifiers]);
}

/**
 * Returns the cache key for an effective Babylon typing pin without allocating its declaration set.
 * @param runtime - The document's runtime profile.
 * @param framework - The document's framework pin.
 * @param imports - Explicit document import mappings.
 * @param localCdnPort - The paired local CDN port.
 * @param localHostname - The development page hostname.
 * @returns The effective typing key, or undefined when Babylon typings do not apply.
 */
export function GetBabylonTypingSetKey(
    runtime: RuntimeProfile,
    framework: Readonly<IFrameworkPin>,
    imports: Readonly<Record<string, string>> = {},
    localCdnPort = 1337,
    localHostname = "localhost"
): string | undefined {
    const baseUrl = GetFrameworkBaseUrl(framework, localCdnPort, localHostname);
    if (runtime === "esm-module" || baseUrl === undefined) {
        return undefined;
    }
    return CreateTypingKey(runtime, baseUrl, GetExcludedModuleSpecifiers(runtime, imports, baseUrl));
}

function GetModuleNamespace(packageName: string, devPackageName: Parameters<typeof GetPackageNamespace>[0], specifier: string): string {
    const normalizedSpecifier = NormalizeModuleSpecifier(specifier);
    const packagePath = normalizedSpecifier === packageName ? undefined : normalizedSpecifier.slice(packageName.length + 1);
    return GetPackageNamespace(devPackageName, packagePath);
}

function CreateModuleDeclarations(excludedModuleSpecifiers: readonly string[]): string {
    const excluded = new Set(excludedModuleSpecifiers);
    const declarations = BabylonPackages.flatMap(([packageName, devPackageName]) => {
        const namespace = GetModuleNamespace(packageName, devPackageName, packageName);
        const packageDeclarations = [`declare module "${packageName}/*" { export = ${namespace}; }`];
        if (!excluded.has(packageName)) {
            packageDeclarations.unshift(`declare module "${packageName}" { export = ${namespace}; }`);
        }
        for (const override of GetPackageNamespaceOverrides(devPackageName)) {
            const specifier = `${packageName}/${override.path}`;
            if (override.prefix) {
                packageDeclarations.push(
                    `declare module "${specifier}${override.path.endsWith("/") ? "*" : "/*"}" { export = ${GetModuleNamespace(packageName, devPackageName, specifier)}; }`
                );
            } else {
                for (const variant of GetModuleSpecifierVariants(specifier)) {
                    if (!excluded.has(variant)) {
                        packageDeclarations.push(`declare module "${variant}" { export = ${GetModuleNamespace(packageName, devPackageName, variant)}; }`);
                    }
                }
            }
        }
        return packageDeclarations;
    });
    for (const specifier of excluded) {
        if (BabylonPackages.some(([packageName]) => specifier.startsWith(`${packageName}/`))) {
            declarations.push(`declare module ${JSON.stringify(specifier)} {}`);
        }
    }
    return declarations.join("\n");
}

/**
 * Selects declarations for the document's runtime and the same framework pin passed into resolution.
 * @param runtime - The document's runtime profile.
 * @param framework - The document's framework pin.
 * @param imports - Explicit document import mappings.
 * @param localCdnPort - The paired local CDN port.
 * @param localHostname - The development page hostname.
 * @returns The typing set, or undefined when Babylon typings do not apply.
 */
export function GetBabylonTypingSet(
    runtime: RuntimeProfile,
    framework: Readonly<IFrameworkPin>,
    imports: Readonly<Record<string, string>> = {},
    localCdnPort = 1337,
    localHostname = "localhost"
): IBabylonTypingSet | undefined {
    const baseUrl = GetFrameworkBaseUrl(framework, localCdnPort, localHostname);
    if (runtime === "esm-module" || baseUrl === undefined) {
        return undefined;
    }
    const excludedModuleSpecifiers = GetExcludedModuleSpecifiers(runtime, imports, baseUrl);
    const declarationUrls = DeclarationPaths.map((path) => `${baseUrl}/${path}`);
    declarationUrls.push("https://assets.babylonjs.com/generated/Assets.d.ts");
    return {
        key: CreateTypingKey(runtime, baseUrl, excludedModuleSpecifiers),
        declarationUrls,
        runtimeDeclarations: `${runtime === "classic" ? `${ClassicGlobals}\n` : ""}${CreateModuleDeclarations(excludedModuleSpecifiers)}`,
        local: framework.channel === "local",
    };
}
