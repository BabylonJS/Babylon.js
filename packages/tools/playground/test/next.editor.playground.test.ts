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
        const pinnedRequests = [`${base}/package.json`, `${base}/index.d.ts`, `${base}/context.d.ts`];
        await expect.poll(() => requests).toEqual(pinnedRequests);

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
        expect(requests).toEqual(pinnedRequests);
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
