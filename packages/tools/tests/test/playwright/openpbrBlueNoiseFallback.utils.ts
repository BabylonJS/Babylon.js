import { expect, test, type Page } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// A local stand-in for the blue noise texture, as the other OpenPBR tests serve: one mid-grey pixel.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

// How long a scene may take to become ready, including the failed blue noise load, before the test fails.
const ReadyTimeoutMs = 20000;

// Size of the square render target the scenes render to.
const TargetSize = 32;

/** What a scene rendered, and with which blue noise texture. */
type RenderResult = { pixel: number[]; noiseName: string; samplesAnisotropy: boolean; warningLogged: boolean };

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
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });
}

/**
 * Renders a light grey sphere with an anisotropic OpenPBR material, lit head-on by a directional light, in a new scene, and
 * reads the center pixel of the first ready frame.
 * @param page the page, with the engine created
 * @param useFallbackImage whether the engine loads its fallback image in place of a texture that fails to load
 * @returns what the scene rendered
 */
async function renderAnisotropicSphereAsync(page: Page, useFallbackImage: boolean): Promise<RenderResult> {
    return await page.evaluate(
        async ({ useFallbackImage, timeoutMs, size }) => {
            const BABYLON = window.BABYLON;
            BABYLON.Tools.UseFallbackTexture = useFallbackImage;
            BABYLON.Logger.ClearLogCache();

            const scene = new BABYLON.Scene(window.engine!);
            const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -3), scene);
            camera.setTarget(BABYLON.Vector3.Zero());
            const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
            light.intensity = 2;
            const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, scene);
            const material = new BABYLON.OpenPBRMaterial("anisotropic", scene);
            material.baseColor = new BABYLON.Color3(0.8, 0.8, 0.8);
            material.specularRoughness = 0.5;
            material.specularRoughnessAnisotropy = 0.8;
            sphere.material = material;

            const target = new BABYLON.RenderTargetTexture("target", size, scene);
            target.activeCamera = camera;
            target.renderList = [sphere];
            // A sphere that isn't drawn leaves this blue, which fails the checks of the pixel.
            target.clearColor = new BABYLON.Color4(0, 0, 1, 1);

            const noiseName = () =>
                (BABYLON.OpenPBRMaterial as unknown as { _noiseTextures: Record<number, { name: string } | undefined> })._noiseTextures[scene.uniqueId]?.name ?? "";
            const deadline = performance.now() + timeoutMs;
            while (!target.isReadyForRendering()) {
                if (performance.now() > deadline) {
                    const name = noiseName();
                    scene.dispose();
                    throw new Error(`The anisotropic OpenPBR material was not ready within ${timeoutMs} ms (blue noise texture: ${name})`);
                }
                await new Promise((resolve) => setTimeout(resolve, 16));
            }
            target.render();
            const pixel = new Uint8Array(4);
            await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);

            const effect = sphere.subMeshes[0]._getDrawWrapper(target.renderPassId)?.effect;
            const result = {
                pixel: Array.from(pixel),
                noiseName: noiseName(),
                samplesAnisotropy: !!effect?.defines.split("\n").includes("#define ANISOTROPIC"),
                warningLogged: BABYLON.Logger.LogCache.includes("blue noise"),
            };
            // Disposing the scene releases its blue noise texture, so the next scene requests it again.
            scene.dispose();
            return result;
        },
        { useFallbackImage, timeoutMs: ReadyTimeoutMs, size: TargetSize }
    );
}

/**
 * Registers the tests of an anisotropic OpenPBR material whose blue noise texture fails to load.
 * @param engineName the engine to run the tests with ("webgl2" or "webgpu")
 */
