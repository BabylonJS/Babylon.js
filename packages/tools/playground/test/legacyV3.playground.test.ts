import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import compatibilityCorpus from "./compatibilityCorpus.json";

declare const BABYLON: typeof window.BABYLON;

const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const baseUrl = process.env.PLAYGROUND_BASE_URL || getGlobalConfig().baseUrl.replace(cdnPort, process.env.PLAYGROUND_PORT || ":1338");
const UnsupportedNotice = "This V3 snippet cannot run in the legacy Playground.";
const LegacyFixture = {
    name: "Legacy fixture",
    description: "Legacy browser test",
    tags: "test",
    jsonPayload: JSON.stringify({ code: "function createScene() { const fromLegacy = new BABYLON.Scene(engine); return fromLegacy; }" }),
};

function legacyUrl(entry: string, hash: string): URL {
    const url = new URL(`${entry}.html`, baseUrl);
    if (process.env.SNAPSHOT) {
        url.searchParams.set("snapshot", process.env.SNAPSHOT);
    }
    url.hash = hash;
    return url;
}

for (const entry of ["index", "full", "frame", "debug"]) {
    test(`legacy ${entry} rejects V3 without running or saving`, async ({ page }) => {
        if (entry === "index") {
            test.slow();
            await page.setViewportSize({ width: 1920, height: 1080 });
        }
        const url = legacyUrl(entry, "#V3TEST#7");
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
        const notice = page.getByText(UnsupportedNotice);
        await expect(notice).toBeVisible({ timeout: 20000 });
        await expect(page.getByRole("link", { name: "Open in Playground Preview" })).toHaveCount(0);
        await expect(page.locator("#wait-ring")).toBeHidden();
        await page.keyboard.press("Alt+Enter");
        await page.keyboard.press("ControlOrMeta+s");
        await expect(page).toHaveURL(url.href);
        await expect(notice).toBeVisible();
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
            await expect(notice).toHaveCount(0);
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
            await expect(notice).toBeVisible();
        }
    });
}

test("legacy New cancels a pending load and saves to a new ID", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const url = legacyUrl("index", "#OLDPG#0");
    url.searchParams.set("norun", "");
    const releaseLoad = Promise.withResolvers<void>();
    const writes: string[] = [];
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
            writes.push(new URL(request.url()).pathname);
            await route.fulfill({ json: { id: "NEWPG", version: "0" } });
            return;
        }
        if (new URL(request.url()).pathname === "/SLOWPG/0") {
            await releaseLoad.promise;
        }
        await route.fulfill({ json: LegacyFixture });
    });
    try {
        await page.goto(url.href, { waitUntil: "domcontentloaded" });
        const source = page.locator("#monacoHost .view-lines");
        await expect(source).toContainText("fromLegacy", { timeout: 20000 });
        await Promise.all([page.waitForRequest("https://snippet.babylonjs.com/SLOWPG/0"), page.evaluate(() => (location.hash = "#SLOWPG#0"))]);
        await page.getByTitle("Create new", { exact: true }).click();
        await expect(source).not.toContainText("fromLegacy");
        await page.getByTitle(/^Save\s+Ctrl\+S$/).click();
        await page.locator("#title").fill("New document");
        await page.locator("#description").fill("Fresh save target");
        await page.locator("#tags").fill("test");
        await page.locator("#ok").click();
        const savedUrl = new URL(url);
        savedUrl.hash = "NEWPG";
        await expect(page).toHaveURL(savedUrl.href);
        expect(writes).toEqual(["/"]);
        const slowResponse = page.waitForResponse("https://snippet.babylonjs.com/SLOWPG/0");
        releaseLoad.resolve();
        await slowResponse;
        await expect(source).not.toContainText("fromLegacy");
    } finally {
        releaseLoad.resolve();
    }
});

test("legacy V3 file import stays blocked until a language change replaces the source", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.addInitScript(() => {
        window.confirm = () => true;
        Object.defineProperty(window, "showOpenFilePicker", {
            value: async () => [{ getFile: async () => new File([JSON.stringify({ jsonPayload: JSON.stringify({ formatVersion: 3 }) })], "v3.json") }],
        });
    });
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        if (route.request().method() !== "GET") {
            await route.abort();
            return;
        }
        await route.fulfill({ json: LegacyFixture });
    });
    const url = legacyUrl("index", "#OLDPG#0");
    url.searchParams.set("norun", "");
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    const source = page.locator("#monacoHost .view-lines");
    await expect(source).toContainText("fromLegacy", { timeout: 20000 });
    await page.getByTitle("Local file", { exact: true }).click();
    await page.getByTitle("Load a saved playground from a local file").click();
    url.hash = "";
    await expect(page).toHaveURL(url.href);
    const notice = page.getByText(UnsupportedNotice);
    await expect(notice).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await page.getByTitle(/^Run\s+Alt\+Enter$/).click();
    await expect(notice).toBeVisible();
    await expect(source).toContainText("fromLegacy");
    await page.getByText("TS", { exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect(source).not.toContainText("fromLegacy");
});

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
