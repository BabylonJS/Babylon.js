import { type FunctionComponent, useCallback, useState } from "react";

import {
    Body1,
    Field,
    Input,
    Caption1,
    Menu,
    MenuItem,
    MenuList,
    MenuPopover,
    MenuTrigger,
    Subtitle2Stronger,
    buttonClassNames,
    makeStyles,
    mergeClasses,
    tokens,
} from "@fluentui/react-components";
import {
    AddRegular,
    CodeRegular,
    FullScreenMaximizeRegular,
    FullScreenMinimizeRegular,
    LayoutColumnTwoRegular,
    MoreHorizontalRegular,
    OpenRegular,
    PlayRegular,
    SaveCopyRegular,
    SaveRegular,
    ShareRegular,
    StopRegular,
    WindowDevToolsRegular,
} from "@fluentui/react-icons";

import { BabylonLogo } from "shared-ui-components/fluent/icons";
import { Button } from "shared-ui-components/fluent/primitives/button";
import { Dialog } from "shared-ui-components/fluent/primitives/dialog";
import { Link } from "shared-ui-components/fluent/primitives/link";
import { ToggleButton } from "shared-ui-components/fluent/primitives/toggleButton";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type IDocumentService, type IRunService } from "../contracts/services";
import { type WorkspaceActions } from "../shell/workspaceActions";
import { type IWorkspaceController, type WorkspaceView, NarrowWorkspaceQuery } from "./workspace";

type WorkspaceIdentityProps = {
    documentService: IDocumentService;
};

type WorkspaceViewControlsProps = {
    controller: IWorkspaceController;
};

type WorkspaceCommandBarProps = {
    actions: WorkspaceActions;
    documentService: IDocumentService;
    runService: IRunService;
};

