import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// How long each case may take to compile its shaders and load the LTC textures before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target the cases render to. It is odd so that the center pixel looks straight at the origin.
const TargetSize = 15;

// Number of texels along each side of the LTC table.
const LTCSize = 64;

// The dielectric F0 of an IOR of 1.5, the PBRMaterial default.
const DielectricF0 = 0.04;

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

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
 * Converts half float bits to a number.
 * @param bits the half float bits
 * @returns the number
 */
function fromHalfFloatBits(bits: number): number {
    const exponent = (bits >>> 10) & 0x1f;
    const mantissa = bits & 0x3ff;
    const value = exponent === 0 ? mantissa * 2 ** -24 : (1 + mantissa / 1024) * 2 ** (exponent - 15);
    return bits & 0x8000 ? -value : value;
}

/**
 * The Schlick Fresnel moment the fixed LTC table stores in a row: (1 - NdotV)^5 for the NdotV the row stands for, as a
 * half float.
 * @param row the row of the table, which stands for sqrt(1 - NdotV) = row / (LTCSize - 1)
 * @returns the moment
 */
function schlickMomentOfRow(row: number): number {
    const oneMinusNdotV = (row / (LTCSize - 1)) ** 2;
    return fromHalfFloatBits(toHalfFloatBits(oneMinusNdotV ** 5));
}

/**
 * Builds a fixed stand-in for the areaLightsLTC.bin table that RectAreaLight otherwise fetches from the asset host.
 * The table has 64x64 texels indexed by roughness (u) and sqrt(1 - NdotV) (v), and each texel holds 8 half floats: the
 * inverse LTC matrix terms (m11, m13, m31, m33), then the two Fresnel moments and two unused values.
 * Each texel describes a lobe around the normal, the inverse matrix diag(1, 1, roughness^2). Its Fresnel moments are
 * those of a mirror: the norm 1 and the Schlick moment (1 - NdotV)^5, so the moments of a texel give
 * F0 * 1 + (F90 - F0) * (1 - NdotV)^5, Schlick's Fresnel at that view angle.
 * @returns the table bytes
 */
function createLTCTable(): Buffer {
    const table = new Uint16Array(LTCSize * LTCSize * 8);
    for (let v = 0; v < LTCSize; v++) {
        const moment = toHalfFloatBits(schlickMomentOfRow(v));
        for (let u = 0; u < LTCSize; u++) {
            const roughness = u / (LTCSize - 1);
            const texel = (v * LTCSize + u) * 8;
            table[texel] = toHalfFloatBits(1);
            table[texel + 3] = toHalfFloatBits(Math.max(roughness * roughness, 0.001));
            table[texel + 4] = toHalfFloatBits(1);
            table[texel + 5] = moment;
        }
    }
    return Buffer.from(table.buffer);
}

/**
 * The Schlick moment the shader reads from the fixed table for a view angle, with the bilinear filtering between rows.
 * @param ndotv the cosine of the view angle
 * @returns the moment
 */
function sampledSchlickMoment(ndotv: number): number {
    // LTCUv maps sqrt(1 - NdotV) to the texel centers, so the row coordinate is sqrt(1 - NdotV) * (LTCSize - 1).
    const row = Math.sqrt(1 - ndotv) * (LTCSize - 1);
    const lower = Math.floor(row);
    const upper = Math.min(lower + 1, LTCSize - 1);
    const weight = row - lower;
    return schlickMomentOfRow(lower) * (1 - weight) + schlickMomentOfRow(upper) * weight;
}

/**
 * A material and view setup to render under the rect area light.
 */
interface IFresnelCase {
    /** Names the case in failure messages. */
    name: string;
    /** The metallic value of the material. */
    metallic: number;
    /** The albedo of the material, as linear RGB. */
    albedo: [number, number, number];
    /** The cosine of the angle between the plane's normal and the view direction. */
    ndotv: number;
    /** The specular color of the light. Defaults to white. */
    lightSpecular?: [number, number, number];
    /**
     * The F82 edge tint of the metal, as linear RGB. When set, a PBRMaterial uses the OpenPBR conductor model with this
     * as its metallicReflectanceColor.
     */
    edgeTint?: [number, number, number];
    /** Renders an OpenPBRMaterial with the same base color, metalness, roughness and edge tint instead of a PBRMaterial. */
    openpbr?: boolean;
}

/**
 * Loads Babylon.js in the page with the LTC table served locally, and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function preparePageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    // Serve fixed LTC data, so the results don't depend on the asset host being reachable and the expected Fresnel is known.
    const ltcTable = createLTCTable();
    await page.route("**/areaLightsLTC.bin", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: ltcTable }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
    const floatRender = await page.evaluate(() => window.engine!.getCaps().textureFloatRender);
    test.skip(!floatRender, "These tests read linear values from a float render target");
}

