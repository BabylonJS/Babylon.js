import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an OpenPBR plane with vertex tangents whose only normal map is a coat normal texture, and checks that the coat
 * normal is read through the tangent frame of the vertices: a flat coat normal keeps the coat highlight, and a tilted one
 * moves it away.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRCoatNormalTangentsTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR reads a coat normal texture with vertex tangents (${engineName})`, async ({ page }) => {
        // A shader that fails to compile logs its source with the error: keep the lines that name the error.
        const errors: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "error") {
                for (const line of message.text().split("\n")) {
                    if (/error/i.test(line)) {
                        errors.push(line);
                    }
                }
            }
        });
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const pixels = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                // The light points along the view direction, so the center of the plane reflects it straight back.
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                light.intensity = 1;
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                // The plane faces the camera with its U axis along X.
                const tangents: number[] = [];
                for (let vertex = 0; vertex < plane.getTotalVertices(); vertex++) {
                    tangents.push(1, 0, 0, 1);
                }
                plane.setVerticesData(BABYLON.VertexBuffer.TangentKind, tangents, false, 4);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                // A normal along the surface normal, and one tilted far along the tangent.
                const flat = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([128, 128, 255, 255]), 1, 1, scene);
                const tilted = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 128, 128, 255]), 1, 1, scene);

                const render = async (coatNormalTexture: InstanceType<typeof BABYLON.RawTexture> | null) => {
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // A black base without a specular lobe leaves only the coat highlight.
                    material.baseColor = BABYLON.Color3.Black();
                    material.specularWeight = 0;
                    material.coatWeight = 1;
                    material.coatRoughness = 0.3;
                    material.geometryCoatNormalTexture = coatNormalTexture;
                    plane.material = material;
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    while (!target.isReadyForRendering()) {
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    material.dispose();
                    return Array.from(pixel);
                };

                return {
                    none: await render(null),
                    flat: await render(flat),
                    tilted: await render(tilted),
                };
            });

            const details = JSON.stringify({ pixels, errors });
            expect(errors, details).toEqual([]);
            // The coat highlight must be visible, or the comparisons below prove nothing.
            expect(pixels.none[0], details).toBeGreaterThan(64);
            // 128 encodes a slight tilt, not exactly zero, so the flat normal map dims the highlight a little.
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(pixels.flat[channel] - pixels.none[channel]), `a flat coat normal keeps the coat highlight: ${details}`).toBeLessThanOrEqual(4);
            }
            expect(pixels.tilted[0], `a tilted coat normal moves the coat highlight away: ${details}`).toBeLessThan(pixels.none[0] - 32);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
