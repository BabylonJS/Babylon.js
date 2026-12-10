import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each step may take, such as compiling the shaders, loading the LTC table or logging its failure, before the
// test fails.
const StepTimeoutMs = 10000;

// How many readiness checks, one per frame, the material must fail after its LTC table failed to load.
const FailedLoadChecks = 10;

// Size of the square render target the scenes render to.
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
 * The table has 64x64 texels, each holding 8 half floats: the inverse LTC matrix terms (m11, m13, m31, m33), then the
 * two Fresnel moments and two unused values. Each texel describes a lobe around the normal, the inverse matrix
 * diag(1, 1, roughness^2), with Fresnel moments 1 and 0.
 * @returns the table bytes
 */
function createLTCTable(): Buffer {
    const size = 64;
    const table = new Uint16Array(size * size * 8);
    for (let v = 0; v < size; v++) {
        for (let u = 0; u < size; u++) {
            const roughness = u / (size - 1);
            const texel = (v * size + u) * 8;
            table[texel] = toHalfFloatBits(1);
            table[texel + 3] = toHalfFloatBits(Math.max(roughness * roughness, 0.001));
            table[texel + 4] = toHalfFloatBits(1);
        }
    }
    return Buffer.from(table.buffer);
}

/** The material a case renders with. */
type MaterialKind = "PBRMaterial" | "OpenPBRMaterial";

/** How the held back LTC table of the second scene loads once released: fully, or not at all. */
type LTCLoad = "served" | "failed";

/**
 * Loads Babylon.js in the page and creates the engine. Each scene with an area light requests the LTC table once: the
 * first request is answered at once, and the later ones are held back until the test releases them.
 * @param page the page to prepare
 * @param engineName the engine to create
 * @param ltcLoad how the held back LTC table requests are answered once released
 * @returns a function that releases the held back LTC table requests
 */
async function prepareAreaLightPageAsync(page: Page, engineName: "webgl2" | "webgpu", ltcLoad: LTCLoad): Promise<() => void> {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    const ltcTable = createLTCTable();
    let ltcRequests = 0;
    let releaseLTC!: () => void;
    const ltcReleased = new Promise<void>((resolve) => (releaseLTC = resolve));
    await page.route("**/areaLightsLTC.bin", async (route) => {
        if (ltcRequests++ > 0) {
            await ltcReleased;
            if (ltcLoad === "failed") {
                await route.abort();
                return;
            }
        }
        await route.fulfill({ contentType: "application/octet-stream", body: ltcTable });
    });
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build without the fix would fail the checks below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.39.0");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
    return releaseLTC;
}

/**
 * Renders a first scene with a metallic plane lit only by a rect area light that the center of the plane reflects
 * straight back to the camera, with its LTC table answered at once, which compiles the shader. Then creates the same
 * second scene, which creates its own LTC textures and requests its own table, held back. Checks the second scene
 * until the effect its material asks for is ready, which for a shader compiled before is at once.
 * @param page a page prepared by prepareAreaLightPageAsync
 * @param materialKind the material to render the planes with
 * @returns the center pixel of the first scene, and whether the second scene reported ready before its LTC table arrived
 */
async function startCaseAsync(page: Page, materialKind: MaterialKind): Promise<{ warmUpPixel: number[]; readyBeforeTable: boolean }> {
    return await page.evaluate(
        async ({ materialKind, stepTimeoutMs, size }) => {
            const BABYLON = window.BABYLON;

            const createScene = () => {
                const scene = new BABYLON.Scene(window.engine!);
                scene.clearColor = new BABYLON.Color4(0, 0, 0, 1);
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, 3), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                // The light emits along -Z from between the camera and the plane, so the center of the plane mirrors it to the camera.
                const light = new BABYLON.RectAreaLight("light", new BABYLON.Vector3(0, 0, 2), 1, 1, scene);
                light.intensity = 3;
                const plane = BABYLON.MeshBuilder.CreatePlane("plane", { size: 4 }, scene);
                // Face the plane toward the camera and the light.
                plane.rotation.y = Math.PI;

                // A white metal has no diffuse lighting, so all the light it reflects comes through the LTC tables.
                if (materialKind === "PBRMaterial") {
                    const material = new BABYLON.PBRMaterial(materialKind, scene);
                    material.albedoColor = BABYLON.Color3.White();
                    material.metallic = 1;
                    material.roughness = 0.2;
                    plane.material = material;
                } else {
                    const material = new BABYLON.OpenPBRMaterial(materialKind, scene);
                    material.baseColor = BABYLON.Color3.White();
                    material.baseMetalness = 1;
                    material.specularRoughness = 0.2;
                    plane.material = material;
                }

                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [plane];
                return { scene, plane, target };
            };

            const first = createScene();
            const deadline = performance.now() + stepTimeoutMs;
            while (!first.target.isReadyForRendering()) {
                if (performance.now() > deadline) {
                    throw new Error(`The first ${materialKind} scene did not become ready within ${stepTimeoutMs} ms`);
                }
                await new Promise((resolve) => setTimeout(resolve, 16));
            }
            first.target.render();
            const warmUpPixel = new Uint8Array(4);
            await first.target.readPixels(0, 0, warmUpPixel, true, false, size / 2, size / 2, 1, 1);
            first.scene.dispose();

            const second = createScene();
            (window as unknown as { ltcCase: typeof second }).ltcCase = second;
            // Stop at the first check that reports ready, or once the effect for the target's render pass is ready.
            let readyBeforeTable = false;
            for (;;) {
                readyBeforeTable = second.target.isReadyForRendering();
                if (readyBeforeTable || second.plane.subMeshes[0]._getDrawWrapper(second.target.renderPassId)?.effect?.isReady()) {
                    break;
                }
                if (performance.now() > deadline) {
                    throw new Error(`The effect of the second ${materialKind} scene was not ready within ${stepTimeoutMs} ms`);
                }
                await new Promise((resolve) => setTimeout(resolve, 16));
            }
            return { warmUpPixel: Array.from(warmUpPixel), readyBeforeTable };
        },
        { materialKind, stepTimeoutMs: StepTimeoutMs, size: TargetSize }
    );
}

