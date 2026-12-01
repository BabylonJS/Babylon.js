import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** What each pass shows at a point of the opaque half of the plane and at a point of its cut-out half. */
type HalfSamples = {
    opaque: number;
    cutOut: number;
};

/** The passes that do not take the material alpha into account yet, which a case can leave out. */
type OptionalPass = "shadow" | "geometryBufferDepth";

/** One alpha-tested plane, rendered by the color pass, the depth renderer, and optionally a shadow generator and a geometry buffer renderer. */
type AlphaTestCase = {
    name: string;
    /** The green channel of the color pass: the plane is red, and the white floor shows through where it is cut out. */
    color: HalfSamples;
    /** The brightness of the floor in the plane's shadow, and at a point the plane never shadows, unless the case leaves the shadow out. */
    shadow?: HalfSamples & { lit: number };
    /** The camera space depth stored by a depth renderer: the plane is nearer than the floor. */
    depth: HalfSamples & { floor: number };
    /** The camera space depth stored by a geometry buffer renderer, unless the case leaves it out. */
    geometryBufferDepth?: HalfSamples & { floor: number };
};

/** Everything the depth alpha test tests read back. */
export type DepthAlphaTestResults = {
    cases: AlphaTestCase[];
    gpuErrors: string[];
    /** Why the device cannot run the test, if it cannot. */
    unsupported?: string;
};

/**
 * Render a red StandardMaterial plane, alpha tested so that only one half of it is drawn, between a directional light
 * and a white floor, for several alpha texture setups. Read back the color pass at both halves of the plane, the floor
 * in the shadow of both halves, and the depth that a depth renderer and a geometry buffer renderer store at both halves.
 * A case can leave out the shadow and the geometry buffer, which are then neither rendered nor read.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the values read back for each case
 */
