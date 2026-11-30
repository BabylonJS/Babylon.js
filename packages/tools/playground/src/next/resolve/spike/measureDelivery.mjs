#!/usr/bin/env node

import { chromium } from "playwright";

const frameworkVersion = process.argv[2] ?? "9.38.0";
const liteVersion = process.argv[3] ?? "1.26.0";
const selectedProvider = process.argv[4];

const packages = [
    ["@babylonjs/core", "?bundle=false"],
    ["@babylonjs/loaders/glTF", `?bundle=false&deps=@babylonjs/core@${frameworkVersion}`],
    ["@babylonjs/gui/2D", `?bundle=false&deps=@babylonjs/core@${frameworkVersion}`],
    ["@babylonjs/materials/grid", `?bundle=false&deps=@babylonjs/core@${frameworkVersion}`],
    ["@babylonjs/inspector", `?bundle=false&deps=@babylonjs/core@${frameworkVersion}`],
];

function splitPackage(specifier) {
    const segments = specifier.split("/");
    const packageName = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
    return [packageName, specifier.slice(packageName.length)];
}

const providers = {
    "esm.sh": Object.fromEntries([
        ...packages.map(([specifier, query]) => {
            const [packageName, subpath] = splitPackage(specifier);
            return [specifier, `https://esm.sh/${packageName}@${frameworkVersion}${subpath}${query}`];
        }),
        ["@babylonjs/lite-gl", `https://esm.sh/@babylonjs/lite-gl@${liteVersion}`],
    ]),
    jsDelivr: Object.fromEntries([
        ...packages.map(([specifier]) => {
            const [packageName, subpath] = splitPackage(specifier);
            return [specifier, `https://cdn.jsdelivr.net/npm/${packageName}@${frameworkVersion}${subpath}/+esm`];
        }),
        ["@babylonjs/lite-gl", `https://cdn.jsdelivr.net/npm/@babylonjs/lite-gl@${liteVersion}/+esm`],
    ]),
};

function pageHtml(importMap) {
    return `<!doctype html>
<canvas id="renderCanvas"></canvas>
<script type="importmap">${JSON.stringify({ imports: importMap })}</script>
<script type="module">
const started = performance.now();
try {
    const core = await import("@babylonjs/core");
    await import("@babylonjs/loaders/glTF");
    const gui = await import("@babylonjs/gui/2D");
    const materials = await import("@babylonjs/materials/grid");
    const inspector = await import("@babylonjs/inspector");
    const lite = await import("@babylonjs/lite-gl");
    window.__deliveryResult = {
        elapsedMs: performance.now() - started,
        gltfRegistered: core.SceneLoader.IsPluginForExtensionAvailable(".gltf"),
        guiSharesCore: gui.AdvancedDynamicTexture.prototype instanceof core.DynamicTexture,
        materialsShareCore: materials.GridMaterial.prototype instanceof core.Material,
        inspectorLoaded: typeof inspector.Inspector === "object" || typeof inspector.Inspector === "function",
        liteGlLoaded: typeof lite.createGLEngine === "function",
    };
} catch (error) {
    window.__deliveryResult = { elapsedMs: performance.now() - started, error: error.stack || String(error) };
}
</script>`;
}

async function runPage(context, importMap) {
    const page = await context.newPage();
    const client = await context.newCDPSession(page);
    const scripts = new Map();
    await client.send("Network.enable");
    client.on("Network.responseReceived", ({ requestId, response, type }) => {
        if (type === "Script") {
            scripts.set(requestId, { url: response.url, bytes: 0 });
        }
    });
    client.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
        const script = scripts.get(requestId);
        if (script) {
            script.bytes = encodedDataLength;
        }
    });

    await page.setContent(pageHtml(importMap), { waitUntil: "load" });
    await page.waitForFunction(() => "__deliveryResult" in window, undefined, { timeout: 120000 });
    const result = await page.evaluate(() => window.__deliveryResult);
    await page.waitForTimeout(250);
    await page.close();
    return {
        ...result,
        requestCount: scripts.size,
        transferredBytes: [...scripts.values()].reduce((total, script) => total + script.bytes, 0),
    };
}

const browser = await chromium.launch({ headless: true });
try {
    for (const [name, importMap] of Object.entries(providers)) {
        if (selectedProvider && selectedProvider !== name) {
            continue;
        }
        const context = await browser.newContext();
        const cold = await runPage(context, importMap);
        const warm = await runPage(context, importMap);
        console.log(JSON.stringify({ provider: name, frameworkVersion, liteVersion, cold, warm }));
        await context.close();
    }
} finally {
    await browser.close();
}
