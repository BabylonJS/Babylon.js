import { createRequire } from "node:module";
import { BuildPlaygroundDocumentEnvelope, type IPlaygroundDocument, type ISnippetServerResponse } from "@tools/snippet-loader";

const { extractCode }: { extractCode: (response: ISnippetServerResponse) => string } = createRequire(import.meta.url)(
    "../../../../../.github/scripts/visual-testing/read-snippet.js"
);

const Document: IPlaygroundDocument = {
    formatVersion: 3,
    executionContract: 1,
    runtime: "babylon-esm",
    language: "TS",
    entry: "src/scene.ts",
    files: { "index.ts": "export const notTheEntry = true;", "src/scene.ts": "export const message = 'こんにちは 🌍';\n" },
    backend: "auto",
    framework: { channel: "stable", version: "9.0.0" },
    imports: {},
};

function MakeResponse(payload: unknown): ISnippetServerResponse {
    return { payload: JSON.stringify(payload), name: "", description: "", tags: "" };
}

describe("visual testing read-snippet helper", () => {
    it("extracts the declared V3 entry with Unicode and respects jsonPayload precedence", () => {
        const { payload, ...metadata } = BuildPlaygroundDocumentEnvelope(Document);
        expect(extractCode({ ...metadata, jsonPayload: payload, payload: JSON.stringify({ code: "stale legacy source" }) })).toBe(Document.files[Document.entry]);
    });

    it("recognizes the numeric document version without a wrapper version and accepts empty entry source", () => {
        const document = { ...Document, files: { [Document.entry]: "" } };
        expect(extractCode(MakeResponse({ code: JSON.stringify(document) }))).toBe("");
    });

    it.each(["missing.ts", "constructor"])("reports a V3 entry that is not an own source file (%s)", (entry) => {
        expect(() => extractCode(MakeResponse({ code: JSON.stringify({ ...Document, entry }) }))).toThrow("Playground V3 document entry must identify a source file.");
    });

    it("does not fall back to V2 for a wrapper explicitly marked V3", () => {
        const code = JSON.stringify({ v: 2, entry: "index.js", files: { "index.js": "legacy" } });
        expect(() => extractCode(MakeResponse({ code, version: 3 }))).toThrow("Expected a Playground V3 document with formatVersion 3.");
    });

    it("preserves V1 code and the V2 entry selection", () => {
        const source = "var createScene = () => 'こんにちは';\n";
        const unicode = Buffer.from(source, "utf8").toString("base64");
        expect(extractCode(MakeResponse({ code: "ignored", unicode }))).toBe(source);

        const v2 = { v: 2, entry: "src/scene.js", files: { "index.js": "not the entry", "src/scene.js": source } };
        expect(extractCode(MakeResponse({ code: JSON.stringify(v2), version: 2 }))).toBe(source);
    });
});
