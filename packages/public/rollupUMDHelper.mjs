/**
 * Rollup configuration helper for Babylon.js UMD packages.
 *
 * Produces the standard Babylon.js UMD file names, globals, and
 * minification/copy behaviour.
 *
 * Usage in a rollup.config.umd.mjs:
 *   import { commonUMDRollupConfiguration } from "../rollupUMDHelper.mjs";
 *   export default commonUMDRollupConfiguration({ devPackageName: "core", ... });
 */

import aliasPlugin from "@rollup/plugin-alias";
import typescript from "@rollup/plugin-typescript";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import terser from "@rollup/plugin-terser";
import url from "@rollup/plugin-url";
import { stylesPlugin } from "./rollupStyles.mjs";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "fs";
import { resolve, join, dirname, relative as pathRelative } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { transform as esbuildTransform } from "esbuild";
import { downlevelJavaScriptToEs5 } from "../../scripts/downlevelJavaScriptToEs5.mjs";
import { createTypeScriptEmitPlugins } from "./rollupTypeScript.mjs";
import { legacyStaticMethodsPlugin } from "./umdLegacyStaticMethods.mjs";

// Repo root — used as the filterRoot for @rollup/plugin-typescript so that
// `**/*.ts` patterns are matched against repo-relative paths (which never start
// with "..") regardless of where in the monorepo the file being compiled lives.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fontAwesomeSvgCoreVersion = (() => {
    try {
        return JSON.parse(readFileSync(resolve(REPO_ROOT, "node_modules/@fortawesome/fontawesome-svg-core/package.json"), "utf8")).version;
    } catch {
        return "7.0.0";
    }
})();

/** Returns `absPath` rewritten as a forward-slash repo-relative path. */
function relativeFromRepoRoot(absPath) {
    return pathRelative(REPO_ROOT, absPath).split("\\").join("/");
}

/**
 * Rollup plugin that rewrites `import * as styles from "*.module.scss"` to
 * `import styles from "*.module.scss"` so that bracket-notation access like
 * `styles["graph-canvas"]` resolves against the CSS module's class-map default
 * export instead of an empty namespace object.
 *
 * Mirrors the equivalent transform in `viteToolsHelper.mjs` so source code that
 * uses namespace imports for CSS modules keeps working across build systems.
 */
function cssModuleNamespaceInteropPlugin() {
    const IMPORT_NS_RE = /\bimport\s+\*\s+as\s+(\w+)\s+from\s+(["'][^"']+\.module\.(?:scss|css|less|sass)["'])/g;
    return {
        name: "css-module-namespace-interop",
        transform(code, id) {
            if (!/\.[tj]sx?$/.test(id)) {
                return null;
            }
            if (!code.includes(".module.")) {
                return null;
            }
            const newCode = code.replace(IMPORT_NS_RE, (_match, name, path) => `import ${name} from ${path}`);
            return newCode !== code ? { code: newCode, map: null } : null;
        },
    };
}

// ---------------------------------------------------------------------------
// Package name mappings
// ---------------------------------------------------------------------------

/**
 * Private packages are always bundled, never externalized as UMD externals.
 * Mirrors the `privatePackages` list in `@dev/build-tools/src/packageMapping.ts`.
 */
const privatePackages = ["shared-ui-components"];

/** Maps dev package names (from source imports) to their UMD module IDs. */
const devNameToUMDId = {
    core: "babylonjs",
    gui: "babylonjs-gui",
    loaders: "babylonjs-loaders",
    serializers: "babylonjs-serializers",
    materials: "babylonjs-materials",
    "post-processes": "babylonjs-post-process",
    "procedural-textures": "babylonjs-procedural-textures",
    "inspector-legacy": "babylonjs-inspector-legacy",
    inspector: "babylonjs-inspector",
    "node-editor": "babylonjs-node-editor",
    "node-geometry-editor": "babylonjs-node-geometry-editor",
    "node-render-graph-editor": "babylonjs-node-render-graph-editor",
    "node-particle-editor": "babylonjs-node-particle-editor",
    "gui-editor": "babylonjs-gui-editor",
    accessibility: "babylonjs-accessibility",
    ktx2decoder: "babylonjs-ktx2decoder",
    ktx2encoder: "babylonjs-ktx2encoder",
    "shared-ui-components": "babylonjs-shared-ui-components",
    addons: "babylonjs-addons",
    "smart-filters": "babylonjs-smart-filters",
};

/** Maps dev package names (from source imports) to their public @babylonjs package IDs. */
const devNameToES6Id = {
    core: "@babylonjs/core",
    gui: "@babylonjs/gui",
    loaders: "@babylonjs/loaders",
    serializers: "@babylonjs/serializers",
    materials: "@babylonjs/materials",
    "post-processes": "@babylonjs/post-processes",
    "procedural-textures": "@babylonjs/procedural-textures",
    "inspector-legacy": "@babylonjs/inspector-legacy",
    inspector: "@babylonjs/inspector",
    "node-editor": "@babylonjs/node-editor",
    "node-geometry-editor": "@babylonjs/node-geometry-editor",
    "node-render-graph-editor": "@babylonjs/node-render-graph-editor",
    "node-particle-editor": "@babylonjs/node-particle-editor",
    "gui-editor": "@babylonjs/gui-editor",
    accessibility: "@babylonjs/accessibility",
    ktx2decoder: "@babylonjs/ktx2decoder",
    ktx2encoder: "@babylonjs/ktx2encoder",
    "shared-ui-components": "@babylonjs/shared-ui-components",
    addons: "@babylonjs/addons",
    "smart-filters": "@babylonjs/smart-filters",
};

/**
 * Maps UMD module IDs to the global variable name used in browser builds.
 * Exported so individual rollup configs can extend or override it.
 */
