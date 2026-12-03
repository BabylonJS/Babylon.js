import { Observable } from "core/Misc/observable";
import { type IToastService } from "shared-ui-components/modularTool/services/toastService";

import { type RunState } from "../contracts/runner";
import { type IDocumentService, type IResolverService, type IRunService } from "../contracts/services";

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
    let activeRun: AbortController | undefined;
    let runStateOverride: Extract<RunState, "preparing" | "failed"> | undefined;
    let frameworkVersion: string | undefined;
    let isSaving = false;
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
            return !disposed && !isSaving && !isStopping;
        },
        get canSave() {
            return availability.save && actions.canChangeDocument;
        },
        get canRun() {
            return availability.run && !disposed && !activeRun && !isStopping && runService.state !== "preparing";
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
                const snapshot = await resolverService.createSnapshotAsync(documentService.document, request.signal);
                if (request.signal.aborted) {
                    return;
                }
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
        saveAsync: async () => {
            if (!actions.canSave) {
                return;
            }
            isSaving = true;
            onChanged.notifyObservers();
            try {
                await documentService.saveAsync();
            } catch (error) {
                reportError("Could not save the snippet", error);
            } finally {
                isSaving = false;
                onChanged.notifyObservers();
            }
        },
        newDocumentAsync: async () => {
            if (!actions.canChangeDocument) {
                return;
            }
            try {
                if (actions.canStop) {
                    let documentChanged = false;
                    const observer = documentService.onChanged.add(() => {
                        documentChanged = true;
                    });
                    try {
                        if (!(await actions.stopAsync()) || disposed) {
                            return;
                        }
                        if (documentChanged) {
                            toastService.showToast("The snippet changed while stopping the preview. Choose New again to start over.", { intent: "warning" });
                            return;
                        }
                    } finally {
                        observer.remove(true);
                    }
                }
                documentService.newDocument(documentService.document.runtime);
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
            activeRun?.abort();
            activeRun = undefined;
            onChanged.clear();
        },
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

    return actions;
}
