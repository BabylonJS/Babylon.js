import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders and load its textures before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target the cases render to.
const TargetSize = 16;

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
 * A material setup to render under the rect area light.
 */
export interface ICoatCase {
    /** Names the case in failure messages. */
    name: string;
    /** The base color, as linear RGB. */
    baseColor: [number, number, number];
    /** The coat weight. */
    coatWeight: number;
    /** The coat color, as linear RGB. Defaults to white. */
    coatColor?: [number, number, number];
}

/**
 * What a case rendered.
 */
export interface ICoatCaseResult {
    /** The RGBA bytes read at each requested pixel, in order. */
    pixels: number[][];
    /** Whether the shader the case rendered with had specular lighting enabled. */
    specularTerm: boolean;
}

/**
 * Loads Babylon.js in the page with the asset requests these tests make served locally, and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
export async function prepareCoatAreaLightPageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    // Serve fixed LTC data, so the results don't depend on the asset host being reachable.
    const ltcTable = createLTCTable();
    await page.route("**/areaLightsLTC.bin", async (route) => await route.fulfill({ contentType: "application/octet-stream", body: ltcTable }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
}

/**
 * Renders each case on an OpenPBR plane lit by a rect area light that the center of the plane reflects straight back to
 * the camera, and reads the requested pixels of each.
 * @param page a page prepared by prepareCoatAreaLightPageAsync
 * @param cases the material setups to render, one after another
 * @param pixels the pixels to read, as [x, y] in a TargetSize x TargetSize target
 * @param lightSpecular the specular color of the light
 * @returns what each case rendered, in order
 */
