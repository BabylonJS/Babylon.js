import { build } from "esbuild";
import { init, parse } from "es-module-lexer";
import postcss from "postcss";
import postcssModules from "postcss-modules";
import * as sass from "sass";
import { createGzip } from "node:zlib";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const defaultOutputRoot = resolve(repoRoot, "packages/tools/playground/.temp");
const outputRoot = resolveArgument("--outdir", defaultOutputRoot);
const outputDirectory = resolve(outputRoot, "esm");

const bundles = [
    { packageName: "@babylonjs/core", alias: "core", source: "packages/dev/core/dist", file: "babylon.esm.js" },
    { packageName: "@babylonjs/gui", alias: "gui", source: "packages/dev/gui/dist", file: "babylon.gui.esm.js" },
    { packageName: "@babylonjs/loaders", alias: "loaders", source: "packages/dev/loaders/dist", file: "babylonjs.loaders.esm.js" },
    { packageName: "@babylonjs/materials", alias: "materials", source: "packages/dev/materials/dist", file: "babylonjs.materials.esm.js" },
    { packageName: "@babylonjs/serializers", alias: "serializers", source: "packages/dev/serializers/dist", file: "babylonjs.serializers.esm.js" },
    { packageName: "@babylonjs/post-processes", alias: "post-processes", source: "packages/dev/postProcesses/dist", file: "babylonjs.postProcess.esm.js" },
    {
        packageName: "@babylonjs/procedural-textures",
        alias: "procedural-textures",
        source: "packages/dev/proceduralTextures/dist",
        file: "babylonjs.proceduralTextures.esm.js",
    },
    { packageName: "@babylonjs/addons", alias: "addons", source: "packages/dev/addons/dist", file: "babylonjs.addons.esm.js" },
    {
        packageName: "@babylonjs/inspector",
        alias: "inspector",
        source: "packages/dev/inspector-v2/dist",
        file: "babylon.inspector-v2.esm.js",
        publicEntries: ["index.js"],
    },
];

function resolveArgument(name, fallback) {
    const index = process.argv.indexOf(name);
    if (index === -1) {
        return fallback;
    }
    const value = process.argv[index + 1];
    if (!value) {
        throw new Error(`${name} requires a path.`);
    }
    return resolve(process.cwd(), value);
}

async function listJavaScriptFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await listJavaScriptFiles(path)));
        } else if (entry.name.endsWith(".js")) {
            files.push(path);
        }
    }
    return files.sort();
}

function moduleSpecifier(fromDirectory, file) {
    const path = relative(fromDirectory, file).split(sep).join("/");
    return path.startsWith(".") ? path : `./${path}`;
}

async function resolveModuleFile(fromFile, specifier) {
    let target;
    if (specifier.startsWith(".")) {
        target = resolve(dirname(fromFile), specifier);
    } else {
        const dependency = bundles.find(
            (candidate) =>
                specifier === candidate.alias ||
                specifier.startsWith(`${candidate.alias}/`) ||
                specifier === `@dev/${candidate.alias}` ||
                specifier.startsWith(`@dev/${candidate.alias}/`) ||
                specifier === candidate.packageName ||
                specifier.startsWith(`${candidate.packageName}/`)
        );
        if (!dependency) {
            return undefined;
        }
        const packageSubpath = specifier
            .replace(new RegExp(`^(?:@dev/)?${dependency.alias}(?:/|$)`), "")
            .replace(new RegExp(`^${dependency.packageName.replace("/", "\\/")}(?:/|$)`), "");
        target = resolve(repoRoot, dependency.source, packageSubpath || "index");
    }

    for (const candidate of [target, `${target}.js`, resolve(target, "index.js")]) {
        if ((await stat(candidate).catch(() => undefined))?.isFile()) {
            return candidate;
        }
    }
    return undefined;
}

