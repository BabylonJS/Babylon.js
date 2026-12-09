import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import compatibilityCorpus from "./compatibilityCorpus.json";

declare const BABYLON: typeof window.BABYLON;

const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const baseUrl = process.env.PLAYGROUND_BASE_URL || getGlobalConfig().baseUrl.replace(cdnPort, process.env.PLAYGROUND_PORT || ":1338");

function legacyUrl(entry: string, hash: string): URL {
    const url = new URL(`${entry}.html`, baseUrl);
    if (process.env.SNAPSHOT) {
        url.searchParams.set("snapshot", process.env.SNAPSHOT);
    }
    url.hash = hash;
    return url;
}

for (const entry of ["index", "full", "frame", "debug"]) {
    test(`legacy ${entry} offers a manual preview link for V3 without running or saving`, async ({ page }) => {
        if (entry === "index") {
            test.slow();
            await page.setViewportSize({ width: 1920, height: 1080 });
        }
        const url = legacyUrl(entry, "#V3TEST#7");
        const previewUrl = new URL("next/index.html#V3TEST#7", baseUrl);
        const writes: string[] = [];
        await page.route("https://snippet.babylonjs.com/**", async (route) => {
            if (route.request().method() !== "GET") {
                writes.push(route.request().url());
                await route.abort();
                return;
            }
            await route.fulfill({
                json: {
                    jsonPayload: JSON.stringify({
                        code: JSON.stringify({
                            formatVersion: 3,
                            entry: "index.js",
                            language: "JS",
                            files: {
                                "index.js": "globalThis.__legacyV3Ran = true; export function createScene(engine) { return new BABYLON.Scene(engine); }",
                            },
                        }),
                    }),
                },
            });
        });

        await page.goto(url.href, { waitUntil: "domcontentloaded" });
        const previewLink = page.getByRole("link", { name: "Open in Playground Preview" });
        await expect(previewLink).toHaveAttribute("href", previewUrl.href, { timeout: 20000 });
        await expect(page.getByText("This snippet requires Playground Preview.")).toBeVisible();
        await expect(page.locator("#wait-ring")).toBeHidden();
        await page.keyboard.press("Alt+Enter");
        await page.keyboard.press("ControlOrMeta+s");
        await expect(page).toHaveURL(url.href);
        await expect(previewLink).toBeVisible();
        expect(await page.evaluate(() => (globalThis as Record<string, unknown>).__legacyV3Ran)).toBeUndefined();
        expect(await page.evaluate(() => localStorage.getItem("snippetRevisions"))).toBeNull();
        expect(writes).toEqual([]);

        if (entry === "index") {
            await page.locator("#monacoHost .view-line").filter({ hasText: "createScene" }).click();
            await page.keyboard.type("// local edit");
            await expect(page.locator("#monacoHost .view-lines")).toContainText("local edit");
            // Let the 500 ms autosave debounce elapse without mocking Monaco's performance timings.
            await page.waitForTimeout(600);
            expect(await page.evaluate(() => localStorage.getItem("snippetRevisions"))).toBeNull();

            const previousScene = await page.evaluate(() => BABYLON.EngineStore.LastCreatedScene?.uid);
            await page.getByTitle("Create new", { exact: true }).click();
            await expect(page.getByText("This snippet requires Playground Preview.")).toHaveCount(0);
            await page.waitForFunction(
                (previous) => {
                    const scene = BABYLON.EngineStore.LastCreatedScene;
                    return scene?.activeCamera && scene.uid !== previous;
                },
                previousScene,
                { timeout: 10000 }
            );
            await page.evaluate((hash) => {
                location.hash = hash;
            }, url.hash);
            await expect(previewLink).toHaveAttribute("href", previewUrl.href);
        }

        if (entry === "frame") {
            await previewLink.click();
            await expect(page).toHaveURL(previewUrl.href);
        }
    });
}

const corpusEntries: Readonly<Record<string, string | undefined>> = { "#WGZLGJ#4600": "var delayCreateScene", "#GAV8LX#1": "const createScene" };
for (const { id, format } of compatibilityCorpus.entries) {
    const marker = corpusEntries[id];
    if (!marker) {
        continue;
    }
    test(`legacy ${format} compatibility snippet ${id} still hydrates at its original URL`, async ({ page }) => {
        const url = legacyUrl("index", id);
        const snippetUrl = `https://snippet.babylonjs.com/${id.slice(1).replace("#", "/")}`;
        const [request] = await Promise.all([page.waitForRequest(snippetUrl), page.goto(url.href, { waitUntil: "domcontentloaded" })]);
        await expect(page.locator("#monacoHost .view-lines")).toContainText(marker, { timeout: 25000 });
        expect(request.method()).toBe("GET");
        await expect(page).toHaveURL(url.href);
        await expect(page.getByRole("link", { name: "Open in Playground Preview" })).toHaveCount(0);
    });
}
