import { expect, test } from "@playwright/test";
import { BuildPlaygroundDocumentEnvelope } from "@tools/snippet-loader";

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
    }
}`;

test.describe("Playground next editor", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    for (const [runtime, version] of [
        ["classic", "9.38.0"],
        ["babylon-esm", "9.38.1"],
    ] as const) {
        test(`type-checks the default ${runtime} document against its exact framework pin`, async ({ page }) => {
            const document = { ...CreateDefaultDocument(runtime), framework: { channel: "stable" as const, version } };
            const declarationRequests: string[] = [];
            await page.route("https://snippet.babylonjs.com/TYPINGS/0", (route) => route.fulfill({ json: BuildPlaygroundDocumentEnvelope(document) }));
            await page.route("**/*.d.ts", async (route) => {
                const url = new URL(route.request().url());
                if (url.pathname.endsWith("/babylon.d.ts")) {
                    declarationRequests.push(url.href);
                }
                await route.fulfill({ contentType: "text/plain", body: url.pathname === `/v${version}/babylon.d.ts` ? BabylonDeclarations : "" });
            });
            const url = new URL(nextUrl!);
            url.hash = "TYPINGS";
            await page.goto(url.href);
            await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
            const editor = page.getByTestId("playground-next-monaco");
            const input = editor.getByRole("textbox");
            const errors = editor.locator(".squiggly-error");
            await expect(editor.locator(".view-lines")).toContainText(runtime === "classic" ? "BABYLON.ArcRotateCamera" : "new ArcRotateCamera");
            await expect.poll(() => declarationRequests).toContain(`https://cdn.babylonjs.com/v${version}/babylon.d.ts`);
            // Prove the worker has diagnosed this model before checking for zero errors.
            await input.press("Control+End");
            await page.keyboard.insertText(`\n${runtime === "classic" ? "BABYLON." : ""}MeshBuilder.CreateSphere(123, {}, null);`);
            await expect(errors).toHaveCount(1, { timeout: 15000 });
            await input.press("Control+End");
            await input.press("Shift+Home");
            await input.press("Backspace");
            await expect(editor.locator(".view-lines")).not.toContainText("CreateSphere(123");
            await expect(errors).toHaveCount(0, { timeout: 15000 });
            expect(declarationRequests.filter((request) => request.startsWith("https://cdn.babylonjs.com/"))).toEqual([`https://cdn.babylonjs.com/v${version}/babylon.d.ts`]);
        });
    }

    test("runs Babylon completions and diagnostics using Monaco workers", async ({ page }, testInfo) => {
        const workers: string[] = [];
        const fallbackWarnings: string[] = [];
        await page.route("**/*.d.ts", async (route) => {
            await route.fulfill({ contentType: "text/plain", body: new URL(route.request().url()).pathname === "/babylon.d.ts" ? BabylonDeclarations : "" });
        });
        page.on("worker", (worker) => workers.push(worker.url()));
        page.on("console", (message) => {
            if (message.text().includes("Could not create web worker")) {
                fallbackWarnings.push(message.text());
            }
        });

        await page.goto(nextUrl!, { waitUntil: "load" });
        await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
        const editor = page.getByTestId("playground-next-monaco");
        const input = editor.getByRole("textbox");
        await input.press("Control+End");
        await page.keyboard.insertText('\nimport { MeshBuilder as DeepMeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";\nDeepMeshBuilder');
        await page.keyboard.type(".");
        await expect(editor.getByRole("listitem", { name: /CreateBox/ })).toBeVisible({ timeout: 15000 });
        if (process.env.PLAYGROUND_CAPTURE_INTELLISENSE) {
            await page.screenshot({ path: testInfo.outputPath("babylon-completion.png"), fullPage: true });
        }

        await page.keyboard.press("Escape");
        await input.press("ControlOrMeta+a");
        await page.keyboard.insertText('const box = BABYLON.MeshBuilder.CreateBox("box"); box.position.x = "wrong";');
        await expect(editor.locator(".squiggly-error").first()).toBeVisible({ timeout: 15000 });

        const hasWorker = (name: string) => workers.some((url) => /^https?:/.test(url) && new URL(url).pathname.includes(name));
        await expect.poll(() => hasWorker("editor.worker")).toBe(true);
        expect(hasWorker("ts.worker")).toBe(true);
        expect(fallbackWarnings).toEqual([]);
    });
});
