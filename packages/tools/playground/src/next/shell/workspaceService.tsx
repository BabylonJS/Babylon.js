import { type FunctionComponent } from "react";

import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IShellService, ShellServiceIdentity } from "shared-ui-components/modularTool/services/shellService";

import { Workspace } from "../components/workspace";
import { type IEditorService, type IRunService, EditorServiceIdentity, RunServiceIdentity } from "../contracts/services";

export const WorkspaceServiceDefinition: ServiceDefinition<[], [IShellService, IEditorService, IRunService]> = {
    friendlyName: "Playground Workspace",
    consumes: [ShellServiceIdentity, EditorServiceIdentity, RunServiceIdentity],
    factory: (shellService, editorService, runService) => {
        const workspaceContent: FunctionComponent = () => <Workspace editorService={editorService} runService={runService} />;
        const registration = shellService.addCentralContent({
            key: "PlaygroundWorkspace",
            component: workspaceContent,
        });

        return {
            dispose: () => registration.dispose(),
        };
    },
};
