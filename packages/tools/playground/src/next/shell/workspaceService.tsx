import { type FunctionComponent } from "react";

import { type IDisposable } from "core/index";
import { Observable } from "core/Misc/observable";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IShellService, ShellServiceIdentity } from "shared-ui-components/modularTool/services/shellService";
import { type IToastService, ToastServiceIdentity } from "shared-ui-components/modularTool/services/toastService";

import { type NarrowWorkspaceView, type IWorkspaceController, type WorkspaceView, Workspace } from "../components/workspace";
import { CurrentPlaygroundLink, WorkspaceIdentity, WorkspaceViewControls } from "../components/workspaceToolbar";
import { type IDocumentService, type IEditorService, type IRunService, DocumentServiceIdentity, EditorServiceIdentity, RunServiceIdentity } from "../contracts/services";

/**
 * Creates the workspace shell service for the root containing both the toolbar and the panes.
 * @param root Playground root and fullscreen target.
 * @returns The workspace service definition.
 */
export const MakeWorkspaceServiceDefinition = (root: HTMLElement): ServiceDefinition<[], [IShellService, IDocumentService, IEditorService, IRunService, IToastService]> => ({
    friendlyName: "Playground Workspace",
    consumes: [ShellServiceIdentity, DocumentServiceIdentity, EditorServiceIdentity, RunServiceIdentity, ToastServiceIdentity],
    factory: (shellService, documentService, editorService, runService, toastService) => {
        const onChanged = new Observable<void>();
        let view: WorkspaceView = "split";
        let narrowView: NarrowWorkspaceView = "code";
        const fullscreenDocument = root.ownerDocument;

        const onFullscreenChanged = () => onChanged.notifyObservers();
        fullscreenDocument.addEventListener("fullscreenchange", onFullscreenChanged);
        const controller: IWorkspaceController = {
            get view() {
                return view;
            },
            get narrowView() {
                return narrowView;
            },
            get isFullscreen() {
                return fullscreenDocument.fullscreenElement === root;
            },
            get canFullscreen() {
                return fullscreenDocument.fullscreenEnabled;
            },
            onChanged,
            setView: (nextView) => {
                if (view !== nextView) {
                    view = nextView;
                    onChanged.notifyObservers();
                }
            },
            setNarrowView: (nextView) => {
                if (narrowView !== nextView) {
                    narrowView = nextView;
                    onChanged.notifyObservers();
                }
            },
            toggleFullscreenAsync: async () => {
                try {
                    if (fullscreenDocument.fullscreenElement === root) {
                        await fullscreenDocument.exitFullscreen();
                    } else {
                        await root.requestFullscreen();
                    }
                } catch (error) {
                    toastService.showToast(`Could not change fullscreen mode: ${error instanceof Error ? error.message : String(error)}`, { intent: "error" });
                }
            },
        };

        const workspaceContent: FunctionComponent = () => <Workspace editorService={editorService} runService={runService} controller={controller} />;
        const identityContent: FunctionComponent = () => <WorkspaceIdentity documentService={documentService} />;
        const viewControlsContent: FunctionComponent = () => <WorkspaceViewControls controller={controller} />;

        const registrations = [
            shellService.addCentralContent({
                key: "PlaygroundWorkspace",
                component: workspaceContent,
            }),
            shellService.addToolbarItem({
                key: "CurrentPlayground",
                horizontalLocation: "right",
                verticalLocation: "top",
                order: -100,
                teachingMoment: false,
                component: CurrentPlaygroundLink,
            }),
            shellService.addToolbarItem({
                key: "PlaygroundIdentity",
                horizontalLocation: "left",
                verticalLocation: "top",
                order: -1000,
                teachingMoment: false,
                component: identityContent,
            }),
            shellService.addToolbarItem({
                key: "PlaygroundViewControls",
                horizontalLocation: "right",
                verticalLocation: "top",
                order: -200,
                teachingMoment: false,
                component: viewControlsContent,
            }),
        ];

        return {
            dispose: () => {
                fullscreenDocument.removeEventListener("fullscreenchange", onFullscreenChanged);
                onChanged.clear();
                for (const registration of registrations) {
                    registration.dispose();
                }
            },
        } satisfies IDisposable;
    },
});
