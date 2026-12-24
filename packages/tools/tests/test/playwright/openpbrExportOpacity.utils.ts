import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Exports to glTF an OpenPBR material whose geometry opacity texture has a level above 1, and reads back the alpha of the
 * exported base color factor and of the texels of the exported base color texture.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRExportOpacityTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR exports an opacity texture level above 1 within glTF's range (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial && !!(window.BABYLON as unknown as { GLTF2Export?: unknown }).GLTF2Export);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const exported = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", {}, scene);
                const material = new BABYLON.OpenPBRMaterial("openpbr", scene);
                material.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
                // Red 64 and 191, which the level of 2 makes an opacity of about 0.5 and 1.5.
                const opacity = BABYLON.RawTexture.CreateRGBATexture(
                    new Uint8Array([64, 0, 0, 255, 191, 0, 0, 255]),
                    2,
                    1,
                    scene,
                    false,
                    false,
                    BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                );
                opacity.level = 2;
                material.geometryOpacityTexture = opacity;
                plane.material = material;
                await scene.whenReadyAsync();

                const exporter = (BABYLON as unknown as { GLTF2Export: { GLTFAsync(scene: unknown, name: string): Promise<{ files: Record<string, string | Blob> }> } })
                    .GLTF2Export;
                const data = await exporter.GLTFAsync(scene, "test");
                const text = (file: string | Blob) => (typeof file === "string" ? Promise.resolve(file) : file.text());
                const gltf = JSON.parse(await text(data.files["test.gltf"]));
                const pbr = gltf.materials[0].pbrMetallicRoughness;
                const image = gltf.images[gltf.textures[pbr.baseColorTexture.index].source];
                const bitmap = await createImageBitmap(data.files[image.uri] as Blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                const canvas = document.createElement("canvas");
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const context = canvas.getContext("2d")!;
                context.drawImage(bitmap, 0, 0);
                const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
                scene.dispose();
                return {
                    factorAlpha: (pbr.baseColorFactor ?? [1, 1, 1, 1])[3] as number,
                    width: bitmap.width,
                    alphas: [pixels[3], pixels[(bitmap.width - 1) * 4 + 3]],
                };
            });

            const message = JSON.stringify(exported);
            // glTF limits the factor to [0, 1]. The texture takes the rest of the opacity, at most 1 per texel.
            expect(exported.factorAlpha, message).toBeLessThanOrEqual(1);
            expect(exported.factorAlpha, message).toBeCloseTo(1, 5);
            expect(exported.width, message).toBe(2);
            expect(Math.abs(exported.alphas[0] - 128), message).toBeLessThanOrEqual(2);
            expect(exported.alphas[1], message).toBe(255);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
