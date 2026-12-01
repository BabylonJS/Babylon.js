import { expect, test, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";

import { type IExecutionSnapshot, RunnerChannel, RunnerProtocolVersion } from "../src/next/contracts/runner";
import { type RunService } from "../src/next/runtime/runService";

const HostOrigin = "http://127.0.0.1:1351";
const DedicatedOrigin = "http://127.0.0.1:1371";
const LocalOrigin = "http://127.0.0.1:1372";
const Snapshot: IExecutionSnapshot = {
    runtime: "babylon-esm",
    backend: "webgpu",
    framework: { channel: "stable" },
    entry: "index.js",
    modules: {
        "index.js": `import { count } from "./nested/a.js"; import { base } from "fixture-package";
            export const result = count() + base + (await import("./nested/lazy.js")).extra;
            export function delta() { return 2; }`,
        "nested/a.js": `import { delta } from "../index.js"; export const count = () => delta();`,
        "nested/lazy.js": `export const extra = 1;`,
    },
    importMap: { "fixture-package": `${LocalOrigin}/package.js` },
    resolution: { policyVersion: 1, dependencies: {} },
};
interface ICounts {
    listeners: number;
    urls: number;
}

interface IFixtureWindow extends Window {
    RunService: typeof RunService;
    service: RunService;
    counts: () => ICounts;
    retired: ICounts[];
}

function Bundle(entry: string, runnerUrl: string) {
    return buildSync({
        entryPoints: [path.resolve(__dirname, "fixtures", entry)],
        alias: { core: path.resolve(__dirname, "../../../dev/core/src") },
        define: { "import.meta.env.VITE_PLAYGROUND_RUNNER_URL": JSON.stringify(runnerUrl) },
        bundle: true,
        format: "esm",
        platform: "browser",
        write: false,
    }).outputFiles[0].text;
}

async function SetUpAsync(page: Page, runnerOrigin: string): Promise<string> {
    const runnerUrl = `${runnerOrigin}/runner.html`;
    const hostCode = Bundle("nextRunHost.ts", runnerUrl);
    const runnerCode = Bundle("nextRunnerAdapter.ts", runnerUrl);
    await page.route("**/*", async (route) => {
        const { origin, pathname } = new URL(route.request().url());
        if (origin === HostOrigin && pathname === "/host.html") {
            await route.fulfill({ contentType: "text/html", body: `<main></main><script type="module" src="/host.js"></script>` });
        } else if (origin === runnerOrigin && pathname === "/runner.html") {
            await route.fulfill({ contentType: "text/html", body: `<canvas></canvas><script type="module" src="/runner.js"></script>` });
        } else if (origin === HostOrigin && pathname === "/host.js") {
            await route.fulfill({ contentType: "application/javascript", body: hostCode });
        } else if (origin === runnerOrigin && pathname === "/runner.js") {
            await route.fulfill({ contentType: "application/javascript", headers: { "access-control-allow-origin": "*" }, body: runnerCode });
        } else if (origin === LocalOrigin && pathname === "/package.js") {
            await route.fulfill({ contentType: "application/javascript", headers: { "access-control-allow-origin": "*" }, body: "export const base = 4;" });
        } else if (origin === LocalOrigin && pathname === "/peer.html") {
            await route.fulfill({ contentType: "text/html", body: "<title>Unrelated frame</title>" });
        } else {
            await route.abort();
        }
    });

    await page.addInitScript(() => {
        const context = window as IFixtureWindow;
        const callbacks = new Map<string, Set<EventListenerOrEventListenerObject>>();
        const urls = new Set<string>();
        const add = window.addEventListener;
        const remove = window.removeEventListener;
        const create = URL.createObjectURL;
        const revoke = URL.revokeObjectURL;
        context.counts = () => ({ listeners: Array.from(callbacks.values()).reduce((count, set) => count + set.size, 0), urls: urls.size });
        window.addEventListener = (type, listener, options) => {
            let set = callbacks.get(type);
            if (!set) {
                callbacks.set(type, (set = new Set()));
            }
            set.add(listener);
            add.call(window, type, listener, options);
        };
        window.removeEventListener = (type, listener, options) => {
            const removed = callbacks.get(type)?.delete(listener);
            remove.call(window, type, listener, options);
            if (removed && type === "message" && window.parent !== window) {
                window.parent.postMessage({ retired: context.counts() }, "*");
            }
        };
        URL.createObjectURL = (blob) => {
            const url = create(blob);
            urls.add(url);
            return url;
        };
        URL.revokeObjectURL = (url) => {
            revoke(url);
            urls.delete(url);
        };
        context.retired = [];
        if (window.parent === window) {
            add.call(window, "message", (event: MessageEvent<{ retired?: ICounts }>) => {
                if (event.data?.retired) {
                    context.retired.push(event.data.retired);
                }
            });
        }
    });
    await page.goto(`${HostOrigin}/host.html`);
    await page.evaluate(() => {
        const context = window as IFixtureWindow;
        context.service = new context.RunService();
        context.service.attach(document.querySelector("main")!);
    });
    return runnerUrl;
}

for (const runnerOrigin of [HostOrigin, DedicatedOrigin]) {
    const mode = runnerOrigin === HostOrigin ? "opaque" : "dedicated";
    test(`Playground runner stays at steady state for 50 authenticated ${mode} run-stop cycles`, async ({ page }) => {
        test.setTimeout(90_000);
        const runnerUrl = await SetUpAsync(page, runnerOrigin);
        const baseline = await page.evaluate(() => (window as IFixtureWindow).counts());

        for (let cycle = 0; cycle < 50; cycle++) {
            await page.evaluate(async (snapshot) => (window as IFixtureWindow).service.runAsync(snapshot), Snapshot);
            expect(
                await page.evaluate(() => {
                    const { state, backend } = (window as IFixtureWindow).service;
                    return { state, backend };
                }),
                `run ${cycle}`
            ).toEqual({ state: "running", backend: "webgl2" });
            const iframe = page.locator("main iframe");
            await expect(iframe).toHaveCount(1);
            await expect(iframe).toHaveAttribute("sandbox", mode === "opaque" ? "allow-scripts allow-pointer-lock" : "allow-scripts allow-same-origin allow-pointer-lock");
            const frame = page.frames().find((frame) => frame.url().startsWith(`${runnerUrl}#`))!;
            expect(await frame.evaluate(() => (window as IFixtureWindow).counts())).toEqual({ listeners: 6, urls: 3 });
            await expect(frame.locator("canvas")).toHaveAttribute("data-run", "7");

            if (cycle === 0) {
                const { runId, nonce } = Object.fromEntries(new URLSearchParams(new URL(frame.url()).hash.slice(1)));
                const envelope = { channel: RunnerChannel, protocol: RunnerProtocolVersion, runId, nonce };
                await page.evaluate(
                    ({ envelope, runnerOrigin }) => {
                        const runner = document.querySelector("main iframe");
                        runner?.contentWindow?.postMessage({ ...envelope, nonce: "invalid", type: "stop" }, runnerOrigin);
                    },
                    { envelope, runnerOrigin: mode === "opaque" ? "*" : runnerOrigin }
                );
                await page.evaluate((url) => (document.body.appendChild(document.createElement("iframe")).src = url), `${LocalOrigin}/peer.html`);
                const peer = page.frame({ url: `${LocalOrigin}/peer.html` }) ?? (await page.waitForEvent("framenavigated", (frame) => frame.url().endsWith("/peer.html")));
                await peer.evaluate(
                    ({ envelope, host, runner }) => {
                        parent.postMessage({ ...envelope, type: "state", state: "failed" }, host);
                        parent.frames[0].postMessage({ ...envelope, type: "stop" }, runner);
                    },
                    { envelope, host: HostOrigin, runner: mode === "opaque" ? "*" : runnerOrigin }
                );
                await page.evaluate(async () => (window as IFixtureWindow).service.setInspectorVisibleAsync(true));
                await expect(frame.locator("canvas")).toHaveAttribute("data-inspector", "true");
                await expect.poll(async () => page.evaluate(() => (window as IFixtureWindow).service.fps)).toBe(55);
                await frame.evaluate(() => window.dispatchEvent(new ErrorEvent("error", { message: "fixture runtime error" })));
                await expect.poll(async () => page.evaluate(() => (window as IFixtureWindow).service.errors.map(({ message }) => message))).toEqual(["fixture runtime error"]);
                expect(await page.evaluate(() => (window as IFixtureWindow).service.console.map(({ text }) => text))).toContain("fixture started 7");
                await page.evaluate(() => document.querySelector("body > iframe")?.remove());
            }

            await page.evaluate(async () => (window as IFixtureWindow).service.stopAsync());
            const stopped = await page.evaluate(() => {
                const context = window as IFixtureWindow;
                return {
                    host: context.counts(),
                    runner: context.retired.at(-1),
                    retirements: context.retired.length,
                    state: context.service.state,
                    backend: context.service.backend,
                    fps: context.service.fps,
                    disposeErrors: context.service.errors.filter(({ phase }) => phase === "dispose"),
                };
            });
            expect(stopped, `stop ${cycle}`).toEqual({
                host: baseline,
                runner: { listeners: 0, urls: 0 },
                retirements: cycle + 1,
                state: "stopped",
                backend: undefined,
                fps: undefined,
                disposeErrors: [],
            });
            await expect(page.locator("iframe")).toHaveCount(0);
        }
    });
}

test("Playground dedicated runner preserves another frame's storage across startup and teardown", async ({ page }) => {
    await SetUpAsync(page, DedicatedOrigin);
    await page.evaluate(async (snapshot) => {
        const { RunService } = window as IFixtureWindow;
        const other = new RunService();
        other.attach(document.body.appendChild(document.createElement("aside")));
        await other.runAsync(snapshot);
    }, Snapshot);
    const otherCanvas = page.frameLocator("aside iframe").locator("canvas");
    await expect(otherCanvas).toHaveAttribute("data-run", "7");
    const storage = (write: boolean) =>
        otherCanvas.evaluate(async (_, write) => {
            const name = "runner-persistence";
            if (write) {
                localStorage.setItem(name, "local");
                const cache = await caches.open(name);
                await cache.put(`/${name}`, new Response("cache"));
            } else if (!(await indexedDB.databases()).some((database) => database.name === name)) {
                return { local: localStorage.getItem(name), cache: await (await caches.match(`/${name}`))?.text(), indexed: undefined };
            }

            const indexed = await new Promise<unknown>((resolve, reject) => {
                const open = indexedDB.open(name);
                open.onupgradeneeded = () => open.result.createObjectStore("data");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const database = open.result;
                    const transaction = database.transaction("data", write ? "readwrite" : "readonly");
                    const store = transaction.objectStore("data");
                    const request = write ? store.put("indexed", name) : store.get(name);
                    transaction.oncomplete = () => resolve(request.result);
                    transaction.onabort = () => reject(transaction.error);
                    database.close();
                };
            });
            return { local: localStorage.getItem(name), cache: await (await caches.match(`/${name}`))?.text(), indexed };
        }, write);
    const expected = { local: "local", cache: "cache", indexed: "indexed" };

    await storage(true);
    await page.evaluate(async (snapshot) => (window as IFixtureWindow).service.runAsync(snapshot), Snapshot);
    await expect(page.frameLocator("main iframe").locator("canvas")).toHaveAttribute("data-run", "7");
    expect.soft(await storage(false), "storage after first frame starts").toEqual(expected);

    await storage(true);
    await page.evaluate(async () => (window as IFixtureWindow).service.stopAsync());
    await expect(page.locator("main iframe")).toHaveCount(0);
    expect(await storage(false), "storage after first frame stops").toEqual(expected);
});

