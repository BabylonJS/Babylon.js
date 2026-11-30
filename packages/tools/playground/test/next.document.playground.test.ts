import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const nextUrl = process.env.PLAYGROUND_BASE_URL
    ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot
    : getGlobalConfig().baseUrl.replace(cdnPort, ":" + (process.env.PLAYGROUND_NEXT_PORT || 1339)) + "/next/index.html" + snapshot;

test("Preview hash links load snippets without writing and report unsupported links", async ({ page }) => {
    const requests: string[] = [];
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        requests.push(`${request.method()} ${path}`);
        const payload =
            path === "/V3DOC1/2"
                ? {
                      version: 3,
                      code: JSON.stringify({
                          formatVersion: 3,
                          executionContract: 1,
                          runtime: "esm-module",
                          language: "JS",
                          entry: "index.js",
                          files: { "index.js": "export default function () {}" },
                          backend: "auto",
                          framework: { channel: "preview" },
                          imports: {},
                      }),
                  }
                : { nodeMaterial: "{}" };
        await route.fulfill({ json: { jsonPayload: JSON.stringify(payload), name: "", description: "", tags: "" } });
    });

    await page.goto(`${nextUrl}#V3DOC1#2`);
    await expect.poll(() => requests).toEqual(["GET /V3DOC1/2"]);
    await page.evaluate(() => (window.location.hash = "NME123#1"));
    await expect(page.locator('[aria-live="assertive"]')).toHaveText("This is not a Babylon.js Playground snippet.");
    expect(requests).toEqual(["GET /V3DOC1/2", "GET /NME123/1"]);
});
