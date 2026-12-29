import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Render the reflections of a ball in a mirror floor (its front) and in a mirror wall behind it (its back), with every way to store the normals
 * that SSR supports, and compare the pictures with the one of signed normals in view space.
 * @param engineName "webgl2" or "webgpu"
 */
export function testSsrBackfaceNormals(engineName: "webgl2" | "webgpu"): void {
    test("SSR removes the same back faces for every space and encoding of the normals on " + engineName, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.FrameGraphSSRRenderingPipelineTask);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            test.skip(!(await page.evaluate(() => window.engine!.getCaps().textureFloatRender)), "Requires float render targets");

            const results = await page.evaluate(async () => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const [width, height] = [160, 100];
                engine.setSize(width, height);

                let shaderError: string | null = null;
                engine.onEffectErrorObservable.add(({ errors }) => {
                    shaderError ??= errors;
                });

                // Stores the signed view space normals of the geometry renderer in another space or encoding. A pixel without geometry stays 0.
                B.ShaderStore.ShadersStore["storeNormalFragmentShader"] = `
                    uniform sampler2D textureSampler;
                    uniform mat4 invView;
                    uniform vec2 worldUnsigned;
                    void main() {
                        vec3 normal = texelFetch(textureSampler, ivec2(gl_FragCoord.xy), 0).xyz;
                        if (dot(normal, normal) > 0.0) {
                            normal = worldUnsigned.x > 0.0 ? (invView * vec4(normal, 0.0)).xyz : normal;
                            normal = worldUnsigned.y > 0.0 ? normal * 0.5 + 0.5 : normal;
                        }
                        gl_FragColor = vec4(normal, 1.0);
                    }`;
                B.ShaderStore.ShadersStoreWGSL["storeNormalFragmentShader"] = `
                    var textureSampler: texture_2d<f32>;
                    uniform invView: mat4x4f;
                    uniform worldUnsigned: vec2f;
                    @fragment
                    fn main(input: FragmentInputs) -> FragmentOutputs {
                        var normal = textureLoad(textureSampler, vec2i(fragmentInputs.position.xy), 0).xyz;
                        if (dot(normal, normal) > 0.0) {
                            normal = select(normal, (uniforms.invView * vec4f(normal, 0.0)).xyz, uniforms.worldUnsigned.x > 0.0);
                            normal = select(normal, normal * 0.5 + 0.5, uniforms.worldUnsigned.y > 0.0);
                        }
                        fragmentOutputs.color = vec4f(normal, 1.0);
                    }`;

                const renderAsync = async (world: boolean, unsigned: boolean) => {
                    const scene = new B.Scene(engine);
                    const camera = new B.ArcRotateCamera("camera", -1.2, 1.3, 9, new B.Vector3(0, 0.8, 0), scene);
                    new B.HemisphericLight("light", new B.Vector3(0, 1, -0.5), scene);

                    const mirror = new B.PBRMaterial("mirror", scene);
                    mirror.metallic = 1;
                    mirror.roughness = 0;
                    const floor = B.MeshBuilder.CreateGround("floor", { width: 8, height: 8 }, scene);
                    floor.material = mirror;
                    const wall = B.MeshBuilder.CreateBox("wall", { width: 8, height: 4, depth: 0.2 }, scene);
                    wall.position.set(0, 2, 3);
                    wall.material = mirror;
                    const ball = B.MeshBuilder.CreateSphere("ball", { diameter: 1.6 }, scene);
                    ball.position.set(1.2, 0.8, 0.6);
                    const green = new B.StandardMaterial("green", scene);
                    green.diffuseColor = B.Color3.Green();
                    green.specularColor = B.Color3.Black();
                    ball.material = green;
                    const objectList = { meshes: scene.meshes, particleSystems: [] };

                    const frameGraph = new B.FrameGraph(scene);
                    const createTexture = (name: string, format: number, type: number) =>
                        frameGraph.textureManager.createRenderTargetTexture(name, {
                            size: { width: 100, height: 100 },
                            sizeIsPercentage: true,
                            options: { createMipMaps: false, types: [type], formats: [format], samples: 1, useSRGBBuffers: [false], creationFlags: [0], labels: [name] },
                        });

                    const geometry = new B.FrameGraphGeometryRendererTask("geometry", frameGraph, scene);
                    geometry.camera = camera;
                    geometry.objectList = objectList;
                    geometry.textureDescriptions = [
                        { type: B.Constants.PREPASS_DEPTH_TEXTURE_TYPE, textureType: B.Constants.TEXTURETYPE_FLOAT, textureFormat: B.Constants.TEXTUREFORMAT_RED },
                        { type: B.Constants.PREPASS_NORMAL_TEXTURE_TYPE, textureType: B.Constants.TEXTURETYPE_HALF_FLOAT, textureFormat: B.Constants.TEXTUREFORMAT_RGBA },
                        { type: B.Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE, textureType: B.Constants.TEXTURETYPE_UNSIGNED_BYTE, textureFormat: B.Constants.TEXTUREFORMAT_RGBA },
                    ];
                    frameGraph.addTask(geometry);

                    const storeNormal = new B.FrameGraphCustomPostProcessTask("storeNormal", frameGraph, {
                        fragmentShader: "storeNormal",
                        uniforms: ["invView", "worldUnsigned"],
                        shaderLanguage: engine.isWebGPU ? B.ShaderLanguage.WGSL : B.ShaderLanguage.GLSL,
                    });
                    storeNormal.sourceTexture = geometry.geometryViewNormalTexture;
                    storeNormal.targetTexture = createTexture("normal", B.Constants.TEXTUREFORMAT_RGBA, B.Constants.TEXTURETYPE_FLOAT);
                    storeNormal.onApplyObservable.add((effect) => {
                        effect.setMatrix("invView", B.Matrix.Invert(camera.getViewMatrix()));
                        effect.setFloat2("worldUnsigned", +world, +unsigned);
                    });
                    frameGraph.addTask(storeNormal);

                    const clear = new B.FrameGraphClearTextureTask("clear", frameGraph);
                    clear.targetTexture = createTexture("color", B.Constants.TEXTUREFORMAT_RGBA, B.Constants.TEXTURETYPE_HALF_FLOAT);
                    clear.depthTexture = createTexture("depth", B.Constants.TEXTUREFORMAT_DEPTH32_FLOAT, B.Constants.TEXTURETYPE_FLOAT);
                    clear.clearDepth = true;
                    frameGraph.addTask(clear);

                    const objects = new B.FrameGraphObjectRendererTask("objects", frameGraph, scene);
                    objects.targetTexture = clear.outputTexture;
                    objects.depthTexture = clear.outputDepthTexture;
                    objects.camera = camera;
                    objects.objectList = objectList;
                    frameGraph.addTask(objects);

                    const ssr = new B.FrameGraphSSRRenderingPipelineTask("ssr", frameGraph);
                    ssr.sourceTexture = objects.outputTexture;
                    ssr.normalTexture = storeNormal.outputTexture;
                    ssr.depthTexture = geometry.geometryViewDepthTexture;
                    ssr.reflectivityTexture = geometry.geometryReflectivityTexture;
                    ssr.camera = camera;
                    ssr.ssr.thickness = 0.4;
                    ssr.ssr.normalsAreInWorldSpace = world;
                    ssr.ssr.normalsAreUnsigned = unsigned;
                    frameGraph.addTask(ssr);

                    const copy = new B.FrameGraphCopyToBackbufferColorTask("copy", frameGraph);
                    copy.sourceTexture = ssr.outputTexture;
                    frameGraph.addTask(copy);

                    await frameGraph.buildAsync();
                    scene.frameGraph = frameGraph;

                    const captureAsync = async () =>
                        await new Promise<Uint8Array>((resolve, reject) => {
                            const deadline = performance.now() + 20000;
                            let readyFrames = 0;
                            engine.runRenderLoop(() => {
                                if (shaderError || performance.now() > deadline) {
                                    engine.stopRenderLoop();
                                    reject(new Error(shaderError ?? "Not ready after 20 s"));
                                    return;
                                }
                                readyFrames = scene.isReady() && frameGraph.isReady() ? readyFrames + 1 : 0;
                                if (readyFrames === 3) {
                                    engine.stopRenderLoop();
                                    scene.onAfterRenderObservable.addOnce(() => {
                                        engine.readPixels(0, 0, width, height).then((data) => resolve(data as Uint8Array), reject);
                                    });
                                }
                                scene.render();
                            });
                        });

                    const off = await captureAsync();
                    ssr.ssr.attenuateBackfaceReflection = true;
                    const on = await captureAsync();
                    scene.dispose();
                    return { off, on };
                };

                const countDifferentPixels = (a: Uint8Array, b: Uint8Array) => {
                    let count = 0;
                    for (let i = 0; i < a.length; i += 4) {
                        count += [0, 1, 2].some((channel) => Math.abs(a[i + channel] - b[i + channel]) > 10) ? 1 : 0;
                    }
                    return count;
                };
                const viewSigned = await renderAsync(false, false);
                const compareAsync = async (world: boolean, unsigned: boolean) => {
                    const { off, on } = await renderAsync(world, unsigned);
                    return { off: countDifferentPixels(off, viewSigned.off), on: countDifferentPixels(on, viewSigned.on) };
                };
                return {
                    removedPixels: countDifferentPixels(viewSigned.off, viewSigned.on),
                    worldSigned: await compareAsync(true, false),
                    viewUnsigned: await compareAsync(false, true),
                    worldUnsigned: await compareAsync(true, true),
                };
            });

            const details = JSON.stringify(results);
            const { removedPixels, ...comparisons } = results;
            // The option removes the reflection in the wall
            expect(removedPixels, details).toBeGreaterThan(100);
            for (const { off, on } of Object.values(comparisons)) {
                expect(off, details).toBeLessThan(10);
                expect(on, details).toBeLessThan(10);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