export const renderDepthAlphaTestAsync = async (page: Page, engineName: string): Promise<DepthAlphaTestResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.StandardMaterial);
    await skipOnPublishedBuildsUpToAsync(page, "9.38.0");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            // The depth passes store camera space depth in float render targets. Without them, the depth renderer falls
            // back to bytes and the geometry buffer cannot render its float attachment.
            if (!engine.getCaps().textureFloatRender) {
                return { cases: [], gpuErrors, unsupported: "Requires float render targets" };
            }
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            type Scene = InstanceType<typeof B.Scene>;
            type Vector3 = InstanceType<typeof B.Vector3>;
            type StandardMaterial = InstanceType<typeof B.StandardMaterial>;
            type BaseTexture = InstanceType<typeof B.BaseTexture>;

            // The plane covers -1 <= x, z <= 1 at a height of 2. Its texture is two texels wide, so its halves are
            // x < 0 and x > 0. The light shines from -z toward +z and down at 45 degrees, so the plane's shadow covers
            // 1 <= z <= 3 on the floor, and the floor seen under the plane is lit.
            const planeHeight = 2;
            const planeCenter = new B.Vector3(0, planeHeight, 0);
            const shadowCenter = new B.Vector3(0, 0, 2);
            const halfPoint = (center: Vector3, side: number) => center.add(new B.Vector3(0.5 * side, 0, 0));
            const litPoint = new B.Vector3(3, 0, 2);

            const width = engine.getRenderWidth();
            const height = engine.getRenderHeight();
            // Each read looks straight down at a target, and every point read lies in the row of that target: the middle
            // row of the image. So the result does not depend on whether readback rows run up or down.
            const lookAt = (scene: Scene, target: Vector3) => {
                const camera = scene.activeCamera as InstanceType<typeof B.FreeCamera>;
                camera.position = target.add(new B.Vector3(0, 10, -0.001));
                camera.setTarget(target);
            };
            const project = (scene: Scene, point: Vector3) => {
                const viewport = scene.activeCamera!.viewport.toGlobal(width, height);
                const projected = B.Vector3.Project(point, B.Matrix.Identity(), scene.getTransformMatrix(), viewport);
                return { x: Math.round(projected.x), y: Math.round(projected.y) };
            };

            // Render through the engine's render loop, which begins and ends each frame, and read the canvas during a
            // frame: a WebGPU canvas texture cannot be read once the frame is presented.
            const renderAndReadAsync = async (scene: Scene, points: Vector3[]) => {
                let framesLeft = 5;
                let reads: Promise<ArrayBufferView>[] | null = null;
                await new Promise<void>((resolve, reject) => {
                    engine.runRenderLoop(() => {
                        // An error thrown in a later frame would not reject this promise by itself; report it instead of timing out.
                        try {
                            if (--framesLeft === 0) {
                                scene.onAfterRenderObservable.addOnce(() => {
                                    reads = points.map((point) => {
                                        const { x, y } = project(scene, point);
                                        return engine.readPixels(x, height - 1 - y, 1, 1);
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
                return pixels.map((data) => new Uint8Array(data.buffer, data.byteOffset, 4));
            };
            // The green channel is the same in RGBA and BGRA readbacks.
            const green = (pixel: Uint8Array) => pixel[1];
            // The floor and the light are white, so the channel order does not matter.
            const brightness = (pixel: Uint8Array) => (pixel[0] + pixel[1] + pixel[2]) / 3;

            const readDepthAsync = async (scene: Scene, texture: BaseTexture, points: Vector3[]) => {
                return await Promise.all(
                    points.map(async (point) => {
                        const { x, y } = project(scene, point);
                        const data = await texture.readPixels(0, 0, null, true, false, x, height - 1 - y, 1, 1);
                        return (data as Float32Array)[0];
                    })
                );
            };

            type Mesh = InstanceType<typeof B.Mesh>;

            // A red texture, two texels wide, with the given alpha in its left and right texels.
            const cutoutTexture = (scene: Scene, left: number, right: number) => {
                const texels = new Uint8Array([255, 0, 0, left, 255, 0, 0, right]);
                const texture = B.RawTexture.CreateRGBATexture(texels, 2, 1, scene, false, false, B.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
                texture.hasAlpha = true;
                return texture;
            };
            // A second UV set that mirrors the first one.
            const addMirroredSecondUVs = (plane: Mesh) => {
                const uvs = plane.getVerticesData(B.VertexBuffer.UVKind)!;
                plane.setVerticesData(
                    B.VertexBuffer.UV2Kind,
                    Array.from(uvs, (value, index) => (index % 2 === 0 ? 1 - value : value))
                );
            };

            type Configuration = {
                name: string;
                /** The side of the plane that the material keeps: -1 for x < 0, 1 for x > 0. */
                opaqueSide: number;
                /** The passes that this case neither renders nor reads. */
                skipped?: OptionalPass[];
                configure: (material: StandardMaterial, scene: Scene, plane: Mesh) => void;
            };
            const configurations: Configuration[] = [
                {
                    name: "one UV set",
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        material.diffuseTexture = cutoutTexture(scene, 255, 0);
                    },
                },
                {
                    name: "texture on the first of two UV sets",
                    opaqueSide: -1,
                    configure: (material, scene, plane) => {
                        addMirroredSecondUVs(plane);
                        const texture = cutoutTexture(scene, 255, 0);
                        texture.coordinatesIndex = 0;
                        material.diffuseTexture = texture;
                    },
                },
                {
                    name: "texture on the second of two UV sets",
                    opaqueSide: 1,
                    configure: (material, scene, plane) => {
                        // The second UV set is mirrored, so the right half is opaque.
                        addMirroredSecondUVs(plane);
                        const texture = cutoutTexture(scene, 255, 0);
                        texture.coordinatesIndex = 1;
                        material.diffuseTexture = texture;
                    },
                },
                {
                    name: "low cutoff",
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        // Alphas of 0.3 and 0.2 around a cutoff of 0.25: a pass that kept a cutoff of 0.4 would drop both halves.
                        material.diffuseTexture = cutoutTexture(scene, 77, 51);
                        material.alphaCutOff = 0.25;
                    },
                },
                {
                    name: "material alpha",
                    opaqueSide: -1,
                    // The shadow generator and the geometry buffer renderer still compare the texture alpha alone.
                    skipped: ["shadow", "geometryBufferDepth"],
                    configure: (material, scene) => {
                        // With a transparency mode, the color pass compares the material alpha times the texture alpha:
                        // 0.5 x 0.3 = 0.15 is kept and 0.5 x 0.15 = 0.075 is cut out by a cutoff of 0.1. A pass that
                        // ignored the material alpha would keep both halves, and one with a cutoff of 0.4 would drop both.
                        material.diffuseTexture = cutoutTexture(scene, 77, 38);
                        material.alpha = 0.5;
                        material.alphaCutOff = 0.1;
                    },
                },
            ];

            const renderCaseAsync = async ({ name, skipped = [], configure }: Configuration): Promise<AlphaTestCase> => {
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 10, 0), scene);
                camera.minZ = 1;
                camera.maxZ = 50;
                scene.activeCamera = camera;

                const light = new B.DirectionalLight("light", new B.Vector3(0, -1, 1), scene);
                // A directional light's shadow camera starts at its position, which defaults to the origin under the plane.
                light.position = new B.Vector3(0, 6, -6);
                light.shadowMinZ = 1;
                light.shadowMaxZ = 20;

                const floor = B.MeshBuilder.CreateGround("floor", { width: 10, height: 10 }, scene);
                floor.receiveShadows = true;
                const floorMaterial = new B.StandardMaterial("floor", scene);
                floorMaterial.diffuseColor = new B.Color3(1, 1, 1);
                floorMaterial.specularColor = new B.Color3(0, 0, 0);
                floor.material = floorMaterial;

                const plane = B.MeshBuilder.CreateGround("plane", { width: 2, height: 2 }, scene);
                plane.position.y = planeHeight;
                const material = new B.StandardMaterial("plane", scene);
                material.specularColor = new B.Color3(0, 0, 0);
                material.transparencyMode = B.Material.MATERIAL_ALPHATEST;
                // With a transparency mode, the color pass alpha tests the diffuse alpha only when it uses that alpha.
                material.useAlphaFromDiffuseTexture = true;
                configure(material, scene, plane);
                plane.material = material;

                const withShadow = !skipped.includes("shadow");
                if (withShadow) {
                    const generator = new B.ShadowGenerator(512, light);
                    generator.addShadowCaster(plane);
                }

                const depthRenderer = scene.enableDepthRenderer(camera, false, true, B.Constants.TEXTURE_NEAREST_SAMPLINGMODE, true);
                const geometryBufferRenderer = skipped.includes("geometryBufferDepth")
                    ? null
                    : scene.enableGeometryBufferRenderer(1, undefined, {
                          [B.GeometryBufferRenderer.DEPTH_TEXTURE_TYPE]: { textureType: B.Constants.TEXTURETYPE_FLOAT, textureFormat: B.Constants.TEXTUREFORMAT_RGBA },
                      });
                if (!geometryBufferRenderer && !skipped.includes("geometryBufferDepth")) {
                    throw new Error(`${name}: the geometry buffer renderer is not supported`);
                }

                await scene.whenReadyAsync();
                // The scene's readiness does not cover the geometry buffer, which skips the meshes whose effects are not
                // ready yet: render until the depth targets are ready, so the frames read back draw every mesh.
                for (let attempt = 0; attempt < 50; attempt++) {
                    if ((!geometryBufferRenderer || geometryBufferRenderer.getGBuffer().isReadyForRendering()) && depthRenderer.getDepthMap().isReadyForRendering()) {
                        break;
                    }
                    await renderAndReadAsync(scene, []);
                }

                // The two halves of the plane, then a point of the floor beside the plane.
                const planePoints = [halfPoint(planeCenter, -1), halfPoint(planeCenter, 1), new B.Vector3(2.5, 0, 0)];
                lookAt(scene, planeCenter);
                const [left, right] = (await renderAndReadAsync(scene, planePoints.slice(0, 2))).map(green);
                const [depthLeft, depthRight, depthFloor] = await readDepthAsync(scene, depthRenderer.getDepthMap(), planePoints);
                const result: AlphaTestCase = {
                    name,
                    color: { opaque: left, cutOut: right },
                    depth: { opaque: depthLeft, cutOut: depthRight, floor: depthFloor },
                };
                if (geometryBufferRenderer) {
                    const geometryBufferDepth = geometryBufferRenderer.getGBuffer().textures[geometryBufferRenderer.getTextureIndex(B.GeometryBufferRenderer.DEPTH_TEXTURE_TYPE)];
                    const [gBufferLeft, gBufferRight, gBufferFloor] = await readDepthAsync(scene, geometryBufferDepth, planePoints);
                    result.geometryBufferDepth = { opaque: gBufferLeft, cutOut: gBufferRight, floor: gBufferFloor };
                }

                if (withShadow) {
                    lookAt(scene, shadowCenter);
                    const [shadowLeft, shadowRight, lit] = (await renderAndReadAsync(scene, [halfPoint(shadowCenter, -1), halfPoint(shadowCenter, 1), litPoint])).map(brightness);
                    result.shadow = { opaque: shadowLeft, cutOut: shadowRight, lit };
                }

                scene.dispose();
                return result;
            };

            // Orient each case's samples so that "opaque" is the half of the plane that the material keeps.
            const swap = <T extends HalfSamples>(samples: T): T => ({ ...samples, opaque: samples.cutOut, cutOut: samples.opaque });
            const cases: AlphaTestCase[] = [];
            for (const configuration of configurations) {
                const result = await renderCaseAsync(configuration);
                cases.push(
                    configuration.opaqueSide < 0
                        ? result
                        : {
                              ...result,
                              color: swap(result.color),
                              shadow: result.shadow && swap(result.shadow),
                              depth: swap(result.depth),
                              geometryBufferDepth: result.geometryBufferDepth && swap(result.geometryBufferDepth),
                          }
                );
            }

            return { cases, gpuErrors };
        });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * Expect the shadow and the depth passes to cut out the same half of each alpha-tested plane as its color pass.
 * @param results the rendered cases
 */
export const expectDepthAlphaTest = ({ cases, gpuErrors }: DepthAlphaTestResults) => {
    expect.soft(gpuErrors).toEqual([]);
    // Soft expectations report every case that fails, not just the first.
    for (const { name, color, shadow, depth, geometryBufferDepth } of cases) {
        // The camera is 10 units above the plane and 12 units above the floor.
        const planeDepth = 10;
        const floorDepth = 12;

        expect.soft(color.opaque, `${name}: color pass, opaque half of the plane`).toBeLessThan(40);
        expect.soft(color.cutOut, `${name}: color pass, cut-out half of the plane`).toBeGreaterThan(40);
        if (shadow) {
            expect.soft(shadow.lit, `${name}: lit floor`).toBeGreaterThan(40);
            expect.soft(shadow.opaque / shadow.lit, `${name}: floor in the shadow of the opaque half`).toBeLessThan(0.5);
            expect.soft(shadow.cutOut / shadow.lit, `${name}: floor under the cut-out half`).toBeGreaterThan(0.9);
        }
        expect.soft(depth.floor, `${name}: depth renderer, floor`).toBeCloseTo(floorDepth, 1);
        expect.soft(depth.opaque, `${name}: depth renderer, opaque half`).toBeCloseTo(planeDepth, 1);
        expect.soft(depth.cutOut, `${name}: depth renderer, cut-out half`).toBeCloseTo(floorDepth, 1);
        if (geometryBufferDepth) {
            expect.soft(geometryBufferDepth.floor, `${name}: geometry buffer, floor`).toBeCloseTo(floorDepth, 1);
            expect.soft(geometryBufferDepth.opaque, `${name}: geometry buffer, opaque half`).toBeCloseTo(planeDepth, 1);
            expect.soft(geometryBufferDepth.cutOut, `${name}: geometry buffer, cut-out half`).toBeCloseTo(floorDepth, 1);
        }
    }
};
