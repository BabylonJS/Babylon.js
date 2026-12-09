import { BuildPlaygroundDocumentPayload, type IPlaygroundDocument } from "@tools/snippet-loader";
import { LoadPlaygroundAsync } from "../../src/playground";

const SnippetId = "ABC123#2";
const Source = "function createScene() {}";
const V3Document: IPlaygroundDocument = {
    formatVersion: 3,
    executionContract: 1,
    runtime: "babylon-esm",
    language: "JS",
    entry: "index.js",
    files: { "index.js": "export function createScene() { return '東京'; }" },
    backend: "auto",
    framework: { channel: "stable", version: "9.0.0" },
    imports: {},
};

function StubSnippetResponse(payload: unknown) {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ jsonPayload: JSON.stringify(payload) })));
    vi.stubGlobal("fetch", fetch);
    return fetch;
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("Babylon Server Playground snippets", () => {
    it.each([
        ["V1", Source, undefined, undefined],
        ["V1 with version metadata", Source, undefined, 3],
        ["V2 with version metadata", JSON.stringify({ v: 2, language: "JS", entry: "scene.js", files: { "scene.js": `export ${Source}` } }), "WebGPU", 3],
    ])("returns an executable ESM result for %s", async (_case, code, engine, version) => {
        const fetch = StubSnippetResponse({ code, engine, version });
        const result = await LoadPlaygroundAsync(SnippetId);

        expect(fetch).toHaveBeenCalledExactlyOnceWith("https://snippet.babylonjs.com/ABC123/2");
        expect(result).toMatchObject({
            snippetId: SnippetId,
            type: "playground",
            engineType: engine,
            moduleFormat: "esm",
            createEngine: expect.any(Function),
            createScene: expect.any(Function),
            initializeRuntimeAsync: expect.any(Function),
        });
        expect(result.executedCode).toContain(Source);
    });

    it.each([
        ["the codec wrapper", BuildPlaygroundDocumentPayload(V3Document)],
        ["the decoded document alone", { code: Source, unicode: BuildPlaygroundDocumentPayload(V3Document).unicode }],
        ["the raw document", V3Document],
    ])("reports unsupported V3 before returning legacy executables (%s)", async (_case, payload) => {
        StubSnippetResponse(payload);
        await expect(LoadPlaygroundAsync(SnippetId)).rejects.toThrow('Snippet "ABC123#2" is a Playground V3 document. Babylon Server cannot run V3 documents.');
    });

    it("still reports non-Playground snippets by their type", async () => {
        StubSnippetResponse({ nodeMaterial: {} });
        await expect(LoadPlaygroundAsync(SnippetId)).rejects.toThrow('Snippet "ABC123#2" is not a playground snippet (type: nodeMaterial)');
    });
});