/**
 * After the LTC table of the second scene is released, waits for the second scene to become ready and reads the center
 * pixel of its first ready frame, or, if the table fails to load, waits for the error and checks the scene for a few
 * frames.
 * @param page a page on which startCaseAsync ran
 * @param ltcLoad how the LTC table of the second scene loads
 * @returns the center pixel of the first ready frame, if any, and whether the failure was logged
 */
async function finishCaseAsync(page: Page, ltcLoad: LTCLoad): Promise<{ pixel: number[] | null; errorLogged: boolean }> {
    return await page.evaluate(
        async ({ ltcLoad, stepTimeoutMs, failedLoadChecks, size }) => {
            const BABYLON = window.BABYLON;
            const { scene, target } = (window as unknown as { ltcCase: { scene: InstanceType<typeof BABYLON.Scene>; target: InstanceType<typeof BABYLON.RenderTargetTexture> } })
                .ltcCase;
            const renderCenterAsync = async () => {
                target.render();
                const pixel = new Uint8Array(4);
                await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                return Array.from(pixel);
            };
            const nextFrameAsync = async () => await new Promise((resolve) => setTimeout(resolve, 16));
            const hasError = () => BABYLON.Logger.LogCache.includes("LTC");

            let pixel: number[] | null = null;
            const deadline = performance.now() + stepTimeoutMs;
            if (ltcLoad === "served") {
                while (!target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The second scene did not become ready within ${stepTimeoutMs} ms of its LTC table`);
                    }
                    await nextFrameAsync();
                }
                pixel = await renderCenterAsync();
            } else {
                while (!hasError() && performance.now() < deadline) {
                    await nextFrameAsync();
                }
                // Render the first frame the material reports ready, if any.
                for (let check = 0; check < failedLoadChecks && !pixel; check++) {
                    scene.incrementRenderId();
                    if (target.isReadyForRendering()) {
                        pixel = await renderCenterAsync();
                    }
                    await nextFrameAsync();
                }
            }
            scene.dispose();
            return { pixel, errorLogged: hasError() };
        },
        { ltcLoad, stepTimeoutMs: StepTimeoutMs, failedLoadChecks: FailedLoadChecks, size: TargetSize }
    );
}

/**
 * Checks that a pixel shows the area light highlight.
 * @param pixel the RGBA bytes of the pixel
 * @param message the failure message
 */
function expectHighlight(pixel: number[], message: string): void {
    // Without the LTC table, the LTC textures hold zeros and the highlight is black.
    for (let channel = 0; channel < 3; channel++) {
        expect(pixel[channel], `${message}: ${JSON.stringify(pixel)}`).toBeGreaterThan(64);
    }
}

/**
 * Registers the tests of the readiness of materials lit by a rect area light while its LTC table loads.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateAreaLightLTCReadyTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    for (const materialKind of ["PBRMaterial", "OpenPBRMaterial"] as const) {
        test(`${materialKind} with a compiled shader waits for a late rect area light LTC table (${engineName})`, async ({ page }) => {
            const releaseLTC = await prepareAreaLightPageAsync(page, engineName, "served");
            const { warmUpPixel, readyBeforeTable } = await startCaseAsync(page, materialKind);
            expectHighlight(warmUpPixel, "the first scene shows the area light highlight");
            expect(readyBeforeTable, "the second scene is not ready while its LTC table is held back").toBe(false);

            releaseLTC();
            const { pixel } = await finishCaseAsync(page, "served");
            expectHighlight(pixel!, "the first ready frame of the second scene shows the area light highlight");
        });

        test(`${materialKind} with a compiled shader is not ready when the rect area light LTC table fails to load (${engineName})`, async ({ page }) => {
            const releaseLTC = await prepareAreaLightPageAsync(page, engineName, "failed");
            const { warmUpPixel, readyBeforeTable } = await startCaseAsync(page, materialKind);
            expectHighlight(warmUpPixel, "the first scene shows the area light highlight");
            expect(readyBeforeTable, "the second scene is not ready while its LTC table is held back").toBe(false);

            releaseLTC();
            const { pixel, errorLogged } = await finishCaseAsync(page, "failed");
            expect(errorLogged, "the failed LTC table load is logged").toBe(true);
            expect(pixel, "the material never reports ready without the LTC table, so no frame renders it black").toBeNull();
        });
    }
}
