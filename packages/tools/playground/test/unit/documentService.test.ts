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
    it("adds, renames, and removes authored files while keeping a valid entry", () => {
        const service = CreateDocumentService();

        service.addFile("helpers/math.js", "export const value = 1;");
        service.addFile("types.d.ts", "export declare const value: number;");
        service.renameFile("index.js", "scene.js");

        expect(service.document.entry).toBe("scene.js");
        expect(service.document.files).toMatchObject({ "scene.js": expect.any(String), "helpers/math.js": "export const value = 1;" });

        service.removeFile("scene.js");
        expect(service.document.entry).toBe("helpers/math.js");
        expect(service.document.files).toEqual({ "helpers/math.js": "export const value = 1;", "types.d.ts": "export declare const value: number;" });
        expect(() => service.removeFile("helpers/math.js")).toThrow("executable");
        service.dispose();
    });

    it("never replaces the entry with a declaration file", () => {
        const service = CreateDocumentService();
        service.addFile("types.d.ts", "export declare const value: number;");
        service.addFile("scene.ts", "export const value = 1;");

        service.removeFile("index.js");
        expect(service.document.entry).toBe("scene.ts");

        expect(() => service.renameFile("scene.ts", "renamed.d.ts")).toThrow("executable");
        expect(service.document.entry).toBe("scene.ts");
        expect(service.document.files).toHaveProperty("scene.ts");
        service.dispose();
    });

    it("rejects duplicate and non-project-relative file paths", () => {
        const service = CreateDocumentService();

        expect(() => service.addFile("../outside.js")).toThrow("project-relative");
        expect(() => service.addFile("C:/scene.js")).toThrow("project-relative");
        expect(() => service.renameFile("index.js", "/scene.js")).toThrow("project-relative");
        expect(() => service.addFile("index.js")).toThrow("already exists");
        service.dispose();
    });

    it("keeps entry-point changes dirty when file contents return to their baseline", async () => {
        const storage = CreateStorage();
        const files = { "index.js": "entry", "helper.js": "helper" };
        const response = Snippet(JSON.stringify({ v: 2, language: "JS", entry: "index.js", files, imports: {} }), { version: 2 });
        const options = { getStorage: () => storage, fetchSnippet: async () => response };
        const service = CreateDocumentService(options);
        await service.loadSnippetAsync("ENTRY1");

        service.removeFile("index.js");
        service.addFile("index.js", "entry");

        expect(service.document.entry).toBe("helper.js");
        expect(service.isDirty).toBe(true);
        expect(service.flushDraft()).toBe(true);

        const restored = CreateDocumentService(options);
        await restored.loadSnippetAsync("ENTRY1");
        expect(restored.document.entry).toBe("helper.js");
        expect(restored.isDirty).toBe(true);
    });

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

        expect(fetchSnippet).toHaveBeenCalledWith("ABC123#2", expect.any(AbortSignal));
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
        expect(service.flushDraft()).toBe(true);

        const restored = CreateDocumentService(options);
        expect(restored.document.files["index.js"]).toBe("edited");
        expect(restored.metadata.name).toBe("Unsaved");
        expect(restored.origin.kind).toBe("local");
        expect(restored.isDirty).toBe(true);

        restored.newDocument("classic", { discardUnsavedChanges: true });
        expect(restored.document.runtime).toBe("classic");
        expect(restored.isDirty).toBe(false);
        expect([...storage.items]).toEqual([["snippetRevisions", "legacy revision data"]]);
    });

    it("coalesces edits and removes the draft when both source and metadata return to the loaded baseline", async () => {
        vi.useFakeTimers();
        try {
            const storage = CreateStorage();
            const write = vi.spyOn(storage, "setItem");
            const options = { getStorage: () => storage, fetchSnippet: async () => Snippet("original") };
            const service = CreateDocumentService(options);
            await service.loadSnippetAsync("ABC123");
            service.setFileContent("index.js", "edit");
            service.setFileContent("index.js", "final edit");
            service.setMetadata({ name: "Edited title" });
            expect(write).not.toHaveBeenCalled();
            await vi.runOnlyPendingTimersAsync();
            expect(write).toHaveBeenCalledTimes(1);

            service.setFileContent("index.js", "original");
            expect(service.isDirty).toBe(true);
            service.setMetadata({ name: "Example" });
            expect(service.isDirty).toBe(false);
            expect(service.flushDraft()).toBe(false);
            expect(storage.items.size).toBe(1);
            const restored = CreateDocumentService(options);
            await restored.loadSnippetAsync("ABC123");
            expect(restored.isDirty).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([
        ["getItem", "flush"],
        ["removeItem", "dispose"],
    ] as const)("retries clean-draft cleanup when %s fails before %s", async (method, retry) => {
        vi.useFakeTimers();
        try {
            const storage = CreateStorage();
            const reportError = vi.fn();
            const options = { getStorage: () => storage, fetchSnippet: async () => Snippet("original"), reportError };
            const service = CreateDocumentService(options);
            await service.loadSnippetAsync("ABC123");
            service.setFileContent("index.js", "edit");
            expect(service.flushDraft()).toBe(true);

            vi.spyOn(storage, method).mockImplementationOnce(() => {
                throw new Error("storage unavailable");
            });
            service.setFileContent("index.js", "original");
            await vi.runOnlyPendingTimersAsync();
            expect(service.isDirty).toBe(false);
            expect(storage.items.size).toBe(2);
            expect(reportError).toHaveBeenCalledOnce();

            if (retry === "flush") {
                service.flushDraft();
            } else {
                service.dispose();
            }
            const reopened = CreateDocumentService(options);
            await reopened.loadSnippetAsync("ABC123");
            expect(reopened.document.files["index.js"]).toBe("original");
            expect(reopened.isDirty).toBe(false);
            expect(storage.items.size).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it("round-trips legacy file spellings and recovers only the requested revision when offline", async () => {
        const storage = CreateStorage();
        const entry = "./index.js";
        const files = { [entry]: "original", "lib.js": "export const n = 0;", "./lib.js": "export const n = 1;" };
        const response = Snippet(JSON.stringify({ v: 2, language: "JS", entry, files, imports: {} }), { version: 2 });
        const service = CreateDocumentService({ getStorage: () => storage, fetchSnippet: async () => response });
        await service.loadSnippetAsync("ABC123#2");
        service.setFileContent(entry, "edited");
        expect(service.flushDraft()).toBe(true);

        const offline = CreateDocumentService({
            getStorage: () => storage,
            fetchSnippet: vi.fn().mockRejectedValue(new Error("offline")),
            reportError: vi.fn(),
        });
        await expect(offline.loadSnippetAsync("ABC123#3")).rejects.toThrow("offline");
        await offline.loadSnippetAsync("ABC123#2");
        expect(offline.document).toMatchObject({ entry, files: { ...files, [entry]: "edited" } });
        expect(offline.origin).toEqual({ kind: "snippet", id: "ABC123", revision: "2", legacyFormat: true });
        expect(offline.isDirty).toBe(true);

        const online = CreateDocumentService({ getStorage: () => storage, fetchSnippet: async () => response });
        await online.loadSnippetAsync("ABC123#2");
        online.setFileContent(entry, files[entry]);
        expect(online.isDirty).toBe(false);
    });

    it("refuses to merge colliding legacy paths when saving a copy", async () => {
        const entry = "./index.js";
        const files = { [entry]: "original", "index.js": "other" };
        const response = Snippet(JSON.stringify({ v: 2, language: "JS", entry, files, imports: {} }), { version: 2 });
        const writeV3 = vi.fn(async () => ({ id: "COPY", revision: "0" }));
        const service = CreateDocumentService({ fetchSnippet: async () => response, writeV3 });
        await service.loadSnippetAsync("ABC123#2");

        await expect(service.forkAsync()).rejects.toThrow("both become 'index.js'");
        expect(writeV3).not.toHaveBeenCalled();
        expect(service.document.files).toEqual(files);
        expect(service.origin).toMatchObject({ id: "ABC123", revision: "2", legacyFormat: true });
    });

    it("resumes the separate workspace draft on New from a clean snippet", async () => {
        const storage = CreateStorage();
        const service = CreateDocumentService({ getStorage: () => storage, fetchSnippet: async () => Snippet("remote") });
        service.setFileContent("index.js", "local draft");
        await service.loadSnippetAsync("ABC123");
        expect(service.isDirty).toBe(false);

        service.newDocument("babylon-esm");
        expect(service.origin.kind).toBe("local");
        expect(service.document).toMatchObject({ runtime: "classic", files: { "index.js": "local draft" } });
        expect(service.isDirty).toBe(true);
    });

    it("does not resurrect the previous draft if New follows an undo before the draft timer fires", () => {
        const storage = CreateStorage();
        const service = CreateDocumentService({ getStorage: () => storage });
        const original = service.document.files["index.js"];
        service.setFileContent("index.js", "local draft");
        expect(service.flushDraft()).toBe(true);
        service.setFileContent("index.js", original);
        expect(service.isDirty).toBe(false);
        service.newDocument("babylon-esm");

        const restored = CreateDocumentService({ getStorage: () => storage });
        expect(restored.document.files["index.js"]).toBe(original);
        expect(restored.origin.kind).toBe("new");
    });

    it.each([false, true])("preserves the draft another tab wrote before New (loaded an earlier draft: %s)", async (loadOlderDraft) => {
        const storage = CreateStorage();
        const options = { getStorage: () => storage, fetchSnippet: async () => Snippet("original") };
        const other = CreateDocumentService(options);
        const current = CreateDocumentService(options);
        await other.loadSnippetAsync("ABC123");
        if (loadOlderDraft) {
            other.setFileContent("index.js", "earlier");
            expect(other.flushDraft()).toBe(true);
        }
        await current.loadSnippetAsync("ABC123");
        other.setFileContent("index.js", "other tab's latest draft");
        expect(other.flushDraft()).toBe(true);
        expect(current.flushDraft()).toBe(false);

        if (loadOlderDraft) {
            expect(() => current.newDocument("classic")).toThrow("Confirm before discarding");
            current.newDocument("classic", { discardUnsavedChanges: true });
        } else {
            current.newDocument("classic");
        }
        await current.loadSnippetAsync("ABC123");
        expect(current.document.files["index.js"]).toBe("other tab's latest draft");
    });

    it.each([false, true])("reads the latest draft after an in-flight snippet request settles (offline: %s)", async (offline) => {
        const storage = CreateStorage();
        const response = Snippet("original");
        const pending = Promise.withResolvers<ISnippetServerResponse>();
        const other = CreateDocumentService({ getStorage: () => storage, fetchSnippet: async () => response });
        const current = CreateDocumentService({ getStorage: () => storage, fetchSnippet: () => pending.promise, reportError: vi.fn() });
        await other.loadSnippetAsync("ABC123#2");
        const loading = current.loadSnippetAsync("ABC123#2");
        other.setFileContent("index.js", "written while fetching");
        expect(other.flushDraft()).toBe(true);
        if (offline) {
            pending.reject(new Error("offline"));
        } else {
            pending.resolve(response);
        }
        await loading;

        expect(current.document.files["index.js"]).toBe("written while fetching");
        expect(current.isDirty).toBe(true);
    });

    it("does not discard a newer draft from another tab when reopening the same revision", async () => {
        const storage = CreateStorage();
        const response = Snippet("original");
        const pending = Promise.withResolvers<ISnippetServerResponse>();
        const other = CreateDocumentService({ getStorage: () => storage, fetchSnippet: async () => response });
        const current = CreateDocumentService({ getStorage: () => storage, fetchSnippet: vi.fn().mockResolvedValueOnce(response).mockReturnValue(pending.promise) });
        await other.loadSnippetAsync("ABC123");
        other.setFileContent("index.js", "earlier");
        expect(other.flushDraft()).toBe(true);
        await current.loadSnippetAsync("ABC123");
        other.setFileContent("index.js", "different");
        expect(other.flushDraft()).toBe(true);
        expect(current.flushDraft()).toBe(false);

        const loading = current.loadSnippetAsync("ABC123", { discardUnsavedChanges: true });
        other.setFileContent("index.js", "newest");
        expect(other.flushDraft()).toBe(true);
        pending.resolve(response);
        await loading;

        expect(current.document.files["index.js"]).toBe("newest");
        expect(current.flushDraft()).toBe(true);
    });

    it("does not restore the stored copy of a draft explicitly discarded on reopening", async () => {
        const storage = CreateStorage();
        const reportError = vi.fn();
        const service = CreateDocumentService({ getStorage: () => storage, fetchSnippet: async () => Snippet("original"), reportError });
        await service.loadSnippetAsync("ABC123");
        service.setFileContent("index.js", "stored edit");
        expect(service.flushDraft()).toBe(true);
        vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
            throw new Error("quota exceeded");
        });
        service.setFileContent("index.js", "edit that could not be stored");

        await service.loadSnippetAsync("ABC123", { discardUnsavedChanges: true });

        expect(service.document.files["index.js"]).toBe("original");
        expect(service.isDirty).toBe(false);
        expect(storage.items.size).toBe(1);
    });

    it("blocks Open when the latest edit could not be stored unless the user discards it", async () => {
        const storage = CreateStorage();
        const reportError = vi.fn();
        const fetchSnippet = vi.fn(async () => Snippet("remote"));
        const service = CreateDocumentService({ getStorage: () => storage, fetchSnippet, reportError });
        service.setFileContent("index.js", "older draft");
        expect(service.flushDraft()).toBe(true);
        vi.spyOn(storage, "setItem").mockImplementation(() => {
            throw new Error("quota exceeded");
        });
        service.setFileContent("index.js", "latest draft");
        await expect(service.loadSnippetAsync("ABC123")).rejects.toThrow("Confirm before discarding");
        expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ cause: expect.objectContaining({ message: "quota exceeded" }) }));
        expect(fetchSnippet).not.toHaveBeenCalled();
        expect(service.document.files["index.js"]).toBe("latest draft");
        expect(service.isDirty).toBe(true);

        await service.loadSnippetAsync("ABC123", { discardUnsavedChanges: true });
        expect(service.document.files["index.js"]).toBe("remote");
        expect(storage.items.size).toBe(1);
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

    it("does not discard edits made after the user confirmed Open", async () => {
        const response = Promise.withResolvers<ISnippetServerResponse>();
        const service = CreateDocumentService({ fetchSnippet: () => response.promise });
        service.setFileContent("index.js", "before confirming");
        const loading = service.loadSnippetAsync("ABC123", { discardUnsavedChanges: true });
        service.setFileContent("index.js", "after confirming");
        response.resolve(Snippet("remote"));
        await loading;

        expect(service.document.files["index.js"]).toBe("after confirming");
        expect(service.documentGeneration).toBe(0);
        service.dispose();
    });
});
