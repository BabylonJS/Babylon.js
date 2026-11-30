import { makeStyles, Tab, TabList, tokens } from "@fluentui/react-components";
import { type FunctionComponent, useEffect, useRef } from "react";

import { type IDisposable, type IObserver } from "core/index";
import { Observable } from "core/Misc/observable";
import { Collapse } from "shared-ui-components/fluent/primitives/collapse";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";
import { useThemeMode } from "shared-ui-components/modularTool/hooks/themeHooks";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";

import "monaco-editor/editor/editor.main";
import * as monaco from "monaco-editor/editor/editor.api";

import { type IDocumentService, type IEditorDiagnostic, type IEditorService, DocumentServiceIdentity, EditorServiceIdentity } from "../contracts/services";

const useStyles = makeStyles({
    root: {
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
        backgroundColor: tokens.colorNeutralBackground1,
    },
    tabs: {
        display: "flex",
        flexShrink: 0,
        gap: tokens.spacingHorizontalXXS,
        padding: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalXS}`,
        overflowX: "auto",
        borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
    },
    editor: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
    },
});

type EditorSurfaceProps = {
    service: PlaygroundEditorService;
};

const EditorSurface: FunctionComponent<EditorSurfaceProps> = (props) => {
    const { service } = props;
    const classes = useStyles();
    const editorHostRef = useRef<HTMLDivElement>(null);
    const { isDarkMode } = useThemeMode();
    const files = useObservableState(() => Object.keys(service.documentService.document.files), service.documentService.onChanged);
    const activeFile = useObservableState(() => service.activeFile, service.onActiveFileChanged);

    useEffect(() => {
        const host = editorHostRef.current;
        if (!host) {
            return;
        }
        return service.attach(host);
    }, [service]);

    useEffect(() => {
        service.setDarkMode(isDarkMode);
    }, [isDarkMode, service]);

    return (
        <div className={classes.root} data-testid="playground-next-editor">
            <Collapse visible={files.length > 1}>
                {/* Shared UI has no tab primitive, so use Fluent's accessible tab interaction directly. */}
                <TabList
                    className={classes.tabs}
                    aria-label="Document files"
                    selectedValue={activeFile}
                    onTabSelect={(_event, data) => {
                        if (typeof data.value === "string") {
                            service.reveal(data.value);
                        }
                    }}
                >
                    {files.map((file) => (
                        <Tab key={file} value={file}>
                            {file}
                        </Tab>
                    ))}
                </TabList>
            </Collapse>
            <div ref={editorHostRef} className={classes.editor} data-testid="playground-next-monaco" />
        </div>
    );
};

export class PlaygroundEditorService implements IEditorService, IDisposable {
    public readonly component: FunctionComponent = () => <EditorSurface service={this} />;
    public readonly onDiagnosticsChanged = new Observable<void>();
    public readonly onActiveFileChanged = new Observable<void>();
    public readonly diagnostics: readonly IEditorDiagnostic[] = [];

    private readonly _models = new Map<string, monaco.editor.ITextModel>();
    private readonly _viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();
    private readonly _documentObserver: IObserver;
    private _editor: monaco.editor.IStandaloneCodeEditor | undefined;
    private _activeFile: string | undefined;
    private _isSynchronizing = false;
    private _isDarkMode = false;

    public constructor(public readonly documentService: IDocumentService) {
        this._activeFile = this._getInitialFile();
        this._synchronizeModels();
        this._documentObserver = documentService.onChanged.add(() => this._synchronizeModels());
    }

    public get activeFile(): string | undefined {
        return this._activeFile;
    }

    public attach(host: HTMLDivElement): () => void {
        this._saveActiveViewState();
        this._editor?.dispose();
        this._editor = monaco.editor.create(host, {
            automaticLayout: true,
            lineNumbers: "on",
            minimap: { enabled: true },
            model: this._activeFile ? this._models.get(this._activeFile) : undefined,
            scrollBeyondLastLine: false,
            theme: this._isDarkMode ? "vs-dark" : "vs",
        });

        return () => {
            this._saveActiveViewState();
            this._editor?.dispose();
            this._editor = undefined;
        };
    }

    public setDarkMode(isDarkMode: boolean): void {
        this._isDarkMode = isDarkMode;
        monaco.editor.setTheme(isDarkMode ? "vs-dark" : "vs");
    }

    public reveal(file: string, line?: number, column?: number): void {
        const model = this._models.get(file);
        if (!model) {
            return;
        }

        this._saveActiveViewState();
        this._activeFile = file;
        this._editor?.setModel(model);
        const viewState = this._viewStates.get(file);
        if (viewState) {
            this._editor?.restoreViewState(viewState);
        }
        if (line !== undefined) {
            const position = { lineNumber: line, column: column ?? 1 };
            this._editor?.setPosition(position);
            this._editor?.revealPositionInCenter(position);
        }
        this._editor?.focus();
        this.onActiveFileChanged.notifyObservers();
    }

    public async formatAsync(): Promise<void> {
        await this._editor?.getAction("editor.action.formatDocument")?.run();
    }

    public dispose(): void {
        this._documentObserver.remove(true);
        this._editor?.dispose();
        for (const model of this._models.values()) {
            model.dispose();
        }
        this._models.clear();
        this._viewStates.clear();
        this.onDiagnosticsChanged.clear();
        this.onActiveFileChanged.clear();
    }

    private _getInitialFile(): string | undefined {
        const { document } = this.documentService;
        return document.files[document.entry] !== undefined ? document.entry : Object.keys(document.files)[0];
    }

    private _saveActiveViewState(): void {
        if (this._activeFile && this._editor) {
            this._viewStates.set(this._activeFile, this._editor.saveViewState());
        }
    }

    private _synchronizeModels(): void {
        const { document } = this.documentService;
        this._isSynchronizing = true;
        try {
            for (const [path, model] of this._models) {
                if (document.files[path] === undefined) {
                    model.dispose();
                    this._models.delete(path);
                    this._viewStates.delete(path);
                }
            }

            for (const [path, content] of Object.entries(document.files)) {
                const existing = this._models.get(path);
                if (existing) {
                    if (existing.getValue() !== content) {
                        existing.setValue(content);
                    }
                    continue;
                }

                const model = monaco.editor.createModel(
                    content,
                    document.language === "TS" ? "typescript" : "javascript",
                    monaco.Uri.from({ scheme: "file", path: `/playground-next/${path}` })
                );
                model.onDidChangeContent(() => {
                    if (!this._isSynchronizing) {
                        this.documentService.setFileContent(path, model.getValue());
                    }
                });
                this._models.set(path, model);
            }
        } finally {
            this._isSynchronizing = false;
        }

        const nextActiveFile = this._activeFile && document.files[this._activeFile] !== undefined ? this._activeFile : this._getInitialFile();
        if (nextActiveFile !== this._activeFile) {
            this._activeFile = nextActiveFile;
            this.onActiveFileChanged.notifyObservers();
        }
        this._editor?.setModel(this._activeFile ? (this._models.get(this._activeFile) ?? null) : null);
    }
}

export const EditorServiceDefinition: ServiceDefinition<[IEditorService], [IDocumentService]> = {
    friendlyName: "Playground Editor Service",
    produces: [EditorServiceIdentity],
    consumes: [DocumentServiceIdentity],
    factory: (documentService) => new PlaygroundEditorService(documentService),
};
