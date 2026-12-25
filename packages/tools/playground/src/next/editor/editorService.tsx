import { makeStyles, tokens } from "@fluentui/react-components";
import { type FunctionComponent, useCallback, useEffect, useId, useRef } from "react";

import { type IDisposable, type IObserver } from "core/index";
import { RandomGUID } from "core/Misc/guid";
import { Observable } from "core/Misc/observable";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";
import { useThemeMode } from "shared-ui-components/modularTool/hooks/themeHooks";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";

import "monaco-editor/editor/editor.main";
import * as monaco from "monaco-editor/editor/editor.api";

import { ExtFromPath, MonacoLanguageFor } from "../../tools/monaco/utils/path";
import { DocumentTabs } from "../components/documentTabs";
import {
    type IDocumentService,
    type IEditorDiagnostic,
    type IEditorService,
    type IResolverService,
    DocumentServiceIdentity,
    EditorServiceIdentity,
    ResolverServiceIdentity,
} from "../contracts/services";
import { BabylonTypeEnvironment } from "./babylonTypeEnvironment";
import { RegisterGlsl } from "./glsl";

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
    editor: {
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
    },
    typingStatus: {
        flexShrink: 0,
        padding: `2px ${tokens.spacingHorizontalS}`,
        color: tokens.colorNeutralForeground3,
        fontSize: tokens.fontSizeBase200,
        backgroundColor: tokens.colorNeutralBackground2,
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
    const files = Object.keys(
        useObservableState(
            useCallback(() => service.documentService.document.files, [service]),
            service.documentService.onChanged
        )
    );
    const activeFile = useObservableState(
        useCallback(() => service.activeFile, [service]),
        service.onActiveFileChanged
    );
    const typingStatus = useObservableState(
        useCallback(() => service.typingStatus, [service]),
        service.onTypingStatusChanged
    );
    const panelId = useId();
    const activeTab = activeFile === undefined ? -1 : files.indexOf(activeFile);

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
            <DocumentTabs documentService={service.documentService} editorService={service} panelId={panelId} selectFile={(file) => service.selectFile(file)} />
            {typingStatus && (
                <div className={classes.typingStatus} role="status">
                    {typingStatus}
                </div>
            )}
            <div
                ref={editorHostRef}
                className={classes.editor}
                id={panelId}
                role="tabpanel"
                aria-labelledby={activeTab >= 0 ? `${panelId}-tab-${activeTab}` : undefined}
                data-testid="playground-next-monaco"
            />
        </div>
    );
};

type EditorModel = {
    model: monaco.editor.ITextModel;
    content: string;
    editingContent?: string;
};

function StripShaderComments(content: string, nestBlockComments: boolean): { source: string; nestedBlock: "none" | "balanced" | "unclosed" } {
    const comments = /\/\/[^\r\n]*|\/\*/g;
    const blockTokens = /\/\*|\*\/|[\r\n]/g;
    const source: string[] = [];
    let nestedBlock: "none" | "balanced" = "none";
    let start = 0;
    for (let comment = comments.exec(content); comment; comment = comments.exec(content)) {
        source.push(content.slice(start, comment.index), " ");
        if (comment[0] === "/*") {
            // WGSL block comments can nest. Keep newlines for line-start directives.
            blockTokens.lastIndex = comments.lastIndex;
            let depth = 1;
            let hasNestedOpener = false;
            while (depth) {
                const token = blockTokens.exec(content)?.[0];
                if (!token) {
                    return { source: source.join(""), nestedBlock: hasNestedOpener ? "unclosed" : nestedBlock };
                }
                if (token === "/*") {
                    if (nestBlockComments) {
                        hasNestedOpener = true;
                        depth++;
                    }
                } else if (token === "*/") {
                    depth--;
                } else {
                    source.push(token);
                }
            }
            if (hasNestedOpener) {
                nestedBlock = "balanced";
            }
            comments.lastIndex = blockTokens.lastIndex;
        }
        start = comments.lastIndex;
    }
    return { source: source.join("") + content.slice(start), nestedBlock };
}

