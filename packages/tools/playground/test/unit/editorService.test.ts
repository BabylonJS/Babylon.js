import { Observable } from "core/Misc/observable";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { type IPlaygroundDocument, DocumentFormatVersion, ExecutionContractVersion } from "../../src/next/contracts/document";
import { PlaygroundEditorService } from "../../src/next/editor/editorService";
import { type IDocumentService } from "../../src/next/contracts/services";

type ModelMock = {
    language: string;
    path: string;
    value: string;
    change: (() => void) | undefined;
    dispose: ReturnType<typeof vi.fn>;
    getValue: () => string;
    setValue: (value: string) => void;
    onDidChangeContent: (callback: () => void) => void;
};

const models: ModelMock[] = [];
const setModel = vi.fn();
const setPosition = vi.fn();
const revealPositionInCenter = vi.fn();

vi.mock("monaco-editor/editor/editor.main", () => ({}));
vi.mock("monaco-editor/editor/editor.api", () => ({
    Uri: {
        from: ({ path }: { path: string }) => ({ path }),
    },
    editor: {
        createModel: (value: string, language: string, uri: { path: string }) => {
            const model: ModelMock = {
                language,
                path: uri.path,
                value,
                change: undefined,
                dispose: vi.fn(),
                getValue: () => model.value,
                setValue: (nextValue) => {
                    model.value = nextValue;
                    model.change?.();
                },
                onDidChangeContent: (callback) => {
                    model.change = callback;
                },
            };
            models.push(model);
            return model;
        },
        create: () => ({
            dispose: vi.fn(),
            focus: vi.fn(),
            getAction: vi.fn(),
            revealPositionInCenter,
            restoreViewState: vi.fn(),
            saveViewState: vi.fn(() => null),
            setModel,
            setPosition,
        }),
        setTheme: vi.fn(),
    },
}));

type DocumentServiceMock = IDocumentService & {
    replaceDocument(document: IPlaygroundDocument): void;
};

function createDocumentService(): DocumentServiceMock {
    const onChanged = new Observable<void>();
    let document: IPlaygroundDocument = {
        formatVersion: DocumentFormatVersion,
        executionContract: ExecutionContractVersion,
        runtime: "babylon-esm",
        language: "TS",
        entry: "index.ts",
        files: {
            "index.ts": "export const value = helper;",
            "helper.ts": "export const helper = 1;",
        },
        backend: "auto",
        framework: { channel: "stable", version: "9.0.0" },
        imports: {},
    };

    return {
        get document() {
            return document;
        },
        metadata: { name: "", description: "", tags: "" },
        origin: { kind: "new" },
        isDirty: false,
        onChanged,
        newDocument: vi.fn(),
        loadSnippetAsync: vi.fn(),
        setFileContent: vi.fn((path: string, content: string) => {
            document = { ...document, files: { ...document.files, [path]: content } };
            onChanged.notifyObservers();
        }),
        setMetadata: vi.fn(),
        saveAsync: vi.fn(),
        forkAsync: vi.fn(),
        replaceDocument: (nextDocument) => {
            document = nextDocument;
            onChanged.notifyObservers();
        },
    };
}

describe("PlaygroundEditorService", () => {
    beforeEach(() => {
        models.length = 0;
        vi.clearAllMocks();
    });

    test("creates one model per document file and navigates between them", () => {
        const documentService = createDocumentService();
        const service = new PlaygroundEditorService(documentService);

        expect(models.map((model) => model.path)).toEqual(["/playground-next/index.ts", "/playground-next/helper.ts"]);
        expect(service.activeFile).toBe("index.ts");

        service.attach({} as HTMLDivElement);
        service.reveal("helper.ts");
        expect(setPosition).not.toHaveBeenCalled();

        service.reveal("helper.ts", 2, 3);

        expect(service.activeFile).toBe("helper.ts");
        expect(setModel).toHaveBeenLastCalledWith(models[1]);
        expect(setPosition).toHaveBeenLastCalledWith({ lineNumber: 2, column: 3 });
        expect(revealPositionInCenter).toHaveBeenLastCalledWith({ lineNumber: 2, column: 3 });

        models[1].value = "export const helper = 2;";
        models[1].change?.();
        expect(documentService.setFileContent).toHaveBeenCalledWith("helper.ts", "export const helper = 2;");

        service.dispose();
        expect(models.every((model) => model.dispose.mock.calls.length === 1)).toBe(true);
    });

    test("replaces removed models and follows the new document entry", () => {
        const documentService = createDocumentService();
        const service = new PlaygroundEditorService(documentService);
        const initialModels = [...models];

        documentService.replaceDocument({
            ...documentService.document,
            language: "JS",
            entry: "replacement.js",
            files: { "replacement.js": "export const replacement = true;" },
        });

        expect(initialModels.every((model) => model.dispose.mock.calls.length === 1)).toBe(true);
        expect(models[2]).toMatchObject({
            language: "javascript",
            path: "/playground-next/replacement.js",
        });
        expect(service.activeFile).toBe("replacement.js");

        service.dispose();
    });
});
