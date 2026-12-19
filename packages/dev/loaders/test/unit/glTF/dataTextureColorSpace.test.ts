import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { LoadAssetContainerAsync, SceneLoader } from "core/Loading/sceneLoader";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { Texture } from "core/Materials/Textures/texture";
import { type Material } from "core/Materials/material";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { type Nullable } from "core/types";
import { type GLTFFileLoader } from "loaders/glTF/glTFFileLoader";
import "loaders/glTF";

// The loader bakes some textures into others once they load, such as the scatter strength, on the GPU, which NullEngine
// can't do. Each pass gives a new texture instead.
vi.mock("core/Materials/Textures/textureProcessor", async (importOriginal) => {
    const actual = await importOriginal<typeof import("core/Materials/Textures/textureProcessor")>();
    const passes = Object.entries(actual).filter(([name]) => name.endsWith("Async"));
    const pass = async (name: string, ...args: unknown[]) => {
        const texture = new Texture(null, args.find((arg) => arg instanceof Scene) as Scene);
        texture.name = name;
        return { texture, dispose: () => texture.dispose() };
    };
    return {
        ...actual,
        ...Object.fromEntries(passes.map(([name]) => [name, vi.fn(pass)])),
        ThinWalledScatterWeightsAsync: vi.fn(async (name: string, ...args: unknown[]) => ({ transmission: await pass(name, ...args), subsurface: await pass(name, ...args) })),
    };
});

// A 1x1 RGBA PNG with a texel of (128, 128, 128, 255).
const GreyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNoaGj4DwAFhAKAU5N0NgAAAABJRU5ErkJggg==";

/**
 * Builds a glTF with one triangle per material. Each material has a base color texture and the textures of one extension, all
 * from the same grey image, and each texture slot has its own glTF texture.
 * @returns the glTF JSON as a string
 */
function buildGltf(): string {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const buffer = new Uint8Array(positions.byteLength + uvs.byteLength);
    buffer.set(new Uint8Array(positions.buffer), 0);
    buffer.set(new Uint8Array(uvs.buffer), positions.byteLength);
    let binary = "";
    for (let i = 0; i < buffer.length; i++) {
        binary += String.fromCharCode(buffer[i]);
    }

    let textureCount = 0;
    const texture = () => ({ index: textureCount++ });
    const material = (name: string, extensions: object) => ({ name, pbrMetallicRoughness: { baseColorTexture: texture() }, extensions });
    const materials = [
        material("iridescence", {
            KHR_materials_iridescence: { iridescenceFactor: 1, iridescenceTexture: texture(), iridescenceThicknessTexture: texture() },
        }),
        material("diffuseRoughness", { KHR_materials_diffuse_roughness: { diffuseRoughnessFactor: 1, diffuseRoughnessTexture: texture() } }),
        material("fuzz", { KHR_materials_fuzz: { fuzzFactor: 1, fuzzTexture: texture(), fuzzColorTexture: texture(), fuzzRoughnessTexture: texture() } }),
        material("fuzzWeight", { KHR_materials_fuzz: { fuzzFactor: 1, fuzzTexture: texture() } }),
        material("scatter", {
            KHR_materials_transmission: { transmissionFactor: 1 },
            KHR_materials_scatter: { scatterStrengthFactor: 1, scatterStrengthTexture: texture(), multiscatterColorTexture: texture() },
        }),
    ];

    const gltf = {
        asset: { version: "2.0" },
        extensionsUsed: ["KHR_materials_iridescence", "KHR_materials_diffuse_roughness", "KHR_materials_fuzz", "KHR_materials_transmission", "KHR_materials_scatter"],
        scene: 0,
        scenes: [{ nodes: materials.map((_, index) => index) }],
        nodes: materials.map((_, index) => ({ mesh: index })),
        meshes: materials.map((_, index) => ({ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: index }] })),
        materials,
        textures: Array.from({ length: textureCount }, () => ({ source: 0 })),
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

// Each texture the extensions load, by the name the extension gives it, and whether the PBRMaterial and the OpenPBRMaterial
// adapters load it in an sRGB format. The data textures hold weights, roughness, thickness and strength: an sRGB format would
// decode the color channels of a texel of 128 to 0.216 instead of 0.502. PBRMaterial has no fuzz weight: its adapter puts the
// fuzz weight in the sheen color texture, which keeps loading it as a color.
const Textures: [material: string, texture: string, pbrSRGB: boolean, openPBRSRGB: boolean][] = [
    ["iridescence", "Iridescence", false, false],
    ["iridescence", "Iridescence Thickness", false, false],
    ["diffuseRoughness", "Diffuse Roughness", false, false],
    ["fuzz", "Fuzz", true, false],
    ["fuzz", "Fuzz Color", true, true],
    ["fuzz", "Fuzz Roughness", false, false],
    ["fuzzWeight", "Fuzz", true, false],
    ["scatter", "Scatter Strength", false, false],
    ["scatter", "Multiscatter Color", true, true],
];

