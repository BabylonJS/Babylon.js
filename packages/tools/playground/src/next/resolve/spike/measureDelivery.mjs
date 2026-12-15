#!/usr/bin/env node

import { once } from "node:events";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { chromium, errors } from "playwright";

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

if (selectedProvider !== undefined && !Object.hasOwn(providers, selectedProvider)) {
    throw new Error(`Unknown provider '${selectedProvider}'. Use ${Object.keys(providers).join(" or ")}.`);
}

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

const observationTimeoutMs = 120000;

async function runPage(context, pageUrl) {
    const page = await context.newPage();
    const scripts = new Map();
    try {
        const client = await context.newCDPSession(page);
        await client.send("Network.enable");
        client.on("Network.requestWillBeSent", ({ requestId, request, type }) => {
            if (type === "Script") {
                scripts.set(requestId, { url: request.url, cached: false });
            }
        });
        client.on("Network.responseReceived", ({ requestId, response, type }) => {
            if (type === "Script") {
                const script = scripts.get(requestId) ?? { url: response.url, cached: false };
                script.url = response.url;
                script.cached ||= response.fromDiskCache || response.fromPrefetchCache || false;
                scripts.set(requestId, script);
            }
        });
        client.on("Network.requestServedFromCache", ({ requestId }) => {
            const script = scripts.get(requestId);
            if (script) {
                script.cached = true;
            }
        });
        client.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
            const script = scripts.get(requestId);
            if (script) {
                script.completedBytes = encodedDataLength;
            }
        });
        client.on("Network.loadingFailed", ({ requestId }) => {
            const script = scripts.get(requestId);
            if (script) {
                script.failed = true;
            }
        });

        await page.goto(pageUrl, { waitUntil: "commit" });
        const started = performance.now();
        let result;
        try {
            const handle = await page.waitForFunction(() => window.__deliveryResult, undefined, { timeout: observationTimeoutMs });
            result = await handle.jsonValue();
        } catch (error) {
            if (!(error instanceof errors.TimeoutError)) {
                throw error;
            }
            result = { timedOut: true, elapsedMs: Math.round(performance.now() - started), observationTimeoutMs };
        }

        const requests = [...scripts.values()];
        return {
            ...result,
            requestCount: requests.length,
            cachedRequestCount: requests.filter((request) => request.cached).length,
            unfinishedRequestCount: requests.filter((request) => request.completedBytes === undefined && !request.failed).length,
            completedRequestBytes: requests.reduce((total, request) => total + (request.completedBytes ?? 0), 0),
            moduleUrls: [...new Set(requests.map((request) => request.url))],
        };
    } finally {
        await page.close();
    }
}

const browser = await chromium.launch({ headless: true });
try {
    const server = createServer((request, response) => {
        const name = request.url?.slice(1);
        if (!Object.hasOwn(providers, name)) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(pageHtml(providers[name]));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
        for (const name of Object.keys(providers)) {
            if (selectedProvider !== undefined && selectedProvider !== name) {
                continue;
            }
            const context = await browser.newContext();
            const pageUrl = `http://127.0.0.1:${server.address().port}/${name}`;
            try {
                const first = await runPage(context, pageUrl);
                const rerun = await runPage(context, pageUrl);
                console.log(JSON.stringify({ provider: name, frameworkVersion, liteVersion, first, rerun }));
            } finally {
                await context.close();
            }
        }
    } finally {
        server.close();
    }
} finally {
    await browser.close();
}
