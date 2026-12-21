/** @vitest-environment happy-dom */

import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { Observable } from "core/Misc/observable";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SettingsStoreContext } from "shared-ui-components/modularTool/contexts/settingsContext";
import { SettingsStore } from "shared-ui-components/modularTool/services/settingsStore";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { type IPlaygroundDocument, DocumentFormatVersion, ExecutionContractVersion } from "../../src/next/contracts/document";
import { PlaygroundEditorService } from "../../src/next/editor/editorService";
import { type IDocumentService } from "../../src/next/contracts/services";

type ModelMock = {
    language: string;
    path: string;
    uri: { path: string };
    value: string;
    change: (() => void) | undefined;
    dispose: ReturnType<typeof vi.fn>;
    getLanguageId: () => string;
    getValue: ReturnType<typeof vi.fn<() => string>>;
    setValue: ReturnType<typeof vi.fn<(value: string) => void>>;
    onDidChangeContent: (callback: () => void) => void;
};

const typeLibDisposables = vi.hoisted(() => [] as Array<{ dispose: ReturnType<typeof vi.fn> }>);
const addExtraLib = vi.hoisted(() =>
    vi.fn(() => {
        const disposable = { dispose: vi.fn() };
        typeLibDisposables.push(disposable);
        return disposable;
    })
);
const models: ModelMock[] = [];
const setModel = vi.fn();
const setPosition = vi.fn();
const revealPositionInCenter = vi.fn();
const restoreViewState = vi.fn();
const disposeEditor = vi.fn();
const updateOptions = vi.fn();
const viewState = { cursorState: [] };
const createEditor = vi.fn((_host: HTMLElement, _options: { ariaLabel: string; model: ModelMock | null }) => ({
    dispose: disposeEditor,
    focus: vi.fn(),
    getAction: vi.fn(),
    revealPositionInCenter,
    restoreViewState,
    saveViewState: () => viewState,
    setModel,
    setPosition,
    updateOptions,
}));
const registerLanguage = vi.fn();
let markerChange: ((resources: Array<{ path: string }>) => void) | undefined;
let markers: Array<{ resource: { path: string }; severity: number; startLineNumber: number; startColumn: number; message: string }> = [];

vi.mock("monaco-editor/editor/editor.main", () => ({}));
vi.mock("monaco-editor/languages/features/register.all", () => ({
    typescript: {
        ModuleKind: { ESNext: 99 },
        ModuleResolutionKind: { NodeJs: 2 },
        ScriptTarget: { ESNext: 99 },
        javascriptDefaults: {
            addExtraLib,
            setCompilerOptions: vi.fn(),
            setDiagnosticsOptions: vi.fn(),
            setEagerModelSync: vi.fn(),
        },
        typescriptDefaults: {
            addExtraLib,
            setCompilerOptions: vi.fn(),
            setDiagnosticsOptions: vi.fn(),
            setEagerModelSync: vi.fn(),
        },
    },
}));
vi.mock("monaco-editor/editor/editor.api", () => ({
    Uri: {
        from: ({ path }: { path: string }) => ({ path }),
    },
    languages: {
        getLanguages: () => [],
        register: (...args: unknown[]) => registerLanguage(...args),
        setMonarchTokensProvider: vi.fn(),
        setLanguageConfiguration: vi.fn(),
    },
    editor: {
        createModel: (value: string, language: string, uri: { path: string }) => {
            const model: ModelMock = {
                language,
                path: uri.path,
                uri,
                value,
                change: undefined,
                dispose: vi.fn(),
                getLanguageId: () => model.language,
                getValue: vi.fn(() => model.value),
                setValue: vi.fn((nextValue: string) => {
                    model.value = nextValue;
                    model.change?.();
                }),
                onDidChangeContent: (callback) => {
                    model.change = callback;
                },
            };
            models.push(model);
            return model;
        },
        create: (host: HTMLElement, options: { ariaLabel: string; model: ModelMock | null }) => createEditor(host, options),
        setModelLanguage: (model: ModelMock, language: string) => {
            model.language = language;
        },
        setTheme: vi.fn(),
        getModelMarkers: ({ resource }: { resource: { path: string } }) => markers.filter((marker) => marker.resource.path === resource.path),
        onDidChangeMarkers: (callback: (resources: Array<{ path: string }>) => void) => {
            markerChange = callback;
            return { dispose: vi.fn() };
        },
    },
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
}));

