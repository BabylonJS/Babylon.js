import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// How long each case may take to compile its shaders and load its textures before the test fails.
const ReadyTimeoutMs = 20000;

/** The RGBA bytes of a texel. */
type Texel = [number, number, number, number];

/**
 * A texture of a single texel, or of two side by side, sampled without filtering, on a UV set, and offset along u.
 */
interface ITextureProperties {
    /** The texel, or the left one when there are two. */
    texel: Texel;
    /** The right texel, if there are two. */
    rightTexel?: Texel;
    /** The UV set, the first one by default. */
    coordinatesIndex?: number;
    /** The offset along u, applied by the texture matrix. */
    uOffset?: number;
}

/** Material properties to set, with colors as linear RGB arrays. */
type MaterialProperties = Record<string, boolean | number | [number, number, number] | ITextureProperties>;

/**
 * A material to render to the geometry buffer.
 */
interface IReflectivityCase {
    /** Names the case in failure messages. */
    name: string;
    /** The class of the material. */
    materialClass: "PBRMaterial" | "PBRSpecularGlossinessMaterial";
    /** The material properties. */
    properties: MaterialProperties;
    /** Whether to render with specular textures disabled (MaterialFlags.SpecularTextureEnabled). */
    specularTexturesDisabled?: boolean;
    /** Coordinates to give every vertex of the sphere in its first UV set, instead of its own. */
    uv?: [number, number];
    /** Coordinates to give every vertex of the sphere in a third UV set, which it doesn't have otherwise. */
    uv3?: [number, number];
    /**
     * Whether to draw the sphere skinned, with a second UV set and an instance, to a geometry buffer that writes the velocity too,
     * rather than through screen-space reflections. Its positions, normals, first two UV sets, bone indices and weights, and the
     * instances' current and previous world matrices then fill WebGPU's default eight vertex buffers.
     */
    skinnedInstancesWithVelocity?: boolean;
    /** Whether the skinned sphere has its second UV set and its bone indices interleaved in one buffer, rather than each in its own. */
    uv2WithBoneIndices?: boolean;
}

/** What the geometry buffer wrote at the center of the sphere, and how it drew it. */
interface IReflectivityResult {
    /** The RGBA reflectivity, scaled to bytes. */
    reflectivity: number[];
    /** The attributes of the geometry buffer's effect for the sphere. */
    attributes: string[];
    /** WebGPU's limit on vertex buffers, or null on WebGL. */
    maxVertexBuffers: number | null;
}

/**
 * Loads Babylon.js in the page and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 * @returns the errors the page logs from now on
 */
async function preparePageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<string[]> {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName });
    // Collect the errors once the page is set up, so a failure of an optional script it loads doesn't count.
    const errors: string[] = [];
    page.on("console", (message) => {
        if (message.type() === "error") {
            errors.push(message.text());
        }
    });
    page.on("pageerror", (error) => errors.push(error.message));
    return errors;
}

/**
 * Renders a sphere with the case's material through screen-space reflections on the geometry buffer renderer, and
 * reads the reflectivity at its center.
 * @param page a page prepared by preparePageAsync
 * @param errors the errors the page logged, added to the message when the case fails to render
 * @param reflectivityCase the case to render
 * @returns the reflectivity at the center of the sphere, and the attributes it was drawn with
 */
