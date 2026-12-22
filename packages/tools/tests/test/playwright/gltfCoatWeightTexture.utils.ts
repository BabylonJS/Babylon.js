import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";
// A 1x1 RGBA PNG with a texel of (128, 128, 128, 255).
const GreyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNoaGj4DwAFhAKAU5N0NgAAAABJRU5ErkJggg==";

// A coat weight texel of 128 weighs 128 / 255 when read as data, and 0.216 when an sRGB format decodes it.
const TexelWeight = 128 / 255;
const SRGBDecodedTexelWeight = Math.pow((TexelWeight + 0.055) / 1.055, 2.4);

const Extensions = ["clearcoat", "coat"] as const;
type Extension = (typeof Extensions)[number];
const Cases = ["texture", "data", "srgb", "zero", "one"] as const;
type Case = (typeof Cases)[number];

/**
 * @param extension the coat extension
 * @param weight the coat weight factor
 * @param texture the index of a coat weight texture, if any
 * @returns the extension object of a material with that coat
 */
function coatExtension(extension: Extension, weight: number, texture?: number) {
    if (extension === "clearcoat") {
        return { KHR_materials_clearcoat: { clearcoatFactor: weight, clearcoatRoughnessFactor: 0.3, clearcoatTexture: texture === undefined ? undefined : { index: texture } } };
    }
    return { KHR_materials_coat: { coatFactor: weight, coatRoughnessFactor: 0.3, coatTexture: texture === undefined ? undefined : { index: texture } } };
}

/**
 * Builds a glTF with a quad facing +Z for each material. For each coat extension, the materials have a black, rough base and
 * a coat weight given by the grey texel of a texture with a factor of 1, by factors of 128 / 255 and of its sRGB decoding, and
 * by factors of 0 and 1. A last material only has a base color texture of the grey texel.
 * @returns the glTF JSON
 */
function buildCoatWeightGltf(): string {
    const positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0];
    const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
    const uvs = [0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0];
    const data = new Float32Array([...positions, ...normals, ...uvs]);

    const base = { baseColorFactor: [0, 0, 0, 1], metallicFactor: 0, roughnessFactor: 1 };
    const weights: Record<Case, number> = { texture: 1, data: TexelWeight, srgb: SRGBDecodedTexelWeight, zero: 0, one: 1 };
    const materials: object[] = [];
    for (const extension of Extensions) {
        for (const name of Cases) {
            materials.push({
                name: `${extension}-${name}`,
                pbrMetallicRoughness: base,
                extensions: coatExtension(extension, weights[name], name === "texture" ? materials.length : undefined),
            });
        }
    }
    materials.push({ name: "base-color", pbrMetallicRoughness: { baseColorTexture: { index: materials.length } } });

    return JSON.stringify({
        asset: { version: "2.0" },
        extensionsUsed: ["KHR_materials_clearcoat", "KHR_materials_coat"],
        scene: 0,
        scenes: [{ nodes: materials.map((_, index) => index) }],
        nodes: materials.map((_, index) => ({ mesh: index })),
        meshes: materials.map((_, index) => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, material: index }] })),
        materials,
        // One texture per material, so no texture is shared between a weight and a color.
        textures: materials.map(() => ({ source: 0 })),
        images: [{ uri: "grey.png" }],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 6, type: "VEC3", max: [1, 1, 0], min: [-1, -1, 0] },
            { bufferView: 1, componentType: 5126, count: 6, type: "VEC3" },
            { bufferView: 2, componentType: 5126, count: 6, type: "VEC2" },
        ],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: 72 },
            { buffer: 0, byteOffset: 72, byteLength: 72 },
            { buffer: 0, byteOffset: 144, byteLength: 48 },
        ],
        buffers: [{ byteLength: data.byteLength, uri: `data:application/octet-stream;base64,${Buffer.from(data.buffer).toString("base64")}` }],
    });
}

