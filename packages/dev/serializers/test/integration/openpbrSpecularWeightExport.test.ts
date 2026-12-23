import { test, expect, Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateCreateScene, evaluateInitEngine, getGlobalConfig, logPageErrors } from "@tools/test-tools";
import { type OpenPBRMaterialLoadingAdapter } from "loaders/glTF/2.0/openpbrMaterialLoadingAdapter";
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

// How the specular weight map is assigned to the exported OpenPBR material:
// - red: a weight map assigned directly, read from red;
// - alpha: a weight map imported from glTF, read from alpha, loaded from a PNG file;
// - packed: a weight packed in the alpha of the specular color texture, loaded from the same PNG file as glTF does;
// - redWithColor and alphaWithColor: the red or alpha weight map, next to a separate specular color texture;
// - color: a specular color texture without a weight map;
// - redWithLinearColor: the red weight map, next to a specular color texture that stores linear RGB;
// - linearPacked: a weight packed in the alpha of a specular color texture that stores linear RGB.
type Variant = "red" | "alpha" | "packed" | "redWithColor" | "alphaWithColor" | "color" | "redWithLinearColor" | "linearPacked";

// RGBA texels of a 2x2 weight map. Red and alpha differ in every texel, so reading the wrong channel shows.
const WeightTexels = [
    [32, 90, 150, 224],
    [224, 60, 20, 128],
    [96, 200, 10, 255],
    [160, 40, 240, 176],
];
// RGBA texels of a 2x2 specular color texture.
const ColorTexels = [
    [200, 100, 50, 255],
    [50, 200, 100, 255],
    [100, 50, 200, 255],
    [250, 250, 20, 255],
];

// RGBA texels of a 2x2 image that replaces another, whose red differs from that of the color texels.
const ReplacementTexels = [
    [10, 240, 130, 255],
    [130, 20, 60, 255],
    [40, 90, 200, 255],
    [5, 150, 250, 255],
];
// The 5-bit red of a 2x2 RGB565 weight map, and the byte each reads back as.
const Rgb565Reds = [4, 27, 12, 20];
const Rgb565RedBytes = Rgb565Reds.map((red) => Math.round((red * 255) / 31));
// Linear RGB of a 2x2 float color texture, dark enough that quantizing them to bytes before encoding them as sRGB shows.
const DarkFloatColors = [
    [0.002, 0.0005, 0.01],
    [0.05, 0.2, 0.5],
    [0.0001, 0.003, 0.04],
    [0.7, 0.9, 1],
];

const channel = (texels: number[][], index: number) => texels.map((texel) => texel[index]);
// The linear RGB of texels as the renderer reads them, from sRGB or linear bytes.
const linearRgb = (texels: number[][], srgb: boolean) =>
    texels.map((texel) => texel.slice(0, 3).map((byte) => (srgb ? (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4) : byte / 255)));

