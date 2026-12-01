import { Observable } from "core/Misc/observable";
import { type IToastService } from "shared-ui-components/modularTool/services/toastService";

import { type RunState } from "../contracts/runner";
import { type IDocumentService, type IResolverService, type IRunService } from "../contracts/services";

export type WorkspaceActions = ReturnType<typeof MakeWorkspaceActions>;

/**
 * Coordinates shell commands that need more than one Playground service.
 * @param ownerDocument The document that receives workspace shortcuts.
 * @param documentService Owns the current snippet.
 * @param resolverService Prepares the runnable snapshot.
 * @param runService Owns the preview runtime.
 * @param toastService Reports command failures.
 * @returns The disposable workspace commands and their observable UI state.
 */
export function MakeWorkspaceActions(
    ownerDocument: Document,
    documentService: IDocumentService,
    resolverService: IResolverService,
    runService: IRunService,
    toastService: IToastService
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

    const actions = {
        onChanged,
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
            return !isSaving && !isStopping;
        },
        get canRun() {
            return !activeRun && !isStopping && runService.state !== "preparing";
        },
        get canStop() {
            return !isStopping && (!!activeRun || runService.state === "preparing" || runService.state === "running");
        },
        runAsync: async () => {
            if (!actions.canRun) {
                return;
            }
            const request = new AbortController();
            activeRun = request;
            runStateOverride = "preparing";
            frameworkVersion = undefined;
            onChanged.notifyObservers();
            try {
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
            isStopping = true;
            activeRun?.abort();
            activeRun = undefined;
            runStateOverride = undefined;
            onChanged.notifyObservers();
            try {
                await runService.stopAsync();
                return true;
            } catch (error) {
                reportError("Could not stop the preview", error);
                return false;
            } finally {
                isStopping = false;
                onChanged.notifyObservers();
            }
        },
        saveAsync: async () => {
            if (!actions.canChangeDocument) {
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
            if (actions.canChangeDocument && (!actions.canStop || (await actions.stopAsync())) && !disposed) {
                try {
                    documentService.newDocument(documentService.document.runtime);
                    runStateOverride = undefined;
                    frameworkVersion = undefined;
                    onChanged.notifyObservers();
                } catch (error) {
                    reportError("Could not create a new snippet", error);
                }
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
        if (event.isComposing || (event.target instanceof Element && event.target.closest("[aria-modal='true']"))) {
            return;
        }
        const run = event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
        const save = event.key.toLowerCase() === "s" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
        if (run || save) {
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
