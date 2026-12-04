import { build } from "esbuild";
import { parse as parseModule } from "acorn";
import postcss from "postcss";
import postcssModules from "postcss-modules";
import * as sass from "sass";
import { createHash } from "node:crypto";
import { createGzip } from "node:zlib";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const defaultOutputRoot = resolve(repoRoot, "packages/tools/playground/.temp");
const outputRoot = resolveArgument("--outdir", defaultOutputRoot);
const outputDirectory = resolve(outputRoot, "esm");

const bundles = [
    { packageName: "@babylonjs/core", alias: "core", source: "packages/dev/core/src", dist: "packages/dev/core/dist", file: "babylon.esm.js" },
    { packageName: "@babylonjs/gui", alias: "gui", source: "packages/dev/gui/src", dist: "packages/dev/gui/dist", file: "babylon.gui.esm.js" },
    {
        packageName: "@babylonjs/loaders",
        alias: "loaders",
        source: "packages/dev/loaders/src",
        dist: "packages/dev/loaders/dist",
        file: "babylonjs.loaders.esm.js",
    },
    {
        packageName: "@babylonjs/materials",
        alias: "materials",
        source: "packages/dev/materials/src",
        dist: "packages/dev/materials/dist",
        file: "babylonjs.materials.esm.js",
    },
    {
        packageName: "@babylonjs/serializers",
        alias: "serializers",
        source: "packages/dev/serializers/src",
        dist: "packages/dev/serializers/dist",
        file: "babylonjs.serializers.esm.js",
    },
    {
        packageName: "@babylonjs/post-processes",
        alias: "post-processes",
        source: "packages/dev/postProcesses/src",
        dist: "packages/dev/postProcesses/dist",
        file: "babylonjs.postProcess.esm.js",
    },
    {
        packageName: "@babylonjs/procedural-textures",
        alias: "procedural-textures",
        source: "packages/dev/proceduralTextures/src",
        dist: "packages/dev/proceduralTextures/dist",
        file: "babylonjs.proceduralTextures.esm.js",
    },
    { packageName: "@babylonjs/addons", alias: "addons", source: "packages/dev/addons/src", dist: "packages/dev/addons/dist", file: "babylonjs.addons.esm.js" },
    {
        packageName: "@babylonjs/inspector",
        alias: "inspector",
        source: "packages/dev/inspector-v2/src",
        dist: "packages/dev/inspector-v2/dist",
        file: "babylon.inspector-v2.esm.js",
        publicEntries: ["index.js"],
        supportedExports: [
            { module: "inspector.js", names: ["ShowInspector"] },
            { module: "inspectable.js", names: ["StartInspectable"] },
            { module: "legacy/debugLayer.js", names: ["AttachDebugLayer", "DetachDebugLayer"] },
            { module: "legacy/inspector.js", names: ["ConvertOptions", "Inspector"] },
        ],
    },
];

const workspacePackages = [
    ...bundles,
    { alias: "shared-ui-components", packageName: "@dev/shared-ui-components", dist: "packages/dev/sharedUiComponents/dist" },
    { alias: "node-editor", packageName: "@tools/node-editor", dist: "packages/tools/nodeEditor/dist" },
    { alias: "node-geometry-editor", packageName: "@tools/node-geometry-editor", dist: "packages/tools/nodeGeometryEditor/dist" },
    { alias: "node-render-graph-editor", packageName: "@tools/node-render-graph-editor", dist: "packages/tools/nodeRenderGraphEditor/dist" },
    { alias: "node-particle-editor", packageName: "@tools/node-particle-editor", dist: "packages/tools/nodeParticleEditor/dist" },
    { alias: "gui-editor", packageName: "@tools/gui-editor", dist: "packages/tools/guiEditor/dist" },
    { alias: "mcp-server-core", packageName: "@tools/mcp-server-core", dist: "packages/tools/mcp-server-core/dist" },
    { alias: "nge-mcp-common", packageName: "@tools/nge-mcp-common", dist: "packages/tools/ngeMcpCommon/dist" },
    { alias: "snippet-loader", packageName: "@tools/snippet-loader", dist: "packages/tools/snippetLoader/dist" },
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

function resolveExtraPublicModules(packageName) {
    const prefix = `${packageName}=`;
    return process.argv
        .flatMap((argument, index) => (argument === "--extra-public-module" ? [process.argv[index + 1]] : []))
        .filter((argument) => argument?.startsWith(prefix))
        .map((argument) => resolve(process.cwd(), argument.slice(prefix.length)));
}

async function listFiles(directory, predicate) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await listFiles(path, predicate)));
        } else if (predicate(entry.name)) {
            files.push(path);
        }
    }
    return files.sort();
}

async function listCurrentCompiledFiles(bundle) {
    const sourceDirectory = resolve(repoRoot, bundle.source);
    const distDirectory = resolve(repoRoot, bundle.dist);
    const sourceFiles = await listFiles(sourceDirectory, (name) => /\.(?:ts|tsx|js|jsx)$/.test(name) && !/\.(?:d|test|spec)\.(?:ts|tsx|js|jsx)$/.test(name));
    const compiledFiles = [];
    const missingFiles = [];

    for (const sourceFile of sourceFiles) {
        const compiledFile = resolve(distDirectory, `${relative(sourceDirectory, sourceFile).replace(/\.(?:ts|tsx|jsx)$/, "")}.js`);
        if ((await stat(compiledFile).catch(() => undefined))?.isFile()) {
            compiledFiles.push(compiledFile);
        } else {
            missingFiles.push(relative(sourceDirectory, sourceFile));
        }
    }

    if (missingFiles.length) {
        throw new Error(
            `${bundle.packageName} is missing ${missingFiles.length} compiled modules. Run 'npm run build:dev' before building Playground ESM bundles:\n${missingFiles.join("\n")}`
        );
    }
    return compiledFiles.sort();
}

