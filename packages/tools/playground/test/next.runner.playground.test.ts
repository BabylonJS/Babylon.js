import { expect, test } from "@playwright/test";

import { RunnerChannel, RunnerProtocolVersion } from "../src/next/contracts/runner";

const snapshot = process.env.SNAPSHOT ? `?snapshot=${process.env.SNAPSHOT}` : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test("Playground runner authenticates its host across an opaque sandbox", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.goto(nextUrl!, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30_000 });

    const runnerUrl = new URL("runner.html", page.url()).href;
    const runnerResponse = await page.request.get(runnerUrl, { maxRedirects: 0 });
    expect(runnerResponse.ok()).toBe(true);
    expect(runnerResponse.headers()["set-cookie"]).toBeUndefined();
    const scriptOrigins = await page.evaluate(
        ({ html, url, allowDevScripts }) => {
            const runner = new DOMParser().parseFromString(html, "text/html");
            const base = new URL(runner.querySelector("base[href]")?.getAttribute("href") ?? url, url);
            const viteClient = new URL("/@vite/client", url).href;
            const refreshPreamble = [
                'import { injectIntoGlobalHook } from "/@react-refresh";',
                "injectIntoGlobalHook(window);",
                "window.$RefreshReg$ = () => {};",
                "window.$RefreshSig$ = () => (type) => type;",
            ].join("\n");
            return Array.from(runner.scripts)
                .filter((script) => {
                    if (!allowDevScripts || base.origin !== new URL(url).origin || script.type !== "module") {
                        return true;
                    }
                    const src = script.getAttribute("src");
                    return src ? new URL(src, base).href !== viteClient : script.textContent.trim() !== refreshPreamble;
                })
                .map((script) => {
                    const src = script.getAttribute("src");
                    return src ? new URL(src, base).origin : null;
                });
        },
        { html: await runnerResponse.text(), url: runnerResponse.url(), allowDevScripts: process.env.PLAYGROUND_NEXT_DEV === "1" }
    );
    expect(scriptOrigins).toEqual([new URL(runnerUrl).origin]);

    const { origin: hostOrigin } = new URL(page.url());
    const envelope = { channel: RunnerChannel, protocol: RunnerProtocolVersion, runId: "browser-run", nonce: "browser-nonce" };
    const bootstrap = new URLSearchParams({ hostOrigin, runId: envelope.runId, nonce: envelope.nonce });
    const received = await page.evaluateHandle((src) => {
        const messages: { data: unknown; origin: string; fromRunner: boolean }[] = [];
        const runner = document.createElement("iframe");
        runner.name = "runner";
        runner.sandbox.add("allow-scripts");
        runner.src = src;
        window.addEventListener("message", ({ data, origin, source }) => {
            if (data?.type === "ready" || data?.type === "disposed" || data?.type === "probe-observed") {
                messages.push({ data, origin, fromRunner: source === runner.contentWindow });
            }
        });
        document.body.appendChild(runner);
        const peer = document.createElement("iframe");
        peer.name = "peer";
        document.body.appendChild(peer);
        return messages;
    }, `${runnerUrl}#${bootstrap}`);
    const runnerReply = (data: object) => ({ data, origin: "null", fromRunner: true });
    const messages = [runnerReply({ ...envelope, type: "ready" })];
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    const runner = page.frame({ name: "runner" })!;
    // A reply from the same frame after each probe drains any earlier bridge replies.
    await runner.evaluate((origin) => {
        window.addEventListener("message", (event) => {
            if (typeof event.data?.probe === "string") {
                parent.postMessage({ type: "probe-observed", probe: event.data.probe, origin: event.origin, fromHost: event.source === parent }, origin);
            }
        });
    }, hostOrigin);
    const stop = { ...envelope, type: "stop" };
    const observed = (probe: string, origin: string, fromHost: boolean) => runnerReply({ type: "probe-observed", probe, origin, fromHost });

    await page.frame({ name: "peer" })!.evaluate(
        (data) => {
            parent.document.querySelector<HTMLIFrameElement>('iframe[name="runner"]')!.contentWindow!.postMessage(data, "*");
        },
        { ...stop, probe: "wrong-source" }
    );
    messages.push(observed("wrong-source", hostOrigin, false));
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    const otherOrigin = "https://other.invalid";
    // Override only origin: navigating the real parent would destroy the runner.
    await runner.evaluate(
        ({ data, origin }) => {
            window.dispatchEvent(new MessageEvent("message", { data, origin, source: parent }));
        },
        { data: { ...stop, probe: "wrong-origin" }, origin: otherOrigin }
    );
    messages.push(observed("wrong-origin", otherOrigin, true));
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    const send = (data: object) =>
        page.evaluate((message) => {
            document.querySelector<HTMLIFrameElement>('iframe[name="runner"]')!.contentWindow!.postMessage(message, "*");
        }, data);
    await send({ ...stop, nonce: "wrong", probe: "wrong-nonce" });
    messages.push(observed("wrong-nonce", hostOrigin, true));
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    await runner.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await send({ ...stop, probe: "valid" });
    messages.push(runnerReply({ ...envelope, type: "disposed" }), observed("valid", hostOrigin, true));
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    await runner.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await send({ ...stop, probe: "after-teardown" });
    messages.push(observed("after-teardown", hostOrigin, true));
    await expect.poll(() => received.jsonValue()).toEqual(messages);
});
