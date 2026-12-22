import { expect, test, type Page } from "@playwright/test";
import { deflateSync } from "zlib";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target the cases render to.
const TargetSize = 16;

// The emission color of the cases that don't set their own, in linear RGB. The emission luminance is 1.
const Emission: [number, number, number] = [0.8, 0.8, 0.8];

// The coat IOR of the cases that don't set their own. Its normal-incidence Fresnel reflectance is F0 = 0.04.
const CoatIor = 1.5;

// The clear color, which no case can render, so a plane that isn't drawn fails every check.
const ClearColor: [number, number, number] = [1, 0, 1];

// Allowed difference from the expected linear value: two 8-bit steps.
const Tolerance = 2 / 255;

/**
 * Textures for the emission and coat inputs. Each is a 1x1 RGBA texture of 8-bit values, sampled as linear data.
 */
interface ITextureInputs {
    /** The emission color texel, multiplied into the emission color. */
    emissionColor: [number, number, number];
    /** The coat color texel, multiplied into the coat color. */
    coatColor: [number, number, number];
    /** The level of the coat color texture, which scales the texel. */
    coatColorLevel: number;
    /** The coat weight texel, whose red channel scales the coat weight. */
    coatWeight: number;
}

/**
 * The material of a glTF quad, built in the test so that no asset is fetched.
 */
interface IGltfMaterial {
    /** The base color factor. Volumetric transmission moves it into a coat, as a tint over the whole surface. */
    baseColor: [number, number, number];
    /** Whether the material has volumetric transmission, from KHR_materials_transmission and KHR_materials_volume. */
    volumetricTransmission: boolean;
    /** The KHR_materials_clearcoat factor, if the material has a clearcoat. */
    clearcoat?: number;
    /** The red values of a row of clearcoatTexture texels from left to right, if any, which multiply the clearcoat factor. */
    clearcoatTexels?: number[];
    /** Whether clearcoatTexture has a KHR_texture_transform that mirrors it in u, so its left texel covers the right half. */
    clearcoatTextureMirrored?: boolean;
    /** A tangent-space normal for clearcoatNormalTexture, as an 8-bit RGB texel, if any. */
    clearcoatNormalTexel?: [number, number, number];
    /** The texture coordinates clearcoatNormalTexture reads: 0, or 1 for a set whose u runs along the quad's y. Defaults to 0. */
    clearcoatNormalTexCoord?: number;
    /** A tangent-space normal for the base normalTexture, as an 8-bit RGB texel, if any. */
    normalTexel?: [number, number, number];
    /** A KHR_materials_coat coat, in place of the clearcoat: its factor, and the 8-bit RGB texel of its coatColorTexture. */
    coat?: { factor: number; colorTexel: [number, number, number] };
}

/**
 * An emissive plane setup to render without any light.
 */
interface IEmissionCase {
    /** Names the case in failure messages. */
    name: string;
    /** The coat weight. */
    coatWeight: number;
    /** The coat color, as linear RGB. */
    coatColor: [number, number, number];
    /** The angle in degrees between the plane's normal and the direction to the camera. */
    viewAngleDegrees: number;
    /** The coat IOR. Defaults to CoatIor. */
    coatIor?: number;
    /** The emission color, as linear RGB. Defaults to Emission. */
    emissionColor?: [number, number, number];
    /** Textures for the emission and coat inputs, if any. */
    textures?: ITextureInputs;
    /** A tangent-space normal for geometryCoatNormalTexture, as an 8-bit RGB texel, if any. */
    coatNormalTexel?: [number, number, number];
    /** A tangent-space normal for geometryNormalTexture, the base normal, as an 8-bit RGB texel, if any. */
    baseNormalTexel?: [number, number, number];
    /** Whether the coat inputs above go to a coat of the emission's own (_setEmissionCoat), coatNormalTexel as its normal texture, on a material without a coat. */
    ownEmissionCoat?: boolean;
    /** The texture coordinates the normal texture of the emission's own coat reads: 0, or 1 for a set whose u runs along the plane's y. Defaults to 0. */
    ownEmissionCoatNormalTexCoord?: number;
    /**
     * If set, a directional light lights the plane, and the material has an anisotropic specular lobe whose tangent is turned
     * by tangentAngle radians from the plane's u direction. The light comes from 10 degrees off the plane's normal, along x.
     */
    anisotropy?: { tangentAngle: number };
    /** A glTF to load and render instead of the plane, as JSON. The coat inputs above are then those of its clearcoat. */
    gltf?: string;
    /** The column of the render target to read, in its middle row. Defaults to the center. */
    pixelX?: number;
}

/**
 * What a case rendered.
 */
interface IEmissionCaseResult {
    /** The linear RGB read at the center. */
    color: number[];
    /** The defines of the shader the case rendered with, among the emission, coat and normal texture defines and the EMISSION_COAT ones. */
    checkedDefines: string[];
    /** The coat weight of the material the case rendered with. */
    coatWeight: number;
    /** The coat color of the material the case rendered with. */
    coatColor: number[];
}

/**
 * Encodes an 8-bit RGB image as a PNG data URI.
 * @param width the width of the image
 * @param texels the texels, a row of RGB triplets from left to right
 * @returns the data URI
 */
function createPngDataUri(width: number, texels: number[][]): string {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        return c >>> 0;
    });
    const crc32 = (bytes: Buffer) => {
        let c = 0xffffffff;
        for (const byte of bytes) {
            c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Buffer) => {
        const length = Buffer.alloc(4);
        length.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(texels.length / width, 4);
    // 8 bits per channel, RGB, no interlacing.
    header.set([8, 2, 0, 0, 0], 8);
    // Each row starts with filter type 0.
    const rows: number[] = [];
    for (let row = 0; row < texels.length / width; row++) {
        rows.push(0, ...texels.slice(row * width, (row + 1) * width).flat());
    }
    const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(Buffer.from(rows))),
        chunk("IEND", Buffer.alloc(0)),
    ]);
    return "data:image/png;base64," + png.toString("base64");
}