function moduleSpecifier(fromDirectory, file) {
    const path = relative(fromDirectory, file).split(sep).join("/");
    return path.startsWith(".") ? path : `./${path}`;
}

function publicSubpath(distDirectory, file) {
    const path = relative(distDirectory, file).split(sep).join("/").replace(/\.js$/, "");
    return path === "index" ? "." : path;
}

function indexSubpathAlias(subpath) {
    return subpath.endsWith("/index") ? subpath.slice(0, -"/index".length) : undefined;
}

function syntaxExportName(name) {
    return /^[$A-Z_a-z][$\w]*$/.test(name) ? name : JSON.stringify(name);
}

function namespaceExportName(packageName, modulePath) {
    const suffix = modulePath.replace(/[^A-Za-z0-9_$]+/g, "_") || "root";
    const hash = createHash("sha256").update(`${packageName}:${modulePath}`).digest("hex").slice(0, 8);
    return `__namespace_${suffix}_${hash}`;
}

function bindingAlias(name, binding, distDirectory) {
    const originPath = relative(distDirectory, binding.origin).split(sep).join("/");
    const suffix = originPath.replace(/\.js$/, "").replace(/[^A-Za-z0-9_$]+/g, "_");
    const identity = binding.identityName === name ? originPath : `${originPath}:${binding.identityName}`;
    const hash = createHash("sha256").update(identity).digest("hex").slice(0, 8);
    return `${name}__${suffix}_${hash}`;
}

function bindingKey(binding) {
    return `${binding.origin}\0${binding.identityName}`;
}

function bindingsAreEqual(left, right) {
    return left.origin === right.origin && left.identityName === right.identityName;
}

function exportMapsAreEqual(left, right) {
    if (left.size !== right.size) {
        return false;
    }
    for (const [name, leftBinding] of left) {
        const rightBinding = right.get(name);
        if (!rightBinding || !bindingsAreEqual(leftBinding, rightBinding)) {
            return false;
        }
    }
    return true;
}

function setsAreEqual(left, right) {
    return left.size === right.size && [...left].every((value) => right.has(value));
}

function visitSyntax(node, visitor) {
    if (!node || typeof node !== "object") {
        return;
    }
    visitor(node);
    for (const [key, value] of Object.entries(node)) {
        if (key === "start" || key === "end") {
            continue;
        }
        if (Array.isArray(value)) {
            for (const child of value) {
                visitSyntax(child, visitor);
            }
        } else {
            visitSyntax(value, visitor);
        }
    }
}

function syntaxName(node) {
    return node.type === "Identifier" ? node.name : String(node.value);
}

function staticSpecifierValue(node) {
    if (node.type === "Literal" && typeof node.value === "string") {
        return node.value;
    }
    if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
        return node.quasis[0].value.cooked ?? node.quasis[0].value.raw;
    }
    return undefined;
}

function dependencyForSpecifier(bundle, specifier) {
    const dependency = findWorkspacePackage(specifier);
    return dependency && dependency !== bundle && dependency.file ? dependency : undefined;
}

function crossPackageSpecifier(dependency) {
    return `playground-bundle:${dependency.alias}`;
}

function mappedDependencyExport(table, name, bundle, dependency, subpath) {
    const mapped = table?.[name];
    if (!mapped) {
        throw new Error(`${bundle.packageName} imports ${name} from ${dependency.packageName}/${subpath}, but that public export does not exist.`);
    }
    return mapped;
}

function collectNamespaceRequests(source, bundle, entries, requests) {
    const program = parseModule(source, { ecmaVersion: "latest", sourceType: "module" });
    visitSyntax(program, (node) => {
        let specifier;
        let needsNamespace = false;
        if (node.type === "ImportDeclaration") {
            specifier = node.source.value;
            needsNamespace = node.specifiers.some(({ type }) => type === "ImportNamespaceSpecifier");
        } else if (node.type === "ExportAllDeclaration" && node.exported) {
            specifier = node.source.value;
            needsNamespace = true;
        } else if (node.type === "ImportExpression") {
            specifier = staticSpecifierValue(node.source);
            needsNamespace = true;
        }
        if (!needsNamespace || !specifier) {
            return;
        }
        const dependency = dependencyForSpecifier(bundle, specifier);
        if (!dependency) {
            return;
        }
        const entry = entries.get(dependency.packageName);
        const subpath = canonicalDependencySubpath(entry, dependency, specifier);
        const packageRequests = requests.get(dependency.packageName) ?? new Set();
        packageRequests.add(subpath);
        requests.set(dependency.packageName, packageRequests);
    });
}

