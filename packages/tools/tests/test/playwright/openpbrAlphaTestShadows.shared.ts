import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

// OpenPBRMaterial is not ready until its blue noise texture loads. Serve a one pixel stand-in, so the test does not
// depend on the asset host: none of these cases samples it.
const BlueNoisePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC";

/** What each pass shows at a point of the opaque half of the plane and at a point of its cut-out half. */
type HalfSamples = {
    opaque: number;
    cutOut: number;
};

/** One way of giving an OpenPBR plane its cutout, rendered by the color pass, a shadow generator and the depth passes. */
type AlphaTestCase = {
    name: string;
    /** Whether the material alpha tests: an opaque material draws, and casts a shadow, over the whole plane. */
    alphaTested: boolean;
    /** Whether the alpha test discards the whole plane, which then draws, and casts a shadow, nowhere. */
    cutsOutWholePlane?: boolean;
    /** The green channel of the color pass: the plane is red, and the white floor shows through where it is cut out. */
    color: HalfSamples;
    /** The brightness of the floor in the plane's shadow, and at a point the plane never shadows. */
    shadow: HalfSamples & { lit: number };
    /** The camera space depth stored by a depth renderer: the plane is nearer than the floor. */
    depth: HalfSamples & { floor: number };
    /** The camera space depth stored by a geometry buffer renderer. */
    geometryBufferDepth: HalfSamples & { floor: number };
};

/** Everything the OpenPBR alpha test tests read back. */
export type OpenPBRAlphaTestResults = {
    cases: AlphaTestCase[];
    gpuErrors: string[];
    /** Why the device cannot run the test, if it cannot. */
    unsupported?: string;
};

/**
 * Render a red OpenPBR plane, alpha tested so that only one half of it is drawn, between a directional light and a
 * white PBR floor, for each way OpenPBR can take its alpha test from a texture, and from its geometry opacity alone. Read back the color pass at both
 * halves of the plane, the floor in the shadow of both halves, and the depth that a depth renderer and a geometry
 * buffer renderer store at both halves.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the values read back for each case
 */
