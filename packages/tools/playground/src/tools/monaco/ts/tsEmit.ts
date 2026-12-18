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
const DtsFileRegex = /[.]d[.](?:[cm]?ts|tsx)$/i;

function NormalizePath(path: string): string {
    return path.replace(/^\/+/, "");
}

function ToVirtualUri(path: string, slotPrefix?: string): string {
    const clean = NormalizePath(path);
    return slotPrefix ? `file:///pg/${slotPrefix}/${clean}` : `file:///pg/${clean}`;
}

function ResolveRelativeCleanPath(fromClean: string, spec: string): string {
    if (spec.startsWith("/")) {
        return NormalizePath(spec);
    }
    const base = fromClean.split("/");
    base.pop();
    for (const seg of spec.split("/")) {
        if (!seg || seg === ".") {
            continue;
        }
        if (seg === "..") {
            base.pop();
        } else {
            base.push(seg);
        }
    }
    return base.join("/");
}

function GetTsExtension(ts: typeof tsNs, cleanPath: string): tsNs.Extension {
    const lower = cleanPath.toLowerCase();
    if (lower.endsWith(".d.ts") || lower.endsWith(".d.tsx")) {
        return ts.Extension.Dts;
    }
    if (lower.endsWith(".d.mts")) {
        return ts.Extension.Dmts;
    }
    if (lower.endsWith(".d.cts")) {
        return ts.Extension.Dcts;
    }
    if (lower.endsWith(".tsx")) {
        return ts.Extension.Tsx;
    }
    if (lower.endsWith(".ts")) {
        return ts.Extension.Ts;
    }
    if (lower.endsWith(".mts")) {
        return ts.Extension.Mts;
    }
    if (lower.endsWith(".cts")) {
        return ts.Extension.Cts;
    }
    if (lower.endsWith(".jsx")) {
        return ts.Extension.Jsx;
    }
    if (lower.endsWith(".mjs")) {
        return ts.Extension.Mjs;
    }
    if (lower.endsWith(".cjs")) {
        return ts.Extension.Cjs;
    }
    return ts.Extension.Js;
}

function GetEmittedOutputPath(clean: string): string {
    if (/[.](?:tsx?|jsx)$/i.test(clean)) {
        return clean.replace(/[.](?:tsx?|jsx)$/i, ".js");
    }
    if (/[.]mts$/i.test(clean)) {
        return clean.replace(/[.]mts$/i, ".mjs");
    }
    if (/[.]cts$/i.test(clean)) {
        return clean.replace(/[.]cts$/i, ".cjs");
    }
    return clean;
}

