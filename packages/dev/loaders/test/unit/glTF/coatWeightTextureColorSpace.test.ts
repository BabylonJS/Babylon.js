import { describe, it, beforeEach, afterEach, expect } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { LoadAssetContainerAsync } from "core/Loading/sceneLoader";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { type Nullable } from "core/types";
import "loaders/glTF";

// A 1x1 RGBA PNG with a texel of (128, 128, 128, 255).
const GreyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNoaGj4DwAFhAKAU5N0NgAAAABJRU5ErkJggg==";

/**
 * Builds a glTF with one triangle per material: a KHR_materials_clearcoat material and a KHR_materials_coat material,
 * each with a base color texture, a coat weight texture and a coat roughness texture, all from the same grey image.
 * @returns the glTF JSON as a string
 */
function buildCoatGltf(): string {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const buffer = new Uint8Array(positions.byteLength + uvs.byteLength);
    buffer.set(new Uint8Array(positions.buffer), 0);
    buffer.set(new Uint8Array(uvs.buffer), positions.byteLength);
    let binary = "";
    for (let i = 0; i < buffer.length; i++) {
        binary += String.fromCharCode(buffer[i]);
    }

    const primitive = (material: number) => ({ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material }] });
    const gltf = {
        asset: { version: "2.0" },
        extensionsUsed: ["KHR_materials_clearcoat", "KHR_materials_coat"],
        scene: 0,
        scenes: [{ nodes: [0, 1] }],
        nodes: [{ mesh: 0 }, { mesh: 1 }],
        meshes: [primitive(0), primitive(1)],
        materials: [
            {
                name: "clearcoat",
                pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
                extensions: { KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatTexture: { index: 1 }, clearcoatRoughnessTexture: { index: 2 } } },
            },
            {
                name: "coat",
                pbrMetallicRoughness: { baseColorTexture: { index: 3 } },
                extensions: { KHR_materials_coat: { coatFactor: 1, coatTexture: { index: 4 }, coatRoughnessTexture: { index: 5 } } },
            },
        ],
        textures: [0, 1, 2, 3, 4, 5].map(() => ({ source: 0 })),
        images: [{ uri: `data:image/png;base64,${GreyPng}` }],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", max: [1, 1, 0], min: [0, 0, 0] },
            { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
        ],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
            { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs.byteLength },
        ],
        buffers: [{ byteLength: buffer.length, uri: `data:application/octet-stream;base64,${btoa(binary)}` }],
    };
    return JSON.stringify(gltf);
}

/**
 * @param texture a texture the loader created
 * @returns whether the loader asked for the texture to be stored in an sRGB format, which the GPU decodes when sampling
 */
function isSRGB(texture: Nullable<BaseTexture>): boolean | undefined {
    return (texture as Nullable<Texture>)?._useSRGBBuffer;
}

describe("glTF coat weight textures", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // The weight is data, like the coat roughness: an sRGB format would decode a texel of 128 to 0.216 instead of 0.502.
    it.each(["clearcoat", "coat"])("loads the %s weight texture of a PBRMaterial as non-color data", async (name) => {
        const container = await LoadAssetContainerAsync(`data:${buildCoatGltf()}`, scene, { pluginOptions: { gltf: { useSRGBBuffers: true } } });
        const material = container.materials.find((material) => material.name === name);
        expect(material).toBeInstanceOf(PBRMaterial);
        const pbr = material as PBRMaterial;

        // The color texture is sRGB, so the loader does use sRGB formats here.
        expect(isSRGB(pbr.albedoTexture)).toBe(true);
        expect(isSRGB(pbr.clearCoat.textureRoughness)).toBe(false);
        expect(pbr.clearCoat.texture).not.toBeNull();
        expect(isSRGB(pbr.clearCoat.texture)).toBe(false);
    });

    it.each(["clearcoat", "coat"])("loads the %s weight texture of an OpenPBRMaterial as non-color data", async (name) => {
        const container = await LoadAssetContainerAsync(`data:${buildCoatGltf()}`, scene, { pluginOptions: { gltf: { useSRGBBuffers: true, useOpenPBR: true } } });
        const material = container.materials.find((material) => material.name === name);
        expect(material).toBeInstanceOf(OpenPBRMaterial);
        const openpbr = material as OpenPBRMaterial;

        expect(isSRGB(openpbr.baseColorTexture)).toBe(true);
        expect(isSRGB(openpbr.coatRoughnessTexture)).toBe(false);
        expect(openpbr.coatWeightTexture).not.toBeNull();
        expect(isSRGB(openpbr.coatWeightTexture)).toBe(false);
    });
});
