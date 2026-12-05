import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** A pixel's red, green and blue values, or blue, green and red: WebGPU may read back BGRA. */
type Pixel = [number, number, number];

/** How a floor point in a box's shadow compares with a lit floor point, for one receiving material. */
type ShadowSample = {
    shadowed: number;
    lit: number;
};

/** One shadow configuration, rendered with an OpenPBR floor and with a PBR floor. */
type ShadowCase = {
    name: string;
    openpbr: ShadowSample;
    pbr: ShadowSample;
};

/** Everything the OpenPBR shadow tests read back. */
/** The last version published on the production CDN whose OpenPBRMaterial does not receive shadows. */
export const LastPublishedVersionWithoutOpenPBRShadows = "9.38.1";

export type OpenPBRShadowResults = {
    /** Each kind of shadow, on an OpenPBR floor and on a PBR floor. */
    cases: ShadowCase[];
    /** A lit OpenPBR floor point inside a cascade and past the last cascade, without and with cascade debugging. */
    cascadeDebug: { inCascade: { plain: Pixel; debug: Pixel }; pastLastCascade: { plain: Pixel; debug: Pixel } };
    /** A shadowed point on an OpenPBR subsurface floor, with a white and with a black irradiance texture. */
    subsurface: { whiteIrradiance: number; blackIrradiance: number };
    gpuErrors: string[];
};

/**
 * Render a box above a white floor for each kind of shadow, once with an OpenPBRMaterial floor and once with a
 * PBRMaterial floor, and read the floor's brightness at a point in the box's shadow and at a lit point. Also render
 * the cascade debug view inside a cascade and past the last cascade, and a subsurface floor scattering light in from
 * an irradiance texture.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the brightness read back for each scenario
 */
