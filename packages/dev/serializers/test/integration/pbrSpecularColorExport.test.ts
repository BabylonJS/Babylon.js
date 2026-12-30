import { test, expect, Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateCreateScene, evaluateInitEngine, getGlobalConfig, logPageErrors } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "../../../../tools/tests/test/playwright/publishedBuild.utils";

// The page (empty.html) exposes the full Babylon bundle, so both the glTF serializer (GLTF2Export)
// and the glTF loader (SceneLoader + gltf plugin) are available for an export -> re-import round-trip.
declare const BABYLON: typeof import("core/index") & typeof import("serializers/index") & typeof import("loaders/index");

interface Window {
    BABYLON: typeof BABYLON;
    scene: InstanceType<typeof BABYLON.Scene> | null;
}
declare const window: Window & typeof globalThis;

const debug = process.env.DEBUG === "true";
let page: Page;

// How the reflectance texture (the glTF specular color texture) of the exported PBR material is assigned:
// - linear: a raw texture that stores linear RGB;
// - linearFloat: a raw float texture that stores linear RGB;
// - linearPng: a texture loaded from a PNG file that stores linear RGB, so its cached file bytes are not sRGB;
// - gamma: a raw texture in gamma space;
// - gltf: a texture loaded from a PNG file in a hardware sRGB buffer, as the glTF loader loads a color map;
// - linearShared: a raw texture that stores linear RGB, which is also the metallic reflectance texture (the glTF
//   specular texture), as the glTF loader assigns a packed specular texture.
type Variant = "linear" | "linearFloat" | "linearPng" | "gamma" | "gltf" | "linearShared";

// RGBA texels of a 2x2 reflectance texture. Alpha differs in every texel, so a changed specular weight shows.
const ColorTexels = [
    [200, 128, 50, 224],
    [50, 200, 100, 128],
    [100, 50, 230, 255],
    [250, 250, 20, 176],
];

const channel = (texels: number[][], index: number) => texels.map((texel) => texel[index]);
// The linear RGB of texels as the renderer reads them, from sRGB or linear bytes.
const linearRgb = (texels: number[][], srgb: boolean) =>
    texels.map((texel) => texel.slice(0, 3).map((byte) => (srgb ? (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4) : byte / 255)));

