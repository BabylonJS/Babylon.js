import { type FunctionComponent, useCallback, useEffect, useRef, useState } from "react";

import { Body1, Caption1, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { FullScreenMaximizeRegular, FullScreenMinimizeRegular, PlayRegular, StopRegular, WindowDevToolsRegular } from "@fluentui/react-icons";

import { Button } from "shared-ui-components/fluent/primitives/button";
import { ToggleButton } from "shared-ui-components/fluent/primitives/toggleButton";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type EffectiveBackend } from "../contracts/document";
import { type IRunService } from "../contracts/services";
import { type WorkspaceActions } from "../shell/workspaceActions";
import { type IToastService } from "shared-ui-components/modularTool/services/toastService";

type ScenePaneProps = {
    actions: WorkspaceActions;
    runService: IRunService;
    toastService: IToastService;
};

const BackendLabels: Record<EffectiveBackend, string> = { webgl1: "WebGL 1", webgl2: "WebGL 2", webgpu: "WebGPU" };

const useStyles = makeStyles({
    root: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        backgroundColor: tokens.colorNeutralBackground1,
    },
    chrome: {
        minHeight: "34px",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalS,
        paddingInline: tokens.spacingHorizontalS,
        borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
    },
    status: {
        flexGrow: 1,
        minWidth: 0,
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalS,
        overflow: "hidden",
    },
    state: {
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalXS,
    },
    stateDot: {
        width: "7px",
        height: "7px",
        flexShrink: 0,
        borderRadius: tokens.borderRadiusCircular,
        backgroundColor: tokens.colorNeutralForeground3,
    },
    runningDot: {
        backgroundColor: tokens.colorPaletteGreenForeground1,
    },
    failedDot: {
        backgroundColor: tokens.colorPaletteRedForeground1,
    },
    runner: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        position: "relative",
        overflow: "hidden",
        backgroundColor: tokens.colorNeutralBackgroundInverted,
        "> iframe": {
            width: "100%",
            height: "100%",
            border: 0,
        },
    },
    emptyState: {
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: tokens.spacingVerticalS,
        padding: tokens.spacingHorizontalXL,
        textAlign: "center",
        color: tokens.colorNeutralForegroundOnBrand,
        pointerEvents: "none",
    },
    emptyIcon: {
        fontSize: tokens.fontSizeBase600,
    },
});

/**
 * Hosts the runner and scene-local controls inside the shell side pane.
 * @param props Run state and actions.
 * @returns The scene surface.
 */
export const ScenePane: FunctionComponent<ScenePaneProps> = (props) => {
    const { actions, runService, toastService } = props;
    const classes = useStyles();
    const rootRef = useRef<HTMLDivElement>(null);
    const runnerRef = useRef<HTMLDivElement>(null);
    const [inspectorVisible, setInspectorVisible] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const [fullscreenEnabled, setFullscreenEnabled] = useState(false);
    const runState = useObservableState(
        useCallback(() => actions.runState, [actions]),
        actions.onChanged,
        runService.onChanged
    );
    const backend = useObservableState(
        useCallback(() => runService.backend, [runService]),
        runService.onChanged
    );
    const fps = useObservableState(
        useCallback(() => (runService.fps === undefined ? undefined : Math.round(runService.fps)), [runService]),
        runService.onChanged
    );

    useEffect(() => {
        const host = runnerRef.current;
        if (!host) {
            return;
        }
        return runService.attach(host);
    }, [runService]);

    useEffect(() => {
        if (runState !== "running") {
            setInspectorVisible(false);
        }
    }, [runState]);

    useEffect(() => {
        const ownerDocument = rootRef.current?.ownerDocument;
        if (!ownerDocument) {
            return;
        }
        const onFullscreenChange = () => setFullscreen(ownerDocument.fullscreenElement === rootRef.current);
        setFullscreenEnabled(ownerDocument.fullscreenEnabled);
        ownerDocument.addEventListener("fullscreenchange", onFullscreenChange);
        return () => ownerDocument.removeEventListener("fullscreenchange", onFullscreenChange);
    }, []);

    const toggleFullscreenAsync = async () => {
        const root = rootRef.current;
        if (!root) {
            return;
        }
        try {
            if (root.ownerDocument.fullscreenElement === root) {
                await root.ownerDocument.exitFullscreen();
            } else {
                await root.requestFullscreen();
            }
        } catch (error) {
            toastService.showToast(`Could not change fullscreen mode: ${error instanceof Error ? error.message : String(error)}`, { intent: "error" });
        }
    };

    const toggleInspectorAsync = async (visible: boolean) => {
        await runService.setInspectorVisibleAsync(visible);
        setInspectorVisible(visible);
    };

    return (
        <div ref={rootRef} className={classes.root} data-testid="playground-next-scene-pane">
            <div className={classes.chrome} role="group" aria-label="Scene controls">
                <div className={classes.status}>
                    <div className={classes.state}>
                        <div className={mergeClasses(classes.stateDot, runState === "running" && classes.runningDot, runState === "failed" && classes.failedDot)} aria-hidden />
                        <Caption1>
                            {runState === "preparing"
                                ? "Preparing"
                                : runState === "running"
                                  ? "Running"
                                  : runState === "failed"
                                    ? "Run failed"
                                    : runState === "stopped"
                                      ? "Stopped"
                                      : "Ready"}
                        </Caption1>
                    </div>
                    {backend && <Caption1>{BackendLabels[backend]}</Caption1>}
                    {fps !== undefined && <Caption1>{fps} FPS</Caption1>}
                </div>
                <ToggleButton
                    title="Toggle Inspector"
                    appearance="transparent"
                    checkedIcon={WindowDevToolsRegular}
                    value={inspectorVisible}
                    disabled={runState !== "running" || !actions.inspectorSupported}
                    onChange={(visible) => void toggleInspectorAsync(visible)}
                />
                <Button
                    title={fullscreen ? "Exit scene fullscreen" : "Enter scene fullscreen"}
                    appearance="transparent"
                    icon={fullscreen ? FullScreenMinimizeRegular : FullScreenMaximizeRegular}
                    disabled={!fullscreenEnabled}
                    onClick={() => void toggleFullscreenAsync()}
                />
            </div>
            <div ref={runnerRef} className={classes.runner} data-testid="playground-next-preview-host">
                {runState !== "running" && (
                    <div className={classes.emptyState}>
                        {runState === "preparing" ? <PlayRegular className={classes.emptyIcon} /> : <StopRegular className={classes.emptyIcon} />}
                        <Body1>
                            {runState === "preparing"
                                ? "Preparing the scene..."
                                : runState === "failed"
                                  ? "The latest run failed. Check Problems for details."
                                  : "Run the snippet to start the scene."}
                        </Body1>
                    </div>
                )}
            </div>
        </div>
    );
};
