import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/** The highlight of one material setup at each specular weight, as linear 8-bit RGB. */
type Sweep = { [specularWeight: string]: number[] };

const SpecularWeights = [1, 0.5, 0];

const loadAsync = async (page: Page, engineName: string) => {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
};

/**
 * Checks that an anisotropic highlight has the Fresnel of the isotropic one: at the same pixel the light, view and half
 * vectors are the same, so only the distribution and visibility terms may differ, and those scale every channel and every
 * specular weight by one factor. A highlight that ignores the specular weight, the base color or the edge tint breaks that.
 * A multiple-scattering compensation 1 + F (1 / Ess - 1) keeps it only if both highlights share it, as in PBRMaterial, which
 * scales all its specular by the one factor for the material roughness. OpenPBRMaterial compensates each lobe with the Ess of
 * its own roughness, which makes the factor between them depend on each channel's Fresnel, so a finite anisotropy must be
 * compared without its BRDF lookup table, which turns the compensation off.
 * @param anisotropic the anisotropic highlight at each specular weight
 * @param isotropic the isotropic highlight at each specular weight
 * @param message describes the setup
 * @param sameScale whether the anisotropic highlight must also match the isotropic one in magnitude
 */
const expectSameFresnel = (anisotropic: Sweep, isotropic: Sweep, message: string, sameScale = false) => {
    const details = `${message}: ${JSON.stringify({ anisotropic, isotropic })}`;
    // The highlights must be visible and unclipped, or the comparisons below prove nothing.
    for (const highlight of [isotropic["1"], anisotropic["1"]]) {
        expect(highlight[0], details).toBeGreaterThan(64);
        expect(Math.max(...highlight), details).toBeLessThan(250);
    }
    const scale = sameScale ? 1 : anisotropic["1"][0] / isotropic["1"][0];
    for (const specularWeight of SpecularWeights) {
        for (let channel = 0; channel < 3; channel++) {
            const expected = scale * isotropic[specularWeight][channel];
            expect(Math.abs(anisotropic[specularWeight][channel] - expected), `${details} (specular weight ${specularWeight}, channel ${channel})`).toBeLessThanOrEqual(3);
        }
    }
    // A zero specular weight removes the metal highlight.
    expect(Math.max(...anisotropic["0"]), details).toBeLessThanOrEqual(2);
};

/**
 * The views each test renders the highlight from. In both, the light is at the mirror angle of the camera about the plane's
 * normal, so the center of the plane reflects it with the half vector on the normal.
 * - normal: the camera and the light look straight at the plane, so the Fresnel term is its normal-incidence value.
 * - grazing: the camera looks at the plane at about 72 degrees from the normal (VdotH 0.3), where the F82 conductor Fresnel
 *   with a colored edge tint differs strongly from Schlick. The roughness is lowered to 0.3 there, because F82 evaluates at
 *   no less than the roughness.
 */
const Views = {
    normal: { camera: [0, 0, -2], roughness: 0.5, directionalIntensity: 0.25, pointIntensity: 1 },
    grazing: { camera: [0, 1.9, -0.6], roughness: 0.3, directionalIntensity: 0.0625, pointIntensity: 0.5 },
};

// A colored edge tint, so the F82 term at a grazing angle differs from Schlick in every channel.
const EdgeTint = [0.2, 0.5, 0.9];

