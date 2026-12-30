import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Render splats and a box with a custom shader, which both cast their shadow through a ShadowDepthWrapper, above a white floor seen from above, with
 * a point light and with soft transparent shadows, and read back the floor in the shadow and beside it. A custom shader can have its own dither
 * functions, with the names of the ones of the shadows: its shadow is still drawn with the latter.
 * @param engineName "webgl2" or "webgpu"
 */
export function testShadowDepthWrapperLights(engineName: "webgl2" | "webgpu"): void {
    test("Shadow depth wrappers support point lights and soft transparent shadows on " + engineName, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.GaussianSplattingMesh);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const results = await page.evaluate(async () => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const errors: string[] = [];
                engine.onEffectErrorObservable.add(({ errors: effectErrors }) => errors.push(effectErrors));
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => errors.push((event as GPUUncapturedErrorEvent).error.message));

                type Scene = InstanceType<typeof B.Scene>;
                const lightPosition = new B.Vector3(8, 12, 0);
                // The casters are 1 unit wide, at a height of 4: the light through their center reaches the floor at x = -4
                const height = 4;
                const floorPoints = { shadow: new B.Vector3(-4, 0, 0), beside: new B.Vector3(-4, 0, 2.5) };

                const createSplats = (scene: Scene) => {
                    // Each splat takes 32 bytes: its position and scale (6 floats), its color and its rotation (8 bytes)
                    const size = 20;
                    const data = new ArrayBuffer(size * size * 32);
                    const floats = new Float32Array(data);
                    const bytes = new Uint8Array(data);
                    for (let i = 0; i < size * size; i++) {
                        floats.set([(i % size) * 0.05 - 0.475, height, Math.floor(i / size) * 0.05 - 0.475, 0.03, 0.03, 0.03], i * 8);
                        bytes.set([255, 0, 0, 255, 255, 128, 128, 128], i * 32 + 24);
                    }
                    const splats = new B.GaussianSplattingMesh("splats", null, scene);
                    splats.updateData(data, undefined, { flipY: false });
                    return splats;
                };
                const createBox = (scene: Scene, declarations = { wgsl: "", glsl: "" }) => {
                    const box = B.MeshBuilder.CreateBox("box", { size: 1 }, scene);
                    box.position.y = height;
                    const wgsl = {
                        vertexSource: `
                            attribute position: vec3f;
                            uniform world: mat4x4f;
                            uniform viewProjection: mat4x4f;
                            @vertex
                            fn main(input: VertexInputs) -> FragmentInputs {
                                let worldPos = uniforms.world * vec4f(vertexInputs.position, 1.0);
                                vertexOutputs.position = uniforms.viewProjection * worldPos;
                            }`,
                        fragmentSource: `
                            ${declarations.wgsl}
                            @fragment
                            fn main(input: FragmentInputs) -> FragmentOutputs {
                                let alpha = 0.9;
                                fragmentOutputs.color = vec4f(1.0, 0.0, 0.0, alpha);
                            }`,
                    };
                    const glsl = {
                        vertexSource: `
                            precision highp float;
                            attribute vec3 position;
                            uniform mat4 world;
                            uniform mat4 viewProjection;
                            void main() {
                                vec4 worldPos = world * vec4(position, 1.0);
                                gl_Position = viewProjection * worldPos;
                            }`,
                        fragmentSource: `
                            precision highp float;
                            ${declarations.glsl}
                            void main() {
                                float alpha = 0.9;
                                gl_FragColor = vec4(1.0, 0.0, 0.0, alpha);
                            }`,
                    };
                    const material = new B.ShaderMaterial("custom", scene, engine.isWebGPU ? wgsl : glsl, {
                        attributes: ["position"],
                        uniforms: ["world", "viewProjection"],
                        needAlphaBlending: true,
                        shaderLanguage: engine.isWebGPU ? B.ShaderLanguage.WGSL : B.ShaderLanguage.GLSL,
                    });
                    material.shadowDepthWrapper = new B.ShadowDepthWrapper(material, scene);
                    box.material = material;
                    return box;
                };
                // A shadow drawn with these would be empty: they discard every pixel. GLSL only accepts them with other parameters
                const createBoxWithDitherHelpers = (scene: Scene) =>
                    createBox(scene, {
                        wgsl: `
                            uniform softTransparentShadowSM: vec2f;
                            fn bayerDither2(p: vec2f) -> f32 { return 64.0; }
                            fn bayerDither8(p: vec2f) -> f32 { return 64.0; }`,
                        glsl: `
                            float bayerDither2(vec2 p, float scale) { return 64.0 * scale; }
                            float bayerDither8(vec2 p, float scale) { return 64.0 * scale; }`,
                    });

                const renderAsync = async (createCaster: typeof createSplats | typeof createBox, pointLight: boolean) => {
                    const scene = new B.Scene(engine);
                    const camera = new B.FreeCamera("camera", new B.Vector3(-2, 12, 0), scene);
                    camera.rotation.x = Math.PI / 2;
                    const light = pointLight
                        ? new B.PointLight("light", lightPosition, scene)
                        : new B.SpotLight("light", lightPosition, new B.Vector3(-1, -1, 0), Math.PI / 2, 1, scene);
                    light.shadowMinZ = 1;
                    light.shadowMaxZ = 30;
                    const floor = B.MeshBuilder.CreateGround("floor", { width: 16, height: 8 }, scene);
                    floor.receiveShadows = true;
                    const floorMaterial = new B.StandardMaterial("floor", scene);
                    floorMaterial.specularColor = B.Color3.Black();
                    floor.material = floorMaterial;

                    const shadowGenerator = new B.ShadowGenerator(1024, light);
                    shadowGenerator.transparencyShadow = true;
                    shadowGenerator.enableSoftTransparentShadow = !pointLight;
                    shadowGenerator.addShadowCaster(createCaster(scene));
                    const shadowMap = shadowGenerator.getShadowMap()!;

                    // The scene is symmetric in z: the result does not depend on the order of the rows
                    const readAsync = async (point: InstanceType<typeof B.Vector3>) => {
                        const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
                        const { x, y } = B.Vector3.Project(point, B.Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport);
                        const pixels = await engine.readPixels(Math.round(x) - 4, Math.round(y) - 4, 8, 8);
                        // The green channel: WebGPU may read back BGRA
                        return new Uint8Array(pixels.buffer, pixels.byteOffset, 256).reduce((sum, value, index) => (index % 4 === 1 ? sum + value : sum), 0) / 64;
                    };
                    const reads = await new Promise<Promise<number>[]>((resolve, reject) => {
                        const deadline = performance.now() + 10000;
                        let readyFrames = 0;
                        engine.runRenderLoop(() => {
                            // An error thrown in the render loop does not reject the promise by itself
                            try {
                                // A shader that does not compile is never ready: its error is reported
                                const failed = errors.length > 0 || performance.now() > deadline;
                                readyFrames = scene.isReady() && shadowMap.isReadyForRendering() ? readyFrames + 1 : 0;
                                if (readyFrames === 3 || failed) {
                                    engine.stopRenderLoop();
                                    // A WebGPU canvas can only be read during the frame
                                    scene.onAfterRenderObservable.addOnce(() => resolve([floorPoints.shadow, floorPoints.beside].map(readAsync)));
                                }
                                scene.render();
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const [shadow, beside] = await Promise.all(reads);
                    scene.dispose();
                    return { shadow, beside, errors: errors.splice(0) };
                };

                return {
                    "splats, point light": await renderAsync(createSplats, true),
                    "splats, soft transparent shadow": await renderAsync(createSplats, false),
                    "custom shader, point light": await renderAsync(createBox, true),
                    "custom shader, soft transparent shadow": await renderAsync(createBox, false),
                    "custom shader with its own dither functions, soft transparent shadow": await renderAsync(createBoxWithDitherHelpers, false),
                };
            });

            for (const [name, { shadow, beside, errors }] of Object.entries(results)) {
                expect.soft(errors, name).toEqual([]);
                expect.soft(beside, `${name}: lit floor`).toBeGreaterThan(50);
                expect.soft(shadow, `${name}: floor in the shadow`).toBeLessThan(beside * 0.5);
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
