import { type FunctionComponent, type KeyboardEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Caption1, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";

import { Button } from "shared-ui-components/fluent/primitives/button";

import { type IEditorService, type IRunService } from "../contracts/services";

type WorkspaceView = "split" | "code" | "preview";
type NarrowView = Exclude<WorkspaceView, "split">;

type WorkspaceProps = {
    editorService: IEditorService;
    runService: IRunService;
};

const MinimumPanePercent = 20;
const MaximumPanePercent = 80;
const KeyboardResizeStep = 5;
const NarrowMediaQuery = "(max-width: 700px)";
const NarrowStylesMediaQuery = `@media ${NarrowMediaQuery}`;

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
    viewBar: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: tokens.spacingHorizontalS,
        padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS}`,
        borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
    },
    viewControls: {
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalXS,
    },
    desktopControls: {
        [NarrowStylesMediaQuery]: {
            display: "none",
        },
    },
    narrowControls: {
        display: "none",
        [NarrowStylesMediaQuery]: {
            display: "flex",
        },
    },
    workspace: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        display: "grid",
        overflow: "hidden",
        [NarrowStylesMediaQuery]: {
            display: "flex",
        },
    },
    pane: {
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        backgroundColor: tokens.colorNeutralBackground1,
        [NarrowStylesMediaQuery]: {
            flexGrow: 1,
        },
    },
    preview: {
        position: "relative",
    },
    hidden: {
        display: "none",
    },
    resizer: {
        width: tokens.spacingHorizontalS,
        cursor: "col-resize",
        backgroundColor: tokens.colorNeutralStroke2,
        touchAction: "none",
        outlineOffset: `-${tokens.strokeWidthThick}`,
        "&:hover": {
            backgroundColor: tokens.colorNeutralStroke1,
        },
        "&:focus-visible": {
            outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
        },
        [NarrowStylesMediaQuery]: {
            display: "none",
        },
    },
    paneLabel: {
        position: "absolute",
        zIndex: 1,
        top: tokens.spacingVerticalS,
        left: tokens.spacingHorizontalS,
        padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalXS}`,
        borderRadius: tokens.borderRadiusMedium,
        color: tokens.colorNeutralForeground2,
        backgroundColor: tokens.colorNeutralBackground1Hover,
        pointerEvents: "none",
    },
    previewHost: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
    },
});

const ClampPanePercent = (value: number) => Math.min(MaximumPanePercent, Math.max(MinimumPanePercent, value));

