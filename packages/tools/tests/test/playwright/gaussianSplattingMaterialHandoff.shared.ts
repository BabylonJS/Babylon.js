import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Render plain splats and a compound mesh that share a material, and other splats with their own one, then dispose the plain splats and
 * after them the material of the other ones, and read the canvas at each step.
 * @param engineName "webgl2" or "webgpu"
 */
export function testGaussianSplattingMaterialHandoff(engineName: "webgl2" | "webgpu"): void {
    test("A Gaussian splatting material draws the splats of another format, and none once it is disposed, on " + engineName, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.GaussianSplattingCompoundMesh);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            const results = await page.evaluate(async () => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const gpuErrors: string[] = [];
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                const scene = new B.Scene(engine);
                scene.clearColor = new B.Color4(1, 1, 1, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -6), scene);
                // A default material of the application. It does not read the instance attributes, so it shows on the quads of the splats
                const [vertexSource, fragmentSource] = engine.isWebGPU
                    ? [
                          `attribute position: vec3f; uniform worldViewProjection: mat4x4f;
                          @vertex fn main(input: VertexInputs) -> FragmentInputs {
                              vertexOutputs.position = uniforms.worldViewProjection * vec4f(vertexInputs.position, 1.0);
                          }`,
                          `@fragment fn main(input: FragmentInputs) -> FragmentOutputs { fragmentOutputs.color = vec4f(1.0, 0.0, 1.0, 1.0); }`,
                      ]
                    : [
                          `attribute vec3 position; uniform mat4 worldViewProjection;
                          void main() { gl_Position = worldViewProjection * vec4(position, 1.0); }`,
                          `void main() { gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0); }`,
                      ];
                const shaderLanguage = engine.isWebGPU ? B.ShaderLanguage.WGSL : B.ShaderLanguage.GLSL;
                const options = { attributes: ["position"], uniforms: ["worldViewProjection"], shaderLanguage };
                scene.defaultMaterial = new B.ShaderMaterial("default", scene, { vertexSource, fragmentSource }, options);
                scene.defaultMaterial.backFaceCulling = false;

                // A square of green splats around (x, y). Each splat takes 32 bytes: its position and scale (6 floats), its color and its
                // rotation (8 bytes)
                const createSplats = (name: string, x: number, y: number) => {
                    const size = 8;
                    const data = new ArrayBuffer(size * size * 32);
                    const floats = new Float32Array(data);
                    const bytes = new Uint8Array(data);
                    for (let i = 0; i < size * size; i++) {
                        floats.set([x + (i % size) * 0.06 - 0.21, y + Math.floor(i / size) * 0.06 - 0.21, 0, 0.05, 0.05, 0.05], i * 8);
                        bytes.set([0, 255, 0, 255, 255, 128, 128, 128], i * 32 + 24);
                    }
                    const mesh = new B.GaussianSplattingMesh(name, null, scene, true);
                    mesh.updateData(data, undefined, { flipY: false });
                    return mesh;
                };

                const plain = createSplats("plain", -1.5, 1);
                const compound = new B.GaussianSplattingCompoundMesh("compound", null, scene);
                // The part is moved: a shader for splats without parts would draw it in the middle
                compound.addPart(createSplats("part", 0, 1)).position.x = 1.5;
                const other = createSplats("other", 0, -1);

                const shared = new B.GaussianSplattingMaterial("shared", scene);
                plain.material = shared;
                compound.material = shared;

                const places = [new B.Vector3(-1.5, 1, 0), new B.Vector3(0, 1, 0), new B.Vector3(1.5, 1, 0), new B.Vector3(0, -1, 0)];
                const readAsync = async (point: InstanceType<typeof B.Vector3>) => {
                    const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
                    const projected = B.Vector3.Project(point, B.Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport);
                    // The rows of the canvas are read from the bottom on WebGL only
                    const y = engine.isWebGPU ? projected.y : engine.getRenderHeight() - projected.y;
                    const buffer = await engine.readPixels(Math.round(projected.x), Math.round(y), 1, 1);
                    const [r, g, b] = new Uint8Array(buffer.buffer, buffer.byteOffset, 4);
                    // Only colors that read the same in RGBA and BGRA, the order of a WebGPU canvas
                    const channels = [r > 200, g > 200, b > 200].map(Number).join("");
                    return ({ "111": "none", "010": "splats", "101": "default material" } as Record<string, string>)[channels] ?? `${r},${g},${b}`;
                };
                const captureAsync = async () => {
                    const reads = await new Promise<Promise<string>[]>((resolve, reject) => {
                        const deadline = performance.now() + 20000;
                        let readyFrames = 0;
                        engine.runRenderLoop(() => {
                            // An error thrown in the render loop does not reject the promise by itself
                            try {
                                if (performance.now() > deadline) {
                                    throw new Error("Not ready after 20 s");
                                }
                                readyFrames = scene.isReady() ? readyFrames + 1 : 0;
                                if (readyFrames === 10) {
                                    engine.stopRenderLoop();
                                    // A WebGPU canvas can only be read during the frame
                                    scene.onAfterRenderObservable.addOnce(() => resolve(places.map(readAsync)));
                                }
                                scene.render();
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const [left, middle, right, bottom] = await Promise.all(reads);
                    return { left, middle, right, bottom };
                };

                const before = await captureAsync();
                plain.dispose();
                const handedOver = await captureAsync();
                other.material!.dispose();
                const disposed = await captureAsync();
                scene.dispose();
                return { captures: { before, handedOver, disposed }, gpuErrors };
            });

            expect(results.gpuErrors).toEqual([]);
            expect(results.captures).toEqual({
                before: { left: "splats", middle: "none", right: "none", bottom: "splats" },
                handedOver: { left: "none", middle: "none", right: "splats", bottom: "splats" },
                disposed: { left: "none", middle: "none", right: "splats", bottom: "none" },
            });
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