/**
 * Builds a glTF of an 8x8 quad in the XY plane, facing +Z, with an emissive material. Its first texture coordinates span
 * the quad with u along x, so the left texel of a 2x1 texture covers its left half. Its second ones swap u and v, so a
 * normal texture read through them has its tangent along y.
 * @param name names the material
 * @param emission the emissive factor, as linear RGB
 * @param material the rest of the material
 * @returns the glTF as JSON, with its buffer and images embedded
 */
function createGltf(name: string, emission: [number, number, number], material: IGltfMaterial): string {
    const positions = new Float32Array([-4, -4, 0, 4, -4, 0, 4, 4, 0, -4, 4, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uvs = new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]);
    const swappedUvs = new Float32Array([1, 0, 1, 1, 0, 1, 0, 0]);
    const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const buffer = Buffer.concat([
        Buffer.from(positions.buffer),
        Buffer.from(normals.buffer),
        Buffer.from(uvs.buffer),
        Buffer.from(swappedUvs.buffer),
        Buffer.from(indices.buffer),
    ]);
    // Each texture samples its texels unfiltered, so each half of the quad takes one texel of a 2x1 texture.
    const images: Array<{ uri: string }> = [];
    const addTexture = (width: number, texels: number[][], texCoord = 0) => {
        images.push({ uri: createPngDataUri(width, texels) });
        return { index: images.length - 1, texCoord };
    };
    const extensions: Record<string, object> = {};
    if (material.volumetricTransmission) {
        extensions.KHR_materials_transmission = { transmissionFactor: 1 };
        // A finite attenuation distance makes the volume absorb, which is when the base color goes into the coat.
        extensions.KHR_materials_volume = { thicknessFactor: 1, attenuationDistance: 1 };
    }
    if (material.clearcoat !== undefined) {
        const clearcoat: Record<string, unknown> = { clearcoatFactor: material.clearcoat };
        if (material.clearcoatTexels) {
            const clearcoatTexture: Record<string, unknown> = addTexture(
                material.clearcoatTexels.length,
                material.clearcoatTexels.map((red) => [red, 0, 0])
            );
            if (material.clearcoatTextureMirrored) {
                // u' = 1 - u
                clearcoatTexture.extensions = { KHR_texture_transform: { offset: [1, 0], scale: [-1, 1] } };
            }
            clearcoat.clearcoatTexture = clearcoatTexture;
        }
        if (material.clearcoatNormalTexel) {
            clearcoat.clearcoatNormalTexture = addTexture(1, [material.clearcoatNormalTexel], material.clearcoatNormalTexCoord);
        }
        extensions.KHR_materials_clearcoat = clearcoat;
    }
    if (material.coat) {
        extensions.KHR_materials_coat = { coatFactor: material.coat.factor, coatColorTexture: addTexture(1, [material.coat.colorTexel]) };
    }
    const normalTexture = material.normalTexel ? addTexture(1, [material.normalTexel]) : undefined;
    const textured = images.length > 0;
    return JSON.stringify({
        asset: { version: "2.0" },
        extensionsUsed: [...Object.keys(extensions), ...(material.clearcoatTextureMirrored ? ["KHR_texture_transform"] : [])],
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, TEXCOORD_1: 3 }, indices: 4, material: 0 }] }],
        materials: [
            {
                name,
                pbrMetallicRoughness: { baseColorFactor: [...material.baseColor, 1], metallicFactor: 0 },
                normalTexture,
                emissiveFactor: emission,
                extensions,
            },
        ],
        ...(textured
            ? {
                  samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }],
                  images,
                  textures: images.map((_, index) => ({ sampler: 0, source: index })),
              }
            : {}),
        buffers: [{ byteLength: buffer.length, uri: "data:application/octet-stream;base64," + buffer.toString("base64") }],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
            { buffer: 0, byteOffset: positions.byteLength, byteLength: normals.byteLength, target: 34962 },
            { buffer: 0, byteOffset: positions.byteLength + normals.byteLength, byteLength: uvs.byteLength, target: 34962 },
            { buffer: 0, byteOffset: positions.byteLength + normals.byteLength + uvs.byteLength, byteLength: swappedUvs.byteLength, target: 34962 },
            { buffer: 0, byteOffset: positions.byteLength + normals.byteLength + 2 * uvs.byteLength, byteLength: indices.byteLength, target: 34963 },
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-4, -4, 0], max: [4, 4, 0] },
            { bufferView: 1, componentType: 5126, count: 4, type: "VEC3" },
            { bufferView: 2, componentType: 5126, count: 4, type: "VEC2" },
            { bufferView: 3, componentType: 5126, count: 4, type: "VEC2" },
            { bufferView: 4, componentType: 5123, count: 6, type: "SCALAR" },
        ],
    });
}

/**
 * Returns a case that loads an emissive glTF quad. Its expected emission is that under its clearcoat alone, which has
 * glTF's IOR of 1.5, no color, and its own normal texture or else the geometric normal.
 * @param name names the case
 * @param material the material of the quad
 * @param viewAngleDegrees the angle in degrees between the quad's normal and the direction to the camera
 * @param overrides the expected coat inputs where the clearcoat factor and white don't give them, and the pixel to read
 * @returns the case
 */
function gltfCase(name: string, material: IGltfMaterial, viewAngleDegrees: number, overrides: Partial<IEmissionCase> = {}): IEmissionCase {
    return {
        name,
        coatWeight: material.clearcoat ?? 0,
        coatColor: [1, 1, 1],
        viewAngleDegrees,
        coatNormalTexel: material.clearcoatNormalTexel,
        gltf: createGltf(name, Emission, material),
        ...overrides,
    };
}