test("Playground runner starts a non-rendering entry without reporting a backend", async ({ page }) => {
    await SetUpAsync(page, HostOrigin);
    await page.evaluate(async (snapshot) => (window as IFixtureWindow).service.runAsync(snapshot), { ...Snapshot, runtime: "esm-module", backend: "auto" });
    await expect(page.frameLocator("main iframe").locator("canvas")).toHaveAttribute("data-run", "7");
    const result = await page.evaluate(() => {
        const { state, backend } = (window as IFixtureWindow).service;
        return { state, backend };
    });
    expect(result).toEqual({ state: "running", backend: undefined });
    await page.evaluate(async () => (window as IFixtureWindow).service.stopAsync());
});

test("Playground runner disposes a handle returned after cancellation, even when disposal rejects", async ({ page }) => {
    await SetUpAsync(page, HostOrigin);
    await page.evaluate(
        (snapshot) => {
            void (window as IFixtureWindow).service.runAsync(snapshot);
        },
        { ...Snapshot, modules: { ...Snapshot.modules, [Snapshot.entry]: `${Snapshot.modules[Snapshot.entry]}\nexport const waitForAbort = true, disposeFails = true;` } }
    );
    await expect(page.frameLocator("main iframe").locator("canvas")).toHaveAttribute("data-run", "7");
    expect(await page.evaluate(() => (window as IFixtureWindow).service.state)).toBe("preparing");
    await page.evaluate(async () => (window as IFixtureWindow).service.stopAsync());
    await expect(page.locator("main iframe")).toHaveCount(0);
    expect(await page.evaluate(() => (window as IFixtureWindow).retired)).toEqual([{ listeners: 0, urls: 0 }]);
    expect(await page.evaluate(() => (window as IFixtureWindow).service.errors)).toMatchObject([{ phase: "dispose", message: "fixture disposal failed" }]);
});

for (const { modules, error } of [
    {
        modules: { ...Snapshot.modules, "invalid.js": `import "./missing.js";` },
        error: { phase: "load", message: 'Module "invalid.js" imports "./missing.js", which is not in the execution snapshot.' },
    },
    {
        modules: { ...Snapshot.modules, [Snapshot.entry]: `${Snapshot.modules[Snapshot.entry]}\nexport const startFails = true;` },
        error: { phase: "scene", message: "fixture scene failed", file: "index.js", line: 2 },
    },
]) {
    test(`Playground runner reports ${error.phase} failure and releases resources`, async ({ page }) => {
        await SetUpAsync(page, HostOrigin);
        await page.evaluate(async (snapshot) => (window as IFixtureWindow).service.runAsync(snapshot), { ...Snapshot, modules });
        await expect(page.locator("iframe")).toHaveCount(0);
        expect(await page.evaluate(() => (window as IFixtureWindow).retired)).toEqual([{ listeners: 0, urls: 0 }]);
        expect(await page.evaluate(() => (window as IFixtureWindow).service.errors)).toMatchObject([error]);
    });
}
