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

        const codePane = page.getByTestId("playground-next-code-pane");
        const separator = page.getByRole("separator", { name: "Code pane" });
        await expect(separator).toHaveAttribute("aria-controls", (await codePane.getAttribute("id"))!);
        await expect(separator).toHaveAttribute("aria-valuenow", "50");
        await separator.focus();
        await page.keyboard.press("ArrowRight");
        await expect(separator).toHaveAttribute("aria-valuenow", "55");

        const paneBox = await codePane.boundingBox();
        const editorBox = await page.getByTestId("playground-next-editor-host").locator(":scope > *").boundingBox();
        expect(editorBox).toEqual(paneBox);

        await page.getByRole("button", { name: "Code view" }).click();
        await expect(codePane).toBeVisible();
        await expect(page.getByTestId("playground-next-preview-pane")).toBeHidden();

        await page.getByRole("button", { name: "Preview view" }).click();
        await expect(codePane).toBeHidden();
        await expect(page.getByTestId("playground-next-preview-pane")).toBeVisible();
        await expect(page.getByTestId("playground-next-mock-runner")).toBeAttached();
    });

    test("switches panes on narrow screens without detaching them", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await OpenWorkspaceAsync(page);

        const codePane = page.getByTestId("playground-next-code-pane");
        const previewPane = page.getByTestId("playground-next-preview-pane");
        const codeButton = page.getByRole("button", { name: "Code view" });
        const previewButton = page.getByRole("button", { name: "Preview view" });
        await expect(codePane).toBeVisible();
        await expect(previewPane).toBeHidden();
        await expect(codeButton).toHaveAttribute("aria-pressed", "true");
        await expect(codeButton).toHaveCSS("border-bottom-width", "2px");

        await codePane
            .getByTestId("playground-next-monaco")
            .locator(".monaco-editor")
            .evaluate((editor) => editor.setAttribute("data-original-editor", ""));
        await page.getByTestId("playground-next-mock-runner").evaluate((runner) => runner.setAttribute("data-original-runner", ""));
        const originalEditor = codePane.locator("[data-original-editor]");
        const originalRunner = previewPane.locator("[data-original-runner]");

        await expect(previewButton).toBeInViewport({ ratio: 1 });
        await previewButton.click();
        await expect(previewButton).toHaveAttribute("aria-pressed", "true");
        await expect(previewButton).toHaveCSS("border-bottom-width", "2px");
        await expect(codeButton).toHaveAttribute("aria-pressed", "false");
        await expect(codePane).toBeHidden();
        await expect(originalEditor).toBeAttached();
        await expect(previewPane).toBeVisible();
        await expect(originalRunner).toBeAttached();

        const run = page.getByRole("button", { name: "Run", exact: true });
        await expect(run).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("button", { name: "Enter fullscreen" })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("link", { name: "Classic" })).toBeInViewport({ ratio: 1 });
        await expect(run).toBeDisabled();
        await page.getByRole("button", { name: "More actions" }).click();
        await expect(page.getByRole("menuitem", { name: "Stop" })).toBeDisabled();
        await expect(page.getByRole("menuitem", { name: "Save" })).toBeDisabled();
        await page.keyboard.press("Escape");

        await codeButton.click();
        await expect(originalEditor).toBeVisible();
        await expect(previewPane).toBeHidden();
        await expect(originalRunner).toBeAttached();
    });

    test("does not promise execution or persistence in the deployed preview", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const status = page.getByRole("group", { name: "Playground status" });
        await expect(status.getByText("Babylon.js ESM")).toBeVisible();
        await expect(status.getByText("Version 0.0.0-mock")).toBeVisible();
        await expect(page.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
        await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();

        const editor = page.getByTestId("playground-next-code-pane").getByRole("textbox");
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("// Keep this until confirmed");
        await expect(status.getByText("Unsaved changes")).toBeVisible();
        await editor.press("Alt+Enter");
        await editor.press("ControlOrMeta+s");
        await expect(status.getByText("Preview execution unavailable")).toBeVisible();
        await expect(status.getByText("Save unavailable")).toBeVisible();
        await expect(status.getByText(/WebGL|WebGPU|FPS/)).toHaveCount(0);

        await page.getByRole("button", { name: "New", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Start a new snippet?" })).toBeVisible();
    });

    test("keeps every status visible when enlarged text wraps on a narrow screen", async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await OpenWorkspaceAsync(page);
        await page.addStyleTag({ content: '[aria-label="Playground status"] { zoom: 2; }' });

        const status = page.getByRole("group", { name: "Playground status" });
        const profile = status.getByText("Babylon.js ESM");
        const preview = status.getByText("Preview execution unavailable");
        await expect(profile).toBeInViewport({ ratio: 1 });
        await expect(status.getByText("Version 0.0.0-mock")).toBeInViewport({ ratio: 1 });
        await expect(status.getByText("Not saved", { exact: true })).toBeInViewport({ ratio: 1 });
        await expect(status.getByText("Save unavailable", { exact: true })).toBeInViewport({ ratio: 1 });
        await expect(preview).toBeInViewport({ ratio: 1 });
        expect((await preview.boundingBox())!.y).toBeGreaterThan((await profile.boundingBox())!.y);
    });

    test("confirms before replacing a snippet with unsaved edits", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const editor = page.getByTestId("playground-next-code-pane").getByRole("textbox");
        const status = page.getByRole("group", { name: "Playground status" });
        await editor.press("ControlOrMeta+a");
        await page.keyboard.insertText("// Keep this until confirmed");
        await expect(status.getByText("Unsaved changes")).toBeVisible();
        const newSnippet = page.getByRole("button", { name: "New", exact: true });
        const confirmation = page.getByRole("dialog", { name: "Start a new snippet?" });

        await newSnippet.click();
        await confirmation.getByRole("button", { name: "Cancel" }).click();
        await expect(confirmation).toBeHidden();
        await expect(status.getByText("Unsaved changes")).toBeVisible();

        await newSnippet.click();
        await confirmation.getByRole("button", { name: "Discard and start new" }).click();
        await expect(confirmation).toBeHidden();
        await expect(status.getByText("Not saved", { exact: true })).toBeVisible();
    });

    test("resizes from an off-center grab without jumping", async ({ page }) => {
        await OpenWorkspaceAsync(page);

        const separator = page.getByRole("separator", { name: "Code pane" });
        const bounds = (await separator.boundingBox())!;
        const codePane = page.getByTestId("playground-next-code-pane");
        const initialWidth = (await codePane.boundingBox())!.width;
        const grabX = bounds.x + 1;
        const grabY = bounds.y + bounds.height / 2;
        await page.mouse.move(grabX, grabY);
        await page.mouse.down();
        await page.mouse.move(grabX, grabY + 10);
        expect((await codePane.boundingBox())!.width).toBe(initialWidth);
        await page.mouse.move(grabX + 1, grabY + 10);
        await expect.poll(async () => (await codePane.boundingBox())!.width).toBeGreaterThan(initialWidth);
        await page.mouse.move(grabX + 100, grabY + 10);
        await page.mouse.up();
        expect(Number(await separator.getAttribute("aria-valuenow"))).toBeGreaterThan(50);
    });

    test("cancels the drag when the workspace resizes", async ({ page }) => {
        await page.setViewportSize({ width: 1200, height: 800 });
        await OpenWorkspaceAsync(page);

        const separator = page.getByRole("separator", { name: "Code pane" });
        await separator.evaluate((element) => {
            element.addEventListener("gotpointercapture", (event) => element.setAttribute("data-drag-pointer", String(event.pointerId)), { once: true });
        });
        const bounds = (await separator.boundingBox())!;
        const grabX = bounds.x + bounds.width / 2;
        const grabY = bounds.y + bounds.height / 2;
        await page.mouse.move(grabX, grabY);
        await page.mouse.down();
        await page.mouse.move(grabX + 120, grabY);
        await expect(separator).toHaveAttribute("aria-valuenow", "60");
        const pointerId = Number(await separator.getAttribute("data-drag-pointer"));
        const hasCapture = () => separator.evaluate((element, id) => element.hasPointerCapture(id), pointerId);
        expect(await hasCapture()).toBe(true);

        await page.setViewportSize({ width: 900, height: 800 });
        await expect.poll(hasCapture).toBe(false);
        const resizedBounds = (await separator.boundingBox())!;
        await page.mouse.move(grabX + 180, grabY);
        await page.mouse.up();
        await expect(separator).toHaveAttribute("aria-valuenow", "60");

        const newGrabX = resizedBounds.x + resizedBounds.width / 2;
        await page.mouse.move(newGrabX, grabY);
        await page.mouse.down();
        await page.mouse.move(newGrabX + 90, grabY);
        await page.mouse.up();
        await expect(separator).toHaveAttribute("aria-valuenow", "70");
    });

    test.describe("touch input", () => {
        test.use({ hasTouch: true, viewport: { width: 900, height: 800 } });

        test("has a wider split handle for a coarse pointer", async ({ page }) => {
            await OpenWorkspaceAsync(page);
            await expect(page.getByRole("separator", { name: "Code pane" })).toHaveCSS("width", "24px");
        });

        test("keeps the first contact in control after the second is released", async ({ page, browserName }) => {
            test.skip(browserName !== "chromium", "Independent touch contacts use Chromium's DevTools protocol.");
            await OpenWorkspaceAsync(page);

            const separator = page.getByRole("separator", { name: "Code pane" });
            const bounds = (await separator.boundingBox())!;
            const first = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, id: 0 };
            const second = { ...first, y: first.y + 24, id: 1 };
            const session = await page.context().newCDPSession(page);

            await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
            await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [second] });
            const movedSecond = { ...second, x: second.x + 120 };
            await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [movedSecond] });
            await expect(separator).toHaveAttribute("aria-valuenow", "50");

            await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [movedSecond] });
            await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...first, x: first.x + 90 }] });
            await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            await expect(separator).toHaveAttribute("aria-valuenow", "60");
        });
    });

    test("keeps the theme menu and exit control usable in fullscreen", async ({ page }) => {
        await page.emulateMedia({ colorScheme: "light" });
        await OpenWorkspaceAsync(page);

        const workspace = page.getByTestId("playground-next-workspace");
        const themeMenu = page.locator("button[aria-haspopup='menu']:not([aria-label='More actions'])");
        await page.getByRole("button", { name: "Enter fullscreen" }).click();
        await expect(page.locator("html:fullscreen")).toBeAttached();
        await themeMenu.click();
        await page.getByRole("menuitemradio", { name: "Dark" }).click();
        await expect(workspace).toHaveCSS("background-color", "rgb(41, 41, 41)");
        await themeMenu.click();
        await page.getByRole("menuitemradio", { name: "System" }).click();
        await expect(workspace).toHaveCSS("background-color", "rgb(255, 255, 255)");
        await page.getByRole("button", { name: "Exit fullscreen" }).click();
        await expect(page.locator("html:fullscreen")).toHaveCount(0);
    });

    test("keeps Classic and the pane controls in view with a long title", async ({ page }) => {
        await page.setViewportSize({ width: 720, height: 800 });
        await OpenWorkspaceAsync(page);

        const title = page.getByTestId("playground-next-identity").getByText("Untitled");
        // The mock has no title editor; substitute text at the rendered layout boundary.
        const longTitle = "Long document name ".repeat(20).trim();
        await title.evaluate((element, value) => (element.textContent = value), longTitle);
        const longTitleText = page.getByTestId("playground-next-identity").getByText(longTitle);
        await expect(longTitleText).toBeVisible();

        const code = page.getByRole("button", { name: "Code view" });
        const preview = page.getByRole("button", { name: "Preview view" });
        const classic = page.getByRole("link", { name: "Classic" });
        for (const control of [code, preview, classic]) {
            await expect(control).toBeInViewport({ ratio: 1 });
        }

        await page.setViewportSize({ width: 320, height: 800 });
        await expect(longTitleText).toBeHidden();
        for (const control of [code, preview, classic]) {
            await expect(control).toBeInViewport({ ratio: 1 });
        }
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