/**
 * Loads Babylon.js in the page with the blue noise texture served locally, and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function prepareEmissionPageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
}

/**
 * Renders each case as an emissive OpenPBR plane with no lights and no environment, so emission is all it shows, and
 * reads the linear color at the center of each.
 * @param page a page prepared by prepareEmissionPageAsync
 * @param cases the material setups to render, one after another
 * @returns what each case rendered, in order
 */
async function renderEmissionCasesAsync(page: Page, cases: IEmissionCase[]): Promise<IEmissionCaseResult[]> {
    return await page.evaluate(
        async ({ cases, emission, coatIor, clearColor, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const scene = new BABYLON.Scene(window.engine!);
            scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
            // Leave image processing to a post process that is never attached, so the target receives linear values.
            scene.imageProcessingConfiguration.applyByPostProcess = true;
            // A distant camera with a narrow field of view, so the view direction barely changes across the plane.
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 50), scene);
            camera.fov = 0.02;
            camera.setTarget(BABYLON.Vector3.Zero());
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 8 }, scene);
            // A second set of texture coordinates, with u and v swapped, so a normal texture read through it has its tangent along y.
            const uvs = plane.getVerticesData(BABYLON.VertexBuffer.UVKind)!;
            plane.setVerticesData(
                BABYLON.VertexBuffer.UV2Kind,
                uvs.map((_, index) => uvs[index ^ 1])
            );
            // Turns the glTF cases, whose quad faces the camera as loaded.
            const pivot = new BABYLON.TransformNode("pivot", scene);

            const target = new BABYLON.RenderTargetTexture("target", size, scene);
            target.activeCamera = camera;

            // Creates a 1x1 texture of the given 8-bit RGB values, sampled as linear data rather than sRGB.
            const createTexelTexture = (rgb: number[]) => {
                const texture = BABYLON.RawTexture.CreateRGBATexture(
                    new Uint8Array([rgb[0], rgb[1], rgb[2], 255]),
                    1,
                    1,
                    scene,
                    false,
                    false,
                    BABYLON.Texture.NEAREST_SAMPLINGMODE
                );
                texture.gammaSpace = false;
                return texture;
            };

            // Renders the mesh alone and reads a pixel of the middle row and what the material rendered with.
            const renderMeshAsync = async (
                name: string,
                mesh: InstanceType<typeof BABYLON.AbstractMesh>,
                material: InstanceType<typeof BABYLON.OpenPBRMaterial>,
                pixelX = size / 2
            ) => {
                target.renderList = [mesh];
                // Each render is a new frame, so the material prepares its defines again.
                scene.incrementRenderId();
                const deadline = performance.now() + readyTimeoutMs;
                while (!target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The "${name}" case did not become ready within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();
                const pixel = new Uint8Array(4);
                const read = await target.readPixels(0, 0, pixel, true, false, pixelX, size / 2, 1, 1);
                if (!read) {
                    throw new Error(`The "${name}" case could not be read back`);
                }
                // Read the effect the target's render pass drew with, to check which inputs it used.
                const effect = mesh.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect;
                if (!effect) {
                    throw new Error(`The "${name}" case has no effect for the render target's pass ${target.renderPassId}`);
                }
                const checkedDefines = effect.defines
                    .split("\n")
                    .map((line) => line.trim())
                    .filter((line) =>
                        /^#define (EMISSION_COLOR|COAT_COLOR|COAT_WEIGHT)(_GAMMA)?$|^#define (EMISSION_COAT(_WEIGHT|_COLOR|_NORMAL)?|GEOMETRY_NORMAL|GEOMETRY_COAT_NORMAL|ANISOTROPIC|TANGENT)$/.test(
                            line
                        )
                    );
                return {
                    color: Array.from(pixel.subarray(0, 3), (value) => value / 255),
                    checkedDefines,
                    coatWeight: material.coatWeight,
                    coatColor: material.coatColor.asArray(),
                };
            };

            const results = [];
            for (const emissionCase of cases) {
                const viewAngle = (emissionCase.viewAngleDegrees * Math.PI) / 180;
                if (emissionCase.gltf) {
                    // The loader finishes the materials (OpenPBRMaterialLoadingAdapter.finalizeAsync) after the load
                    // resolves, by the time it completes.
                    let completed: Promise<void> | undefined;
                    BABYLON.SceneLoader.OnPluginActivatedObservable.addOnce((plugin) => {
                        completed = (plugin as unknown as { whenCompleteAsync(): Promise<void> }).whenCompleteAsync();
                    });
                    const options = { pluginExtension: ".gltf", pluginOptions: { gltf: { useOpenPBR: true } } } as Parameters<typeof BABYLON.LoadAssetContainerAsync>[2];
                    const container = await BABYLON.LoadAssetContainerAsync("data:" + emissionCase.gltf, scene, options);
                    if (!completed) {
                        throw new Error(`The "${emissionCase.name}" case did not activate a loader`);
                    }
                    await completed;
                    container.addAllToScene();
                    container.meshes[0].parent = pivot;
                    pivot.rotation.y = viewAngle;
                    const mesh = container.meshes.find((candidate) => candidate.getTotalVertices() > 0);
                    if (!mesh || mesh.material?.getClassName() !== "OpenPBRMaterial") {
                        throw new Error(`The "${emissionCase.name}" case did not load a quad with an OpenPBR material`);
                    }
                    (mesh.material as InstanceType<typeof BABYLON.OpenPBRMaterial>).allowShaderHotSwapping = false;
                    const result = await renderMeshAsync(emissionCase.name, mesh, mesh.material as InstanceType<typeof BABYLON.OpenPBRMaterial>, emissionCase.pixelX);
                    container.dispose();
                    results.push(result);
                    continue;
                }
                // Face the plane toward the camera, then turn it away by the case's view angle.
                plane.rotation.y = Math.PI + viewAngle;
                const material = new BABYLON.OpenPBRMaterial(emissionCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                material.baseColor = BABYLON.Color3.Black();
                material.emissionColor = BABYLON.Color3.FromArray(emissionCase.emissionColor ?? emission);
                material.emissionLuminance = 1;
                if (emissionCase.ownEmissionCoat) {
                    const normalTexture = emissionCase.coatNormalTexel ? createTexelTexture(emissionCase.coatNormalTexel) : null;
                    if (normalTexture) {
                        normalTexture.coordinatesIndex = emissionCase.ownEmissionCoatNormalTexCoord ?? 0;
                    }
                    material._setEmissionCoat(
                        emissionCase.coatWeight,
                        BABYLON.Color3.FromArray(emissionCase.coatColor),
                        emissionCase.coatIor ?? coatIor,
                        null,
                        null,
                        normalTexture
                    );
                } else {
                    material.coatWeight = emissionCase.coatWeight;
                    material.coatColor = BABYLON.Color3.FromArray(emissionCase.coatColor);
                    material.coatIor = emissionCase.coatIor ?? coatIor;
                }
                const textures = emissionCase.textures;
                if (textures) {
                    material.emissionColorTexture = createTexelTexture(textures.emissionColor);
                    material.coatColorTexture = createTexelTexture(textures.coatColor);
                    material.coatColorTexture.level = textures.coatColorLevel;
                    material.coatWeightTexture = createTexelTexture([textures.coatWeight, 0, 0]);
                }
                if (emissionCase.coatNormalTexel && !emissionCase.ownEmissionCoat) {
                    material.geometryCoatNormalTexture = createTexelTexture(emissionCase.coatNormalTexel);
                }
                if (emissionCase.baseNormalTexel) {
                    material.geometryNormalTexture = createTexelTexture(emissionCase.baseNormalTexel);
                }
                let light: InstanceType<typeof BABYLON.DirectionalLight> | undefined;
                if (emissionCase.anisotropy) {
                    // The plane faces +z, so the light shines from 10 degrees off its normal, along x.
                    light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(-Math.sin(Math.PI / 18), 0, -Math.cos(Math.PI / 18)), scene);
                    light.intensity = 1;
                    material.specularRoughness = 0.5;
                    material.specularRoughnessAnisotropy = 0.8;
                    material.geometryTangentAngle = emissionCase.anisotropy.tangentAngle;
                }
                plane.material = material;
                results.push(await renderMeshAsync(emissionCase.name, plane, material));
                light?.dispose();
                material.dispose(false, true);
            }
            return results;
        },
        { cases, emission: Emission, coatIor: CoatIor, clearColor: ClearColor, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Returns the emission OpenPBR expects to leave a coat: lerp(1, coat_color * (1 - F_coat), coat_weight) times the
 * emission, with F_coat the Schlick Fresnel reflectance of the coat for the view angle. The texture inputs are applied
 * as the shader applies them: the emission and coat colors are multiplied by their texels, the coat color also by its
 * texture level, and the coat weight by the red channel of its texel.
 * @param emissionCase the case to compute the emission of
 * @returns the expected linear RGB
 */
function expectedEmission(emissionCase: IEmissionCase): number[] {
    const textures = emissionCase.textures;
    const emission = (emissionCase.emissionColor ?? Emission).map((value, channel) => value * (textures ? textures.emissionColor[channel] / 255 : 1));
    const coatColor = emissionCase.coatColor.map((value, channel) => value * (textures ? (textures.coatColor[channel] / 255) * textures.coatColorLevel : 1));
    const coatWeight = emissionCase.coatWeight * (textures ? textures.coatWeight / 255 : 1);
    const coatIor = emissionCase.coatIor ?? CoatIor;
    const f0 = ((coatIor - 1) / (coatIor + 1)) ** 2;
    // Babylon scales the coat's grazing reflectance down below an IOR of 1.5 (dielectricReflectance), for the coat
    // reflection and the light it lets through alike.
    const f90 = Math.min(2 * Math.abs(coatIor - 1), 1);
    // The Fresnel follows the angle between the view direction and the coat normal. A coat normal texel tilts it from the
    // geometric normal, across the plane in which the view turns away from the geometric normal (or head-on, where the
    // direction doesn't matter), so the cosine is the decoded normal's normalized z times that of the view angle. Left
    // out are the decoded normal's bitangent component, 1/255 as 128 decodes to it, and the view's turn to the pixel read
    // off the center: the cases keep the cosine where they change the emission by less than an 8-bit step together.
    let coatCosine = Math.cos((emissionCase.viewAngleDegrees * Math.PI) / 180);
    if (emissionCase.coatNormalTexel) {
        const normal = emissionCase.coatNormalTexel.map((value) => (value / 255) * 2 - 1);
        coatCosine *= normal[2] / Math.hypot(normal[0], normal[1], normal[2]);
    }
    const fresnel = f0 + (f90 - f0) * (1 - coatCosine) ** 5;
    return emission.map((value, channel) => value * (1 - coatWeight + coatWeight * coatColor[channel] * (1 - fresnel)));
}

/**
 * Renders the cases and checks each against the expected emission.
 * @param page a page prepared by prepareEmissionPageAsync
 * @param cases the material setups to render and check
 * @returns what each case rendered, in order
 */
async function checkEmissionCasesAsync(page: Page, cases: IEmissionCase[]): Promise<IEmissionCaseResult[]> {
    const results = await renderEmissionCasesAsync(page, cases);
    for (let i = 0; i < cases.length; i++) {
        const expected = expectedEmission(cases[i]);
        const message = `"${cases[i].name}" renders ${JSON.stringify(results[i].color)}, expected ${JSON.stringify(expected)}`;
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(results[i].color[channel] - expected[channel]), message).toBeLessThanOrEqual(Tolerance);
        }
    }
    return results;
}

