import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";

import { RunServiceIdentity, type IRunService } from "../../../contracts/services";
import { RunService } from "../../runService";

/** Real host run service registration used while the classic adapter owns the first runnable profile. */
export const RunServiceDefinition: ServiceDefinition<[IRunService], []> = {
    friendlyName: "Playground Run Service",
    produces: [RunServiceIdentity],
    factory: () => new RunService(),
};
