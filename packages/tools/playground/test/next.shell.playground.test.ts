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

test.describe("Playground next workspace", () => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");

    test("composes the editor, Scene, Console, and Problems through the shared shell", async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 800 });
        await OpenWorkspaceAsync(page);

        await expect(page.getByTestId("playground-next-workspace")).toBeVisible();
        await expect(page.getByTestId("playground-next-editor")).toBeVisible();
        await expect(page.getByTestId("playground-next-scene-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-console-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-problems-pane")).toHaveCount(0);

        await expect(page.getByRole("button", { name: "Right side pane options" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Scene pane options" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Hide Side Pane" })).toBeVisible();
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

    test("keeps only the opted-in Scene mounted while the side pane is collapsed", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const scene = page.getByTestId("playground-next-scene-pane");
        await scene.evaluate((element) => element.setAttribute("data-original-scene", ""));
        await page.getByRole("button", { name: "Hide Side Pane" }).click();

        await expect(page.locator("[data-original-scene]")).toBeAttached();
        await expect(scene).toBeHidden();
        await expect(page.getByTestId("playground-next-console-pane")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /pane options/i })).toHaveCount(0);

        await page.getByRole("button", { name: "Show Side Pane" }).click();
        await expect(scene).toBeVisible();
        await expect(page.getByTestId("playground-next-console-pane")).toBeVisible();
    });

    test("switches Code and Scene on narrow screens without remounting either surface", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await OpenWorkspaceAsync(page);

        const workspace = page.getByTestId("playground-next-workspace");
        const scene = page.getByTestId("playground-next-scene-pane");
        const codeButton = page.getByRole("button", { name: "Code view" });
        const sceneButton = page.getByRole("button", { name: "Scene view" });
        const fullscreenButton = page.getByRole("button", { name: "Enter scene fullscreen" });
        await expect(workspace).toBeVisible();
        await expect(scene).toBeHidden();
        await expect(codeButton).toHaveAttribute("aria-pressed", "true");
        await sceneButton.click();
        await expect(scene).toBeVisible();
        await expect(fullscreenButton).toBeEnabled();
        await codeButton.click();
        await expect(workspace).toBeVisible();

        await page
            .getByTestId("playground-next-monaco")
            .locator(".monaco-editor")
            .evaluate((editor) => editor.setAttribute("data-original-editor", ""));
        await page.getByRole("button", { name: "Run", exact: true }).click();
        const runnerFrame = page.getByTestId("playground-next-preview-host").locator("iframe");
        await expect(runnerFrame).toBeAttached({ timeout: 30_000 });
        await runnerFrame.evaluate((runner) => runner.setAttribute("data-original-runner", ""));
        const originalEditor = page.locator("[data-original-editor]");
        const originalRunner = page.locator("[data-original-runner]");

        await sceneButton.click();
        await expect(sceneButton).toHaveAttribute("aria-pressed", "true");
        await expect(workspace).toBeHidden();
        await expect(scene).toBeVisible();
        await expect(scene).toHaveCSS("width", "320px");
        await expect(page.getByRole("button", { name: "Hide Side Pane" })).toHaveCount(0);
        await expect(originalEditor).toBeAttached();
        await expect(originalRunner).toBeAttached();
        expect(await page.evaluate(() => document.body.scrollWidth)).toBe(320);
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport({ ratio: 0.9 });
        await expect(fullscreenButton).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("link", { name: "Classic" })).toBeHidden();
        await page.getByRole("button", { name: "More actions" }).click();
        await expect(page.getByRole("menuitem", { name: "Stop" })).toBeEnabled();
        await expect(page.getByRole("menuitem", { name: "Save", exact: true })).toBeEnabled();
        await expect(page.getByRole("menuitem", { name: "Save As", exact: true })).toBeEnabled();
        await expect(page.getByRole("menuitem", { name: "Open Classic Playground" })).toBeVisible();
        await page.keyboard.press("Escape");

        await codeButton.click();
        await expect(originalEditor).toBeVisible();
        await expect(scene).toBeHidden();
        await expect(originalRunner).toBeAttached();

        for (const viewport of [
            { width: 600, height: 800 },
            { width: 700, height: 400 },
        ]) {
            await page.setViewportSize(viewport);
            await sceneButton.click();
            await expect(workspace).toBeHidden();
            await expect(scene).toBeVisible();
            await expect(scene).toHaveCSS("width", `${viewport.width}px`);
            await expect(fullscreenButton).toBeInViewport({ ratio: 1 });
            await expect(originalRunner).toBeAttached();
            const bounds = await scene.boundingBox();
            expect(bounds).not.toBeNull();
            expect(bounds!.x).toBeGreaterThanOrEqual(0);
            expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
            expect(await page.evaluate(() => document.body.scrollWidth)).toBe(viewport.width);
            await codeButton.click();
        }
    });

    test("keeps Classic to one executable file and supports file actions", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        await expect(page.getByRole("button", { name: "Classic snippets support one executable file. Choose an ESM runtime to add modules." })).toBeDisabled();

        await page.getByRole("button", { name: "File actions" }).click();
        await page.getByRole("menuitem", { name: "Rename file" }).click();
        const renameDialog = page.getByRole("dialog", { name: "Rename file" });
        await renameDialog.getByRole("textbox", { name: "File path" }).fill("scene.js");
        await renameDialog.getByRole("button", { name: "Rename" }).click();
        await expect(page.getByRole("tab", { name: "scene.js" })).toHaveAttribute("aria-selected", "true");

        await page.getByRole("button", { name: "File actions" }).click();
        await expect(page.getByRole("menuitem", { name: "Remove file" })).toBeDisabled();

        await page.getByRole("button", { name: "Run", exact: true }).click();
        await expect(page.getByTestId("playground-next-scene-pane").getByText("Running", { exact: true })).toBeVisible({ timeout: 30_000 });
    });

    test("switches between Console and Problems while restoring service-owned output", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const consolePane = page.getByTestId("playground-next-console-pane");
        const problemsPane = page.getByTestId("playground-next-problems-pane");
        await expect(consolePane).toBeVisible();
        await expect(problemsPane).toHaveCount(0);

        const problemsButton = page.getByRole("radio", { name: "Problems" });
        await problemsButton.click();
        await expect(problemsPane).toBeVisible();
        await expect(problemsPane.getByText("No problems detected.")).toBeVisible();
        await expect(consolePane).toHaveCount(0);

        const consoleButton = page.getByRole("radio", { name: "Console" });
        await consoleButton.click();
        await expect(consolePane).toBeVisible();
        await expect(problemsPane).toHaveCount(0);
    });

    test("opens Monaco problems in Code view from the narrow Scene", async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await OpenWorkspaceAsync(page);

        const editor = page.getByTestId("playground-next-monaco").getByRole("textbox");
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("function (");
        await expect(page.getByRole("tab", { name: /index\.js \(\d+\)/ })).toBeVisible({ timeout: 30_000 });

        await page.getByRole("button", { name: "Scene view" }).click();
        await page.getByRole("radio", { name: "Problems" }).click();
        const problem = page.getByTestId("playground-next-problems-pane").locator("button").first();
        await expect(problem).toBeVisible();
        await problem.focus();
        await problem.press("Enter");

        await expect(page.getByRole("button", { name: "Code view" })).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByTestId("playground-next-editor")).toBeVisible();
        await expect(editor).toBeFocused();
    });

    test("keeps local edits when a run fails in the deployed preview", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const status = page.getByRole("group", { name: "Playground status" });
        await expect(status.getByText("Classic", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
        await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();

        const editor = page.getByTestId("playground-next-monaco").getByRole("textbox");
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("// Keep this until confirmed");
        await expect(status.getByText("Unsaved changes")).toBeVisible();
        await editor.press("Alt+Enter");
        await expect(status.getByText("Run failed")).toBeVisible();
        await expect(status.getByText("Unsaved changes")).toBeVisible();
        await expect(status.getByText(/WebGL|WebGPU|FPS/)).toHaveCount(0);

        await page.getByRole("button", { name: "New", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Start a new snippet?" })).toBeVisible();
    });

    test("confirms before replacing a snippet with unsaved edits", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const editor = page.getByTestId("playground-next-monaco").getByRole("textbox");
        const status = page.getByRole("group", { name: "Playground status" });
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("// Keep this until confirmed");
        await expect(status.getByText("Unsaved changes")).toBeVisible();
        const confirmation = page.getByRole("dialog", { name: "Start a new snippet?" });
        const newSnippet = page.getByRole("button", { name: "New", exact: true });

        await newSnippet.click();
        await confirmation.getByRole("button", { name: "Cancel" }).click();
        await expect(status.getByText("Unsaved changes")).toBeVisible();

        await newSnippet.click();
        await confirmation.getByRole("button", { name: "Discard and start new" }).click();
        await expect(status.getByText("Not saved", { exact: true })).toBeVisible();
    });

    for (const runtime of ["Babylon.js ESM", "ESM module", "Classic"]) {
        test(`creates and runs a ${runtime} document from the New menu`, async ({ page }) => {
            test.setTimeout(60_000);
            await OpenWorkspaceAsync(page);

            const status = page.getByRole("group", { name: "Playground status" });
            const chooseRuntime = page.getByRole("button", { name: "Choose new document runtime" });
            await chooseRuntime.click();
            await page.getByRole("menuitem", { name: new RegExp(`^${runtime}`) }).click();
            await expect(status.getByText(runtime, { exact: true })).toBeVisible();
            await page.getByRole("button", { name: "Run", exact: true }).click();
            await expect(page.getByTestId("playground-next-scene-pane").getByText("Running", { exact: true })).toBeVisible({ timeout: 55_000 });
        });
    }

    test("chooses a runtime with the keyboard from the narrow overflow", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await OpenWorkspaceAsync(page);

        const moreActions = page.getByRole("button", { name: "More actions" });
        await moreActions.focus();
        await moreActions.press("Enter");
        const newRuntime = page.getByRole("menuitem", { name: "New with runtime" });
        await newRuntime.press("ArrowRight");
        const classic = page.getByRole("menuitem", { name: /^Classic/ });
        await expect(classic).toBeFocused();
        await classic.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        const esmModule = page.getByRole("menuitem", { name: /^ESM module/ });
        await expect(esmModule).toBeFocused();
        await esmModule.press("Enter");

        await expect(page.getByRole("group", { name: "Playground status" }).getByText("ESM module", { exact: true })).toBeVisible();
    });

    test("confirms before creating a selected runtime with dirty edits", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const editor = page.getByTestId("playground-next-monaco").getByRole("textbox");
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("// Keep this until confirmed");
        await page.getByRole("button", { name: "Choose new document runtime" }).click();
        await page.getByRole("menuitem", { name: /^Babylon.js ESM/ }).click();

        const confirmation = page.getByRole("dialog", { name: "Start a new snippet?" });
        await expect(confirmation).toBeVisible();
        await confirmation.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("group", { name: "Playground status" }).getByText("Classic", { exact: true })).toBeVisible();
        await expect(page.getByTestId("playground-next-monaco").locator(".view-lines")).toContainText("Keep this until confirmed");

        await page.getByRole("button", { name: "Choose new document runtime" }).click();
        await page.getByRole("menuitem", { name: /^Babylon.js ESM/ }).click();
        await confirmation.getByRole("button", { name: "Discard and start new" }).click();
        await expect(page.getByRole("group", { name: "Playground status" }).getByText("Babylon.js ESM", { exact: true })).toBeVisible();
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
        await expect(page.getByRole("button", { name: "Code view" })).toBeInViewport({ ratio: 0.9 });
        await expect(page.getByRole("button", { name: "Scene view" })).toBeInViewport({ ratio: 0.9 });
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeInViewport({ ratio: 0.9 });
        await page.getByRole("button", { name: "More actions" }).click();
        await expect(page.getByRole("menuitem", { name: "Open Classic Playground" })).toBeVisible();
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
