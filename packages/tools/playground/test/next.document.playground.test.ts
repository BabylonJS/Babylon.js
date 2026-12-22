import { toastTitleClassNames } from "@fluentui/react-components";
import { test, expect, type BrowserContext } from "@playwright/test";
import { BuildPlaygroundDocumentEnvelope } from "@tools/snippet-loader";
import { getGlobalConfig } from "@tools/test-tools";

import { CreateDefaultDocument } from "../src/next/document/templates";
import { fixtures } from "./compatibilityCorpus.json";
import fixtureEnvelopes from "./fixtures/classicV2.json";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const cdnPort = ":" + (process.env.CDN_PORT || 1337);
const legacyBaseUrl = process.env.PLAYGROUND_BASE_URL || getGlobalConfig().baseUrl.replace(cdnPort, process.env.PLAYGROUND_PORT || ":1338");
const legacyUrl = new URL(`frame.html${snapshot}`, legacyBaseUrl.replace(/\/?$/, "/"));
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);
const snapshotOrigin = "https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net";

function WaitForSnapshotFrameworkRequest(context: BrowserContext) {
    return context.waitForEvent("request", (request) => {
        const url = new URL(request.url());
        return url.origin === snapshotOrigin && url.pathname.endsWith("/babylon.js") && request.resourceType() === "script";
    });
}

function RejectPreviewDraftWrites() {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("babylonjs:playground-next:v3:draft:")) {
            throw new DOMException("Draft quota exceeded", "QuotaExceededError");
        }
        setItem.call(this, key, value);
    };
}

test("Preview edits survive a reload without touching legacy revision storage", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.goto(nextUrl!);
    const ready = page.locator("#root[data-playground-next-ready='true']");
    await expect(ready).toBeAttached({ timeout: 30000 });
    await page.evaluate(() => localStorage.setItem("snippetRevisions", "legacy revision data"));

    const editor = page.getByTestId("playground-next-monaco");
    const source = "const draftAfterReload = true;";
    await editor.getByRole("textbox").press("ControlOrMeta+a");
    await page.keyboard.insertText(source);
    await expect(editor.locator(".view-lines")).toContainText("draftAfterReload");

    await page.reload();
    await expect(ready).toBeAttached({ timeout: 30000 });
    await expect(editor.locator(".view-lines")).toContainText("draftAfterReload");
    expect(await page.evaluate(() => localStorage.getItem("snippetRevisions"))).toBe("legacy revision data");
});

