import {
    type ISnippetServerResponse,
    type SnippetResult,
    type IPlaygroundSnippetResult,
    type IUnknownSnippetResult,
    type IPlaygroundPayload,
    type IV2Manifest,
    type TranspileFn,
    type ModuleFormat,
    type ICreateEngineOptions,
    type CreateEngineSource,
    type IRuntimeFeatures,
    type IInitializeRuntimeOptions,
    DefaultRuntimeBaseUrl,
    RuntimeScriptPaths,
} from "./types";
import { FetchSnippet, DEFAULT_SNIPPET_URL } from "./fetchSnippet";
import { DecodeBase64ToString, DetectContentType, ParseDataPayload } from "./parseDataSnippetResponse";
import { DocumentFormatVersion } from "./document";

// -----------------------------------------------------------------------
// Lazy-loaded TypeScript compiler (Monaco's browser-safe bundle)
// -----------------------------------------------------------------------

/**
 * Cached promise for the Monaco-bundled TypeScript compiler.
 * Loaded on demand the first time a TS snippet needs transpiling
 * and no custom `transpile` function was provided.
 */
let CachedTsPromise: Promise<typeof import("typescript")> | null = null;

// Isolated dynamic import for the Monaco bundle typed by typescriptServices.d.ts.
async function _LoadMonacoTs(): Promise<unknown> {
    return await import("monaco-editor/languages/features/typescript/lib/typescriptServices");
}

async function GetTypeScript(): Promise<typeof import("typescript")> {
    if (!CachedTsPromise) {
        // eslint-disable-next-line github/no-then
        CachedTsPromise = (_LoadMonacoTs() as Promise<{ typescript: typeof import("typescript") }>).then((m) => m.typescript);
    }
    return await CachedTsPromise;
}

// -----------------------------------------------------------------------
// TypeScript transpilation
// -----------------------------------------------------------------------

/**
 * Built-in transpile function using Monaco's browser-safe TypeScript bundle.
 * Compiler options match the Playground's TsPipeline.
 *
 * @param source - The TypeScript source code to transpile.
 * @param fileName - The file name for diagnostics (e.g. `"index.ts"`).
 * @returns The transpiled JavaScript string.
 */
async function BuiltInTranspile(source: string, fileName: string): Promise<string> {
    // Lazy-load Monaco's TypeScript compiler on first use.
    const ts = await GetTypeScript();
    // Always emit ESNext modules so that import/export statements are
    // preserved in the JS output.  For script mode the downstream
    // TransformModuleSyntaxToCjs pass converts them to CJS-like code.
    const result = ts.transpileModule(source, {
        compilerOptions: {
            target: ts.ScriptTarget.ESNext,
            module: ts.ModuleKind.ESNext,
            jsx: fileName.endsWith(".tsx") ? ts.JsxEmit.ReactJSX : undefined,
            esModuleInterop: false,
            allowJs: true,
            sourceMap: false,
            isolatedModules: true,
            strict: false,
            allowUmdGlobalAccess: true,
        },
        fileName,
    });
    return result.outputText;
}

/**
 * Creates a {@link TranspileFn} from a TypeScript compiler instance.
 *
 * @param tsInstance - TypeScript namespace (must expose `transpileModule`,
 *                     `ScriptTarget`, `ModuleKind`, `JsxEmit`).
 * @returns A transpile function that converts TS source to JS.
 */
export function CreateTypeScriptTranspiler(tsInstance: any): TranspileFn {
    // Always emit ESNext modules — script mode conversion is handled
    // downstream by TransformModuleSyntaxToCjs.
    return (source: string, fileName: string): string => {
        const result = tsInstance.transpileModule(source, {
            compilerOptions: {
                target: tsInstance.ScriptTarget.ESNext,
                module: tsInstance.ModuleKind.ESNext,
                jsx: fileName.endsWith(".tsx") ? tsInstance.JsxEmit.ReactJSX : undefined,
                esModuleInterop: false,
                allowJs: true,
                sourceMap: false,
                isolatedModules: true,
                strict: false,
                allowUmdGlobalAccess: true,
            },
            fileName,
        });
        return result.outputText;
    };
}

/**
 * Transpiles all `.ts`/`.tsx` files in a file map to JavaScript.
 * `.js` files are copied through unchanged.
 *
 * @param files - Map of file paths to their TypeScript/JavaScript source code.
 * @param transpile - The transpile function to use for TS → JS conversion.
 * @returns A new map with all `.ts`/`.tsx` entries replaced by `.js` equivalents.
 */
async function TranspileFiles(files: Record<string, string>, transpile: TranspileFn): Promise<Record<string, string>> {
    const jsFiles: Record<string, string> = {};
    const transpileJobs: Array<Promise<void>> = [];
    for (const [path, source] of Object.entries(files)) {
        if (/\.tsx?$/i.test(path)) {
            const jsPath = path.replace(/\.tsx?$/i, ".js");
            transpileJobs.push(
                (async () => {
                    jsFiles[jsPath] = await Promise.resolve(transpile(source, path));
                })()
            );
        } else {
            jsFiles[path] = source;
        }
    }
    await Promise.all(transpileJobs);
    return jsFiles;
}

// -----------------------------------------------------------------------
// Playground helpers
// -----------------------------------------------------------------------

/** Well-known JS function names that indicate a V1 playground snippet. */
const JsEntryFunctions = ["delayCreateScene", "delayLoadScene", "createScene", "CreateScene", "createscene"];

/**
 * Guesses whether `code` is TypeScript or JavaScript using the same
 * heuristics the playground itself uses.
 *
 * @param code - The source code to inspect.
 * @returns `"TS"` or `"JS"`.
 */
function GuessLanguage(code: string): "TS" | "JS" {
    if (code.includes("class Playground")) {
        return "TS";
    }
    if (JsEntryFunctions.some((fn) => code.includes(fn))) {
        return "JS";
    }
    if (!code) {
        return "JS";
    }

    // Strong TS signals
    const tsSignals = [
        /\binterface\s+[A-Za-z_]\w*/m,
        /\benum\s+[A-Za-z_]\w*/m,
        /\btype\s+[A-Za-z_]\w*\s*=/m,
        /\bimplements\s+[A-Za-z_]/m,
        /\breadonly\b/m,
        /\bpublic\b|\bprivate\b|\bprotected\b/m,
        /\babstract\s+class\b/m,
        /\bas\s+const\b/m,
        /\bimport\s+type\s+/m,
    ];
    const hasTypeAnn = /[:]\s*[A-Za-z_$][\w$.<>,\s?\\[\]|&]*\b(?![:=])/m.test(code);

    if (tsSignals.some((r) => r.test(code)) || hasTypeAnn) {
        return "TS";
    }
    return "JS";
}

