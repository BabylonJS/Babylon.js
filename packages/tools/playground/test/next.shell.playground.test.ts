import { type Page, test, expect } from "@playwright/test";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

async function OpenWorkspaceAsync(page: Page) {
    await page.goto(nextUrl!, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
}

test.describe("Playground next workspace", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    test("supports keyboard resizing and focused pane views", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const separator = page.getByRole("separator", { name: "Resize code and preview panes" });
        await expect(separator).toHaveAttribute("aria-valuenow", "50");
        await separator.focus();
        await page.keyboard.press("ArrowRight");
        await expect(separator).toHaveAttribute("aria-valuenow", "55");

        const paneBox = await page.getByTestId("playground-next-code-pane").boundingBox();
        const editorBox = await page.getByTestId("playground-next-editor-host").locator(":scope > *").boundingBox();
        expect(editorBox).toEqual(paneBox);

        await page.getByRole("button", { name: "Code view" }).click();
        await expect(page.getByTestId("playground-next-code-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-preview-pane")).toBeHidden();

        await page.getByRole("button", { name: "Preview view" }).click();
        await expect(page.getByTestId("playground-next-code-pane")).toBeHidden();
        await expect(page.getByTestId("playground-next-preview-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-mock-runner")).toBeAttached();
    });

    test("switches panes on narrow screens without detaching them", async ({ page }) => {
        await page.setViewportSize({ width: 600, height: 800 });
        await OpenWorkspaceAsync(page);

        const codePane = page.getByTestId("playground-next-code-pane");
        const previewPane = page.getByTestId("playground-next-preview-pane");
        await expect(codePane).toBeVisible();
        await expect(previewPane).toBeHidden();

        await page.getByRole("button", { name: "Preview view" }).click();
        await expect(codePane).toBeHidden();
        await expect(previewPane).toBeVisible();
        await expect(page.getByTestId("playground-next-mock-runner")).toBeAttached();
    });

    test("resizes by dragging and can exit fullscreen from the toolbar", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const separator = page.getByRole("separator", { name: "Resize code and preview panes" });
        const bounds = (await separator.boundingBox())!;
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(bounds.x + 100, bounds.y + bounds.height / 2);
        await page.mouse.up();
        expect(Number(await separator.getAttribute("aria-valuenow"))).toBeGreaterThan(50);

        await page.getByRole("button", { name: "Enter fullscreen" }).click();
        await expect(page.locator("#root:fullscreen")).toBeVisible();
        await page.getByRole("button", { name: "Exit fullscreen" }).click();
        await expect(page.locator("#root:fullscreen")).toHaveCount(0);
    });

    for (const colorScheme of ["light", "dark"] as const) {
        test(`renders the workspace in the ${colorScheme} theme`, async ({ page }) => {
            await page.emulateMedia({ colorScheme });
            await OpenWorkspaceAsync(page);

            const workspace = page.getByTestId("playground-next-workspace");
            await expect(workspace).toBeVisible();
            await expect(workspace).toHaveCSS("background-color", colorScheme === "light" ? "rgb(255, 255, 255)" : "rgb(41, 41, 41)");
        });
    }
});
