import { expect, test } from "@playwright/test";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

const baseUrl = "http://127.0.0.1:1374/esm/";
const buildScript = resolve(__dirname, "../scripts/build-esm-bundles.mjs");
const serverScript = resolve(__dirname, "../scripts/serve-esm-bundles.mjs");
const frameworkExternalFixture = resolve(__dirname, "fixtures/esm-framework-external/public.js");
const frameworkExternalMaterialsFixture = resolve(__dirname, "fixtures/esm-framework-external/materials.js");
const reversedNamespaceAliasOrderFixture = resolve(__dirname, "fixtures/esm-framework-external/alias-order-reversed.js");
const execFileAsync = promisify(execFile);
let server: ChildProcess | undefined;
let testRoot: string | undefined;

test.beforeAll(async () => {
    testRoot = await mkdtemp(resolve(tmpdir(), "babylon-esm-test-"));
    await execFileAsync(
        process.execPath,
        [
            buildScript,
            "--outdir",
            testRoot,
            "--extra-public-module",
            `@babylonjs/gui=${frameworkExternalFixture}`,
            "--extra-public-module",
            `@babylonjs/materials=${frameworkExternalMaterialsFixture}`,
        ],
        {
            cwd: process.cwd(),
            timeout: 45_000,
        }
    );
    const child = spawn(process.execPath, [serverScript, "--root", testRoot, "--host", "127.0.0.1", "--port", "1374"], {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "pipe"],
    });
    server = child;

    let stderr = "";
    child.stderr?.on("data", (chunk) => (stderr += chunk.toString()));
    await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Timed out waiting for the Playground ESM bundle server.")), 10000);
        child.stdout?.on("data", (chunk) => {
            if (chunk.toString().includes("Playground ESM bundles available")) {
                clearTimeout(timeout);
                resolve();
            }
        });
        child.once("exit", (code) => {
            clearTimeout(timeout);
            reject(new Error(`The Playground ESM bundle server exited with code ${code}.\n${stderr}`));
        });
        child.once("error", (error) => {
            clearTimeout(timeout);
            reject(error);
        });
    });

    const response = await fetch(`${baseUrl}manifest.json`);
    if (!response.ok) {
        throw new Error(`The Playground ESM bundle manifest returned ${response.status}.`);
    }
});

test.afterAll(async () => {
    const child = server;
    if (child && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await new Promise((resolve) => child.once("exit", resolve));
    }
    if (testRoot) {
        await rm(testRoot, { recursive: true, force: true });
    }
});