/**
 * Appends export statements to legacy (V1) code so it can work in the
 * modern module-based runner. Mirrors the playground's own logic.
 *
 * For JS snippets, also strips top-level `canvas`/`engine` declarations
 * that are standard boilerplate from the old playground template. They
 * would shadow the globals the loader has already set up (or will set up)
 * and typically reference a canvas by a hard-coded ID that doesn't match
 * the host page.  Only lines *before* the first function/var-function
 * declaration are considered to avoid false positives inside function bodies.
 *
 * @param code - The original snippet source code.
 * @param language - The detected language of the snippet.
 * @returns The code with appended export statements.
 */
function AppendLegacyExports(code: string, language: "TS" | "JS"): string {
    let result = code;

    if (language === "JS") {
        // Find the character offset of the first function-like declaration.
        // We only strip canvas/engine boilerplate lines that appear before
        // this point (i.e., top-level preamble), so that identical patterns
        // inside createEngine or similar functions are left untouched.
        const fnStart = result.search(/(?:var|let|const|function)\s+(?:createScene|delayCreateScene|delayLoadScene|createEngine|CreateScene)\b/);
        const preamble = fnStart > 0 ? result.slice(0, fnStart) : "";

        if (preamble) {
            const stripped = preamble
                .replace(/^[^\S\n]*(?:var|let|const)\s+canvas\s*=\s*document\.getElementById\s*\([^)]*\)\s*;?[^\S\n]*$/gm, "// [snippet-loader] canvas provided by host")
                .replace(/^[^\S\n]*(?:var|let|const)\s+engine\s*=\s*new\s+BABYLON\.\w*Engine\b[^;]*;?[^\S\n]*$/gm, "// [snippet-loader] engine provided by host");
            result = stripped + result.slice(fnStart);
        }
    }

    const defaultExport = language === "TS" ? "Playground" : (JsEntryFunctions.find((fn) => result.includes(fn)) ?? "createScene");
    result += `\nexport default ${defaultExport}\n`;
    // Only export createEngine if there's an actual function declaration/expression for it.
    if (language === "JS" && /\bfunction\s+createEngine\b|\bvar\s+createEngine\s*=|\bconst\s+createEngine\s*=|\blet\s+createEngine\s*=/.test(result)) {
        result += `\nexport { createEngine }\n`;
    }
    return result;
}

// -----------------------------------------------------------------------
// Playground payload parsing
// -----------------------------------------------------------------------

/**
 * Intermediate type for ParsePlaygroundPayload before functions are attached.
 * Contains everything except the executable functions (which are added by
 * ParseSnippetResponse after transpilation).
 */
type PlaygroundParseResult = Omit<
    IPlaygroundSnippetResult,
    "createEngine" | "createScene" | "createEngineSource" | "sceneFunctionName" | "jsFiles" | "executedCode" | "moduleFormat" | "runtimeFeatures" | "initializeRuntimeAsync"
>;

function HasPlaygroundDocumentVersion(value: unknown): boolean {
    return typeof value === "object" && value !== null && Object.getOwnPropertyDescriptor(value, "formatVersion")?.value === DocumentFormatVersion;
}

function ParsePlaygroundPayload(parsedPayload: Record<string, unknown>, snippetId: string, metadata: SnippetResult["metadata"]): PlaygroundParseResult {
    // Case 1: the parsedPayload *is* a V2 manifest (loaded from local JSON export).
    if (parsedPayload.files && typeof parsedPayload.files === "object" && parsedPayload.v !== undefined) {
        const v2 = parsedPayload as unknown as IV2Manifest;
        const entry = v2.entry || (v2.language === "JS" ? "index.js" : "index.ts");
        return {
            snippetId,
            type: "playground",
            metadata,
            language: v2.language ?? "JS",
            engineType: undefined,
            isMultiFile: true,
            manifest: { ...v2, entry },
            code: v2.files[entry] ?? "",
            files: { ...v2.files },
        };
    }

    // Case 2: standard playground inner payload with `code` key.
    const payload = parsedPayload as unknown as IPlaygroundPayload;
    let code: string = String(payload.code ?? "");

    // Decode Unicode-safe payload when present.
    if (payload.unicode) {
        code = DecodeBase64ToString(payload.unicode);
    }

    // Detect V3 before treating JSON files as a V2 manifest.
    try {
        const maybeV2 = JSON.parse(code);
        if (HasPlaygroundDocumentVersion(maybeV2)) {
            throw new PlaygroundDocumentRequiresPreviewError();
        }
        if (maybeV2 && maybeV2.files && typeof maybeV2.files === "object") {
            const v2 = maybeV2 as IV2Manifest;
            const entry = v2.entry || (v2.language === "JS" ? "index.js" : "index.ts");
            return {
                snippetId,
                type: "playground",
                metadata,
                language: v2.language ?? "JS",
                engineType: payload.engine,
                isMultiFile: true,
                manifest: { ...v2, entry },
                code: v2.files[entry] ?? "",
                files: { ...v2.files },
            };
        }
    } catch (error) {
        if (error instanceof PlaygroundDocumentRequiresPreviewError) {
            throw error;
        }
        // Not a V2 manifest — treat as V1 legacy code below.
    }

    // V1 legacy snippet.
    const language = GuessLanguage(code);
    const fileName = language === "TS" ? "index.ts" : "index.js";
    const codeWithExports = AppendLegacyExports(code, language);

    return {
        snippetId,
        type: "playground",
        metadata,
        language,
        engineType: payload.engine,
        isMultiFile: false,
        manifest: null,
        code: codeWithExports,
        files: { [fileName]: codeWithExports },
    };
}

// -----------------------------------------------------------------------
// Playground runner — ESM strategy (blob URLs + dynamic import)
// -----------------------------------------------------------------------

function ResolveRelative(fromPath: string, rel: string): string {
    const base = fromPath.split("/");
    base.pop();
    for (const s of rel.split("/")) {
        if (!s || s === ".") {
            continue;
        }
        if (s === "..") {
            base.pop();
        } else {
            base.push(s);
        }
    }
    return base.join("/");
}

/**
 * Resolves a relative import specifier to a filename in `jsFiles`,
 * trying the resolved path as-is, with a `.js` suffix, and with a
 * `./` prefix.
 *
 * @param resolved - The resolved relative path.
 * @param jsFiles - Map of file names to their JS source code.
 * @returns The matching file key, or `undefined`.
 */
function FindFileForSpec(resolved: string, jsFiles: Record<string, string>): string | undefined {
    const candidates = [resolved, `./${resolved}`, `${resolved}.js`, `./${resolved}.js`, `${resolved}/index.js`, `./${resolved}/index.js`];
    for (const c of candidates) {
        if (c in jsFiles) {
            return c;
        }
    }
    return undefined;
}

/**
 * Loads a snippet's JS files as ES modules via blob URLs and returns
 * the imported module namespace.
 *
 * Uses a recursive DFS to process files in dependency order (leaves
 * first) so that every blob URL contains fully-rewritten code — no
 * blob URL ever holds an unresolved relative specifier.
 *
 * Bare specifiers (e.g. `@babylonjs/core`) are resolved via a synthetic
 * ES module that proxies the global `BABYLON` namespace, so snippets that
 * use `import { Scene } from "@babylonjs/core"` work in a UMD environment.
 *
 * @param jsFiles - Map of file names to their JS source code.
 * @param entryName - The entry file name to import.
 * @param externalImports - Optional map of bare specifiers to CDN URLs
 *                          (from the V2 manifest `imports` field).
 * @returns The imported module namespace.
 */
