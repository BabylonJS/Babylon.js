import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// How long the IBL shadows may take to become ready, including the failed blue noise load, before the test fails.
const ReadyTimeoutMs = 20000;

/**
 * What the scene rendered: the accumulated shadows on each side of the sphere, the blue noise texture traced with, and
 * whether the engine can render IBL shadows at all.
 */
type ShadowResult = { shadowSide: number; litSide: number; noiseName: string; warningLogged: boolean; shadowsSupported: boolean };

/**
 * Loads Babylon.js in the page and creates the engine.
 * @param page the page, with its blue noise requests routed
 * @param engineName the engine to create
 */
async function preparePageAsync(page: Page, engineName: "webgl2" | "webgpu"): Promise<void> {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build without the fix would fail the checks below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.waitForFunction(() => !!window.BABYLON?.IblShadowsRenderPipeline);
    await page.evaluate(evaluateInitEngine, { engineName });
}

/**
 * Renders a sphere on a ground with IBL shadows, lit by an environment whose +X face alone is bright, so that the sphere
 * casts its shadow toward -X, and reads the accumulated shadows on the ground on each side of the sphere.
 * @param page the page, with the engine created
 * @param useFallbackImage whether the engine loads its fallback image in place of a texture that fails to load
 * @returns what the scene rendered
 */
async function renderIblShadowsAsync(page: Page, useFallbackImage: boolean): Promise<ShadowResult> {
    return await page.evaluate(
        async ({ useFallbackImage, timeoutMs }) => {
            const BABYLON = window.BABYLON;
            BABYLON.Tools.UseFallbackTexture = useFallbackImage;
            BABYLON.Logger.ClearLogCache();
            const scene = new BABYLON.Scene(window.engine!);
            // Looking straight down: world x runs along the middle row of the view.
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 8, -0.01), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
            const size = 16;
            const face = (value: number) => {
                const data = new Uint8Array(size * size * 4);
                for (let i = 0; i < size * size; i++) {
                    data.set([value, value, value, 255], i * 4);
                }
                return data;
            };
            scene.environmentTexture = new BABYLON.RawCubeTexture(
                scene,
                [face(255), face(5), face(5), face(5), face(5), face(5)],
                size,
                BABYLON.Constants.TEXTUREFORMAT_RGBA,
                BABYLON.Constants.TEXTURETYPE_UNSIGNED_BYTE,
                false
            );
            const ground = BABYLON.MeshBuilder.CreateGround("ground", { width: 8, height: 8 }, scene);
            const groundMaterial = new BABYLON.StandardMaterial("ground", scene);
            ground.material = groundMaterial;
            const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 1.5 }, scene);
            sphere.position.y = 0.75;
            sphere.material = new BABYLON.StandardMaterial("sphere", scene);
            const pipeline = new BABYLON.IblShadowsRenderPipeline("ibl", scene, { resolutionExp: 6, sampleDirections: 4, shadowRemanence: 0.5 }, [camera]);
            pipeline.addShadowCastingMesh([ground, sphere]);
            pipeline.addShadowReceivingMaterial(groundMaterial);
            pipeline.updateSceneBounds();
            pipeline.updateVoxelization();
            const nextFrameAsync = async () => {
                scene.render();
                await new Promise((resolve) => setTimeout(resolve, 16));
            };
            const deadline = performance.now() + timeoutMs;
            while (!pipeline.isReady()) {
                if (performance.now() > deadline) {
                    const name = pipeline._getNoiseTexture().name;
                    scene.dispose();
                    throw new Error(`The IBL shadows were not ready within ${timeoutMs} ms (blue noise texture: "${name}")`);
                }
                await nextFrameAsync();
            }
            // Let the shadows accumulate.
            for (let frame = 0; frame < 60; frame++) {
                await nextFrameAsync();
            }
            const accumulated = pipeline._getAccumulatedTexture();
            const { width, height } = accumulated.getSize();
            const pixels = await accumulated.readPixels();
            if (!pixels) {
                throw new Error("The accumulated shadows could not be read");
            }
            // The shadow factor at a point of the ground on the line z = 0, which projects to the middle row either way up.
            const shadowAt = (x: number) => {
                const projected = BABYLON.Vector3.Project(
                    new BABYLON.Vector3(x, 0, 0),
                    BABYLON.Matrix.Identity(),
                    scene.getTransformMatrix(),
                    new BABYLON.Viewport(0, 0, width, height)
                );
                const index = (Math.round(projected.y) * width + Math.round(projected.x)) * 4;
                if (pixels instanceof Float32Array) {
                    return pixels[index];
                }
                if (pixels instanceof Uint16Array) {
                    return BABYLON.FromHalfFloat(pixels[index]);
                }
                return (pixels as Uint8Array)[index] / 255;
            };
            const result = {
                shadowSide: shadowAt(-1.6),
                litSide: shadowAt(1.6),
                noiseName: pipeline._getNoiseTexture().name,
                warningLogged: BABYLON.Logger.LogCache.includes("blue noise"),
                // On WebGPU, the voxel grid is an r8unorm storage texture, which needs the texture-formats-tier1 feature.
                shadowsSupported:
                    !window.engine!.isWebGPU || !!(window.engine as unknown as { _deviceEnabledExtensions?: string[] })._deviceEnabledExtensions?.includes("texture-formats-tier1"),
            };
            scene.dispose();
            return result;
        },
        { useFallbackImage, timeoutMs: ReadyTimeoutMs }
    );
}

/**
 * Checks that the ground is in the sphere's shadow on the -X side and lit on the +X side, where the engine can render IBL
 * shadows.
 * @param result what the scene rendered
 */
function expectShadows(result: ShadowResult): void {
    const message = JSON.stringify(result);
    if (!result.shadowsSupported) {
        test.info().annotations.push({ type: "skipped check", description: "This WebGPU device lacks texture-formats-tier1, which the voxel grid of IBL shadows needs" });
        return;
    }
    expect(result.litSide, `the +X side of the ground is lit: ${message}`).toBeGreaterThan(0.85);
    expect(result.shadowSide, `the -X side of the ground is in shadow: ${message}`).toBeLessThan(0.75);
}

/**
 * Registers the tests of IBL shadows whose blue noise texture fails to load.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateIblShadowsBlueNoiseTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    // What the engine loads in place of a texture that fails to load: its fallback image by default, or nothing, as after a
    // content security policy blocked an image (Babylon then turns the fallback image off) or when an application turns it off.
    for (const engineFallback of ["no fallback image", "fallback image"] as const) {
        test(`IBL shadows render with generated blue noise when the blue noise texture fails to load, with the engine's ${engineFallback} (${engineName})`, async ({ page }) => {
            test.setTimeout(ReadyTimeoutMs + 60000);
            let noiseRequests = 0;
            await page.route("**/blue_noise_rgb.png", async (route) => {
                noiseRequests++;
                await route.fulfill({ status: 404, contentType: "text/plain", body: "Not found" });
            });
            await preparePageAsync(page, engineName);
            const result = await renderIblShadowsAsync(page, engineFallback === "fallback image");
            const message = JSON.stringify(result);
            expect(result.noiseName, `the shadows trace with generated blue noise: ${message}`).toBe("GeneratedBlueNoise");
            expect(result.warningLogged, `the failed blue noise load is logged: ${message}`).toBe(true);
            expect(noiseRequests, `the blue noise is requested once: ${message}`).toBe(1);
            expectShadows(result);
        });
    }
}