async function readModuleExports(file, cache) {
    const cached = cache.get(file);
    if (cached) {
        return cached;
    }

    const result = new Map();
    cache.set(file, result);
    const source = await readFile(file, "utf8");
    const [imports, exports] = parse(source);

    for (const exported of exports) {
        result.set(exported.n, file);
    }

    for (const imported of imports) {
        if (!imported.n || !source.slice(imported.ss, imported.se).match(/^export\s+\*\s+from\b/)) {
            continue;
        }
        const targetFile = await resolveModuleFile(file, imported.n);
        if (!targetFile) {
            continue;
        }
        const nested = await readModuleExports(targetFile, cache);
        for (const [name, origin] of nested) {
            if (name !== "default" && !result.has(name)) {
                result.set(name, origin);
            }
        }
    }

    return result;
}

async function createEntry(bundle) {
    const sourceDirectory = resolve(repoRoot, bundle.source);
    const sourceStats = await stat(sourceDirectory).catch(() => undefined);
    if (!sourceStats?.isDirectory()) {
        throw new Error(`Missing ${bundle.source}. Run 'npm run build:dev' before building Playground ESM bundles.`);
    }

    const publicFiles = bundle.publicEntries?.map((entry) => resolve(sourceDirectory, entry)) ?? (await listJavaScriptFiles(sourceDirectory));
    const exportCache = new Map();
    const exportsByName = new Map();
    for (const file of publicFiles) {
        const moduleExports = await readModuleExports(file, exportCache);
        for (const name of moduleExports.keys()) {
            if (!exportsByName.has(name)) {
                exportsByName.set(name, file);
            }
        }
    }

    const exportsByOrigin = new Map();
    for (const [name, origin] of exportsByName) {
        const names = exportsByOrigin.get(origin) ?? [];
        names.push(name);
        exportsByOrigin.set(origin, names);
    }

    const lines = publicFiles.map((file) => `import ${JSON.stringify(moduleSpecifier(sourceDirectory, file))};`);
    for (const [origin, names] of exportsByOrigin) {
        const defaultExport = names.includes("default");
        const namedExports = names.filter((name) => name !== "default").sort();
        if (namedExports.length) {
            lines.push(`export { ${namedExports.join(", ")} } from ${JSON.stringify(moduleSpecifier(sourceDirectory, origin))};`);
        }
        if (defaultExport) {
            lines.push(`export { default } from ${JSON.stringify(moduleSpecifier(sourceDirectory, origin))};`);
        }
    }

    return { contents: lines.join("\n"), resolveDir: sourceDirectory, expectedExports: [...exportsByName.keys()].sort(), publicFiles };
}

function createFrameworkExternalPlugin(bundle) {
    return {
        name: "playground-framework-externals",
        setup(buildContext) {
            buildContext.onResolve({ filter: /^[^./].*/ }, async (args) => {
                const dependency = bundles.find(
                    (candidate) =>
                        args.path === candidate.alias ||
                        args.path.startsWith(`${candidate.alias}/`) ||
                        args.path === `@dev/${candidate.alias}` ||
                        args.path.startsWith(`@dev/${candidate.alias}/`) ||
                        args.path === candidate.packageName ||
                        args.path.startsWith(`${candidate.packageName}/`)
                );
                if (!dependency) {
                    return undefined;
                }
                if (dependency !== bundle) {
                    return { path: `./${dependency.file}`, external: true };
                }
                const path = await resolveModuleFile(resolve(repoRoot, bundle.source, "index.js"), args.path);
                return path ? { path } : undefined;
            });
        },
    };
}

function createStylePlugin() {
    const namespaceStyleImport = /\bimport\s+\*\s+as\s+(\w+)\s+from\s+(["'][^"']+\.module\.(?:scss|css|less|sass)["'])/g;
    return {
        name: "playground-inline-styles",
        setup(buildContext) {
            buildContext.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
                const contents = await readFile(args.path, "utf8");
                const transformed = contents.replace(namespaceStyleImport, (_match, name, path) => `import ${name} from ${path}`);
                const extension = args.path.split(".").pop();
                const loader = extension === "tsx" ? "tsx" : extension === "ts" ? "ts" : extension === "jsx" ? "jsx" : "js";
                return { contents: transformed, loader };
            });
            buildContext.onLoad({ filter: /\.(?:css|s[ac]ss)$/ }, async (args) => {
                const sourceCss = args.path.endsWith(".css") ? await readFile(args.path, "utf8") : sass.compile(args.path, { style: "compressed" }).css;
                let classes = {};
                const result = await postcss(
                    args.path.includes(".module.")
                        ? [
                              postcssModules({
                                  generateScopedName: "[name]_[local]_[hash:base64:5]",
                                  getJSON(_filename, json) {
                                      classes = json;
                                  },
                              }),
                          ]
                        : []
                ).process(sourceCss, { from: args.path });
                return {
                    contents: [
                        `const css = ${JSON.stringify(result.css)};`,
                        "if (typeof document !== 'undefined') {",
                        "  const style = document.createElement('style');",
                        "  style.textContent = css;",
                        "  document.head.appendChild(style);",
                        "}",
                        `export default ${JSON.stringify(classes)};`,
                    ].join("\n"),
                    loader: "js",
                };
            });
        },
    };
}