/**
 * Loads a glTF whose coat weight comes from a grey texel of 128, with the PBRMaterial and the OpenPBRMaterial adapters, and
 * checks that the coat renders with a weight of 128 / 255, as a factor of 128 / 255 does, and not with the 0.216 that an sRGB
 * format decodes the texel to.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateGltfCoatWeightTextureTests(engineName: "webgl2" | "webgpu") {
    for (const useOpenPBR of [false, true]) {
        const materialName = useOpenPBR ? "OpenPBRMaterial" : "PBRMaterial";
        test(`glTF coat weight textures are read as data with ${materialName} (${engineName})`, async ({ page }) => {
            await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
            await page.route("**/gltfCoatWeight/coatWeight.gltf", async (route) => await route.fulfill({ contentType: "model/gltf+json", body: buildCoatWeightGltf() }));
            await page.route("**/gltfCoatWeight/grey.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(GreyPng, "base64") }));
            await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
            await page.waitForSelector("#babylon-canvas");
            await page.waitForFunction(() => !!window.BABYLON?.Engine);
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial && !!window.BABYLON?.LoadAssetContainerAsync);
            await page.evaluate(evaluateInitEngine, { engineName });

            try {
                const result = await page.evaluate(
                    async ({ url, useOpenPBR, extensions, cases }) => {
                        const BABYLON = window.BABYLON;
                        const scene = new BABYLON.Scene(window.engine!);
                        scene.useRightHandedSystem = true;
                        // A quad that is not drawn shows blue.
                        scene.clearColor = new BABYLON.Color4(0, 0, 1, 1);
                        // An orthographic camera far away sees the quads head on, and the light reflects straight back to it.
                        const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 100), scene);
                        camera.setTarget(BABYLON.Vector3.Zero());
                        camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
                        camera.orthoLeft = -0.5;
                        camera.orthoRight = 0.5;
                        camera.orthoBottom = -0.5;
                        camera.orthoTop = 0.5;
                        camera.minZ = 1;
                        camera.maxZ = 200;
                        new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, -1), scene);

                        const container = await BABYLON.LoadAssetContainerAsync(url, scene, { pluginOptions: { gltf: { useOpenPBR, useSRGBBuffers: true } } });
                        container.addAllToScene();

                        type Material = InstanceType<typeof BABYLON.Material>;
                        type BaseTexture = InstanceType<typeof BABYLON.BaseTexture>;
                        const findMaterial = (name: string): Material => {
                            const material = container.materials.find((material) => material.name === name);
                            if (!material) {
                                throw new Error(`No material ${name}`);
                            }
                            // Render with the shader the current inputs require, not the previous one while it compiles.
                            material.allowShaderHotSwapping = false;
                            return material;
                        };
                        const baseColorTexture = (material: Material): BaseTexture | null =>
                            material instanceof BABYLON.OpenPBRMaterial ? material.baseColorTexture : (material as InstanceType<typeof BABYLON.PBRMaterial>).albedoTexture;
                        const coatWeightTexture = (material: Material): BaseTexture | null =>
                            material instanceof BABYLON.OpenPBRMaterial ? material.coatWeightTexture : (material as InstanceType<typeof BABYLON.PBRMaterial>).clearCoat.texture;

                        const size = 16;
                        const target = new BABYLON.RenderTargetTexture("target", size, scene);
                        target.activeCamera = camera;

                        const render = async (name: string) => {
                            const material = findMaterial(name);
                            const mesh = container.meshes.find((mesh) => mesh.material === material);
                            if (!mesh) {
                                throw new Error(`No mesh with material ${name}`);
                            }
                            target.renderList = [mesh];
                            scene.incrementRenderId();
                            while (!target.isReadyForRendering()) {
                                await new Promise((resolve) => setTimeout(resolve, 16));
                            }
                            target.render();
                            const pixel = new Uint8Array(4);
                            const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                            if (!read) {
                                throw new Error(`No pixels read for ${name}`);
                            }
                            return Array.from(pixel);
                        };

                        const pixels: Record<string, number[]> = {};
                        const coatWeightTextures: Record<string, { assigned: boolean; srgb: boolean | undefined }> = {};
                        for (const extension of extensions) {
                            for (const name of cases) {
                                pixels[`${extension}-${name}`] = await render(`${extension}-${name}`);
                            }
                            const texture = coatWeightTexture(findMaterial(`${extension}-texture`));
                            coatWeightTextures[extension] = { assigned: !!texture, srgb: texture?.getInternalTexture()?._useSRGBBuffer };
                        }

                        return {
                            pixels,
                            coatWeightTextures,
                            materialClass: findMaterial(`${extensions[0]}-texture`).getClassName(),
                            // Whether this engine stores color textures in an sRGB format, which is what decodes a weight texel wrongly.
                            colorTextureIsSRGB: !!baseColorTexture(findMaterial("base-color"))?.getInternalTexture()?._useSRGBBuffer,
                        };
                    },
                    { url: getGlobalConfig().baseUrl + "/gltfCoatWeight/coatWeight.gltf", useOpenPBR, extensions: Extensions, cases: Cases }
                );

                const message = JSON.stringify(result);
                expect(result.materialClass, message).toBe(materialName);
                test.skip(!result.colorTextureIsSRGB, `${engineName} does not store color textures in an sRGB format, so the weight texture is read as stored either way`);

                for (const extension of Extensions) {
                    expect(result.coatWeightTextures[extension].assigned, `${extension}: the coat weight texture is assigned: ${message}`).toBe(true);
                    const pixel = (name: Case) => result.pixels[`${extension}-${name}`];
                    // Every quad is drawn, and the coat is white, so red and blue match.
                    for (const name of Cases) {
                        expect(Math.abs(pixel(name)[0] - pixel(name)[2]), `${extension}-${name} is drawn: ${message}`).toBeLessThanOrEqual(3);
                    }
                    // The coat shows, and the weights 128 / 255 and 0.216 render far enough apart to tell which one the texel gave.
                    expect(pixel("one")[0], `${extension}: a full coat shows: ${message}`).toBeGreaterThan(pixel("zero")[0] + 60);
                    expect(pixel("data")[0], `${extension}: the two weights render apart: ${message}`).toBeGreaterThan(pixel("srgb")[0] + 12);
                    for (let channel = 0; channel < 3; channel++) {
                        expect
                            .soft(Math.abs(pixel("texture")[channel] - pixel("data")[channel]), `${extension}: a texel of 128 weighs 128 / 255: ${message}`)
                            .toBeLessThanOrEqual(3);
                    }
                }
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}