async function renderReflectivityAsync(page: Page, errors: string[], reflectivityCase: IReflectivityCase): Promise<IReflectivityResult> {
    try {
        return await page.evaluate(
            async ({ reflectivityCase, readyTimeoutMs }) => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                const specularTextureEnabled = BABYLON.MaterialFlags.SpecularTextureEnabled;
                try {
                    if (reflectivityCase.specularTexturesDisabled) {
                        BABYLON.MaterialFlags.SpecularTextureEnabled = false;
                    }
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -4), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());
                    new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, -1), scene);
                    const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, scene);
                    const vertexCount = sphere.getTotalVertices();
                    for (const [kind, uv] of [
                        [BABYLON.VertexBuffer.UVKind, reflectivityCase.uv],
                        [BABYLON.VertexBuffer.UV3Kind, reflectivityCase.uv3],
                    ] as const) {
                        if (uv) {
                            sphere.setVerticesData(kind, Array.from({ length: vertexCount }, () => uv).flat());
                        }
                    }
                    const material = new BABYLON[reflectivityCase.materialClass]("material", scene);
                    const target = material as unknown as Record<string, unknown>;
                    for (const [property, value] of Object.entries(reflectivityCase.properties)) {
                        if (Array.isArray(value)) {
                            target[property] = BABYLON.Color3.FromArray(value);
                        } else if (typeof value === "object") {
                            const texels = value.rightTexel ? [...value.texel, ...value.rightTexel] : value.texel;
                            const texture = BABYLON.RawTexture.CreateRGBATexture(
                                new Uint8Array(texels),
                                texels.length / 4,
                                1,
                                scene,
                                false,
                                false,
                                BABYLON.Texture.NEAREST_SAMPLINGMODE
                            );
                            texture.coordinatesIndex = value.coordinatesIndex ?? 0;
                            texture.uOffset = value.uOffset ?? 0;
                            target[property] = texture;
                        } else {
                            target[property] = value;
                        }
                    }
                    sphere.material = material;
                    if (reflectivityCase.skinnedInstancesWithVelocity) {
                        const uvs = sphere.getVerticesData(BABYLON.VertexBuffer.UVKind)!;
                        if (reflectivityCase.uv2WithBoneIndices) {
                            // The second UV set, then the bone indices, all 0, for each vertex.
                            const data = new Float32Array(vertexCount * 6);
                            for (let vertex = 0; vertex < vertexCount; vertex++) {
                                data.set([uvs[vertex * 2], uvs[vertex * 2 + 1]], vertex * 6);
                            }
                            const buffer = new BABYLON.Buffer(scene.getEngine(), data, false, 6);
                            sphere.setVerticesBuffer(buffer.createVertexBuffer(BABYLON.VertexBuffer.UV2Kind, 0, 2));
                            sphere.setVerticesBuffer(buffer.createVertexBuffer(BABYLON.VertexBuffer.MatricesIndicesKind, 2, 4));
                        } else {
                            sphere.setVerticesData(BABYLON.VertexBuffer.UV2Kind, uvs);
                            sphere.setVerticesData(BABYLON.VertexBuffer.MatricesIndicesKind, new Array(vertexCount * 4).fill(0));
                        }
                        const skeleton = new BABYLON.Skeleton("skeleton", "skeleton", scene);
                        new BABYLON.Bone("bone", skeleton);
                        sphere.skeleton = skeleton;
                        sphere.setVerticesData(BABYLON.VertexBuffer.MatricesWeightsKind, Array.from({ length: vertexCount }, () => [1, 0, 0, 0]).flat());
                        // In view, behind the sphere, so that the sphere is drawn instanced.
                        sphere.createInstance("instance").position.z = 4;
                        const renderer = scene.enableGeometryBufferRenderer()!;
                        renderer.enableReflectivity = true;
                        renderer.enableVelocity = true;
                    } else {
                        new BABYLON.SSRRenderingPipeline("ssr", scene, [camera], true);
                    }

                    const engine = scene.getEngine();
                    const deadline = performance.now() + readyTimeoutMs;
                    for (let readyFrames = 0; readyFrames < 2;) {
                        engine.beginFrame();
                        scene.render();
                        engine.endFrame();
                        // The geometry buffer's own pass: scene.render() leaves the camera pass's effect on the mesh.
                        const geometryBuffer = scene.geometryBufferRenderer?.getGBuffer();
                        const ready = scene.isReady() && !!geometryBuffer && geometryBuffer.isReadyForRendering();
                        readyFrames = ready ? readyFrames + 1 : 0;
                        if (performance.now() > deadline) {
                            throw new Error(`The "${reflectivityCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();

                    const geometryBufferRenderer = scene.geometryBufferRenderer!;
                    const index = geometryBufferRenderer.getTextureIndex(BABYLON.GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE);
                    const texture = geometryBufferRenderer.getGBuffer().textures[index];
                    const x = Math.floor(engine.getRenderWidth() / 2);
                    const y = Math.floor(engine.getRenderHeight() / 2);
                    const pixel = await texture.readPixels(0, 0, null, true, false, x, y, 1, 1);
                    const attributes = sphere.subMeshes[0]._getDrawWrapper(geometryBufferRenderer.getGBuffer().renderPassId)?.effect?.getAttributesNames() ?? [];
                    const maxVertexBuffers = engine.isWebGPU ? (engine as WebGPUEngine).currentLimits.maxVertexBuffers : null;
                    if (pixel instanceof Uint8Array) {
                        return { reflectivity: Array.from(pixel), attributes, maxVertexBuffers };
                    }
                    if (pixel instanceof Float32Array) {
                        return { reflectivity: Array.from(pixel, (value) => Math.round(value * 255)), attributes, maxVertexBuffers };
                    }
                    throw new Error(`The "${reflectivityCase.name}" case could not read the reflectivity (${pixel ? pixel.constructor.name : "no pixel"})`);
                } finally {
                    BABYLON.MaterialFlags.SpecularTextureEnabled = specularTextureEnabled;
                    scene.dispose();
                }
            },
            { reflectivityCase, readyTimeoutMs: ReadyTimeoutMs }
        );
    } catch (error) {
        throw new Error(`${(error as Error).message}\nLogged errors: ${errors.join("\n")}`);
    }
}

/**
 * Registers the geometry buffer reflectivity tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateGeometryBufferReflectivityTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`The geometry buffer writes the glossiness of the specular-glossiness workflows to the reflectivity (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        // Alpha holds the glossiness, as SSR reads it, and rgb the specular color in linear space. The texel's color is
        // 128, 102, 77 in gamma space, which textures are in by default.
        const linear = (value: number) => Math.pow(value / 255, 2.2) * 255;
        const texel: Texel = [128, 102, 77, 128];
        // PBRMaterial's automatic micro-surface (computeDefaultMicroSurface): from the luminance of the texture's color in linear
        // space, times its reflectivity color.
        const automaticGlossiness = (reflectivityColor: number) =>
            (Math.sqrt(reflectivityColor * (0.2126 * linear(texel[0]) + 0.7152 * linear(texel[1]) + 0.0722 * linear(texel[2]))) / Math.sqrt(255)) * 0.95;
        // Micro-surface textures, read from their red channel.
        const lowMicroSurface: Texel = [64, 0, 0, 255];
        const highMicroSurface: Texel = [191, 0, 0, 255];
        // A micro-surface texture whose halves differ. The center of the sphere, which the readback reads, is at u = 0.25 in the
        // sphere's own first UV set, on the low half. Set to (0.25, 0.5), the first UV set reads the low half too, and a third
        // UV set set to (0.75, 0.5) reads the high half.
        const lowHighMicroSurface: ITextureProperties = { texel: lowMicroSurface, rightTexel: highMicroSurface };
        const uvSets = { uv: [0.25, 0.5], uv3: [0.75, 0.5] } satisfies Partial<IReflectivityCase>;
        const cases: [IReflectivityCase, number][] = [
            [{ name: "PBRMaterial", materialClass: "PBRMaterial", properties: { reflectivityColor: [0.5, 0.4, 0.3], microSurface: 0.6 } }, 0.6],
            [{ name: "PBRSpecularGlossinessMaterial", materialClass: "PBRSpecularGlossinessMaterial", properties: { specularColor: [0.5, 0.4, 0.3], glossiness: 0.4 } }, 0.4],
            // An overshooting micro-surface is clamped, as the material clamps it.
            [{ name: "PBRMaterial with an overshooting micro-surface", materialClass: "PBRMaterial", properties: { reflectivityColor: [0.5, 0.4, 0.3], microSurface: 1.5 } }, 1],
            // A reflectivity texture's alpha is the glossiness only when the material reads it so.
            [{ name: "PBRMaterial with a reflectivity texture", materialClass: "PBRMaterial", properties: { reflectivityTexture: { texel }, microSurface: 0.5 } }, 0.5],
            [
                {
                    name: "PBRMaterial with the glossiness in a reflectivity texture",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.5, useMicroSurfaceFromReflectivityMapAlpha: true },
                },
                0.25,
            ],
            // Without the texture's alpha, the material can derive its glossiness from the texture's color, and scale it with a
            // micro-surface texture.
            [
                {
                    name: "PBRMaterial with the glossiness derived from a reflectivity texture's color",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, reflectivityColor: [0.5, 0.5, 0.5], microSurface: 1, useAutoMicroSurfaceFromReflectivityMap: true },
                },
                automaticGlossiness(0.5),
            ],
            [
                {
                    name: "PBRMaterial with a low micro-surface texture",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 1, microSurfaceTexture: { texel: lowMicroSurface } },
                },
                64 / 255,
            ],
            [
                {
                    name: "PBRMaterial with a high micro-surface texture",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 1, microSurfaceTexture: { texel: highMicroSurface } },
                },
                191 / 255,
            ],
            [
                {
                    name: "PBRMaterial with the glossiness derived from a reflectivity texture's color and a micro-surface texture",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        microSurface: 0.8,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: { texel: highMicroSurface },
                    },
                },
                0.8 * automaticGlossiness(1) * (191 / 255),
            ],
            // With specular textures disabled, the material only has its micro-surface.
            [
                {
                    name: "PBRMaterial with the glossiness derived from textures, with specular textures disabled",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        microSurface: 0.6,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: { texel: highMicroSurface },
                    },
                    specularTexturesDisabled: true,
                },
                0.6,
            ],
            // The micro-surface texture is sampled with its own UV set, as in the material, here the first one, reading the low half,
            [
                {
                    name: "PBRMaterial with a micro-surface texture on the first UV set",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.6, microSurfaceTexture: lowHighMicroSurface },
                    ...uvSets,
                },
                0.6 * (64 / 255),
            ],
            // or the third one, reading the high half,
            [
                {
                    name: "PBRMaterial with a micro-surface texture on the third UV set",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.6, microSurfaceTexture: { ...lowHighMicroSurface, coordinatesIndex: 2 } },
                    ...uvSets,
                },
                0.6 * (191 / 255),
            ],
            // transformed by the texture's matrix, which offsets the coordinates back to the low half.
            [
                {
                    name: "PBRMaterial with an offset micro-surface texture on the third UV set",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.6, microSurfaceTexture: { ...lowHighMicroSurface, coordinatesIndex: 2, uOffset: -0.5 } },
                    ...uvSets,
                },
                0.6 * (64 / 255),
            ],
            // On a mesh without that UV set, the texture has no coordinates, and the geometry pass leaves it out.
            [
                {
                    name: "PBRMaterial with a micro-surface texture on a third UV set the mesh doesn't have",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.6, microSurfaceTexture: { ...lowHighMicroSurface, coordinatesIndex: 2 } },
                    uv: uvSets.uv,
                },
                0.6,
            ],
            // The geometry pass samples the reflectivity texture with the first two UV sets only, so doesn't derive the glossiness
            // from its color on another one.
            [
                {
                    name: "PBRMaterial with the glossiness derived from a reflectivity texture's color on the third UV set",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel, coordinatesIndex: 2 }, microSurface: 0.6, useAutoMicroSurfaceFromReflectivityMap: true },
                    ...uvSets,
                },
                0.6,
            ],
            // With specular textures disabled, the materials ignore the glossiness in the texture's alpha too.
            [
                {
                    name: "PBRMaterial with the glossiness in a reflectivity texture, with specular textures disabled",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.6, useMicroSurfaceFromReflectivityMapAlpha: true },
                    specularTexturesDisabled: true,
                },
                0.6,
            ],
            [
                {
                    name: "PBRSpecularGlossinessMaterial with a texture, with specular textures disabled",
                    materialClass: "PBRSpecularGlossinessMaterial",
                    properties: { specularGlossinessTexture: { texel }, glossiness: 0.6 },
                    specularTexturesDisabled: true,
                },
                0.6,
            ],
            // The geometry pass displaces the texture coordinates as the material's parallax does, from the direction to the eye, so
            // it derives the glossiness from the textures as the material: at the center of the sphere, which faces the camera, the
            // displacement is nil and both read the low texel.
            [
                {
                    name: "PBRMaterial with the glossiness derived from textures, under parallax",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        reflectivityColor: [0.5, 0.5, 0.5],
                        microSurface: 0.6,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: lowHighMicroSurface,
                        albedoTexture: { texel: [255, 255, 255, 255] },
                        bumpTexture: { texel: [128, 128, 255, 255] },
                        useParallax: true,
                    },
                },
                automaticGlossiness(0.5) * (64 / 255) * 0.6,
            ],
            // Parallax without a scale doesn't displace the coordinates: the geometry pass leaves the parallax out, and samples the
            // textures as the material, reading the low texel.
            [
                {
                    name: "PBRMaterial with the glossiness derived from textures, under parallax without a scale",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        reflectivityColor: [0.5, 0.5, 0.5],
                        microSurface: 0.8,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: lowHighMicroSurface,
                        albedoTexture: { texel: [255, 255, 255, 255] },
                        bumpTexture: { texel: [128, 128, 255, 255] },
                        useParallax: true,
                        parallaxScaleBias: 0,
                    },
                },
                automaticGlossiness(0.5) * (64 / 255) * 0.8,
            ],
            // Nor does it break the repetition of the textures as the material's texture repetition modes do, so it keeps the
            // micro-surface alone there too, where the plain samples would lower it.
            [
                {
                    name: "PBRMaterial with the glossiness derived from textures, under texture repetition",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        reflectivityColor: [0.5, 0.5, 0.5],
                        microSurface: 0.6,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: lowHighMicroSurface,
                        // Constants.TEXTURE_REPETITION_NOISE_BLEND
                        textureRepetitionMode: 1,
                    },
                    uv: uvSets.uv,
                },
                0.6,
            ],
            // The texture's alpha takes precedence over the other sources, as in the material.
            [
                {
                    name: "PBRMaterial with the glossiness in a reflectivity texture, and the other sources",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        microSurface: 0.5,
                        useMicroSurfaceFromReflectivityMapAlpha: true,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: { texel: lowMicroSurface },
                    },
                },
                0.25,
            ],
            [
                {
                    name: "PBRSpecularGlossinessMaterial with a texture",
                    materialClass: "PBRSpecularGlossinessMaterial",
                    properties: { specularGlossinessTexture: { texel }, glossiness: 1 },
                },
                0.5,
            ],
        ];
        for (const [reflectivityCase, glossiness] of cases) {
            const { reflectivity } = await renderReflectivityAsync(page, errors, reflectivityCase);
            const message = JSON.stringify({ name: reflectivityCase.name, reflectivity, errors });
            expect(errors, message).toEqual([]);
            expect(Math.abs(reflectivity[3] - glossiness * 255), message).toBeLessThanOrEqual(2);
            // The colors above all have a red of 0.5 (128 in the texel), converted to linear space.
            expect(Math.abs(reflectivity[0] - linear(128)), message).toBeLessThanOrEqual(4);
        }
    });

    test(`The geometry buffer keeps a micro-surface texture on a later UV set where it fits within the vertex buffers (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        const isWebGPU = engineName === "webgpu";
        // A micro-surface texture whose left half is low and right half high, read on the third UV set, on the high half.
        const microSurfaceTexture: ITextureProperties = { texel: [64, 0, 0, 255], rightTexel: [191, 0, 0, 255], coordinatesIndex: 2 };
        const renderSkinnedAsync = async (uv2WithBoneIndices: boolean) => {
            const name = uv2WithBoneIndices ? "skinned instances with the velocity, the second UV set and bone indices in one buffer" : "skinned instances with the velocity";
            const result = await renderReflectivityAsync(page, errors, {
                name,
                materialClass: "PBRMaterial",
                properties: { reflectivityTexture: { texel: [128, 102, 77, 128] }, microSurface: 0.6, microSurfaceTexture },
                uv: [0.25, 0.5],
                uv3: [0.75, 0.5],
                skinnedInstancesWithVelocity: true,
                uv2WithBoneIndices,
            });
            const message = JSON.stringify({ name, ...result, errors });
            expect(errors, message).toEqual([]);
            // The sphere is drawn skinned and instanced, with the previous world matrices of the velocity, within WebGPU's default
            // eight vertex buffers.
            expect(result.attributes, message).toEqual(expect.arrayContaining(["uv", "uv2", "matricesIndices", "matricesWeights", "world0", "previousWorld0"]));
            expect(result.maxVertexBuffers, message).toBe(isWebGPU ? 8 : null);
            // The attribute before the third UV set, if the sphere has it.
            const before = result.attributes.includes("uv3") ? result.attributes[result.attributes.indexOf("uv3") - 1] : null;
            return { ...result, before, message };
        };

        // With each of the sphere's attributes in a buffer of its own, WebGPU would need a ninth vertex buffer for the third UV set,
        // wherever it goes, so the sphere keeps its micro-surface alone, rather than failing to draw. WebGL has the vertex attributes.
        const separate = await renderSkinnedAsync(false);
        expect(separate.before, separate.message).toBe(isWebGPU ? null : "uv2");
        expect(Math.abs(separate.reflectivity[3] - (isWebGPU ? 0.6 * 255 : 0.6 * 191)), separate.message).toBeLessThanOrEqual(2);

        // With the second UV set and the bone indices in one buffer, the third UV set would split it next to the second UV set and
        // need a ninth vertex buffer on WebGPU, but fits after the bone weights, and the sphere reads the map there too.
        const interleaved = await renderSkinnedAsync(true);
        expect(interleaved.before, interleaved.message).toBe(isWebGPU ? "matricesWeights" : "uv2");
        expect(Math.abs(interleaved.reflectivity[3] - 0.6 * 191), interleaved.message).toBeLessThanOrEqual(2);
    });

    // The WGSL geometry shader didn't compile with a gamma albedo texture; the GLSL one always did.
    if (engineName !== "webgpu") {
        return;
    }

    test(`The geometry buffer reads a gamma albedo texture of the metallic workflow in linear space (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        // A full metal reflects its albedo, read from a texture in gamma space, which textures are in by default.
        const texel: Texel = [200, 100, 50, 255];
        const { reflectivity } = await renderReflectivityAsync(page, errors, {
            name: "gamma albedo texture",
            materialClass: "PBRMaterial",
            properties: { metallic: 1, roughness: 0.4, albedoTexture: { texel } },
        });
        const message = JSON.stringify({ reflectivity, errors });
        expect(errors, message).toEqual([]);
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(reflectivity[channel] - Math.pow(texel[channel] / 255, 2.2) * 255), message).toBeLessThanOrEqual(4);
        }
        expect(Math.abs(reflectivity[3] - 0.6 * 255), message).toBeLessThanOrEqual(2);
    });
}
