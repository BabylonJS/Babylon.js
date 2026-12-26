import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// glTF sampler filters.
const Nearest = 9728;
const Linear = 9729;

/**
 * Exports to glTF OpenPBR materials whose geometry opacity texture has a level above 1, and reads back the exported base
 * color factor alpha, alpha cutoff and sampler, and the alpha of the texels of the exported base color texture.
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
                const exporter = (BABYLON as unknown as { GLTF2Export: { GLTFAsync(scene: unknown, name: string): Promise<{ files: Record<string, string | Blob> }> } })
                    .GLTF2Export;
                const text = async (file: string | Blob) => (typeof file === "string" ? file : await file.text());

                // Exports a plane whose geometry opacity texture holds the two reds at a level of 2, with the sampling mode, under
                // a white base color texture with its own sampling mode, and with surface transmission, if given. None of the
                // textures has mipmaps. The opacity texture can be left out, or cleared or replaced while the export bakes it.
                const exportAsync = async (
                    transparencyMode: number,
                    reds: [number, number],
                    samplingMode: number,
                    options: { baseColorSamplingMode?: number; transmission?: boolean; noOpacityTexture?: boolean; duringBake?: "clear" | "replace" } = {}
                ) => {
                    const scene = new BABYLON.Scene(window.engine!);
                    new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", {}, scene);
                    const material = new BABYLON.OpenPBRMaterial("openpbr", scene);
                    material.transparencyMode = transparencyMode;
                    material.alphaCutOff = 0.75;
                    const opacity = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array([reds[0], 0, 0, 255, reds[1], 0, 0, 255]), 2, 1, scene, false, false, samplingMode);
                    opacity.level = 2;
                    material.geometryOpacityTexture = options.noOpacityTexture ? null : opacity;
                    if (options.baseColorSamplingMode !== undefined) {
                        material.baseColorTexture = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array(8).fill(255), 2, 1, scene, false, false, options.baseColorSamplingMode);
                    }
                    if (options.transmission) {
                        material.transmissionWeight = 0.5;
                    }
                    plane.material = material;
                    await scene.whenReadyAsync();

                    // Changes the material when the export renders the merged base color, between the start and the end of the bake.
                    const render = BABYLON.ProceduralTexture.prototype.render;
                    let changeDuringBake = options.duringBake;
                    BABYLON.ProceduralTexture.prototype.render = function (this: InstanceType<typeof BABYLON.ProceduralTexture>, ...args: Parameters<typeof render>) {
                        if (changeDuringBake && this.name === "baseColorOpacityTexture") {
                            material.geometryOpacityTexture =
                                changeDuringBake === "clear"
                                    ? null
                                    : BABYLON.RawTexture.CreateRGBATexture(new Uint8Array(8).fill(255), 2, 1, scene, false, false, BABYLON.Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
                            changeDuringBake = undefined;
                        }
                        return render.apply(this, args);
                    };
                    let data: { files: Record<string, string | Blob> };
                    try {
                        data = await exporter.GLTFAsync(scene, "test");
                    } finally {
                        BABYLON.ProceduralTexture.prototype.render = render;
                    }
                    if (changeDuringBake) {
                        throw new Error("The export did not bake the merged base color");
                    }
                    const gltf = JSON.parse(await text(data.files["test.gltf"]));
                    const gltfMaterial = gltf.materials[0];
                    const pbr = gltfMaterial.pbrMetallicRoughness;
                    const texture = gltf.textures[pbr.baseColorTexture.index];
                    const sampler = gltf.samplers?.[texture.sampler] ?? {};
                    const bitmap = await createImageBitmap(data.files[gltf.images[texture.source].uri] as Blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                    const canvas = document.createElement("canvas");
                    canvas.width = bitmap.width;
                    canvas.height = bitmap.height;
                    const context = canvas.getContext("2d")!;
                    context.drawImage(bitmap, 0, 0);
                    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
                    scene.dispose();
                    return {
                        alphaMode: gltfMaterial.alphaMode as string | undefined,
                        transmission: !!gltfMaterial.extensions?.KHR_materials_transmission,
                        alphaCutoff: gltfMaterial.alphaCutoff as number | undefined,
                        factorAlpha: (pbr.baseColorFactor ?? [1, 1, 1, 1])[3] as number,
                        magFilter: sampler.magFilter as number | undefined,
                        minFilter: sampler.minFilter as number | undefined,
                        width: bitmap.width,
                        alphas: [pixels[3], pixels[(bitmap.width - 1) * 4 + 3]],
                    };
                };

                const { TEXTURE_NEAREST_SAMPLINGMODE: nearest, TEXTURE_BILINEAR_SAMPLINGMODE: bilinear, TEXTURE_TRILINEAR_SAMPLINGMODE: trilinear } = BABYLON.Constants;
                return {
                    // Opacities of about 0.5 and 1.5.
                    blend: await exportAsync(BABYLON.Material.MATERIAL_ALPHABLEND, [64, 191], nearest),
                    // Opacities of 0 and 2, alpha tested against 0.75.
                    mask: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], nearest),
                    // The same, filtered.
                    filteredBlend: await exportAsync(BABYLON.Material.MATERIAL_ALPHABLEND, [64, 191], bilinear),
                    filteredMask: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], bilinear),
                    // A filtered base color over a sharp opacity.
                    mixedBlend: await exportAsync(BABYLON.Material.MATERIAL_ALPHABLEND, [64, 191], nearest, { baseColorSamplingMode: bilinear }),
                    mixedMask: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], nearest, { baseColorSamplingMode: bilinear }),
                    // KHR_materials_transmission bakes the base color again.
                    transmittingMask: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], nearest, { transmission: true }),
                    // Trilinear sources without mipmaps, which the engine samples bilinearly.
                    unmippedMask: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], trilinear, { baseColorSamplingMode: bilinear }),
                    unmippedTransmittingBlend: await exportAsync(BABYLON.Material.MATERIAL_ALPHABLEND, [64, 191], nearest, {
                        baseColorSamplingMode: trilinear,
                        transmission: true,
                        noOpacityTexture: true,
                    }),
                    // The opacity texture is cleared, or replaced with a filtered white one, while the export bakes it.
                    clearedDuringBake: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], nearest, { duringBake: "clear" }),
                    replacedDuringBake: await exportAsync(BABYLON.Material.MATERIAL_ALPHATEST, [0, 255], nearest, { duringBake: "replace" }),
                };
            });

            const message = JSON.stringify(exported);
            const {
                blend,
                mask,
                filteredBlend,
                filteredMask,
                mixedBlend,
                mixedMask,
                transmittingMask,
                unmippedMask,
                unmippedTransmittingBlend,
                clearedDuringBake,
                replacedDuringBake,
            } = exported;
            for (const [result, filter] of [
                [blend, Nearest],
                [mask, Nearest],
                [filteredBlend, Linear],
                [filteredMask, Linear],
            ] as const) {
                // glTF limits the factor to [0, 1], and the texture keeps the sampling of the source.
                expect(result.factorAlpha, message).toBeCloseTo(1, 5);
                expect(result.width, message).toBe(2);
                expect(result.magFilter, message).toBe(filter);
                expect(result.minFilter, message).toBe(filter);
            }
            // glTF gives the merged texture one sampler. A masked material shows the opacity through its cutout, so it takes the
            // opacity's sharp sampling; a blended one shows the base color over the whole surface, so it takes the base color's.
            expect(mixedMask.magFilter, message).toBe(Nearest);
            expect(mixedMask.minFilter, message).toBe(Nearest);
            expect(mixedMask.alphas, message).toEqual([0, 255]);
            expect(mixedMask.alphaCutoff, message).toBeCloseTo(0.375, 5);
            expect(mixedBlend.magFilter, message).toBe(Linear);
            expect(mixedBlend.minFilter, message).toBe(Linear);
            // Transmission bakes the base color again, keeping the opacity's sharp sampling that the divided cutoff relies on.
            expect(transmittingMask.transmission, message).toBe(true);
            expect(transmittingMask.alphaMode, message).toBe("MASK");
            expect(transmittingMask.magFilter, message).toBe(Nearest);
            expect(transmittingMask.minFilter, message).toBe(Nearest);
            expect(transmittingMask.alphas, message).toEqual([0, 255]);
            expect(transmittingMask.alphaCutoff, message).toBeCloseTo(0.375, 5);
            // The engine samples a texture without mipmaps without a mipmap filter, and so must a viewer.
            expect(unmippedMask.magFilter, message).toBe(Linear);
            expect(unmippedMask.minFilter, message).toBe(Linear);
            expect(unmippedTransmittingBlend.transmission, message).toBe(true);
            expect(unmippedTransmittingBlend.magFilter, message).toBe(Linear);
            expect(unmippedTransmittingBlend.minFilter, message).toBe(Linear);
            // The bake, its sampler and its cache key follow the opacity texture the export started with.
            for (const result of [clearedDuringBake, replacedDuringBake]) {
                expect(result.alphas, message).toEqual([0, 255]);
                expect(result.magFilter, message).toBe(Nearest);
                expect(result.minFilter, message).toBe(Nearest);
            }
            // Filtering does not change the texels that the export writes.
            expect(filteredBlend.alphas, message).toEqual(blend.alphas);
            expect(filteredMask.alphas, message).toEqual(mask.alphas);
            expect(filteredMask.alphaCutoff, message).toBe(mask.alphaCutoff);

            // Blended, the texture takes the rest of the opacity, at most 1 per texel.
            expect(blend.alphaMode, message).toBe("BLEND");
            expect(Math.abs(blend.alphas[0] - 128), message).toBeLessThanOrEqual(2);
            expect(blend.alphas[1], message).toBe(255);

            // Masked, the texture keeps the source's red, and the cutoff takes the level instead.
            expect(mask.alphaMode, message).toBe("MASK");
            expect(mask.alphas, message).toEqual([0, 255]);
            expect(mask.alphaCutoff, message).toBeCloseTo(0.375, 5);
            // Filtered between the two texels, Babylon keeps a sample when red * 2 >= 0.75, and a glTF viewer when the
            // exported alpha times the factor reaches the exported cutoff. They must agree at every point of the edge.
            for (let t = 0; t <= 1; t += 0.05) {
                const babylonKeeps = (0 * (1 - t) + 1 * t) * 2 >= 0.75;
                const exportedAlpha = ((mask.alphas[0] * (1 - t) + mask.alphas[1] * t) / 255) * mask.factorAlpha;
                expect(exportedAlpha >= mask.alphaCutoff!, `${message} at ${t.toFixed(2)}`).toBe(babylonKeeps);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