export const Workspace: FunctionComponent<WorkspaceProps> = (props) => {
    const { editorService, runService } = props;
    const classes = useStyles();
    const rootRef = useRef<HTMLDivElement>(null);
    const previewHostRef = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<WorkspaceView>("split");
    const [narrowView, setNarrowView] = useState<NarrowView>("code");
    const [codePercent, setCodePercent] = useState(50);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [isNarrow, setIsNarrow] = useState(false);

    useLayoutEffect(() => {
        const previewHost = previewHostRef.current;
        if (!previewHost) {
            return;
        }
        return runService.attach(previewHost);
    }, [runService]);

    useEffect(() => {
        const ownerDocument = rootRef.current?.ownerDocument;
        if (!ownerDocument) {
            return;
        }
        const onFullscreenChanged = () => setIsFullscreen(ownerDocument.fullscreenElement === rootRef.current);
        ownerDocument.addEventListener("fullscreenchange", onFullscreenChanged);
        return () => ownerDocument.removeEventListener("fullscreenchange", onFullscreenChanged);
    }, []);

    useEffect(() => {
        const mediaQuery = rootRef.current?.ownerDocument.defaultView?.matchMedia(NarrowMediaQuery);
        if (!mediaQuery) {
            return;
        }
        const onMediaQueryChanged = () => setIsNarrow(mediaQuery.matches);
        onMediaQueryChanged();
        mediaQuery.addEventListener("change", onMediaQueryChanged);
        return () => mediaQuery.removeEventListener("change", onMediaQueryChanged);
    }, []);

    const updateCodePercent = useCallback((value: number) => setCodePercent(ClampPanePercent(value)), []);

    const onResizePointerDown = useCallback(
        (event: PointerEvent<HTMLDivElement>) => {
            const workspace = rootRef.current?.querySelector<HTMLElement>('[data-testid="playground-next-workspace-panes"]');
            if (!workspace) {
                return;
            }
            const separator = event.currentTarget;
            const ownerDocument = separator.ownerDocument;
            separator.setPointerCapture(event.pointerId);
            const bounds = workspace.getBoundingClientRect();
            const onPointerMove = (moveEvent: globalThis.PointerEvent) => {
                updateCodePercent(((moveEvent.clientX - bounds.left) / bounds.width) * 100);
            };
            const onPointerUp = () => {
                ownerDocument.removeEventListener("pointermove", onPointerMove);
                ownerDocument.removeEventListener("pointerup", onPointerUp);
            };
            ownerDocument.addEventListener("pointermove", onPointerMove);
            ownerDocument.addEventListener("pointerup", onPointerUp, { once: true });
        },
        [updateCodePercent]
    );

    const onResizeKeyDown = useCallback(
        (event: KeyboardEvent<HTMLDivElement>) => {
            let nextValue: number | undefined;
            if (event.key === "ArrowLeft") {
                nextValue = codePercent - KeyboardResizeStep;
            } else if (event.key === "ArrowRight") {
                nextValue = codePercent + KeyboardResizeStep;
            } else if (event.key === "Home") {
                nextValue = MinimumPanePercent;
            } else if (event.key === "End") {
                nextValue = MaximumPanePercent;
            }
            if (nextValue !== undefined) {
                event.preventDefault();
                updateCodePercent(nextValue);
            }
        },
        [codePercent, updateCodePercent]
    );

    const toggleFullscreen = useCallback(async () => {
        const root = rootRef.current;
        if (!root) {
            return;
        }
        if (root.ownerDocument.fullscreenElement === root) {
            await root.ownerDocument.exitFullscreen();
        } else {
            await root.requestFullscreen();
        }
    }, []);

    // eslint-disable-next-line @typescript-eslint/naming-convention
    const Editor = editorService.component;
    const showCode = isNarrow ? narrowView === "code" : view !== "preview";
    const showPreview = isNarrow ? narrowView === "preview" : view !== "code";
    const gridTemplateColumns = view === "split" ? `${codePercent}fr ${tokens.spacingHorizontalS} ${100 - codePercent}fr` : "1fr";

    return (
        <div ref={rootRef} className={classes.root} data-testid="playground-next-workspace">
            <div className={classes.viewBar}>
                <div className={mergeClasses(classes.viewControls, classes.desktopControls)} aria-label="Workspace view">
                    <Button label="Split" appearance={view === "split" ? "primary" : "subtle"} onClick={() => setView("split")} />
                    <Button label="Code" appearance={view === "code" ? "primary" : "subtle"} onClick={() => setView("code")} />
                    <Button label="Preview" appearance={view === "preview" ? "primary" : "subtle"} onClick={() => setView("preview")} />
                </div>
                <div className={mergeClasses(classes.viewControls, classes.narrowControls)} aria-label="Narrow workspace view">
                    <Button label="Code" appearance={narrowView === "code" ? "primary" : "subtle"} onClick={() => setNarrowView("code")} />
                    <Button label="Preview" appearance={narrowView === "preview" ? "primary" : "subtle"} onClick={() => setNarrowView("preview")} />
                </div>
                <Button
                    label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                    appearance="subtle"
                    disabled={rootRef.current?.ownerDocument.fullscreenEnabled === false}
                    onClick={toggleFullscreen}
                />
            </div>
            <div className={classes.workspace} data-testid="playground-next-workspace-panes" style={{ gridTemplateColumns }}>
                <div className={mergeClasses(classes.pane, !showCode && classes.hidden)} data-testid="playground-next-code-pane" aria-hidden={!showCode}>
                    <Editor />
                </div>
                <div
                    className={mergeClasses(classes.resizer, view !== "split" && classes.hidden)}
                    role="separator"
                    aria-label="Resize code and preview panes"
                    aria-orientation="vertical"
                    aria-valuemin={MinimumPanePercent}
                    aria-valuemax={MaximumPanePercent}
                    aria-valuenow={Math.round(codePercent)}
                    tabIndex={view === "split" ? 0 : -1}
                    onDoubleClick={() => updateCodePercent(50)}
                    onKeyDown={onResizeKeyDown}
                    onPointerDown={onResizePointerDown}
                />
                <div className={mergeClasses(classes.pane, classes.preview, !showPreview && classes.hidden)} data-testid="playground-next-preview-pane" aria-hidden={!showPreview}>
                    <Caption1 className={classes.paneLabel}>Preview</Caption1>
                    <div ref={previewHostRef} className={classes.previewHost} data-testid="playground-next-preview-host" />
                </div>
            </div>
        </div>
    );
};
