import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const nextUrl = process.env.PLAYGROUND_BASE_URL
    ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot
    : getGlobalConfig().baseUrl.replace(cdnPort, ":" + (process.env.PLAYGROUND_NEXT_PORT || 1339)) + "/next/index.html" + snapshot;

test.describe("Playground next workspace", () => {
    test("supports keyboard resizing and focused pane views", async ({ page }) => {
        await page.goto(nextUrl, { waitUntil: "load" });

        const separator = page.getByRole("separator", { name: "Resize code and preview panes" });
        await expect(separator).toHaveAttribute("aria-valuenow", "50");
        await separator.focus();
        await page.keyboard.press("ArrowRight");
        await expect(separator).toHaveAttribute("aria-valuenow", "55");

        const paneBox = await page.getByTestId("playground-next-code-pane").boundingBox();
        const editorHostBox = await page.getByTestId("playground-next-editor-host").boundingBox();
        expect(editorHostBox).toEqual(paneBox);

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
        await page.goto(nextUrl, { waitUntil: "load" });

        const codePane = page.getByTestId("playground-next-code-pane");
        const previewPane = page.getByTestId("playground-next-preview-pane");
        await expect(codePane).toBeVisible();
        await expect(previewPane).toBeHidden();

        await page.getByRole("button", { name: "Preview view" }).click();
        await expect(codePane).toBeHidden();
        await expect(previewPane).toBeVisible();
        await expect(page.getByTestId("playground-next-mock-runner")).toBeAttached();
    });

    for (const colorScheme of ["light", "dark"] as const) {
        test(`renders the workspace in the ${colorScheme} theme`, async ({ page }) => {
            await page.emulateMedia({ colorScheme });
            await page.goto(nextUrl, { waitUntil: "load" });

            const workspace = page.getByTestId("playground-next-workspace");
            await expect(workspace).toBeVisible();
            await expect(workspace).toHaveCSS("background-color", colorScheme === "light" ? "rgb(255, 255, 255)" : "rgb(41, 41, 41)");
        });
    }
});
