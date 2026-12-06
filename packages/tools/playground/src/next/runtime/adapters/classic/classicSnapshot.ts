import { type DeepReadonly, type IExecutionSnapshot, type IFrameworkPin, type IPlaygroundDocument, type IResolvedDependency } from "../../../contracts";

const StableVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SnapshotRoot = "https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/";
const HistoricalAssetBaseUrl = "https://playground.babylonjs.com/";
const FrameworkScripts = [
    "babylon.js",
    "gui/babylon.gui.min.js",
    "addons/babylonjs.addons.min.js",
    "materialsLibrary/babylonjs.materials.min.js",
    "proceduralTexturesLibrary/babylonjs.proceduralTextures.min.js",
    "postProcessesLibrary/babylonjs.postProcess.min.js",
    "loaders/babylonjs.loaders.min.js",
    "serializers/babylonjs.serializers.min.js",
    "accessibility/babylon.accessibility.js",
] as const;
const RuntimeScripts = [
    { pattern: /\b(?:Ammo|AmmoJSPlugin)\b/, url: "https://cdn.babylonjs.com/ammo.js" },
    { pattern: /\b(?:HavokPhysics|HavokPlugin)\b/, url: "https://cdn.babylonjs.com/havok/HavokPhysics_umd.js" },
    { pattern: /\b(?:Recast|RecastJSPlugin)\b/, url: "https://cdn.babylonjs.com/recast.js" },
    { pattern: /\b(?:CANNON|CannonJSPlugin)\b|\.enablePhysics\s*\(|\bSceneLoader\b[\s\S]*?["'`][^"'`]*\.babylon(?:[?#][^"'`]*)?["'`]/, url: "https://cdn.babylonjs.com/cannon.js" },
    { pattern: /\b(?:OIMO|OimoJSPlugin)\b/, url: "https://cdn.babylonjs.com/Oimo.js" },
    { pattern: /\bearcut\b|\b(?:PolygonMeshBuilder|CreatePolygon|ExtrudePolygon|CreateText)\b/, url: "https://cdn.babylonjs.com/earcut.min.js" },
    { pattern: /\bAssets\b/, url: "https://assets.babylonjs.com/generated/Assets.js" },
] as const;

export interface IClassicRuntimeSnapshot {
    source: string;
    scripts: string[];
    scriptBaseUrl: string;
    assetBaseUrl: string;
}

function FrameworkBase(framework: DeepReadonly<IFrameworkPin>): { url: string; immutable: boolean } {
    const currentLocation = globalThis.location ?? new URL("https://playground.babylonjs.com/");
    switch (framework.channel) {
        case "stable":
            if (!framework.version || !StableVersion.test(framework.version)) {
                throw new Error("Stable Babylon.js classic resolution requires an exact framework version.");
            }
            return { url: `https://cdn.babylonjs.com/v${framework.version}`, immutable: true };
        case "preview":
            return { url: "https://preview.babylonjs.com", immutable: false };
        case "snapshot":
            if (!framework.snapshot) {
                throw new Error("Babylon.js classic snapshot resolution requires a snapshot reference.");
            }
            return { url: new URL(framework.snapshot.replace(/^\/+/, "") + "/", SnapshotRoot).href.replace(/\/$/, ""), immutable: false };
        case "local":
            return { url: `${currentLocation.protocol}//${currentLocation.hostname}:1337`, immutable: false };
    }
    throw new Error(`Unsupported Babylon.js framework channel '${framework.channel}'.`);
}

/**
 * Creates the serializable entry consumed by the classic runtime adapter.
 * @param document Classic Playground document.
 * @param compiledSource Transpiled entry script.
 * @returns Execution snapshot containing the classic source and UMD pins.
 */
export function CreateClassicSnapshot(document: DeepReadonly<IPlaygroundDocument>, compiledSource: string): IExecutionSnapshot {
    const framework = FrameworkBase(document.framework);
    const scripts = [...RuntimeScripts.filter(({ pattern }) => pattern.test(compiledSource)).map(({ url }) => url), ...FrameworkScripts.map((path) => `${framework.url}/${path}`)];
    const classicRuntime: IClassicRuntimeSnapshot = {
        source: compiledSource,
        scripts,
        scriptBaseUrl: framework.url,
        assetBaseUrl: new URL(document.assetBase ?? HistoricalAssetBaseUrl, globalThis.location?.href ?? HistoricalAssetBaseUrl).href,
    };
    const dependencies = Object.fromEntries(
        scripts.map((url, index) => {
            const specifier = `classic-script:${index}`;
            const dependency: IResolvedDependency = {
                specifier,
                url,
                version: url.startsWith(framework.url) ? document.framework.version : undefined,
                immutable: url.startsWith(framework.url) ? framework.immutable : false,
            };
            return [specifier, dependency];
        })
    );

    return {
        runtime: "classic",
        backend: document.backend,
        framework: { ...document.framework },
        entry: document.entry,
        modules: { [document.entry]: `export const classicRuntime = ${JSON.stringify(classicRuntime)};` },
        importMap: {},
        resolution: { policyVersion: 1, dependencies },
        assetBase: new URL(document.assetBase ?? HistoricalAssetBaseUrl, globalThis.location?.href ?? HistoricalAssetBaseUrl).href,
    };
}
