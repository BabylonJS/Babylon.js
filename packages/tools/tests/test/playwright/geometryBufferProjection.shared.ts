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

const ExpectedCaseNames = [
    "StandardMaterial (translated)",
    "PBRMaterial (translated)",
    "BackgroundMaterial (translated coverage parity)",
    "BackgroundMaterial (sub-ULP camera-relative precision)",
    "BackgroundMaterial (camera-only renderPassId override, sub-ULP)",
    "SkyMaterial (translated)",
    "WaterMaterial local-space waves (translated)",
    "WaterMaterial world-space waves (translated)",
    "WaterMaterial frozen world->local toggle (frozen)",
    "WaterMaterial frozen world->local toggle (unfrozen)",
] as const;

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
    await page.waitForFunction(() => {
        const babylon = window.BABYLON as (typeof window.BABYLON & { SkyMaterial?: unknown; WaterMaterial?: unknown }) | undefined;
        return !!babylon?.StandardMaterial && !!babylon?.BackgroundMaterial && !!babylon?.SkyMaterial && !!babylon?.WaterMaterial;
    });
    await skipOnPublishedBuildsUpToAsync(page, "9.38.1");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON as any;
            if (!B.SkyMaterial || !B.WaterMaterial) {
                throw new Error(`Expected materials library constructors SkyMaterial (${!!B.SkyMaterial}) and WaterMaterial (${!!B.WaterMaterial}) to be loaded.`);
            }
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

            const waitAndCaptureAsync = async (
                caseName: string,
                scene: any,
                camera: any,
                plane: any,
                gbr: any,
                depthTexture: any,
                expectMinCoverage: number
            ): Promise<ProjectionCoverageCase> => {
                const gbrPassId = gbr.getGBuffer().renderPassId;
                const colorPassId =
                    typeof scene._getColorRenderPassId === "function"
                        ? scene._getColorRenderPassId(camera)
                        : (camera.outputRenderTarget?.renderPassId ?? camera.renderPassId ?? B.Constants.RENDERPASS_MAIN);
                let colorRead: Promise<ArrayBufferView> | null = null;

                await new Promise<void>((resolve, reject) => {
                    let readyFrames = 0;
                    let totalFrames = 0;
                    engine.runRenderLoop(() => {
                        try {
                            totalFrames++;
                            const prevPassId = engine.currentRenderPassId;
                            let gbrReady = false;
                            let colorReady = false;
                            try {
                                engine.currentRenderPassId = gbrPassId;
                                gbrReady = gbr.isReady(plane.subMeshes[0], false);
                                engine.currentRenderPassId = colorPassId;
                                colorReady = plane.isReady(true);
                            } finally {
                                engine.currentRenderPassId = prevPassId;
                            }
                            if (gbrReady && colorReady) {
                                readyFrames++;
                            } else {
                                readyFrames = 0;
                            }
                            if (readyFrames < 3 && totalFrames >= 120) {
                                engine.stopRenderLoop();
                                reject(new Error(`${caseName}: timed out waiting for readiness (gbrReady=${gbrReady}, colorReady=${colorReady})`));
                                return;
                            }
                            const capture = readyFrames >= 3;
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

                return {
                    name: caseName,
                    colorCoveredPixels,
                    geometryCoveredPixels,
                    mismatchedPixels,
                    expectMinCoverage,
                };
            };

            const createTestScene = (planeWidth: number) => {
                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(0, 0, 0, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(worldOffsetX, 0, -4), scene);
                camera.setTarget(new B.Vector3(worldOffsetX, 0, 0));
                camera.fov = Math.PI / 2;
                camera.minZ = 0.5;
                camera.maxZ = 20;

                const light = new B.HemisphericLight("light", new B.Vector3(0, 1, 0), scene);
                light.intensity = 1;

                const plane = B.MeshBuilder.CreatePlane("plane", { width: planeWidth, height: 2.0 }, scene);
                plane.position.set(worldOffsetX, 0, 0);

                const gbr = scene.enableGeometryBufferRenderer(1);
                const depthIndex = gbr.getTextureIndex(B.GeometryBufferRenderer.DEPTH_TEXTURE_TYPE);
                const depthTexture = gbr.getGBuffer().textures[depthIndex];
                return { scene, camera, plane, gbr, depthTexture };
            };

            type CaseSpec = {
                name: string;
                planeWidth: number;
                expectMinCoverage: number;
                configure: (scene: any, camera: any, plane: any) => void;
            };

            const specs: CaseSpec[] = [
                {
                    name: "StandardMaterial (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.StandardMaterial("std", scene);
                        mat.disableLighting = true;
                        mat.emissiveColor = new B.Color3(1, 1, 1);
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
                {
                    name: "PBRMaterial (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.PBRMaterial("pbr", scene);
                        mat.unlit = true;
                        mat.albedoColor = new B.Color3(1, 1, 1);
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
                {
                    name: "BackgroundMaterial (translated coverage parity)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.BackgroundMaterial("bg", scene);
                        mat.primaryColor = new B.Color3(1, 1, 1);
                        mat.enableNoise = false;
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
                {
                    name: "BackgroundMaterial (sub-ULP camera-relative precision)",
                    planeWidth: 0.7,
                    expectMinCoverage: 8,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.BackgroundMaterial("bgSmall", scene);
                        mat.primaryColor = new B.Color3(1, 1, 1);
                        mat.enableNoise = false;
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
                {
                    name: "BackgroundMaterial (camera-only renderPassId override, sub-ULP)",
                    planeWidth: 0.7,
                    expectMinCoverage: 8,
                    configure: (scene, camera, plane) => {
                        const std = new B.StandardMaterial("stdBase", scene);
                        std.disableLighting = true;
                        std.emissiveColor = new B.Color3(1, 1, 1);
                        std.backFaceCulling = false;
                        plane.material = std;

                        const bg = new B.BackgroundMaterial("bgOverride", scene);
                        bg.primaryColor = new B.Color3(1, 1, 1);
                        bg.enableNoise = false;
                        bg.backFaceCulling = false;
                        camera.renderPassId = engine.createRenderPassId("cameraColorOverridePass");
                        plane.setMaterialForRenderPass(camera.renderPassId, bg);
                    },
                },
                {
                    name: "SkyMaterial (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.SkyMaterial("sky", scene);
                        mat.luminance = 1;
                        mat.turbidity = 2;
                        mat.useSunPosition = true;
                        mat.sunPosition = new B.Vector3(1, 0.25, 0);
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
                {
                    name: "WaterMaterial local-space waves (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.WaterMaterial("waterLocal", scene);
                        mat.waveHeight = 0;
                        mat.windForce = 0;
                        mat.waterColor = new B.Color3(1, 1, 1);
                        mat.colorBlendFactor = 1;
                        mat.useWorldCoordinatesForWaveDeformation = false;
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
                {
                    name: "WaterMaterial world-space waves (translated)",
                    planeWidth: 1.5,
                    expectMinCoverage: 20,
                    configure: (scene, _camera, plane) => {
                        const mat = new B.WaterMaterial("waterWorld", scene);
                        mat.waveHeight = 0;
                        mat.windForce = 0;
                        mat.waterColor = new B.Color3(1, 1, 1);
                        mat.colorBlendFactor = 1;
                        mat.useWorldCoordinatesForWaveDeformation = true;
                        mat.backFaceCulling = false;
                        plane.material = mat;
                    },
                },
            ];

            const cases: ProjectionCoverageCase[] = [];

            for (const spec of specs) {
                const { scene, camera, plane, gbr, depthTexture } = createTestScene(spec.planeWidth);
                spec.configure(scene, camera, plane);
                cases.push(await waitAndCaptureAsync(spec.name, scene, camera, plane, gbr, depthTexture, spec.expectMinCoverage));
                scene.dispose();
            }

            // Frozen WaterMaterial: render in world-space, freeze, lock frozen effect, then toggle to local-space while frozen.
            // Color and G-buffer must stay aligned while frozen (world-space) and re-align in local-space after unfreezing.
            {
                const { scene, camera, plane, gbr, depthTexture } = createTestScene(1.5);
                const mat = new B.WaterMaterial("waterFrozenToggle", scene);
                mat.waveHeight = 0;
                mat.windForce = 0;
                mat.waterColor = new B.Color3(1, 1, 1);
                mat.colorBlendFactor = 1;
                mat.useWorldCoordinatesForWaveDeformation = true;
                mat.backFaceCulling = false;
                plane.material = mat;

                await waitAndCaptureAsync("WaterMaterial frozen warmup", scene, camera, plane, gbr, depthTexture, 20);
                mat.freeze();
                await waitAndCaptureAsync("WaterMaterial frozen lock", scene, camera, plane, gbr, depthTexture, 20);

                mat.useWorldCoordinatesForWaveDeformation = false;
                cases.push(await waitAndCaptureAsync("WaterMaterial frozen world->local toggle (frozen)", scene, camera, plane, gbr, depthTexture, 20));

                mat.unfreeze();
                cases.push(await waitAndCaptureAsync("WaterMaterial frozen world->local toggle (unfrozen)", scene, camera, plane, gbr, depthTexture, 20));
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
    expect(results.cases.map((c) => c.name)).toEqual([...ExpectedCaseNames]);
    for (const c of results.cases) {
        expect(c.colorCoveredPixels, `${c.name}: expected visible color coverage`).toBeGreaterThanOrEqual(c.expectMinCoverage);
        expect(c.geometryCoveredPixels, `${c.name}: expected matching geometry-buffer coverage count`).toBe(c.colorCoveredPixels);
        expect(c.mismatchedPixels, `${c.name}: expected zero mismatched coverage pixels between color and geometry passes`).toBe(0);
    }
    const frozenWater = results.cases.find((c) => c.name === "WaterMaterial frozen world->local toggle (frozen)")!;
    const unfrozenWater = results.cases.find((c) => c.name === "WaterMaterial frozen world->local toggle (unfrozen)")!;
    expect(frozenWater.colorCoveredPixels, "frozen world-space water should remain wider than unfrozen local-space water").toBeGreaterThan(unfrozenWater.colorCoveredPixels);
};
