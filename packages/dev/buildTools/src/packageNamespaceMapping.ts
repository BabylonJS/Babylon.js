/* eslint-disable @typescript-eslint/naming-convention */

export type NamespacePackageName =
    | "BABYLON"
    | "BABYLON.GUI"
    | "BABYLON.GLTF1"
    | "BABYLON.GLTF2"
    | "BABYLON.GLTF2.Loader"
    | "BABYLON.GLTF2.Loader.Extensions"
    | "BABYLON.Debug"
    | "BABYLON.NodeEditor"
    | "BABYLON.NodeGeometryEditor"
    | "BABYLON.NodeRenderGraphEditor"
    | "BABYLON.NodeParticleEditor"
    | "BABYLON.GuiEditor"
    | "BABYLON.Accessibility"
    | "ADDONS"
    | "INSPECTOR"
    | "BabylonViewer"
    | "KTX2DECODER"
    | "KTX2ENCODER"
    | "INSPECTOR.SharedUIComponents"
    | "BABYLON.SharedUIComponents"
    | "BABYLON.NodeEditor.SharedUIComponents"
    | "BABYLON.NodeGeometryEditor.SharedUIComponents"
    | "BABYLON.NodeRenderGraphEditor.SharedUIComponents"
    | "BABYLON.NodeParticleEditor.SharedUIComponents"
    | "BABYLON.GuiEditor.SharedUIComponents"
    | "BABYLON.SmartFilters";

export type PackageNamespaceOverride = {
    readonly path: string;
    readonly namespace: NamespacePackageName;
    readonly prefix?: boolean;
};

type PackageNamespaceDefinition = {
    readonly namespace: NamespacePackageName;
    readonly overrides?: readonly PackageNamespaceOverride[];
};

