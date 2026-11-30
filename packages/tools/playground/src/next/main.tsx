import { MakeModularTool } from "shared-ui-components/modularTool/modularTool";

import { WelcomeServiceDefinition } from "./shell/welcomeService";

MakeModularTool({
    namespace: "Playground",
    containerElement: document.getElementById("root")!,
    serviceDefinitions: [WelcomeServiceDefinition],
    toolbarMode: "compact",
    showThemeSelector: true,
});
