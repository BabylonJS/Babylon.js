import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

interface ISsrNormalsScenario {
    title: string;
    /** Use the geometry buffer renderer, else the prepass renderer */
    geometryBuffer: boolean;
    /** Change the normals of the geometry buffer to world space by creating an IBL shadows pipeline */
    iblShadows?: boolean;
    /** Store the normals of the geometry buffer in an unsigned texture */
    unsignedNormals?: boolean;
    /** Use the screen space depth, which the geometry buffer stores after its normals */
    screenspaceDepth?: boolean;
}

const scenarios: ISsrNormalsScenario[] = [
    { title: "the normals of the geometry buffer change their space", geometryBuffer: true },
    { title: "an IBL shadows pipeline changes the space of the normals of the geometry buffer", geometryBuffer: true, iblShadows: true },
    { title: "the normals of the prepass renderer change their space", geometryBuffer: false },
    { title: "the normals of the geometry buffer are stored in an unsigned texture", geometryBuffer: true, unsignedNormals: true },
    {
        title: "the normals are stored in an unsigned texture and the depth in screen space",
        geometryBuffer: true,
        unsignedNormals: true,
        screenspaceDepth: true,
    },
];

/**
 * Render the reflections of a box in a mirror floor, change the way the renderer stores its normals under the SSR pipeline, and compare the
 * pictures with the ones of a pipeline created after the change.
 * @param engineName "webgl2" or "webgpu"
 */