/**
 * What renderShadowReceiverAsync read back.
 */
interface IShadowReceiverResult {
    /** The pixel of a floor point in the box's shadow and of a lit one, as read back, RGBA or BGRA. */
    shadowed: number[];
    lit: number[];
    /** The defines of the floor's shader. */
    defines: string[];
    /** The errors the WebGPU device reported, if any. */
    gpuErrors: string[];
}

/**
 * Renders an OpenPBR floor that receives the cascaded shadow of a box, from a directional light with four cascades. The floor
 * has vertex tangents, a normal texture and one set of texture coordinates, and an emission coat whose weight and color
 * textures have texture transforms of their own. A WGSL receiver with four cascades, a tangent frame and one shared UV set
 * already takes 15 inter-stage variables, and WebGPU's default limit is 16, so the emission coat textures must add none.
 * @param page a page prepared by prepareEmissionPageAsync
 * @returns the pixels read and the floor's defines
 */
async function renderShadowReceiverAsync(page: Page): Promise<IShadowReceiverResult> {
    return await page.evaluate(
        async ({ clearColor }) => {
            const BABYLON = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 12, -0.001), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
            const floor = BABYLON.MeshBuilder.CreateGround("floor", { width: 10, height: 10 }, scene);
            floor.receiveShadows = true;
            // The ground's u runs along x, so that is its tangent.
            const vertexCount = floor.getTotalVertices();
            floor.setVerticesData(
                BABYLON.VertexBuffer.TangentKind,
                new Float32Array(vertexCount * 4).map((_, index) => (index % 4 === 0 || index % 4 === 3 ? 1 : 0)),
                false,
                4
            );
            const box = BABYLON.MeshBuilder.CreateBox("box", { size: 2 }, scene);
            box.position.y = 2;
            // The light shines from x = -6 toward +x and down, so the box over the origin shadows the floor around (2, 0, 0),
            // and (2, 0, 3) is lit.
            const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(1, -1, 0), scene);
            light.position = new BABYLON.Vector3(-6, 6, 0);
            light.shadowMinZ = 1;
            light.shadowMaxZ = 20;
            const generator = new BABYLON.CascadedShadowGenerator(512, light);
            generator.numCascades = 4;
            generator.shadowMaxZ = 20;
            generator.addShadowCaster(box);

            const createTexelTexture = (rgb: number[]) => {
                const texture = BABYLON.RawTexture.CreateRGBATexture(
                    new Uint8Array([rgb[0], rgb[1], rgb[2], 255]),
                    1,
                    1,
                    scene,
                    false,
                    false,
                    BABYLON.Texture.NEAREST_SAMPLINGMODE
                );
                texture.gammaSpace = false;
                return texture;
            };
            const material = new BABYLON.OpenPBRMaterial("floor", scene);
            material.baseColor = new BABYLON.Color3(1, 1, 1);
            material.specularWeight = 0;
            material.geometryNormalTexture = createTexelTexture([128, 128, 255]);
            material.emissionColor = new BABYLON.Color3(0.2, 0.2, 0.2);
            material.emissionLuminance = 1;
            const weightTexture = createTexelTexture([255, 0, 0]);
            weightTexture.uScale = 2;
            const colorTexture = createTexelTexture([255, 255, 255]);
            colorTexture.uOffset = 0.25;
            material._setEmissionCoat(1, new BABYLON.Color3(1, 1, 1), 1.5, weightTexture, colorTexture, null);
            floor.material = material;
            await scene.whenReadyAsync();

            // Render through the engine's render loop and read during a frame: a WebGPU canvas texture cannot be read once the
            // frame is presented.
            const width = engine.getRenderWidth();
            const height = engine.getRenderHeight();
            const points = [new BABYLON.Vector3(2, 0, 0), new BABYLON.Vector3(2, 0, 3)];
            let framesLeft = 5;
            let reads: Promise<ArrayBufferView>[] | null = null;
            await new Promise<void>((resolve, reject) => {
                engine.runRenderLoop(() => {
                    try {
                        if (--framesLeft === 0) {
                            scene.onAfterRenderObservable.addOnce(() => {
                                const viewport = camera.viewport.toGlobal(width, height);
                                reads = points.map((point) => {
                                    const projected = BABYLON.Vector3.Project(point, BABYLON.Matrix.Identity(), scene.getTransformMatrix(), viewport);
                                    // The points lie on the middle row of the image, so the result does not depend on whether
                                    // readback rows run up or down.
                                    return engine.readPixels(Math.round(projected.x), height - 1 - Math.round(projected.y), 1, 1);
                                });
                            });
                        }
                        scene.render();
                        if (framesLeft === 0) {
                            engine.stopRenderLoop();
                            resolve();
                        }
                    } catch (error) {
                        engine.stopRenderLoop();
                        reject(error);
                    }
                });
            });
            const [shadowed, lit] = (await Promise.all(reads!)).map((data) => Array.from(new Uint8Array(data.buffer, data.byteOffset, 3)));
            const defines = (floor.subMeshes[0].effect?.defines ?? "")
                .split("\n")
                .map((line) => line.trim())
                .filter((line) => line.startsWith("#define "));
            scene.dispose();
            return { shadowed, lit, defines, gpuErrors };
        },
        { clearColor: ClearColor }
    );
}

