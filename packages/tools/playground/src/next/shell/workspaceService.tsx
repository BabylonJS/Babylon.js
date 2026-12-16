import { type FunctionComponent } from "react";

import { type IDisposable } from "core/index";
import { Observable } from "core/Misc/observable";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IShellService, ShellServiceIdentity } from "shared-ui-components/modularTool/services/shellService";
import { type IToastService, ToastServiceIdentity } from "shared-ui-components/modularTool/services/toastService";

import { type NarrowWorkspaceView, type IWorkspaceController, type WorkspaceView, NarrowWorkspaceQuery, Workspace } from "../components/workspace";
import { WorkspaceStatus } from "../components/workspaceStatus";
import { CurrentPlaygroundLink, WorkspaceCommandBar, WorkspaceIdentity, WorkspaceViewControls } from "../components/workspaceToolbar";
import {
    type IDocumentService,
    type IEditorService,
    type IResolverService,
    type IRunService,
    DocumentServiceIdentity,
    EditorServiceIdentity,
    ResolverServiceIdentity,
    RunServiceIdentity,
} from "../contracts/services";
import { type WorkspaceAvailability, MakeWorkspaceActions } from "./workspaceActions";

/**
 * Creates the workspace shell service for the root containing both the toolbar and the panes.
 * @param root Playground root.
 * @param availability Commands backed by real services in this entry point.
 * @returns The workspace service definition.
 */
export const MakeWorkspaceServiceDefinition = (
    root: HTMLElement,
    availability: WorkspaceAvailability
): ServiceDefinition<[], [IShellService, IDocumentService, IEditorService, IResolverService, IRunService, IToastService]> => ({
    friendlyName: "Playground Workspace",
    consumes: [ShellServiceIdentity, DocumentServiceIdentity, EditorServiceIdentity, ResolverServiceIdentity, RunServiceIdentity, ToastServiceIdentity],
    factory: (shellService, documentService, editorService, resolverService, runService, toastService) => {
        const onChanged = new Observable<void>();
        let view: WorkspaceView = "split";
        let narrowView: NarrowWorkspaceView = "code";
        const fullscreenDocument = root.ownerDocument;
        // Fluent menus portal to the document body rather than the Playground root.
        const fullscreenTarget = fullscreenDocument.documentElement;
        const narrowQuery = fullscreenDocument.defaultView?.matchMedia(NarrowWorkspaceQuery);
        const actions = MakeWorkspaceActions(fullscreenDocument, documentService, resolverService, runService, toastService, availability);

        const notifyViewChanged = () => onChanged.notifyObservers();
        fullscreenDocument.addEventListener("fullscreenchange", notifyViewChanged);
        narrowQuery?.addEventListener("change", notifyViewChanged);
        const controller: IWorkspaceController = {
            get view() {
                return view;
            },
            get narrowView() {
                return narrowView;
            },
            get isNarrow() {
                return narrowQuery?.matches ?? false;
            },
            get isFullscreen() {
                return fullscreenDocument.fullscreenElement === fullscreenTarget;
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
                    if (fullscreenDocument.fullscreenElement === fullscreenTarget) {
                        await fullscreenDocument.exitFullscreen();
                    } else {
                        await fullscreenTarget.requestFullscreen();
                    }
                } catch (error) {
                    toastService.showToast(`Could not change fullscreen mode: ${error instanceof Error ? error.message : String(error)}`, { intent: "error" });
                }
            },
        };

        const workspaceContent: FunctionComponent = () => (
            <Workspace
                editorService={editorService}
                runService={runService}
                controller={controller}
                footer={<WorkspaceStatus actions={actions} documentService={documentService} runService={runService} />}
            />
        );
        const identityContent: FunctionComponent = () => <WorkspaceIdentity documentService={documentService} />;
        const currentPlaygroundContent: FunctionComponent = () => <CurrentPlaygroundLink documentService={documentService} />;
        const commandBarContent: FunctionComponent = () => <WorkspaceCommandBar actions={actions} documentService={documentService} runService={runService} />;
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
                component: currentPlaygroundContent,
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
                key: "PlaygroundCommands",
                horizontalLocation: "left",
                verticalLocation: "top",
                order: -900,
                teachingMoment: false,
                component: commandBarContent,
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
                actions.dispose();
                fullscreenDocument.removeEventListener("fullscreenchange", notifyViewChanged);
                narrowQuery?.removeEventListener("change", notifyViewChanged);
                onChanged.clear();
                for (const registration of registrations) {
                    registration.dispose();
                }
            },
        } satisfies IDisposable;
    },
});
