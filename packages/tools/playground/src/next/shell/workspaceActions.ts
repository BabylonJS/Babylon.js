import { Observable } from "core/Misc/observable";
import { type IToastService } from "shared-ui-components/modularTool/services/toastService";

import { type DeepReadonly, type IPlaygroundDocument, type IResolutionSnapshot } from "../contracts/document";
import { type IExecutionSnapshot, type IRunError, type RunState } from "../contracts/runner";
import { type IDocumentService, type IResolverService, type IRunService, type ResolveSaveSnapshot } from "../contracts/services";

export type WorkspaceActions = ReturnType<typeof MakeWorkspaceActions>;
export type WorkspaceAvailability = {
    /** The runner actually executes the current snippet. */
    readonly run: boolean;
    /** The document service persists recoverable revisions. */
    readonly save: boolean;
};

/**
 * Coordinates shell commands that need more than one Playground service.
 * @param ownerDocument The document that receives workspace shortcuts.
 * @param documentService Owns the current snippet.
 * @param resolverService Prepares the runnable snapshot.
 * @param runService Owns the preview runtime.
 * @param toastService Reports command failures.
 * @param availability Commands backed by real services in this entry point.
 * @returns The disposable workspace commands and their observable UI state.
 */
export function MakeWorkspaceActions(
    ownerDocument: Document,
    documentService: IDocumentService,
    resolverService: IResolverService,
    runService: IRunService,
    toastService: IToastService,
    availability: WorkspaceAvailability
) {
    const onChanged = new Observable<void>();
    const ownerWindow = ownerDocument.defaultView;
    let activeRun: AbortController | undefined;
    let runStateOverride: Extract<RunState, "preparing" | "failed"> | undefined;
    let preparationErrors: readonly IRunError[] = [];
    let inspectorSupported = false;
    let frameworkVersion: string | undefined;
    let lastResolution: { document: DeepReadonly<IPlaygroundDocument>; resolution: IResolutionSnapshot | undefined } | undefined;
    let saveNavigation: { changed: boolean } | undefined;
    let historyLoad: { hash: string; abort: AbortController } | undefined;
    let historyStop: Promise<boolean> | undefined;
    let historyRestoreFailed = false;
    let isSaving = false;
    let isLoading = false;
    let isStopping = false;
    let disposed = false;

    const reportError = (action: string, error: unknown) => {
        if (!disposed) {
            const message = typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);
            toastService.showToast(`${action}: ${message}`, { intent: "error" });
        }
    };

    const stopPreviewAsync = async () => {
        isStopping = true;
        try {
            onChanged.notifyObservers();
            await runService.stopAsync();
            return true;
        } catch (error) {
            reportError("Could not stop the preview", error);
            return false;
        } finally {
            isStopping = false;
        }
    };

    const snippetHash = () => {
        const { origin } = documentService;
        if (origin.kind !== "snippet") {
            return "";
        }
        return origin.revision === "0" ? `#${origin.id}` : `#${origin.id}#${origin.revision}`;
    };

    const updateHash = () => {
        if (ownerWindow) {
            const url = new URL(ownerWindow.location.href);
            url.hash = snippetHash();
            if (url.href !== ownerWindow.location.href) {
                ownerWindow.history.replaceState(ownerWindow.history.state, "", url);
            }
        }
    };

    const stopBeforeReplacingAsync = async (retryCommand: string) => {
        let documentChanged = false;
        const observer = documentService.onChanged.add(() => {
            documentChanged = true;
        });
        try {
            if (!(await actions.stopAsync()) || disposed) {
                return false;
            }
            if (documentChanged) {
                toastService.showToast(`The snippet changed while stopping the preview. Choose ${retryCommand} again to continue.`, { intent: "warning" });
                return false;
            }
            return true;
        } finally {
            observer.remove(true);
        }
    };

    const saveResolution = (snapshot: IExecutionSnapshot) => (snapshot.hasUnverifiedImports ? undefined : snapshot.resolution);

    const persistAsync = async (saveAs: boolean) => {
        if (!actions.canSave) {
            return;
        }
        const startUrl = ownerWindow?.location.href;
        const navigation = { changed: false };
        saveNavigation = navigation;
        const leftSaveEntry = () => navigation.changed || ownerWindow?.location.href !== startUrl;
        const resolveSnapshotAsync: ResolveSaveSnapshot = async (document, signal) =>
            lastResolution?.document === document ? lastResolution.resolution : saveResolution(await resolverService.createSnapshotAsync(document, signal));
        isSaving = true;
        onChanged.notifyObservers();
        try {
            const result = await (saveAs || (documentService.origin.kind === "snippet" && documentService.origin.legacyFormat)
                ? documentService.forkAsync(resolveSnapshotAsync)
                : documentService.saveAsync(resolveSnapshotAsync));
            if (!disposed) {
                if (leftSaveEntry()) {
                    toastService.showToast(`Snippet saved as ${result.id}#${result.revision}.`, { intent: "success" });
                } else {
                    updateHash();
                }
            }
        } catch (error) {
            reportError("Could not save the snippet", error);
        } finally {
            isSaving = false;
            saveNavigation = undefined;
            if (!disposed && ownerWindow && leftSaveEntry()) {
                void restoreHistoryAsync(ownerWindow.location.hash);
            } else {
                onChanged.notifyObservers();
            }
        }
    };

    const actions = {
        onChanged,
        availability,
        get runState() {
            return runStateOverride ?? runService.state;
        },
        get frameworkVersion() {
            return frameworkVersion;
        },
        get preparationErrors() {
            return preparationErrors;
        },
        get inspectorSupported() {
            return inspectorSupported;
        },
        get isSaving() {
            return isSaving;
        },
        get historyRestoreFailed() {
            return historyRestoreFailed;
        },
        get canChangeDocument() {
            return !disposed && !isSaving && !isLoading && !historyLoad && !isStopping;
        },
        get canSave() {
            return availability.save && actions.canChangeDocument && !historyRestoreFailed;
        },
        get canShare() {
            return actions.canChangeDocument && !historyRestoreFailed && !documentService.isDirty && documentService.origin.kind === "snippet";
        },
        get canRun() {
            return availability.run && !disposed && !activeRun && !isLoading && !historyLoad && !historyRestoreFailed && !isStopping && runService.state !== "preparing";
        },
        get canStop() {
            return (
                availability.run &&
                !disposed &&
                ((activeRun !== undefined && !activeRun.signal.aborted) || (!isStopping && (runService.state === "preparing" || runService.state === "running")))
            );
        },
        runAsync: async () => {
            if (!actions.canRun) {
                return;
            }
            const request = new AbortController();
            activeRun = request;
            try {
                if (runService.state === "running" && (!(await stopPreviewAsync()) || request.signal.aborted)) {
                    return;
                }
                runStateOverride = "preparing";
                preparationErrors = [];
                inspectorSupported = false;
                frameworkVersion = undefined;
                onChanged.notifyObservers();
                const document = documentService.document;
                const snapshot = await resolverService.createSnapshotAsync(document, request.signal);
                if (request.signal.aborted) {
                    return;
                }
                lastResolution = { document, resolution: saveResolution(snapshot) };
                frameworkVersion = snapshot.framework.version ?? snapshot.resolution.dependencies["@babylonjs/core"]?.version;
                inspectorSupported = snapshot.runtime === "babylon-esm";
                runStateOverride = undefined;
                const running = runService.runAsync(snapshot);
                onChanged.notifyObservers();
                await running;
            } catch (error) {
                if (!request.signal.aborted) {
                    const detail = error as Partial<IRunError> | null | undefined;
                    preparationErrors = [
                        {
                            phase: detail?.phase === "resolve" ? "resolve" : "compile",
                            message: typeof detail?.message === "string" ? detail.message : String(error),
                            file: typeof detail?.file === "string" ? detail.file : undefined,
                            line: typeof detail?.line === "number" ? detail.line : undefined,
                            column: typeof detail?.column === "number" ? detail.column : undefined,
                            stack: typeof detail?.stack === "string" ? detail.stack : undefined,
                        },
                    ];
                    runStateOverride = "failed";
                    reportError("Could not run the snippet", error);
                }
            } finally {
                if (activeRun === request) {
                    activeRun = undefined;
                    onChanged.notifyObservers();
                }
            }
        },
        stopAsync: async () => {
            if (!actions.canStop) {
                return true;
            }
            activeRun?.abort();
            if (isStopping) {
                // The old preview is already stopping; cancel only the queued launch.
                onChanged.notifyObservers();
                return true;
            }
            activeRun = undefined;
            runStateOverride = undefined;
            inspectorSupported = false;
            try {
                return await stopPreviewAsync();
            } finally {
                onChanged.notifyObservers();
            }
        },
        saveAsync: async () => await persistAsync(false),
        saveAsAsync: async () => await persistAsync(true),
        openSnippetAsync: async (reference: string, discardUnpersisted = false) => {
            if (!actions.canChangeDocument) {
                return;
            }
            isLoading = true;
            onChanged.notifyObservers();
            try {
                if (actions.canStop && !(await stopBeforeReplacingAsync("Open"))) {
                    return;
                }
                const generation = documentService.documentGeneration;
                await documentService.loadSnippetAsync(reference, { discardUnsavedChanges: discardUnpersisted });
                if (disposed) {
                    return;
                }
                if (generation !== documentService.documentGeneration) {
                    runStateOverride = undefined;
                    preparationErrors = [];
                    inspectorSupported = false;
                    frameworkVersion = undefined;
                    historyRestoreFailed = false;
                    updateHash();
                } else {
                    toastService.showToast("The snippet changed while loading. Choose Open again to continue.", { intent: "warning" });
                }
            } catch (error) {
                reportError("Could not open the snippet", error);
            } finally {
                isLoading = false;
                if (!disposed) {
                    onChanged.notifyObservers();
                }
            }
        },
        shareAsync: async () => {
            if (!actions.canShare || !ownerWindow) {
                return;
            }
            try {
                const url = new URL(ownerWindow.location.href);
                url.search = "";
                url.hash = snippetHash();
                await ownerWindow.navigator.clipboard.writeText(url.href);
                if (!disposed) {
                    toastService.showToast("Snippet link copied.", { intent: "success" });
                }
            } catch (error) {
                reportError("Could not copy the snippet link", error);
            }
        },
        newDocumentAsync: async (discardUnsavedChanges = false) => {
            if (!actions.canChangeDocument) {
                return;
            }
            try {
                if (actions.canStop && !(await stopBeforeReplacingAsync("New"))) {
                    return;
                }
                documentService.newDocument(documentService.document.runtime, { discardUnsavedChanges });
                historyRestoreFailed = false;
                if (documentService.origin.kind === "local") {
                    toastService.showToast("Resumed your local workspace draft.", { intent: "success" });
                }
                updateHash();
                runStateOverride = undefined;
                preparationErrors = [];
                inspectorSupported = false;
                frameworkVersion = undefined;
                onChanged.notifyObservers();
            } catch (error) {
                reportError("Could not create a new snippet", error);
            }
        },
        retryHistoryAsync: async () => {
            if (historyRestoreFailed && actions.canChangeDocument && ownerWindow) {
                await restoreHistoryAsync(ownerWindow.location.hash);
            }
        },
        dispose: () => {
            disposed = true;
            ownerDocument.removeEventListener("keydown", onKeyDown, true);
            ownerWindow?.removeEventListener("hashchange", onHashChange);
            ownerWindow?.removeEventListener("popstate", onPopState);
            historyLoad?.abort.abort();
            activeRun?.abort();
            activeRun = undefined;
            onChanged.clear();
        },
    };

    const stopForHistoryAsync = async () => {
        try {
            return await stopBeforeReplacingAsync("Open");
        } finally {
            historyStop = undefined;
        }
    };

    const restoreHistoryAsync = async (hash: string) => {
        if (historyLoad?.hash === hash) {
            return;
        }
        historyLoad?.abort.abort();
        historyRestoreFailed = false;
        if (hash === snippetHash()) {
            historyLoad = undefined;
            onChanged.notifyObservers();
            return;
        }
        const load = { hash, abort: new AbortController() };
        historyLoad = load;
        onChanged.notifyObservers();
        try {
            if (actions.canStop || historyStop) {
                const stopped = await (historyStop ??= stopForHistoryAsync());
                if (!stopped) {
                    throw new Error("The current preview could not be replaced.");
                }
            }
            if (load.abort.signal.aborted) {
                return;
            }
            if (hash) {
                const generation = documentService.documentGeneration;
                await documentService.loadSnippetAsync(hash, { signal: load.abort.signal });
                if (load.abort.signal.aborted) {
                    return;
                }
                if (generation === documentService.documentGeneration) {
                    throw new Error("The snippet changed while loading.");
                }
            } else {
                documentService.newDocument(documentService.document.runtime, { keepSnippetDraft: true });
            }
            runStateOverride = undefined;
            preparationErrors = [];
            inspectorSupported = false;
            frameworkVersion = undefined;
        } catch (error) {
            if (!load.abort.signal.aborted) {
                historyRestoreFailed = true;
                reportError("Could not restore the workspace", error);
            }
        } finally {
            if (historyLoad === load) {
                historyLoad = undefined;
                onChanged.notifyObservers();
            }
        }
    };

    const openFromHashAsync = async (hash: string, initial = false) => {
        await actions.openSnippetAsync(hash);
        if (!initial && !disposed && ownerWindow?.location.hash === hash) {
            updateHash();
        }
    };

    const isRestoringHistory = () => !!(historyLoad || historyStop || historyRestoreFailed);

    const onHashChange = () => {
        if (saveNavigation) {
            return;
        }
        const hash = ownerWindow?.location.hash;
        if (hash !== undefined && isRestoringHistory()) {
            if (!isLoading) {
                void restoreHistoryAsync(hash);
            }
        } else if (hash === "") {
            updateHash();
        } else if (hash && hash !== snippetHash()) {
            if (!actions.canChangeDocument) {
                toastService.showToast("Wait for the current snippet action to finish, then choose Open.", { intent: "warning" });
                updateHash();
            } else if (documentService.isDirty) {
                toastService.showToast("Choose Open to replace the current unsaved edits.", { intent: "warning" });
                updateHash();
            } else {
                void openFromHashAsync(hash);
            }
        }
    };

    const onPopState = () => {
        if (saveNavigation) {
            saveNavigation.changed = true;
        } else if (ownerWindow && !isLoading && isRestoringHistory()) {
            void restoreHistoryAsync(ownerWindow.location.hash);
        }
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing) {
            return;
        }
        const run = availability.run && event.altKey && event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.shiftKey;
        const save = availability.save && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && !event.altKey && !event.shiftKey;
        if ((run || save) && !(event.target instanceof Element && event.target.closest("[aria-modal='true']"))) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) {
                void (run ? actions.runAsync() : actions.saveAsync());
            }
        }
    };
    // Capture before the editor can consume the shortcut.
    ownerDocument.addEventListener("keydown", onKeyDown, true);
    if (ownerWindow) {
        ownerWindow.addEventListener("hashchange", onHashChange);
        ownerWindow.addEventListener("popstate", onPopState);
        if (ownerWindow.location.hash) {
            void openFromHashAsync(ownerWindow.location.hash, true);
        }
    }

    return actions;
}
