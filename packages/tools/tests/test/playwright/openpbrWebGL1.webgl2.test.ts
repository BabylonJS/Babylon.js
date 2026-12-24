import * as fs from "fs";
import * as path from "path";
import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * A single white 1x1 pixel PNG, served in place of OpenPBR's blue noise texture so the test does not depend on the asset host.
 * White makes the noise 1, so that an offset scaled by the noise moves the samples.
 */
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC";

/** How one material configuration compiled and rendered on the WebGL 1 engine. */
type CaseResult = {
    name: string;
    /** Whether the effect compiled before its fallbacks ran out. */
    compiled: boolean;
    /** The defines the material asked for that the compiled effect left out: a fallback removed them. */
    removedDefines: string[];
    /** The defines of the features under test that the material did not ask for, and those it should not have asked for. */
    missingDefines: string[];
    unexpectedDefines: string[];
    /** The rendered pixels, red, green and blue. */
    pixels: Record<string, number[]>;
};

// The webgl1 Playwright project is disabled, so this test creates its own WebGL 1 engine in the webgl2 project.
test("OpenPBRMaterial compiles and renders lit on a WebGL 1 engine", async ({ page }) => {
    // A shader that fails to compile logs its source with the error: keep the lines that name the error.
    const errors: string[] = [];
    page.on("console", (message) => {
        if (message.type() === "error") {
            for (const line of message.text().split("\n")) {
                if (/error/i.test(line)) {
                    errors.push(line);
                }
            }
        }
    });
    const envData = fs.readFileSync(path.resolve(__dirname, "../../../playground/public/textures/environment.env")).toString("base64");
    // The material's readiness waits for its blue noise texture: serve it locally.
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);

    const { results, background } = await page.evaluate(
        async ({ envData }) => {
            const B = window.BABYLON;
            type Scene = InstanceType<typeof B.Scene>;
            type Mesh = InstanceType<typeof B.Mesh>;
            type Material = InstanceType<typeof B.OpenPBRMaterial>;
            type Camera = InstanceType<typeof B.FreeCamera>;

            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 64;
            const engine = new B.Engine(canvas, false, { disableWebGL2Support: true });
            try {
                if (engine.webGLVersion !== 1) {
                    throw new Error(`The engine runs WebGL ${engine.webGLVersion}, not WebGL 1`);
                }
                const envBytes = Uint8Array.from(atob(envData), (c) => c.charCodeAt(0));
                const loadEnvironmentAsync = async (scene: Scene) =>
                    await new Promise<void>((resolve, reject) => {
                        setTimeout(() => reject(new Error("the .env texture did not load")), 10000);
                        scene.environmentTexture = new B.CubeTexture("environment.env", scene, {
                            buffer: envBytes,
                            prefiltered: true,
                            forcedExtension: ".env",
                            onLoad: () => resolve(),
                            onError: (message, exception) => reject(new Error(`${message}: ${String(exception)}`)),
                        });
                    });
                const texture = (scene: Scene, rgba: number[]) => B.RawTexture.CreateRGBATexture(new Uint8Array([...rgba, ...rgba, ...rgba, ...rgba]), 2, 2, scene);
                const flatNormal = (scene: Scene) => texture(scene, [128, 128, 255, 255]);
                const pointLight = (scene: Scene) => new B.PointLight("point", new B.Vector3(1, 1, -3), scene);

                type Case = {
                    name: string;
                    defines: string[];
                    absentDefines?: string[];
                    setup: (scene: Scene, sphere: Mesh, material: Material) => Promise<void> | void;
                };
                const cases: Case[] = [
                    {
                        name: "every punctual light type",
                        defines: ["HEMILIGHT0", "DIRLIGHT1", "POINTLIGHT2", "SPOTLIGHT3"],
                        setup: (scene) => {
                            new B.HemisphericLight("hemispheric", new B.Vector3(0, 1, -1), scene).intensity = 0.3;
                            new B.DirectionalLight("directional", new B.Vector3(0, -1, 1), scene);
                            pointLight(scene);
                            new B.SpotLight("spot", new B.Vector3(0, 0, -3), new B.Vector3(0, 0, 1), Math.PI / 2, 2, scene);
                        },
                    },
                    {
                        name: "environment, metal and textures",
                        defines: ["REFLECTION", "BASE_COLOR", "BASE_METALNESS", "SPECULAR_ROUGHNESS", "GEOMETRY_NORMAL", "EMISSION_COLOR"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            material.baseMetalness = 0.5;
                            material.baseColorTexture = texture(scene, [230, 200, 160, 255]);
                            material.baseMetalnessTexture = texture(scene, [255, 255, 255, 255]);
                            material.specularRoughnessTexture = texture(scene, [128, 128, 128, 255]);
                            material.geometryNormalTexture = flatNormal(scene);
                            material.emissionColorTexture = texture(scene, [16, 16, 16, 255]);
                        },
                    },
                    {
                        name: "anisotropic coat with a normal map",
                        defines: ["REFLECTION", "ANISOTROPIC_COAT", "GEOMETRY_COAT_NORMAL", "POINTLIGHT0"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.coatWeight = 1;
                            material.coatRoughness = 0.3;
                            material.coatRoughnessAnisotropy = 0.5;
                            material.geometryCoatNormalTexture = flatNormal(scene);
                        },
                    },
                    {
                        // The environment reflection of anisotropic materials averages several samples without real-time filtering.
                        name: "anisotropic specular",
                        defines: ["REFLECTION", "ANISOTROPIC_BASE", "POINTLIGHT0"],
                        absentDefines: ["REALTIME_FILTERING"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.specularRoughness = 0.4;
                            material.specularRoughnessAnisotropy = 0.8;
                        },
                    },
                    {
                        name: "fuzz",
                        defines: ["REFLECTION", "FUZZ", "POINTLIGHT0"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.fuzzWeight = 1;
                            material.fuzzRoughness = 0.5;
                        },
                    },
                    {
                        name: "thin film with real-time filtering",
                        defines: ["REFLECTION", "THIN_FILM", "REALTIME_FILTERING", "POINTLIGHT0"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.thinFilmWeight = 1;
                            material.thinFilmThickness = 0.5;
                            material.realTimeFiltering = true;
                        },
                    },
                    {
                        // The screen-space convolution of the scattering reads the geometry buffer with texelFetch, which WebGL 1 does not have.
                        name: "subsurface with the geometry buffer's irradiance",
                        defines: ["REFLECTION", "SUBSURFACE_SLAB", "POINTLIGHT0"],
                        absentDefines: ["USE_IRRADIANCE_TEXTURE_FOR_SCATTERING"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            const renderer = scene.enableGeometryBufferRenderer();
                            if (!renderer) {
                                throw new Error("No geometry buffer renderer");
                            }
                            renderer.enableIrradiance = true;
                            renderer.enableScreenspaceDepth = true;
                            material.subsurfaceWeight = 1;
                            if (!material.sssIrradianceTexture || !material.sssDepthTexture) {
                                throw new Error("The geometry buffer does not provide the scattering textures");
                            }
                        },
                    },
                    {
                        name: "transmission with dispersion through a background texture",
                        defines: ["REFLECTION", "TRANSMISSION_SLAB", "TRANSMISSION_SLAB_VOLUME", "DISPERSION", "REFRACTED_BACKGROUND", "POINTLIGHT0"],
                        setup: async (scene, _sphere, material) => {
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.transmissionWeight = 1;
                            material.transmissionDepth = 0.5;
                            material.transmissionDispersionScale = 1;
                            material.backgroundRefractionTexture = texture(scene, [200, 200, 200, 255]);
                        },
                    },
                    {
                        // Without EXT_shader_texture_lod, the environment blends the lower and higher resolution textures the .env
                        // loader keeps for it, as PBRMaterial does, and the background is sampled without blur.
                        name: "anisotropic transmission without texture LOD",
                        defines: ["REFLECTION", "ANISOTROPIC_BASE", "TRANSMISSION_SLAB", "REFRACTED_BACKGROUND", "POINTLIGHT0"],
                        absentDefines: ["LODBASEDMICROSFURACE"],
                        setup: async (scene, _sphere, material) => {
                            engine.getCaps().textureLOD = false;
                            await loadEnvironmentAsync(scene);
                            if (!scene.environmentTexture!._lodTextureLow || !scene.environmentTexture!._lodTextureHigh) {
                                throw new Error("The .env loader kept no lower and higher resolution textures");
                            }
                            pointLight(scene);
                            material.specularRoughnessAnisotropy = 0.8;
                            material.transmissionWeight = 1;
                            material.backgroundRefractionTexture = texture(scene, [200, 200, 200, 255]);
                        },
                    },
                    {
                        // Real-time filtering samples the environment with texture LOD: without it, the material filters nothing.
                        name: "real-time filtering without texture LOD",
                        defines: ["REFLECTION", "POINTLIGHT0"],
                        absentDefines: ["REALTIME_FILTERING", "LODBASEDMICROSFURACE"],
                        setup: async (scene, _sphere, material) => {
                            engine.getCaps().textureLOD = false;
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.realTimeFiltering = true;
                        },
                    },
                    {
                        // Like PBRMaterial's bump textures, normal maps need standard derivatives: without them, they are left out.
                        name: "normal maps without standard derivatives",
                        defines: ["REFLECTION", "POINTLIGHT0"],
                        absentDefines: ["GEOMETRY_NORMAL", "GEOMETRY_COAT_NORMAL"],
                        setup: async (scene, _sphere, material) => {
                            engine.getCaps().standardDerivatives = false;
                            await loadEnvironmentAsync(scene);
                            pointLight(scene);
                            material.coatWeight = 1;
                            material.geometryNormalTexture = flatNormal(scene);
                            material.geometryCoatNormalTexture = flatNormal(scene);
                        },
                    },
                ];

                // Compiles the material on the mesh and renders the camera's view. A blue clear color tells "not drawn" apart from a black draw.
                const renderAsync = async (scene: Scene, camera: Camera, mesh: Mesh, points: Record<string, [number, number]>, absentDefines: string[] = []) => {
                    const drawWrapper = () => mesh.subMeshes[0]._getDrawWrapper(camera.renderPassId);
                    const start = performance.now();
                    let compiled = false;
                    for (;;) {
                        if (scene.isReady()) {
                            compiled = true;
                            break;
                        }
                        const effect = drawWrapper()?.effect;
                        if ((effect && !effect.isReady() && effect.allFallbacksProcessed()) || performance.now() - start > 20000) {
                            break;
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    const pixels: Record<string, number[]> = {};
                    let removedDefines: string[] = [];
                    let requested: string[] = [];
                    if (compiled) {
                        // A few frames, so that the shadow map is rendered before the frame read back.
                        for (let frame = 0; frame < 3; frame++) {
                            scene.render();
                        }
                        const width = engine.getRenderWidth();
                        const height = engine.getRenderHeight();
                        for (const [name, [x, y]] of Object.entries(points)) {
                            const data = await engine.readPixels(Math.floor(x * width), Math.floor(y * height), 1, 1);
                            pixels[name] = Array.from(new Uint8Array(data.buffer, data.byteOffset, 3));
                        }
                        // The material's defines are those it created the effect with, before any fallback.
                        requested = drawWrapper()!.defines!.toString().split("\n");
                        const compiledDefines = drawWrapper()!.effect!.defines.split("\n");
                        removedDefines = requested.filter((line) => line.trim() && !compiledDefines.includes(line));
                    }
                    const unexpectedDefines = absentDefines.filter((name) => requested.includes(`#define ${name}`));
                    return { compiled, removedDefines, requested, unexpectedDefines, pixels };
                };

                const createScene = () => {
                    const scene = new B.Scene(engine);
                    scene.clearColor = new B.Color4(0, 0, 1, 1);
                    const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -4), scene);
                    camera.setTarget(B.Vector3.Zero());
                    return { scene, camera };
                };

                const { textureLOD, standardDerivatives } = engine.getCaps();
                const restoreCaps = () => {
                    engine.getCaps().textureLOD = textureLOD;
                    engine.getCaps().standardDerivatives = standardDerivatives;
                };
                const results: CaseResult[] = [];
                for (const testCase of cases) {
                    const { scene, camera } = createScene();
                    const sphere = B.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, scene);
                    const material = new B.OpenPBRMaterial("material", scene);
                    await testCase.setup(scene, sphere, material);
                    sphere.material = material;
                    const result = await renderAsync(scene, camera, sphere, { center: [0.5, 0.5] }, testCase.absentDefines);
                    results.push({
                        name: testCase.name,
                        compiled: result.compiled,
                        removedDefines: result.removedDefines,
                        missingDefines: testCase.defines.filter((name) => !result.requested.includes(`#define ${name}`)),
                        unexpectedDefines: result.unexpectedDefines,
                        pixels: result.pixels,
                    });
                    scene.dispose();
                    restoreCaps();
                }

                // A directional light shines along the view onto a wall, past a sphere behind the camera that shadows the wall's
                // center. Percentage-closer filtering needs WebGL 2: the shadow generator samples with Poisson instead.
                const { scene, camera } = createScene();
                const wall = B.MeshBuilder.CreatePlane("wall", { size: 6 }, scene);
                wall.position.z = 1;
                wall.receiveShadows = true;
                wall.material = new B.OpenPBRMaterial("wall", scene);
                const caster = B.MeshBuilder.CreateSphere("caster", { diameter: 1 }, scene);
                caster.position.z = -6;
                const light = new B.DirectionalLight("light", new B.Vector3(0, 0, 1), scene);
                light.position = new B.Vector3(0, 0, -10);
                const generator = new B.ShadowGenerator(256, light);
                generator.usePercentageCloserFiltering = true;
                generator.addShadowCaster(caster);
                const points: Record<string, [number, number]> = { center: [0.5, 0.5], edge: [0.85, 0.5] };
                const shadowed = await renderAsync(scene, camera, wall, points);
                // The control: without the caster in the shadow map, the wall's center is lit.
                generator.getShadowMap()!.renderList = [];
                const unshadowed = await renderAsync(scene, camera, wall, points);
                results.push({
                    name: "directional light shadow",
                    compiled: shadowed.compiled,
                    removedDefines: shadowed.removedDefines,
                    missingDefines: ["SHADOW0", "DIRLIGHT0"].filter((name) => !shadowed.requested.includes(`#define ${name}`)),
                    unexpectedDefines: [],
                    pixels: { shadowedCenter: shadowed.pixels.center, shadowedEdge: shadowed.pixels.edge, unshadowedCenter: unshadowed.pixels.center },
                });
                scene.dispose();

                // A transmissive wall in front of a checker background, with texture LOD or without, and smooth or rough. With
                // texture LOD, roughness blurs the background. Without it, the background is sampled at its base level, so a rough
                // wall must show the same checker as a smooth one, not one moved by the blur's offsets.
                const renderBackgroundRowAsync = async (withTextureLOD: boolean, roughness: number) => {
                    engine.getCaps().textureLOD = withTextureLOD;
                    const { scene, camera } = createScene();
                    const wall = B.MeshBuilder.CreatePlane("wall", { size: 4 }, scene);
                    const material = new B.OpenPBRMaterial("wall", scene);
                    material.transmissionWeight = 1;
                    material.specularWeight = 0;
                    material.specularRoughness = roughness;
                    const size = 64;
                    const checker = new Uint8Array(size * size * 4);
                    for (let y = 0; y < size; y++) {
                        for (let x = 0; x < size; x++) {
                            const value = ((x >> 3) + (y >> 3)) % 2 ? 255 : 0;
                            checker.set([value, value, value, 255], (y * size + x) * 4);
                        }
                    }
                    material.backgroundRefractionTexture = B.RawTexture.CreateRGBATexture(checker, size, size, scene, true);
                    wall.material = material;
                    const result = await renderAsync(scene, camera, wall, {}, withTextureLOD ? [] : ["LODBASEDMICROSFURACE"]);
                    const width = engine.getRenderWidth();
                    const data = await engine.readPixels(0, Math.floor(engine.getRenderHeight() / 2), width, 1);
                    const row = Array.from(new Uint8Array(data.buffer, data.byteOffset, width * 4)).filter((_, index) => index % 4 === 0);
                    scene.dispose();
                    restoreCaps();
                    if (!result.compiled || result.unexpectedDefines.length || !result.requested.includes("#define REFRACTED_BACKGROUND")) {
                        throw new Error(`The background wall did not compile as expected: ${JSON.stringify(result)}`);
                    }
                    return row;
                };
                const background = {
                    smoothWithLOD: await renderBackgroundRowAsync(true, 0),
                    roughWithLOD: await renderBackgroundRowAsync(true, 0.8),
                    smoothWithoutLOD: await renderBackgroundRowAsync(false, 0),
                    roughWithoutLOD: await renderBackgroundRowAsync(false, 0.8),
                };
                return { results, background };
            } finally {
                engine.dispose();
            }
        },
        { envData }
    );

    const details = JSON.stringify({ results, background, errors });
    expect(errors, details).toEqual([]);
    for (const result of results) {
        expect.soft(result.compiled, `${result.name} compiles: ${details}`).toBe(true);
        expect.soft(result.removedDefines, `${result.name}: defines a fallback removed: ${details}`).toEqual([]);
        expect.soft(result.missingDefines, `${result.name}: feature defines the material did not ask for: ${details}`).toEqual([]);
        expect.soft(result.unexpectedDefines, `${result.name}: defines this engine cannot use: ${details}`).toEqual([]);
        // Lit, and drawn: the blue clear color has no red.
        for (const [name, pixel] of Object.entries(result.pixels)) {
            if (name !== "shadowedCenter") {
                expect.soft(pixel?.[0], `${result.name}: ${name} pixel is lit: ${details}`).toBeGreaterThan(40);
            }
        }
    }
    const shadow = results.find((result) => result.name === "directional light shadow")!;
    // Drawn, so not the blue clear color, and darker than without the caster.
    expect.soft(shadow.pixels.shadowedCenter?.[2], `the shadowed wall is drawn: ${details}`).toBeLessThan(128);
    expect.soft(shadow.pixels.shadowedCenter?.[0], `the shadow darkens the wall: ${details}`).toBeLessThan(shadow.pixels.unshadowedCenter[0] - 40);

    const maxDifference = (a: number[], b: number[]) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));
    // The checker shows through the smooth wall, and the control: with texture LOD, roughness blurs it.
    expect.soft(Math.max(...background.smoothWithoutLOD) - Math.min(...background.smoothWithoutLOD), `the checker shows: ${details}`).toBeGreaterThan(100);
    expect.soft(maxDifference(background.roughWithLOD, background.smoothWithLOD), `roughness blurs the background with texture LOD: ${details}`).toBeGreaterThan(40);
    expect(maxDifference(background.roughWithoutLOD, background.smoothWithoutLOD), `roughness leaves the background as it is without texture LOD: ${details}`).toBeLessThanOrEqual(
        2
    );
});
