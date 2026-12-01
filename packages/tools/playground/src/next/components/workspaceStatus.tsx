import { type FunctionComponent } from "react";

import { Caption1, makeStyles, tokens } from "@fluentui/react-components";

import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type EffectiveBackend, type RuntimeProfile } from "../contracts/document";
import { type RunState } from "../contracts/runner";
import { type IDocumentService, type IRunService } from "../contracts/services";
import { type WorkspaceActions } from "../shell/workspaceActions";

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

const useStyles = makeStyles({
    root: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: tokens.spacingHorizontalM,
        padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalS}`,
        overflowWrap: "anywhere",
        color: tokens.colorNeutralForeground2,
    },
});

/**
 * Displays document and run status without announcing every FPS update.
 * @param props The providers of document and run state.
 * @returns The status strip.
 */
export const WorkspaceStatus: FunctionComponent<WorkspaceStatusProps> = (props) => {
    const { actions, documentService, runService } = props;
    const classes = useStyles();
    const runtime = useObservableState(() => documentService.document.runtime, documentService.onChanged);
    const version = useObservableState(
        () =>
            (actions.runState === "running" ? actions.frameworkVersion : undefined) ??
            documentService.document.framework.version ??
            documentService.document.resolution?.dependencies["@babylonjs/core"]?.version,
        actions.onChanged,
        documentService.onChanged,
        runService.onChanged
    );
    const saveState = useObservableState(
        () => (actions.isSaving ? "Saving" : documentService.isDirty ? "Unsaved changes" : documentService.origin.kind === "snippet" ? "Saved" : "Not saved"),
        actions.onChanged,
        documentService.onChanged
    );
    const runState = useObservableState(() => actions.runState, actions.onChanged, runService.onChanged);
    const backend = useObservableState(() => runService.backend, runService.onChanged);
    const fps = useObservableState(() => (runService.fps === undefined ? undefined : Math.round(runService.fps)), runService.onChanged);

    return (
        <div className={classes.root} role="group" aria-label="Playground status">
            <Caption1>{RuntimeLabels[runtime]}</Caption1>
            {version && <Caption1>Version {version}</Caption1>}
            {backend && <Caption1>{BackendLabels[backend]}</Caption1>}
            <Caption1 aria-live="polite">{saveState}</Caption1>
            <Caption1 aria-live="polite">{RunLabels[runState]}</Caption1>
            {fps !== undefined && <Caption1>{fps} FPS</Caption1>}
        </div>
    );
};