function rewriteCrossPackageSpecifiers(source, bundle, entries, namespaceExports) {
    const program = parseModule(source, { ecmaVersion: "latest", sourceType: "module" });
    const replacements = [];
    const replace = (node, value) => replacements.push({ start: node.start, end: node.end, value });
    const dependencyDetails = (specifier) => {
        const dependency = dependencyForSpecifier(bundle, specifier);
        if (!dependency) {
            return undefined;
        }
        const entry = entries.get(dependency.packageName);
        const subpath = canonicalDependencySubpath(entry, dependency, specifier);
        const table = entry.subpathExports[subpath];
        if (!table) {
            throw new Error(`${bundle.packageName} imports unknown public subpath ${specifier}.`);
        }
        return { dependency, subpath, table };
    };

    for (const statement of program.body) {
        if (statement.type === "ImportDeclaration") {
            const details = dependencyDetails(statement.source.value);
            if (!details) {
                continue;
            }
            if (!statement.specifiers.length) {
                replace(statement, `import ${JSON.stringify(crossPackageSpecifier(details.dependency))};`);
                continue;
            }
            const specifiers = statement.specifiers.map((specifier) => {
                const mapped =
                    specifier.type === "ImportNamespaceSpecifier"
                        ? namespaceExports.get(details.dependency.packageName).get(details.subpath)
                        : mappedDependencyExport(
                              details.table,
                              specifier.type === "ImportSpecifier" ? syntaxName(specifier.imported) : "default",
                              bundle,
                              details.dependency,
                              details.subpath
                          );
                return `${syntaxExportName(mapped)} as ${specifier.local.name}`;
            });
            replace(statement, `import { ${specifiers.join(", ")} } from ${JSON.stringify(crossPackageSpecifier(details.dependency))};`);
        } else if (statement.type === "ExportNamedDeclaration" && statement.source) {
            const details = dependencyDetails(statement.source.value);
            if (!details) {
                continue;
            }
            const specifiers = statement.specifiers.map((specifier) => {
                const mapped = mappedDependencyExport(details.table, syntaxName(specifier.local), bundle, details.dependency, details.subpath);
                return `${syntaxExportName(mapped)} as ${syntaxExportName(syntaxName(specifier.exported))}`;
            });
            replace(statement, `export { ${specifiers.join(", ")} } from ${JSON.stringify(crossPackageSpecifier(details.dependency))};`);
        } else if (statement.type === "ExportAllDeclaration") {
            const details = dependencyDetails(statement.source.value);
            if (!details) {
                continue;
            }
            if (statement.exported) {
                const mapped = namespaceExports.get(details.dependency.packageName)?.get(details.subpath);
                if (!mapped) {
                    throw new Error(`${bundle.packageName} is missing a namespace export for ${statement.source.value}.`);
                }
                replace(
                    statement,
                    `export { ${syntaxExportName(mapped)} as ${syntaxExportName(syntaxName(statement.exported))} } from ${JSON.stringify(
                        crossPackageSpecifier(details.dependency)
                    )};`
                );
            } else {
                replace(statement.source, JSON.stringify(`playground-star:${details.dependency.alias}:${details.subpath}`));
            }
        }
    }

    visitSyntax(program, (node) => {
        if (node.type !== "ImportExpression") {
            return;
        }
        const specifier = staticSpecifierValue(node.source);
        if (!specifier) {
            return;
        }
        const details = dependencyDetails(specifier);
        if (!details) {
            return;
        }
        const mapped = namespaceExports.get(details.dependency.packageName)?.get(details.subpath);
        if (!mapped) {
            throw new Error(`${bundle.packageName} is missing a namespace export for ${specifier}.`);
        }
        replace(node, `import(${JSON.stringify(crossPackageSpecifier(details.dependency))}).then((module) => module.${mapped})`);
    });

    return replacements
        .sort((left, right) => right.start - left.start)
        .reduce((contents, replacement) => contents.slice(0, replacement.start) + replacement.value + contents.slice(replacement.end), source);
}

function collectPatternNames(pattern, names = []) {
    if (pattern.type === "Identifier") {
        names.push(pattern.name);
    } else if (pattern.type === "ObjectPattern") {
        for (const property of pattern.properties) {
            collectPatternNames(property.type === "RestElement" ? property.argument : property.value, names);
        }
    } else if (pattern.type === "ArrayPattern") {
        for (const element of pattern.elements) {
            if (element) {
                collectPatternNames(element, names);
            }
        }
    } else if (pattern.type === "RestElement") {
        collectPatternNames(pattern.argument, names);
    } else if (pattern.type === "AssignmentPattern") {
        collectPatternNames(pattern.left, names);
    }
    return names;
}

function declarationNames(declaration) {
    if (!declaration) {
        return [];
    }
    if (declaration.type === "VariableDeclaration") {
        return declaration.declarations.flatMap(({ id }) => collectPatternNames(id));
    }
    return declaration.id ? [declaration.id.name] : ["default"];
}

function exportedNamesFromSource(source) {
    const program = parseModule(source, { ecmaVersion: "latest", sourceType: "module" });
    const names = [];
    for (const statement of program.body) {
        if (statement.type === "ExportDefaultDeclaration") {
            names.push("default");
        } else if (statement.type === "ExportNamedDeclaration") {
            names.push(...declarationNames(statement.declaration));
            names.push(...statement.specifiers.map((specifier) => syntaxName(specifier.exported)));
        } else if (statement.type === "ExportAllDeclaration" && statement.exported) {
            names.push(syntaxName(statement.exported));
        }
    }
    return names;
}

function isWithinDirectory(directory, file) {
    const path = relative(directory, file);
    return path === "" || (!path.startsWith(`..${sep}`) && path !== "..");
}

function bindingForEmission(binding, file, exportedName, distDirectory) {
    return isWithinDirectory(distDirectory, binding.origin) ? binding : { ...binding, emissionOrigin: file, sourceName: exportedName };
}

