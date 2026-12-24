import { expect, type Page, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// The render target, and the pixels read back: the center of the sphere, and three points around it.
const TargetSize = 32;
const SamplePoints = [
    [16, 16],
    [11, 16],
    [21, 16],
    [16, 21],
];

// The clear color, which a pixel keeps if nothing is drawn there.
const ClearColor = [0, 0, 255];

interface IRenderCase {
    name: string;
    // Material properties to set: numbers, booleans, colors as [r, g, b], or null to clear a texture.
    properties?: Record<string, number | boolean | number[] | null>;
    // Texture properties to fill with an opaque texture.
    textures?: string[];
    // Texture properties to fill with a normal map, flat unless normalTexel says otherwise.
    normalTextures?: string[];
    normalTexel?: number[];
}

interface IRenderOptions {
    // Whether a directional light lights the sphere, besides the environment.
    light: boolean;
    // If set, a plane through the center, turned away from the view so that N.V is this at the center, replaces the sphere.
    normalDotView?: number;
}

interface IRenderResult {
    name: string;
    // The error the material reported once every fallback failed.
    error: string | null;
    // RGBA at each of the sample points.
    pixels: number[][];
    // The defines the material prepared, and those the effect compiled with after any fallback.
    materialDefines: Record<string, unknown>;
    effectDefines: string;
}

/**
 * Opens an empty page with the given engine and collects the console errors, each with the name of the case that was rendering.
 * @param page the Playwright page
 * @param engineName the engine to create
 * @returns the errors reported so far and from now on
 */
async function preparePageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<string[]> {
    const errors: string[] = [];
    let currentCase = "";
    page.on("console", (message) => {
        const text = message.text();
        if (text.startsWith("CASE ")) {
            currentCase = text.substring(5);
        } else if (message.type() === "error") {
            errors.push(`${currentCase}: ${text.split("\n")[0].substring(0, 300)}`);
        }
    });
    page.on("pageerror", (error) => errors.push(`${currentCase}: ${error.message}`));
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
    return errors;
}

/**
 * Renders a sphere with an OpenPBR material for each case, in an environment whose spherical harmonics vary with the
 * direction, and reads back the sample points.
 * @param page the Playwright page
 * @param cases the materials to render
 * @param options the lighting
 * @returns the result of each case
 */
async function renderCasesAsync(page: Page, cases: IRenderCase[], options: IRenderOptions): Promise<IRenderResult[]> {
    return await page.evaluate(
        async ({ cases, options, targetSize, samplePoints, clearColor }) => {
            const BABYLON = window.BABYLON;
            const engine = window.engine!;
            const scene = new BABYLON.Scene(engine);
            scene.clearColor = new BABYLON.Color4(clearColor[0] / 255, clearColor[1] / 255, clearColor[2] / 255, 1);
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -3), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
            if (options.light) {
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0.5, -0.5, 1), scene);
                light.intensity = 0.5;
            }
            let sphere: InstanceType<typeof BABYLON.Mesh>;
            if (options.normalDotView === undefined) {
                sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, scene);
            } else {
                sphere = BABYLON.MeshBuilder.CreatePlane("plane", { size: 20 }, scene);
                sphere.rotation.y = Math.acos(options.normalDotView);
            }
            const target = new BABYLON.RenderTargetTexture("target", targetSize, scene);
            target.activeCamera = camera;
            target.renderList = [sphere];

            // A grey cube map, with harmonics whose irradiance grows along x, from 0.2 to 0.8. The rotation makes the
            // environment's matrix something other than the identity.
            const faceSize = 16;
            const face = new Uint8Array(faceSize * faceSize * 4).fill(128);
            const environment = new BABYLON.RawCubeTexture(
                scene,
                [face, face, face, face, face, face],
                faceSize,
                BABYLON.Constants.TEXTUREFORMAT_RGBA,
                BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                true
            );
            const harmonics = new BABYLON.SphericalPolynomial();
            harmonics.x.set(0.3, 0.3, 0.3);
            harmonics.xx.set(0.5, 0.5, 0.5);
            harmonics.yy.set(0.5, 0.5, 0.5);
            harmonics.zz.set(0.5, 0.5, 0.5);
            environment.sphericalPolynomial = harmonics;
            environment.rotationY = 0.6;
            scene.environmentTexture = environment;

            const createTexture = (texel: number[]) => BABYLON.RawTexture.CreateRGBATexture(new Uint8Array(texel), 1, 1, scene);

            const results = [];
            for (const renderCase of cases) {
                console.log("CASE " + renderCase.name);
                const material = new BABYLON.OpenPBRMaterial(renderCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                let error: string | null = null;
                // Set before the effect is created, which takes the callback from the material.
                material.onError = (_effect, errors) => {
                    error ??= errors;
                };
                const settable = material as unknown as Record<string, unknown>;
                for (const [property, value] of Object.entries(renderCase.properties ?? {})) {
                    settable[property] = Array.isArray(value) ? new BABYLON.Color3(value[0], value[1], value[2]) : value;
                }
                for (const property of renderCase.textures ?? []) {
                    settable[property] = createTexture([200, 150, 100, 255]);
                }
                for (const property of renderCase.normalTextures ?? []) {
                    settable[property] = createTexture(renderCase.normalTexel ?? [128, 128, 255, 255]);
                }
                sphere.material = material;
                // Each render is a new frame, so the material prepares its defines again.
                scene.incrementRenderId();
                const deadline = performance.now() + 20000;
                while (!target.isReadyForRendering() && error === null) {
                    if (performance.now() > deadline) {
                        throw new Error(`Not ready after 20 s: ${renderCase.name}`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                const pixels: number[][] = [];
                if (error === null) {
                    target.render();
                    for (const [x, y] of samplePoints) {
                        const pixel = new Uint8Array(4);
                        const readBack = await target.readPixels(0, 0, pixel, true, false, x, y, 1, 1);
                        if (!readBack) {
                            throw new Error(`No pixels read back: ${renderCase.name}`);
                        }
                        pixels.push(Array.from(pixel));
                    }
                }
                // The target renders in a pass of its own, with its own defines and effect.
                const drawWrapper = sphere.subMeshes[0]._getDrawWrapper(target.renderPassId);
                results.push({
                    name: renderCase.name,
                    error,
                    pixels,
                    materialDefines: { ...(drawWrapper?.defines as unknown as Record<string, unknown>) },
                    effectDefines: drawWrapper?.effect?.defines ?? "",
                });
                material.dispose(false, true);
            }
            // WebGPU reports a shader error once the modules have compiled, which can be after the last render.
            await new Promise((resolve) => setTimeout(resolve, 500));
            scene.dispose();
            return results;
        },
        { cases, options, targetSize: TargetSize, samplePoints: SamplePoints, clearColor: ClearColor }
    );
}

const IsDrawn = (pixel: number[]) => ClearColor.some((channel, index) => Math.abs(pixel[index] - channel) > 8);

// The debug modes the inspector lists.
const DebugModes = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    ...[20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32],
    ...[40, 41, 42, 50, 51, 52, 53, 54],
    ...[60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75],
    ...[80, 81, 82, 83, 84, 85, 86, 87, 88, 89],
];