function ResolveWorkspaceModule(ts: typeof tsNs, spec: string, fromClean: string, virtualUriByClean: ReadonlyMap<string, string>): tsNs.ResolvedModuleFull | undefined {
    const isAbsoluteUrl = /^(?:https?:)?\/\//i.test(spec) || /^(?:data|blob):/i.test(spec);
    const isRelative = spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/");
    // Only relative and root-relative specifiers map to workspace files at runtime; bare specifiers
    // resolve via manifest.imports / local packages / CDN and must never be shadowed by local files.
    if (isAbsoluteUrl || !isRelative) {
        return undefined;
    }
    const base = ResolveRelativeCleanPath(fromClean, spec);

    const candidates: string[] = [];
    const lower = base.toLowerCase();
    if (lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
        const hasExact = virtualUriByClean.has(base);
        if (lower.endsWith(".js")) {
            const stem = base.slice(0, -3);
            const declaration = `${stem}.d.ts`;
            if (hasExact) {
                // Type-check an explicit .js implementation through its matching .d.ts sidecar.
                candidates.push(declaration, base);
            } else {
                candidates.push(`${stem}.ts`, `${stem}.tsx`, declaration);
            }
        } else if (lower.endsWith(".jsx")) {
            const stem = base.slice(0, -4);
            const declaration = `${stem}.d.ts`;
            if (hasExact) {
                // Avoid letting a sibling .js file's .d.ts shadow a distinct .jsx implementation.
                if (!virtualUriByClean.has(`${stem}.js`)) {
                    candidates.push(declaration);
                }
                candidates.push(base);
            } else {
                candidates.push(`${stem}.tsx`, declaration);
            }
        } else if (lower.endsWith(".mjs")) {
            const stem = base.slice(0, -4);
            const declaration = `${stem}.d.mts`;
            if (hasExact) {
                candidates.push(declaration, base);
            } else {
                candidates.push(`${stem}.mts`, declaration);
            }
        } else {
            const stem = base.slice(0, -4);
            const declaration = `${stem}.d.cts`;
            if (hasExact) {
                candidates.push(declaration, base);
            } else {
                candidates.push(`${stem}.cts`, declaration);
            }
        }
    } else {
        candidates.push(base);
        if (!lower.endsWith(".ts") && !lower.endsWith(".tsx") && !lower.endsWith(".mts") && !lower.endsWith(".cts")) {
            candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.d.ts`, `${base}.js`, `${base}.jsx`);
            if (virtualUriByClean.has(`${base}.mjs`)) {
                candidates.push(`${base}.d.mts`, `${base}.mjs`);
            }
            if (virtualUriByClean.has(`${base}.cjs`)) {
                candidates.push(`${base}.d.cts`, `${base}.cjs`);
            }
        }
    }
    candidates.push(`${base}/index.ts`, `${base}/index.tsx`, `${base}/index.d.ts`, `${base}/index.js`);
    if (virtualUriByClean.has(`${base}/index.mjs`)) {
        candidates.push(`${base}/index.d.mts`, `${base}/index.mjs`);
    }
    if (virtualUriByClean.has(`${base}/index.cjs`)) {
        candidates.push(`${base}/index.d.cts`, `${base}/index.cjs`);
    }

    for (const candidate of candidates) {
        const resolvedFileName = virtualUriByClean.get(candidate);
        if (resolvedFileName) {
            return {
                resolvedFileName,
                extension: GetTsExtension(ts, candidate),
                isExternalLibraryImport: false,
            };
        }
    }
    return undefined;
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
    // Assign collision-free virtual URIs when distinct workspace files share the same
    // emitted JS path (e.g. `scene.ts` and `scene.tsx`, or `scene.ts` and `scene.js`),
    // and resolve imports back through the original workspace paths.
    const virtualFiles = new Map<string, string>();
    const virtualDirs = new Set<string>(["file:///pg"]);
    const virtualUriByClean = new Map<string, string>();
    const origCleanByVirtualUri = new Map<string, string>();
    const origPathByUri = new Map<string, string>();
    const claimedOutputPaths = new Set<string>();
    const workspaceRoots = new Set(entries.map(([path]) => NormalizePath(path).split("/", 1)[0]));
    const rootNames: string[] = [];
    let collisionSlot = 0;

    for (const [origPath, code] of entries) {
        const clean = NormalizePath(origPath);
        const isTs = TsFileRegex.test(origPath);
        const isDts = DtsFileRegex.test(origPath);
        const outputPath = isDts ? clean : GetEmittedOutputPath(clean);

        let slotPrefix: string | undefined;
        if (!isDts && claimedOutputPaths.has(outputPath)) {
            do {
                slotPrefix = `__pg_slot_${++collisionSlot}__`;
            } while (workspaceRoots.has(slotPrefix));
        } else if (!isDts) {
            claimedOutputPaths.add(outputPath);
        }

        const uri = ToVirtualUri(clean, slotPrefix);
        virtualFiles.set(uri, code);
        virtualUriByClean.set(clean, uri);
        origCleanByVirtualUri.set(uri, clean);

        const virtualClean = slotPrefix ? `${slotPrefix}/${clean}` : clean;
        const parts = virtualClean.split("/");
        let dir = "file:///pg";
        for (let i = 0; i < parts.length - 1; i++) {
            dir += `/${parts[i]}`;
            virtualDirs.add(dir);
        }

        if (isTs || isDts) {
            rootNames.push(uri);
            if (!isDts) {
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
        resolveModuleNames(moduleNames: string[], containingFile: string): Array<tsNs.ResolvedModule | undefined> {
            const fromClean = origCleanByVirtualUri.get(containingFile) ?? "";
            return moduleNames.map((spec) => ResolveWorkspaceModule(ts, spec, fromClean, virtualUriByClean));
        },
    };

    const program = ts.createProgram(rootNames, compilerOptions, host);
    const results = new Map<string, ITsEmitOutput>();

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
        results.set(origPath, {
            js,
            map: emittedByUri.get(`${jsUri}.map`),
        });
    }

    return Object.fromEntries(results);
}
