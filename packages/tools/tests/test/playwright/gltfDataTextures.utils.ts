import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";
// A 1x1 RGBA PNG with a texel of (128, 128, 128, 255).
const GreyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNoaGj4DwAFhAKAU5N0NgAAAABJRU5ErkJggg==";
// A 1x2 RGBA PNG with a black texel above a white one. Filtered halfway between them, it reads as 0.5 when the filter works on
// the values as stored, as for data, but as 0.218 when the shader decodes the filtered texel from gamma space.
const MaskPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAYAAACZgbYnAAAAEElEQVR42mNgYGD4z/AfCAAP+gT8UYACoAAAAABJRU5ErkJggg==";

// A texel of 128 is 128 / 255 when read as data, and 0.216 when an sRGB format decodes it.
const TexelValue = 128 / 255;
const SRGBDecodedTexelValue = Math.pow((TexelValue + 0.055) / 1.055, 2.4);

const Properties = ["iridescence", "iridescenceThickness", "diffuseRoughness", "fuzz"] as const;
type Property = (typeof Properties)[number];
const Cases = ["texture", "mask", "data", "srgb", "zero", "one"] as const;
type Case = (typeof Cases)[number];

// The angle in degrees between the quad's normal and both the view and the light. Diffuse roughness and fuzz change little
// head on, and most when light comes back from a grazing angle.
const ViewAngles: Record<Property, number> = { iridescence: 0, iridescenceThickness: 0, diffuseRoughness: 75, fuzz: 75 };

/**
 * @param property the material property under test
 * @param value the factor of the property
 * @param texture the index of the texture of the property, if any
 * @returns the glTF material of a quad with that property
 */
function propertyMaterial(property: Property, value: number, texture?: number): object {
    const textureInfo = texture === undefined ? undefined : { index: texture };
    // A black dielectric shows the specular lobe, which iridescence tints, on its own; a fully rough one shows the fuzz.
    const black = { baseColorFactor: [0, 0, 0, 1], metallicFactor: 0, roughnessFactor: 0.4 };
    switch (property) {
        case "iridescence":
            return {
                pbrMetallicRoughness: black,
                extensions: {
                    KHR_materials_iridescence: {
                        iridescenceFactor: value,
                        iridescenceIor: 1.8,
                        iridescenceThicknessMinimum: 400,
                        iridescenceThicknessMaximum: 400,
                        iridescenceTexture: textureInfo,
                    },
                },
            };
        case "iridescenceThickness":
            // The thickness is the maximum scaled by the texel, as the minimum is 0.
            return {
                pbrMetallicRoughness: black,
                extensions: {
                    KHR_materials_iridescence: {
                        iridescenceFactor: 1,
                        iridescenceIor: 1.8,
                        iridescenceThicknessMinimum: 0,
                        iridescenceThicknessMaximum: 1000 * value,
                        iridescenceThicknessTexture: textureInfo,
                    },
                },
            };
        case "diffuseRoughness":
            return {
                pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 },
                extensions: { KHR_materials_diffuse_roughness: { diffuseRoughnessFactor: value, diffuseRoughnessTexture: textureInfo } },
            };
        case "fuzz":
            return {
                pbrMetallicRoughness: { ...black, roughnessFactor: 1 },
                extensions: { KHR_materials_fuzz: { fuzzFactor: value, fuzzRoughnessFactor: 0.5, fuzzTexture: textureInfo } },
            };
    }
}

/**
 * Builds a glTF with a quad facing +Z for each material. For each property, the materials take the property from the grey texel
 * of a texture with a factor of 1, from the black and white mask with a factor of 1, from factors of 128 / 255 and of its sRGB
 * decoding, and from factors of 0 and 1. A last material only has a base color texture of the grey texel.
 * @returns the glTF JSON
 */
