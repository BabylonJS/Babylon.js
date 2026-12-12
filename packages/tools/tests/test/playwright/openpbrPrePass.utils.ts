import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 20000;

// The time budget of a test: its page setup, and each case it renders, which may take ReadyTimeoutMs to become ready and then
// some time to render and read back.
const PageSetupTimeoutMs = 30000;
const CaseTimeoutMs = ReadyTimeoutMs + 5000;

/**
 * Gives the running test the time to render its cases, each with its own readiness deadline.
 * @param caseCount the number of cases the test renders
 */
function budgetCases(caseCount: number) {
    test.setTimeout(PageSetupTimeoutMs + caseCount * CaseTimeoutMs);
}

// Size of the square render target the lighting cases render to.
const TargetSize = 16;

/** Material properties to set, with colors as linear RGB arrays. */
type MaterialProperties = Record<string, number | [number, number, number]>;

/**
 * A scene to render.
 */
interface IPrePassCase {
    /** Names the case in failure messages. */
    name: string;
    /** The class of the spheres' materials. Defaults to OpenPBRMaterial. */
    materialClass?: "OpenPBRMaterial" | "PBRMaterial";
    /** The material properties of each sphere, placed side by side from the center of the view. */
    materials: MaterialProperties[];
    /** The light lighting the spheres. */
    light: "hemispheric" | "directional";
    /** The specular color of the light. Defaults to white. */
    lightSpecular?: [number, number, number];
    /** The radius of the light. Defaults to the light's. */
    lightRadius?: number;
    /** Renders the scene with screen-space reflections, on the prepass renderer. */
    ssr?: "prepass";
    /** Names of the prepass texture type constants that a camera post-process requires from the prepass renderer. */
    prePassTextures?: string[];
    /** Names of the prepass texture type constants whose texel at the center of the first sphere to read. */
    readPrePassTextures?: string[];
    /** Textures rendered by a frame graph geometry renderer instead, as names of the prepass texture type, texture type and texture format constants. */
    geometryTextures?: [string, string, string][];
    /** Names of the geometry renderer's texture handles (such as geometryIrradianceTexture) whose texel at the center of the first sphere to read. */
    readGeometryTextures?: string[];
    /** Renders the first sphere to a render target and reads its center. */
    readCenter?: boolean;
}

/**
 * What a case rendered.
 */
interface IPrePassCaseResult {
    /** The defines of the effect each sphere rendered with, in order. */
    defines: string[][];
    /** The reflectivity at the center of the first sphere, scaled to bytes, from the texture of the case's SSR renderer. */
    reflectivity?: number[];
    /** The texels requested by readPrePassTextures, scaled to bytes, by constant name. */
    prePassTexels?: Record<string, number[]>;
    /** The texels requested by readGeometryTextures, scaled to bytes, by handle name. */
    geometryTexels?: Record<string, number[]>;
    /** The RGBA bytes at the center of the first sphere rendered to a render target, when requested. */
    center?: number[];
}

/**
 * Loads Babylon.js in the page and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 * @returns the errors the page logs from now on
 */
async function preparePageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<string[]> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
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
 * Renders a case until every sphere is ready, then reads what the case asks for.
 * @param page a page prepared by preparePageAsync
 * @param errors the errors the page logged, added to the message when the case fails to render
 * @param prePassCase the case to render
 * @returns what the case rendered
 */
async function renderCaseAsync(page: Page, errors: string[], prePassCase: IPrePassCase): Promise<IPrePassCaseResult> {
    // A step per case, so that a test that runs out of time reports the case it was rendering.
    return await test.step(prePassCase.name, async () => {
        try {
            return await evaluateCaseAsync(page, prePassCase);
        } catch (error) {
            throw new Error(`${(error as Error).message}\nLogged errors: ${errors.join("\n")}`);
        }
    });
}

/**
 * Renders a case in the page. See renderCaseAsync.
 * @param page a page prepared by preparePageAsync
 * @param prePassCase the case to render
 * @returns what the case rendered
 */