export const renderOpenPBRShadowsAsync = async (page: Page, engineName: string): Promise<OpenPBRShadowResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    // Check the version first: a published build older than OpenPBRMaterial would never pass the wait below.
    await page.waitForFunction(() => !!window.BABYLON?.Engine);
    await skipOnPublishedBuildsUpToAsync(page, LastPublishedVersionWithoutOpenPBRShadows);
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            type Scene = InstanceType<typeof B.Scene>;
            type Configure = (scene: Scene) => InstanceType<typeof B.ShadowGenerator>;
            // Every light shines from x = -3 toward +x and down, so the box over the origin shadows the floor around
            // (2, 0, 0), and (2, 0, 3) is lit at nearly the same distance and angle.
            const shadowedPoint = new B.Vector3(2, 0, 0);
            const litPoint = new B.Vector3(2, 0, 3);
            // A directional light's shadow camera starts at its position, which defaults to the origin inside the box.
            const directional = (scene: Scene) => {
                const light = new B.DirectionalLight("light", new B.Vector3(1, -1, 0), scene);
                light.position = new B.Vector3(-6, 6, 0);
                // A depth range that fits the scene keeps enough precision for the exponential shadow maps.
                light.shadowMinZ = 1;
                light.shadowMaxZ = 20;
                return light;
            };
            const filtered = (configure: (generator: InstanceType<typeof B.ShadowGenerator>) => void): Configure => {
                return (scene) => {
                    const generator = new B.ShadowGenerator(512, directional(scene));
                    configure(generator);
                    return generator;
                };
            };
            const point = (configure: (generator: InstanceType<typeof B.ShadowGenerator>) => void): Configure => {
                return (scene) => {
                    const light = new B.PointLight("light", new B.Vector3(-3, 3, 0), scene);
                    light.intensity = 30;
                    const generator = new B.ShadowGenerator(512, light);
                    configure(generator);
                    return generator;
                };
            };
            const cascaded = (scene: Scene) => {
                const generator = new B.CascadedShadowGenerator(512, directional(scene));
                generator.numCascades = 2;
                // Fit the cascades to the scene: the default reaches the camera's far plane.
                generator.shadowMaxZ = 20;
                return generator;
            };
            const configurations: [string, Configure][] = [
                ["directional", filtered(() => {})],
                ["directional PCF", filtered((generator) => (generator.usePercentageCloserFiltering = true))],
                ["directional ESM", filtered((generator) => (generator.useExponentialShadowMap = true))],
                ["directional close ESM", filtered((generator) => (generator.useCloseExponentialShadowMap = true))],
                ["directional Poisson", filtered((generator) => (generator.usePoissonSampling = true))],
                ["cascaded", cascaded],
                [
                    "spot PCSS",
                    (scene) => {
                        const light = new B.SpotLight("light", new B.Vector3(-3, 3, 0), new B.Vector3(1, -1, 0), Math.PI / 2, 1, scene);
                        light.intensity = 100;
                        const generator = new B.ShadowGenerator(512, light);
                        generator.useContactHardeningShadow = true;
                        return generator;
                    },
                ],
                ["point cube", point(() => {})],
                ["point cube ESM", point((generator) => (generator.useExponentialShadowMap = true))],
            ];

            const width = engine.getRenderWidth();
            const height = engine.getRenderHeight();
            // Render through the engine's render loop, which begins and ends each frame, and read the floor's
            // brightness at each point during a frame: a WebGPU canvas texture cannot be read once the frame is presented.
            const renderAndReadAsync = async (scene: Scene, points: InstanceType<typeof B.Vector3>[]) => {
                let framesLeft = 5;
                let reads: Promise<ArrayBufferView>[] | null = null;
                await new Promise<void>((resolve, reject) => {
                    engine.runRenderLoop(() => {
                        // An error thrown in a later frame would not reject this promise by itself; report it instead of timing out.
                        try {
                            if (--framesLeft === 0) {
                                scene.onAfterRenderObservable.addOnce(() => {
                                    const viewport = scene.activeCamera!.viewport.toGlobal(width, height);
                                    reads = points.map((point) => {
                                        const projected = B.Vector3.Project(point, B.Matrix.Identity(), scene.getTransformMatrix(), viewport);
                                        // The sample points lie on the middle row of the image or mirror each other across it (the
                                        // shadow is symmetric in z), so the result does not depend on whether readback rows run up or down.
                                        return engine.readPixels(Math.round(projected.x), height - 1 - Math.round(projected.y), 1, 1);
                                    });
                                });
                            }
                            scene.render();
                            if (framesLeft === 0) {
                                engine.stopRenderLoop();
                                resolve();
                            }
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error);
                        }
                    });
                });
                const pixels = await Promise.all(reads!);
                return pixels.map((data): Pixel => {
                    const pixel = new Uint8Array(data.buffer, data.byteOffset, 4);
                    return [pixel[0], pixel[1], pixel[2]];
                });
            };
            // The floor and the lights are white, so channel order (RGBA or BGRA) does not matter.
            const brightness = ([r, g, b]: Pixel) => (r + g + b) / 3;

            // A white floor, lit and seen from above, under a box that casts the shadow.
            const createScene = (floorMaterial: (scene: Scene) => InstanceType<typeof B.Material>, configure: Configure) => {
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 12, -0.001), scene);
                camera.setTarget(B.Vector3.Zero());
                scene.activeCamera = camera;
                const floor = B.MeshBuilder.CreateGround("floor", { width: 10, height: 10 }, scene);
                floor.receiveShadows = true;
                floor.material = floorMaterial(scene);
                const box = B.MeshBuilder.CreateBox("box", { size: 2 }, scene);
                box.position.y = 2;
                const generator = configure(scene);
                generator.addShadowCaster(box);
                return scene;
            };
            const openpbrFloor = (scene: Scene) => {
                const material = new B.OpenPBRMaterial("floor", scene);
                material.baseColor = new B.Color3(1, 1, 1);
                material.specularWeight = 0;
                return material;
            };
            const pbrFloor = (scene: Scene) => {
                const material = new B.PBRMaterial("floor", scene);
                material.albedoColor = new B.Color3(1, 1, 1);
                material.metallic = 0;
                material.roughness = 1;
                material.environmentIntensity = 0;
                return material;
            };
            const renderSamplesAsync = async (floorMaterial: (scene: Scene) => InstanceType<typeof B.Material>, configure: Configure) => {
                const scene = createScene(floorMaterial, configure);
                await scene.whenReadyAsync();
                const [shadowed, lit] = (await renderAndReadAsync(scene, [shadowedPoint, litPoint])).map(brightness);
                scene.dispose();
                return { shadowed, lit };
            };

            const cases: ShadowCase[] = [];
            for (const [name, configure] of configurations) {
                cases.push({ name, openpbr: await renderSamplesAsync(openpbrFloor, configure), pbr: await renderSamplesAsync(pbrFloor, configure) });
            }

            // The cascade debug view tints the floor inside a cascade. Past the last cascade no cascade is selected,
            // and the debug view must keep the light.
            const renderCascadeLitAsync = async (debug: boolean, shadowMaxZ: number) => {
                const scene = createScene(openpbrFloor, (scene) => {
                    const generator = cascaded(scene);
                    generator.shadowMaxZ = shadowMaxZ;
                    generator.debug = debug;
                    return generator;
                });
                await scene.whenReadyAsync();
                const [lit] = await renderAndReadAsync(scene, [litPoint]);
                scene.dispose();
                return lit;
            };
            // The floor is 12 units from the camera: inside cascades that reach 20 units, past cascades that stop at 6.
            // With two cascades from the camera's near plane at 1 to 20, the first ends near 7.5, so the floor is in the
            // second cascade, which the debug view tints green.
            const cascadeDebug = {
                inCascade: { plain: await renderCascadeLitAsync(false, 20), debug: await renderCascadeLitAsync(true, 20) },
                pastLastCascade: { plain: await renderCascadeLitAsync(false, 6), debug: await renderCascadeLitAsync(true, 6) },
            };

            // A subsurface floor that scatters light in from an irradiance texture. The texture carries its own
            // shadowing, so a white one must still light the floor where the box shadows the light.
            const renderSubsurfaceShadowedAsync = async (irradiance: number) => {
                const scene = createScene(
                    (scene) => {
                        const material = openpbrFloor(scene);
                        material.subsurfaceWeight = 1;
                        // The shader reads these screen-space textures at each pixel's own coordinates, so they cover the screen.
                        const screen = (value: number) => B.RawTexture.CreateRGBATexture(new Uint8Array(width * height * 4).fill(value), width, height, scene);
                        material.sssIrradianceTexture = screen(irradiance);
                        material.sssDepthTexture = screen(128);
                        return material;
                    },
                    filtered(() => {})
                );
                await scene.whenReadyAsync();
                const [shadowed] = await renderAndReadAsync(scene, [shadowedPoint]);
                scene.dispose();
                return brightness(shadowed);
            };
            const subsurface = { whiteIrradiance: await renderSubsurfaceShadowedAsync(255), blackIrradiance: await renderSubsurfaceShadowedAsync(0) };

            return { cases, cascadeDebug, subsurface, gpuErrors };
        });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * Expect OpenPBR to receive every kind of shadow as PBR does, to take the second cascade's tint with cascade debugging and keep
 * the light past the last one, and to keep light scattered in from an irradiance texture where the floor is shadowed.
 * @param results the rendered scenarios
 */