test("module export inspection preserves aliases through a cyclic barrel", async () => {
    const fixture = resolve(__dirname, "fixtures/esm-export-cycle/entry.js");
    const { stdout } = await execFileAsync(process.execPath, [buildScript, "--inspect-module-exports", fixture], { cwd: process.cwd() });
    const exports = JSON.parse(stdout);
    expect(exports.Bar.sourceName).toBe("Foo");
    expect(exports.Bar.origin).toMatch(/fixtures\/esm-export-cycle\/foo\.js$/);
    expect(exports.Baz).toEqual(exports.Bar);
    expect(exports.First).toEqual(exports.Bar);
    expect(exports.Second).toEqual(exports.Bar);
    expect(exports.Third).toEqual(exports.Bar);
    expect(exports.Entry.sourceName).toBe("Entry");
    expect(exports.Entry.origin).toMatch(/fixtures\/esm-export-cycle\/entry\.js$/);

    const barrel = resolve(__dirname, "fixtures/esm-export-cycle/barrel.js");
    const { stdout: barrelStdout } = await execFileAsync(process.execPath, [buildScript, "--inspect-module-exports", barrel], { cwd: process.cwd() });
    const barrelExports = JSON.parse(barrelStdout);
    expect(barrelExports.Bar).toEqual(barrelExports.Foo);
    expect(barrelExports.First).toMatchObject({ origin: barrelExports.Foo.origin, identityName: barrelExports.Foo.identityName });
    expect(barrelExports.Second).toMatchObject({ origin: barrelExports.Foo.origin, identityName: barrelExports.Foo.identityName });
    expect(barrelExports.Third).toMatchObject({ origin: barrelExports.Foo.origin, identityName: barrelExports.Foo.identityName });
    expect(barrelExports.Bar.origin).toMatch(/fixtures\/esm-export-cycle\/foo\.js$/);

    const nested = resolve(__dirname, "fixtures/esm-export-cycle/nested.js");
    const commented = resolve(__dirname, "fixtures/esm-export-cycle/commented.js");
    const namespaceBarrel = resolve(__dirname, "fixtures/esm-export-cycle/namespace/barrel.js");
    const sourceAliasCycle = resolve(__dirname, "fixtures/esm-export-cycle/source-alias/a.js");
    const ambiguityDirectory = resolve(__dirname, "fixtures/esm-export-cycle/ambiguity");
    const ambiguityFiles = ["a.js", "b.js", "c.js"].map((file) => resolve(ambiguityDirectory, file));
    const { stdout: commentedStdout } = await execFileAsync(process.execPath, [buildScript, "--inspect-module-exports", commented], { cwd: process.cwd() });
    const commentedExports = JSON.parse(commentedStdout);
    expect(commentedExports.CommentedFoo).toMatchObject({ origin: barrelExports.Foo.origin, identityName: barrelExports.Foo.identityName });
    expect(commentedExports.BraceCommentedFoo).toMatchObject({ origin: barrelExports.Foo.origin, identityName: barrelExports.Foo.identityName });
    expect(commentedExports.QuotedFoo).toMatchObject({ origin: barrelExports.Foo.origin, identityName: barrelExports.Foo.identityName });
    const { stdout: namespaceStdout } = await execFileAsync(process.execPath, [buildScript, "--inspect-module-exports", namespaceBarrel], {
        cwd: process.cwd(),
    });
    expect(JSON.parse(namespaceStdout).Value).toBeUndefined();
    const { stdout: sourceAliasStdout } = await execFileAsync(process.execPath, [buildScript, "--inspect-module-exports", sourceAliasCycle], {
        cwd: process.cwd(),
        timeout: 5000,
    });
    expect(JSON.parse(sourceAliasStdout).X.origin).toMatch(/fixtures\/esm-export-cycle\/foo\.js$/);
    for (const ambiguityFile of ambiguityFiles) {
        const { stdout: ambiguityStdout } = await execFileAsync(process.execPath, [buildScript, "--inspect-module-exports", ambiguityFile], {
            cwd: process.cwd(),
            timeout: 5000,
        });
        expect(JSON.parse(ambiguityStdout).X).toBeUndefined();
    }

    const { stdout: statsStdout } = await execFileAsync(
        process.execPath,
        [buildScript, "--inspect-module-export-stats", nested, commented, namespaceBarrel, sourceAliasCycle, ...ambiguityFiles],
        {
            cwd: process.cwd(),
        }
    );
    const stats = JSON.parse(statsStdout);
    expect(stats.rootCount).toBe(7);
    expect(stats.moduleCount).toBe(23);
    expect(stats.resolutionRuns).toBe(1);
    expect(stats.resolutionVisits).toBe(stats.resolutionPasses * stats.moduleCount);
    expect(stats.resolutionPasses).toBeLessThanOrEqual(stats.moduleCount + 1);
    expect(Object.values(stats.parseCounts)).toHaveLength(stats.moduleCount);
    expect(Object.values(stats.parseCounts).every((count) => count === 1)).toBe(true);
});