test.describe("PBR KHR_materials_specular color texture glTF round-trip", () => {
    test.beforeAll(async ({ browser }) => {
        page = await browser.newPage();
        await page.goto(getGlobalConfig().baseUrl + `/empty.html`, { waitUntil: "load", timeout: 0 });
        await page.waitForSelector("#babylon-canvas", { timeout: 20000 });
        await page.waitForFunction(() => window.BABYLON);
        page.setDefaultTimeout(0);
        await logPageErrors(page, debug);
    });
    test.setTimeout(debug ? 1000000 : 30000);

    test.beforeEach(async () => {
        await page.goto(getGlobalConfig().baseUrl + `/empty.html`, { waitUntil: "load", timeout: 0 });
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
        await page.evaluate(evaluateInitEngine, {});
        await page.evaluate(evaluateCreateScene);
    });

    test.afterEach(async () => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test.afterAll(async () => {
        await page.close();
    });

    const roundTripAsync = async (variant: Variant) =>
        await page.evaluate(
            async ({ variant, colorTexels }) => {
                type PBRMaterial = InstanceType<typeof BABYLON.PBRMaterial>;
                type BaseTexture = InstanceType<typeof BABYLON.BaseTexture>;
                type Scene = InstanceType<typeof BABYLON.Scene>;
                const scene = window.scene!;
                const RGBA = BABYLON.Constants.TEXTUREFORMAT_RGBA;
                // Not the default bilinear filtering, so the export must carry the filtering over.
                const TRILINEAR = BABYLON.Texture.TRILINEAR_SAMPLINGMODE;
                const createTexture = (name: string, texels: number[][], linear: boolean, float: boolean) => {
                    const data = float ? new Float32Array(texels.flat().map((byte) => byte / 255)) : new Uint8Array(texels.flat());
                    const type = float ? BABYLON.Constants.TEXTURETYPE_FLOAT : BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE;
                    const texture = new BABYLON.RawTexture(data, 2, 2, RGBA, scene, false, false, TRILINEAR, type);
                    texture.name = name;
                    texture.gammaSpace = !linear;
                    return texture;
                };

                // A PNG file with the given texels and a text chunk that no encoder writes, so an exported image that
                // matches it byte for byte was not re-encoded.
                const crcTable = Array.from({ length: 256 }, (_, n) => {
                    let c = n;
                    for (let k = 0; k < 8; k++) {
                        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
                    }
                    return c >>> 0;
                });
                const crc32 = (bytes: Uint8Array) => {
                    let c = 0xffffffff;
                    for (const byte of bytes) {
                        c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
                    }
                    return (c ^ 0xffffffff) >>> 0;
                };
                const chunk = (type: string, data: Uint8Array) => {
                    const bytes = new Uint8Array(12 + data.length);
                    const view = new DataView(bytes.buffer);
                    view.setUint32(0, data.length);
                    bytes.set(new TextEncoder().encode(type), 4);
                    bytes.set(data, 8);
                    view.setUint32(8 + data.length, crc32(bytes.subarray(4, 8 + data.length)));
                    return bytes;
                };
                const createPngAsync = async (texels: number[][]) => {
                    const header = new Uint8Array(13);
                    new DataView(header.buffer).setUint32(0, 2);
                    new DataView(header.buffer).setUint32(4, 2);
                    header.set([8, 6, 0, 0, 0], 8); // 8 bits per channel, RGBA
                    // Each row starts with filter type 0 (none).
                    const rows = new Uint8Array([0, ...texels[0], ...texels[1], 0, ...texels[2], ...texels[3]]);
                    const compressed = new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
                    const parts = [
                        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
                        chunk("IHDR", header),
                        chunk("tEXt", new TextEncoder().encode("Comment\0specular color fixture")),
                        chunk("IDAT", compressed),
                        chunk("IEND", new Uint8Array(0)),
                    ];
                    return new Uint8Array(await new Blob(parts).arrayBuffer());
                };
                // A texture loaded from the bytes of a PNG file as the glTF loader loads one: a color map in a hardware
                // sRGB buffer, or else a texture that stores linear values.
                const loadTextureAsync = async (name: string, bytes: Uint8Array, srgb: boolean) => {
                    const texture = new BABYLON.Texture(`data:${name}`, scene, {
                        noMipmap: true,
                        invertY: false,
                        samplingMode: TRILINEAR,
                        buffer: bytes,
                        mimeType: "image/png",
                        useSRGBBuffer: srgb,
                    });
                    texture.name = name;
                    texture.gammaSpace = srgb;
                    await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([texture], resolve));
                    return texture;
                };

                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.PBRMaterial("specularColor", scene);
                mat.metallic = 0;
                mat.roughness = 0.5;
                mat.metallicF0Factor = 0.5;
                box.material = mat;

                const colorPng = variant === "gltf" || variant === "linearPng" ? await createPngAsync(colorTexels) : null;
                const color = colorPng
                    ? await loadTextureAsync("color", colorPng, variant === "gltf")
                    : createTexture("color", colorTexels, variant !== "gamma", variant === "linearFloat");
                mat.reflectanceTexture = color;
                if (variant === "linearShared") {
                    mat.metallicReflectanceTexture = color;
                    mat.useOnlyMetallicFromMetallicReflectanceTexture = true;
                }

                const readTexelsAsync = async (texture: BaseTexture) => {
                    const pixels = (await texture.readPixels()) as Uint8Array;
                    return [0, 1, 2, 3].map((i) => Array.from(pixels.slice(i * 4, i * 4 + 4)));
                };
                // The linear RGB of the specular color as the renderer reads it: decoded from sRGB unless the texture stores linear values.
                const readLinearColorAsync = async (material: PBRMaterial) => {
                    const texture = material.reflectanceTexture;
                    if (!texture) {
                        return null;
                    }
                    const srgb = texture.gammaSpace || !!texture.getInternalTexture()?._useSRGBBuffer;
                    const decode = (value: number) => (!srgb ? value : value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
                    return (await readTexelsAsync(texture)).map((texel) => texel.slice(0, 3).map((byte) => decode(byte / 255)));
                };
                // The specular weight texels, which the renderer reads from the alpha of the metallic reflectance texture.
                const readWeightAsync = async (material: PBRMaterial) =>
                    material.metallicReflectanceTexture ? (await readTexelsAsync(material.metallicReflectanceTexture)).map((texel) => texel[3]) : null;

                const exportGLTFAsync = async (source: Scene) => {
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(source, "rt");
                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    const specular = json.materials[0].extensions?.KHR_materials_specular ?? null;
                    // The bytes of the image a texture info references, to tell a re-encoded image from the imported one.
                    const imageBytesAsync = async (info: { index: number } | undefined) => {
                        if (!info) {
                            return null;
                        }
                        const blob = exported.files[json.images[json.textures[info.index].source].uri] as Blob;
                        return Array.from(new Uint8Array(await blob.arrayBuffer()));
                    };
                    const sampler = (info: { index: number } | undefined) => (info ? (json.samplers?.[json.textures[info.index].sampler] ?? {}) : {});
                    return {
                        specularFactor: (specular?.specularFactor ?? null) as number | null,
                        specularTexture: (specular?.specularTexture?.index ?? null) as number | null,
                        specularColorTexture: (specular?.specularColorTexture?.index ?? null) as number | null,
                        specularColorMagFilter: (sampler(specular?.specularColorTexture).magFilter ?? null) as number | null,
                        specularColorMinFilter: (sampler(specular?.specularColorTexture).minFilter ?? null) as number | null,
                        specularColorTextureBytes: await imageBytesAsync(specular?.specularColorTexture),
                        imageCount: (json.images?.length ?? 0) as number,
                        textureCount: (json.textures?.length ?? 0) as number,
                    };
                };

                const importGLBAsync = async (source: Scene) => {
                    const glb = await BABYLON.GLTF2Export.GLBAsync(source, "rt");
                    const url = URL.createObjectURL(glb.files["rt.glb"] as Blob);
                    const imported = new BABYLON.Scene(source.getEngine());
                    try {
                        await BABYLON.AppendSceneAsync(url, imported, { pluginExtension: ".glb" });
                    } finally {
                        URL.revokeObjectURL(url);
                    }
                    await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady(imported.textures, resolve));
                    const material = imported.materials.find((m) => m.getClassName() === "PBRMaterial") as PBRMaterial;
                    return { scene: imported, material };
                };

                const exported = await exportGLTFAsync(scene);
                const imported = await importGLBAsync(scene);
                // Exporting the imported material again starts from a glTF color map, which stores sRGB.
                const reexported = await exportGLTFAsync(imported.scene);
                const reimported = await importGLBAsync(imported.scene);

                return {
                    colorPng: colorPng ? Array.from(colorPng) : null,
                    sourceInSrgbBuffer: !!color.getInternalTexture()?._useSRGBBuffer,
                    sourceUnchanged: mat.reflectanceTexture === color,
                    // The filtering the texture has: a float texture is nearest filtered without float linear filtering.
                    samplingMode: color.samplingMode,
                    exported,
                    reexported,
                    importedColor: await readLinearColorAsync(imported.material),
                    importedWeight: await readWeightAsync(imported.material),
                    reimportedColor: await readLinearColorAsync(reimported.material),
                };
            },
            { variant, colorTexels: ColorTexels }
        );

    const expectTexelsClose = (actual: number[] | number[][] | null, expected: number[] | number[][], tolerance: number, message: string) => {
        expect(actual, message).not.toBeNull();
        const actualValues = actual!.flat();
        const expectedValues = expected.flat();
        expect(actualValues.length, message).toBe(expectedValues.length);
        actualValues.forEach((value, i) => expect(Math.abs(value - expectedValues[i]), `${message}: ${JSON.stringify(actual)}`).toBeLessThanOrEqual(tolerance));
    };

    // The expected color is the linear RGB the renderer reads from the source texture.
    const cases: { variant: Variant; color: number[][] }[] = [
        { variant: "linear", color: linearRgb(ColorTexels, false) },
        { variant: "linearFloat", color: linearRgb(ColorTexels, false) },
        { variant: "linearPng", color: linearRgb(ColorTexels, false) },
        { variant: "gamma", color: linearRgb(ColorTexels, true) },
        { variant: "gltf", color: linearRgb(ColorTexels, true) },
        { variant: "linearShared", color: linearRgb(ColorTexels, false) },
    ];

    for (const { variant, color } of cases) {
        test(`exports the specular color texture of a PBR material (${variant})`, async () => {
            const result = await roundTripAsync(variant);

            expect(result.sourceUnchanged, "the export leaves the material's reflectance texture alone").toBe(true);
            expect(result.exported.specularFactor).toBeCloseTo(0.5, 5);
            expect(result.exported.specularColorTexture, "the color map is exported").not.toBeNull();
            // Trilinear (LINEAR, LINEAR_MIPMAP_LINEAR), unless the texture fell back to nearest (NEAREST, NEAREST).
            const [magFilter, minFilter] = result.samplingMode === 1 ? [9728, 9728] : [9729, 9987];
            expect([1, 3], "the texture is trilinear or nearest filtered").toContain(result.samplingMode);
            expect(result.exported.specularColorMagFilter, "the color map keeps its filtering").toBe(magFilter);
            expect(result.exported.specularColorMinFilter, "the color map keeps its filtering").toBe(minFilter);
            // glTF stores the specular color as sRGB, so a color map that stores linear values is exported encoded.
            expectTexelsClose(result.importedColor, color, 0.01, "the imported linear specular color matches the source");
            expectTexelsClose(result.reimportedColor, color, 0.01, "the linear specular color survives a second round trip");
            // The imported color map stores sRGB, so a second export writes the imported image unchanged.
            expect(result.reexported.specularColorTextureBytes, "the imported color map is not re-encoded").toEqual(result.exported.specularColorTextureBytes);
            if (variant === "gltf") {
                // A color map from glTF stores sRGB bytes, so its image is exported as it was loaded.
                expect(result.sourceInSrgbBuffer, "the color map is in a hardware sRGB buffer").toBe(true);
                expect(result.exported.specularColorTextureBytes, "the color map from glTF is not re-encoded").toEqual(result.colorPng);
            }
            if (variant === "linearShared") {
                // The specular weight stays in the alpha of the encoded color texture rather than in a copy of the same image.
                expect(result.exported.specularTexture).toBe(result.exported.specularColorTexture);
                expect(result.exported.imageCount).toBe(1);
                expect(result.exported.textureCount).toBe(1);
                expectTexelsClose(result.importedWeight, channel(ColorTexels, 3), 1, "the imported specular weight matches the source");
            }
        });
    }

    test("resolves the reflectance texture to the exported glTF texture for KHR_interactivity", async () => {
        const result = await page.evaluate(async () => {
            const scene = window.scene!;
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            const mat = new BABYLON.PBRMaterial("specularColor", scene);
            mat.metallic = 0;
            mat.roughness = 0.5;
            box.material = mat;
            const color = new BABYLON.RawTexture(
                new Uint8Array([200, 128, 50, 224, 50, 200, 100, 128, 100, 50, 230, 255, 250, 250, 20, 176]),
                2,
                2,
                BABYLON.Constants.TEXTUREFORMAT_RGBA,
                scene,
                false,
                false
            );
            color.gammaSpace = false;
            mat.reflectanceTexture = color;

            const exportAsync = async () => {
                let roots: (number | null)[] = [];
                const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", {
                    khrInteractivity: {
                        required: false,
                        additionalExtensionsUsed: [],
                        additionalExtensionsRequired: [],
                        build: (context) => {
                            roots = (["textures", "images", "samplers"] as const).map((collection) => context.getRootIndex?.(collection, color) ?? null);
                            return { graphs: [{}] };
                        },
                    },
                });
                const json = JSON.parse(exported.files["rt.gltf"] as string);
                const material = json.materials[0];
                // The texture, image and sampler indices of a texture info.
                const indices = (info: { index: number } | undefined) => (info ? [info.index, json.textures[info.index].source, json.textures[info.index].sampler] : null);
                return { roots, specularColor: indices(material.extensions?.KHR_materials_specular?.specularColorTexture), emissive: indices(material.emissiveTexture) };
            };

            const reflectanceOnly = await exportAsync();
            // Also used as the emissive texture, the texture is exported as stored too.
            mat.emissiveTexture = color;
            mat.emissiveColor = BABYLON.Color3.White();
            const alsoEmissive = await exportAsync();
            return { reflectanceOnly, alsoEmissive };
        });

        expect(result.reflectanceOnly.specularColor).not.toBeNull();
        expect(result.reflectanceOnly.roots, "the texture resolves to its sRGB export").toEqual(result.reflectanceOnly.specularColor);
        expect(result.alsoEmissive.emissive).not.toBeNull();
        expect(result.alsoEmissive.specularColor![0]).not.toBe(result.alsoEmissive.emissive![0]);
        // Exported both ways, the two exports share a sampler, and the texture still resolves to its export as stored.
        expect(result.alsoEmissive.specularColor![2]).toBe(result.alsoEmissive.emissive![2]);
        expect(result.alsoEmissive.roots, "the texture resolves to its export as stored").toEqual(result.alsoEmissive.emissive);
    });

    // A DXT5 texture that is both the emissive texture and the metallic reflectance texture (the glTF specular weight, read
    // from alpha). glTF cannot store it and it has no image file, so the emissive slot reads it back by drawing it, and the
    // weight reuses that image, alpha included. The engine's color writes are:
    // - on: on throughout;
    // - offAtTheDraw: off from when the readback creates its render target, back on in a microtask, after the draw, so they
    //   are on both before and after the readback;
    // - off: off throughout;
    // - offWithScissor: off throughout, with a scissor test on the first texel.
    for (const colorWrites of ["on", "offAtTheDraw", "off", "offWithScissor"] as const) {
        test(`reuses for the specular weight the alpha the emissive slot drew from a shared DXT5 texture (color writes ${colorWrites})`, async () => {
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            const result = await page.evaluate(async (colorWrites) => {
                const scene = window.scene!;
                const engine = scene.getEngine();
                if (!engine.getCaps().s3tc) {
                    return { unsupported: true as const };
                }
                const material = new BABYLON.PBRMaterial("specular", scene);
                material.metallic = 0;
                material.roughness = 0.5;
                material.metallicF0Factor = 0.5;
                material.emissiveColor = BABYLON.Color3.White();
                BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene).material = material;
                // One DXT5 block, which every texel of the 4x4 texture takes: alpha 200, and the RGB565 color (16, 32, 8), which
                // decodes to (132, 130, 66).
                const block = new Uint8Array([200, 0, 0, 0, 0, 0, 0, 0, 0x08, 0x84, 0x08, 0x84, 0, 0, 0, 0]);
                const shared = new BABYLON.Texture(null, scene, true, false, BABYLON.Texture.NEAREST_SAMPLINGMODE);
                shared._texture = engine.createRawTexture(
                    block,
                    4,
                    4,
                    BABYLON.Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5,
                    false,
                    false,
                    BABYLON.Texture.NEAREST_SAMPLINGMODE,
                    "COMPRESSED_RGBA_S3TC_DXT5_EXT"
                );
                shared.name = "shared";
                shared.gammaSpace = false;
                material.emissiveTexture = shared;
                material.metallicReflectanceTexture = shared;

                // The readback draws into a render target of its own, which it creates right before the draw.
                const colorWritesAtTheDraws: boolean[] = [];
                scene.onNewTextureAddedObservable.add((texture) => {
                    if (!(texture instanceof BABYLON.RenderTargetTexture)) {
                        return;
                    }
                    if (colorWrites === "offAtTheDraw") {
                        engine.setColorWrite(false);
                        queueMicrotask(() => engine.setColorWrite(true));
                    }
                    colorWritesAtTheDraws.push(engine.getColorWrite());
                });
                const warnings: string[] = [];
                const warn = BABYLON.Logger.Warn;
                BABYLON.Logger.Warn = (message) => {
                    warnings.push(String(message));
                };
                const off = colorWrites === "off" || colorWrites === "offWithScissor";
                engine.setColorWrite(!off);
                if (colorWrites === "offWithScissor") {
                    engine.enableScissor(0, 0, 1, 1);
                }
                let exported: Awaited<ReturnType<typeof BABYLON.GLTF2Export.GLTFAsync>>;
                let colorWriteAfter: boolean;
                let scissorAfter: unknown;
                try {
                    exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                    colorWriteAfter = engine.getColorWrite();
                    scissorAfter = engine._scissorRectEnabled ? { ...engine._scissorRect } : null;
                } finally {
                    BABYLON.Logger.Warn = warn;
                    engine.setColorWrite(true);
                    engine.disableScissor();
                }
                const json = JSON.parse(exported.files["rt.gltf"] as string);
                const gltfMaterial = json.materials[0];
                // The texels of the image of an exported texture, alpha as stored.
                const readImageAsync = async (textureIndex: number | undefined) => {
                    if (textureIndex === undefined) {
                        return null;
                    }
                    const image = json.images[json.textures[textureIndex].source];
                    const bitmap = await createImageBitmap(exported.files[image.uri] as Blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                    const context = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d")!;
                    context.drawImage(bitmap, 0, 0);
                    const pixels = Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
                    return Array.from({ length: pixels.length / 4 }, (_, i) => pixels.slice(i * 4, i * 4 + 4));
                };
                const emissive = gltfMaterial.emissiveTexture?.index as number | undefined;
                const weight = gltfMaterial.extensions?.KHR_materials_specular?.specularTexture?.index as number | undefined;
                return {
                    unsupported: false as const,
                    colorWritesAtTheDraws,
                    colorWriteAfter,
                    scissorAfter,
                    emissive: emissive ?? null,
                    weight: weight ?? null,
                    imageCount: (json.images?.length ?? 0) as number,
                    emissiveTexels: await readImageAsync(emissive),
                    weightTexels: await readImageAsync(weight),
                    warnings,
                };
            }, colorWrites);

            // The test device supports DXT5 compression; skip rather than pass vacuously on one that does not.
            test.skip(result.unsupported, "DXT5 compressed textures are not supported");
            if (result.unsupported) {
                return;
            }
            // The texture is drawn once, for the emissive slot, with the color writes the case sets when the readback starts.
            expect(result.colorWritesAtTheDraws, "the color writes when the readback starts").toEqual([colorWrites === "on"]);
            // The export leaves the engine's color writes and scissor test as they were.
            expect(result.colorWriteAfter, "the color writes after the export").toBe(colorWrites === "on" || colorWrites === "offAtTheDraw");
            expect(result.scissorAfter, "the scissor test after the export").toEqual(colorWrites === "offWithScissor" ? { x: 0, y: 0, width: 1, height: 1 } : null);
            // The readback writes the texels whatever the engine's color writes, so the emissive image has them, and the
            // specular weight shares it, with the source alpha. The emissive slot reads the linear texture as previewed, with
            // its RGB in display gamma (2.2).
            const texels = Array.from({ length: 16 }, () => [...[132, 130, 66].map((byte) => Math.round(255 * (byte / 255) ** (1 / 2.2))), 200]);
            expect(result.emissive, "the emissive texture").not.toBeNull();
            expect(result.weight, "the specular weight shares the emissive texture").toBe(result.emissive);
            expect(result.imageCount).toBe(1);
            expect(channel(result.weightTexels!, 3), "the specular weight, in alpha").toEqual(channel(texels, 3));
            expectTexelsClose(result.emissiveTexels, texels, 2, "the texels of the emissive image");
            expect(result.warnings.filter((message) => message.includes("is not exported"))).toEqual([]);
        });
    }
});
