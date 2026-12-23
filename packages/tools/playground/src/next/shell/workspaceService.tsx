import { type FunctionComponent } from "react";

import { CodeRegular, ErrorCircleRegular, WindowDevToolsRegular } from "@fluentui/react-icons";

import { type IDisposable } from "core/index";
import { Observable } from "core/Misc/observable";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import {
    type IShellService,
    ShellServiceIdentity,
    ShellCompactPaneMaxWidthOverrideCssVar,
    ShellPaneCollapseDisplayCssVar,
    ShellPaneWidthOverrideCssVar,
    ShellStackedCentralContentDisplayCssVar,
    ShellStackedPaneMaxHeightCssVar,
} from "shared-ui-components/modularTool/services/shellService";
import { type IToastService, ToastServiceIdentity } from "shared-ui-components/modularTool/services/toastService";

import { RuntimeOutputPane } from "../components/runtimeOutputPane";
import { ScenePane } from "../components/scenePane";
import { type NarrowWorkspaceView, type IWorkspaceController, NarrowWorkspaceQuery, Workspace } from "../components/workspace";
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
        let narrowView: NarrowWorkspaceView = "code";
        const fullscreenDocument = root.ownerDocument;
        const narrowQuery = fullscreenDocument.defaultView?.matchMedia(NarrowWorkspaceQuery);
        const actions = MakeWorkspaceActions(fullscreenDocument, documentService, resolverService, runService, toastService, availability);

        const synchronizeLayout = () => {
            const container = shellService.rightSidePaneContainer;
            if (!container) {
                return;
            }
            root.style.setProperty(ShellStackedPaneMaxHeightCssVar, narrowQuery?.matches && narrowView === "scene" ? "100%" : "48%");
            root.style.setProperty(ShellStackedCentralContentDisplayCssVar, narrowQuery?.matches && narrowView === "scene" ? "none" : "flex");
            root.style.setProperty(ShellPaneWidthOverrideCssVar, narrowQuery?.matches && narrowView === "scene" ? "100%" : "");
            root.style.setProperty(ShellCompactPaneMaxWidthOverrideCssVar, narrowQuery?.matches && narrowView === "scene" ? "100%" : "");
            root.style.setProperty(ShellPaneCollapseDisplayCssVar, narrowQuery?.matches ? "none" : "inline-flex");
            if (narrowQuery?.matches && narrowView === "code") {
                container.collapse();
            } else {
                container.expand();
            }
        };
        const onNarrowChange = () => {
            synchronizeLayout();
            onChanged.notifyObservers();
        };
        narrowQuery?.addEventListener("change", onNarrowChange);
        const controller: IWorkspaceController = {
            get narrowView() {
                return narrowView;
            },
            get isNarrow() {
                return narrowQuery?.matches ?? false;
            },
            onChanged,
            setNarrowView: (nextView) => {
                if (narrowView !== nextView) {
                    narrowView = nextView;
                    synchronizeLayout();
                    onChanged.notifyObservers();
                }
            },
            synchronizeLayout,
        };

        const workspaceContent: FunctionComponent = () => <Workspace editorService={editorService} controller={controller} />;
        const sceneContent: FunctionComponent = () => <ScenePane actions={actions} runService={runService} toastService={toastService} />;
        const revealDiagnostic = (file: string, line: number, column: number) => {
            controller.setNarrowView("code");
            requestAnimationFrame(() => editorService.reveal(file, line, column));
        };
        const consoleContent: FunctionComponent = () => (
            <RuntimeOutputPane actions={actions} editorService={editorService} runService={runService} mode="console" revealDiagnostic={revealDiagnostic} />
        );
        const problemsContent: FunctionComponent = () => (
            <RuntimeOutputPane actions={actions} editorService={editorService} runService={runService} mode="problems" revealDiagnostic={revealDiagnostic} />
        );
        const statusContent: FunctionComponent = () => <WorkspaceStatus actions={actions} documentService={documentService} runService={runService} />;
        const identityContent: FunctionComponent = () => <WorkspaceIdentity documentService={documentService} />;
        const currentPlaygroundContent: FunctionComponent = () => <CurrentPlaygroundLink documentService={documentService} />;
        const commandBarContent: FunctionComponent = () => <WorkspaceCommandBar actions={actions} documentService={documentService} runService={runService} />;
        const viewControlsContent: FunctionComponent = () => <WorkspaceViewControls controller={controller} />;

        const registrations = [
            shellService.addCentralContent({
                key: "PlaygroundWorkspace",
                component: workspaceContent,
            }),
            shellService.addSidePane({
                key: "PlaygroundScene",
                title: "Scene",
                icon: WindowDevToolsRegular,
                content: sceneContent,
                horizontalLocation: "right",
                verticalLocation: "top",
                order: -100,
                teachingMoment: false,
                keepMounted: true,
                allowUndock: false,
                allowDocking: false,
            }),
            shellService.addSidePane({
                key: "PlaygroundConsole",
                title: "Console",
                icon: CodeRegular,
                content: consoleContent,
                horizontalLocation: "right",
                verticalLocation: "bottom",
                order: -100,
                teachingMoment: false,
            }),
            shellService.addSidePane({
                key: "PlaygroundProblems",
                title: "Problems",
                icon: ErrorCircleRegular,
                content: problemsContent,
                horizontalLocation: "right",
                verticalLocation: "bottom",
                order: -90,
                teachingMoment: false,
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
            shellService.addToolbarItem({
                key: "PlaygroundStatus",
                horizontalLocation: "left",
                verticalLocation: "bottom",
                order: -1000,
                teachingMoment: false,
                component: statusContent,
            }),
        ];
        return {
            dispose: () => {
                actions.dispose();
                narrowQuery?.removeEventListener("change", onNarrowChange);
                onChanged.clear();
                for (const registration of registrations) {
                    registration.dispose();
                }
            },
        } satisfies IDisposable;
    },
});
