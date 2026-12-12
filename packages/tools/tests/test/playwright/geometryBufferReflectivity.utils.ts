import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// How long each case may take to compile its shaders and load its textures before the test fails.
const ReadyTimeoutMs = 20000;

/** Material properties to set, with colors as linear RGB arrays and textures as the RGBA bytes of a single texel, on a UV set. */
type MaterialProperties = Record<string, boolean | number | [number, number, number] | { texel: [number, number, number, number]; coordinatesIndex?: number }>;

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
    /** Whether the sphere has a third UV set, a copy of its first one. */
    uv3?: boolean;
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
    await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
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
 * @returns the RGBA reflectivity at the center of the sphere, scaled to bytes
 */
async function renderReflectivityAsync(page: Page, errors: string[], reflectivityCase: IReflectivityCase): Promise<number[]> {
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
                    if (reflectivityCase.uv3) {
                        sphere.setVerticesData(BABYLON.VertexBuffer.UV3Kind, sphere.getVerticesData(BABYLON.VertexBuffer.UVKind)!);
                    }
                    const material = new BABYLON[reflectivityCase.materialClass]("material", scene);
                    const target = material as unknown as Record<string, unknown>;
                    for (const [property, value] of Object.entries(reflectivityCase.properties)) {
                        if (Array.isArray(value)) {
                            target[property] = BABYLON.Color3.FromArray(value);
                        } else if (typeof value === "object") {
                            const texture = BABYLON.RawTexture.CreateRGBATexture(new Uint8Array(value.texel), 1, 1, scene);
                            texture.coordinatesIndex = value.coordinatesIndex ?? 0;
                            target[property] = texture;
                        } else {
                            target[property] = value;
                        }
                    }
                    sphere.material = material;
                    new BABYLON.SSRRenderingPipeline("ssr", scene, [camera], true);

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
                    if (pixel instanceof Uint8Array) {
                        return Array.from(pixel);
                    }
                    if (pixel instanceof Float32Array) {
                        return Array.from(pixel, (value) => Math.round(value * 255));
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
        const texel: [number, number, number, number] = [128, 102, 77, 128];
        // PBRMaterial's automatic micro-surface (computeDefaultMicroSurface): from the luminance of the texture's color in linear
        // space, times its reflectivity color.
        const automaticGlossiness = (reflectivityColor: number) =>
            (Math.sqrt(reflectivityColor * (0.2126 * linear(texel[0]) + 0.7152 * linear(texel[1]) + 0.0722 * linear(texel[2]))) / Math.sqrt(255)) * 0.95;
        // Micro-surface textures, read from their red channel.
        const lowMicroSurface: [number, number, number, number] = [64, 0, 0, 255];
        const highMicroSurface: [number, number, number, number] = [191, 0, 0, 255];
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
            // The geometry pass only has the first two UV sets: it leaves out a micro-surface texture on another one, rather than
            // sampling it without coordinates.
            [
                {
                    name: "PBRMaterial with a micro-surface texture on the third UV set",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel }, microSurface: 0.6, microSurfaceTexture: { texel: lowMicroSurface, coordinatesIndex: 2 } },
                    uv3: true,
                },
                0.6,
            ],
            // Nor does it derive the glossiness from the color of a reflectivity texture on another UV set.
            [
                {
                    name: "PBRMaterial with the glossiness derived from a reflectivity texture's color on the third UV set",
                    materialClass: "PBRMaterial",
                    properties: { reflectivityTexture: { texel, coordinatesIndex: 2 }, microSurface: 0.6, useAutoMicroSurfaceFromReflectivityMap: true },
                    uv3: true,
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
            // The geometry pass doesn't displace texture coordinates as parallax does, so it keeps the micro-surface alone rather
            // than sampling the textures elsewhere than the material.
            [
                {
                    name: "PBRMaterial with the glossiness derived from textures, under parallax",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        reflectivityColor: [0.5, 0.5, 0.5],
                        microSurface: 0.6,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: { texel: highMicroSurface },
                        albedoTexture: { texel: [255, 255, 255, 255] },
                        bumpTexture: { texel: [128, 128, 255, 255] },
                        useParallax: true,
                    },
                },
                0.6,
            ],
            // Parallax without a scale doesn't displace the coordinates, so the geometry pass samples the textures as the material.
            [
                {
                    name: "PBRMaterial with the glossiness derived from textures, under parallax without a scale",
                    materialClass: "PBRMaterial",
                    properties: {
                        reflectivityTexture: { texel },
                        reflectivityColor: [0.5, 0.5, 0.5],
                        microSurface: 0.8,
                        useAutoMicroSurfaceFromReflectivityMap: true,
                        microSurfaceTexture: { texel: highMicroSurface },
                        albedoTexture: { texel: [255, 255, 255, 255] },
                        bumpTexture: { texel: [128, 128, 255, 255] },
                        useParallax: true,
                        parallaxScaleBias: 0,
                    },
                },
                automaticGlossiness(0.5) * (191 / 255) * 0.8,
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
            const reflectivity = await renderReflectivityAsync(page, errors, reflectivityCase);
            const message = JSON.stringify({ name: reflectivityCase.name, reflectivity, errors });
            expect(errors, message).toEqual([]);
            expect(Math.abs(reflectivity[3] - glossiness * 255), message).toBeLessThanOrEqual(2);
            // The colors above all have a red of 0.5 (128 in the texel), converted to linear space.
            expect(Math.abs(reflectivity[0] - linear(128)), message).toBeLessThanOrEqual(4);
        }
    });

    // The WGSL geometry shader didn't compile with a gamma albedo texture; the GLSL one always did.
    if (engineName !== "webgpu") {
        return;
    }

    test(`The geometry buffer reads a gamma albedo texture of the metallic workflow in linear space (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        // A full metal reflects its albedo, read from a texture in gamma space, which textures are in by default.
        const texel: [number, number, number, number] = [200, 100, 50, 255];
        const reflectivity = await renderReflectivityAsync(page, errors, {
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