function importedBinding(resolver, file, exportedName, imported, targetFile) {
    if (imported.kind === "namespace") {
        return { origin: targetFile, identityName: "<namespace>", sourceName: exportedName, emissionOrigin: file };
    }
    return resolver.modules.get(targetFile)?.exports.get(imported.name);
}

function findWorkspacePackage(specifier) {
    return workspacePackages.find(
        (candidate) =>
            specifier === candidate.alias ||
            specifier.startsWith(`${candidate.alias}/`) ||
            specifier === `@dev/${candidate.alias}` ||
            specifier.startsWith(`@dev/${candidate.alias}/`) ||
            (candidate.packageName && (specifier === candidate.packageName || specifier.startsWith(`${candidate.packageName}/`)))
    );
}

function packageSubpath(workspacePackage, specifier) {
    for (const prefix of [`@dev/${workspacePackage.alias}`, workspacePackage.packageName, workspacePackage.alias].filter(Boolean)) {
        if (specifier === prefix) {
            return "index";
        }

        if (specifier.startsWith(`${prefix}/`)) {
            return specifier.slice(prefix.length + 1);
        }
    }
    return undefined;
}

function canonicalDependencySubpath(entry, workspacePackage, specifier) {
    const requested = packageSubpath(workspacePackage, specifier)?.replace(/\.js$/, "");
    if (!requested) {
        return undefined;
    }
    if (entry.subpathExports[requested]) {
        return requested;
    }
    if (requested === "index" && entry.subpathExports["."]) {
        return ".";
    }
    const indexAlias = indexSubpathAlias(requested);
    if (indexAlias && entry.subpathExports[indexAlias]) {
        return indexAlias;
    }
    return requested;
}

async function resolveModuleFile(fromFile, specifier) {
    let target;
    if (specifier.startsWith(".")) {
        target = resolve(dirname(fromFile), specifier);
    } else {
        const dependency = findWorkspacePackage(specifier);
        if (!dependency) {
            return undefined;
        }
        target = resolve(repoRoot, dependency.dist, packageSubpath(dependency, specifier));
    }

    for (const candidate of [target, `${target}.js`, resolve(target, "index.js")]) {
        if ((await stat(candidate).catch(() => undefined))?.isFile()) {
            return candidate;
        }
    }
    return undefined;
}

function createExportResolver() {
    return { modules: new Map(), parseCounts: new Map(), resolutionRuns: 0, resolutionPasses: 0, resolutionVisits: 0 };
}

async function loadExportModule(file, resolver) {
    const cached = resolver.modules.get(file);
    if (cached) {
        return cached;
    }

    const module = {
        exports: new Map(),
        ambiguousExports: new Set(),
        explicitExportNames: new Set(),
        importedBindings: new Map(),
        localExports: [],
        namedReexports: [],
        starTargets: [],
    };
    resolver.modules.set(file, module);
    const source = await readFile(file, "utf8");
    resolver.parseCounts.set(file, (resolver.parseCounts.get(file) ?? 0) + 1);
    const program = parseModule(source, { ecmaVersion: "latest", sourceType: "module" });
    const localExportNames = new Set();

    for (const statement of program.body) {
        if (statement.type === "ExportNamedDeclaration") {
            if (statement.declaration) {
                for (const name of declarationNames(statement.declaration)) {
                    module.explicitExportNames.add(name);
                    localExportNames.add(name);
                    module.localExports.push({ exportedName: name, localName: name });
                }
            }
            for (const specifier of statement.specifiers) {
                const exportedName = syntaxName(specifier.exported);
                module.explicitExportNames.add(exportedName);
                if (statement.source) {
                    const targetFile = await resolveModuleFile(file, statement.source.value);
                    if (targetFile) {
                        module.namedReexports.push({ exportedName, imported: { kind: "named", name: syntaxName(specifier.local) }, targetFile });
                        await loadExportModule(targetFile, resolver);
                    }
                } else {
                    const localName = syntaxName(specifier.local);
                    localExportNames.add(localName);
                    module.localExports.push({ exportedName, localName });
                }
            }
        } else if (statement.type === "ExportDefaultDeclaration") {
            module.explicitExportNames.add("default");
            const localName = statement.declaration.id?.name ?? "default";
            localExportNames.add(localName);
            module.localExports.push({ exportedName: "default", localName });
        } else if (statement.type === "ExportAllDeclaration") {
            const targetFile = await resolveModuleFile(file, statement.source.value);
            if (!targetFile) {
                continue;
            }
            if (statement.exported) {
                const exportedName = syntaxName(statement.exported);
                module.explicitExportNames.add(exportedName);
                module.namedReexports.push({ exportedName, imported: { kind: "namespace" }, targetFile });
            } else {
                module.starTargets.push(targetFile);
            }
            await loadExportModule(targetFile, resolver);
        }
    }

    for (const statement of program.body) {
        if (statement.type !== "ImportDeclaration") {
            continue;
        }
        const exportedSpecifiers = statement.specifiers.filter((specifier) => localExportNames.has(specifier.local.name));
        if (!exportedSpecifiers.length) {
            continue;
        }
        const targetFile = await resolveModuleFile(file, statement.source.value);
        if (!targetFile) {
            continue;
        }
        for (const specifier of exportedSpecifiers) {
            const imported =
                specifier.type === "ImportNamespaceSpecifier"
                    ? { kind: "namespace" }
                    : { kind: "named", name: specifier.type === "ImportSpecifier" ? syntaxName(specifier.imported) : "default" };
            module.importedBindings.set(specifier.local.name, { imported, targetFile });
        }
        await loadExportModule(targetFile, resolver);
    }

    return module;
}

