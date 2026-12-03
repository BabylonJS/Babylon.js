import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IShellService, ShellServiceIdentity } from "shared-ui-components/modularTool/services/shellService";

import {
    type IDocumentService,
    type IEditorService,
    type IResolverService,
    type IRunService,
    DocumentServiceIdentity,
    EditorServiceIdentity,
    ResolverServiceIdentity,
    RunServiceIdentity,
} from "./contracts/services";

/** Attribute set on the root element once the shell and every core preview service are available. */
export const ReadyAttribute = "data-playground-next-ready";

/**
 * Marks the preview as ready for tests and tooling. Because it consumes the shell and all core
 * services, its factory only runs once each of them has been created, whichever stream provides them.
 * @param rootElement The element the preview is rendered into.
 * @returns The service definition.
 */
export function MakeReadyServiceDefinition(rootElement: HTMLElement): ServiceDefinition<[], [IShellService, IDocumentService, IEditorService, IResolverService, IRunService]> {
    return {
        friendlyName: "Playground Ready Marker",
        consumes: [ShellServiceIdentity, DocumentServiceIdentity, EditorServiceIdentity, ResolverServiceIdentity, RunServiceIdentity],
        factory: () => {
            rootElement.setAttribute(ReadyAttribute, "true");
            return {
                dispose: () => rootElement.removeAttribute(ReadyAttribute),
            };
        },
    };
}