async function gzipSize(path) {
    let bytes = 0;
    const sink = new WritableStream({
        write(chunk) {
            bytes += chunk.byteLength;
        },
    });
    await pipeline(createReadStream(path), createGzip({ level: 9 }), sink);
    return bytes;
}

function formatBytes(bytes) {
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

await init;
await mkdir(outputDirectory, { recursive: true });
const startedAt = performance.now();
const summary = [];

for (const bundle of bundles) {
    const entry = await createEntry(bundle);
    const outfile = resolve(outputDirectory, bundle.file);
    const result = await build({
        stdin: {
            contents: entry.contents,
            resolveDir: entry.resolveDir,
            sourcefile: `${bundle.alias}-bundle-entry.js`,
            loader: "js",
        },
        absWorkingDir: repoRoot,
        outfile,
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        minify: true,
        treeShaking: false,
        ignoreAnnotations: true,
        legalComments: "none",
        metafile: true,
        plugins: [createFrameworkExternalPlugin(bundle), createStylePlugin()],
        loader: {
            ".gif": "dataurl",
            ".jpg": "dataurl",
            ".jpeg": "dataurl",
            ".png": "dataurl",
            ".svg": "dataurl",
            ".ttf": "dataurl",
            ".woff": "dataurl",
            ".woff2": "dataurl",
        },
        logLevel: "warning",
    });

    const outputSource = await readFile(outfile, "utf8");
    const [, outputExports] = parse(outputSource);
    const actualExports = new Set(outputExports.map((entry) => entry.n));
    const missingExports = entry.expectedExports.filter((name) => !actualExports.has(name));
    if (missingExports.length) {
        throw new Error(`${bundle.packageName} is missing ${missingExports.length} deep-import exports in ${bundle.file}:\n${missingExports.join("\n")}`);
    }

    const includedInputs = new Set(Object.keys(result.metafile.inputs).map((input) => resolve(repoRoot, input)));
    const missingSideEffects = entry.publicFiles.filter((file) => !includedInputs.has(file));
    if (missingSideEffects.length) {
        throw new Error(
            `${bundle.packageName} omitted ${missingSideEffects.length} public modules, so side-effect deep imports are not covered:\n${missingSideEffects
                .map((file) => relative(entry.resolveDir, file))
                .join("\n")}`
        );
    }

    const bytes = (await stat(outfile)).size;
    const gzipBytes = await gzipSize(outfile);
    summary.push({
        packageName: bundle.packageName,
        file: bundle.file,
        bytes,
        gzipBytes,
        exports: actualExports.size,
        publicModules: entry.publicFiles.length,
        exportGaps: missingExports.length,
        sideEffectGaps: missingSideEffects.length,
    });
    console.log(`${bundle.packageName.padEnd(32)} ${formatBytes(bytes).padStart(9)} raw  ${formatBytes(gzipBytes).padStart(9)} gzip`);
}

const durationSeconds = (performance.now() - startedAt) / 1000;
await writeFile(
    resolve(outputDirectory, "manifest.json"),
    JSON.stringify(
        {
            generatedAt: new Date().toISOString(),
            durationSeconds,
            requestCount: bundles.length,
            bundles: summary,
        },
        undefined,
        2
    ) + "\n"
);

console.log(`Built ${summary.length} ESM bundles in ${durationSeconds.toFixed(1)}s at ${outputDirectory}`);
