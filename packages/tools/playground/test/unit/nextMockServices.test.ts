import { describe, expect, it } from "vitest";

import { type IDocumentService, type IEditorService, type IResolverService, type IRunService } from "../../src/next/contracts/services";
import { MockDocumentServiceDefinition, MockEditorServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition } from "../../src/next/mocks/mockServices";

function CreateDocumentAndEditor() {
    const documentService = MockDocumentServiceDefinition.factory() as IDocumentService;
    const editorService = (MockEditorServiceDefinition.factory as (document: IDocumentService) => IEditorService)(documentService);
    return { documentService, editorService };
}

describe("Playground next mock services", () => {
    it("falls back to the new entry when the active file disappears", () => {
        const { documentService, editorService } = CreateDocumentAndEditor();
        documentService.setFileContent("other.js", "");
        editorService.reveal("other.js");

        documentService.newDocument("esm-module", { discardUnsavedChanges: true });

        expect(editorService.activeFile).toBe("index.js");
        expect(documentService.document.files["index.js"]).toContain("export default");
    });

    it("resets metadata when the document is replaced", () => {
        const { documentService } = CreateDocumentAndEditor();
        documentService.setMetadata({ name: "Old title", tags: "old" });

        documentService.newDocument("babylon-esm", { discardUnsavedChanges: true });

        expect(documentService.metadata).toEqual({ name: "", description: "", tags: "" });
        expect(documentService.isDirty).toBe(false);
    });

    it("only increments document generation when replacing the document", async () => {
        const { documentService } = CreateDocumentAndEditor();
        const initialGeneration = documentService.documentGeneration;
        const observed: number[] = [];
        documentService.onChanged.add(() => observed.push(documentService.documentGeneration));

        documentService.setFileContent("index.js", "edited");
        documentService.setMetadata({ name: "Title" });
        await documentService.saveAsync();
        await documentService.forkAsync();
        documentService.newDocument("babylon-esm");
        await documentService.loadSnippetAsync("mock#0");
        await documentService.loadSnippetAsync("mock#0");

        expect(observed).toEqual([initialGeneration, initialGeneration, initialGeneration, initialGeneration, initialGeneration + 1, initialGeneration + 2, initialGeneration + 3]);
    });

    it("requires discard confirmation before opening a snippet over edits in the mock editor", async () => {
        const { documentService } = CreateDocumentAndEditor();
        documentService.setFileContent("index.js", "edited");

        await expect(documentService.loadSnippetAsync("mock#2")).rejects.toThrow("Confirm before discarding");
        expect(documentService.document.files["index.js"]).toBe("edited");
        await documentService.loadSnippetAsync("#mock#2", { discardUnsavedChanges: true });
        expect(documentService.origin).toMatchObject({ kind: "snippet", id: "mock", revision: "2" });
    });

    it("keeps console history for the latest run only and reports the effective backend", async () => {
        const runService = MockRunServiceDefinition.factory() as IRunService;
        const snapshot = { framework: { channel: "stable" }, importMap: {}, resolution: { policyVersion: 0, dependencies: {} } } as const;

        await runService.runAsync({ ...snapshot, runtime: "babylon-esm", backend: "webgpu", entry: "first.js", modules: {} });
        expect(runService.backend).toBe("webgpu");

        await runService.runAsync({ ...snapshot, runtime: "esm-module", backend: "auto", entry: "second.js", modules: {} });
        expect(runService.console.map((entry) => entry.text)).toEqual(["Mock run of second.js"]);
        expect(runService.backend).toBeUndefined();
    });

    it("copies the framework pin into the execution snapshot", async () => {
        const { documentService } = CreateDocumentAndEditor();
        const resolverService = MockResolverServiceDefinition.factory() as IResolverService;
        const version = documentService.document.framework.version;

        const snapshot = await resolverService.createSnapshotAsync(documentService.document);
        snapshot.framework.version = "changed";

        expect(documentService.document.framework.version).toBe(version);
    });
});
