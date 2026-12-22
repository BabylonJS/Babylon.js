import { type FunctionComponent } from "react";

import { type IDisposable } from "core/index";
import { Observable } from "core/Misc/observable";
import { Textarea } from "shared-ui-components/fluent/primitives/textarea";
import { useObservableState } from "shared-ui-components/modularTool/hooks/observableHooks";
import { type ServiceDefinition } from "shared-ui-components/modularTool/modularity/serviceDefinition";

import {
    type DocumentOrigin,
    type EffectiveBackend,
    type IDocumentMetadata,
    type IPlaygroundDocument,
    type RuntimeProfile,
    DocumentFormatVersion,
    ExecutionContractVersion,
} from "../contracts/document";
import { type IExecutionSnapshot, type IRunError, type RunState } from "../contracts/runner";
import {
    type IConsoleEntry,
    type IDocumentService,
    type IEditorDiagnostic,
    type IEditorService,
    type IResolverService,
    type IRunService,
    type ISaveResult,
    DocumentServiceIdentity,
    EditorServiceIdentity,
    ResolverServiceIdentity,
    RunServiceIdentity,
} from "../contracts/services";

/**
 * In-memory stand-ins for the preview services. They let each stream build and test against the
 * contracts before the real implementations exist. When a stream lands its real service, it
 * replaces the matching mock in `main.tsx`. Mocks never touch the network or the snippet server.
 */

/* eslint-disable @typescript-eslint/naming-convention */
const MockTemplates: Record<RuntimeProfile, string> = {
    classic: `var createScene = function () {
    var scene = new BABYLON.Scene(engine);
    var camera = new BABYLON.ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 6, BABYLON.Vector3.Zero(), scene);
    camera.attachControl(canvas, true);
    new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene);
    BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2 }, scene);
    BABYLON.MeshBuilder.CreateGround("ground", { width: 6, height: 6 }, scene);
    return scene;
};
`,
    "babylon-esm": `import { ArcRotateCamera, HemisphericLight, MeshBuilder, Scene, Vector3 } from "@babylonjs/core";

export const createScene = (engine, canvas) => {
    const scene = new Scene(engine);
    const camera = new ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 6, Vector3.Zero(), scene);
    camera.attachControl(canvas, true);
    new HemisphericLight("light", new Vector3(0, 1, 0), scene);
    MeshBuilder.CreateSphere("sphere", { diameter: 2 }, scene);
    MeshBuilder.CreateGround("ground", { width: 6, height: 6 }, scene);
    return scene;
};
`,
    "esm-module": `export default function run({ canvas }) {
    const context = canvas.getContext("2d");
    context.fillStyle = "#3a94fc";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return () => context.clearRect(0, 0, canvas.width, canvas.height);
}
`,
};
/* eslint-enable @typescript-eslint/naming-convention */

const EmptyMetadata: IDocumentMetadata = { name: "", description: "", tags: "" };

function CreateMockDocument(runtime: RuntimeProfile): IPlaygroundDocument {
    return {
        formatVersion: DocumentFormatVersion,
        executionContract: ExecutionContractVersion,
        runtime,
        language: "JS",
        entry: "index.js",
        // eslint-disable-next-line @typescript-eslint/naming-convention
        files: { "index.js": MockTemplates[runtime] },
        backend: "auto",
        framework: { channel: "stable", version: "9.38.0" },
        imports: {},
    };
}

