import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBR materials wait for a blue noise texture from the asset host; these tests don't sample it, so serve a local pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long each step may take, such as compiling the shaders, loading the LTC table or logging its failure, before the
// test fails.
const StepTimeoutMs = 10000;

// How long the second scene may take to log a failed LTC table load and then become ready. The load is retried before it
// fails, which takes a few seconds.
const FailedLoadTimeoutMs = 30000;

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
 * straight back to the camera, with its LTC table answered at once, which compiles the shader. The scene also has a
 * diffuse plane, lit by the same light and rendered to a second target, to show that the light reaches the planes when
 * the specular highlight is missing. Then creates the same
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

                // A white dielectric lit by the same light, whose diffuse lighting doesn't sample the LTC tables.
                const diffusePlane = plane.clone("diffuse plane");
                if (materialKind === "PBRMaterial") {
                    const material = new BABYLON.PBRMaterial(`diffuse ${materialKind}`, scene);
                    material.albedoColor = BABYLON.Color3.White();
                    material.metallic = 0;
                    material.roughness = 1;
                    diffusePlane.material = material;
                } else {
                    const material = new BABYLON.OpenPBRMaterial(`diffuse ${materialKind}`, scene);
                    material.baseColor = BABYLON.Color3.White();
                    material.baseMetalness = 0;
                    material.specularRoughness = 1;
                    diffusePlane.material = material;
                }

                const createTarget = (name: string, mesh: typeof plane, clearColor?: InstanceType<typeof BABYLON.Color4>) => {
                    const target = new BABYLON.RenderTargetTexture(name, size, scene);
                    target.activeCamera = camera;
                    target.renderList = [mesh];
                    if (clearColor) {
                        target.clearColor = clearColor;
                    }
                    return target;
                };
                // Clear the metallic target to blue, so that a plane that isn't drawn fails both the highlight check and the check for no
                // highlight, which a black metal passes. The diffuse plane is lit either way, so its target keeps the black clear color.
                const metalTarget = createTarget("target", plane, new BABYLON.Color4(0, 0, 1, 1));
                return { scene, plane, target: metalTarget, diffuseTarget: createTarget("diffuse target", diffusePlane) };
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
 * pixels of its first ready frame. If the table fails to load, first waits for the error, and then also for
 * scene.whenReadyAsync to settle.
 * @param page a page on which startCaseAsync ran
 * @param materialKind the material the planes render with, for the failure messages
 * @param ltcLoad how the LTC table of the second scene loads
 * @returns the center pixels of the first ready frame of the metallic and the diffuse plane, and whether the failure was logged
 */
async function finishCaseAsync(page: Page, materialKind: MaterialKind, ltcLoad: LTCLoad): Promise<{ pixel: number[]; diffusePixel: number[]; errorLogged: boolean }> {
    return await page.evaluate(
        async ({ caseName, ltcLoad, timeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            type Target = InstanceType<typeof BABYLON.RenderTargetTexture>;
            const { scene, target, diffuseTarget } = (window as unknown as { ltcCase: { scene: InstanceType<typeof BABYLON.Scene>; target: Target; diffuseTarget: Target } })
                .ltcCase;
            const renderCenterAsync = async (target: Target) => {
                target.render();
                const pixel = new Uint8Array(4);
                await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                return Array.from(pixel);
            };
            const nextFrameAsync = async () => await new Promise((resolve) => setTimeout(resolve, 16));
            const hasError = () => BABYLON.Logger.LogCache.includes("LTC");

            const deadline = performance.now() + timeoutMs;
            if (ltcLoad === "failed") {
                while (!hasError()) {
                    if (performance.now() > deadline) {
                        throw new Error(`${caseName}: the failed LTC table load was not logged within ${timeoutMs} ms`);
                    }
                    await nextFrameAsync();
                }
            }
            while (!target.isReadyForRendering() || !diffuseTarget.isReadyForRendering()) {
                if (performance.now() > deadline) {
                    throw new Error(`${caseName}: the second scene did not become ready within ${timeoutMs} ms of its LTC table`);
                }
                await nextFrameAsync();
            }
            const pixel = await renderCenterAsync(target);
            const diffusePixel = await renderCenterAsync(diffuseTarget);
            if (ltcLoad === "failed") {
                // The failure is terminal, so the scene settles too.
                let timeout: ReturnType<typeof setTimeout> | undefined;
                const remainingMs = Math.max(deadline - performance.now(), 0);
                await Promise.race([
                    scene.whenReadyAsync(),
                    new Promise(
                        (_, reject) => (timeout = setTimeout(() => reject(new Error(`${caseName}: scene.whenReadyAsync did not settle within ${timeoutMs} ms`)), remainingMs))
                    ),
                ]);
                clearTimeout(timeout);
            }
            scene.dispose();
            return { pixel, diffusePixel, errorLogged: hasError() };
        },
        {
            caseName: `${materialKind} with a ${ltcLoad} LTC table`,
            ltcLoad,
            timeoutMs: ltcLoad === "failed" ? FailedLoadTimeoutMs : StepTimeoutMs,
            size: TargetSize,
        }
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
 * Checks that a pixel shows the diffuse plane lit by the area light.
 * @param pixel the RGBA bytes of the pixel
 * @param message the failure message
 */
function expectDiffuseLit(pixel: number[], message: string): void {
    // The plane reads about 128 whether or not the table loaded, and black when unlit or not drawn.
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
            const { pixel, diffusePixel } = await finishCaseAsync(page, materialKind, "served");
            expectHighlight(pixel, "the first ready frame of the second scene shows the area light highlight");
            expectDiffuseLit(diffusePixel, "the first ready frame of the second scene shows the diffuse plane lit by the area light");
        });

        test(`${materialKind} with a compiled shader becomes ready without area light specular when the rect area light LTC table fails to load (${engineName})`, async ({
            page,
        }) => {
            // The failed load may take most of FailedLoadTimeoutMs, on top of the steps that come before it.
            test.setTimeout(FailedLoadTimeoutMs + 4 * StepTimeoutMs);
            const releaseLTC = await prepareAreaLightPageAsync(page, engineName, "failed");
            const { warmUpPixel, readyBeforeTable } = await startCaseAsync(page, materialKind);
            expectHighlight(warmUpPixel, "the first scene shows the area light highlight");
            expect(readyBeforeTable, "the second scene is not ready while its LTC table is held back").toBe(false);

            releaseLTC();
            const { pixel, diffusePixel, errorLogged } = await finishCaseAsync(page, materialKind, "failed");
            expect(errorLogged, "the failed LTC table load is logged").toBe(true);
            // The stand-in table has zero Fresnel terms, so the area light adds no specular, and the white metal has no diffuse.
            for (let channel = 0; channel < 3; channel++) {
                expect(pixel[channel], `the first ready frame after the failure shows no area light highlight: ${JSON.stringify(pixel)}`).toBeLessThan(8);
            }
            // The diffuse term doesn't sample the table, so the area light still lights the diffuse plane.
            expectDiffuseLit(diffusePixel, "the first ready frame after the failure shows the diffuse plane lit by the area light");
        });
    }
}