const GlslPreamble = /^[ \t]*#[ \t]*version\b|\bvoid\s+main\s*\(/m;
const GlslDeclarations = /\b(?:attribute|varying|precision)(?:\s+[A-Za-z_]\w*)+(?:[ \t]*\([^;\r\n]*\))?(?:\s*([;,]|\[)|[ \t]*$)/gm;
const ExplicitWgsl =
    /(?:\bfn\s+\w+\s*\(|@\w+\s*\(|\b(?:attribute|varying)\s+[\p{XID_Start}_]\p{XID_Continue}*\s*:|\bvar\s*<\s*\w+(?:\s*,\s*\w+)?\s*>\s*[\p{XID_Start}_]\p{XID_Continue}*\s*(?::|=(?!=)))/u;

function GetGlslEvidence(source: string): "explicit" | "incomplete" | "none" {
    if (GlslPreamble.test(source)) {
        return "explicit";
    }
    let incomplete = false;
    for (const [, delimiter] of source.matchAll(GlslDeclarations)) {
        if (delimiter) {
            return "explicit";
        }
        incomplete = true;
    }
    return incomplete ? "incomplete" : "none";
}

function GetModelLanguage(path: string, fallback: "javascript" | "typescript", content: string, currentLanguage?: string) {
    if (ExtFromPath(path) !== "fx") {
        return MonacoLanguageFor(path, fallback);
    }
    const { source, nestedBlock } = StripShaderComments(content, true);
    const glslEvidence = GetGlslEvidence(source);
    // Explicit GLSL syntax takes precedence over shared identifiers like textureSampler.
    if (glslEvidence === "explicit") {
        return "glsl";
    }
    if (ExplicitWgsl.test(source)) {
        return "wgsl";
    }

    // A non-nesting scan may expose commented-out GLSL. When nesting is balanced, it can only retain an existing GLSL mode.
    const tryNonNesting = nestedBlock === "unclosed" || (nestedBlock === "balanced" && currentLanguage === "glsl");
    if (tryNonNesting) {
        const { source: glslSource } = StripShaderComments(content, false);
        // A stray closer means the GLSL scan exposed text from a nested comment.
        if (!glslSource.includes("*/") && GetGlslEvidence(glslSource) === "explicit") {
            return "glsl";
        }
    }
    // An unfinished declaration can keep GLSL mode, but cannot select it over WGSL.
    if (glslEvidence === "incomplete" && currentLanguage === "glsl") {
        return "glsl";
    }
    return "wgsl";
}

export class PlaygroundEditorService implements IEditorService, IDisposable {
    public readonly component: FunctionComponent = () => <EditorSurface service={this} />;
    public readonly onDiagnosticsChanged = new Observable<void>();
    public readonly onActiveFileChanged = new Observable<void>();
    public readonly onTypingStatusChanged = new Observable<void>();

    private readonly _id = RandomGUID();
    private readonly _models = new Map<string, EditorModel>();
    private readonly _markerListener: monaco.IDisposable;
    private readonly _typeEnvironment = new BabylonTypeEnvironment((status) => {
        if (status !== this._typingStatus) {
            this._typingStatus = status;
            this.onTypingStatusChanged.notifyObservers();
        }
    });
    private readonly _viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>();
    private readonly _documentObserver: IObserver;
    private _editor: monaco.editor.IStandaloneCodeEditor | undefined;
    private _activeFile: string | undefined;
    private _documentGeneration: number;
    private _documentLanguage: IDocumentService["document"]["language"] | undefined;
    private _isSynchronizing = false;
    private _isDarkMode = false;
    private _typingStatus: string | undefined;
    private _diagnostics: readonly IEditorDiagnostic[] = [];

    public constructor(
        public readonly documentService: IDocumentService,
        private readonly _resolver?: IResolverService
    ) {
        this._documentGeneration = documentService.documentGeneration;
        this._activeFile = this._getInitialFile();
        this._synchronizeModels();
        this._documentObserver = documentService.onChanged.add(() => this._synchronizeModels());
        this._markerListener = monaco.editor.onDidChangeMarkers((resources) => {
            if (resources.some((resource) => [...this._models.values()].some(({ model }) => model.uri.path === resource.path))) {
                this._refreshDiagnostics();
            }
        });
    }

    public get activeFile(): string | undefined {
        return this._activeFile;
    }

    public get typingStatus(): string | undefined {
        return this._typingStatus;
    }

    public get diagnostics(): readonly IEditorDiagnostic[] {
        return this._diagnostics;
    }

    public attach(host: HTMLDivElement): () => void {
        this._saveActiveViewState();
        this._editor?.dispose();
        const editor = monaco.editor.create(host, {
            ariaLabel: this._getEditorLabel(),
            automaticLayout: true,
            lineNumbers: "on",
            minimap: { enabled: true },
            model: this._getActiveModel(),
            scrollBeyondLastLine: false,
            theme: this._isDarkMode ? "vs-dark" : "vs",
        });
        this._editor = editor;
        this._restoreActiveViewState();

        return () => {
            if (this._editor === editor) {
                this._saveActiveViewState();
                editor.dispose();
                this._editor = undefined;
            }
        };
    }

    public setDarkMode(isDarkMode: boolean): void {
        this._isDarkMode = isDarkMode;
        monaco.editor.setTheme(isDarkMode ? "vs-dark" : "vs");
    }

    /**
     * Switches files without stealing focus from the tab list.
     * @param file The authored file path.
     */
    public selectFile(file: string): void {
        if (file === this._activeFile || !this._models.has(file)) {
            return;
        }

        this._saveActiveViewState();
        this._activeFile = file;
        this._showActiveFile();
        this.onActiveFileChanged.notifyObservers();
    }

    public reveal(file: string, line?: number, column?: number): void {
        if (!this._models.has(file)) {
            return;
        }
        this.selectFile(file);
        if (line !== undefined) {
            const position = { lineNumber: line, column: column ?? 1 };
            this._editor?.setPosition(position);
            this._editor?.revealPositionInCenter(position);
        }
        this._editor?.focus();
    }

    public async formatAsync(): Promise<void> {
        await this._editor?.getAction("editor.action.formatDocument")?.run();
    }

    public dispose(): void {
        this._documentObserver.remove(true);
        this._markerListener.dispose();
        this._editor?.dispose();
        this._editor = undefined;
        this._typeEnvironment.dispose();
        this._clearModels();
        this.onDiagnosticsChanged.clear();
        this.onActiveFileChanged.clear();
        this.onTypingStatusChanged.clear();
    }

    private _getInitialFile(): string | undefined {
        const { document } = this.documentService;
        return Object.prototype.hasOwnProperty.call(document.files, document.entry) ? document.entry : Object.keys(document.files)[0];
    }

    private _getActiveModel(): monaco.editor.ITextModel | null {
        return this._activeFile === undefined ? null : (this._models.get(this._activeFile)?.model ?? null);
    }

    private _getEditorLabel(): string {
        return this._activeFile === undefined ? "Code editor" : `Code editor: ${this._activeFile}`;
    }

    private _showActiveFile(): void {
        this._editor?.setModel(this._getActiveModel());
        this._editor?.updateOptions({ ariaLabel: this._getEditorLabel() });
        this._restoreActiveViewState();
    }

    private _saveActiveViewState(): void {
        if (this._activeFile && this._editor) {
            this._viewStates.set(this._activeFile, this._editor.saveViewState());
        }
    }

    private _restoreActiveViewState(): void {
        const viewState = this._activeFile === undefined ? undefined : this._viewStates.get(this._activeFile);
        if (viewState) {
            this._editor?.restoreViewState(viewState);
        }
    }

    private _clearModels(): void {
        for (const { model } of this._models.values()) {
            model.dispose();
        }
        this._models.clear();
        this._viewStates.clear();
    }

    private _refreshDiagnostics(): void {
        const diagnostics: IEditorDiagnostic[] = [];
        for (const [file, { model }] of this._models) {
            for (const marker of monaco.editor.getModelMarkers({ resource: model.uri })) {
                diagnostics.push({
                    file,
                    line: marker.startLineNumber,
                    column: marker.startColumn,
                    message: marker.message,
                    severity: marker.severity === monaco.MarkerSeverity.Error ? "error" : marker.severity === monaco.MarkerSeverity.Warning ? "warning" : "info",
                });
            }
        }
        if (
            diagnostics.length === this._diagnostics.length &&
            diagnostics.every((diagnostic, index) => {
                const current = this._diagnostics[index];
                return (
                    diagnostic.file === current.file &&
                    diagnostic.line === current.line &&
                    diagnostic.column === current.column &&
                    diagnostic.message === current.message &&
                    diagnostic.severity === current.severity
                );
            })
        ) {
            return;
        }
        this._diagnostics = diagnostics;
        this.onDiagnosticsChanged.notifyObservers();
    }

    private _synchronizeModels(): void {
        const { document, documentGeneration } = this.documentService;
        this._typeEnvironment.update(document, documentGeneration, this._resolver);
        const replaced = documentGeneration !== this._documentGeneration;
        let modelSetChanged = replaced;
        if (replaced) {
            this._editor?.setModel(null);
            this._clearModels();
            this._documentGeneration = documentGeneration;
        }

        const languageChanged = document.language !== this._documentLanguage;
        const fallback = document.language === "TS" ? "typescript" : "javascript";
        this._isSynchronizing = true;
        try {
            for (const [path, { model }] of this._models) {
                if (!Object.prototype.hasOwnProperty.call(document.files, path)) {
                    model.dispose();
                    this._models.delete(path);
                    this._viewStates.delete(path);
                    modelSetChanged = true;
                }
            }

            for (const [path, content] of Object.entries(document.files)) {
                const existing = this._models.get(path);
                const contentChanged = existing?.content !== content;
                if (!contentChanged && !languageChanged) {
                    continue;
                }

                const currentLanguage = existing?.model.getLanguageId();
                const language = GetModelLanguage(path, fallback, content, currentLanguage);
                if (language === "glsl") {
                    RegisterGlsl();
                }
                if (existing) {
                    if (contentChanged && existing.editingContent !== content) {
                        existing.model.setValue(content);
                    }
                    existing.content = content;
                    if (currentLanguage !== language) {
                        monaco.editor.setModelLanguage(existing.model, language);
                    }
                    continue;
                }

                // Monaco can restore undo history when a disposed model is recreated at the same URI.
                const model = monaco.editor.createModel(content, language, monaco.Uri.from({ scheme: "file", path: `/playground-next/${this._id}/${documentGeneration}/${path}` }));
                const entry: EditorModel = { model, content };
                model.onDidChangeContent(() => {
                    if (!this._isSynchronizing) {
                        const value = model.getValue();
                        entry.editingContent = value;
                        try {
                            this.documentService.setFileContent(path, value);
                        } finally {
                            entry.editingContent = undefined;
                        }
                    }
                });
                this._models.set(path, entry);
                modelSetChanged = true;
            }
            this._documentLanguage = document.language;
        } finally {
            this._isSynchronizing = false;
        }

        const previousActiveFile = this._activeFile;
        if (replaced || previousActiveFile === undefined || !this._models.has(previousActiveFile)) {
            this._activeFile = this._getInitialFile();
            this._showActiveFile();
        }
        if (this._activeFile !== previousActiveFile) {
            this.onActiveFileChanged.notifyObservers();
        }
        if (modelSetChanged) {
            this._refreshDiagnostics();
        }
    }
}

export const EditorServiceDefinition: ServiceDefinition<[IEditorService], [IDocumentService, IResolverService]> = {
    friendlyName: "Playground Editor Service",
    produces: [EditorServiceIdentity],
    consumes: [DocumentServiceIdentity, ResolverServiceIdentity],
    factory: (documentService, resolver) => new PlaygroundEditorService(documentService, resolver),
};
