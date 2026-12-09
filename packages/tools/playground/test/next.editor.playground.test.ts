import { expect, test } from "@playwright/test";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test.describe("Playground next editor", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    test("runs completions and diagnostics using Monaco workers", async ({ page }) => {
        const workers: string[] = [];
        const fallbackWarnings: string[] = [];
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
        await page.keyboard.insertText("const answer = 42; answer");
        await page.keyboard.type(".");
        await expect(editor.getByRole("listitem", { name: /toFixed/ })).toBeVisible({ timeout: 15000 });

        await page.keyboard.press("Escape");
        await input.press("ControlOrMeta+a");
        await page.keyboard.insertText("const = 42;");
        await expect(editor.locator(".squiggly-error").first()).toBeVisible({ timeout: 15000 });

        const hasWorker = (name: string) => workers.some((url) => /^https?:/.test(url) && new URL(url).pathname.includes(name));
        await expect.poll(() => hasWorker("editor.worker")).toBe(true);
        expect(hasWorker("ts.worker")).toBe(true);
        expect(fallbackWarnings).toEqual([]);
    });
});