async function evaluateCaseAsync(page: Page, prePassCase: IPrePassCase): Promise<IPrePassCaseResult> {
    return await page.evaluate(
        async ({ prePassCase, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const constants = BABYLON.Constants as unknown as Record<string, number>;
            const scene = new BABYLON.Scene(window.engine!);
            let frameGraph: InstanceType<typeof BABYLON.FrameGraph> | null = null;
            let geometryTask: InstanceType<typeof BABYLON.FrameGraphGeometryRendererTask> | null = null;
            try {
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -6), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                // A directional light shines along the view direction, so it lights the center of the first sphere head-on.
                const light =
                    prePassCase.light === "hemispheric"
                        ? new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, -1), scene)
                        : new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                light.specular = BABYLON.Color3.FromArray(prePassCase.lightSpecular ?? [1, 1, 1]);
                if (prePassCase.lightRadius !== undefined) {
                    light.radius = prePassCase.lightRadius;
                }

                const spheres = prePassCase.materials.map((properties, index) => {
                    const sphere = BABYLON.MeshBuilder.CreateSphere(`sphere${index}`, { diameter: 2, segments: 32 }, scene);
                    // The first sphere is at the center of the view, the others on either side of it, all in view.
                    sphere.position.x = Math.ceil(index / 2) * (index % 2 ? 2.5 : -2.5);
                    const material = new BABYLON[prePassCase.materialClass ?? "OpenPBRMaterial"](`material${index}`, scene);
                    const target = material as unknown as Record<string, unknown>;
                    for (const [property, value] of Object.entries(properties)) {
                        target[property] = Array.isArray(value) ? BABYLON.Color3.FromArray(value) : value;
                    }
                    sphere.material = material;
                    return sphere;
                });

                if (prePassCase.ssr) {
                    // The pipeline renders from the prepass renderer, which then writes the reflectivity texture.
                    new BABYLON.SSRRenderingPipeline("ssr", scene, [camera], false);
                }
                if (prePassCase.prePassTextures) {
                    // A camera post-process that requires the textures enables the prepass renderer with them.
                    scene.enablePrePassRenderer();
                    const postProcess = new BABYLON.PassPostProcess("prePassTextures", 1, camera);
                    const texturesRequired = prePassCase.prePassTextures.map((name) => constants[name]);
                    postProcess._prePassEffectConfiguration = { name: "openpbrTest", enabled: false, texturesRequired };
                }

                let renderPassId = -1;
                if (prePassCase.geometryTextures) {
                    frameGraph = new BABYLON.FrameGraph(scene);
                    const task = new BABYLON.FrameGraphGeometryRendererTask("geometry", frameGraph, scene);
                    geometryTask = task;
                    task.camera = camera;
                    task.objectList = { meshes: spheres, particleSystems: [], spriteManagers: [] };
                    task.size = { width: size, height: size };
                    task.sizeIsPercentage = false;
                    task.textureDescriptions = prePassCase.geometryTextures.map(([type, textureType, textureFormat]) => ({
                        type: constants[type],
                        textureType: constants[textureType],
                        textureFormat: constants[textureFormat],
                    }));
                    // Without OES_draw_buffers_indexed, the mesh-blending tag texture is only allowed without transparent meshes.
                    task.renderTransparentMeshes = false;
                    frameGraph.addTask(task);
                    await frameGraph.buildAsync(false);
                    renderPassId = task.objectRenderer.renderPassId;
                }

                let target: InstanceType<typeof BABYLON.RenderTargetTexture> | null = null;
                if (prePassCase.readCenter) {
                    target = new BABYLON.RenderTargetTexture("target", size, scene);
                    target.activeCamera = camera;
                    target.renderList = [spheres[0]];
                }

                const usesPrePass = prePassCase.ssr === "prepass" || !!prePassCase.prePassTextures;
                // The effect of the geometry renderer's pass, or of the scene's.
                const effectOf = (sphere: (typeof spheres)[number]) => (frameGraph ? sphere.subMeshes[0]._getDrawWrapper(renderPassId)?.effect : sphere.subMeshes[0].effect);
                const isCaseReady = () => {
                    if (frameGraph ? !frameGraph.isReady() : !scene.isReady()) {
                        return false;
                    }
                    if (target && !target.isReadyForRendering()) {
                        return false;
                    }
                    // The first frames can render the spheres without the prepass, before its renderer is enabled.
                    return spheres.every((sphere) => {
                        const effect = effectOf(sphere);
                        return !!effect && effect.isReady() && (!usesPrePass || effect.defines.includes("#define PREPASS\n"));
                    });
                };
                const engine = scene.getEngine();
                const renderFrame = () => {
                    engine.beginFrame();
                    if (frameGraph) {
                        frameGraph.execute();
                    } else {
                        scene.render();
                    }
                    engine.endFrame();
                };
                const deadline = performance.now() + readyTimeoutMs;
                for (let readyFrames = 0; readyFrames < 2;) {
                    renderFrame();
                    readyFrames = isCaseReady() ? readyFrames + 1 : 0;
                    if (performance.now() > deadline) {
                        throw new Error(`The "${prePassCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                renderFrame();

                const result: IPrePassCaseResult = {
                    defines: spheres.map((sphere) =>
                        effectOf(sphere)!
                            .defines.split("\n")
                            .filter((line) => line.startsWith("#define "))
                    ),
                };

                const centerX = Math.floor(engine.getRenderWidth() / 2);
                const centerY = Math.floor(engine.getRenderHeight() / 2);
                // Scales a texel to bytes whatever the texture type.
                const toBytes = (pixel: ArrayBufferView | null, textureName: string) => {
                    if (pixel instanceof Uint8Array) {
                        return Array.from(pixel);
                    }
                    if (pixel instanceof Float32Array) {
                        return Array.from(pixel, (value) => Math.round(value * 255));
                    }
                    throw new Error(`The "${prePassCase.name}" case could not read ${textureName} (${pixel ? pixel.constructor.name : "no pixel"})`);
                };
                // Reads the center texel of a texture.
                const readCenterTexel = async (texture: InstanceType<typeof BABYLON.Texture>) => {
                    return toBytes(await texture.readPixels(0, 0, null, true, false, centerX, centerY, 1, 1), texture.name);
                };
                const readPrePassTexture = async (type: number) => {
                    const prePassRenderer = scene.prePassRenderer!;
                    return await readCenterTexel(prePassRenderer.defaultRT.textures[prePassRenderer.getIndex(type)]);
                };
                if (prePassCase.readPrePassTextures) {
                    result.prePassTexels = {};
                    for (const name of prePassCase.readPrePassTextures) {
                        result.prePassTexels[name] = await readPrePassTexture(constants[name]);
                    }
                }
                if (prePassCase.readGeometryTextures) {
                    result.geometryTexels = {};
                    for (const name of prePassCase.readGeometryTextures) {
                        const handle = (geometryTask as unknown as Record<string, number>)[name];
                        const texture = frameGraph!.textureManager.getTextureFromHandle(handle);
                        if (!texture) {
                            throw new Error(`The "${prePassCase.name}" case has no texture for ${name}`);
                        }
                        // The center of the geometry renderer's texture, of the case's size.
                        result.geometryTexels[name] = toBytes(await engine._readTexturePixels(texture, 1, 1, -1, 0, null, true, false, size / 2, size / 2), name);
                    }
                }
                if (prePassCase.ssr === "prepass") {
                    result.reflectivity = await readPrePassTexture(BABYLON.Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE);
                }
                if (target) {
                    target.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    result.center = Array.from(pixel);
                    // The defines of the shader the target rendered with.
                    const effect = spheres[0].subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect;
                    if (!effect) {
                        throw new Error(`The "${prePassCase.name}" case has no effect for the render target's pass ${target.renderPassId}`);
                    }
                    result.defines[0] = effect.defines.split("\n").filter((line) => line.startsWith("#define "));
                }
                return result;
            } finally {
                frameGraph?.dispose();
                scene.dispose();
            }
        },
        { prePassCase, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Registers the OpenPBR prepass and light specular tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRPrePassTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR writes its F0 and glossiness to the prepass reflectivity texture for screen-space reflections (${engineName})`, async ({ page }) => {
        budgetCases(1);
        const errors = await preparePageAsync(page, engineName);
        // A half-metal base with a tinted, high-IOR dielectric specular, so the dielectric and metal F0, the specular
        // weight and the specular color all show in the result.
        const baseColor: [number, number, number] = [0.9, 0.5, 0.1];
        const specularColor: [number, number, number] = [1, 0.6, 0.2];
        const specularWeight = 0.8;
        const specularIor = 3;
        const baseMetalness = 0.5;
        const specularRoughness = 0.3;
        const result = await renderCaseAsync(page, errors, {
            name: "SSR on the prepass renderer",
            materials: [{ baseColor, specularColor, specularWeight, specularIor, baseMetalness, specularRoughness }],
            light: "hemispheric",
            ssr: "prepass",
        });
        const message = JSON.stringify({ result, errors });

        expect(errors, message).toEqual([]);
        // The shader compiled as requested, not with a fallback that dropped specular lighting.
        expect(result.defines[0], message).toEqual(expect.arrayContaining(["#define PREPASS_REFLECTIVITY", "#define SPECULARTERM"]));

        // The dielectric F0 is ((ior - 1) / (ior + 1))^2 = 0.25, scaled by the specular weight and color, and the metal F0
        // is the base color scaled by the specular weight (the OpenPBR conductor model). They blend by the metalness. Alpha
        // holds the glossiness, 1 - roughness, as screen-space reflections read it.
        const dielectricF0 = ((specularIor - 1) / (specularIor + 1)) ** 2;
        const expected = [
            ...[0, 1, 2].map((channel) => {
                const dielectric = dielectricF0 * specularWeight * specularColor[channel];
                const metal = baseColor[channel] * specularWeight;
                return (dielectric * (1 - baseMetalness) + metal * baseMetalness) * 255;
            }),
            (1 - specularRoughness) * 255,
        ];
        for (let channel = 0; channel < 4; channel++) {
            expect(
                Math.abs(result.reflectivity![channel] - expected[channel]),
                `reflectivity channel ${channel}, expected ${JSON.stringify(expected)}: ${message}`
            ).toBeLessThanOrEqual(2);
        }
    });

    test(`OpenPBR compiles with every prepass texture of the prepass renderer and the geometry renderer (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        // A subsurface sphere also writes the scattering mask with the irradiance, and a thin film changes the reflectivity.
        const materials: MaterialProperties[] = [
            { baseColor: [0.8, 0.8, 0.8] },
            { baseColor: [0.8, 0.8, 0.8], subsurfaceWeight: 1 },
            { baseColor: [0.8, 0.8, 0.8], baseMetalness: 0.5, thinFilmWeight: 1, thinFilmThickness: 0.5 },
        ];
        // Groups of textures small enough for the color attachments of one pass: at most 4 attachments, the fewest WebGL2
        // allows, with the color texture of the prepass renderer, and at most 32 bytes per sample in WebGPU.
        const prePassGroups = [
            ["PREPASS_REFLECTIVITY_TEXTURE_TYPE", "PREPASS_DEPTH_TEXTURE_TYPE", "PREPASS_NORMAL_TEXTURE_TYPE"],
            ["PREPASS_SCREENSPACE_DEPTH_TEXTURE_TYPE", "PREPASS_POSITION_TEXTURE_TYPE", "PREPASS_VELOCITY_TEXTURE_TYPE"],
            ["PREPASS_ALBEDO_SQRT_TEXTURE_TYPE", "PREPASS_WORLD_NORMAL_TEXTURE_TYPE", "PREPASS_LOCAL_POSITION_TEXTURE_TYPE"],
            ["PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE", "PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE", "PREPASS_IRRADIANCE_TEXTURE_TYPE"],
        ];
        // The textures that only the geometry renderer of frame graphs provides, then the reflectivity through it too.
        const geometryGroups: [string, string, string][][] = [
            [
                ["PREPASS_ALBEDO_TEXTURE_TYPE", "TEXTURETYPE_UNSIGNED_BYTE", "TEXTUREFORMAT_RGBA"],
                ["PREPASS_NORMALIZED_VIEW_DEPTH_TEXTURE_TYPE", "TEXTURETYPE_FLOAT", "TEXTUREFORMAT_R"],
                ["PREPASS_IRRADIANCE_TEXTURE_TYPE", "TEXTURETYPE_HALF_FLOAT", "TEXTUREFORMAT_RGBA"],
                ["PREPASS_OBJECT_ID_TEXTURE_TYPE", "TEXTURETYPE_UNSIGNED_BYTE", "TEXTUREFORMAT_RGBA"],
            ],
            [
                ["PREPASS_MESH_BLEND_TAG_TEXTURE_TYPE", "TEXTURETYPE_UNSIGNED_BYTE", "TEXTUREFORMAT_RED_INTEGER"],
                ["PREPASS_REFLECTIVITY_TEXTURE_TYPE", "TEXTURETYPE_UNSIGNED_BYTE", "TEXTUREFORMAT_RGBA"],
                ["PREPASS_POSITION_TEXTURE_TYPE", "TEXTURETYPE_HALF_FLOAT", "TEXTUREFORMAT_RGBA"],
                ["PREPASS_DEPTH_TEXTURE_TYPE", "TEXTURETYPE_FLOAT", "TEXTUREFORMAT_R"],
            ],
        ];
        const cases: IPrePassCase[] = [
            ...prePassGroups.map((prePassTextures) => ({ name: `prepass renderer: ${prePassTextures.join(", ")}`, materials, light: "hemispheric" as const, prePassTextures })),
            ...geometryGroups.map((geometryTextures) => ({
                name: `geometry renderer: ${geometryTextures.map(([type]) => type).join(", ")}`,
                materials,
                light: "hemispheric" as const,
                geometryTextures,
            })),
        ];
        budgetCases(cases.length);
        for (const prePassCase of cases) {
            const result = await renderCaseAsync(page, errors, prePassCase);
            const message = JSON.stringify({ name: prePassCase.name, result, errors });
            expect(errors, message).toEqual([]);
            // Each texture type has its define, named after its constant.
            const types = prePassCase.prePassTextures ?? prePassCase.geometryTextures!.map(([type]) => type);
            for (const defines of result.defines) {
                expect(defines, message).toEqual(expect.arrayContaining(types.map((type) => `#define ${type.replace(/_TEXTURE_TYPE$/, "")}`)));
            }
            expect(result.defines[1], message).toContain("#define SCATTERING");
            expect(result.defines[2], message).toContain("#define THIN_FILM");
        }
    });

    test(`OpenPBR writes the scene color along with the irradiance (${engineName})`, async ({ page }) => {
        budgetCases(1);
        const errors = await preparePageAsync(page, engineName);
        // The prepass renderer can now provide the irradiance texture. With it, OpenPBR must still write the scene color.
        const result = await renderCaseAsync(page, errors, {
            name: "irradiance and scene color",
            materials: [{ baseColor: [0.8, 0.8, 0.8] }],
            light: "hemispheric",
            prePassTextures: ["PREPASS_IRRADIANCE_TEXTURE_TYPE"],
            readPrePassTextures: ["PREPASS_COLOR_TEXTURE_TYPE", "PREPASS_IRRADIANCE_TEXTURE_TYPE"],
        });
        const message = JSON.stringify({ texels: result.prePassTexels, errors });
        expect(errors, message).toEqual([]);
        const color = result.prePassTexels!.PREPASS_COLOR_TEXTURE_TYPE;
        expect(color[3], message).toBe(255);
        expect(color[0], message).toBeGreaterThan(32);
        expect(result.prePassTexels!.PREPASS_IRRADIANCE_TEXTURE_TYPE[0], message).toBeGreaterThan(16);
    });

    test(`PBRMaterial writes both irradiance textures when both are requested (${engineName})`, async ({ page }) => {
        budgetCases(1);
        const errors = await preparePageAsync(page, engineName);
        // The irradiance texture is new to the prepass renderer, and a camera can request it along with the legacy one that
        // PBRMaterial's subsurface scattering uses: both must be written, along with the scene color.
        const result = await renderCaseAsync(page, errors, {
            name: "PBRMaterial with both irradiance textures",
            materialClass: "PBRMaterial",
            // A dielectric in the metallic workflow, which leaves its albedo to the diffuse.
            materials: [{ albedoColor: [0.8, 0.8, 0.8], metallic: 0, roughness: 0.5 }],
            light: "hemispheric",
            prePassTextures: ["PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE", "PREPASS_IRRADIANCE_TEXTURE_TYPE"],
            readPrePassTextures: ["PREPASS_COLOR_TEXTURE_TYPE", "PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE", "PREPASS_IRRADIANCE_TEXTURE_TYPE"],
        });
        const message = JSON.stringify({ texels: result.prePassTexels, errors });
        expect(errors, message).toEqual([]);
        const texels = result.prePassTexels!;
        expect(texels.PREPASS_COLOR_TEXTURE_TYPE[3], message).toBe(255);
        expect(texels.PREPASS_COLOR_TEXTURE_TYPE[0], message).toBeGreaterThan(32);
        expect(texels.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE[0], message).toBeGreaterThan(16);
        expect(texels.PREPASS_IRRADIANCE_TEXTURE_TYPE[0], message).toBeGreaterThan(16);
        // The alpha of the legacy texture is the diffusion profile, none here (255), and that of the other the coverage.
        expect(texels.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE[3], message).toBe(255);
        expect(texels.PREPASS_IRRADIANCE_TEXTURE_TYPE[3], message).toBe(255);
        // Without subsurface scattering, both hold the same irradiance, the legacy one clamped to 1.
        expect(Math.abs(texels.PREPASS_IRRADIANCE_TEXTURE_TYPE[0] - texels.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE[0]), message).toBeLessThanOrEqual(2);
    });

    test(`PBRMaterial writes its coverage to the alpha of the geometry renderer's irradiance texture (${engineName})`, async ({ page }) => {
        budgetCases(1);
        const errors = await preparePageAsync(page, engineName);
        // With only the irradiance texture requested from a frame graph's geometry renderer, as without the legacy one.
        const result = await renderCaseAsync(page, errors, {
            name: "PBRMaterial with the geometry renderer's irradiance",
            materialClass: "PBRMaterial",
            materials: [{ albedoColor: [0.8, 0.8, 0.8], metallic: 0, roughness: 0.5 }],
            light: "hemispheric",
            geometryTextures: [["PREPASS_IRRADIANCE_TEXTURE_TYPE", "TEXTURETYPE_HALF_FLOAT", "TEXTUREFORMAT_RGBA"]],
            readGeometryTextures: ["geometryIrradianceTexture"],
        });
        const message = JSON.stringify({ texels: result.geometryTexels, errors });
        expect(errors, message).toEqual([]);
        const irradiance = result.geometryTexels!.geometryIrradianceTexture;
        expect(irradiance[0], message).toBeGreaterThan(16);
        expect(irradiance[3], message).toBe(255);
    });

    test(`OpenPBR punctual lights keep their specular whatever their specular color (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        // A black base leaves the specular lobes alone, lit by the light's diffuse color. Light.specular doesn't affect
        // OpenPBR, but its black value drops SPECULARTERM: the shader must compile without it, not fall back, and keep the
        // same specular. An anisotropic metal has no diffuse at all.
        const cases: [string, MaterialProperties][] = [
            ["dielectric", { baseColor: [0, 0, 0], specularWeight: 1, specularIor: 3, specularRoughness: 0.3 }],
            ["anisotropic metal", { baseColor: [0.9, 0.9, 0.9], baseMetalness: 1, specularRoughness: 0.5, specularRoughnessAnisotropy: 0.5 }],
        ];
        const lights = ["directional", "hemispheric"] as const;
        // Two renders per case and light.
        budgetCases(lights.length * cases.length * 2);
        for (const light of lights) {
            for (const [name, material] of cases) {
                const render = async (specular: string, lightSpecular: [number, number, number]) =>
                    await renderCaseAsync(page, errors, {
                        name: `${name}, ${light} light, ${specular} light specular`,
                        materials: [material],
                        light,
                        lightSpecular,
                        readCenter: true,
                    });
                const white = await render("white", [1, 1, 1]);
                const black = await render("black", [0, 0, 0]);
                const message = JSON.stringify({ name, light, white: white.center, black: black.center, errors });

                expect(errors, message).toEqual([]);
                expect(white.defines[0], message).toContain("#define SPECULARTERM");
                expect(black.defines[0], message).not.toContain("#define SPECULARTERM");
                expect(black.defines[0], message).toContain("#define LIGHT0");
                // The specular is there, and the same.
                expect(white.center![0], message).toBeGreaterThan(24);
                for (let channel = 0; channel < 3; channel++) {
                    expect(Math.abs(black.center![channel] - white.center![channel]), `the specular is the same: ${message}`).toBeLessThanOrEqual(2);
                }
            }
        }
    });

    test(`OpenPBR punctual lights keep their radius whatever their specular color (${engineName})`, async ({ page }) => {
        budgetCases(3);
        const errors = await preparePageAsync(page, engineName);
        // OpenPBR reads a punctual light's radius from its specular data, which widens the highlight: a directional light's
        // radius adds to the roughness. The highlight of a black dielectric is unsaturated at this roughness, so a wider one is
        // dimmer. A black specular color must not drop the radius.
        const material: MaterialProperties = { baseColor: [0, 0, 0], specularWeight: 1, specularIor: 3, specularRoughness: 0.5 };
        const render = async (name: string, lightSpecular: [number, number, number], lightRadius?: number) =>
            await renderCaseAsync(page, errors, { name, materials: [material], light: "directional", lightSpecular, lightRadius, readCenter: true });
        const white = await render("white light specular, radius 0.5", [1, 1, 1], 0.5);
        const black = await render("black light specular, radius 0.5", [0, 0, 0], 0.5);
        const pointLike = await render("white light specular, default radius", [1, 1, 1]);
        const message = JSON.stringify({ white: white.center, black: black.center, pointLike: pointLike.center, errors });

        expect(errors, message).toEqual([]);
        expect(black.defines[0], message).not.toContain("#define SPECULARTERM");
        // The radius dims the highlight, which isn't saturated without it.
        expect(pointLike.center![0], message).toBeLessThan(250);
        expect(pointLike.center![0] - white.center![0], `the radius dims the highlight: ${message}`).toBeGreaterThan(16);
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(black.center![channel] - white.center![channel]), `the radius is the same: ${message}`).toBeLessThanOrEqual(2);
        }
    });

    test(`OpenPBR compiles every punctual lobe without specular (${engineName})`, async ({ page }) => {
        const errors = await preparePageAsync(page, engineName);
        // Each case enables lobes that evaluate the specular helpers of punctual lights, under a light with a black
        // specular color. Each must compile with its features rather than fall back, and the opaque ones are lit.
        const cases: [string, MaterialProperties, string[], boolean][] = [
            ["coat", { coatWeight: 1 }, [], true],
            ["metal", { baseMetalness: 1 }, [], false],
            ["anisotropic base and coat", { specularRoughnessAnisotropy: 0.8, coatWeight: 1, coatRoughnessAnisotropy: 0.8 }, ["ANISOTROPIC_BASE", "ANISOTROPIC_COAT"], true],
            ["thin film", { thinFilmWeight: 1, thinFilmThickness: 0.5 }, ["THIN_FILM"], true],
            ["transmission", { transmissionWeight: 1 }, ["REFRACTED_LIGHTS"], false],
            ["dispersion", { transmissionWeight: 1, transmissionDispersionScale: 1 }, ["REFRACTED_LIGHTS", "DISPERSION"], false],
            ["subsurface", { subsurfaceWeight: 1 }, ["REFRACTED_LIGHTS", "SCATTERING"], true],
            ["thin-walled subsurface", { subsurfaceWeight: 1, geometryThinWalled: 1 }, ["REFRACTED_LIGHTS", "SCATTERING", "GEOMETRY_THIN_WALLED"], true],
        ];
        const lights = ["directional", "hemispheric"] as const;
        budgetCases(lights.length * cases.length);
        for (const light of lights) {
            for (const [name, properties, features, lit] of cases) {
                const caseName = `${name}, ${light} light`;
                const result = await renderCaseAsync(page, errors, {
                    name: caseName,
                    materials: [{ baseColor: [0.5, 0.5, 0.5], ...properties }],
                    light,
                    lightSpecular: [0, 0, 0],
                    readCenter: true,
                });
                const message = JSON.stringify({ caseName, result, errors });
                expect(errors, message).toEqual([]);
                expect(result.defines[0], message).not.toContain("#define SPECULARTERM");
                expect(result.defines[0], message).toEqual(expect.arrayContaining(["#define LIGHT0", ...features.map((feature) => `#define ${feature}`)]));
                if (lit) {
                    expect(result.center![0], `the lighting remains: ${message}`).toBeGreaterThan(32);
                }
            }
        }
    });
}
