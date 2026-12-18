import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// if running in the CI we need to use the babylon snapshot when loading the tools
const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const url = (process.env.PLAYGROUND_BASE_URL || getGlobalConfig().baseUrl.replace(cdnPort, process.env.PLAYGROUND_PORT || ":1338")) + snapshot;

test("Playground is loaded (Desktop)", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });
    // check visibility of both canvas AND the editor
    await expect(page.locator("#canvasZone")).toBeVisible();
    await expect(page.locator("#monacoHost")).toBeVisible();
    await expect(page.locator("#pg-header")).toBeVisible();
    await expect(page.locator("#wait-ring")).toBeHidden({ timeout: 30000 });
});

test("Playground exposes key desktop toolbar actions", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });

    await expect(page.locator("#wait-ring")).toBeHidden({ timeout: 30000 });
    await expect(page.getByTitle("Examples")).toBeVisible();
    await expect(page.getByTitle("Run\nAlt+Enter")).toBeVisible();
});

for (const optOut of ["?norun", "the Auto-run preference"]) {
    test(`A snippet loads without running with ${optOut}`, async ({ page }) => {
        test.slow();
        const playgroundUrl = new URL(url);
        playgroundUrl.hash = "RUNOPTOUT#0";
        const skipFromUrl = optOut === "?norun";
        if (skipFromUrl) {
            playgroundUrl.searchParams.set("norun", "");
        } else {
            await page.addInitScript(() => localStorage.setItem("auto-run", "false"));
        }

        await page.route("https://snippet.babylonjs.com/RUNOPTOUT/*", (route) => {
            const revision = route.request().url().endsWith("/1") ? "1" : "0";
            const scene = `
var createScene = function () {
    document.body.dataset.runOptOut = "${revision}";
    return new BABYLON.Scene(engine);
};`;
            const payload = skipFromUrl
                ? { code: scene }
                : {
                      code: JSON.stringify({
                          v: 2,
                          language: "TS",
                          entry: "index.ts",
                          files: { "index.ts": `${scene}\nexport { createScene };`, "extra.ts": "export const value = 42;" },
                      }),
                      version: 2,
                  };
            return route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { jsonPayload: JSON.stringify(payload) } });
        });

        await page.setViewportSize({ width: 1920, height: 1080 });
        await page.goto(playgroundUrl.href, { waitUntil: "domcontentloaded" });
        await expect(page.locator(".monaco-editor .view-lines")).toContainText("runOptOut", { timeout: 30000 });
        await expect(page.locator("#wait-ring")).toBeHidden({ timeout: 30000 });
        const body = page.locator("body");
        await expect(body).not.toHaveAttribute("data-run-opt-out", "0");

        if (skipFromUrl) {
            await page.getByTitle("Run\nAlt+Enter").getByRole("img").click();
        } else {
            await page.keyboard.press("Alt+Enter");
        }
        await expect(body).toHaveAttribute("data-run-opt-out", "0");

        if (!skipFromUrl) {
            await page.getByTitle("Options", { exact: true }).click();
            const autoRun = page.getByTitle("Playground code runs automatically after loading");
            await expect(autoRun.getByRole("checkbox")).not.toBeChecked();
            await autoRun.getByText("Auto-run", { exact: true }).click();
            await expect(autoRun.getByRole("checkbox")).toBeChecked();
        }

        playgroundUrl.hash = "RUNOPTOUT#1";
        await page.goto(playgroundUrl.href);
        await expect(body).toHaveAttribute("data-run-opt-out", "1");

        if (!skipFromUrl) {
            const editor = page.locator(".monaco-editor");
            await editor.getByRole("textbox").press("ControlOrMeta+a");
            await page.keyboard.insertText("Skybox");
            await page.keyboard.press("Control+Space");
            await expect(editor.locator(".suggest-widget").getByText("Scene : Setup a Skybox", { exact: true })).toBeVisible();

            await page.keyboard.press("Escape");
            await editor.getByRole("textbox").press("ControlOrMeta+a");
            await page.keyboard.insertText('import { item } from "playground-test@local";');
            await expect(editor.locator(".view-lines")).toContainText("playground-test@local");
            await expect(editor.getByText("Resolve and start FS watch for local package for playground-test@local")).toBeVisible();
        }
    });
}