export const umdGlobals = {
    babylonjs: "BABYLON",
    "babylonjs-gui": "BABYLON.GUI",
    "babylonjs-loaders": "BABYLON",
    "babylonjs-serializers": "BABYLON",
    "babylonjs-materials": "BABYLON",
    "babylonjs-post-process": "BABYLON",
    "babylonjs-procedural-textures": "BABYLON",
    "babylonjs-inspector-legacy": "INSPECTOR",
    "babylonjs-inspector": "INSPECTOR",
    "babylonjs-node-editor": "NODEEDITOR",
    "babylonjs-node-geometry-editor": "NODEGEOMETRYEDITOR",
    "babylonjs-node-render-graph-editor": "NODERENDERGRAPHEDITOR",
    "babylonjs-node-particle-editor": "NODEPARTICLEEDITOR",
    "babylonjs-gui-editor": "GUIEDITOR",
    "babylonjs-accessibility": "BABYLON.Accessibility",
    "babylonjs-ktx2decoder": "KTX2DECODER",
    "babylonjs-ktx2encoder": "KTX2ENCODER",
    "babylonjs-shared-ui-components": "BABYLON.SharedUIComponents",
    "babylonjs-addons": "ADDONS",
    "babylonjs-smart-filters": "BABYLON.SmartFilters",
    "babylonjs-gltf2interface": "BABYLON.GLTF2",
};

/** Browser globals for public @babylonjs package IDs used by es6Mode builds. */
const es6Globals = {
    "@babylonjs/core": "BABYLON",
    "@babylonjs/gui": "BABYLON.GUI",
    "@babylonjs/loaders": "BABYLON",
    "@babylonjs/serializers": "BABYLON",
    "@babylonjs/materials": "BABYLON",
    "@babylonjs/post-processes": "BABYLON",
    "@babylonjs/procedural-textures": "BABYLON",
    "@babylonjs/inspector-legacy": "INSPECTOR",
    "@babylonjs/inspector": "INSPECTOR",
    "@babylonjs/node-editor": "NODEEDITOR",
    "@babylonjs/node-geometry-editor": "NODEGEOMETRYEDITOR",
    "@babylonjs/node-render-graph-editor": "NODERENDERGRAPHEDITOR",
    "@babylonjs/node-particle-editor": "NODEPARTICLEEDITOR",
    "@babylonjs/gui-editor": "GUIEDITOR",
    "@babylonjs/accessibility": "BABYLON.Accessibility",
    "@babylonjs/ktx2decoder": "KTX2DECODER",
    "@babylonjs/ktx2encoder": "KTX2ENCODER",
    "@babylonjs/shared-ui-components": "BABYLON.SharedUIComponents",
    "@babylonjs/addons": "ADDONS",
    "@babylonjs/smart-filters": "BABYLON.SmartFilters",
};

/** Base output filename metadata, mirroring umdPackageMapping from packageMapping.ts. */
const umdPackageMeta = {
    babylonjs: { baseFilename: "babylon" },
    "babylonjs-gui": { baseFilename: "babylon.gui" },
    "babylonjs-serializers": { baseFilename: "babylonjs.serializers" },
    "babylonjs-loaders": { baseFilename: "babylonjs.loaders" },
    "babylonjs-materials": { baseFilename: "babylonjs.materials" },
    "babylonjs-procedural-textures": { baseFilename: "babylonjs.proceduralTextures" },
    "babylonjs-inspector-legacy": { baseFilename: "babylon.inspector", isBundle: true },
    "babylonjs-inspector": { baseFilename: "babylon.inspector-v2", isBundle: true },
    "babylonjs-node-editor": { baseFilename: "babylon.nodeEditor" },
    "babylonjs-node-geometry-editor": { baseFilename: "babylon.nodeGeometryEditor" },
    "babylonjs-node-render-graph-editor": { baseFilename: "babylon.nodeRenderGraphEditor" },
    "babylonjs-node-particle-editor": { baseFilename: "babylon.nodeParticleEditor" },
    "babylonjs-gui-editor": { baseFilename: "babylon.guiEditor" },
    "babylonjs-accessibility": { baseFilename: "babylon.accessibility" },
    "babylonjs-post-process": { baseFilename: "babylonjs.postProcess" },
    "babylonjs-ktx2decoder": { baseFilename: "babylon.ktx2Decoder" },
    "babylonjs-ktx2encoder": { baseFilename: "babylon.ktx2Encoder" },
    "babylonjs-addons": { baseFilename: "babylonjs.addons" },
    "babylonjs-smart-filters": { baseFilename: "babylonjs.smartFilters" },
};

/**
 * Editor packages that the Babylon.js CDN hosts as standalone, self-contained scripts.
 *
 * A UMD/global build has no module loader, so a dynamic `import()` of one of these cannot be
 * resolved the way an ES module bundler would. Instead of failing, such an import is rewritten to a
 * helper that returns the browser global when the editor script is already present, and otherwise
 * injects it from the CDN on demand. That keeps a single source form — `await import("node-editor/nodeEditor")` —
 * working for ES module consumers (who get the editor bundled) and for UMD consumers (who get it from the CDN).
 *
 * The global name for these packages must be a bare identifier (not a dotted path such as
 * `BABYLON.NodeEditor`) because the helper looks it up on the global object by name.
 */
const lazyLoadableEditorPackages = ["gui-editor", "node-editor", "node-geometry-editor", "node-render-graph-editor", "node-particle-editor"];

/** Maps every module ID (UMD and public ES6) of a lazily loadable editor to its CDN-relative script path. */
const lazyLoadableEditorCdnPaths = Object.fromEntries(
    lazyLoadableEditorPackages.flatMap((devName) => {
        const umdId = devNameToUMDId[devName];
        // e.g. "babylon.nodeEditor" -> "nodeEditor/babylon.nodeEditor.js"
        const baseFilename = umdPackageMeta[umdId].baseFilename;
        const cdnPath = `${baseFilename.replace(/^babylon\./, "")}/${baseFilename}.js`;
        return [
            [umdId, cdnPath],
            [devNameToES6Id[devName], cdnPath],
        ];
    })
);

