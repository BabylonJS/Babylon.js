import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { EditorServiceDefinition } from "./editor/editorService";
import { MockDocumentServiceDefinition, MockRunServiceDefinition } from "./mocks/mockServices";
import { MakeReadyServiceDefinition } from "./readyService";
import { ResolverServiceDefinition } from "./resolve/resolverService";
import { WelcomeServiceDefinition } from "./shell/welcomeService";

const RootElement = document.getElementById("root")!;

// Each stream replaces its mock here with the real service when it lands.
MakeModularTool({
    namespace: "Playground",
    containerElement: RootElement,
    serviceDefinitions: [
        MockDocumentServiceDefinition,
        EditorServiceDefinition,
        ResolverServiceDefinition,
        MockRunServiceDefinition,
        WelcomeServiceDefinition,
        MakeReadyServiceDefinition(RootElement),
    ],
    toolbarMode: "compact",
    showThemeSelector: true,
});
