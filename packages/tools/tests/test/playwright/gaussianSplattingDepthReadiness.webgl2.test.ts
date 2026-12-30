import { expect, test } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

test("executeWhenReady fires while a scene with Gaussian splats and a depth renderer is rendered", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.GaussianSplattingMesh);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName: "webgl2" });

    try {
        const fired = await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine as InstanceType<typeof B.Engine>;
            // The engine of the tests compiles its shaders one by one. In parallel, an effect is not ready right after it is created.
            const parallelShaderCompile = engine._gl.getExtension("KHR_parallel_shader_compile");
            if (!parallelShaderCompile) {
                return undefined;
            }
            engine.getCaps().parallelShaderCompile = parallelShaderCompile;

            const scene = new B.Scene(engine);
            new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
            const data = new ArrayBuffer(32);
            new Float32Array(data).set([0, 0, 0, 0.5, 0.5, 0.5]);
            new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
            new B.GaussianSplattingMesh("splats", null, scene).updateData(data);
            scene.enableDepthRenderer();
            engine.runRenderLoop(() => scene.render());

            // The scene checks its readiness every 16 ms in the first second, so sometimes twice between two frames. Then it checks
            // every 100 ms, and at least one frame is rendered between two checks.
            const start = performance.now();
            scene.addIsReadyCheck({ isReady: () => performance.now() - start > 1500 });
            const result = await new Promise<boolean>((resolve) => {
                setTimeout(() => resolve(false), 8000);
                scene.executeWhenReady(() => resolve(true));
            });
            engine.stopRenderLoop();
            scene.dispose();
            return result;
        });
        test.skip(fired === undefined, "Requires KHR_parallel_shader_compile");
        expect(fired).toBe(true);
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
});
