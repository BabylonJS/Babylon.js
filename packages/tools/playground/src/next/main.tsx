import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { MockDocumentServiceDefinition, MockEditorServiceDefinition, MockRunServiceDefinition } from "./mocks/mockServices";
import { MakeReadyServiceDefinition } from "./readyService";
import { ResolverServiceDefinition } from "./resolve/resolverService";
import { MakeWorkspaceServiceDefinition } from "./shell/workspaceService";

const RootElement = document.getElementById("root")!;

// Each stream replaces its mock here with the real service when it lands.
MakeModularTool({
    namespace: "Playground",
    containerElement: RootElement,
    serviceDefinitions: [
        MockDocumentServiceDefinition,
        MockEditorServiceDefinition,
        ResolverServiceDefinition,
        MockRunServiceDefinition,
        MakeWorkspaceServiceDefinition(RootElement, { run: false, save: false }),
        MakeReadyServiceDefinition(RootElement),
    ],
    toolbarMode: "full",
    showThemeSelector: true,
});