export const PackageNamespaceDefinitions = {
    core: {
        namespace: "BABYLON",
        overrides: [
            { path: "Debug/axesViewer", namespace: "BABYLON.Debug" },
            { path: "Debug/boneAxesViewer", namespace: "BABYLON.Debug" },
            { path: "Debug/physicsViewer", namespace: "BABYLON.Debug" },
            { path: "Debug/skeletonViewer", namespace: "BABYLON.Debug" },
        ],
    },
    gui: { namespace: "BABYLON.GUI" },
    materials: { namespace: "BABYLON" },
    loaders: {
        namespace: "BABYLON",
        overrides: [
            { path: "glTF/1.0", namespace: "BABYLON.GLTF1", prefix: true },
            { path: "glTF/2.0/Extensions", namespace: "BABYLON.GLTF2.Loader.Extensions", prefix: true },
            { path: "glTF/2.0/glTFLoaderInterfaces", namespace: "BABYLON.GLTF2.Loader" },
            { path: "glTF/2.0", namespace: "BABYLON.GLTF2", prefix: true },
        ],
    },
    serializers: { namespace: "BABYLON" },
    "inspector-legacy": {
        namespace: "INSPECTOR",
        overrides: [
            { path: "shared-ui-components/", namespace: "INSPECTOR.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "INSPECTOR.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    inspector: {
        namespace: "INSPECTOR",
        overrides: [
            { path: "shared-ui-components/", namespace: "INSPECTOR.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "INSPECTOR.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    "node-editor": {
        namespace: "BABYLON.NodeEditor",
        overrides: [
            { path: "shared-ui-components/", namespace: "BABYLON.NodeEditor.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "BABYLON.NodeEditor.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    "node-geometry-editor": {
        namespace: "BABYLON.NodeGeometryEditor",
        overrides: [
            { path: "shared-ui-components/", namespace: "BABYLON.NodeGeometryEditor.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "BABYLON.NodeGeometryEditor.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    "node-render-graph-editor": {
        namespace: "BABYLON.NodeRenderGraphEditor",
        overrides: [
            { path: "shared-ui-components/", namespace: "BABYLON.NodeRenderGraphEditor.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "BABYLON.NodeRenderGraphEditor.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    "node-particle-editor": {
        namespace: "BABYLON.NodeParticleEditor",
        overrides: [
            { path: "shared-ui-components/", namespace: "BABYLON.NodeParticleEditor.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "BABYLON.NodeParticleEditor.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    "gui-editor": {
        namespace: "BABYLON",
        overrides: [
            { path: "shared-ui-components/", namespace: "BABYLON.GuiEditor.SharedUIComponents", prefix: true },
            { path: "sharedUiComponents/", namespace: "BABYLON.GuiEditor.SharedUIComponents", prefix: true },
            { path: "babylonjs-gltf2interface", namespace: "BABYLON.GLTF2" },
        ],
    },
    accessibility: { namespace: "BABYLON.Accessibility" },
    "post-processes": { namespace: "BABYLON" },
    "procedural-textures": { namespace: "BABYLON" },
    addons: { namespace: "ADDONS" },
    ktx2decoder: { namespace: "KTX2DECODER" },
    ktx2encoder: { namespace: "KTX2ENCODER" },
    viewer: { namespace: "BabylonViewer" },
    "shared-ui-components": { namespace: "BABYLON.SharedUIComponents" },
    "babylonjs-gltf2interface": { namespace: "BABYLON.GLTF2" },
    "smart-filters": { namespace: "BABYLON.SmartFilters" },
} as const satisfies Record<string, PackageNamespaceDefinition>;

export type NamespacePackage = keyof typeof PackageNamespaceDefinitions;

/**
 * Resolves the UMD namespace for a development package source file.
 * @param packageName - Development package name.
 * @param filePath - Optional source path within the package.
 * @returns The matching UMD namespace.
 */
export function GetPackageNamespace(packageName: NamespacePackage, filePath?: string): NamespacePackageName {
    const definition: PackageNamespaceDefinition = PackageNamespaceDefinitions[packageName];
    const normalizedPath = filePath?.replaceAll("\\", "/");
    return definition.overrides?.find((override) => normalizedPath?.includes(override.path))?.namespace ?? definition.namespace;
}

/**
 * Returns namespace overrides used for package subpaths.
 * @param packageName - Development package name.
 * @returns Ordered namespace overrides.
 */
export function GetPackageNamespaceOverrides(packageName: NamespacePackage): readonly PackageNamespaceOverride[] {
    const definition: PackageNamespaceDefinition = PackageNamespaceDefinitions[packageName];
    return definition.overrides ?? [];
}

export const PackageNamespaceMapping = {
    core: (filePath?: string) => GetPackageNamespace("core", filePath),
    gui: GetPackageNamespace("gui"),
    materials: GetPackageNamespace("materials"),
    loaders: (filePath?: string) => GetPackageNamespace("loaders", filePath),
    serializers: GetPackageNamespace("serializers"),
    "inspector-legacy": (filePath?: string) => GetPackageNamespace("inspector-legacy", filePath),
    inspector: (filePath?: string) => GetPackageNamespace("inspector", filePath),
    "node-editor": (filePath?: string) => GetPackageNamespace("node-editor", filePath),
    "node-geometry-editor": (filePath?: string) => GetPackageNamespace("node-geometry-editor", filePath),
    "node-render-graph-editor": (filePath?: string) => GetPackageNamespace("node-render-graph-editor", filePath),
    "node-particle-editor": (filePath?: string) => GetPackageNamespace("node-particle-editor", filePath),
    "gui-editor": (filePath?: string) => GetPackageNamespace("gui-editor", filePath),
    accessibility: GetPackageNamespace("accessibility"),
    "post-processes": GetPackageNamespace("post-processes"),
    "procedural-textures": GetPackageNamespace("procedural-textures"),
    addons: GetPackageNamespace("addons"),
    ktx2decoder: GetPackageNamespace("ktx2decoder"),
    ktx2encoder: GetPackageNamespace("ktx2encoder"),
    viewer: GetPackageNamespace("viewer"),
    "shared-ui-components": GetPackageNamespace("shared-ui-components"),
    "babylonjs-gltf2interface": GetPackageNamespace("babylonjs-gltf2interface"),
    "smart-filters": GetPackageNamespace("smart-filters"),
} as const;