test("Preview opens classic snippet links, protects edits and copies the loaded revision", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const requests: string[] = [];
    let offline = false;
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        requests.push(`${request.method()} ${path}`);
        const envelope = path === "/FIRST/0" ? fixtureEnvelopes.bareEsm : path === "/SECOND/7" ? fixtureEnvelopes.hybrid : undefined;
        if (offline || !envelope) {
            await route.fulfill({ status: offline ? 503 : 404 });
            return;
        }
        const { payload, ...metadata } = envelope;
        await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
    });
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
            value: { writeText: async (value: string) => sessionStorage.setItem("copiedLink", value) },
        });
    });
    const url = new URL(nextUrl!);
    url.searchParams.set("local-preview", "1");
    url.hash = "FIRST";
    await page.goto(url.href);
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    const editor = page.getByTestId("playground-next-monaco");
    const source = editor.locator(".view-lines");
    const share = page.getByRole("button", { name: "Share", exact: true });

    await expect(source).toContainText("bare-esm");
    await page.evaluate(() => (location.hash = "SECOND#7"));
    await expect(source).toContainText("hybrid");
    await share.click();
    url.hash = "SECOND#7";
    const sharedUrl = new URL(url);
    sharedUrl.search = "";
    expect(await page.evaluate(() => sessionStorage.getItem("copiedLink"))).toBe(sharedUrl.href);

    await editor.getByRole("textbox").press("ControlOrMeta+a");
    await page.keyboard.insertText("const keepMyDraft = true;");
    await expect(share).toBeDisabled();
    await page.evaluate(() => (location.hash = "FIRST"));
    await expect(page).toHaveURL(url.href);
    await expect(source).toContainText("keepMyDraft");

    await page.getByRole("button", { name: "Open", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Open a snippet" });
    await expect(dialog.getByText("Your draft is kept in this browser.", { exact: false })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Snippet ID" }).fill("FIRST");
    await dialog.getByRole("button", { name: "Open snippet" }).click();
    await expect(source).toContainText("bare-esm");
    url.hash = "FIRST";
    await expect(page).toHaveURL(url.href);

    await page.evaluate(() => (location.hash = "MISSING"));
    await expect(page.locator(`.${toastTitleClassNames.root}`).filter({ hasText: /^Could not open the snippet:/ })).toBeVisible();
    await expect(page).toHaveURL(url.href);
    await expect(source).toContainText("bare-esm");
    expect(requests).toEqual(["GET /FIRST/0", "GET /SECOND/7", "GET /FIRST/0", "GET /MISSING/0"]);

    offline = true;
    url.hash = "SECOND#7";
    await page.goto(url.href);
    await expect(source).toContainText("keepMyDraft");
    await expect(page).toHaveURL(url.href);
    await expect(share).toBeDisabled();
});

test("Preview saves V3 revisions, shares the saved link and saves a copy", async ({ page, context }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const saved = new Map<string, { payload: string; name: string; description: string; tags: string }>();
    const writes: string[] = [];
    await context.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST") {
            writes.push(path);
            const body = request.postDataJSON();
            expect(body).toMatchObject({ name: "", description: "", tags: "", payload: expect.any(String) });
            const payload = JSON.parse(body.payload);
            expect(payload).toMatchObject({ version: 3, unicode: expect.any(String) });
            expect(JSON.parse(payload.code)).toMatchObject({ formatVersion: 3, runtime: "classic" });
            const id = path === "/V3FIRST" || !saved.size ? "V3FIRST" : "V3COPY";
            const version = path === "/V3FIRST" ? 1 : 0;
            saved.set(`/${id}/${version}`, body);
            await route.fulfill({ json: { id, version } });
            return;
        }
        const record = saved.get(path);
        if (request.method() !== "GET" || !record) {
            await route.fulfill({ status: 404 });
            return;
        }
        const { payload, ...metadata } = record;
        await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
    });
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
            value: { writeText: async (value: string) => sessionStorage.setItem("copiedLink", value) },
        });
    });
    await page.goto(nextUrl!);
    const ready = page.locator("#root[data-playground-next-ready='true']");
    await expect(ready).toBeAttached({ timeout: 30000 });
    const editor = page.getByTestId("playground-next-monaco");
    const source = editor.locator(".view-lines");
    const save = page.getByRole("button", { name: "Save", exact: true });
    const share = page.getByRole("button", { name: "Share", exact: true });
    const edit = async (value: string) => {
        await editor.getByRole("textbox").press("ControlOrMeta+a");
        await page.keyboard.insertText(value);
        await expect(share).toBeDisabled();
    };

    await edit("const savedSourceFirst = 'café';");
    await save.click();
    await expect(page).toHaveURL(/#V3FIRST$/);
    await expect(share).toBeEnabled();

    await edit("const savedSourceRevision = '✓';");
    await editor.getByRole("textbox").press("ControlOrMeta+s");
    await expect(page).toHaveURL(/#V3FIRST#1$/);
    await page.reload();
    await expect(ready).toBeAttached({ timeout: 30000 });
    await expect(source).toContainText("const savedSourceRevision = '✓';");
    await share.click();
    const sharedUrl = new URL(page.url());
    sharedUrl.search = "";
    expect(await page.evaluate(() => sessionStorage.getItem("copiedLink"))).toBe(sharedUrl.href);

    if (process.env.PLAYGROUND_BASE_URL) {
        const classicUrl = new URL(legacyUrl);
        classicUrl.hash = sharedUrl.hash;
        const classic = await context.newPage();
        await classic.goto(classicUrl.href, { waitUntil: "domcontentloaded" });
        await expect(classic.getByText("This V3 snippet cannot run in the legacy Playground.")).toBeVisible({ timeout: 20000 });
        await classic.close();
    }

    await page.getByRole("button", { name: "Save As", exact: true }).click();
    await expect(page).toHaveURL(/#V3COPY$/);
    expect(writes).toEqual(["/", "/V3FIRST", "/"]);

    await page.evaluate(() => (location.hash = "V3FIRST"));
    await expect(source).toContainText("const savedSourceFirst = 'café';");
    await page.goBack();
    await expect(page).toHaveURL(/#V3COPY$/);
    await expect(source).toContainText("savedSourceRevision");
    await page.goForward();
    await expect(page).toHaveURL(/#V3FIRST$/);
    await expect(source).toContainText("savedSourceFirst");
});

test("Preview Save on a legacy snippet never updates its ID, even after retrying a failed save", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const writes: string[] = [];
    const source = "const acceptedLegacyPath = true;";
    const manifest = { v: 2, language: "JS", entry: "./index.js", files: { "./index.js": source }, imports: {} };
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST") {
            writes.push(path);
            const { entry, files } = JSON.parse(JSON.parse(request.postDataJSON().payload).code);
            expect(entry).toBe("index.js");
            expect(Object.keys(files)).toEqual(["index.js"]);
            expect(files["index.js"].split(/\r?\n/)).toEqual([source, "const retainedAfterFailure = true;"]);
            if (writes.length === 1) {
                await route.fulfill({ status: 503 });
            } else {
                await route.fulfill({ json: { id: "PREVIEWCOPY", version: "0" } });
            }
            return;
        }
        await route.fulfill({ json: { jsonPayload: JSON.stringify({ code: JSON.stringify(manifest), version: 2 }) } });
    });
    const url = new URL(nextUrl!);
    url.hash = "CLASSIC#7";
    await page.goto(url.href);
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    const editor = page.getByTestId("playground-next-monaco");
    await expect(editor.locator(".view-lines")).toContainText("acceptedLegacyPath");
    await editor.getByRole("textbox").press("End");
    await page.keyboard.insertText("\nconst retainedAfterFailure = true;");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await expect(page.locator(`.${toastTitleClassNames.root}`).filter({ hasText: /Could not save the snippet.*HTTP 503/ })).toBeVisible();
    await expect(page).toHaveURL(url.href);
    await expect(editor.locator(".view-lines")).toContainText("retainedAfterFailure");
    await expect(page.getByRole("button", { name: "Share", exact: true })).toBeDisabled();
    await save.click();
    await expect(page).toHaveURL(/#PREVIEWCOPY$/);
    expect(writes).toEqual(["/", "/"]);
});