export const expectOpenPBRShadows = ({ cases, cascadeDebug, subsurface, gpuErrors }: OpenPBRShadowResults) => {
    expect.soft(gpuErrors).toEqual([]);
    // Soft expectations report every shadow configuration that fails, not just the first.
    for (const { name, openpbr, pbr } of cases) {
        expect.soft(openpbr.lit, `${name}: lit OpenPBR floor`).toBeGreaterThan(40);
        expect.soft(pbr.lit, `${name}: lit PBR floor`).toBeGreaterThan(40);
        const openpbrRatio = openpbr.shadowed / openpbr.lit;
        const pbrRatio = pbr.shadowed / pbr.lit;
        expect.soft(pbrRatio, `${name}: PBR floor in shadow`).toBeLessThan(0.5);
        expect.soft(openpbrRatio, `${name}: OpenPBR floor in shadow`).toBeLessThan(0.5);
        expect.soft(Math.abs(openpbrRatio - pbrRatio), `${name}: OpenPBR and PBR shadow darkening`).toBeLessThan(0.15);
    }
    const brightness = ([r, g, b]: Pixel) => (r + g + b) / 3;
    // How far a pixel is from gray, whatever its channel order.
    const tint = (pixel: Pixel) => Math.max(...pixel) - Math.min(...pixel);
    const { inCascade, pastLastCascade } = cascadeDebug;
    expect.soft(brightness(inCascade.plain), "lit OpenPBR floor inside a cascade").toBeGreaterThan(40);
    expect.soft(tint(inCascade.plain), "lit OpenPBR floor inside a cascade").toBeLessThan(10);
    // The second cascade's tint is green, and green is the middle channel in both RGBA and BGRA readbacks.
    const [first, green, third] = inCascade.debug;
    expect.soft(green - Math.max(first, third), "lit OpenPBR floor inside the second cascade takes its green tint").toBeGreaterThan(60);
    expect.soft(brightness(pastLastCascade.plain), "lit OpenPBR floor past the last cascade").toBeGreaterThan(40);
    expect.soft(brightness(pastLastCascade.debug), "lit OpenPBR floor past the last cascade, with cascade debugging").toBeGreaterThan(brightness(pastLastCascade.plain) * 0.9);
    expect.soft(tint(pastLastCascade.debug), "lit OpenPBR floor past the last cascade, with cascade debugging").toBeLessThan(10);
    expect.soft(subsurface.whiteIrradiance, "shadowed subsurface floor with a white irradiance texture").toBeGreaterThan(subsurface.blackIrradiance + 20);
};
