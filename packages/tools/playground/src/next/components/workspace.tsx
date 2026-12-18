import {
    type ComponentType,
    type FunctionComponent,
    type KeyboardEvent,
    type PointerEvent,
    type ReactNode,
    memo,
    useCallback,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";

import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";

import { type IReadonlyObservable } from "core/index";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type IEditorService, type IRunService } from "../contracts/services";

export type WorkspaceView = "split" | "code" | "preview";
export type NarrowWorkspaceView = Exclude<WorkspaceView, "split">;

/** Shares the workspace view state between the shell toolbar and the panes. */
export interface IWorkspaceController {
    /** Desktop pane arrangement. */
    readonly view: WorkspaceView;
    /** Selected pane on narrow screens. */
    readonly narrowView: NarrowWorkspaceView;
    /** Whether only one pane fits at the current viewport width. */
    readonly isNarrow: boolean;
    /** Whether the Playground document is fullscreen. */
    readonly isFullscreen: boolean;
    /** Whether fullscreen is available for this document. */
    readonly canFullscreen: boolean;
    /** Fires when the view or fullscreen state changes. */
    readonly onChanged: IReadonlyObservable<void>;
    /** Sets the desktop pane arrangement. */
    setView(view: WorkspaceView): void;
    /** Selects a pane for narrow screens. */
    setNarrowView(view: NarrowWorkspaceView): void;
    /** Enters or exits fullscreen. */
    toggleFullscreenAsync(): Promise<void>;
}

type WorkspaceProps = {
    editorService: IEditorService;
    runService: IRunService;
    controller: IWorkspaceController;
    footer: ReactNode;
};

const MinimumPanePercent = 20;
const MaximumPanePercent = 80;
const KeyboardResizeStep = 5;
/** The viewport breakpoint for the single-pane workspace. */
export const NarrowWorkspaceQuery = "(max-width: 700px)";
const NarrowStylesMediaQuery = `@media ${NarrowWorkspaceQuery}`;
const CoarsePointerMediaQuery = "@media (pointer: coarse)";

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
    editorHost: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        overflow: "hidden",
        "> *": {
            flexGrow: 1,
            minWidth: 0,
            minHeight: 0,
            width: "100%",
            height: "100%",
        },
    },
    hidden: {
        display: "none",
    },
    resizer: {
        position: "relative",
        width: tokens.spacingHorizontalS,
        cursor: "col-resize",
        touchAction: "none",
        outlineOffset: `-${tokens.strokeWidthThick}`,
        "&::before": {
            content: '""',
            position: "absolute",
            top: 0,
            bottom: 0,
            left: "50%",
            width: tokens.strokeWidthThin,
            transform: "translateX(-50%)",
            backgroundColor: tokens.colorNeutralStroke2,
        },
        "&:hover::before": {
            backgroundColor: tokens.colorNeutralStroke1,
        },
        "&:focus-visible": {
            outline: `${tokens.strokeWidthThick} solid ${tokens.colorStrokeFocus2}`,
        },
        [CoarsePointerMediaQuery]: {
            width: "24px",
        },
        [NarrowStylesMediaQuery]: {
            display: "none",
        },
    },
    previewHost: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
    },
});

const ClampPanePercent = (value: number) => Math.min(MaximumPanePercent, Math.max(MinimumPanePercent, value));

const EditorContent: FunctionComponent<{ component: ComponentType }> = (props) => {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    const { component: Editor } = props;
    return <Editor />;
};
const MemoizedEditor = memo(EditorContent);

/**
 * Hosts both services while switching which panes are visible.
 * @param props The editor, runner, and view controller.
 * @returns The peer-pane workspace.
 */