type Slot = [material: string, texture: string, slot: (material: Material) => Nullable<BaseTexture>];

// Where each adapter puts the data textures. PBRMaterial has no fuzz weight: the loader puts the fuzz weight texture in the
// sheen color texture, unless the fuzz color texture is there.
const Adapters: { name: string; useOpenPBR: boolean; materialClass: typeof PBRMaterial | typeof OpenPBRMaterial; slots: Slot[] }[] = [
    {
        name: "PBRMaterial",
        useOpenPBR: false,
        materialClass: PBRMaterial,
        slots: [
            ["iridescence", "Iridescence", (material) => (material as PBRMaterial).iridescence.texture],
            ["iridescence", "Iridescence Thickness", (material) => (material as PBRMaterial).iridescence.thicknessTexture],
            ["diffuseRoughness", "Diffuse Roughness", (material) => (material as PBRMaterial).baseDiffuseRoughnessTexture],
            ["fuzz", "Fuzz Color", (material) => (material as PBRMaterial).sheen.texture],
            ["fuzzWeight", "Fuzz", (material) => (material as PBRMaterial).sheen.texture],
        ],
    },
    {
        name: "OpenPBRMaterial",
        useOpenPBR: true,
        materialClass: OpenPBRMaterial,
        slots: [
            ["iridescence", "Iridescence", (material) => (material as OpenPBRMaterial).thinFilmWeightTexture],
            ["iridescence", "Iridescence Thickness", (material) => (material as OpenPBRMaterial).thinFilmThicknessTexture],
            ["diffuseRoughness", "Diffuse Roughness", (material) => (material as OpenPBRMaterial).baseDiffuseRoughnessTexture],
            ["fuzz", "Fuzz", (material) => (material as OpenPBRMaterial).fuzzWeightTexture],
            ["fuzzWeight", "Fuzz", (material) => (material as OpenPBRMaterial).fuzzWeightTexture],
        ],
    },
];

describe("glTF data textures", () => {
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

    /**
     * Loads the glTF with sRGB formats, and gets each texture the loader loaded by name. The loader can bake a texture into
     * another one once loaded, such as the scatter strength, so the textures are collected as they load.
     * @param useOpenPBR whether to load OpenPBRMaterials
     * @returns the materials, and the textures by name
     */
    async function loadAsync(useOpenPBR: boolean): Promise<{ materials: Material[]; textures: Map<string, BaseTexture> }> {
        const loaded: BaseTexture[] = [];
        const complete = new Promise<void>((resolve, reject) => {
            SceneLoader.OnPluginActivatedObservable.addOnce((plugin) => {
                (plugin as GLTFFileLoader).onCompleteObservable.addOnce(() => resolve());
                (plugin as GLTFFileLoader).onErrorObservable.addOnce((error) => reject(error));
            });
        });
        const container = await LoadAssetContainerAsync(`data:${buildGltf()}`, scene, {
            pluginOptions: { gltf: { useSRGBBuffers: true, useOpenPBR, onTextureLoaded: (texture: BaseTexture) => loaded.push(texture) } },
        });
        // The loader finishes the materials, and bakes the scatter strength, after the container is returned.
        await complete;
        return { materials: container.materials, textures: new Map(loaded.map((texture) => [texture.name, texture])) };
    }

    describe.each(Adapters)("$name", ({ useOpenPBR, materialClass, slots }) => {
        it.each(Textures)("loads the %s material's %s texture with the right color space", async (material, texture, pbrSRGB, openPBRSRGB) => {
            const srgb = useOpenPBR ? openPBRSRGB : pbrSRGB;
            const { materials, textures } = await loadAsync(useOpenPBR);
            expect(materials.find((m) => m.name === material)).toBeInstanceOf(materialClass);
            // The base color texture is sRGB, so the loader does use sRGB formats here.
            expect(isSRGB(textures.get(`${material} (Base Color)`) ?? null)).toBe(true);
            expect(textures.has(`${material} (${texture})`)).toBe(true);
            expect(isSRGB(textures.get(`${material} (${texture})`)!)).toBe(srgb);
        });

        it("assigns the data textures to the material", async () => {
            const { materials, textures } = await loadAsync(useOpenPBR);
            for (const [material, texture, slot] of slots) {
                expect(slot(materials.find((m) => m.name === material)!), `${material} (${texture})`).toBe(textures.get(`${material} (${texture})`));
            }
        });
    });
});
