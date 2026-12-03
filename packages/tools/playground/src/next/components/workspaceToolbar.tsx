import { type FunctionComponent, useCallback } from "react";

import { Caption1, Subtitle2Stronger, makeStyles, tokens } from "@fluentui/react-components";
import { CodeRegular, FullScreenMaximizeRegular, FullScreenMinimizeRegular, LayoutColumnTwoRegular, WindowDevToolsRegular } from "@fluentui/react-icons";

import { BabylonLogo } from "shared-ui-components/fluent/icons";
import { Button } from "shared-ui-components/fluent/primitives/button";
import { Link } from "shared-ui-components/fluent/primitives/link";
import { ToggleButton } from "shared-ui-components/fluent/primitives/toggleButton";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type IDocumentService } from "../contracts/services";
import { type IWorkspaceController, type WorkspaceView, NarrowWorkspaceQuery } from "./workspace";

type WorkspaceIdentityProps = {
    documentService: IDocumentService;
};

type WorkspaceViewControlsProps = {
    controller: IWorkspaceController;
};

const NarrowStylesMediaQuery = `@media ${NarrowWorkspaceQuery}`;
const CurrentPlaygroundUrl = import.meta.env.DEV ? `${location.protocol}//${location.hostname}:${import.meta.env.PLAYGROUND_LEGACY_PORT}/` : "../index.html";

const useStyles = makeStyles({
    identity: {
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalS,
        minWidth: 0,
    },
    logo: {
        flexShrink: 0,
        fontSize: tokens.fontSizeBase500,
    },
    title: {
        display: "flex",
        alignItems: "baseline",
        gap: tokens.spacingHorizontalS,
        minWidth: 0,
    },
    snippetTitle: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        color: tokens.colorNeutralForeground2,
        maxWidth: "12rem",
        [NarrowStylesMediaQuery]: {
            display: "none",
        },
    },
    controls: {
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalXXS,
    },
    splitToggle: {
        [NarrowStylesMediaQuery]: {
            display: "none",
        },
    },
});

/**
 * Displays the Playground brand and current snippet title.
 * @param props The document service supplying the title.
 * @returns The toolbar identity.
 */
export const WorkspaceIdentity: FunctionComponent<WorkspaceIdentityProps> = (props) => {
    const { documentService } = props;
    const classes = useStyles();
    const snippetTitle = useObservableState(() => documentService.metadata.name.trim() || "Untitled", documentService.onChanged);

    return (
        <div className={classes.identity} data-testid="playground-next-identity">
            <BabylonLogo className={classes.logo} aria-hidden />
            <div className={classes.title}>
                <Subtitle2Stronger>Playground</Subtitle2Stronger>
                <Caption1 className={classes.snippetTitle}>{snippetTitle}</Caption1>
            </div>
        </div>
    );
};

/**
 * Keeps the legacy Playground one click away.
 * @returns The link to the current Playground.
 */
export const CurrentPlaygroundLink: FunctionComponent = () => <Link url={CurrentPlaygroundUrl} target="current" size="small" value="Classic" title="Open the current Playground" />;

/**
 * Renders the layout and fullscreen controls in the shared toolbar.
 * @param props The view controller.
 * @returns The workspace view controls.
 */
export const WorkspaceViewControls: FunctionComponent<WorkspaceViewControlsProps> = (props) => {
    const { controller } = props;
    const classes = useStyles();
    const view = useObservableState(
        useCallback(() => controller.view, [controller]),
        controller.onChanged
    );
    const narrowView = useObservableState(
        useCallback(() => controller.narrowView, [controller]),
        controller.onChanged
    );
    const isFullscreen = useObservableState(
        useCallback(() => controller.isFullscreen, [controller]),
        controller.onChanged
    );
    const canFullscreen = useObservableState(
        useCallback(() => controller.canFullscreen, [controller]),
        controller.onChanged
    );
    const isNarrow = useObservableState(
        useCallback(() => controller.isNarrow, [controller]),
        controller.onChanged
    );

    const setView = (nextView: WorkspaceView, checked: boolean) => {
        if (!checked) {
            return;
        }
        if (isNarrow && nextView !== "split") {
            controller.setNarrowView(nextView);
        } else {
            controller.setView(nextView);
        }
    };

    return (
        <div className={classes.controls} role="group" aria-label="Workspace view">
            <div className={classes.splitToggle}>
                <ToggleButton
                    title="Split code and preview"
                    appearance="transparent"
                    checkedIcon={LayoutColumnTwoRegular}
                    value={view === "split"}
                    onChange={(checked) => setView("split", checked)}
                />
            </div>
            <ToggleButton
                title="Code view"
                appearance="transparent"
                checkedIcon={CodeRegular}
                value={isNarrow ? narrowView === "code" : view === "code"}
                onChange={(checked) => setView("code", checked)}
            />
            <ToggleButton
                title="Preview view"
                appearance="transparent"
                checkedIcon={WindowDevToolsRegular}
                value={isNarrow ? narrowView === "preview" : view === "preview"}
                onChange={(checked) => setView("preview", checked)}
            />
            <Button
                title={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                appearance="transparent"
                icon={isFullscreen ? FullScreenMinimizeRegular : FullScreenMaximizeRegular}
                disabled={!canFullscreen}
                onClick={async () => await controller.toggleFullscreenAsync()}
            />
        </div>
    );
};