for (const { status, restore } of [
    { status: 200, restore: "success" },
    { status: 503, restore: "success" },
    { status: 200, restore: "retry" },
    { status: 200, restore: "timeout" },
    { status: 200, restore: "superseded" },
] as const) {
    test(`History keeps its destination after Save As returns ${status} (${restore})`, async ({ page }) => {
        test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
        const releaseSave = Promise.withResolvers<void>();
        const releaseRestore = Promise.withResolvers<void>();
        const backRequest = "https://snippet.babylonjs.com/HISTORYA/0";
        let openedFirst = false;
        let restoring = false;
        await page.addInitScript((shortenDeadline) => {
            Object.defineProperty(AbortSignal, "any", { value: undefined });
            if (shortenDeadline) {
                const setTimeout = window.setTimeout.bind(window);
                window.setTimeout = (handler, delay, ...args) => setTimeout(handler, delay === 10000 ? 1500 : delay, ...args);
            }
        }, restore === "timeout");
        await page.route("https://snippet.babylonjs.com/**", async (route) => {
            const request = route.request();
            if (request.method() === "POST") {
                await releaseSave.promise;
                await route.fulfill({ status, json: { id: "SAVECOPY", version: 0 } });
                return;
            }
            const first = request.url() === backRequest;
            if (first && openedFirst && !restoring) {
                restoring = true;
                if (restore === "retry") {
                    await route.fulfill({ status: 503 });
                    return;
                }
                if (restore === "timeout" || restore === "superseded") {
                    await releaseRestore.promise;
                    return;
                }
            }
            openedFirst ||= first;
            await route.fulfill({ json: { jsonPayload: JSON.stringify({ code: first ? "// First history snippet" : "// Second history snippet" }) } });
        });
        const url = new URL(nextUrl!);
        url.hash = "HISTORYA";
        await page.goto(url.href);
        const source = page.getByTestId("playground-next-monaco").locator(".view-lines");
        await expect(source).toContainText("First history snippet");
        await page.evaluate(() => (location.hash = "HISTORYB#7"));
        await expect(source).toContainText("Second history snippet");

        const post = page.waitForRequest((request) => request.url() === "https://snippet.babylonjs.com/" && request.method() === "POST");
        await page.getByRole("button", { name: "Save As", exact: true }).click();
        await post;
        const reopening = page.waitForRequest(backRequest);
        try {
            await page.goBack();
            await expect(page).toHaveURL(url.href);
        } finally {
            releaseSave.resolve();
        }
        try {
            await reopening;
            const save = page.getByRole("button", { name: "Save", exact: true });
            const share = page.getByRole("button", { name: "Share", exact: true });
            if (restore === "superseded") {
                await expect(save).toBeDisabled();
                const cancelled = page.waitForEvent("requestfailed", (request) => request.url() === backRequest);
                await page.goForward();
                await expect(page).toHaveURL(/#HISTORYB#7$/);
                await expect(source).toContainText("Second history snippet");
                await expect(save).toBeEnabled();
                await expect(share).toBeEnabled();
                await cancelled;
                return;
            }
            if (restore === "retry" || restore === "timeout") {
                const retry = page.getByRole("button", { name: "Retry opening history entry" });
                await expect(retry).toBeEnabled();
                await expect(page).toHaveURL(url.href);
                await expect(source).toContainText("Second history snippet");
                await expect(save).toBeDisabled();
                await expect(share).toBeDisabled();
                await retry.click();
            }
        } finally {
            releaseRestore.resolve();
        }
        await expect(source).toContainText("First history snippet");
        await expect(page).toHaveURL(url.href);
        await page.goForward();
        await expect(page).toHaveURL(/#HISTORYB#7$/);
        await expect(source).toContainText("Second history snippet");
    });
}

test("History restoration clears preparation errors after navigating during Save As", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const releaseSave = Promise.withResolvers<void>();
    const first = BuildPlaygroundDocumentEnvelope({
        ...CreateDefaultDocument("classic"),
        files: { "index.js": "// First history snippet" },
    });
    const validSecond = CreateDefaultDocument("esm-module");
    const second = BuildPlaygroundDocumentEnvelope({
        ...validSecond,
        files: { "index.js": `import "./missing.js";\n${validSecond.files["index.js"]}` },
    });
    const response = (record: typeof first) => {
        const { payload, ...metadata } = record;
        return { ...metadata, jsonPayload: payload };
    };
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
            await releaseSave.promise;
            await route.fulfill({ json: { id: "SAVECOPY", version: 0 } });
            return;
        }
        await route.fulfill({ json: response(request.url().includes("/HISTORYA/") ? first : second) });
    });
    const url = new URL(nextUrl!);
    url.hash = "HISTORYA";
    await page.goto(url.href);
    const editor = page.getByTestId("playground-next-monaco");
    const source = editor.locator(".view-lines");
    await expect(source).toContainText("First history snippet");
    await page.evaluate(() => (location.hash = "HISTORYB#7"));
    await expect(source).toContainText("missing.js");

    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("radio", { name: "Problems" }).click();
    const problems = page.getByTestId("playground-next-problems-pane");
    await expect(problems).toContainText("missing.js");
    await editor.getByRole("textbox").press("ControlOrMeta+a");
    await page.keyboard.insertText(validSecond.files["index.js"]);

    const post = page.waitForRequest((request) => request.url() === "https://snippet.babylonjs.com/" && request.method() === "POST");
    await page.getByRole("button", { name: "Save As", exact: true }).click();
    await post;
    try {
        await page.goBack();
        await expect(page).toHaveURL(url.href);
    } finally {
        releaseSave.resolve();
    }

    await expect(source).toContainText("First history snippet");
    await expect(problems).not.toContainText("missing.js");
    await expect(problems.getByText("No problems detected.")).toBeVisible();
});

