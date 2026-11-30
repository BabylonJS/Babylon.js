import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { MockDocumentServiceDefinition, MockEditorServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition } from "./mocks/mockServices";
import { WorkspaceServiceDefinition } from "./shell/workspaceService";

// Each stream replaces its mock here with the real service when it lands.
MakeModularTool({
    namespace: "Playground",
    containerElement: document.getElementById("root")!,
    serviceDefinitions: [MockDocumentServiceDefinition, MockEditorServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition, WorkspaceServiceDefinition],
    toolbarMode: "compact",
    showThemeSelector: true,
});
