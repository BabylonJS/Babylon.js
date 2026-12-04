// ts/tsPipeline.ts
import { typescript } from "monaco-editor/esm/vs/languages/features/register.all";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";

let CachedTsCompilerPromise: Promise<typeof import("typescript")> | null = null;

async function LoadTsCompilerAsync(): Promise<typeof import("typescript")> {
    if (!CachedTsCompilerPromise) {
        // eslint-disable-next-line github/no-then
        CachedTsCompilerPromise = import("monaco-editor/languages/features/typescript/lib/typescriptServices").then((m) => m.typescript);
    }
    return await CachedTsCompilerPromise;
}

/**
 *
 */

const TsOptions = {
    allowJs: true,
    allowSyntheticDefaultImports: true,
    esModuleInterop: true,
    module: typescript.ModuleKind.ESNext,
    moduleResolution: typescript.ModuleResolutionKind.NodeJs,
    resolvePackageJsonExports: true,
    resolvePackageJsonImports: true,
    target: typescript.ScriptTarget.ESNext,
    noEmit: false,
    allowNonTsExtensions: true,
    skipLibCheck: true,
    strict: false,
    baseUrl: "file:///pg/",
    typeRoots: [],
    isolatedModules: true,
    allowUmdGlobalAccess: true,
    inlineSourceMap: true,
    inlineSources: true,
    sourceRoot: "file:///pg/",
    jsx: typescript.JsxEmit.ReactJSX,
    jsxFactory: "JSXAlone.createElement",
    lib: ["es2020", "dom", "dom.iterable"],
} as const satisfies typescript.CompilerOptions;

const JsOptions = {
    ...TsOptions,
    checkJs: true,
    noImplicitAny: false,
    allowJs: true,
    jsxFactory: "JSXAlone.createElement",
    jsx: typescript.JsxEmit.ReactJSX,
} as const satisfies typescript.CompilerOptions;

const TsDiagnosticsOptions = {
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
} as const satisfies typescript.DiagnosticsOptions;

const JsDiagnosticsOptions = {
    noSemanticValidation: true,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
} as const satisfies typescript.DiagnosticsOptions;

/**
 *
 */
export class TsPipeline {
    private _paths: Record<string, string[]> = {};
    private _extraLibUris = new Set<string>();
    private _extraLibDisposables: monaco.IDisposable[] = [];
    private _setupDone = false;

    setup(libContent: string) {
        if (!this._setupDone) {
            const options = { ...TsOptions, paths: this._paths };
            const jsOptions = { ...JsOptions, paths: this._paths };

            typescript.typescriptDefaults.setCompilerOptions(options);
            typescript.javascriptDefaults.setCompilerOptions(jsOptions);

            typescript.typescriptDefaults.setEagerModelSync(true);
            typescript.javascriptDefaults.setEagerModelSync(true);

            this._setupDone = true;
        }

        if (libContent) {
            const tsDisposable = typescript.typescriptDefaults.addExtraLib(libContent, "file:///external/babylon.globals.d.ts");
            const jsDisposable = typescript.javascriptDefaults.addExtraLib(libContent, "file:///external/babylon.globals.d.ts");
            this._extraLibDisposables.push(tsDisposable, jsDisposable);
        }

        const shaderDts = `
declare module "*.wgsl" { const content: string; export default content; }
declare module "*.glsl" { const content: string; export default content; }
declare module "*.fx"   { const content: string; export default content; }`;
        const shaderTsDisposable = typescript.typescriptDefaults.addExtraLib(shaderDts, "file:///external/shaders.d.ts");
        const shaderJsDisposable = typescript.javascriptDefaults.addExtraLib(shaderDts, "file:///external/shaders.d.ts");
        this._extraLibDisposables.push(shaderTsDisposable, shaderJsDisposable);

        // Allow importing external resources directly by absolute URL (e.g.
        // `import { foo } from "https://cdn.example.com/mod.js"`). These specifiers are
        // resolved at runtime by es-module-shims / the browser, so we declare them as
        // shorthand ambient modules to stop the TS worker from reporting "Cannot find
        // module" (2307) and aborting the run. Shorthand ambient modules (no body) make
        // every import shape — default, named and namespace — resolve to `any`, which a
        // `export =`/`export default` body would not (named imports would still raise
        // 2305/2614). The `//*` entry covers protocol-relative specifiers.
        const urlImportDts = `
declare module "https://*";
declare module "http://*";
declare module "//*";
declare module "data:*";
declare module "blob:*";`;
        const urlTsDisposable = typescript.typescriptDefaults.addExtraLib(urlImportDts, "file:///external/urlImports.d.ts");
        const urlJsDisposable = typescript.javascriptDefaults.addExtraLib(urlImportDts, "file:///external/urlImports.d.ts");
        this._extraLibDisposables.push(urlTsDisposable, urlJsDisposable);

        // Global shim for legacy PG with less strict checking
        this._addGlobalAnyStub();
    }
    addPathsFor(raw: string, canonical: string) {
        if (!raw || raw === canonical) {
            return;
        }
        this._paths[raw] = [canonical];

        typescript.typescriptDefaults.setCompilerOptions({
            ...TsOptions,
            paths: { ...this._paths },
        });
        typescript.javascriptDefaults.setCompilerOptions({
            ...JsOptions,
            paths: { ...this._paths },
        });
        typescript.typescriptDefaults.setDiagnosticsOptions(TsDiagnosticsOptions);
        typescript.javascriptDefaults.setDiagnosticsOptions(JsDiagnosticsOptions);
    }

