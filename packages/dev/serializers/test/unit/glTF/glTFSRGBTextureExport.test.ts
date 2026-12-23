import { describe, it, expect, beforeEach, afterEach, type Mock, type MockInstance, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { CubeTexture } from "core/Materials/Textures/cubeTexture";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Texture } from "core/Materials/Textures/texture";
import { type Material } from "core/Materials/material";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { DDSTools } from "core/Misc/dds";
import { Logger } from "core/Misc/logger";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";
import { type IGLTF } from "babylonjs-gltf2interface";

import { GLTF2Export } from "serializers/glTF/2.0";
import { GLTFExporter } from "serializers/glTF/2.0/glTFExporter";
import { RegisterKHR_interactivity } from "serializers/glTF/2.0/Extensions/KHR_interactivity.pure";
import { EncodeImageAsync } from "core/Misc/dumpTools";
import { GetTextureDataAsync } from "core/Misc/textureTools";
import { EncodeLinearRGBAsSRGB, GetUnreadableTexelsReason, ReadTexelsAsSRGBAsync, StoresSRGB } from "serializers/exportImageUtils";
import { CreateMockWebGL2Canvas } from "../../../../core/test/unit/Engines/mockWebGL2Canvas";

// Without a GPU, images cannot be encoded, so they are written as their raw RGBA texels.
vi.mock("core/Misc/dumpTools", async (importOriginal) => {
    const original = await importOriginal<typeof import("core/Misc/dumpTools")>();
    return {
        ...original,
        EncodeImageAsync: vi.fn(async (pixels: Uint8Array) => new Blob([pixels.slice()], { type: "image/png" })),
    };
});

// The export as stored reads compressed texels by drawing them, which needs a GPU, so a test that exports them gives the texels drawn.
vi.mock("core/Misc/textureTools", async (importOriginal) => {
    const original = await importOriginal<typeof import("core/Misc/textureTools")>();
    return {
        ...original,
        GetTextureDataAsync: vi.fn(original.GetTextureDataAsync),
    };
});

// Minimal 1x1 red PNG, written unchanged when a texture is exported as stored
const OnePixelRedPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
    0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0x99, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x00, 0x03, 0x00, 0x01, 0x5b, 0x82, 0x5c, 0x17, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SRGB = (linear: number) => (linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);

describe("EncodeLinearRGBAsSRGB", () => {
    it("encodes every linear byte with the sRGB transfer function, and keeps alpha", () => {
        const bytes = Uint8Array.from({ length: 256 * 4 }, (_, i) => (i % 4 === 3 ? 255 - (i >> 2) : i >> 2));
        const encoded = EncodeLinearRGBAsSRGB(bytes);
        for (let byte = 0; byte < 256; byte++) {
            const expected = Math.round(SRGB(byte / 255) * 255);
            expect(Array.from(encoded.subarray(byte * 4, byte * 4 + 4))).toEqual([expected, expected, expected, 255 - byte]);
        }
        expect(Array.from(EncodeLinearRGBAsSRGB(new Uint8Array([0, 1, 128, 77])))).toEqual([0, 13, 188, 77]);
    });

    it("encodes float texels before quantizing them, and clamps them", () => {
        const encoded = EncodeLinearRGBAsSRGB(new Float32Array([0.5, 0.002, 1.5, 0.5, -1, 0, 1, 2]));
        // A linear 0.002 quantizes to byte 1, which encodes as 13, so encoding the float keeps the dark value.
        expect(Array.from(encoded)).toEqual([188, 7, 255, 128, 0, 0, 255, 255]);
    });
});

