import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { MockDocumentServiceDefinition, MockEditorServiceDefinition, MockRunServiceDefinition } from "./mocks/mockServices";
import { MakeReadyServiceDefinition } from "./readyService";
import { ResolverServiceDefinition } from "./resolve/resolverService";
import { WorkspaceServiceDefinition } from "./shell/workspaceService";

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
        WorkspaceServiceDefinition,
        MakeReadyServiceDefinition(RootElement),
    ],
    toolbarMode: "compact",
    showThemeSelector: true,
});