test("namespace export names do not depend on alias discovery order", async () => {
    if (!testRoot) {
        throw new Error("The shared ESM build did not complete.");
    }

    const forwardCoreBundle = await readFile(resolve(testRoot, "esm/babylon.esm.js"), "utf8");
    const forwardExportNames = [...new Set(forwardCoreBundle.match(/__namespace_Maths_index_js_[0-9a-f]{8}/g))];
    const reversedOutputRoot = await mkdtemp(resolve(tmpdir(), "babylon-esm-order-test-"));
    try {
        await execFileAsync(process.execPath, [buildScript, "--outdir", reversedOutputRoot, "--extra-public-module", `@babylonjs/gui=${reversedNamespaceAliasOrderFixture}`], {
            cwd: process.cwd(),
            timeout: 45_000,
        });
        const reversedCoreBundle = await readFile(resolve(reversedOutputRoot, "esm/babylon.esm.js"), "utf8");
        const reversedExportNames = [...new Set(reversedCoreBundle.match(/__namespace_Maths_index_js_[0-9a-f]{8}/g))];
        expect(forwardExportNames).toHaveLength(1);
        expect(reversedExportNames).toEqual(forwardExportNames);
    } finally {
        await rm(reversedOutputRoot, { recursive: true, force: true });
    }
});

