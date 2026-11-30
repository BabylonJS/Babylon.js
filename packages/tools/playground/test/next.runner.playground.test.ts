import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

import { RunnerChannel, RunnerProtocolVersion } from "../src/next/contracts/runner";

const snapshot = process.env.SNAPSHOT ? `?snapshot=${process.env.SNAPSHOT}` : "";
const cdnPort = `:${process.env.CDN_PORT || 1337}`;
const baseUrl = process.env.PLAYGROUND_BASE_URL
    ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/")
    : getGlobalConfig().baseUrl.replace(cdnPort, `:${process.env.PLAYGROUND_NEXT_PORT || 1339}/`);
const nextUrl = `${baseUrl}next/index.html${snapshot}`;
const runnerUrl = `${baseUrl}next/runner.html`;

test("Playground runner authenticates its host across an opaque sandbox", async ({ page }) => {
    await page.goto(nextUrl, { waitUntil: "load" });

    const result = await page.evaluate(
        async ({ channel, protocol, runnerUrl }) => {
            const runId = "browser-run";
            const nonce = "browser-nonce";
            const runner = document.createElement("iframe");
            runner.name = "runner";
            runner.sandbox.add("allow-scripts");
            runner.src = `${runnerUrl}#${new URLSearchParams({ hostOrigin: location.origin, runId, nonce })}`;
            document.body.appendChild(runner);

            return await new Promise<{ readyOrigin: string; readySourceMatches: boolean; disposedCount: number }>((resolve, reject) => {
                let readyOrigin = "";
                let readySourceMatches = false;
                let disposedCount = 0;
                let validStopSent = false;
                const timeout = window.setTimeout(() => reject(new Error("Runner bridge timed out")), 10_000);
                const envelope = { channel, protocol, runId, nonce };

                window.addEventListener("message", (event) => {
                    if (event.data?.type === "ready") {
                        readyOrigin = event.origin;
                        readySourceMatches = event.source === runner.contentWindow;

                        const attacker = document.createElement("iframe");
                        attacker.sandbox.add("allow-scripts");
                        attacker.srcdoc = `<script>parent.frames[0].postMessage(${JSON.stringify({ ...envelope, type: "stop" })}, "*")</script>`;
                        document.body.appendChild(attacker);

                        runner.contentWindow?.postMessage({ ...envelope, nonce: "wrong", type: "stop" }, "*");
                        window.setTimeout(() => {
                            validStopSent = true;
                            runner.contentWindow?.postMessage({ ...envelope, type: "stop" }, "*");
                        }, 200);
                    } else if (event.data?.type === "disposed") {
                        if (!validStopSent) {
                            reject(new Error("Runner accepted an unauthenticated stop message"));
                            return;
                        }
                        disposedCount++;
                        window.setTimeout(() => {
                            window.clearTimeout(timeout);
                            resolve({ readyOrigin, readySourceMatches, disposedCount });
                        }, 100);
                    }
                });
            });
        },
        { channel: RunnerChannel, protocol: RunnerProtocolVersion, runnerUrl }
    );

    expect(result).toEqual({ readyOrigin: "null", readySourceMatches: true, disposedCount: 1 });
});
