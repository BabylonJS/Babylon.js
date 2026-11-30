import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

// The preview is deployed beside the legacy Playground under next/. Locally it has its own dev server.
const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const nextUrl = process.env.PLAYGROUND_BASE_URL
    ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot
    : getGlobalConfig().baseUrl.replace(cdnPort, ":" + (process.env.PLAYGROUND_NEXT_PORT || 1339)) + "/next/index.html" + snapshot;

test("Playground preview shell loads", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(nextUrl, { waitUntil: "load" });

    // Stream-independent: the modular shell mounted and nothing threw. Feature tests live in per-stream files.
    await expect(page.locator("#root > *").first()).toBeVisible({ timeout: 30000 });
    await page.waitForLoadState("networkidle");
    expect(errors).toEqual([]);
});