function buildGltf(): string {
    const positions = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0];
    const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
    const uvs = [0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0];
    const data = new Float32Array([...positions, ...normals, ...uvs]);

    const values: Record<Case, number> = { texture: 1, mask: 1, data: TexelValue, srgb: SRGBDecodedTexelValue, zero: 0, one: 1 };
    const materials: object[] = [];
    const sources: number[] = [];
    for (const property of Properties) {
        for (const name of Cases) {
            const textured = name === "texture" || name === "mask";
            materials.push({ name: `${property}-${name}`, ...propertyMaterial(property, values[name], textured ? materials.length : undefined) });
            sources.push(name === "mask" ? 1 : 0);
        }
    }
    sources.push(0);
    materials.push({ name: "base-color", pbrMetallicRoughness: { baseColorTexture: { index: materials.length } } });

    return JSON.stringify({
        asset: { version: "2.0" },
        extensionsUsed: ["KHR_materials_iridescence", "KHR_materials_diffuse_roughness", "KHR_materials_fuzz"],
        scene: 0,
        scenes: [{ nodes: materials.map((_, index) => index) }],
        nodes: materials.map((_, index) => ({ mesh: index })),
        meshes: materials.map((_, index) => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, material: index }] })),
        materials,
        // One texture per material, so no texture is shared between data and a color.
        textures: sources.map((source) => ({ source })),
        images: [{ uri: "grey.png" }, { uri: "mask.png" }],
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
 * Loads a glTF whose iridescence weight and thickness, diffuse roughness and fuzz weight come from a grey texel of 128, with
 * the PBRMaterial and the OpenPBRMaterial adapters, and checks that each renders as a factor of 128 / 255 does, and not as
 * the 0.216 that an sRGB format decodes the texel to. Each also comes from a black and white mask filtered halfway, which must
 * render the same, and not as the 0.218 that decoding the filtered texel from gamma space gives.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateGltfDataTexturesTests(engineName: "webgl2" | "webgpu") {
    for (const useOpenPBR of [false, true]) {
        const materialName = useOpenPBR ? "OpenPBRMaterial" : "PBRMaterial";
        // PBRMaterial has no fuzz weight: the loader puts the fuzz weight texture in the sheen color texture, which reads it as a color.
        const properties = Properties.filter((property) => useOpenPBR || property !== "fuzz");
        test(`glTF data textures are read as data with ${materialName} (${engineName})`, async ({ page }) => {
            await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
            await page.route("**/gltfDataTextures/dataTextures.gltf", async (route) => await route.fulfill({ contentType: "model/gltf+json", body: buildGltf() }));
            await page.route("**/gltfDataTextures/grey.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(GreyPng, "base64") }));
            await page.route("**/gltfDataTextures/mask.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(MaskPng, "base64") }));
            await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
            await page.waitForSelector("#babylon-canvas");
            await page.waitForFunction(() => !!window.BABYLON?.Engine);
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial && !!window.BABYLON?.LoadAssetContainerAsync);
            await page.evaluate(evaluateInitEngine, { engineName });

            try {
                const result = await page.evaluate(
                    async ({ url, useOpenPBR, properties, cases, viewAngles }) => {
                        const BABYLON = window.BABYLON;
                        const scene = new BABYLON.Scene(window.engine!);
                        scene.useRightHandedSystem = true;
                        // A quad that is not drawn leaves alpha at 0.
                        scene.clearColor = new BABYLON.Color4(0, 0, 0, 0);
                        // An orthographic camera far away looks at the centre of the quads, and the light shines from the camera.
                        const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 100), scene);
                        camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
                        camera.orthoLeft = -0.5;
                        camera.orthoRight = 0.5;
                        camera.orthoBottom = -0.5;
                        camera.orthoTop = 0.5;
                        camera.minZ = 1;
                        camera.maxZ = 200;
                        const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, -1), scene);
                        const view = (degrees: number) => {
                            const direction = new BABYLON.Vector3(Math.sin((degrees * Math.PI) / 180), 0, Math.cos((degrees * Math.PI) / 180));
                            camera.position = direction.scale(100);
                            camera.setTarget(BABYLON.Vector3.Zero());
                            light.direction = direction.negate();
                        };

                        const container = await BABYLON.LoadAssetContainerAsync(url, scene, { pluginOptions: { gltf: { useOpenPBR, useSRGBBuffers: true } } });
                        container.addAllToScene();

                        type Material = InstanceType<typeof BABYLON.Material>;
                        type BaseTexture = InstanceType<typeof BABYLON.BaseTexture>;
                        type PBRMaterial = InstanceType<typeof BABYLON.PBRMaterial>;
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
                            material instanceof BABYLON.OpenPBRMaterial ? material.baseColorTexture : (material as PBRMaterial).albedoTexture;
                        const propertyTexture = (property: string, material: Material): BaseTexture | null => {
                            if (material instanceof BABYLON.OpenPBRMaterial) {
                                switch (property) {
                                    case "iridescence":
                                        return material.thinFilmWeightTexture;
                                    case "iridescenceThickness":
                                        return material.thinFilmThicknessTexture;
                                    case "diffuseRoughness":
                                        return material.baseDiffuseRoughnessTexture;
                                    default:
                                        return material.fuzzWeightTexture;
                                }
                            }
                            const pbr = material as PBRMaterial;
                            switch (property) {
                                case "iridescence":
                                    return pbr.iridescence.texture;
                                case "iridescenceThickness":
                                    return pbr.iridescence.thicknessTexture;
                                default:
                                    return pbr.baseDiffuseRoughnessTexture;
                            }
                        };

                        // An odd size puts the centre of the middle pixel at the centre of the quads, halfway between the texels of the mask.
                        const size = 17;
                        const middle = Math.floor(size / 2);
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
                            const read = await target.readPixels(0, 0, pixel, true, false, middle, middle, 1, 1);
                            if (!read) {
                                throw new Error(`No pixels read for ${name}`);
                            }
                            return Array.from(pixel);
                        };

                        const pixels: Record<string, number[]> = {};
                        const textures: Record<string, { assigned: boolean; srgb: boolean | undefined }> = {};
                        for (const property of properties) {
                            view(viewAngles[property]);
                            for (const name of cases) {
                                pixels[`${property}-${name}`] = await render(`${property}-${name}`);
                            }
                            const texture = propertyTexture(property, findMaterial(`${property}-texture`));
                            textures[property] = { assigned: !!texture, srgb: texture?.getInternalTexture()?._useSRGBBuffer };
                        }

                        return {
                            pixels,
                            textures,
                            materialClass: findMaterial(`${properties[0]}-texture`).getClassName(),
                            // Whether this engine stores color textures in an sRGB format, which is what decodes a data texel loaded as a color.
                            colorTextureIsSRGB: !!baseColorTexture(findMaterial("base-color"))?.getInternalTexture()?._useSRGBBuffer,
                        };
                    },
                    { url: getGlobalConfig().baseUrl + "/gltfDataTextures/dataTextures.gltf", useOpenPBR, properties, cases: Cases, viewAngles: ViewAngles }
                );

                const message = JSON.stringify(result);
                expect(result.materialClass, message).toBe(materialName);
                if (!result.colorTextureIsSRGB) {
                    // Every check below still holds, but a texel loaded as a color would pass the texel check too.
                    test.info().annotations.push({ type: "note", description: `${engineName} does not store color textures in an sRGB format` });
                }

                // The largest difference between the color channels of two pixels.
                const difference = (a: number[], b: number[]) => Math.max(...[0, 1, 2].map((channel) => Math.abs(a[channel] - b[channel])));
                for (const property of properties) {
                    expect(result.textures[property].assigned, `${property}: the texture is assigned: ${message}`).toBe(true);
                    const pixel = (name: Case) => result.pixels[`${property}-${name}`];
                    for (const name of Cases) {
                        expect(pixel(name)[3], `${property}-${name} is drawn: ${message}`).toBe(255);
                    }
                    // The property shows, and the values 128 / 255 and 0.216 render far enough apart to tell which one the texel gave.
                    expect(difference(pixel("one"), pixel("zero")), `${property}: the property shows: ${message}`).toBeGreaterThan(20);
                    expect(difference(pixel("data"), pixel("srgb")), `${property}: the two values render apart: ${message}`).toBeGreaterThan(8);
                    expect.soft(difference(pixel("texture"), pixel("data")), `${property}: a texel of 128 is 128 / 255: ${message}`).toBeLessThanOrEqual(3);
                    expect.soft(difference(pixel("mask"), pixel("data")), `${property}: a mask filtered halfway is 0.5: ${message}`).toBeLessThanOrEqual(3);
                }
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}