async function LoadModuleEsm(jsFiles: Record<string, string>, entryName: string, externalImports?: Record<string, string>): Promise<any> {
    const finalUrls: Record<string, string> = {};
    const processing = new Set<string>();

    // Maps bare specifiers (e.g. "@babylonjs/core") to synthetic blob URLs
    // that proxy the global BABYLON namespace.
    const bareSpecifierUrls: Record<string, string> = {};

    /**
     * Creates a synthetic ES module blob URL that re-exports all own
     * properties of `globalThis.BABYLON` as named exports plus a default
     * export of the entire namespace.  This lets code like
     * `import { Scene, Vector3 } from "@babylonjs/core"` work when
     * Babylon.js is loaded via UMD `<script>` tags.
     *
     * @returns The blob URL for the synthetic BABYLON proxy module.
     */
    function getBabylonProxyUrl(): string {
        if (bareSpecifierUrls["__babylonProxy__"]) {
            return bareSpecifierUrls["__babylonProxy__"];
        }
        const ns = (globalThis as any).BABYLON;
        const lines: string[] = [`const B = globalThis.BABYLON || {};`, `export default B;`];
        if (ns && typeof ns === "object") {
            for (const key of Object.keys(ns)) {
                // Only re-export valid JS identifiers.
                if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) {
                    lines.push(`export const ${key} = B[${JSON.stringify(key)}];`);
                }
            }
        }
        const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/javascript" }));
        bareSpecifierUrls["__babylonProxy__"] = url;
        return url;
    }

    /**
     * Returns a blob URL for a bare specifier.  All `@babylonjs/*` specifiers
     * share a single synthetic proxy module since they all map to the global
     * `BABYLON` namespace in UMD builds.
     *
     * @param specifier - The bare import specifier.
     * @returns The blob URL, or `undefined` if this specifier is unknown.
     */
    function resolveBareSpecifier(specifier: string): string | undefined {
        if (bareSpecifierUrls[specifier]) {
            return bareSpecifierUrls[specifier];
        }
        // Recognise any @babylonjs/* package.
        if (specifier.startsWith("@babylonjs/")) {
            const url = getBabylonProxyUrl();
            bareSpecifierUrls[specifier] = url;
            return url;
        }
        // Recognise specifiers listed in the V2 manifest imports map.
        if (externalImports && specifier in externalImports) {
            // The imports map value is a CDN URL — we can use it directly.
            return externalImports[specifier];
        }
        return undefined;
    }

    /**
     * Returns `true` when the file name looks like a JavaScript / module
     * file that the browser can execute directly.  Everything else (shaders,
     * JSON, text assets, …) needs to be wrapped as a synthetic ES module
     * that re-exports the raw content as `default`.
     *
     * @param name - File name or relative path.
     * @returns Whether the file is a JS source file.
     */
    function isJsFile(name: string): boolean {
        return /\.m?jsx?$/i.test(name);
    }

    /**
     * Wraps raw text content as a synthetic ES module that exports the
     * content as the default export.  This allows JS files to
     * `import shaderCode from "./myShader.glsl"` and receive the text.
     *
     * @param content - The raw file content.
     * @returns JavaScript source for a module that exports `content`.
     */
    function wrapAsTextModule(content: string): string {
        return `export default ${JSON.stringify(content)};\n`;
    }

    /**
     * Ensures `fileName` has a fully-rewritten blob URL.  Dependencies
     * are processed first (recursively).  Circular dependencies are
     * broken by creating a blob from the original (unrewritten) code
     * so the import chain doesn't deadlock.
     *
     * Non-JS files (shaders, JSON, text) are wrapped as synthetic ES
     * modules that export their raw text as the default export.
     *
     * @param fileName - The file to process.
     * @returns The blob URL for the processed file.
     */
    function processFile(fileName: string): string {
        if (finalUrls[fileName]) {
            return finalUrls[fileName];
        }

        if (!(fileName in jsFiles)) {
            throw new Error(`Snippet file "${fileName}" not found in the file map. Check that the manifest entry and import specifiers reference existing files.`);
        }

        // Non-JS asset — wrap as a text-exporting ES module.
        if (!isJsFile(fileName)) {
            const url = URL.createObjectURL(new Blob([wrapAsTextModule(jsFiles[fileName])], { type: "text/javascript" }));
            finalUrls[fileName] = url;
            return url;
        }

        if (processing.has(fileName)) {
            // Circular dependency — create a blob from the original code
            // so we don't infinite-loop.  Innermost cycle member may have
            // unresolved relative specifiers, but this is an edge case
            // that practically never occurs in playground snippets.
            const url = URL.createObjectURL(new Blob([jsFiles[fileName]], { type: "text/javascript" }));
            finalUrls[fileName] = url;
            return url;
        }

        processing.add(fileName);

        const relativeRewriter = (_m: string, pre: string, spec: string, post: string): string => {
            const resolved = ResolveRelative(fileName, spec);
            const target = FindFileForSpec(resolved, jsFiles);
            if (target) {
                // Recurse: ensure the target file is processed first.
                const url = processFile(target);
                return `${pre}${url}${post}`;
            }
            // Not a snippet-internal import — leave as-is.
            return `${pre}${spec}${post}`;
        };

        // Rewrite bare (non-relative) specifiers like "@babylonjs/core" to
        // blob URLs that proxy the global BABYLON namespace.
        const bareRewriter = (_m: string, pre: string, spec: string, post: string): string => {
            const url = resolveBareSpecifier(spec);
            if (url) {
                return `${pre}${url}${post}`;
            }
            return `${pre}${spec}${post}`;
        };

        let code = jsFiles[fileName];
        // Pass 1: rewrite relative specifiers (./foo, ../bar).
        code = code.replace(/((?:from|import)\s*["'])(\.[^"']+)(["'])/g, relativeRewriter).replace(/(import\s*\(\s*["'])(\.[^"']+)(["']\s*\))/g, relativeRewriter);
        // Pass 2: rewrite bare specifiers (@babylonjs/core, etc.).
        code = code.replace(/((?:from|import)\s*["'])([^"'./][^"']*)(["'])/g, bareRewriter).replace(/(import\s*\(\s*["'])([^"'./][^"']*)(["']\s*\))/g, bareRewriter);

        const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        finalUrls[fileName] = url;
        processing.delete(fileName);
        return url;
    }

    // Start from the entry — dependencies are pulled in recursively.
    processFile(entryName);

    // Also process any files not reachable from the entry (side-effect modules).
    // Only process JS files — non-JS assets are only loaded when imported.
    for (const name of Object.keys(jsFiles)) {
        if (!finalUrls[name] && isJsFile(name)) {
            processFile(name);
        }
    }

    const entryUrl = finalUrls[entryName] ?? Object.values(finalUrls)[0];
    const mod = await import(/* @vite-ignore */ entryUrl);

    for (const u of Object.values(finalUrls)) {
        URL.revokeObjectURL(u);
    }
    for (const u of Object.values(bareSpecifierUrls)) {
        URL.revokeObjectURL(u);
    }
    return mod;
}

const IsWhitespace = (char: string | undefined): boolean => char !== undefined && /\s/.test(char);
const IsLineTerminator = (char: string | undefined): boolean => char === "\n" || char === "\r" || char === "\u2028" || char === "\u2029";
const IsImportClauseChar = (char: string | undefined): boolean => char !== undefined && char !== '"' && char !== "'" && char !== ";" && char !== "\n";

function SkipWhitespace(code: string, index: number): number {
    while (IsWhitespace(code[index])) {
        index++;
    }
    return index;
}

function LastLineTerminator(code: string, start: number, end: number): number {
    for (let i = end - 1; i >= start; i--) {
        if (IsLineTerminator(code[i])) {
            return i;
        }
    }
    return -1;
}

/**
 * Returns where the optional `;` and trailing whitespace of an import declaration end (just before a line
 * terminator, or at the end of the code), or -1 if other code follows on the same line.
 * @param code The code
 * @param index The index right after the module specifier's closing quote
 * @returns The end of the declaration or -1
 */
function FindImportDeclarationEnd(code: string, index: number): number {
    const afterWhitespace = SkipWhitespace(code, index);
    if (afterWhitespace === code.length) {
        return code.length;
    }
    if (code[afterWhitespace] === ";") {
        const afterSemicolon = SkipWhitespace(code, afterWhitespace + 1);
        if (afterSemicolon === code.length) {
            return code.length;
        }
        const lineEnd = LastLineTerminator(code, afterWhitespace + 1, afterSemicolon);
        if (lineEnd !== -1) {
            return lineEnd;
        }
    }
    return LastLineTerminator(code, index, afterWhitespace);
}

/**
 * Replaces static `import <clause> from "<spec>";` declarations, which may span lines, using forward-only scanning.
 * Matches the same declarations as /^\s*import\s+([^"'\n;]+?)\s+from\s+["']([^"']+)["']\s*;?\s*$/gm.
 * @param code The module code
 * @param convert Builds the replacement for a declaration from its clause and module specifier
 * @returns The code with the declarations replaced
 */
function ReplaceStaticImports(code: string, convert: (clause: string, spec: string) => string): string {
    let result = "";
    let copiedUntil = 0;
    let searchFrom = 0;

    while (searchFrom < code.length) {
        const importIndex = code.indexOf("import", searchFrom);
        if (importIndex === -1) {
            break;
        }
        searchFrom = importIndex + 1;

        // The declaration must start a line (possibly after whitespace, including blank lines).
        let start = importIndex;
        let lineStart = start === 0 || IsLineTerminator(code[start - 1]) ? start : -1;
        while (start > copiedUntil && IsWhitespace(code[start - 1])) {
            start--;
            if (start === 0 || IsLineTerminator(code[start - 1])) {
                lineStart = start;
            }
        }
        if (lineStart === -1) {
            continue;
        }

        const clauseStart = SkipWhitespace(code, importIndex + 6);
        if (clauseStart === importIndex + 6 || !IsImportClauseChar(code[clauseStart])) {
            continue;
        }
        let clauseLimit = clauseStart;
        while (IsImportClauseChar(code[clauseLimit])) {
            clauseLimit++;
        }
        const fromSearchEnd = SkipWhitespace(code, clauseLimit);

        for (let fromIndex = clauseStart + 1; fromIndex <= fromSearchEnd; fromIndex++) {
            if (!code.startsWith("from", fromIndex)) {
                continue;
            }
            let clauseEnd = fromIndex;
            while (clauseEnd > clauseStart + 1 && IsWhitespace(code[clauseEnd - 1])) {
                clauseEnd--;
            }
            const quoteIndex = SkipWhitespace(code, fromIndex + 4);
            const quote = code[quoteIndex];
            if (clauseEnd < fromIndex && clauseEnd <= clauseLimit && quoteIndex > fromIndex + 4 && (quote === '"' || quote === "'")) {
                let specEnd = quoteIndex + 1;
                while (specEnd < code.length && code[specEnd] !== '"' && code[specEnd] !== "'") {
                    specEnd++;
                }
                if (specEnd < code.length && specEnd > quoteIndex + 1) {
                    const end = FindImportDeclarationEnd(code, specEnd + 1);
                    if (end !== -1) {
                        result += code.substring(copiedUntil, lineStart) + convert(code.substring(clauseStart, clauseEnd), code.substring(quoteIndex + 1, specEnd));
                        copiedUntil = end;
                        searchFrom = end;
                        break;
                    }
                }
            }
        }
    }

    return copiedUntil === 0 ? code : result + code.substring(copiedUntil);
}

// -----------------------------------------------------------------------
// Playground runner — Script strategy (module graph + CJS-like runtime)
// -----------------------------------------------------------------------

function TransformModuleSyntaxToCjs(code: string): string {
    let result = code;
    let importCounter = 0;
    const exportedBindings: string[] = [];

    const convertNamedImportBindings = (named: string): string => {
        return named
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean)
            .map((part) => {
                const m = /^(\w+)\s+as\s+(\w+)$/.exec(part);
                return m ? `${m[1]}: ${m[2]}` : part;
            })
            .join(", ");
    };

    const convertImportClause = (clause: string, spec: string): string => {
        const specLit = JSON.stringify(spec);
        const trimmed = clause.trim();

        if (trimmed.startsWith("{")) {
            const named = trimmed.slice(1, -1);
            const bindings = convertNamedImportBindings(named);
            return `const { ${bindings} } = require(${specLit});`;
        }

        const starMatch = /^\*\s+as\s+(\w+)$/.exec(trimmed);
        if (starMatch) {
            return `const ${starMatch[1]} = require(${specLit});`;
        }

        if (trimmed.includes(",")) {
            const [defaultPart, restPart] = trimmed.split(/,(.+)/).map((s) => s.trim());
            const tmp = `__mod_${importCounter++}`;
            const statements = [
                `const ${tmp} = require(${specLit});`,
                `const ${defaultPart} = (${tmp} && Object.prototype.hasOwnProperty.call(${tmp}, "default")) ? ${tmp}.default : ${tmp};`,
            ];
            if (restPart?.startsWith("{")) {
                const named = restPart.slice(1, -1);
                const bindings = convertNamedImportBindings(named);
                statements.push(`const { ${bindings} } = ${tmp};`);
            } else {
                const restStarMatch = /^\*\s+as\s+(\w+)$/.exec(restPart ?? "");
                if (restStarMatch) {
                    statements.push(`const ${restStarMatch[1]} = ${tmp};`);
                }
            }
            return statements.join("\n");
        }

        const tmp = `__mod_${importCounter++}`;
        return `const ${tmp} = require(${specLit});\nconst ${trimmed} = (${tmp} && Object.prototype.hasOwnProperty.call(${tmp}, "default")) ? ${tmp}.default : ${tmp};`;
    };

    result = ReplaceStaticImports(result, convertImportClause);

    result = result.replace(/^\s*import\s+["']([^"']+)["']\s*;?\s*$/gm, (_m, spec: string) => `require(${JSON.stringify(spec)});`);

    result = result.replace(/^\s*export\s+\*\s+from\s+["']([^"']+)["']\s*;?\s*$/gm, (_m, spec: string) => `Object.assign(exports, require(${JSON.stringify(spec)}));`);

    result = result.replace(/^\s*export\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']\s*;?\s*$/gm, (_m, names: string, spec: string) => {
        const tmp = `__reexp_${importCounter++}`;
        const lines = [`const ${tmp} = require(${JSON.stringify(spec)});`];
        for (const rawPart of names.split(",")) {
            const part = rawPart.trim();
            if (!part) {
                continue;
            }
            const m = /^(\w+)\s+as\s+(\w+)$/.exec(part);
            const fromName = m ? m[1] : part;
            const toName = m ? m[2] : part;
            lines.push(`exports.${toName} = ${tmp}.${fromName};`);
        }
        return lines.join("\n");
    });

    result = result.replace(/^\s*export\s*\{([^}]+)\}\s*;?\s*$/gm, (_m, names: string) => {
        const lines: string[] = [];
        for (const rawPart of names.split(",")) {
            const part = rawPart.trim();
            if (!part) {
                continue;
            }
            const m = /^(\w+)\s+as\s+(\w+)$/.exec(part);
            const fromName = m ? m[1] : part;
            const toName = m ? m[2] : part;
            if (toName === "default") {
                lines.push(`exports.default = ${fromName};`);
            } else {
                lines.push(`exports.${toName} = ${fromName};`);
            }
        }
        return lines.join("\n");
    });

    result = result.replace(/\bimport\s*\(\s*(["'][^"']+["'])\s*\)/g, "Promise.resolve(require($1))");

    result = result.replace(/^\s*export\s+default\s+/gm, "exports.default = ");

    result = result.replace(/^\s*export\s+(async\s+)?function\s+(\w+)/gm, (_m, asyncPrefix: string | undefined, name: string) => {
        exportedBindings.push(name);
        return `${asyncPrefix ?? ""}function ${name}`;
    });

    result = result.replace(/^\s*export\s+class\s+(\w+)/gm, (_m, name: string) => {
        exportedBindings.push(name);
        return `class ${name}`;
    });

    result = result.replace(/^\s*export\s+(const|let|var)\s+(\w+)/gm, (_m, kind: string, name: string) => {
        exportedBindings.push(name);
        return `${kind} ${name}`;
    });

    if (exportedBindings.length) {
        const unique = [...new Set(exportedBindings)];
        result += `\n${unique.map((name) => `exports.${name} = ${name};`).join("\n")}\n`;
    }

    return result;
}