for (const { runtime, source, saveCommand } of [
    { runtime: "babylon-esm", source: `import "./unfinished.js";\nexport const unfinished = true;`, saveCommand: "Save" },
    {
        runtime: "classic",
        source: `function loadHelper() { return import("https://example.com/unpinned.js"); }\nfunction createScene() { return new BABYLON.Scene(engine); }`,
        saveCommand: "Save As",
    },
] as const) {
    test(`${saveCommand} preserves ${runtime} source and warns about unverified dependencies`, async ({ page }) => {
        test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
        const initial = BuildPlaygroundDocumentEnvelope({
            ...CreateDefaultDocument(runtime),
            framework: { channel: "stable", version: "9.38.0" },
            files: { "index.js": source },
        });
        let saved = initial;
        await page.route("https://snippet.babylonjs.com/**", async (route) => {
            const request = route.request();
            const path = new URL(request.url()).pathname;
            if (request.method() === "POST") {
                expect(path).toBe(saveCommand === "Save" ? "/UNVERIFIED" : "/");
                saved = request.postDataJSON();
                const document = JSON.parse(JSON.parse(saved.payload).code);
                expect(document.files["index.js"]).toBe(source);
                expect(document.resolution).toBeUndefined();
                await route.fulfill({ json: saveCommand === "Save" ? { id: "UNVERIFIED", version: 1 } : { id: "UNVERIFIEDCOPY", version: 0 } });
                return;
            }
            const { payload, ...metadata } = path === "/UNVERIFIED/0" ? initial : saved;
            await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
        });
        const url = new URL(nextUrl!);
        url.hash = "UNVERIFIED";
        await page.goto(url.href);
        const sourceLines = page.getByTestId("playground-next-monaco").locator(".view-lines");
        const marker = runtime === "classic" ? "unpinned.js" : "unfinished.js";
        await expect(sourceLines).toContainText(marker);
        await page.getByRole("button", { name: saveCommand, exact: true }).click();
        await expect(page).toHaveURL(saveCommand === "Save" ? /#UNVERIFIED#1$/ : /#UNVERIFIEDCOPY$/);
        const warningText = "Saved link is not reproducible: some dependencies are not pinned.";
        const warning = page.getByTitle(warningText);
        await expect(warning).toBeVisible();
        await page.setViewportSize({ width: 320, height: 700 });
        await expect(warning).toBeVisible();
        await expect(warning.getByText("Link not reproducible", { exact: true })).toBeVisible();
        const status = page.getByRole("group", { name: "Playground status" });
        const runState = status.getByText("Idle", { exact: true });
        await expect(warning).toBeInViewport({ ratio: 1 });
        await expect(runState).toBeInViewport({ ratio: 1 });
        const warningBounds = await warning.boundingBox();
        const runStateBounds = await runState.boundingBox();
        const statusBounds = await status.boundingBox();
        expect(warningBounds).not.toBeNull();
        expect(runStateBounds).not.toBeNull();
        expect(statusBounds).not.toBeNull();
        expect(warningBounds!.x).toBeGreaterThanOrEqual(statusBounds!.x);
        expect(warningBounds!.x + warningBounds!.width).toBeLessThanOrEqual(statusBounds!.x + statusBounds!.width);
        expect(warningBounds!.y).toBeGreaterThanOrEqual(statusBounds!.y);
        expect(warningBounds!.y + warningBounds!.height).toBeLessThanOrEqual(statusBounds!.y + statusBounds!.height);
        expect(runStateBounds!.x).toBeGreaterThanOrEqual(statusBounds!.x);
        expect(runStateBounds!.x + runStateBounds!.width).toBeLessThanOrEqual(statusBounds!.x + statusBounds!.width);
        expect(runStateBounds!.y).toBeGreaterThanOrEqual(statusBounds!.y);
        expect(runStateBounds!.y + runStateBounds!.height).toBeLessThanOrEqual(statusBounds!.y + statusBounds!.height);
        await page.reload();
        await expect(sourceLines).toContainText(marker);
        await expect(warning).toBeVisible();
    });
}

test("Repairing an unfinished ESM save reuses existing package pins after npm latest changes", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const source = `import "pg-save-pin";
export const createEngine = () => ({
    dispose() {}, getFps() { return 60; }, resize() {}, runRenderLoop() {}, stopRenderLoop() {}
});
export const createScene = () => ({ render() {}, dispose() {} });`;
    const removedUrl = "https://example.com/removed-helper.js";
    const unfinished = `import "./missing.js";\nimport "${removedUrl}";\n${source}`;
    const pin = { specifier: "pg-save-pin", version: "1.2.3", url: "https://esm.sh/pg-save-pin@1.2.3", immutable: true };
    const initial = BuildPlaygroundDocumentEnvelope({
        ...CreateDefaultDocument("babylon-esm"),
        framework: { channel: "stable", version: "9.38.0" },
        files: { "index.js": unfinished },
        resolution: {
            policyVersion: 3,
            dependencies: { [pin.specifier]: pin, [removedUrl]: { specifier: removedUrl, url: removedUrl, immutable: false } },
        },
    });
    const revisions: (typeof initial)[] = [];
    let registryRequests = 0;
    await page.route("https://registry.npmjs.org/pg-save-pin/latest", async (route) => {
        registryRequests++;
        await route.fulfill({ json: { version: "2.0.0" }, headers: { "Access-Control-Allow-Origin": "*" } });
    });
    await page.route("https://esm.sh/pg-save-pin@*", (route) =>
        route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "export {};" })
    );
    await page.route("https://cdn.babylonjs.com/v9.38.0/esm/babylon.esm.js", (route) =>
        route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "export class Engine {}" })
    );
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === "POST") {
            expect(path).toBe(revisions.length === 0 ? "/" : "/REPAIR");
            revisions.push(request.postDataJSON());
            await route.fulfill({ json: { id: "REPAIR", version: revisions.length - 1 } });
            return;
        }
        const revision = Number(path.split("/").at(-1));
        const { payload, ...metadata } = path === "/ORIGINAL/0" ? initial : revisions[revision];
        await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
    });
    const url = new URL(nextUrl!);
    url.hash = "ORIGINAL";
    await page.goto(url.href);
    const editor = page.getByTestId("playground-next-monaco");
    const save = page.getByRole("button", { name: "Save", exact: true });
    const warning = page.getByText("Saved link is not reproducible:", { exact: false });
    const removedImport = editor.locator(".view-line").filter({ hasText: removedUrl });
    await removedImport.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Backspace");
    await expect(removedImport).toHaveCount(0);
    await page.getByRole("button", { name: "Save As", exact: true }).click();
    await expect(page).toHaveURL(/#REPAIR$/);
    const savedResolution = (revision: number) => JSON.parse(JSON.parse(revisions[revision].payload!).code).resolution;
    expect(savedResolution(0)).toEqual({ policyVersion: 3, incomplete: true, dependencies: { [pin.specifier]: pin } });
    await page.reload();
    await expect(editor.locator(".view-lines")).toContainText("missing.js");
    await expect(warning).toBeVisible();
    const missingImport = editor.locator(".view-line").filter({ hasText: "missing.js" });
    await missingImport.click();
    await page.keyboard.press("Home");
    await page.keyboard.insertText("// ");
    await expect(missingImport).toContainText('// import "./missing.js";');
    const run = page.getByRole("button", { name: "Run", exact: true });
    await Promise.all([page.waitForRequest(pin.url), run.click()]);
    await expect(page.getByRole("group", { name: "Playground status" }).getByText("Running", { exact: true })).toBeVisible();
    await save.click();
    await expect(page).toHaveURL(/#REPAIR#1$/);
    expect(savedResolution(1).dependencies[pin.specifier]).toEqual(pin);
    expect(savedResolution(1).incomplete).toBeUndefined();
    expect(registryRequests).toBe(0);
    await expect(warning).toBeHidden();
});

