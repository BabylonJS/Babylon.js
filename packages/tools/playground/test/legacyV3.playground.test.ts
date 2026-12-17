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

test("legacy invalid import preserves the save target and traversing New restores it correctly", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.addInitScript(() => {
        Object.defineProperty(window, "showOpenFilePicker", {
            value: async () => [{ getFile: async () => new File(["not valid JSON"], "invalid.json") }],
        });
    });
    const url = legacyUrl("index", "#OLDPG#7");
    url.searchParams.set("norun", "");
    const snippet = "https://snippet.babylonjs.com/OLDPG";
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        if (route.request().method() === "POST") {
            const isNew = new URL(route.request().url()).pathname === "/";
            await route.fulfill({ json: isNew ? { id: "NEWPG", version: "0" } : { id: "OLDPG", version: "8" } });
        } else {
            await route.fulfill({ json: LegacyFixture });
        }
    });
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    const source = page.locator("#monacoHost .view-lines");
    await expect(source).toContainText("fromLegacy", { timeout: 20000 });
    await page.getByTitle("Local file", { exact: true }).click();
    await page.getByTitle("Load a saved playground from a local file").click();
    await expect(page.getByText(/not valid JSON/)).toBeVisible();
    await expect(source).toContainText("fromLegacy");
    await expect(page).toHaveURL(url.href);
    const [save] = await Promise.all([page.waitForRequest((request) => request.method() === "POST"), page.getByTitle(/^Save\s+Ctrl\+S$/).click()]);
    expect(save.url()).toBe(snippet);
    url.hash = "#OLDPG#8";
    await expect(page).toHaveURL(url.href);
    await page.getByTitle("Create new", { exact: true }).click();
    await expect(source).not.toContainText("fromLegacy");
    await Promise.all([page.waitForRequest(`${snippet}/8`), page.goBack()]);
    await expect(page).toHaveURL(url.href);
    await expect(source).toContainText("fromLegacy");

    await page.goForward();
    url.hash = "";
    await expect(page).toHaveURL(url.href);
    await expect(source).not.toContainText("fromLegacy");
    await page.getByTitle(/^Save\s+Ctrl\+S$/).click();
    await page.locator("#title").fill("New document after Forward");
    await page.locator("#description").fill("Fresh save target");
    await page.locator("#tags").fill("test");
    const [newSave] = await Promise.all([page.waitForRequest((request) => request.method() === "POST"), page.locator("#ok").click()]);
    expect(new URL(newSave.url()).pathname).toBe("/");
});

test("legacy reload after a stalled callback restores the unsaved editor draft", async ({ page }) => {
    test.setTimeout(100_000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    const url = legacyUrl("index", "#STALLED#1");
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const v3 = new URL(route.request().url()).pathname === "/V3TEST/7";
        const payload = v3 ? { formatVersion: 3 } : { code: "async function createScene() { window.__legacyCallbackStalled = true; await new Promise(() => {}); }" };
        await route.fulfill({ json: { jsonPayload: JSON.stringify(payload) } });
    });
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => (window as unknown as Record<string, unknown>).__legacyCallbackStalled === true);
    await page.evaluate(() => (location.hash = "#V3TEST#7"));
    await expect(page.getByText(UnsupportedNotice)).toBeVisible();
    await page.getByTitle("Create new", { exact: true }).click();
    const reload = page.getByRole("button", { name: "Reload Playground" });
    await expect(reload).toBeVisible({ timeout: 35_000 });
    const source = page.locator("#monacoHost .view-lines");
    await source.locator(".view-line").filter({ hasText: "return scene" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" // draft after timeout");
    await expect(source).toContainText("draft after timeout");

    await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), reload.click()]);
    await expect(source).toContainText("draft after timeout", { timeout: 30_000 });
    await expect(reload).toHaveCount(0);
    await page.waitForFunction(() => !!BABYLON.EngineStore.LastCreatedScene?.activeCamera);
});

test("legacy recovery waits for a canceled scene callback to stop using window globals", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const url = legacyUrl("index", "#DELAYED#1");
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const v3 = new URL(route.request().url()).pathname === "/V3TEST/7";
        const payload = v3
            ? { formatVersion: 3 }
            : {
                  code: `async function createScene() {
                      await new Promise((resolve) => { window.__releaseLegacyCallback = resolve; });
                      window.__legacyCallbackResumed = { replacementVisible: Boolean(window.engine) };
                      throw new Error("Canceled legacy callback");
                  }`,
              };
        await route.fulfill({ json: { jsonPayload: JSON.stringify(payload) } });
    });
    await page.goto(url.href, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => typeof (window as unknown as Record<string, unknown>).__releaseLegacyCallback === "function");
    await page.evaluate(() => (location.hash = "#V3TEST#7"));
    await expect(page.getByText(UnsupportedNotice)).toBeVisible();
    await page.getByTitle("Create new", { exact: true }).click();
    await expect(page.getByText(UnsupportedNotice)).toHaveCount(0);
    await page.getByTitle(/^Run\s+Alt\+Enter$/).click();
    expect(await page.evaluate(() => Boolean(BABYLON.EngineStore.LastCreatedScene))).toBe(false);
    const callbackResult = await page.evaluate(async () => {
        const state = window as unknown as { __releaseLegacyCallback: () => void; __legacyCallbackResumed?: { replacementVisible: boolean } };
        state.__releaseLegacyCallback();
        await Promise.resolve();
        return state.__legacyCallbackResumed;
    });
    expect(callbackResult).toEqual({ replacementVisible: false });
    await page.waitForFunction(() => !!BABYLON.EngineStore.LastCreatedScene?.activeCamera);
    await expect(page.getByText("Canceled legacy callback")).toHaveCount(0);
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