// ---------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------

/**
 * Sub-path namespace resolution for dev package imports, mirroring the
 * `namespace` mapping in `@dev/build-tools/src/packageMapping.ts`.
 *
 * Some Babylon dev packages expose different browser globals depending on
 * the sub-path imported.  For example `loaders/glTF/2.0/someModule` maps
 * to `BABYLON.GLTF2` rather than `BABYLON`. Rollup needs explicit logic here
 * because globals are resolved per external module id.
 *
 * @param {string} source  Full import specifier (e.g. "loaders/glTF/2.0/glTFLoaderExtensionRegistry").
 * @param {string} pkg     Leading package segment (e.g. "loaders").
 * @returns {string|null}  The browser global path if it differs from the default, or null.
 */
function resolveSubPathNamespace(source, pkg) {
    const normalized = source.replaceAll("\\", "/");

    if (pkg === "core") {
        if (
            normalized.includes("/Debug/axesViewer") ||
            normalized.includes("/Debug/boneAxesViewer") ||
            normalized.includes("/Debug/physicsViewer") ||
            normalized.includes("/Debug/skeletonViewer")
        ) {
            return "BABYLON.Debug";
        }
        return null; // default "BABYLON"
    }

    if (pkg === "loaders") {
        if (normalized.includes("/glTF/1.0")) {
            return "BABYLON.GLTF1";
        } else if (normalized.includes("/glTF/2.0/Extensions")) {
            return "BABYLON.GLTF2.Loader.Extensions";
        } else if (normalized.includes("/glTF/2.0/glTFLoaderInterfaces")) {
            return "BABYLON.GLTF2.Loader";
        } else if (normalized.includes("/glTF/2.0")) {
            return "BABYLON.GLTF2";
        }
        return null; // default "BABYLON"
    }

    return null;
}

function resolveSubPathExternalId(source, pkg, externalId, externalPackageType) {
    if (externalPackageType !== "es6") {
        return null;
    }

    const normalized = source.replaceAll("\\", "/");

    if (pkg === "core") {
        if (normalized.includes("/Debug/")) {
            return `${externalId}/Debug/index.js`;
        }
        return null;
    }

    if (pkg === "loaders") {
        if (normalized.includes("/glTF/1.0")) {
            return `${externalId}/glTF/1.0/index.js`;
        } else if (normalized.includes("/glTF/2.0/Extensions")) {
            return `${externalId}/glTF/2.0/Extensions/index.js`;
        } else if (normalized.includes("/glTF/2.0")) {
            return `${externalId}/glTF/2.0/index.js`;
        }
    }

    return null;
}

/**
 * Rollup plugin that intercepts imports from Babylon.js dev packages and marks
 * them as external, rewriting to their UMD module IDs.
 *
 * Packages listed in excludePackages are NOT externalized – they will be
 * bundled (this is the package being built).
 *
 * When a sub-path import resolves to a different browser global (e.g.
 * `loaders/glTF/2.0/…` → `BABYLON.GLTF2`), the plugin registers the
 * corresponding global so the UMD output receives the correct namespace.
 * ES6-mode builds use resolvable package subpaths when possible; classic UMD
 * builds fall back to synthetic external IDs such as
 * `babylonjs-loaders::BABYLON.GLTF2`.
 *
 * @param {string[]} excludePackages Dev package names to bundle rather than externalize.
 * @param {object} [opts]
 * @param {boolean} [opts.bundleGltf2Interface]
 *   When true, do NOT externalize `babylonjs-gltf2interface` — let the alias
 *   plugin redirect it to the JS stub at packages/public/glTF2Interface/
 *   babylonjs-gltf2interface.stub.ts so its const-enum values are bundled as
 *   real runtime values.  Required for fast-rebuild paths (esbuild) that
 *   cannot inline TS const enums.  In production builds this stays false so
 *   the UMD output continues to reference `BABYLON.GLTF2`.
 */
export function babylonUMDExternalsPlugin(excludePackages = [], opts = {}) {
    const { bundleGltf2Interface = false, externalPackageType = "umd" } = opts;
    const devNameToExternalId = externalPackageType === "es6" ? devNameToES6Id : devNameToUMDId;
    /** Extra globals discovered via sub-path namespace resolution. */
    const extraGlobals = {};

    return {
        name: "babylon-umd-externals",
        resolveId(source) {
            // gltf2interface — externalize by default (production), or fall
            // through to the alias plugin (dev) so the stub is bundled.
            if (source.includes("babylonjs-gltf2interface")) {
                if (bundleGltf2Interface) {
                    return null;
                }
                return { id: "babylonjs-gltf2interface", external: true };
            }
            // Extract the leading package name segment (e.g. "core" from "core/Legacy/legacy")
            const pkg = source.split("/")[0];
            if (excludePackages.includes(pkg)) {
                return null; // let alias / node resolution handle it
            }
            // Private packages are always bundled, never externalized.
            if (privatePackages.includes(pkg)) {
                return null;
            }
            const externalId = devNameToExternalId[pkg];
            if (externalId) {
                // Check if this sub-path needs a different browser global.
                const subNs = resolveSubPathNamespace(source, pkg);
                if (subNs) {
                    const subPathExternalId = resolveSubPathExternalId(source, pkg, externalId, externalPackageType);
                    if (subPathExternalId) {
                        extraGlobals[subPathExternalId] = subNs;
                        return { id: subPathExternalId, external: true };
                    }
                    // Use a synthetic external ID that encodes the target global.
                    // The `::` separator is not valid in package names, so it won't
                    // collide with real UMD IDs.
                    const syntheticId = `${externalId}::${subNs}`;
                    extraGlobals[syntheticId] = subNs;
                    return { id: syntheticId, external: true };
                }
                return { id: externalId, external: true };
            }
            return null;
        },

        /** Expose discovered extra globals so the output config can include them. */
        get globals() {
            return extraGlobals;
        },
    };
}