function resolveExportGraph(resolver) {
    resolver.resolutionRuns++;
    let changed;
    do {
        resolver.resolutionPasses++;
        changed = false;
        for (const [file, module] of resolver.modules) {
            resolver.resolutionVisits++;
            const result = new Map();
            for (const { exportedName, localName } of module.localExports) {
                const imported = module.importedBindings.get(localName);
                const binding = imported
                    ? importedBinding(resolver, file, exportedName, imported.imported, imported.targetFile)
                    : { origin: file, identityName: localName, sourceName: exportedName };
                if (binding) {
                    result.set(exportedName, binding);
                }
            }
            for (const { exportedName, imported, targetFile } of module.namedReexports) {
                const binding = importedBinding(resolver, file, exportedName, imported, targetFile);
                if (binding) {
                    result.set(exportedName, binding);
                }
            }

            const ambiguousStarExports = new Set();
            for (const targetFile of module.starTargets) {
                const target = resolver.modules.get(targetFile);
                for (const name of target?.ambiguousExports ?? []) {
                    if (!module.explicitExportNames.has(name)) {
                        result.delete(name);
                        ambiguousStarExports.add(name);
                    }
                }
                for (const [name, binding] of target?.exports ?? []) {
                    if (name === "default" || module.explicitExportNames.has(name) || ambiguousStarExports.has(name)) {
                        continue;
                    }
                    if (!result.has(name)) {
                        result.set(name, binding);
                    } else if (!bindingsAreEqual(result.get(name), binding)) {
                        result.delete(name);
                        ambiguousStarExports.add(name);
                    }
                }
            }

            if (!exportMapsAreEqual(module.exports, result) || !setsAreEqual(module.ambiguousExports, ambiguousStarExports)) {
                module.exports = result;
                module.ambiguousExports = ambiguousStarExports;
                changed = true;
            }
        }
    } while (changed);

    for (const [file, module] of resolver.modules) {
        for (const { exportedName, imported, targetFile } of module.namedReexports) {
            if (module.exports.has(exportedName)) {
                continue;
            }
            const target = resolver.modules.get(targetFile);
            const importedName = imported.kind === "namespace" ? "the module namespace" : imported.name;
            const reason = imported.kind === "named" && target?.ambiguousExports.has(imported.name) ? "is ambiguous" : "does not exist";
            throw new Error(`${relative(repoRoot, file)} re-exports ${importedName} as ${exportedName}, but ${relative(repoRoot, targetFile)} ${reason}.`);
        }
    }
}

async function readModuleExports(file, resolver) {
    const module = await loadExportModule(file, resolver);
    resolveExportGraph(resolver);
    return module;
}

