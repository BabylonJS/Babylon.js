import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders and load its textures before the test fails.
const ReadyTimeoutMs = 10000;

type Lighting = "directional" | "area" | "environment";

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
 * Renders a fully metallic OpenPBR plane lit by a directional light, a rectangular area light or a uniform environment,
 * and checks that the metal lobe scales linearly with the specular weight. The OpenPBR specification defines the metallic
 * Fresnel term as specular_weight * F82(base_color, specular_color), so the weight must not enter the F82 curve itself, nor
 * the multiple-scattering compensation of a rough metal.
 * @param engineName the engine to run the test with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRMetalSpecularWeightTests(engineName: "webgl2" | "webgpu") {
    test(`OpenPBR scales the metal lobe linearly with the specular weight (${engineName})`, async ({ page }) => {
        await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
        // Serve fixed LTC data, so the area light is ready before rendering and doesn't depend on the asset host.
        const ltcTable = createLTCTable();
        await page.route("**/areaLightsLTC.bin", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: ltcTable }));
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const results = await page.evaluate(async (readyTimeoutMs) => {
                const BABYLON = window.BABYLON;
                // The lobe exceeds 1 at the highlight, so it is read from a float target. Bytes would clip it.
                if (!window.engine!.getCaps().textureFloatRender) {
                    return { unsupported: "Requires float render targets" };
                }
                const weights = [1, 0.5, 0];
                // The angle between the view direction and the surface normal at the center of the plane. The directional
                // light is mirrored about the normal, so the half vector is the normal and VdotH is the cosine of this angle.
                const angles = { normal: 0, grazing: 80 };

                const renderWeights = async (name: string, lighting: Lighting, angleDegrees: number, thinFilm: boolean, roughness: number) => {
                    const scene = new BABYLON.Scene(window.engine!);
                    scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                    // Write linear values: image processing is left to a post process that this render target doesn't run.
                    scene.imageProcessingConfiguration.applyByPostProcess = true;
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());

                    const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                    const angle = (angleDegrees * Math.PI) / 180;
                    plane.rotation.y = angle;
                    // The plane faces -Z before the rotation. V points from the center of the plane to the camera.
                    const normal = new BABYLON.Vector3(-Math.sin(angle), 0, -Math.cos(angle));
                    const view = new BABYLON.Vector3(0, 0, -1);
                    const toLight = normal.scale(2 * BABYLON.Vector3.Dot(normal, view)).subtract(view);

                    if (lighting === "directional") {
                        new BABYLON.DirectionalLight("light", toLight.negate(), scene);
                    } else if (lighting === "area") {
                        // The fixture LTC lobe is centered on the normal, so the light sits along the normal. The Fresnel
                        // moments still follow the view angle.
                        const holder = new BABYLON.TransformNode("holder", scene);
                        holder.position = normal.scale(3);
                        // Area lights emit along their local -Z, so point +Z away from the plane.
                        holder.lookAt(normal.scale(6));
                        const light = new BABYLON.RectAreaLight("light", BABYLON.Vector3.Zero(), 0.5, 0.5, scene);
                        light.parent = holder;
                        // Seen at a grazing angle the reflected lobe is faint, so brighten it well above the readback noise.
                        light.intensity = 10;
                    } else {
                        const size = 4;
                        const face = new Float32Array(size * size * 4).fill(1);
                        const faces = [face, face, face, face, face, face];
                        scene.environmentTexture = new BABYLON.RawCubeTexture(
                            scene,
                            faces,
                            size,
                            BABYLON.Constants.TEXTUREFORMAT_RGBA,
                            BABYLON.Constants.TEXTURETYPE_FLOAT,
                            false,
                            false,
                            BABYLON.Constants.TEXTURE_NEAREST_SAMPLINGMODE
                        );
                    }

                    const material = new BABYLON.OpenPBRMaterial("material", scene);
                    material.baseMetalness = 1;
                    // Gold, with an edge tint far from white so the F82 dip is strong.
                    material.baseColor = new BABYLON.Color3(1.0, 0.766, 0.336);
                    material.specularColor = new BABYLON.Color3(0.5, 0.8, 1.0);
                    material.specularRoughness = roughness;
                    if (thinFilm) {
                        // The thin film conductor Fresnel is weighted separately from the F82 one.
                        material.thinFilmWeight = 1;
                        material.thinFilmThickness = 0.5;
                        material.thinFilmIor = 1.5;
                    }
                    plane.material = material;

                    const targetSize = 16;
                    const target = new BABYLON.RenderTargetTexture("target", targetSize, scene, false, true, BABYLON.Constants.TEXTURETYPE_FLOAT);
                    target.activeCamera = camera;
                    target.renderList = [plane];
                    // The scene's LTC textures report ready as soon as they are created, before the table is uploaded. The
                    // fixture's first texel is non-zero, so read it back to know the table is in place.
                    const ltcTextures = (scene as unknown as { _ltcTextures?: { LTC1: InstanceType<typeof BABYLON.BaseTexture> } })._ltcTextures;
                    const isLTCUploadedAsync = async () => {
                        if (!ltcTextures) {
                            return true;
                        }
                        const texel = await ltcTextures.LTC1.readPixels(0, 0, null, true, false, 0, 0, 1, 1);
                        return !!texel && Array.from(texel as unknown as ArrayLike<number>).some((value) => value !== 0);
                    };

                    const renderCenter = async (specularWeight: number) => {
                        material.specularWeight = specularWeight;
                        const deadline = performance.now() + readyTimeoutMs;
                        while (!target.isReadyForRendering() || !scene.isReady() || !(await isLTCUploadedAsync())) {
                            if (performance.now() > deadline) {
                                throw new Error(`The "${name}" case did not become ready within ${readyTimeoutMs} ms`);
                            }
                            await new Promise((resolve) => setTimeout(resolve, 16));
                        }
                        target.render();
                        const pixel = new Float32Array(4);
                        // A failed read leaves the buffer zeroed, which would pass for a suppressed lobe.
                        if (!(await target.readPixels(0, 0, pixel, true, false, targetSize / 2, targetSize / 2, 1, 1))) {
                            throw new Error(`The "${name}" case could not read its pixel at specular weight ${specularWeight}`);
                        }
                        return Array.from(pixel.slice(0, 3));
                    };

                    const values: number[][] = [];
                    for (const weight of weights) {
                        values.push(await renderCenter(weight));
                    }
                    scene.dispose();
                    return values;
                };

                const results: { name: string; values: number[][] }[] = [];
                const cases: [Lighting, boolean][] = [
                    ["directional", false],
                    ["area", false],
                    ["environment", false],
                    ["directional", true],
                    ["environment", true],
                ];
                // A smooth metal, and a rough one whose lobe the multiple-scattering compensation brightens: with Ess about 0.7,
                // compensating with the weighted Fresnel would give a weight of 0.5 about 42% of the full lobe.
                const roughnesses = { smooth: 0.15, rough: 0.7 };
                for (const [lighting, thinFilm] of cases) {
                    for (const [angleName, angleDegrees] of Object.entries(angles)) {
                        for (const [roughnessName, roughness] of Object.entries(roughnesses)) {
                            const name = `${roughnessName} metal, ${lighting} light${thinFilm ? " with a thin film" : ""}, ${angleName} incidence`;
                            results.push({ name, values: await renderWeights(name, lighting, angleDegrees, thinFilm, roughness) });
                        }
                    }
                }
                return { weights, results };
            }, ReadyTimeoutMs);
            if ("unsupported" in results) {
                test.skip(true, results.unsupported);
                return;
            }

            for (const { name, values } of results.results) {
                const message = `${name}: ${JSON.stringify(values)}`;
                const full = values[0];
                // The metal lobe must be visible at full weight, or the comparisons below prove nothing.
                expect(Math.max(...full), message).toBeGreaterThan(0.01);
                results.weights.forEach((weight, index) => {
                    for (let channel = 0; channel < 3; channel++) {
                        const expected = weight * full[channel];
                        expect(Math.abs(values[index][channel] - expected), `weight ${weight}, channel ${channel}; ${message}`).toBeLessThanOrEqual(0.01 * full[channel] + 1e-4);
                    }
                });
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
