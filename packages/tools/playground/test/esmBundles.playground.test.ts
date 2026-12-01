import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";

const baseUrl = "http://127.0.0.1:1374/esm/";
let server: ChildProcess;

test.beforeAll(async () => {
    server = spawn("npm", ["run", "serve:esm", "-w", "@tools/playground", "--", "--host", "127.0.0.1", "--port", "1374"], {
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
    });

    const response = await fetch(`${baseUrl}manifest.json`);
    if (!response.ok) {
        throw new Error(`The Playground ESM bundle manifest returned ${response.status}.`);
    }
});

test.afterAll(async () => {
    if (server.exitCode === null) {
        server.kill("SIGTERM");
        await new Promise((resolve) => server.once("exit", resolve));
    }
});

test("module-shaped Babylon bundles share one core and preserve registrations", async ({ page }) => {
    const requests = new Set<string>();
    page.on("requestfinished", (request) => {
        if (request.url().startsWith(baseUrl) && request.url().endsWith(".js")) {
            requests.add(request.url());
        }
    });

    await page.goto(`${baseUrl}manifest.json`);
    const result = await page.evaluate(async (url) => {
        const core = await import(`${url}babylon.esm.js`);
        const gui = await import(`${url}babylon.gui.esm.js`);
        await import(`${url}babylonjs.loaders.esm.js`);
        const materials = await import(`${url}babylonjs.materials.esm.js`);
        await import(`${url}babylonjs.serializers.esm.js`);
        await import(`${url}babylonjs.postProcess.esm.js`);
        await import(`${url}babylonjs.proceduralTextures.esm.js`);
        await import(`${url}babylonjs.addons.esm.js`);

        const inspector = await import(`${url}babylon.inspector-v2.esm.js`);

        return {
            coreExports: Object.keys(core).length,
            guiUsesCoreDynamicTexture: Object.getPrototypeOf(gui.AdvancedDynamicTexture.prototype) === core.DynamicTexture.prototype,
            materialUsesCorePushMaterial: Object.getPrototypeOf(materials.GridMaterial.prototype) === core.PushMaterial.prototype,
            gltfRegistered: core.SceneLoader.IsPluginForExtensionAvailable(".gltf"),
            debugLayerRegistered: typeof Object.getOwnPropertyDescriptor(core.Scene.prototype, "debugLayer")?.get === "function",
            inspectorExports: Object.keys(inspector).length,
            inspectorUsesCoreObservable: inspector.Inspector.OnSelectionChangeObservable instanceof core.Observable,
        };
    }, baseUrl);

    expect(result.coreExports).toBeGreaterThan(0);
    expect(result.guiUsesCoreDynamicTexture).toBe(true);
    expect(result.materialUsesCorePushMaterial).toBe(true);
    expect(result.gltfRegistered).toBe(true);
    expect(result.debugLayerRegistered).toBe(true);
    expect(result.inspectorExports).toBeGreaterThan(0);
    expect(result.inspectorUsesCoreObservable).toBe(true);
    expect(requests.size).toBe(9);
});