async function createEntry(bundle) {
    const distDirectory = resolve(repoRoot, bundle.dist);
    const distStats = await stat(distDirectory).catch(() => undefined);
    if (!distStats?.isDirectory()) {
        throw new Error(`Missing ${bundle.dist}. Run 'npm run build:dev' before building Playground ESM bundles.`);
    }

    const publicFiles = [
        ...(bundle.publicEntries?.map((entry) => resolve(distDirectory, entry)) ?? (await listCurrentCompiledFiles(bundle))),
        ...resolveExtraPublicModules(bundle.packageName),
    ];
    const exportResolver = createExportResolver();
    const rootFile = resolve(distDirectory, bundle.publicEntries?.[0] ?? "index.js");
    const supportedFiles = bundle.supportedExports?.map((declaration) => resolve(distDirectory, declaration.module)) ?? [];
    for (const file of new Set([rootFile, ...publicFiles, ...supportedFiles])) {
        await loadExportModule(file, exportResolver);
    }
    resolveExportGraph(exportResolver);
    const exportsByName = new Map();
    const exportsByFile = new Map();
    const rootExports = new Map([...exportResolver.modules.get(rootFile).exports].map(([name, binding]) => [name, bindingForEmission(binding, rootFile, name, distDirectory)]));
    for (const file of publicFiles) {
        const moduleExports = new Map([...exportResolver.modules.get(file).exports].map(([name, binding]) => [name, bindingForEmission(binding, file, name, distDirectory)]));
        exportsByFile.set(file, moduleExports);
        for (const [name, binding] of moduleExports) {
            const candidates = exportsByName.get(name) ?? new Map();
            const key = bindingKey(binding);
            const candidate = candidates.get(key) ?? { binding, modules: [] };
            const modules = candidate.modules;
            modules.push(relative(distDirectory, file).split(sep).join("/"));
            candidates.set(key, candidate);
            exportsByName.set(name, candidates);
        }
    }

    const exportBindings = new Map();
    const subpathExports = Object.create(null);
    const namespaceBindings = new Map();
    const namespaceModules = new Map();
    const addExportBinding = (bundleExportName, binding) => {
        const existing = exportBindings.get(bundleExportName);
        if (existing && !bindingsAreEqual(existing, binding)) {
            throw new Error(
                `${bundle.packageName} generated the duplicate bundle export ${bundleExportName} for both ${relative(distDirectory, existing.origin)} and ${relative(
                    distDirectory,
                    binding.origin
                )}.`
            );
        }
        exportBindings.set(bundleExportName, binding);
    };

    if (bundle.supportedExports) {
        const rootTable = Object.create(null);
        const rootBindings = new Map();
        for (const declaration of bundle.supportedExports) {
            const origin = resolve(distDirectory, declaration.module);
            const available = new Map([...exportResolver.modules.get(origin).exports].map(([name, binding]) => [name, bindingForEmission(binding, origin, name, distDirectory)]));
            for (const name of declaration.names) {
                if (!available.has(name)) {
                    throw new Error(`${bundle.packageName} no longer exports ${name} from ${declaration.module}.`);
                }
                addExportBinding(name, available.get(name));
                rootTable[name] = name;
                rootBindings.set(name, available.get(name));
            }
        }
        subpathExports["."] = rootTable;
        namespaceBindings.set(".", rootBindings);
        namespaceBindings.set("index", rootBindings);
        namespaceModules.set(".", rootFile);
        namespaceModules.set("index", rootFile);
    } else {
        for (const file of publicFiles) {
            const subpath = publicSubpath(distDirectory, file);
            if (subpathExports[subpath]) {
                throw new Error(`${bundle.packageName} has more than one public module for the normalized subpath ${subpath}.`);
            }
            const table = Object.create(null);
            for (const [name, binding] of exportsByFile.get(file)) {
                const candidates = exportsByName.get(name);
                const bundleExportName = candidates.size > 1 ? bindingAlias(name, binding, distDirectory) : name;
                addExportBinding(bundleExportName, binding);
                table[name] = bundleExportName;
            }
            subpathExports[subpath] = table;
            namespaceBindings.set(subpath, exportsByFile.get(file));
            namespaceModules.set(subpath, file);
        }
        for (const [subpath, table] of Object.entries(subpathExports)) {
            const alias = indexSubpathAlias(subpath);
            if (alias && !subpathExports[alias]) {
                subpathExports[alias] = table;
                namespaceBindings.set(alias, namespaceBindings.get(subpath));
                namespaceModules.set(alias, namespaceModules.get(subpath));
            }
        }

        const rootTable = subpathExports["."] ?? Object.create(null);
        for (const [name, binding] of rootExports) {
            addExportBinding(name, binding);
            rootTable[name] = name;
        }
        subpathExports["."] = rootTable;
        subpathExports.index = rootTable;
        namespaceBindings.set(".", rootExports);
        namespaceBindings.set("index", rootExports);
        namespaceModules.set(".", rootFile);
        namespaceModules.set("index", rootFile);
    }

    const bindingIdentityGaps = [];
    if (!bundle.supportedExports) {
        for (const file of publicFiles) {
            const subpath = publicSubpath(distDirectory, file);
            for (const [name, binding] of exportsByFile.get(file)) {
                const bundleExportName = subpathExports[subpath][name];
                const exportedBinding = exportBindings.get(bundleExportName);
                if (!exportedBinding || !bindingsAreEqual(exportedBinding, binding)) {
                    bindingIdentityGaps.push(`${subpath}:${name}`);
                }
            }
        }
    }
    if (bindingIdentityGaps.length) {
        throw new Error(
            `${bundle.packageName} has ${bindingIdentityGaps.length} subpath bindings that do not point at their source module export:\n${bindingIdentityGaps.join("\n")}`
        );
    }

    const conflicts = [];
    for (const [name, candidates] of exportsByName) {
        if (candidates.size <= 1) {
            continue;
        }
        conflicts.push({
            name,
            supportedOrigin: rootExports.has(name) ? relative(distDirectory, rootExports.get(name).origin).split(sep).join("/") : undefined,
            origins: [...candidates.values()].map(({ binding, modules }) => ({
                origin: relative(distDirectory, binding.origin).split(sep).join("/"),
                bundleExportName: bindingAlias(name, binding, distDirectory),
                modules: modules.sort(),
            })),
        });
    }

    const exportsByOrigin = new Map();
    for (const [bundleExportName, binding] of exportBindings) {
        const emissionOrigin = binding.emissionOrigin ?? binding.origin;
        const bindings = exportsByOrigin.get(emissionOrigin) ?? [];
        bindings.push({ sourceName: binding.sourceName, bundleExportName });
        exportsByOrigin.set(emissionOrigin, bindings);
    }

    const lines = publicFiles.map((file) => `import ${JSON.stringify(moduleSpecifier(distDirectory, file))};`);
    for (const [origin, bindings] of exportsByOrigin) {
        const declarations = bindings
            .sort((left, right) => left.bundleExportName.localeCompare(right.bundleExportName))
            .map(({ sourceName, bundleExportName }) =>
                sourceName === bundleExportName ? syntaxExportName(sourceName) : `${syntaxExportName(sourceName)} as ${syntaxExportName(bundleExportName)}`
            );
        lines.push(`export { ${declarations.join(", ")} } from ${JSON.stringify(moduleSpecifier(distDirectory, origin))};`);
    }

    return {
        contents: lines.join("\n"),
        resolveDir: distDirectory,
        expectedExports: [...exportBindings.keys()].sort(),
        publicFiles,
        conflicts,
        subpathExports,
        namespaceBindings,
        namespaceModules,
        bindingIdentityGaps,
        exportScope: bundle.supportedExports ? "standalone-runtime" : "root-and-deep-imports",
    };
}

