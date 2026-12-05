import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";

const getTypeScriptWorkerMock = vi.fn();
const getModelMock = vi.fn();
const getModelsMock = vi.fn(() => []);
const createModelMock = vi.fn();
const loggerWarnMock = vi.fn();

vi.mock("monaco-editor/esm/vs/languages/features/register.all", () => ({
    typescript: {
        ModuleKind: { ESNext: 99 },
        ModuleResolutionKind: { NodeJs: 2 },
        ScriptTarget: { ESNext: 99 },
        JsxEmit: { ReactJSX: 4 },
        getTypeScriptWorker: (...args: unknown[]) => getTypeScriptWorkerMock(...args),
        typescriptDefaults: {
            getCompilerOptions: vi.fn(() => ({ lib: [] })),
            setCompilerOptions: vi.fn(),
            setDiagnosticsOptions: vi.fn(),
            setEagerModelSync: vi.fn(),
            addExtraLib: vi.fn(() => ({ dispose: vi.fn() })),
        },
        javascriptDefaults: {
            getCompilerOptions: vi.fn(() => ({ lib: [] })),
            setCompilerOptions: vi.fn(),
            setDiagnosticsOptions: vi.fn(),
            setEagerModelSync: vi.fn(),
            addExtraLib: vi.fn(() => ({ dispose: vi.fn() })),
        },
    },
}));

