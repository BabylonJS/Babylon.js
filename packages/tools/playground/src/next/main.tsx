import "./editor/monacoWorkerSetup";

import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";
import { ShellContainerName } from "shared-ui-components/modularTool/services/shellService";

import { DocumentServiceDefinition } from "./document/documentService";
import { EditorServiceDefinition } from "./editor/editorService";
import { MakeReadyServiceDefinition } from "./readyService";
import { ResolverServiceDefinition } from "./resolve/resolverService";
import { RunServiceDefinition } from "./runtime/adapters/classic/runServiceDefinition";
import { NarrowWorkspaceQuery } from "./components/workspace";
import { MakeWorkspaceServiceDefinition } from "./shell/workspaceService";

const RootElement = document.getElementById("root")!;
RootElement.style.containerName = ShellContainerName;
RootElement.style.containerType = "size";

// Each stream replaces its mock here with the real service when it lands.
MakeModularTool({
    namespace: "Playground",
    containerElement: RootElement,
    fitContainer: true,
    serviceDefinitions: [
        DocumentServiceDefinition,
        EditorServiceDefinition,
        ResolverServiceDefinition,
        RunServiceDefinition,
        MakeWorkspaceServiceDefinition(RootElement, { run: true, save: false }),
        MakeReadyServiceDefinition(RootElement),
    ],
    toolbarMode: "full",
    rightPaneDefaultCollapsed: matchMedia(NarrowWorkspaceQuery).matches,
    rightPaneDefaultWidth: 560,
    rightPaneMinWidth: 320,
    showThemeSelector: true,
});