function addNamespaceExport(bundle, entry, subpath, exportName) {
    if (!bundle.supportedExports) {
        const moduleFile = entry.namespaceModules.get(subpath);
        if (!moduleFile) {
            throw new Error(`${bundle.packageName} cannot build a namespace for unknown subpath ${subpath}.`);
        }
        entry.contents += `\nimport * as ${exportName} from ${JSON.stringify(moduleSpecifier(entry.resolveDir, moduleFile))};\nexport { ${exportName} };`;
        entry.expectedExports.push(exportName);
        return;
    }

    const bindings = entry.namespaceBindings.get(subpath);
    if (!bindings) {
        throw new Error(`${bundle.packageName} cannot build a namespace for unknown subpath ${subpath}.`);
    }
    const imports = [];
    const properties = [];
    let index = 0;
    for (const [name, binding] of [...bindings].sort(([left], [right]) => left.localeCompare(right))) {
        const localName = `${exportName}_${index++}`;
        const emissionOrigin = binding.emissionOrigin ?? binding.origin;
        imports.push(`import { ${syntaxExportName(binding.sourceName)} as ${localName} } from ${JSON.stringify(moduleSpecifier(entry.resolveDir, emissionOrigin))};`);
        properties.push(`${JSON.stringify(name)}: { enumerable: true, get: () => ${localName} }`);
    }
    entry.contents += `\n${imports.join("\n")}\nconst ${exportName} = Object.freeze(Object.defineProperties(Object.create(null), { ${properties.join(
        ", "
    )} }));\nexport { ${exportName} };`;
    entry.expectedExports.push(exportName);
}

function createFrameworkExternalPlugin(bundle, entries) {
    const starNamespace = "playground-star-adapter";
    return {
        name: "playground-framework-externals",
        setup(buildContext) {
            buildContext.onResolve({ filter: /^playground-star:/ }, (args) => {
                const [, alias, subpath] = args.path.split(":");
                const dependency = bundles.find((candidate) => candidate.alias === alias);
                return dependency ? { path: args.path, namespace: starNamespace, pluginData: { dependency, subpath } } : undefined;
            });
            buildContext.onLoad({ filter: /.*/, namespace: starNamespace }, (args) => {
                const { dependency, subpath } = args.pluginData;
                const table = entries.get(dependency.packageName)?.subpathExports[subpath];
                if (!table) {
                    throw new Error(`${bundle.packageName} star-exports unknown public subpath ${dependency.packageName}/${subpath}.`);
                }
                const declarations = Object.entries(table)
                    .filter(([name]) => name !== "default")
                    .map(([name, mapped]) => `${syntaxExportName(mapped)} as ${syntaxExportName(name)}`);
                return {
                    contents: `export { ${declarations.join(", ")} } from ${JSON.stringify(crossPackageSpecifier(dependency))};`,
                    loader: "js",
                };
            });
            buildContext.onResolve({ filter: /^playground-bundle:/ }, (args) => {
                const dependency = workspacePackages.find(({ alias }) => args.path === `playground-bundle:${alias}`);
                return dependency ? { path: `./${dependency.file}`, external: true } : undefined;
            });
            buildContext.onResolve({ filter: /^[^./].*/ }, async (args) => {
                const dependency = findWorkspacePackage(args.path);
                if (!dependency) {
                    return undefined;
                }
                if (dependency.file && dependency !== bundle) {
                    return { path: `./${dependency.file}`, external: true };
                }
                const path = await resolveModuleFile(resolve(repoRoot, bundle.dist, "index.js"), args.path);
                return path ? { path } : undefined;
            });
        },
    };
}

