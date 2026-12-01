import { test, expect } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

import { fixtures } from "./compatibilityCorpus.json";
import fixtureEnvelopes from "./fixtures/classicV2.json";

const snapshot = process.env.SNAPSHOT ? "?snapshot=" + process.env.SNAPSHOT : "";
const legacyUrl = new URL("frame.html", process.env.PLAYGROUND_BASE_URL || getGlobalConfig().baseUrl.replace(/\/?$/, "/"));
const nextUrl =
    process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? process.env.PLAYGROUND_BASE_URL.replace(/\/?$/, "/") + "next/index.html" + snapshot : undefined);

test("Preview hash links load snippets without writing and report unsupported links", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    const requests: string[] = [];
    await page.route("https://snippet.babylonjs.com/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        requests.push(`${request.method()} ${path}`);
        const payload =
            path === "/V3DOC1/2"
                ? {
                      version: 3,
                      code: JSON.stringify({
                          formatVersion: 3,
                          executionContract: 1,
                          runtime: "esm-module",
                          language: "JS",
                          entry: "index.js",
                          files: { "index.js": "export default function () {}" },
                          backend: "auto",
                          framework: { channel: "preview" },
                          imports: {},
                      }),
                  }
                : { nodeMaterial: "{}" };
        await route.fulfill({ json: { jsonPayload: JSON.stringify(payload), name: "", description: "", tags: "" } });
    });

    await page.goto(`${nextUrl}#V3DOC1#2`);
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30000 });
    await expect.poll(() => requests).toEqual(["GET /V3DOC1/2"]);
    await page.evaluate(() => (window.location.hash = "NME123#1"));
    await expect(page.locator('[aria-live="assertive"]')).toHaveText("This is not a Babylon.js Playground snippet.");
    expect(requests).toEqual(["GET /V3DOC1/2", "GET /NME123/1"]);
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
}
