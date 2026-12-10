import { type FunctionComponent, useCallback, useState } from "react";

import { Body1, Caption1, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Tab, TabList, makeStyles, tokens } from "@fluentui/react-components";
import { AddRegular, DeleteRegular, EditRegular, MoreHorizontalRegular } from "@fluentui/react-icons";

import { Button } from "shared-ui-components/fluent/primitives/button";
import { Dialog } from "shared-ui-components/fluent/primitives/dialog";
import { TextInput } from "shared-ui-components/fluent/primitives/textInput";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";

import { type IDocumentService, type IEditorService } from "../contracts/services";

type DocumentTabsProps = {
    documentService: IDocumentService;
    editorService: IEditorService;
    panelId: string;
    selectFile(file: string): void;
};

const useStyles = makeStyles({
    root: {
        minWidth: 0,
        minHeight: "34px",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: tokens.spacingHorizontalXXS,
        paddingInline: tokens.spacingHorizontalXS,
        borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
    },
    tabs: {
        flexGrow: 1,
        minWidth: 0,
        overflowX: "auto",
    },
    tab: {
        minWidth: 0,
        maxWidth: "220px",
    },
    tabLabel: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    dialogBody: {
        display: "flex",
        flexDirection: "column",
        gap: tokens.spacingVerticalS,
    },
});

/**
 * Renders the multi-file document header and file operations.
 * @param props Document and editor services.
 * @returns The editor's file-tab header.
 */
export const DocumentTabs: FunctionComponent<DocumentTabsProps> = (props) => {
    const { documentService, editorService, panelId, selectFile } = props;
    const classes = useStyles();
    const files = Object.keys(
        useObservableState(
            useCallback(() => documentService.document.files, [documentService]),
            documentService.onChanged
        )
    );
    const activeFile = useObservableState(
        useCallback(() => editorService.activeFile, [editorService]),
        editorService.onActiveFileChanged
    );
    const diagnostics = useObservableState(
        useCallback(() => editorService.diagnostics, [editorService]),
        editorService.onDiagnosticsChanged
    );
    const [operation, setOperation] = useState<"add" | "rename">();
    const [fileName, setFileName] = useState("");
    const [error, setError] = useState<string>();
    const canAddFile = documentService.document.runtime !== "classic";

    const openOperation = (nextOperation: "add" | "rename") => {
        setFileName(nextOperation === "rename" ? (activeFile ?? "") : documentService.document.language === "TS" ? "module.ts" : "module.js");
        setError(undefined);
        setOperation(nextOperation);
    };

    const applyOperation = () => {
        if (!fileName.trim()) {
            setError("Enter a file path.");
            return;
        }
        try {
            if (operation === "add") {
                documentService.addFile(fileName);
                selectFile(fileName.trim().replaceAll("\\", "/"));
            } else if (operation === "rename" && activeFile) {
                documentService.renameFile(activeFile, fileName);
                selectFile(fileName.trim().replaceAll("\\", "/"));
            }
            setOperation(undefined);
        } catch (operationError) {
            setError(operationError instanceof Error ? operationError.message : String(operationError));
        }
    };

    return (
        <div className={classes.root}>
            {/* Shared UI has no tab primitive, so use Fluent's accessible tab interaction directly. */}
            <TabList
                className={classes.tabs}
                aria-label="Document files"
                selectedValue={activeFile}
                onTabSelect={(_event, data) => {
                    if (typeof data.value === "string") {
                        selectFile(data.value);
                    }
                }}
            >
                {files.map((file, index) => {
                    const count = diagnostics.filter((diagnostic) => diagnostic.file === file).length;
                    return (
                        <Tab key={file} id={`${panelId}-tab-${index}`} className={classes.tab} value={file} aria-controls={panelId}>
                            <Caption1 className={classes.tabLabel}>{count ? `${file} (${count})` : file}</Caption1>
                        </Tab>
                    );
                })}
            </TabList>
            <Button
                appearance="transparent"
                icon={AddRegular}
                title={canAddFile ? "Add file" : "Classic snippets support one executable file. Choose an ESM runtime to add modules."}
                disabled={!canAddFile}
                onClick={() => openOperation("add")}
            />
            <Menu>
                <MenuTrigger disableButtonEnhancement>
                    <Button appearance="transparent" icon={MoreHorizontalRegular} title="File actions" />
                </MenuTrigger>
                <MenuPopover>
                    <MenuList>
                        <MenuItem icon={<EditRegular />} disabled={!activeFile} onClick={() => openOperation("rename")}>
                            Rename file
                        </MenuItem>
                        <MenuItem
                            icon={<DeleteRegular />}
                            disabled={!activeFile || files.length === 1}
                            onClick={() => {
                                if (activeFile) {
                                    documentService.removeFile(activeFile);
                                }
                            }}
                        >
                            Remove file
                        </MenuItem>
                    </MenuList>
                </MenuPopover>
            </Menu>
            <Dialog
                title={operation === "add" ? "Add file" : "Rename file"}
                open={operation !== undefined}
                onDismiss={() => setOperation(undefined)}
                actions={[
                    { label: "Cancel", onClick: () => setOperation(undefined) },
                    { label: operation === "add" ? "Add" : "Rename", appearance: "primary", onClick: applyOperation },
                ]}
            >
                <div className={classes.dialogBody}>
                    <Caption1>Use a project-relative path such as helpers/math.ts.</Caption1>
                    <TextInput title="File path" value={fileName} onChange={setFileName} />
                    {error && <Body1>{error}</Body1>}
                </div>
            </Dialog>
        </div>
    );
};