export function evaluateOpenPBRBlueNoiseFallbackTests(engineName: "webgl2" | "webgpu") {
    test.afterEach(async ({ page }) => {
        await page.evaluate(evaluateDisposeEngine);
    });

    // What the engine loads in place of a texture that fails to load: its fallback image by default, or nothing, as after a
    // content security policy blocked an image (Babylon then turns the fallback image off) or when an application turns it off.
    for (const engineFallback of ["no fallback image", "fallback image"] as const) {
        test(`OpenPBR with anisotropy renders with generated blue noise when the blue noise texture fails to load, with the engine's ${engineFallback} (${engineName})`, async ({
            page,
        }) => {
            test.setTimeout(2 * ReadyTimeoutMs + 30000);
            // The first scene gets a 404, and the second the local stand-in. In this order, the browser can't serve the second
            // request from its cache.
            let failNoise = true;
            await page.route("**/blue_noise_rgb.png", async (route) => {
                if (failNoise) {
                    await route.fulfill({ status: 404, contentType: "text/plain", body: "Not found" });
                } else {
                    await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") });
                }
            });
            await preparePageAsync(page, engineName);

            const failed = await renderAnisotropicSphereAsync(page, engineFallback === "fallback image");
            expect(failed.samplesAnisotropy, "the effect samples the blue noise for anisotropy").toBe(true);
            expect(failed.noiseName, "the first scene's blue noise texture is the generated one").toBe("OpenPBRGeneratedBlueNoise");
            expect(failed.warningLogged, "the failed blue noise load is logged").toBe(true);

            failNoise = false;
            const loaded = await renderAnisotropicSphereAsync(page, engineFallback === "fallback image");
            expect(loaded.samplesAnisotropy, "the effect samples the blue noise for anisotropy").toBe(true);
            expect(loaded.noiseName, "the second scene's blue noise texture is the one served").toContain("blue_noise_rgb.png");
            expect(loaded.warningLogged, "the second scene logs no failure").toBe(false);

            const message = `with the blue noise texture: ${JSON.stringify(loaded.pixel)}, after it failed to load: ${JSON.stringify(failed.pixel)}`;
            // The sphere is light grey and lit head-on, so its center reads well above black in every channel, and not the blue
            // clear color.
            for (const pixel of [loaded.pixel, failed.pixel]) {
                for (let channel = 0; channel < 3; channel++) {
                    expect(pixel[channel], `the center of the sphere is lit, ${message}`).toBeGreaterThan(64);
                }
                expect(pixel[2] - pixel[0], `the center of the sphere is drawn over the blue clear color, ${message}`).toBeLessThan(32);
            }
            // The noise only dithers sampling, so the generated noise renders the center as the served texture does.
            for (let channel = 0; channel < 3; channel++) {
                expect(Math.abs(failed.pixel[channel] - loaded.pixel[channel]), `the center of the sphere renders the same, ${message}`).toBeLessThanOrEqual(4);
            }
        });
    }

    test(`OpenPBR with fuzz but no anisotropy renders without requesting the blue noise texture, and with anisotropy once it fails to load (${engineName})`, async ({ page }) => {
        test.setTimeout(3 * ReadyTimeoutMs + 30000);
        let noiseRequests = 0;
        let releaseNoise!: () => void;
        const noiseReleased = new Promise<void>((resolve) => (releaseNoise = resolve));
        await page.route("**/blue_noise_rgb.png", async (route) => {
            noiseRequests++;
            await noiseReleased;
            await route.fulfill({ status: 404, contentType: "text/plain", body: "Not found" });
        });
        try {
            await preparePageAsync(page, engineName);
            const plain = await page.evaluate(
                async ({ timeoutMs, size }) => {
                    const BABYLON = window.BABYLON;
                    const scene = new BABYLON.Scene(window.engine!);
                    const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -3), scene);
                    camera.setTarget(BABYLON.Vector3.Zero());
                    const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                    light.intensity = 2;
                    const createSphere = (name: string, anisotropic: boolean) => {
                        const sphere = BABYLON.MeshBuilder.CreateSphere(name, { diameter: 2, segments: 32 }, scene);
                        const material = new BABYLON.OpenPBRMaterial(name, scene);
                        material.baseColor = new BABYLON.Color3(0.8, 0.8, 0.8);
                        material.specularRoughness = 0.5;
                        // The fuzz layer evaluates analytic fits and doesn't sample the noise; anisotropy does.
                        material.fuzzWeight = 1;
                        material.specularRoughnessAnisotropy = anisotropic ? 0.8 : 0;
                        sphere.material = material;
                        const target = new BABYLON.RenderTargetTexture(name, size, scene);
                        target.activeCamera = camera;
                        target.renderList = [sphere];
                        // A sphere that isn't drawn leaves this blue, which fails the checks of the pixel.
                        target.clearColor = new BABYLON.Color4(0, 0, 1, 1);
                        return { sphere, target };
                    };
                    const renderCenterAsync = async (target: InstanceType<typeof BABYLON.RenderTargetTexture>) => {
                        target.render();
                        const pixel = new Uint8Array(4);
                        await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                        return Array.from(pixel);
                    };
                    (window as unknown as { blueNoiseCase: unknown }).blueNoiseCase = { scene, createSphere, renderCenterAsync };

                    const plain = createSphere("plain", false);
                    const deadline = performance.now() + timeoutMs;
                    while (!scene.isReady() || !plain.target.isReadyForRendering()) {
                        if (performance.now() > deadline) {
                            throw new Error(`The scene with an OpenPBR material without anisotropy was not ready within ${timeoutMs} ms`);
                        }
                        await new Promise((resolve) => setTimeout(resolve, 16));
                    }
                    const effect = plain.sphere.subMeshes[0]._getDrawWrapper(plain.target.renderPassId)?.effect;
                    return { pixel: await renderCenterAsync(plain.target), samplesFuzz: !!effect?.defines.split("\n").includes("#define FUZZ") };
                },
                { timeoutMs: ReadyTimeoutMs, size: TargetSize }
            );
            const plainPixel = plain.pixel;
            expect(plain.samplesFuzz, "the sphere without anisotropy renders its fuzz").toBe(true);
            for (let channel = 0; channel < 3; channel++) {
                expect(plainPixel[channel], `the sphere without anisotropy is lit: ${JSON.stringify(plainPixel)}`).toBeGreaterThan(64);
            }
            expect(plainPixel[2] - plainPixel[0], `the sphere without anisotropy is drawn: ${JSON.stringify(plainPixel)}`).toBeLessThan(32);
            expect(noiseRequests, "a scene with fuzz but no anisotropy doesn't request the blue noise texture").toBe(0);

            // An anisotropic material requests the noise and waits for it: check it until its effect is ready.
            const anisotropicReady = await page.evaluate(async (timeoutMs) => {
                type Case = {
                    createSphere: (
                        name: string,
                        anisotropic: boolean
                    ) => { sphere: InstanceType<typeof window.BABYLON.Mesh>; target: InstanceType<typeof window.BABYLON.RenderTargetTexture> };
                };
                const blueNoiseCase = (window as unknown as { blueNoiseCase: Case & { anisotropic: unknown } }).blueNoiseCase;
                const anisotropic = blueNoiseCase.createSphere("anisotropic", true);
                blueNoiseCase.anisotropic = anisotropic;
                const deadline = performance.now() + timeoutMs;
                for (;;) {
                    const ready = anisotropic.target.isReadyForRendering();
                    if (ready || anisotropic.sphere.subMeshes[0]._getDrawWrapper(anisotropic.target.renderPassId)?.effect?.isReady()) {
                        return ready;
                    }
                    if (performance.now() > deadline) {
                        throw new Error(`The effect of the anisotropic OpenPBR material was not ready within ${timeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
            }, ReadyTimeoutMs);
            expect(anisotropicReady, "the anisotropic material is not ready while the blue noise texture is held back").toBe(false);
            await expect.poll(() => noiseRequests, { message: "the anisotropic material requests the blue noise texture" }).toBe(1);

            releaseNoise();
            const anisotropicPixel = await page.evaluate(async (timeoutMs) => {
                type Target = InstanceType<typeof window.BABYLON.RenderTargetTexture>;
                const { scene, anisotropic, renderCenterAsync } = (
                    window as unknown as {
                        blueNoiseCase: {
                            scene: InstanceType<typeof window.BABYLON.Scene>;
                            anisotropic: { target: Target };
                            renderCenterAsync: (target: Target) => Promise<number[]>;
                        };
                    }
                ).blueNoiseCase;
                const deadline = performance.now() + timeoutMs;
                while (!anisotropic.target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The anisotropic OpenPBR material was not ready within ${timeoutMs} ms of the failed blue noise load`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                const pixel = await renderCenterAsync(anisotropic.target);
                scene.dispose();
                return pixel;
            }, ReadyTimeoutMs);
            for (let channel = 0; channel < 3; channel++) {
                expect(anisotropicPixel[channel], `the anisotropic sphere is lit: ${JSON.stringify(anisotropicPixel)}`).toBeGreaterThan(64);
            }
        } finally {
            releaseNoise();
        }
    });

    test(`OpenPBR with anisotropy loads the blue noise texture through the scene's offline provider (${engineName})`, async ({ page }) => {
        test.setTimeout(ReadyTimeoutMs + 30000);
        let noiseRequests = 0;
        await page.route("**/blue_noise_rgb.png", async (route) => {
            noiseRequests++;
            await route.abort();
        });
        await preparePageAsync(page, engineName);
        const result = await page.evaluate(
            async ({ png, timeoutMs, size }) => {
                const BABYLON = window.BABYLON;
                BABYLON.Logger.ClearLogCache();
                const scene = new BABYLON.Scene(window.engine!);
                // Serves the images of the scene from its offline store, here the local stand-in. WebGL loads images through
                // loadImage, and WebGPU through loadFile, which Babylon uses only with enableSceneOffline.
                const offlineUrls: string[] = [];
                scene.offlineProvider = {
                    enableSceneOffline: true,
                    enableTexturesOffline: true,
                    open: (successCallback: () => void) => successCallback(),
                    loadImage: (url: string, image: HTMLImageElement) => {
                        offlineUrls.push(url);
                        image.src = "data:image/png;base64," + png;
                    },
                    loadFile: (url: string, sceneLoaded: (data: ArrayBuffer) => void) => {
                        offlineUrls.push(url);
                        sceneLoaded(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)).buffer);
                    },
                };
                const camera = new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -3), scene);
                camera.setTarget(BABYLON.Vector3.Zero());
                const light = new BABYLON.DirectionalLight("light", new BABYLON.Vector3(0, 0, 1), scene);
                light.intensity = 2;
                const sphere = BABYLON.MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 32 }, scene);
                const material = new BABYLON.OpenPBRMaterial("anisotropic", scene);
                material.baseColor = new BABYLON.Color3(0.8, 0.8, 0.8);
                material.specularRoughnessAnisotropy = 0.8;
                sphere.material = material;
                const target = new BABYLON.RenderTargetTexture("target", size, scene);
                target.activeCamera = camera;
                target.renderList = [sphere];
                target.clearColor = new BABYLON.Color4(0, 0, 1, 1);
                const deadline = performance.now() + timeoutMs;
                while (!target.isReadyForRendering()) {
                    if (performance.now() > deadline) {
                        throw new Error(`The anisotropic OpenPBR material was not ready within ${timeoutMs} ms`);
                    }
                    await new Promise((resolve) => setTimeout(resolve, 16));
                }
                target.render();
                const pixel = new Uint8Array(4);
                await target.readPixels(0, 0, pixel, true, false, size / 2, size / 2, 1, 1);
                const noise = (BABYLON.OpenPBRMaterial as unknown as { _noiseTextures: Record<number, { name: string } | undefined> })._noiseTextures[scene.uniqueId];
                const result = {
                    pixel: Array.from(pixel),
                    noiseName: noise?.name ?? "",
                    offlineUrls,
                    warningLogged: BABYLON.Logger.LogCache.includes("blue noise"),
                };
                scene.dispose();
                return result;
            },
            { png: BlueNoisePng, timeoutMs: ReadyTimeoutMs, size: TargetSize }
        );
        expect(
            result.offlineUrls.some((url) => url.endsWith("blue_noise_rgb.png")),
            "the offline provider serves the blue noise texture"
        ).toBe(true);
        expect(noiseRequests, "the blue noise texture isn't requested from the network").toBe(0);
        expect(result.noiseName, "the scene's blue noise texture is the one the offline provider served").toContain("blue_noise_rgb.png");
        expect(result.warningLogged, "no failure is logged").toBe(false);
        for (let channel = 0; channel < 3; channel++) {
            expect(result.pixel[channel], `the sphere is lit: ${JSON.stringify(result.pixel)}`).toBeGreaterThan(64);
        }
    });
}
