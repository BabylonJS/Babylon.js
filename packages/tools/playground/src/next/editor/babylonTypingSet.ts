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
    "@babylonjs/core",
    "@babylonjs/gui",
    "@babylonjs/loaders",
    "@babylonjs/materials",
    "@babylonjs/node-editor",
    "@babylonjs/post-processes",
    "@babylonjs/procedural-textures",
    "@babylonjs/serializers",
    "@babylonjs/inspector",
    "@babylonjs/accessibility",
    "@babylonjs/addons",
    "babylonjs-gltf2interface",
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
}

function GetFrameworkBaseUrl(framework: Readonly<IFrameworkPin>): string | undefined {
    switch (framework.channel) {
        case "stable":
            return framework.version ? `https://cdn.babylonjs.com/v${encodeURIComponent(framework.version)}` : undefined;
        case "preview":
            return "https://preview.babylonjs.com";
        case "snapshot":
            return framework.snapshot ? `https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/${framework.snapshot.split("/").map(encodeURIComponent).join("/")}` : undefined;
        case "local": {
            const configuredPort = Reflect.get(globalThis, "__CDN_PORT__");
            const cdnPort = typeof configuredPort === "number" ? configuredPort : 1337;
            return `${globalThis.location?.protocol ?? "http:"}//${globalThis.location?.hostname ?? "localhost"}:${cdnPort}`;
        }
    }
}

function CreateModuleDeclarations(): string {
    return BabylonPackages.map((packageName) => `declare module "${packageName}" { export = BABYLON; }\ndeclare module "${packageName}/*" { export = BABYLON; }`).join("\n");
}

/**
 * Selects declarations for the document's runtime and the same framework pin passed into resolution.
 * @param runtime - The document's runtime profile.
 * @param framework - The document's framework pin.
 * @returns The typing set, or undefined when Babylon typings do not apply.
 */
export function GetBabylonTypingSet(runtime: RuntimeProfile, framework: Readonly<IFrameworkPin>): IBabylonTypingSet | undefined {
    if (runtime === "esm-module") {
        return undefined;
    }

    const baseUrl = GetFrameworkBaseUrl(framework);
    if (!baseUrl) {
        return undefined;
    }

    const declarationUrls = DeclarationPaths.map((path) => `${baseUrl}/${path}`);
    declarationUrls.push("https://assets.babylonjs.com/generated/Assets.d.ts");
    return {
        key: `${runtime}:${framework.channel}:${framework.version ?? ""}:${framework.snapshot ?? ""}`,
        declarationUrls,
        runtimeDeclarations: runtime === "babylon-esm" ? CreateModuleDeclarations() : ClassicGlobals,
    };
}