    addForwarder(raw: string, canonical: string) {
        if (!raw || raw === canonical) {
            return;
        }
        const uri = `file:///__pg__/forwarders/${encodeURIComponent(raw)}.d.ts`;
        if (this._extraLibUris.has(uri)) {
            return;
        }

        const dts = `declare module "${raw}" {` + ` export * from "${canonical}";` + ` export { default } from "${canonical}";` + `}\n`;

        typescript.typescriptDefaults.addExtraLib(dts, uri);
        this._extraLibUris.add(uri);
    }

    ensureTsModel(path: string, code: string) {
        const clean = path.replace(/^\//, "");
        const uri = monaco.Uri.parse(`file:///pg/${clean}`);
        const existing = monaco.editor.getModel(uri);
        if (existing) {
            if (existing.getValue() !== code) {
                existing.setValue(code);
            }
            return existing;
        }
        return monaco.editor.createModel(code, "typescript", uri);
    }

    async emitOneAsync(
        path: string,
        source?: string
    ): Promise<{
        js: string;
        map?: string;
    }> {
        const clean = path.replace(/^\//, "");
        const uri = monaco.Uri.parse(`file:///pg/${clean}`);
        const code = source ?? monaco.editor.getModel(uri)?.getValue();
        if (code === undefined) {
            throw new Error(`No source available for ${clean}`);
        }

        // Single-file transpilation under isolatedModules avoids blocking runnable creation
        // on Monaco's TS worker building a full Program over all global .d.ts declarations.
        const ts = await LoadTsCompilerAsync();
        const result = ts.transpileModule(code, {
            fileName: uri.toString(),
            reportDiagnostics: false,
            compilerOptions: {
                allowJs: true,
                allowSyntheticDefaultImports: true,
                esModuleInterop: true,
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ESNext,
                isolatedModules: true,
                allowUmdGlobalAccess: true,
                inlineSourceMap: true,
                inlineSources: true,
                sourceRoot: "file:///pg/",
                jsx: clean.endsWith(".tsx") ? ts.JsxEmit.ReactJSX : undefined,
                jsxFactory: "JSXAlone.createElement",
                strict: false,
            },
        });

        return { js: result.outputText, map: result.sourceMapText };
    }

    /**
     * Force sync models with TypeScript service for better import recognition
     */
    forceSyncModels() {
        // Ensure TypeScript service is aware of all models
        const ts = typescript;

        // Force worker restart to pick up all models
        ts.typescriptDefaults.setDiagnosticsOptions(TsDiagnosticsOptions);

        ts.javascriptDefaults.setDiagnosticsOptions(JsDiagnosticsOptions);
    }
    private _workspaceDecls?: { ts: monaco.IDisposable; js: monaco.IDisposable };

    addWorkspaceFileDeclarations(_files: Record<string, string>) {
        if (this._workspaceDecls) {
            try {
                this._workspaceDecls.ts.dispose();
            } catch {}
            try {
                this._workspaceDecls.js.dispose();
            } catch {}
            this._workspaceDecls = undefined;
        }
        this.forceSyncModels();
    }

    private _addGlobalAnyStub() {
        const stub = `
/**
 *  Playground “any-variable” shim.
 *  Every identifier that is not found in the current program
 *  is treated as a global variable of type \`any\`.
 */
declare global {
    interface GlobalAny {
        [name: string]: any;
    }
    var globalThis: GlobalAny;
}
export {};
`;

        const uri = "file:///pg/__playground_any_shim.d.ts";

        if (!this._extraLibUris.has(uri)) {
            const disp = typescript.typescriptDefaults.addExtraLib(stub, uri);
            const dispJs = typescript.javascriptDefaults.addExtraLib(stub, uri);
            this._extraLibDisposables.push(disp);
            this._extraLibDisposables.push(dispJs);
            this._extraLibUris.add(uri);
        }
    }

    dispose() {
        // Dispose all extra lib disposables
        for (const disposable of this._extraLibDisposables) {
            try {
                disposable.dispose();
            } catch {
                // Ignore errors during cleanup
            }
        }
        this._extraLibDisposables = [];
        this._extraLibUris.clear();
        this._paths = {};
        this._setupDone = false;
    }
}
