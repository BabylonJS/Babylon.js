import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Render a strip of splats in front of a wall and read back its depth in three places: with the material of the splat mesh, then in the same scene
 * with a node material, and with a clip plane of the node material.
 * @param engineName "webgl2" or "webgpu"
 */
export function testGaussianSplattingNodeMaterialDepth(engineName: "webgl2" | "webgpu"): void {
    test("The depth of Gaussian splats is rendered with a node material on " + engineName, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.GaussianSplattingMesh);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngine, { engineName });

        try {
            test.skip(!(await page.evaluate(() => window.engine!.getCaps().textureFloatRender)), "Requires float render targets");

            const results = await page.evaluate(async () => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const gpuErrors: string[] = [];
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                const scene = new B.Scene(engine);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -6), scene);
                camera.minZ = 1;
                camera.maxZ = 12;
                const wall = B.MeshBuilder.CreatePlane("wall", { size: 20 }, scene);
                wall.position.z = 4;

                // The strip covers -1.5 < x < 1.5 and -0.5 < y < 0.5. Each splat takes 32 bytes: its position and scale (6 floats), its color
                // and its rotation (8 bytes)
                const [columns, rows] = [60, 20];
                const data = new ArrayBuffer(columns * rows * 32);
                const floats = new Float32Array(data);
                const bytes = new Uint8Array(data);
                for (let i = 0; i < columns * rows; i++) {
                    floats.set([(i % columns) * 0.05 - 1.475, Math.floor(i / columns) * 0.05 - 0.475, 0, 0.03, 0.03, 0.03], i * 8);
                    bytes.set([255, 0, 0, 255, 255, 128, 128, 128], i * 32 + 24);
                }
                const splats = new B.GaussianSplattingMesh("splats", null, scene);
                splats.updateData(data, undefined, { flipY: false });

                const depthRenderer = scene.enableDepthRenderer(camera, false, true);
                depthRenderer.forceDepthWriteTransparentMeshes = true;
                const depthMap = depthRenderer.getDepthMap();

                // The left, middle and right third of the strip
                const captureAsync = async () => {
                    await new Promise<void>((resolve, reject) => {
                        const deadline = performance.now() + 20000;
                        let readyFrames = 0;
                        engine.runRenderLoop(() => {
                            // An error thrown in the render loop does not reject the promise by itself
                            try {
                                if (performance.now() > deadline) {
                                    throw new Error("Not ready after 20 s");
                                }
                                readyFrames = scene.isReady() && depthMap.isReadyForRendering() ? readyFrames + 1 : 0;
                                scene.render();
                                if (readyFrames === 3) {
                                    engine.stopRenderLoop();
                                    resolve();
                                }
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
                    return await Promise.all(
                        [-1, 0, 1].map(async (x) => {
                            const projected = B.Vector3.Project(new B.Vector3(x, 0, 0), B.Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport);
                            // The scene is symmetric in y: the result does not depend on the order of the rows
                            const pixel = await depthMap.readPixels(0, 0, null, true, false, Math.round(projected.x), Math.round(projected.y), 1, 1)!;
                            return (pixel as Float32Array)[0];
                        })
                    );
                };

                const splatMaterial = await captureAsync();
                const material = new B.NodeMaterial("node", scene);
                material.mode = B.NodeMaterialModes.GaussianSplatting;
                B.SetToDefaultGaussianSplatting(material);
                material.build();
                splats.material = material;
                const nodeMaterial = await captureAsync();
                material.clipPlane = new B.Plane(1, 0, 0, -0.5);
                const clipPlane = await captureAsync();
                scene.dispose();
                return { captures: { splatMaterial, nodeMaterial, clipPlane }, gpuErrors };
            });

            const details = JSON.stringify(results);
            const { splatMaterial, nodeMaterial, clipPlane } = results.captures;
            expect(results.gpuErrors).toEqual([]);
            const [splatDepth] = splatMaterial;
            const wallDepth = clipPlane[2];
            expect(splatDepth, details).toBeLessThan(wallDepth - 0.1);
            expect(splatMaterial, details).toEqual([splatDepth, splatDepth, splatDepth]);
            expect(nodeMaterial, details).toEqual(splatMaterial);
            expect(clipPlane, details).toEqual([splatDepth, splatDepth, wallDepth]);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
