// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type IToastService } from "shared-ui-components/modularTool/services/toastService";

import { CurrentPlaygroundLink, WorkspaceCommandBar } from "../../src/next/components/workspaceToolbar";
import { type IExecutionSnapshot } from "../../src/next/contracts/runner";
import { type IDocumentService, type IResolverService, type IRunService } from "../../src/next/contracts/services";
import { CreateDocumentService } from "../../src/next/document/documentService";
import { MockDocumentServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition } from "../../src/next/mocks/mockServices";
import { type WorkspaceAvailability, MakeWorkspaceActions } from "../../src/next/shell/workspaceActions";

const Disposers: (() => void)[] = [];

afterEach(() => {
    Disposers.splice(0).forEach((dispose) => dispose());
    window.history.replaceState(null, "", "/");
});

function CreateWorkspace(availability: WorkspaceAvailability = { run: true, save: true }, documentService = MockDocumentServiceDefinition.factory() as IDocumentService) {
    const resolverService = MockResolverServiceDefinition.factory() as IResolverService;
    const runService = MockRunServiceDefinition.factory() as IRunService;
    const toastService = { showToast: vi.fn() } satisfies IToastService;
    const actions = MakeWorkspaceActions(document, documentService, resolverService, runService, toastService, availability);
    Disposers.push(actions.dispose);
    return { actions, documentService, resolverService, runService, toastService };
}

