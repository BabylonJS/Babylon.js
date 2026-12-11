import { type FunctionComponent, useCallback } from "react";

import { Body1, Caption1, makeStyles, tokens } from "@fluentui/react-components";
import { DeleteRegular, ErrorCircleRegular, InfoRegular, WarningRegular } from "@fluentui/react-icons";

import { Button } from "shared-ui-components/fluent/primitives/button";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type IEditorDiagnostic, type IEditorService, type IRunService } from "../contracts/services";
import { type WorkspaceActions } from "../shell/workspaceActions";

type RuntimeOutputPaneProps = {
    editorService: IEditorService;
    runService: IRunService;
    actions: WorkspaceActions;
    mode: "console" | "problems";
    revealDiagnostic(file: string, line: number, column: number): void;
};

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
    toolbar: {
        minHeight: "30px",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: tokens.spacingHorizontalS,
        paddingInline: tokens.spacingHorizontalS,
        borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
    },
    list: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
    },
    row: {
        width: "100%",
        minWidth: 0,
        display: "flex",
        alignItems: "flex-start",
        gap: tokens.spacingHorizontalS,
        padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS}`,
        color: tokens.colorNeutralForeground1,
        backgroundColor: tokens.colorNeutralBackground1,
        border: 0,
        borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        textAlign: "left",
        ":hover": {
            backgroundColor: tokens.colorNeutralBackground1Hover,
        },
    },
    icon: {
        flexShrink: 0,
        marginTop: tokens.spacingVerticalXXS,
    },
    error: {
        color: tokens.colorPaletteRedForeground1,
    },
    warning: {
        color: tokens.colorPaletteYellowForeground1,
    },
    details: {
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: tokens.spacingVerticalXXS,
        overflowWrap: "anywhere",
    },
    empty: {
        flexGrow: 1,
        display: "grid",
        placeItems: "center",
        padding: tokens.spacingHorizontalXL,
        color: tokens.colorNeutralForeground3,
        textAlign: "center",
    },
    consoleText: {
        fontFamily: tokens.fontFamilyMonospace,
        whiteSpace: "pre-wrap",
    },
});

const DiagnosticIcon: FunctionComponent<{ diagnostic: IEditorDiagnostic }> = (props) => {
    const { diagnostic } = props;
    const classes = useStyles();
    return diagnostic.severity === "error" ? (
        <ErrorCircleRegular className={`${classes.icon} ${classes.error}`} />
    ) : diagnostic.severity === "warning" ? (
        <WarningRegular className={`${classes.icon} ${classes.warning}`} />
    ) : (
        <InfoRegular className={classes.icon} />
    );
};

/**
 * Displays captured console output or editor/runtime diagnostics.
 * @param props Output services and selected mode.
 * @returns A keep-mounted shell pane.
 */
export const RuntimeOutputPane: FunctionComponent<RuntimeOutputPaneProps> = (props) => {
    const { actions, editorService, runService, mode, revealDiagnostic } = props;
    const classes = useStyles();
    const consoleEntries = useObservableState(
        useCallback(() => runService.console, [runService]),
        runService.onConsoleChanged
    );
    const editorDiagnostics = useObservableState(
        useCallback(() => editorService.diagnostics, [editorService]),
        editorService.onDiagnosticsChanged
    );
    const runErrors = useObservableState(
        useCallback(() => [...actions.preparationErrors, ...runService.errors], [actions, runService]),
        actions.onChanged,
        runService.onErrorsChanged
    );
    const problemCount = editorDiagnostics.length + runErrors.length;

    return (
        <div className={classes.root} data-testid={`playground-next-${mode}-pane`}>
            <div className={classes.toolbar}>
                <Caption1>{mode === "console" ? `${consoleEntries.length} messages` : `${problemCount} problems`}</Caption1>
                {mode === "console" && (
                    <Button title="Clear console" appearance="transparent" icon={DeleteRegular} disabled={consoleEntries.length === 0} onClick={() => runService.clearConsole()} />
                )}
            </div>
            <div className={classes.list}>
                {mode === "console" ? (
                    consoleEntries.length === 0 ? (
                        <div className={classes.empty}>
                            <Body1>Console output appears here after a run.</Body1>
                        </div>
                    ) : (
                        consoleEntries.map((entry) => (
                            <div key={entry.id} className={classes.row}>
                                <Caption1>{entry.level.toUpperCase()}</Caption1>
                                <Body1 className={classes.consoleText}>{entry.text}</Body1>
                            </div>
                        ))
                    )
                ) : problemCount === 0 ? (
                    <div className={classes.empty}>
                        <Body1>No problems detected.</Body1>
                    </div>
                ) : (
                    <>
                        {editorDiagnostics.map((diagnostic, index) => (
                            <button
                                key={`${diagnostic.file}:${diagnostic.line}:${diagnostic.column}:${index}`}
                                className={classes.row}
                                type="button"
                                onClick={() => revealDiagnostic(diagnostic.file, diagnostic.line, diagnostic.column)}
                            >
                                <DiagnosticIcon diagnostic={diagnostic} />
                                <div className={classes.details}>
                                    <Body1>{diagnostic.message}</Body1>
                                    <Caption1>
                                        {diagnostic.file}:{diagnostic.line}:{diagnostic.column}
                                    </Caption1>
                                </div>
                            </button>
                        ))}
                        {runErrors.map((error, index) => (
                            <div key={`${error.phase}:${index}`} className={classes.row}>
                                <ErrorCircleRegular className={`${classes.icon} ${classes.error}`} />
                                <div className={classes.details}>
                                    <Body1>{error.message}</Body1>
                                    <Caption1>{error.phase}</Caption1>
                                </div>
                            </div>
                        ))}
                    </>
                )}
            </div>
        </div>
    );
};
