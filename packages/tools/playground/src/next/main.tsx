import "./editor/monacoWorkerSetup";

import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { DocumentServiceDefinition } from "./document/documentService";
import { EditorServiceDefinition } from "./editor/editorService";
import { MockRunServiceDefinition } from "./mocks/mockServices";
import { MakeReadyServiceDefinition } from "./readyService";
import { ResolverServiceDefinition } from "./resolve/resolverService";
import { MakeWorkspaceServiceDefinition } from "./shell/workspaceService";

const RootElement = document.getElementById("root")!;

// Each stream replaces its mock here with the real service when it lands.
MakeModularTool({
    namespace: "Playground",
    containerElement: RootElement,
    serviceDefinitions: [
        DocumentServiceDefinition,
        EditorServiceDefinition,
        ResolverServiceDefinition,
        MockRunServiceDefinition,
        MakeWorkspaceServiceDefinition(RootElement, { run: false, save: false }),
        MakeReadyServiceDefinition(RootElement),
    ],
    toolbarMode: "full",
    showThemeSelector: true,
});