export function testSsrNormalsChange(engineName: "webgl2" | "webgpu"): void {
    for (const scenario of scenarios) {
        test(`SSR keeps its reflections when ${scenario.title} on ${engineName}`, async ({ page }) => {
            await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
            await page.waitForSelector("#babylon-canvas");
            await page.waitForFunction(() => !!window.BABYLON?.IblShadowsRenderPipeline);
            await skipOnPublishedBuildsUpToAsync(page, "9.40.0");

            try {
                const unsupported = await page.evaluate(
                    async ({ engineName, scenario }) => {
                        const B = window.BABYLON;
                        const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
                        if (engineName === "webgpu") {
                            // the IBL shadows need more bytes per sample than the default limit of a device, and optional texture formats
                            const webgpuEngine = new B.WebGPUEngine(canvas, { antialias: false, setMaximumLimits: true, enableAllFeatures: true });
                            window.engine = webgpuEngine;
                            await webgpuEngine.initAsync();
                            if (scenario.iblShadows && !(webgpuEngine as any)._deviceEnabledExtensions.includes("texture-formats-tier1")) {
                                return "The voxel grid of the IBL shadows requires texture-formats-tier1";
                            }
                        } else {
                            window.engine = new B.Engine(canvas, false);
                        }
                        return window.engine.getCaps().textureFloatRender ? "" : "Requires float render targets";
                    },
                    { engineName, scenario }
                );
                test.skip(!!unsupported, unsupported);

                const results = await page.evaluate(
                    async ({ scenario }) => {
                        const B = window.BABYLON;
                        const engine = window.engine!;
                        engine.renderEvenInBackground = true;
                        engine.getCaps().parallelShaderCompile = undefined;
                        const [width, height] = [160, 100];
                        engine.setSize(width, height);

                        const createScene = (unsignedNormals: boolean) => {
                            const scene = new B.Scene(engine);
                            const camera = new B.ArcRotateCamera("camera", 0.6, 1.25, 12, B.Vector3.Zero(), scene);
                            new B.HemisphericLight("light", new B.Vector3(0, 1, 0), scene);
                            const floor = B.MeshBuilder.CreateGround("floor", { width: 14, height: 14 }, scene);
                            floor.position.y = -1;
                            const mirror = new B.PBRMaterial("mirror", scene);
                            mirror.metallic = 1;
                            mirror.roughness = 0;
                            floor.material = mirror;
                            const box = B.MeshBuilder.CreateBox("box", { size: 2.5 }, scene);
                            box.position.y = 1;
                            const red = new B.StandardMaterial("red", scene);
                            red.emissiveColor = B.Color3.Red();
                            box.material = red;
                            if (scenario.iblShadows) {
                                const faces = Array.from({ length: 6 }, () => new Float32Array(16 * 16 * 4).fill(1));
                                scene.environmentTexture = new B.RawCubeTexture(scene, faces, 16, B.Constants.TEXTUREFORMAT_RGBA, B.Constants.TEXTURETYPE_FLOAT);
                            }
                            if (unsignedNormals) {
                                scene.enableGeometryBufferRenderer(1, B.Constants.TEXTUREFORMAT_DEPTH16, {
                                    [B.GeometryBufferRenderer.NORMAL_TEXTURE_TYPE]: {
                                        textureType: B.Constants.TEXTURETYPE_UNSIGNED_INT_2_10_10_10_REV,
                                        textureFormat: B.Constants.TEXTUREFORMAT_RGBA,
                                    },
                                });
                            }
                            return { scene, camera, box };
                        };

                        const createSsr = (scene: any, camera: any, screenspaceDepth = false) => {
                            const ssr = new B.SSRRenderingPipeline("ssr", scene, [camera], scenario.geometryBuffer, B.Constants.TEXTURETYPE_UNSIGNED_BYTE, screenspaceDepth);
                            ssr.thickness = 0.5;
                            ssr.selfCollisionNumSkip = 2;
                            // the blur combiner reads the normals too, for the fresnel
                            ssr.blurDispersionStrength = 0.01;
                            ssr.useFresnel = true;
                            return ssr;
                        };

                        const captureAsync = async (scene: any) =>
                            await new Promise<Uint8Array>((resolve, reject) => {
                                const deadline = performance.now() + 20000;
                                let readyFrames = 0;
                                engine.runRenderLoop(() => {
                                    if (performance.now() > deadline) {
                                        engine.stopRenderLoop();
                                        reject(new Error("Not ready after 20 s"));
                                        return;
                                    }
                                    readyFrames = scene.isReady() ? readyFrames + 1 : 0;
                                    if (readyFrames === 5) {
                                        engine.stopRenderLoop();
                                        scene.onAfterRenderObservable.addOnce(() => {
                                            engine.readPixels(0, 0, width, height).then((data) => resolve(data as Uint8Array), reject);
                                        });
                                    }
                                    scene.render();
                                });
                            });

                        const countDifferentPixels = (a: Uint8Array, b: Uint8Array) => {
                            let count = 0;
                            for (let i = 0; i < a.length; i += 4) {
                                count += [0, 1, 2].some((channel) => Math.abs(a[i + channel] - b[i + channel]) > 10) ? 1 : 0;
                            }
                            return count;
                        };

                        // the picture with reflections, and the number of pixels that they change
                        const measureAsync = async (scene: any, ssr: any) => {
                            ssr.strength = 0;
                            const off = await captureAsync(scene);
                            ssr.strength = 1;
                            const picture = await captureAsync(scene);
                            return { picture, reflections: countDifferentPixels(picture, off) };
                        };

                        type Measure = Awaited<ReturnType<typeof measureAsync>>;
                        const compare = (measure: Measure, reference: Measure) => ({
                            reflections: measure.reflections,
                            expected: reference.reflections,
                            differentPixels: countDifferentPixels(measure.picture, reference.picture),
                        });

                        if (scenario.unsignedNormals) {
                            const measureSceneAsync = async (unsignedNormals: boolean, world: boolean) => {
                                const { scene, camera } = createScene(unsignedNormals);
                                const ssr = createSsr(scene, camera, unsignedNormals && scenario.screenspaceDepth);
                                scene.geometryBufferRenderer!.generateNormalsInWorldSpace = world;
                                const measure = await measureAsync(scene, ssr);
                                scene.dispose();
                                return measure;
                            };
                            const floatNormals = await measureSceneAsync(false, false);
                            return {
                                viewSpace: compare(await measureSceneAsync(true, false), floatNormals),
                                worldSpace: compare(await measureSceneAsync(true, true), floatNormals),
                            };
                        }

                        const { scene, camera, box } = createScene(false);
                        let ssr = createSsr(scene, camera);
                        const before = await measureAsync(scene, ssr);

                        const renderer = () => (scenario.geometryBuffer ? scene.geometryBufferRenderer! : scene.prePassRenderer!);
                        if (scenario.iblShadows) {
                            const shadows = new B.IblShadowsRenderPipeline("shadows", scene, { resolutionExp: 5 }, [camera]);
                            shadows.addShadowCastingMesh(box);
                            shadows.updateSceneBounds();
                            shadows.updateVoxelization();
                        } else {
                            renderer().generateNormalsInWorldSpace = true;
                        }
                        const changed = await measureAsync(scene, ssr);
                        ssr.dispose();
                        ssr = createSsr(scene, camera);
                        const rebuilt = await measureAsync(scene, ssr);

                        renderer().generateNormalsInWorldSpace = false;
                        const changedBack = await measureAsync(scene, ssr);

                        return {
                            worldSpace: compare(changed, rebuilt),
                            viewSpaceAgain: compare(changedBack, before),
                        };
                    },
                    { scenario }
                );

                const details = JSON.stringify(results);
                for (const { reflections, expected, differentPixels } of Object.values(results)) {
                    expect(expected, details).toBeGreaterThan(200);
                    expect(reflections, details).toBeGreaterThan(expected * 0.9);
                    // a few pixels on the edges of the reflections differ with the lower precision of the unsigned texture
                    expect(differentPixels, details).toBeLessThan(50);
                }
            } finally {
                await page.evaluate(evaluateDisposeEngine);
            }
        });
    }
}
