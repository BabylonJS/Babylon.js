import { expect, test } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** The floor's brightness at points around a box's shadow, for one shadow filter. */
type FilterSample = {
    name: string;
    /** A floor point in the box's shadow, past the shadow map's far plane. */
    shadowed: number;
    /** A floor point inside the shadow map's frustum and past its far plane, beside the shadow. */
    beside: number;
};

/** Everything the far-plane shadow test reads back. */
type FarPlaneResults = {
    /** The first sample of each light renders without shadows. */
    directional: FilterSample[];
    spot: FilterSample[];
    /** The shadowed floor point's depth in the shadow map's clip space, 0 to 1 between the near and far planes. */
    directionalShadowedDepth: number;
    spotShadowedDepth: number;
    gpuErrors: string[];
    /** Whether the engine rendered with a reverse depth buffer. */
    reverseDepth: boolean;
};

/**
 * Render a box over a white floor with each shadow filter, with shadow maps whose far plane lies above the floor, and read
 * the floor's brightness in the box's shadow and beside it. A directional light fits its shadow depth range to the
 * casters (autoCalcShadowZBounds), so the floor around a box standing on it lies past the far plane; a spot light's
 * shadowMaxZ ends above the floor. Runs once with the default depth buffer and once with a reverse depth buffer, which the
 * shadow functions handle separately.
 * @param engineName "webgl2" or "webgpu"
 */
export function testShadowFilterFarPlane(engineName: "webgl2" | "webgpu"): void {
    for (const reverseDepth of [false, true]) {
        testDepthMode(engineName, reverseDepth);
    }
}

/**
 * Register the far-plane test for one engine and depth-buffer mode.
 * @param engineName "webgl2" or "webgpu"
 * @param reverseDepth whether to render with a reverse depth buffer
 */
