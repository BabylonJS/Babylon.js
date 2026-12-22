import { expect, test, type Page } from "@playwright/test";
import { ParsePlaygroundDocumentResponse } from "@tools/snippet-loader";

import glMatrixExample from "../../../../specs/playground-next/examples/gl-matrix.json";
import liteGlStarter from "../../../../specs/playground-next/examples/lite-gl.json";

const nextUrl = process.env.PLAYGROUND_NEXT_URL ?? (process.env.PLAYGROUND_BASE_URL ? new URL("next/index.html", process.env.PLAYGROUND_BASE_URL).href : undefined);
const HostFrame = "[data-testid='playground-next-preview-host'] iframe";
const SnippetBase = "https://snippet.babylonjs.com";
const GlMatrixUrl = "https://esm.sh/gl-matrix@3.4.4";

function MakeSnippetResponse(document: object) {
    return { jsonPayload: JSON.stringify({ version: 3, code: JSON.stringify(document) }) };
}

async function OpenExampleAsync(page: Page, id: string) {
    const url = new URL(nextUrl!);
    url.hash = id;
    await page.goto(url.href);
    await expect(page.locator("#root[data-playground-next-ready='true']")).toBeAttached({ timeout: 30_000 });
    await expect(page.getByRole("group", { name: "Playground status" }).getByText("ESM module", { exact: true })).toBeVisible();
}

async function RunExampleAsync(page: Page) {
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const status = page.getByRole("group", { name: "Playground status" });
    await expect(status.getByText("Running", { exact: true })).toBeVisible({ timeout: 45_000 });
    await expect(status.getByText(/WebGL|WebGPU|FPS/)).toHaveCount(0);
    await expect(page.locator(HostFrame)).toHaveAttribute("sandbox", "allow-scripts allow-pointer-lock");
    return page.frameLocator(HostFrame).locator("canvas");
}

test("the pinned Lite GL starter renders inside the opaque ESM runner", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    test.setTimeout(75_000);
    await page.route(`${SnippetBase}/LITEGL/0`, (route) => route.fulfill({ json: MakeSnippetResponse(liteGlStarter) }));
    await OpenExampleAsync(page, "LITEGL");

    const liteGlRequest = page.waitForRequest(liteGlStarter.resolution.dependencies["@babylonjs/lite-gl"].url);
    const canvas = await RunExampleAsync(page);
    await liteGlRequest;
    expect(
        await canvas.evaluate((element: HTMLCanvasElement) => {
            const gl = element.getContext("webgl2")!;
            const pixel = new Uint8Array(4);
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
            return { pixel: [...pixel], origin: self.origin, babylonInjected: "BABYLON" in globalThis };
        })
    ).toEqual({ pixel: [64, 128, 191, 255], origin: "null", babylonInjected: false });

    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.locator(HostFrame)).toHaveCount(0);
});

test("saving and reopening a generic document replays its exact non-Babylon package pin", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    test.setTimeout(90_000);
    let registryRequests = 0;
    let savedPayload: string | undefined;
    await page.route("https://registry.npmjs.org/gl-matrix/latest", (route) => {
        registryRequests++;
        return route.fulfill({ json: { version: registryRequests === 1 ? "3.4.4" : "99.0.0" } });
    });
    await page.route(`${SnippetBase}/**`, async (route) => {
        const request = route.request();
        switch (`${request.method()} ${new URL(request.url()).pathname}`) {
            case "GET /GLMATRIX/0":
                await route.fulfill({ json: MakeSnippetResponse(glMatrixExample) });
                break;
            case "POST /GLMATRIX":
                savedPayload = request.postDataJSON().payload;
                await route.fulfill({ json: { id: "GLMATRIX", version: 1 } });
                break;
            case "GET /GLMATRIX/1":
                await route.fulfill({ json: { jsonPayload: savedPayload } });
                break;
            default:
                await route.fulfill({ status: 404 });
                break;
        }
    });

    await OpenExampleAsync(page, "GLMATRIX");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveURL(/#GLMATRIX#1$/);
    expect(ParsePlaygroundDocumentResponse({ payload: savedPayload! })).toMatchObject({
        runtime: "esm-module",
        resolution: { dependencies: { "gl-matrix": { version: "3.4.4", url: GlMatrixUrl, immutable: true } } },
    });
    expect(registryRequests).toBe(1);

    await page.reload();
    await expect(page.getByRole("group", { name: "Playground status" }).getByText("ESM module", { exact: true })).toBeVisible();
    const pinnedRequest = page.waitForRequest(GlMatrixUrl);
    const canvas = await RunExampleAsync(page);
    await pinnedRequest;
    expect(
        await canvas.evaluate((element: HTMLCanvasElement) => {
            const context = element.getContext("2d")!;
            return [...context.getImageData(element.width >> 1, element.height >> 1, 1, 1).data];
        })
    ).toEqual([66, 105, 204, 255]);
    expect(registryRequests).toBe(1);
});

test("generic entry contract failures are reported through the preview", async ({ page }) => {
    test.skip(!nextUrl, "Set PLAYGROUND_NEXT_URL or PLAYGROUND_BASE_URL to test the Playground preview.");
    await page.route(`${SnippetBase}/BADMODULE/0`, (route) =>
        route.fulfill({ json: MakeSnippetResponse({ ...glMatrixExample, files: { "index.js": "export const missingDefault = true;" } }) })
    );
    await OpenExampleAsync(page, "BADMODULE");

    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByTestId("playground-next-scene-pane").getByText("Run failed", { exact: true })).toBeVisible();
    await expect(page.locator(HostFrame)).toHaveCount(0);
});
