import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { EditorServiceDefinition } from "./editor/editorService";
import { MockDocumentServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition } from "./mocks/mockServices";
import { WelcomeServiceDefinition } from "./shell/welcomeService";

// Each stream replaces its mock here with the real service when it lands.
MakeModularTool({
    namespace: "Playground",
    containerElement: document.getElementById("root")!,
    serviceDefinitions: [MockDocumentServiceDefinition, EditorServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition, WelcomeServiceDefinition],
    toolbarMode: "compact",
    showThemeSelector: true,
});
