import { describe, expect, test } from "vitest";

import { GetBabylonTypingSet } from "../../src/next/editor/babylonTypingSet";

describe("GetBabylonTypingSet", () => {
    test("selects the legacy global declarations for a pinned classic document", () => {
        const typingSet = GetBabylonTypingSet("classic", { channel: "stable", version: "9.1.2" })!;

        expect(typingSet.declarationUrls).toContain("https://cdn.babylonjs.com/v9.1.2/babylon.d.ts");
        expect(typingSet.declarationUrls).toContain("https://cdn.babylonjs.com/v9.1.2/gui/babylon.gui.d.ts");
        expect(typingSet.declarationUrls).toContain("https://assets.babylonjs.com/generated/Assets.d.ts");
        expect(typingSet.runtimeDeclarations).toContain("declare var engine: BABYLON.Engine;");
        expect(typingSet.runtimeDeclarations).toContain("declare var canvas: HTMLCanvasElement;");
    });

    test("maps Babylon packages and deep imports to their published UMD namespaces", () => {
        const typingSet = GetBabylonTypingSet("babylon-esm", { channel: "snapshot", snapshot: "refs/pull/123/merge" })!;

        expect(typingSet.declarationUrls[0]).toBe("https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/refs/pull/123/merge/babylon.d.ts");
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core" { export = BABYLON; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/*" { export = BABYLON; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/gui" { export = BABYLON.GUI; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/node-editor" { export = BABYLON.NodeEditor; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/accessibility" { export = BABYLON.Accessibility; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/addons" { export = ADDONS; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "babylonjs-gltf2interface" { export = BABYLON.GLTF2; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/loaders/glTF/2.0/Extensions/*" { export = BABYLON.GLTF2.Loader.Extensions; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/Debug/axesViewer" { export = BABYLON.Debug; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/Debug/axesViewer.js" { export = BABYLON.Debug; }');
        expect(typingSet.runtimeDeclarations).not.toContain('declare module "@babylonjs/core/Debug/axesViewer/index');
        expect(typingSet.runtimeDeclarations).not.toContain('declare module "@babylonjs/core/Debug/axesViewer.pure');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/Debug/physicsViewer.pure" { export = BABYLON.Debug; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/Debug/physicsViewer.pure.js" { export = BABYLON.Debug; }');
        expect(typingSet.runtimeDeclarations).not.toContain('declare module "@babylonjs/core/Debug/*" { export = BABYLON.Debug; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/loaders/glTF/2.0/glTFLoaderInterfaces" { export = BABYLON.GLTF2.Loader; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/loaders/glTF/2.0/glTFLoaderInterfaces.js" { export = BABYLON.GLTF2.Loader; }');
        expect(typingSet.runtimeDeclarations).not.toContain("declare var engine:");
    });

    test("adds supported Babylon imports to the classic type surface", () => {
        const typingSet = GetBabylonTypingSet("classic", { channel: "stable", version: "9.1.2" })!;

        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core" { export = BABYLON; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/gui" { export = BABYLON.GUI; }');
    });

    test("maps local declarations to the paired development CDN", () => {
        const typingSet = GetBabylonTypingSet("babylon-esm", { channel: "local" }, {}, 1447)!;

        expect(typingSet.declarationUrls[0]).toBe("//localhost:1447/babylon.d.ts");
        expect(typingSet.declarationUrls[1]).toBe("//localhost:1447/gui/babylon.gui.d.ts");
        expect(typingSet.local).toBe(true);
    });

    test("preserves the development hostname for local declarations", () => {
        const typingSet = GetBabylonTypingSet("babylon-esm", { channel: "local" }, {}, 1447, "devbox.example")!;

        expect(typingSet.declarationUrls[0]).toBe("//devbox.example:1447/babylon.d.ts");
    });

    test("does not type arbitrary Classic overrides as Babylon packages", () => {
        const pin = { channel: "stable" as const, version: "9.1.2" };
        const known = GetBabylonTypingSet("classic", pin, { "@babylonjs/core": "https://cdn.babylonjs.com/v9.1.2/esm/babylon.esm.js" })!;
        const override = GetBabylonTypingSet("classic", pin, { "@babylonjs/core": "https://example.com/esm/babylon.esm.js" })!;

        expect(known.runtimeDeclarations).toContain('declare module "@babylonjs/core" { export = BABYLON; }');
        expect(override.runtimeDeclarations).toContain("declare var engine: BABYLON.Engine;");
        expect(override.runtimeDeclarations).not.toContain('declare module "@babylonjs/core"');
        expect(override.runtimeDeclarations).toContain('declare module "@babylonjs/core/*" { export = BABYLON; }');
        expect(override.key).not.toBe(known.key);
    });

    test("excludes only the exact overridden Classic deep import", () => {
        const typingSet = GetBabylonTypingSet(
            "classic",
            { channel: "stable", version: "9.1.2" },
            {
                "@babylonjs/core/Meshes/meshBuilder": "https://example.com/mesh-builder-shim.js",
                "@babylonjs/core/Debug/physicsViewer.pure": "https://cdn.babylonjs.com/v9.1.2/esm/babylon.esm.js",
            }
        )!;

        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core" { export = BABYLON; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/*" { export = BABYLON; }');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/Meshes/meshBuilder" {}');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/Debug/physicsViewer.pure" { export = BABYLON.Debug; }');
        expect(typingSet.runtimeDeclarations).not.toContain('declare module "@babylonjs/core/Debug/physicsViewer.pure" {}');
    });

    test("does not load Babylon declarations for generic ESM or an incomplete framework pin", () => {
        expect(GetBabylonTypingSet("esm-module", { channel: "stable", version: "9.1.2" })).toBeUndefined();
        expect(GetBabylonTypingSet("classic", { channel: "stable" })).toBeUndefined();
        expect(GetBabylonTypingSet("classic", { channel: "snapshot" })).toBeUndefined();
    });
});
