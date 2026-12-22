import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/** Linear red, green and blue values of the center pixel. */
type Pixel = [number, number, number];

/** The center pixel at metalness 0, 0.5 and 1. */
type Sweep = { dielectric: Pixel; half: Pixel; metal: Pixel };

/**
 * Converts a number to the bits of the nearest-below half float. Values below the smallest normal half float become 0.
 * @param value the number to convert
 * @returns the half float bits
 */
function toHalfFloatBits(value: number): number {
    const bits = new Uint32Array(new Float32Array([value]).buffer)[0];
    const sign = (bits >>> 16) & 0x8000;
    const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
    if (exponent <= 0) {
        return sign;
    }
    if (exponent >= 31) {
        return sign | 0x7c00;
    }
    return sign | (exponent << 10) | ((bits >>> 13) & 0x3ff);
}

/**
 * Builds a fixed stand-in for the areaLightsLTC.bin table that RectAreaLight otherwise fetches from the asset host.
 * The table has 64x64 texels indexed by roughness (u) and sqrt(1 - NdotV) (v), and each texel holds 8 half floats: the
 * inverse LTC matrix terms (m11, m13, m31, m33), then the two Fresnel moments and two unused values.
 * Each texel describes a lobe around the normal, the inverse matrix diag(1, 1, roughness^2), with Fresnel moments 1
 * and (1 - NdotV)^5. It has none of the real table's view-dependent skew, but the highlight it gives narrows with the
 * roughness and its Fresnel follows Schlick.
 * @returns the table bytes
 */
function createLTCTable(): Buffer {
    const size = 64;
    const table = new Uint16Array(size * size * 8);
    for (let v = 0; v < size; v++) {
        const oneMinusNdotV = (v / (size - 1)) ** 2;
        for (let u = 0; u < size; u++) {
            const roughness = u / (size - 1);
            const texel = (v * size + u) * 8;
            table[texel] = toHalfFloatBits(1);
            table[texel + 3] = toHalfFloatBits(Math.max(roughness * roughness, 0.001));
            table[texel + 4] = toHalfFloatBits(1);
            table[texel + 5] = toHalfFloatBits(oneMinusNdotV ** 5);
        }
    }
    return Buffer.from(table.buffer);
}

/**
 * Loads Babylon.js and installs `window.pbrSpecularTest`: a scene with a camera at (0, 0, -2) looking at a 4x4 plane
 * at the origin, a uniform white environment with no irradiance (so only its specular reflection shows), and a float
 * render target whose center pixel `render` returns in linear values, without image processing. Area lights get a fixed
 * LTC table, which `render` waits for. Skips the test where float render targets are unsupported.
 * @param page the test page
 * @param engineName the engine to run the test with
 * @returns the console errors logged while the test runs
 */
async function setUpPageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<string[]> {
    const errors: string[] = [];
    page.on("console", (message) => {
        if (message.type() === "error") {
            errors.push(message.text());
        }
    });
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    // Serve fixed LTC data, so area lights don't depend on the asset host.
    const ltcTable = createLTCTable();
    await page.route("**/areaLightsLTC.bin", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: ltcTable }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
    // The tests read linear values that exceed 1 from a float render target. A device can sample float textures without
    // being able to render to them.
    if (!(await page.evaluate(() => window.engine!.getCaps().textureFloatRender))) {
        await page.evaluate(evaluateDisposeEngine);
        test.skip(true, "These tests read linear values from a float render target, which this device cannot render to");
    }
    await page.evaluate(() => {
        const BABYLON = window.BABYLON;
        const scene = new BABYLON.Scene(window.engine!);
        scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
        // Leave the output linear: no image processing is applied in the material.
        scene.imageProcessingConfiguration.applyByPostProcess = true;
        const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
        camera.setTarget(BABYLON.Vector3.Zero());
        const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);

        const white = new Uint8Array([255, 255, 255, 255]);
        const environment = new BABYLON.RawCubeTexture(scene, [white, white, white, white, white, white], 1);
        environment.sphericalPolynomial = new BABYLON.SphericalPolynomial();

        // An odd size puts the center pixel exactly on the view axis.
        const size = 15;
        // The target builds its own clustered light mask for its camera.
        const target = new BABYLON.RenderTargetTexture("target", size, scene, { type: BABYLON.Constants.TEXTURETYPE_FLOAT, enableClusteredLights: true });
        target.activeCamera = camera;
        target.renderList = [plane];
        scene.customRenderTargets.push(target);

        // The LTC textures of area lights report ready before their data is uploaded. The fixture's first texel is not
        // zero, so read it back from both to know the table is in place.
        const isLTCUploadedAsync = async () => {
            const ltcTextures = scene._ltcTextures;
            if (!ltcTextures) {
                return true;
            }
            for (const texture of [ltcTextures.LTC1, ltcTextures.LTC2]) {
                const texel = await texture.readPixels(0, 0, null, true, false, 0, 0, 1, 1);
                if (!texel || !Array.from(texel as unknown as ArrayLike<number>).some((value) => value !== 0)) {
                    return false;
                }
            }
            return true;
        };

        // The defines of the effect the last render drew with
        let lastDefines = "";
        const render = async (material: InstanceType<typeof BABYLON.Material>): Promise<[number, number, number]> => {
            // Render with the shader the current inputs require, not the previous one while it compiles.
            material.allowShaderHotSwapping = false;
            plane.material = material;
            const start = performance.now();
            while (!scene.isReady() || !(await isLTCUploadedAsync())) {
                if (performance.now() - start > 20000) {
                    throw new Error(`${material.name} did not get ready`);
                }
                await new Promise((resolve) => setTimeout(resolve, 16));
            }
            // Clustered lights use light data that the first frame prepares.
            scene.render();
            scene.render();
            const pixel = new Float32Array(4);
            if (!(await target.readPixels(0, 0, pixel, true, false, (size - 1) / 2, (size - 1) / 2, 1, 1))) {
                throw new Error(`Could not read the center pixel of ${material.name}`);
            }
            lastDefines = plane.subMeshes[0].effect?.defines ?? "";
            material.dispose();
            return [pixel[0], pixel[1], pixel[2]];
        };

        // Tilts the plane away from the camera and returns the direction, from the center of the plane, in which it
        // mirrors the camera.
        const tilt = (degrees: number) => {
            plane.rotation.x = (degrees * Math.PI) / 180;
            const normal = BABYLON.Vector3.TransformNormal(new BABYLON.Vector3(0, 0, -1), plane.computeWorldMatrix(true)).normalize();
            const toCamera = new BABYLON.Vector3(0, 0, -1);
            return normal.scale(2 * BABYLON.Vector3.Dot(normal, toCamera)).subtract(toCamera);
        };

        (window as any).pbrSpecularTest = { scene, environment, render, tilt, lastDefines: () => lastDefines };
    });
    return errors;
}

