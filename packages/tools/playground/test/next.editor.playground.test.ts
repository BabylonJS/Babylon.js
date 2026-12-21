import { expect, test } from "@playwright/test";
import { BuildPlaygroundDocumentEnvelope, ParsePlaygroundDocumentResponse } from "@tools/snippet-loader";

import { CreateDefaultDocument } from "../src/next/document/templates";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

const BabylonDeclarations = `declare namespace BABYLON {
    class Engine {}
    class Scene { constructor(engine: Engine); }
    class Vector3 { constructor(x: number, y: number, z: number); static Zero(): Vector3; }
    class ArcRotateCamera {
        constructor(name: string, alpha: number, beta: number, radius: number, target: Vector3, scene: Scene);
        attachControl(canvas: HTMLCanvasElement, noPreventDefault: boolean): void;
    }
    class HemisphericLight { constructor(name: string, direction: Vector3, scene: Scene); }
    class MeshBuilder {
        static CreateBox(name: string): { position: { x: number } };
        static CreateSphere(name: string, options: object, scene: Scene): object;
        static CreateGround(name: string, options: object, scene: Scene): object;
    }
    class RayHelper {}
    class DebugLayer {}
    class DirectionalLightFrustumViewer {}
    namespace Debug {
        class AxesViewer {}
        class PhysicsViewer {}
    }
    namespace GLTF2 {
        interface IAccessor { type: string; }
        namespace Loader {
            interface IAccessor { index: number; }
        }
    }
}`;
const GuiDeclarations = `declare namespace BABYLON.GUI {
    class AdvancedDynamicTexture {
        static CreateFullscreenUI(name: string): AdvancedDynamicTexture;
    }
}`;