function createStylePlugin(bundle, entries, namespaceExports, onSource) {
    const namespaceStyleImport = /\bimport\s+\*\s+as\s+(\w+)\s+from\s+(["'][^"']+\.module\.(?:scss|css|less|sass)["'])/g;
    return {
        name: "playground-inline-styles",
        setup(buildContext) {
            buildContext.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
                const source = await readFile(args.path, "utf8");
                onSource?.(source);
                const contents = namespaceExports ? rewriteCrossPackageSpecifiers(source, bundle, entries, namespaceExports) : source;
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

const inspectModuleIndex = process.argv.indexOf("--inspect-module-exports");
if (inspectModuleIndex !== -1) {
    const modulePath = process.argv[inspectModuleIndex + 1];
    if (!modulePath) {
        throw new Error("--inspect-module-exports requires a path.");
    }
    const resolver = createExportResolver();
    const inspected = (await readModuleExports(resolve(process.cwd(), modulePath), resolver)).exports;
    const output = JSON.stringify(
        Object.fromEntries(
            [...inspected].map(([name, binding]) => [
                name,
                {
                    sourceName: binding.sourceName,
                    identityName: binding.identityName,
                    origin: relative(process.cwd(), binding.origin).split(sep).join("/"),
                },
            ])
        )
    );
    await new Promise((resolve, reject) => process.stdout.write(`${output}\n`, (error) => (error ? reject(error) : resolve())));
    process.exit(0);
}

const inspectModuleStatsIndex = process.argv.indexOf("--inspect-module-export-stats");
if (inspectModuleStatsIndex !== -1) {
    const modulePaths = process.argv.slice(inspectModuleStatsIndex + 1).filter((argument) => !argument.startsWith("--"));
    if (!modulePaths.length) {
        throw new Error("--inspect-module-export-stats requires at least one path.");
    }
    const resolver = createExportResolver();
    for (const modulePath of modulePaths) {
        await loadExportModule(resolve(process.cwd(), modulePath), resolver);
    }
    resolveExportGraph(resolver);
    const output = JSON.stringify({
        rootCount: modulePaths.length,
        moduleCount: resolver.modules.size,
        resolutionRuns: resolver.resolutionRuns,
        resolutionPasses: resolver.resolutionPasses,
        resolutionVisits: resolver.resolutionVisits,
        parseCounts: Object.fromEntries([...resolver.parseCounts].map(([file, count]) => [relative(process.cwd(), file).split(sep).join("/"), count])),
    });
    await new Promise((resolve, reject) => process.stdout.write(`${output}\n`, (error) => (error ? reject(error) : resolve())));
    process.exit(0);
}

await mkdir(outputRoot, { recursive: true });
const stagingDirectory = await mkdtemp(resolve(outputRoot, ".esm-build-"));
const startedAt = performance.now();
const summary = [];

try {
    const entries = new Map();
    for (const bundle of bundles) {
        entries.set(bundle.packageName, await createEntry(bundle));
    }
    const namespaceRequests = new Map();
    for (const bundle of bundles) {
        const entry = entries.get(bundle.packageName);
        await build({
            stdin: {
                contents: entry.contents,
                resolveDir: entry.resolveDir,
                sourcefile: `${bundle.alias}-namespace-discovery.js`,
                loader: "js",
            },
            absWorkingDir: repoRoot,
            bundle: true,
            write: false,
            format: "esm",
            platform: "browser",
            target: "es2022",
            treeShaking: false,
            ignoreAnnotations: true,
            plugins: [
                createFrameworkExternalPlugin(bundle, entries),
                createStylePlugin(bundle, entries, undefined, (source) => collectNamespaceRequests(source, bundle, entries, namespaceRequests)),
            ],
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
            logLevel: "silent",
        });
    }
    const namespaceExports = new Map();
    for (const bundle of bundles) {
        const packageExports = new Map();
        namespaceExports.set(bundle.packageName, packageExports);
        const entry = entries.get(bundle.packageName);
        const exportsByModule = new Map();
        for (const subpath of namespaceRequests.get(bundle.packageName) ?? []) {
            const moduleKey = bundle.supportedExports ? subpath : entry.namespaceModules.get(subpath);
            if (!moduleKey) {
                throw new Error(`${bundle.packageName} cannot build a namespace for unknown subpath ${subpath}.`);
            }
            let exportName = exportsByModule.get(moduleKey);
            if (!exportName) {
                const modulePath = bundle.supportedExports ? subpath : relative(entry.resolveDir, moduleKey).split(sep).join("/");
                exportName = namespaceExportName(bundle.packageName, modulePath);
                addNamespaceExport(bundle, entry, subpath, exportName);
                exportsByModule.set(moduleKey, exportName);
            }
            packageExports.set(subpath, exportName);
        }
    }
    for (const bundle of bundles) {
        const entry = entries.get(bundle.packageName);
        const outfile = resolve(stagingDirectory, bundle.file);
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
            plugins: [createFrameworkExternalPlugin(bundle, entries), createStylePlugin(bundle, entries, namespaceExports)],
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
        const actualExports = new Set(exportedNamesFromSource(outputSource));
        const missingExports = entry.expectedExports.filter((name) => !actualExports.has(name));
        if (missingExports.length) {
            throw new Error(`${bundle.packageName} is missing ${missingExports.length} supported exports in ${bundle.file}:\n${missingExports.join("\n")}`);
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
        const sourceInputs = [...includedInputs].filter((input) => {
            const path = relative(repoRoot, input).split(sep);
            return path[0] === "packages" && path[3] === "src";
        });
        if (sourceInputs.length) {
            throw new Error(
                `${bundle.packageName} unexpectedly bundled ${sourceInputs.length} workspace source files instead of compiled output:\n${sourceInputs
                    .map((file) => relative(repoRoot, file))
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
            exportScope: entry.exportScope,
            deepImportConflicts: entry.conflicts,
            subpathExports: entry.subpathExports,
            bindingIdentityGaps: entry.bindingIdentityGaps.length,
            exportGaps: missingExports.length,
            sideEffectGaps: missingSideEffects.length,
        });
        console.log(
            `${bundle.packageName.padEnd(32)} ${formatBytes(bytes).padStart(9)} raw  ${formatBytes(gzipBytes).padStart(9)} gzip  ${entry.conflicts.length} ambiguous names`
        );
    }

    const durationSeconds = (performance.now() - startedAt) / 1000;
    await writeFile(
        resolve(stagingDirectory, "manifest.json"),
        JSON.stringify({
            schemaVersion: 1,
            generatedAt: new Date().toISOString(),
            durationSeconds,
            requestCount: bundles.length,
            bundles: summary,
        }) + "\n"
    );

    const backupDirectory = resolve(outputRoot, `.esm-backup-${process.pid}`);
    await rm(backupDirectory, { recursive: true, force: true });
    const existingOutput = await stat(outputDirectory).catch(() => undefined);
    if (existingOutput) {
        await rename(outputDirectory, backupDirectory);
    }
    try {
        await rename(stagingDirectory, outputDirectory);
    } catch (error) {
        if (existingOutput) {
            await rename(backupDirectory, outputDirectory);
        }
        throw error;
    }
    await rm(backupDirectory, { recursive: true, force: true });

    console.log(`Built ${summary.length} ESM bundles in ${durationSeconds.toFixed(1)}s at ${outputDirectory}`);
} finally {
    await rm(stagingDirectory, { recursive: true, force: true });
}