export const MockDocumentServiceDefinition: ServiceDefinition<[IDocumentService], []> = {
    friendlyName: "Mock Playground Document Service",
    produces: [DocumentServiceIdentity],
    factory: () => {
        const onChanged = new Observable<void>();
        let document = CreateMockDocument("classic");
        let documentGeneration = 0;
        let metadata: IDocumentMetadata = { ...EmptyMetadata };
        let origin: DocumentOrigin = { kind: "new" };
        let isDirty = false;
        let nextId = 1;

        const saveAsync = async (): Promise<ISaveResult> => {
            const id = origin.kind === "snippet" ? origin.id : `MOCK${nextId++}`;
            const revision = origin.kind === "snippet" ? String(Number(origin.revision) + 1) : "0";
            origin = { kind: "snippet", id, revision, legacyFormat: false };
            isDirty = false;
            onChanged.notifyObservers();
            return { id, revision };
        };

        return {
            get document() {
                return document;
            },
            get documentGeneration() {
                return documentGeneration;
            },
            get metadata() {
                return metadata;
            },
            get origin() {
                return origin;
            },
            get isDirty() {
                return isDirty;
            },
            onChanged,
            newDocument: (runtime, options) => {
                if (isDirty && !options?.discardUnsavedChanges) {
                    throw new Error("Confirm before discarding mock edits.");
                }
                document = CreateMockDocument(runtime);
                documentGeneration++;
                metadata = { ...EmptyMetadata };
                origin = { kind: "new" };
                isDirty = false;
                onChanged.notifyObservers();
            },
            loadSnippetAsync: async (id, options) => {
                if (isDirty && !options?.discardUnsavedChanges) {
                    throw new Error("Mock edits are not stored. Confirm before discarding them.");
                }
                const [snippetId, revision = "0"] = id.replace(/^#/, "").split("#");
                document = CreateMockDocument("babylon-esm");
                documentGeneration++;
                metadata = { ...EmptyMetadata, name: `Mock snippet ${snippetId}` };
                origin = { kind: "snippet", id: snippetId, revision, legacyFormat: false };
                isDirty = false;
                onChanged.notifyObservers();
            },
            setFileContent: (path, content) => {
                document = { ...document, files: { ...document.files, [path]: content } };
                isDirty = true;
                onChanged.notifyObservers();
            },
            addFile: (path, content = "") => {
                document = { ...document, files: { ...document.files, [path]: content } };
                isDirty = true;
                onChanged.notifyObservers();
            },
            renameFile: (path, nextPath) => {
                const files = Object.fromEntries(Object.entries(document.files).map(([file, content]) => [file === path ? nextPath : file, content]));
                document = { ...document, entry: document.entry === path ? nextPath : document.entry, files };
                isDirty = true;
                onChanged.notifyObservers();
            },
            removeFile: (path) => {
                const files = Object.fromEntries(Object.entries(document.files).filter(([file]) => file !== path));
                document = { ...document, entry: document.entry === path ? Object.keys(files)[0] : document.entry, files };
                isDirty = true;
                onChanged.notifyObservers();
            },
            setMetadata: (partial) => {
                metadata = { ...metadata, ...partial };
                isDirty = true;
                onChanged.notifyObservers();
            },
            saveAsync,
            forkAsync: async () => {
                origin = { kind: "new" };
                return await saveAsync();
            },
            dispose: () => onChanged.clear(),
        } satisfies IDocumentService & IDisposable;
    },
};

export const MockEditorServiceDefinition: ServiceDefinition<[IEditorService], [IDocumentService]> = {
    friendlyName: "Mock Playground Editor Service",
    produces: [EditorServiceIdentity],
    consumes: [DocumentServiceIdentity],
    factory: (documentService) => {
        const onDiagnosticsChanged = new Observable<void>();
        const onActiveFileChanged = new Observable<void>();
        let activeFile: string | undefined = documentService.document.entry;
        const diagnostics: IEditorDiagnostic[] = [];

        // When the document is replaced, fall back to its entry if the active file no longer exists.
        const documentObserver = documentService.onChanged.add(() => {
            const files = documentService.document.files;
            if (activeFile === undefined || !(activeFile in files)) {
                activeFile = documentService.document.entry;
                onActiveFileChanged.notifyObservers();
            }
        });

        // eslint-disable-next-line @typescript-eslint/naming-convention
        const MockEditor: FunctionComponent = () => {
            const file = useObservableState(() => activeFile ?? documentService.document.entry, onActiveFileChanged);
            const content = useObservableState(() => documentService.document.files[file] ?? "", documentService.onChanged);
            return <Textarea title={`Mock editor: ${file}`} value={content} onChange={(value) => documentService.setFileContent(file, value)} />;
        };

        return {
            component: MockEditor,
            get activeFile() {
                return activeFile;
            },
            get diagnostics() {
                return diagnostics;
            },
            onDiagnosticsChanged,
            onActiveFileChanged,
            reveal: (file) => {
                activeFile = file;
                onActiveFileChanged.notifyObservers();
            },
            formatAsync: async () => {},
            dispose: () => {
                documentObserver.remove(true);
                onDiagnosticsChanged.clear();
                onActiveFileChanged.clear();
            },
        } satisfies IEditorService & IDisposable;
    },
};

export const MockResolverServiceDefinition: ServiceDefinition<[IResolverService], []> = {
    friendlyName: "Mock Playground Resolver Service",
    produces: [ResolverServiceIdentity],
    factory: () => {
        return {
            createSnapshotAsync: async (document): Promise<IExecutionSnapshot> => {
                return {
                    runtime: document.runtime,
                    backend: document.backend,
                    framework: { ...document.framework },
                    entry: document.entry,
                    modules: { ...document.files },
                    importMap: { ...document.imports },
                    resolution: { policyVersion: 0, dependencies: {} },
                    assetBase: document.assetBase,
                };
            },
        } satisfies IResolverService;
    },
};

export const MockRunServiceDefinition: ServiceDefinition<[IRunService], []> = {
    friendlyName: "Mock Playground Run Service",
    produces: [RunServiceIdentity],
    factory: () => {
        const onChanged = new Observable<void>();
        const onConsoleChanged = new Observable<void>();
        const onErrorsChanged = new Observable<void>();
        let state: RunState = "idle";
        let errors: IRunError[] = [];
        let console: IConsoleEntry[] = [];
        let fps: number | undefined;
        let backend: EffectiveBackend | undefined;
        let nextConsoleId = 0;

        const setState = (next: RunState, effectiveBackend?: EffectiveBackend) => {
            state = next;
            fps = next === "running" ? 60 : undefined;
            backend = next === "running" ? effectiveBackend : undefined;
            onChanged.notifyObservers();
        };

        return {
            get state() {
                return state;
            },
            get errors() {
                return errors;
            },
            get console() {
                return console;
            },
            get fps() {
                return fps;
            },
            get backend() {
                return backend;
            },
            onChanged,
            onConsoleChanged,
            onErrorsChanged,
            attach: (container) => {
                const placeholder = container.ownerDocument.createElement("div");
                placeholder.dataset.testid = "playground-next-mock-runner";
                container.appendChild(placeholder);
                return () => placeholder.remove();
            },
            runAsync: async (snapshot) => {
                errors = [];
                onErrorsChanged.notifyObservers();
                // Console history covers the latest run only.
                console = [{ id: nextConsoleId++, level: "info", text: `Mock run of ${snapshot.entry}`, timestamp: Date.now() }];
                onConsoleChanged.notifyObservers();
                setState("preparing");
                // Generic ESM entries own rendering, so no backend is reported for them.
                setState("running", snapshot.runtime === "esm-module" ? undefined : snapshot.backend === "auto" ? "webgl2" : snapshot.backend);
            },
            stopAsync: async () => setState("stopped"),
            clearConsole: () => {
                console = [];
                onConsoleChanged.notifyObservers();
            },
            setInspectorVisibleAsync: async () => {},
            dispose: () => {
                onChanged.clear();
                onConsoleChanged.clear();
                onErrorsChanged.clear();
            },
        } satisfies IRunService & IDisposable;
    },
};

/** All mock services, in dependency order. */
export const MockServiceDefinitions = [MockDocumentServiceDefinition, MockEditorServiceDefinition, MockResolverServiceDefinition, MockRunServiceDefinition] as const;