const NarrowStylesMediaQuery = `@media ${NarrowWorkspaceQuery}`;
const CompactActionsMediaQuery = "@media (max-width: 900px)";
const CompactIdentityMediaQuery = "@media (max-width: 430px)";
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
        [CompactIdentityMediaQuery]: {
            display: "none",
        },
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
    viewControls: {
        [NarrowStylesMediaQuery]: {
            "& button[aria-pressed='true']": {
                borderBottom: `${tokens.strokeWidthThick} solid ${tokens.colorBrandStroke1}`,
            },
        },
    },
    command: {
        minWidth: 0,
        [CompactActionsMediaQuery]: {
            paddingInline: tokens.spacingHorizontalXS,
            columnGap: tokens.spacingHorizontalXXS,
        },
        [CompactIdentityMediaQuery]: {
            [`& > .${buttonClassNames.icon}`]: {
                display: "none",
            },
        },
    },
    secondaryActions: {
        [CompactActionsMediaQuery]: {
            display: "none",
        },
    },
    moreActions: {
        display: "none",
        [CompactActionsMediaQuery]: {
            display: "flex",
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
        <div className={classes.identity} role="group" aria-label={`Babylon.js Playground: ${snippetTitle}`} data-testid="playground-next-identity">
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
 * @param props The document service supplying the saved revision, if any.
 * @returns The link to the current Playground.
 */
export const CurrentPlaygroundLink: FunctionComponent<WorkspaceIdentityProps> = (props) => {
    const { documentService } = props;
    const savedHash = useObservableState(() => {
        const { origin } = documentService;
        return origin.kind === "snippet" && origin.legacyFormat ? `#${origin.id}#${origin.revision}` : "";
    }, documentService.onChanged);
    const snapshot = /(?:^\?|&)snapshot=([^&]*)/.exec(location.search)?.[1];
    // Classic splits the raw query and inserts the ref as a replacement string in a CDN URL.
    const snapshotQuery = snapshot ? `?snapshot=${snapshot.replace(/%(?![\da-f]{2})|[=$&#?\\]/gi, encodeURIComponent)}` : "";

    return (
        <Link
            url={`${CurrentPlaygroundUrl}${snapshotQuery}${savedHash}`}
            target={savedHash ? "new" : "current"}
            size="small"
            value="Classic"
            title={savedHash ? "Open the saved revision in a new tab (local edits stay in the preview)" : "Open the current Playground"}
        />
    );
};

/**
 * Renders the commands supported by the current document and run services.
 * @param props The services and workspace actions.
 * @returns The responsive command bar.
 */
export const WorkspaceCommandBar: FunctionComponent<WorkspaceCommandBarProps> = (props) => {
    const { actions, documentService, runService } = props;
    const classes = useStyles();
    const canRun = useObservableState(
        useCallback(() => actions.canRun, [actions]),
        actions.onChanged,
        runService.onChanged
    );
    const canStop = useObservableState(
        useCallback(() => actions.canStop, [actions]),
        actions.onChanged,
        runService.onChanged
    );
    const canSave = useObservableState(
        useCallback(() => actions.canSave, [actions]),
        actions.onChanged
    );
    const canChangeDocument = useObservableState(
        useCallback(() => actions.canChangeDocument, [actions]),
        actions.onChanged
    );
    const canShare = useObservableState(() => actions.canShare, actions.onChanged, documentService.onChanged);
    const isDirty = useObservableState(() => documentService.isDirty, documentService.onChanged);
    const isLegacySnippet = useObservableState(() => documentService.origin.kind === "snippet" && documentService.origin.legacyFormat, documentService.onChanged);
    const [confirmNew, setConfirmNew] = useState(false);
    const [opening, setOpening] = useState<"clean" | "kept" | "unpersisted">();
    const [reference, setReference] = useState("");

    const requestOpen = () => {
        setReference("");
        setOpening(!documentService.isDirty ? "clean" : documentService.flushDraft?.() ? "kept" : "unpersisted");
    };

    const requestNewAsync = async () => {
        if (documentService.isDirty) {
            setConfirmNew(true);
        } else {
            await actions.newDocumentAsync();
        }
    };

    return (
        <div className={classes.controls} role="group" aria-label="Playground actions">
            <Button
                className={classes.command}
                appearance="primary"
                icon={PlayRegular}
                label="Run"
                title={actions.availability.run ? "Run (Alt+Enter)" : "Preview execution unavailable"}
                disabled={!canRun}
                onClick={() => {
                    // A cancelled resolver may still be pending after Run becomes available.
                    void actions.runAsync();
                }}
            />
            <div className={mergeClasses(classes.controls, classes.secondaryActions)}>
                <Button className={classes.command} appearance="subtle" icon={StopRegular} label="Stop" disabled={!canStop} onClick={actions.stopAsync} />
                <Button
                    className={classes.command}
                    appearance="subtle"
                    icon={SaveRegular}
                    label="Save"
                    title={!actions.availability.save ? "Save unavailable" : isLegacySnippet ? "Save a new preview snippet (Ctrl+S or Cmd+S)" : "Save (Ctrl+S or Cmd+S)"}
                    disabled={!canSave}
                    onClick={actions.saveAsync}
                />
                <Button className={classes.command} appearance="subtle" icon={SaveCopyRegular} label="Save As" disabled={!canSave} onClick={actions.saveAsAsync} />
                <Button className={classes.command} appearance="subtle" icon={AddRegular} label="New" disabled={!canChangeDocument} onClick={requestNewAsync} />
                <Button className={classes.command} appearance="subtle" icon={OpenRegular} label="Open" disabled={!canChangeDocument} onClick={requestOpen} />
                <Button className={classes.command} appearance="subtle" icon={ShareRegular} label="Share" disabled={!canShare} onClick={actions.shareAsync} />
            </div>
            <div className={classes.moreActions}>
                <Menu>
                    <MenuTrigger disableButtonEnhancement>
                        <Button appearance="subtle" icon={MoreHorizontalRegular} title="More actions" />
                    </MenuTrigger>
                    <MenuPopover>
                        <MenuList>
                            <MenuItem icon={<StopRegular />} disabled={!canStop} onClick={actions.stopAsync}>
                                Stop
                            </MenuItem>
                            <MenuItem icon={<SaveRegular />} disabled={!canSave} onClick={actions.saveAsync}>
                                Save
                            </MenuItem>
                            <MenuItem icon={<SaveCopyRegular />} disabled={!canSave} onClick={actions.saveAsAsync}>
                                Save As
                            </MenuItem>
                            <MenuItem icon={<AddRegular />} disabled={!canChangeDocument} onClick={requestNewAsync}>
                                New
                            </MenuItem>
                            <MenuItem icon={<OpenRegular />} disabled={!canChangeDocument} onClick={requestOpen}>
                                Open
                            </MenuItem>
                            <MenuItem icon={<ShareRegular />} disabled={!canShare} onClick={actions.shareAsync}>
                                Share
                            </MenuItem>
                        </MenuList>
                    </MenuPopover>
                </Menu>
            </div>
            <Dialog
                title="Start a new snippet?"
                open={confirmNew}
                onDismiss={() => setConfirmNew(false)}
                actions={[
                    { label: "Cancel", onClick: () => setConfirmNew(false) },
                    {
                        label: "Discard and start new",
                        appearance: "primary",
                        onClick: () => {
                            setConfirmNew(false);
                            void actions.newDocumentAsync(true);
                        },
                    },
                ]}
            >
                <Body1>Your unsaved changes will be lost.</Body1>
            </Dialog>
            <Dialog
                title="Open a snippet"
                open={opening !== undefined}
                onDismiss={() => setOpening(undefined)}
                actions={[
                    { label: "Cancel", onClick: () => setOpening(undefined) },
                    {
                        label: opening === "unpersisted" ? "Discard edits and open" : "Open snippet",
                        appearance: "primary",
                        onClick: () => {
                            setOpening(undefined);
                            void actions.openSnippetAsync(reference, opening === "unpersisted");
                        },
                    },
                ]}
            >
                {isDirty && opening === "kept" && <Body1>Opening a snippet replaces the current editor contents. Your draft is kept in this browser.</Body1>}
                {isDirty && opening === "unpersisted" && <Body1>Your latest edits could not be kept in this browser. Opening a snippet will discard them.</Body1>}
                {/* The shared text input does not associate a plain label or a hint with its input. */}
                <Field label="Snippet ID" hint="Enter an ID or ID#revision.">
                    <Input value={reference} onChange={(_, data) => setReference(data.value)} />
                </Field>
            </Dialog>
        </div>
    );
};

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
        <div className={mergeClasses(classes.controls, classes.viewControls)} role="group" aria-label="Workspace view">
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
