import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Count the pixels of the SSR reflections and of the IBL shadows when the two pipelines share the geometry buffer, in every order that used to
 * need more bytes per sample than a WebGPU device has, and compare with a geometry buffer created in advance with small formats.
 * @param engineName "webgl2" or "webgpu"
 * @param maxBytes maxColorAttachmentBytesPerSample of the WebGPU device (32 is what a device has when nothing is asked for)
 */
export function testGeometryBufferAttachmentBytes(engineName: "webgl2" | "webgpu", maxBytes?: 32 | 64): void {
    const limit = maxBytes ? ` with ${maxBytes} bytes per sample` : "";
    test(`SSR and IBL shadows share the geometry buffer on ${engineName}${limit}`, async ({ page }) => {
        test.setTimeout(120000);
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.IblShadowsRenderPipeline);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        if (maxBytes) {
            const adapterMaxBytes = await page.evaluate(async () => (await (navigator as any).gpu?.requestAdapter())?.limits.maxColorAttachmentBytesPerSample ?? 0);
            test.skip(adapterMaxBytes < maxBytes, "The WebGPU adapter does not have this limit");
        }

        try {
            const results = await page.evaluate(
                async ({ engineName, maxBytes }) => {
                    const B = window.BABYLON;
                    const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
                    const errors: string[] = [];
                    let engine: any;
                    if (engineName === "webgpu") {
                        const requiredLimits = { maxColorAttachmentBytesPerSample: maxBytes! };
                        engine = new B.WebGPUEngine(canvas, { antialias: false, enableAllFeatures: true, deviceDescriptor: { requiredLimits } });
                        await engine.initAsync();
                        engine._device.addEventListener("uncapturederror", (event: any) => errors.push(event.error.message));
                    } else {
                        engine = new B.Engine(canvas, false, { preserveDrawingBuffer: true });
                    }
                    window.engine = engine;
                    if (maxBytes && !engine._deviceEnabledExtensions.includes("texture-formats-tier1")) {
                        return { values: [], errors, unsupported: "The voxel grid of the IBL shadows requires texture-formats-tier1" };
                    }
                    if (!engine.getCaps().textureFloatRender) {
                        return { values: [], errors, unsupported: "Requires float render targets" };
                    }
                    engine.renderEvenInBackground = true;
                    engine.onEffectErrorObservable.add(({ errors: error }: any) => errors.push(error));
                    const [width, height] = [400, 300];
                    engine.setSize(width, height);

                    let scene: any;
                    const framesAsync = async (count: number) => {
                        for (let i = 0; i < count; i++) {
                            await new Promise((resolve) => scene.onAfterRenderObservable.addOnce(resolve));
                        }
                    };
                    const captureAsync = async (): Promise<Uint8Array> => {
                        await framesAsync(30);
                        return await new Promise((resolve) =>
                            scene.onAfterRenderObservable.addOnce(async () => {
                                const pixels = await engine.readPixels(0, 0, width, height);
                                resolve(new Uint8Array(pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.byteLength)));
                            })
                        );
                    };
                    const countDifferentPixels = (a: Uint8Array, b: Uint8Array, threshold: number) => {
                        let count = 0;
                        for (let i = 0; i < a.length; i += 4) {
                            count += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > threshold ? 1 : 0;
                        }
                        return count;
                    };

                    // A box above a floor: a mirror one for the reflections, a rough one for the shadows
                    const createScene = (shadows: boolean) => {
                        scene = new B.Scene(engine);
                        scene.clearColor = new B.Color4(0.1, 0.1, 0.1, 1);
                        const camera = new B.ArcRotateCamera("camera", 0.6, 1.25, 12, B.Vector3.Zero(), scene);
                        const floor = B.MeshBuilder.CreateGround("floor", { width: 14, height: 14 }, scene);
                        floor.position.y = -1;
                        const floorMaterial = new B.PBRMaterial("floor", scene);
                        floorMaterial.metallic = shadows ? 0 : 1;
                        floorMaterial.roughness = shadows ? 1 : 0;
                        floor.material = floorMaterial;
                        const box = B.MeshBuilder.CreateBox("box", { size: 2.5 }, scene);
                        box.position.y = 1;
                        const red = new B.PBRMaterial("red", scene);
                        red.albedoColor = B.Color3.Red();
                        red.emissiveColor = new B.Color3(0.8, 0, 0);
                        red.metallic = 0;
                        red.roughness = 1;
                        box.material = red;
                        if (!shadows) {
                            new B.HemisphericLight("light", new B.Vector3(0, 1, 0), scene);
                        }
                        const faces = Array.from({ length: 6 }, () => new Float32Array(16 * 16 * 4).fill(1));
                        scene.environmentTexture = new B.RawCubeTexture(scene, faces, 16, B.Constants.TEXTUREFORMAT_RGBA, B.Constants.TEXTURETYPE_FLOAT);

                        let ssr: any = null;
                        const createSsr = (useScreenspaceDepth = false) => {
                            ssr?.dispose();
                            ssr = new B.SSRRenderingPipeline("ssr", scene, [camera], true, undefined, useScreenspaceDepth);
                            ssr.step = 1;
                            ssr.maxDistance = 100;
                            ssr.thickness = 0.5;
                            ssr.selfCollisionNumSkip = 2;
                            ssr.blurDispersionStrength = 0;
                        };
                        let ibl: any = null;
                        const createIblShadows = () => {
                            ibl = new B.IblShadowsRenderPipeline("ibl shadows", scene, { resolutionExp: 5 }, [camera]);
                            ibl.addShadowCastingMesh(box);
                            ibl.addShadowReceivingMaterial(floorMaterial);
                            ibl.updateSceneBounds();
                            ibl.updateVoxelization();
                        };
                        engine.runRenderLoop(() => scene.render());

                        const countAsync = async () => {
                            await scene.whenReadyAsync();
                            await framesAsync(30);
                            if (shadows) {
                                if (ssr) {
                                    ssr.strength = 0;
                                }
                                ibl.shadowOpacity = 1;
                                const on = await captureAsync();
                                ibl.shadowOpacity = 0;
                                return countDifferentPixels(on, await captureAsync(), 6);
                            }
                            ssr.strength = 1;
                            const on = await captureAsync();
                            ssr.strength = 0;
                            return countDifferentPixels(on, await captureAsync(), 30);
                        };
                        return { createSsr, createIblShadows, countAsync };
                    };

                    type Setup = (pipelines: ReturnType<typeof createScene>) => void | Promise<void>;
                    const renderAsync = async (shadows: boolean, setup: Setup) => {
                        const pipelines = createScene(shadows);
                        await setup(pipelines);
                        const pixels = await pipelines.countAsync();
                        const textures: any[] = scene.geometryBufferRenderer.getGBuffer().textures.slice(0, -1);
                        const defaults = textures.every((texture) => {
                            const internalTexture = texture.getInternalTexture();
                            return internalTexture.type === B.Constants.TEXTURETYPE_FLOAT && internalTexture.format === B.Constants.TEXTUREFORMAT_RGBA;
                        });
                        engine.stopRenderLoop();
                        scene.dispose();
                        return { pixels, defaults };
                    };

                    // The geometry buffer of the controls, with small formats created in advance
                    const createSmallGeometryBuffer = () => {
                        const format = (textureType: number, textureFormat: number) => ({ textureType, textureFormat, samplingMode: B.Constants.TEXTURE_NEAREST_SAMPLINGMODE });
                        const { TEXTURETYPE_FLOAT: float, TEXTURETYPE_HALF_FLOAT: half, TEXTUREFORMAT_R: r, TEXTUREFORMAT_RG: rg, TEXTUREFORMAT_RGBA: rgba } = B.Constants;
                        const G = B.GeometryBufferRenderer;
                        scene.enableGeometryBufferRenderer(1, B.Constants.TEXTUREFORMAT_DEPTH32_FLOAT, {
                            [G.DEPTH_TEXTURE_TYPE]: format(float, r),
                            [G.NORMAL_TEXTURE_TYPE]: format(half, rgba),
                            [G.POSITION_TEXTURE_TYPE]: format(half, rgba),
                            [G.VELOCITY_LINEAR_TEXTURE_TYPE]: format(half, rg),
                            [G.REFLECTIVITY_TEXTURE_TYPE]: format(half, rgba),
                            [G.SCREENSPACE_DEPTH_TEXTURE_TYPE]: format(float, r),
                        });
                    };

                    const controls = {
                        reflections: await renderAsync(false, (p) => {
                            createSmallGeometryBuffer();
                            p.createSsr();
                        }),
                        reflectionsWithIblShadows: await renderAsync(false, (p) => {
                            createSmallGeometryBuffer();
                            p.createIblShadows();
                            p.createSsr();
                        }),
                        shadows: await renderAsync(true, (p) => {
                            createSmallGeometryBuffer();
                            p.createIblShadows();
                        }),
                    };

                    const cases: Array<{ name: string; control: keyof typeof controls; setup: Setup }> = [
                        { name: "SSR", control: "reflections", setup: (p) => p.createSsr() },
                        { name: "IBL shadows", control: "shadows", setup: (p) => p.createIblShadows() },
                        {
                            name: "IBL shadows, then SSR",
                            control: "reflectionsWithIblShadows",
                            setup: (p) => {
                                p.createIblShadows();
                                p.createSsr();
                            },
                        },
                        {
                            name: "IBL shadows, then SSR with screen space depth",
                            control: "shadows",
                            setup: (p) => {
                                p.createIblShadows();
                                p.createSsr(true);
                            },
                        },
                    ];
                    // The others need more than 32 bytes even with the smallest formats
                    if (maxBytes === 32) {
                        cases.push({
                            name: "IBL shadows, then an output that does not fit",
                            control: "shadows",
                            setup: async (p) => {
                                p.createIblShadows();
                                await scene.whenReadyAsync();
                                try {
                                    scene.geometryBufferRenderer.enableReflectivity = true;
                                    errors.push("The reflectivity fits");
                                } catch {
                                    // expected, and the shadows stay
                                }
                            },
                        });
                    } else {
                        cases.push(
                            {
                                name: "SSR with position and velocity",
                                control: "reflections",
                                setup: (p) => {
                                    p.createSsr();
                                    scene.geometryBufferRenderer.enablePosition = true;
                                    scene.geometryBufferRenderer.enableVelocity = true;
                                },
                            },
                            {
                                name: "SSR, then IBL shadows",
                                control: "reflectionsWithIblShadows",
                                setup: async (p) => {
                                    p.createSsr();
                                    await scene.whenReadyAsync();
                                    p.createIblShadows();
                                },
                            },
                            {
                                name: "SSR with screen space depth, then IBL shadows",
                                control: "shadows",
                                setup: async (p) => {
                                    p.createSsr(true);
                                    await scene.whenReadyAsync();
                                    p.createIblShadows();
                                },
                            }
                        );
                    }

                    const values = [];
                    for (const { name, control, setup } of cases) {
                        values.push({ name, control: controls[control].pixels, ...(await renderAsync(control === "shadows", setup)) });
                    }
                    return { values, errors, unsupported: "" };
                },
                { engineName, maxBytes }
            );

            test.skip(!!results.unsupported, results.unsupported);
            const details = JSON.stringify(results);
            expect(results.errors, details).toEqual([]);
            for (const { name, control, pixels } of results.values) {
                expect(control, details).toBeGreaterThan(1000);
                expect(pixels, `${name}: ${details}`).toBeGreaterThan(control * 0.8);
            }
            // The formats only get smaller where they do not fit otherwise
            if (!maxBytes) {
                expect(results.values[0].defaults, details).toBe(true);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