for (const view of ["frame", "full"]) {
    test(`${view}.html ignores the editor Auto-run preference but honors ?norun`, async ({ page }) => {
        test.slow();
        await page.addInitScript(() => localStorage.setItem("auto-run", "false"));
        await page.route("https://snippet.babylonjs.com/EMBEDOPTOUT/0", (route) =>
            route.fulfill({
                headers: { "access-control-allow-origin": "*" },
                json: {
                    jsonPayload: JSON.stringify({
                        code: `var createScene = function () {
    document.body.dataset.embedRan = "true";
    return new BABYLON.Scene(engine);
};`,
                    }),
                },
            })
        );

        const embedUrl = new URL(url);
        embedUrl.pathname = `${embedUrl.pathname.replace(/\/?$/, "/")}${view}.html`;
        embedUrl.hash = "EMBEDOPTOUT#0";
        const root = page.locator(`#pg-root-${view}`);
        const waitRing = root.locator("#wait-ring");
        const body = page.locator("body");

        await page.goto(embedUrl.href, { waitUntil: "domcontentloaded" });
        await expect(root).toBeVisible({ timeout: 30000 });
        await expect(waitRing).toBeHidden({ timeout: 30000 });
        await expect(body).toHaveAttribute("data-embed-ran", "true");

        embedUrl.searchParams.set("norun", "");
        await page.goto(embedUrl.href, { waitUntil: "domcontentloaded" });
        await expect(root).toBeVisible({ timeout: 30000 });
        await expect(waitRing).toBeHidden({ timeout: 30000 });
        await expect(body).not.toHaveAttribute("data-embed-ran", "true");
        await page.keyboard.press("Alt+Enter");
        await expect(body).toHaveAttribute("data-embed-ran", "true");
    });
}

test("Playground is loaded (Mobile)", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 800,
        height: 1080,
    });
    // check visibility of both canvas AND the editor
    await expect(page.locator("#canvasZone")).toBeVisible();
    await expect(page.locator("#monacoHost")).not.toBeVisible();
    await expect(page.locator(".hamburger-button")).toBeVisible();

    // click the "Switch to code" link
    await page.getByTitle("Switch to code").click();
    await expect(page.locator("#canvasZone")).not.toBeVisible();
    await expect(page.locator("#monacoHost")).toBeVisible();
});

test("Examples can be loaded", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });

    // click the "Examples" button
    await page.getByTitle("Examples").click();

    await expect(page.locator("#examples")).toBeVisible();

    await page.locator(".example").nth(3).click();

    expect(page.url()).toContain("#");
});

test("User can interact with the playground", async ({ page }) => {
    await page.goto(url, {
        waitUntil: "load",
    });
    await page.setViewportSize({
        width: 1920,
        height: 1080,
    });

    // There is a real condition that can be waiting with an evaluated promise in the browser
    // via the Playground window global... This is a timing hack but the small amount of tests here
    // should make it ok for now.

    // Wait for Monaco editor to be fully ready (Vite loads it asynchronously)
    await page.waitForSelector(".monaco-editor .view-lines", { state: "visible" });
    await page.waitForTimeout(2000);
    await page.locator(".view-line:nth-of-type(16)").click();
    await page.waitForTimeout(2000);
    await page.keyboard.type("camera", { delay: 50 });
    await expect(page.locator(".editor-widget")).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(100);
    await page.keyboard.press("Escape");

    // change light's intensity to 0.2
    await page.getByText("0.7").click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("2");

    await page.getByTitle("Run\nAlt+Enter").getByRole("img").click();

    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("#canvasZone")).toHaveScreenshot();
});
