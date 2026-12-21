import { type FunctionComponent, useCallback } from "react";

import { Caption1, makeStyles, tokens } from "@fluentui/react-components";

import { Button } from "shared-ui-components/fluent/primitives/button";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type EffectiveBackend, type RuntimeProfile } from "../contracts/document";
import { type RunState } from "../contracts/runner";
import { type IDocumentService, type IRunService } from "../contracts/services";
import { type WorkspaceActions } from "../shell/workspaceActions";
import { NarrowWorkspaceQuery } from "./workspace";

type WorkspaceStatusProps = {
    actions: WorkspaceActions;
    documentService: IDocumentService;
    runService: IRunService;
};

const RuntimeLabels: Record<RuntimeProfile, string> = {
    classic: "Classic",
    // eslint-disable-next-line @typescript-eslint/naming-convention
    "babylon-esm": "Babylon.js ESM",
    // eslint-disable-next-line @typescript-eslint/naming-convention
    "esm-module": "ESM module",
};

const RunLabels: Record<RunState, string> = { idle: "Idle", preparing: "Preparing", running: "Running", stopped: "Stopped", failed: "Run failed" };
const BackendLabels: Record<EffectiveBackend, string> = { webgl1: "WebGL 1", webgl2: "WebGL 2", webgpu: "WebGPU" };
const NarrowStylesMediaQuery = `@media ${NarrowWorkspaceQuery}`;

const useStyles = makeStyles({
    root: {
        flexShrink: 0,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: tokens.spacingHorizontalM,
        padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalS}`,
        overflowWrap: "anywhere",
        color: tokens.colorNeutralForeground2,
        borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        [NarrowStylesMediaQuery]: {
            width: "100%",
            minWidth: 0,
            flexWrap: "nowrap",
            columnGap: tokens.spacingHorizontalXS,
            overflow: "hidden",
        },
    },
    secondary: {
        [NarrowStylesMediaQuery]: {
            display: "none",
        },
    },
    narrowReproducibilityWarning: {
        display: "none",
        [NarrowStylesMediaQuery]: {
            display: "inline",
        },
    },
    reproducibilityWarning: {
        minWidth: 0,
        [NarrowStylesMediaQuery]: {
            flex: "1 1 auto",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
    },
    runtimeStatus: {
        flexShrink: 0,
    },
});

const WorkspaceFps: FunctionComponent<{ runService: IRunService }> = (props) => {
    const { runService } = props;
    const fps = useObservableState(
        useCallback(() => (runService.fps === undefined ? undefined : Math.round(runService.fps)), [runService]),
        runService.onChanged
    );
    return fps === undefined ? null : <Caption1>{fps} FPS</Caption1>;
};

/**
 * Displays document and run status without announcing every FPS update.
 * @param props The providers of document and run state.
 * @returns The status strip.
 */
export const WorkspaceStatus: FunctionComponent<WorkspaceStatusProps> = (props) => {
    const { actions, documentService, runService } = props;
    const classes = useStyles();
    const runtime = useObservableState(
        useCallback(() => documentService.document.runtime, [documentService]),
        documentService.onChanged
    );
    const version = useObservableState(
        useCallback(
            () =>
                (actions.availability.run && actions.runState === "running" ? actions.frameworkVersion : undefined) ??
                documentService.document.framework.version ??
                documentService.document.resolution?.dependencies["@babylonjs/core"]?.version,
            [actions, documentService]
        ),
        actions.onChanged,
        documentService.onChanged,
        runService.onChanged
    );
    const saveState = useObservableState(
        useCallback(
            () => (actions.isSaving ? "Saving" : documentService.isDirty ? "Unsaved changes" : documentService.origin.kind === "snippet" ? "Saved" : "Not saved"),
            [actions, documentService]
        ),
        actions.onChanged,
        documentService.onChanged
    );
    const hasUnpinnedDependencies = useObservableState(() => {
        const { document, origin } = documentService;
        if (origin.kind !== "snippet" || origin.legacyFormat) {
            return false;
        }
        return (
            !document.resolution ||
            document.resolution.incomplete === true ||
            (document.runtime !== "esm-module" && document.framework.channel !== "stable") ||
            Object.values(document.resolution.dependencies).some((dependency) => !dependency.immutable)
        );
    }, documentService.onChanged);
    const historyRestoreFailed = useObservableState(() => actions.historyRestoreFailed, actions.onChanged);
    const runState = useObservableState(
        useCallback(() => actions.runState, [actions]),
        actions.onChanged,
        runService.onChanged
    );
    const backend = useObservableState(
        useCallback(() => (actions.availability.run && runService.state === "running" ? runService.backend : undefined), [actions, runService]),
        runService.onChanged
    );

    return (
        <div className={classes.root} role="group" aria-label="Playground status">
            <Caption1 className={classes.runtimeStatus}>{RuntimeLabels[runtime]}</Caption1>
            {version && <Caption1 className={classes.secondary}>Version {version}</Caption1>}
            {backend && <Caption1 className={classes.secondary}>{BackendLabels[backend]}</Caption1>}
            <Caption1 className={classes.secondary} aria-live="polite">
                {saveState}
            </Caption1>
            {historyRestoreFailed && (
                <>
                    <Caption1 role="status">Could not open this history entry. The editor still shows the previous document.</Caption1>
                    <Button appearance="subtle" label="Retry opening history entry" onClick={actions.retryHistoryAsync} />
                </>
            )}
            {hasUnpinnedDependencies && (
                <Caption1 className={classes.reproducibilityWarning} title="Saved link is not reproducible: some dependencies are not pinned.">
                    <span className={classes.secondary}>Saved link is not reproducible: some dependencies are not pinned.</span>
                    <span className={classes.narrowReproducibilityWarning}>Link not reproducible</span>
                </Caption1>
            )}
            {!actions.availability.save && <Caption1 className={classes.secondary}>Save unavailable</Caption1>}
            <Caption1 className={classes.runtimeStatus} aria-live="polite">
                {actions.availability.run ? RunLabels[runState] : "Preview execution unavailable"}
            </Caption1>
            {actions.availability.run && <WorkspaceFps runService={runService} />}
        </div>
    );
};
