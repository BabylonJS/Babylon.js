import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";
import { type Color3 } from "core/Maths/math.color";

// Rendering group 0 draws with a small scissor rectangle, which is then disabled. Group 1 draws a plane that covers the whole canvas
// in the same render pass: it must not stay clipped to the rectangle of group 0. There is no depth clear between the groups, as a clear
// can start a new render pass, whose scissor state is reset.
// readPixels() returns the raw bytes of the swap chain, which are BGRA on a bgra8unorm canvas: green is the second byte in both orders.

for (const compatibilityMode of [true, false]) {
    test(`WebGPU draws to the whole canvas after disableScissor in the same render pass (compatibilityMode = ${compatibilityMode})`, async ({ page }) => {
        await page.goto(`${getGlobalConfig().baseUrl}/empty.html`, { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
        await page.evaluate(evaluateInitEngine, { engineName: "webgpu" });

        try {
            const result = await page.evaluate(async (compatibilityMode) => {
                const BABYLON = window.BABYLON;
                const engine = window.engine as WebGPUEngine;
                engine.compatibilityMode = compatibilityMode;

                const scene = new BABYLON.Scene(engine);
                scene.clearColor = new BABYLON.Color4(1, 0, 0, 1);
                new BABYLON.FreeCamera("camera", new BABYLON.Vector3(0, 0, -2), scene);

                const unlit = (name: string, color: Color3) => {
                    const material = new BABYLON.StandardMaterial(name, scene);
                    material.disableLighting = true;
                    material.emissiveColor = color;
                    return material;
                };
                BABYLON.MeshBuilder.CreateBox("clipped", { size: 0.2 }, scene).material = unlit("blue", BABYLON.Color3.Blue());
                const plane = BABYLON.MeshBuilder.CreatePlane("fullscreen", { size: 50 }, scene);
                plane.position.z = -0.5;
                plane.renderingGroupId = 1;
                plane.material = unlit("green", BABYLON.Color3.Green());

                scene.setRenderingAutoClearDepthStencil(1, false, false, false);
                scene.onBeforeRenderingGroupObservable.add((info) => {
                    if (info.renderingGroupId === 0) {
                        engine.enableScissor(0, 0, 8, 8);
                    }
                });
                scene.onAfterRenderingGroupObservable.add((info) => {
                    if (info.renderingGroupId === 0) {
                        engine.disableScissor();
                    }
                });

                const gpuErrors: string[] = [];
                engine._device.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                await scene.whenReadyAsync();
                const width = engine.getRenderWidth();
                const height = engine.getRenderHeight();
                let pixels: Uint8Array | null = null;
                for (let frame = 0; frame < 3; frame++) {
                    engine.beginFrame();
                    scene.render();
                    const read = engine.readPixels(0, 0, width, height);
                    engine.endFrame();
                    pixels = (await read) as Uint8Array;
                }
                await engine._device.queue.onSubmittedWorkDone();

                let green = 0;
                for (let i = 0; i < width * height; i++) {
                    if (pixels![i * 4 + 1] > 200 && pixels![i * 4] < 50 && pixels![i * 4 + 2] < 50) {
                        green++;
                    }
                }
                return { greenFraction: green / (width * height), gpuErrors };
            }, compatibilityMode);

            expect(result.gpuErrors).toEqual([]);
            expect(result.greenFraction).toBe(1);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
