import { expect, test } from "@playwright/test";

import { RunnerChannel, RunnerProtocolVersion } from "../src/next/contracts/runner";

const runnerUrl = process.env.PLAYGROUND_RUNNER_URL;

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
    expect(await response.headerValue("content-security-policy")).toContain("frame-ancestors https://playground.babylonjs.com");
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
        ({ href, origin }) => {
            const messages: unknown[] = [];
            const frame = document.createElement("iframe");
            frame.name = "runner-test";
            frame.sandbox.add("allow-scripts", "allow-same-origin");
            frame.src = href;
            window.addEventListener("message", (event) => {
                if (event.source === frame.contentWindow && event.origin === origin) {
                    messages.push(event.data);
                }
            });
            document.body.append(frame);
            return messages;
        },
        { href: url.href, origin: url.origin }
    );
    await expect(page.frameLocator('iframe[name="runner-test"]').locator("body")).toHaveAttribute("data-runner-state", "ready");
    await expect.poll(() => received.jsonValue()).toEqual([{ ...envelope, type: "ready" }]);
});