test("Save captures the exact run pins and replays them even after npm latest changes", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const mutableUrl = "https://example.com/unstable-helper.js";
    const source = `import "pg-save-pin";
import "${mutableUrl}";
export const createEngine = () => ({
    dispose() {}, getFps() { return 60; }, resize() {}, runRenderLoop() {}, stopRenderLoop() {}
});
export const createScene = () => ({ render() {}, dispose() {} });`;
    const initial = BuildPlaygroundDocumentEnvelope({
        ...CreateDefaultDocument("babylon-esm"),
        framework: { channel: "stable", version: "9.38.0" },
        files: { "index.js": source },
    });
    const pinnedUrl = "https://esm.sh/pg-save-pin@1.2.3";
    let saved = initial;
    let latest = "1.2.3";
    let registryRequests = 0;
    await page.route("https://registry.npmjs.org/pg-save-pin/latest", async (route) => {
        registryRequests++;
        await route.fulfill({ json: { version: latest }, headers: { "Access-Control-Allow-Origin": "*" } });
    });
    await page.route("https://esm.sh/pg-save-pin@*", (route) =>
        route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "export {};" })
    );
    await page.route(mutableUrl, (route) => route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "export {};" }));
    await page.route("https://cdn.babylonjs.com/v9.38.0/esm/babylon.esm.js", (route) =>
        route.fulfill({ contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: "export class Engine {}" })
    );
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        if (route.request().method() === "POST") {
            saved = route.request().postDataJSON();
            expect(JSON.parse(JSON.parse(saved.payload).code).resolution.dependencies).toMatchObject({
                "pg-save-pin": { version: "1.2.3", immutable: true },
                [mutableUrl]: { immutable: false },
            });
            await route.fulfill({ json: { id: "PINNED", version: 1 } });
            return;
        }
        const record = new URL(route.request().url()).pathname === "/PINNED/1" ? saved : initial;
        const { payload, ...metadata } = record;
        await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
    });
    const url = new URL(nextUrl!);
    url.hash = "PINNED";
    await page.goto(url.href);
    const editor = page.getByTestId("playground-next-monaco").locator(".view-lines");
    const run = page.getByRole("button", { name: "Run", exact: true });
    const running = page.getByRole("group", { name: "Playground status" }).getByText("Running", { exact: true });
    await expect(editor).toContainText("pg-save-pin");
    await Promise.all([page.waitForRequest(pinnedUrl), run.click()]);
    await expect(running).toBeVisible();
    latest = "2.0.0";
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveURL(/#PINNED#1$/);
    await expect(page.getByText("Saved link is not reproducible:", { exact: false })).toBeVisible();
    await page.reload();
    await expect(editor).toContainText("pg-save-pin");
    await Promise.all([page.waitForRequest(pinnedUrl), run.click()]);
    await expect(running).toBeVisible();
    expect(registryRequests).toBe(1);
});