export const Workspace: FunctionComponent<WorkspaceProps> = (props) => {
    const { editorService, runService, controller, footer } = props;
    const classes = useStyles();
    const panesRef = useRef<HTMLDivElement>(null);
    const resizerRef = useRef<HTMLDivElement>(null);
    const previewHostRef = useRef<HTMLDivElement>(null);
    const dragStart = useRef<{ pointerId: number; clientX: number; percent: number; width: number; height: number; handleWidth: number } | null>(null);
    const codePaneId = useId();
    const [codePercent, setCodePercent] = useState(50);
    const view = useObservableState(
        useCallback(() => controller.view, [controller]),
        controller.onChanged
    );
    const narrowView = useObservableState(
        useCallback(() => controller.narrowView, [controller]),
        controller.onChanged
    );
    const isNarrow = useObservableState(
        useCallback(() => controller.isNarrow, [controller]),
        controller.onChanged
    );

    useLayoutEffect(() => {
        const previewHost = previewHostRef.current;
        if (!previewHost) {
            return;
        }
        return runService.attach(previewHost);
    }, [runService]);

    useLayoutEffect(() => {
        const panes = panesRef.current;
        const resizer = resizerRef.current;
        if (!panes || !resizer) {
            return;
        }

        const observer = new ResizeObserver(() => {
            const start = dragStart.current;
            if (start && (panes.clientWidth !== start.width || panes.clientHeight !== start.height || resizer.offsetWidth !== start.handleWidth)) {
                dragStart.current = null;
                if (resizer.hasPointerCapture(start.pointerId)) {
                    resizer.releasePointerCapture(start.pointerId);
                }
            }
        });
        observer.observe(panes);
        observer.observe(resizer);
        return () => observer.disconnect();
    }, []);

    const updateCodePercent = useCallback((value: number) => setCodePercent(ClampPanePercent(value)), []);

    const onResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
        const panes = panesRef.current;
        if (!panes || dragStart.current || !event.isPrimary || event.button !== 0) {
            return;
        }

        const width = panes.clientWidth;
        const handleWidth = event.currentTarget.offsetWidth;
        if (width > handleWidth) {
            event.currentTarget.setPointerCapture(event.pointerId);
            dragStart.current = { pointerId: event.pointerId, clientX: event.clientX, percent: codePercent, width, height: panes.clientHeight, handleWidth };
        }
    };

    const onResizePointerMove = useCallback(
        (event: PointerEvent<HTMLDivElement>) => {
            const start = dragStart.current;
            if (start?.pointerId === event.pointerId) {
                updateCodePercent(start.percent + ((event.clientX - start.clientX) / (start.width - start.handleWidth)) * 100);
            }
        },
        [updateCodePercent]
    );

    const onResizeLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
        if (dragStart.current?.pointerId === event.pointerId) {
            dragStart.current = null;
        }
    };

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

    const showCode = isNarrow ? narrowView === "code" : view !== "preview";
    const showPreview = isNarrow ? narrowView === "preview" : view !== "code";
    const gridTemplateColumns = view === "split" ? `${codePercent}fr auto ${100 - codePercent}fr` : "1fr";

    return (
        <div className={classes.root} data-testid="playground-next-workspace">
            <div ref={panesRef} className={classes.workspace} style={{ gridTemplateColumns }}>
                <div id={codePaneId} className={mergeClasses(classes.pane, !showCode && classes.hidden)} data-testid="playground-next-code-pane" aria-hidden={!showCode}>
                    <div className={classes.editorHost} data-testid="playground-next-editor-host">
                        <MemoizedEditor component={editorService.component} />
                    </div>
                </div>
                <div
                    ref={resizerRef}
                    className={mergeClasses(classes.resizer, view !== "split" && classes.hidden)}
                    role="separator"
                    aria-label="Code pane"
                    aria-controls={codePaneId}
                    aria-orientation="vertical"
                    aria-valuemin={MinimumPanePercent}
                    aria-valuemax={MaximumPanePercent}
                    aria-valuenow={Math.round(codePercent)}
                    tabIndex={view === "split" && !isNarrow ? 0 : -1}
                    onDoubleClick={() => updateCodePercent(50)}
                    onKeyDown={onResizeKeyDown}
                    onPointerDown={onResizePointerDown}
                    onPointerMove={onResizePointerMove}
                    onLostPointerCapture={onResizeLostPointerCapture}
                />
                <div className={mergeClasses(classes.pane, !showPreview && classes.hidden)} data-testid="playground-next-preview-pane" aria-hidden={!showPreview}>
                    <div ref={previewHostRef} className={classes.previewHost} data-testid="playground-next-preview-host" />
                </div>
            </div>
            {footer}
        </div>
    );
};
