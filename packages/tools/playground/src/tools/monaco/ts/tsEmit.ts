import type * as tsNs from "typescript";

/**
 * Emitted JavaScript output for a single TypeScript source file.
 */
export interface ITsEmitOutput {
    /** Emitted JavaScript code. */
    js: string;
    /** Optional source map content. */
    map?: string;
}

const TsFileRegex = /[.]tsx?$/i;
const DtsFileRegex = /[.]d[.]tsx?$/i;

function NormalizePath(path: string): string {
    return path.replace(/^\/+/, "");
}

function ToVirtualUri(path: string): string {
    return `file:///pg/${NormalizePath(path)}`;
}

function CreateBaseCompilerOptions(ts: typeof tsNs): tsNs.CompilerOptions {
    return {
        allowJs: true,
        allowSyntheticDefaultImports: true,
        esModuleInterop: true,
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ESNext,
        isolatedModules: true,
        preserveConstEnums: true,
        allowUmdGlobalAccess: true,
        inlineSourceMap: true,
        inlineSources: true,
        sourceRoot: "file:///pg/",
        jsx: ts.JsxEmit.ReactJSX,
        jsxFactory: "JSXAlone.createElement",
        strict: false,
    };
}

/**
 * Emits JavaScript for all TypeScript/TSX files in a playground workspace without
 * loading Monaco's global `.d.ts` declarations.
 *
 * - Single-file workspaces use `ts.transpileModule` for minimal overhead.
 * - Multi-file workspaces use an in-memory `ts.createProgram` scoped strictly to
 *   the workspace files (`noLib: true`, `types: []`) so cross-file type-only
 *   re-exports (e.g. `export { Options } from "./types"`) are elided just like
 *   the full TypeScript compiler while `preserveConstEnums: true` retains
 *   exported `const enum` objects for JS consumers.
 *
 * @param ts TypeScript compiler namespace (e.g. from Monaco's `typescriptServices`).
 * @param files Map of workspace paths to raw (unsanitized) source text.
 * @returns Map of original workspace keys (for emitted `.ts`/`.tsx` files) to JS output.
 */
export function EmitTypeScriptFiles(ts: typeof tsNs, files: Readonly<Record<string, string>>): Record<string, ITsEmitOutput> {
    const entries = Object.entries(files);
    const tsEntries = entries.filter(([path]) => TsFileRegex.test(path) && !DtsFileRegex.test(path));
    if (tsEntries.length === 0) {
        return {};
    }

    // Single-file playground: no cross-file symbols to resolve, use fast transpileModule.
    if (entries.length === 1) {
        const [origPath, code] = tsEntries[0];
        const clean = NormalizePath(origPath);
        const result = ts.transpileModule(code, {
            fileName: ToVirtualUri(clean),
            reportDiagnostics: false,
            compilerOptions: CreateBaseCompilerOptions(ts),
        });
        return {
            [origPath]: {
                js: result.outputText,
                map: result.sourceMapText,
            },
        };
    }

    // Multi-file workspace: build a workspace-only Program (no global .d.ts / lib.d.ts)
    // so cross-file type-only imports/re-exports are elided without Monaco worker stalls.
    const virtualFiles = new Map<string, string>();
    const virtualDirs = new Set<string>(["file:///pg"]);
    const origPathByUri = new Map<string, string>();
    const rootNames: string[] = [];

    for (const [origPath, code] of entries) {
        const clean = NormalizePath(origPath);
        const uri = ToVirtualUri(clean);
        virtualFiles.set(uri, code);
        const parts = clean.split("/");
        let dir = "file:///pg";
        for (let i = 0; i < parts.length - 1; i++) {
            dir += `/${parts[i]}`;
            virtualDirs.add(dir);
        }
        if (TsFileRegex.test(origPath)) {
            rootNames.push(uri);
            if (!DtsFileRegex.test(origPath)) {
                origPathByUri.set(uri, origPath);
            }
        }
    }

    const compilerOptions: tsNs.CompilerOptions = {
        ...CreateBaseCompilerOptions(ts),
        isolatedModules: false,
        preserveConstEnums: true,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        allowNonTsExtensions: true,
        baseUrl: "file:///pg/",
        noLib: true,
        types: [],
        skipLibCheck: true,
        skipDefaultLibCheck: true,
        noEmit: false,
        noEmitOnError: false,
    };

    const emittedByUri = new Map<string, string>();
    const sourceFileCache = new Map<string, tsNs.SourceFile>();

    const host: tsNs.CompilerHost = {
        getSourceFile(fileName: string, languageVersion: tsNs.ScriptTarget) {
            const cached = sourceFileCache.get(fileName);
            if (cached) {
                return cached;
            }
            const text = virtualFiles.get(fileName);
            if (text === undefined) {
                return undefined;
            }
            const sf = ts.createSourceFile(fileName, text, languageVersion, true);
            sourceFileCache.set(fileName, sf);
            return sf;
        },
        writeFile(fileName: string, text: string) {
            emittedByUri.set(fileName, text);
        },
        getDefaultLibFileName: () => "file:///pg/__nolib__.d.ts",
        useCaseSensitiveFileNames: () => true,
        getCanonicalFileName: (fileName: string) => fileName,
        getCurrentDirectory: () => "file:///pg",
        getNewLine: () => "\n",
        fileExists: (fileName: string) => virtualFiles.has(fileName),
        readFile: (fileName: string) => virtualFiles.get(fileName),
        directoryExists: (dirName: string) => virtualDirs.has(dirName.replace(/\/+$/, "")),
        getDirectories: () => [],
    };

    const program = ts.createProgram(rootNames, compilerOptions, host);
    const results: Record<string, ITsEmitOutput> = {};

    for (const [uri, origPath] of origPathByUri.entries()) {
        const sf = program.getSourceFile(uri);
        if (!sf) {
            throw new Error(`No source file found for ${origPath}`);
        }
        emittedByUri.clear();
        const emitResult = program.emit(sf);
        if (emitResult.emitSkipped) {
            throw new Error(`Emit skipped for ${origPath}`);
        }
        const jsUri = uri.replace(/[.]tsx?$/i, ".js");
        const js = emittedByUri.get(jsUri);
        if (js === undefined) {
            throw new Error(`No JS output for ${origPath}`);
        }
        results[origPath] = {
            js,
            map: emittedByUri.get(`${jsUri}.map`),
        };
    }

    return results;
}