/**
 * Loads a snippet's JS files in script mode by transforming each file
 * to CJS-like code and executing through an in-memory module graph.
 *
 * @param jsFiles - Map of file names to their JS source code.
 * @param entryName - The entry file name.
 * @param externalImports - Optional map of external import specifiers.
 * @returns A dictionary of top-level function/class declarations found
 *          in the code (e.g. `createScene`, `createEngine`, `Playground`, etc.).
 */
function LoadModuleScript(jsFiles: Record<string, string>, entryName: string, externalImports?: Record<string, string>): Record<string, any> {
    const jsModuleFiles = Object.keys(jsFiles).filter((name) => /\.m?jsx?$/i.test(name));
    const transformedModules: Record<string, string> = {};
    const moduleCache: Record<string, any> = {};

    for (const name of jsModuleFiles) {
        transformedModules[name] = TransformModuleSyntaxToCjs(jsFiles[name]);
    }

    const executeModule = (fileName: string): any => {
        if (moduleCache[fileName]) {
            return moduleCache[fileName].exports;
        }

        if (!/\.m?jsx?$/i.test(fileName)) {
            moduleCache[fileName] = { exports: jsFiles[fileName] };
            return jsFiles[fileName];
        }

        const module = { exports: {} as Record<string, any> };
        moduleCache[fileName] = module;

        const localRequire = (specifier: string): any => {
            if (specifier.startsWith(".") || specifier.startsWith("/")) {
                const resolved = ResolveRelative(fileName, specifier);
                const target = FindFileForSpec(resolved, jsFiles);
                if (target) {
                    return executeModule(target);
                }
                throw new Error(`Unable to resolve script-mode module "${specifier}" from "${fileName}"`);
            }

            if (specifier.startsWith("@babylonjs/")) {
                return (globalThis as any).BABYLON ?? {};
            }

            if (externalImports && specifier in externalImports) {
                throw new Error(
                    `Script mode cannot execute external import "${specifier}" (${externalImports[specifier]}). ` + 'Use moduleFormat: "esm" or pre-bundle dependencies.'
                );
            }

            return (globalThis as any)[specifier];
        };

        const factory = new Function("require", "exports", "module", transformedModules[fileName]);
        factory(localRequire, module.exports, module);
        return module.exports;
    };

    const entry = executeModule(entryName);

    // Keep parity with previous behavior where all script files executed.
    for (const fileName of jsModuleFiles) {
        if (!(fileName in moduleCache)) {
            executeModule(fileName);
        }
    }

    const mod: Record<string, any> = { ...(entry ?? {}) };
    const knownNames = ["createScene", "CreateScene", "createscene", "delayCreateScene", "delayLoadScene", "DelayCreateScene", "createEngine", "Playground"];
    for (const n of knownNames) {
        if (mod[n] === undefined && typeof (globalThis as any)[n] !== "undefined") {
            mod[n] = (globalThis as any)[n];
        }
    }

    return mod;
}

