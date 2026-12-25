import { expect, test } from "@playwright/test";

import { RunnerChannel, RunnerProtocolVersion } from "../src/next/contracts/runner";

const runnerUrl = process.env.PLAYGROUND_RUNNER_URL;
const playgroundBaseUrl = process.env.PLAYGROUND_BASE_URL;

function GetFrameAncestors(policy: string | null): string[] | undefined {
    const directive = policy
        ?.split(";")
        .map((value) => value.trim().split(/\s+/))
        .find(([name]) => name.toLowerCase() === "frame-ancestors");
    return directive?.slice(1);
}

test("The standalone Playground runner serves only its own script and sets no cookies", async ({ context, page }) => {
    test.skip(!runnerUrl, "Set PLAYGROUND_RUNNER_URL to test the standalone runner artifact.");
    const origin = new URL(runnerUrl!).origin;
    const cookies = await context.cookies(origin);
    const externalRequests: string[] = [];
    await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
            return route.continue();
        }
        externalRequests.push(url.href);
        return route.abort();
    });

    const response = await page.goto(runnerUrl!, { waitUntil: "load" });
    expect(response?.ok()).toBe(true);
    expect(response?.request().redirectedFrom()).toBeNull();
    expect(await response?.headerValue("set-cookie")).toBeNull();
    await expect(page.locator("body")).toHaveAttribute("data-runner-state", "invalid-bootstrap");

    const scripts = page.locator("script");
    await expect(scripts).toHaveCount(1);
    const scriptUrl = new URL((await scripts.getAttribute("src"))!, page.url());
    expect(scriptUrl.origin).toBe(origin);
    expect(scriptUrl.pathname).toMatch(/^\/assets\/runner-[\w-]+\.js$/);
    expect(externalRequests).toEqual([]);
    expect(await context.cookies(origin)).toEqual(cookies);
});

test("The production Playground runner restricts framing to the production Playground", async ({ page }) => {
    test.skip(!runnerUrl || new URL(runnerUrl).protocol !== "https:", "Set PLAYGROUND_RUNNER_URL to the deployed HTTPS runner.");
    const response = await page.request.get(runnerUrl!, { maxRedirects: 0 });
    expect(response.ok()).toBe(true);
    expect(GetFrameAncestors(await response.headerValue("content-security-policy"))).toEqual(["https://playground.babylonjs.com"]);

    const unrelatedUrl = "https://untrusted.example/runner-frame-test.html";
    await page.route(unrelatedUrl, (route) => route.fulfill({ contentType: "text/html", body: "<main></main>" }));
    await page.goto(unrelatedUrl);
    await page.locator("main").evaluate((container, source) => {
        const frame = document.createElement("iframe");
        frame.src = source;
        container.appendChild(frame);
    }, runnerUrl!);
    await expect.poll(() => page.frames().some((frame) => frame.url().startsWith(runnerUrl!))).toBe(false);
});

test("The standalone Playground runner accepts a bootstrap on its configured origin", async ({ page }) => {
    test.skip(!runnerUrl, "Set PLAYGROUND_RUNNER_URL to test the standalone runner artifact.");
    const url = new URL(runnerUrl!);
    const hostUrl =
        url.protocol === "http:"
            ? new URL("next/index.html", process.env.PLAYGROUND_BASE_URL ?? "http://127.0.0.1:1351/")
            : new URL("https://playground.babylonjs.com/runner-test-host.html");
    if (url.protocol === "https:") {
        await page.route(hostUrl.href, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    }
    expect((await page.goto(hostUrl.href, { waitUntil: "domcontentloaded" }))?.ok()).toBe(true);
    const envelope = { channel: RunnerChannel, protocol: RunnerProtocolVersion, runId: "deployment-test", nonce: "deployment-test" };
    url.hash = new URLSearchParams({ hostOrigin: hostUrl.origin, runId: envelope.runId, nonce: envelope.nonce }).toString();

    const received = await page.evaluateHandle(
        ({ href }) => {
            const messages: unknown[] = [];
            const frame = document.createElement("iframe");
            frame.name = "runner-test";
            frame.sandbox.add("allow-scripts");
            frame.src = href;
            window.addEventListener("message", (event) => {
                if (event.source === frame.contentWindow && event.origin === "null") {
                    messages.push(event.data);
                }
            });
            document.body.append(frame);
            return messages;
        },
        { href: url.href }
    );
    await expect(page.frameLocator('iframe[name="runner-test"]').locator("body")).toHaveAttribute("data-runner-state", "ready");
    await expect.poll(() => received.jsonValue()).toEqual([{ ...envelope, type: "ready" }]);
});

test("The production editor runs a scene through the separately served runner", async ({ page }) => {
    test.skip(!runnerUrl || !playgroundBaseUrl, "Set PLAYGROUND_RUNNER_URL and PLAYGROUND_BASE_URL to test both production artifacts.");
    test.setTimeout(120_000);
    const editorUrl = new URL("next/index.html", playgroundBaseUrl).href;
    await page.goto(editorUrl, { waitUntil: "load" });
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30_000 });
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByTestId("playground-next-scene-pane").getByText("Running", { exact: true })).toBeVisible({ timeout: 60_000 });
    const frame = page.locator("[data-testid='playground-next-preview-host'] iframe");
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts allow-pointer-lock");
    expect(new URL((await frame.getAttribute("src"))!).origin).toBe(new URL(runnerUrl!).origin);
    const canvas = page.frameLocator("[data-testid='playground-next-preview-host'] iframe").locator("canvas");
    await expect
        .poll(
            async () =>
                canvas.evaluate((element) => {
                    const context = element.getContext("webgl2") ?? element.getContext("webgl");
                    if (!context) {
                        return false;
                    }
                    const pixels = new Uint8Array(element.width * element.height * 4);
                    context.readPixels(0, 0, element.width, element.height, context.RGBA, context.UNSIGNED_BYTE, pixels);
                    return pixels.some((value) => value !== 0);
                }),
            { timeout: 60_000 }
        )
        .toBe(true);
});
