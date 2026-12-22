import documentFixture from "../fixtures/playgroundDocumentV3.json";
import responseFixture from "../fixtures/playgroundDocumentV3Response.json";
import {
    BuildPlaygroundDocumentEnvelope,
    BuildPlaygroundDocumentPayload,
    DocumentFormatVersion,
    ParsePlaygroundDocumentPayload,
    ParsePlaygroundDocumentResponse,
    type IPlaygroundDocument,
} from "../../src";

const document = documentFixture as IPlaygroundDocument;

describe("Playground V3 document codec", () => {
    it("builds the document inside the existing snippet envelope", () => {
        const envelope = BuildPlaygroundDocumentEnvelope(document, {
            name: "V3 fixture",
            description: "Document codec fixture",
            tags: "v3,playground",
        });

        expect(envelope.name).toBe("V3 fixture");
        expect(envelope.description).toBe("Document codec fixture");
        expect(envelope.tags).toBe("v3,playground");

        const payload = JSON.parse(envelope.payload!);
        expect(payload.version).toBe(DocumentFormatVersion);
        expect(payload.unicode).toBeTypeOf("string");
        expect(ParsePlaygroundDocumentResponse(envelope)).toEqual(document);
    });

    it("round-trips an ASCII document without adding a unicode field", () => {
        const asciiDocument: IPlaygroundDocument = {
            ...document,
            files: { "index.ts": "export function createScene() { return {}; }" },
        };

        const payload = BuildPlaygroundDocumentPayload(asciiDocument);

        expect(payload.unicode).toBeUndefined();
        expect(ParsePlaygroundDocumentPayload(payload)).toEqual(asciiDocument);
    });

    it("reads a fixed server envelope with authoritative Unicode and a nested entry", () => {
        expect(ParsePlaygroundDocumentResponse(responseFixture)).toEqual({
            formatVersion: 3,
            executionContract: 1,
            runtime: "esm-module",
            language: "JS",
            entry: "src/index.js",
            files: { "src/index.js": "// café" },
            backend: "auto",
            framework: { channel: "preview" },
            imports: {},
        });
    });

    it("rejects malformed UTF-8 even if a replacement character would leave valid JSON", () => {
        const code = JSON.stringify({ ...document, files: { "index.ts": "?" } });
        const unicode = btoa(code.replace("?", "\xFF"));
        expect(() => ParsePlaygroundDocumentPayload({ version: 3, code, unicode })).toThrow("unicode must be valid Base64-encoded UTF-8");
    });

    it("validates the raw code and Unicode fields before choosing source", () => {
        const payload = JSON.parse(responseFixture.jsonPayload);
        expect(() => ParsePlaygroundDocumentPayload({ ...payload, code: {} })).toThrow("code must be a string");
        expect(() => ParsePlaygroundDocumentPayload({ ...payload, code: JSON.stringify(document), unicode: 123 })).toThrow("unicode must be a string");
    });

    it("returns null for legacy V1 and V2 payloads", () => {
        expect(ParsePlaygroundDocumentPayload({ code: "var createScene = function () {}" })).toBeNull();
        expect(
            ParsePlaygroundDocumentPayload({
                code: JSON.stringify({ v: 2, language: "JS", entry: "index.js", imports: {}, files: { "index.js": "export function createScene() {}" } }),
                version: 2,
            })
        ).toBeNull();
    });

    it.each([
        [{ entry: "missing.ts" }, "entry must identify a source file"],
        [{ entry: "constructor" }, "entry must identify a source file"],
        [{ runtime: ["babylon-esm"] }, "runtime is invalid"],
        [{ framework: { channel: ["stable"] } }, "framework pin is invalid"],
    ])("rejects malformed V3 fields without coercion (%j)", (fields, message) => {
        expect(() =>
            ParsePlaygroundDocumentPayload({
                code: JSON.stringify({ ...document, ...fields }),
                version: 3,
            })
        ).toThrow(message);
    });

    it.each(["/index.ts", "src/../index.ts", "C:\\index.ts"])("rejects non-project-relative files (%s)", (path) => {
        const invalid = { ...document, entry: path, files: { [path]: "" } };
        expect(() => BuildPlaygroundDocumentPayload(invalid)).toThrow("project-relative paths");
    });

    it("rejects an invalid file path even if the entry path itself is valid", () => {
        expect(() => BuildPlaygroundDocumentPayload({ ...document, files: { ...document.files, "/other.ts": "" } })).toThrow("project-relative paths");
    });

    it.each([
        { channel: "stable" },
        { channel: "stable", version: "^9.0.0" },
        { channel: "stable", version: "latest" },
        { channel: "snapshot" },
        { channel: "snapshot", snapshot: " " },
    ] satisfies IPlaygroundDocument["framework"][])("rejects a framework pin that does not select a build (%j)", (framework) => {
        const invalid = { ...document, framework };
        expect(() => BuildPlaygroundDocumentPayload(invalid)).toThrow("framework pin is invalid");
        expect(() => ParsePlaygroundDocumentPayload({ version: 3, code: JSON.stringify(invalid) })).toThrow("framework pin is invalid");
    });

    it.each([
        { channel: "stable", version: "9.38.0-rc.1" },
        { channel: "snapshot", snapshot: "refs/pull/19285/merge" },
    ] satisfies IPlaygroundDocument["framework"][])("preserves exact or explicitly selected framework builds (%j)", (framework) => {
        const pinned = { ...document, framework };
        expect(ParsePlaygroundDocumentPayload(BuildPlaygroundDocumentPayload(pinned))).toEqual(pinned);
    });

    it.each([
        { specifier: "different", url: "https://cdn.example.test/core.js" },
        { specifier: "core", url: "/core.js" },
        { specifier: "core", url: "https://[" },
    ])("rejects dependency map mismatches and invalid or relative URLs (%j)", ({ specifier, url }) => {
        const invalid = { ...document, resolution: { policyVersion: 1, dependencies: { core: { specifier, url, immutable: true } } } };
        expect(() => BuildPlaygroundDocumentPayload(invalid)).toThrow("resolution snapshot is invalid");
        expect(() => ParsePlaygroundDocumentPayload({ version: 3, code: JSON.stringify(invalid) })).toThrow("resolution snapshot is invalid");
    });

    it("round-trips an incomplete resolution snapshot", () => {
        const incompleteDocument: IPlaygroundDocument = { ...document, resolution: { policyVersion: 3, dependencies: {}, incomplete: true } };
        expect(ParsePlaygroundDocumentPayload(BuildPlaygroundDocumentPayload(incompleteDocument))).toEqual(incompleteDocument);
    });

    it.each(["true", false, null])("rejects a malformed incomplete resolution marker (%j)", (incomplete) => {
        const invalid = { ...document, resolution: { policyVersion: 3, dependencies: {}, incomplete } };
        expect(() => ParsePlaygroundDocumentPayload({ version: 3, code: JSON.stringify(invalid) })).toThrow("resolution snapshot is invalid");
    });

    it("round-trips an absolute dependency URL when URL.canParse is unavailable", () => {
        const UrlWithoutCanParse = class extends URL {};
        Object.defineProperty(UrlWithoutCanParse, "canParse", { value: undefined });
        vi.stubGlobal("URL", UrlWithoutCanParse);
        try {
            expect(ParsePlaygroundDocumentPayload(BuildPlaygroundDocumentPayload(document))).toEqual(document);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("does not reinterpret an invalid legacy envelope as V3", () => {
        expect(
            ParsePlaygroundDocumentResponse({
                payload: "not-json",
                name: "",
                description: "",
                tags: "",
            })
        ).toBeNull();
    });
});
