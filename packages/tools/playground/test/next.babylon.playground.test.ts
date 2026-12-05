import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";

import { type IExecutionSnapshot } from "../src/next/contracts/runner";
import { type RunService } from "../src/next/runtime/runService";
import { MountEsmBundlesAsync } from "./fixtures/nextEsmBundles";

const nextUrl = process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" : undefined);

interface IFixtureWindow extends Window {
    RunService: typeof RunService;
    service: RunService;
}

function Bundle(entry: string, runnerUrl: string) {
    return buildSync({
        entryPoints: [path.resolve(__dirname, entry)],
        alias: { core: path.resolve(__dirname, "../../../dev/core/src") },
        define: { "import.meta.env.VITE_PLAYGROUND_RUNNER_URL": JSON.stringify(runnerUrl) },
        bundle: true,
        format: "esm",
        platform: "browser",
        write: false,
    }).outputFiles[0].text;
}

test("Babylon ESM adapter renders with one core instance and lazy Inspector", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const origin = new URL(nextUrl!).origin;
    const hostUrl = `${origin}/__babylon-esm-host.html`;
    const runnerUrl = `${origin}/__babylon-esm-runner.html`;
    const hostCode = Bundle("fixtures/nextRunHost.ts", runnerUrl);
    const runnerCode = Bundle("../src/next/runtime/runner/main.ts", runnerUrl);
    const bundleBaseUrl = await MountEsmBundlesAsync(page, `${origin}/__babylon-esm/`);
    test.skip(!bundleBaseUrl, "The Babylon ESM browser test requires deployed or local snapshot ESM bundles.");
    const coreUrl = `${bundleBaseUrl}babylon.esm.js`;
    const inspectorUrl = `${bundleBaseUrl}babylon.inspector-v2.esm.js`;
    const inspectorRequests: string[] = [];
    page.on("request", (request) => {
        if (request.url() === inspectorUrl) {
            inspectorRequests.push(request.url());
        }
    });
    await page.route(hostUrl, (route) => route.fulfill({ contentType: "text/html", body: `<main></main><script type="module" src="/__babylon-esm-host.js"></script>` }));
    await page.route(`${origin}/__babylon-esm-host.js`, (route) => route.fulfill({ contentType: "application/javascript", body: hostCode }));
    await page.route(runnerUrl, (route) =>
        route.fulfill({
            contentType: "text/html",
            body: `<canvas width="480" height="320"></canvas><script type="module" src="/__babylon-esm-runner.js"></script>`,
        })
    );
    await page.route(`${origin}/__babylon-esm-runner.js`, (route) => route.fulfill({ contentType: "application/javascript", body: runnerCode }));

    const snapshot: IExecutionSnapshot = {
        runtime: "babylon-esm",
        backend: "webgl2",
        framework: { channel: "local" },
        entry: "index.js",
        modules: {
            "index.js": `
                import { ArcRotateCamera, Color4, Engine, HemisphericLight, MeshBuilder, Scene, Vector3 } from "@babylonjs/core";
                export function createScene(engine, canvas) {
                    canvas.dataset.singleCore = String(engine.constructor === Engine);
                    const scene = new Scene(engine);
                    scene.clearColor = new Color4(0.05, 0.1, 0.2, 1);
                    const camera = new ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 4, Vector3.Zero(), scene);
                    camera.attachControl(canvas, true);
                    new HemisphericLight("light", new Vector3(0, 1, 0), scene);
                    const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 1.5 }, scene);
                    sphere.position.y = 0.2;
                    return scene;
                }`,
        },
        importMap: {
            "@babylonjs/core": coreUrl,
            "@babylonjs/inspector": inspectorUrl,
        },
        resolution: {
            policyVersion: 3,
            dependencies: {
                "@babylonjs/core": { specifier: "@babylonjs/core", url: coreUrl, immutable: false },
                "@babylonjs/inspector": { specifier: "@babylonjs/inspector", url: inspectorUrl, immutable: false },
            },
        },
    };

    await page.goto(hostUrl);
    await page.evaluate(() => {
        const context = window as IFixtureWindow;
        context.service = new context.RunService();
        context.service.attach(document.querySelector("main")!);
    });
    await page.evaluate(async (execution) => await (window as IFixtureWindow).service.runAsync(execution), snapshot);

    const status = await page.evaluate(() => {
        const { state, backend, errors } = (window as IFixtureWindow).service;
        return { state, backend, errors };
    });
    expect(status).toEqual({ state: "running", backend: "webgl2", errors: [] });
    const frame = page.frameLocator("main iframe");
    const canvas = frame.locator("canvas");
    await expect(canvas).toHaveAttribute("data-single-core", "true");
    expect(inspectorRequests).toHaveLength(0);
    const pixel = await canvas.evaluate((element: HTMLCanvasElement) => {
        const gl = element.getContext("webgl2", { preserveDrawingBuffer: true })!;
        const value = new Uint8Array(4);
        gl.readPixels(element.width / 2, element.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, value);
        return Array.from(value);
    });
    expect(pixel.slice(0, 3).some((channel) => channel > 0)).toBe(true);

    await page.evaluate(async () => await (window as IFixtureWindow).service.setInspectorVisibleAsync(true));
    await expect.poll(() => inspectorRequests.length).toBe(1);
    await expect(frame.getByRole("tree", { name: "Scene Explorer Tree" })).toBeVisible();
    await expect
        .poll(async () => {
            return await page.evaluate(() => (window as IFixtureWindow).service.errors);
        })
        .toEqual([]);
    await page.evaluate(async () => await (window as IFixtureWindow).service.setInspectorVisibleAsync(true));
    expect(inspectorRequests).toHaveLength(1);
    await page.evaluate(async () => await (window as IFixtureWindow).service.setInspectorVisibleAsync(false));
    await expect(frame.getByRole("tree", { name: "Scene Explorer Tree" })).toHaveCount(0);
    if (process.env.PLAYGROUND_ESM_SCREENSHOT) {
        await page.screenshot({ path: process.env.PLAYGROUND_ESM_SCREENSHOT });
    }
    await page.evaluate(async () => await (window as IFixtureWindow).service.stopAsync());
    await expect(page.locator("iframe")).toHaveCount(0);
});