// -----------------------------------------------------------------------
// Detect scene function from module exports
// -----------------------------------------------------------------------

interface IDetectedFunctions {
    createSceneFn: ((...args: any[]) => any) | null;
    sceneFunctionName: string;
    createEngineFn: ((...args: any[]) => any) | null;
}

function DetectFunctionMetadataFromSource(source: string): Pick<IDetectedFunctions, "sceneFunctionName" | "createEngineFn"> & { createEngineSource: CreateEngineSource } {
    let sceneFunctionName = "";

    if (/\bexport\s+default\s+class\s+Playground\b/.test(source)) {
        sceneFunctionName = "default.CreateScene";
    } else if (/\bexport\s+(const|let|var|function)\s+delayCreateScene\b/.test(source)) {
        sceneFunctionName = "delayCreateScene";
    } else if (/\bexport\s+(const|let|var|function)\s+delayLoadScene\b/.test(source)) {
        sceneFunctionName = "delayLoadScene";
    } else if (/\bexport\s+(const|let|var|function)\s+createScene\b/.test(source)) {
        sceneFunctionName = "createScene";
    } else if (/\bexport\s+(const|let|var|function)\s+CreateScene\b/.test(source)) {
        sceneFunctionName = "CreateScene";
    } else if (/\bexport\s+(const|let|var|function)\s+createscene\b/.test(source)) {
        sceneFunctionName = "createscene";
    } else if (/\bexport\s+default\b/.test(source)) {
        sceneFunctionName = "default";
    }

    const hasCreateEngine = /\bexport\s+(const|let|var|function)\s+createEngine\b/.test(source) || /\bexport\s*\{[^}]*\bcreateEngine\b[^}]*\}\s*;?/.test(source);

    return {
        sceneFunctionName,
        createEngineFn: hasCreateEngine ? (_: any) => undefined : null,
        createEngineSource: hasCreateEngine ? "snippet" : "default",
    };
}

