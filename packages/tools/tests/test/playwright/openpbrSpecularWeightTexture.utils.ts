import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type Nullable } from "core/types";
import { type OpenPBRMaterialLoadingAdapter } from "loaders/glTF/2.0/openpbrMaterialLoadingAdapter";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/**
 * Renders an OpenPBR plane whose only visible term is the specular highlight of a directional light,
 * and checks that a specular weight texture assigned without a specular color texture scales it, and that a weight
 * packed in the alpha channel of the specular color texture stays with that texture when another one replaces it.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRSpecularWeightTextureTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR applies a specular weight texture without a specular color texture (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.38.0");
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

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];

                // The weight is read from the red channel, or from alpha as glTF stores it. These texels have a red weight
                // of 0 and an alpha weight of 1, or the reverse, so reading the wrong channel shows.
                const redZero = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([0, 255, 255, 255]), 1, 1, scene);
                const alphaZero = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 0]), 1, 1, scene);
                // A zero weight in both channels, so only the replacement's red channel can restore the highlight below.
                const bothZero = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([0, 255, 255, 0]), 1, 1, scene);
                const opaqueWhite = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);

                // The glTF loader assigns a KHR_materials_specular texture through this adapter, which selects alpha.
                const gltf = (BABYLON as unknown as { GLTF2: { OpenPBRMaterialLoadingAdapter: typeof OpenPBRMaterialLoadingAdapter } }).GLTF2;
                type Texture = Nullable<InstanceType<typeof BABYLON.BaseTexture>>;

                const createMaterial = (specularWeight: number) => {
                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    // Render with the shader the current inputs require, not the previous one while it compiles.
                    material.allowShaderHotSwapping = false;
                    // A black base color leaves only the specular lobe.
                    material.baseColor = BABYLON.Color3.Black();
                    material.specularRoughness = 0.3;
                    material.specularWeight = specularWeight;
                    return material;
                };

                const render = async (material: InstanceType<typeof BABYLON.OpenPBRMaterial>) => {
                    plane.material = material;
                    // Each render is a new frame, so the material prepares its defines again.
                    scene.incrementRenderId();
                    while (!target.isReadyForRendering()) {
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    return Array.from(pixel);
                };

                const renderCenter = async (specularWeight: number, specularWeightTexture: Texture, imported = false) => {
                    const material = createMaterial(specularWeight);
                    if (imported) {
                        new gltf.OpenPBRMaterialLoadingAdapter(material).specularWeightTexture = specularWeightTexture;
                    } else {
                        material.specularWeightTexture = specularWeightTexture;
                    }
                    const pixel = await render(material);
                    material.dispose();
                    return pixel;
                };

                // An imported texture, then a texture assigned directly in its place on the same material. Only the
                // replacement's red channel has a full weight: still reading alpha, still sampling the imported texture,
                // or both, removes the highlight.
                const renderReplaced = async () => {
                    const material = createMaterial(1);
                    new gltf.OpenPBRMaterialLoadingAdapter(material).specularWeightTexture = bothZero;
                    const imported = await render(material);
                    material.specularWeightTexture = alphaZero;
                    const replaced = await render(material);
                    material.dispose();
                    return { imported, replaced };
                };

                // The loader packs a texture shared by the glTF specular weight and color into the specular color texture,
                // and reads the weight from its alpha. Then an opaque white color texture replaces it on the same material.
                // The weight stays in the alpha of the packed texture: reading the replacement's alpha, or the packed
                // texture's red, restores the highlight.
                const renderColorReplaced = async () => {
                    const material = createMaterial(1);
                    const adapter = new gltf.OpenPBRMaterialLoadingAdapter(material);
                    adapter.specularColorTexture = alphaZero;
                    adapter.specularWeightTexture = alphaZero;
                    const packed = await render(material);
                    material.specularColorTexture = opaqueWhite;
                    const colorReplaced = await render(material);
                    material.dispose();
                    return { packed, colorReplaced };
                };

                return {
                    uniformFull: await renderCenter(1, null),
                    uniformZero: await renderCenter(0, null),
                    redZero: await renderCenter(1, redZero),
                    redFull: await renderCenter(1, alphaZero),
                    alphaZero: await renderCenter(1, alphaZero, true),
                    alphaFull: await renderCenter(1, redZero, true),
                    ...(await renderReplaced()),
                    ...(await renderColorReplaced()),
                };
            });

            // The highlight must be visible, or the comparisons below prove nothing.
            expect(pixels.uniformFull[0], JSON.stringify(pixels)).toBeGreaterThan(pixels.uniformZero[0] + 64);
            const expectClose = (actual: number[], expected: number[], message: string) => {
                for (let channel = 0; channel < 3; channel++) {
                    expect(Math.abs(actual[channel] - expected[channel]), `${message}: ${JSON.stringify(pixels)}`).toBeLessThanOrEqual(2);
                }
            };
            expectClose(pixels.redZero, pixels.uniformZero, "a zero weight in red removes the specular highlight");
            expectClose(pixels.redFull, pixels.uniformFull, "a full weight in red keeps the specular highlight");
            expectClose(pixels.alphaZero, pixels.uniformZero, "a zero weight in alpha removes the specular highlight");
            expectClose(pixels.alphaFull, pixels.uniformFull, "a full weight in alpha keeps the specular highlight");
            expectClose(pixels.imported, pixels.uniformZero, "an imported texture with a zero weight removes the specular highlight");
            expectClose(pixels.replaced, pixels.uniformFull, "a texture assigned in place of an imported one is read from red");
            expectClose(pixels.packed, pixels.uniformZero, "a weight packed in the specular color texture's alpha removes the specular highlight");
            expectClose(pixels.colorReplaced, pixels.uniformZero, "a weight packed in a replaced specular color texture still removes the specular highlight");
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