/**
 * Rollup plugin that stubs optional peer dependencies (e.g. draco3dgltf) that
 * are not installed in the dev workspace.  Without this, rollup externalizes
 * the import and the UMD wrapper tries to read `global.draco3dgltf` — the
 * factory receives `undefined`, and property access on it throws at runtime.
 *
 * The plugin erases import statements at transform time so the module is never
 * seen by rollup's external resolution.  The consuming code already uses
 * `declare let` for the global and guards with `typeof X !== "undefined"`,
 * falling back to loading the decoder from a CDN URL.
 */
function stubOptionalPeerDepsPlugin() {
    const optionals = ["draco3dgltf"];
    const q = optionals.map((p) => p.replace(".", "\\.")).join("|");
    // Erase ALL import forms — type-only, named, star, default, side-effect.
    // Unlike the devHost Vite plugin, we do NOT create `const X = undefined`
    // stubs because rollup would rename them (e.g. `DracoDecoderModule$1`),
    // breaking worker functions that are stringified via `.toString()` and
    // expect the original global name.  The consuming code already uses
    // `declare let` for the global and guards with `typeof X !== "undefined"`.
    const importRe = new RegExp(
        `import\\s+(?:` +
            `type\\s+\\{[^}]*\\}|` + // import type { … }
            `\\{[^}]*\\}|` + // import { … }
            `(?:type\\s+)?\\*\\s+as\\s+\\w+|` + // import * as ns / import type * as ns
            `(?:type\\s+)?\\w+|` + // import Default / import type Default
            `` + // (empty — side-effect)
            `)\\s*from\\s+['"](?:${q})['"];?|` +
            `import\\s+['"](?:${q})['"];?`, // import "pkg"
        "g"
    );

    return {
        name: "stub-optional-peer-deps",
        transform(code, id) {
            if (!/\.[tj]sx?$/.test(id)) return null;
            if (!optionals.some((p) => code.includes(`"${p}"`) || code.includes(`'${p}'`))) return null;

            const newCode = code.replace(importRe, "");
            return newCode !== code ? { code: newCode, map: null } : null;
        },
    };
}

/**
 * Rollup renderChunk plugin that replaces any dynamic `import("umdId")` calls
 * that survive inlineDynamicImports (i.e. imports of external packages) with
 * `Promise.resolve(GLOBAL)` so the output remains ES5/ES6-compatible.
 *
 * This is needed because Rollup cannot inline dynamic imports of external
 * modules — it leaves `import("babylonjs")` etc. in the UMD output, which is
 * ES2020 syntax that fails the `es-check es6` gate.
 *
 * It also neutralizes any *remaining* dynamic import of a non-literal (variable)
 * specifier — e.g. an optional, lazily-loaded peer dependency such as the
 * HTML-in-Canvas polyfill. A UMD/global build has no module loader to resolve a
 * bare specifier, and a literal `import(...)` is ES2020 syntax that the
 * `es-check es6` gate rejects. Such calls are swapped for a helper that returns a
 * rejected promise; callers already guard with try/catch and fall back (e.g. by
 * accepting an explicitly-provided module).
 *
 * Editor packages listed in `lazyLoadableEditorCdnPaths` are the exception: they are hosted on the
 * CDN as standalone scripts, so their dynamic imports become a helper that loads them on demand
 * rather than requiring the consumer to have preloaded the corresponding global.
 */