test.describe("OpenPBR KHR_materials_specular weight map glTF round-trip", () => {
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
            async ({ variant, weightTexels, colorTexels }) => {
                type OpenPBRMaterial = InstanceType<typeof BABYLON.OpenPBRMaterial>;
                type BaseTexture = InstanceType<typeof BABYLON.BaseTexture>;
                type Scene = InstanceType<typeof BABYLON.Scene>;
                const scene = window.scene!;
                const RGBA = BABYLON.Constants.TEXTUREFORMAT_RGBA;
                // Not the nearest filtering of a merged texture, so a repacked texture must carry the filtering over.
                const BILINEAR = BABYLON.Texture.BILINEAR_SAMPLINGMODE;
                const createTexture = (name: string, texels: number[][], linear = false) => {
                    const texture = new BABYLON.RawTexture(new Uint8Array(texels.flat()), 2, 2, RGBA, scene, false, false, BILINEAR);
                    texture.name = name;
                    texture.gammaSpace = !linear;
                    return texture;
                };

                // A PNG file with the given texels and a text chunk that no encoder writes, so an exported copy that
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
                        chunk("tEXt", new TextEncoder().encode("Comment\0specular weight fixture")),
                        chunk("IDAT", compressed),
                        chunk("IEND", new Uint8Array(0)),
                    ];
                    return new Uint8Array(await new Blob(parts).arrayBuffer());
                };
                // A weight map as the glTF loader creates it, from the bytes of its image.
                const weightPng = await createPngAsync(weightTexels);
                const loadTextureAsync = async (name: string, bytes: Uint8Array) => {
                    const texture = new BABYLON.Texture(`data:${name}`, scene, {
                        noMipmap: true,
                        invertY: false,
                        samplingMode: BILINEAR,
                        buffer: bytes,
                        mimeType: "image/png",
                    });
                    texture.name = name;
                    await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([texture], resolve));
                    return texture;
                };

                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                mat.specularWeight = 0.5;
                box.material = mat;

                // The glTF loader assigns KHR_materials_specular textures through this adapter, which reads them from alpha.
                const gltf = (BABYLON as unknown as { GLTF2: { OpenPBRMaterialLoadingAdapter: typeof OpenPBRMaterialLoadingAdapter } }).GLTF2;
                const adapter = new gltf.OpenPBRMaterialLoadingAdapter(mat);
                const fromGltf = variant === "alpha" || variant === "alphaWithColor" || variant === "packed";
                const weight = fromGltf ? await loadTextureAsync("weight", weightPng) : createTexture("weight", weightTexels);
                switch (variant) {
                    case "red":
                        mat.specularWeightTexture = weight;
                        break;
                    case "alpha":
                        adapter.specularWeightTexture = weight;
                        break;
                    case "packed":
                        adapter.specularColorTexture = weight;
                        adapter.specularWeightTexture = weight;
                        break;
                    case "redWithColor":
                        mat.specularColorTexture = createTexture("color", colorTexels);
                        mat.specularWeightTexture = weight;
                        break;
                    case "alphaWithColor":
                        adapter.specularColorTexture = createTexture("color", colorTexels);
                        adapter.specularWeightTexture = weight;
                        break;
                    case "color":
                        mat.specularColorTexture = createTexture("color", colorTexels);
                        break;
                    case "redWithLinearColor":
                        mat.specularColorTexture = createTexture("color", colorTexels, true);
                        mat.specularWeightTexture = weight;
                        break;
                    case "linearPacked":
                        weight.gammaSpace = false;
                        adapter.specularColorTexture = weight;
                        adapter.specularWeightTexture = weight;
                        break;
                }

                const readTexelsAsync = async (texture: BaseTexture) => {
                    const pixels = (await texture.readPixels()) as Uint8Array;
                    return [0, 1, 2, 3].map((i) => Array.from(pixels.slice(i * 4, i * 4 + 4)));
                };
                // The texels of the specular weight as the renderer reads them, from the texture and channel it uses.
                const readWeightAsync = async (material: OpenPBRMaterial) => {
                    if (material.specularColorTexture && material._useSpecularWeightFromSpecularColorTexture) {
                        return (await readTexelsAsync(material.specularColorTexture)).map((texel) => texel[3]);
                    }
                    if (material.specularWeightTexture) {
                        const channel = material._useSpecularWeightFromAlpha ? 3 : 0;
                        return (await readTexelsAsync(material.specularWeightTexture)).map((texel) => texel[channel]);
                    }
                    return null;
                };
                // The linear RGB of the specular color as the renderer reads it: decoded from sRGB unless the texture stores linear values.
                const readLinearColorAsync = async (material: OpenPBRMaterial) => {
                    const texture = material.specularColorTexture;
                    if (!texture) {
                        return null;
                    }
                    const srgb = texture.gammaSpace || !!texture.getInternalTexture()?._useSRGBBuffer;
                    const decode = (value: number) => (!srgb ? value : value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
                    return (await readTexelsAsync(texture)).map((texel) => texel.slice(0, 3).map((byte) => decode(byte / 255)));
                };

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
                    const magFilter = (info: { index: number } | undefined) =>
                        (info ? ((json.samplers?.[json.textures[info.index].sampler] ?? {}).magFilter ?? null) : null) as number | null;
                    return {
                        specularFactor: (specular?.specularFactor ?? null) as number | null,
                        specularTexture: (specular?.specularTexture?.index ?? null) as number | null,
                        specularMagFilter: magFilter(specular?.specularTexture),
                        specularColorTexture: (specular?.specularColorTexture?.index ?? null) as number | null,
                        specularColorMagFilter: magFilter(specular?.specularColorTexture),
                        specularTextureBytes: await imageBytesAsync(specular?.specularTexture),
                        specularColorTextureBytes: await imageBytesAsync(specular?.specularColorTexture),
                        imageCount: (json.images?.length ?? 0) as number,
                        textureCount: (json.textures?.length ?? 0) as number,
                    };
                };

                const importGLBAsync = async (source: Scene) => {
                    const glb = await BABYLON.GLTF2Export.GLBAsync(source, "rt");
                    const url = URL.createObjectURL(glb.files["rt.glb"] as Blob);
                    const imported = new BABYLON.Scene(source.getEngine());
                    let gltfLoader: { useOpenPBR: boolean; whenCompleteAsync: () => Promise<void> } | null = null;
                    BABYLON.SceneLoader.OnPluginActivatedObservable.addOnce((loader) => {
                        if (loader.name === "gltf") {
                            gltfLoader = loader as unknown as { useOpenPBR: boolean; whenCompleteAsync: () => Promise<void> };
                            gltfLoader.useOpenPBR = true;
                        }
                    });
                    await BABYLON.SceneLoader.AppendAsync("", url, imported, undefined, ".glb");
                    await gltfLoader!.whenCompleteAsync();
                    URL.revokeObjectURL(url);
                    const material = imported.materials.find((m) => m.getClassName() === "OpenPBRMaterial") as OpenPBRMaterial;
                    return { scene: imported, material };
                };

                const exported = await exportGLTFAsync(scene);
                const imported = await importGLBAsync(scene);
                // Exporting the imported material again starts from glTF textures, whose weight is already in alpha.
                const reexported = await exportGLTFAsync(imported.scene);
                const reimported = await importGLBAsync(imported.scene);

                return {
                    weightPng: fromGltf ? Array.from(weightPng) : null,
                    exported,
                    reexported,
                    importedSpecularWeight: imported.material.specularWeight,
                    importedWeight: await readWeightAsync(imported.material),
                    importedColor: await readLinearColorAsync(imported.material),
                    reimportedWeight: await readWeightAsync(reimported.material),
                    reimportedColor: await readLinearColorAsync(reimported.material),
                };
            },
            { variant, weightTexels: WeightTexels, colorTexels: ColorTexels }
        );

    const expectTexelsClose = (actual: number[] | number[][] | null, expected: number[] | number[][], tolerance: number, message: string) => {
        expect(actual, message).not.toBeNull();
        const actualValues = actual!.flat();
        const expectedValues = expected.flat();
        expect(actualValues.length, message).toBe(expectedValues.length);
        actualValues.forEach((value, i) => expect(Math.abs(value - expectedValues[i]), `${message}: ${JSON.stringify(actual)}`).toBeLessThanOrEqual(tolerance));
    };

    // The expected color is the linear RGB the renderer reads from the source texture.
    const cases: { variant: Variant; weight: number[] | null; color: number[][] | null }[] = [
        { variant: "red", weight: channel(WeightTexels, 0), color: null },
        { variant: "alpha", weight: channel(WeightTexels, 3), color: null },
        { variant: "packed", weight: channel(WeightTexels, 3), color: linearRgb(WeightTexels, true) },
        { variant: "redWithColor", weight: channel(WeightTexels, 0), color: linearRgb(ColorTexels, true) },
        { variant: "alphaWithColor", weight: channel(WeightTexels, 3), color: linearRgb(ColorTexels, true) },
        { variant: "color", weight: null, color: linearRgb(ColorTexels, true) },
        { variant: "redWithLinearColor", weight: channel(WeightTexels, 0), color: linearRgb(ColorTexels, false) },
        { variant: "linearPacked", weight: channel(WeightTexels, 3), color: linearRgb(WeightTexels, false) },
    ];

    for (const { variant, weight, color } of cases) {
        test(`exports the specular weight and color of an OpenPBR material (${variant})`, async () => {
            const result = await roundTripAsync(variant);

            expect(result.exported.specularFactor).toBeCloseTo(0.5, 5);
            expect(result.importedSpecularWeight).toBeCloseTo(0.5, 5);
            if (weight) {
                expect(result.exported.specularTexture, "the weight map is exported").not.toBeNull();
                expect(result.exported.specularMagFilter, "the weight map keeps its linear filtering").toBe(9729);
                if (result.weightPng) {
                    // A weight map from glTF is already in alpha, so its image is exported as it was loaded.
                    expect(result.exported.specularTextureBytes, "the weight map from glTF is not re-encoded").toEqual(result.weightPng);
                }
                expectTexelsClose(result.importedWeight, weight, 1, "the imported specular weight matches the source");
                expectTexelsClose(result.reimportedWeight, weight, 1, "the specular weight survives a second round trip");
                // The weight is in alpha after the first export, so a second export writes the imported image unchanged.
                expect(result.reexported.specularTextureBytes, "the imported weight map is not re-encoded").toEqual(result.exported.specularTextureBytes);
            } else {
                expect(result.exported.specularTexture).toBeNull();
                expect(result.importedWeight).toBeNull();
            }
            if (color) {
                expect(result.exported.specularColorTexture, "the color map is exported").not.toBeNull();
                expect(result.exported.specularColorMagFilter, "the color map keeps its linear filtering").toBe(9729);
                // glTF stores the specular color as sRGB, so a color map that stores linear values is exported encoded.
                expectTexelsClose(result.importedColor, color, 0.01, "the imported linear specular color matches the source");
                expectTexelsClose(result.reimportedColor, color, 0.01, "the linear specular color survives a second round trip");
                // The imported color map stores sRGB, so a second export writes the imported image unchanged.
                expect(result.reexported.specularColorTextureBytes, "the imported color map is not re-encoded").toEqual(result.exported.specularColorTextureBytes);
            } else {
                expect(result.exported.specularColorTexture).toBeNull();
                expect(result.importedColor).toBeNull();
            }
            if (variant === "packed" || variant === "linearPacked") {
                // The weight stays in the alpha of the color texture rather than in a copy of the same image.
                expect(result.exported.specularTexture).toBe(result.exported.specularColorTexture);
                expect(result.exported.imageCount).toBe(1);
                expect(result.exported.textureCount).toBe(1);
            }
        });
    }

    // Exports the scene and returns the KHR_materials_specular textures of its first material: the glTF texture index
    // and the sampler filters of each, or the error the export rejects with, or a timeout.
    const evaluateExportSpecularAsync = async () =>
        await page.evaluate(async () => {
            type TextureInfo = { index: number } | undefined;
            const timeout = new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000));
            const exportAsync = async () => {
                try {
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(window.scene!, "rt");
                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    const specular = json.materials[0].extensions?.KHR_materials_specular ?? null;
                    const filters = (info: TextureInfo) => {
                        const sampler = info ? (json.samplers?.[json.textures[info.index].sampler] ?? {}) : null;
                        return sampler ? { minFilter: (sampler.minFilter ?? null) as number | null, magFilter: (sampler.magFilter ?? null) as number | null } : null;
                    };
                    return {
                        specularFactor: (specular?.specularFactor ?? null) as number | null,
                        specularTexture: (specular?.specularTexture?.index ?? null) as number | null,
                        specularColorTexture: (specular?.specularColorTexture?.index ?? null) as number | null,
                        specularFilters: filters(specular?.specularTexture),
                        specularColorFilters: filters(specular?.specularColorTexture),
                    };
                } catch (e) {
                    return { error: String(e) };
                }
            };
            return await Promise.race([exportAsync(), timeout]);
        });

    test("exports the minification filter the baked specular textures are sampled with", async () => {
        const filters = [];
        for (const mipmaps of [true, false]) {
            await page.evaluate(
                ({ mipmaps, weightTexels, colorTexels }) => {
                    const scene = window.scene!;
                    const createTexture = (name: string, texels: number[][]) => {
                        const texture = new BABYLON.RawTexture(
                            new Uint8Array(texels.flat()),
                            2,
                            2,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            mipmaps,
                            false,
                            BABYLON.Texture.TRILINEAR_SAMPLINGMODE
                        );
                        texture.name = name;
                        return texture;
                    };
                    const box = scene.getMeshByName("box") ?? BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    box.material?.dispose(true, true);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    // Both are baked for export: a weight read from red, and a color that stores linear RGB.
                    mat.specularWeightTexture = createTexture("weight", weightTexels);
                    mat.specularColorTexture = createTexture("color", colorTexels);
                    mat.specularColorTexture.gammaSpace = false;
                },
                { mipmaps, weightTexels: WeightTexels, colorTexels: ColorTexels }
            );
            filters.push(await evaluateExportSpecularAsync());
        }

        // A texture without mipmaps is sampled without them whatever its sampling mode says.
        const [mipmapped, notMipmapped] = filters as { specularFilters: unknown; specularColorFilters: unknown }[];
        const trilinear = { minFilter: 9987, magFilter: 9729 }; // LINEAR_MIPMAP_LINEAR, LINEAR
        const linear = { minFilter: 9729, magFilter: 9729 }; // LINEAR, LINEAR
        expect(mipmapped.specularFilters, "a mipmapped weight map").toEqual(trilinear);
        expect(mipmapped.specularColorFilters, "a mipmapped color map").toEqual(trilinear);
        expect(notMipmapped.specularFilters, "a weight map without mipmaps").toEqual(linear);
        expect(notMipmapped.specularColorFilters, "a color map without mipmaps").toEqual(linear);
    });

    // A nonblocking texture created without a URL, in the slot the map is assigned to, that gets its image only once
    // the export is waiting for it, as the glTF loader gives a texture its image once it has loaded it, while the
    // scene loader keeps the scene loading. The scene is still loading other data when the texture loads.
    for (const slot of ["color", "red", "alpha"] as const) {
        test(`waits for a specular map that gets its image during the export (${slot})`, async () => {
            const result = await page.evaluate(
                async ({ slot, weightTexels, colorTexels }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    mat.specularWeight = 0.5;
                    box.material = mat;
                    const pending = new BABYLON.Texture(null, scene, { noMipmap: true, invertY: false, samplingMode: BABYLON.Texture.BILINEAR_SAMPLINGMODE });
                    pending.name = "pending";
                    pending.isBlocking = false;
                    const gltf = (BABYLON as unknown as { GLTF2: { OpenPBRMaterialLoadingAdapter: typeof OpenPBRMaterialLoadingAdapter } }).GLTF2;
                    if (slot === "color") {
                        mat.specularColorTexture = pending;
                    } else if (slot === "red") {
                        mat.specularWeightTexture = pending;
                    } else {
                        new gltf.OpenPBRMaterialLoadingAdapter(mat).specularWeightTexture = pending;
                    }
                    // The color and the red weight are opaque, as a canvas premultiplies alpha, which changes the color
                    // of a translucent texel but not its alpha.
                    const texels = slot === "color" ? colorTexels : slot === "red" ? weightTexels.map((texel) => [...texel.slice(0, 3), 255]) : weightTexels;
                    const canvas = document.createElement("canvas");
                    canvas.width = 2;
                    canvas.height = 2;
                    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(texels.flat()), 2, 2), 0, 0);
                    const png = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer());

                    const warnings: string[] = [];
                    const warn = BABYLON.Logger.Warn;
                    BABYLON.Logger.Warn = (message, limit) => {
                        warnings.push(String(message));
                        warn(message, limit);
                    };
                    // Something loads into the scene, which can give the texture its image, as the scene loader does
                    // while the glTF loader loads. The scene is not ready while it loads, so export without waiting.
                    const loading = {};
                    scene.addPendingData(loading);
                    let settled = false;
                    const exportPromise = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).finally(() => (settled = true));
                    const start = performance.now();
                    while (!warnings.some((warning) => warning.includes("pending")) && !settled && performance.now() - start < 5000) {
                        await new Promise((resolve) => setTimeout(resolve, 10));
                    }
                    const waitedWithWarning = warnings.some((warning) => warning.includes("pending")) && !settled;
                    pending.updateURL("data:pending", png);
                    // The export finishes once the texture loads, while the scene is still loading.
                    const exported = await Promise.race([exportPromise, new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000))]);
                    scene.removePendingData(loading);
                    BABYLON.Logger.Warn = warn;
                    if (!exported) {
                        return { waitedWithWarning, timedOut: true };
                    }

                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    const specular = json.materials[0].extensions?.KHR_materials_specular ?? {};
                    const info = slot === "color" ? specular.specularColorTexture : specular.specularTexture;
                    // The texels of the exported image, alpha as stored.
                    const blob = exported.files[json.images[json.textures[info.index].source].uri] as Blob;
                    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                    const context = Object.assign(document.createElement("canvas"), { width: 2, height: 2 }).getContext("2d")!;
                    context.drawImage(bitmap, 0, 0);
                    const pixels = Array.from(context.getImageData(0, 0, 2, 2).data);
                    return {
                        waitedWithWarning,
                        specularFactor: specular.specularFactor as number,
                        specularTexture: (specular.specularTexture?.index ?? null) as number | null,
                        specularColorTexture: (specular.specularColorTexture?.index ?? null) as number | null,
                        texels: [0, 1, 2, 3].map((i) => pixels.slice(i * 4, i * 4 + 4)),
                    };
                },
                { slot, weightTexels: WeightTexels, colorTexels: ColorTexels }
            );

            expect(result.waitedWithWarning, "the export warns and waits for the texture to get an image").toBe(true);
            expect(result.timedOut, "the export finishes once the texture loads").toBeUndefined();
            expect(result.specularFactor).toBeCloseTo(0.5, 5);
            if (slot === "color") {
                expect(result.specularTexture).toBeNull();
                expectTexelsClose(
                    result.texels!.map((texel) => texel.slice(0, 3)),
                    ColorTexels.map((texel) => texel.slice(0, 3)),
                    1,
                    "the exported color"
                );
            } else {
                expect(result.specularColorTexture).toBeNull();
                // glTF stores the weight in alpha.
                const weight = channel(WeightTexels, slot === "red" ? 0 : 3);
                expectTexelsClose(channel(result.texels!, 3), weight, 1, "the exported weight");
            }
        });
    }

    // A nonblocking texture created without a URL that nothing gives an image: nothing is loading into the scene when
    // the export starts, or the scene finishes loading while the export waits for the texture.
    for (const loading of ["notLoading", "loadingEnds"] as const) {
        test(`fails to export a specular map that nothing gives an image (${loading})`, async () => {
            const result = await page.evaluate(async (loading) => {
                const scene = window.scene!;
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                box.material = mat;
                const pending = new BABYLON.Texture(null, scene);
                pending.name = "pending";
                pending.isBlocking = false;
                mat.specularWeightTexture = pending;

                // Once the scene is idle, the export waits a bounded time for an application to give the texture its
                // image; shorten it.
                const extensions = (BABYLON as unknown as { GLTF2: { Exporter: { Extensions: Record<string, Record<string, unknown>> } } }).GLTF2.Exporter.Extensions;
                const waitTime = 300;
                extensions.KHR_materials_specular._NoSourceTextureWaitTime = waitTime;

                await scene.whenReadyAsync();
                const loadingToken = {};
                if (loading === "loadingEnds") {
                    scene.addPendingData(loadingToken);
                }
                const dataLoadedObservers = scene.onDataLoadedObservable.observers.length;
                let settled = false;
                let settledAt = 0;
                const exportAsync = async () => {
                    try {
                        await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true });
                        return { error: null };
                    } catch (e) {
                        return { error: String(e) };
                    } finally {
                        settled = true;
                        settledAt = performance.now();
                    }
                };
                let idleAt = performance.now();
                const outcome = exportAsync();
                let settledWhileLoading = false;
                if (loading === "loadingEnds") {
                    await new Promise((resolve) => setTimeout(resolve, 200));
                    settledWhileLoading = settled;
                    idleAt = performance.now();
                    scene.removePendingData(loadingToken);
                }
                const result = await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
                // An observer removed while its observable notifies is removed after a timeout.
                await new Promise((resolve) => setTimeout(resolve, 100));
                return {
                    ...result,
                    settledWhileLoading,
                    waitedAfterIdle: settledAt - idleAt >= waitTime - 5,
                    dataLoadedObserversLeft: scene.onDataLoadedObservable.observers.length - dataLoadedObservers,
                };
            }, loading);

            // The export waits while something loading into the scene can still give the texture an image, and for a
            // bounded time once the scene is idle.
            expect(result.settledWhileLoading, "the export waits while the scene loads").toBe(false);
            expect(result.waitedAfterIdle, "the export waits for the bound once the scene is idle").toBe(true);
            expect(result).toMatchObject({ error: expect.stringContaining("pending") });
            expect(result).toMatchObject({ error: expect.stringContaining("specularWeight") });
            expect(result).toMatchObject({ error: expect.stringContaining("no image") });
            expect(result.dataLoadedObserversLeft, "the export leaves no observer on the scene").toBe(0);
        });
    }

    // A nonblocking texture created without a URL, which the export waits for while the scene loads, when the scene
    // finishes loading: another observer of that gives the texture its image, or starts loading more data into the
    // scene, after which the texture gets its image.
    for (const next of ["updateURL", "pendingData"] as const) {
        test(`waits for a specular map that gets its image once the scene has loaded (${next})`, async () => {
            const result = await page.evaluate(
                async ({ next, colorTexels }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    const pending = new BABYLON.Texture(null, scene, { noMipmap: true });
                    pending.name = "pending";
                    pending.isBlocking = false;
                    mat.specularColorTexture = pending;
                    const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(colorTexels.flat()), 2, 2), 0, 0);
                    const png = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer());

                    const loading = {};
                    scene.addPendingData(loading);
                    const outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                        (exported) => ({
                            error: null,
                            specularColorTexture: (JSON.parse(exported.files["rt.gltf"] as string).materials[0].extensions?.KHR_materials_specular?.specularColorTexture ??
                                null) as unknown,
                        }),
                        (e) => ({ error: String(e) })
                    );
                    // Once the export waits for the texture, finish loading the scene, with an observer added after the
                    // export's that continues loading.
                    await new Promise((resolve) => setTimeout(resolve, 200));
                    const nextStage = {};
                    scene.onDataLoadedObservable.addOnce(() => {
                        if (next === "updateURL") {
                            pending.updateURL("data:pending", png);
                        } else {
                            scene.addPendingData(nextStage);
                        }
                    });
                    scene.removePendingData(loading);
                    if (next === "pendingData") {
                        await new Promise((resolve) => setTimeout(resolve, 100));
                        pending.updateURL("data:pending", png);
                        scene.removePendingData(nextStage);
                    }
                    return await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
                },
                { next, colorTexels: ColorTexels }
            );

            expect(result).toMatchObject({ error: null, specularColorTexture: expect.anything() });
        });
    }

    // A nonblocking texture created without a URL that an application gives its image itself, without loading anything
    // into the scene: from the callback of the export's warning, with the image already decoded and the scene's
    // loading ending in the same callback, or once the export waits, from bytes it fetched.
    for (const supplier of ["warningCallback", "application"] as const) {
        test(`exports a specular map an application gives its image (${supplier})`, async () => {
            const result = await page.evaluate(
                async ({ supplier, colorTexels }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    const pending = new BABYLON.Texture(null, scene, { noMipmap: true });
                    pending.name = "pending";
                    pending.isBlocking = false;
                    mat.specularColorTexture = pending;
                    const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(colorTexels.flat()), 2, 2), 0, 0);
                    const png = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer());
                    // A decoded image loads synchronously.
                    const bitmap = await createImageBitmap(canvas);

                    await scene.whenReadyAsync();
                    const loading = {};
                    const onNewCacheEntry = BABYLON.Logger.OnNewCacheEntry;
                    if (supplier === "warningCallback") {
                        scene.addPendingData(loading);
                        BABYLON.Logger.OnNewCacheEntry = (entry) => {
                            onNewCacheEntry?.(entry);
                            if (entry.includes("no image yet")) {
                                pending.updateURL("data:pending", bitmap);
                                scene.removePendingData(loading);
                            }
                        };
                    }
                    let settled = false;
                    const outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                        (exported) => ({
                            error: null,
                            specularColorTexture: (JSON.parse(exported.files["rt.gltf"] as string).materials[0].extensions?.KHR_materials_specular?.specularColorTexture ??
                                null) as unknown,
                        }),
                        (e) => ({ error: String(e) })
                    );
                    void outcome.finally(() => (settled = true));
                    let settledBeforeImage = false;
                    if (supplier === "application") {
                        await new Promise((resolve) => setTimeout(resolve, 200));
                        settledBeforeImage = settled;
                        pending.updateURL("data:pending", png);
                    }
                    const result = await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
                    BABYLON.Logger.OnNewCacheEntry = onNewCacheEntry;
                    return { ...result, settledBeforeImage };
                },
                { supplier, colorTexels: ColorTexels }
            );

            expect(result.settledBeforeImage, "the export waits for the texture").toBe(false);
            expect(result).toMatchObject({ error: null, specularColorTexture: expect.anything() });
        });
    }

    // A nonblocking texture created without a URL, which the export waits for while the scene is idle, when unrelated
    // data loads into the scene and finishes loading before the wait would have ended, and an application gives the
    // texture its image after that, within the wait counted from the end of that load.
    test("restarts the wait for a specular map without an image each time the scene finishes loading", async () => {
        const result = await page.evaluate(async (colorTexels) => {
            const scene = window.scene!;
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
            box.material = mat;
            const pending = new BABYLON.Texture(null, scene, { noMipmap: true });
            pending.name = "pending";
            pending.isBlocking = false;
            mat.specularColorTexture = pending;
            const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
            canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(colorTexels.flat()), 2, 2), 0, 0);
            const png = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer());
            const extensions = (BABYLON as unknown as { GLTF2: { Exporter: { Extensions: Record<string, Record<string, unknown>> } } }).GLTF2.Exporter.Extensions;
            const waitTime = 600;
            extensions.KHR_materials_specular._NoSourceTextureWaitTime = waitTime;
            const sleep = async (time: number) => await new Promise((resolve) => setTimeout(resolve, time));

            await scene.whenReadyAsync();
            const outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                (exported) => ({
                    error: null,
                    specularColorTexture: (JSON.parse(exported.files["rt.gltf"] as string).materials[0].extensions?.KHR_materials_specular?.specularColorTexture ??
                        null) as unknown,
                }),
                (e) => ({ error: String(e) })
            );
            // The export starts waiting with the scene idle. Unrelated data loads from 100 ms to 400 ms, and the image
            // arrives at 800 ms: after the wait counted from the start, but within the wait counted from the end of the load.
            await sleep(100);
            const loading = {};
            scene.addPendingData(loading);
            await sleep(300);
            scene.removePendingData(loading);
            await sleep(400);
            pending.updateURL("data:pending", png);
            return await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
        }, ColorTexels);

        expect(result).toMatchObject({ error: null, specularColorTexture: expect.anything() });
    });

    // A subclass of Texture created without a URL that gives itself its image later, which the export waits for
    // though nothing is loading into the scene.
    test("waits for a specular map of a texture subclass that supplies its own image", async () => {
        const result = await page.evaluate(async (colorTexels) => {
            const scene = window.scene!;
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
            box.material = mat;
            class SelfLoadingTexture extends BABYLON.Texture {}
            const texture = new SelfLoadingTexture(null, scene, { noMipmap: true });
            texture.name = "selfLoading";
            texture.isBlocking = false;
            mat.specularColorTexture = texture;
            const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
            canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(colorTexels.flat()), 2, 2), 0, 0);
            const png = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer());

            await scene.whenReadyAsync();
            let settled = false;
            const outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                (exported) => ({
                    error: null,
                    specularColorTexture: (JSON.parse(exported.files["rt.gltf"] as string).materials[0].extensions?.KHR_materials_specular?.specularColorTexture ??
                        null) as unknown,
                }),
                (e) => ({ error: String(e) })
            );
            void outcome.finally(() => (settled = true));
            await new Promise((resolve) => setTimeout(resolve, 200));
            const settledBeforeImage = settled;
            texture.updateURL("data:selfLoading", png);
            const result = await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
            return { ...result, inheritsClassName: texture.getClassName() === "Texture", settledBeforeImage };
        }, ColorTexels);

        expect(result.inheritsClassName, "the subclass inherits the class name of Texture").toBe(true);
        expect(result.settledBeforeImage, "the export waits for the texture").toBe(false);
        expect(result).toMatchObject({ error: null, specularColorTexture: expect.anything() });
    });

    // A specular map that belongs to an engine rather than a scene, so it has no scene while its image loads, in the
    // slot the map is assigned to. Its image is held back until the export has started.
    for (const slot of ["color", "red", "alpha"] as const) {
        test(`waits for a specular map without a scene that is loading (${slot})`, async () => {
            const url = `${getGlobalConfig().baseUrl}/openpbr-specular-engine-texture-${slot}.png`;
            // The color and the red weight are opaque, as a canvas premultiplies alpha, which changes the color of a
            // translucent texel but not its alpha.
            const texels = slot === "color" ? ColorTexels : slot === "red" ? WeightTexels.map((texel) => [...texel.slice(0, 3), 255]) : WeightTexels;
            const png = await page.evaluate(async (texels) => {
                const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(texels.flat()), 2, 2), 0, 0);
                return Array.from(new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer()));
            }, texels);
            let releaseImage = () => {};
            const imageReleased = new Promise<void>((resolve) => (releaseImage = resolve));
            await page.route(url, async (route) => {
                await imageReleased;
                await route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from(png) });
            });

            const started = await page.evaluate(
                async ({ slot, url }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    const loading = new BABYLON.Texture(url, scene.getEngine(), { noMipmap: true, invertY: false, samplingMode: BABYLON.Texture.BILINEAR_SAMPLINGMODE });
                    loading.name = "loading";
                    const gltf = (BABYLON as unknown as { GLTF2: { OpenPBRMaterialLoadingAdapter: typeof OpenPBRMaterialLoadingAdapter } }).GLTF2;
                    if (slot === "color") {
                        mat.specularColorTexture = loading;
                    } else if (slot === "red") {
                        mat.specularWeightTexture = loading;
                    } else {
                        new gltf.OpenPBRMaterialLoadingAdapter(mat).specularWeightTexture = loading;
                    }
                    // The material is not ready while its map loads, so export without waiting for the scene.
                    let error: string | null = null;
                    const exportPromise = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).catch((e) => {
                        error = String(e);
                        return null;
                    });
                    (window as unknown as { specularExport: typeof exportPromise }).specularExport = exportPromise;
                    await new Promise((resolve) => setTimeout(resolve, 200));
                    return { hasScene: !!loading.getScene(), loaded: loading.isReady(), error };
                },
                { slot, url }
            );
            releaseImage();

            const result = await page.evaluate(async (slot) => {
                const exportPromise = (window as unknown as { specularExport: Promise<Awaited<ReturnType<typeof BABYLON.GLTF2Export.GLTFAsync>> | null> }).specularExport;
                const exported = await Promise.race([exportPromise, new Promise<"timedOut">((resolve) => setTimeout(() => resolve("timedOut"), 5000))]);
                if (!exported || exported === "timedOut") {
                    return { exported: false };
                }
                const json = JSON.parse(exported.files["rt.gltf"] as string);
                const specular = json.materials[0].extensions?.KHR_materials_specular ?? {};
                const info = slot === "color" ? specular.specularColorTexture : specular.specularTexture;
                // The texels of the exported image, alpha as stored.
                const blob = exported.files[json.images[json.textures[info.index].source].uri] as Blob;
                const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                const context = Object.assign(document.createElement("canvas"), { width: 2, height: 2 }).getContext("2d")!;
                context.drawImage(bitmap, 0, 0);
                const pixels = Array.from(context.getImageData(0, 0, 2, 2).data);
                return { exported: true, texels: [0, 1, 2, 3].map((i) => pixels.slice(i * 4, i * 4 + 4)) };
            }, slot);
            await page.unroute(url);

            expect(started.hasScene, "the map has no scene").toBe(false);
            expect(started.loaded, "the map was still loading once the export had started").toBe(false);
            expect(started.error, "the export does not fail for the loading map").toBeNull();
            expect(result.exported, "the export finishes once the map loads").toBe(true);
            if (slot === "color") {
                expectTexelsClose(
                    result.texels!.map((texel) => texel.slice(0, 3)),
                    ColorTexels.map((texel) => texel.slice(0, 3)),
                    1,
                    "the exported color"
                );
            } else {
                // glTF stores the weight in alpha.
                expectTexelsClose(channel(result.texels!, 3), channel(WeightTexels, slot === "red" ? 0 : 3), 1, "the exported weight");
            }
        });
    }

    // A video texture without a poster, which makes its internal texture only once its video can play, and so has no
    // image when the export starts though nothing is loading into the scene. The export waits for it, until it is
    // disposed.
    test("waits for a specular map that makes its image itself", async () => {
        const result = await page.evaluate(async () => {
            const scene = window.scene!;
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
            box.material = mat;
            const video = new BABYLON.VideoTexture("video", document.createElement("video"), scene, false, false, BABYLON.Texture.BILINEAR_SAMPLINGMODE, {
                autoPlay: false,
                autoUpdateTexture: false,
            });
            mat.specularColorTexture = video;
            let settled = false;
            // The material is not ready while its map has no image, so export without waiting for the scene.
            const outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                () => ({ error: null }),
                (e) => ({ error: String(e) })
            );
            void outcome.finally(() => (settled = true));
            await new Promise((resolve) => setTimeout(resolve, 200));
            const settledBeforeDisposal = settled;
            const hadImage = !!video.getInternalTexture();
            video.dispose();
            const result = await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
            return { ...result, hadImage, settledBeforeDisposal };
        });

        expect(result.hadImage, "the video texture has no image yet").toBe(false);
        expect(result.settledBeforeDisposal, "the export waits for the video texture").toBe(false);
        expect(result).toMatchObject({ error: expect.stringContaining("disposed") });
    });

    // A video texture without a poster whose video fails to load, before the export or while the export waits for it.
    // A material is not ready while a blocking texture of it cannot load, so the scene never is, and an export that
    // waits for the scene would never start: the texture is exported without waiting for the scene, or is nonblocking
    // and exported by default.
    for (const when of ["before", "during"] as const) {
        for (const path of ["withoutWaitingForScene", "nonblockingTexture"] as const) {
            test(`fails to export a specular map whose video fails to load (${when} the export, ${path})`, async () => {
                const result = await page.evaluate(
                    async ({ when, path }) => {
                        const scene = window.scene!;
                        const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                        const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                        box.material = mat;
                        const element = document.createElement("video");
                        const fail = async () => {
                            const failed = new Promise((resolve) => element.addEventListener("error", resolve, { once: true }));
                            element.src = "data:video/mp4;base64,AAAAAAAA";
                            await failed;
                        };
                        if (when === "before") {
                            await fail();
                        }
                        const video = new BABYLON.VideoTexture("video", element, scene, false, false, BABYLON.Texture.BILINEAR_SAMPLINGMODE, {
                            autoPlay: false,
                            autoUpdateTexture: false,
                        });
                        video.isBlocking = path !== "nonblockingTexture";
                        mat.specularColorTexture = video;
                        let settled = false;
                        const outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", path === "withoutWaitingForScene" ? { exportWithoutWaitingForScene: true } : undefined).then(
                            () => ({ error: null }),
                            (e) => ({ error: String(e) })
                        );
                        void outcome.finally(() => (settled = true));
                        let settledBeforeFailure = false;
                        if (when === "during") {
                            await new Promise((resolve) => setTimeout(resolve, 200));
                            settledBeforeFailure = settled;
                            await fail();
                        }
                        const result = await Promise.race([outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
                        video.dispose();
                        return { ...result, settledBeforeFailure };
                    },
                    { when, path }
                );

                expect(result.settledBeforeFailure, "the export waits for the video").toBe(false);
                expect(result).toMatchObject({ error: expect.stringContaining("video") });
                expect(result).toMatchObject({ error: expect.stringContaining("failed to load") });
            });
        }
    }

    // A nonblocking texture created without a URL and disposed before the export, in the slot the map is assigned to.
    for (const slot of ["color", "red", "alpha"] as const) {
        test(`fails to export a specular map disposed before the export (${slot})`, async () => {
            const result = await page.evaluate(async (slot) => {
                const scene = window.scene!;
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                box.material = mat;
                const placeholder = new BABYLON.Texture(null, scene);
                placeholder.name = "placeholder";
                placeholder.isBlocking = false;
                const gltf = (BABYLON as unknown as { GLTF2: { OpenPBRMaterialLoadingAdapter: typeof OpenPBRMaterialLoadingAdapter } }).GLTF2;
                if (slot === "color") {
                    mat.specularColorTexture = placeholder;
                } else if (slot === "red") {
                    mat.specularWeightTexture = placeholder;
                } else {
                    new gltf.OpenPBRMaterialLoadingAdapter(mat).specularWeightTexture = placeholder;
                }
                placeholder.dispose();
                const exportAsync = async () => {
                    try {
                        await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                        return { error: null };
                    } catch (e) {
                        return { error: String(e) };
                    }
                };
                return await Promise.race([exportAsync(), new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
            }, slot);

            // The disposed texture never loads, so the export fails rather than waits for it.
            expect(result).toMatchObject({ error: expect.stringContaining("placeholder") });
            expect(result).toMatchObject({ error: expect.stringContaining("disposed") });
        });
    }

    // How the export fails: another extension rejects after the specular textures are baked, or once the color bake
    // has started.
    for (const failure of ["afterBaking", "whileBaking"] as const) {
        test(`releases the baked specular textures when the export fails (${failure})`, async () => {
            const result = await page.evaluate(
                async ({ failure, weightTexels, colorTexels }) => {
                    const scene = window.scene!;
                    const engine = scene.getEngine();
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    const createTexture = (name: string, texels: number[][]) => {
                        const texture = new BABYLON.RawTexture(new Uint8Array(texels.flat()), 2, 2, BABYLON.Constants.TEXTUREFORMAT_RGBA, scene, false);
                        texture.name = name;
                        return texture;
                    };
                    // A color that stores linear RGB, which is baked into an sRGB copy, and a weight read from red, which
                    // is repacked.
                    mat.specularColorTexture = createTexture("color", colorTexels);
                    mat.specularColorTexture.gammaSpace = false;
                    mat.specularWeightTexture = createTexture("weight", weightTexels);

                    // The scene makes textures of its own once its materials are ready, before the export starts.
                    await scene.whenReadyAsync();
                    // Note each bake as it is created, which the texture is named after, and when it is disposed.
                    const bakesDisposed: Promise<void>[] = [];
                    let onColorBakeCreated = () => {};
                    const colorBakeCreated = new Promise<void>((resolve) => (onColorBakeCreated = resolve));
                    scene.onNewTextureAddedObservable.add((texture) => {
                        queueMicrotask(() => {
                            if (texture.name === "SpecularColorTexture" || texture.name === "SpecularWeightTexture") {
                                bakesDisposed.push(new Promise<void>((resolve) => texture.onDisposeObservable.addOnce(() => resolve())));
                                if (texture.name === "SpecularColorTexture") {
                                    onColorBakeCreated();
                                }
                            }
                        });
                    });
                    // Make another extension reject once the material textures are exported, or once the color bake has
                    // started.
                    const extensions = (BABYLON as unknown as { GLTF2: { Exporter: { Extensions: Record<string, { prototype: Record<string, unknown> }> } } }).GLTF2.Exporter
                        .Extensions;
                    if (failure === "afterBaking") {
                        extensions.KHR_materials_sheen.prototype.postExportMaterialAsync = async () => {
                            throw new Error("Forced export failure");
                        };
                    } else {
                        extensions.KHR_materials_sheen.prototype.postExportMaterialAdditionalTexturesAsync = async () => {
                            await colorBakeCreated;
                            throw new Error("Forced export failure");
                        };
                    }

                    const textureCount = engine.getLoadedTexturesCache().length;
                    let error: string | null = null;
                    try {
                        await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                    } catch (e) {
                        error = String(e);
                    }
                    // Wait for the bakes to be disposed, including one that was still in flight when the export failed.
                    const allDisposed = await Promise.race([
                        Promise.all(bakesDisposed).then(() => true),
                        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
                    ]);
                    return { error, bakeCount: bakesDisposed.length, allDisposed, textureCount, textureCountAfter: engine.getLoadedTexturesCache().length };
                },
                { failure, weightTexels: WeightTexels, colorTexels: ColorTexels }
            );

            expect(result.error, "the export fails as forced").toContain("Forced export failure");
            expect(result.bakeCount, "the specular textures were being baked").toBeGreaterThan(0);
            expect(result.allDisposed, "every bake is disposed").toBe(true);
            expect(result.textureCountAfter, "no texture made for the export is left behind").toBe(result.textureCount);
        });
    }

    // Which bake fails, and how, once it has made its texture: the sRGB copy of a color that stores linear RGB, or the
    // repacked weight read from red, whose texels cannot be read back, or whose image cannot be encoded.
    for (const bake of ["SpecularColorTexture", "SpecularWeightTexture"] as const) {
        for (const failure of ["readback", "encoding"] as const) {
            test(`fails the export and releases its texture when a specular bake fails (${bake}, ${failure})`, async () => {
                await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
                const result = await page.evaluate(
                    async ({ bake, failure, weightTexels, colorTexels }) => {
                        const scene = window.scene!;
                        const engine = scene.getEngine();
                        const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                        const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                        box.material = mat;
                        const createTexture = (name: string, texels: number[][]) => {
                            const texture = new BABYLON.RawTexture(new Uint8Array(texels.flat()), 2, 2, BABYLON.Constants.TEXTUREFORMAT_RGBA, scene, false);
                            texture.name = name;
                            return texture;
                        };
                        const source = bake === "SpecularColorTexture" ? createTexture("color", colorTexels) : createTexture("weight", weightTexels);
                        if (bake === "SpecularColorTexture") {
                            source.gammaSpace = false;
                            mat.specularColorTexture = source;
                        } else {
                            mat.specularWeightTexture = source;
                        }

                        // The scene makes textures of its own once its materials are ready, before the export starts.
                        await scene.whenReadyAsync();
                        // Note the bake as it makes its texture, which is named after it.
                        let baked = false;
                        scene.onNewTextureAddedObservable.add((texture) => {
                            queueMicrotask(() => {
                                baked ||= texture.name === bake;
                            });
                        });
                        const toBlob = BABYLON.Tools.ToBlob;
                        if (failure === "readback") {
                            source.readPixels = () => Promise.reject(new Error("Forced readback failure"));
                        } else {
                            BABYLON.Tools.ToBlob = (_canvas, successCallback) => successCallback(null);
                        }
                        const textureCount = engine.getLoadedTexturesCache().length;
                        const outcome = await Promise.race([
                            BABYLON.GLTF2Export.GLTFAsync(scene, "rt").then(
                                () => ({ error: null }),
                                (e) => ({ error: String(e) })
                            ),
                            new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
                        ]);
                        BABYLON.Tools.ToBlob = toBlob;
                        return {
                            outcome,
                            baked,
                            bakesLeft: scene.textures.filter((texture) => texture.name === bake).length,
                            textureCount,
                            textureCountAfter: engine.getLoadedTexturesCache().length,
                        };
                    },
                    { bake, failure, weightTexels: WeightTexels, colorTexels: ColorTexels }
                );

                expect(result.baked, "the bake made its texture").toBe(true);
                // The export rejects with the failure rather than waiting for the bake.
                expect(result.outcome, "the export fails as forced").toEqual({
                    error: expect.stringContaining(failure === "readback" ? "Forced readback failure" : "Failed to convert canvas to blob"),
                });
                expect(result.bakesLeft, "the texture of the failed bake is not left in the scene").toBe(0);
                expect(result.textureCountAfter, "no texture made for the export is left behind").toBe(result.textureCount);
            });
        }
    }

    // How the material changes while its specular color is baked: the color slot is cleared, with the weight packed
    // in its alpha, or the separate weight map is assigned to the color slot.
    for (const change of ["clearColor", "weightAsColor"] as const) {
        test(`exports the specular textures the material had when the export started (${change})`, async () => {
            const result = await page.evaluate(
                async ({ change, weightTexels, colorTexels }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    const createTexture = (name: string, texels: number[][]) => {
                        const texture = new BABYLON.RawTexture(new Uint8Array(texels.flat()), 2, 2, BABYLON.Constants.TEXTUREFORMAT_RGBA, scene, false);
                        texture.name = name;
                        return texture;
                    };
                    const gltf = (BABYLON as unknown as { GLTF2: { OpenPBRMaterialLoadingAdapter: typeof OpenPBRMaterialLoadingAdapter } }).GLTF2;
                    const adapter = new gltf.OpenPBRMaterialLoadingAdapter(mat);
                    // A color that stores linear RGB, which is baked into an sRGB copy, with the weight in its alpha or in a
                    // weight map of its own read from alpha.
                    const color = createTexture("color", change === "clearColor" ? weightTexels : colorTexels);
                    color.gammaSpace = false;
                    const weight = createTexture("weight", weightTexels);
                    adapter.specularColorTexture = color;
                    adapter.specularWeightTexture = change === "clearColor" ? color : weight;

                    // The scene makes textures of its own once its materials are ready, before the export starts.
                    await scene.whenReadyAsync();
                    // Change the material once the bake has created its texture, which is named after the constructor.
                    const observer = scene.onNewTextureAddedObservable.add((texture) => {
                        queueMicrotask(() => {
                            if (texture.name === "SpecularColorTexture") {
                                scene.onNewTextureAddedObservable.remove(observer);
                                mat.specularColorTexture = change === "clearColor" ? null : weight;
                            }
                        });
                    });
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    const specular = json.materials[0].extensions?.KHR_materials_specular ?? {};
                    return {
                        changed: mat.specularColorTexture !== color,
                        specularTexture: (specular.specularTexture?.index ?? null) as number | null,
                        specularColorTexture: (specular.specularColorTexture?.index ?? null) as number | null,
                        imageCount: (json.images?.length ?? 0) as number,
                    };
                },
                { change, weightTexels: WeightTexels, colorTexels: ColorTexels }
            );

            expect(result.changed, "the material changed during the bake").toBe(true);
            expect(result.specularColorTexture, "the color map is exported").not.toBeNull();
            expect(result.specularTexture, "the weight map is exported").not.toBeNull();
            if (change === "clearColor") {
                // The weight stays packed in the exported color texture.
                expect(result.specularTexture).toBe(result.specularColorTexture);
                expect(result.imageCount).toBe(1);
            } else {
                // The weight map keeps its own texture rather than the color texture baked from another image.
                expect(result.specularTexture).not.toBe(result.specularColorTexture);
                expect(result.imageCount).toBe(2);
            }
        });
    }

    test("bakes a specular texture again when its source gets mipmaps between two materials", async () => {
        const result = await page.evaluate(
            async ({ weightTexels, colorTexels }) => {
                const scene = window.scene!;
                const createTexture = (name: string, texels: number[][]) => {
                    const texture = new BABYLON.RawTexture(
                        new Uint8Array(texels.flat()),
                        2,
                        2,
                        BABYLON.Constants.TEXTUREFORMAT_RGBA,
                        scene,
                        false,
                        false,
                        BABYLON.Texture.TRILINEAR_SAMPLINGMODE
                    );
                    texture.name = name;
                    return texture;
                };
                // Both are baked for export: a weight read from red, and a color that stores linear RGB.
                const weight = createTexture("weight", weightTexels);
                const color = createTexture("color", colorTexels);
                color.gammaSpace = false;
                for (const name of ["first", "second"]) {
                    const box = BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial(name, scene);
                    mat.specularWeightTexture = weight;
                    mat.specularColorTexture = color;
                    box.material = mat;
                }
                // Once the first material is exported, the sources get mipmaps, which the second one then samples.
                const extensions = (BABYLON as unknown as { GLTF2: { Exporter: { Extensions: Record<string, { prototype: Record<string, unknown> }> } } }).GLTF2.Exporter
                    .Extensions;
                const prototype = extensions.KHR_materials_sheen.prototype;
                const postExportMaterialAsync = prototype.postExportMaterialAsync as (...args: unknown[]) => Promise<unknown>;
                prototype.postExportMaterialAsync = async function (this: unknown, context: string, node: unknown, material: { name: string }) {
                    const result = await postExportMaterialAsync.call(this, context, node, material);
                    if (material.name === "first") {
                        weight.getInternalTexture()!.useMipMaps = true;
                        color.getInternalTexture()!.useMipMaps = true;
                    }
                    return result;
                };

                const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                const json = JSON.parse(exported.files["rt.gltf"] as string);
                const minFilter = (info: { index: number }) => (json.samplers?.[json.textures[info.index].sampler] ?? {}).minFilter ?? null;
                return json.materials.map(
                    (material: { name: string; extensions: { KHR_materials_specular: { specularTexture: { index: number }; specularColorTexture: { index: number } } } }) => ({
                        name: material.name,
                        specular: minFilter(material.extensions.KHR_materials_specular.specularTexture),
                        color: minFilter(material.extensions.KHR_materials_specular.specularColorTexture),
                    })
                );
            },
            { weightTexels: WeightTexels, colorTexels: ColorTexels }
        );

        // LINEAR without mipmaps, LINEAR_MIPMAP_LINEAR with.
        expect(result).toEqual([
            { name: "first", specular: 9729, color: 9729 },
            { name: "second", specular: 9987, color: 9987 },
        ]);
    });

    // What happens while the specular color is baked: the weight map is replaced and disposed, or the color map gets
    // another sampling mode, UV set, wrapping and transform, which it gets back once the material is exported, before
    // a second material that shares it is.
    for (const change of ["disposeWeight", "colorSampling"] as const) {
        test(`exports the specular textures of a material changed during the color bake (${change})`, async () => {
            const result = await page.evaluate(
                async ({ change, weightTexels, colorTexels }) => {
                    const scene = window.scene!;
                    const createTexture = (name: string, texels: number[][]) => {
                        const texture = new BABYLON.RawTexture(
                            new Uint8Array(texels.flat()),
                            2,
                            2,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            false,
                            false,
                            BABYLON.Texture.BILINEAR_SAMPLINGMODE
                        );
                        texture.name = name;
                        return texture;
                    };
                    // A color that stores linear RGB, which is baked into an sRGB copy, and a weight read from red.
                    const color = createTexture("color", colorTexels);
                    color.gammaSpace = false;
                    const weight = createTexture("weight", weightTexels);
                    const materials = (change === "colorSampling" ? ["first", "second"] : ["first"]).map((name) => {
                        const box = BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, scene);
                        const mat = new BABYLON.OpenPBRMaterial(name, scene);
                        mat.specularColorTexture = color;
                        mat.specularWeightTexture = weight;
                        box.material = mat;
                        return mat;
                    });

                    // The scene makes textures of its own once its materials are ready, before the export starts.
                    await scene.whenReadyAsync();
                    // A raw texture clamps by default.
                    const setColorSampling = (changed: boolean) => {
                        color.updateSamplingMode(changed ? BABYLON.Texture.NEAREST_SAMPLINGMODE : BABYLON.Texture.BILINEAR_SAMPLINGMODE);
                        color.coordinatesIndex = changed ? 1 : 0;
                        color.wrapU = changed ? BABYLON.Texture.MIRROR_ADDRESSMODE : BABYLON.Texture.CLAMP_ADDRESSMODE;
                        color.uOffset = changed ? 0.25 : 0;
                    };
                    let changed = false;
                    const observer = scene.onNewTextureAddedObservable.add((texture) => {
                        queueMicrotask(() => {
                            if (texture.name === "SpecularColorTexture") {
                                scene.onNewTextureAddedObservable.remove(observer);
                                changed = true;
                                if (change === "disposeWeight") {
                                    materials[0].specularWeightTexture = createTexture("other", weightTexels);
                                    weight.dispose();
                                } else {
                                    setColorSampling(true);
                                }
                            }
                        });
                    });
                    // The color map gets its sampling back once the first material is exported.
                    const extensions = (BABYLON as unknown as { GLTF2: { Exporter: { Extensions: Record<string, { prototype: Record<string, unknown> }> } } }).GLTF2.Exporter
                        .Extensions;
                    const prototype = extensions.KHR_materials_sheen.prototype;
                    const postExportMaterialAsync = prototype.postExportMaterialAsync as (...args: unknown[]) => Promise<unknown>;
                    prototype.postExportMaterialAsync = async function (this: unknown, context: string, node: unknown, material: { name: string }) {
                        const result = await postExportMaterialAsync.call(this, context, node, material);
                        if (change === "colorSampling" && material.name === "first") {
                            setColorSampling(false);
                        }
                        return result;
                    };

                    type TextureInfo = { index: number; texCoord?: number; extensions?: Record<string, unknown> };
                    const exportAsync = async () => {
                        try {
                            const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                            const json = JSON.parse(exported.files["rt.gltf"] as string);
                            return {
                                colors: json.materials.map((material: { name: string; extensions: { KHR_materials_specular: { specularColorTexture: TextureInfo } } }) => {
                                    const info = material.extensions.KHR_materials_specular.specularColorTexture;
                                    const sampler = json.samplers?.[json.textures[info.index].sampler] ?? {};
                                    return {
                                        name: material.name,
                                        minFilter: (sampler.minFilter ?? null) as number | null,
                                        wrapS: (sampler.wrapS ?? null) as number | null,
                                        texCoord: info.texCoord ?? 0,
                                        transformed: !!info.extensions?.KHR_texture_transform,
                                    };
                                }),
                            };
                        } catch (e) {
                            return { error: String(e) };
                        }
                    };
                    const outcome = await Promise.race([exportAsync(), new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
                    return { changed, ...outcome };
                },
                { change, weightTexels: WeightTexels, colorTexels: ColorTexels }
            );

            expect(result.changed, "the material changed during the bake").toBe(true);
            if (change === "disposeWeight") {
                // The weight map the export started with can no longer load, so the export fails rather than waits.
                expect(result).toMatchObject({ error: expect.stringContaining("disposed") });
            } else {
                // The copy gets the filtering, UV set, wrapping and transform the color map had when the bake started,
                // and so does the second material, which samples the color map the same way and shares the copy.
                const sampledAsBefore = { minFilter: 9729, wrapS: 33071, texCoord: 0, transformed: false }; // LINEAR, CLAMP_TO_EDGE
                expect(result).toMatchObject({
                    colors: [
                        { name: "first", ...sampledAsBefore },
                        { name: "second", ...sampledAsBefore },
                    ],
                });
            }
        });
    }

    test("stops waiting for a specular map when the export fails", async () => {
        const result = await page.evaluate(async () => {
            const scene = window.scene!;
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
            box.material = mat;
            // A map without an image, which the export waits for while something loads into the scene.
            const pending = new BABYLON.Texture(null, scene);
            pending.name = "pending";
            pending.isBlocking = false;
            mat.specularWeightTexture = pending;
            // Make another extension reject while the export waits for it.
            const extensions = (BABYLON as unknown as { GLTF2: { Exporter: { Extensions: Record<string, { prototype: Record<string, unknown> }> } } }).GLTF2.Exporter.Extensions;
            extensions.KHR_materials_sheen.prototype.postExportMaterialAdditionalTexturesAsync = async () => {
                await new Promise((resolve) => setTimeout(resolve, 100));
                throw new Error("Forced export failure");
            };

            await scene.whenReadyAsync();
            const loading = {};
            scene.addPendingData(loading);
            const errorObservers = BABYLON.Texture.OnTextureLoadErrorObservable.observers.length;
            const dataLoadedObservers = scene.onDataLoadedObservable.observers.length;
            let error: string | null = null;
            try {
                await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true });
            } catch (e) {
                error = String(e);
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
            const result = {
                error,
                errorObservers,
                errorObserversAfter: BABYLON.Texture.OnTextureLoadErrorObservable.observers.length,
                dataLoadedObservers,
                dataLoadedObserversAfter: scene.onDataLoadedObservable.observers.length,
                loadObserversAfter: pending.onLoadObservable.observers.length,
                disposeObserversAfter: pending.onDisposeObservable.observers.length,
            };
            scene.removePendingData(loading);
            return result;
        });

        expect(result.error, "the export fails").toContain("Forced export failure");
        // Nothing the export subscribed is left on the texture or the global error observable.
        expect(result.errorObserversAfter).toBe(result.errorObservers);
        expect(result.dataLoadedObserversAfter).toBe(result.dataLoadedObservers);
        expect(result.loadObserversAfter).toBe(0);
        expect(result.disposeObserversAfter).toBe(0);
    });

    // Exports an OpenPBR material whose specular maps are both baked, a weight map read from red and a color map that
    // stores linear RGB, both with the texels of the weight map, whose alpha is below one, as they are or with the given
    // change: every shader failing once the scene is ready, or one of the maps changed, to a weight map in an sRGB buffer,
    // which the GPU decodes, or to maps WebGL cannot read back directly, which are read back by rendering them: a
    // luminance weight map, an RGB565 weight map (whose 5-bit red is Rgb565Reds), or a dark RGB float color map. The
    // export can start with the engine in states other than its defaults (callerStates): blending, without depth test or
    // depth write, culling front faces wound clockwise, with a z offset and a stencil state, or once the engine has reset the
    // states it caches (resetStates). It can also start without waiting for the scene to be ready, whose material then need
    // not compile (exportWithoutWaitingForScene). Returns the
    // texels of the exported weight and color images, the states of the engine before and after the export, and its WebGL
    // version, or how the export ended otherwise.
    const evaluateBakedSpecularExportAsync = async (
        change: "none" | "shaderFailure" | "srgbBufferWeight" | "luminanceWeight" | "rgb565Weight" | "rgbFloatColor",
        { callerStates = false, resetStates = false, exportWithoutWaitingForScene = false } = {}
    ) =>
        await page.evaluate(
            async ({ change, callerStates, resetStates, exportWithoutWaitingForScene, weightTexels, darkFloatColors, rgb565Reds }) => {
                const scene = window.scene!;
                const engine = scene.getEngine();
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                box.material = mat;
                const createTexture = (name: string, srgbBuffer = false) => {
                    const RGBA = BABYLON.Constants.TEXTUREFORMAT_RGBA;
                    const texels = new Uint8Array(weightTexels.flat());
                    const texture = new BABYLON.RawTexture(texels, 2, 2, RGBA, scene, false, false, undefined, undefined, undefined, srgbBuffer);
                    texture.name = name;
                    return texture;
                };
                if (change === "luminanceWeight") {
                    // One row, so that the rows of single bytes need no alignment.
                    const luminance = new Uint8Array(weightTexels.map((texel) => texel[0]));
                    mat.specularWeightTexture = BABYLON.RawTexture.CreateLuminanceTexture(luminance, 4, 1, scene, false, false, BABYLON.Texture.NEAREST_SAMPLINGMODE);
                    mat.specularWeightTexture.name = "weight";
                } else if (change === "rgb565Weight") {
                    // A green and blue of their own, which the weight leaves out.
                    const texels = new Uint16Array(rgb565Reds.map((red, i) => (red << 11) | ((10 * i + 5) << 5) | (31 - i)));
                    const RGB = BABYLON.Constants.TEXTUREFORMAT_RGB;
                    const RGB565 = BABYLON.Constants.TEXTURETYPE_UNSIGNED_SHORT_5_6_5;
                    mat.specularWeightTexture = new BABYLON.RawTexture(texels, 2, 2, RGB, scene, false, false, BABYLON.Texture.NEAREST_SAMPLINGMODE, RGB565);
                    mat.specularWeightTexture.name = "weight";
                } else {
                    mat.specularWeightTexture = createTexture("weight", change === "srgbBufferWeight");
                    if (change === "srgbBufferWeight" && !mat.specularWeightTexture.getInternalTexture()!._useSRGBBuffer) {
                        return { outcome: { unsupported: true } };
                    }
                }
                if (change === "rgbFloatColor") {
                    if (!engine.getCaps().textureFloat) {
                        return { outcome: { unsupported: true } };
                    }
                    // Sampled without filtering, which float textures need on engines that cannot filter them.
                    const floats = new Float32Array(darkFloatColors.flat());
                    const RGB = BABYLON.Constants.TEXTUREFORMAT_RGB;
                    mat.specularColorTexture = new BABYLON.RawTexture(
                        floats,
                        2,
                        2,
                        RGB,
                        scene,
                        false,
                        false,
                        BABYLON.Texture.NEAREST_SAMPLINGMODE,
                        BABYLON.Constants.TEXTURETYPE_FLOAT
                    );
                    mat.specularColorTexture.name = "color";
                } else {
                    mat.specularColorTexture = createTexture("color");
                }
                mat.specularColorTexture.gammaSpace = false;

                // The scene compiles the shaders of its material, before the export starts.
                if (!exportWithoutWaitingForScene) {
                    await scene.whenReadyAsync();
                }
                // States other than the defaults, as the engine can have them between the draws of a frame.
                const callerStencil = new BABYLON.StencilState();
                if (resetStates) {
                    // The engine forgets the states it set, until it sets them again.
                    engine.wipeCaches(true);
                }
                if (callerStates) {
                    engine.setAlphaMode(BABYLON.Constants.ALPHA_COMBINE);
                    engine.setState(true, 2, false, true, false, callerStencil);
                    engine.setDepthBuffer(false);
                    engine.setDepthWrite(false);
                }
                const readStates = () => {
                    const { depthTest, depthMask, depthFunc, cull, cullFace, frontFace, zOffset } = engine.depthCullingState;
                    const stencil = engine.stencilStateComposer.stencilMaterial === callerStencil;
                    return { alphaMode: engine.getAlphaMode(), depthTest, depthMask, depthFunc, cull, cullFace, frontFace, zOffset, stencil };
                };
                const statesBefore = readStates();
                if (change === "shaderFailure") {
                    // Every shader compiled from now on fails, as one that fails to compile or link does.
                    (engine as unknown as { _preparePipelineContextAsync: () => never })._preparePipelineContextAsync = () => {
                        throw new Error("Forced shader failure");
                    };
                }
                const outcome = await Promise.race([
                    BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene }).then(
                        (exported) => ({ exported }),
                        (e) => ({ error: String(e) })
                    ),
                    new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
                ]);
                if (!("exported" in outcome)) {
                    return { outcome };
                }
                const statesAfter = readStates();
                // A clear applies the states the export left to the WebGL context, which reports whether they are valid.
                const gl = (engine as unknown as { _gl?: WebGLRenderingContext })._gl;
                let afterClear = null;
                if (gl) {
                    for (let pending = 8; pending > 0 && gl.getError() !== gl.NO_ERROR; pending--) {
                        // Drop the errors of earlier calls.
                    }
                    engine.clear(new BABYLON.Color4(0, 0, 0, 1), true, true);
                    afterClear = { error: gl.getError(), blend: gl.isEnabled(gl.BLEND) };
                }
                const exported = outcome.exported;
                const json = JSON.parse(exported.files["rt.gltf"] as string);
                const specular = json.materials[0].extensions.KHR_materials_specular;
                // The texels of an exported image, read back as the glTF loader loads it, which keeps the color of texels
                // with a low alpha, unlike a 2D canvas.
                const readImageAsync = async (info: { index: number }) => {
                    const blob = exported.files[json.images[json.textures[info.index].source].uri] as Blob;
                    const texture = new BABYLON.Texture("data:image", scene, {
                        noMipmap: true,
                        invertY: false,
                        samplingMode: BABYLON.Texture.NEAREST_SAMPLINGMODE,
                        buffer: new Uint8Array(await blob.arrayBuffer()),
                        mimeType: "image/png",
                    });
                    await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([texture], resolve));
                    const pixels = (await texture.readPixels()) as Uint8Array;
                    texture.dispose();
                    return [0, 1, 2, 3].map((i) => Array.from(pixels.slice(i * 4, i * 4 + 4)));
                };
                return {
                    outcome: { error: null },
                    statesBefore,
                    statesAfter,
                    afterClear,
                    webGLVersion: engine.version,
                    weight: await readImageAsync(specular.specularTexture),
                    color: await readImageAsync(specular.specularColorTexture),
                };
            },
            { change, callerStates, resetStates, exportWithoutWaitingForScene, weightTexels: WeightTexels, darkFloatColors: DarkFloatColors, rgb565Reds: Rgb565Reds }
        );

    // The texels of the baked specular images: the weight map has the red of its texels in every channel, and the color
    // map the sRGB encoding of their RGB, which it stores linear, with their alpha.
    const encodeFloatSRGB = (value: number) => Math.round((value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055) * 255);
    const encodeSRGB = (byte: number) => encodeFloatSRGB(byte / 255);
    const decodeSRGB = (byte: number) => {
        const value = byte / 255;
        return Math.round((value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) * 255);
    };
    const repackedWeightTexels = WeightTexels.map((texel) => [texel[0], texel[0], texel[0], texel[0]]);
    const encodedColorTexels = WeightTexels.map((texel) => [...texel.slice(0, 3).map(encodeSRGB), texel[3]]);

    // A weight map read back directly, or a luminance one, which is read back by rendering it.
    for (const change of ["none", "luminanceWeight"] as const) {
        test(`bakes the specular maps the same whatever the states of the engine, and keeps them (${change})`, async () => {
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            const result = await evaluateBakedSpecularExportAsync(change, { callerStates: true });

            expect(result.outcome).toEqual({ error: null });
            // The states differ from those the readback that renders draws with (no blending, no culling, and depth test
            // and write on once it is done), and the export keeps them.
            expect(result.statesBefore, "the states of the engine before the export").toMatchObject({
                alphaMode: 2, // ALPHA_COMBINE
                depthTest: false,
                depthMask: false,
                cull: true,
                zOffset: 2,
                stencil: true,
            });
            expect(result.statesAfter, "the states of the engine after the export").toEqual(result.statesBefore);
            expectTexelsClose(result.weight!, repackedWeightTexels, 1, "the repacked weight map");
            expectTexelsClose(result.color!, encodedColorTexels, 1, "the encoded color map");
        });
    }

    test("leaves the states an engine has not set yet as the readback that renders sets them", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        // The export starts once the engine has reset its states, so it has no alpha mode, cull face or front face yet.
        const result = await evaluateBakedSpecularExportAsync("luminanceWeight", { resetStates: true });

        expect(result.outcome).toEqual({ error: null });
        expect(result.statesBefore, "the states of the engine before the export").toMatchObject({ alphaMode: -1, cullFace: null, frontFace: null });
        // A clear then applies valid states, without blending, as the readback left them.
        expect(result.afterClear, "the WebGL error and blending after a clear").toEqual({ error: 0, blend: false });
        expectTexelsClose(result.weight!, repackedWeightTexels, 1, "the repacked weight map");
        expectTexelsClose(result.color!, encodedColorTexels, 1, "the encoded color map");
    });

    test("bakes the specular maps on an engine that cannot compile shaders", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateBakedSpecularExportAsync("shaderFailure");

        // The bakes compile no shader, so the export neither waits for one nor fails.
        expect(result.outcome).toEqual({ error: null });
        expectTexelsClose(result.weight!, repackedWeightTexels, 1, "the repacked weight map");
        expectTexelsClose(result.color!, encodedColorTexels, 1, "the encoded color map");
    });

    test("repacks the weight the GPU decodes from a weight map in an sRGB buffer", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateBakedSpecularExportAsync("srgbBufferWeight");

        test.skip("unsupported" in result.outcome, "sRGB buffers are not supported");
        expect(result.outcome).toEqual({ error: null });
        // The renderer samples the weight decoded from sRGB, which the exported alpha must hold as glTF reads it.
        expectTexelsClose(
            result.weight!,
            WeightTexels.map((texel) => Array(4).fill(decodeSRGB(texel[0]))),
            1,
            "the repacked weight map"
        );
    });

    test("repacks the weight of a luminance weight map, which WebGL cannot read back directly", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateBakedSpecularExportAsync("luminanceWeight");

        // Read back as luminance in red, green and blue, rather than the zeros of a framebuffer WebGL cannot render to.
        expect(result.outcome).toEqual({ error: null });
        expectTexelsClose(result.weight!, repackedWeightTexels, 1, "the repacked weight map");
        expectTexelsClose(result.color!, encodedColorTexels, 1, "the encoded color map");
    });

    test("repacks the weight of an RGB565 weight map, which WebGL cannot read back directly", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateBakedSpecularExportAsync("rgb565Weight");

        // Read back as bytes by rendering it, rather than the zeros of a read as floats, which WebGL rejects.
        expect(result.outcome).toEqual({ error: null });
        expectTexelsClose(
            result.weight!,
            Rgb565RedBytes.map((red) => Array(4).fill(red)),
            1,
            "the repacked weight map"
        );
        expectTexelsClose(result.color!, encodedColorTexels, 1, "the encoded color map");
    });

    // WebGL 1 has no texelFetch, which the readback that renders uses on WebGL 2.
    for (const change of ["luminanceWeight", "rgbFloatColor"] as const) {
        test(`bakes on WebGL 1 the specular maps it cannot read back directly (${change})`, async () => {
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            // A WebGL 1 engine replaces the page's, on a canvas of its own, as the page's canvas has a WebGL 2 context.
            await page.evaluate(evaluateDisposeEngine);
            await page.evaluate(() => {
                const canvas = document.getElementById("babylon-canvas")!;
                canvas.replaceWith(canvas.cloneNode());
                window.scene = null;
            });
            await page.evaluate(evaluateInitEngine, { engineName: "webgl1" });
            await page.evaluate(evaluateCreateScene);
            // The OpenPBR shaders do not compile on WebGL 1, which the bakes do not depend on.
            const result = await evaluateBakedSpecularExportAsync(change, { exportWithoutWaitingForScene: true });

            test.skip("unsupported" in result.outcome, "float textures are not supported on WebGL 1");
            expect(result.outcome).toEqual({ error: null });
            expect(result.webGLVersion, "the WebGL version of the engine").toBe(1);
            expectTexelsClose(result.weight!, repackedWeightTexels, 1, "the repacked weight map");
            expectTexelsClose(
                result.color!,
                change === "rgbFloatColor" ? DarkFloatColors.map((rgb) => [...rgb.map(encodeFloatSRGB), 255]) : encodedColorTexels,
                1,
                "the encoded color map"
            );
        });
    }

    test("encodes a dark RGB float color map, which WebGL cannot read back directly, from its linear values", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateBakedSpecularExportAsync("rgbFloatColor");

        // Each channel is the sRGB encoding of the linear value, within a level, not of the value quantized to a byte first
        // (a linear 0.002 is level 7 in sRGB, and level 13 once quantized to the linear level 1).
        expect(result.outcome).toEqual({ error: null });
        expectTexelsClose(
            result.color!,
            DarkFloatColors.map((rgb) => [...rgb.map(encodeFloatSRGB), 255]),
            1,
            "the encoded color map"
        );
        expectTexelsClose(result.weight!, repackedWeightTexels, 1, "the repacked weight map");
    });

    // A specular map whose image is replaced, by one that stores sRGB, once its texels are read back for its bake: a color
    // map that stores linear RGB by one in gamma space, which is exported as it is, or a weight map read from red by one
    // in an sRGB buffer, whose red the GPU decodes. The map is also the emission map, which is exported with the image it
    // had before the specular maps are.
    for (const slot of ["color", "weight"] as const) {
        test(`bakes the image that replaced the image of a specular map as it was read back (${slot})`, async () => {
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
            const result = await page.evaluate(
                async ({ slot, before, after }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    // A texture loaded from a PNG image of the texels, as the glTF loader loads one. The texels are opaque,
                    // so the canvas keeps their color.
                    const loadTextureAsync = async (name: string, texels: number[][], useSRGBBuffer: boolean) => {
                        const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                        canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(texels.flat()), 2, 2), 0, 0);
                        const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
                        const texture = new BABYLON.Texture(`data:${name}`, scene, {
                            noMipmap: true,
                            invertY: false,
                            samplingMode: BABYLON.Texture.NEAREST_SAMPLINGMODE,
                            buffer: new Uint8Array(await png.arrayBuffer()),
                            mimeType: "image/png",
                            useSRGBBuffer,
                        });
                        texture.name = name;
                        await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([texture], resolve));
                        return texture;
                    };
                    const map = await loadTextureAsync("map", before, false);
                    const replacement = await loadTextureAsync("replacement", after, slot === "weight");
                    if (slot === "color") {
                        map.gammaSpace = false;
                        mat.specularColorTexture = map;
                    } else {
                        mat.specularWeightTexture = map;
                    }
                    mat.emissionColorTexture = map;
                    await scene.whenReadyAsync();
                    // Replace the image once the texels of the map are read back, before the bake gets them.
                    let replaced: boolean | null = null;
                    const readPixels = map.readPixels;
                    map.readPixels = (...args: Parameters<typeof map.readPixels>) => {
                        const read = readPixels.apply(map, args);
                        if (replaced !== null || !read) {
                            return read;
                        }
                        replaced = false;
                        return read.then((data) => {
                            replaced = map.replaceImage(replacement);
                            return data;
                        });
                    };
                    const outcome = await Promise.race([
                        BABYLON.GLTF2Export.GLTFAsync(scene, "rt").then(
                            (exported) => ({ exported }),
                            (e) => ({ error: String(e) })
                        ),
                        new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
                    ]);
                    if (!("exported" in outcome)) {
                        return { replaced, outcome };
                    }
                    const exported = outcome.exported;
                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    const specular = json.materials[0].extensions.KHR_materials_specular;
                    const readImageAsync = async (info: { index: number }) => {
                        const blob = exported.files[json.images[json.textures[info.index].source].uri] as Blob;
                        const image = new BABYLON.Texture("data:image", scene, {
                            noMipmap: true,
                            invertY: false,
                            samplingMode: BABYLON.Texture.NEAREST_SAMPLINGMODE,
                            buffer: new Uint8Array(await blob.arrayBuffer()),
                            mimeType: "image/png",
                        });
                        await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([image], resolve));
                        const pixels = (await image.readPixels()) as Uint8Array;
                        // The next image of the same URL would otherwise share its internal texture.
                        image.dispose();
                        return [0, 1, 2, 3].map((i) => Array.from(pixels.slice(i * 4, i * 4 + 4)));
                    };
                    return {
                        replaced,
                        outcome: { error: null },
                        texels: await readImageAsync(slot === "color" ? specular.specularColorTexture : specular.specularTexture),
                        emission: await readImageAsync(json.materials[0].emissiveTexture),
                    };
                },
                { slot, before: ColorTexels, after: ReplacementTexels }
            );

            expect(result.replaced, "the image was replaced as the texels were read back").toBe(true);
            expect(result.outcome).toEqual({ error: null });
            // The texels of the replacement: its color as it stores it, or its red decoded from sRGB in every channel.
            const expected = slot === "color" ? ReplacementTexels : ReplacementTexels.map((texel) => Array(4).fill(decodeSRGB(texel[0])));
            expectTexelsClose(result.texels!, expected, 1, `the exported ${slot} map`);
            // The emission map keeps the image it was exported with.
            expectTexelsClose(result.emission!, ColorTexels, 0, "the exported emission map");
        });
    }

    // A specular color map that stores sRGB, loaded from a URL, whose image is replaced by one that stores linear RGB while
    // the export looks up the image file, which fails. The texels the export then reads back are those of the new image,
    // which the export must bake as it would any linear map, rather than write as the image it decided to write as it is.
    test("bakes the linear image that replaced a specular color map exported as it is while its image file was looked up", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await page.evaluate(
            async ({ before, after }) => {
                const scene = window.scene!;
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                box.material = mat;
                const createPngAsync = async (texels: number[][]) => {
                    const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(texels.flat()), 2, 2), 0, 0);
                    return await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
                };
                const options = { noMipmap: true, invertY: false, samplingMode: BABYLON.Texture.NEAREST_SAMPLINGMODE };
                // The map keeps no bytes, so the export looks its image file up at its URL.
                const url = URL.createObjectURL(await createPngAsync(before));
                const map = new BABYLON.Texture(url, scene, options);
                map.name = "map";
                const replacement = new BABYLON.Texture("data:replacement", scene, {
                    ...options,
                    buffer: new Uint8Array(await (await createPngAsync(after)).arrayBuffer()),
                    mimeType: "image/png",
                });
                replacement.gammaSpace = false;
                await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([map, replacement], resolve));
                mat.specularColorTexture = map;
                await scene.whenReadyAsync();
                let replaced: boolean | null = null;
                const loadFileAsync = BABYLON.Tools.LoadFileAsync;
                BABYLON.Tools.LoadFileAsync = (async (...args: Parameters<typeof loadFileAsync>) => {
                    if (args[0] === url && replaced === null) {
                        replaced = map.replaceImage(replacement);
                        throw new Error("The image file is unreachable");
                    }
                    return await loadFileAsync.apply(BABYLON.Tools, args);
                }) as typeof loadFileAsync;
                try {
                    const outcome = await Promise.race([
                        BABYLON.GLTF2Export.GLTFAsync(scene, "rt").then(
                            (exported) => ({ exported }),
                            (e) => ({ error: String(e) })
                        ),
                        new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
                    ]);
                    if (!("exported" in outcome)) {
                        return { replaced, outcome };
                    }
                    const json = JSON.parse(outcome.exported.files["rt.gltf"] as string);
                    const info = json.materials[0].extensions.KHR_materials_specular.specularColorTexture;
                    const blob = outcome.exported.files[json.images[json.textures[info.index].source].uri] as Blob;
                    const image = new BABYLON.Texture("data:image", scene, { ...options, buffer: new Uint8Array(await blob.arrayBuffer()), mimeType: "image/png" });
                    await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([image], resolve));
                    const pixels = (await image.readPixels()) as Uint8Array;
                    image.dispose();
                    return { replaced, outcome: { error: null }, texels: [0, 1, 2, 3].map((i) => Array.from(pixels.slice(i * 4, i * 4 + 4))) };
                } finally {
                    BABYLON.Tools.LoadFileAsync = loadFileAsync;
                    URL.revokeObjectURL(url);
                }
            },
            { before: ColorTexels, after: ReplacementTexels }
        );

        expect(result.replaced, "the image was replaced as its file was looked up").toBe(true);
        expect(result.outcome).toEqual({ error: null });
        // The sRGB encoding of the linear RGB of the replacement, with its alpha.
        expectTexelsClose(
            result.texels!,
            ReplacementTexels.map((texel) => [...texel.slice(0, 3).map(encodeSRGB), texel[3]]),
            1,
            "the exported color map"
        );
    });

    // A specular color map that stores sRGB, loaded from a URL without its bytes, whose image is replaced by another one that
    // stores sRGB: while the export looks up its image file, which succeeds, by an image sampled with other filtering; or, as
    // the map is also the emission map, while the export reads it back for the emission, as its file cannot be fetched, by an
    // image sampled the same way. Returns the exported specular color and emission texture infos, their samplers' filtering,
    // the number of glTF textures, and the texels of the specular color image.
    const evaluateReplacedAsStoredColorMapAsync = async (when: "successfulLookup" | "emissionReadback") =>
        await page.evaluate(
            async ({ when, before, after }) => {
                const scene = window.scene!;
                const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                box.material = mat;
                const createPngAsync = async (texels: number[][]) => {
                    const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(texels.flat()), 2, 2), 0, 0);
                    return await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
                };
                const options = { noMipmap: true, invertY: false, samplingMode: BABYLON.Texture.NEAREST_SAMPLINGMODE };
                // A PNG image, which the file looked up at its URL, which has no extension, is known to be.
                const url = URL.createObjectURL(await createPngAsync(before));
                const map = new BABYLON.Texture(url, scene, { ...options, mimeType: "image/png" });
                map.name = "map";
                const replacement = new BABYLON.Texture("data:replacement", scene, {
                    ...options,
                    samplingMode: when === "successfulLookup" ? BABYLON.Texture.BILINEAR_SAMPLINGMODE : BABYLON.Texture.NEAREST_SAMPLINGMODE,
                    buffer: new Uint8Array(await (await createPngAsync(after)).arrayBuffer()),
                    mimeType: "image/png",
                });
                await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([map, replacement], resolve));
                mat.specularColorTexture = map;
                if (when === "emissionReadback") {
                    mat.emissionColorTexture = map;
                }
                await scene.whenReadyAsync();
                let replaced: boolean | null = null;
                const loadFileAsync = BABYLON.Tools.LoadFileAsync;
                BABYLON.Tools.LoadFileAsync = (async (...args: Parameters<typeof loadFileAsync>) => {
                    if (args[0] === url) {
                        if (when === "emissionReadback") {
                            throw new Error("The image file is unreachable");
                        }
                        if (replaced === null) {
                            replaced = map.replaceImage(replacement);
                        }
                    }
                    return await loadFileAsync.apply(BABYLON.Tools, args);
                }) as typeof loadFileAsync;
                const readPixels = map.readPixels;
                map.readPixels = (...args: Parameters<typeof map.readPixels>) => {
                    const read = readPixels.apply(map, args);
                    if (when !== "emissionReadback" || replaced !== null || !read) {
                        return read;
                    }
                    replaced = false;
                    return read.then((data) => {
                        replaced = map.replaceImage(replacement);
                        return data;
                    });
                };
                try {
                    const outcome = await Promise.race([
                        BABYLON.GLTF2Export.GLTFAsync(scene, "rt").then(
                            (exported) => ({ exported }),
                            (e) => ({ error: String(e) })
                        ),
                        new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
                    ]);
                    if (!("exported" in outcome)) {
                        return { replaced, outcome };
                    }
                    const json = JSON.parse(outcome.exported.files["rt.gltf"] as string);
                    const color = json.materials[0].extensions.KHR_materials_specular.specularColorTexture;
                    const emission = json.materials[0].emissiveTexture ?? null;
                    const magFilter = (info: { index: number }) => (json.samplers?.[json.textures[info.index].sampler] ?? {}).magFilter ?? null;
                    const blob = outcome.exported.files[json.images[json.textures[color.index].source].uri] as Blob;
                    const image = new BABYLON.Texture("data:image", scene, { ...options, buffer: new Uint8Array(await blob.arrayBuffer()), mimeType: "image/png" });
                    await new Promise<void>((resolve) => BABYLON.Texture.WhenAllReady([image], resolve));
                    const pixels = (await image.readPixels()) as Uint8Array;
                    image.dispose();
                    return {
                        replaced,
                        outcome: { error: null },
                        colorIndex: color.index as number,
                        colorMagFilter: magFilter(color) as number | null,
                        emissionIndex: (emission?.index ?? null) as number | null,
                        textureCount: json.textures.length as number,
                        texels: [0, 1, 2, 3].map((i) => Array.from(pixels.slice(i * 4, i * 4 + 4))),
                    };
                } finally {
                    BABYLON.Tools.LoadFileAsync = loadFileAsync;
                    URL.revokeObjectURL(url);
                }
            },
            { when, before: ColorTexels, after: ReplacementTexels }
        );

    test("exports a specular color map as it is with the sampler of the image it was decided for, when it gets another image while its file is looked up", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateReplacedAsStoredColorMapAsync("successfulLookup");

        expect(result.replaced, "the image was replaced as its file was looked up").toBe(true);
        expect(result.outcome).toEqual({ error: null });
        // The image looked up, the original one, with its nearest filtering, rather than the bilinear filtering of the replacement.
        expect(result.colorMagFilter, "the magnification filter of the specular color texture").toBe(9728); // NEAREST
        expectTexelsClose(result.texels!, ColorTexels, 0, "the exported color map");
    });

    test("binds as the specular color map the export of the image an emission map read back of the map got while it was read back", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await evaluateReplacedAsStoredColorMapAsync("emissionReadback");

        expect(result.replaced, "the image was replaced as the emission map was read back").toBe(true);
        expect(result.outcome).toEqual({ error: null });
        // The emission export wrote the replacement, which is the image the specular color slot decides for, so both share it.
        expect(result.emissionIndex, "the emission texture").toBe(result.colorIndex);
        expect(result.textureCount, "the number of glTF textures").toBe(1);
        expectTexelsClose(result.texels!, ReplacementTexels, 0, "the exported color map");
    });

    // One OpenPBR material shared by two boxes, only one of which has the UV set (TEXCOORD_1) of a specular map, exported
    // in both orders, as a material is exported for the first primitive that uses it. Its emission map is on TEXCOORD_0,
    // which both boxes have.
    for (const slot of ["weight", "color"] as const) {
        for (const first of ["with", "without"] as const) {
            test(`references a specular ${slot} map only on a primitive with its UV set (${first} it first)`, async () => {
                const result = await page.evaluate(
                    async ({ slot, first, weightTexels, colorTexels }) => {
                        const scene = window.scene!;
                        const mat = new BABYLON.OpenPBRMaterial("shared", scene);
                        mat.specularWeight = 0.5;
                        mat.specularColor = new BABYLON.Color3(1, 0.5, 0.25);
                        const map = new BABYLON.RawTexture(
                            new Uint8Array((slot === "weight" ? weightTexels : colorTexels).flat()),
                            2,
                            2,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            false,
                            false,
                            BABYLON.Texture.BILINEAR_SAMPLINGMODE
                        );
                        map.coordinatesIndex = 1;
                        if (slot === "weight") {
                            mat.specularWeightTexture = map;
                        } else {
                            mat.specularColorTexture = map;
                        }
                        mat.emissionColorTexture = new BABYLON.RawTexture(
                            new Uint8Array(colorTexels.flat()),
                            2,
                            2,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            false,
                            false,
                            BABYLON.Texture.BILINEAR_SAMPLINGMODE
                        );
                        // The specular textures baked for the export: the weight map, read from red, is repacked.
                        // Each bake makes a texture named after it, which carries its sampling.
                        let bakes = 0;
                        scene.onNewTextureAddedObservable.add((texture) => {
                            queueMicrotask(() => {
                                if (texture.name.startsWith("Specular")) {
                                    bakes++;
                                }
                            });
                        });
                        const createBox = (name: string, uv2: boolean) => {
                            const box = BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, scene);
                            if (uv2) {
                                box.setVerticesData(BABYLON.VertexBuffer.UV2Kind, box.getVerticesData(BABYLON.VertexBuffer.UVKind)!);
                            }
                            box.material = mat;
                            return box;
                        };
                        // The scene's nodes are exported in the order they were created.
                        if (first === "with") {
                            createBox("withUV2", true);
                            createBox("withoutUV2", false);
                        } else {
                            createBox("withoutUV2", false);
                            createBox("withUV2", true);
                        }
                        const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
                        const json = JSON.parse(exported.files["rt.gltf"] as string);
                        // The texCoord of every texture a material references, which its primitive must have.
                        const texCoords = (value: unknown, key = ""): number[] =>
                            typeof value !== "object" || value === null
                                ? []
                                : key.endsWith("Texture") && "index" in value
                                  ? [((value as { texCoord?: number }).texCoord ?? 0) as number]
                                  : Object.entries(value).flatMap(([k, v]) => texCoords(v, k));
                        const primitive = (name: string) => {
                            const node = json.nodes.find((n: { name: string }) => n.name === name);
                            const p = json.meshes[node.mesh].primitives[0];
                            const material = json.materials[p.material];
                            const specular = material.extensions?.KHR_materials_specular ?? {};
                            return {
                                material: p.material as number,
                                attributes: Object.keys(p.attributes).filter((a) => a.startsWith("TEXCOORD")),
                                missingTexCoords: texCoords(material).filter((texCoord) => !(`TEXCOORD_${texCoord}` in p.attributes)),
                                specularFactor: (specular.specularFactor ?? null) as number | null,
                                specularColorFactor: (specular.specularColorFactor ?? null) as number[] | null,
                                specularTexture: specular.specularTexture ?? null,
                                specularColorTexture: specular.specularColorTexture ?? null,
                                emissiveTexture: (material.emissiveTexture?.index ?? null) as number | null,
                            };
                        };
                        return {
                            withUV2: primitive("withUV2"),
                            withoutUV2: primitive("withoutUV2"),
                            materialCount: json.materials.length as number,
                            imageCount: (json.images?.length ?? 0) as number,
                            bakes,
                        };
                    },
                    { slot, first, weightTexels: WeightTexels, colorTexels: ColorTexels }
                );

                const factors = { specularFactor: 0.5, specularColorFactor: [1, 0.5, 0.25] };
                const mapSlot = slot === "weight" ? "specularTexture" : "specularColorTexture";
                const otherSlot = slot === "weight" ? "specularColorTexture" : "specularTexture";
                // The primitive with the UV set references the map on it.
                expect(result.withUV2).toMatchObject({ ...factors, attributes: ["TEXCOORD_0", "TEXCOORD_1"], missingTexCoords: [], [otherSlot]: null });
                expect(result.withUV2[mapSlot], "the map is referenced where it can be sampled").toMatchObject({ texCoord: 1 });
                // The other keeps the factors, without the map. It keeps TEXCOORD_0 only when the material needs it,
                // as for the material exported first.
                expect(result.withoutUV2).toMatchObject({ ...factors, missingTexCoords: [], specularTexture: null, specularColorTexture: null });
                expect(result.withoutUV2.attributes).not.toContain("TEXCOORD_1");
                expect(result.materialCount).toBe(2);
                // Both glTF materials share the emission map, and the specular map is exported and baked once.
                expect(result.withUV2.emissiveTexture).not.toBeNull();
                expect(result.withoutUV2.emissiveTexture).toBe(result.withUV2.emissiveTexture);
                expect(result.imageCount, "the specular and emission maps are each exported once").toBe(2);
                expect(result.bakes).toBe(slot === "weight" ? 1 : 0);
            });
        }
    }

    // An OpenPBR specular weight map on TEXCOORD_1 of a material whose primitives all lack it: a texture without an
    // image, which the export would wait for, or a weight map read from red, which it would repack, also when a line
    // mesh with TEXCOORD_1 shares the material, as a line mesh is exported with a material of its own.
    for (const map of ["noSource", "red", "redWithLines"] as const) {
        test(`leaves out a specular map that no primitive can sample (${map})`, async () => {
            const result = await page.evaluate(
                async ({ map, weightTexels }) => {
                    const scene = window.scene!;
                    const mat = new BABYLON.OpenPBRMaterial("shared", scene);
                    mat.specularWeight = 0.5;
                    let texture: InstanceType<typeof BABYLON.Texture>;
                    if (map === "noSource") {
                        texture = new BABYLON.Texture(null, scene);
                        texture.isBlocking = false;
                    } else {
                        texture = new BABYLON.RawTexture(
                            new Uint8Array(weightTexels.flat()),
                            2,
                            2,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            scene,
                            false,
                            false,
                            BABYLON.Texture.BILINEAR_SAMPLINGMODE
                        );
                    }
                    texture.name = "unsampled";
                    texture.coordinatesIndex = 1;
                    mat.specularWeightTexture = texture;
                    for (const name of ["first", "second"]) {
                        BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, scene).material = mat;
                    }
                    if (map === "redWithLines") {
                        const lines = BABYLON.MeshBuilder.CreateLines("lines", { points: [BABYLON.Vector3.Zero(), BABYLON.Vector3.One()] }, scene);
                        lines.setVerticesData(BABYLON.VertexBuffer.UV2Kind, [0, 0, 1, 1]);
                        lines.material = mat;
                        // A line mesh draws its material as lines; draw the boxes as triangles still.
                        mat.fillMode = BABYLON.Material.TriangleFillMode;
                    }
                    const warnings: string[] = [];
                    const warn = BABYLON.Logger.Warn;
                    BABYLON.Logger.Warn = (message, limit) => {
                        if (typeof message === "string" && message.includes("KHR_materials_specular")) {
                            warnings.push(message);
                        }
                        warn(message, limit);
                    };
                    // Each bake makes a texture named after it, which carries its sampling.
                    let bakes = 0;
                    scene.onNewTextureAddedObservable.add((texture) => {
                        queueMicrotask(() => {
                            if (texture.name.startsWith("Specular")) {
                                bakes++;
                            }
                        });
                    });
                    // The export would wait ten seconds for a texture without an image.
                    const outcome = await Promise.race([
                        BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                            (exported) => ({ json: JSON.parse(exported.files["rt.gltf"] as string), error: null }),
                            (e) => ({ json: null, error: String(e) })
                        ),
                        new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
                    ]);
                    BABYLON.Logger.Warn = warn;
                    if (!("json" in outcome) || !outcome.json) {
                        return { outcome };
                    }
                    const json = outcome.json;
                    return {
                        outcome: { error: null },
                        warnings,
                        bakes,
                        materials: json.materials.map((m: { extensions?: Record<string, unknown> }) => m.extensions?.KHR_materials_specular ?? null),
                        primitiveMaterials: json.meshes.map((mesh: { primitives: { material: number }[] }) => mesh.primitives[0].material),
                        imageCount: (json.images?.length ?? 0) as number,
                        textureCount: (json.textures?.length ?? 0) as number,
                    };
                },
                { map, weightTexels: WeightTexels }
            );

            expect(result.outcome, "the export neither waits for the map nor fails").toEqual({ error: null });
            expect(result.warnings, "the export does not warn about the map").toEqual([]);
            expect(result.bakes, "the map is not repacked").toBe(0);
            // One material for the boxes, with the specular factor and no map, and no image or texture for the map. The
            // line mesh has a material of its own.
            expect(result.materials).toHaveLength(map === "redWithLines" ? 2 : 1);
            expect(result.materials![0]).toMatchObject({ specularFactor: 0.5 });
            expect(result.materials![0]).not.toHaveProperty("specularTexture");
            expect(result.primitiveMaterials!.slice(0, 2)).toEqual([0, 0]);
            expect(result.imageCount).toBe(0);
            expect(result.textureCount).toBe(0);
        });
    }

    // A material loaded from glTF that a KHR_interactivity graph sets the metallic factor of, and another material that
    // the graph does not reference. Each gets a weight map read from red on TEXCOORD_1 and is shared by a box with
    // TEXCOORD_1 and a box without it; the loaded triangle, which has no UV set, also uses the first. The graph is
    // exported by the export plan of the imported graph.
    test("does not bind a specular map that only some primitives of a material KHR_interactivity references can sample", async () => {
        const result = await page.evaluate(
            async ({ weightTexels }) => {
                const scene = window.scene!;
                const positions = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
                const gltf = {
                    asset: { version: "2.0" },
                    extensionsUsed: ["KHR_interactivity"],
                    buffers: [{ byteLength: positions.length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...positions))}` }],
                    bufferViews: [{ buffer: 0, byteLength: positions.length }],
                    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
                    materials: [{ name: "referenced", pbrMetallicRoughness: { metallicFactor: 1 } }],
                    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
                    nodes: [{ name: "triangle", mesh: 0 }],
                    scenes: [{ nodes: [0] }],
                    scene: 0,
                    extensions: {
                        KHR_interactivity: {
                            graphs: [
                                {
                                    types: [{ signature: "float" }],
                                    declarations: [{ op: "event/onStart" }, { op: "pointer/set" }],
                                    nodes: [
                                        { declaration: 0, flows: { out: { node: 1 } } },
                                        {
                                            declaration: 1,
                                            configuration: { pointer: { value: ["/materials/0/pbrMetallicRoughness/metallicFactor"] }, type: { value: [0] } },
                                            values: { value: { type: 0, value: [0.25] } },
                                        },
                                    ],
                                },
                            ],
                            graph: 0,
                        },
                    },
                };
                await BABYLON.AppendSceneAsync(`data:${JSON.stringify(gltf)}`, scene, {
                    pluginExtension: ".gltf",
                    pluginOptions: { gltf: { useOpenPBR: true, extensionOptions: { KHR_interactivity: { autoStart: false } } } },
                });
                const referenced = scene.materials.find((material) => material.name === "referenced") as InstanceType<typeof BABYLON.OpenPBRMaterial>;
                const other = new BABYLON.OpenPBRMaterial("other", scene);
                for (const material of [referenced, other]) {
                    material.specularWeight = 0.5;
                    const map = new BABYLON.RawTexture(
                        new Uint8Array(weightTexels.flat()),
                        2,
                        2,
                        BABYLON.Constants.TEXTUREFORMAT_RGBA,
                        scene,
                        false,
                        false,
                        BABYLON.Texture.BILINEAR_SAMPLINGMODE
                    );
                    map.name = `${material.name} weight`;
                    map.coordinatesIndex = 1;
                    material.specularWeightTexture = map;
                    for (const uv2 of [true, false]) {
                        const box = BABYLON.MeshBuilder.CreateBox(`${material.name}${uv2 ? "WithUV2" : "WithoutUV2"}`, { size: 1 }, scene);
                        if (uv2) {
                            box.setVerticesData(BABYLON.VertexBuffer.UV2Kind, box.getVerticesData(BABYLON.VertexBuffer.UVKind)!);
                        }
                        box.material = material;
                    }
                }

                const extensions = (BABYLON as unknown as { GLTF2: { Loader: { Extensions: Record<string, (...args: unknown[]) => any> } } }).GLTF2.Loader.Extensions;
                const imported = extensions.GetKHRInteractivityImportResult(scene);
                const plan = extensions.CreateKHRInteractivityExportPlan(
                    imported.graphs.map((graph: { flowGraph: unknown }) => graph.flowGraph),
                    { document: imported.document, sourceGLTF: imported.glTF, defaultGraphIndex: imported.document.defaultGraphIndex, required: false }
                );
                const warnings: string[] = [];
                const warn = BABYLON.Logger.Warn;
                BABYLON.Logger.Warn = (message, limit) => {
                    if (typeof message === "string" && message.includes("KHR_interactivity")) {
                        warnings.push(message);
                    }
                    warn(message, limit);
                };
                // Each bake makes a texture named after it, which carries its sampling.
                let bakes = 0;
                scene.onNewTextureAddedObservable.add((texture) => {
                    queueMicrotask(() => {
                        if (texture.name.startsWith("Specular")) {
                            bakes++;
                        }
                    });
                });
                let json;
                try {
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { khrInteractivity: plan });
                    json = JSON.parse(exported.files["rt.gltf"] as string);
                } catch (e) {
                    return { error: String(e) };
                } finally {
                    BABYLON.Logger.Warn = warn;
                }
                // The texCoord of every texture a material references, which its primitive must have.
                const texCoords = (value: unknown, key = ""): number[] =>
                    typeof value !== "object" || value === null
                        ? []
                        : key.endsWith("Texture") && "index" in value
                          ? [((value as { texCoord?: number }).texCoord ?? 0) as number]
                          : Object.entries(value).flatMap(([k, v]) => texCoords(v, k));
                const primitives: Record<string, { material: number; specularTexture: boolean; missingTexCoords: number[] }> = {};
                for (const node of json.nodes as { name: string; mesh?: number }[]) {
                    if (node.mesh !== undefined) {
                        const primitive = json.meshes[node.mesh].primitives[0];
                        const material = json.materials[primitive.material];
                        primitives[node.name] = {
                            material: primitive.material,
                            specularTexture: !!material.extensions?.KHR_materials_specular?.specularTexture,
                            missingTexCoords: texCoords(material).filter((texCoord) => !(`TEXCOORD_${texCoord}` in primitive.attributes)),
                        };
                    }
                }
                return {
                    error: null,
                    pointer: json.extensions.KHR_interactivity.graphs[0].nodes[1].configuration.pointer.value[0] as string,
                    materialNames: json.materials.map((m: { name: string }) => m.name) as string[],
                    referencedSpecular: json.materials[0].extensions?.KHR_materials_specular as Record<string, unknown>,
                    primitives,
                    imageCount: (json.images?.length ?? 0) as number,
                    bakes,
                    warnings,
                };
            },
            { weightTexels: WeightTexels }
        );

        expect(result.error).toBeNull();
        // The graph sets the one glTF material of the referenced material, which every primitive using it uses. It
        // keeps the specular factor, without binding the map, which the box without TEXCOORD_1 and the triangle cannot
        // sample.
        expect(result.pointer).toBe("/materials/0/pbrMetallicRoughness/metallicFactor");
        expect(result.materialNames!.filter((name) => name === "referenced")).toHaveLength(1);
        expect(result.materialNames![0]).toBe("referenced");
        expect(result.referencedSpecular).toMatchObject({ specularFactor: 0.5 });
        expect(result.referencedSpecular).not.toHaveProperty("specularTexture");
        for (const name of ["triangle", "referencedWithUV2", "referencedWithoutUV2"]) {
            expect(result.primitives![name], name).toEqual({ material: 0, specularTexture: false, missingTexCoords: [] });
        }
        // The other material keeps its map on the box with TEXCOORD_1, and a copy without it for the other box.
        expect(result.primitives!.otherWithUV2).toMatchObject({ specularTexture: true, missingTexCoords: [] });
        expect(result.primitives!.otherWithoutUV2).toMatchObject({ specularTexture: false, missingTexCoords: [] });
        // Both maps are still repacked and written, as a graph can reference a texture itself. The graph references no
        // texture, as its export plan reports, so neither map is written as it is.
        expect(result.bakes).toBe(2);
        expect(result.imageCount).toBe(2);
        expect(result.warnings).toEqual([expect.stringContaining("specular weight texture referenced weight of referenced is not bound to the material")]);
    });

    // A material loaded from glTF that a KHR_interactivity graph sets the metallic factor of, used by the loaded
    // triangle and by two boxes, one with TEXCOORD_1 and one without it. Its weight map, read from red, has no image
    // when the export starts, and a callback moves it to another UV set when it loads, before it is repacked: from
    // TEXCOORD_1 to TEXCOORD_0, which every primitive has, or the other way around.
    for (const move of ["toEveryPrimitive", "toSomePrimitives"] as const) {
        test(`binds a specular map whose UV set changes as it loads by the UV set it is exported with (${move})`, async () => {
            const result = await page.evaluate(
                async ({ move, weightTexels }) => {
                    const scene = window.scene!;
                    // Positions, then TEXCOORD_0, of the triangle.
                    const data = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer);
                    const gltf = {
                        asset: { version: "2.0" },
                        extensionsUsed: ["KHR_interactivity"],
                        buffers: [{ byteLength: data.length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...data))}` }],
                        bufferViews: [
                            { buffer: 0, byteLength: 36 },
                            { buffer: 0, byteOffset: 36, byteLength: 24 },
                        ],
                        accessors: [
                            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
                            { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
                        ],
                        materials: [{ name: "referenced", pbrMetallicRoughness: { metallicFactor: 1 } }],
                        meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
                        nodes: [{ name: "triangle", mesh: 0 }],
                        scenes: [{ nodes: [0] }],
                        scene: 0,
                        extensions: {
                            KHR_interactivity: {
                                graphs: [
                                    {
                                        types: [{ signature: "float" }],
                                        declarations: [{ op: "event/onStart" }, { op: "pointer/set" }],
                                        nodes: [
                                            { declaration: 0, flows: { out: { node: 1 } } },
                                            {
                                                declaration: 1,
                                                configuration: { pointer: { value: ["/materials/0/pbrMetallicRoughness/metallicFactor"] }, type: { value: [0] } },
                                                values: { value: { type: 0, value: [0.25] } },
                                            },
                                        ],
                                    },
                                ],
                                graph: 0,
                            },
                        },
                    };
                    await BABYLON.AppendSceneAsync(`data:${JSON.stringify(gltf)}`, scene, {
                        pluginExtension: ".gltf",
                        pluginOptions: { gltf: { useOpenPBR: true, extensionOptions: { KHR_interactivity: { autoStart: false } } } },
                    });
                    const material = scene.materials.find((m) => m.name === "referenced") as InstanceType<typeof BABYLON.OpenPBRMaterial>;
                    material.specularWeight = 0.5;
                    for (const uv2 of [true, false]) {
                        const box = BABYLON.MeshBuilder.CreateBox(uv2 ? "withUV2" : "withoutUV2", { size: 1 }, scene);
                        if (uv2) {
                            box.setVerticesData(BABYLON.VertexBuffer.UV2Kind, box.getVerticesData(BABYLON.VertexBuffer.UVKind)!);
                        }
                        box.material = material;
                    }
                    const held = new BABYLON.Texture(null, scene, { noMipmap: true, invertY: false, samplingMode: BABYLON.Texture.BILINEAR_SAMPLINGMODE });
                    held.name = "held";
                    held.isBlocking = false;
                    held.coordinatesIndex = move === "toEveryPrimitive" ? 1 : 0;
                    material.specularWeightTexture = held;
                    // Added before the export waits for the map, so it runs before the export goes on to repack it.
                    held.onLoadObservable.addOnce(() => (held.coordinatesIndex = move === "toEveryPrimitive" ? 0 : 1));
                    const canvas = Object.assign(document.createElement("canvas"), { width: 2, height: 2 });
                    const opaque = weightTexels.map((texel) => [...texel.slice(0, 3), 255]);
                    canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(opaque.flat()), 2, 2), 0, 0);
                    const png = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"))).arrayBuffer());

                    const extensions = (BABYLON as unknown as { GLTF2: { Loader: { Extensions: Record<string, (...args: unknown[]) => any> } } }).GLTF2.Loader.Extensions;
                    const imported = extensions.GetKHRInteractivityImportResult(scene);
                    const plan = extensions.CreateKHRInteractivityExportPlan(
                        imported.graphs.map((graph: { flowGraph: unknown }) => graph.flowGraph),
                        { document: imported.document, sourceGLTF: imported.glTF, defaultGraphIndex: imported.document.defaultGraphIndex, required: false }
                    );
                    const warnings: string[] = [];
                    const warn = BABYLON.Logger.Warn;
                    // Resolved once the export warns that it waits for the map, which it does once it has read the
                    // material's textures.
                    let onWaiting!: () => void;
                    const waiting = new Promise<void>((resolve) => (onWaiting = resolve));
                    BABYLON.Logger.Warn = (message, limit) => {
                        warnings.push(String(message));
                        if (String(message).includes("held of referenced has no image yet")) {
                            onWaiting();
                        }
                        warn(message, limit);
                    };
                    let json;
                    try {
                        const exportPromise = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { khrInteractivity: plan });
                        // Give the map its image only once the export waits for it, so that the load callback moves the
                        // map after the export has read it.
                        const waited = await Promise.race([
                            waiting.then(() => true),
                            exportPromise.then(
                                () => false,
                                () => false
                            ),
                            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
                        ]);
                        if (!waited) {
                            throw new Error("the export did not wait for the map");
                        }
                        held.updateURL("data:held", png);
                        const exported = await exportPromise;
                        json = JSON.parse(exported.files["rt.gltf"] as string);
                    } catch (e) {
                        return { error: String(e) };
                    } finally {
                        BABYLON.Logger.Warn = warn;
                    }
                    // The texCoord of every texture a material references, which its primitive must have.
                    const texCoords = (value: unknown, key = ""): number[] =>
                        typeof value !== "object" || value === null
                            ? []
                            : key.endsWith("Texture") && "index" in value
                              ? [((value as { texCoord?: number }).texCoord ?? 0) as number]
                              : Object.entries(value).flatMap(([k, v]) => texCoords(v, k));
                    const primitives: Record<string, { material: number; specularTexture: boolean; missingTexCoords: number[] }> = {};
                    for (const node of json.nodes as { name: string; mesh?: number }[]) {
                        if (node.mesh !== undefined) {
                            const primitive = json.meshes[node.mesh].primitives[0];
                            const exportedMaterial = json.materials[primitive.material];
                            primitives[node.name] = {
                                material: primitive.material,
                                specularTexture: !!exportedMaterial.extensions?.KHR_materials_specular?.specularTexture,
                                missingTexCoords: texCoords(exportedMaterial).filter((texCoord) => !(`TEXCOORD_${texCoord}` in primitive.attributes)),
                            };
                        }
                    }
                    return {
                        error: null,
                        pointer: json.extensions.KHR_interactivity.graphs[0].nodes[1].configuration.pointer.value[0] as string,
                        materialNames: json.materials.map((m: { name: string }) => m.name) as string[],
                        specularTexture: (json.materials[0].extensions?.KHR_materials_specular?.specularTexture ?? null) as { index: number; texCoord?: number } | null,
                        primitives,
                        notBound: warnings.filter((warning) => warning.includes("is not bound to the material")),
                    };
                },
                { move, weightTexels: WeightTexels }
            );

            expect(result.error).toBeNull();
            // The graph sets the one glTF material that the triangle and both boxes use.
            expect(result.pointer).toBe("/materials/0/pbrMetallicRoughness/metallicFactor");
            expect(result.materialNames).toEqual(["referenced"]);
            if (move === "toEveryPrimitive") {
                // The map is repacked on TEXCOORD_0, which every primitive can sample, so it is bound to the material.
                expect(result.specularTexture).not.toBeNull();
                expect(result.specularTexture!.texCoord ?? 0).toBe(0);
                expect(result.notBound).toEqual([]);
            } else {
                // The map is repacked on TEXCOORD_1, which only one box can sample, so it is not bound.
                expect(result.specularTexture).toBeNull();
                expect(result.notBound).toEqual([expect.stringContaining("the specular weight texture held of referenced")]);
            }
            for (const name of ["triangle", "withUV2", "withoutUV2"]) {
                expect(result.primitives![name], name).toEqual({ material: 0, specularTexture: move === "toEveryPrimitive", missingTexCoords: [] });
            }
        });
    }

    // A KHR_interactivity graph that references a specular map which the export bakes into a copy: a weight map read
    // from red, which is repacked with the weight in alpha, a color map that stores linear RGB, which is encoded as sRGB,
    // or a weight map in linear space compressed as DXT5, which is read by rendering it. Each is sampled trilinearly
    // without mipmaps, so linearly. The graph resolves the map itself, as a texture, an image and a sampler.
    for (const map of ["redWeight", "linearColor", "compressedLinearWeight"] as const) {
        test(`resolves a specular map exported as a baked copy to the map itself for KHR_interactivity (${map})`, async () => {
            const result = await page.evaluate(
                async ({ map, weightTexels, colorTexels }) => {
                    const scene = window.scene!;
                    const engine = scene.getEngine();
                    const material = new BABYLON.OpenPBRMaterial("referenced", scene);
                    material.specularWeight = 0.5;
                    BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene).material = material;
                    const TRILINEAR = BABYLON.Texture.TRILINEAR_SAMPLINGMODE;
                    let texture: InstanceType<typeof BABYLON.Texture>;
                    if (map === "compressedLinearWeight") {
                        if (!engine.getCaps().s3tc) {
                            return { unsupported: true };
                        }
                        // One DXT5 block, which every texel of the 4x4 texture takes: alpha 200, and the RGB565 color
                        // (16, 32, 8), which decodes to (132, 130, 66).
                        const block = new Uint8Array([200, 0, 0, 0, 0, 0, 0, 0, 0x08, 0x84, 0x08, 0x84, 0, 0, 0, 0]);
                        texture = new BABYLON.Texture(null, scene, true, false, TRILINEAR);
                        texture._texture = engine.createRawTexture(
                            block,
                            4,
                            4,
                            BABYLON.Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5,
                            false,
                            false,
                            TRILINEAR,
                            "COMPRESSED_RGBA_S3TC_DXT5_EXT"
                        );
                    } else {
                        const texels = map === "redWeight" ? weightTexels : colorTexels;
                        texture = new BABYLON.RawTexture(new Uint8Array(texels.flat()), 2, 2, BABYLON.Constants.TEXTUREFORMAT_RGBA, scene, false, false, TRILINEAR);
                    }
                    texture.name = map;
                    if (map === "linearColor") {
                        texture.gammaSpace = false;
                        material.specularColorTexture = texture;
                    } else {
                        texture.gammaSpace = map !== "compressedLinearWeight";
                        material.specularWeightTexture = texture;
                    }
                    const resolved: { texture?: number; image?: number; sampler?: number } = {};
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", {
                        khrInteractivity: {
                            required: false,
                            additionalExtensionsUsed: [],
                            additionalExtensionsRequired: [],
                            build: (context) => {
                                resolved.texture = context.getRootIndex!("textures", texture);
                                resolved.image = context.getRootIndex!("images", texture);
                                resolved.sampler = context.getRootIndex!("samplers", texture);
                                return { graphs: [{}] };
                            },
                            getReferencedMaterials: () => [material],
                            getReferencedTextures: () => [texture],
                        },
                    });
                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    const specular = json.materials[0].extensions.KHR_materials_specular;
                    const bound = (map === "linearColor" ? specular.specularColorTexture : specular.specularTexture) as { index: number } | undefined;
                    // The texels of an exported image, alpha as stored.
                    const readImageAsync = async (image: number) => {
                        const bitmap = await createImageBitmap(exported.files[json.images[image].uri] as Blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                        const context = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d")!;
                        context.drawImage(bitmap, 0, 0);
                        const pixels = Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
                        return [0, 1, 2, 3].map((i) => pixels.slice(i * 4, i * 4 + 4));
                    };
                    return {
                        unsupported: false,
                        resolved,
                        boundTexture: bound?.index ?? null,
                        resolvedTextureImage: resolved.texture === undefined ? null : (json.textures[resolved.texture].source as number),
                        resolvedTextureSampler: resolved.texture === undefined ? null : (json.textures[resolved.texture].sampler as number),
                        resolvedSampler: resolved.sampler === undefined ? null : (json.samplers[resolved.sampler] as { magFilter?: number; minFilter?: number }),
                        resolvedTexels: resolved.image === undefined ? null : await readImageAsync(resolved.image),
                        boundTexels: bound ? await readImageAsync(json.textures[bound.index].source) : null,
                    };
                },
                { map, weightTexels: WeightTexels, colorTexels: ColorTexels }
            );

            // The test device supports DXT5 compression; skip rather than pass vacuously on one that does not.
            test.skip(result.unsupported, "DXT5 compressed textures are not supported");
            // The graph resolves the map to a texture, an image and a sampler of its own, not to the baked copy the
            // material binds.
            expect(result.resolved!.texture, "the texture the graph resolves").toBeDefined();
            expect(result.resolved!.image, "the image the graph resolves").toBe(result.resolvedTextureImage);
            expect(result.resolved!.sampler, "the sampler the graph resolves").toBe(result.resolvedTextureSampler);
            expect(result.boundTexture).not.toBeNull();
            expect(result.resolved!.texture).not.toBe(result.boundTexture);
            // Sampled linearly, as the map has no mipmaps (9729 is LINEAR).
            expect(result.resolvedSampler).toMatchObject({ magFilter: 9729, minFilter: 9729 });
            // The resolved image has the texels of the map, with their channels as stored, which the baked copy does not:
            // the copy has the weight from red in alpha, or the color encoded as sRGB.
            const texels = map === "redWeight" ? WeightTexels : map === "linearColor" ? ColorTexels : [0, 1, 2, 3].map(() => [132, 130, 66, 200]);
            expect(channel(result.resolvedTexels!, 3), "the alpha of the map").toEqual(channel(texels, 3));
            expectTexelsClose(
                result.resolvedTexels!.map((texel) => texel.slice(0, 3)),
                texels.map((texel) => texel.slice(0, 3)),
                2,
                "the color of the map"
            );
            if (map === "linearColor") {
                expect(channel(result.boundTexels!, 0), "the encoded red of the copy").not.toEqual(channel(texels, 0));
            } else {
                expectTexelsClose(channel(result.boundTexels!, 3), channel(texels, 0), 1, "the weight in the alpha of the copy");
            }
        });
    }

    // A KHR_interactivity graph that does not reference a weight map read from red, which the export repacks into a
    // copy, by a provider that reports the textures the graph references, cannot tell (undefined), or does not
    // implement the report.
    for (const report of ["unreferenced", "unknown", "unimplemented"] as const) {
        test(`exports the map a specular copy is baked from only when KHR_interactivity may reference it (${report})`, async () => {
            const result = await page.evaluate(
                async ({ report, weightTexels }) => {
                    const scene = window.scene!;
                    const material = new BABYLON.OpenPBRMaterial("referenced", scene);
                    material.specularWeight = 0.5;
                    BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene).material = material;
                    const texture = new BABYLON.RawTexture(
                        new Uint8Array(weightTexels.flat()),
                        2,
                        2,
                        BABYLON.Constants.TEXTUREFORMAT_RGBA,
                        scene,
                        false,
                        false,
                        BABYLON.Texture.BILINEAR_SAMPLINGMODE
                    );
                    material.specularWeightTexture = texture;
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", {
                        khrInteractivity: {
                            required: false,
                            additionalExtensionsUsed: [],
                            additionalExtensionsRequired: [],
                            build: () => ({ graphs: [{}] }),
                            getReferencedMaterials: () => [material],
                            ...(report === "unimplemented" ? {} : { getReferencedTextures: () => (report === "unreferenced" ? [] : undefined) }),
                        },
                    });
                    const json = JSON.parse(exported.files["rt.gltf"] as string);
                    return {
                        imageCount: (json.images?.length ?? 0) as number,
                        textureCount: (json.textures?.length ?? 0) as number,
                        specularTexture: (json.materials[0].extensions.KHR_materials_specular.specularTexture?.index ?? null) as number | null,
                    };
                },
                { report, weightTexels: WeightTexels }
            );

            // The material binds the repacked copy. The map itself is written too unless the provider reports that the
            // graph does not reference it.
            expect(result.specularTexture).not.toBeNull();
            expect(result.imageCount).toBe(report === "unreferenced" ? 1 : 2);
            expect(result.textureCount).toBe(report === "unreferenced" ? 1 : 2);
        });
    }

    // A weight map in linear space compressed as DXT5, which is read by rendering it, created with the engine rather
    // than a scene. The export bakes it in the scene of the material, and reads it back there for the graph too. The
    // provider does not report the textures the graph references, so the map is exported for the graph as it may be.
    test("exports for KHR_interactivity a compressed specular map created with an engine, by a provider that does not report the textures it references", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
        const result = await page.evaluate(async () => {
            const scene = window.scene!;
            const engine = scene.getEngine();
            if (!engine.getCaps().s3tc) {
                return { unsupported: true };
            }
            const material = new BABYLON.OpenPBRMaterial("referenced", scene);
            material.specularWeight = 0.5;
            BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene).material = material;
            const TRILINEAR = BABYLON.Texture.TRILINEAR_SAMPLINGMODE;
            // One DXT5 block, which every texel of the 4x4 texture takes: alpha 200, and the RGB565 color (16, 32, 8),
            // which decodes to (132, 130, 66).
            const block = new Uint8Array([200, 0, 0, 0, 0, 0, 0, 0, 0x08, 0x84, 0x08, 0x84, 0, 0, 0, 0]);
            const texture = new BABYLON.Texture(null, engine, true, false, TRILINEAR);
            texture._texture = engine.createRawTexture(
                block,
                4,
                4,
                BABYLON.Constants.TEXTUREFORMAT_COMPRESSED_RGBA_S3TC_DXT5,
                false,
                false,
                TRILINEAR,
                "COMPRESSED_RGBA_S3TC_DXT5_EXT"
            );
            texture.name = "engineWeight";
            texture.gammaSpace = false;
            material.specularWeightTexture = texture;
            const sceneTextures = scene.textures.slice();
            const references = texture.getInternalTexture()!._references;
            let json;
            let exported;
            try {
                exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", {
                    khrInteractivity: {
                        required: false,
                        additionalExtensionsUsed: [],
                        additionalExtensionsRequired: [],
                        build: () => ({ graphs: [{}] }),
                        getReferencedMaterials: () => [material],
                    },
                });
                json = JSON.parse(exported.files["rt.gltf"] as string);
            } catch (e) {
                return { unsupported: false, error: String(e) };
            }
            const bound = json.materials[0].extensions.KHR_materials_specular.specularTexture.index as number;
            const other = (json.textures as { source: number }[]).findIndex((_, index) => index !== bound);
            const readImageAsync = async (image: number) => {
                const bitmap = await createImageBitmap(exported.files[json.images[image].uri] as Blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
                const context = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d")!;
                context.drawImage(bitmap, 0, 0);
                return Array.from(context.getImageData(0, 0, 1, 1).data);
            };
            return {
                unsupported: false,
                textureCount: json.textures.length as number,
                imageCount: json.images.length as number,
                originalTexel: other === -1 ? null : await readImageAsync(json.textures[other].source),
                // The texture the map was read back through is gone, and the map keeps its internal texture.
                sceneTexturesKept: scene.textures.length === sceneTextures.length && scene.textures.every((sceneTexture, index) => sceneTexture === sceneTextures[index]),
                mapReady: texture.isReady() && texture.getInternalTexture() !== null && texture.getInternalTexture()!._references === references,
            };
        });

        // The test device supports DXT5 compression; skip rather than pass vacuously on one that does not.
        test.skip(result.unsupported, "DXT5 compressed textures are not supported");
        expect(result.error).toBeUndefined();
        // The material binds the repacked copy, and the map is written for the graph with its channels as stored.
        expect(result.textureCount).toBe(2);
        expect(result.imageCount).toBe(2);
        expect(result.originalTexel![3]).toBe(200);
        expectTexelsClose([result.originalTexel!.slice(0, 3)], [[132, 130, 66]], 2, "the color of the map");
        expect(result.sceneTexturesKept).toBe(true);
        expect(result.mapReady).toBe(true);
    });

    // An imported image that a base color texture and a texture with another sampler share, so that the loader makes an
    // internal texture of it for each. The second is assigned as a weight map read from red, which the export repacks
    // into a copy and, as the graph references the image, also exports as it is. The graph references the image
    // through every texture of the import that samples it, so they must all resolve to one exported image. With the
    // same sampler, the base color texture is loaded into an sRGB buffer and the specular texture into a linear one, so
    // the loader still makes an internal texture for each, and the graph references the two textures apart. Two images
    // with the same bytes stay two images, which the graph references apart.
    for (const images of ["shared", "sharedWithSameSampler", "distinct"] as const) {
        test(`resolves an imported image a base color map and a specular map share for KHR_interactivity (${images})`, async () => {
            await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
            const result = await page.evaluate(async (images) => {
                const scene = window.scene!;
                const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAG0lEQVR4nGM4oRH1X+6OzX+GKK4t/39NE/kPAE6MCTm/Un00AAAAAElFTkSuQmCC";
                const vertices = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer);
                const gltf = {
                    asset: { version: "2.0" },
                    extensionsUsed: ["KHR_interactivity", "KHR_materials_specular"],
                    buffers: [{ byteLength: vertices.length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...vertices))}` }],
                    bufferViews: [
                        { buffer: 0, byteLength: 36 },
                        { buffer: 0, byteOffset: 36, byteLength: 24 },
                    ],
                    accessors: [
                        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
                        { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
                    ],
                    images: images === "distinct" ? [{ uri: `data:image/png;base64,${png}` }, { uri: `data:image/png;base64,${png}` }] : [{ uri: `data:image/png;base64,${png}` }],
                    // Filtered differently, so that each texture gets an internal texture of its own.
                    samplers: [{}, { magFilter: 9728, minFilter: 9728 }],
                    textures: [
                        { source: 0, sampler: 0 },
                        { source: images === "distinct" ? 1 : 0, sampler: images === "sharedWithSameSampler" ? 0 : 1 },
                    ],
                    materials: [
                        {
                            name: "referenced",
                            pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
                            extensions: { KHR_materials_specular: { specularTexture: { index: 1 } } },
                        },
                    ],
                    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
                    nodes: [{ name: "triangle", mesh: 0 }],
                    scenes: [{ nodes: [0] }],
                    scene: 0,
                    extensions: {
                        KHR_interactivity: {
                            graphs: [
                                {
                                    types: [{ signature: "ref" }],
                                    variables: (images === "shared"
                                        ? ["/images/0"]
                                        : images === "distinct"
                                          ? ["/images/0", "/images/1"]
                                          : ["/images/0", "/textures/0", "/textures/1"]
                                    ).map((reference) => ({ type: 0, value: [reference] })),
                                },
                            ],
                            graph: 0,
                        },
                    },
                };
                await BABYLON.AppendSceneAsync(`data:${JSON.stringify(gltf)}`, scene, {
                    pluginExtension: ".gltf",
                    pluginOptions: { gltf: { useOpenPBR: true, useSRGBBuffers: true, extensionOptions: { KHR_interactivity: { autoStart: false } } } },
                });
                const material = scene.materials.find((material) => material.name === "referenced") as InstanceType<typeof BABYLON.OpenPBRMaterial>;
                const baseColor = material.baseColorTexture!;
                // The loader reads the weight from alpha; read it from red instead, which the export bakes.
                const weight = material.specularWeightTexture!;
                material.specularWeightTexture = null;
                material.specularWeightTexture = weight;
                const separate = weight !== baseColor && weight.getInternalTexture() !== baseColor.getInternalTexture();

                const extensions = (BABYLON as unknown as { GLTF2: { Loader: { Extensions: Record<string, (...args: unknown[]) => any> } } }).GLTF2.Loader.Extensions;
                const imported = extensions.GetKHRInteractivityImportResult(scene);
                const plan = extensions.CreateKHRInteractivityExportPlan(
                    imported.graphs.map((graph: { flowGraph: unknown }) => graph.flowGraph),
                    { document: imported.document, sourceGLTF: imported.glTF, defaultGraphIndex: imported.document.defaultGraphIndex, required: false }
                );
                let json;
                try {
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { khrInteractivity: plan });
                    json = JSON.parse(exported.files["rt.gltf"] as string);
                } catch (e) {
                    return { separate, error: String(e) };
                }
                const exportedMaterial = json.materials[0];
                const textures = json.textures as { source: number; sampler: number }[];
                const baseColorTexture = textures[exportedMaterial.pbrMetallicRoughness.baseColorTexture.index];
                const specularTexture = exportedMaterial.extensions.KHR_materials_specular.specularTexture.index as number;
                return {
                    separate,
                    references: (json.extensions.KHR_interactivity.graphs[0].variables as { value: string[] }[]).map((variable) => variable.value[0]),
                    baseColorTextureIndex: exportedMaterial.pbrMetallicRoughness.baseColorTexture.index as number,
                    baseColorImage: baseColorTexture.source,
                    // The textures that sample the image of the base color map, besides the repacked copy.
                    texturesOfImage: textures.filter((texture, index) => index !== specularTexture && texture.source === baseColorTexture.source).length,
                    imageCount: json.images.length as number,
                };
            }, images);

            expect(result.separate).toBe(true);
            expect(result.error).toBeUndefined();
            // The graph's first reference is the image of the base color map, and with the same sampler its second is
            // the base color texture.
            const known = images === "sharedWithSameSampler" ? 2 : 1;
            expect(result.references!.slice(0, known)).toEqual([`/images/${result.baseColorImage}`, `/textures/${result.baseColorTextureIndex}`].slice(0, known));
            // Shared, the base color map and the weight map exported for the graph share the image, each with a glTF
            // texture of its own, next to the image of the repacked copy. Distinct, the weight map has an image of its
            // own, which the graph's second reference resolves to.
            expect(result.texturesOfImage).toBe(images === "distinct" ? 1 : 2);
            expect(result.imageCount).toBe(images === "distinct" ? 3 : 2);
            // References to different textures or images stay different.
            expect(new Set(result.references).size).toBe(result.references!.length);
        });
    }

    // An imported glTF texture that an OpenPBR material uses for both its metallic-roughness and its occlusion, for
    // which the loader makes a texture for each slot. The graph references the glTF texture through both, so they must
    // resolve to one exported glTF texture. Separate, the occlusion has a glTF texture and image of its own with the
    // same sampler, which the graph references apart.
    for (const occlusion of ["shared", "separate"] as const) {
        test(`resolves an imported texture used for metallic-roughness and occlusion for KHR_interactivity (${occlusion})`, async () => {
            await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
            const result = await page.evaluate(async (occlusion) => {
                const scene = window.scene!;
                const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAG0lEQVR4nGM4oRH1X+6OzX+GKK4t/39NE/kPAE6MCTm/Un00AAAAAElFTkSuQmCC";
                const vertices = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer);
                const gltf = {
                    asset: { version: "2.0" },
                    extensionsUsed: ["KHR_interactivity"],
                    buffers: [{ byteLength: vertices.length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...vertices))}` }],
                    bufferViews: [
                        { buffer: 0, byteLength: 36 },
                        { buffer: 0, byteOffset: 36, byteLength: 24 },
                    ],
                    accessors: [
                        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
                        { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
                    ],
                    images: occlusion === "shared" ? [{ uri: `data:image/png;base64,${png}` }] : [{ uri: `data:image/png;base64,${png}` }, { uri: `data:image/png;base64,${png}` }],
                    samplers: [{}],
                    textures:
                        occlusion === "shared"
                            ? [{ source: 0, sampler: 0 }]
                            : [
                                  { source: 0, sampler: 0 },
                                  { source: 1, sampler: 0 },
                              ],
                    materials: [
                        {
                            name: "packed",
                            pbrMetallicRoughness: { metallicRoughnessTexture: { index: 0 } },
                            occlusionTexture: { index: occlusion === "shared" ? 0 : 1 },
                        },
                    ],
                    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
                    nodes: [{ name: "triangle", mesh: 0 }],
                    scenes: [{ nodes: [0] }],
                    scene: 0,
                    extensions: {
                        KHR_interactivity: {
                            graphs: [
                                {
                                    types: [{ signature: "ref" }],
                                    variables: (occlusion === "shared" ? ["/textures/0"] : ["/textures/0", "/textures/1"]).map((reference) => ({ type: 0, value: [reference] })),
                                },
                            ],
                            graph: 0,
                        },
                    },
                };
                await BABYLON.AppendSceneAsync(`data:${JSON.stringify(gltf)}`, scene, {
                    pluginExtension: ".gltf",
                    pluginOptions: { gltf: { useOpenPBR: true, extensionOptions: { KHR_interactivity: { autoStart: false } } } },
                });
                const extensions = (BABYLON as unknown as { GLTF2: { Loader: { Extensions: Record<string, (...args: unknown[]) => any> } } }).GLTF2.Loader.Extensions;
                const imported = extensions.GetKHRInteractivityImportResult(scene);
                const plan = extensions.CreateKHRInteractivityExportPlan(
                    imported.graphs.map((graph: { flowGraph: unknown }) => graph.flowGraph),
                    { document: imported.document, sourceGLTF: imported.glTF, defaultGraphIndex: imported.document.defaultGraphIndex, required: false }
                );
                let json;
                try {
                    const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { khrInteractivity: plan });
                    json = JSON.parse(exported.files["rt.gltf"] as string);
                } catch (e) {
                    return { error: String(e) };
                }
                const exportedMaterial = json.materials[0];
                const textures = json.textures as { source: number }[];
                return {
                    references: (json.extensions.KHR_interactivity.graphs[0].variables as { value: string[] }[]).map((variable) => variable.value[0]),
                    metallicRoughnessTexture: exportedMaterial.pbrMetallicRoughness.metallicRoughnessTexture.index as number,
                    occlusionTexture: exportedMaterial.occlusionTexture.index as number,
                    sameImage: textures[exportedMaterial.occlusionTexture.index].source === textures[exportedMaterial.pbrMetallicRoughness.metallicRoughnessTexture.index].source,
                    textureCount: json.textures.length as number,
                };
            }, occlusion);

            expect(result.error).toBeUndefined();
            expect(result.textureCount).toBe(occlusion === "shared" ? 1 : 2);
            expect(result.occlusionTexture === result.metallicRoughnessTexture).toBe(occlusion === "shared");
            expect(result.sameImage).toBe(occlusion === "shared");
            expect(result.references).toEqual(
                occlusion === "shared" ? [`/textures/${result.metallicRoughnessTexture}`] : [`/textures/${result.metallicRoughnessTexture}`, `/textures/${result.occlusionTexture}`]
            );
        });
    }

    // An occlusion map that two OpenPBR materials share: the first merges it with its metallic and roughness maps, and
    // binds the merged texture, which holds occlusion in red; the second exports its metallic-roughness map as it is,
    // which does not hold that occlusion, so it binds the occlusion map itself.
    test("binds an occlusion map packed by one material as it is for another material", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
        const result = await page.evaluate(async () => {
            const scene = window.scene!;
            const map = (name: string, texel: number[]) => {
                const texture = new BABYLON.RawTexture(new Uint8Array([0, 1, 2, 3].flatMap(() => texel)), 2, 2, BABYLON.Constants.TEXTUREFORMAT_RGBA, scene, false, false);
                texture.name = name;
                return texture;
            };
            const occlusion = map("occlusion", [64, 64, 64, 255]);
            const packing = new BABYLON.OpenPBRMaterial("packing", scene);
            packing.baseMetalnessTexture = map("metalness", [0, 0, 200, 255]);
            packing.specularRoughnessTexture = map("roughness", [0, 100, 0, 255]);
            packing.ambientOcclusionTexture = occlusion;
            const passThrough = new BABYLON.OpenPBRMaterial("passThrough", scene);
            const metallicRoughness = map("metallicRoughness", [255, 150, 50, 255]);
            passThrough.baseMetalnessTexture = metallicRoughness;
            passThrough.specularRoughnessTexture = metallicRoughness;
            passThrough._useMetallicFromMetallicTextureBlue = true;
            passThrough._useRoughnessFromMetallicTextureGreen = true;
            passThrough.ambientOcclusionTexture = occlusion;
            // The packing material is exported first.
            BABYLON.MeshBuilder.CreateBox("packing", { size: 1 }, scene).material = packing;
            BABYLON.MeshBuilder.CreateBox("passThrough", { size: 1 }, scene).material = passThrough;

            const exported = await BABYLON.GLTF2Export.GLTFAsync(scene, "rt");
            const json = JSON.parse(exported.files["rt.gltf"] as string);
            const textures = json.textures as { source: number }[];
            const image = (info: { index: number }) => textures[info.index].source;
            const [first, second] = ["packing", "passThrough"].map((name) => json.materials.find((material: { name: string }) => material.name === name));
            return {
                packedOcclusion: image(first.occlusionTexture) === image(first.pbrMetallicRoughness.metallicRoughnessTexture),
                passThroughOcclusionImage: image(second.occlusionTexture),
                passThroughMetallicRoughnessImage: image(second.pbrMetallicRoughness.metallicRoughnessTexture),
                packedImage: image(first.pbrMetallicRoughness.metallicRoughnessTexture),
                imageCount: json.images.length as number,
            };
        });

        // The packing material binds the merged texture for occlusion; the other binds the occlusion map's own image.
        expect(result.packedOcclusion).toBe(true);
        expect(result.passThroughOcclusionImage).not.toBe(result.packedImage);
        expect(result.passThroughOcclusionImage).not.toBe(result.passThroughMetallicRoughnessImage);
        expect(result.imageCount).toBe(3);
    });

    // A weight map read from red that two materials share, which the export reads back for the bake both materials
    // share, then for the graph, and whose first readback for the graph fails. The second material reads it back
    // again, and the graph resolves the map.
    test("exports a specular map for KHR_interactivity when a later material reads it back after a readback failed", async () => {
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        const result = await page.evaluate(
            async ({ weightTexels }) => {
                const scene = window.scene!;
                const texture = new BABYLON.RawTexture(
                    new Uint8Array(weightTexels.flat()),
                    2,
                    2,
                    BABYLON.Constants.TEXTUREFORMAT_RGBA,
                    scene,
                    false,
                    false,
                    BABYLON.Texture.BILINEAR_SAMPLINGMODE
                );
                texture.name = "weight";
                const materials = ["first", "second"].map((name) => {
                    const material = new BABYLON.OpenPBRMaterial(name, scene);
                    material.specularWeight = 0.5;
                    material.specularWeightTexture = texture;
                    BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, scene).material = material;
                    return material;
                });
                // The first readback of the map for the graph, which follows the one for the bake, fails.
                let readbacks = 0;
                const readPixels = texture.readPixels.bind(texture);
                texture.readPixels = (...args: Parameters<typeof texture.readPixels>) => {
                    if (readbacks++ === 1) {
                        return null;
                    }
                    return readPixels(...args);
                };
                const warnings: string[] = [];
                const warn = BABYLON.Logger.Warn;
                BABYLON.Logger.Warn = (message, limit) => {
                    warnings.push(String(message));
                    warn(message, limit);
                };
                let resolved: number | undefined;
                try {
                    await BABYLON.GLTF2Export.GLTFAsync(scene, "rt", {
                        khrInteractivity: {
                            required: false,
                            additionalExtensionsUsed: [],
                            additionalExtensionsRequired: [],
                            build: (context) => {
                                resolved = context.getRootIndex!("textures", texture);
                                return { graphs: [{}] };
                            },
                            getReferencedMaterials: () => materials,
                            getReferencedTextures: () => [texture],
                        },
                    });
                } catch (e) {
                    return { error: String(e) };
                } finally {
                    BABYLON.Logger.Warn = warn;
                }
                return {
                    resolved,
                    readbacks,
                    warnings: warnings.filter((message) => message.includes("is not exported for the graph")),
                };
            },
            { weightTexels: WeightTexels }
        );

        expect(result.error).toBeUndefined();
        // The second material read the map back again rather than reuse the failed readback.
        expect(result.readbacks).toBe(3);
        expect(result.warnings).toHaveLength(1);
        expect(result.resolved).toBeDefined();
    });

    // A video texture without a poster created from several URLs, whose sources all fail to load, before the export or
    // while the export waits. The first source fails right away; the last one only once its response arrives.
    for (const when of ["before", "during"] as const) {
        test(`fails to export a specular map whose video sources all fail to load (${when} the export)`, async () => {
            const missingUrl = `${getGlobalConfig().baseUrl}/missing-specular-video.webm`;
            let releaseResponse!: () => void;
            const responseReleased = new Promise<void>((resolve) => (releaseResponse = resolve));
            await page.route(missingUrl, async (route) => {
                await responseReleased;
                await route.fulfill({ status: 404, body: "" });
            });
            if (when === "before") {
                releaseResponse();
            }
            await page.evaluate(
                async ({ when, missingUrl }) => {
                    const scene = window.scene!;
                    const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
                    box.material = mat;
                    const video = new BABYLON.VideoTexture("video", ["data:video/mp4;base64,AAAAAAAA", missingUrl], scene, false, false, BABYLON.Texture.BILINEAR_SAMPLINGMODE, {
                        autoPlay: false,
                        autoUpdateTexture: false,
                    });
                    const sources = video.video.querySelectorAll("source");
                    const state = window as unknown as { firstFailed: Promise<unknown>; lastFailed: Promise<unknown>; outcome: Promise<unknown>; settled: boolean };
                    state.firstFailed = new Promise((resolve) => sources[0].addEventListener("error", resolve, { once: true }));
                    state.lastFailed = new Promise((resolve) => sources[sources.length - 1].addEventListener("error", resolve, { once: true }));
                    if (when === "before") {
                        await state.lastFailed;
                    }
                    mat.specularColorTexture = video;
                    state.settled = false;
                    state.outcome = BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                        () => ({ error: null }),
                        (e) => ({ error: String(e) })
                    );
                    void state.outcome.finally(() => (state.settled = true));
                },
                { when, missingUrl }
            );
            let settledBeforeLastFailure = false;
            if (when === "during") {
                // The first source has failed, and the export still waits for the last one.
                settledBeforeLastFailure = await page.evaluate(async () => {
                    const state = window as unknown as { firstFailed: Promise<unknown>; settled: boolean };
                    await state.firstFailed;
                    await new Promise((resolve) => setTimeout(resolve, 200));
                    return state.settled;
                });
                releaseResponse();
            }
            const result = await page.evaluate(async () => {
                const state = window as unknown as { lastFailed: Promise<unknown>; outcome: Promise<unknown> };
                await state.lastFailed;
                const outcome = await Promise.race([state.outcome, new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000))]);
                const video = window.scene!.textures.find((texture) => texture.name === "video");
                return { ...(outcome as object), disposed: !video || !video.getScene() };
            });
            await page.unroute(missingUrl);

            expect(settledBeforeLastFailure, "the export waits for the next source when one fails").toBe(false);
            expect(result).toMatchObject({ error: expect.stringContaining("video") });
            expect(result).toMatchObject({ error: expect.stringContaining("failed to load") });
            expect(result.disposed, "the export fails without the texture being disposed").toBe(false);
        });
    }

    // A video texture without a poster created from several URLs, whose first source fails to load and whose second
    // one plays.
    test("exports a specular map whose video plays from a later source after one fails", async () => {
        const result = await page.evaluate(async () => {
            const scene = window.scene!;
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 1 }, scene);
            const mat = new BABYLON.OpenPBRMaterial("specularWeight", scene);
            box.material = mat;
            // A short WebM video recorded from a canvas.
            const canvas = document.createElement("canvas");
            canvas.width = 16;
            canvas.height = 16;
            const context = canvas.getContext("2d")!;
            const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
            const chunks: Blob[] = [];
            recorder.ondataavailable = (event) => chunks.push(event.data);
            recorder.start();
            for (let frame = 0; frame < 10; frame++) {
                context.fillStyle = `rgb(${frame * 20}, 100, 50)`;
                context.fillRect(0, 0, 16, 16);
                await new Promise((resolve) => setTimeout(resolve, 30));
            }
            const stopped = new Promise((resolve) => (recorder.onstop = resolve));
            recorder.stop();
            await stopped;
            const playable = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));

            const video = new BABYLON.VideoTexture("video", ["data:video/mp4;base64,AAAAAAAA", playable], scene, false, false, BABYLON.Texture.BILINEAR_SAMPLINGMODE, {
                autoPlay: false,
                autoUpdateTexture: false,
            });
            let firstSourceFailed = false;
            video.video.querySelector("source")!.addEventListener("error", () => (firstSourceFailed = true), { once: true });
            mat.specularColorTexture = video;
            const outcome = await Promise.race([
                BABYLON.GLTF2Export.GLTFAsync(scene, "rt", { exportWithoutWaitingForScene: true }).then(
                    (exported) => ({ json: JSON.parse(exported.files["rt.gltf"] as string), error: null }),
                    (e) => ({ json: null, error: String(e) })
                ),
                new Promise<{ timedOut: true }>((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
            ]);
            video.dispose();
            URL.revokeObjectURL(playable);
            if (!("json" in outcome) || !outcome.json) {
                return { outcome, firstSourceFailed };
            }
            return {
                outcome: { error: null },
                firstSourceFailed,
                specularColorTexture: outcome.json.materials[0].extensions?.KHR_materials_specular?.specularColorTexture ?? null,
                imageCount: (outcome.json.images?.length ?? 0) as number,
            };
        });

        expect(result.firstSourceFailed, "the first source failed to load").toBe(true);
        expect(result.outcome).toEqual({ error: null });
        expect(result.specularColorTexture).toMatchObject({ index: 0 });
        expect(result.imageCount).toBe(1);
    });
});