/**
 * Registers the OpenPBR emission under coat tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREmissionUnderCoatTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR coat attenuates the emission beneath it (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        await checkEmissionCasesAsync(page, [
            // Without a coat the emission leaves unchanged.
            { name: "no coat", coatWeight: 0, coatColor, viewAngleDegrees: 0 },
            // A full coat tints it by coat_color and passes 1 - F0 = 0.96 of it head-on.
            { name: "full coat, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0 },
            // A half coat mixes the uncoated and coated emission.
            { name: "half coat, head-on", coatWeight: 0.5, coatColor, viewAngleDegrees: 0 },
            // Toward grazing the coat reflects more, here about 25%, and passes less.
            { name: "full coat, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75 },
        ]);
    });

    test(`OpenPBR coat Fresnel on the emission follows the coat IOR (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        await checkEmissionCasesAsync(page, [
            // A coat IOR of 1.3 has F0 = 0.017, so it passes more of the emission head-on than the default 1.5.
            { name: "coat IOR 1.3, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatIor: 1.3 },
            // Its grazing reflectance is scaled to 0.6, so at 75 degrees it reflects about 15% rather than 24%.
            { name: "coat IOR 1.3, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75, coatIor: 1.3 },
            // A coat IOR of 2.0 has F0 = 0.11 and reflects about 31% at 75 degrees.
            { name: "coat IOR 2.0, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatIor: 2 },
            { name: "coat IOR 2.0, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75, coatIor: 2 },
        ]);
    });

    test(`OpenPBR coat attenuates textured emission with textured coat inputs (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        // Texel values that are exact in 8 bits: 204 = 0.8, 153 = 0.6, 102 = 0.4. The coat weight's 179 (about 0.702) matches no
        // other texel, so a coat weight sampled from another texture would show.
        const textures: ITextureInputs = { emissionColor: [204, 255, 102], coatColor: [255, 153, 255], coatColorLevel: 0.9, coatWeight: 179 };
        // The emission is (1, 0.8, 1) * (0.8, 1, 0.4) = (0.8, 0.8, 0.4), the coat color (1, 1, 0.5) * (1, 0.6, 1) * 0.9 =
        // (0.9, 0.54, 0.45), and the coat weight 0.75 * 179 / 255, about 0.53.
        const results = await checkEmissionCasesAsync(page, [
            { name: "textured, head-on", coatWeight: 0.75, coatColor: [1, 1, 0.5], emissionColor: [1, 0.8, 1], viewAngleDegrees: 0, textures },
            { name: "textured, 75 degrees", coatWeight: 0.75, coatColor: [1, 1, 0.5], emissionColor: [1, 0.8, 1], viewAngleDegrees: 75, textures },
        ]);
        // The shader sampled all three textures, as linear data.
        for (const result of results) {
            expect(result.checkedDefines.sort()).toEqual(["#define COAT_COLOR", "#define COAT_WEIGHT", "#define EMISSION_COLOR"]);
        }
    });

    test(`OpenPBR coat Fresnel on the emission follows the coat normal (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        // A normal tilted 75 degrees about the tangent-space y axis: (sin 75, 0, cos 75) encoded as 8-bit RGB. It decodes
        // to a normal about 75.3 degrees from the geometric one.
        const tilted: [number, number, number] = [251, 128, 160];
        const cases: IEmissionCase[] = [
            // The plane faces the camera, so the emission leaves through the coat head-on unless the coat normal turns.
            { name: "coat normal tilted, head-on plane", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatNormalTexel: tilted },
            // The base normal doesn't affect the coat Fresnel, so tilting it alone leaves the head-on attenuation.
            { name: "base normal tilted, head-on plane", coatWeight: 1, coatColor, viewAngleDegrees: 0, baseNormalTexel: tilted },
            // A coat of the emission's own follows its own normal texture, on a material without a coat normal.
            { name: "own emission coat normal tilted, head-on plane", coatWeight: 1, coatColor, viewAngleDegrees: 0, coatNormalTexel: tilted, ownEmissionCoat: true },
        ];
        const results = await checkEmissionCasesAsync(page, cases);
        // Each case sampled the one normal texture it set.
        expect(results[0].checkedDefines).toContain("#define GEOMETRY_COAT_NORMAL");
        expect(results[0].checkedDefines).not.toContain("#define GEOMETRY_NORMAL");
        expect(results[1].checkedDefines).toContain("#define GEOMETRY_NORMAL");
        expect(results[1].checkedDefines).not.toContain("#define GEOMETRY_COAT_NORMAL");
        expect(results[2].checkedDefines).toContain("#define EMISSION_COAT_NORMAL");
        expect(results[2].checkedDefines).not.toContain("#define GEOMETRY_NORMAL");
        expect(results[2].checkedDefines).not.toContain("#define GEOMETRY_COAT_NORMAL");
    });

    test(`OpenPBR emission coat normal leaves the anisotropy frame alone (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        // The plane has no vertex tangents, so the anisotropy takes its frame from the first texture coordinates. A coat of
        // the emission's own with a normal texture on the second ones, whose u runs along y, must not turn that frame. Its
        // weight is 0, so it leaves the emission alone, and only the frame of the specular lobe could change the result.
        const anisotropic = (name: string, tangentAngle: number, emissionCoatNormal: boolean): IEmissionCase => ({
            name,
            coatWeight: 0,
            coatColor: [1, 1, 1],
            viewAngleDegrees: 0,
            emissionColor: [0.1, 0.1, 0.1],
            ownEmissionCoat: true,
            coatNormalTexel: emissionCoatNormal ? [251, 128, 160] : undefined,
            ownEmissionCoatNormalTexCoord: 1,
            anisotropy: { tangentAngle },
        });
        const results = await renderEmissionCasesAsync(page, [
            anisotropic("anisotropy", 0, false),
            anisotropic("anisotropy with the tangent turned 90 degrees", Math.PI / 2, false),
            anisotropic("anisotropy with an emission coat normal on turned texture coordinates", 0, true),
        ]);
        const [plain, turned, withEmissionCoatNormal] = results;
        const message = `renders ${JSON.stringify(results.map((result) => result.color))}`;
        // The control: turning the tangent changes the result well beyond the tolerance of the comparison below, so the read
        // pixel shows the frame of the lobe.
        expect(Math.abs(plain.color[0] - turned.color[0]), message).toBeGreaterThan(10 * Tolerance);
        for (const result of results) {
            expect(result.checkedDefines, message).toContain("#define ANISOTROPIC");
            expect(result.checkedDefines, message).not.toContain("#define TANGENT");
        }
        expect(withEmissionCoatNormal.checkedDefines, message).toContain("#define EMISSION_COAT_NORMAL");
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(withEmissionCoatNormal.color[channel] - plain.color[channel]), message).toBeLessThanOrEqual(Tolerance);
        }
    });

    test(`OpenPBR emission of a glTF with volumetric transmission lies under its clearcoat only (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        // For volumetric transmission the loader moves the base color into a coat over the whole surface, with weight 1. A
        // black base color makes that coat black, so the emission would vanish under it, and so would the transmitted
        // background, which leaves the emission alone in the image.
        const black: [number, number, number] = [0, 0, 0];
        const cases = [
            // Without transmission the base color stays the base color, and the clearcoat is the coat.
            gltfCase("glTF, no clearcoat", { baseColor: black, volumetricTransmission: false }, 0),
            gltfCase("glTF, clearcoat", { baseColor: black, volumetricTransmission: false, clearcoat: 1 }, 0),
            // With volumetric transmission the emission is left as it is without a clearcoat...
            gltfCase("glTF volume, no clearcoat, head-on", { baseColor: black, volumetricTransmission: true }, 0),
            gltfCase("glTF volume, no clearcoat, 75 degrees", { baseColor: black, volumetricTransmission: true }, 75),
            // ...and lies under the clearcoat, untinted, with one.
            gltfCase("glTF volume, clearcoat, head-on", { baseColor: black, volumetricTransmission: true, clearcoat: 1 }, 0),
            gltfCase("glTF volume, clearcoat, 75 degrees", { baseColor: black, volumetricTransmission: true, clearcoat: 1 }, 75),
            gltfCase("glTF volume, half clearcoat, 75 degrees", { baseColor: black, volumetricTransmission: true, clearcoat: 0.5 }, 75),
        ];
        const results = await checkEmissionCasesAsync(page, cases);
        for (let index = 0; index < cases.length; index++) {
            if (index < 2) {
                // Without transmission the coat is the clearcoat, and the emission lies under it.
                expect(results[index].coatWeight, cases[index].name).toBe(cases[index].coatWeight);
                expect(results[index].checkedDefines, cases[index].name).not.toContain("#define EMISSION_COAT");
            } else {
                // With volumetric transmission the loader made the black coat, and the emission has a coat of its own.
                expect(results[index].coatWeight, cases[index].name).toBe(1);
                expect(results[index].coatColor, cases[index].name).toEqual(black);
                expect(results[index].checkedDefines, cases[index].name).toContain("#define EMISSION_COAT");
            }
        }
    });

    test(`OpenPBR emission of a glTF with volumetric transmission follows its clearcoat's textures and normal (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const black: [number, number, number] = [0, 0, 0];
        // Pixels on the left and right halves of the quad, which take the left and right texels of a 2x1 texture. They are
        // next to the center, where the view angle is the case's.
        const left = TargetSize / 2 - 1;
        const right = TargetSize / 2;
        // A clearcoat texture black on the left and white on the right, so only the right half has the clearcoat.
        const clearcoatTexels = [0, 255];
        // A normal tilted 75 degrees, which decodes to about 75.3 degrees, as in the coat normal test.
        const tilted: [number, number, number] = [251, 128, 160];
        // A normal tilted 45 degrees, (sin 45, 0, cos 45) encoded as 8-bit RGB.
        const halfTilted: [number, number, number] = [218, 128, 218];
        // A base normal tilted about 85 degrees. The loader blends it into the coat normal by the clearcoat weight.
        const steep: [number, number, number] = [254, 128, 139];
        const flat: [number, number, number] = [128, 128, 255];
        // Each setup is checked without transmission, where the clearcoat is the material's coat (the control), and with
        // volumetric transmission, where the loader merges it into the tint coat and the emission keeps it apart.
        const setups: Array<{
            name: string;
            material: Omit<IGltfMaterial, "volumetricTransmission">;
            viewAngleDegrees: number;
            expected?: Partial<IEmissionCase>;
            samples: string[];
            /** The material of the control, if not the same. */
            control?: Omit<IGltfMaterial, "volumetricTransmission">;
        }> = [
            // The black texel leaves the emission as it is, and the white one puts it under the whole clearcoat.
            {
                name: "black clearcoat texel, head-on",
                material: { baseColor: black, clearcoat: 1, clearcoatTexels },
                viewAngleDegrees: 0,
                expected: { coatWeight: 0, pixelX: left },
                samples: ["EMISSION_COAT_WEIGHT"],
            },
            {
                name: "white clearcoat texel, head-on",
                material: { baseColor: black, clearcoat: 1, clearcoatTexels },
                viewAngleDegrees: 0,
                expected: { coatWeight: 1, pixelX: right },
                samples: ["EMISSION_COAT_WEIGHT"],
            },
            {
                name: "black clearcoat texel, 75 degrees",
                material: { baseColor: black, clearcoat: 1, clearcoatTexels },
                viewAngleDegrees: 75,
                expected: { coatWeight: 0, pixelX: left },
                samples: ["EMISSION_COAT_WEIGHT"],
            },
            {
                name: "white clearcoat texel, 75 degrees",
                material: { baseColor: black, clearcoat: 1, clearcoatTexels },
                viewAngleDegrees: 75,
                expected: { coatWeight: 1, pixelX: right },
                samples: ["EMISSION_COAT_WEIGHT"],
            },
            // The quad faces the camera, and the Fresnel of a half clearcoat follows its own normal, not the merged one.
            {
                name: "half clearcoat with a tilted normal",
                material: { baseColor: black, clearcoat: 0.5, clearcoatNormalTexel: tilted },
                viewAngleDegrees: 0,
                samples: ["EMISSION_COAT_NORMAL"],
            },
            // Without a normal texture the clearcoat takes the geometric normal, whatever the base normal. At 75 degrees a
            // quarter clearcoat passes 0.749 of the emission, the merged normal would pass about 0.79, and no clearcoat 0.8.
            {
                name: "quarter clearcoat over a tilted base normal, 75 degrees",
                material: { baseColor: black, clearcoat: 0.25, normalTexel: steep },
                viewAngleDegrees: 75,
                samples: [],
            },
            // Without vertex tangents, the clearcoat normal is read in the frame of its own texture coordinates, whose u
            // runs along y, across the plane the view turns in, rather than in that of the base normal's, whose u runs
            // along x. The control has no base normal texture, so its coat reads the clearcoat normal in that frame too.
            // The clearcoat passes about 0.68 of the emission; read in the base normal's frame it would pass about 0.6
            // or 0.77, and with the geometric normal 0.74.
            {
                name: "clearcoat normal on its own texture coordinates, 60 degrees",
                material: { baseColor: black, clearcoat: 1, clearcoatNormalTexel: halfTilted, clearcoatNormalTexCoord: 1, normalTexel: flat },
                viewAngleDegrees: 60,
                samples: ["EMISSION_COAT_NORMAL"],
                control: { baseColor: black, clearcoat: 1, clearcoatNormalTexel: halfTilted, clearcoatNormalTexCoord: 1 },
            },
            // A KHR_texture_transform applies to the clearcoat texture: mirrored, its white texel covers the left half.
            {
                name: "mirrored clearcoat texture, left, 75 degrees",
                material: { baseColor: black, clearcoat: 1, clearcoatTexels, clearcoatTextureMirrored: true },
                viewAngleDegrees: 75,
                expected: { coatWeight: 1, pixelX: left },
                samples: ["EMISSION_COAT_WEIGHT"],
            },
            {
                name: "mirrored clearcoat texture, right, 75 degrees",
                material: { baseColor: black, clearcoat: 1, clearcoatTexels, clearcoatTextureMirrored: true },
                viewAngleDegrees: 75,
                expected: { coatWeight: 0, pixelX: right },
                samples: ["EMISSION_COAT_WEIGHT"],
            },
            // A KHR_materials_coat color texture tints the emission: magenta takes out its green.
            {
                name: "coat color texture",
                material: { baseColor: black, coat: { factor: 1, colorTexel: [255, 0, 255] } },
                viewAngleDegrees: 0,
                expected: { coatWeight: 1, coatColor: [1, 0, 1] },
                samples: ["EMISSION_COAT_COLOR"],
            },
        ];
        const cases: IEmissionCase[] = [];
        for (const volumetricTransmission of [false, true]) {
            for (const setup of setups) {
                const name = `glTF ${volumetricTransmission ? "volume" : "control"}, ${setup.name}`;
                const material = (!volumetricTransmission && setup.control) || setup.material;
                cases.push(gltfCase(name, { ...material, volumetricTransmission }, setup.viewAngleDegrees, setup.expected));
            }
        }
        const results = await checkEmissionCasesAsync(page, cases);

        // At 75 degrees the halves of the control differ by about a quarter of the emission, so each read samples its texel.
        expect(results[2].color[0] - results[3].color[0], "the halves of the control at 75 degrees").toBeGreaterThan(0.15);
        for (let index = 0; index < cases.length; index++) {
            const setup = setups[index % setups.length];
            const emissionCoatDefines = results[index].checkedDefines.filter((define) => define.startsWith("#define EMISSION_COAT"));
            if (index < setups.length) {
                // Without transmission the emission lies under the material's coat.
                expect(emissionCoatDefines, cases[index].name).toEqual([]);
            } else {
                // With it, the emission has its own coat, which samples the glTF coat's textures.
                expect(results[index].coatWeight, cases[index].name).toBe(1);
                expect(emissionCoatDefines.sort(), cases[index].name).toEqual(["#define EMISSION_COAT", ...setup.samples.map((define) => `#define ${define}`)].sort());
            }
        }
    });

    test(`OpenPBR emission coat textures with texture transforms keep a cascaded shadow receiver drawing with its shadows (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const { shadowed, lit, defines, gpuErrors } = await renderShadowReceiverAsync(page);
        const message = `renders ${JSON.stringify({ shadowed, lit })}`;
        expect(gpuErrors).toEqual([]);
        // The floor drew with its cascaded shadow, its tangent frame and both emission coat textures.
        for (const define of ["SHADOW0", "SHADOWCSM0", "SHADOWCSMNUM_CASCADES0 4", "TANGENT", "GEOMETRY_NORMAL", "EMISSION_COAT_WEIGHT", "EMISSION_COAT_COLOR"]) {
            expect(defines, define).toContain(`#define ${define}`);
        }
        // Both points are the gray floor, not the magenta clear color: the emission lights the shadowed one.
        for (const pixel of [shadowed, lit]) {
            expect(Math.max(...pixel) - Math.min(...pixel), message).toBeLessThan(10);
            expect(pixel[1], message).toBeGreaterThan(20);
        }
        // The shadow darkens the floor.
        expect(lit[1] - shadowed[1], message).toBeGreaterThan(40);
    });
}
