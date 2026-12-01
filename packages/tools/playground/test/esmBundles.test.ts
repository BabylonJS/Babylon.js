import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { rename } from "node:fs/promises";
import { resolve } from "node:path";

const baseUrl = "http://127.0.0.1:1374/esm/";
const serverScript = resolve(__dirname, "../scripts/serve-esm-bundles.mjs");
let server: ChildProcess;

test.beforeAll(async () => {
    server = spawn(process.execPath, [serverScript, "--host", "127.0.0.1", "--port", "1374"], {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    server.stderr?.on("data", (chunk) => (stderr += chunk.toString()));
    await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Timed out waiting for the Playground ESM bundle server.")), 10000);
        server.stdout?.on("data", (chunk) => {
            if (chunk.toString().includes("Playground ESM bundles available")) {
                clearTimeout(timeout);
                resolve();
            }
        });
        server.once("exit", (code) => {
            clearTimeout(timeout);
            reject(new Error(`The Playground ESM bundle server exited with code ${code}.\n${stderr}`));
        });
        server.once("error", (error) => {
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
    if (server.exitCode === null && server.signalCode === null) {
        server.kill("SIGTERM");
        await new Promise((resolve) => server.once("exit", resolve));
    }
});

test("module-shaped Babylon bundles share one core and preserve registrations", async ({ page }) => {
    const manifestResponse = await fetch(`${baseUrl}manifest.json`);
    const manifest = await manifestResponse.json();
    const loaderManifest = manifest.bundles.find((bundle: { packageName: string }) => bundle.packageName === "@babylonjs/loaders");
    const gltfLoaderConflict = loaderManifest.deepImportConflicts.find((conflict: { name: string }) => conflict.name === "GLTFLoader");
    const gltfFileLoaderConflict = loaderManifest.deepImportConflicts.find((conflict: { name: string }) => conflict.name === "GLTFFileLoader");
    const gltf2LoaderOrigin = gltfLoaderConflict.origins.find((origin: { origin: string }) => origin.origin === "glTF/2.0/glTFLoader.pure.js");
    const gltf1LoaderExport = loaderManifest.subpathExports["glTF/1.0"].GLTFLoader;
    const gltf2LoaderExport = loaderManifest.subpathExports["glTF/2.0"].GLTFLoader;
    expect(manifest.schemaVersion).toBe(1);
    expect(gltfLoaderConflict.origins).toHaveLength(2);
    expect(gltfFileLoaderConflict).toBeUndefined();
    expect(gltf1LoaderExport).not.toBe(gltf2LoaderExport);
    expect(gltf2LoaderOrigin.bundleExportName).toBe(gltf2LoaderExport);
    expect(loaderManifest.subpathExports["glTF/2.0/glTFLoader.pure"].GLTFLoader).toBe(gltf2LoaderExport);
    expect(loaderManifest.subpathExports["glTF/2.0"].GLTFFileLoader).toBe(loaderManifest.subpathExports["glTF/glTFFileLoader.pure"].GLTFFileLoader);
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
        async ({ url, gltf1LoaderExport, gltf2LoaderExport }) => {
            const core = await import(`${url}babylon.esm.js`);
            const coreDebugLayerGetter = Object.getOwnPropertyDescriptor(core.Scene.prototype, "debugLayer")?.get;
            const gui = await import(`${url}babylon.gui.esm.js`);
            const loaders = await import(`${url}babylonjs.loaders.esm.js`);
            const materials = await import(`${url}babylonjs.materials.esm.js`);
            await import(`${url}babylonjs.serializers.esm.js`);
            await import(`${url}babylonjs.postProcess.esm.js`);
            await import(`${url}babylonjs.proceduralTextures.esm.js`);
            await import(`${url}babylonjs.addons.esm.js`);

            const inspector = await import(`${url}babylon.inspector-v2.esm.js`);
            const inspectorDebugLayerGetter = Object.getOwnPropertyDescriptor(core.Scene.prototype, "debugLayer")?.get;
            const gltf1Loader = Object.entries(loaders).find(([name]) => name === gltf1LoaderExport)?.[1];
            const gltf2Loader = Object.entries(loaders).find(([name]) => name === gltf2LoaderExport)?.[1];

            return {
                coreExports: Object.keys(core).length,
                guiUsesCoreDynamicTexture: Object.getPrototypeOf(gui.AdvancedDynamicTexture.prototype) === core.DynamicTexture.prototype,
                materialUsesCorePushMaterial: Object.getPrototypeOf(materials.GridMaterial.prototype) === core.PushMaterial.prototype,
                gltfRegistered: core.SceneLoader.IsPluginForExtensionAvailable(".gltf"),
                gltfLoaderAliasesAreFunctions: typeof gltf1Loader === "function" && typeof gltf2Loader === "function",
                gltfLoaderAliasesAreDistinct: gltf1Loader !== gltf2Loader,
                coreDebugLayerRegistered: typeof coreDebugLayerGetter === "function",
                inspectorReplacedDebugLayer: typeof inspectorDebugLayerGetter === "function" && inspectorDebugLayerGetter !== coreDebugLayerGetter,
                inspectorExports: Object.keys(inspector).length,
                inspectorUsesCoreObservable: inspector.Inspector.OnSelectionChangeObservable instanceof core.Observable,
            };
        },
        { url: baseUrl, gltf1LoaderExport, gltf2LoaderExport }
    );

    expect(result.coreExports).toBeGreaterThan(0);
    expect(result.guiUsesCoreDynamicTexture).toBe(true);
    expect(result.materialUsesCorePushMaterial).toBe(true);
    expect(result.gltfRegistered).toBe(true);
    expect(result.gltfLoaderAliasesAreFunctions).toBe(true);
    expect(result.gltfLoaderAliasesAreDistinct).toBe(true);
    expect(result.coreDebugLayerRegistered).toBe(true);
    expect(result.inspectorReplacedDebugLayer).toBe(true);
    expect(result.inspectorExports).toBeGreaterThan(0);
    expect(result.inspectorUsesCoreObservable).toBe(true);
    expect(requests.size).toBe(9);

    const esmDirectory = resolve(process.cwd(), ".temp/esm");
    const backupDirectory = resolve(process.cwd(), ".temp/esm-test-backup");
    await rename(esmDirectory, backupDirectory);
    try {
        const pinnedManifestResponse = await fetch(`${baseUrl}manifest.json`);
        expect(pinnedManifestResponse.ok).toBe(true);
        expect((await pinnedManifestResponse.json()).schemaVersion).toBe(1);
    } finally {
        await rename(backupDirectory, esmDirectory);
    }
});
