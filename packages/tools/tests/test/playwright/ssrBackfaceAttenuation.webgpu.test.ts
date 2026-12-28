import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

test("SSR removes only the reflections of back faces with attenuateBackfaceReflection", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });

    try {
        const { off, turnedOn, on } = await page.evaluate(async () => {
            const BABYLON = window.BABYLON;
            const engine = window.engine!;
            const [width, height] = [160, 100];
            engine.setSize(width, height);
            const scene = new BABYLON.Scene(engine);
            const camera = new BABYLON.ArcRotateCamera("camera", -1.9, 1.15, 9, new BABYLON.Vector3(0, 0.8, 0), scene);
            new BABYLON.HemisphericLight("light", new BABYLON.Vector3(0, 1, -0.5), scene);

            // A green ball between the camera and a mirror wall, on a mirror floor
            const mirror = new BABYLON.PBRMaterial("mirror", scene);
            mirror.metallic = 1;
            mirror.roughness = 0;
            const floor = BABYLON.MeshBuilder.CreateGround("floor", { width: 8, height: 8 }, scene);
            floor.material = mirror;
            const wall = BABYLON.MeshBuilder.CreateBox("wall", { width: 8, height: 4, depth: 0.2 }, scene);
            wall.position.set(0, 2, 3);
            wall.material = mirror;
            const ball = BABYLON.MeshBuilder.CreateSphere("ball", { diameter: 1.6 }, scene);
            ball.position.set(1.2, 0.8, 0.6);
            const green = new BABYLON.StandardMaterial("green", scene);
            green.diffuseColor = BABYLON.Color3.Green();
            green.specularColor = BABYLON.Color3.Black();
            ball.material = green;

            let shaderError: string | null = null;
            engine.onEffectErrorObservable.add(({ errors }) => {
                shaderError ??= errors;
            });

            const createPipeline = (attenuateBackfaceReflection: boolean) => {
                const ssr = new BABYLON.SSRRenderingPipeline("ssr", scene, [camera]);
                ssr.thickness = 0.4;
                ssr.attenuateBackfaceReflection = attenuateBackfaceReflection;
                return ssr;
            };
            const renderAsync = async (ssr: InstanceType<typeof BABYLON.SSRRenderingPipeline>) => {
                const pixels = await new Promise<Uint8Array>((resolve, reject) => {
                    const deadline = performance.now() + 20000;
                    let readyFrames = 0;
                    engine.runRenderLoop(() => {
                        if (shaderError || performance.now() > deadline) {
                            engine.stopRenderLoop();
                            reject(new Error(shaderError ?? "Not ready after 20 s"));
                            return;
                        }
                        // The effects of the pipeline are created by its first renders, and again when the option changes
                        readyFrames = scene.isReady() && ssr.isReady() ? readyFrames + 1 : 0;
                        if (readyFrames === 3) {
                            engine.stopRenderLoop();
                            scene.onAfterRenderObservable.addOnce(() => {
                                engine.readPixels(0, 0, width, height).then((data) => resolve(data as Uint8Array), reject);
                            });
                        }
                        scene.render();
                    });
                });
                // The mean green of a square of 6 x 6 pixels, as the reflections are dithered
                const greenAt = (left: number, top: number) => {
                    let sum = 0;
                    for (let y = top; y < top + 6; y++) {
                        for (let x = left; x < left + 6; x++) {
                            sum += pixels[(y * width + x) * 4 + 1];
                        }
                    }
                    return sum / 36;
                };
                return {
                    ball: greenAt(88, 40),
                    // The wall reflects the back of the ball, which is not on the screen: SSR draws its front instead
                    inWall: greenAt(76, 29),
                    inFloor: greenAt(88, 63),
                };
            };

            const ssr = createPipeline(false);
            const off = await renderAsync(ssr);
            ssr.attenuateBackfaceReflection = true;
            const turnedOn = await renderAsync(ssr);
            ssr.dispose();
            return { off, turnedOn, on: await renderAsync(createPipeline(true)) };
        });

        const details = JSON.stringify({ off, turnedOn, on });
        expect(off.inWall, details).toBeGreaterThan(40);
        expect(off.inFloor, details).toBeGreaterThan(40);
        for (const attenuated of [turnedOn, on]) {
            expect(attenuated.inWall, details).toBeLessThan(5);
            expect(Math.abs(attenuated.inFloor - off.inFloor), details).toBeLessThan(2);
            expect(Math.abs(attenuated.ball - off.ball), details).toBeLessThan(2);
        }
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});
