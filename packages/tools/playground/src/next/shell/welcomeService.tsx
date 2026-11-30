import { type FunctionComponent } from "react";

import { Body1, Title3, makeStyles, tokens } from "@fluentui/react-components";

import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";
import { type IShellService, ShellServiceIdentity } from "shared-ui-components/modularTool/services/shellService";
import { Link } from "shared-ui-components/fluent/primitives/link";

const useStyles = makeStyles({
    welcome: {
        flexGrow: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: tokens.spacingVerticalM,
        padding: tokens.spacingHorizontalXXL,
        textAlign: "center",
    },
});

const Welcome: FunctionComponent = () => {
    const classes = useStyles();
    return (
        <div className={classes.welcome} data-testid="playground-next-welcome">
            <Title3>Babylon.js Playground preview</Title3>
            <Body1>The next Playground is under construction. Existing playgrounds keep working in the current Playground.</Body1>
            <Link url="../index.html" target="current" value="Open the current Playground" />
        </div>
    );
};

/**
 * Placeholder central content for the preview shell. Replaced by the editor and preview workspace.
 */
export const WelcomeServiceDefinition: ServiceDefinition<[], [IShellService]> = {
    friendlyName: "Playground Welcome",
    consumes: [ShellServiceIdentity],
    factory: (shellService) => {
        const registration = shellService.addCentralContent({
            key: "PlaygroundWelcome",
            component: Welcome,
        });

        return {
            dispose: () => registration.dispose(),
        };
    },
};
