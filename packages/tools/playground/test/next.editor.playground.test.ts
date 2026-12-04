import { expect, test } from "@playwright/test";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test.describe("Playground next editor", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    test("runs Babylon completions and diagnostics using Monaco workers", async ({ page }, testInfo) => {
        const workers: string[] = [];
        const fallbackWarnings: string[] = [];
        await page.route("**/*.d.ts", async (route) => {
            await route.fulfill({
                contentType: "text/plain",
                body: `declare namespace BABYLON {
                    class Scene { constructor(engine: unknown); }
                    class MeshBuilder { static CreateBox(name: string): { position: { x: number } }; }
                }`,
            });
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
        await input.press("ControlOrMeta+a");
        await page.keyboard.insertText('import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder"; MeshBuilder');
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
