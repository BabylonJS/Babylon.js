import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an OpenPBR plane with vertex tangents whose only normal map is a coat normal texture, and checks that the coat
 * normal is tilted along the vertex tangent: with the tangent along the plane's V axis, not the U axis a tangent frame built
 * from the texture coordinates would use, the tilted coat normal reflects a light to the camera that the flat plane doesn't.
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
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const pixels = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                // A coat normal tilted 30 degrees from the surface normal along the tangent: 0.5 along the tangent, 0.866 along
                // the normal.
                const tilted = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([191, 128, 238, 255]), 1, 1, scene);
                // The plane faces the camera, along -Z. Only that normal tilted toward +Y, (0, 0.5, -0.866), reflects this light
                // to the camera: the flat normal, or the normal tilted toward X, leaves the center of the plane dark.
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, -0.866, 0.5), scene);
                light.intensity = 1;
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                const setTangent = (x: number, y: number) => {
                    const tangents: number[] = [];
                    for (let vertex = 0; vertex < plane.getTotalVertices(); vertex++) {
                        tangents.push(x, y, 0, 1);
                    }
                    plane.setVerticesData(BABYLON.VertexBuffer.TangentKind, tangents, false, 4);
                };

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                // The first shader compilation error, with the case that reported it. WebGPU reports an error once the shader modules
                // have compiled, which can be after the target was ready and rendered.
                let compilationError: string | null = null;
                const throwIfCompilationFailed = () => {
                    if (compilationError !== null) {
                        throw new Error(compilationError);
                    }
                };

                const render = async (tangentX: number, tangentY: number, coatNormalTexture: InstanceType<typeof BABYLON.RawTexture> | null) => {
                    setTangent(tangentX, tangentY);
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // A black base without a specular lobe leaves only the coat highlight.
                    material.baseColor = BABYLON.Color3.Black();
                    material.specularWeight = 0;
                    material.coatWeight = 1;
                    material.coatRoughness = 0.3;
                    material.geometryCoatNormalTexture = coatNormalTexture;
                    const renderCase = `tangent (${tangentX}, ${tangentY}), ${coatNormalTexture ? "with" : "without"} a coat normal texture`;
                    // Set before the effect is created, which takes the callback from the material.
                    material.onError = (_effect, errors) => {
                        compilationError ??= `Failed to compile with ${renderCase}: ${errors}`;
                    };
                    plane.material = material;
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    const deadline = performance.now() + 10000;
                    while (!target.isReadyForRendering()) {
                        throwIfCompilationFailed();
                        if (performance.now() > deadline) {
                            throw new Error(`Not ready after 10 s with ${renderCase}`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    throwIfCompilationFailed();
                    material.dispose();
                    return Array.from(pixel);
                };

                return {
                    // The tangent along V, at a right angle to the U axis of the texture coordinates
                    tangentAlongV: await render(0, 1, tilted),
                    // The tangent along U
                    tangentAlongU: await render(1, 0, tilted),
                    noCoatNormal: await render(0, 1, null),
                };
            });

            const details = JSON.stringify({ pixels, errors });
            expect(errors, details).toEqual([]);
            expect(pixels.tangentAlongV[0], `the coat normal tilted along the vertex tangent reflects the light: ${details}`).toBeGreaterThan(64);
            expect(pixels.tangentAlongU[0], `the coat normal tilted along U doesn't: ${details}`).toBeLessThan(16);
            expect(pixels.noCoatNormal[0], `the flat plane doesn't: ${details}`).toBeLessThan(16);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