function DetectFunctions(mod: Record<string, any>): IDetectedFunctions {
    let createSceneFn: any = null;
    let sceneFunctionName = "";

    const checks: [() => any, string][] = [
        [() => mod.default?.CreateScene, "default.CreateScene"],
        [() => mod.default?.DelayCreateScene, "default.DelayCreateScene"],
        [() => mod.Playground?.CreateScene, "Playground.CreateScene"],
        [() => mod.Playground?.DelayCreateScene, "Playground.DelayCreateScene"],
        [() => (typeof mod.delayCreateScene === "function" ? mod.delayCreateScene : null), "delayCreateScene"],
        [() => (typeof mod.delayLoadScene === "function" ? mod.delayLoadScene : null), "delayLoadScene"],
        [() => (typeof mod.createScene === "function" ? mod.createScene : null), "createScene"],
        [() => (typeof mod.CreateScene === "function" ? mod.CreateScene : null), "CreateScene"],
        [() => (typeof mod.createscene === "function" ? mod.createscene : null), "createscene"],
        [() => (typeof mod.default === "function" ? mod.default : null), "default"],
    ];

    for (const [getter, name] of checks) {
        const fn = getter();
        if (fn) {
            createSceneFn = fn;
            sceneFunctionName = name;
            break;
        }
    }

    let createEngineFn: any = null;
    if (typeof mod.createEngine === "function") {
        createEngineFn = mod.createEngine;
    }

    return { createSceneFn, sceneFunctionName, createEngineFn };
}

// -----------------------------------------------------------------------
// Build the createEngine / createScene functions for the result
// -----------------------------------------------------------------------

interface IBuildResult {
    createEngine: IPlaygroundSnippetResult["createEngine"];
    createScene: IPlaygroundSnippetResult["createScene"];
    getCreateEngineSource: () => CreateEngineSource;
    getSceneFunctionName: () => string;
    initializeMetadataAsync: () => Promise<void>;
}

/**
 * Default engine factory used when the snippet doesn't define `createEngine`.
 * Uses the global `BABYLON.Engine` or `BABYLON.WebGPUEngine` based on the
 * snippet's saved engine type.
 *
 * @param engineType - The engine type from the snippet metadata.
 * @returns An async function that creates a Babylon.js engine.
 */
function DefaultCreateEngine(engineType: string | undefined): IPlaygroundSnippetResult["createEngine"] {
    return async (canvas: HTMLCanvasElement, options?: ICreateEngineOptions) => {
        const antialias = options?.antialias ?? true;
        const engineOptions = options?.engineOptions ?? { preserveDrawingBuffer: true, stencil: true };
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const BABYLON = (globalThis as any).BABYLON;
        if (!BABYLON) {
            throw new Error("BABYLON is not available on globalThis. Ensure Babylon.js is loaded before calling createEngine.");
        }
        if (engineType === "WebGPU" && BABYLON.WebGPUEngine) {
            const eng = new BABYLON.WebGPUEngine(canvas, { antialias, enableAllFeatures: true, setMaximumLimits: true, ...engineOptions });
            await eng.initAsync();
            return eng;
        }
        return new BABYLON.Engine(canvas, antialias, engineOptions);
    };
}

// -----------------------------------------------------------------------
// Runtime feature detection & initialisation
// -----------------------------------------------------------------------

/**
 * Probes the snippet source code for references to runtime dependencies
 * that may require external scripts and global initialisation.
 *
 * @param files - All source files to probe.
 * @returns The detected runtime feature flags.
 */
function DetectRuntimeFeatures(files: Record<string, string>): IRuntimeFeatures {
    const allSource = Object.values(files).join("\n");
    return {
        havok: /\bHavokPlugin\b/.test(allSource),
        ammo: /\bAmmoJSPlugin\b/.test(allSource),
        recast: /\bRecastJSPlugin\b/.test(allSource),
    };
}

/**
 * Injects a `<script>` tag for the given URL and resolves when it loads.
 * Each URL is loaded at most once.
 */
const LoadScriptOnce = (() => {
    const seen = new Set<string>();
    return async (url: string): Promise<void> =>
        await new Promise<void>((resolve, reject) => {
            if (seen.has(url)) {
                return resolve();
            }
            const s = document.createElement("script");
            s.src = url;
            s.async = true;
            s.onload = () => {
                seen.add(url);
                resolve();
            };
            s.onerror = () => reject(new Error(`Failed to load script: ${url}`));
            document.head.appendChild(s);
        });
})();

/**
 * Initialises runtime globals that the snippet expects, mirroring the
 * Playground runner's `initRuntime()` logic.
 *
 * When `options.loadScripts` is `true`, missing factory functions are
 * loaded from the Babylon.js CDN (or custom URLs) before calling them.
 *
 * @param features - The detected runtime feature flags.
 * @param options - Optional configuration.
 */
async function InitializeRuntimeAsync(features: IRuntimeFeatures, options?: IInitializeRuntimeOptions): Promise<void> {
    const g = globalThis as any;
    const inject = options?.loadScripts === true;
    const urls = options?.scriptUrls ?? {};
    let base = options?.baseUrl ?? DefaultRuntimeBaseUrl;
    while (base.endsWith("/")) {
        base = base.slice(0, -1);
    }

    const resolveUrl = (feature: keyof IRuntimeFeatures): string => urls[feature] ?? `${base}/${RuntimeScriptPaths[feature]}`;

    // AMMO
    if (features.ammo) {
        if (typeof g.Ammo !== "function" && inject) {
            try {
                await LoadScriptOnce(resolveUrl("ammo"));
            } catch {
                /* best-effort */
            }
        }
        if (typeof g.Ammo === "function") {
            try {
                await g.Ammo();
            } catch {
                /* best-effort */
            }
        }
    }

    // RECAST
    if (features.recast) {
        if (typeof g.Recast !== "function" && inject) {
            try {
                await LoadScriptOnce(resolveUrl("recast"));
            } catch {
                /* best-effort */
            }
        }
        if (typeof g.Recast === "function") {
            try {
                await g.Recast();
            } catch {
                /* best-effort */
            }
        }
    }

    // HAVOK
    if (features.havok) {
        if (typeof g.HavokPhysics !== "function" && inject) {
            try {
                await LoadScriptOnce(resolveUrl("havok"));
            } catch {
                /* best-effort */
            }
        }
        if (typeof g.HavokPhysics === "function" && typeof g.HK === "undefined") {
            try {
                g.HK = await g.HavokPhysics();
            } catch {
                /* best-effort */
            }
        }
    }
}

