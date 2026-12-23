import { expect, test } from "@playwright/test";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test("classic Playground renders the default scene", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    test.setTimeout(120_000);
    await page.goto(nextUrl!, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30_000 });
    const root = await page.locator("#root").boundingBox();
    expect(root).toMatchObject({ x: 0, y: 0, width: page.viewportSize()!.width, height: page.viewportSize()!.height });

    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByTestId("playground-next-scene-pane").getByText("Running", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[aria-live="polite"]').filter({ hasText: "Running" })).toHaveCount(1);
    await expect(page.locator("[data-testid='playground-next-preview-host'] iframe")).toHaveCount(1);
    const canvas = page.frameLocator("[data-testid='playground-next-preview-host'] iframe").locator("canvas");
    await expect
        .poll(
            async () =>
                await canvas.evaluate((element) => {
                    const context = element.getContext("webgl2") ?? element.getContext("webgl");
                    if (!context) {
                        return false;
                    }
                    const pixels = new Uint8Array(element.width * element.height * 4);
                    context.readPixels(0, 0, element.width, element.height, context.RGBA, context.UNSIGNED_BYTE, pixels);
                    return pixels.some((value) => value !== 0);
                }),
            { timeout: 30_000 }
        )
        .toBe(true);
});
