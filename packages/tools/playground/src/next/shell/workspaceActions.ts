import { Observable } from "core/Misc/observable";
import { type IToastService } from "shared-ui-components/modularTool/services/toastService";

import { type DeepReadonly, type IPlaygroundDocument, type IResolutionSnapshot } from "../contracts/document";
import { type RunState } from "../contracts/runner";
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
    let frameworkVersion: string | undefined;
    let lastResolution: { document: DeepReadonly<IPlaygroundDocument>; resolution: IResolutionSnapshot } | undefined;
    let saveNavigation: { changed: boolean } | undefined;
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

    const persistAsync = async (saveAs: boolean) => {
        if (!actions.canSave) {
            return;
        }
        const startUrl = ownerWindow?.location.href;
        const navigation = { changed: false };
        saveNavigation = navigation;
        const leftSaveEntry = () => navigation.changed || ownerWindow?.location.href !== startUrl;
        const resolveSnapshotAsync: ResolveSaveSnapshot = async (document, signal) =>
            lastResolution?.document === document ? lastResolution.resolution : (await resolverService.createSnapshotAsync(document, signal)).resolution;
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
            if (!disposed && ownerWindow && leftSaveEntry() && ownerWindow.location.hash !== snippetHash()) {
                // Replay the latest destination without rewriting its history entry.
                let destination: string;
                do {
                    destination = ownerWindow.location.hash;
                    // eslint-disable-next-line no-await-in-loop -- Later traversals supersede the destination after its load settles.
                    await restoreHistoryAsync(destination);
                } while (!disposed && ownerWindow.location.hash !== destination);
            }
            saveNavigation = undefined;
            onChanged.notifyObservers();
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
        get isSaving() {
            return isSaving;
        },
        get canChangeDocument() {
            return !disposed && !saveNavigation && !isLoading && !isStopping;
        },
        get canSave() {
            return availability.save && actions.canChangeDocument;
        },
        get canShare() {
            return actions.canChangeDocument && !documentService.isDirty && documentService.origin.kind === "snippet";
        },
        get canRun() {
            return availability.run && !disposed && !activeRun && !isLoading && !isStopping && runService.state !== "preparing";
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
                frameworkVersion = undefined;
                onChanged.notifyObservers();
                const document = documentService.document;
                const snapshot = await resolverService.createSnapshotAsync(document, request.signal);
                if (request.signal.aborted) {
                    return;
                }
                lastResolution = { document, resolution: snapshot.resolution };
                frameworkVersion = snapshot.framework.version ?? snapshot.resolution.dependencies["@babylonjs/core"]?.version;
                runStateOverride = undefined;
                const running = runService.runAsync(snapshot);
                onChanged.notifyObservers();
                await running;
            } catch (error) {
                if (!request.signal.aborted) {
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
            try {
                return await stopPreviewAsync();
            } finally {
                onChanged.notifyObservers();
            }
        },
        saveAsync: async () => await persistAsync(false),
        saveAsAsync: async () => await persistAsync(true),
        openSnippetAsync: async (reference: string, discardUnpersisted = false, preserveHistory = false) => {
            if (disposed || isSaving || isLoading || isStopping || (!preserveHistory && saveNavigation)) {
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
                    frameworkVersion = undefined;
                    if (!preserveHistory) {
                        updateHash();
                    }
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
                if (documentService.origin.kind === "local") {
                    toastService.showToast("Resumed your local workspace draft.", { intent: "success" });
                }
                updateHash();
                runStateOverride = undefined;
                frameworkVersion = undefined;
                onChanged.notifyObservers();
            } catch (error) {
                reportError("Could not create a new snippet", error);
            }
        },
        dispose: () => {
            disposed = true;
            ownerDocument.removeEventListener("keydown", onKeyDown, true);
            ownerWindow?.removeEventListener("hashchange", onHashChange);
            ownerWindow?.removeEventListener("popstate", onPopState);
            activeRun?.abort();
            activeRun = undefined;
            onChanged.clear();
        },
    };

    const restoreHistoryAsync = async (hash: string) => {
        if (hash) {
            await actions.openSnippetAsync(hash, false, true);
        } else if (documentService.origin.kind === "snippet") {
            try {
                if (actions.canStop && !(await stopBeforeReplacingAsync("Open"))) {
                    return;
                }
                documentService.newDocument(documentService.document.runtime, { keepSnippetDraft: true });
                runStateOverride = undefined;
                frameworkVersion = undefined;
            } catch (error) {
                reportError("Could not restore the workspace", error);
            }
        }
    };

    const openFromHashAsync = async (hash: string, initial = false) => {
        await actions.openSnippetAsync(hash);
        if (!initial && !disposed && ownerWindow?.location.hash === hash) {
            updateHash();
        }
    };

    const onHashChange = () => {
        if (saveNavigation) {
            return;
        }
        const hash = ownerWindow?.location.hash;
        if (hash === "") {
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
