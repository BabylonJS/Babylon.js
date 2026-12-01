import { expect, test } from "@playwright/test";

import { CreateFrameworkShimUrlAsync } from "../src/next/resolve/frameworkManifest";
import { FrameworkManifestFixture } from "./fixtures/frameworkManifest";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test("Playground resolver worker loads with the preview", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(nextUrl!, { waitUntil: "load" });

    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    await expect.poll(async () => page.evaluate(() => performance.getEntriesByType("resource").some((entry) => entry.name.includes("compiler.worker")))).toBe(true);
    const workerUrl = await page.evaluate(() => performance.getEntriesByType("resource").find((entry) => entry.name.includes("compiler.worker"))!.name);
    const compilation = await page.evaluate(async (url) => {
        const worker = new Worker(url, { type: "module" });
        try {
            type CompileResponse = { modules?: Record<string, string>; sourceMaps?: Record<string, string>; error?: { message: string; file: string } };
            const compileAsync = (files: Record<string, string>) =>
                new Promise<CompileResponse>((resolve) => {
                    worker.onmessage = (event) => resolve(event.data);
                    worker.postMessage({ id: 1, files });
                });
            return {
                esm: await compileAsync({ "index.ts": "const answer: number = 42; export { answer };", "globals.d.ts": "declare const version: string;" }),
                commonJs: await compileAsync({ "index.cjs": "module.exports = 42;" }),
                local: await compileAsync({
                    "index.ts": 'import "./helper.js"; export * from "./widgets"; export const load = async () => import("./helper.js", { ...await import("./widgets") });',
                    "helper.ts": "export const answer = 42;",
                    "widgets/index.jsx": "export const widget = 42;",
                }),
            };
        } finally {
            worker.terminate();
        }
    }, workerUrl);

    expect(compilation.esm.error).toBeUndefined();
    expect(compilation.esm.modules?.["index.ts"]).toContain("const answer = 42");
    expect(compilation.esm.modules).not.toHaveProperty(["globals.d.ts"]);
    expect(compilation.esm.sourceMaps?.["index.ts"]).toContain('"version":3');
    expect(compilation.esm.sourceMaps).not.toHaveProperty(["globals.d.ts"]);
    expect(compilation.commonJs.error).toMatchObject({ file: "index.cjs", message: expect.stringContaining("CommonJS files are not supported") });
    expect(compilation.local.error).toBeUndefined();
    expect(compilation.local.modules?.["index.ts"]).toContain('import "./helper.ts"');
    expect(compilation.local.modules?.["index.ts"]).toContain('from "./widgets/index.jsx"');
    expect(compilation.local.modules?.["index.ts"]).toContain('import("./helper.ts", { ...await import("./widgets/index.jsx") })');
    expect(compilation.local.sourceMaps?.["index.ts"]).toContain("./helper.js");
    expect(errors).toEqual([]);
});

test("Playground deep-import shims execute in an isolated frame with a single bundle instance", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const packageName = "@babylonjs/loaders";
    const bundleUrl = "https://bundle.example.test/esm/babylonjs.loaders.esm.js";
    const manifestUrl = `data:application/json,${encodeURIComponent(JSON.stringify(FrameworkManifestFixture))}`;
    const paths = ["glTF/1.0/glTFLoader.js", "glTF/2.0/glTFLoader", "BVH/bvhFileLoader.types"];
    const entries = await Promise.all(
        paths.map(async (path) => {
            const specifier = `${packageName}/${path}`;
            return [specifier, await CreateFrameworkShimUrlAsync(manifestUrl, packageName, specifier, bundleUrl)];
        })
    );
    const imports = Object.fromEntries([[packageName, bundleUrl], ...entries]);
    await page.route(bundleUrl, (route) =>
        route.fulfill({
            contentType: "text/javascript",
            headers: { "Access-Control-Allow-Origin": "*" },
            body: `
                globalThis.bundleLoads = (globalThis.bundleLoads ?? 0) + 1;
                export class GLTFLoader__glTF_1_0_glTFLoader_pure_da24f649 {}
                export class GLTFLoader__glTF_2_0_glTFLoader_pure_eb486dd1 {}
                export const GLTF1 = { GLTFLoader: GLTFLoader__glTF_1_0_glTFLoader_pure_da24f649 };
                export const GLTF2 = { GLTFLoader: GLTFLoader__glTF_2_0_glTFLoader_pure_eb486dd1 };
                export const GLTFLoaderBase = 1, GLTFLoaderExtension = 2, RegisterGLTF1Loader = 3;
                export const GLTFFileLoader__glTF_2_0_glTFLoader_pure_eb486dd1 = 4;
                export const ArrayItem = 5, LoadBoundingInfoFromPositionAccessor = 6, RegisterGLTF2Loader = 7;`,
        })
    );
    await page.goto(nextUrl!, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    await page.evaluate((map) => {
        const frame = document.createElement("iframe");
        frame.id = "shim-test";
        frame.sandbox.add("allow-scripts");
        frame.srcdoc = `<!doctype html><body>
            <script type="importmap">${JSON.stringify({ imports: map })}</script>
            <script type="module">
                import "@babylonjs/loaders/BVH/bvhFileLoader.types";
                import { GLTFLoader as Loader1 } from "@babylonjs/loaders/glTF/1.0/glTFLoader.js";
                import * as v2 from "@babylonjs/loaders/glTF/2.0/glTFLoader";
                import { GLTF1, GLTF2 } from "@babylonjs/loaders";
                document.body.dataset.result = String(
                    globalThis.bundleLoads === 1 && Loader1 !== v2.GLTFLoader &&
                    Loader1 === GLTF1.GLTFLoader && v2.GLTFLoader === GLTF2.GLTFLoader && !("GLTF1" in v2)
                );
            </script>`;
        document.body.appendChild(frame);
    }, imports);
    await expect(page.frameLocator("#shim-test").locator("body")).toHaveAttribute("data-result", "true");
});
