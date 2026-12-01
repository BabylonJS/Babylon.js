import * as ts from "typescript";

interface ICompileRequest {
    id: number;
    files: Record<string, string>;
}

interface ICompileResponse {
    id: number;
    modules?: Record<string, string>;
    sourceMaps?: Record<string, string>;
    error?: { message: string; file?: string; line?: number; column?: number };
}

self.onmessage = (event: MessageEvent<ICompileRequest>) => {
    const { id, files } = event.data;
    const modules: Record<string, string> = {};
    const sourceMaps: Record<string, string> = {};

    try {
        for (const [file, source] of Object.entries(files)) {
            if (/\.d\.(?:ts|mts|cts)$/.test(file)) {
                continue;
            }
            if (/\.c[jt]s$/.test(file)) {
                throw { message: "CommonJS files are not supported in browser Playground modules.", file };
            }
            if (!/\.(?:[jt]sx?|m[jt]s)$/.test(file)) {
                throw { message: "Unsupported Playground module type. Use a JavaScript or TypeScript source file.", file };
            }
            const result = ts.transpileModule(source, {
                fileName: file,
                reportDiagnostics: true,
                compilerOptions: {
                    target: ts.ScriptTarget.ES2022,
                    module: ts.ModuleKind.ESNext,
                    moduleResolution: ts.ModuleResolutionKind.Bundler,
                    jsx: ts.JsxEmit.ReactJSX,
                    sourceMap: true,
                    inlineSources: true,
                },
            });
            const diagnostic = result.diagnostics?.find((item) => item.category === ts.DiagnosticCategory.Error);
            if (diagnostic) {
                const position = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start) : undefined;
                throw {
                    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
                    file,
                    line: position ? position.line + 1 : undefined,
                    column: position ? position.character + 1 : undefined,
                };
            }
            modules[file] = result.outputText.replace(/\n?\/\/# sourceMappingURL=.*$/u, "");
            if (result.sourceMapText) {
                sourceMaps[file] = result.sourceMapText;
            }
        }
        self.postMessage({ id, modules, sourceMaps } satisfies ICompileResponse);
    } catch (error) {
        const detail = error as ICompileResponse["error"];
        self.postMessage({ id, error: detail?.message ? detail : { message: String(error) } } satisfies ICompileResponse);
    }
};