describe("Playground next workspace actions", () => {
    it("forwards only the raw snapshot ref to Classic, preserving literal plus signs", () => {
        const documentService = MockDocumentServiceDefinition.factory() as IDocumentService;
        window.history.replaceState(null, "", "/?not-snapshot=ignored&snapshot=refs/heads/feature+fix&local-preview=1");
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        const container = document.body.appendChild(document.createElement("div"));
        const root = createRoot(container);
        try {
            act(() => root.render(createElement(CurrentPlaygroundLink, { documentService })));
            expect(container.querySelector("a")?.getAttribute("href")).toMatch(/\?snapshot=refs\/heads\/feature\+fix$/);
        } finally {
            act(() => root.unmount());
            container.remove();
            vi.unstubAllGlobals();
        }
    });

    it("does not save or run with unavailable services, even through the shortcuts", async () => {
        const { actions, documentService, resolverService } = CreateWorkspace({ run: false, save: false });
        const save = vi.spyOn(documentService, "saveAsync");
        const resolve = vi.spyOn(resolverService, "createSnapshotAsync");
        documentService.setFileContent("index.js", "// Keep my changes");

        for (const keys of [
            { key: "s", ctrlKey: true },
            { key: "s", metaKey: true },
            { key: "Enter", altKey: true },
        ]) {
            const event = new KeyboardEvent("keydown", { ...keys, cancelable: true });
            document.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(false);
        }
        await actions.saveAsync();
        await actions.runAsync();

        expect(save).not.toHaveBeenCalled();
        expect(resolve).not.toHaveBeenCalled();
        expect(documentService.isDirty).toBe(true);
    });

    it("runs and saves with the shortcuts before the editor can consume them", async () => {
        const { documentService, runService } = CreateWorkspace();
        const run = vi.spyOn(runService, "runAsync");
        const save = vi.spyOn(documentService, "saveAsync");
        const editor = document.createElement("textarea");
        editor.addEventListener("keydown", (event) => event.stopPropagation());
        document.body.appendChild(editor);
        Disposers.push(() => editor.remove());

        const runEvent = new KeyboardEvent("keydown", { key: "Enter", altKey: true, bubbles: true, cancelable: true });
        editor.dispatchEvent(runEvent);
        expect(runEvent.defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());

        for (const modifiers of [{ ctrlKey: true }, { metaKey: true }]) {
            documentService.setFileContent("index.js", "// Save from the editor");
            const saveEvent = new KeyboardEvent("keydown", { key: "s", ...modifiers, bubbles: true, cancelable: true });
            editor.dispatchEvent(saveEvent);
            expect(saveEvent.defaultPrevented).toBe(true);
            await vi.waitFor(() => expect(documentService.isDirty).toBe(false));
        }
        expect(save).toHaveBeenCalledTimes(2);
    });

    it("publishes only with an injected writer and keeps an edit made during Save unshareable", async () => {
        const pending = Promise.withResolvers<{ id: string; revision: string }>();
        const writeV3 = vi.fn(() => pending.promise);
        const service = CreateDocumentService({ writeV3 });
        const { actions } = CreateWorkspace({ run: false, save: true }, service);
        Disposers.push(() => service.dispose());
        service.setFileContent("index.js", "first edit");
        const save = actions.saveAsync();
        await vi.waitFor(() =>
            expect(writeV3).toHaveBeenCalledWith(expect.objectContaining({ files: { "index.js": "first edit" } }), expect.objectContaining({ name: "" }), undefined)
        );
        service.setFileContent("index.js", "later edit");
        pending.resolve({ id: "SAVED", revision: "2" });
        await save;

        expect(window.location.hash).toBe("#SAVED#2");
        expect(service.document.files["index.js"]).toBe("later edit");
        expect(service.isDirty).toBe(true);
        expect(actions.canShare).toBe(false);
    });

    it.each(["fulfills", "rejects"] as const)("cancels snapshot creation when the resolver later %s", async (outcome) => {
        const { actions, documentService, resolverService, runService, toastService } = CreateWorkspace();
        const snapshot = await resolverService.createSnapshotAsync(documentService.document);
        const pending = Promise.withResolvers<IExecutionSnapshot>();
        const resolve = vi.spyOn(resolverService, "createSnapshotAsync").mockReturnValueOnce(pending.promise);
        const run = vi.spyOn(runService, "runAsync");

        const first = actions.runAsync();
        const signal = resolve.mock.calls[0]?.[1];
        expect(actions.canStop).toBe(true);
        await actions.stopAsync();
        expect(signal?.aborted).toBe(true);
        expect(actions.canRun).toBe(true);

        if (outcome === "fulfills") {
            pending.resolve(snapshot);
        } else {
            pending.reject(new Error("Late resolver failure"));
        }
        await first;
        expect(run).not.toHaveBeenCalled();
        expect(actions.runState).toBe("stopped");
        expect(toastService.showToast).not.toHaveBeenCalled();

        await actions.runAsync();
        expect(run).toHaveBeenCalledOnce();
        expect(actions.runState).toBe("running");
    });

    it("publishes preparation failures and Inspector support as observable workspace state", async () => {
        const { actions, resolverService, runService } = CreateWorkspace();
        vi.spyOn(resolverService, "createSnapshotAsync").mockRejectedValueOnce({ phase: "resolve", message: "Dependency unavailable", file: "index.js" });

        await actions.runAsync();

        expect(actions.preparationErrors).toEqual([{ phase: "resolve", message: "Dependency unavailable", file: "index.js" }]);
        expect(actions.runState).toBe("failed");

        vi.spyOn(resolverService, "createSnapshotAsync").mockResolvedValueOnce({
            runtime: "babylon-esm",
            backend: "auto",
            framework: { channel: "stable" },
            entry: "index.js",
            modules: { "index.js": "" },
            importMap: {},
            resolution: { policyVersion: 1, dependencies: {} },
        });
        await actions.runAsync();
        expect(actions.preparationErrors).toEqual([]);
        expect(actions.inspectorSupported).toBe(true);

        await actions.stopAsync();
        expect(actions.inspectorSupported).toBe(false);
        expect(runService.state).toBe("stopped");
    });

    it("re-enables the rendered Run button after Stop before the cancelled resolver settles", async () => {
        const { actions, documentService, resolverService, runService } = CreateWorkspace();
        const snapshot = await resolverService.createSnapshotAsync(documentService.document);
        const pending = Promise.withResolvers<IExecutionSnapshot>();
        vi.spyOn(resolverService, "createSnapshotAsync").mockReturnValueOnce(pending.promise);
        const run = vi.spyOn(runService, "runAsync");

        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        const container = document.body.appendChild(document.createElement("div"));
        const root = createRoot(container);
        try {
            act(() => root.render(createElement(WorkspaceCommandBar, { actions, documentService, runService })));
            const buttons = Array.from(container.querySelectorAll("button"));
            const runButton = buttons.find((button) => button.textContent === "Run")!;
            const stopButton = buttons.find((button) => button.textContent === "Stop")!;
            act(() => runButton.click());
            expect(runButton.disabled).toBe(true);
            expect(stopButton.disabled).toBe(false);

            await act(async () => stopButton.click());
            expect(runButton.disabled).toBe(false);
            expect(run).not.toHaveBeenCalled();

            await act(async () => runButton.click());
            expect(run).toHaveBeenCalledOnce();
        } finally {
            await act(async () => pending.resolve(snapshot));
            act(() => root.unmount());
            container.remove();
            vi.unstubAllGlobals();
        }
        expect(run).toHaveBeenCalledOnce();
    });

    it("preserves edits made while New waits for the preview to stop", async () => {
        const { actions, documentService, runService, toastService } = CreateWorkspace();
        await actions.runAsync();
        documentService.setFileContent("index.js", "// The edits the user confirmed discarding");
        const stop = runService.stopAsync;
        const pending = Promise.withResolvers<void>();
        vi.spyOn(runService, "stopAsync").mockImplementationOnce(async () => {
            await pending.promise;
            await stop();
        });

        const replacement = actions.newDocumentAsync();
        documentService.setFileContent("index.js", "// A newer edit");
        pending.resolve();
        await replacement;

        expect(documentService.document.files["index.js"]).toBe("// A newer edit");
        expect(documentService.isDirty).toBe(true);
        expect(actions.runState).toBe("stopped");
        expect(toastService.showToast).toHaveBeenCalledWith(expect.stringContaining("Choose New again"), { intent: "warning" });
    });

    it("creates the selected runtime without changing plain New behavior", async () => {
        const { actions, documentService } = CreateWorkspace();

        await actions.newDocumentAsync(false, "babylon-esm");
        expect(documentService.document.runtime).toBe("babylon-esm");
        expect(documentService.document.files["index.js"]).toContain('from "@babylonjs/core"');

        await actions.newDocumentAsync();
        expect(documentService.document.runtime).toBe("babylon-esm");

        await actions.newDocumentAsync(false, "esm-module");
        expect(documentService.document.runtime).toBe("esm-module");
        expect(documentService.document.files["index.js"]).toContain("export default function");
    });

    it("keeps Back, Forward, Back routed to history while the preview stops", async () => {
        const { actions, documentService, runService } = CreateWorkspace();
        await actions.openSnippetAsync("A");
        await actions.openSnippetAsync("B");
        await actions.runAsync();
        const stop = runService.stopAsync;
        const previewStop = Promise.withResolvers<void>();
        const stopping = vi.spyOn(runService, "stopAsync").mockImplementation(async () => {
            await previewStop.promise;
            await stop();
        });
        const pendingSave = Promise.withResolvers<never>();
        vi.spyOn(documentService, "forkAsync").mockReturnValueOnce(pendingSave.promise);

        const traverse = (hash: string) => {
            window.history.replaceState(null, "", hash);
            window.dispatchEvent(new PopStateEvent("popstate"));
            window.dispatchEvent(new HashChangeEvent("hashchange"));
        };
        const saving = actions.saveAsAsync();
        traverse("#A");
        pendingSave.reject(new Error("Save rejected"));
        await saving;
        expect(stopping).toHaveBeenCalledOnce();
        try {
            traverse("#B");
            traverse("#A");
            expect(window.location.hash).toBe("#A");
            expect(documentService.origin).toMatchObject({ id: "B" });
        } finally {
            previewStop.resolve();
        }
        await vi.waitFor(() => expect(documentService.origin).toMatchObject({ id: "A" }));
        expect(window.location.hash).toBe("#A");
        expect(stopping).toHaveBeenCalledOnce();
    });

    it("cancels a queued rerun without stopping the previous preview twice", async () => {
        const { actions, resolverService, runService, toastService } = CreateWorkspace();
        await actions.runAsync();
        const resolve = vi.spyOn(resolverService, "createSnapshotAsync");
        const run = vi.spyOn(runService, "runAsync");
        const stop = runService.stopAsync;
        const pending = Promise.withResolvers<void>();
        const stopPreview = vi.spyOn(runService, "stopAsync").mockImplementationOnce(async () => {
            await pending.promise;
            await stop();
        });

        const rerun = actions.runAsync();
        const canStopDuringTeardown = actions.canStop;
        await actions.stopAsync();
        const canRunDuringTeardown = actions.canRun;
        const canStopAfterCancellation = actions.canStop;
        pending.resolve();
        await rerun;

        expect(canStopDuringTeardown).toBe(true);
        expect(canRunDuringTeardown).toBe(false);
        expect(canStopAfterCancellation).toBe(false);
        expect(stopPreview).toHaveBeenCalledOnce();
        expect(resolve).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        expect(actions.runState).toBe("stopped");
        expect(actions.canRun).toBe(true);
        expect(toastService.showToast).not.toHaveBeenCalled();
    });

    it("stops the previous preview before publishing preparation or failure of a rerun", async () => {
        const { actions, resolverService, runService, toastService } = CreateWorkspace();
        const run = vi.spyOn(runService, "runAsync");
        await actions.runAsync();
        expect(runService.backend).toBe("webgl2");
        expect(runService.fps).toBe(60);
        const pending = Promise.withResolvers<IExecutionSnapshot>();
        const started = Promise.withResolvers<void>();
        vi.spyOn(resolverService, "createSnapshotAsync").mockImplementationOnce(() => {
            started.resolve();
            return pending.promise;
        });

        const rerun = actions.runAsync();
        await started.promise;
        expect(actions.runState).toBe("preparing");
        expect(runService.backend).toBeUndefined();
        expect(runService.fps).toBeUndefined();

        pending.reject(new Error("Invalid source"));
        await rerun;
        expect(actions.runState).toBe("failed");
        expect(run).toHaveBeenCalledOnce();
        expect(runService.backend).toBeUndefined();
        expect(runService.fps).toBeUndefined();
        expect(actions.canRun).toBe(true);
        expect(toastService.showToast).toHaveBeenCalledWith("Could not run the snippet: Invalid source", { intent: "error" });
    });
});