/**
 * Renders a gold metal plane lit only by a light at the mirror angle of the camera, with and without anisotropy, and checks
 * that the anisotropic direct specular uses the same Fresnel as the isotropic one: the conductor Fresnel model with its edge
 * tint, the specular weight and the base color. For OpenPBRMaterial, a near-zero anisotropy must also give the isotropic
 * lobe's magnitude, with and without a thin film, including its multiple-scattering compensation.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateAnisotropicSpecularFresnelTests(engineName: "webgl2" | "webgpu") {
    test(`PBRMaterial anisotropic direct specular uses the OpenPBR conductor Fresnel (${engineName})`, async ({ page }) => {
        await loadAsync(page, engineName);
        try {
            const { results, clusteredSupported } = await page.evaluate(
                async ({ specularWeights, views, edgeTint }) => {
                    const BABYLON = window.BABYLON;
                    const scene = new BABYLON.Scene(window.engine!);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    // Read linear values.
                    scene.imageProcessingConfiguration.isEnabled = false;
                    const camera = new BABYLON.FreeCamera("camera", BABYLON.Vector3.Zero(), scene);
                    const directional = new BABYLON.DirectionalLight("directional", new BABYLON.Vector3(0, 0, 1), scene);
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 40 }, scene);

                    const size = 16;
                    // The target builds its own clustered light mask for its camera before it draws.
                    const target = new BABYLON.RenderTargetTexture("target", size, scene, { enableClusteredLights: true });
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    const render = async (roughness: number, anisotropy: number | null, specularWeight: number) => {
                        const material = new BABYLON.PBRMaterial("material", scene);
                        material.allowShaderHotSwapping = false;
                        material.albedoColor = new BABYLON.Color3(1, 0.766, 0.336);
                        material.metallic = 1;
                        material.roughness = roughness;
                        material.metallicF0Factor = specularWeight;
                        // The edge tint of the F82 conductor Fresnel.
                        material.metallicReflectanceColor = BABYLON.Color3.FromArray(edgeTint);
                        material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                        if (anisotropy !== null) {
                            material.anisotropy.isEnabled = true;
                            material.anisotropy.intensity = anisotropy;
                        }
                        plane.material = material;
                        await scene.whenReadyAsync();
                        // Each render is a new frame, so the material prepares its defines again.
                        scene.incrementRenderId();
                        while (!target.isReadyForRendering()) {
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                        const pixel = new Uint8Array(4);
                        await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                        material.dispose();
                        return Array.from(pixel.slice(0, 3));
                    };

                    const results: { [setup: string]: { [specularWeight: string]: number[] } } = {};
                    const sweepAll = async (lights: string, placeLight: (mirror: InstanceType<typeof BABYLON.Vector3>, view: (typeof views)[keyof typeof views]) => void) => {
                        for (const [view, settings] of Object.entries(views)) {
                            const { camera: position, roughness } = settings;
                            camera.position = BABYLON.Vector3.FromArray(position);
                            camera.setTarget(BABYLON.Vector3.Zero());
                            // The camera position mirrored about the plane, which faces -z.
                            placeLight(new BABYLON.Vector3(position[0], -position[1], position[2]), settings);
                            // Enabled anisotropy with no intensity takes the anisotropic shader path with the isotropic lobe.
                            for (const [name, anisotropy] of [
                                ["isotropic", null],
                                ["anisotropy 0", 0],
                                ["anisotropy 0.8", 0.8],
                            ] as const) {
                                const sweep: { [specularWeight: string]: number[] } = {};
                                for (const specularWeight of specularWeights) {
                                    sweep[specularWeight] = await render(roughness, anisotropy, specularWeight);
                                }
                                results[`${lights} light, ${view} view, ${name}`] = sweep;
                            }
                        }
                    };

                    // The directional light shines from the mirror position toward the plane.
                    await sweepAll("directional", (mirror, view) => {
                        directional.direction.copyFrom(mirror.negate());
                        directional.intensity = view.directionalIntensity;
                    });

                    // Clustered lights take a separate shader path. Without float blending on WebGL2, the container doesn't adopt
                    // the point light, which would stay an ordinary light, so that case is skipped.
                    directional.setEnabled(false);
                    const point = new BABYLON.PointLight("point", BABYLON.Vector3.Zero(), scene);
                    point.range = 10;
                    const clustered = new BABYLON.ClusteredLightContainer("clustered", [point], scene);
                    const clusteredSupported = clustered.isSupported;
                    if (clusteredSupported) {
                        await sweepAll("clustered", (mirror, view) => {
                            point.position.copyFrom(mirror);
                            point.intensity = view.pointIntensity;
                        });
                    }
                    return { results, clusteredSupported };
                },
                { specularWeights: SpecularWeights, views: Views, edgeTint: EdgeTint }
            );

            const lights = ["directional"];
            if (clusteredSupported) {
                lights.push("clustered");
            } else {
                test.info().annotations.push({ type: "skip", description: "clustered lights are not supported on this device" });
            }
            for (const light of lights) {
                for (const view of Object.keys(Views)) {
                    const setup = `${light} light, ${view} view`;
                    const isotropic = results[`${setup}, isotropic`];
                    expectSameFresnel(results[`${setup}, anisotropy 0`], isotropic, `${setup}, anisotropy 0`, true);
                    expectSameFresnel(results[`${setup}, anisotropy 0.8`], isotropic, `${setup}, anisotropy 0.8`);
                }
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`PBRMaterial anisotropic direct specular matches the isotropic one with alpha Fresnel (${engineName})`, async ({ page }) => {
        await loadAsync(page, engineName);
        try {
            const pixels = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                // Read linear values.
                scene.imageProcessingConfiguration.isEnabled = false;
                // A grazing view of the plane, with the light at the mirror angle, so the center of the plane reflects it with
                // the Fresnel term near its grazing value. Alpha Fresnel used to scale that value in the anisotropic lobe only.
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 1.9, -0.6), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 1.9, 0.6), scene);
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 40 }, scene);

                const size = 16;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];
                scene.customRenderTargets.push(target);

                const render = async (anisotropic: boolean, alphaFresnel: boolean) => {
                    const material = new BABYLON.PBRMaterial("material", scene);
                    material.allowShaderHotSwapping = false;
                    // A black dielectric with a low F0, which alpha Fresnel turns into a lower F90.
                    material.albedoColor = BABYLON.Color3.Black();
                    material.metallic = 0;
                    material.roughness = 0.5;
                    material.metallicF0Factor = 0.5;
                    material.useAlphaFresnel = alphaFresnel;
                    material.anisotropy.isEnabled = anisotropic;
                    material.anisotropy.intensity = 0;
                    plane.material = material;
                    await scene.whenReadyAsync();
                    scene.render();
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                    material.dispose();
                    return Array.from(pixel.slice(0, 3));
                };

                return {
                    isotropicAlphaFresnel: await render(false, true),
                    anisotropicAlphaFresnel: await render(true, true),
                };
            });

            const details = JSON.stringify(pixels);
            // The highlight must be visible, or the comparison below proves nothing.
            expect(pixels.isotropicAlphaFresnel[0], details).toBeGreaterThan(64);
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(pixels.anisotropicAlphaFresnel[channel] - pixels.isotropicAlphaFresnel[channel]), details).toBeLessThanOrEqual(2);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    test(`OpenPBRMaterial anisotropic metal uses the conductor Fresnel and roughness (${engineName})`, async ({ page }) => {
        await loadAsync(page, engineName);
        try {
            const results = await page.evaluate(
                async ({ specularWeights, views, edgeTint }) => {
                    const BABYLON = window.BABYLON;
                    const scene = new BABYLON.Scene(window.engine!);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    // Read linear values.
                    scene.imageProcessingConfiguration.isEnabled = false;
                    const camera = new BABYLON.FreeCamera("camera", BABYLON.Vector3.Zero(), scene);
                    const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 40 }, scene);

                    const size = 16;
                    const target = new BABYLON.RenderTargetTexture("target", size, scene);
                    target.activeCamera = camera;
                    target.renderList = [plane];

                    const render = async (roughness: number, anisotropy: number, thinFilm: boolean, lookupTable: boolean, specularWeight: number, pixelOffset: number[]) => {
                        const material = new BABYLON.OpenPBRMaterial("material", scene);
                        material.allowShaderHotSwapping = false;
                        material.baseColor = new BABYLON.Color3(1, 0.766, 0.336);
                        material.baseMetalness = 1;
                        // The edge tint of the F82 conductor Fresnel.
                        material.specularColor = BABYLON.Color3.FromArray(edgeTint);
                        material.specularRoughness = roughness;
                        material.specularWeight = specularWeight;
                        material.specularRoughnessAnisotropy = anisotropy;
                        if (!lookupTable) {
                            // Without its BRDF lookup table, the material doesn't compensate the lobes for multiple scattering.
                            material.environmentBRDFTexture = null;
                        }
                        if (thinFilm) {
                            // The metal lobe's Fresnel then includes the thin film, and the IRIDESCENCE define is set too.
                            material.thinFilmWeight = 1;
                            material.thinFilmThickness = 0.5;
                            material.thinFilmIor = 1.5;
                        }
                        plane.material = material;
                        await scene.whenReadyAsync();
                        // Each render is a new frame, so the material prepares its defines again.
                        scene.incrementRenderId();
                        while (!target.isReadyForRendering()) {
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                        const pixel = new Uint8Array(4);
                        await target.readPixels(0, 0, pixel, true, false, size / 2 + pixelOffset[0], size / 2 + pixelOffset[1], 1, 1);
                        material.dispose();
                        return Array.from(pixel.slice(0, 3));
                    };

                    const results: { [setup: string]: { [specularWeight: string]: number[] } } = {};
                    for (const [view, { camera: position, roughness, directionalIntensity }] of Object.entries(views)) {
                        camera.position = BABYLON.Vector3.FromArray(position);
                        camera.setTarget(BABYLON.Vector3.Zero());
                        // The light shines from the camera position mirrored about the plane, which faces -z.
                        light.direction = new BABYLON.Vector3(-position[0], position[1], -position[2]);
                        light.intensity = directionalIntensity;
                        // At normal incidence, read off the center of the highlight, where neither lobe saturates.
                        const pixelOffset = view === "normal" ? [3, 2] : [0, 0];
                        // Anisotropy must be above 0 to take the anisotropic shader path. The near-zero anisotropy keeps the lookup
                        // table, so the compensated lobe must be continuous; the finite one compares the bare lobes.
                        for (const [name, anisotropy, thinFilm, lookupTable] of [
                            ["isotropic", 0, false, true],
                            ["anisotropy 0.001", 0.001, false, true],
                            ["thin film, isotropic", 0, true, true],
                            ["thin film, anisotropy 0.001", 0.001, true, true],
                            ["isotropic, no lookup table", 0, false, false],
                            ["anisotropy 0.5, no lookup table", 0.5, false, false],
                        ] as const) {
                            const sweep: { [specularWeight: string]: number[] } = {};
                            for (const specularWeight of specularWeights) {
                                sweep[specularWeight] = await render(roughness, anisotropy, thinFilm, lookupTable, specularWeight, pixelOffset);
                            }
                            results[`${view} view, ${name}`] = sweep;
                        }
                    }
                    return results;
                },
                { specularWeights: SpecularWeights, views: Views, edgeTint: EdgeTint }
            );

            // The lookup table must compensate the lobe, or the checks with and without it compare the same thing. At roughness
            // 0.5 seen head-on that adds about 4% to the red channel; the smoother grazing setup gains too little to tell.
            const compensated = { isotropic: results["normal view, isotropic"], uncompensated: results["normal view, isotropic, no lookup table"] };
            expect(compensated.isotropic["1"][0] - compensated.uncompensated["1"][0], JSON.stringify(compensated)).toBeGreaterThanOrEqual(3);
            for (const view of Object.keys(Views)) {
                const isotropic = results[`${view} view, isotropic`];
                const uncompensated = results[`${view} view, isotropic, no lookup table`];
                // With almost no anisotropy, the anisotropic lobe has the isotropic lobe's roughness, so the compensated
                // highlights match.
                expectSameFresnel(results[`${view} view, anisotropy 0.001`], isotropic, `${view} view, anisotropy 0.001`, true);
                expectSameFresnel(results[`${view} view, anisotropy 0.5, no lookup table`], uncompensated, `${view} view, anisotropy 0.5, no lookup table`);
                // With a thin film, both lobes must use the thin film Fresnel the metal lobe computes, unchanged.
                expectSameFresnel(
                    results[`${view} view, thin film, anisotropy 0.001`],
                    results[`${view} view, thin film, isotropic`],
                    `${view} view, thin film, anisotropy 0.001`,
                    true
                );
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * OpenPBRMaterial sets IRIDESCENCE with a thin film, and applies the thin film to the Fresnel it passes to
     * computeSpecularLighting. That function's legacy blend toward reflectance0 by iridescenceIntensity, an input only
     * PBRMaterial sets, must be left out of the OpenPBR shader and kept in the PBRMaterial one. The pixel tests above
     * can't see the blend, because the unset intensity reads as 0, so this checks the processed fragment shaders.
     */
    test(`OpenPBRMaterial thin film leaves out the legacy iridescence blend that PBRMaterial applies (${engineName})`, async ({ page }) => {
        await loadAsync(page, engineName);
        try {
            const shaders = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const scene = new BABYLON.Scene(window.engine!);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 1 }, scene);

                const compile = async (material: InstanceType<typeof BABYLON.Material>) => {
                    plane.material = material;
                    await scene.whenReadyAsync();
                    // Drawing sets the effect the submesh used.
                    scene.render();
                    const effect = plane.subMeshes[0].effect;
                    if (!effect) {
                        throw new Error(`${material.name} has no effect`);
                    }
                    return { defines: effect.defines, fragment: effect.fragmentSourceCode };
                };

                const openpbr = new BABYLON.OpenPBRMaterial("openpbr", scene);
                openpbr.baseMetalness = 1;
                openpbr.thinFilmWeight = 1;
                const pbr = new BABYLON.PBRMaterial("pbr", scene);
                pbr.metallic = 1;
                pbr.iridescence.isEnabled = true;
                return { openpbr: await compile(openpbr), pbr: await compile(pbr) };
            });

            const legacyBlend = /mix\(\s*fresnel\s*,\s*reflectance0\s*,\s*info\.iridescenceIntensity\s*\)/;
            for (const [name, { defines }] of Object.entries(shaders)) {
                expect(defines, `${name} defines IRIDESCENCE`).toMatch(/#define IRIDESCENCE\b/);
            }
            expect(shaders.pbr.fragment, "the PBRMaterial shader keeps the legacy iridescence blend").toMatch(legacyBlend);
            expect(shaders.openpbr.fragment, "the OpenPBRMaterial shader leaves out the legacy iridescence blend").not.toMatch(legacyBlend);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