test("A stalled save response body times out without retrying or losing the draft", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.route("https://snippet.babylonjs.com/**", (route) => route.abort());
    await page.addInitScript(() => {
        const fetch = window.fetch;
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = (milliseconds) => timeout(milliseconds === 15000 ? 500 : milliseconds);
        window.fetch = async (input, options) => {
            if (options?.method === "POST" && typeof input === "string" && new URL(input, location.href).origin === "https://snippet.babylonjs.com") {
                sessionStorage.setItem("posted", String(Number(sessionStorage.getItem("posted")) + 1));
                const stream = new ReadableStream({
                    start(controller) {
                        controller.enqueue(new TextEncoder().encode('{"id":'));
                        options.signal?.addEventListener("abort", () => controller.error(options.signal?.reason), { once: true });
                    },
                });
                return new Response(stream, { status: 200 });
            }
            return await fetch(input, options);
        };
    });
    await page.goto(nextUrl!);
    const editor = page.getByTestId("playground-next-monaco");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await editor.getByRole("textbox").press("ControlOrMeta+a");
    await page.keyboard.insertText("const keepTimedOutDraft = true;");
    await save.click();
    await expect(page.locator(`.${toastTitleClassNames.root}`).filter({ hasText: "The remote outcome is unknown" })).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(page).toHaveURL(nextUrl!);
    await page.reload();
    await expect(editor.locator(".view-lines")).toContainText("keepTimedOutDraft");
    expect(await page.evaluate(() => sessionStorage.getItem("posted"))).toBe("1");
});