// The modes whose PBRMaterial variables OpenPBRMaterial doesn't have, which show what OpenPBR computes in their place on a
// material with the features they need.
const OpenPBRDebugModes = [12, 13, 41, 50, 51, 54, 60, 61, 63, 64, 65, 72, 73, 74, 75, 80, 82, 83, 89];

// Every feature the debug modes show: anisotropy, a coat, normal maps, ambient occlusion, transparency and so on.
const FeatureRichMaterial: Pick<IRenderCase, "properties" | "textures" | "normalTextures"> = {
    properties: {
        specularRoughnessAnisotropy: 0.5,
        coatWeight: 0.5,
        coatRoughnessAnisotropy: 0.5,
        geometryOpacity: 0.5,
        emissionColor: [0.5, 0.5, 0.5],
        fuzzWeight: 0.5,
        thinFilmWeight: 0.5,
        transmissionWeight: 0.5,
        subsurfaceWeight: 0.5,
    },
    textures: ["baseColorTexture", "ambientOcclusionTexture"],
    normalTextures: ["geometryNormalTexture", "geometryCoatNormalTexture"],
};

// The base, specular, transmission and subsurface textures.
const LayerTextures = [
    ...["baseWeightTexture", "baseColorTexture", "baseDiffuseRoughnessTexture", "baseMetalnessTexture"],
    ...["specularWeightTexture", "specularColorTexture", "specularRoughnessTexture", "specularRoughnessAnisotropyTexture"],
    ...["transmissionWeightTexture", "transmissionColorTexture", "transmissionDepthTexture", "transmissionScatterTexture", "transmissionDispersionScaleTexture"],
    ...["subsurfaceWeightTexture", "subsurfaceColorTexture", "subsurfaceRadiusScaleTexture"],
];