/**
 * Checks the PBRMaterial specular lobes of the OpenPBR conductor model (`brdf.conductorSpecularModel`), which mixes a
 * dielectric Schlick lobe and an F82 metal lobe by metalness, and the neighbouring code they share.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluatePBROpenPBRSpecularModelTests(engineName: "webgl2" | "webgpu") {
    const expectClose = (actual: number[], expected: number[], tolerance: number, message: string) => {
        for (let channel = 0; channel < 3; channel++) {
            expect(Math.abs(actual[channel] - expected[channel]), `${message}, channel ${channel}`).toBeLessThanOrEqual(tolerance * Math.max(1, Math.abs(expected[channel])));
        }
    };

    /**
     * Renders a plane at metalness 0, 0.5 and 1, with a red base color (the metal's F0) and a blue specular color (the
     * dielectric's tint and the metal's F82 edge tint), and checks that half metalness gives the average of the two pure lobes.
     *
     * With each lobe computed from its own inputs, the Fresnel of each lobe does not depend on metalness, and the diffuse
     * lobe is scaled by a Fresnel of the blended F0 and F90, which is linear in them and so in metalness. The final mix of
     * the two lobes is linear too, so the half metal pixel is the average of the dielectric and metal pixels. Energy
     * conservation scales the specular by a factor of the blended F0, which is not linear in metalness, so it is turned off.
     *
     * Head on, every Fresnel term reduces to the F0 of its lobe, which shows the metal lobe's F0. At a grazing angle, the
     * F90 of each lobe shows too: with a specular weight of 0.5 the dielectric's F90 is half the metal's edge tint. With
     * iridescence, the Fresnel is mixed toward the iridescent F0, which must be the mix of each lobe's own. The anisotropic
     * lobe takes the same Fresnel as the isotropic one.
     */
    test(`PBR and OpenPBR blend the dielectric and metal Fresnel once for partial metalness (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: Record<string, Sweep> = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, environment, render, tilt } = (window as any).pbrSpecularTest;
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const red = new BABYLON.Color3(1, 0, 0);
                const blue = new BABYLON.Color3(0, 0, 1);
                const roughness = 0.3;

                type Layer = "" | "clear coat" | "iridescence" | "anisotropy";
                const createPBR = (metallic: number, specularWeight: number, layer: Layer) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = red;
                    material.metallic = metallic;
                    material.roughness = roughness;
                    material.metallicReflectanceColor = blue;
                    material.metallicF0Factor = specularWeight;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    material.brdf.useEnergyConservation = false;
                    material.clearCoat.isEnabled = layer === "clear coat";
                    material.iridescence.isEnabled = layer === "iridescence";
                    material.anisotropy.isEnabled = layer === "anisotropy";
                    material.anisotropy.intensity = 0.6;
                    return material;
                };

                const createOpenPBR = (metallic: number, specularWeight: number) => {
                    const material = new BABYLON.OpenPBRMaterial("openpbr", scene);
                    material.baseColor = red;
                    material.baseMetalness = metallic;
                    material.specularRoughness = roughness;
                    material.specularColor = blue;
                    material.specularWeight = specularWeight;
                    return material;
                };

                type Create = (metallic: number, specularWeight: number) => InstanceType<typeof BABYLON.Material>;
                const sweep = async (create: Create, lit: boolean, grazing: boolean) => {
                    // Head on, the light points along the view direction, so the center of the plane reflects it straight
                    // back. At a grazing angle, the plane is tilted 75 degrees and the light comes from the mirror direction,
                    // so the center pixel still sees the peak of the highlight.
                    light.direction = tilt(grazing ? 75 : 0).negate();
                    light.setEnabled(lit);
                    scene.environmentTexture = lit ? null : environment;
                    const specularWeight = grazing ? 0.5 : 1;
                    return {
                        dielectric: await render(create(0, specularWeight)),
                        half: await render(create(0.5, specularWeight)),
                        metal: await render(create(1, specularWeight)),
                    };
                };

                const results: Record<string, Sweep> = {};
                for (const grazing of [false, true]) {
                    for (const lit of [true, false]) {
                        const name = `${lit ? "direct" : "environment"} ${grazing ? "grazing" : "head on"}`;
                        results[`pbr ${name}`] = await sweep((metallic, weight) => createPBR(metallic, weight, ""), lit, grazing);
                        results[`openpbr ${name}`] = await sweep(createOpenPBR, lit, grazing);
                    }
                }
                for (const layer of ["clear coat", "iridescence", "anisotropy"] as Layer[]) {
                    for (const lit of [true, false]) {
                        results[`pbr ${layer} ${lit ? "direct" : "environment"} head on`] = await sweep((metallic, weight) => createPBR(metallic, weight, layer), lit, false);
                    }
                }
                return results;
            });

            for (const [name, sweep] of Object.entries(results)) {
                const { dielectric, half, metal } = sweep;
                // The metal's red reflection must show, or the comparison below proves nothing.
                expect(metal[0], `${name}: ${JSON.stringify(sweep)}`).toBeGreaterThan(0.05);
                for (let channel = 0; channel < 3; channel++) {
                    const average = (dielectric[channel] + metal[channel]) / 2;
                    expect(Math.abs(half[channel] - average), `${name}, channel ${channel}: ${JSON.stringify(sweep)}`).toBeLessThanOrEqual(0.01 + 0.01 * Math.abs(average));
                }
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * At metalness 0 only the dielectric lobe is left, so the OpenPBR conductor model must render like the glTF conductor
     * model, whose single lobe takes the F0 after the clear coat remapping and iridescence.
     */
    test(`PBR applies the clear coat F0 remapping and iridescence to the dielectric lobe of the OpenPBR conductor model (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: Record<string, { gltf: Pixel; openpbr: Pixel }> = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, environment, render } = (window as any).pbrSpecularTest;
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const create = (conductorModel: number, clearCoat: boolean, iridescence: boolean) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(1, 0, 0);
                    material.metallic = 0;
                    material.roughness = 0.3;
                    material.metallicReflectanceColor = new BABYLON.Color3(0.2, 0.4, 1);
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = conductorModel;
                    material.clearCoat.isEnabled = clearCoat;
                    material.iridescence.isEnabled = iridescence;
                    return material;
                };
                const results: Record<string, { gltf: Pixel; openpbr: Pixel }> = {};
                for (const lit of [true, false]) {
                    light.setEnabled(lit);
                    scene.environmentTexture = lit ? null : environment;
                    for (const [layer, clearCoat, iridescence] of [
                        ["clear coat", true, false],
                        ["iridescence", false, true],
                        ["clear coat and iridescence", true, true],
                    ] as [string, boolean, boolean][]) {
                        results[`${layer}, ${lit ? "direct" : "environment"}`] = {
                            gltf: await render(create(BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_GLTF, clearCoat, iridescence)),
                            openpbr: await render(create(BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR, clearCoat, iridescence)),
                        };
                    }
                }
                return results;
            });
            for (const [name, { gltf, openpbr }] of Object.entries(results)) {
                expectClose(openpbr, gltf, 0.002, `${name}: ${JSON.stringify({ gltf, openpbr })}`);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * A rectangular area light along the normal of a plane tilted 70 degrees, where the fixture LTC lobe is centered,
     * so the Fresnel is evaluated at a grazing view angle. With the OpenPBR conductor model,
     * the metal lobe of PBRMaterial uses the same F82 area light Fresnel as OpenPBRMaterial, so at metalness 1 and a
     * specular weight of 1 the two match, and half metalness is still the average of the two lobes.
     */
    test(`PBR uses the F82 metal lobe for area lights with the OpenPBR conductor model (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: { pbr: Sweep; openpbrMetal: Pixel } = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render, tilt } = (window as any).pbrSpecularTest;
                // The mirror direction plus the direction to the camera is along the normal.
                const normal = tilt(70)
                    .add(new BABYLON.Vector3(0, 0, -1))
                    .normalize();
                // Area lights emit along their local -Z axis: point the light's +Z away from the plane.
                const pivot = new BABYLON.TransformNode("pivot", scene);
                pivot.position = normal.scale(1.5);
                pivot.lookAt(normal.scale(3));
                const light = new BABYLON.RectAreaLight("light", BABYLON.Vector3.Zero(), 0.6, 0.6, scene);
                light.parent = pivot;

                const base = new BABYLON.Color3(0.95, 0.6, 0.3);
                const tint = new BABYLON.Color3(0.2, 0.5, 1);
                const createPBR = (metallic: number) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = base;
                    material.metallic = metallic;
                    material.roughness = 0.3;
                    material.metallicReflectanceColor = tint;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    material.brdf.useEnergyConservation = false;
                    return material;
                };
                const openpbr = new BABYLON.OpenPBRMaterial("openpbr", scene);
                openpbr.baseColor = base;
                openpbr.baseMetalness = 1;
                openpbr.specularRoughness = 0.3;
                openpbr.specularColor = tint;
                // Compare the lobes alone: without its BRDF lookup table, OpenPBRMaterial doesn't compensate the lobe for
                // multiple scattering, which PBRMaterial's direct lights don't do either.
                openpbr.environmentBRDFTexture = null;
                return {
                    pbr: { dielectric: await render(createPBR(0)), half: await render(createPBR(0.5)), metal: await render(createPBR(1)) },
                    openpbrMetal: await render(openpbr),
                };
            });
            const message = JSON.stringify(results);
            expect(results.openpbrMetal[0], message).toBeGreaterThan(0.1);
            expectClose(results.pbr.metal, results.openpbrMetal, 0.002, `metal lobe: ${message}`);
            const { dielectric, half, metal } = results.pbr;
            expectClose(
                half,
                [0, 1, 2].map((channel) => (dielectric[channel] + metal[channel]) / 2),
                0.002,
                `half metalness: ${message}`
            );
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * A point light renders the same whether it is a scene light or part of a clustered light container, including
     * with iridescence and no clear coat, for both conductor models. Skipped where clustered lighting is unsupported, as
     * the container would leave the light an ordinary one.
     */
    test(`PBR clustered lights apply iridescence like other lights (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const outcome = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render } = (window as any).pbrSpecularTest;
                const light = new BABYLON.PointLight("light", new BABYLON.Vector3(0, 0, -1), scene);
                const cases: [string, number, boolean][] = [
                    ["glTF conductor model, iridescence", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_GLTF, true],
                    ["OpenPBR conductor model, iridescence", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR, true],
                    ["OpenPBR conductor model", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR, false],
                ];
                const create = (conductorModel: number, iridescence: boolean) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(0.9, 0.2, 0.1);
                    material.metallic = 0.5;
                    material.roughness = 0.35;
                    material.metallicReflectanceColor = new BABYLON.Color3(0.2, 0.4, 1);
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = conductorModel;
                    material.iridescence.isEnabled = iridescence;
                    return material;
                };
                const direct: Pixel[] = [];
                for (const [, conductorModel, iridescence] of cases) {
                    direct.push(await render(create(conductorModel, iridescence)));
                }
                const container = new BABYLON.ClusteredLightContainer("clustered", [light], scene);
                if (!container.isSupported) {
                    return null;
                }
                const results: Record<string, { direct: Pixel; clustered: Pixel }> = {};
                for (let i = 0; i < cases.length; i++) {
                    const [name, conductorModel, iridescence] = cases[i];
                    results[name] = { direct: direct[i], clustered: await render(create(conductorModel, iridescence)) };
                }
                return { adopted: container.lights.includes(light), results };
            });
            if (!outcome) {
                test.skip(true, "Clustered lights are not supported on this device");
                return;
            }
            expect(outcome.adopted, "the clustered light container adopted the point light").toBe(true);
            for (const [name, { direct, clustered }] of Object.entries(outcome.results)) {
                const message = `${name}: ${JSON.stringify({ direct, clustered })}`;
                expect(direct[0], message).toBeGreaterThan(0.1);
                expectClose(clustered, direct, 0.002, message);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * Without legacy specular energy conservation, the diffuse is scaled by one minus a Fresnel of the F0 and the colored
     * F90. With the OpenPBR dielectric model and a red specular color, the F90 has no green, so at a grazing angle much
     * more green diffuse is left than with a white specular color. The light is along the view direction on a plane tilted
     * 80 degrees, where the specular lobe is negligible, so the green ratio is (1 - F_red) / (1 - F_white) with
     * F = F0 + (F90 - F0) * (1 - NdotH)^5, F0 = 0.04 and NdotH = cos(80 degrees).
     */
    test(`PBR scales the diffuse by the colored F90 (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: { red: Pixel; white: Pixel } = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render, tilt } = (window as any).pbrSpecularTest;
                tilt(80);
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const create = (specularColor: InstanceType<typeof BABYLON.Color3>) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = BABYLON.Color3.White();
                    material.metallic = 0;
                    material.roughness = 0.3;
                    material.metallicReflectanceColor = specularColor;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.useLegacySpecularEnergyConservation = false;
                    return material;
                };
                return { red: await render(create(new BABYLON.Color3(1, 0, 0))), white: await render(create(BABYLON.Color3.White())) };
            });
            const message = JSON.stringify(results);
            const schlick = Math.pow(1 - Math.cos((80 * Math.PI) / 180), 5);
            const expectedRatio = (1 - (0.04 - 0.04 * schlick)) / (1 - (0.04 + 0.96 * schlick));
            expect(results.white[1], message).toBeGreaterThan(0.01);
            expect(Math.abs(results.red[1] / results.white[1] - expectedRatio), `green ratio, expected ${expectedRatio}: ${message}`).toBeLessThanOrEqual(0.02 * expectedRatio);
            expect(Math.abs(results.red[0] - results.white[0]), `red: ${message}`).toBeLessThanOrEqual(0.005 * results.white[0]);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * A metal has no diffuse lobe. Without legacy specular energy conservation, the diffuse is scaled by one minus a Fresnel
     * whose F90 must be 1 for the metal: the conductor F90 of the OpenPBR conductor model holds the F82 edge tint, which is
     * not a reflectance. At metalness 1 and a grazing angle, a red edge tint must leave no more green and blue than a white one.
     */
    test(`PBR metals keep no diffuse at grazing angles with the OpenPBR conductor model (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: { red: Pixel; white: Pixel } = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render, tilt } = (window as any).pbrSpecularTest;
                tilt(80);
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const create = (edgeTint: InstanceType<typeof BABYLON.Color3>) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = BABYLON.Color3.White();
                    material.metallic = 1;
                    material.roughness = 0.3;
                    material.metallicReflectanceColor = edgeTint;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    material.brdf.useLegacySpecularEnergyConservation = false;
                    return material;
                };
                return { red: await render(create(new BABYLON.Color3(1, 0, 0))), white: await render(create(BABYLON.Color3.White())) };
            });
            expectClose(results.red, results.white, 0.001, JSON.stringify(results));
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * With a specular weight of 0 the dielectric base lobe is off, and a clear coat must not turn it back on: remapping a
     * zero F0 for a coat of IOR 2 gives the reflection of an IOR 1 surface under the coat, 1/9. With a black base and the
     * light head on, only the coat reflects, so the pixel scales with the coat's F0: by (1/9) / 0.04 from a coat of IOR 1.5
     * to one of IOR 2. Both conductor models agree at metalness 0.
     */
    test(`PBR clear coat keeps a zero-weight base lobe off (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: Record<string, { ior15: Pixel; ior2: Pixel }> = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render } = (window as any).pbrSpecularTest;
                new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const create = (conductorModel: number, coatIndexOfRefraction: number) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = BABYLON.Color3.Black();
                    material.metallic = 0;
                    material.roughness = 0.3;
                    material.metallicF0Factor = 0;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = conductorModel;
                    material.clearCoat.isEnabled = true;
                    material.clearCoat.roughness = 0.9;
                    material.clearCoat.indexOfRefraction = coatIndexOfRefraction;
                    return material;
                };
                const results: Record<string, { ior15: Pixel; ior2: Pixel }> = {};
                for (const [name, conductorModel] of [
                    ["glTF conductor model", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_GLTF],
                    ["OpenPBR conductor model", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR],
                ] as [string, number][]) {
                    results[name] = { ior15: await render(create(conductorModel, 1.5)), ior2: await render(create(conductorModel, 2)) };
                }
                return results;
            });
            const coatF0Ratio = 1 / 9 / 0.04;
            for (const [name, { ior15, ior2 }] of Object.entries(results)) {
                const message = `${name}: ${JSON.stringify({ ior15, ior2 })}`;
                expect(ior15[0], message).toBeGreaterThan(0.001);
                expectClose(
                    ior2,
                    [0, 1, 2].map((channel) => ior15[channel] * coatF0Ratio),
                    0.01 * ior2[0],
                    message
                );
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * Iridescence and the clear coat change the interface the base F0 describes, and the specular weight scales that
     * interface's reflection afterwards. At metalness 0, with a black base and energy conservation off, every term of
     * the base lobe is then linear in the weight, so with iridescence and a clear coat of IOR 2 the pixel at a small
     * weight lies on the line between the weights 0 and 1. Both conductor models, lit by a light and by an environment.
     */
    test(`PBR scales the base lobe linearly by the specular weight through iridescence and a clear coat (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: Record<string, Record<string, Pixel>> = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, environment, render } = (window as any).pbrSpecularTest;
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const create = (conductorModel: number, specularWeight: number) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = BABYLON.Color3.Black();
                    material.metallic = 0;
                    material.roughness = 0.3;
                    material.metallicF0Factor = specularWeight;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = conductorModel;
                    material.brdf.useEnergyConservation = false;
                    material.iridescence.isEnabled = true;
                    material.clearCoat.isEnabled = true;
                    material.clearCoat.roughness = 0.9;
                    material.clearCoat.indexOfRefraction = 2;
                    return material;
                };
                const results: Record<string, Record<string, Pixel>> = {};
                for (const lit of [true, false]) {
                    light.setEnabled(lit);
                    scene.environmentTexture = lit ? null : environment;
                    for (const [name, conductorModel] of [
                        ["glTF conductor model", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_GLTF],
                        ["OpenPBR conductor model", BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR],
                    ] as [string, number][]) {
                        const byWeight: Record<string, Pixel> = {};
                        for (const weight of [0, 0.01, 0.05, 1]) {
                            byWeight[weight] = await render(create(conductorModel, weight));
                        }
                        results[`${name}, ${lit ? "direct" : "environment"}`] = byWeight;
                    }
                }
                return results;
            });
            for (const [name, byWeight] of Object.entries(results)) {
                const message = `${name}: ${JSON.stringify(byWeight)}`;
                expect(byWeight[1][1] - byWeight[0][1], message).toBeGreaterThan(0.01);
                for (const weight of [0.01, 0.05]) {
                    const expected = [0, 1, 2].map((channel) => byWeight[0][channel] + weight * (byWeight[1][channel] - byWeight[0][channel]));
                    expectClose(byWeight[weight], expected, 0.002, `weight ${weight}, ${message}`);
                }
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * With the OpenPBR conductor model, a specular weight of 0 turns the metal lobe off. Iridescence mixes the Fresnel
     * toward the iridescent F0, which must carry the same weight, so a fully metallic surface has no highlight with point
     * lights, clustered or not, isotropic or anisotropic. The clustered cases are skipped where clustered lighting is
     * unsupported.
     */
    test(`PBR iridescence keeps a zero-weight metal lobe off (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const { results, clustered } = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render } = (window as any).pbrSpecularTest;
                const light = new BABYLON.PointLight("light", new BABYLON.Vector3(0, 0, -1), scene);
                const create = (anisotropic: boolean) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(1, 0.2, 0.1);
                    material.metallic = 1;
                    material.roughness = 0.3;
                    material.metallicF0Factor = 0;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    material.iridescence.isEnabled = true;
                    material.anisotropy.isEnabled = anisotropic;
                    material.anisotropy.intensity = 0.6;
                    return material;
                };
                const results: Record<string, Pixel> = {};
                for (const anisotropic of [false, true]) {
                    results[`point light, ${anisotropic ? "anisotropic" : "isotropic"}`] = await render(create(anisotropic));
                }
                const container = new BABYLON.ClusteredLightContainer("clustered", [light], scene);
                if (!container.isSupported) {
                    return { results, clustered: null };
                }
                for (const anisotropic of [false, true]) {
                    results[`clustered light, ${anisotropic ? "anisotropic" : "isotropic"}`] = await render(create(anisotropic));
                }
                return { results, clustered: { adopted: container.lights.includes(light) } };
            });
            if (clustered) {
                expect(clustered.adopted, "the clustered light container adopted the point light").toBe(true);
            } else {
                test.info().annotations.push({ type: "skip", description: "Clustered lights are not supported on this device" });
            }
            for (const [name, pixel] of Object.entries(results)) {
                expectClose(pixel, [0, 0, 0], 0.0001, `${name}: ${JSON.stringify(pixel)}`);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * Without the environment BRDF lookup, the environment reflection falls back to an analytical Fresnel. With the
     * OpenPBR conductor model, the metal lobe there must still be the weighted F82 one: a black metal with a black edge
     * tint and a specular weight of 0 reflects nothing, even at a grazing angle, and a tinted metal reflects as it does
     * with the lookup, whose metal lobe doesn't use the lookup either, including head-on, where NdotV exceeds 1 by an
     * epsilon. At metalness 0 with alpha Fresnel, which scales the F90 of the analytical Fresnel for a low F0, the
     * dielectric lobe must reflect as with the glTF conductor model, and metalness must change the reflection only by
     * blending the two lobes, which leave the result at metalness 0.5 halfway between those at 0 and 1.
     */
    test(`PBR keeps the weighted F82 metal lobe without the environment BRDF lookup (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const { results, paths }: { results: Record<string, Pixel>; paths: boolean[] } = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, environment, render, tilt } = (window as any).pbrSpecularTest;
                scene.environmentTexture = environment;
                tilt(75);
                const create = (lookup: boolean, color: number[], edgeTint: number[], specularWeight: number) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = BABYLON.Color3.FromArray(color);
                    material.metallic = 1;
                    material.roughness = 0.3;
                    material.metallicReflectanceColor = BABYLON.Color3.FromArray(edgeTint);
                    material.metallicF0Factor = specularWeight;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    // The lookup's energy conservation has no analytical counterpart.
                    material.brdf.useEnergyConservation = false;
                    if (!lookup) {
                        material.environmentBRDFTexture = null;
                    }
                    return material;
                };
                const black = [0, 0, 0];
                const base = [0.95, 0.6, 0.3];
                const tint = [0.2, 0.5, 1];
                const createAlphaFresnelDielectric = (conductorModel: number, legacy: boolean, metallic = 0) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    // A black base color leaves no diffuse, while the metal lobe still reflects at grazing angles.
                    material.albedoColor = BABYLON.Color3.Black();
                    material.metallic = metallic;
                    material.roughness = 0.3;
                    // A low F0, so alpha Fresnel scales the F90 down to about 0.5.
                    material.metallicF0Factor = 0.5;
                    material.useAlphaFresnel = true;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = conductorModel;
                    // Legacy specular energy conservation blends the F0 with the base color rather than with 1.
                    material.brdf.useLegacySpecularEnergyConservation = legacy;
                    material.brdf.useEnergyConservation = false;
                    material.environmentBRDFTexture = null;
                    return material;
                };
                const openpbr = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                const results: Record<string, Pixel> = {
                    blackWithLookup: await render(create(true, black, black, 0)),
                    blackWithoutLookup: await render(create(false, black, black, 0)),
                    tintedWithLookup: await render(create(true, base, tint, 1)),
                    tintedWithoutLookup: await render(create(false, base, tint, 1)),
                };
                for (const legacy of [true, false]) {
                    const suffix = legacy ? "legacy" : "nonLegacy";
                    results[`alphaFresnelGltf_${suffix}`] = await render(createAlphaFresnelDielectric(BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_GLTF, legacy));
                    results[`alphaFresnelOpenPBR_${suffix}`] = await render(createAlphaFresnelDielectric(openpbr, legacy));
                    results[`alphaFresnelHalfMetal_${suffix}`] = await render(createAlphaFresnelDielectric(openpbr, legacy, 0.5));
                    results[`alphaFresnelMetal_${suffix}`] = await render(createAlphaFresnelDielectric(openpbr, legacy, 1));
                }
                tilt(0);
                // A white metal with a white edge tint reflects all the light at every angle, which gives the environment's head-on
                // reflection: the tinted metal must reflect its F0, the base color, times that.
                const white = [1, 1, 1];
                results.headOnWhite = await render(create(true, white, white, 1));
                const usesLookup = () => (window as any).pbrSpecularTest.lastDefines().includes("#define ENVIRONMENTBRDF\n");
                results.headOnWithLookup = await render(create(true, base, tint, 1));
                const withLookupUsesLookup = usesLookup();
                results.headOnWithoutLookup = await render(create(false, base, tint, 1));
                return { results, paths: [withLookupUsesLookup, usesLookup()] };
            });
            const message = JSON.stringify(results);
            expectClose(results.blackWithLookup, [0, 0, 0], 0.0001, `black metal with the lookup: ${message}`);
            expectClose(results.blackWithoutLookup, [0, 0, 0], 0.0001, `black metal without the lookup: ${message}`);
            expect(results.tintedWithoutLookup[0], message).toBeGreaterThan(0.05);
            expectClose(results.tintedWithoutLookup, results.tintedWithLookup, 0.002, `tinted metal: ${message}`);
            for (const suffix of ["legacy", "nonLegacy"]) {
                const dielectric = results[`alphaFresnelOpenPBR_${suffix}`];
                const metal = results[`alphaFresnelMetal_${suffix}`];
                expect(results[`alphaFresnelGltf_${suffix}`][0], message).toBeGreaterThan(0.01);
                expectClose(dielectric, results[`alphaFresnelGltf_${suffix}`], 0.002, `alpha Fresnel dielectric, ${suffix}: ${message}`);
                // The two lobes differ, so the halfway check below can fail.
                expect(Math.abs(metal[0] - dielectric[0]), `${suffix}: ${message}`).toBeGreaterThan(0.01);
                const halfway = [0, 1, 2].map((channel) => (dielectric[channel] + metal[channel]) / 2);
                expectClose(results[`alphaFresnelHalfMetal_${suffix}`], halfway, 0.002, `alpha Fresnel at metalness 0.5, ${suffix}: ${message}`);
            }
            // Head-on, where NdotV exceeds 1 and a negative base in the F82 power would be undefined, the metal reflects its F0 with
            // and without the lookup, each of which the effects used.
            expect(paths, `the effects with and without the lookup: ${message}`).toEqual([true, false]);
            expect(results.headOnWhite[0], message).toBeGreaterThan(0.5);
            const headOnF0 = [0.95, 0.6, 0.3].map((f0, channel) => f0 * results.headOnWhite[channel]);
            expectClose(results.headOnWithLookup, headOnF0, 0.002, `head-on metal with the lookup: ${message}`);
            expectClose(results.headOnWithoutLookup, headOnF0, 0.002, `head-on metal without the lookup: ${message}`);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * Without legacy specular energy conservation, a metal's diffuse is removed by the diffuse energy loss of punctual
     * lights. Area lights have no such term, so the OpenPBR conductor model keeps only the dielectric share of their
     * diffuse: a fully metallic surface with a specular weight of 0, lit only by a rectangular area light, is black,
     * while a dielectric with the same color shows the light's diffuse. A light with a black specular color leaves out the
     * specular code entirely, and must give the same.
     */
    test(`PBR area lights leave a metal no diffuse without legacy specular energy conservation (${engineName})`, async ({ page }) => {
        await setUpPageAsync(page, engineName);
        try {
            const results: Record<string, Pixel> = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, render } = (window as any).pbrSpecularTest;
                // Area lights emit along their local -Z axis: point the light's +Z away from the plane, which faces -Z.
                const pivot = new BABYLON.TransformNode("pivot", scene);
                pivot.position = new BABYLON.Vector3(0, 0, -1.5);
                pivot.lookAt(new BABYLON.Vector3(0, 0, -3));
                const light = new BABYLON.RectAreaLight("light", BABYLON.Vector3.Zero(), 0.6, 0.6, scene);
                light.parent = pivot;
                const create = (metallic: number) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(0.8, 0.6, 0.4);
                    material.metallic = metallic;
                    material.roughness = 0.3;
                    material.metallicF0Factor = 0;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    material.brdf.useLegacySpecularEnergyConservation = false;
                    return material;
                };
                const results: Record<string, Pixel> = {
                    dielectric: await render(create(0)),
                    metal: await render(create(1)),
                };
                // Without a specular color, the material has no SPECULARTERM.
                light.specular = BABYLON.Color3.Black();
                results["dielectric, black light specular"] = await render(create(0));
                results["metal, black light specular"] = await render(create(1));
                return results;
            });
            const message = JSON.stringify(results);
            // The light's diffuse must show on the dielectric, or the checks below prove nothing.
            expect(results.dielectric[0], message).toBeGreaterThan(0.01);
            expect(results["dielectric, black light specular"][0], message).toBeGreaterThan(0.01);
            expectClose(results.metal, [0, 0, 0], 0.0001, `metal: ${message}`);
            expectClose(results["metal, black light specular"], [0, 0, 0], 0.0001, `metal, black light specular: ${message}`);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });

    /**
     * The OpenPBR conductor model mixes in a metal lobe by metalness, which the specular-glossiness workflow does not
     * have. There, the material compiles and renders as with the glTF conductor model.
     */
    test(`PBR specular-glossiness materials ignore the OpenPBR conductor model (${engineName})`, async ({ page }) => {
        const errors = await setUpPageAsync(page, engineName);
        try {
            const results: Record<string, { gltf: Pixel; openpbr: Pixel }> = await page.evaluate(async () => {
                const BABYLON = window.BABYLON;
                const { scene, environment, render } = (window as any).pbrSpecularTest;
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                const create = (conductorModel: number) => {
                    const material = new BABYLON.PBRMaterial("pbr", scene);
                    material.albedoColor = new BABYLON.Color3(1, 0, 0);
                    material.reflectivityColor = new BABYLON.Color3(0.2, 0.2, 0.9);
                    material.microSurface = 0.7;
                    material.brdf.dielectricSpecularModel = BABYLON.Constants.MATERIAL_DIELECTRIC_SPECULAR_MODEL_OPENPBR;
                    material.brdf.conductorSpecularModel = conductorModel;
                    return material;
                };
                const results: Record<string, { gltf: Pixel; openpbr: Pixel }> = {};
                for (const lit of [true, false]) {
                    light.setEnabled(lit);
                    scene.environmentTexture = lit ? null : environment;
                    results[lit ? "direct" : "environment"] = {
                        gltf: await render(create(BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_GLTF)),
                        openpbr: await render(create(BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR)),
                    };
                }
                return results;
            });
            expect(
                errors.filter((error) => error.includes("compile")),
                "shader compilation errors"
            ).toEqual([]);
            for (const [name, { gltf, openpbr }] of Object.entries(results)) {
                expectClose(openpbr, gltf, 0.001, `${name}: ${JSON.stringify({ gltf, openpbr })}`);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
