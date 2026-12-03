import { test, expect } from "@playwright/test";

// The preview is opt-in. CI runs it against the deployed snapshot (PLAYGROUND_BASE_URL), where it is
// deployed beside the legacy Playground under next/. Locally, set PLAYGROUND_NEXT_URL (for example
// http://localhost:1339/next/) to run it; otherwise it is skipped so legacy-only runs need no preview server.
const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test("Playground preview shell loads", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(nextUrl!, { waitUntil: "load" });

    // Set once the shell and every core service are created, whichever stream provides them.
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    // The central content was registered and rendered. Replace with a workspace element when the workspace lands.
    await expect(page.getByTestId("playground-next-workspace")).toBeVisible();
    expect(errors).toEqual([]);
});
