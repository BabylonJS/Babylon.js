import { type ComponentType, type FunctionComponent, memo, useCallback, useLayoutEffect } from "react";

import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";

import { type IReadonlyObservable } from "core/index";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type IEditorService } from "../contracts/services";

export type NarrowWorkspaceView = "code" | "scene";

/** Shares responsive workspace state between the shell toolbar and central content. */
export interface IWorkspaceController {
    /** Selected surface on narrow screens. */
    readonly narrowView: NarrowWorkspaceView;
    /** Whether only one surface fits at the current viewport width. */
    readonly isNarrow: boolean;
    /** Fires when the responsive state changes. */
    readonly onChanged: IReadonlyObservable<void>;
    /** Selects a surface for narrow screens. */
    setNarrowView(view: NarrowWorkspaceView): void;
    /** Applies the current responsive state to the shell pane container. */
    synchronizeLayout(): void;
}

type WorkspaceProps = {
    editorService: IEditorService;
    controller: IWorkspaceController;
};

/** The viewport breakpoint for the single-surface workspace. */
export const NarrowWorkspaceQuery = "(max-width: 700px)";
const NarrowStylesMediaQuery = `@media ${NarrowWorkspaceQuery}`;

const useStyles = makeStyles({
    root: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        overflow: "hidden",
        backgroundColor: tokens.colorNeutralBackground1,
    },
    hiddenOnNarrow: {
        [NarrowStylesMediaQuery]: {
            display: "none",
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
});

const EditorContent: FunctionComponent<{ component: ComponentType }> = (props) => {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    const { component: Editor } = props;
    return <Editor />;
};
const MemoizedEditor = memo(EditorContent);

/**
 * Hosts the editor as the shell's central content.
 * @param props The editor service and responsive controller.
 * @returns The central editor surface.
 */
export const Workspace: FunctionComponent<WorkspaceProps> = (props) => {
    const { editorService, controller } = props;
    const classes = useStyles();
    const narrowView = useObservableState(
        useCallback(() => controller.narrowView, [controller]),
        controller.onChanged
    );
    const isNarrow = useObservableState(
        useCallback(() => controller.isNarrow, [controller]),
        controller.onChanged
    );

    useLayoutEffect(() => controller.synchronizeLayout(), [controller, isNarrow, narrowView]);

    return (
        <div
            className={mergeClasses(classes.root, isNarrow && narrowView === "scene" && classes.hiddenOnNarrow)}
            data-testid="playground-next-workspace"
            aria-hidden={isNarrow && narrowView === "scene"}
        >
            <div className={classes.editorHost} data-testid="playground-next-editor-host">
                <MemoizedEditor component={editorService.component} />
            </div>
        </div>
    );
};