test("module-shaped Babylon bundles share one core and preserve registrations", async ({ page }) => {
    const manifestResponse = await fetch(`${baseUrl}manifest.json`);
    const manifest = await manifestResponse.json();
    const coreManifest = manifest.bundles.find((bundle: { packageName: string }) => bundle.packageName === "@babylonjs/core");
    const loaderManifest = manifest.bundles.find((bundle: { packageName: string }) => bundle.packageName === "@babylonjs/loaders");
    const gltfLoaderConflict = loaderManifest.deepImportConflicts.find((conflict: { name: string }) => conflict.name === "GLTFLoader");
    const gltfFileLoaderConflict = loaderManifest.deepImportConflicts.find((conflict: { name: string }) => conflict.name === "GLTFFileLoader");
    const gltf2LoaderOrigin = gltfLoaderConflict.origins.find((origin: { origin: string }) => origin.origin === "glTF/2.0/glTFLoader.pure.js");
    const gltf1LoaderExport = loaderManifest.subpathExports["glTF/1.0"].GLTFLoader;
    const gltf2LoaderExport = loaderManifest.subpathExports["glTF/2.0"].GLTFLoader;
    const gltfFileLoaderExport = loaderManifest.subpathExports["glTF/2.0"].GLTFFileLoader;
    expect(manifest.schemaVersion).toBe(1);
    expect(coreManifest.subpathExports.index.Scene).toBe(coreManifest.subpathExports["."].Scene);
    expect(gltfLoaderConflict.origins).toHaveLength(2);
    expect(gltfFileLoaderConflict).toBeUndefined();
    expect(gltfFileLoaderExport).toBeDefined();
    expect(gltf1LoaderExport).not.toBe(gltf2LoaderExport);
    expect(gltf2LoaderOrigin.bundleExportName).toBe(gltf2LoaderExport);
    expect(loaderManifest.subpathExports["glTF/2.0/glTFLoader.pure"].GLTFLoader).toBe(gltf2LoaderExport);
    expect(gltfFileLoaderExport).toBe(loaderManifest.subpathExports["glTF/glTFFileLoader.pure"].GLTFFileLoader);
    expect(Object.keys(loaderManifest.subpathExports).length).toBeGreaterThanOrEqual(loaderManifest.publicModules);
    expect(loaderManifest.bindingIdentityGaps).toBe(0);

    const malformedUrlResponse = await fetch("http://127.0.0.1:1374/%E0%A4%A");
    expect(malformedUrlResponse.status).toBe(400);

    const requests = new Set<string>();
    page.on("requestfinished", (request) => {
        if (request.url().startsWith(baseUrl) && request.url().endsWith(".js")) {
            requests.add(request.url());
        }
    });

    await page.goto(`${baseUrl}manifest.json`);
    const result = await page.evaluate(
        async ({ url, sceneExport, gltf1LoaderExport, gltf2LoaderExport, gltfFileLoaderExport }) => {
            const core = await import(`${url}babylon.esm.js`);
            const coreDebugLayerGetter = Object.getOwnPropertyDescriptor(core.Scene.prototype, "debugLayer")?.get;
            const gui = await import(`${url}babylon.gui.esm.js`);
            const loaders = await import(`${url}babylonjs.loaders.esm.js`);
            const materials = await import(`${url}babylonjs.materials.esm.js`);
            await import(`${url}babylonjs.serializers.esm.js`);
            const postProcessUrl = `${url}babylonjs.postProcess.esm.js`;
            const postProcessesWereLazy = performance.getEntriesByName(postProcessUrl).length === 0;
            const dynamicPostProcesses = await gui.loadFixturePostProcesses();
            const postProcesses = await import(postProcessUrl);
            const dynamicGLTF2 = await gui.loadFixtureGLTF2();
            const dynamicLoaders = await gui.loadFixtureLoaders();
            const compatibilityOptions = await gui.loadFixtureCompatibilityOptions();
            const maths = await gui.loadFixtureMaths();
            const mathsIndex = await gui.loadFixtureMathsIndex();
            const dynamicInspector = await gui.loadFixtureInspector();
            const dynamicTools = await gui.loadFixtureTools();
            compatibilityOptions.setOpenGLOrientationForUV(true);
            const compatibilityNamespaceUsesLiveBindings = compatibilityOptions.useOpenGLOrientationForUV;
            compatibilityOptions.setOpenGLOrientationForUV(false);
            await import(`${url}babylonjs.proceduralTextures.esm.js`);
            await import(`${url}babylonjs.addons.esm.js`);

            const inspector = await import(`${url}babylon.inspector-v2.esm.js`);
            const inspectorDebugLayerGetter = Object.getOwnPropertyDescriptor(core.Scene.prototype, "debugLayer")?.get;
            const gltf1Loader = Object.entries(loaders).find(([name]) => name === gltf1LoaderExport)?.[1];
            const gltf2Loader = Object.entries(loaders).find(([name]) => name === gltf2LoaderExport)?.[1];
            const gltfFileLoader = Object.entries(loaders).find(([name]) => name === gltfFileLoaderExport)?.[1];

            return {
                coreExports: Object.keys(core).length,
                explicitIndexSceneUsesRootBinding: core[sceneExport] === core.Scene,
                guiUsesCoreDynamicTexture: Object.getPrototypeOf(gui.AdvancedDynamicTexture.prototype) === core.DynamicTexture.prototype,
                guiReexportUsesCoreObservable: gui.FixtureObservable === core.Observable,
                guiQuotedImportIsPreserved: gui.FixtureQuotedFoo === gui.FixtureFoo,
                guiStringNamedExportIsPreserved: typeof gui["*"] === "object",
                guiReexportUsesManifestGLTF2Loader: gui.FixtureGLTF2Loader === gltf2Loader,
                guiStarExportPreservesOverride: gui.FixtureOverriddenObservable === "fixture override",
                consumerNamespacesAreShared: gui.FixtureObservableNamespace === materials.FixtureObservableNamespace,
                dynamicProviderStayedLazy: postProcessesWereLazy,
                dynamicProviderUsesMappedNamespace: dynamicPostProcesses.BlackAndWhitePostProcess === postProcesses.BlackAndWhitePostProcess,
                templateDynamicImportUsesMappedNamespace: dynamicGLTF2.GLTFLoader === gltf2Loader,
                loadersRootNamespaceIncludesNestedNamespace: dynamicLoaders.GLTF2.GLTFLoader === gltf2Loader,
                equivalentLoaderNamespacesAreIdentical: dynamicGLTF2 === dynamicLoaders.GLTF2,
                compatibilityNamespaceUsesLiveBindings,
                equivalentCoreAliasesAreIdentical: maths === mathsIndex,
                transitiveDynamicImportUsesMappedNamespace: dynamicTools.Tools === core.Tools,
                inspectorNamespaceKeys: Object.keys(dynamicInspector).sort(),
                materialUsesCorePushMaterial: Object.getPrototypeOf(materials.GridMaterial.prototype) === core.PushMaterial.prototype,
                gltfRegistered: core.SceneLoader.IsPluginForExtensionAvailable(".gltf"),
                gltfLoaderAliasesAreFunctions: typeof gltf1Loader === "function" && typeof gltf2Loader === "function",
                gltfLoaderAliasesAreDistinct: gltf1Loader !== gltf2Loader,
                gltfFileLoaderIsFunction: typeof gltfFileLoader === "function",
                coreDebugLayerRegistered: typeof coreDebugLayerGetter === "function",
                inspectorReplacedDebugLayer: typeof inspectorDebugLayerGetter === "function" && inspectorDebugLayerGetter !== coreDebugLayerGetter,
                inspectorExports: Object.keys(inspector).length,
                inspectorUsesCoreObservable: inspector.Inspector.OnSelectionChangeObservable instanceof core.Observable,
            };
        },
        { url: baseUrl, sceneExport: coreManifest.subpathExports.index.Scene, gltf1LoaderExport, gltf2LoaderExport, gltfFileLoaderExport }
    );

    expect(result.coreExports).toBeGreaterThan(0);
    expect(result.explicitIndexSceneUsesRootBinding).toBe(true);
    expect(result.guiUsesCoreDynamicTexture).toBe(true);
    expect(result.guiReexportUsesCoreObservable).toBe(true);
    expect(result.guiQuotedImportIsPreserved).toBe(true);
    expect(result.guiStringNamedExportIsPreserved).toBe(true);
    expect(result.guiReexportUsesManifestGLTF2Loader).toBe(true);
    expect(result.guiStarExportPreservesOverride).toBe(true);
    expect(result.consumerNamespacesAreShared).toBe(true);
    expect(result.dynamicProviderStayedLazy).toBe(true);
    expect(result.dynamicProviderUsesMappedNamespace).toBe(true);
    expect(result.templateDynamicImportUsesMappedNamespace).toBe(true);
    expect(result.loadersRootNamespaceIncludesNestedNamespace).toBe(true);
    expect(result.equivalentLoaderNamespacesAreIdentical).toBe(true);
    expect(result.compatibilityNamespaceUsesLiveBindings).toBe(true);
    expect(result.equivalentCoreAliasesAreIdentical).toBe(true);
    expect(result.transitiveDynamicImportUsesMappedNamespace).toBe(true);
    expect(result.inspectorNamespaceKeys).toEqual(["AttachDebugLayer", "ConvertOptions", "DetachDebugLayer", "Inspector", "ShowInspector", "StartInspectable"]);
    expect(result.materialUsesCorePushMaterial).toBe(true);
    expect(result.gltfRegistered).toBe(true);
    expect(result.gltfLoaderAliasesAreFunctions).toBe(true);
    expect(result.gltfLoaderAliasesAreDistinct).toBe(true);
    expect(result.gltfFileLoaderIsFunction).toBe(true);
    expect(result.coreDebugLayerRegistered).toBe(true);
    expect(result.inspectorReplacedDebugLayer).toBe(true);
    expect(result.inspectorExports).toBeGreaterThan(0);
    expect(result.inspectorUsesCoreObservable).toBe(true);
    expect(requests.size).toBe(9);

    const originalManifest = await (await fetch(`${baseUrl}manifest.json`)).text();
    const originalCore = Buffer.from(await (await fetch(`${baseUrl}babylon.esm.js`)).arrayBuffer());
    const replacementDirectory = resolve(testRoot!, "esm-next");
    await mkdir(replacementDirectory);
    await writeFile(resolve(replacementDirectory, "manifest.json"), '{"schemaVersion":999}\n');
    await writeFile(resolve(replacementDirectory, "babylon.esm.js"), "export const replacement = true;\n");
    const esmDirectory = resolve(testRoot!, "esm");
    const backupDirectory = resolve(testRoot!, "esm-previous");
    await rename(esmDirectory, backupDirectory);
    await rename(replacementDirectory, esmDirectory);

    expect(await (await fetch(`${baseUrl}manifest.json`)).text()).toBe(originalManifest);
    const pinnedCore = Buffer.from(await (await fetch(`${baseUrl}babylon.esm.js`)).arrayBuffer());
    expect(createHash("sha256").update(pinnedCore).digest("hex")).toBe(createHash("sha256").update(originalCore).digest("hex"));
});
