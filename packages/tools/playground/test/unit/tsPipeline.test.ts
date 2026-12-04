import { beforeEach, describe, expect, it, vi } from "vitest";

const getTypeScriptWorkerMock = vi.fn();
const getModelMock = vi.fn();
const getModelsMock = vi.fn(() => []);
const createModelMock = vi.fn();

vi.mock("monaco-editor/esm/vs/languages/features/register.all", () => ({
    typescript: {
        ModuleKind: { ESNext: 99 },
        ModuleResolutionKind: { NodeJs: 2 },
        ScriptTarget: { ESNext: 99 },
        JsxEmit: { ReactJSX: 4 },
        getTypeScriptWorker: (...args: unknown[]) => getTypeScriptWorkerMock(...args),
        typescriptDefaults: {
            setCompilerOptions: vi.fn(),
            setDiagnosticsOptions: vi.fn(),
            setEagerModelSync: vi.fn(),
            addExtraLib: vi.fn(() => ({ dispose: vi.fn() })),
        },
        javascriptDefaults: {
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
}));

vi.mock("@dev/core", () => ({
    Logger: {
        Log: vi.fn(),
        Warn: vi.fn(),
        Error: vi.fn(),
    },
}));

import { TsPipeline } from "../../src/tools/monaco/ts/tsPipeline";
import { CreateV2Runner } from "../../src/tools/monaco/run/runner";
import * as monacoMock from "monaco-editor/esm/vs/editor/editor.api";

describe("TsPipeline and CreateV2Runner TS compilation", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        getTypeScriptWorkerMock.mockReset();
        getModelMock.mockReset();
        getModelsMock.mockReset();
        getModelsMock.mockReturnValue([]);
        createModelMock.mockReset();
    });

    it("transpiles TypeScript directly via transpileModule without awaiting Monaco TS worker", async () => {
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

    it("does not block CreateV2Runner on Monaco worker diagnostics when onDiagnosticError is provided", async () => {
        // Simulate a slow/stalled Monaco TS worker that never resolves during runnable creation
        getTypeScriptWorkerMock.mockReturnValue(new Promise(() => {}));

        const fakeModel = {
            uri: { path: "/pg/index.ts", toString: () => "file:///pg/index.ts" },
            getValue: () => "export const x: number = 1;",
            setValue: vi.fn(),
            isDisposed: () => false,
            getPositionAt: () => ({ lineNumber: 1, column: 1 }),
        };
        getModelsMock.mockReturnValue([fakeModel]);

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
            value: { location: { href: "https://playground.babylonjs.com/" } },
            configurable: true,
        });
        Object.defineProperty(globalThis, "location", {
            value: { href: "https://playground.babylonjs.com/" },
            configurable: true,
        });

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

        const onDiagnosticError = vi.fn();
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
                onDiagnosticError,
            },
            pipeline
        );

        // Allow background diagnostics microtasks to settle
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(onDiagnosticError).toHaveBeenCalledWith({
            path: "index.ts",
            message: "Type 'ArrayBufferLike' is not assignable to type 'BlobPart'.\nType 'SharedArrayBuffer' is missing properties.",
            line: 3,
            column: 10,
        });
    });
});
