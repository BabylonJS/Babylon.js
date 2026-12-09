import { type Locator, type Page, test, expect } from "@playwright/test";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

async function OpenWorkspaceAsync(page: Page) {
    await page.goto(nextUrl!, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
}

async function MarkResizeHandleAsync(page: Page, cursor: "ew-resize" | "ns-resize", testId: string): Promise<Locator> {
    await page.locator("div").evaluateAll(
        (elements, { cursor, testId }) => {
            const handle = elements.find((element) => getComputedStyle(element).cursor === cursor);
            handle?.setAttribute("data-testid", testId);
        },
        { cursor, testId }
    );
    return page.getByTestId(testId);
}

async function MarkOutputTabAsync(page: Page, index: number, testId: string): Promise<Locator> {
    await page.getByTestId("playground-next-console-pane").evaluate(
        (element, { index, testId }) => {
            const paneContainer = element.parentElement?.parentElement?.parentElement;
            paneContainer?.children[2]?.querySelectorAll("button")[index]?.setAttribute("data-testid", testId);
        },
        { index, testId }
    );
    return page.getByTestId(testId);
}

test.describe("Playground next workspace", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    test("composes the editor, Scene, Console, and Problems through the shared shell", async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 800 });
        await OpenWorkspaceAsync(page);

        await expect(page.getByTestId("playground-next-workspace")).toBeVisible();
        await expect(page.getByTestId("playground-next-editor")).toBeVisible();
        await expect(page.getByTestId("playground-next-scene-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-console-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-problems-pane")).toBeAttached();

        const sceneHeader = page.getByText("Scene", { exact: true }).locator("..");
        await sceneHeader.locator("button[aria-haspopup='menu']").click();
        await expect(page.getByRole("menuitem", { name: "Undock" })).toHaveCount(0);
    });

    test("resizes and persists the shared right pane", async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 800 });
        await OpenWorkspaceAsync(page);

        const scene = page.getByTestId("playground-next-scene-pane");
        const initialWidth = (await scene.boundingBox())!.width;
        const resizeHandle = await MarkResizeHandleAsync(page, "ew-resize", "shell-horizontal-resizer");
        const handleBounds = (await resizeHandle.boundingBox())!;
        await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(handleBounds.x - 100, handleBounds.y + handleBounds.height / 2);
        await page.mouse.up();
        await expect.poll(async () => (await scene.boundingBox())!.width).toBeGreaterThan(initialWidth + 80);

        const resizedWidth = (await scene.boundingBox())!.width;
        await page.reload({ waitUntil: "load" });
        await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
        await expect.poll(async () => (await page.getByTestId("playground-next-scene-pane").boundingBox())!.width).toBeGreaterThan(resizedWidth - 5);
    });

    test("resizes the Scene and output rows independently", async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 800 });
        await OpenWorkspaceAsync(page);

        const output = page.getByTestId("playground-next-console-pane");
        const initialHeight = (await output.boundingBox())!.height;
        const resizeHandle = await MarkResizeHandleAsync(page, "ns-resize", "shell-vertical-resizer");
        const handleBounds = (await resizeHandle.boundingBox())!;
        await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y - 80);
        await page.mouse.up();
        await expect.poll(async () => (await output.boundingBox())!.height).toBeGreaterThan(initialHeight + 60);
    });

    test("switches Code and Scene on narrow screens without remounting either surface", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await OpenWorkspaceAsync(page);

        const workspace = page.getByTestId("playground-next-workspace");
        const scene = page.getByTestId("playground-next-scene-pane");
        const codeButton = page.getByRole("button", { name: "Code view" });
        const sceneButton = page.getByRole("button", { name: "Scene view" });
        await expect(workspace).toBeVisible();
        await expect(scene).not.toBeInViewport();
        await expect(codeButton).toHaveAttribute("aria-pressed", "true");

        await page
            .getByTestId("playground-next-monaco")
            .locator(".monaco-editor")
            .evaluate((editor) => editor.setAttribute("data-original-editor", ""));
        await page.getByTestId("playground-next-preview-host").evaluate((runner) => runner.setAttribute("data-original-runner", ""));
        const originalEditor = page.locator("[data-original-editor]");
        const originalRunner = page.locator("[data-original-runner]");

        await sceneButton.click();
        await expect(sceneButton).toHaveAttribute("aria-pressed", "true");
        await expect(workspace).toBeHidden();
        await expect(scene).toBeVisible();
        await expect(originalEditor).toBeAttached();
        await expect(originalRunner).toBeAttached();
        expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("button", { name: "Enter scene fullscreen" })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("link", { name: "Classic" })).toBeHidden();

        await codeButton.click();
        await expect(originalEditor).toBeVisible();
        await expect(scene).not.toBeInViewport();
        await expect(originalRunner).toBeAttached();
    });

    test("adds, renames, and removes document files", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        await page.getByRole("button", { name: "Add file" }).click();
        const addDialog = page.getByRole("dialog", { name: "Add file" });
        await addDialog.getByRole("textbox", { name: "File path" }).fill("helpers/math.js");
        await addDialog.getByRole("button", { name: "Add", exact: true }).click();
        await expect(page.getByRole("tab", { name: "helpers/math.js" })).toHaveAttribute("aria-selected", "true");

        await page.getByRole("button", { name: "File actions" }).click();
        await page.getByRole("menuitem", { name: "Rename file" }).click();
        const renameDialog = page.getByRole("dialog", { name: "Rename file" });
        await renameDialog.getByRole("textbox", { name: "File path" }).fill("helpers/vector.js");
        await renameDialog.getByRole("button", { name: "Rename" }).click();
        await expect(page.getByRole("tab", { name: "helpers/vector.js" })).toHaveAttribute("aria-selected", "true");

        await page.getByRole("button", { name: "File actions" }).click();
        await page.getByRole("menuitem", { name: "Remove file" }).click();
        await expect(page.getByRole("tab", { name: "helpers/vector.js" })).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "index.js" })).toHaveAttribute("aria-selected", "true");
    });

    test("switches between Console and Problems without detaching either output", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const consolePane = page.getByTestId("playground-next-console-pane");
        const problemsPane = page.getByTestId("playground-next-problems-pane");
        await expect(consolePane).toBeVisible();
        await expect(problemsPane).toBeAttached();

        const problemsButton = await MarkOutputTabAsync(page, 1, "shell-problems-tab");
        await problemsButton.click();
        await expect(problemsPane).toBeVisible();
        await expect(problemsPane.getByText("No problems detected.")).toBeVisible();
        await expect(consolePane).toBeAttached();

        const consoleButton = await MarkOutputTabAsync(page, 0, "shell-console-tab");
        await consoleButton.click();
        await expect(consolePane).toBeVisible();
        await expect(problemsPane).toBeAttached();
    });

    test("keeps the existing command and unsaved-change flows", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const status = page.getByRole("group", { name: "Playground status" });
        await expect(status.getByText("Classic", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
        await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

        const editor = page.getByTestId("playground-next-monaco").getByRole("textbox");
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("// Keep this until confirmed");
        await expect(status.getByText("Unsaved changes")).toBeVisible();

        await page.getByRole("button", { name: "New", exact: true }).click();
        const confirmation = page.getByRole("dialog", { name: "Start a new snippet?" });
        await confirmation.getByRole("button", { name: "Cancel" }).click();
        await expect(status.getByText("Unsaved changes")).toBeVisible();

        await page.getByRole("button", { name: "New", exact: true }).click();
        await confirmation.getByRole("button", { name: "Discard and start new" }).click();
        await expect(status.getByText("Not saved", { exact: true })).toBeVisible();
    });

    test("keeps the responsive toolbar controls visible with a long title", async ({ page }) => {
        await page.setViewportSize({ width: 720, height: 800 });
        await OpenWorkspaceAsync(page);

        const title = page.getByTestId("playground-next-identity").getByText("Untitled");
        const longTitle = "Long document name ".repeat(20).trim();
        await title.evaluate((element, value) => (element.textContent = value), longTitle);
        await expect(page.getByTestId("playground-next-identity").getByText(longTitle)).toBeVisible();
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("link", { name: "Classic" })).toBeInViewport({ ratio: 1 });

        await page.setViewportSize({ width: 320, height: 800 });
        await expect(page.getByTestId("playground-next-identity").getByText(longTitle)).toBeHidden();
        await expect(page.getByRole("button", { name: "Code view" })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("button", { name: "Scene view" })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport({ ratio: 1 });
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