function BuildFunctions(
    jsFiles: Record<string, string>,
    entryName: string,
    moduleFormat: ModuleFormat,
    engineType: string | undefined,
    externalImports?: Record<string, string>,
    assetBaseUrl?: string
): IBuildResult {
    // We defer the actual module loading to when createScene/createEngine
    // are first called, so the result object can be inspected synchronously.
    let mod: Record<string, any> | null = null;
    let detected: IDetectedFunctions | null;
    const entrySource = jsFiles[entryName] ?? "";
    const staticMeta = DetectFunctionMetadataFromSource(entrySource);

    const ensureLoadedAsync = async (): Promise<IDetectedFunctions> => {
        if (!detected) {
            if (moduleFormat === "esm") {
                mod = await LoadModuleEsm(jsFiles, entryName, externalImports);
            } else {
                mod = LoadModuleScript(jsFiles, entryName, externalImports);
            }
            // eslint-disable-next-line require-atomic-updates
            detected = DetectFunctions(mod!);
            createEngineSource = detected.createEngineFn ? "snippet" : "default";
            sceneFunctionName = detected.sceneFunctionName;
        }
        return detected;
    };

    let createEngineSource: CreateEngineSource = staticMeta.createEngineSource;
    let sceneFunctionName = staticMeta.sceneFunctionName;

    // eslint-disable-next-line no-restricted-syntax
    const createEngine: IPlaygroundSnippetResult["createEngine"] = async (canvas, options) => {
        const { createEngineFn } = await ensureLoadedAsync();
        if (createEngineFn) {
            return await createEngineFn(canvas, options);
        }
        return await DefaultCreateEngine(engineType)(canvas, options);
    };

    // eslint-disable-next-line no-restricted-syntax
    const createScene: IPlaygroundSnippetResult["createScene"] = async (engine, canvas) => {
        const { createSceneFn } = await ensureLoadedAsync();
        if (!createSceneFn) {
            throw new Error("No createScene export found in snippet " + "(tried: default.CreateScene, Playground.CreateScene, createScene, delayCreateScene, default).");
        }

        // In script mode, snippet code is executed via `new Function()`, so
        // free-variable references like `engine` and `canvas` resolve against
        // `globalThis`.  The real Playground sets these before calling
        // createScene — replicate the same behavior here.
        const g = globalThis as any;
        const prevEngine = g.engine;
        const prevCanvas = g.canvas;
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const BABYLON = g.BABYLON;
        const prevBaseUrl = BABYLON?.Tools?.BaseUrl;
        const prevPreprocessUrl = BABYLON?.Tools?.PreprocessUrl;

        if (moduleFormat === "script") {
            g.engine = engine;
            g.canvas = canvas;
        }

        // When snippet code runs outside its original origin (e.g. the
        // Flow Graph Editor running playground snippets from localhost),
        // relative asset paths resolve against the wrong host.  If the
        // caller provided an assetBaseUrl, set up PreprocessUrl so that
        // relative paths resolve against that origin while absolute URLs
        // pass through unchanged.  Applied before AND after snippet
        // execution because the snippet may reset these globals.
        const applyAssetUrlHooks = assetBaseUrl
            ? () => {
                  if (BABYLON?.Tools) {
                      BABYLON.Tools.BaseUrl = "";
                      BABYLON.Tools.PreprocessUrl = (url: string) => {
                          if (/^https?:\/\//i.test(url) || url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("file:")) {
                              return url;
                          }
                          return assetBaseUrl + url;
                      };
                  }
              }
            : undefined;
        applyAssetUrlHooks?.();

        try {
            // Bind `this` to a proxy for legacy snippet compatibility.
            let sceneResult: any;
            const bound = createSceneFn.bind(
                new Proxy(
                    {},
                    {
                        get(_target: any, prop: PropertyKey) {
                            if (prop === "scene") {
                                return sceneResult;
                            }
                            if (prop === "engine") {
                                return engine;
                            }
                            if (prop === "canvas") {
                                return canvas;
                            }
                            return (globalThis as any)[prop];
                        },
                        set(_target: any, prop: PropertyKey, value: any) {
                            if (prop === "scene") {
                                sceneResult = value;
                                return true;
                            }
                            (globalThis as any)[prop] = value;
                            return true;
                        },
                    }
                )
            );
            const returnValue = await bound(engine, canvas);
            // Prefer the explicit return value; fall back to the value set via
            // `this.scene = ...` in the proxy (common in legacy snippets that
            // don't return the scene).
            if (returnValue !== undefined && returnValue !== null) {
                sceneResult = returnValue;
            }

            // Re-apply in case the snippet code overwrote BaseUrl/PreprocessUrl.
            applyAssetUrlHooks?.();

            return sceneResult;
        } finally {
            // Restore globals that were mutated for snippet execution
            if (moduleFormat === "script") {
                g.engine = prevEngine;
                g.canvas = prevCanvas;
            }
            if (BABYLON?.Tools) {
                BABYLON.Tools.BaseUrl = prevBaseUrl;
                BABYLON.Tools.PreprocessUrl = prevPreprocessUrl;
            }
        }
    };

    // We eagerly load in script mode since it's synchronous, so we can
    // populate metadata fields immediately.
    if (moduleFormat === "script") {
        mod = LoadModuleScript(jsFiles, entryName, externalImports);
        detected = DetectFunctions(mod);
        sceneFunctionName = detected.sceneFunctionName;
        createEngineSource = detected.createEngineFn ? "snippet" : "default";
    }

    return {
        createEngine,
        createScene,
        getCreateEngineSource: () => createEngineSource,
        getSceneFunctionName: () => sceneFunctionName,
        initializeMetadataAsync: async () => {
            if (moduleFormat === "script") {
                await ensureLoadedAsync();
            }
        },
    };
}

// -----------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------

/** A V3 document cannot be run using the legacy snippet execution API. */
export class PlaygroundDocumentRequiresPreviewError extends Error {
    public constructor() {
        super("This snippet requires Playground Preview.");
        this.name = "PlaygroundDocumentRequiresPreviewError";
    }
}

/**
 * Options for the {@link LoadSnippet} and {@link ParseSnippetResponse} functions.
 */
