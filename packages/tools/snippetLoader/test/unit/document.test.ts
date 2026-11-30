import documentFixture from "../fixtures/playgroundDocumentV3.json";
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

    it("returns null for legacy V1 and V2 payloads", () => {
        expect(ParsePlaygroundDocumentPayload({ code: "var createScene = function () {}" })).toBeNull();
        expect(
            ParsePlaygroundDocumentPayload({
                code: JSON.stringify({ v: 2, language: "JS", entry: "index.js", imports: {}, files: { "index.js": "export function createScene() {}" } }),
                version: 2,
            })
        ).toBeNull();
    });

    it("rejects malformed V3 documents without guessing defaults", () => {
        expect(() =>
            ParsePlaygroundDocumentPayload({
                code: JSON.stringify({ ...document, entry: "missing.ts" }),
                version: 3,
            })
        ).toThrow("entry must identify a source file");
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
