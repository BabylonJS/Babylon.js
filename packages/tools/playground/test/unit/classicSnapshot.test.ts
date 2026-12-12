import { describe, expect, it } from "vitest";

import { type IPlaygroundDocument } from "../../src/next/contracts";
import { CreateClassicSnapshot } from "../../src/next/runtime/adapters/classic/classicSnapshot";

function Document(overrides: Partial<IPlaygroundDocument> = {}): IPlaygroundDocument {
    return {
        formatVersion: 3,
        executionContract: 1,
        runtime: "classic",
        language: "JS",
        entry: "index.js",
        files: { "index.js": "var createScene = function () {};" },
        backend: "auto",
        framework: { channel: "stable", version: "9.38.0" },
        imports: {},
        ...overrides,
    };
}

describe("classic Playground snapshot", () => {
    it("records the compiled source and exact stable UMD dependencies", () => {
        const snapshot = CreateClassicSnapshot(Document(), "compiled classic source");
        const entry = snapshot.modules["index.js"];

        expect(entry).toContain('"source":"compiled classic source"');
        expect(entry).toContain("https://cdn.babylonjs.com/v9.38.0/babylon.js");
        expect(entry).toContain("https://cdn.babylonjs.com/v9.38.0/loaders/babylonjs.loaders.min.js");
        expect(entry).not.toContain("ammo.js");
        expect(entry).not.toContain("Assets.js");
        expect(Object.values(snapshot.resolution.dependencies).find(({ url }) => url.endsWith("/babylon.js"))).toEqual({
            specifier: expect.stringMatching(/^classic-script:/),
            url: "https://cdn.babylonjs.com/v9.38.0/babylon.js",
            version: "9.38.0",
            immutable: true,
        });
    });

    it("records mutable preview URLs without claiming an exact version", () => {
        const snapshot = CreateClassicSnapshot(Document({ framework: { channel: "preview" } }), "source");
        const core = Object.values(snapshot.resolution.dependencies).find(({ url }) => url.endsWith("/babylon.js"));

        expect(core).toMatchObject({ url: "https://preview.babylonjs.com/babylon.js", immutable: false });
        expect(core?.version).toBeUndefined();
    });

    it("rejects non-exact stable framework versions", () => {
        expect(() => CreateClassicSnapshot(Document({ framework: { channel: "stable", version: "latest" } }), "source")).toThrow("requires an exact framework version");
    });

    it("uses the historical Playground asset base unless the document overrides it", () => {
        expect(CreateClassicSnapshot(Document(), "source").assetBase).toBe("https://playground.babylonjs.com/");
        expect(CreateClassicSnapshot(Document({ assetBase: "https://assets.example/scenes/" }), "source").assetBase).toBe("https://assets.example/scenes/");
    });

    it("includes optional legacy globals only when the source uses them", () => {
        const snapshot = CreateClassicSnapshot(Document(), "new BABYLON.HavokPlugin(); BABYLON.MeshBuilder.CreatePolygon(); scene.enablePhysics(); Assets.meshes.box;");
        const entry = snapshot.modules["index.js"];

        expect(entry).toContain("HavokPhysics_umd.js");
        expect(entry).toContain("cannon.js");
        expect(entry).toContain("earcut.min.js");
        expect(entry).toContain("Assets.js");
        expect(entry).not.toContain("ammo.js");
        expect(entry).not.toContain("recast.js");
    });

    it("keeps Cannon available for serialized physics loaded through SceneLoader", () => {
        const snapshot = CreateClassicSnapshot(Document(), 'const filename = "physics.babylon";\nBABYLON.SceneLoader.Append("", filename, scene);');

        expect(snapshot.modules["index.js"]).toContain("cannon.js");
    });

    it("does not require Cannon for non-Babylon SceneLoader assets", () => {
        const snapshot = CreateClassicSnapshot(Document(), 'BABYLON.SceneLoader.Append("", "cannon.glb", scene);');

        expect(snapshot.modules["index.js"]).not.toContain("cannon.js");
    });
});
