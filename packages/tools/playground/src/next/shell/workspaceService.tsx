import { type FunctionComponent } from "react";

import { type IDisposable } from "core/index";
import { Observable } from "core/Misc/observable";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IShellService, ShellServiceIdentity } from "shared-ui-components/modularTool/services/shellService";

import { type NarrowWorkspaceView, type IWorkspaceController, type WorkspaceView, Workspace } from "../components/workspace";
import { WorkspaceIdentity, WorkspaceViewControls } from "../components/workspaceToolbar";
import { type IDocumentService, type IEditorService, type IRunService, DocumentServiceIdentity, EditorServiceIdentity, RunServiceIdentity } from "../contracts/services";

export const WorkspaceServiceDefinition: ServiceDefinition<[], [IShellService, IDocumentService, IEditorService, IRunService]> = {
    friendlyName: "Playground Workspace",
    consumes: [ShellServiceIdentity, DocumentServiceIdentity, EditorServiceIdentity, RunServiceIdentity],
    factory: (shellService, documentService, editorService, runService) => {
        const onChanged = new Observable<void>();
        let view: WorkspaceView = "split";
        let narrowView: NarrowWorkspaceView = "code";
        let fullscreenHost: HTMLElement | null = null;
        let fullscreenDocument: Document | null = null;

        const onFullscreenChanged = () => onChanged.notifyObservers();
        const controller: IWorkspaceController = {
            get view() {
                return view;
            },
            get narrowView() {
                return narrowView;
            },
            get isFullscreen() {
                return fullscreenDocument?.fullscreenElement === fullscreenHost;
            },
            get canFullscreen() {
                return fullscreenDocument?.fullscreenEnabled ?? false;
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
            setFullscreenHost: (host) => {
                fullscreenDocument?.removeEventListener("fullscreenchange", onFullscreenChanged);
                fullscreenHost = host;
                fullscreenDocument = host?.ownerDocument ?? null;
                fullscreenDocument?.addEventListener("fullscreenchange", onFullscreenChanged);
                onChanged.notifyObservers();
            },
            toggleFullscreenAsync: async () => {
                if (!fullscreenHost || !fullscreenDocument?.fullscreenEnabled) {
                    return;
                }
                if (fullscreenDocument.fullscreenElement === fullscreenHost) {
                    await fullscreenDocument.exitFullscreen();
                } else {
                    await fullscreenHost.requestFullscreen();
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
                fullscreenDocument?.removeEventListener("fullscreenchange", onFullscreenChanged);
                onChanged.clear();
                for (const registration of registrations) {
                    registration.dispose();
                }
            },
        } satisfies IDisposable;
    },
};