export interface ILoadSnippetOptions {
    /** Override the snippet server URL. Defaults to `https://snippet.babylonjs.com`. */
    snippetUrl?: string;
    /**
     * Custom transpile function for TS → JS conversion.
     * When not provided, the built-in transpiler (Monaco's bundled
     * TypeScript compiler) is used automatically.
     */
    transpile?: TranspileFn;
    /**
     * Target module format for the transpiled JS files and execution strategy.
     *
     * - `"esm"` (default) — ES modules, loaded via blob URLs + dynamic import.
     * - `"script"` — Plain script code (no imports/exports), loaded via `new Function()`.
     *   Suitable for environments where BABYLON is a global (e.g. UMD script-tag setups).
     */
    moduleFormat?: ModuleFormat;
    /**
     * Base URL to prepend to relative asset paths (textures, models, etc.)
     * loaded by the snippet at runtime.
     *
     * When set, `BABYLON.Tools.BaseUrl` is cleared and `PreprocessUrl` is
     * configured so that relative URLs resolve against this origin while
     * absolute URLs pass through unchanged.
     *
     * Typical value: `"https://playground.babylonjs.com/"` — use this when
     * running playground snippets outside the Playground itself (e.g. in
     * the Flow Graph Editor or other embedded tools).
     *
     * When omitted, no URL rewriting is applied.
     */
    assetBaseUrl?: string;
}

/**
 * Loads a snippet from the snippet server, detects its type, decodes
 * the payload, and returns a typed result.
 *
 * For playground snippets containing TypeScript, the files are
 * automatically transpiled to JavaScript. The result's `jsFiles`
 * will contain ready-to-run JS.
 *
 * @param snippetId - Snippet identifier, e.g. `"ABC123"` or `"ABC123#2"`.
 * @param options - Optional configuration.
 * @returns A fully parsed {@link SnippetResult}.
 * @throws {@link PlaygroundDocumentRequiresPreviewError} for V3 documents.
 *
 * @example
 * ```ts
 * import { LoadSnippet } from "@tools/snippet-loader";
 *
 * const result = await LoadSnippet("ABC123#0");
 *
 * if (result.type === "playground") {
 *     // jsFiles is always populated — TS has been transpiled to JS
 *     console.log(result.jsFiles);
 * } else if (result.type === "nodeMaterial") {
 *     // result.data is the NME serialization object
 *     NodeMaterial.Parse(result.data, scene);
 * }
 * ```
 */
export async function LoadSnippet(snippetId: string, options?: ILoadSnippetOptions): Promise<SnippetResult> {
    const serverResponse = await FetchSnippet(snippetId, options?.snippetUrl ?? DEFAULT_SNIPPET_URL);
    return await ParseSnippetResponse(serverResponse, snippetId, options);
}

/**
 * Parses an already-fetched snippet server response without making a
 * network call. Useful when the consumer has its own fetching strategy
 * or is working with locally saved snippet JSON.
 *
 * For playground snippets containing TypeScript, the files are
 * automatically transpiled to JavaScript.
 *
 * @param response - The raw server response envelope.
 * @param snippetId - The original snippet id (stored in the result for reference).
 * @param options - Optional configuration (e.g. custom transpile function).
 * @returns A fully parsed {@link SnippetResult}.
 * @throws {@link PlaygroundDocumentRequiresPreviewError} for V3 documents.
 */
export async function ParseSnippetResponse(response: ISnippetServerResponse, snippetId: string, options?: ILoadSnippetOptions): Promise<SnippetResult> {
    const metadata = {
        name: response.name ?? "",
        description: response.description ?? "",
        tags: response.tags ?? "",
    };

    // The server stores the data in `jsonPayload`; older records may only have `payload`.
    const rawPayloadStr = response.jsonPayload ?? response.payload ?? "{}";
    let parsedPayload: Record<string, unknown>;
    try {
        parsedPayload = JSON.parse(rawPayloadStr) as Record<string, unknown>;
    } catch {
        return { snippetId, type: "unknown", metadata, rawPayload: rawPayloadStr } satisfies IUnknownSnippetResult;
    }

    if (HasPlaygroundDocumentVersion(parsedPayload)) {
        throw new PlaygroundDocumentRequiresPreviewError();
    }

    const contentType = DetectContentType(parsedPayload);
    const moduleFormat: ModuleFormat = options?.moduleFormat ?? "esm";

    switch (contentType) {
        case "playground": {
            const parsed = ParsePlaygroundPayload(parsedPayload, snippetId, metadata);
            const entryName = parsed.manifest?.entry?.replace(/\.tsx?$/i, ".js") ?? "index.js";

            // Transpile TS → JS.
            const hasTs = Object.keys(parsed.files).some((p) => /\.tsx?$/i.test(p));
            let jsFiles: Record<string, string>;
            if (hasTs) {
                const transpile = options?.transpile ?? (async (src: string, fn: string) => await BuiltInTranspile(src, fn));
                jsFiles = await TranspileFiles(parsed.files, transpile);
            } else {
                jsFiles = { ...parsed.files };
            }

            // Build the executable functions.
            const fns = BuildFunctions(jsFiles, entryName, moduleFormat, parsed.engineType, parsed.manifest?.imports, options?.assetBaseUrl);

            // Ensure metadata fields are computed before returning the result object.
            await fns.initializeMetadataAsync();

            // Detect runtime dependencies from the original source (pre-transpile).
            const runtimeFeatures = DetectRuntimeFeatures(parsed.files);

            const result: IPlaygroundSnippetResult = {
                ...parsed,
                jsFiles,
                executedCode: jsFiles[entryName] ?? "",
                moduleFormat,
                createEngine: fns.createEngine,
                createScene: fns.createScene,
                createEngineSource: fns.getCreateEngineSource(),
                sceneFunctionName: fns.getSceneFunctionName(),
                runtimeFeatures,
                initializeRuntimeAsync: async (opts?: IInitializeRuntimeOptions) => await InitializeRuntimeAsync(runtimeFeatures, opts),
            };
            return result;
        }
        case "unknown":
            return { snippetId, type: "unknown", metadata, rawPayload: parsedPayload } satisfies IUnknownSnippetResult;
        default:
            return ParseDataPayload(parsedPayload, contentType, snippetId, metadata);
    }
}

/**
 * Reads authored V1/V2 source without rewriting, transpiling, or running it.
 * Callers supporting V3 or Babylon Lite should check those formats first.
 *
 * @param response - The raw snippet server envelope.
 * @param snippetId - The snippet identifier stored in the result.
 * @returns The authored files and metadata, or `null` for a non-Playground payload.
 */
export function ParsePlaygroundSourceResponse(response: ISnippetServerResponse, snippetId: string): PlaygroundParseResult | null {
    const payload: unknown = JSON.parse(response.jsonPayload ?? response.payload ?? "{}");
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        return null;
    }

    const record = payload as Record<string, unknown>;
    if (DetectContentType(record) !== "playground") {
        return null;
    }
    const parsed = ParsePlaygroundPayload(record, snippetId, { name: response.name ?? "", description: response.description ?? "", tags: response.tags ?? "" });
    if (parsed.isMultiFile) {
        return parsed;
    }

    // V1 execution output adds exports and may strip boilerplate. The editor needs the authored text.
    const code = typeof record.unicode === "string" && record.unicode ? DecodeBase64ToString(record.unicode) : String(record.code ?? "");
    return { ...parsed, code, files: { [parsed.language === "TS" ? "index.ts" : "index.js"]: code } };
}
