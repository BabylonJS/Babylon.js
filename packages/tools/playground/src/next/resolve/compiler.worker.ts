import * as ts from "typescript";

import { IsRelativeImport, ResolveLocalSpecifier } from "./localModules";

interface ICompileRequest {
    kind: "compile" | "imports";
    id: number;
    files: Record<string, string>;
}

interface IDeclarationRequest {
    kind: "declaration";
    id: number;
    source: string;
}

interface ICompileResponse {
    id: number;
    modules?: Record<string, string>;
    sourceMaps?: Record<string, string>;
    error?: { message: string; file?: string; line?: number; column?: number };
}

function IsDeclaration(file: string): boolean {
    return /\.d\.(?:ts|mts|cts)$/.test(file);
}

function ResolveModuleSpecifiers(file: string, hasModule: (path: string) => boolean): ts.TransformerFactory<ts.SourceFile> {
    return (context) => {
        const rewrite = (specifier: ts.Expression | undefined) => {
            if (specifier && ts.isStringLiteralLike(specifier) && IsRelativeImport(specifier.text)) {
                const resolved = ResolveLocalSpecifier(file, specifier.text, hasModule);
                if (resolved && resolved !== specifier.text) {
                    return ts.setTextRange(ts.factory.createStringLiteral(resolved), specifier);
                }
            }
            return undefined;
        };
        const visit: ts.Visitor = (node) => {
            if (ts.isImportDeclaration(node)) {
                const specifier = rewrite(node.moduleSpecifier);
                if (specifier) {
                    return ts.factory.updateImportDeclaration(node, node.modifiers, node.importClause, specifier, node.attributes);
                }
            } else if (ts.isExportDeclaration(node)) {
                const specifier = rewrite(node.moduleSpecifier);
                if (specifier) {
                    return ts.factory.updateExportDeclaration(node, node.modifiers, node.isTypeOnly, node.exportClause, specifier, node.attributes);
                }
            } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                const specifier = rewrite(node.arguments[0]);
                if (specifier) {
                    const options = ts.visitNodes(node.arguments, visit, ts.isExpression, 1);
                    return ts.factory.updateCallExpression(node, node.expression, node.typeArguments, [specifier, ...options]);
                }
            }
            return ts.visitEachChild(node, visit, context);
        };
        return (sourceFile) => ts.visitEachChild(sourceFile, visit, context);
    };
}

self.onmessage = (event: MessageEvent<ICompileRequest | IDeclarationRequest>) => {
    // Dedicated worker messages can have an empty origin.
    if (event.origin !== "" && event.origin !== self.location.origin) {
        return;
    }
    if (event.data.kind === "declaration") {
        const { id, source } = event.data;
        const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, true);
        self.postMessage({
            id,
            references: [...importedFiles.filter(({ fileName }) => IsRelativeImport(fileName)), ...referencedFiles].map(({ fileName }) => fileName),
        });
        return;
    }
    const { id, files } = event.data;
    if (event.data.kind === "imports") {
        const references = new Set<string>();
        for (const [file, source] of Object.entries(files)) {
            if (/\.(?:[jt]sx?|[mc][jt]s)$/.test(file)) {
                for (const { fileName } of ts.preProcessFile(source, true).importedFiles) {
                    references.add(fileName);
                }
            }
        }
        self.postMessage({ id, references: [...references] });
        return;
    }
    const modules = new Map<string, string>();
    const sourceMaps = new Map<string, string>();
    const hasModule = (path: string) => Object.prototype.hasOwnProperty.call(files, path) && !IsDeclaration(path);

    try {
        for (const [file, source] of Object.entries(files)) {
            if (IsDeclaration(file)) {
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
                transformers: { before: [ResolveModuleSpecifiers(file, hasModule)] },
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
            modules.set(file, result.outputText.replace(/\n?\/\/# sourceMappingURL=.*$/u, ""));
            if (result.sourceMapText) {
                sourceMaps.set(file, result.sourceMapText);
            }
        }
        self.postMessage({ id, modules: Object.fromEntries(modules), sourceMaps: Object.fromEntries(sourceMaps) } satisfies ICompileResponse);
    } catch (error) {
        const detail = error as ICompileResponse["error"];
        self.postMessage({ id, error: detail?.message ? detail : { message: String(error) } } satisfies ICompileResponse);
    }
};
