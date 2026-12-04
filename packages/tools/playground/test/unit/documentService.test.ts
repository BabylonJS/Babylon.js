import { BuildPlaygroundDocumentEnvelope, SaveSnippet, type ISnippetServerResponse } from "@tools/snippet-loader";
import { describe, expect, it, vi } from "vitest";

import { CreateDocumentService } from "../../src/next/document/documentService";
import { CreateDefaultDocument } from "../../src/next/document/templates";
import { fixtures } from "../compatibilityCorpus.json";
import fixtureEnvelopes from "../fixtures/classicV2.json";

function Snippet(code: string, extra?: Record<string, unknown>): ISnippetServerResponse {
    return { jsonPayload: JSON.stringify({ code, ...extra }), name: "Example", description: "", tags: "test" };
}

function CreateStorage() {
    const items = new Map<string, string>([["snippetRevisions", "legacy revision data"]]);
    return {
        items,
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
            items.set(key, value);
        },
        removeItem: (key: string) => {
            items.delete(key);
        },
    };
}

describe("Playground preview document service", () => {
    it("increments the generation only when a new document is installed, including a reload of the same snippet", async () => {
        const response = BuildPlaygroundDocumentEnvelope(CreateDefaultDocument("esm-module"));
        const fetchSnippet = vi.fn().mockResolvedValueOnce(response).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(response);
        const writeV3 = vi.fn(async () => ({ id: "ABC123", revision: "0" }));
        const service = CreateDocumentService({ fetchSnippet, writeV3 });
        const observed: number[] = [];
        service.onChanged.add(() => observed.push(service.documentGeneration));

        const initial = service.documentGeneration;
        service.newDocument("esm-module");
        service.setFileContent("index.js", "edited");
        service.setMetadata({ name: "Edited" });
        await service.saveAsync();
        await service.forkAsync();
        await service.loadSnippetAsync("ABC123");
        await expect(service.loadSnippetAsync("ABC123")).rejects.toThrow("offline");
        await service.loadSnippetAsync("ABC123");
        service.dispose();

        expect(observed).toEqual([initial + 1, initial + 1, initial + 1, initial + 1, initial + 1, initial + 2, initial + 3]);
        expect(service.documentGeneration).toBe(initial + 3);
    });

    it("loads the Unicode V1 source unchanged rather than compiling or rewriting it", async () => {
        const code = "class Playground { static CreateScene() { return 'café'; } }";
        const unicode = btoa(String.fromCharCode(...new TextEncoder().encode(code)));
        const fetchSnippet = vi.fn().mockResolvedValue(Snippet("fallback", { unicode, engine: "WebGL" }));
        const service = CreateDocumentService({ fetchSnippet });

        await service.loadSnippetAsync("#ABC123#2");

        expect(fetchSnippet).toHaveBeenCalledWith("ABC123#2");
        expect(service.document).toMatchObject({ runtime: "classic", backend: "webgl1", language: "TS", entry: "index.ts", files: { "index.ts": code } });
        expect(service.origin).toEqual({ kind: "snippet", id: "ABC123", revision: "2", legacyFormat: true });
        expect(service.metadata.name).toBe("Example");
        expect(service.isDirty).toBe(false);
    });

    it("preserves classic V2 files, import mappings, and entrypoint", async () => {
        const files = { "scene.ts": "import './lib';", "lib.ts": "export const n: number = 1;" };
        const imports = { example: "https://example.com/example.js" };
        const response = Snippet(JSON.stringify({ v: 2, language: "TS", entry: "scene.ts", files, imports }), { version: 2, engine: "WebGPU" });
        const service = CreateDocumentService({ fetchSnippet: async () => response });

        await service.loadSnippetAsync("ABC123");

        expect(service.document).toMatchObject({ runtime: "classic", language: "TS", backend: "webgpu", entry: "scene.ts", files, imports });
        expect(service.origin).toMatchObject({ revision: "0", legacyFormat: true });
    });

    it.each(fixtures)("preserves the historical semantics of V2 corpus fixture $key", async ({ key, engine }) => {
        const envelope = fixtureEnvelopes[key as keyof typeof fixtureEnvelopes];
        const { code, engine: storedEngine } = JSON.parse(envelope.payload);
        const manifest = JSON.parse(code);
        const metadata = { name: envelope.name, description: envelope.description, tags: envelope.tags };
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "SAVE12", version: 0 })));
        try {
            await SaveSnippet({ type: "playground", manifest, engine: storedEngine }, { metadata, snippetUrl: "https://example.com" });
            expect(fetch).toHaveBeenCalledWith("https://example.com", expect.objectContaining({ method: "POST", body: JSON.stringify(envelope) }));
        } finally {
            fetch.mockRestore();
        }

        const service = CreateDocumentService({ fetchSnippet: async () => envelope });
        await service.loadSnippetAsync("LOAD12#0");

        expect(service.document).toMatchObject({
            runtime: "classic",
            backend: engine === "WebGL1" ? "webgl1" : "webgl2",
            language: manifest.language,
            entry: manifest.entry,
            imports: manifest.imports,
        });
        expect(service.document.files).toEqual(manifest.files);
        expect(service.origin).toMatchObject({ legacyFormat: true });
    });

    it("keeps the explicit V3 runtime and sends Lite links to their own Playground", async () => {
        const document = { ...CreateDefaultDocument("esm-module"), framework: { channel: "stable" as const, version: "9.0.0" } };
        const lite = Snippet(JSON.stringify({ v: 2, kind: "babylon-lite", language: "TS", entry: "index.ts", files: { "index.ts": "" }, imports: {} }));
        const fetchSnippet = vi.fn().mockResolvedValueOnce(BuildPlaygroundDocumentEnvelope(document)).mockResolvedValueOnce(lite);
        const service = CreateDocumentService({ fetchSnippet });

        await service.loadSnippetAsync("NEW123");
        await expect(service.loadSnippetAsync("LITE12#3")).rejects.toThrow("https://liteplayground.babylonjs.com/snippet/LITE12/v/3");

        expect(service.document).toEqual(document);
        expect(service.origin).toEqual({ kind: "snippet", id: "NEW123", revision: "0", legacyFormat: false });
    });

    it("restores unsaved edits from only preview storage and blocks sharing without a writer", async () => {
        const storage = CreateStorage();
        const options = { getStorage: () => storage };
        const service = CreateDocumentService(options);

        service.setFileContent("index.js", "edited");
        service.setMetadata({ name: "Unsaved" });
        await expect(service.saveAsync()).rejects.toThrow("not enabled");
        await expect(service.forkAsync()).rejects.toThrow("not enabled");

        const restored = CreateDocumentService(options);
        expect(restored.document.files["index.js"]).toBe("edited");
        expect(restored.metadata.name).toBe("Unsaved");
        expect(restored.origin.kind).toBe("local");
        expect(restored.isDirty).toBe(true);

        restored.newDocument("classic");
        expect(restored.document.runtime).toBe("classic");
        expect(restored.isDirty).toBe(false);
        expect([...storage.items]).toEqual([["snippetRevisions", "legacy revision data"]]);
    });

    it("leaves later edits dirty and restores them on the new revision after a save", async () => {
        const storage = CreateStorage();
        const save = Promise.withResolvers<{ id: string; revision: string }>();
        const writeV3 = vi.fn(() => save.promise);
        const options = { getStorage: () => storage, writeV3 };
        const service = CreateDocumentService(options);
        service.setFileContent("index.js", "first edit");
        const saving = service.saveAsync();
        service.setFileContent("index.js", "second edit");
        service.setMetadata({ name: "Later title" });
        await expect(service.forkAsync()).rejects.toThrow("already in progress");
        save.resolve({ id: "ABC123", revision: "0" });
        await saving;

        expect(writeV3).toHaveBeenCalledWith(expect.objectContaining({ files: { "index.js": "first edit" } }), expect.objectContaining({ name: "" }), undefined);
        expect(service.isDirty).toBe(true);
        const restored = CreateDocumentService({ ...options, fetchSnippet: async () => BuildPlaygroundDocumentEnvelope(CreateDefaultDocument("babylon-esm")) });
        await restored.loadSnippetAsync("ABC123#0");
        expect(restored.document.files["index.js"]).toBe("second edit");
        expect(restored.metadata.name).toBe("Later title");
        expect(restored.isDirty).toBe(true);
    });

    it("forks rather than adding a V3 revision to a classic snippet", async () => {
        const writeV3 = vi.fn(async () => ({ id: "FORK12", revision: "0" }));
        const service = CreateDocumentService({ fetchSnippet: async () => Snippet("function createScene() {}"), writeV3 });

        await service.loadSnippetAsync("ABC123#4");
        await expect(service.saveAsync()).rejects.toThrow("Fork");
        expect(writeV3).not.toHaveBeenCalled();
        await service.forkAsync();

        expect(writeV3).toHaveBeenCalledWith(expect.objectContaining({ runtime: "classic" }), expect.anything(), undefined);
        expect(service.origin).toEqual({ kind: "snippet", id: "FORK12", revision: "0", legacyFormat: false });
        expect(service.isDirty).toBe(false);
    });

    it("does not replace the active document when an earlier load finishes after New", async () => {
        const loaded = Promise.withResolvers<ISnippetServerResponse>();
        const service = CreateDocumentService({ fetchSnippet: () => loaded.promise });
        const loading = service.loadSnippetAsync("ABC123");
        service.newDocument("esm-module");
        const generationAfterNew = service.documentGeneration;
        loaded.resolve(Snippet("function createScene() {}"));
        await loading;

        expect(service.origin).toEqual({ kind: "new" });
        expect(service.document.runtime).toBe("esm-module");
        expect(service.documentGeneration).toBe(generationAfterNew);
    });
});
