import { ParseBabylonLiteSnippetResponse, ParseSnippetResponse, type IBabylonLiteManifest, type ISnippetServerResponse } from "../../src";

const manifest: IBabylonLiteManifest = {
    v: 2,
    kind: "babylon-lite",
    language: "TS",
    entry: "scene.ts",
    imports: {},
    files: { "scene.ts": "export const message = 'caf\u00e9';", "helper.ts": "export const helper = true;" },
};

function MakeResponse(source: unknown, code?: string): ISnippetServerResponse {
    const authoredCode = JSON.stringify(source);
    return {
        jsonPayload: JSON.stringify({ code: code ?? authoredCode, unicode: Buffer.from(authoredCode, "utf8").toString("base64"), engine: "WebGPU-Lite", version: 2 }),
        name: "Lite sample",
        description: "Multiple files",
        tags: "lite",
    };
}

describe("ParseBabylonLiteSnippetResponse", () => {
    it("preserves authored import mappings from an unencoded Lite snippet", () => {
        const imports = { "@babylonjs/lite": "https://example.com/lite.js" };
        const source = { ...manifest, imports, files: { "scene.ts": "import '@babylonjs/lite';" } };
        const response = { jsonPayload: JSON.stringify({ code: JSON.stringify(source), engine: "WebGPU-Lite", version: 2 }) };

        expect(ParseBabylonLiteSnippetResponse(response)).toEqual({ manifest: source, metadata: { name: "", description: "", tags: "" } });
    });

    it("reads a tagged, Unicode-encoded Lite manifest without transpiling", () => {
        const code = JSON.stringify({ ...manifest, files: { "scene.ts": "const message = 'caf';" } });
        expect(ParseBabylonLiteSnippetResponse(MakeResponse(manifest, code))).toEqual({
            manifest,
            metadata: { name: "Lite sample", description: "Multiple files", tags: "lite" },
        });
    });

    it("does not recognize classic V2 as Lite even if the engine field is WebGPU-Lite", () => {
        expect(ParseBabylonLiteSnippetResponse(MakeResponse({ ...manifest, kind: undefined }))).toBeNull();
    });

    it("rejects a tagged Lite manifest whose entry is missing", () => {
        expect(() => ParseBabylonLiteSnippetResponse(MakeResponse({ ...manifest, entry: "missing.ts" }))).toThrow("Invalid Babylon Lite Playground manifest.");
    });

    it("leaves the old executable parser result unchanged for tagged V2 payloads", async () => {
        const result = await ParseSnippetResponse(MakeResponse(manifest), "LITE#0", { transpile: (source) => source });

        expect(result).toMatchObject({
            type: "playground",
            language: "TS",
            engineType: "WebGPU-Lite",
            isMultiFile: true,
            files: manifest.files,
            manifest,
        });
    });
});
