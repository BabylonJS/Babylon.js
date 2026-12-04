import { expect, test } from "@playwright/test";
import { evaluateDisposeEngine, evaluateInitEngine, getGlobalConfig } from "@tools/test-tools";
import { type WebGPUEngine } from "core/Engines/webgpuEngine";

for (const cascaded of [false, true]) {
    test(`WebGPU moving directional light reuses the pass direction (${cascaded ? "cascaded" : "regular"} shadows)`, async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
        await page.waitForSelector("#babylon-canvas");
        await page.waitForFunction(() => !!window.BABYLON?.WebGPUEngine);
        await page.evaluate(evaluateInitEngine, { engineName: "webgpu", baseUrl: getGlobalConfig().baseUrl });

        try {
            const result = await page.evaluate(async (cascaded) => {
                const B = window.BABYLON;
                const engine = window.engine as WebGPUEngine;
                const scene = new B.Scene(engine);
                const camera = new B.FreeCamera("camera", new B.Vector3(0, 12, -22), scene);
                camera.setTarget(B.Vector3.Zero());
                camera.minZ = 0.3;
                camera.maxZ = 80;
                const light = new B.DirectionalLight("sun", new B.Vector3(0.3, -1, 0.3), scene);
                light.position.set(-10, 20, -12);
                const material = new B.StandardMaterial("caster", scene);
                const casters = Array.from({ length: 20 }, (_, i) => {
                    const box = B.MeshBuilder.CreateBox("caster" + i, { size: 1 }, scene);
                    box.position.set((i % 5) - 2, 0.5, Math.floor(i / 5) - 1.5);
                    box.material = material;
                    return box;
                });

                const queue = engine._device.queue;
                const originalWrite = queue.writeBuffer;
                let writes = 0;
                queue.writeBuffer = (...args: Parameters<GPUQueue["writeBuffer"]>) => {
                    writes++;
                    Reflect.apply(originalWrite, queue, args);
                };

                const render = () => {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                };

                const sample = async (custom: boolean) => {
                    const generator = cascaded ? new B.CascadedShadowGenerator(128, light) : new B.ShadowGenerator(128, light);
                    if (generator instanceof B.CascadedShadowGenerator) {
                        generator.numCascades = 4;
                    }
                    // This filter lets us compare the nonempty shadow-map color attachment rather than a depth-only attachment.
                    generator.filter = B.ShadowGenerator.FILTER_NONE;
                    generator.normalBias = 0.1;
                    if (custom) {
                        // Use the same shader via the custom path to get a reference with the legacy per-draw uniform.
                        generator.customShaderOptions = { shaderName: "shadowMap" };
                    }
                    for (const caster of casters) {
                        generator.addShadowCaster(caster);
                    }
                    light.direction.set(0.3, -1, 0.3);
                    await scene.whenReadyAsync();
                    for (let i = 0; i < 4; i++) {
                        render();
                    }
                    const shadowMap = generator.getShadowMap()!;
                    const maps = [];
                    for (let layer = 0; layer < (cascaded ? 4 : 1); layer++) {
                        const pixels = await shadowMap.readPixels(layer);
                        maps.push(Array.from(pixels as Float32Array));
                    }

                    const moving = [];
                    for (let frame = 0; frame < 6; frame++) {
                        light.direction.set(0.31 + 0.002 * frame, -1, 0.3);
                        writes = 0;
                        render();
                        moving.push(writes);
                    }

                    generator.dispose();
                    return { maps, moving };
                };

                try {
                    const normal = await sample(false);
                    const custom = await sample(true);
                    const visible = custom.maps.some((map) => map.some((value, index) => index % 4 === 0 && value !== map[0]));
                    const differing = custom.maps.map((map, layer) => map.filter((value, index) => Math.abs(value - normal.maps[layer][index]) > 0.001).length / map.length);
                    return { visible, differing, normal: normal.moving, custom: custom.moving };
                } finally {
                    queue.writeBuffer = originalWrite;
                    scene.dispose();
                }
            }, cascaded);

            expect(result.visible).toBe(true);
            for (const difference of result.differing) {
                expect(difference).toBeLessThan(0.003);
            }
            expect(Math.min(...result.custom) - Math.max(...result.normal)).toBeGreaterThanOrEqual(10);
        } finally {
            await page.evaluate(evaluateDisposeEngine);
        }
    });
}