function rewriteDynamicExternalImportsPlugin(production = false) {
    const dynamicImportHelperName = "_BabylonUMDDynamicImportUnsupported";
    const dynamicImportHelper =
        `function ${dynamicImportHelperName}(){` +
        `return Promise.reject(new Error("Dynamic import of a module specifier is not supported in the UMD/global Babylon build; use the ES module build or provide the module explicitly."));` +
        `}\n`;

    const lazyLoadHelperName = "_BabylonUMDLoadEditorAsync";
    // In-flight loads are cached by CDN path so that concurrent imports of the same editor share a single
    // script injection instead of racing. The cache entry is cleared on failure so a later attempt can retry.
    const lazyLoadHelper =
        `function ${lazyLoadHelperName}(globalName,cdnPath){` +
        `var g=typeof globalThis!=="undefined"?globalThis:typeof window!=="undefined"?window:{};` +
        `if(typeof g[globalName]!=="undefined"){return Promise.resolve(g[globalName]);}` +
        `var pending=${lazyLoadHelperName}._pending||(${lazyLoadHelperName}._pending={});` +
        `if(pending[cdnPath]){return pending[cdnPath];}` +
        `var tools=g.BABYLON&&g.BABYLON.Tools;` +
        `if(!tools){return Promise.reject(new Error("Cannot load "+globalName+": the Babylon.js core UMD bundle must be loaded first."));}` +
        // eslint-disable-next-line github/no-then
        `pending[cdnPath]=tools.LoadBabylonScriptAsync(tools._DefaultCdnUrl+"/"+cdnPath).then(function(){` +
        `if(typeof g[globalName]==="undefined"){throw new Error("Loading "+cdnPath+" did not define the expected global "+globalName+".");}` +
        `return g[globalName];` +
        `}).catch(function(e){delete pending[cdnPath];throw e;});` +
        `return pending[cdnPath];` +
        `}\n`;

    return {
        name: "rewrite-dynamic-external-imports",
        renderChunk(code) {
            let result = code;
            let usesLazyLoadHelper = false;
            result = result.replace(/require\((['"])@fortawesome\/fontawesome-svg-core\/package\.json\1\)/g, `({ version: ${JSON.stringify(fontAwesomeSvgCoreVersion)} })`);
            // Replace process.env.NODE_ENV so React (and other libs) don't
            // reference the Node.js `process` global in browsers.
            // Use "development" in dev builds so React DevTools doesn't complain
            // about dead code elimination; use "production" in prod builds.
            const nodeEnv = production ? '"production"' : '"development"';
            result = result.replaceAll("process.env.NODE_ENV", nodeEnv);
            for (const [moduleId, globalVar] of [...Object.entries(umdGlobals), ...Object.entries(es6Globals)]) {
                // Match import("moduleId") or import('moduleId') — dynamic import of an external.
                const re = new RegExp(`import\\((['"])${moduleId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1\\)`, "g");
                const cdnPath = lazyLoadableEditorCdnPaths[moduleId];
                const replacement = cdnPath ? `${lazyLoadHelperName}(${JSON.stringify(globalVar)},${JSON.stringify(cdnPath)})` : `Promise.resolve(${globalVar})`;
                const rewritten = result.replace(re, replacement);
                if (cdnPath && rewritten !== result) {
                    usesLazyLoadHelper = true;
                }
                result = rewritten;
            }
            // Any dynamic import still present at this point has a variable specifier (string-literal
            // external imports were rewritten above; internal ones were inlined by Rollup). The UMD/global
            // build cannot resolve it, so swap the call for the rejecting helper to keep the output es6-clean.
            if (/(?<![.\w])import\s*\(/.test(result)) {
                result = result.replace(/(?<![.\w])import\s*\(/g, `${dynamicImportHelperName}(`);
                result = dynamicImportHelper + result;
            }
            if (usesLazyLoadHelper) {
                result = lazyLoadHelper + result;
            }
            return result !== code ? { code: result, map: null } : null;
        },
    };
}

/**
 * Fallback plugin that transpiles TypeScript files that @rollup/plugin-typescript
 * cannot compile because they are outside the tsconfig rootDir (e.g. aliased
 * sources from other packages in the monorepo).
 *
 * Uses ts.transpileModule for single-file transpilation without type checking.
 */
function transpileExternalTsPlugin() {
    // Import typescript lazily so the plugin doesn't error in pure-JS contexts.
    let ts;
    return {
        name: "transpile-external-ts",
        async transform(code, id) {
            // Only handle .ts/.tsx files.
            if (!id.endsWith(".ts") && !id.endsWith(".tsx")) return null;
            // Skip files inside this package's own src (handled by @rollup/plugin-typescript).
            if (id.startsWith(resolve("src"))) return null;
            if (!ts) {
                ts = (await import("typescript")).default;
            }
            const isTsx = id.endsWith(".tsx");
            const result = ts.transpileModule(code, {
                fileName: id,
                compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    target: ts.ScriptTarget.ES2020,
                    jsx: isTsx ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
                    esModuleInterop: true,
                    allowSyntheticDefaultImports: true,
                    // The codebase uses TC39 Stage 3 decorators (experimentalDecorators is off),
                    // so leave experimentalDecorators unset here and keep assignment (not define)
                    // class-field semantics so decorated fields match the rest of the build.
                    useDefineForClassFields: false,
                    sourceMap: true,
                    inlineSources: true,
                },
            });
            return { code: result.outputText, map: result.sourceMapText || null };
        },
    };
}

/**
 * Rollup plugin that uses esbuild for fast TypeScript transpilation.
 * Strips types without checking them.  ~10-100x faster than
 * @rollup/plugin-typescript.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.sourceMap]  Whether to produce sourcemaps (default true).
 */
function esbuildTranspilePlugin(opts = {}) {
    const { sourceMap = true } = opts;
    return {
        name: "esbuild-transpile",
        async transform(code, id) {
            if (!id.endsWith(".ts") && !id.endsWith(".tsx")) return null;
            const loader = id.endsWith(".tsx") ? "tsx" : "ts";
            const result = await esbuildTransform(code, {
                loader,
                sourcefile: id,
                sourcemap: sourceMap,
                target: "es2020",
                jsx: "automatic",
                format: "esm",
                tsconfigRaw: {
                    compilerOptions: {
                        // TC39 Stage 3 decorators (experimentalDecorators is off across the codebase);
                        // esbuild lowers them natively. useDefineForClassFields:false keeps assignment
                        // (not define) class-field semantics so decorated fields behave as in the main build.
                        useDefineForClassFields: false,
                    },
                },
            });
            return {
                code: result.code,
                map: result.map || null,
            };
        },
    };
}

/**
 * Rollup plugin that copies a built output file to a secondary filename after
 * the bundle is written.
 *
 * @param {string} outputDir  Absolute path to the output directory.
 * @param {(chunkName: string) => string} primaryName  Returns the primary output filename.
 * @param {string[]} chunkNames  Names of all entry chunks to copy.
 */
function copyMinToMaxPlugin(outputDir, primaryName, chunkNames) {
    return {
        name: "copy-min-to-max",
        closeBundle() {
            for (const chunkName of chunkNames) {
                const primary = primaryName(chunkName);
                let secondary;
                if (primary.includes(".min.js")) {
                    // maxMode=false: babylon.gui.min.js  →  babylon.gui.js
                    secondary = primary.replace(/\.min\.js$/, ".js");
                } else {
                    // maxMode=true: babylon.js  →  babylon.max.js
                    secondary = primary.replace(/\.js$/, ".max.js");
                }
                const src = join(outputDir, primary);
                const dst = join(outputDir, secondary);
                if (existsSync(src)) {
                    copyFileSync(src, dst);
                    const srcMap = src + ".map";
                    if (existsSync(srcMap)) {
                        copyFileSync(srcMap, dst + ".map");
                    }
                }
            }
        },
    };
}

/**
 * Creates the terser plugin used for production UMD bundles.
 *
 * `_` is reserved from mangling because the ES5 sibling is produced by down-leveling the minified
 * output with TypeScript. When TypeScript renames a block-scoped `_` it picks `_1`, `_2`, ..., the same
 * `_<n>` namespace it uses for its own temporaries, and it can hand one name to both (e.g. an array and a
 * `for..of` iterator result), which breaks the ES5 bundle at runtime.
 * @returns {import("rollup").Plugin} The terser plugin.
 */
function createTerserPlugin() {
    return terser({
        compress: { passes: 2, dead_code: true },
        mangle: { reserved: ["_"] },
        format: { comments: false },
    });
}

/**
 * Produces the ES5 UMD sibling consumed by Babylon Native.
 *
 * @param {string} outputDir Absolute path to the output directory.
 * @param {(chunkName: string) => string} primaryName Returns the primary output filename.
 * @param {string} chunkName Entry chunk to downlevel.
 */
function generateEs5Plugin(outputDir, primaryName, chunkName) {
    return {
        name: "generate-es5-umd",
        closeBundle() {
            const primary = primaryName(chunkName);
            const es5Name = primary.replace(/(?:\.min)?\.js$/, ".es5.js");
            if (es5Name === primary) {
                throw new Error(`Cannot derive an ES5 filename from ${primary}`);
            }

            const sourcePath = join(outputDir, primary);
            if (!existsSync(sourcePath)) {
                throw new Error(`Cannot generate ${es5Name}: ${sourcePath} does not exist`);
            }

            const source = readFileSync(sourcePath, "utf8");
            writeFileSync(join(outputDir, es5Name), downlevelJavaScriptToEs5(source, sourcePath), "utf8");
        },
    };
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

function camelize(str) {
    return str.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function shouldSuppressRollupWarning(warning) {
    if (warning.code === "CIRCULAR_DEPENDENCY") {
        return true;
    }

    const message = warning.message ?? "";

    if (warning.code === "MODULE_LEVEL_DIRECTIVE" || message.includes("Module level directives cause errors when bundled")) {
        const id = (warning.id ?? warning.loc?.file ?? "").split("\\").join("/");
        const isThirdPartyModule = id.includes("/node_modules/") || message.includes("node_modules/");
        return isThirdPartyModule && (message.includes('"use client"') || message.includes('"use server"'));
    }

    return false;
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Creates a Rollup configuration for a Babylon.js UMD package.
 *
 * @param {object} options
 * @param {string} options.devPackageName      Dev package name (e.g. "core", "gui").
 * @param {string} [options.devPackageAliasPath]
 *   Path to the dev package source/dist to alias; defaults to
 *   ../../../dev/{camelCase(name)}/src relative to process.cwd().
 * @param {"development"|"production"} [options.mode]  Defaults to "development".
 * @param {string} [options.namespace]
 *   UMD global name for this bundle (e.g. "BABYLON.GUI").
 *   Defaults to the value in umdGlobals.
 * @param {string} [options.outputPath]        Output directory; defaults to "./dist".
 * @param {Record<string,string>} [options.alias]  Additional alias entries.
 * @param {string[]} [options.optionalExternalFunctionSkip]
 *   Extra dev package names to bundle (not externalize).
 * @param {boolean} [options.maxMode]
 *   Dev builds produce .max.js; prod builds produce .js (no suffix).
 * @param {boolean} [options.minToMax]
 *   After a production build, copy the output to a second filename
 *   Copies the minified production output to the matching max/dev filename.
 * @param {Record<string,string>} [options.entryPoints]
 *   Named entry points for multi-file packages.
 * @param {string|((chunk:{name:string})=>string)} [options.overrideFilename]
 *   Override the output filename (string) or per-chunk (function).
 * @param {string} [options.es5EntryPoint]
 *   Aggregate entry point that should also emit an `.es5.js` sibling in production builds.
 * @param {boolean} [options.devMode]
 *   When true, uses esbuild for TypeScript transpilation instead of tsc.
 *   ~10x faster builds at the cost of no type checking (types are already
 *   verified by the separate `tsc -b` step).  Defaults to false.
 * @param {boolean} [options.legacyStaticMethods]
 *   When true, static methods of exported classes stay constructible in UMD output, as in the
 *   former ES5 bundles (`new BABYLON.Vector3.Zero()`). Defaults to true, except in es6Mode.
 */
export function commonUMDRollupConfiguration(options) {
    const {
        devPackageName,
        devPackageAliasPath,
        mode = "development",
        namespace,
        outputPath = resolve("./dist"),
        alias: aliasMap = {},
        optionalExternalFunctionSkip = [],
        maxMode = false,
        minToMax = false,
        entryPoints,
        overrideFilename,
        es5EntryPoint,
        devMode = false,
        es6Mode = false,
        legacyStaticMethods = !es6Mode,
    } = options;

    const production = mode === "production";
    const umdId = devNameToUMDId[devPackageName] || devPackageName;
    const meta = umdPackageMeta[umdId] ?? { baseFilename: devPackageName };
    const { baseFilename, isBundle = false } = meta;

    // Global variable name this bundle exports to (e.g. "BABYLON.GUI")
    const outputName = namespace ?? umdGlobals[umdId] ?? devPackageName.toUpperCase();

    // Path to source for the package being built
    const defaultAliasSrc = devPackageAliasPath ?? `../../../dev/${camelize(devPackageName)}/src`;

    // In devMode (esbuild transpilation) const enums from babylonjs-gltf2interface
    // are NOT inlined, so we must bundle a JS stub that provides the runtime values.
    // In production (tsc) the const-enum values are inlined and the package stays
    // externalized to BABYLON.GLTF2 (see babylonUMDExternalsPlugin).
    const bundleGltf2Interface = devMode && !production;
    const gltf2InterfaceStub = resolve(REPO_ROOT, "packages/public/glTF2Interface/babylonjs-gltf2interface.stub.ts");

    const aliasEntries = [
        { find: devPackageName, replacement: resolve(defaultAliasSrc) },
        ...Object.entries(aliasMap).map(([find, replacement]) => ({
            find,
            replacement: resolve(replacement),
        })),
        ...(bundleGltf2Interface ? [{ find: "babylonjs-gltf2interface", replacement: gltf2InterfaceStub }] : []),
    ];

    /**
     * Returns the primary output filename for a given entry chunk name.
     */
    const primaryFilename = (chunkName) => {
        if (typeof overrideFilename === "function") {
            return overrideFilename({ chunk: { name: chunkName } });
        }
        if (typeof overrideFilename === "string") {
            return overrideFilename;
        }
        const base = `${baseFilename}${isBundle ? ".bundle" : ""}`;
        if (maxMode) {
            // Dev: babylon.max.js  |  Prod: babylon.js
            return production ? `${base}.js` : `${base}.max.js`;
        }
        // Dev: babylon.gui.js  |  Prod: babylon.gui.min.js
        return production ? `${base}.min.js` : `${base}.js`;
    };

    const chunkNames = entryPoints ? Object.keys(entryPoints) : [devPackageName];
    if (es5EntryPoint && !chunkNames.includes(es5EntryPoint)) {
        throw new Error(`ES5 entry point "${es5EntryPoint}" is not defined by ${devPackageName}`);
    }

    const externalPackageType = es6Mode ? "es6" : "umd";
    const externalsPlugin = babylonUMDExternalsPlugin([devPackageName, ...optionalExternalFunctionSkip], { bundleGltf2Interface, externalPackageType });

    /**
     * Globals resolver used as Rollup's `output.globals` option.
     * Checks extra sub-path globals first, then falls back to the static map.
     */
    const resolveGlobal = (id) => externalsPlugin.globals[id] ?? umdGlobals[id] ?? es6Globals[id] ?? id;

    // In devMode, use esbuild for fast type-stripping transpilation instead of tsc.
    const useEsbuild = devMode && !production;
    const transpilePlugins = useEsbuild
        ? [esbuildTranspilePlugin({ sourceMap: true })]
        : entryPoints && production
          ? []
          : [
                typescript({
                    tsconfig: "tsconfig.build.json",
                    // Rollup owns the bundle output; do not inherit the standalone tsc emit directory.
                    outDir: undefined,
                    declaration: false,
                    declarationMap: false,
                    sourceMap: true,
                    // Embed source contents in the generated sourcemap so DevTools/playground
                    // can display the original .ts files even when the relative source paths
                    // (which start with `../../../../../../../`) cannot be fetched over HTTP.
                    inlineSources: true,
                    // filterRoot set to the repo root so **/*.ts patterns match files from
                    // any package (including aliased cross-package tool sources).
                    filterRoot: REPO_ROOT,
                    include: ["**/*.ts", "**/*.tsx"],
                }),
                // Fallback: transpile .ts files that are outside the tsconfig rootDir
                // (e.g. aliased tool sources) which @rollup/plugin-typescript skips.
                transpileExternalTsPlugin(),
            ];

    const plugins = [
        stubOptionalPeerDepsPlugin(),
        externalsPlugin,
        aliasPlugin({ entries: aliasEntries }),
        // Rewrite `import * as styles from "*.module.scss"` to a default import
        // before TS/the styles plugin see it (see plugin doc above).
        cssModuleNamespaceInteropPlugin(),
        // Inline SVG/PNG/image assets imported from dist/ files as data URIs.
        url({ include: ["**/*.svg", "**/*.png", "**/*.jpg", "**/*.gif"], limit: Infinity }),
        // Handle SCSS/CSS imports from compiled dist/ files (tool packages).
        // Inject styles into <head> at runtime to match the previous bundler
        // style-loader behavior - the editor UMDs do not have a companion
        // <link> element loading a separate .css file. *.module.scss / *.module.css
        // are CSS Modules whose default export is the class-name map.
        stylesPlugin({ minify: production }),
        ...transpilePlugins,
        nodeResolve({ mainFields: ["browser", "module", "main"], browser: true, extensions: [".ts", ".tsx", ".js", ".jsx"] }),
        commonjs(),
        rewriteDynamicExternalImportsPlugin(production),
        ...(production ? [createTerserPlugin()] : []),
        ...(minToMax && production ? [copyMinToMaxPlugin(resolve(outputPath), primaryFilename, chunkNames)] : []),
        ...(es5EntryPoint && production ? [generateEs5Plugin(resolve(outputPath), primaryFilename, es5EntryPoint)] : []),
        ...(legacyStaticMethods ? [legacyStaticMethodsPlugin()] : []),
    ];

    /**
     * Builds a single Rollup config object for one entry point.
     * UMD format does not support code-splitting (multiple inputs), so we emit
     * one config per entry and return an array when entryPoints is provided.
     */
    // Rewrite sourcemap source paths so debuggers can resolve them back to disk
    // for breakpoint binding. Sources outside the repo (rare, e.g. some tslib
    // re-exports) fall through to an absolute file:// URL.
    //
    // NOTE: When Rollup merges chained source maps from pre-compiled
    // `packages/dev/*/dist/*.js.map` (which use `sources: ['../../src/foo.ts']`),
    // the merged sources can end up as `…/dev/<pkg>/src/foo.ts` — i.e. lacking
    // the `packages/` prefix — depending on how each plugin reports its sources.
    // We pattern-match on `dev/<pkg>/src|dist/...` and `tools/<pkg>/src|dist/...`
    // segments and rebuild a repo-relative path so the final sourcemap stays
    // correct on both local builds and CI.
    const PACKAGE_PATH_RE = /(?:^|[\\/])(dev|tools)[\\/]([^\\/]+)[\\/](src|dist)[\\/](.+)$/;
    const tryRebaseToRepo = (anyPath) => {
        const normalized = anyPath.split("\\").join("/");
        const m = normalized.match(PACKAGE_PATH_RE);
        if (!m) {
            return null;
        }
        return `packages/${m[1]}/${m[2]}/${m[3]}/${m[4]}`;
    };
    const sourcemapPathTransform = (relativePath, sourcemapPath) => {
        const abs = resolve(dirname(sourcemapPath), relativePath);
        const repoRel = relativeFromRepoRoot(abs);
        if (!repoRel.startsWith("..")) {
            return pathToFileURL(resolve(REPO_ROOT, repoRel)).href;
        }
        // Fallback: try to recover a repo-relative path from the package layout
        // baked into the sources (e.g. `…/dev/core/src/X.ts` → `packages/dev/core/src/X.ts`).
        // This handles aliased/cross-package source paths like `core: ../../../dev/core/src`,
        // which would otherwise resolve to a non-existent absolute path outside the repo.
        const recovered = tryRebaseToRepo(abs) ?? tryRebaseToRepo(relativePath);
        if (recovered) {
            return pathToFileURL(resolve(REPO_ROOT, recovered)).href;
        }
        // Use pathToFileURL so Windows paths (drive letter + backslashes)
        // become a valid `file:///C:/...` URL that debuggers can resolve.
        return pathToFileURL(abs).href;
    };

    const makeSingleConfig = (inputFile, chunkName) => ({
        input: inputFile,
        output: {
            file: resolve(outputPath, primaryFilename(chunkName)),
            format: "umd",
            name: outputName,
            globals: resolveGlobal,
            exports: "named",
            sourcemap: true,
            sourcemapPathTransform,
            // extend:true makes Rollup emit `global.BABYLON = global.BABYLON || {}`
            // instead of `global.BABYLON = {}`, so each bundle merges into the shared
            // namespace rather than overwriting the previous bundle's exports.
            extend: true,
            // Inline any dynamic imports so UMD format (which forbids code-splitting) is happy.
            inlineDynamicImports: true,
            freeze: false,
        },
        plugins,
        treeshake: false,
        onwarn(warning, warn) {
            if (shouldSuppressRollupWarning(warning)) return;
            warn(warning);
        },
    });

    if (entryPoints) {
        const sharedTypeScript = production && process.env.ROLLUP_WATCH !== "true" ? createTypeScriptEmitPlugins("tsconfig.build.json") : undefined;
        // Return an array of single-input configs (one per entry).
        // The copyMinToMaxPlugin is only attached to the first config to avoid
        // copying the same files multiple times.
        return Object.entries(entryPoints).map(([chunkName, inputFile], i) => {
            const perEntryExternals = babylonUMDExternalsPlugin([devPackageName, ...optionalExternalFunctionSkip], { bundleGltf2Interface, externalPackageType });
            const perEntryResolveGlobal = (id) => perEntryExternals.globals[id] ?? umdGlobals[id] ?? es6Globals[id] ?? id;
            // Production entries share emit, while watch builds need independent compiler lifecycles.
            const perEntryTranspilePlugins = useEsbuild
                ? transpilePlugins
                : [
                      sharedTypeScript
                          ? sharedTypeScript()
                          : typescript({
                                tsconfig: "tsconfig.build.json",
                                outDir: undefined,
                                declaration: false,
                                declarationMap: false,
                                sourceMap: true,
                                inlineSources: true,
                                filterRoot: REPO_ROOT,
                                include: ["**/*.ts", "**/*.tsx"],
                            }),
                      transpileExternalTsPlugin(),
                  ];
            const perEntryPlugins = [
                perEntryExternals,
                aliasPlugin({ entries: aliasEntries }),
                cssModuleNamespaceInteropPlugin(),
                url({ include: ["**/*.svg", "**/*.png", "**/*.jpg", "**/*.gif"], limit: Infinity }),
                stylesPlugin({ minify: production }),
                ...perEntryTranspilePlugins,
                nodeResolve({ mainFields: ["browser", "module", "main"], browser: true, extensions: [".ts", ".tsx", ".js", ".jsx"] }),
                commonjs(),
                rewriteDynamicExternalImportsPlugin(production),
                ...(production ? [createTerserPlugin()] : []),
                ...(minToMax && production ? [copyMinToMaxPlugin(resolve(outputPath), primaryFilename, [chunkName])] : []),
                ...(es5EntryPoint === chunkName && production ? [generateEs5Plugin(resolve(outputPath), primaryFilename, chunkName)] : []),
                ...(legacyStaticMethods ? [legacyStaticMethodsPlugin()] : []),
            ];
            return {
                input: inputFile,
                output: {
                    file: resolve(outputPath, primaryFilename(chunkName)),
                    format: "umd",
                    name: outputName,
                    globals: perEntryResolveGlobal,
                    exports: "named",
                    sourcemap: true,
                    sourcemapPathTransform,
                    extend: true,
                    // Inline any dynamic imports so UMD format (which forbids code-splitting) is happy.
                    inlineDynamicImports: true,
                    freeze: false,
                },
                plugins: perEntryPlugins,
                treeshake: false,
                onwarn(warning, warn) {
                    if (shouldSuppressRollupWarning(warning)) return;
                    warn(warning);
                },
            };
        });
    }

    return makeSingleConfig("./src/index.ts", devPackageName);
}