/**
 * Compiles OpenPBR shader variants that didn't compile: the debug modes, and the material without the BRDF lookup table (as
 * the ENVIRONMENTBRDF fallback leaves it when the textures exceed the texture units). Also checks that the irradiance of the
 * environment's harmonics follows the normal map, per pixel.
 * @param engineName the engine to run the tests with
 */
export function evaluateOpenPBRShaderVariantsTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR compiles and draws every debug mode (${engineName})`, async ({ page }) => {
        test.setTimeout(240000);
        const errors = await preparePageAsync(page, engineName);
        try {
            const cases: IRenderCase[] = [];
            // Mode 61 shows the F0 of the base lobe as the prepass reflectivity computes it, which scales the metal by the
            // specular weight.
            for (const specularWeight of [0, 1]) {
                cases.push({ name: `debug mode 61, metal, specular weight ${specularWeight}`, properties: { debugMode: 61, baseMetalness: 1, specularWeight } });
            }
            for (const debugMode of DebugModes) {
                cases.push({ name: `debug mode ${debugMode}`, properties: { debugMode } });
                cases.push({ ...FeatureRichMaterial, name: `debug mode ${debugMode} with every feature`, properties: { ...FeatureRichMaterial.properties, debugMode } });
            }
            const results = await renderCasesAsync(page, cases, { light: true });
            const details = JSON.stringify({ errors, results: results.map(({ name, error, pixels }) => ({ name, error, pixel: pixels[0] })) });

            expect(errors, details).toEqual([]);
            for (const result of results) {
                expect(result.error, `${result.name}: ${details}`).toBeNull();
                expect(result.materialDefines.DEBUGMODE, `${result.name}: ${details}`).toBe(Number(/\d+/.exec(result.name)![0]));
                expect(IsDrawn(result.pixels[0]), `${result.name} draws the sphere: ${details}`).toBe(true);
            }
            const metalF0 = (specularWeight: number) => results.find((result) => result.name === `debug mode 61, metal, specular weight ${specularWeight}`)!.pixels[0];
            // The default base color, which the metal reflects head-on.
            expect(metalF0(1)[0], details).toBeGreaterThan(200);
            expect(metalF0(0).slice(0, 3), details).toEqual([0, 0, 0]);
            // The modes that show an OpenPBR value don't fall through to the stripes of the modes that don't exist.
            const stripes = results.find((result) => result.name === "debug mode 8")!.pixels[0];
            expect(stripes.slice(0, 3), details).toEqual([153, 51, 51]);
            for (const debugMode of OpenPBRDebugModes) {
                const pixel = results.find((result) => result.name === `debug mode ${debugMode} with every feature`)!.pixels[0];
                expect(
                    pixel.slice(0, 3).some((channel, index) => Math.abs(channel - stripes[index]) > 2),
                    `debug mode ${debugMode} shows an OpenPBR value: ${details}`
                ).toBe(true);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBR compiles without the BRDF lookup table, and with as many base, specular, transmission and subsurface textures as the texture units allow (${engineName})`, async ({
        page,
    }) => {
        test.setTimeout(120000);
        const errors = await preparePageAsync(page, engineName);
        try {
            const textureUnits = await page.evaluate(() => window.engine!.getCaps().maxTexturesImageUnits);
            // The material samples the environment and the BRDF lookup table besides its own textures. WebGL tries the
            // ENVIRONMENTBRDF fallback when they exceed the texture units, which frees one: take as many textures as that lets
            // it compile with. WebGPU has no fallback for it, so take as many as fit.
            const textureCount = Math.min(LayerTextures.length, textureUnits - (engineName === "webgpu" ? 2 : 1));
            const usesFallback = textureCount + 2 > textureUnits;
            const withoutTable = { environmentBRDFTexture: null };
            const results = await renderCasesAsync(
                page,
                [
                    { name: "default" },
                    { name: "without the table", properties: withoutTable },
                    { name: "metal without the table", properties: { ...withoutTable, baseMetalness: 1 } },
                    { name: "coat and thin film without the table", properties: { ...withoutTable, coatWeight: 1, thinFilmWeight: 1 } },
                    { name: "textures", textures: LayerTextures.slice(0, textureCount) },
                ],
                { light: true }
            );
            const result = (name: string) => results.find((result) => result.name === name)!;
            // The only error allowed is that of the first attempt of the textured material, if it exceeds the texture units.
            const unitErrors = errors.filter((error) => error.startsWith("textures: ") && !/SHADER ERROR|WebGPU/.test(error));
            const details = JSON.stringify({ textureUnits, textureCount, errors, results: results.map(({ name, error, pixels }) => ({ name, error, pixels })) });

            expect(
                errors.filter((error) => !unitErrors.includes(error)),
                details
            ).toEqual([]);
            for (const { name, error, pixels, effectDefines } of results) {
                expect(error, `${name}: ${details}`).toBeNull();
                // Lit, against the blue clear color.
                expect(pixels[0][0], `${name} is lit: ${details}`).toBeGreaterThan(40);
                expect(effectDefines.includes("#define ENVIRONMENTBRDF\n"), `${name}: ${details}`).toBe(
                    !name.includes("without the table") && !(name === "textures" && usesFallback)
                );
            }
            if (usesFallback) {
                expect(
                    unitErrors.some((error) => /exceeds MAX_TEXTURE_IMAGE_UNITS/.test(error)),
                    details
                ).toBe(true);
            }
            // The analytic Fresnel of the table's absence stays close to the table, which only changes the dielectric's small
            // specular reflection here.
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(result("without the table").pixels[0][channel] - result("default").pixels[0][channel]), details).toBeLessThanOrEqual(8);
            }

            // A smooth metal seen at a grazing angle (N.V = 0.1 at the center), whose F82 edge tint (the specular color) is black
            // or colored, bare or under a thin film: without the table, its Fresnel must stay close to the table's, rather than
            // going to the tint, or losing the tint's dip under the film.
            const grazingCases: IRenderCase[] = [];
            const grazingNames: string[] = [];
            for (const [tint, specularColor] of [
                ["black", [0, 0, 0]],
                ["colored", [1, 0.5, 0.2]],
            ] as const) {
                for (const thinFilmWeight of [0, 1]) {
                    const name = `${tint} tint${thinFilmWeight ? " under a thin film" : ""}`;
                    const metal = { baseMetalness: 1, baseColor: [0.9, 0.6, 0.3], specularColor: [...specularColor], specularRoughness: 0.2, thinFilmWeight };
                    grazingNames.push(name);
                    grazingCases.push({ name, properties: metal });
                    grazingCases.push({ name: `${name} without the table`, properties: { ...metal, ...withoutTable } });
                }
            }
            const grazing = await renderCasesAsync(page, grazingCases, { light: false, normalDotView: 0.1 });
            const grazingDetails = JSON.stringify({
                errors,
                grazing: grazing.map(({ name, error, pixels, effectDefines }) => ({ name, error, pixel: pixels[0], table: effectDefines.includes("#define ENVIRONMENTBRDF\n") })),
            });
            expect(
                errors.filter((error) => !unitErrors.includes(error)),
                grazingDetails
            ).toEqual([]);
            for (const tint of grazingNames) {
                const withTable = grazing.find((result) => result.name === tint)!;
                const withoutTableResult = grazing.find((result) => result.name === `${tint} without the table`)!;
                expect(withTable.effectDefines.includes("#define ENVIRONMENTBRDF\n"), grazingDetails).toBe(true);
                expect(withoutTableResult.effectDefines.includes("#define ENVIRONMENTBRDF\n"), grazingDetails).toBe(false);
                // Both draw the plane over the blue clear color, which the check below would accept, and the table's is lit.
                expect(IsDrawn(withTable.pixels[0]), `${tint} draws the plane: ${grazingDetails}`).toBe(true);
                expect(IsDrawn(withoutTableResult.pixels[0]), `${tint} without the table draws the plane: ${grazingDetails}`).toBe(true);
                expect(Math.max(...withTable.pixels[0].slice(0, 3)), `${tint} is lit: ${grazingDetails}`).toBeGreaterThan(20);
                for (let channel = 0; channel < 3; channel++) {
                    expect(Math.abs(withoutTableResult.pixels[0][channel] - withTable.pixels[0][channel]), `${tint}, channel ${channel}: ${grazingDetails}`).toBeLessThanOrEqual(
                        10
                    );
                }
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBR evaluates the irradiance harmonics per pixel, along the normal map (${engineName})`, async ({ page }) => {
        test.setTimeout(120000);
        const errors = await preparePageAsync(page, engineName);
        try {
            // A diffuse material without specular, whose normal map is flat or tilts along the texture's u or v: only the
            // irradiance of the harmonics lights it.
            const diffuse = { specularWeight: 0 };
            const cases: IRenderCase[] = [
                { name: "flat", properties: diffuse, normalTextures: ["geometryNormalTexture"] },
                { name: "tilted along u", properties: diffuse, normalTextures: ["geometryNormalTexture"], normalTexel: [220, 128, 180, 255] },
                { name: "tilted along v", properties: diffuse, normalTextures: ["geometryNormalTexture"], normalTexel: [128, 220, 180, 255] },
            ];
            const results = await renderCasesAsync(page, cases, { light: false });
            const result = (name: string) => results.find((result) => result.name === name)!;
            const details = JSON.stringify({ errors, results: results.map(({ name, error, pixels }) => ({ name, error, pixels })) });

            expect(errors, details).toEqual([]);
            for (const { name, error, pixels, materialDefines } of results) {
                expect(error, `${name}: ${details}`).toBeNull();
                expect(pixels.every(IsDrawn), `${name} draws the sphere: ${details}`).toBe(true);
                expect(materialDefines.USESPHERICALFROMREFLECTIONMAP, `${name}: ${details}`).toBe(true);
                expect(materialDefines.USESPHERICALINVERTEX, `${name}: ${details}`).toBe(false);
            }
            // The irradiance varies across the sphere along x, so a normal tilted along x changes it.
            const flat = result("flat").pixels[0];
            const largestChange = Math.max(
                ...["tilted along u", "tilted along v"].map((name) => Math.max(...[0, 1, 2].map((channel) => Math.abs(result(name).pixels[0][channel] - flat[channel]))))
            );
            expect(largestChange, `the normal map changes the diffuse environment light: ${details}`).toBeGreaterThan(20);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
