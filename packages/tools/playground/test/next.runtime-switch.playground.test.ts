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

function BundleClassicRuntime() {
    return buildSync({
        stdin: {
            contents: `
                import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
                import { Engine } from "core/Engines/engine";
                import { HemisphericLight } from "core/Lights/hemisphericLight";
                import "core/Materials/standardMaterial";
                import { Color4 } from "core/Maths/math.color";
                import { Vector3 } from "core/Maths/math.vector";
                import { MeshBuilder } from "core/Meshes/meshBuilder";
                import { Scene } from "core/scene";
                globalThis.BABYLON = { ArcRotateCamera, Color4, Engine, HemisphericLight, MeshBuilder, Scene, Vector3 };
            `,
            resolveDir: __dirname,
        },
        alias: { core: path.resolve(__dirname, "../../../dev/core/src") },
        bundle: true,
        format: "iife",
        platform: "browser",
        write: false,
    }).outputFiles[0].text;
}

test("Playground replaces a classic run with a Babylon ESM run in the same session", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    test.setTimeout(120_000);
    const origin = new URL(nextUrl!).origin;
    const hostUrl = `${origin}/__runtime-switch-host.html`;
    const runnerUrl = `${origin}/__runtime-switch-runner.html`;
    const classicUrl = `${origin}/__runtime-switch-classic.js`;
    const esmBundleBaseUrl = await MountEsmBundlesAsync(page, `${origin}/__runtime-switch-esm/`);
    test.skip(!esmBundleBaseUrl, "The runtime-switch browser test requires deployed or local snapshot ESM bundles.");
    const esmUrl = `${esmBundleBaseUrl}babylon.esm.js`;
    const hostCode = Bundle("fixtures/nextRunHost.ts", runnerUrl);
    const runnerCode = Bundle("../src/next/runtime/runner/main.ts", runnerUrl);
    const classicCode = BundleClassicRuntime();

    await page.route(hostUrl, (route) => route.fulfill({ contentType: "text/html", body: `<main></main><script type="module" src="/__runtime-switch-host.js"></script>` }));
    await page.route(`${origin}/__runtime-switch-host.js`, (route) => route.fulfill({ contentType: "application/javascript", body: hostCode }));
    await page.route(runnerUrl, (route) =>
        route.fulfill({
            contentType: "text/html",
            body: `<canvas width="480" height="320"></canvas><script type="module" src="/__runtime-switch-runner.js"></script>`,
        })
    );
    await page.route(`${origin}/__runtime-switch-runner.js`, (route) => route.fulfill({ contentType: "application/javascript", body: runnerCode }));
    await page.route(classicUrl, (route) => route.fulfill({ contentType: "application/javascript", body: classicCode }));

    const classicSnapshot: IExecutionSnapshot = {
        runtime: "classic",
        backend: "webgl2",
        framework: { channel: "local" },
        entry: "index.js",
        modules: {
            "index.js": `export const classicRuntime = ${JSON.stringify({
                source: `var createScene = function () {
                    canvas.dataset.runtime = "classic";
                    var scene = new BABYLON.Scene(engine);
                    scene.clearColor = new BABYLON.Color4(0.15, 0.05, 0.05, 1);
                    var camera = new BABYLON.ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 4, BABYLON.Vector3.Zero(), scene);
                    camera.attachControl(canvas, true);
                    new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, 0), scene);
                    BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 1.5 }, scene);
                    return scene;
                };`,
                scripts: [classicUrl],
                scriptBaseUrl: origin,
                assetBaseUrl: origin,
            })};`,
        },
        importMap: {},
        resolution: { policyVersion: 1, dependencies: {} },
    };
    const esmSnapshot: IExecutionSnapshot = {
        runtime: "babylon-esm",
        backend: "webgl2",
        framework: { channel: "local" },
        entry: "index.js",
        modules: {
            "index.js": `import { ArcRotateCamera, Color4, HemisphericLight, MeshBuilder, Scene, Vector3 } from "@babylonjs/core";
                export function createScene(engine, canvas) {
                    canvas.dataset.runtime = "babylon-esm";
                    const scene = new Scene(engine);
                    scene.clearColor = new Color4(0.05, 0.15, 0.05, 1);
                    const camera = new ArcRotateCamera("camera", -Math.PI / 2, Math.PI / 2.5, 4, Vector3.Zero(), scene);
                    camera.attachControl(canvas, true);
                    new HemisphericLight("light", new Vector3(0, 1, 0), scene);
                    MeshBuilder.CreateSphere("sphere", { diameter: 1.5 }, scene);
                    return scene;
                }`,
        },
        importMap: {
            "@babylonjs/core": esmUrl,
            "@babylonjs/inspector": esmUrl,
        },
        resolution: { policyVersion: 3, dependencies: {} },
    };

    await page.goto(hostUrl);
    await page.evaluate(() => {
        const context = window as IFixtureWindow;
        context.service = new context.RunService();
        context.service.attach(document.querySelector("main")!);
    });

    await page.evaluate(async (snapshot) => await (window as IFixtureWindow).service.runAsync(snapshot), classicSnapshot);
    expect(
        await page.evaluate(() => {
            const { state, backend, errors } = (window as IFixtureWindow).service;
            return { state, backend, errors };
        })
    ).toEqual({ state: "running", backend: "webgl2", errors: [] });
    const firstFrameUrl = page
        .frames()
        .find((frame) => frame.url().startsWith(`${runnerUrl}#`))!
        .url();
    await expect(page.frameLocator("main iframe").locator("canvas")).toHaveAttribute("data-runtime", "classic");

    await page.evaluate(async (snapshot) => await (window as IFixtureWindow).service.runAsync(snapshot), esmSnapshot);
    await expect(page.locator("main iframe")).toHaveCount(1);
    await expect(page.frameLocator("main iframe").locator("canvas")).toHaveAttribute("data-runtime", "babylon-esm");
    expect(page.frames().some((frame) => frame.url() === firstFrameUrl)).toBe(false);
    expect(
        await page.evaluate(() => {
            const { state, backend, errors } = (window as IFixtureWindow).service;
            return { state, backend, errors };
        })
    ).toEqual({ state: "running", backend: "webgl2", errors: [] });

    await page.evaluate(async () => await (window as IFixtureWindow).service.stopAsync());
    await expect(page.locator("iframe")).toHaveCount(0);
});