function testDepthMode(engineName: "webgl2" | "webgpu", reverseDepth: boolean): void {
    const title = "PCF and PCSS shadow receivers past the shadow map's far plane on " + engineName + (reverseDepth ? " with a reverse depth buffer" : "");
    test(title, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        let results: FarPlaneResults;
        try {
            results = await page.evaluate(async (reverseDepth) => {
                const B = window.BABYLON;
                const engine = window.engine!;
                // Set before any light or shadow generator exists: lights build their shadow projections from it.
                engine.useReverseDepthBuffer = reverseDepth;
                const gpuErrors: string[] = [];
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                type Scene = InstanceType<typeof B.Scene>;
                type Generator = InstanceType<typeof B.ShadowGenerator>;
                type Vector3 = InstanceType<typeof B.Vector3>;
                const width = engine.getRenderWidth();
                const height = engine.getRenderHeight();

                // Render through the engine's render loop and read the pixels during a frame: a WebGPU canvas texture
                // cannot be read once the frame is presented.
                const renderAndReadAsync = async (scene: Scene, points: Vector3[]) => {
                    let framesLeft = 5;
                    let reads: Promise<ArrayBufferView>[] | null = null;
                    await new Promise<void>((resolve, reject) => {
                        engine.runRenderLoop(() => {
                            try {
                                if (--framesLeft === 0) {
                                    scene.onAfterRenderObservable.addOnce(() => {
                                        const viewport = scene.activeCamera!.viewport.toGlobal(width, height);
                                        reads = points.map((point) => {
                                            const projected = B.Vector3.Project(point, B.Matrix.Identity(), scene.getTransformMatrix(), viewport);
                                            // Every scene is symmetric in z and each point lies on the middle row of the image or has
                                            // a mirror image across it, so the result does not depend on the readback's row order.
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
                    // The floor and the lights are white, so channel order (RGBA or BGRA) does not matter.
                    return pixels.map((data) => {
                        const pixel = new Uint8Array(data.buffer, data.byteOffset, 4);
                        return (pixel[0] + pixel[1] + pixel[2]) / 3;
                    });
                };

                // A white floor seen from above, with a box that casts the only shadow, over a blue background so that
                // nothing rendered reads as black.
                const createScene = () => {
                    const scene = new B.Scene(engine);
                    scene.clearColor = new B.Color4(0.2, 0.3, 0.5, 1);
                    const camera = new B.FreeCamera("camera", new B.Vector3(0, 12, -0.001), scene);
                    camera.setTarget(B.Vector3.Zero());
                    scene.activeCamera = camera;
                    const floor = B.MeshBuilder.CreateGround("floor", { width: 10, height: 10 }, scene);
                    floor.receiveShadows = true;
                    const material = new B.StandardMaterial("floor", scene);
                    material.specularColor = new B.Color3(0, 0, 0);
                    floor.material = material;
                    return scene;
                };
                const filters: [string, (generator: Generator) => void][] = [
                    ["no shadow", (generator) => (generator.getLight().shadowEnabled = false)],
                    // The unfiltered comparison already compares a receiver past the far plane as if it lay on it.
                    ["no filter", () => {}],
                    ["PCF low", (generator) => ((generator.usePercentageCloserFiltering = true), (generator.filteringQuality = B.ShadowGenerator.QUALITY_LOW))],
                    ["PCF medium", (generator) => ((generator.usePercentageCloserFiltering = true), (generator.filteringQuality = B.ShadowGenerator.QUALITY_MEDIUM))],
                    ["PCF high", (generator) => ((generator.usePercentageCloserFiltering = true), (generator.filteringQuality = B.ShadowGenerator.QUALITY_HIGH))],
                    // A small light keeps the penumbra off the point beside the shadow.
                    ["PCSS", (generator) => ((generator.useContactHardeningShadow = true), (generator.contactHardeningLightSizeUVRatio = 0.02))],
                ];
                // The depth of a world point in the generator's shadow map, mapped to 0 at the near plane and 1 at the far plane
                // in either depth-buffer mode (a reverse depth buffer maps the near plane to 1 and the far plane to 0).
                const shadowMapDepth = (generator: Generator, point: Vector3) => {
                    const clip = B.Vector3.TransformCoordinates(point, generator.getTransformMatrix());
                    const depth = engine.isNDCHalfZRange ? clip.z : clip.z * 0.5 + 0.5;
                    return reverseDepth ? 1 - depth : depth;
                };

                // A light from -x and above, at 45 degrees. The unit box stands on the floor at the origin, so its shadow
                // covers the floor from x = 0.5 to 1.5, |z| < 0.5, and all of it lies farther from the light than the box.
                const directionalShadowed = new B.Vector3(1, 0, 0);
                const directionalBeside = new B.Vector3(1, 0, 0.56);
                const createDirectional = (scene: Scene) => {
                    const light = new B.DirectionalLight("light", new B.Vector3(1, -1, 0), scene);
                    light.position = new B.Vector3(-6, 6, 0);
                    light.autoCalcShadowZBounds = true;
                    const box = B.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    box.position.y = 0.5;
                    const generator = new B.ShadowGenerator(1024, light);
                    generator.addShadowCaster(box);
                    return generator;
                };

                // A spot light pointing straight down from 5 units, whose shadow map ends at 4 units, with a box floating
                // between 2 and 3 units above the floor, inside the shadow map's range. Its shadow covers |x|, |z| < 1.25,
                // and the camera sees the floor past |x| = 0.67 around the box.
                const spotShadowed = new B.Vector3(1, 0, 0);
                const spotBeside = new B.Vector3(0, 0, 1.6);
                const createSpot = (scene: Scene) => {
                    const light = new B.SpotLight("light", new B.Vector3(0, 5, 0), new B.Vector3(0, -1, 0), Math.PI / 2, 1, scene);
                    light.shadowMinZ = 1;
                    light.shadowMaxZ = 4;
                    // Bright enough to read clearly, dim enough not to saturate, so a partial shadow still shows.
                    light.intensity = 0.6;
                    const box = B.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    box.position.y = 2.5;
                    const generator = new B.ShadowGenerator(1024, light);
                    generator.addShadowCaster(box);
                    return generator;
                };

                const renderFiltersAsync = async (createLight: (scene: Scene) => Generator, points: Vector3[]) => {
                    const samples: FilterSample[] = [];
                    let shadowedDepth = 0;
                    for (const [name, configure] of filters) {
                        const scene = createScene();
                        const generator = createLight(scene);
                        configure(generator);
                        await scene.whenReadyAsync();
                        const [shadowed, beside] = await renderAndReadAsync(scene, points);
                        shadowedDepth = shadowMapDepth(generator, points[0]);
                        samples.push({ name, shadowed, beside });
                        scene.dispose();
                    }
                    return { samples, shadowedDepth };
                };

                const directional = await renderFiltersAsync(createDirectional, [directionalShadowed, directionalBeside]);
                const spot = await renderFiltersAsync(createSpot, [spotShadowed, spotBeside]);
                return {
                    reverseDepth: engine.useReverseDepthBuffer,
                    directional: directional.samples,
                    spot: spot.samples,
                    directionalShadowedDepth: directional.shadowedDepth,
                    spotShadowedDepth: spot.shadowedDepth,
                    gpuErrors,
                };
            }, reverseDepth);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }

        expect(results.gpuErrors).toEqual([]);
        expect(results.reverseDepth).toBe(reverseDepth);
        // The shadowed floor point lies past the far plane of both shadow maps, the case under test.
        expect(results.directionalShadowedDepth).toBeGreaterThan(1.05);
        expect(results.spotShadowedDepth).toBeGreaterThan(1.05);
        for (const [light, samples] of [
            ["directional", results.directional],
            ["spot", results.spot],
        ] as const) {
            const [unshadowed, ...filtered] = samples;
            // Without shadows the floor is lit at both points.
            expect(unshadowed.shadowed, light).toBeGreaterThan(100);
            expect(unshadowed.beside, light).toBeGreaterThan(100);
            expect(filtered.length).toBe(5);
            for (const { name, shadowed, beside } of filtered) {
                const label = `${light} ${name}`;
                // Beside the shadow, inside the shadow map's frustum and past its far plane, the floor stays lit. With a reverse
                // depth buffer the empty shadow map holds 0, so this checks that a receiver past the far plane compares as lying
                // on it rather than behind everything.
                expect(Math.abs(beside - unshadowed.beside), label).toBeLessThan(8);
                // The box shadows the floor past the far plane. PCSS fades a shadow by the depth between the receiver and
                // its blockers, a large part of the depth range here, so it is lighter than the others.
                expect(shadowed, label).toBeLessThan(unshadowed.shadowed * (name === "PCSS" ? 0.85 : 0.25));
            }
        }
    });
}
