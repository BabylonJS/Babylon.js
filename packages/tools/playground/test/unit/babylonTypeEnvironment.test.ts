import { describe, expect, test } from "vitest";

import { GetBabylonTypingSet } from "../../src/next/editor/babylonTypingSet";

describe("GetBabylonTypingSet", () => {
    test("selects the legacy global declarations for a pinned classic document", () => {
        const typingSet = GetBabylonTypingSet("classic", { channel: "stable", version: "9.1.2" })!;

        expect(typingSet.key).toBe("classic:stable:9.1.2:");
        expect(typingSet.declarationUrls).toContain("https://cdn.babylonjs.com/v9.1.2/babylon.d.ts");
        expect(typingSet.declarationUrls).toContain("https://cdn.babylonjs.com/v9.1.2/gui/babylon.gui.d.ts");
        expect(typingSet.declarationUrls).toContain("https://assets.babylonjs.com/generated/Assets.d.ts");
        expect(typingSet.runtimeDeclarations).toContain("declare var engine: BABYLON.Engine;");
        expect(typingSet.runtimeDeclarations).toContain("declare var canvas: HTMLCanvasElement;");
    });

    test("adds Babylon package and deep-import adapters only for the Babylon ESM profile", () => {
        const typingSet = GetBabylonTypingSet("babylon-esm", { channel: "snapshot", snapshot: "refs/pull/123/merge" })!;

        expect(typingSet.declarationUrls[0]).toBe("https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/refs/pull/123/merge/babylon.d.ts");
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core"');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/core/*"');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/loaders/*"');
        expect(typingSet.runtimeDeclarations).toContain('declare module "@babylonjs/gui/*"');
        expect(typingSet.runtimeDeclarations).not.toContain("declare var engine:");
    });

    test("does not load Babylon declarations for generic ESM or an incomplete framework pin", () => {
        expect(GetBabylonTypingSet("esm-module", { channel: "stable", version: "9.1.2" })).toBeUndefined();
        expect(GetBabylonTypingSet("classic", { channel: "stable" })).toBeUndefined();
        expect(GetBabylonTypingSet("classic", { channel: "snapshot" })).toBeUndefined();
    });
});
