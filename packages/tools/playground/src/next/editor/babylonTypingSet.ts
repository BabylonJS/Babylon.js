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

const BabylonPackageNamespaces = [
    ["@babylonjs/core", "BABYLON"],
    ["@babylonjs/gui", "BABYLON.GUI"],
    ["@babylonjs/loaders", "BABYLON"],
    ["@babylonjs/materials", "BABYLON"],
    ["@babylonjs/node-editor", "BABYLON.NodeEditor"],
    ["@babylonjs/post-processes", "BABYLON"],
    ["@babylonjs/procedural-textures", "BABYLON"],
    ["@babylonjs/serializers", "BABYLON"],
    ["@babylonjs/inspector", "INSPECTOR"],
    ["@babylonjs/accessibility", "BABYLON.Accessibility"],
    ["@babylonjs/addons", "ADDONS"],
    ["babylonjs-gltf2interface", "BABYLON.GLTF2"],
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

function GetFrameworkBaseUrl(framework: Readonly<IFrameworkPin>, localCdnPort: number): string | undefined {
    switch (framework.channel) {
        case "stable":
            return framework.version ? `https://cdn.babylonjs.com/v${encodeURIComponent(framework.version)}` : undefined;
        case "preview":
            return "https://preview.babylonjs.com";
        case "snapshot":
            return framework.snapshot ? `https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/${framework.snapshot.split("/").map(encodeURIComponent).join("/")}` : undefined;
        case "local":
            return `//localhost:${localCdnPort}`;
    }
}

/**
 * Returns the cache key for an effective Babylon typing pin without allocating its declaration set.
 * @param runtime - The document's runtime profile.
 * @param framework - The document's framework pin.
 * @param localCdnPort - The paired local CDN port.
 * @returns The effective typing key, or undefined when Babylon typings do not apply.
 */
export function GetBabylonTypingSetKey(runtime: RuntimeProfile, framework: Readonly<IFrameworkPin>, localCdnPort = 1337): string | undefined {
    if (runtime === "esm-module" || GetFrameworkBaseUrl(framework, localCdnPort) === undefined) {
        return undefined;
    }
    const key = `${runtime}:${framework.channel}:${framework.version ?? ""}:${framework.snapshot ?? ""}`;
    return framework.channel === "local" ? `${key}:${localCdnPort}` : key;
}

function CreateModuleDeclarations(): string {
    const declarations = BabylonPackageNamespaces.map(
        ([packageName, namespace]) =>
            `declare module "${packageName}" { export = ${namespace}; }\ndeclare module "${packageName}/*" { import Package = require("${packageName}"); export = Package; }`
    );
    declarations.push(
        'declare module "@babylonjs/core/Debug/*" { export = BABYLON.Debug; }',
        'declare module "@babylonjs/loaders/glTF/1.0/*" { export = BABYLON.GLTF1; }',
        'declare module "@babylonjs/loaders/glTF/2.0/*" { export = BABYLON.GLTF2; }',
        'declare module "@babylonjs/loaders/glTF/2.0/Extensions/*" { export = BABYLON.GLTF2.Loader.Extensions; }'
    );
    return declarations.join("\n");
}

/**
 * Selects declarations for the document's runtime and the same framework pin passed into resolution.
 * @param runtime - The document's runtime profile.
 * @param framework - The document's framework pin.
 * @param localCdnPort - The paired local CDN port.
 * @returns The typing set, or undefined when Babylon typings do not apply.
 */
export function GetBabylonTypingSet(runtime: RuntimeProfile, framework: Readonly<IFrameworkPin>, localCdnPort = 1337): IBabylonTypingSet | undefined {
    const key = GetBabylonTypingSetKey(runtime, framework, localCdnPort);
    if (!key) {
        return undefined;
    }

    const baseUrl = GetFrameworkBaseUrl(framework, localCdnPort)!;
    const declarationUrls = DeclarationPaths.map((path) => `${baseUrl}/${path}`);
    declarationUrls.push("https://assets.babylonjs.com/generated/Assets.d.ts");
    return {
        key,
        declarationUrls,
        runtimeDeclarations: `${runtime === "classic" ? `${ClassicGlobals}\n` : ""}${CreateModuleDeclarations()}`,
        local: framework.channel === "local",
    };
}
