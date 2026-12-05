import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

type ProjectionCoverageCase = {
    name: string;
    colorCoveredPixels: number;
    geometryCoveredPixels: number;
    mismatchedPixels: number;
    expectMinCoverage: number;
};

export type GeometryBufferProjectionResults = {
    cases: ProjectionCoverageCase[];
    gpuErrors: string[];
    unsupported?: string;
};

/**
 * Renders translated meshes at large world coordinates (where float32 ULP is 1.0) using both
 * `viewProjection * (world * position)` materials and `(viewProjection * world) * position`
 * materials, then compares the color-pass silhouette against GeometryBufferRenderer depth
 * coverage along the center scanline.
 * @param page the Playwright page running Babylon.js
 * @param engineName "webgl2" or "webgpu"
 * @returns coverage counts and mismatch totals for each material case
 */
export const renderGeometryBufferProjectionAsync = async (page: Page, engineName: string): Promise<GeometryBufferProjectionResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.StandardMaterial && !!window.BABYLON?.BackgroundMaterial);
    await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON as any;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            if (!engine.getCaps().textureFloatRender) {
                return { cases: [], gpuErrors, unsupported: "Requires float render targets" };
            }
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            // Square 128x128 viewport with 90-degree vertical FOV gives proj[0] = proj[5] = 1.0.
            // At X = 10_000_000, float32 ULP is 1.0:
            //   - `viewProjection * (world * pos)` rounds +/-0.75 to +/-1.0 (64 px wide) and collapses +/-0.35 to 0 px.
            //   - `(viewProjection * world) * pos` cancels the translation first, keeping +/-0.75 (48 px) and +/-0.35 (22 px) intact.
            const width = 128;
            const height = 128;
            const rowY = height / 2;
            const worldOffsetX = 10_000_000;
            engine.setSize(width, height);

            type CaseSpec = {
                name: string;
                planeWidth: number;
                expectMinCoverage: number;
                createMaterial: (scene: any) => any;
            };

            const specs: CaseSpec[] = [
                {
                    name: "StandardMaterial (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    createMaterial: (scene) => {
                        const mat = new B.StandardMaterial("std", scene);
                        mat.disableLighting = true;
                        mat.emissiveColor = new B.Color3(1, 1, 1);
                        mat.backFaceCulling = false;
                        return mat;
                    },
                },
                {
                    name: "PBRMaterial (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    createMaterial: (scene) => {
                        const mat = new B.PBRMaterial("pbr", scene);
                        mat.unlit = true;
                        mat.albedoColor = new B.Color3(1, 1, 1);
                        mat.backFaceCulling = false;
                        return mat;
                    },
                },
                {
                    name: "BackgroundMaterial (translated coverage parity)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    createMaterial: (scene) => {
                        const mat = new B.BackgroundMaterial("bg", scene);
                        mat.primaryColor = new B.Color3(1, 1, 1);
                        mat.enableNoise = false;
                        mat.backFaceCulling = false;
                        return mat;
                    },
                },
                {
                    name: "BackgroundMaterial (sub-ULP camera-relative precision)",
                    planeWidth: 0.7,
                    expectMinCoverage: 8,
                    createMaterial: (scene) => {
                        const mat = new B.BackgroundMaterial("bgSmall", scene);
                        mat.primaryColor = new B.Color3(1, 1, 1);
                        mat.enableNoise = false;
                        mat.backFaceCulling = false;
                        return mat;
                    },
                },
            ];

            if (B.SkyMaterial) {
                specs.push({
                    name: "SkyMaterial (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    createMaterial: (scene) => {
                        const mat = new B.SkyMaterial("sky", scene);
                        mat.luminance = 1;
                        mat.turbidity = 2;
                        mat.useSunPosition = true;
                        mat.sunPosition = new B.Vector3(1, 0.25, 0);
                        mat.backFaceCulling = false;
                        return mat;
                    },
                });
            }

            if (B.WaterMaterial) {
                specs.push(
                    {
                        name: "WaterMaterial local-space waves (translated)",
                        planeWidth: 1.5,
                        expectMinCoverage: 20,
                        createMaterial: (scene) => {
                            const mat = new B.WaterMaterial("waterLocal", scene);
                            mat.waveHeight = 0;
                            mat.windForce = 0;
                            mat.waterColor = new B.Color3(1, 1, 1);
                            mat.colorBlendFactor = 1;
                            mat.useWorldCoordinatesForWaveDeformation = false;
                            mat.backFaceCulling = false;
                            return mat;
                        },
                    },
                    {
                        name: "WaterMaterial world-space waves (translated)",
                        planeWidth: 1.5,
                        expectMinCoverage: 20,
                        createMaterial: (scene) => {
                            const mat = new B.WaterMaterial("waterWorld", scene);
                            mat.waveHeight = 0;
                            mat.windForce = 0;
                            mat.waterColor = new B.Color3(1, 1, 1);
                            mat.colorBlendFactor = 1;
                            mat.useWorldCoordinatesForWaveDeformation = true;
                            mat.backFaceCulling = false;
                            return mat;
                        },
                    }
                );
            }

            const cases: ProjectionCoverageCase[] = [];

            for (const spec of specs) {
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(worldOffsetX, 0, -4), scene);
                camera.setTarget(new B.Vector3(worldOffsetX, 0, 0));
                camera.fov = Math.PI / 2;
                camera.minZ = 0.5;
                camera.maxZ = 20;

                const light = new B.HemisphericLight("light", new B.Vector3(0, 1, 0), scene);
                light.intensity = 1;

                const plane = B.MeshBuilder.CreatePlane("plane", { width: spec.planeWidth, height: 2.0 }, scene);
                plane.position.set(worldOffsetX, 0, 0);
                plane.material = spec.createMaterial(scene);

                const gbr = scene.enableGeometryBufferRenderer(1);
                const depthIndex = gbr.getTextureIndex(B.GeometryBufferRenderer.DEPTH_TEXTURE_TYPE);
                const depthTexture = gbr.getGBuffer().textures[depthIndex];

                await scene.whenReadyAsync();

                let colorRead: Promise<ArrayBufferView> | null = null;
                await new Promise<void>((resolve, reject) => {
                    let readyFrames = 0;
                    let totalFrames = 0;
                    engine.runRenderLoop(() => {
                        try {
                            totalFrames++;
                            const isReady = gbr.isReady(plane.subMeshes[0], false) && plane.isReady(true);
                            if (isReady) {
                                readyFrames++;
                            }
                            const capture = readyFrames >= 3 || totalFrames >= 60;
                            if (capture) {
                                scene.onAfterRenderObservable.addOnce(() => {
                                    colorRead = engine.readPixels(0, rowY, width, 1);
                                });
                            }
                            scene.render();
                            if (capture) {
                                engine.stopRenderLoop();
                                resolve();
                            }
                        } catch (error) {
                            engine.stopRenderLoop();
                            reject(error);
                        }
                    });
                });

                const colorRaw = await colorRead!;
                const colorBytes = new Uint8Array(colorRaw.buffer, colorRaw.byteOffset, width * 4);
                const depthRaw = await depthTexture.readPixels(0, 0, null, true, false, 0, rowY, width, 1);
                const depthFloats = new Float32Array(depthRaw.buffer, depthRaw.byteOffset, depthRaw.byteLength / Float32Array.BYTES_PER_ELEMENT);
                const depthStride = Math.max(1, Math.floor(depthFloats.length / width));

                let colorCoveredPixels = 0;
                let geometryCoveredPixels = 0;
                let mismatchedPixels = 0;
                for (let x = 0; x < width; x++) {
                    const colorCovered = colorBytes[x * 4] + colorBytes[x * 4 + 1] + colorBytes[x * 4 + 2] > 0;
                    const geometryCovered = depthFloats[x * depthStride] > 0;
                    if (colorCovered) {
                        colorCoveredPixels++;
                    }
                    if (geometryCovered) {
                        geometryCoveredPixels++;
                    }
                    if (colorCovered !== geometryCovered) {
                        mismatchedPixels++;
                    }
                }

                cases.push({
                    name: spec.name,
                    colorCoveredPixels,
                    geometryCoveredPixels,
                    mismatchedPixels,
                    expectMinCoverage: spec.expectMinCoverage,
                });

                scene.dispose();
            }

            return { cases, gpuErrors };
        });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

export const expectGeometryBufferProjection = (results: GeometryBufferProjectionResults): void => {
    expect(results.gpuErrors).toEqual([]);
    expect(results.cases.length).toBeGreaterThanOrEqual(4);
    for (const c of results.cases) {
        expect(c.colorCoveredPixels, `${c.name}: expected visible color coverage`).toBeGreaterThanOrEqual(c.expectMinCoverage);
        expect(c.geometryCoveredPixels, `${c.name}: expected matching geometry-buffer coverage count`).toBe(c.colorCoveredPixels);
        expect(c.mismatchedPixels, `${c.name}: expected zero mismatched coverage pixels between color and geometry passes`).toBe(0);
    }
};