test.describe("Playground next editor", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    test("completes Lite GL exports and diagnoses misuse with the same pin that Save captures", async ({ page }) => {
        const packageName = "@babylonjs/lite-gl";
        const base = `https://esm.sh/${packageName}@1.26.0`;
        const requests: string[] = [];
        let registryRequests = 0;
        let savedPayload: string | undefined;
        await page.route("https://snippet.babylonjs.com/TYPEDGL/0", (route) => route.fulfill({ json: BuildPlaygroundDocumentEnvelope(CreateDefaultDocument("esm-module")) }));
        await page.route("https://snippet.babylonjs.com/TYPEDGL", async (route) => {
            savedPayload = route.request().postDataJSON().payload;
            await route.fulfill({ json: { id: "TYPEDGL", version: 1 } });
        });
        await page.route(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, (route) => {
            registryRequests++;
            return route.fulfill({ json: { version: registryRequests === 1 ? "1.26.0" : "99.0.0" } });
        });
        await page.route(`${base}/**`, async (route) => {
            const url = route.request().url();
            requests.push(url);
            switch (url) {
                case `${base}/package.json`:
                    await route.fulfill({ json: { exports: { ".": { types: "./index.d.ts" } } } });
                    break;
                case `${base}/index.d.ts`:
                    await route.fulfill({
                        body: 'export { createGLEngine, disposeGLEngine } from "./context.d.ts"; export declare function clearEngine(engine: WebGL2RenderingContext, options: object): void;',
                    });
                    break;
                case `${base}/context.d.ts`:
                    await route.fulfill({
                        body: "export declare function createGLEngine(canvas: HTMLCanvasElement): WebGL2RenderingContext; export declare function disposeGLEngine(engine: WebGL2RenderingContext): void;",
                    });
                    break;
                default:
                    await route.fulfill({ status: 404 });
                    break;
            }
        });
        const url = new URL(nextUrl!);
        url.hash = "TYPEDGL";
        await page.goto(url.href);
        await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30_000 });
        const editor = page.getByTestId("playground-next-monaco");
        const input = editor.getByRole("textbox");
        await expect(editor.locator(".view-lines")).toContainText("const engine = createGLEngine(canvas)");
        const pinnedRequests = [`${base}/package.json`, `${base}/index.d.ts`, `${base}/context.d.ts`].sort();
        await expect.poll(() => [...requests].sort()).toEqual(pinnedRequests);
        expect(requests).toHaveLength(pinnedRequests.length);

        await input.press("Control+End");
        await page.keyboard.insertText(`\nimport * as LiteGL from "${packageName}";\nLiteGL`);
        await page.keyboard.type(".");
        await expect(editor.getByRole("listitem", { name: /createGLEngine/ })).toBeVisible({ timeout: 15_000 });
        await input.press("Escape");
        await page.keyboard.insertText('createGLEngine("not a canvas");');
        const errors = editor.locator(".squiggly-error");
        await expect(errors).toHaveCount(1, { timeout: 15_000 });
        await input.press("Shift+Home");
        await page.keyboard.insertText('LiteGL.createGLEngine(document.createElement("canvas"));');
        await expect(editor.locator(".view-lines")).toContainText('LiteGL.createGLEngine(document.createElement("canvas"));');
        await expect(errors).toHaveCount(0, { timeout: 15_000 });
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(page).toHaveURL(/#TYPEDGL#1$/);
        expect(ParsePlaygroundDocumentResponse({ payload: savedPayload! })).toMatchObject({
            resolution: { dependencies: { [packageName]: { version: "1.26.0", url: base } } },
        });
        expect(registryRequests).toBe(1);
        expect([...requests].sort()).toEqual(pinnedRequests);
        expect(requests).toHaveLength(pinnedRequests.length);
    });

    test("types authored type-only imports and re-exports while another file cannot compile", async ({ page }) => {
        const name = "editor-types";
        const base = `https://esm.sh/${name}@1.0.0`;
        const document = CreateDefaultDocument("esm-module");
        const entry = "index.ts";
        const files = { [entry]: "export {};\n", "broken.ts": 'import "./missing";\nimport "node:fs";\nconst invalid = ;' };
        await page.route("https://snippet.babylonjs.com/AUTHOREDTYPES/0", (route) =>
            route.fulfill({ json: BuildPlaygroundDocumentEnvelope({ ...document, language: "TS", entry, files }) })
        );
        await page.route(`https://registry.npmjs.org/${name}/latest`, (route) => route.fulfill({ json: { version: "1.0.0" } }));
        await page.route(`${base}/package.json`, (route) =>
            route.fulfill({ json: { types: "./index.d.ts", exports: { "./settings": { types: "./settings.d.ts" }, "./feature": { types: "./feature.d.ts" } } } })
        );
        await page.route(`${base}/index.d.ts`, (route) => route.fulfill({ body: "export interface Options { label: string; }" }));
        await page.route(`${base}/settings.d.ts`, (route) => route.fulfill({ body: "export interface Settings { count: number; }" }));
        await page.route(`${base}/feature.d.ts`, (route) => route.fulfill({ body: "export interface Feature { enabled: boolean; }" }));
        const url = new URL(nextUrl!);
        url.hash = "AUTHOREDTYPES";
        await page.goto(url.href);
        const editor = page.getByTestId("playground-next-monaco");
        const input = editor.getByRole("textbox");
        await expect(editor.locator(".view-lines")).toContainText("export {};");
        await input.press("Control+End");
        const declarations = Promise.all(["index", "settings", "feature"].map((file) => page.waitForResponse(`${base}/${file}.d.ts`)));
        await page.keyboard.insertText(
            `import type { Options } from "${name}";\nimport { Settings } from "${name}/settings";\nexport type { Feature } from "${name}/feature";\nconst settings: Settings = { count: 1 };\nconst options: Options = { label: settings.count };`
        );
        await declarations;
        const errors = editor.locator(".squiggly-error");
        await expect(errors).toHaveCount(1, { timeout: 15_000 });
        await input.press("Shift+Home");
        await page.keyboard.insertText("const options: Options = { label: String(settings.count) };");
        await expect(errors).toHaveCount(0, { timeout: 15_000 });
    });

    test("prefers the runtime pin over an erased import and keeps typings with a stylesheet side effect", async ({ page }) => {
        const name = "editor-types";
        const cdn = `https://esm.sh/${name}`;
        const base = `${cdn}@2.0.0`;
        const document = CreateDefaultDocument("esm-module");
        const entry = "index.ts";
        const source = `import { Settings } from "${name}";\nimport { limit } from "${name}/runtime";\nconst settings: Settings = { count: limit };\n`;
        await page.route("https://snippet.babylonjs.com/TYPERUNTIMEPIN/0", (route) =>
            route.fulfill({
                json: BuildPlaygroundDocumentEnvelope({
                    ...document,
                    language: "TS",
                    entry,
                    files: { [entry]: source },
                    resolution: {
                        policyVersion: 3,
                        dependencies: {
                            [name]: { specifier: name, version: "1.0.0", url: `${cdn}@1.0.0`, immutable: true },
                            [`${name}/runtime`]: { specifier: `${name}/runtime`, version: "2.0.0", url: `${base}/runtime`, immutable: true },
                        },
                    },
                }),
            })
        );
        const requests: string[] = [];
        await page.route(new RegExp(`^${cdn}@`), (route) => {
            const url = route.request().url();
            requests.push(url);
            switch (url) {
                case `${base}/package.json`:
                    return route.fulfill({ json: { types: "./index.d.ts", exports: { "./runtime": { types: "./runtime.d.ts" } } } });
                case `${base}/index.d.ts`:
                    return route.fulfill({ body: 'import "./theme.css"; export interface Settings { count: number; }' });
                case `${base}/runtime.d.ts`:
                    return route.fulfill({ body: "export declare const limit: number;" });
                default:
                    return route.fulfill({ status: 404 });
            }
        });
        const url = new URL(nextUrl!);
        url.hash = "TYPERUNTIMEPIN";
        await page.goto(url.href);
        const editor = page.getByTestId("playground-next-monaco");
        await expect(editor.locator(".view-lines")).toContainText("count: limit");
        await expect.poll(() => [...requests].sort()).toEqual([`${base}/package.json`, `${base}/index.d.ts`, `${base}/runtime.d.ts`].sort());
        const input = editor.getByRole("textbox");
        await input.press("Control+End");
        await page.keyboard.insertText('const wrong: Settings = { count: "not a number" };');
        const errors = editor.locator(".squiggly-error");
        await expect(errors).toHaveCount(1, { timeout: 15_000 });
        await input.press("Shift+Home");
        await page.keyboard.insertText("const corrected: Settings = { count: 1 };");
        await expect(errors).toHaveCount(0, { timeout: 15_000 });
        expect([...requests].sort()).toEqual([`${base}/package.json`, `${base}/index.d.ts`, `${base}/runtime.d.ts`].sort());
    });

    test("retries a transient declaration failure on the next edit to unchanged pins", async ({ page }) => {
        const packageName = "nanoid";
        const base = `https://esm.sh/${packageName}@5.1.5`;
        const source = 'import { nanoid } from "nanoid/non-secure";\nexport default function () { nanoid("wrong"); }\n';
        const document = CreateDefaultDocument("esm-module");
        let declarationRequests = 0;
        await page.route("https://snippet.babylonjs.com/TYPERETRY/0", (route) =>
            route.fulfill({ json: BuildPlaygroundDocumentEnvelope({ ...document, files: { [document.entry]: source } }) })
        );
        await page.route(`https://registry.npmjs.org/${packageName}/latest`, (route) => route.fulfill({ json: { version: "5.1.5" } }));
        await page.route(`${base}/package.json`, (route) => route.fulfill({ json: { exports: { "./non-secure": "./non-secure/index.js" } } }));
        await page.route(`${base}/non-secure/index.d.ts`, (route) =>
            route.fulfill(++declarationRequests === 1 ? { status: 503 } : { body: "export declare function nanoid(size?: number): string;" })
        );
        const failed = page.waitForEvent("console", (message) => message.text().includes(`could not load declarations for ${base}`));
        const url = new URL(nextUrl!);
        url.hash = "TYPERETRY";
        await page.goto(url.href);
        const editor = page.getByTestId("playground-next-monaco");
        await expect(editor.locator(".view-lines")).toContainText('nanoid("wrong")');
        await failed;
        await editor.getByRole("textbox").press("Control+End");
        await page.keyboard.insertText("\n// Retry without changing imports.");
        await expect(editor.locator(".squiggly-error")).toHaveCount(1, { timeout: 15_000 });
        expect(declarationRequests).toBe(2);
    });

    test("cancels the outgoing declaration fetch when switching documents", async ({ page }) => {
        const packageName = "@babylonjs/lite-gl";
        const base = `https://esm.sh/${packageName}@1.26.0`;
        const declaration = `${base}/index.d.ts`;
        const releaseFetch = Promise.withResolvers<void>();
        await page.route("https://snippet.babylonjs.com/SLOWTYPES/0", (route) => route.fulfill({ json: BuildPlaygroundDocumentEnvelope(CreateDefaultDocument("esm-module")) }));
        await page.route("https://snippet.babylonjs.com/NEWTYPES/0", (route) => route.fulfill({ json: BuildPlaygroundDocumentEnvelope(CreateDefaultDocument("classic")) }));
        await page.route(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, (route) => route.fulfill({ json: { version: "1.26.0" } }));
        await page.route(`${base}/package.json`, (route) => route.fulfill({ json: { types: "./index.d.ts" } }));
        await page.route(declaration, async () => {
            await releaseFetch.promise;
        });
        const url = new URL(nextUrl!);
        url.hash = "SLOWTYPES";
        try {
            await Promise.all([page.waitForRequest(declaration), page.goto(url.href)]);
            const cancelled = page.waitForEvent("requestfailed", { predicate: (request) => request.url() === declaration, timeout: 5_000 });
            await page.evaluate(() => (location.hash = "NEWTYPES"));
            const [request] = await Promise.all([cancelled, expect(page.getByTestId("playground-next-monaco").locator(".view-lines")).toContainText("BABYLON.ArcRotateCamera")]);
            expect(request.failure()?.errorText).toMatch(/abort|cancel/i);
        } finally {
            releaseFetch.resolve();
        }
    });

    for (const [runtime, version, rootShim] of [
        ["classic", "9.37.0", false],
        ["classic", "9.37.0", true],
        ["babylon-esm", "9.38.1", false],
    ] as const) {
        test(`type-checks the ${runtime} document against its exact framework pin${rootShim ? " with a root import override" : ""}`, async ({ page }) => {
            const defaultDocument = CreateDefaultDocument(runtime);
            const deepImport = "@babylonjs/core/Meshes/meshBuilder";
            const document = {
                ...defaultDocument,
                framework: { channel: "stable" as const, version },
                imports: rootShim
                    ? { "@babylonjs/core": "https://example.com/classic-core.js", [deepImport]: `https://cdn.babylonjs.com/v${version}/esm/babylon.esm.js` }
                    : defaultDocument.imports,
                files:
                    runtime === "classic"
                        ? {
                              [defaultDocument.entry]: rootShim
                                  ? `import { Vector3 } from "@babylonjs/core";\nimport { MeshBuilder } from "${deepImport}";\n${defaultDocument.files[defaultDocument.entry]}\nMeshBuilder.CreateBox("box");`
                                  : `import { Vector3 as ImportedVector3 } from "@babylonjs/core";\n${defaultDocument.files[defaultDocument.entry]}\nconst importedVector = new ImportedVector3(0, 0, 0);`,
                          }
                        : defaultDocument.files,
            };
            const declarationRequests: string[] = [];
            await page.route("https://snippet.babylonjs.com/TYPINGS/0", (route) => route.fulfill({ json: BuildPlaygroundDocumentEnvelope(document) }));
            await page.route("**/*.d.ts", async (route) => {
                const url = new URL(route.request().url());
                if (url.pathname.endsWith("/babylon.d.ts")) {
                    declarationRequests.push(url.href);
                }
                await route.fulfill({
                    contentType: "text/plain",
                    body: url.pathname === `/v${version}/babylon.d.ts` ? BabylonDeclarations : url.pathname === `/v${version}/gui/babylon.gui.d.ts` ? GuiDeclarations : "",
                });
            });
            const url = new URL(nextUrl!);
            url.hash = "TYPINGS";
            await page.goto(url.href);
            await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
            const editor = page.getByTestId("playground-next-monaco");
            const input = editor.getByRole("textbox");
            const errors = editor.locator(".squiggly-error");
            const pinnedDeclaration = `https://cdn.babylonjs.com/v${version}/babylon.d.ts`;
            await expect(editor.locator(".view-lines")).toContainText(runtime === "classic" ? "BABYLON.ArcRotateCamera" : "new ArcRotateCamera");
            await expect.poll(() => declarationRequests).toContain(pinnedDeclaration);
            // Prove the worker has diagnosed this model before checking for zero errors.
            await input.press("Control+End");
            await page.keyboard.insertText(`\n${runtime === "classic" && !rootShim ? "BABYLON." : ""}MeshBuilder.CreateSphere(123, {}, null);`);
            await expect(errors).toHaveCount(rootShim ? 2 : 1, { timeout: 15000 });
            await input.press("Control+End");
            await input.press("Shift+Home");
            await input.press("Backspace");
            await expect(editor.locator(".view-lines")).not.toContainText("CreateSphere(123");
            await expect(errors).toHaveCount(rootShim ? 1 : 0, { timeout: 15000 });
            const startupDeclaration = "https://cdn.babylonjs.com/v9.38.0/babylon.d.ts";
            expect(declarationRequests.filter((request) => request !== startupDeclaration)).toEqual([pinnedDeclaration]);
        });
    }

    test("runs Babylon completions and diagnostics using Monaco workers", async ({ page }, testInfo) => {
        const workers: string[] = [];
        const fallbackWarnings: string[] = [];
        await page.route("https://snippet.babylonjs.com/WORKER/0", (route) => route.fulfill({ json: BuildPlaygroundDocumentEnvelope(CreateDefaultDocument("babylon-esm")) }));
        await page.route("**/*.d.ts", async (route) => {
            const path = new URL(route.request().url()).pathname;
            await route.fulfill({ contentType: "text/plain", body: path === "/babylon.d.ts" ? BabylonDeclarations : path === "/gui/babylon.gui.d.ts" ? GuiDeclarations : "" });
        });
        page.on("worker", (worker) => workers.push(worker.url()));
        page.on("console", (message) => {
            if (message.text().includes("Could not create web worker")) {
                fallbackWarnings.push(message.text());
            }
        });

        const url = new URL(nextUrl!);
        url.hash = "WORKER";
        await page.goto(url.href, { waitUntil: "load" });
        await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
        const editor = page.getByTestId("playground-next-monaco");
        const input = editor.getByRole("textbox");
        await expect(editor.locator(".view-lines")).toContainText("new ArcRotateCamera");
        const resetDocumentAsync = async () => {
            await page.getByRole("button", { name: "New" }).click();
            await page.getByRole("button", { name: "Discard and start new" }).click();
            await expect(editor.locator(".view-lines")).toContainText("new ArcRotateCamera");
        };
        await input.press("Control+End");
        await page.keyboard.insertText('\nimport { AdvancedDynamicTexture } from "@babylonjs/gui";\nAdvancedDynamicTexture');
        await page.keyboard.type(".");
        await expect(editor.getByRole("listitem", { name: /CreateFullscreenUI/ })).toBeVisible({ timeout: 15000 });
        if (process.env.PLAYGROUND_CAPTURE_INTELLISENSE) {
            await page.screenshot({ path: testInfo.outputPath("babylon-completion.png"), fullPage: true });
        }
        await resetDocumentAsync();
        await input.press("Control+End");
        await page.keyboard.insertText('\nimport { MeshBuilder as DeepMeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";\nDeepMeshBuilder.CreateBox(123);');
        await expect(editor.locator(".squiggly-error")).toHaveCount(1, { timeout: 15000 });

        await resetDocumentAsync();
        await input.press("Control+End");
        await page.keyboard.insertText('\nimport { MeshBuilder as DeepMeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";\nDeepMeshBuilder.CreateBox("box");');
        await expect(editor.locator(".squiggly-error")).toHaveCount(0, { timeout: 15000 });

        await resetDocumentAsync();
        await input.press("Control+End");
        await page.keyboard.insertText(
            '\nimport { RayHelper } from "@babylonjs/core/Debug/rayHelper";\n' +
                'import { DebugLayer } from "@babylonjs/core/Debug/debugLayer";\n' +
                'import { DirectionalLightFrustumViewer } from "@babylonjs/core/Debug/directionalLightFrustumViewer";\n' +
                'import { AxesViewer as AxesViewerJs } from "@babylonjs/core/Debug/axesViewer.js";\n' +
                'import { PhysicsViewer } from "@babylonjs/core/Debug/physicsViewer.pure";\n' +
                "new RayHelper(); new DebugLayer(); new DirectionalLightFrustumViewer(); new AxesViewerJs(); new PhysicsViewer();\n" +
                '/** @type {import("@babylonjs/loaders/glTF/2.0/glTFLoaderInterfaces").IAccessor} */\n' +
                "const loaderAccessor = { index: 0 };\n" +
                "const loaderIndex = loaderAccessor.index;\n" +
                "/** @type {BABYLON.GLTF2.IAccessor} */\n" +
                "const raw = { type: 'SCALAR' };"
        );
        const errors = editor.locator(".squiggly-error");
        await expect(errors).toHaveCount(0, { timeout: 15000 });
        await input.press("Control+End");
        await page.keyboard.insertText("\nconst rawIndex = raw.index;");
        await expect(errors.first()).toBeVisible({ timeout: 15000 });
        await input.press("Control+End");
        await input.press("Shift+Home");
        await input.press("Backspace");
        await expect(errors).toHaveCount(0, { timeout: 15000 });

        await resetDocumentAsync();
        await input.press("Control+End");
        await page.keyboard.insertText('\nconst box = MeshBuilder.CreateBox("box"); box.position.x = "wrong";');
        await expect(editor.locator(".squiggly-error").first()).toBeVisible({ timeout: 15000 });

        const hasWorker = (name: string) => workers.some((url) => /^https?:/.test(url) && new URL(url).pathname.includes(name));
        await expect.poll(() => hasWorker("editor.worker")).toBe(true);
        expect(hasWorker("ts.worker")).toBe(true);
        expect(fallbackWarnings).toEqual([]);
    });
});
