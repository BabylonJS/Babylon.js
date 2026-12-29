import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/**
 * Render a strip of red splats between a spot light and a white floor, seen from above, and read back the canvas, the shadow of the strip and its
 * depth: without clip planes, then in the same scene with a clip plane of the scene, and then also with one of the splat material.
 * @param engineName "webgl2" or "webgpu"
 */
export function testGaussianSplattingClipPlanes(engineName: "webgl2" | "webgpu"): void {
    test("Gaussian splats are clipped in their depth and in their shadow as on the canvas on " + engineName, async ({ page }) => {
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
                scene.clearColor = new B.Color4(0.2, 0.3, 0.5, 1);
                const camera = new B.FreeCamera("camera", new B.Vector3(-2, 12, 0), scene);
                camera.rotation.x = Math.PI / 2;
                camera.minZ = 1;
                camera.maxZ = 20;

                // The strip covers -1.5 < x < 1.5 and -0.5 < z < 0.5 at a height of 4. Each splat takes 32 bytes: its position and
                // scale (6 floats), its color and its rotation (8 bytes)
                const height = 4;
                const [columns, rows] = [60, 20];
                const data = new ArrayBuffer(columns * rows * 32);
                const floats = new Float32Array(data);
                const bytes = new Uint8Array(data);
                for (let i = 0; i < columns * rows; i++) {
                    floats.set([(i % columns) * 0.05 - 1.475, height, Math.floor(i / columns) * 0.05 - 0.475, 0.03, 0.03, 0.03], i * 8);
                    bytes.set([255, 0, 0, 255, 255, 128, 128, 128], i * 32 + 24);
                }
                const splats = new B.GaussianSplattingMesh("splats", null, scene);
                splats.updateData(data, undefined, { flipY: false });

                // The light shines toward -x, so that the clip plane of the scene (x > 0.5) does not cut the floor in the shadow
                const light = new B.SpotLight("light", new B.Vector3(8, 12, 0), new B.Vector3(-1, -1, 0), Math.PI / 2, 1, scene);
                light.shadowMinZ = 1;
                light.shadowMaxZ = 30;
                const shadowGenerator = new B.ShadowGenerator(1024, light);
                shadowGenerator.setTransparencyShadow(true);
                shadowGenerator.addShadowCaster(splats);
                const floor = B.MeshBuilder.CreateGround("floor", { width: 16, height: 8 }, scene);
                floor.receiveShadows = true;
                const floorMaterial = new B.StandardMaterial("floor", scene);
                floorMaterial.specularColor = B.Color3.Black();
                floor.material = floorMaterial;

                const depthRenderer = scene.enableDepthRenderer(camera, false, true);
                depthRenderer.forceDepthWriteTransparentMeshes = true;
                const depthMap = depthRenderer.getDepthMap();
                const shadowMap = shadowGenerator.getShadowMap()!;

                type Vector3 = InstanceType<typeof B.Vector3>;
                // The left, middle and right third of the strip, and where the light through each of them reaches the floor
                const thirds = [-1, 0, 1].map((x) => new B.Vector3(x, height, 0));
                const shadows = thirds.map((point) => B.Vector3.Lerp(light.position, point, light.position.y / (light.position.y - height)));
                const besideShadow = new B.Vector3(-4, 0, 2);

                // The green channel tells the red splats from the floor and the background, and the lit floor from the shadow
                const readAsync = async (point: Vector3) => {
                    const viewport = camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight());
                    const projected = B.Vector3.Project(point, B.Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport);
                    // The scene is symmetric in z: the result does not depend on the order of the rows
                    const [x, y] = [Math.round(projected.x), Math.round(projected.y)];
                    const [color, depth] = await Promise.all([engine.readPixels(x, y, 1, 1), depthMap.readPixels(0, 0, null, true, false, x, y, 1, 1)!]);
                    return { green: new Uint8Array(color.buffer, color.byteOffset, 4)[1], depth: (depth as Float32Array)[0] };
                };
                const captureAsync = async () => {
                    const reads = await new Promise<ReturnType<typeof readAsync>[]>((resolve, reject) => {
                        const deadline = performance.now() + 20000;
                        let readyFrames = 0;
                        engine.runRenderLoop(() => {
                            // An error thrown in the render loop does not reject the promise by itself
                            try {
                                if (performance.now() > deadline) {
                                    throw new Error("Not ready after 20 s");
                                }
                                readyFrames = scene.isReady() && depthMap.isReadyForRendering() && shadowMap.isReadyForRendering() ? readyFrames + 1 : 0;
                                if (readyFrames === 3) {
                                    engine.stopRenderLoop();
                                    // A WebGPU canvas can only be read during the frame
                                    scene.onAfterRenderObservable.addOnce(() => resolve([...thirds, ...shadows, besideShadow].map(readAsync)));
                                }
                                scene.render();
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const points = await Promise.all(reads);
                    return {
                        canvas: points.slice(0, 3).map(({ green }) => green),
                        depth: points.slice(0, 3).map(({ depth }) => depth),
                        shadow: points.slice(3, 6).map(({ green }) => green),
                        floor: points[6],
                    };
                };

                const unclipped = await captureAsync();
                scene.clipPlane = new B.Plane(1, 0, 0, -0.5);
                const sceneClipPlane = await captureAsync();
                splats.material!.clipPlane2 = new B.Plane(-1, 0, 0, -0.5);
                const sceneAndMaterialClipPlanes = await captureAsync();
                scene.dispose();
                return { captures: { unclipped, sceneClipPlane, sceneAndMaterialClipPlanes }, gpuErrors };
            });

            const details = JSON.stringify(results);
            const { unclipped, sceneClipPlane, sceneAndMaterialClipPlanes } = results.captures;
            expect(results.gpuErrors).toEqual([]);
            for (const [{ canvas, depth, shadow, floor }, visible] of [
                [unclipped, [true, true, true]],
                [sceneClipPlane, [true, true, false]],
                [sceneAndMaterialClipPlanes, [false, true, false]],
            ] as const) {
                const visibleIn = {
                    canvas: canvas.map((green) => green < 40),
                    depth: depth.map((value) => value < floor.depth - 0.1),
                    shadow: shadow.map((green) => green < floor.green * 0.5),
                };
                expect(visibleIn, details).toEqual({ canvas: visible, depth: visible, shadow: visible });
            }
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