type DocumentServiceMock = IDocumentService & {
    replaceDocument(document: IPlaygroundDocument): void;
    updateDocument(document: IPlaygroundDocument): void;
};

function createDocumentService(imports: Readonly<Record<string, string>> = {}): DocumentServiceMock {
    const onChanged = new Observable<void>();
    let documentGeneration = 0;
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
        imports,
    };

    return {
        get document() {
            return document;
        },
        get documentGeneration() {
            return documentGeneration;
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
            documentGeneration++;
            document = nextDocument;
            onChanged.notifyObservers();
        },
        updateDocument: (nextDocument) => {
            document = nextDocument;
            onChanged.notifyObservers();
        },
    };
}

describe("PlaygroundEditorService", () => {
    beforeEach(() => {
        models.length = 0;
        markers = [];
        markerChange = undefined;
        typeLibDisposables.length = 0;
        vi.clearAllMocks();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("declare namespace BABYLON { class Scene {} }"))
        );
    });

    test("creates one model per document file and navigates between them", () => {
        const documentService = createDocumentService();
        const service = new PlaygroundEditorService(documentService);

        expect(models.map((model) => model.path.split("/").pop())).toEqual(["index.ts", "helper.ts"]);
        expect(service.activeFile).toBe("index.ts");

        service.attach(document.createElement("div"));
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

    test("publishes Monaco markers as navigable editor diagnostics", () => {
        const service = new PlaygroundEditorService(createDocumentService());
        const observed = vi.fn();
        service.onDiagnosticsChanged.add(observed);
        markers = [
            {
                resource: models[1].uri,
                severity: 8,
                startLineNumber: 3,
                startColumn: 7,
                message: "Type mismatch",
            },
        ];

        markerChange?.([models[1].uri]);

        expect(service.diagnostics).toEqual([{ file: "helper.ts", line: 3, column: 7, message: "Type mismatch", severity: "error" }]);
        expect(observed).toHaveBeenCalledOnce();
        service.dispose();
    });

    test("does not republish diagnostics for content-only document changes", () => {
        const documentService = createDocumentService();
        const service = new PlaygroundEditorService(documentService);
        const observed = vi.fn();
        service.onDiagnosticsChanged.add(observed);
        markers = [
            {
                resource: models[0].uri,
                severity: 8,
                startLineNumber: 1,
                startColumn: 1,
                message: "Existing error",
            },
        ];
        markerChange?.([models[0].uri]);
        observed.mockClear();

        models[0].value = "export const value = helper + 1;";
        models[0].change?.();

        expect(service.diagnostics).toEqual([{ file: "index.ts", line: 1, column: 1, message: "Existing error", severity: "error" }]);
        expect(observed).not.toHaveBeenCalled();
        service.dispose();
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
            path: expect.stringMatching(/\/replacement\.js$/),
        });
        expect(service.activeFile).toBe("replacement.js");

        service.dispose();
    });

    test("disposes Babylon typings when the runtime profile changes", async () => {
        const documentService = createDocumentService();
        const service = new PlaygroundEditorService(documentService);
        await vi.waitFor(() => expect(typeLibDisposables.length).toBeGreaterThan(0));
        const esmDisposables = [...typeLibDisposables];

        documentService.updateDocument({ ...documentService.document, runtime: "esm-module" });

        expect(esmDisposables.every((disposable) => disposable.dispose.mock.calls.length === 1)).toBe(true);
        service.dispose();
    });

    test("reuses the typing selection while only source files change", () => {
        let importMapReads = 0;
        const imports = new Proxy(
            {},
            {
                ownKeys: () => {
                    importMapReads++;
                    return [];
                },
            }
        );
        const documentService = createDocumentService(imports);
        documentService.updateDocument({ ...documentService.document, runtime: "classic" });
        const service = new PlaygroundEditorService(documentService);
        const initialReads = importMapReads;
        expect(initialReads).toBeGreaterThan(0);

        documentService.setFileContent("index.ts", "export const changed = true;");

        expect(importMapReads).toBe(initialReads);
        service.dispose();
    });

    test("retries failed core declarations only when the document is reopened", async () => {
        const documentService = createDocumentService();
        let coreRequests = 0;
        vi.stubGlobal(
            "fetch",
            vi.fn(async (input: RequestInfo | URL) => {
                const url = String(input);
                if (url.endsWith("/babylon.d.ts") && ++coreRequests === 1) {
                    return new Response("", { status: 503 });
                }
                return new Response("declare namespace BABYLON { class Scene {} }");
            })
        );
        const service = new PlaygroundEditorService(documentService);
        await vi.waitFor(() => expect(coreRequests).toBe(1));
        expect(typeLibDisposables).toHaveLength(0);

        documentService.updateDocument({ ...documentService.document, files: { "index.ts": "export const changed = true;" } });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(coreRequests).toBe(1);

        documentService.replaceDocument(documentService.document);
        await vi.waitFor(() => expect(coreRequests).toBe(2));
        await vi.waitFor(() => expect(typeLibDisposables.length).toBeGreaterThan(0));
        service.dispose();
    });

    test("loads local framework typings from the paired CDN port", async () => {
        const documentService = createDocumentService();
        vi.stubGlobal("__CDN_PORT__", 1447);
        documentService.updateDocument({ ...documentService.document, framework: { channel: "local" } });
        const service = new PlaygroundEditorService(documentService);

        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("//localhost:1447/babylon.d.ts", expect.anything()));
        expect(service.typingStatus).toBeUndefined();
        service.dispose();
    });

    test("shows a subtle status when local core typings are unavailable", async () => {
        const documentService = createDocumentService();
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        vi.stubGlobal("__CDN_PORT__", 1447);
        vi.mocked(fetch).mockImplementation(async (input) => new Response("", { status: String(input).endsWith("/babylon.d.ts") ? 503 : 200 }));
        documentService.updateDocument({ ...documentService.document, framework: { channel: "local" } });
        const service = new PlaygroundEditorService(documentService);

        await vi.waitFor(() => expect(service.typingStatus).toBe("Local typings unavailable"));
        const host = document.createElement("div");
        const root = createRoot(host);
        const Editor = service.component;
        act(() =>
            root.render(
                <FluentProvider theme={webLightTheme}>
                    <SettingsStoreContext.Provider value={new SettingsStore("playground-editor-test")}>
                        <Editor />
                    </SettingsStoreContext.Provider>
                </FluentProvider>
            )
        );
        expect(host.querySelector('[role="status"]')?.textContent).toBe("Local typings unavailable");
        act(() => root.unmount());
        service.dispose();
        vi.unstubAllGlobals();
    });

    test("replaces identical files with fresh undo and view state while ordinary changes retain their models", () => {
        const documentService = createDocumentService();
        const service = new PlaygroundEditorService(documentService);
        const initialDocument = documentService.document;
        const initialModel = models[0];
        const detach = service.attach(document.createElement("div"));

        initialModel.setValue("edited");
        initialModel.setValue(initialDocument.files["index.ts"]);
        documentService.updateDocument(documentService.document);
        expect(initialModel.dispose).not.toHaveBeenCalled();
        expect(models).toHaveLength(2);
        expect(setModel).not.toHaveBeenCalled();
        expect(models[1].getValue).not.toHaveBeenCalled();
        expect(initialModel.getValue).toHaveBeenCalledTimes(2);
        detach();

        documentService.replaceDocument(initialDocument);

        expect(initialModel.dispose).toHaveBeenCalledOnce();
        expect(models[2].value).toBe(initialModel.value);
        expect(models[2].path).not.toBe(initialModel.path);
        service.attach(document.createElement("div"));
        expect(createEditor).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ model: models[2] }));
        expect(restoreViewState).not.toHaveBeenCalled();
        service.dispose();
    });

    test("restores the current file's view on reattach and ignores stale detach functions", () => {
        const service = new PlaygroundEditorService(createDocumentService());
        const detachFirst = service.attach(document.createElement("div"));
        const detachSecond = service.attach(document.createElement("div"));
        expect(restoreViewState).toHaveBeenCalledWith(viewState);

        detachFirst();
        expect(disposeEditor).toHaveBeenCalledOnce();
        detachSecond();
        expect(disposeEditor).toHaveBeenCalledTimes(2);
        service.dispose();
    });

    test("drops an inherited file name and falls back to the first own file", () => {
        const documentService = createDocumentService();
        documentService.updateDocument({ ...documentService.document, entry: "constructor", files: { constructor: "export {};" } });
        const service = new PlaygroundEditorService(documentService);
        service.attach(document.createElement("div"));

        documentService.updateDocument({ ...documentService.document, files: { "index.ts": "export {};" } });

        expect(models[0].dispose).toHaveBeenCalledOnce();
        expect(service.activeFile).toBe("index.ts");
        expect(setModel).toHaveBeenLastCalledWith(models[1]);
        service.dispose();
    });

    test("uses each file's language and updates retained fallback and FX models", () => {
        const documentService = createDocumentService();
        documentService.updateDocument({
            ...documentService.document,
            entry: "main",
            files: {
                main: "export {};",
                "helper.js": "",
                "shader.wgsl": "",
                "effect.fx": "// GLSL equivalent: void main()\nfn main() {}",
                "nested.fx": "/* outer /* nested */ void main() {} // */\nfn main() {}",
                "nestedLibrary.fx": "#define ENABLE_COLOR\n/* outer /* nested */ void main() {} // */\nconst Color = vec4f(0);",
                "nestedDirectives.fx": "#define ENABLE_COLOR\n#include<atmosphereFunctions>\n/* Porting notes /* old GLSL */ void main() {} // */",
                "nonNesting.fx": "/* Example block opener: /* */\nvoid main() {}",
                "directive.fx": "/*\nHeader\n*/\n\t# version 300 es\nuniform sampler2D textureSampler;",
            },
        });
        const service = new PlaygroundEditorService(documentService);
        expect(models.map(({ language }) => language)).toEqual(["typescript", "javascript", "wgsl", "wgsl", "wgsl", "wgsl", "wgsl", "glsl", "glsl"]);

        documentService.updateDocument({ ...documentService.document, language: "JS" });
        models[3].setValue("uniform sampler2D textureSampler;\nvoid /* caveat */ main() { gl_FragColor = texture2D(textureSampler, vec2(0.0)); }");

        expect(models.map(({ language }) => language)).toEqual(["javascript", "javascript", "wgsl", "glsl", "wgsl", "wgsl", "wgsl", "glsl", "glsl"]);
        expect(registerLanguage).toHaveBeenCalledWith(expect.objectContaining({ id: "glsl" }));
        service.dispose();
    });

    test.each([
        ["attribute position: vec3f;\n@vertex fn main() {}", "wgsl"],
        ["varying uv : vec2f;", "wgsl"],
        ["varying uv\u00e9: vec2f;", "wgsl"],
        ["varying uv", "wgsl"],
        ["attribute highp vec3 position;", "glsl"],
        ["varying highp\nvec2 uv[2];\nuniform sampler2D textureSampler;", "glsl"],
        ["#define UV_DECL vec2 vUV\nvarying UV_DECL;\nuniform sampler2D textureSampler;", "glsl"],
        ["#define UV_DECL(name) vec2 name\nvarying UV_DECL(vUV);", "glsl"],
    ])("recognizes shader declarations in %s as %s", (source, language) => {
        const documentService = createDocumentService();
        documentService.updateDocument({ ...documentService.document, entry: "shader.fx", files: { "shader.fx": source } });
        const service = new PlaygroundEditorService(documentService);

        expect(models[0].language).toBe(language);
        service.dispose();
    });

    test.each(["varying vec2 vUV", "#define UV_DECL(name) vec2 name\nvarying UV_DECL(vUV)"])("retains GLSL while editing the terminator in %s", (source) => {
        const documentService = createDocumentService();
        documentService.updateDocument({ ...documentService.document, entry: "shader.fx", files: { "shader.fx": `${source};` } });
        const service = new PlaygroundEditorService(documentService);

        expect(models[0].language).toBe("glsl");
        models[0].setValue(source);
        expect(models[0].language).toBe("glsl");
        models[0].setValue(`${source};`);
        expect(models[0].language).toBe("glsl");
        models[0].setValue(`${source}\n@fragment fn main() {}`);
        expect(models[0].language).toBe("wgsl");

        service.dispose();
    });

    test.each(["@fragment fn main() {}", "fn helper() {}"])("keeps WGSL highlighting while typing a varying above %s", (source) => {
        const documentService = createDocumentService();
        documentService.updateDocument({ ...documentService.document, entry: "shader.fx", files: { "shader.fx": source } });
        const service = new PlaygroundEditorService(documentService);

        expect(models[0].language).toBe("wgsl");
        models[0].setValue(`varying uv\n${source}`);
        expect(models[0].language).toBe("wgsl");
        models[0].setValue(`varying uv:\n${source}`);
        expect(models[0].language).toBe("wgsl");
        models[0].setValue(`varying uv: vec2f;\n${source}`);
        expect(models[0].language).toBe("wgsl");

        service.dispose();
    });

    test.each(["fn main() {}", "var<private> counter: u32;", "var<storage, read> data: array<u32>;"])("keeps ambiguous FX edits in GLSL but switches for %s", (wgsl) => {
        const documentService = createDocumentService();
        const shader = "#define LIGHT 1.0\n/* Example opener: /* */\nprecision mediump float;\nvoid main() { gl_FragColor = vec4(LIGHT); }";
        documentService.updateDocument({ ...documentService.document, entry: "shader.fx", files: { "shader.fx": shader } });
        const service = new PlaygroundEditorService(documentService);

        expect(models[0].language).toBe("glsl");
        models[0].setValue(`${shader}\n// Literal closer: */`);
        expect(models[0].language).toBe("glsl");

        models[0].setValue(`/* Porting notes /* old GLSL */ void main() {} // */\n${wgsl}`);
        expect(models[0].language).toBe("wgsl");

        service.dispose();
    });

    test("mounts, associates the tabs with the editor, and detaches on unmount", () => {
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
        vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
        const host = document.createElement("div");
        document.body.appendChild(host);
        const root = createRoot(host);
        const service = new PlaygroundEditorService(createDocumentService());
        const Editor = service.component;

        try {
            act(() =>
                root.render(
                    <FluentProvider theme={webLightTheme}>
                        <SettingsStoreContext.Provider value={new SettingsStore("playground-editor-test")}>
                            <Editor />
                        </SettingsStoreContext.Provider>
                    </FluentProvider>
                )
            );
            const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
            const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            expect(createEditor).toHaveBeenCalledExactlyOnceWith(panel, expect.objectContaining({ ariaLabel: "Code editor: index.ts" }));
            expect([...tabs].map((tab) => tab.getAttribute("aria-controls"))).toEqual([panel.id, panel.id]);
            expect(panel.getAttribute("aria-labelledby")).toBe(tabs[0].id);

            act(() => tabs[1].click());

            expect(tabs[1].getAttribute("aria-selected")).toBe("true");
            expect(panel.getAttribute("aria-labelledby")).toBe(tabs[1].id);
            expect(updateOptions).toHaveBeenLastCalledWith({ ariaLabel: "Code editor: helper.ts" });
            expect(setModel).toHaveBeenLastCalledWith(models[1]);
            expect(disposeEditor).not.toHaveBeenCalled();
        } finally {
            act(() => root.unmount());
            host.remove();
            service.dispose();
            vi.unstubAllGlobals();
        }
        expect(disposeEditor).toHaveBeenCalledOnce();
    });
});