/**
 * Renders each case on a plane facing a rect area light along its normal, seen from the requested angle by
 * an orthographic camera, and reads the linear color of the center pixel, which sees the origin.
 * @param page a page prepared by preparePageAsync
 * @param cases the setups to render, one after another
 * @returns the linear RGB each case rendered at the center, in order
 */
async function renderCasesAsync(page: Page, cases: IFresnelCase[]): Promise<number[][]> {
    return await page.evaluate(
        async ({ cases, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const scene = new BABYLON.Scene(window.engine!);
            scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
            // Leave the output linear: the material skips image processing when a post process is expected to apply it.
            scene.imageProcessingConfiguration.applyByPostProcess = true;

            // A distant orthographic camera, so the view direction is the same over the whole target.
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 50), scene);
            camera.mode = BABYLON.Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = -1;
            camera.orthoRight = 1;
            camera.orthoTop = 1;
            camera.orthoBottom = -1;
            camera.minZ = 1;
            camera.maxZ = 100;

            // The light emits along -Z, straight down onto the plane, whose normal is +Z.
            const light = new BABYLON.RectAreaLight("light", new BABYLON.Vector3(0, 0, 2), 2, 2, scene);
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 100 }, scene);
            plane.rotation.y = Math.PI;

            const target = new BABYLON.RenderTargetTexture("target", size, scene, { type: BABYLON.Constants.TEXTURETYPE_FLOAT });
            target.activeCamera = camera;
            target.renderList = [plane];

            const ltcTextures = scene._ltcTextures!;
            const readFirstTexelAsync = async (texture: typeof ltcTextures.LTC1) => {
                const texel = (await texture.readPixels(0, 0, null, true, false, 0, 0, 1, 1)) as Float32Array | null;
                return texel ? texel[0] : 0;
            };

            const results: number[][] = [];
            for (const fresnelCase of cases) {
                const angle = Math.acos(fresnelCase.ndotv);
                camera.position = new BABYLON.Vector3(Math.sin(angle) * 50, 0, Math.cos(angle) * 50);
                camera.setTarget(BABYLON.Vector3.Zero());
                light.specular = BABYLON.Color3.FromArray(fresnelCase.lightSpecular ?? [1, 1, 1]);

                let material: InstanceType<typeof BABYLON.PBRMaterial> | InstanceType<typeof BABYLON.OpenPBRMaterial>;
                if (fresnelCase.openpbr) {
                    const openpbr = new BABYLON.OpenPBRMaterial(fresnelCase.name, scene);
                    openpbr.baseMetalness = fresnelCase.metallic;
                    openpbr.specularRoughness = 0.3;
                    openpbr.baseColor = BABYLON.Color3.FromArray(fresnelCase.albedo);
                    openpbr.specularColor = BABYLON.Color3.FromArray(fresnelCase.edgeTint ?? [1, 1, 1]);
                    material = openpbr;
                } else {
                    const pbr = new BABYLON.PBRMaterial(fresnelCase.name, scene);
                    pbr.metallic = fresnelCase.metallic;
                    pbr.roughness = 0.3;
                    pbr.albedoColor = BABYLON.Color3.FromArray(fresnelCase.albedo);
                    if (fresnelCase.edgeTint) {
                        pbr.metallicReflectanceColor = BABYLON.Color3.FromArray(fresnelCase.edgeTint);
                        pbr.brdf.conductorSpecularModel = BABYLON.Constants.MATERIAL_CONDUCTOR_SPECULAR_MODEL_OPENPBR;
                    }
                    // Keep the reflection to the light's specular lobe alone: no scale from the environment BRDF.
                    pbr.brdf.useEnergyConservation = false;
                    material = pbr;
                }
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                plane.material = material;
                // Each render is a new frame, so the material prepares its defines again.
                scene.incrementRenderId();

                // The LTC textures report ready before their data arrives, so also wait for the data.
                const deadline = performance.now() + readyTimeoutMs;
                while (!target.isReadyForRendering() || (await readFirstTexelAsync(ltcTextures.LTC1)) === 0 || (await readFirstTexelAsync(ltcTextures.LTC2)) === 0) {
                    if (performance.now() > deadline) {
                        throw new Error(`The "${fresnelCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();
                const center = Math.floor(size / 2);
                const pixel = new Float32Array(4);
                await target.readPixels(0, 0, pixel, true, false, center, center, 1, 1);
                material.dispose();
                results.push(Array.from(pixel.subarray(0, 3)));
            }
            return results;
        },
        { cases, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Registers the PBRMaterial rect area light Fresnel tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluatePBRAreaLightFresnelTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`PBR rect area light reflection of a dielectric rises toward F90 at grazing angles (${engineName})`, async ({ page }) => {
        await preparePageAsync(page, engineName);
        // A white metal (F0 = F90 = 1) gives the light's specular lobe with a Fresnel of 1, so dividing by it leaves the
        // dielectric's Fresnel. The albedo of the dielectric is black, so the plane shows only its reflection.
        const grazing = 0.2;
        const [metalHeadOn, dielectricHeadOn, metalGrazing, dielectricGrazing] = await renderCasesAsync(page, [
            { name: "white metal, head-on", metallic: 1, albedo: [1, 1, 1], ndotv: 1 },
            { name: "dielectric, head-on", metallic: 0, albedo: [0, 0, 0], ndotv: 1 },
            { name: "white metal, grazing", metallic: 1, albedo: [1, 1, 1], ndotv: grazing },
            { name: "dielectric, grazing", metallic: 0, albedo: [0, 0, 0], ndotv: grazing },
        ]);
        const fresnelHeadOn = dielectricHeadOn[0] / metalHeadOn[0];
        const fresnelGrazing = dielectricGrazing[0] / metalGrazing[0];
        // Schlick's Fresnel from the table's moments: F0 + (F90 - F0) * (1 - NdotV)^5, with F90 = 1.
        const expectedGrazing = DielectricF0 + (1 - DielectricF0) * sampledSchlickMoment(grazing);
        const message = JSON.stringify({ metalHeadOn, dielectricHeadOn, metalGrazing, dielectricGrazing, fresnelHeadOn, fresnelGrazing, expectedGrazing });

        // The light must reach the camera in the reference renders, so the ratios below measure the Fresnel.
        expect(metalHeadOn[0], message).toBeGreaterThan(0.01);
        expect(metalGrazing[0], message).toBeGreaterThan(0.01);
        expect(fresnelHeadOn, `head-on, the dielectric reflects F0: ${message}`).toBeCloseTo(DielectricF0, 3);
        // About 0.36. Dropping the F90 term leaves F0, 0.04.
        expect(fresnelGrazing, `at a grazing angle, the dielectric's reflection rises toward F90: ${message}`).toBeGreaterThan(expectedGrazing * 0.98);
        expect(fresnelGrazing, `at a grazing angle, the dielectric's reflection rises toward F90: ${message}`).toBeLessThan(expectedGrazing * 1.02);
    });

    test(`PBR rect area light reflection is tinted by the light's specular color once (${engineName})`, async ({ page }) => {
        await preparePageAsync(page, engineName);
        const lightSpecular: [number, number, number] = [1, 0.5, 0.25];
        const dielectric = { metallic: 0, albedo: [0, 0, 0] as [number, number, number] };
        const [whiteHeadOn, coloredHeadOn, whiteGrazing, coloredGrazing] = await renderCasesAsync(page, [
            { name: "white light, head-on", ...dielectric, ndotv: 1 },
            { name: "colored light, head-on", ...dielectric, ndotv: 1, lightSpecular },
            { name: "white light, grazing", ...dielectric, ndotv: 0.2 },
            { name: "colored light, grazing", ...dielectric, ndotv: 0.2, lightSpecular },
        ]);
        const message = JSON.stringify({ whiteHeadOn, coloredHeadOn, whiteGrazing, coloredGrazing });

        // The light's color scales the reflection, the same at every angle; it doesn't change the Fresnel.
        expect(whiteHeadOn[0], message).toBeGreaterThan(0.001);
        for (let channel = 0; channel < 3; channel++) {
            const tintHeadOn = coloredHeadOn[channel] / whiteHeadOn[channel];
            const tintGrazing = coloredGrazing[channel] / whiteGrazing[channel];
            expect(tintHeadOn, `channel ${channel} head-on: ${message}`).toBeCloseTo(lightSpecular[channel], 2);
            expect(tintGrazing, `channel ${channel} at a grazing angle: ${message}`).toBeCloseTo(lightSpecular[channel], 2);
        }
    });

    test(`PBR rect area light reflection of an OpenPBR conductor model metal follows F82 at grazing angles (${engineName})`, async ({ page }) => {
        await preparePageAsync(page, engineName);
        // With the OpenPBR conductor model, PBRMaterial holds the metal's F82 edge tint where the glTF model holds F90. A
        // white light at a grazing angle must give the F82 reflection OpenPBRMaterial gives for the same metal, not a
        // Schlick reflection that rises toward the edge tint.
        const metal = { metallic: 1, albedo: [0.95, 0.6, 0.3] as [number, number, number], edgeTint: [0.2, 0.5, 1] as [number, number, number], ndotv: 0.2 };
        const [pbr, openpbr] = await renderCasesAsync(page, [
            { name: "PBRMaterial, OpenPBR conductor model, tinted metal, grazing", ...metal },
            { name: "OpenPBRMaterial, tinted metal, grazing", ...metal, openpbr: true },
        ]);
        const message = JSON.stringify({ pbr, openpbr });

        expect(openpbr[0], message).toBeGreaterThan(0.1);
        for (let channel = 0; channel < 3; channel++) {
            // Treating the edge tint as F90 makes the red channel about 2.9 times and the green channel about 1.5 times as bright.
            expect(pbr[channel] / openpbr[channel], `channel ${channel} follows F82: ${message}`).toBeCloseTo(1, 2);
        }
    });
}