vi.mock("monaco-editor/esm/vs/editor/editor.api", () => ({
    Uri: {
        parse: (value: string) => ({
            toString: () => value,
            path: value.replace(/^file:\/\//, ""),
        }),
    },
    editor: {
        getModel: (...args: unknown[]) => getModelMock(...args),
        getModels: (...args: unknown[]) => getModelsMock(...args),
        createModel: (...args: unknown[]) => createModelMock(...args),
    },
    MarkerSeverity: {
        Error: 8,
        Warning: 4,
        Info: 2,
    },
}));

vi.mock("@dev/core", () => ({
    Logger: {
        Log: vi.fn(),
        Warn: (...args: unknown[]) => loggerWarnMock(...args),
        Error: vi.fn(),
    },
    Observable: class<T> {
        private _observers: Array<(value: T) => void> = [];
        public add(cb: (value: T) => void) {
            this._observers.push(cb);
            return { remove: () => {} };
        }
        public notifyObservers(value?: T) {
            for (const cb of this._observers) {
                cb(value as T);
            }
        }
        public hasObservers() {
            return this._observers.length > 0;
        }
    },
}));

vi.mock("../../src/tools/localSession", () => ({
    AddFileRevision: vi.fn(),
    ReadLastLocal: vi.fn(() => null),
    WriteLastLocal: vi.fn(),
}));

vi.mock("../../src/tools/utilities", () => ({
    Utilities: {
        ReadStringFromStore: vi.fn((_key: string, defaultValue: string) => defaultValue),
        ReadBoolFromStore: vi.fn((_key: string, defaultValue: boolean) => defaultValue),
    },
}));

import { TsPipeline } from "../../src/tools/monaco/ts/tsPipeline";
import { CreateTsCompilerClient } from "../../src/tools/monaco/ts/tsCompilerClient";
import { CreateV2Runner } from "../../src/tools/monaco/run/runner";
import { MonacoManager } from "../../src/tools/monaco/monacoManager";
import { GlobalState } from "../../src/globalState";
import * as monacoMock from "monaco-editor/esm/vs/editor/editor.api";

function CreateDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe("TsPipeline and CreateV2Runner TS compilation", () => {
    let originalDocument: PropertyDescriptor | undefined;
    let originalWindow: PropertyDescriptor | undefined;
    let originalLocation: PropertyDescriptor | undefined;
    let originalCreateObjectURL: typeof URL.createObjectURL;
    let originalRevokeObjectURL: typeof URL.revokeObjectURL;

    beforeEach(() => {
        vi.clearAllMocks();
        getTypeScriptWorkerMock.mockReset();
        getModelMock.mockReset();
        getModelsMock.mockReset();
        getModelsMock.mockReturnValue([]);
        createModelMock.mockReset();
        loggerWarnMock.mockReset();

        originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
        originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
        originalCreateObjectURL = URL.createObjectURL;
        originalRevokeObjectURL = URL.revokeObjectURL;

        const fakeHead = { appendChild: vi.fn() };
        Object.defineProperty(globalThis, "document", {
            value: {
                getElementById: () => null,
                createElement: () => ({ dataset: {} }),
                head: fakeHead,
            },
            configurable: true,
        });
        Object.defineProperty(globalThis, "window", {
            value: {
                location: { href: "https://playground.babylonjs.com/" },
                addEventListener: vi.fn(),
                setTimeout,
                clearTimeout,
            },
            configurable: true,
        });
        Object.defineProperty(globalThis, "location", {
            value: { href: "https://playground.babylonjs.com/", search: "", pathname: "" },
            configurable: true,
        });

        let blobCounter = 0;
        URL.createObjectURL = vi.fn(() => `blob:test-${++blobCounter}`);
        URL.revokeObjectURL = vi.fn();
    });

    afterEach(() => {
        if (originalDocument) {
            Object.defineProperty(globalThis, "document", originalDocument);
        } else {
            delete (globalThis as Record<string, unknown>).document;
        }
        if (originalWindow) {
            Object.defineProperty(globalThis, "window", originalWindow);
        } else {
            delete (globalThis as Record<string, unknown>).window;
        }
        if (originalLocation) {
            Object.defineProperty(globalThis, "location", originalLocation);
        } else {
            delete (globalThis as Record<string, unknown>).location;
        }
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
    });

    it("transpiles TypeScript directly without awaiting Monaco TS worker", async () => {
        getTypeScriptWorkerMock.mockImplementation(() => {
            throw new Error("Should not touch Monaco TS worker during emitOneAsync");
        });

        const pipeline = new TsPipeline();
        const result = await pipeline.emitOneAsync("index.ts", "export const greet = (name: string): string => `hi ${name}`;");

        expect(getTypeScriptWorkerMock).not.toHaveBeenCalled();
        expect(result.js).toContain("export const greet = (name) => `hi ${name}`;");
        expect(result.js).toContain("sourceMappingURL=data:application/json;base64,");
    });

    it("falls back to the Monaco model when source is not passed explicitly", async () => {
        getModelMock.mockReturnValue({
            getValue: () => "export const value: number = 42;",
        });

        const pipeline = new TsPipeline();
        const result = await pipeline.emitOneAsync("/helper.ts");

        expect(getTypeScriptWorkerMock).not.toHaveBeenCalled();
        expect(result.js).toContain("export const value = 42;");
    });

    it("preserves Unicode string literals, ZWJ emojis, and Unicode module specifiers verbatim", async () => {
        const pipeline = new TsPipeline();
        const runner = await CreateV2Runner(
            {
                v: 2,
                language: "TS",
                entry: "index.ts",
                imports: {},
                files: {
                    "①.ts": 'export const label: string = "10 m² 👨‍👩‍👧‍👦";\nexport const modelPath: string = "models/①.glb";',
                    "index.ts": 'import { label, modelPath } from "./①";\nexport const summary = (): string => `${label} ${modelPath}`;',
                },
            },
            {
                monaco: monacoMock as any,
                skipDiagnostics: true,
            },
            pipeline
        );

        const snap = runner.getPackSnapshot();
        expect(snap.rewritten["①.ts"]).toContain('"10 m² 👨‍👩‍👧‍👦"');
        expect(snap.rewritten["①.ts"]).toContain('"models/①.glb"');
        expect(snap.rewritten["①.ts"]).not.toContain("⟦ZWJ⟧");
        expect(snap.rewritten["index.ts"]).toContain("__pg__/①.ts?v=");
    });

    it("elides cross-file type-only re-exports in multi-file workspaces so emitted ESM links cleanly", async () => {
        const pipeline = new TsPipeline();
        const runner = await CreateV2Runner(
            {
                v: 2,
                language: "TS",
                entry: "index.ts",
                imports: {},
                files: {
                    "types.ts": "export interface Options { intensity: number; }\nexport type Mode = 'fast' | 'accurate';",
                    "mixed.ts": "export interface Config { scale: number; }\nexport const defaultConfig: Config = { scale: 2 };",
                    "index.ts": [
                        'export { Options, Mode } from "./types";',
                        'export { Config, defaultConfig } from "./mixed";',
                        'import { Options } from "./types";',
                        "export function createScene(opts: Options = { intensity: 3 }) { return opts.intensity; }",
                    ].join("\n"),
                },
            },
            {
                monaco: monacoMock as any,
                skipDiagnostics: true,
            },
            pipeline
        );

        const snap = runner.getPackSnapshot();
        const stripSourceMap = (src: string) => src.replace(/\/\/# sourceMappingURL=.*$/m, "");

        // Write emitted modules to a temp dir with relative .mjs links and actually import the entry module
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-multifile-"));
        try {
            const rewriteToLocalMjs = (src: string) =>
                stripSourceMap(src)
                    .replace(/__pg__\/types\.ts\?v=[^"']+/g, "./types.mjs")
                    .replace(/__pg__\/mixed\.ts\?v=[^"']+/g, "./mixed.mjs");

            await fs.writeFile(path.join(tempDir, "types.mjs"), rewriteToLocalMjs(snap.rewritten["types.ts"]), "utf8");
            await fs.writeFile(path.join(tempDir, "mixed.mjs"), rewriteToLocalMjs(snap.rewritten["mixed.ts"]), "utf8");
            await fs.writeFile(path.join(tempDir, "index.mjs"), rewriteToLocalMjs(snap.rewritten["index.ts"]), "utf8");

            const entryMod = await import(pathToFileURL(path.join(tempDir, "index.mjs")).href);
            expect(Object.keys(entryMod).sort()).toEqual(["createScene", "defaultConfig"]);
            expect(entryMod.defaultConfig).toEqual({ scale: 2 });
            expect(entryMod.createScene()).toBe(3);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
        }
    });

    it("does not block CreateV2Runner on Monaco worker diagnostics when onDiagnosticError is provided", async () => {
        getTypeScriptWorkerMock.mockReturnValue(new Promise(() => {}));

        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => "export const x: number = 1;",
            setValue: vi.fn(),
            isDisposed: () => false,
            getAlternativeVersionId: () => 1,
            getPositionAt: () => ({ lineNumber: 1, column: 1 }),
        };
        getModelsMock.mockReturnValue([fakeModel]);

        const pipeline = new TsPipeline();
        const runner = await CreateV2Runner(
            {
                v: 2,
                language: "TS",
                entry: "index.ts",
                imports: {},
                files: { "index.ts": "export const x: number = 1;" },
            },
            {
                monaco: monacoMock as any,
                skipDiagnostics: false,
                onDiagnosticError: vi.fn(),
            },
            pipeline
        );

        expect(runner.getPackSnapshot().rewritten["index.ts"]).toContain("export const x = 1;");
    });

    it("flattens DiagnosticMessageChain objects instead of reporting [object Object]", async () => {
        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => "export const x: number = 1;",
            setValue: vi.fn(),
            isDisposed: () => false,
            getAlternativeVersionId: () => 1,
            getPositionAt: () => ({ lineNumber: 3, column: 10 }),
        };
        getModelsMock.mockReturnValue([fakeModel]);

        const workerClient = {
            getSyntacticDiagnostics: vi.fn(async () => []),
            getSemanticDiagnostics: vi.fn(async () => [
                {
                    start: 5,
                    messageText: {
                        messageText: "Type 'ArrayBufferLike' is not assignable to type 'BlobPart'.",
                        next: [{ messageText: "Type 'SharedArrayBuffer' is missing properties." }],
                    },
                },
            ]),
        };
        getTypeScriptWorkerMock.mockResolvedValue(async () => workerClient);

        const reported = CreateDeferred<{ path: string; message: string; line: number; column: number }>();
        const pipeline = new TsPipeline();

        await CreateV2Runner(
            {
                v: 2,
                language: "TS",
                entry: "index.ts",
                imports: {},
                files: { "index.ts": "export const x: number = 1;" },
            },
            {
                monaco: monacoMock as any,
                skipDiagnostics: false,
                onDiagnosticError: (err) => reported.resolve(err),
            },
            pipeline
        );

        await expect(reported.promise).resolves.toEqual({
            path: "index.ts",
            message: "Type 'ArrayBufferLike' is not assignable to type 'BlobPart'.\nType 'SharedArrayBuffer' is missing properties.",
            line: 3,
            column: 10,
        });
    });

    it("drops deferred diagnostics from a superseded run or edited model", async () => {
        let modelVersion = 1;
        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => "export const x: number = 1;",
            setValue: vi.fn(),
            isDisposed: () => false,
            getAlternativeVersionId: () => modelVersion,
            getPositionAt: () => ({ lineNumber: 1, column: 1 }),
        };
        getModelsMock.mockReturnValue([fakeModel]);

        const deferredRunA = CreateDeferred<Array<{ start: number; messageText: string }>>();
        const deferredRunB = CreateDeferred<Array<{ start: number; messageText: string }>>();
        let callIdx = 0;

        getTypeScriptWorkerMock.mockResolvedValue(async () => ({
            getSyntacticDiagnostics: vi.fn(async () => []),
            getSemanticDiagnostics: vi.fn(async () => (++callIdx === 1 ? await deferredRunA.promise : await deferredRunB.promise)),
        }));

        let activeRun = 1;
        const reportedErrors: Array<{ run: number; message: string }> = [];
        const pipeline = new TsPipeline();

        // Start Run A (activeRun = 1)
        await CreateV2Runner(
            { v: 2, language: "TS", entry: "index.ts", imports: {}, files: { "index.ts": "export const x: number = 1;" } },
            {
                monaco: monacoMock as any,
                skipDiagnostics: false,
                isRunActive: () => activeRun === 1,
                onDiagnosticError: (err) => reportedErrors.push({ run: 1, message: err.message }),
            },
            pipeline
        );

        // Supersede with Run B (activeRun = 2) before Run A's diagnostics finish
        activeRun = 2;
        await CreateV2Runner(
            { v: 2, language: "TS", entry: "index.ts", imports: {}, files: { "index.ts": "export const x: number = 1;" } },
            {
                monaco: monacoMock as any,
                skipDiagnostics: false,
                isRunActive: () => activeRun === 2,
                onDiagnosticError: (err) => reportedErrors.push({ run: 2, message: err.message }),
            },
            pipeline
        );

        // Now resolve Run A's stale error and edit the model before Run B's diagnostic resolves
        deferredRunA.resolve([{ start: 0, messageText: "stale run A error" }]);
        modelVersion = 2;
        deferredRunB.resolve([{ start: 0, messageText: "stale model version error" }]);

        // Flush microtask queues for both deferred resolutions
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        expect(reportedErrors).toEqual([]);
    });

    it("logs unexpected diagnostic worker failures without failing runnable creation", async () => {
        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => "export const x: number = 1;",
            setValue: vi.fn(),
            isDisposed: () => false,
            getAlternativeVersionId: () => 1,
            getPositionAt: () => ({ lineNumber: 1, column: 1 }),
        };
        getModelsMock.mockReturnValue([fakeModel]);

        const warned = CreateDeferred<string>();
        loggerWarnMock.mockImplementation((msg: string) => warned.resolve(msg));
        getTypeScriptWorkerMock.mockRejectedValue(new Error("worker crashed"));

        const pipeline = new TsPipeline();
        const runner = await CreateV2Runner(
            { v: 2, language: "TS", entry: "index.ts", imports: {}, files: { "index.ts": "export const x: number = 1;" } },
            {
                monaco: monacoMock as any,
                skipDiagnostics: false,
                onDiagnosticError: vi.fn(),
            },
            pipeline
        );

        expect(runner.getPackSnapshot().rewritten["index.ts"]).toContain("export const x = 1;");
        await expect(warned.promise).resolves.toContain("worker crashed");
    });

    it("schedules diagnostics on an unchanged manual Run after hydration cached the runner", async () => {
        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => "export const x: number = 1;",
            setValue: vi.fn(),
            isDisposed: () => false,
            getAlternativeVersionId: () => 1,
            getPositionAt: () => ({ lineNumber: 2, column: 5 }),
            onDidChangeContent: vi.fn(() => ({ dispose: vi.fn() })),
            dispose: vi.fn(),
        };
        getModelsMock.mockReturnValue([fakeModel]);
        getModelMock.mockReturnValue(fakeModel);
        createModelMock.mockReturnValue(fakeModel);

        const workerClient = {
            getSyntacticDiagnostics: vi.fn(async () => []),
            getSemanticDiagnostics: vi.fn(async () => [{ start: 0, messageText: "Type mismatch" }]),
        };
        getTypeScriptWorkerMock.mockResolvedValue(async () => workerClient);

        const globalState = new GlobalState();
        globalState.language = "TS";
        globalState.entryFilePath = "index.ts";
        globalState.files = { "index.ts": "export const x: number = 1;" };

        const manager = new MonacoManager(globalState);
        // Populate FilesManager without needing a mounted DOM editor
        vi.spyOn(manager.filesManager, "getFiles").mockReturnValue({ "index.ts": "export const x: number = 1;" });

        const diagObserved = CreateDeferred<{ message: string; lineNumber?: number; columnNumber?: number }>();
        globalState.onErrorObservable.add((err) => {
            if (err) {
                diagObserved.resolve(err);
            }
        });

        // 1) Hydration run skips diagnostics and caches the compiled runner
        const hydratedRunner = await manager.getRunnableAsync({ skipDiagnostics: true });
        expect(getTypeScriptWorkerMock).not.toHaveBeenCalled();

        // 2) Interleaved download lookup (skipDiagnostics: true) reuses cached runner without affecting diagnostics
        const downloadRunner = await manager.getRunnableAsync({ skipDiagnostics: true });
        expect(downloadRunner).toBe(hydratedRunner);
        expect(getTypeScriptWorkerMock).not.toHaveBeenCalled();

        // 3) Unchanged manual Run reuses the cached runner AND schedules diagnostics
        const manualRunner = await manager.getRunnableAsync();
        expect(manualRunner).toBe(hydratedRunner);

        const reported = await diagObserved.promise;
        expect(reported.message).toContain("index.ts:2:5 Type mismatch");
        expect(getTypeScriptWorkerMock).toHaveBeenCalledTimes(1);

        manager.dispose();
    });

    it("preserves user edits made during a deferred emit without calling setValue or publishing stale diagnostics", async () => {
        let modelText = "export const x: number = 'old';";
        let modelVersion = 1;
        const setValueSpy = vi.fn((next: string) => {
            modelText = next;
            modelVersion++;
        });
        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => modelText,
            setValue: setValueSpy,
            isDisposed: () => false,
            getAlternativeVersionId: () => modelVersion,
            getPositionAt: () => ({ lineNumber: 1, column: 1 }),
            onDidChangeContent: vi.fn(() => ({ dispose: vi.fn() })),
            dispose: vi.fn(),
        };
        getModelsMock.mockReturnValue([fakeModel]);
        getModelMock.mockReturnValue(fakeModel);
        createModelMock.mockReturnValue(fakeModel);

        const workerClient = {
            getSyntacticDiagnostics: vi.fn(async () => []),
            getSemanticDiagnostics: vi.fn(async () => [{ start: 0, messageText: "Stale error" }]),
        };
        getTypeScriptWorkerMock.mockResolvedValue(async () => workerClient);

        const deferredEmit = CreateDeferred<Record<string, { js: string }>>();
        const emitStarted = CreateDeferred<void>();
        const emitSpy = vi.spyOn(TsPipeline.prototype, "emitFilesAsync").mockImplementation(async () => {
            emitStarted.resolve();
            return await deferredEmit.promise;
        });

        const globalState = new GlobalState();
        globalState.language = "TS";
        globalState.entryFilePath = "index.ts";
        globalState.files = { "index.ts": modelText };

        const manager = new MonacoManager(globalState);
        vi.spyOn(manager.filesManager, "getFiles").mockImplementation(() => ({ "index.ts": modelText }));

        const errors: unknown[] = [];
        globalState.onErrorObservable.add((err) => {
            if (err) {
                errors.push(err);
            }
        });

        try {
            const runPromise = manager.getRunnableAsync();
            await emitStarted.promise;

            // User keeps typing while the compiler worker is still running.
            modelText = "export const x: number = 42;";
            modelVersion = 2;

            deferredEmit.resolve({ "index.ts": { js: "export const x = 'old';" } });
            await runPromise;

            // Flush microtasks so any scheduled diagnostics would have started.
            await Promise.resolve();
            await Promise.resolve();

            expect(setValueSpy).not.toHaveBeenCalled();
            expect(fakeModel.getValue()).toBe("export const x: number = 42;");
            expect(getTypeScriptWorkerMock).not.toHaveBeenCalled();
            expect(errors).toEqual([]);
        } finally {
            emitSpy.mockRestore();
            manager.dispose();
        }
    });

    it("preserves exported const enums in multi-file workspaces so JS files can import them at runtime", async () => {
        const pipeline = new TsPipeline();
        const files = {
            "enums.ts": `export const enum RenderMode { Fast = 1, Quality = 2 }`,
            "consumer.js": `import { RenderMode } from "./enums.js";\nexport const selected = RenderMode.Quality;`,
            "index.ts": `export { selected } from "./consumer.js";`,
        };

        const outputs = await pipeline.emitFilesAsync(files);
        expect(outputs["enums.ts"].js).toContain("RenderMode");

        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-const-enum-"));
        try {
            await fs.writeFile(path.join(tmpDir, "package.json"), JSON.stringify({ type: "module" }));
            await fs.writeFile(path.join(tmpDir, "enums.js"), outputs["enums.ts"].js);
            await fs.writeFile(path.join(tmpDir, "consumer.js"), files["consumer.js"]);
            await fs.writeFile(path.join(tmpDir, "index.js"), outputs["index.ts"].js);

            const imported = await import(pathToFileURL(path.join(tmpDir, "index.js")).href);
            expect(imported.selected).toBe(2);
        } finally {
            await fs.rm(tmpDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("reads const enums from the declaration sidecar of an explicit .js import", async () => {
        const pipeline = new TsPipeline();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-sidecar-"));
        const files = {
            "flags.js": "export const enabled = true;",
            "flags.d.ts": "export const enum Mode { Fast = 17 }\nexport const enabled: boolean;",
            "index.ts": 'import { Mode, enabled } from "./flags.js";\nexport const selected = enabled ? Mode.Fast : 0;',
        };
        try {
            const outputs = await pipeline.emitFilesAsync(files);
            expect(outputs["index.ts"].js).toContain('import { enabled } from "./flags.js"');
            await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
            await fs.writeFile(path.join(tempDir, "flags.js"), files["flags.js"]);
            await fs.writeFile(path.join(tempDir, "flags.d.ts"), files["flags.d.ts"]);
            await fs.writeFile(path.join(tempDir, "index.js"), outputs["index.ts"].js);
            const entry = await import(pathToFileURL(path.join(tempDir, "index.js")).href);
            expect(entry.selected).toBe(17);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("does not let a .d.ts sidecar shadow a distinct .mjs implementation", async () => {
        const pipeline = new TsPipeline();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-sidecar-mjs-"));
        const files = {
            "flags.js": "export const enabled = true;",
            "flags.d.ts": "export const enum Mode { Fast = 17 }\nexport const enabled: boolean;",
            "flags.mjs": "export const Mode = { Fast: 99 };",
            "index.ts": [
                'import { Mode as MjsMode } from "./flags.mjs";',
                'import { Mode as JsMode, enabled } from "./flags.js";',
                "export const fromMjs = MjsMode.Fast;",
                "export const fromJs = enabled ? JsMode.Fast : 0;",
            ].join("\n"),
        };
        try {
            const outputs = await pipeline.emitFilesAsync(files);
            expect(outputs["index.ts"].js).toContain("./flags.mjs");
            await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
            await fs.writeFile(path.join(tempDir, "flags.js"), files["flags.js"]);
            await fs.writeFile(path.join(tempDir, "flags.d.ts"), files["flags.d.ts"]);
            await fs.writeFile(path.join(tempDir, "flags.mjs"), files["flags.mjs"]);
            await fs.writeFile(path.join(tempDir, "index.js"), outputs["index.ts"].js);
            const entry = await import(pathToFileURL(path.join(tempDir, "index.js")).href);
            expect(entry.fromMjs).toBe(99);
            expect(entry.fromJs).toBe(17);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("does not let a .d.ts sidecar shadow a distinct .cjs implementation", async () => {
        const pipeline = new TsPipeline();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-sidecar-cjs-"));
        const files = {
            "flags.js": "export const enabled = true;",
            "flags.d.ts": "export const enum Mode { Fast = 17 }\nexport const enabled: boolean;",
            "flags.cjs": "exports.Mode = { Fast: 88 };",
            "index.ts": [
                'import { Mode as CjsMode } from "./flags.cjs";',
                'import { Mode as JsMode, enabled } from "./flags.js";',
                "export const fromCjs = CjsMode.Fast;",
                "export const fromJs = enabled ? JsMode.Fast : 0;",
            ].join("\n"),
        };
        try {
            const outputs = await pipeline.emitFilesAsync(files);
            expect(outputs["index.ts"].js).toContain("./flags.cjs");
            await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
            await fs.writeFile(path.join(tempDir, "flags.js"), files["flags.js"]);
            await fs.writeFile(path.join(tempDir, "flags.d.ts"), files["flags.d.ts"]);
            await fs.writeFile(path.join(tempDir, "flags.cjs"), files["flags.cjs"]);
            await fs.writeFile(path.join(tempDir, "index.js"), outputs["index.ts"].js);
            const entry = await import(pathToFileURL(path.join(tempDir, "index.js")).href);
            expect(entry.fromCjs).toBe(88);
            expect(entry.fromJs).toBe(17);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("reserves the emitted JS output path for an explicitly imported .jsx file alongside colliding .ts and .js files", async () => {
        const pipeline = new TsPipeline();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-jsx-collision-"));
        const files = {
            "scene.ts": "export const tsValue: number = 10;",
            "scene.js": "export const jsValue = 20;",
            "scene.jsx": "export const Mode = { Fast: 77 }; export const jsxValue = 30;",
            "scene.d.ts": "export const enum Mode { Fast = 17 }\nexport const jsValue: number;",
            "index.ts": [
                'import { tsValue } from "./scene.ts";',
                'import { Mode as JsxMode, jsxValue } from "./scene.jsx";',
                'import { Mode as JsMode, jsValue } from "./scene.js";',
                "export const fromTs = tsValue;",
                "export const fromJsx = JsxMode.Fast + jsxValue;",
                "export const fromJs = JsMode.Fast + jsValue;",
            ].join("\n"),
        };
        try {
            const outputs = await pipeline.emitFilesAsync(files);
            expect(outputs["scene.ts"].js).toContain("tsValue = 10");
            expect(outputs["index.ts"].js).toContain("./scene.jsx");
            await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
            await fs.writeFile(path.join(tempDir, "scene-ts.mjs"), outputs["scene.ts"].js);
            await fs.writeFile(path.join(tempDir, "scene-js.mjs"), files["scene.js"]);
            await fs.writeFile(path.join(tempDir, "scene-jsx.mjs"), files["scene.jsx"]);
            const runnableIndex = outputs["index.ts"].js.replace("./scene.ts", "./scene-ts.mjs").replace("./scene.jsx", "./scene-jsx.mjs").replace("./scene.js", "./scene-js.mjs");
            await fs.writeFile(path.join(tempDir, "index.mjs"), runnableIndex);
            const entry = await import(pathToFileURL(path.join(tempDir, "index.mjs")).href);
            expect(entry.fromTs).toBe(10);
            expect(entry.fromJsx).toBe(107);
            expect(entry.fromJs).toBe(37);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("does not let a local directory .d.mts file shadow a bare manifest import alias", async () => {
        const pipeline = new TsPipeline();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-bare-alias-"));
        try {
            const runner = await CreateV2Runner(
                {
                    v: 2,
                    language: "TS",
                    entry: "index.ts",
                    imports: { flags: "https://cdn.example.com/flags.js" },
                    files: {
                        "flags/index.d.mts": "export const enum Mode { Fast = 17 }",
                        "flags/index.d.ts": "export const enum Mode { Fast = 17 }",
                        "index.ts": 'import { Mode } from "flags";\nexport const selected = Mode.Fast;',
                    },
                },
                {
                    monaco: monacoMock as any,
                    skipDiagnostics: true,
                },
                pipeline
            );
            const snap = runner.getPackSnapshot();
            const entrySource = snap.rewritten["index.ts"];
            expect(entrySource).toContain("https://cdn.example.com/flags.js");
            expect(entrySource).toContain("Mode.Fast");
            expect(entrySource).not.toContain("selected = 17");

            await fs.writeFile(path.join(tempDir, "remote-flags.mjs"), "export const Mode = { Fast: 123 };\n", "utf8");
            await fs.writeFile(
                path.join(tempDir, "index.mjs"),
                entrySource.replace("https://cdn.example.com/flags.js", "./remote-flags.mjs").replace(/\/\/# sourceMappingURL=.*$/m, ""),
                "utf8"
            );
            const entry = await import(pathToFileURL(path.join(tempDir, "index.mjs")).href);
            expect(entry.selected).toBe(123);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("matches .d.mts sidecars for explicit .mjs imports without cross-shadowing .d.ts", async () => {
        const pipeline = new TsPipeline();
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-sidecar-dmts-"));
        const files = {
            "flags.js": "export const enabled = false;",
            "flags.d.ts": "export const enum Mode { Fast = 17 }\nexport const enabled: boolean;",
            "flags.mjs": "export const enabled = true;",
            "flags.d.mts": "export const enum Mode { Fast = 42 }\nexport const enabled: boolean;",
            "index.ts": 'import { Mode, enabled } from "./flags.mjs";\nexport const selected = enabled ? Mode.Fast : 0;',
        };
        try {
            const outputs = await pipeline.emitFilesAsync(files);
            expect(outputs["index.ts"].js).toContain('import { enabled } from "./flags.mjs"');
            await fs.writeFile(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
            await fs.writeFile(path.join(tempDir, "flags.mjs"), files["flags.mjs"]);
            await fs.writeFile(path.join(tempDir, "flags.d.mts"), files["flags.d.mts"]);
            await fs.writeFile(path.join(tempDir, "index.js"), outputs["index.ts"].js);
            const entry = await import(pathToFileURL(path.join(tempDir, "index.js")).href);
            expect(entry.selected).toBe(42);
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("aborts superseded compilation without mutating the DOM import map", async () => {
        const deferredEmit = CreateDeferred<Record<string, { js: string }>>();
        const emitStarted = CreateDeferred<void>();
        const pipeline = new TsPipeline();
        const emitSpy = vi.spyOn(pipeline, "emitFilesAsync").mockImplementation(async () => {
            emitStarted.resolve();
            return await deferredEmit.promise;
        });

        let active = true;
        try {
            const runnerPromise = CreateV2Runner(
                { v: 2, language: "TS", entry: "index.ts", imports: {}, files: { "index.ts": "export const x: number = 1;" } },
                {
                    monaco: monacoMock as any,
                    skipDiagnostics: true,
                    isRunActive: () => active,
                },
                pipeline
            );
            await emitStarted.promise;
            active = false;
            deferredEmit.resolve({ "index.ts": { js: "export const x = 1;" } });

            await expect(runnerPromise).rejects.toThrow("superseded");
            expect(document.head.appendChild).not.toHaveBeenCalled();
        } finally {
            emitSpy.mockRestore();
            pipeline.dispose();
        }
    });

    it("keeps colliding outputs distinct even if a workspace owns the first virtual slot name", async () => {
        const pipeline = new TsPipeline();
        const runner = await CreateV2Runner(
            {
                v: 2,
                language: "TS",
                entry: "index.ts",
                imports: {},
                files: {
                    "scene.ts": "export interface SceneConfig { id: number; }\nexport const tsValue: number = 10;",
                    "scene.tsx": "export interface ViewProps { label: string; }\nexport const tsxValue = (p: ViewProps) => ({ el: <span />, text: p.label.toUpperCase() });",
                    "scene.js": "export const jsValue = 'raw-js';",
                    "__pg_slot_1__/scene.tsx": 'export const reserved = "workspace-file";',
                    "index.ts": [
                        'export { SceneConfig, tsValue } from "./scene.ts";',
                        'export { ViewProps, tsxValue } from "./scene.tsx";',
                        'export { jsValue } from "./scene.js";',
                        'export { reserved } from "./__pg_slot_1__/scene.tsx";',
                    ].join("\n"),
                },
            },
            {
                monaco: monacoMock as any,
                skipDiagnostics: true,
            },
            pipeline
        );

        const snap = runner.getPackSnapshot();
        const stripSourceMap = (src: string) => src.replace(/\/\/# sourceMappingURL=.*$/m, "");
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bjs-pg-collision-"));
        try {
            const rewriteToLocalMjs = (src: string) =>
                stripSourceMap(src)
                    .replace(/__pg__\/scene\.ts\?v=[^"']+/g, "./scene-ts.mjs")
                    .replace(/__pg__\/scene\.tsx\?v=[^"']+/g, "./scene-tsx.mjs")
                    .replace(/__pg__\/scene\.js\?v=[^"']+/g, "./scene-js.mjs")
                    .replace(/__pg__\/__pg_slot_1__\/scene\.tsx\?v=[^"']+/g, "./workspace-file.mjs")
                    .replace(/https:\/\/esm\.sh\/react\/jsx-runtime/g, "./jsx-runtime.mjs");

            await fs.writeFile(path.join(tempDir, "jsx-runtime.mjs"), "export const jsx = (tag) => ({ tag });\n", "utf8");
            await fs.writeFile(path.join(tempDir, "scene-ts.mjs"), rewriteToLocalMjs(snap.rewritten["scene.ts"]), "utf8");
            await fs.writeFile(path.join(tempDir, "scene-tsx.mjs"), rewriteToLocalMjs(snap.rewritten["scene.tsx"]), "utf8");
            await fs.writeFile(path.join(tempDir, "scene-js.mjs"), rewriteToLocalMjs(snap.rewritten["scene.js"]), "utf8");
            await fs.writeFile(path.join(tempDir, "workspace-file.mjs"), rewriteToLocalMjs(snap.rewritten["__pg_slot_1__/scene.tsx"]), "utf8");
            await fs.writeFile(path.join(tempDir, "index.mjs"), rewriteToLocalMjs(snap.rewritten["index.ts"]), "utf8");

            const entryMod = await import(pathToFileURL(path.join(tempDir, "index.mjs")).href);
            expect(Object.keys(entryMod).sort()).toEqual(["jsValue", "reserved", "tsValue", "tsxValue"]);
            expect(entryMod.tsValue).toBe(10);
            expect(entryMod.tsxValue({ label: "ok" })).toEqual({ el: { tag: "span" }, text: "OK" });
            expect(entryMod.jsValue).toBe("raw-js");
            expect(entryMod.reserved).toBe("workspace-file");
        } finally {
            await fs.rm(tempDir, { recursive: true, force: true });
            pipeline.dispose();
        }
    });

    it("terminates a stalled compiler worker on abort and re-dispatches remaining requests on a fresh worker", async () => {
        const originalWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
        const createdWorkers: Array<{
            onmessage: ((event: MessageEvent) => void) | null;
            onerror: ((event: ErrorEvent) => void) | null;
            onmessageerror: (() => void) | null;
            messages: Array<{ id: number; files: Record<string, string> }>;
            terminated: boolean;
            postMessage: ReturnType<typeof vi.fn>;
            terminate: ReturnType<typeof vi.fn>;
        }> = [];

        class FakeWorker {
            public onmessage: ((event: MessageEvent) => void) | null = null;
            public onerror: ((event: ErrorEvent) => void) | null = null;
            public onmessageerror: (() => void) | null = null;
            public messages: Array<{ id: number; files: Record<string, string> }> = [];
            public terminated = false;
            public postMessage = vi.fn((msg: { id: number; files: Record<string, string> }) => {
                this.messages.push(msg);
            });
            public terminate = vi.fn(() => {
                this.terminated = true;
            });

            constructor() {
                createdWorkers.push(this);
            }
        }

        Object.defineProperty(globalThis, "Worker", { value: FakeWorker, configurable: true });
        const client = CreateTsCompilerClient();
        try {
            const ac1 = new AbortController();
            const ac2 = new AbortController();

            const req1 = client.emitFilesAsync({ "a.ts": "export const a: number = 1;" }, ac1.signal);
            const req2 = client.emitFilesAsync({ "b.ts": "export const b: number = 2;" }, ac2.signal);

            expect(createdWorkers).toHaveLength(1);
            expect(createdWorkers[0].messages).toHaveLength(2);

            // Abort request 1 while worker #1 is hung: worker #1 must be terminated and request 2 re-dispatched to worker #2.
            ac1.abort(new Error("Timed out"));
            await expect(req1).rejects.toThrow("Timed out");
            expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);
            expect(createdWorkers).toHaveLength(2);
            expect(createdWorkers[1].messages).toHaveLength(1);

            const req2Msg = createdWorkers[1].messages[0];
            createdWorkers[1].onmessage?.({ data: { type: "ready" } } as MessageEvent);
            createdWorkers[1].onmessage?.({
                data: { type: "result", id: req2Msg.id, outputs: { "b.ts": { js: "export const b = 2;" } } },
            } as MessageEvent);

            await expect(req2).resolves.toEqual({ "b.ts": { js: "export const b = 2;" } });
        } finally {
            client.dispose();
            if (originalWorker) {
                Object.defineProperty(globalThis, "Worker", originalWorker);
            } else {
                delete (globalThis as Record<string, unknown>).Worker;
            }
        }
    });

    it("falls back for a startup failure and tries a fresh worker on the next request", async () => {
        const originalWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
        let workerConstructions = 0;
        const createdWorkers: Array<{
            onmessage: ((event: MessageEvent) => void) | null;
            onerror: ((event: ErrorEvent) => void) | null;
            terminate: ReturnType<typeof vi.fn>;
        }> = [];

        class FailingStartupWorker {
            private readonly _attempt: number;
            public onmessage: ((event: MessageEvent) => void) | null = null;
            public onerror: ((event: ErrorEvent) => void) | null = null;
            public onmessageerror: (() => void) | null = null;
            public terminate = vi.fn();
            public postMessage = vi.fn((message: { id: number }) => {
                queueMicrotask(() => {
                    if (this._attempt === 1) {
                        this.onerror?.({ message: "Failed to fetch module worker" } as ErrorEvent);
                    } else {
                        this.onmessage?.({ data: { type: "result", id: message.id, outputs: { "index.ts": { js: "worker result" } } } } as MessageEvent);
                    }
                });
            });

            constructor() {
                this._attempt = ++workerConstructions;
                createdWorkers.push(this);
            }
        }

        Object.defineProperty(globalThis, "Worker", { value: FailingStartupWorker, configurable: true });
        const client = CreateTsCompilerClient();
        try {
            const first = await client.emitFilesAsync({ "index.ts": "export const answer: number = 42;" });
            expect(first["index.ts"].js).toContain("export const answer = 42;");
            expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);
            expect(loggerWarnMock).toHaveBeenCalledWith(expect.stringContaining("Failed to fetch module worker"));

            const second = await client.emitFilesAsync({ "index.ts": "export const next: number = 99;" });
            expect(second["index.ts"].js).toBe("worker result");
            expect(workerConstructions).toBe(2);
        } finally {
            client.dispose();
            if (originalWorker) {
                Object.defineProperty(globalThis, "Worker", originalWorker);
            } else {
                delete (globalThis as Record<string, unknown>).Worker;
            }
        }
    });

    it("recovers with a fresh worker after a post-startup runtime worker crash", async () => {
        const originalWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
        const createdWorkers: Array<{
            onmessage: ((event: MessageEvent) => void) | null;
            onerror: ((event: ErrorEvent) => void) | null;
            terminate: ReturnType<typeof vi.fn>;
        }> = [];

        class CrashingOnceWorker {
            public onmessage: ((event: MessageEvent) => void) | null = null;
            public onerror: ((event: ErrorEvent) => void) | null = null;
            public onmessageerror: (() => void) | null = null;
            public terminate = vi.fn();
            private readonly _index: number;

            constructor() {
                this._index = createdWorkers.length;
                createdWorkers.push(this);
            }

            public postMessage = vi.fn((msg: { id: number }) => {
                queueMicrotask(() => {
                    this.onmessage?.({ data: { type: "ready" } } as MessageEvent);
                    if (this._index === 0) {
                        this.onerror?.({ message: "Worker OOM" } as ErrorEvent);
                    } else {
                        this.onmessage?.({
                            data: { type: "result", id: msg.id, outputs: { "index.ts": { js: "export const ok = true;" } } },
                        } as MessageEvent);
                    }
                });
            });
        }

        Object.defineProperty(globalThis, "Worker", { value: CrashingOnceWorker, configurable: true });
        const client = CreateTsCompilerClient();
        try {
            await expect(client.emitFilesAsync({ "index.ts": "export const ok: boolean = true;" })).rejects.toThrow("Worker OOM");
            expect(createdWorkers[0].terminate).toHaveBeenCalledTimes(1);

            const recovered = await client.emitFilesAsync({ "index.ts": "export const ok: boolean = true;" });
            expect(recovered["index.ts"].js).toBe("export const ok = true;");
            expect(createdWorkers).toHaveLength(2);
        } finally {
            client.dispose();
            if (originalWorker) {
                Object.defineProperty(globalThis, "Worker", originalWorker);
            } else {
                delete (globalThis as Record<string, unknown>).Worker;
            }
        }
    });
});