test("Classic fallback opens the saved V2 revision and snapshot without losing unstored preview edits", async ({ page, context }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.addInitScript(RejectPreviewDraftWrites);
    const { payload, ...metadata } = fixtureEnvelopes.bareEsm;
    let snippetLoads = 0;
    await context.route("https://snippet.babylonjs.com/CORPUS/7", async (route) => {
        snippetLoads++;
        await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
    });
    let writes = 0;
    await page.route("https://snippet.babylonjs.com/", async (route) => {
        writes++;
        await route.abort();
    });
    await context.route("https://example.com/classic-core.js", (route) =>
        route.fulfill({
            contentType: "application/javascript",
            headers: { "Access-Control-Allow-Origin": "*" },
            body: "export const { Scene, FreeCamera, Vector3 } = globalThis.BABYLON;",
        })
    );
    const url = new URL(nextUrl!);
    const selectedSnapshot = new URLSearchParams(url.search.replaceAll("+", "%2B")).get("snapshot");
    url.search += url.search ? "&local-preview=1" : "?local-preview=1";
    url.hash = "CORPUS#7";
    await page.goto(url.href);
    const editor = page.getByTestId("playground-next-monaco");
    await expect(editor.locator(".view-lines")).toContainText("bare-esm");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(`.${toastTitleClassNames.root}`).filter({ hasText: "This legacy snippet cannot run in Next and was not converted." })).toBeVisible();
    await expect(page).toHaveURL(url.href);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator(`.${toastTitleClassNames.root}`).filter({ hasText: "Local edits stay in the preview." })).toBeVisible();
    expect(writes).toBe(0);
    await editor.getByRole("textbox").press("Control+End");
    await page.keyboard.insertText("\nconst previewOnlyEdit = true;");
    await expect(editor.locator(".view-lines")).toContainText("previewOnlyEdit");

    const classic = page.getByRole("link", { name: "Classic", exact: true });
    await expect(classic).toHaveAttribute("href", /#CORPUS#7$/);
    const frameworkRequestPromise = selectedSnapshot ? WaitForSnapshotFrameworkRequest(context) : undefined;
    const [classicPage, frameworkRequest] = await Promise.all([page.waitForEvent("popup"), frameworkRequestPromise, classic.click()]);
    const legacySource = classicPage.locator("#monacoHost .view-lines");
    await expect(legacySource).toContainText("bare-esm", { timeout: 30000 });
    await expect(legacySource).not.toContainText("previewOnlyEdit");
    const destination = new URL(classicPage.url());
    expect(destination.hash).toBe("#CORPUS#7");
    expect([...new URLSearchParams(destination.search.replaceAll("+", "%2B"))]).toEqual(selectedSnapshot ? [["snapshot", selectedSnapshot]] : []);
    if (frameworkRequest) {
        expect(frameworkRequest.frame().page()).toBe(classicPage);
        expect(decodeURIComponent(new URL(frameworkRequest.url()).pathname)).toBe(`/${selectedSnapshot}/babylon.js`);
    }
    expect(snippetLoads).toBe(2);
    await expect(page).toHaveURL(url.href);
    await expect(editor.locator(".view-lines")).toContainText("previewOnlyEdit");
});