export async function renderCoatCasesAsync(
    page: Page,
    cases: ICoatCase[],
    pixels: [number, number][],
    lightSpecular: [number, number, number] = [1, 1, 1]
): Promise<ICoatCaseResult[]> {
    return await page.evaluate(
        async ({ cases, pixels, lightSpecular, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const scene = new BABYLON.Scene(window.engine!);
            scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 3), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
            // The light emits along -Z from between the camera and the plane, so the center of the plane mirrors it to the camera.
            const light = new BABYLON.RectAreaLight("light", new BABYLON.Vector3(0, 0, 2), 1, 1, scene);
            light.intensity = 3;
            light.specular = BABYLON.Color3.FromArray(lightSpecular);
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
            // Face the plane toward the camera and the light.
            plane.rotation.y = Math.PI;

            const target = new BABYLON.RenderTargetTexture("target", size, scene);
            target.activeCamera = camera;
            target.renderList = [plane];

            const results = [];
            for (const coatCase of cases) {
                const material = new BABYLON.OpenPBRMaterial(coatCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                material.baseColor = BABYLON.Color3.FromArray(coatCase.baseColor);
                // A base without its own specular lobe, so any highlight can only come from the coat.
                material.specularWeight = 0;
                material.coatWeight = coatCase.coatWeight;
                material.coatColor = BABYLON.Color3.FromArray(coatCase.coatColor ?? [1, 1, 1]);
                material.coatRoughness = 0.1;
                plane.material = material;
                // Each render is a new frame, so the material prepares its defines again.
                scene.incrementRenderId();
                const deadline = performance.now() + readyTimeoutMs;
                while (!target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The "${coatCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();
                const casePixels = [];
                for (const [x, y] of pixels) {
                    const pixel = new Uint8Array(4);
                    await target.readPixels(0, 0, pixel, true, false, x, y, 1, 1);
                    casePixels.push(Array.from(pixel));
                }
                // Read the effect the target's render pass drew with. By now the engine is back on the main pass, whose
                // slot this plane never rendered in.
                const effect = plane.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect;
                if (!effect) {
                    throw new Error(`The "${coatCase.name}" case has no effect for the render target's pass ${target.renderPassId}`);
                }
                const specularTerm = effect.defines.includes("#define SPECULARTERM");
                material.dispose();
                results.push({ pixels: casePixels, specularTerm });
            }
            return results;
        },
        { cases, pixels, lightSpecular, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Registers the OpenPBR coat tests under a rect area light.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRCoatAreaLightTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR coat reflects a rect area light (${engineName})`, async ({ page }) => {
        await prepareCoatAreaLightPageAsync(page, engineName);
        // A dim base, once without a coat and once with a full coat over it.
        const baseColor: [number, number, number] = [0.1, 0.1, 0.1];
        const [uncoated, coated] = await renderCoatCasesAsync(
            page,
            [
                { name: "uncoated", baseColor, coatWeight: 0 },
                { name: "coated", baseColor, coatWeight: 1 },
            ],
            [[TargetSize / 2, TargetSize / 2]]
        );
        const pixels = { uncoated: uncoated.pixels[0], coated: coated.pixels[0] };

        // The light's white specular color enables specular lighting. This also checks that specularTerm reads the shader
        // the target rendered with, so the diffuse-only test can rely on it.
        expect(uncoated.specularTerm, "the light's white specular color enables specular lighting").toBe(true);
        expect(coated.specularTerm, "the light's white specular color enables specular lighting").toBe(true);
        // The base must be lit but not saturated, so the comparison below measures the coat.
        expect(pixels.uncoated[0], JSON.stringify(pixels)).toBeGreaterThan(0);
        expect(pixels.coated[0], JSON.stringify(pixels)).toBeLessThan(255);
        // The coat darkens the base it covers, so without its highlight the coated plane would be darker, not brighter.
        for (let channel = 0; channel < 3; channel++) {
            expect(pixels.coated[channel], `the coat adds its area-light highlight: ${JSON.stringify(pixels)}`).toBeGreaterThan(pixels.uncoated[channel] + 32);
        }
    });

    test(`OpenPBR compiles and lights the base without specular lighting under a rect area light (${engineName})`, async ({ page }) => {
        await prepareCoatAreaLightPageAsync(page, engineName);
        // A light with a black specular color keeps the area-light defines but drops SPECULARTERM. The shader must still
        // compile, and the base must still receive the diffuse lighting.
        const [coated] = await renderCoatCasesAsync(
            page,
            [{ name: "coated, black light specular", baseColor: [0.5, 0.5, 0.5], coatWeight: 1 }],
            [[TargetSize / 2, TargetSize / 2]],
            [0, 0, 0]
        );

        expect(coated.specularTerm, "the light's black specular color disables specular lighting").toBe(false);
        // With a full light specular color the same uncoated base renders about 93 here, and the clear coat passes most of it.
        for (let channel = 0; channel < 3; channel++) {
            expect(coated.pixels[0][channel], `the base keeps its diffuse lighting: ${JSON.stringify(coated.pixels)}`).toBeGreaterThan(48);
        }
    });

    test(`OpenPBR coat darkens the base for a head-on rect area light (${engineName})`, async ({ page }) => {
        await prepareCoatAreaLightPageAsync(page, engineName);
        const baseColor: [number, number, number] = [0.9, 0.9, 0.9];
        const coatColor = 0.5;
        // The center reflects the light to the camera. The side pixel faces the light at about 27 degrees, and its
        // reflection misses the light, so the coat adds little highlight there and mostly darkens the base.
        const center: [number, number] = [TargetSize / 2, TargetSize / 2];
        const side: [number, number] = [TargetSize - 2, TargetSize / 2];
        const [uncoated, coated] = await renderCoatCasesAsync(
            page,
            [
                { name: "uncoated", baseColor, coatWeight: 0 },
                { name: "coated, gray coat color", baseColor, coatWeight: 1, coatColor: [coatColor, coatColor, coatColor] },
            ],
            [center, side]
        );
        const toLinear = (pixel: number[]) => (pixel[0] / 255) ** 2.2;
        const values = {
            uncoatedCenter: toLinear(uncoated.pixels[0]),
            uncoatedSide: toLinear(uncoated.pixels[1]),
            coatedCenter: toLinear(coated.pixels[0]),
            coatedSide: toLinear(coated.pixels[1]),
        };
        const darkening = values.coatedSide / values.uncoatedSide;
        const highlight = values.coatedCenter - values.uncoatedCenter * darkening;
        const message = JSON.stringify({ uncoated: uncoated.pixels, coated: coated.pixels, darkening, highlight });

        // The base must be lit but not saturated, so the comparisons below measure the coat.
        expect(uncoated.pixels[1][0], message).toBeGreaterThan(32);
        expect(coated.pixels[0][0], message).toBeLessThan(255);
        // Near normal incidence, with a coat IOR of 1.5 (F0 = 0.04), the coat passes coat_color, times the transmission
        // (1 - F0) / (1 + F0) of its darkening, times the 1 - F0 its reflection leaves: about 0.5 * 0.92 * 0.96 = 0.44.
        // Treating the light as grazing would give about 0.15.
        expect(darkening, `the coat darkens the base as for a head-on light: ${message}`).toBeGreaterThan(0.36);
        expect(darkening, `the coat darkens the base as for a head-on light: ${message}`).toBeLessThan(0.52);
        // On top of the darkened base, the center still gets the coat's highlight.
        expect(highlight, `the coat adds its area-light highlight: ${message}`).toBeGreaterThan(0.05);
    });
}