describe("glTF Exporter - sRGB-encoded specular color texture", () => {
    let engine: NullEngine;
    let scene: Scene;

    const linearTexels = [200, 128, 50, 224, 50, 200, 100, 128, 100, 50, 230, 255, 250, 250, 20, 176];

    beforeEach(() => {
        RegisterKHR_interactivity();
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
        for (const webGLEngine of webGLEngines.splice(0)) {
            webGLEngine.dispose();
        }
        vi.unstubAllGlobals();
        loadFile?.mockRestore();
        loadFile = undefined;
    });

    // Tools.LoadFileAsync, as GetCachedImageAsync calls it for an image file
    type LoadFile = { LoadFileAsync: (url: string) => Promise<ArrayBuffer> };
    let loadFile: MockInstance<LoadFile["LoadFileAsync"]> | undefined;

    // Fetches image files with the given implementation, until the test ends
    function mockLoadFile(implementation: (url: string) => Promise<ArrayBuffer>) {
        loadFile = vi.spyOn(Tools as unknown as LoadFile, "LoadFileAsync").mockImplementation(implementation);
        return loadFile;
    }

    // WebGL 2 engines on a mocked context with S3TC support, whose texture uploads run as on a GPU
    const webGLEngines: Engine[] = [];

    function createWebGLEngine(): Engine {
        vi.stubGlobal("WebGL2RenderingContext", { SRGB: 0x8c40, SRGB8: 0x8c41, SRGB8_ALPHA8: 0x8c43 });
        const { canvas, context, getExtension } = CreateMockWebGL2Canvas();
        (getExtension as unknown as Mock<(name: string) => unknown>).mockImplementation((name: string) =>
            name === "WEBGL_compressed_texture_s3tc" ? { COMPRESSED_RGBA_S3TC_DXT5_EXT: Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5 } : null
        );
        Object.assign(context, { createTexture: () => ({}) });
        // Without context loss handling, WebGL keeps no record of a raw texture's compression to restore it
        const webGLEngine = new Engine(canvas, false, { doNotHandleContextLost: true });
        webGLEngines.push(webGLEngine);
        return webGLEngine;
    }

    // Gives a texture a WebGL internal texture, keeping its cached image file, and uploads its texels to it.
    function uploadOnWebGL(texture: Texture, upload: (webGLEngine: Engine, internal: InternalTexture) => void): void {
        const webGLEngine = createWebGLEngine();
        const previous = texture.getInternalTexture()!;
        const internal = webGLEngine.createRawTexture(null, 4, 4, Constants.TEXTUREFORMAT_RGBA, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
        internal._source = previous._source;
        internal.url = previous.url;
        internal._buffer = previous._buffer;
        upload(webGLEngine, internal);
        texture._texture = internal;
    }

    // A 4x4 DXT5 DDS file with one level
    function createDXT5DDS(): Uint8Array {
        const header = new Int32Array(32);
        header.set([0x20534444, 124, 0x1 | 0x2 | 0x4 | 0x1000, 4, 4]);
        header.set([32, 0x4, 0x35545844], 19);
        header[27] = 0x1000;
        const file = new Uint8Array(128 + 16);
        file.set(new Uint8Array(header.buffer));
        return file;
    }

    // Reports a texture's engine as not being a NullEngine, so that the exporter treats its texels as readable.
    function makeReadable(texture: Texture): void {
        vi.spyOn(texture.getInternalTexture()!, "getEngine").mockReturnValue({} as ReturnType<InternalTexture["getEngine"]>);
    }

    // A readable 2x2 texture whose texels read back as given.
    function createTexture(name: string, texels: number[], linear: boolean): RawTexture {
        const texture = new RawTexture(new Uint8Array(texels), 2, 2, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
        texture.name = name;
        texture.gammaSpace = !linear;
        // A NullEngine never finishes uploading a raw texture.
        texture.getInternalTexture()!.isReady = true;
        makeReadable(texture);
        vi.spyOn(texture, "readPixels").mockImplementation(async () => new Uint8Array(texels));
        return texture;
    }

    // A readable linear texture with a cached PNG file, which the exporter writes as is when it exports it as stored.
    function createCachedTexture(name: string): Texture {
        const texture = new Texture(`${name}.png`, scene, { invertY: false });
        texture.gammaSpace = false;
        texture.getInternalTexture()!._buffer = OnePixelRedPng;
        (texture as any)._mimeType = "image/png";
        makeReadable(texture);
        return texture;
    }

    function createMaterial(name: string, reflectanceTexture: Texture): PBRMaterial {
        const material = new PBRMaterial(name, scene);
        material.metallic = 0;
        material.roughness = 0.5;
        material.metallicF0Factor = 0.5;
        material.reflectanceTexture = reflectanceTexture;
        CreateBox(name, { size: 1 }, scene).material = material;
        return material;
    }

    async function exportAsync(rootTexture?: Texture) {
        const roots: Record<string, number | undefined> = {};
        const result = await GLTF2Export.GLTFAsync(scene, "out", {
            exportWithoutWaitingForScene: true,
            khrInteractivity: rootTexture
                ? {
                      required: false,
                      additionalExtensionsUsed: [],
                      additionalExtensionsRequired: [],
                      build: (context) => {
                          for (const collection of ["textures", "images", "samplers"] as const) {
                              roots[collection] = context.getRootIndex?.(collection, rootTexture);
                          }
                          return { graphs: [{}] };
                      },
                  }
                : undefined,
        });
        const gltf = JSON.parse(result.files["out.gltf"] as string) as IGLTF;
        const imageTexelsAsync = async (textureIndex: number | undefined) => {
            const image = gltf.images![gltf.textures![textureIndex!].source!];
            return Array.from(new Uint8Array(await (result.files[image.uri!] as Blob).arrayBuffer()));
        };
        const specular = (material: Material) => {
            const extension = gltf.materials![gltf.materials!.findIndex((m) => m.name === material.name)].extensions?.KHR_materials_specular as
                { specularTexture?: { index: number }; specularColorTexture?: { index: number } } | undefined;
            return { color: extension?.specularColorTexture?.index, weight: extension?.specularTexture?.index };
        };
        return { gltf, files: result.files, roots, imageTexelsAsync, specular };
    }

    const encodedTexels = Array.from(EncodeLinearRGBAsSRGB(new Uint8Array(linearTexels)));

    it("encodes a linear reflectance texture apart from its export as stored, sharing its sampler", async () => {
        const texture = createTexture("linear", linearTexels, true);
        const material = createMaterial("specular", texture);
        const reflectanceOnly = await exportAsync(texture);

        const colorIndex = reflectanceOnly.specular(material).color;
        expect(await reflectanceOnly.imageTexelsAsync(colorIndex)).toEqual(encodedTexels);
        // A KHR_interactivity provider resolves the texture to the export written for its slot.
        const colorTexture = reflectanceOnly.gltf.textures![colorIndex!];
        expect(reflectanceOnly.roots).toEqual({ textures: colorIndex, images: colorTexture.source, samplers: colorTexture.sampler });

        // Also the emissive texture, the texture is exported as stored too, and resolves to that export.
        material.emissiveTexture = texture;
        const both = await exportAsync(texture);
        const color = both.gltf.textures![both.specular(material).color!];
        const emissiveIndex = both.gltf.materials![0].emissiveTexture!.index;
        const emissive = both.gltf.textures![emissiveIndex];
        expect(await both.imageTexelsAsync(both.specular(material).color)).toEqual(encodedTexels);
        expect(await both.imageTexelsAsync(emissiveIndex)).toEqual(linearTexels);
        expect(color.source).not.toBe(emissive.source);
        expect(color.sampler).toBe(emissive.sampler);
        expect(both.gltf.samplers![color.sampler!]).toEqual({ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 });
        // A graph reference to the texture still resolves to its export as stored.
        expect(both.roots).toEqual({ textures: emissiveIndex, images: emissive.source, samplers: emissive.sampler });
    });

    it("shares the sRGB encoding of a reflectance texture between materials", async () => {
        const texture = createTexture("linear", linearTexels, true);
        const first = createMaterial("first", texture);
        const second = createMaterial("second", texture);
        const { gltf, specular } = await exportAsync();

        expect(specular(first).color).toBeDefined();
        expect(specular(second).color).toBe(specular(first).color);
        expect(gltf.images).toHaveLength(1);
    });

    it("exports a metallic reflectance texture that is also the reflectance texture once, as the encoded color texture", async () => {
        const texture = createTexture("linear", linearTexels, true);
        const material = createMaterial("specular", texture);
        material.metallicReflectanceTexture = texture;
        const { gltf, specular, imageTexelsAsync } = await exportAsync();

        expect(specular(material).weight).toBe(specular(material).color);
        expect(gltf.images).toHaveLength(1);
        expect(gltf.textures).toHaveLength(1);
        expect(await imageTexelsAsync(specular(material).color)).toEqual(encodedTexels);
    });

    it("exports a reflectance texture in gamma space as stored, shared with its other slots", async () => {
        const texture = createTexture("gamma", linearTexels, false);
        const material = createMaterial("specular", texture);
        material.emissiveTexture = texture;
        const { gltf, specular, imageTexelsAsync } = await exportAsync();

        expect(specular(material).color).toBe(gltf.materials![0].emissiveTexture!.index);
        expect(gltf.images).toHaveLength(1);
        expect(await imageTexelsAsync(specular(material).color)).toEqual(linearTexels);
    });

    it("emits the specular textures it exported, even if the material changes while one is read back", async () => {
        const color = createTexture("color", linearTexels, true);
        const weightTexels = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
        const weight = createTexture("weight", weightTexels, true);
        const material = createMaterial("specular", color);
        material.metallicReflectanceTexture = weight;
        // The color texture is replaced with the weight texture while it is read back.
        vi.spyOn(color, "readPixels").mockImplementation(async () => {
            material.reflectanceTexture = weight;
            await new Promise((resolve) => setTimeout(resolve));
            return new Uint8Array(linearTexels);
        });
        const { specular, imageTexelsAsync } = await exportAsync();

        expect(await imageTexelsAsync(specular(material).color)).toEqual(encodedTexels);
        expect(await imageTexelsAsync(specular(material).weight)).toEqual(weightTexels);
    });

    it("keeps the specular extension and UVs if the material's only specular texture is cleared while it is read back", async () => {
        const texture = createTexture("color", linearTexels, true);
        const material = createMaterial("specular", texture);
        // With default factors, the texture alone enables the extension.
        material.metallicF0Factor = 1;
        vi.spyOn(texture, "readPixels").mockImplementation(async () => {
            material.reflectanceTexture = null;
            await new Promise((resolve) => setTimeout(resolve));
            return new Uint8Array(linearTexels);
        });
        const { gltf, specular, imageTexelsAsync } = await exportAsync();

        expect(await imageTexelsAsync(specular(material).color)).toEqual(encodedTexels);
        expect(gltf.meshes![0].primitives[0].attributes.TEXCOORD_0).toBeDefined();
    });

    // A texture with no internal texture once its delayed load has started is not waited for. Its export as stored then
    // fails, as it does in any slot, rather than the export waiting forever.
    it.each([
        ["a Texture created without a URL", () => new Texture(null, scene)],
        ["an empty CubeTexture", () => new CubeTexture("", scene)],
        [
            "a texture that creates its internal texture only when it loads, such as a VideoTexture before canplay",
            () => {
                const texture = createTexture("video", linearTexels, true);
                // Its source has not reached canplay, and may never reach it.
                vi.spyOn(texture, "getInternalTexture").mockReturnValue(null);
                vi.spyOn(texture, "isReady").mockReturnValue(false);
                return texture;
            },
        ],
    ])("does not wait for %s", async (_, create) => {
        const texture = create();
        texture.gammaSpace = false;
        expect(texture.getInternalTexture()).toBeNull();
        createMaterial("specular", texture as Texture);
        // On an engine that can read texels back
        vi.spyOn(texture, "getScene").mockReturnValue({ getEngine: () => ({}) } as unknown as Scene);
        const warn = vi.spyOn(Logger, "Warn");
        try {
            await expect(exportAsync()).rejects.toThrow();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("it has no internal texture"));
        } finally {
            warn.mockRestore();
        }
    });

    it.each(["isCube", "is2DArray"] as const)("encodes the first face or layer of a texture where %s", async (kind) => {
        const texture = createTexture("layered", linearTexels, true);
        texture.getInternalTexture()![kind] = true;
        const material = createMaterial("specular", texture);
        const { specular, imageTexelsAsync } = await exportAsync();

        // The face or layer that the export as stored would read, encoded as sRGB
        expect(texture.readPixels).toHaveBeenCalledWith(0, 0, null, true, false, 0, 0, 2, 2);
        expect(await imageTexelsAsync(specular(material).color)).toEqual(encodedTexels);
    });

    it("does not read back a 3D texture", async () => {
        const texture = createTexture("volume", linearTexels, true);
        texture.getInternalTexture()!.is3D = true;

        await expect(ReadTexelsAsSRGBAsync(texture)).rejects.toThrow("3D");
        expect(texture.readPixels).not.toHaveBeenCalled();
    });

    it("exports a delayed linear texture that has no internal texture yet", async () => {
        scene.useDelayedTextureLoading = true;
        const texture = new Texture("delayed.png", scene, { invertY: false });
        texture.gammaSpace = false;
        const material = createMaterial("specular", texture);
        expect(texture.getInternalTexture()).toBeNull();
        // The engine allocates the internal texture once the texture starts loading.
        const createTexture = engine.createTexture;
        vi.spyOn(engine, "createTexture").mockImplementation((...args: Parameters<NullEngine["createTexture"]>) => {
            const internal = createTexture.call(engine, ...args);
            vi.spyOn(internal, "getEngine").mockReturnValue({} as ReturnType<InternalTexture["getEngine"]>);
            return internal;
        });
        vi.spyOn(texture, "readPixels").mockImplementation(async () => {
            const { width, height } = texture.getSize();
            return new Uint8Array(width * height * 4).fill(128);
        });
        const { specular, imageTexelsAsync } = await exportAsync();

        const { width, height } = texture.getSize();
        const texels = await imageTexelsAsync(specular(material).color);
        expect(texels).toHaveLength(width * height * 4);
        expect(texels.slice(0, 4)).toEqual([188, 188, 188, 128]);
    });

    // A 2x2 linear float texture with nonzero RGB and alpha, whose engine can or cannot render to (and so read back) float textures.
    // WebGL 2, which reads float texels back from a framebuffer
    const WebGL2 = { version: 2, _gl: {} };

    function createFloatTexture(name: string, format: number, renderable: boolean, engine: { isWebGPU?: boolean; version?: number; _gl?: object } = WebGL2): RawTexture {
        const texels = Float32Array.from({ length: 16 }, (_, i) => (i + 1) / 16);
        const texture = new RawTexture(texels, 2, 2, format, scene, false, false, Texture.NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
        texture.name = name;
        texture.gammaSpace = false;
        texture.getInternalTexture()!.isReady = true;
        mockFloatRender(texture, renderable, engine);
        return texture;
    }

    function mockFloatRender(texture: Texture, renderable: boolean, engine: { isWebGPU?: boolean; version?: number; _gl?: object } = WebGL2): void {
        vi.spyOn(texture.getInternalTexture()!, "getEngine").mockReturnValue({
            ...engine,
            getCaps: () => ({ textureFloatRender: renderable, textureHalfFloatRender: renderable, rg11b10ufColorRenderable: renderable }),
        } as unknown as ReturnType<InternalTexture["getEngine"]>);
    }

    // Makes a texture's texels float ones, which read back as a zero-filled buffer whatever the texture's RGB and alpha, as WebGL
    // reports the failed readback of a float texture it cannot render to.
    function makeFloat(texture: Texture, format: number, renderable: boolean): void {
        const internal = texture.getInternalTexture()!;
        internal.type = Constants.TEXTURETYPE_FLOAT;
        internal.format = format;
        mockFloatRender(texture, renderable);
        vi.spyOn(texture, "readPixels").mockImplementation(async () => new Float32Array(16));
    }

    // Causes for which a texture's texels cannot be read back without drawing them, or on its engine. The export as stored
    // would read them back the same way. The second element is the cause that the readback reports.
    const unreadableCauses: [string, string, (texture: Texture) => void][] = [
        ["linear float texture on an engine that cannot render to float textures", "float", (texture) => makeFloat(texture, Constants.TEXTUREFORMAT_RGBA, false)],
        // WebGL 2 renders to RGBA, RG and R float textures with EXT_color_buffer_float, but not to RGB ones.
        ["linear RGB float texture on WebGL 2", "float", (texture) => makeFloat(texture, Constants.TEXTUREFORMAT_RGB, true)],
        ["linear compressed texture", "compressed", (texture) => (texture.getInternalTexture()!.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5)],
        [
            "linear raw texture updated with compressed texels on WebGL without context loss handling",
            "compressed",
            (texture) =>
                uploadOnWebGL(texture, (webGLEngine, internal) =>
                    webGLEngine.updateRawTexture(
                        internal,
                        new Uint8Array(16),
                        Constants.TEXTUREFORMAT_RGBA,
                        false,
                        "COMPRESSED_RGBA_S3TC_DXT5_EXT",
                        Constants.TEXTURETYPE_UNSIGNED_BYTE,
                        false
                    )
                ),
        ],
        [
            "linear DDS texture with compressed texels on WebGL",
            "compressed",
            (texture) =>
                uploadOnWebGL(texture, (webGLEngine, internal) => {
                    const file = createDXT5DDS();
                    DDSTools.UploadDDSLevels(webGLEngine, internal, file, DDSTools.GetDDSInfo(file), false, 1);
                }),
        ],
        ["compressed texture that stores sRGB", "compressed", (texture) => (texture.getInternalTexture()!.format = Constants.TEXTUREFORMAT_COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT)],
        ["linear 3D texture", "3D", (texture) => (texture.getInternalTexture()!.is3D = true)],
        // WebGL reads any type other than bytes back as floats, which it cannot for the packed 16-bit types.
        [
            "linear packed RGB565 texture on WebGL",
            "its texels cannot be read back on this engine",
            (texture) => {
                makeFloat(texture, Constants.TEXTUREFORMAT_RGB, true);
                texture.getInternalTexture()!.type = Constants.TEXTURETYPE_UNSIGNED_SHORT_5_6_5;
            },
        ],
    ];

    // A readable linear texture with nonzero RGB and alpha that the given cause makes unreadable
    function createUnreadableTexture(cause: (texture: Texture) => void): Texture {
        const texture = createTexture("unreadable", linearTexels, true);
        cause(texture);
        return texture;
    }

    // The specular slots a texture can fill, and how a material fills them with it.
    const specularSlots: [string[], (material: PBRMaterial, texture: Texture) => void][] = [
        [["specularColorTexture"], (material, texture) => (material.reflectanceTexture = texture)],
        [
            ["specularTexture"],
            (material, texture) => {
                material.reflectanceTexture = null;
                material.metallicReflectanceTexture = texture;
            },
        ],
        [
            ["specularColorTexture", "specularTexture"],
            (material, texture) => {
                material.reflectanceTexture = texture;
                material.metallicReflectanceTexture = texture;
            },
        ],
    ];

    // Each cause in each slot: its description, the slots, the cause it reports, the cause, the slot names, and how a material fills them
    const unreadableSlotCases: [string, string, string, (texture: Texture) => void, string[], (material: PBRMaterial, texture: Texture) => void][] = [];
    for (const [name, reason, cause] of unreadableCauses) {
        for (const [slots, assign] of specularSlots) {
            unreadableSlotCases.push([name, slots.join(" and "), reason, cause, slots, assign]);
        }
    }

    // Detects drawing on the engine: a draw replaces this blend mode, and a drawn readback ends by reading the framebuffer,
    // which a NullEngine cannot do.
    function watchEngineState() {
        engine.setAlphaMode(Constants.ALPHA_ADD);
        const setAlphaMode = vi.spyOn(engine, "setAlphaMode");
        const readFramebuffer = vi.spyOn(engine, "readPixels").mockImplementation(async (_x, _y, width, height) => new Uint8Array(width * height * 4));
        return () => {
            expect(readFramebuffer).not.toHaveBeenCalled();
            expect(setAlphaMode).not.toHaveBeenCalled();
            expect(engine.getAlphaMode()).toBe(Constants.ALPHA_ADD);
        };
    }

    it.each(unreadableSlotCases)("omits a %s that has no cached image file from %s, without reading it back or drawing it", async (_, __, reason, cause, slots, assign) => {
        const texture = createUnreadableTexture(cause);
        await expect(ReadTexelsAsSRGBAsync(texture)).rejects.toThrow(reason);
        const readPixels = vi.spyOn(texture, "readPixels");
        const material = createMaterial("specular", texture);
        assign(material, texture);
        const checkEngineState = watchEngineState();
        const warn = vi.spyOn(Logger, "Warn");
        try {
            const { gltf } = await exportAsync();

            expect(readPixels).not.toHaveBeenCalled();
            checkEngineState();
            // No image, texture, sampler or UVs are written for it, and the extension keeps its factor.
            expect(gltf.images ?? []).toHaveLength(0);
            expect(gltf.textures ?? []).toHaveLength(0);
            expect(gltf.samplers ?? []).toHaveLength(0);
            expect(gltf.meshes![0].primitives[0].attributes.TEXCOORD_0).toBeUndefined();
            expect(gltf.materials![0].extensions?.KHR_materials_specular).toEqual({ specularFactor: 0.5 });
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Texture "${texture.name}" is not exported, since`));
            for (const slot of slots) {
                expect(warn).toHaveBeenCalledWith(`Material "specular" is exported without its KHR_materials_specular ${slot}, since texture "${texture.name}" is not exported.`);
            }
        } finally {
            warn.mockRestore();
        }
    });

    it("does not use the extension for a material whose only specular texture is omitted and whose factors are the defaults", async () => {
        const texture = createUnreadableTexture(unreadableCauses[0][2]);
        const material = createMaterial("specular", texture);
        material.metallicF0Factor = 1;
        const { gltf } = await exportAsync();

        expect(gltf.materials![0].extensions?.KHR_materials_specular).toBeUndefined();
        expect(gltf.extensionsUsed ?? []).not.toContain("KHR_materials_specular");
        expect(gltf.meshes![0].primitives[0].attributes.TEXCOORD_0).toBeUndefined();
    });

    it("does not refer to the export as stored that another slot writes for a specular texture it omits", async () => {
        const color = createTexture("color", linearTexels, true);
        const weight = createUnreadableTexture(unreadableCauses[0][2]);
        const material = createMaterial("specular", color);
        material.metallicReflectanceTexture = weight;
        // The emissive slot is exported as stored, as in any slot.
        material.emissiveTexture = weight;
        const { gltf, specular, imageTexelsAsync } = await exportAsync();

        expect(gltf.materials![0].emissiveTexture).toBeDefined();
        expect(specular(material).weight).toBeUndefined();
        expect(await imageTexelsAsync(specular(material).color)).toEqual(encodedTexels);
    });

    it.each(unreadableSlotCases)(
        "exports the cached image file of a %s as stored in %s, shared with another slot, without reading it back or drawing it",
        async (_, __, ___, cause, slots, assign) => {
            const texture = createCachedTexture("cached");
            cause(texture);
            const readPixels = vi.spyOn(texture, "readPixels");
            const checkEngineState = watchEngineState();
            const material = createMaterial("specular", texture);
            assign(material, texture);
            material.emissiveTexture = texture;
            const { gltf, specular, imageTexelsAsync } = await exportAsync();

            expect(readPixels).not.toHaveBeenCalled();
            checkEngineState();
            // The cached image file is written once, for every slot.
            const emissiveIndex = gltf.materials![0].emissiveTexture!.index;
            const exported = specular(material);
            for (const slot of slots) {
                expect(slot === "specularColorTexture" ? exported.color : exported.weight).toBe(emissiveIndex);
            }
            expect(gltf.images).toHaveLength(1);
            expect(await imageTexelsAsync(emissiveIndex)).toEqual(Array.from(OnePixelRedPng));
        }
    );

    // A texture whose cached image file is fetched from its URL, which a NullEngine loads without reading texels back
    function createUrlTexture(name: string, slot: (material: PBRMaterial, texture: Texture) => void, materials = 1): Texture {
        const texture = new Texture(`${name}.png`, scene, { invertY: false });
        texture.gammaSpace = false;
        for (let i = 0; i < materials; i++) {
            const material = createMaterial(`specular${i}`, texture);
            slot(material, texture);
        }
        return texture;
    }

    it("fetches the cached image file of an unreadable texture once for all its materials", async () => {
        const texture = createUrlTexture("shared", specularSlots[1][1], 2);
        makeReadable(texture);
        unreadableCauses[2][2](texture);
        // Only the first fetch succeeds.
        let fetches = 0;
        const fetch = mockLoadFile(async () => {
            if (fetches++ > 0) {
                throw new Error("offline");
            }
            return OnePixelRedPng.slice().buffer;
        });
        const { gltf, specular, imageTexelsAsync } = await exportAsync();

        expect(fetch).toHaveBeenCalledTimes(1);
        const materials = scene.materials.filter((material) => material.name.startsWith("specular"));
        expect(materials.map((material) => specular(material).weight)).toEqual([0, 0]);
        expect(gltf.images).toHaveLength(1);
        expect(await imageTexelsAsync(0)).toEqual(Array.from(OnePixelRedPng));
    });

    it("exports the cached image file of the source a texture has once it is fetched, if the texture's image is replaced meanwhile", async () => {
        const texture = createUrlTexture("original", specularSlots[1][1]);
        const replacementPng = OnePixelRedPng.slice();
        // Other bytes, which the export copies without decoding them
        replacementPng[replacementPng.length - 1] ^= 0xff;
        mockLoadFile(async (url: string) => {
            if (url === "original.png") {
                // The texture's image is replaced while its original file is fetched.
                texture.updateURL("replacement.png");
                return OnePixelRedPng.slice().buffer;
            }
            return replacementPng.slice().buffer;
        });
        const { gltf, specular, imageTexelsAsync } = await exportAsync();

        expect(gltf.images).toHaveLength(1);
        expect(await imageTexelsAsync(specular(scene.materials.find((material) => material.name === "specular0")!).weight)).toEqual(Array.from(replacementPng));
    });

    // A NullEngine never marks a raw texture as ready, so the export as stored, which waits for it, would never finish.
    it.each(specularSlots.map(([slots, assign]) => [slots.join(" and "), slots, assign] as const))(
        "omits a raw texture on a NullEngine from %s, without waiting for it",
        async (_, slots, assign) => {
            const texture = new RawTexture(new Uint8Array(linearTexels), 2, 2, Constants.TEXTUREFORMAT_RGBA, scene, false);
            texture.name = "raw";
            const material = createMaterial("specular", texture);
            assign(material, texture);
            const warn = vi.spyOn(Logger, "Warn");
            try {
                const exported = await Promise.race([exportAsync(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the export did not finish")), 1000))]);

                expect(exported.gltf.images ?? []).toHaveLength(0);
                expect(exported.gltf.materials![0].extensions?.KHR_materials_specular).toEqual({ specularFactor: 0.5 });
                expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Texture "raw" is not exported, since a NullEngine cannot read it back`));
                for (const slot of slots) {
                    expect(warn).toHaveBeenCalledWith(`Material "specular" is exported without its KHR_materials_specular ${slot}, since texture "raw" is not exported.`);
                }
            } finally {
                warn.mockRestore();
            }
        }
    );

    it("does not read back the image that replaces a readable texture's image while its cached image file is fetched", async () => {
        const texture = createUrlTexture("original", specularSlots[1][1]);
        makeReadable(texture);
        const readPixels = vi.spyOn(texture, "readPixels");
        const checkEngineState = watchEngineState();
        mockLoadFile(async (url: string) => {
            if (url === "original.png") {
                // The texture's image is replaced with a compressed one while its original file is fetched, which fails.
                texture.updateURL("replacement.png");
                makeReadable(texture);
                texture.getInternalTexture()!.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
            }
            throw new Error("offline");
        });
        const warn = vi.spyOn(Logger, "Warn");
        try {
            const { specular } = await exportAsync();

            expect(readPixels).not.toHaveBeenCalled();
            checkEngineState();
            expect(specular(scene.materials.find((material) => material.name === "specular0")!).weight).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Texture "original.png" is not exported, since its compressed texels cannot be read back without drawing`));
        } finally {
            warn.mockRestore();
        }
    });

    it("omits a texture whose image is replaced each time it is checked, after a few checks", async () => {
        const texture = createUrlTexture("replaced0", specularSlots[1][1]);
        // The texture's image is replaced while each of its first four files is fetched, but not while a fifth one is.
        const fetch = mockLoadFile(async () => {
            if (fetch.mock.calls.length <= 4) {
                texture.updateURL(`replaced${fetch.mock.calls.length}.png`);
            }
            return OnePixelRedPng.slice().buffer;
        });
        const warn = vi.spyOn(Logger, "Warn");
        try {
            const { gltf, specular } = await exportAsync();

            // The first check, and three more, after which a fifth check would have found the image unchanged
            expect(fetch).toHaveBeenCalledTimes(4);
            expect(gltf.images ?? []).toHaveLength(0);
            expect(specular(scene.materials.find((material) => material.name === "specular0")!).weight).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(`Texture "replaced0.png" is not exported, since its image was replaced while it was exported.`);
        } finally {
            warn.mockRestore();
        }
    });

    it("encodes a texture's readback with the size of the image it read, if the image is replaced while it is read back", async () => {
        const texture = createTexture("resized", linearTexels, true);
        const material = createMaterial("specular", createTexture("color", linearTexels, true));
        material.metallicReflectanceTexture = texture;
        // A 4x4 image, which replaces the 2x2 one while its texels are read back
        const replacement = new RawTexture(new Uint8Array(64), 4, 4, Constants.TEXTUREFORMAT_RGBA, scene, false).getInternalTexture()!;
        replacement.isReady = true;
        vi.spyOn(replacement, "getEngine").mockReturnValue({} as ReturnType<InternalTexture["getEngine"]>);
        let releaseRead!: () => void;
        const readHeld = new Promise<void>((resolve) => (releaseRead = resolve));
        const readPixels = vi.spyOn(texture, "readPixels").mockImplementation(async () => {
            // The texels of the image the texture has when they are read
            const { width, height } = texture.getSize();
            const texels = new Uint8Array(width * height * 4).fill(width);
            if (readPixels.mock.calls.length === 1) {
                await readHeld;
            }
            return texels;
        });
        const encode = vi.mocked(EncodeImageAsync);
        encode.mockClear();
        const exported = exportAsync();
        await vi.waitFor(() => expect(readPixels).toHaveBeenCalled());
        texture._texture = replacement;
        releaseRead();
        const { specular, imageTexelsAsync } = await exported;

        for (const [pixels, width, height] of encode.mock.calls) {
            expect(pixels.byteLength).toBe(width * height * 4);
        }
        // The replacement's texels, read once its image replaced the original one
        expect(await imageTexelsAsync(specular(material).weight)).toEqual(Array.from(new Uint8Array(64).fill(4)));
    });

    it("exports a KTX2 image file that materials share once, as one texture", async () => {
        const texture = new Texture("basis.ktx2", scene, { invertY: false });
        texture.gammaSpace = false;
        // The file's bytes, which the export copies without decoding them
        texture.getInternalTexture()!._buffer = OnePixelRedPng;
        (texture as any)._mimeType = "image/ktx2";
        makeReadable(texture);
        texture.getInternalTexture()!.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
        for (const name of ["first", "second"]) {
            const material = createMaterial(name, texture);
            specularSlots[1][1](material, texture);
        }
        const { gltf, specular } = await exportAsync();

        // KHR_texture_basisu moves the image of the texture into the extension.
        expect(gltf.textures).toEqual([{ sampler: 0, extensions: { KHR_texture_basisu: { source: 0 } } }]);
        expect(scene.materials.filter((material) => material instanceof PBRMaterial).map((material) => specular(material).weight)).toEqual([0, 0]);
    });

    it("reads back an RGB float texture on Babylon Native, which has no WebGL context", async () => {
        const texture = createFloatTexture("nativeRgb", Constants.TEXTUREFORMAT_RGB, true, { version: 2 });
        // Native stores an RGB float texture as RGBA, and reads it back so.
        const readPixels = vi.spyOn(texture, "readPixels").mockImplementation(async () => new Float32Array(16).fill(0.5));

        expect(GetUnreadableTexelsReason(texture)).toBeNull();
        expect(Array.from((await ReadTexelsAsSRGBAsync(texture)).texels)).toEqual([188, 188, 188, 128, 188, 188, 188, 128, 188, 188, 188, 128, 188, 188, 188, 128]);
        expect(readPixels).toHaveBeenCalledTimes(1);
    });

    it("reads back directly a packed R11F_G11F_B10F float texture on WebGL 2, when it can render to it", async () => {
        const texture = createFloatTexture("rg11b10", Constants.TEXTUREFORMAT_RGB, true);
        texture.getInternalTexture()!.type = Constants.TEXTURETYPE_UNSIGNED_INT_10F_11F_11F_REV;
        // WebGL reads it back as RGBA floats.
        const readPixels = vi.spyOn(texture, "readPixels").mockImplementation(async () => new Float32Array(16).fill(0.5));

        expect(GetUnreadableTexelsReason(texture)).toBeNull();
        expect(Array.from((await ReadTexelsAsSRGBAsync(texture)).texels)).toEqual([188, 188, 188, 128, 188, 188, 188, 128, 188, 188, 188, 128, 188, 188, 188, 128]);
        expect(readPixels).toHaveBeenCalledTimes(1);
        // Without rg11b10ufColorRenderable, WebGL cannot render to it, so it is not read back directly.
        mockFloatRender(texture, false);
        expect(GetUnreadableTexelsReason(texture)).toBe("its float texels cannot be read back on this engine");
    });

    it("reads back a raw texture whose compressed texels WebGL replaced with uncompressed ones", () => {
        const texture = createTexture("decompressed", linearTexels, true);
        uploadOnWebGL(texture, (webGLEngine, internal) => {
            webGLEngine.updateRawTexture(
                internal,
                new Uint8Array(16),
                Constants.TEXTUREFORMAT_RGBA,
                false,
                "COMPRESSED_RGBA_S3TC_DXT5_EXT",
                Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false
            );
            webGLEngine.updateRawTexture(internal, new Uint8Array(64), Constants.TEXTUREFORMAT_RGBA, false);
        });

        expect(GetUnreadableTexelsReason(texture)).toBeNull();
    });

    it("expands a single-channel float readback to RGBA before encoding it", async () => {
        // WebGPU reads an R32Float texture back as one float per texel.
        const texture = createFloatTexture("red", Constants.TEXTUREFORMAT_R, true, { isWebGPU: true });
        const readPixels = vi.spyOn(texture, "readPixels").mockImplementation(async () => new Float32Array(4).fill(0.002));

        // Encoded as a float, a linear 0.002 is sRGB byte 7; quantized first to byte 1, it would be 13.
        expect(Array.from((await ReadTexelsAsSRGBAsync(texture)).texels)).toEqual([7, 0, 0, 255, 7, 0, 0, 255, 7, 0, 0, 255, 7, 0, 0, 255]);
        expect(readPixels).toHaveBeenCalledTimes(1);
    });

    it("resolves no root index for an object that is not an exported texture, without throwing", () => {
        const exporter = new GLTFExporter(scene);
        for (const entity of [{}, new TransformNode("node", scene)]) {
            for (const collection of ["textures", "images", "samplers"] as const) {
                expect(exporter._getRootIndex(collection, entity)).toBeUndefined();
            }
        }
    });

    it("treats gamma-space, sRGB-buffer and sRGB-format textures as storing sRGB", () => {
        const texture = new RawTexture(new Uint8Array(16), 2, 2, Constants.TEXTUREFORMAT_RGBA, scene);
        texture.gammaSpace = false;
        expect(StoresSRGB(texture)).toBe(false);
        const internal = texture.getInternalTexture()!;
        for (const format of [Constants.TEXTUREFORMAT_COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT, Constants.TEXTUREFORMAT_COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR]) {
            internal.format = format;
            expect(StoresSRGB(texture)).toBe(true);
        }
        internal.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
        expect(StoresSRGB(texture)).toBe(false);
        internal._useSRGBBuffer = true;
        expect(StoresSRGB(texture)).toBe(true);
        internal._useSRGBBuffer = false;
        texture.gammaSpace = true;
        expect(StoresSRGB(texture)).toBe(true);
    });

    it("exports a texture in an sRGB format as stored, without reading it back", async () => {
        const texture = createCachedTexture("srgbFormat");
        texture.getInternalTexture()!.format = Constants.TEXTUREFORMAT_COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT;
        const readPixels = vi.spyOn(texture, "readPixels");
        const material = createMaterial("specular", texture);
        const { specular, imageTexelsAsync } = await exportAsync();

        expect(readPixels).not.toHaveBeenCalled();
        expect(await imageTexelsAsync(specular(material).color)).toEqual(Array.from(OnePixelRedPng));
    });

    it("exports a linear texture as stored, with a warning, when it cannot be read back", async () => {
        const texture = createCachedTexture("unreadable");
        vi.spyOn(texture, "readPixels").mockImplementation(async () => {
            throw new Error("no readback");
        });
        const warn = vi.spyOn(Logger, "Warn");
        const material = createMaterial("specular", texture);
        try {
            const { specular, imageTexelsAsync } = await exportAsync();

            expect(await imageTexelsAsync(specular(material).color)).toEqual(Array.from(OnePixelRedPng));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Texture "unreadable.png" stores linear RGB`));
        } finally {
            warn.mockRestore();
        }
    });

    it("exports a linear texture as stored, with a warning, when its image cannot be encoded", async () => {
        const texture = createCachedTexture("unencodable");
        const readPixels = vi.spyOn(texture, "readPixels").mockImplementation(async () => {
            const { width, height } = texture.getSize();
            return new Uint8Array(width * height * 4);
        });
        vi.mocked(EncodeImageAsync).mockRejectedValueOnce(new Error("no encoder"));
        const warn = vi.spyOn(Logger, "Warn");
        const material = createMaterial("specular", texture);
        try {
            const { specular, imageTexelsAsync } = await exportAsync();

            expect(readPixels).toHaveBeenCalled();
            expect(await imageTexelsAsync(specular(material).color)).toEqual(Array.from(OnePixelRedPng));
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("no encoder"));
        } finally {
            warn.mockRestore();
        }
    });

    it("swaps the red and blue of a BGRA texture that WebGPU reads back in storage order", async () => {
        const texture = createTexture("bgra", linearTexels, true);
        texture.getInternalTexture()!.format = Constants.TEXTUREFORMAT_BGRA;
        const engine = vi.spyOn(texture.getInternalTexture()!, "getEngine");
        // Each texel read back as blue, green, red, alpha
        const swapped = linearTexels.map((_, i) => linearTexels[i % 4 === 3 || i % 4 === 1 ? i : i ^ 2]);
        vi.spyOn(texture, "readPixels").mockImplementation(async () => new Uint8Array(swapped));

        engine.mockReturnValue({ isWebGPU: true } as ReturnType<InternalTexture["getEngine"]>);
        expect(Array.from((await ReadTexelsAsSRGBAsync(texture)).texels)).toEqual(encodedTexels);
        // Other engines read BGRA textures back as RGBA.
        engine.mockReturnValue({ isWebGPU: false } as ReturnType<InternalTexture["getEngine"]>);
        expect(Array.from((await ReadTexelsAsSRGBAsync(texture)).texels)).toEqual(Array.from(EncodeLinearRGBAsSRGB(new Uint8Array(swapped))));
    });

    it("reads a BGRA texture that WebGPU reads back in storage order in RGBA order for a bake, as stored", async () => {
        // A weight map read from red, whose bake copies its red into every channel.
        const texture = createTexture("bgra", linearTexels, false);
        const internal = texture.getInternalTexture()!;
        internal.format = Constants.TEXTUREFORMAT_BGRA;
        vi.spyOn(internal, "getEngine").mockReturnValue({ isWebGPU: true } as ReturnType<InternalTexture["getEngine"]>);
        // Each texel read back as blue, green, red, alpha
        const swapped = linearTexels.map((_, i) => linearTexels[i % 4 === 3 || i % 4 === 1 ? i : i ^ 2]);
        vi.spyOn(texture, "readPixels").mockImplementation(async () => new Uint8Array(swapped));
        const exporter = new GLTFExporter(scene);
        try {
            const { texels } = await exporter._materialExporter._readTexelsAsync(texture, internal, false, scene);
            expect(Array.from(texels)).toEqual(linearTexels);
        } finally {
            exporter.dispose();
        }
    });

    it("decides the encoding once the texture has loaded, and finds the export it recorded", async () => {
        // A loader can set the color space once the texture loads, as KTX2 does from its metadata.
        const texture = createTexture("loading", linearTexels, false);
        const internal = texture.getInternalTexture()!;
        internal.isReady = false;
        const material = createMaterial("specular", texture);
        const exported = exportAsync();
        setTimeout(() => {
            texture.gammaSpace = false;
            internal.isReady = true;
            texture.onLoadObservable.notifyObservers(texture);
        });
        const { specular, imageTexelsAsync } = await exported;

        expect(await imageTexelsAsync(specular(material).color)).toEqual(encodedTexels);
    });

    it("exports the cached image file of a specular weight texture without waiting for its WebGL load", async () => {
        const material = createMaterial("specular", createTexture("color", linearTexels, true));
        const weight = createCachedTexture("weight");
        // The NullEngine finishes its load of the texture, which would also end the wait for the WebGL one.
        await new Promise<void>((resolve) => weight.onLoadObservable.addOnce(() => resolve()));
        let loading!: InternalTexture;
        // The texture's WebGL load is held until the export has finished, or has waited a while for it.
        uploadOnWebGL(weight, (_, internal) => {
            internal.isReady = false;
            loading = internal;
        });
        material.metallicReflectanceTexture = weight;
        const exported = exportAsync();
        const finishedWhileLoading = await Promise.race([exported.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))]);
        loading.isReady = true;
        weight.onLoadObservable.notifyObservers(weight);
        const { gltf, specular, imageTexelsAsync } = await exported;

        expect(finishedWhileLoading).toBe(true);
        expect(gltf.images).toHaveLength(2);
        expect(await imageTexelsAsync(specular(material).weight)).toEqual(Array.from(OnePixelRedPng));
    });

    it("exports the original KTX2 file of a specular weight texture that falls back to it from a missing KTX variant during the export", async () => {
        const material = createMaterial("specular", createTexture("color", linearTexels, true));
        const weight = new Texture("weight.png", scene, { invertY: false });
        weight.name = "weight";
        weight.gammaSpace = false;
        // The NullEngine finishes its load of the texture, which would also end the wait for the fallback.
        await new Promise<void>((resolve) => weight.onLoadObservable.addOnce(() => resolve()));
        makeReadable(weight);
        // The engine loads the KTX variant it selected, which is missing, into the texture's internal texture.
        const internal = weight.getInternalTexture()!;
        internal.url = "weight-astc.ktx";
        internal._buffer = null;
        internal.isReady = false;
        material.metallicReflectanceTexture = weight;
        // The file's bytes, which the export copies without decoding them
        const ktx2 = OnePixelRedPng.slice();
        const fetch = mockLoadFile(async (url: string) => {
            if (url === "weight.ktx2") {
                return ktx2.slice().buffer;
            }
            throw new Error("not found");
        });
        const exported = exportAsync();
        // The export looks the variant's file up before the engine falls back to the original KTX2 URL, which it loads into the
        // same internal texture.
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith("weight-astc.ktx"));
        internal.url = "weight.ktx2";
        internal.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
        internal.isReady = true;
        weight.onLoadObservable.notifyObservers(weight);
        const { gltf, files, specular } = await exported;

        expect(specular(material).weight).toBeDefined();
        const source = (gltf.textures![specular(material).weight!].extensions?.KHR_texture_basisu as { source: number }).source;
        const image = gltf.images![source];
        expect(image.uri).toBe("weight.ktx2");
        expect(Array.from(new Uint8Array(await (files[image.uri!] as Blob).arrayBuffer()))).toEqual(Array.from(ktx2));
    });

    // A material whose emissive slot and specular weight share a DXT5 texture on WebGL, whose source alpha is nonzero. The texture
    // was loaded from the URL of a KTX1 file, which glTF cannot store and which it does not keep, so the export loads the file to
    // look it up, and the emissive slot draws the texture into an RGBA image.
    function createSharedDXT5Material(): { material: PBRMaterial; webGLEngine: Engine; fetch: MockInstance<LoadFile["LoadFileAsync"]> } {
        const material = createMaterial("specular", createTexture("color", linearTexels, true));
        const shared = new Texture("shared.ktx", scene, { invertY: false });
        shared.name = "shared";
        shared.gammaSpace = false;
        shared.getInternalTexture()!._buffer = null;
        const fetch = mockLoadFile(async () => new Uint8Array(16).buffer);
        let webGLEngine!: Engine;
        // Uploaded as the KTX loader uploads it, with one DXT5 block whose first alpha endpoint, which every texel uses, is 200
        uploadOnWebGL(shared, (engine, internal) => {
            webGLEngine = engine;
            internal.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
            const block = new Uint8Array(16);
            block[0] = 200;
            engine._uploadCompressedDataToTextureDirectly(internal, internal.format, 4, 4, block);
        });
        material.emissiveTexture = shared;
        material.metallicReflectanceTexture = shared;
        return { material, webGLEngine, fetch };
    }

    it("reuses the image that the emissive slot drew from a shared DXT5 texture for the specular weight, with its alpha", async () => {
        const { material, fetch } = createSharedDXT5Material();
        // The RGBA texels the draw reads, whose alpha differs from texel to texel
        const drawn = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
        const draw = vi.mocked(GetTextureDataAsync);
        draw.mockClear();
        draw.mockImplementationOnce(async () => new Uint8Array(drawn));
        const warn = vi.spyOn(Logger, "Warn");
        try {
            const { gltf, specular, imageTexelsAsync } = await exportAsync();

            // The file is looked up once, and the texture is drawn once, for the emissive slot, whose image the weight shares.
            expect(fetch).toHaveBeenCalledTimes(1);
            expect(fetch).toHaveBeenCalledWith("shared.ktx");
            expect(draw).toHaveBeenCalledTimes(1);
            expect(specular(material).weight).toBe(gltf.materials![0].emissiveTexture!.index);
            expect(gltf.images).toHaveLength(2);
            const texels = await imageTexelsAsync(specular(material).weight);
            expect(texels.filter((_, i) => i % 4 === 3)).toEqual([40, 80, 120, 160]);
            expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("is not exported"));
        } finally {
            warn.mockRestore();
        }
    });

    it("omits the specular weight of a shared DXT5 texture that the emissive slot drew on WebGL with color writes disabled", async () => {
        const { material, webGLEngine } = createSharedDXT5Material();
        webGLEngine.setColorWrite(false);
        // The draw writes no channel, so the readback still returns RGBA texels, but not the source's alpha.
        const draw = vi.mocked(GetTextureDataAsync);
        draw.mockClear();
        draw.mockImplementationOnce(async () => new Uint8Array(16));
        const warn = vi.spyOn(Logger, "Warn");
        try {
            const { gltf, specular } = await exportAsync();

            // The emissive slot keeps its image, and the texture is not drawn again for the weight.
            expect(draw).toHaveBeenCalledTimes(1);
            expect(gltf.materials![0].emissiveTexture).toBeDefined();
            expect(specular(material).weight).toBeUndefined();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Texture "shared" is not exported`));
        } finally {
            warn.mockRestore();
        }
    });

    // A linear DXT5 texture on WebGL, loaded from the URL of a KTX2 file, which it does not keep. The first request for the file
    // fails, and later ones return its bytes, which the export copies without decoding them.
    function createKTX2TextureWithFailedRequest() {
        const texture = new Texture("shared.ktx2", scene, { invertY: false });
        texture.name = "shared";
        texture.gammaSpace = false;
        texture.getInternalTexture()!._buffer = null;
        uploadOnWebGL(texture, (engine, internal) => {
            internal.format = Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5;
            engine._uploadCompressedDataToTextureDirectly(internal, internal.format, 4, 4, new Uint8Array(16));
        });
        const ktx2 = OnePixelRedPng.slice();
        const fetch = mockLoadFile(async () => {
            if (fetch.mock.calls.length === 1) {
                throw new Error("request failed");
            }
            return ktx2.slice().buffer;
        });
        return { texture, ktx2, fetch };
    }

    async function ktx2ImageBytesAsync({ gltf, files }: Awaited<ReturnType<typeof exportAsync>>, textureIndex: number, name = "shared") {
        const image = gltf.images![(gltf.textures![textureIndex].extensions?.KHR_texture_basisu as { source: number }).source];
        expect(image.uri).toBe(`${name}.ktx2`);
        return Array.from(new Uint8Array(await (files[image.uri!] as Blob).arrayBuffer()));
    }

    it("requests the KTX2 file of a compressed texture again for the specular color when the emissive slot's request for it failed", async () => {
        const { texture, ktx2, fetch } = createKTX2TextureWithFailedRequest();
        const material = createMaterial("specular", texture);
        material.emissiveTexture = texture;
        // The emissive slot draws the texture instead.
        const draw = vi.mocked(GetTextureDataAsync);
        draw.mockClear();
        draw.mockImplementationOnce(async () => new Uint8Array(64));
        const exported = await exportAsync();

        expect(draw).toHaveBeenCalledTimes(1);
        expect(exported.gltf.materials![0].emissiveTexture).toBeDefined();
        // The specular color requests the file again, and exports it.
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(exported.specular(material).color).toBeDefined();
        expect(await ktx2ImageBytesAsync(exported, exported.specular(material).color!)).toEqual(Array.from(ktx2));
    });

    it("requests the KTX2 file of a compressed texture again for another material's specular color when the request for it failed", async () => {
        const { texture, ktx2, fetch } = createKTX2TextureWithFailedRequest();
        createMaterial("first", texture);
        const second = createMaterial("second", texture);
        const exported = await exportAsync();

        expect(fetch).toHaveBeenCalledTimes(2);
        expect(exported.specular(second).color).toBeDefined();
        expect(await ktx2ImageBytesAsync(exported, exported.specular(second).color!)).toEqual(Array.from(ktx2));
    });

    // Another texture of the internal texture of the given one, which asks for the given MIME type, if any
    function shareInternalTexture(texture: Texture, name: string, mimeType?: string): Texture {
        const internal = texture.getInternalTexture()!;
        internal.incrementReferences();
        const wrapper = new Texture(null, scene, { invertY: false });
        wrapper._texture = internal;
        wrapper.name = name;
        wrapper.gammaSpace = texture.gammaSpace;
        if (mimeType) {
            (wrapper as any)._mimeType = mimeType;
        }
        return wrapper;
    }

    it("requests the KTX2 file of a compressed texture again for the export as stored of another texture of it when the request for it failed", async () => {
        const { texture, ktx2, fetch } = createKTX2TextureWithFailedRequest();
        const first = new PBRMaterial("first", scene);
        first.emissiveTexture = texture;
        CreateBox("first", { size: 1 }, scene).material = first;
        const second = new PBRMaterial("second", scene);
        second.emissiveTexture = shareInternalTexture(texture, "other");
        CreateBox("second", { size: 1 }, scene).material = second;
        // The first export as stored draws the texture instead.
        const draw = vi.mocked(GetTextureDataAsync);
        draw.mockClear();
        draw.mockImplementationOnce(async () => new Uint8Array(64));
        const exported = await exportAsync();

        expect(draw).toHaveBeenCalledTimes(1);
        expect(exported.gltf.materials![0].emissiveTexture).toBeDefined();
        // The second requests the file again, and exports it.
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(await ktx2ImageBytesAsync(exported, exported.gltf.materials![1].emissiveTexture!.index, "other")).toEqual(Array.from(ktx2));
    });

    it("requests the KTX2 file of a compressed texture that materials share only twice when every request for it fails", async () => {
        const { texture, fetch } = createKTX2TextureWithFailedRequest();
        fetch.mockImplementation(async () => {
            throw new Error("request failed");
        });
        // Textures of the same internal texture share the requests for its file, whatever MIME type they ask for.
        const textures = [texture, shareInternalTexture(texture, "ktx2", "image/ktx2"), shareInternalTexture(texture, "any")];
        const materials = ["first", "second", "third", "fourth", "fifth", "sixth"].map((name, index) => createMaterial(name, textures[index % textures.length]));
        const { specular } = await exportAsync();

        // The failed request is retried once, and the second failure is kept as a miss.
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(materials.map((material) => specular(material).color)).toEqual(materials.map(() => undefined));
    });

    it("shares one request for an image file between concurrent lookups that ask for different MIME types, each checking the bytes", async () => {
        const texture = new Texture("shared.ktx2", scene, { invertY: false });
        texture.getInternalTexture()!._buffer = null;
        const ktx2 = shareInternalTexture(texture, "ktx2", "image/ktx2");
        const png = shareInternalTexture(texture, "png", "image/png");
        let respond!: (data: ArrayBuffer) => void;
        const fetch = mockLoadFile(async () => await new Promise<ArrayBuffer>((resolve) => (respond = resolve)));
        const exporter = new GLTFExporter(scene);
        try {
            const signal = new AbortController().signal;
            const checks = [ktx2, png].map(async (wrapper) => await exporter._materialExporter._canWriteImageWithoutReadbackAsync(wrapper, signal));
            await new Promise((resolve) => setTimeout(resolve, 0));
            // Both lookups wait for the same request.
            expect(fetch).toHaveBeenCalledTimes(1);
            respond(OnePixelRedPng.slice().buffer);

            // Only the lookup that asks for the type of the file takes its bytes.
            expect(await Promise.all(checks)).toEqual([true, false]);
            expect(fetch).toHaveBeenCalledTimes(1);
        } finally {
            exporter.dispose();
        }
    });

    it("reads the cached image file of a texture again for another material's specular color when reading it failed", async () => {
        const texture = new Texture("blob.png", scene, { invertY: false });
        texture.name = "blob";
        texture.gammaSpace = false;
        const blob = new Blob([OnePixelRedPng.slice()], { type: "image/png" });
        const read = vi.spyOn(blob, "arrayBuffer");
        read.mockRejectedValueOnce(new Error("read failed"));
        texture.getInternalTexture()!._buffer = blob;
        const materials = ["first", "second"].map((name) => createMaterial(name, texture));
        const { specular, imageTexelsAsync } = await exportAsync();

        // The failed read is tried again once, and the second material's specular color is the file.
        expect(read).toHaveBeenCalledTimes(2);
        expect(specular(materials[1]).color).toBeDefined();
        expect(await imageTexelsAsync(specular(materials[1]).color)).toEqual(Array.from(OnePixelRedPng));
    });

    // The materials' specular colors use internal textures of the same KTX2 file: four distinct ones, or two that alternate.
    it.each([
        ["distinct internal textures", [0, 1, 2, 3]],
        ["internal textures that alternate", [0, 1, 0, 0]],
    ])("requests an image file again after a failure that follows a successful retry, for %s", async (_, uses) => {
        const textures = [0, 1, 2, 3].map(() => createKTX2TextureWithFailedRequest());
        const { ktx2, fetch } = textures[0];
        // The requests for the file fail and succeed in turn.
        fetch.mockImplementation(async () => {
            if (fetch.mock.calls.length % 2 === 1) {
                throw new Error("request failed");
            }
            return ktx2.slice().buffer;
        });
        const materials = uses.map((use, index) => createMaterial(`material${index}`, textures[use].texture));
        const exported = await exportAsync();

        // The failures count by URL, which a success clears, so the third request failing is a first failure, which the fourth retries.
        expect(fetch).toHaveBeenCalledTimes(4);
        for (const material of [materials[1], materials[3]]) {
            const textureIndex = exported.specular(material).color!;
            const image = exported.gltf.images![(exported.gltf.textures![textureIndex].extensions?.KHR_texture_basisu as { source: number }).source];
            expect(Array.from(new Uint8Array(await (exported.files[image.uri!] as Blob).arrayBuffer()))).toEqual(Array.from(ktx2));
        }
    });

    it("reads the cached image file of a texture again after a failure that follows a successful retry", async () => {
        const texture = new Texture("blob.png", scene, { invertY: false });
        const blob = new Blob([OnePixelRedPng.slice()], { type: "image/png" });
        const arrayBuffer = blob.arrayBuffer;
        // The reads of the file fail and succeed in turn.
        const read = vi.spyOn(blob, "arrayBuffer").mockImplementation(async () => {
            if (read.mock.calls.length % 2 === 1) {
                throw new Error("read failed");
            }
            return await arrayBuffer.call(blob);
        });
        texture.getInternalTexture()!._buffer = blob;
        const exporter = new GLTFExporter(scene);
        try {
            const materialExporter = exporter._materialExporter as unknown as {
                _lookUpCachedImageAsync(texture: Texture, internalTexture: InternalTexture, requestedMimeType: string, take: boolean): Promise<unknown>;
            };
            const results = [];
            // Each lookup is taken, so the next one reads the file again.
            for (let i = 0; i < 4; i++) {
                results.push(await materialExporter._lookUpCachedImageAsync(texture, texture.getInternalTexture()!, "none", true));
            }

            // A failure after a successful retry is a first failure again, which the exporter reads back for, and the next lookup retries.
            expect(read).toHaveBeenCalledTimes(4);
            expect(results.map((result) => (result === undefined ? "failed" : result === null ? "none" : "bytes"))).toEqual(["failed", "bytes", "failed", "bytes"]);
        } finally {
            exporter.dispose();
        }
    });

    it("keeps no request for an image file that stays unreachable", async () => {
        const { texture, fetch } = createKTX2TextureWithFailedRequest();
        fetch.mockImplementation(async () => {
            throw new Error("request failed");
        });
        ["first", "second", "third"].forEach((name) => createMaterial(name, texture));
        const exporter = new GLTFExporter(scene);
        try {
            await exporter.generateGLTFAsync("test");
            expect(fetch).toHaveBeenCalledTimes(2);
            // The second failure is kept as a miss of the URL, not as the rejected request, which holds the response.
            const requests = (exporter._materialExporter as unknown as { _imageFileRequests: Map<string, unknown> })._imageFileRequests;
            expect(requests.size).toBe(0);
        } finally {
            exporter.dispose();
        }
    });
});
