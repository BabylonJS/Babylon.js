import { expect, test } from "@playwright/test";
import { buildSync } from "esbuild";
import path from "node:path";

import { type HostToRunnerMessage, RunnerChannel, RunnerProtocolVersion, type RunnerToHostMessage } from "../src/next/contracts/runner";
import { type IRunnerBridge } from "../src/next/runtime/bridge";

const snapshot = process.env.SNAPSHOT ? `?snapshot=${process.env.SNAPSHOT}` : "";
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

function BundleHostBridge(): string {
    return buildSync({
        stdin: {
            contents: `import { CreateHostRunnerBridge } from "../src/next/runtime/bridge"; window.CreateHostRunnerBridge = CreateHostRunnerBridge;`,
            resolveDir: __dirname,
        },
        bundle: true,
        format: "iife",
        platform: "browser",
        write: false,
    }).outputFiles[0].text;
}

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
        window.addEventListener("message", ({ data, origin, source, ports }) => {
            if (origin !== "null" || source !== runner.contentWindow) {
                return;
            }
            if (data?.type === "ready" || data?.type === "disposed" || data?.type === "probe-observed") {
                messages.push({ data, origin, fromRunner: true });
            }
            if (data?.type === "ready" && ports.length === 1) {
                (window as Window & { runnerCommandPort?: MessagePort }).runnerCommandPort = ports[0];
            }
        });
        document.body.appendChild(runner);
        return messages;
    }, `${runnerUrl}#${bootstrap}`);
    const runnerReply = (data: object) => ({ data, origin: "null", fromRunner: true });
    const messages = [runnerReply({ ...envelope, type: "ready" })];
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    const stop = { ...envelope, type: "stop" };
    const send = (data: object) => page.evaluate((message) => (window as Window & { runnerCommandPort: MessagePort }).runnerCommandPort.postMessage(message), data);
    await send({ ...stop, nonce: "wrong" });
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    const runner = page.frame({ name: "runner" })!;
    await runner.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    await send(stop);
    messages.push(runnerReply({ ...envelope, type: "disposed" }));
    await expect.poll(() => received.jsonValue()).toEqual(messages);

    await runner.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await send(stop);
    await expect.poll(() => received.jsonValue()).toEqual(messages);
});

test("Playground runner commands stay bound to the handshaking document", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.goto(nextUrl!, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30_000 });

    const { origin: hostOrigin } = new URL(page.url());
    const envelope = { channel: RunnerChannel, protocol: RunnerProtocolVersion, runId: "navigation-run", nonce: "navigation-nonce" };
    await page.route("**/host-bridge-test.js", (route) => route.fulfill({ contentType: "application/javascript", body: BundleHostBridge() }));
    await page.addScriptTag({ url: new URL("host-bridge-test.js", page.url()).href });
    const received = await page.evaluateHandle(
        ({ envelope, hostOrigin }) => {
            const messages: unknown[] = [];
            const runner = document.createElement("iframe");
            runner.name = "navigation-runner";
            runner.sandbox.add("allow-scripts");
            runner.srcdoc = `<script>
            const channel = new MessageChannel();
            channel.port1.onmessage = ({ data }) => parent.postMessage({ type: "command-received", command: data.type }, ${JSON.stringify(hostOrigin)});
            parent.postMessage(${JSON.stringify({ ...envelope, type: "ready" })}, ${JSON.stringify(hostOrigin)}, [channel.port2]);
        </script>`;
            document.body.appendChild(runner);
            const context = window as Window & {
                CreateHostRunnerBridge: typeof import("../src/next/runtime/bridge").CreateHostRunnerBridge;
                navigationBridge?: IRunnerBridge<HostToRunnerMessage>;
            };
            context.navigationBridge = context.CreateHostRunnerBridge({
                runId: envelope.runId,
                nonce: envelope.nonce,
                eventWindow: window,
                runnerWindow: runner.contentWindow!,
                runnerOrigin: "null",
                onMessage: (message: RunnerToHostMessage) => messages.push(message),
            });
            window.addEventListener("message", ({ data, origin, source }) => {
                if (
                    origin === "null" &&
                    source === runner.contentWindow &&
                    (data?.type === "command-received" || data?.type === "replacement-ready" || data?.type === "replacement-received")
                ) {
                    messages.push(data);
                }
            });
            return messages;
        },
        { envelope, hostOrigin }
    );
    await expect.poll(() => received.jsonValue()).toEqual([{ ...envelope, type: "ready" }]);
    await page.evaluate(() => (window as Window & { navigationBridge: IRunnerBridge<HostToRunnerMessage> }).navigationBridge.post({ type: "resize" }));
    await expect
        .poll(() => received.jsonValue())
        .toEqual([
            { ...envelope, type: "ready" },
            { type: "command-received", command: "resize" },
        ]);

    await page.evaluate(() => {
        const runner = document.querySelector<HTMLIFrameElement>('iframe[name="navigation-runner"]')!;
        runner.srcdoc = `<script>
            addEventListener("message", ({ data }) => parent.postMessage({ type: "replacement-received", command: data?.type ?? data?.probe }, "*"));
            parent.postMessage({ type: "replacement-ready" }, "*");
        </script>`;
    });
    await expect.poll(() => page.frame({ name: "navigation-runner" })?.url()).toBe("about:srcdoc");
    await expect.poll(() => received.jsonValue()).toContainEqual({ type: "replacement-ready" });
    await page.evaluate(() => {
        const context = window as Window & { navigationBridge: IRunnerBridge<HostToRunnerMessage> };
        const runner = document.querySelector<HTMLIFrameElement>('iframe[name="navigation-runner"]')!;
        context.navigationBridge.post({ type: "resize" });
        runner.contentWindow!.postMessage({ probe: "control" }, "*");
    });
    await expect.poll(() => received.jsonValue()).toContainEqual({ type: "replacement-received", command: "control" });
    expect(await received.jsonValue()).not.toContainEqual({ type: "replacement-received", command: "resize" });
});
