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
    it.each([undefined, ""])("preserves authored import mappings from an unencoded Lite snippet (unicode: %s)", (unicode) => {
        const imports = { "@babylonjs/lite": "https://example.com/lite.js" };
        const source = { ...manifest, imports, files: { "scene.ts": "import '@babylonjs/lite';" } };
        const response: ISnippetServerResponse = {
            jsonPayload: JSON.stringify({ code: JSON.stringify(source), unicode, engine: "WebGPU-Lite", version: 2 }),
            name: "",
            description: "",
            tags: "",
        };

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

    it("keeps a decoded non-Lite manifest authoritative over a plain Lite marker", () => {
        expect(ParseBabylonLiteSnippetResponse(MakeResponse({ ...manifest, kind: undefined }, JSON.stringify(manifest)))).toBeNull();
    });

    it.each(["not base64!", 42, null, false])("returns null for non-Lite payloads with invalid Unicode (%s)", (unicode) => {
        const response = MakeResponse({ ...manifest, kind: undefined });
        response.jsonPayload = JSON.stringify({ code: JSON.stringify({ ...manifest, kind: undefined }), unicode });
        expect(ParseBabylonLiteSnippetResponse(response)).toBeNull();
    });

    it.each(["not base64!", 42, null, false])("rejects known Lite payloads with invalid Unicode (%s)", (unicode) => {
        const response = MakeResponse(manifest);
        response.jsonPayload = JSON.stringify({ code: JSON.stringify(manifest), unicode });
        expect(() => ParseBabylonLiteSnippetResponse(response)).toThrow("payload unicode must be a Base64-encoded UTF-8 string.");
    });

    it("rejects malformed UTF-8 without changing legacy decoding", async () => {
        const bytes = Buffer.from(JSON.stringify(manifest), "utf8");
        bytes[bytes.indexOf("caf")] = 0xff;
        const response = MakeResponse(manifest);
        response.jsonPayload = JSON.stringify({ code: JSON.stringify(manifest), unicode: bytes.toString("base64") });

        expect(() => ParseBabylonLiteSnippetResponse(response)).toThrow("payload unicode must be a Base64-encoded UTF-8 string.");

        const legacy = await ParseSnippetResponse(response, "LITE#0", { transpile: (source) => source });
        expect(legacy).toMatchObject({ files: { "scene.ts": "export const message = '\ufffdaf\u00e9';" } });
    });

    it("returns null for malformed UTF-8 without a plain Lite marker", () => {
        const response = MakeResponse(manifest);
        response.jsonPayload = JSON.stringify({ code: "classic source", unicode: "/w==" });
        expect(ParseBabylonLiteSnippetResponse(response)).toBeNull();
    });

    it("rejects a tagged Lite manifest whose entry is missing", () => {
        expect(() => ParseBabylonLiteSnippetResponse(MakeResponse({ ...manifest, entry: "missing.ts" }))).toThrow("Invalid Babylon Lite Playground manifest.");
    });

    it.each(["/scene.ts", "../scene.ts", "src/../scene.ts", "./scene.ts", "src//scene.ts", "C:\\scene.ts", "https://example.com/scene.ts", ""])(
        "rejects a non-project-relative entry and secondary file (%s)",
        (path) => {
            expect(() => ParseBabylonLiteSnippetResponse(MakeResponse({ ...manifest, entry: path, files: { [path]: "" } }))).toThrow("Invalid Babylon Lite Playground manifest.");
            expect(() => ParseBabylonLiteSnippetResponse(MakeResponse({ ...manifest, files: { ...manifest.files, [path]: "" } }))).toThrow(
                "Invalid Babylon Lite Playground manifest."
            );
        }
    );

    it("accepts nested project-relative file paths", () => {
        const source = { ...manifest, entry: "src/scene.ts", files: { "src/scene.ts": "", "src/helper.ts": "" } };
        expect(ParseBabylonLiteSnippetResponse(MakeResponse(source))?.manifest).toEqual(source);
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