test("Classic requests the complete snapshot ref when it contains URL and replacement characters", async ({ page, context }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const { payload, ...metadata } = fixtureEnvelopes.bareEsm;
    await context.route("https://snippet.babylonjs.com/CORPUS/7", (route) => route.fulfill({ json: { ...metadata, jsonPayload: payload } }));
    await context.route("https://cdn.babylonjs.com/timestamp.js?*", (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
    const frameworkPath = "/refs/heads/feature-snapshot%3Dqa%24%24+%26%23%25raw/babylon.js";
    await context.route(
        (url) => url.origin === snapshotOrigin && url.pathname === frameworkPath,
        (route) => route.abort()
    );

    const url = new URL(nextUrl!);
    url.search = "?snapshot=refs/heads/feature-snapshot=qa$$+%26%23%raw";
    url.hash = "CORPUS#7";
    await page.goto(url.href);
    const classic = page.getByRole("link", { name: "Classic", exact: true });
    await expect(classic).toHaveAttribute("href", /#CORPUS#7$/);
    const [classicPage, frameworkRequest] = await Promise.all([page.waitForEvent("popup"), WaitForSnapshotFrameworkRequest(context), classic.click()]);
    expect(frameworkRequest.frame().page()).toBe(classicPage);
    expect(new URL(frameworkRequest.url()).pathname).toBe(frameworkPath);
});

test("Preview asks before discarding edits when local draft storage fails", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.addInitScript(RejectPreviewDraftWrites);
    await page.route("https://snippet.babylonjs.com/FIRST/0", async (route) => {
        const { payload, ...metadata } = fixtureEnvelopes.bareEsm;
        await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
    });
    await page.goto(nextUrl!);
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    const editor = page.getByTestId("playground-next-monaco");
    await editor.getByRole("textbox").press("ControlOrMeta+a");
    await page.keyboard.insertText("const latestUnstoredEdit = true;");

    const open = page.getByRole("button", { name: "Open", exact: true });
    const dialog = page.getByRole("dialog", { name: "Open a snippet" });
    await open.click();
    await expect(dialog.getByText("Your latest edits could not be kept", { exact: false })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(editor.locator(".view-lines")).toContainText("latestUnstoredEdit");
    await open.click();
    await dialog.getByRole("textbox", { name: "Snippet ID" }).fill("FIRST");
    await dialog.getByRole("button", { name: "Discard edits and open" }).click();
    await expect(editor.locator(".view-lines")).toContainText("bare-esm");
});

for (const { key, engine, sceneMarker, features } of fixtures) {
    test(`Legacy Playground renders the ${sceneMarker} V2 corpus fixture`, async ({ page }) => {
        const envelope = fixtureEnvelopes[key as keyof typeof fixtureEnvelopes];
        const url = new URL(legacyUrl);
        url.hash = "CORPUS#0";
        const requests: string[] = [];
        await page.addInitScript((backend) => sessionStorage.setItem("engineVersion", backend), engine === "WebGL1" ? "WebGL" : engine);
        await page.route("https://snippet.babylonjs.com/CORPUS/0", async (route) => {
            requests.push(route.request().method());
            const { payload, ...metadata } = envelope;
            await route.fulfill({ json: { ...metadata, jsonPayload: payload } });
        });
        let moduleLoads = 0;
        await page.route("https://example.com/classic-core.js", async (route) => {
            moduleLoads++;
            await route.fulfill({
                contentType: "application/javascript",
                headers: { "Access-Control-Allow-Origin": "*" },
                body: "export const { Scene, FreeCamera, Vector3 } = globalThis.BABYLON;",
            });
        });

        await page.goto(url.href);
        await expect
            .poll(
                async () =>
                    await page.evaluate((marker) => {
                        const engine = (
                            window as Window & {
                                engine?: { webGLVersion: number; scenes: { metadata?: { fixture: string }; getFrameId(): number }[] };
                            }
                        ).engine;
                        const scene = engine?.scenes.find((scene) => scene.metadata?.fixture === marker);
                        return scene && scene.getFrameId() > 0 ? engine?.webGLVersion : null;
                    }, sceneMarker),
                { timeout: 30000 }
            )
            .toBe(engine === "WebGL1" ? 1 : 2);
        expect(requests).toEqual(["GET"]);
        expect(moduleLoads).toBe(features.includes("BareImports") ? 1 : 0);
    });

    if (features.includes("BareImports")) {
        test(`Preview type-checks Classic globals without inventing types for the ${sceneMarker} fixture's shim`, async ({ page }) => {
            test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
            const { payload, ...metadata } = fixtureEnvelopes[key as keyof typeof fixtureEnvelopes];
            await page.route("https://snippet.babylonjs.com/CORPUS/0", (route) => route.fulfill({ json: { ...metadata, jsonPayload: payload } }));
            await page.route("**/*.d.ts", (route) =>
                route.fulfill({
                    contentType: "text/plain",
                    body: new URL(route.request().url()).pathname.endsWith("/babylon.d.ts")
                        ? `declare namespace BABYLON {
                            class Engine {}
                            class Scene { constructor(engine: Engine); metadata: unknown; }
                            class Vector3 { constructor(x: number, y: number, z: number); }
                            class FreeCamera { constructor(name: string, position: Vector3, scene: Scene); }
                        }`
                        : "",
                })
            );
            const url = new URL(nextUrl!);
            url.hash = "CORPUS";
            await page.goto(url.href);

            const editor = page.getByTestId("playground-next-monaco");
            await expect(editor.locator(".view-lines")).toContainText(sceneMarker);
            const input = editor.getByRole("textbox");
            const errors = editor.locator(".squiggly-error");
            await input.press("Control+End");
            await page.keyboard.insertText('\nnew BABYLON.Vector3("wrong", 0, 0);');
            await expect(errors).toHaveCount(2, { timeout: 15000 });
            await input.press("Control+End");
            await input.press("Shift+Home");
            await input.press("Backspace");
            await expect(errors).toHaveCount(1, { timeout: 15000 });
        });
    }
}
