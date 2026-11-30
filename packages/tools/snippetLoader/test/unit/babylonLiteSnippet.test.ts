import { ParseBabylonLiteSnippetResponse, ParseSnippetResponse, type IBabylonLiteManifest, type ISnippetServerResponse } from "../../src";

const manifest: IBabylonLiteManifest = {
    v: 2,
    kind: "babylon-lite",
    language: "TS",
    entry: "scene.ts",
    imports: {},
    files: { "scene.ts": "export const message = 'caf\u00e9';", "helper.ts": "export const helper = true;" },
};

function MakeResponse(source: unknown): ISnippetServerResponse {
    const code = JSON.stringify(source);
    return {
        jsonPayload: JSON.stringify({ code, unicode: Buffer.from(code, "utf8").toString("base64"), engine: "WebGPU-Lite", version: 2 }),
        name: "Lite sample",
        description: "Multiple files",
        tags: "lite",
    };
}

describe("ParseBabylonLiteSnippetResponse", () => {
    it("reads a tagged, Unicode-encoded Lite manifest without transpiling", () => {
        expect(ParseBabylonLiteSnippetResponse(MakeResponse(manifest))).toEqual({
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
