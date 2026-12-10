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

    it("extracts the entry from a raw V3 document", () => {
        expect(extractCode(MakeResponse(Document))).toBe(Document.files[Document.entry]);
    });

    it("rejects invalid UTF-8 in V3 without changing legacy Unicode decoding", () => {
        const [before, after] = JSON.stringify(Document).split("こんにちは 🌍");
        const malformed = Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]);
        expect(() => extractCode(MakeResponse({ unicode: malformed.toString("base64") }))).toThrow("Playground V3 payload unicode must be valid Base64-encoded UTF-8.");
        expect(extractCode(MakeResponse({ unicode: "/w==" }))).toBe("\ufffd");
    });

    it.each(["", Buffer.from('{"formatVersion":3').toString("base64")])("rejects an empty or truncated authoritative V3 document (%s)", (unicode) => {
        expect(() => extractCode(MakeResponse({ code: JSON.stringify(Document), unicode, version: 3 }))).toThrow("Playground V3 payload unicode must contain a V3 document.");
    });

    it("preserves V1 code and the V2 entry selection", () => {
        const source = "var createScene = () => 'こんにちは';\n";
        const unicode = Buffer.from(source, "utf8").toString("base64");
        expect(extractCode(MakeResponse({ code: "ignored", unicode, version: 3 }))).toBe(source);

        const v2 = { v: 2, entry: "src/scene.js", files: { "index.js": "not the entry", "src/scene.js": source } };
        expect(extractCode(MakeResponse({ code: JSON.stringify(v2), version: 3 }))).toBe(source);
        expect(extractCode(MakeResponse({ code: JSON.stringify(v2), unicode: "", version: 3 }))).toBe(source);
    });
});