export const renderOpenPBRAlphaTestAsync = async (page: Page, engineName: string): Promise<OpenPBRAlphaTestResults> => {
    await page.route("**/blue_noise_rgb.png", async (route) => await route.fulfill({ contentType: "image/png", body: Buffer.from(BlueNoisePng, "base64") }));
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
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
            type OpenPBRMaterial = InstanceType<typeof B.OpenPBRMaterial>;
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
            type RawTexture = InstanceType<typeof B.RawTexture>;
            type ShadowGenerator = InstanceType<typeof B.ShadowGenerator>;

            const rawTexture = (scene: Scene, texels: number[]) => {
                const texture = B.RawTexture.CreateRGBATexture(new Uint8Array(texels), 2, 1, scene, false, false, B.Constants.TEXTURE_NEAREST_SAMPLINGMODE);
                texture.hasAlpha = true;
                // Raw textures clamp by default; the cases that mirror a texture through its matrix need it to repeat.
                texture.wrapU = B.Constants.TEXTURE_WRAP_ADDRESSMODE;
                return texture;
            };
            const alphaTested = (material: OpenPBRMaterial, cutoff = 0.5) => {
                material.transparencyMode = B.Material.MATERIAL_ALPHATEST;
                material.alphaCutOff = cutoff;
            };
            // By default, a red base color texture whose alpha is opaque in the left half and transparent in the right half.
            const fromBaseColor = (material: OpenPBRMaterial, scene: Scene, texels = [255, 0, 0, 255, 255, 0, 0, 0]): RawTexture => {
                const texture = rawTexture(scene, texels);
                material.baseColorTexture = texture;
                material._useAlphaFromBaseColorTexture = true;
                return texture;
            };
            // OpenPBR reads geometry opacity from the red channel, or the alpha channel with useGeometryOpacityFromTextureAlpha.
            // The two channels hold opposite cutouts, so a pass that read the other channel would keep the other half.
            const fromGeometryOpacity = (material: OpenPBRMaterial, scene: Scene): RawTexture => {
                const texture = rawTexture(scene, [255, 0, 0, 0, 0, 0, 0, 255]);
                material.baseColor = new B.Color3(1, 0, 0);
                material.geometryOpacityTexture = texture;
                return texture;
            };
            // The alpha that the material tests is a constant times the texture: 0.5 at the opaque half and 0.4 at the
            // cut-out half, with a cutoff of 0.45. A pass that tested the texture alone would keep both halves. The material
            // only alpha tests, so the half it keeps is opaque.
            const halfTexels = [255, 204];
            const halfCutOff = 0.45;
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
                alphaTested: boolean;
                cutsOutWholePlane?: boolean;
                /** The side of the plane that the material keeps: -1 for x < 0, 1 for x > 0. */
                opaqueSide: number;
                configure: (material: OpenPBRMaterial, scene: Scene, plane: Mesh) => void;
                configureShadows?: (generator: ShadowGenerator) => void;
            };
            const configurations: Configuration[] = [
                {
                    name: "base color alpha",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        fromBaseColor(material, scene);
                        alphaTested(material);
                    },
                },
                {
                    name: "base color alpha, through the texture's matrix",
                    alphaTested: true,
                    opaqueSide: 1,
                    configure: (material, scene) => {
                        // Mirrors the texture, so the right half is opaque.
                        fromBaseColor(material, scene).uScale = -1;
                        alphaTested(material);
                    },
                },
                {
                    name: "base color alpha, on the first of two UV sets",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene, plane) => {
                        addMirroredSecondUVs(plane);
                        fromBaseColor(material, scene).coordinatesIndex = 0;
                        alphaTested(material);
                    },
                },
                {
                    name: "base color alpha, on the second of two UV sets",
                    alphaTested: true,
                    opaqueSide: 1,
                    configure: (material, scene, plane) => {
                        addMirroredSecondUVs(plane);
                        fromBaseColor(material, scene).coordinatesIndex = 1;
                        alphaTested(material);
                    },
                },
                {
                    name: "base color alpha, under a low cutoff",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        // Alphas of 0.3 and 0.2 around a cutoff of 0.25: a pass that kept its own cutoff of 0.4 would drop both halves.
                        fromBaseColor(material, scene, [255, 0, 0, 77, 255, 0, 0, 51]);
                        alphaTested(material, 0.25);
                    },
                },
                {
                    name: "alpha test and blend, base color alpha",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        fromBaseColor(material, scene);
                        alphaTested(material);
                        material.transparencyMode = B.Material.MATERIAL_ALPHATESTANDBLEND;
                    },
                },
                {
                    name: "base color alpha, with the shadow generator using opacity textures",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        // OpenPBR has no opacity texture: its alpha test still reads the base color alpha.
                        fromBaseColor(material, scene);
                        alphaTested(material);
                    },
                    configureShadows: (generator) => {
                        generator.useOpacityTextureForTransparentShadow = true;
                    },
                },
                {
                    name: "alpha test and blend, base color alpha, with soft transparent shadows",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        // Soft transparent shadows take the luminance of a texture that gets its alpha from RGB, but OpenPBR
                        // reads the base color alpha: the luminance of the opaque red texel is under the cutoff.
                        fromBaseColor(material, scene).getAlphaFromRGB = true;
                        alphaTested(material);
                        material.transparencyMode = B.Material.MATERIAL_ALPHATESTANDBLEND;
                    },
                    configureShadows: (generator) => {
                        generator.enableSoftTransparentShadow = true;
                    },
                },
                {
                    name: "base color alpha, under a geometry opacity of 0.5",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        fromBaseColor(material, scene, [255, 0, 0, halfTexels[0], 255, 0, 0, halfTexels[1]]);
                        material.geometryOpacity = 0.5;
                        alphaTested(material, halfCutOff);
                    },
                },
                {
                    name: "base color alpha, under a geometry opacity of 0.5, with parallax",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        // OpenPBR does not apply the parallax offset, so the color pass still tests the geometry opacity
                        // times the texture at the plain UV. A pass that dropped the geometry opacity under parallax would
                        // keep the cut-out half.
                        fromBaseColor(material, scene, [255, 0, 0, halfTexels[0], 255, 0, 0, halfTexels[1]]);
                        // A flat normal map.
                        material.geometryNormalTexture = rawTexture(scene, [128, 128, 255, 255, 128, 128, 255, 255]);
                        material.useParallax = true;
                        material.geometryOpacity = 0.5;
                        alphaTested(material, halfCutOff);
                    },
                },
                {
                    name: "geometry opacity texture",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        fromGeometryOpacity(material, scene);
                        alphaTested(material);
                    },
                },
                {
                    name: "geometry opacity texture, at a level of 0.5",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        const texture = rawTexture(scene, [halfTexels[0], 0, 0, 0, halfTexels[1], 0, 0, 255]);
                        texture.level = 0.5;
                        material.baseColor = new B.Color3(1, 0, 0);
                        material.geometryOpacityTexture = texture;
                        alphaTested(material, halfCutOff);
                    },
                },
                {
                    name: "geometry opacity texture, with soft transparent shadows",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        // Soft transparent shadows take the luminance of a texture that gets its alpha from RGB, but OpenPBR
                        // reads the red channel: the luminance of the opaque red texel is under the cutoff.
                        fromGeometryOpacity(material, scene).getAlphaFromRGB = true;
                        alphaTested(material);
                    },
                    configureShadows: (generator) => {
                        generator.enableSoftTransparentShadow = true;
                    },
                },
                {
                    name: "geometry opacity texture, with the shadow generator using opacity textures",
                    alphaTested: true,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        fromGeometryOpacity(material, scene);
                        alphaTested(material);
                    },
                    configureShadows: (generator) => {
                        generator.useOpacityTextureForTransparentShadow = true;
                    },
                },
                {
                    name: "geometry opacity texture, read from its alpha channel",
                    alphaTested: true,
                    // The alpha channel keeps the right half.
                    opaqueSide: 1,
                    configure: (material, scene) => {
                        fromGeometryOpacity(material, scene);
                        material.useGeometryOpacityFromTextureAlpha = true;
                        alphaTested(material);
                    },
                },
                {
                    name: "geometry opacity texture, read from its alpha channel at a level of 0.5",
                    alphaTested: true,
                    opaqueSide: 1,
                    configure: (material, scene) => {
                        // The red channel holds the opposite halves, so a pass that read it would keep the left half.
                        const texture = rawTexture(scene, [halfTexels[0], 0, 0, halfTexels[1], halfTexels[1], 0, 0, halfTexels[0]]);
                        texture.level = 0.5;
                        material.baseColor = new B.Color3(1, 0, 0);
                        material.geometryOpacityTexture = texture;
                        material.useGeometryOpacityFromTextureAlpha = true;
                        alphaTested(material, halfCutOff);
                    },
                },
                {
                    name: "geometry opacity texture, read from its alpha channel, with the shadow generator using opacity textures",
                    alphaTested: true,
                    opaqueSide: 1,
                    configure: (material, scene) => {
                        fromGeometryOpacity(material, scene);
                        material.useGeometryOpacityFromTextureAlpha = true;
                        alphaTested(material);
                    },
                    configureShadows: (generator) => {
                        generator.useOpacityTextureForTransparentShadow = true;
                    },
                },
                {
                    name: "geometry opacity texture next to base color alpha",
                    alphaTested: true,
                    opaqueSide: 1,
                    configure: (material, scene) => {
                        // The geometry opacity texture decides the alpha test. It is mirrored, so the right half is
                        // opaque, while the base color alpha keeps the left half.
                        fromGeometryOpacity(material, scene).uScale = -1;
                        fromBaseColor(material, scene);
                        material.baseColor = new B.Color3(1, 1, 1);
                        alphaTested(material);
                    },
                },
                {
                    // Without a texture, the color pass tests the geometry opacity alone, and discards the whole plane.
                    // The other passes only alpha test with a texture, so they must leave the plane out.
                    name: "geometry opacity below the cutoff, without a texture",
                    alphaTested: true,
                    cutsOutWholePlane: true,
                    opaqueSide: -1,
                    configure: (material) => {
                        material.baseColor = new B.Color3(1, 0, 0);
                        material.geometryOpacity = 0.25;
                        alphaTested(material);
                    },
                },
                {
                    // Above the cutoff, the whole plane is drawn, as an opaque one.
                    name: "geometry opacity above the cutoff, without a texture",
                    alphaTested: false,
                    opaqueSide: -1,
                    configure: (material) => {
                        material.baseColor = new B.Color3(1, 0, 0);
                        material.geometryOpacity = 0.75;
                        alphaTested(material);
                    },
                },
                {
                    name: "opaque, with a base color alpha",
                    alphaTested: false,
                    opaqueSide: -1,
                    configure: (material, scene) => {
                        fromBaseColor(material, scene);
                        material.transparencyMode = B.Material.MATERIAL_OPAQUE;
                    },
                },
            ];

            const renderCaseAsync = async ({ name, alphaTested: isAlphaTested, cutsOutWholePlane, configure, configureShadows }: Configuration): Promise<AlphaTestCase> => {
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
                const floorMaterial = new B.PBRMaterial("floor", scene);
                floorMaterial.albedoColor = new B.Color3(1, 1, 1);
                floorMaterial.metallic = 0;
                floorMaterial.roughness = 1;
                floorMaterial.environmentIntensity = 0;
                floor.material = floorMaterial;

                const plane = B.MeshBuilder.CreateGround("plane", { width: 2, height: 2 }, scene);
                plane.position.y = planeHeight;
                const material = new B.OpenPBRMaterial("plane", scene);
                material.baseColor = new B.Color3(1, 1, 1);
                material.specularWeight = 0;
                configure(material, scene, plane);
                plane.material = material;

                // A geometry opacity texture makes OpenPBR blend, even when it alpha tests, and the shadow generator and
                // the depth renderer only draw blended meshes when asked to.
                const blends = material.needAlphaBlendingForMesh(plane);
                const generator = new B.ShadowGenerator(512, light);
                generator.transparencyShadow = blends;
                configureShadows?.(generator);
                generator.addShadowCaster(plane);

                const depthRenderer = scene.enableDepthRenderer(camera, false, true, B.Constants.TEXTURE_NEAREST_SAMPLINGMODE, true);
                depthRenderer.forceDepthWriteTransparentMeshes = blends;
                const geometryBufferRenderer = scene.enableGeometryBufferRenderer(1, undefined, {
                    [B.GeometryBufferRenderer.DEPTH_TEXTURE_TYPE]: { textureType: B.Constants.TEXTURETYPE_FLOAT, textureFormat: B.Constants.TEXTUREFORMAT_RGBA },
                })!;

                await scene.whenReadyAsync();
                // The scene's readiness does not cover the geometry buffer, which skips the meshes whose effects are not
                // ready yet: render until both depth targets are ready, so the frames read back draw every mesh.
                for (let attempt = 0; attempt < 50; attempt++) {
                    if (geometryBufferRenderer.getGBuffer().isReadyForRendering() && depthRenderer.getDepthMap().isReadyForRendering()) {
                        break;
                    }
                    await renderAndReadAsync(scene, []);
                }

                // The two halves of the plane, then a point of the floor beside the plane.
                const planePoints = [halfPoint(planeCenter, -1), halfPoint(planeCenter, 1), new B.Vector3(2.5, 0, 0)];
                lookAt(scene, planeCenter);
                const [left, right] = (await renderAndReadAsync(scene, planePoints.slice(0, 2))).map(green);
                const [depthLeft, depthRight, depthFloor] = await readDepthAsync(scene, depthRenderer.getDepthMap(), planePoints);
                const geometryBufferDepth = geometryBufferRenderer.getGBuffer().textures[geometryBufferRenderer.getTextureIndex(B.GeometryBufferRenderer.DEPTH_TEXTURE_TYPE)];
                const [gBufferLeft, gBufferRight, gBufferFloor] = await readDepthAsync(scene, geometryBufferDepth, planePoints);

                lookAt(scene, shadowCenter);
                const [shadowLeft, shadowRight, lit] = (await renderAndReadAsync(scene, [halfPoint(shadowCenter, -1), halfPoint(shadowCenter, 1), litPoint])).map(brightness);

                scene.dispose();
                return {
                    name,
                    alphaTested: isAlphaTested,
                    cutsOutWholePlane,
                    color: { opaque: left, cutOut: right },
                    shadow: { opaque: shadowLeft, cutOut: shadowRight, lit },
                    depth: { opaque: depthLeft, cutOut: depthRight, floor: depthFloor },
                    geometryBufferDepth: { opaque: gBufferLeft, cutOut: gBufferRight, floor: gBufferFloor },
                };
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
                              shadow: swap(result.shadow),
                              depth: swap(result.depth),
                              geometryBufferDepth: swap(result.geometryBufferDepth),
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
 * Expect the shadow and the depth passes to cut out the same half of each alpha-tested OpenPBR plane as its color
 * pass, and to keep the whole plane when the material does not alpha test.
 * @param results the rendered cases
 */
export const expectOpenPBRAlphaTest = ({ cases, gpuErrors }: OpenPBRAlphaTestResults) => {
    expect.soft(gpuErrors).toEqual([]);
    // Soft expectations report every case that fails, not just the first.
    for (const { name, alphaTested, cutsOutWholePlane, color, shadow, depth, geometryBufferDepth } of cases) {
        // The camera is 10 units above the plane and 12 units above the floor.
        const planeDepth = 10;
        const floorDepth = 12;

        if (cutsOutWholePlane) {
            // Every pass sees the floor at both halves of the plane.
            expect.soft(shadow.lit, `${name}: lit floor`).toBeGreaterThan(40);
            expect.soft(depth.floor, `${name}: depth renderer, floor`).toBeCloseTo(floorDepth, 1);
            expect.soft(geometryBufferDepth.floor, `${name}: geometry buffer, floor`).toBeCloseTo(floorDepth, 1);
            for (const half of ["opaque", "cutOut"] as const) {
                expect.soft(color[half], `${name}: color pass, ${half} half of the plane, cut out`).toBeGreaterThan(40);
                expect.soft(shadow[half] / shadow.lit, `${name}: floor under the ${half} half, unshadowed`).toBeGreaterThan(0.9);
                expect.soft(depth[half], `${name}: depth renderer, ${half} half, cut out`).toBeCloseTo(floorDepth, 1);
                expect.soft(geometryBufferDepth[half], `${name}: geometry buffer, ${half} half, cut out`).toBeCloseTo(floorDepth, 1);
            }
            continue;
        }

        expect.soft(color.opaque, `${name}: color pass, opaque half of the plane`).toBeLessThan(40);
        expect.soft(shadow.lit, `${name}: lit floor`).toBeGreaterThan(40);
        expect.soft(shadow.opaque / shadow.lit, `${name}: floor in the shadow of the opaque half`).toBeLessThan(0.5);
        expect.soft(depth.floor, `${name}: depth renderer, floor`).toBeCloseTo(floorDepth, 1);
        expect.soft(depth.opaque, `${name}: depth renderer, opaque half`).toBeCloseTo(planeDepth, 1);
        expect.soft(geometryBufferDepth.floor, `${name}: geometry buffer, floor`).toBeCloseTo(floorDepth, 1);
        expect.soft(geometryBufferDepth.opaque, `${name}: geometry buffer, opaque half`).toBeCloseTo(planeDepth, 1);

        if (alphaTested) {
            expect.soft(color.cutOut, `${name}: color pass, cut-out half of the plane`).toBeGreaterThan(40);
            expect.soft(shadow.cutOut / shadow.lit, `${name}: floor under the cut-out half`).toBeGreaterThan(0.9);
            expect.soft(depth.cutOut, `${name}: depth renderer, cut-out half`).toBeCloseTo(floorDepth, 1);
            expect.soft(geometryBufferDepth.cutOut, `${name}: geometry buffer, cut-out half`).toBeCloseTo(floorDepth, 1);
        } else {
            expect.soft(color.cutOut, `${name}: color pass, whole plane`).toBeLessThan(40);
            expect.soft(shadow.cutOut / shadow.lit, `${name}: floor in the shadow of the whole plane`).toBeLessThan(0.5);
            expect.soft(depth.cutOut, `${name}: depth renderer, whole plane`).toBeCloseTo(planeDepth, 1);
            expect.soft(geometryBufferDepth.cutOut, `${name}: geometry buffer, whole plane`).toBeCloseTo(planeDepth, 1);
        }
    }
};
