import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each case may take to compile its shaders before the test fails.
const ReadyTimeoutMs = 10000;

// Size of the square render target the cases render to.
const TargetSize = 16;

// The emission every case renders: emission_color * emission_luminance, in linear RGB.
const Emission = 0.8;

// The coat IOR of every case. Its normal-incidence Fresnel reflectance is F0 = ((1.5 - 1) / (1.5 + 1))^2 = 0.04.
const CoatIor = 1.5;

// The clear color, which no case can render, so a plane that isn't drawn fails every check.
const ClearColor: [number, number, number] = [1, 0, 1];

// Allowed difference from the expected linear value: two 8-bit steps.
const Tolerance = 2 / 255;

/**
 * An emissive plane setup to render without any light.
 */
interface IEmissionCase {
    /** Names the case in failure messages. */
    name: string;
    /** The coat weight. */
    coatWeight: number;
    /** The coat color, as linear RGB. */
    coatColor: [number, number, number];
    /** The angle in degrees between the plane's normal and the direction to the camera. */
    viewAngleDegrees: number;
}

/**
 * Loads Babylon.js in the page with the blue noise texture served locally, and creates the engine.
 * @param page the page to prepare
 * @param engineName the engine to create
 */
async function prepareEmissionPageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
}

/**
 * Renders each case as an emissive OpenPBR plane with no lights and no environment, so emission is all it shows, and
 * reads the linear color at the center of each.
 * @param page a page prepared by prepareEmissionPageAsync
 * @param cases the material setups to render, one after another
 * @returns the linear RGB read at the center of each case, in order
 */
async function renderEmissionCasesAsync(page: Page, cases: IEmissionCase[]): Promise<number[][]> {
    return await page.evaluate(
        async ({ cases, emission, coatIor, clearColor, readyTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            const scene = new BABYLON.Scene(window.engine!);
            scene.clearColor = new BABYLON.Color4(clearColor[0], clearColor[1], clearColor[2], 1);
            // Leave image processing to a post process that is never attached, so the target receives linear values.
            scene.imageProcessingConfiguration.applyByPostProcess = true;
            // A distant camera with a narrow field of view, so the view direction barely changes across the plane.
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 50), scene);
            camera.fov = 0.02;
            camera.setTarget(BABYLON.Vector3.Zero());
            const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 8 }, scene);

            const target = new BABYLON.RenderTargetTexture("target", size, scene);
            target.activeCamera = camera;
            target.renderList = [plane];

            const results = [];
            for (const emissionCase of cases) {
                // Face the plane toward the camera, then turn it away by the case's view angle.
                plane.rotation.y = Math.PI + (emissionCase.viewAngleDegrees * Math.PI) / 180;
                const material = new BABYLON.OpenPBRMaterial(emissionCase.name, scene);
                // Render with the shader the current inputs require, not the previous one while it compiles.
                material.allowShaderHotSwapping = false;
                material.baseColor = BABYLON.Color3.Black();
                material.emissionColor = new BABYLON.Color3(emission, emission, emission);
                material.emissionLuminance = 1;
                material.coatWeight = emissionCase.coatWeight;
                material.coatColor = BABYLON.Color3.FromArray(emissionCase.coatColor);
                material.coatIor = coatIor;
                plane.material = material;
                // Each render is a new frame, so the material prepares its defines again.
                scene.incrementRenderId();
                const deadline = performance.now() + readyTimeoutMs;
                while (!target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The "${emissionCase.name}" case did not become ready within ${readyTimeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();
                const pixel = new Uint8Array(4);
                const read = await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                if (!read) {
                    throw new Error(`The "${emissionCase.name}" case could not be read back`);
                }
                material.dispose();
                results.push(Array.from(pixel.subarray(0, 3), (value) => value / 255));
            }
            return results;
        },
        { cases, emission: Emission, coatIor: CoatIor, clearColor: ClearColor, readyTimeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Returns the emission OpenPBR expects to leave a coat: lerp(1, coat_color * (1 - F_coat), coat_weight) times the
 * emission, with F_coat the Schlick Fresnel reflectance of the coat for the view angle.
 * @param emissionCase the case to compute the emission of
 * @returns the expected linear RGB
 */
function expectedEmission(emissionCase: IEmissionCase): number[] {
    const f0 = ((CoatIor - 1) / (CoatIor + 1)) ** 2;
    const fresnel = f0 + (1 - f0) * (1 - Math.cos((emissionCase.viewAngleDegrees * Math.PI) / 180)) ** 5;
    return emissionCase.coatColor.map((color) => Emission * (1 - emissionCase.coatWeight + emissionCase.coatWeight * color * (1 - fresnel)));
}

/**
 * Registers the OpenPBR emission under coat tests.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBREmissionUnderCoatTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    test(`OpenPBR coat attenuates the emission beneath it (${engineName})`, async ({ page }) => {
        await prepareEmissionPageAsync(page, engineName);
        const coatColor: [number, number, number] = [0.9, 0.6, 0.3];
        const cases: IEmissionCase[] = [
            // Without a coat the emission leaves unchanged.
            { name: "no coat", coatWeight: 0, coatColor, viewAngleDegrees: 0 },
            // A full coat tints it by coat_color and passes 1 - F0 = 0.96 of it head-on.
            { name: "full coat, head-on", coatWeight: 1, coatColor, viewAngleDegrees: 0 },
            // A half coat mixes the uncoated and coated emission.
            { name: "half coat, head-on", coatWeight: 0.5, coatColor, viewAngleDegrees: 0 },
            // Toward grazing the coat reflects more, here about 25%, and passes less.
            { name: "full coat, 75 degrees", coatWeight: 1, coatColor, viewAngleDegrees: 75 },
        ];
        const results = await renderEmissionCasesAsync(page, cases);

        for (let i = 0; i < cases.length; i++) {
            const expected = expectedEmission(cases[i]);
            const message = `"${cases[i].name}" renders ${JSON.stringify(results[i])}, expected ${JSON.stringify(expected)}`;
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(results[i][channel] - expected[channel]), message).toBeLessThanOrEqual(Tolerance);
            }
        }
    });
}
