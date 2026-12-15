import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

// A CPU SOG v3 mesh stores normalized bytes plus an opacityScale. The default Gaussian Splatting NodeMaterial must apply that
// scale (SplatReaderBlock), so it renders before the final clamp instead of ~36% dimmer.
for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`${engineName} NodeMaterial applies the SOG v3 opacity scale before the final clamp`, async ({ page }) => {
        test.setTimeout(60000);
        const config = getGlobalConfig();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
        await page.goto(config.baseUrl + "/empty.html");
        await page.waitForFunction(() => window.BABYLON?.Tools);
        if (engineName === "webgpu") {
            const supported = await page.evaluate(async () => !!navigator.gpu && !!(await navigator.gpu.requestAdapter()));
            test.skip(!supported, "WebGPU is not available");
        }
        await page.evaluate(evaluateInitEngineForVisualization, {
            engineName,
            useLargeWorldRendering: false,
            useReverseDepthBuffer: "false",
            useNonCompatibilityMode: "false",
            baseUrl: config.baseUrl,
        });

        const result = await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const width = 256;
            const height = 128;
            engine.setSize(width, height);
            const scene = new B.Scene(engine);
            scene.clearColor = new B.Color4(0, 0, 0, 1);
            const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -6), scene);
            camera.setTarget(B.Vector3.Zero());

            const mesh = new B.GaussianSplattingMesh("node", null, scene, true);
            mesh.disableDepthSort = true;
            const data = new ArrayBuffer(32);
            new Float32Array(data).set([1.5, 0, 0, 0.5, 0.5, 0.5]);
            new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
            mesh.updateData(data, undefined, { flipY: false, opacityScale: 1 });
            const nodeMaterial = new B.NodeMaterial("gsNode", scene);
            B.SetToDefaultGaussianSplatting(nodeMaterial);
            nodeMaterial.build(false);
            mesh.material = nodeMaterial;

            const redSum = async (opacityScale: number) => {
                mesh.opacityScale = opacityScale;
                for (let frame = 0; frame < 20; frame++) {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                }
                engine.beginFrame();
                scene.render();
                engine.endFrame();
                const pixels = await engine.readPixels(0, 0, width, height);
                let sum = 0;
                for (let i = 0; i < width * height; i++) {
                    sum += pixels[i * 4];
                }
                return sum;
            };
            const byte204 = await redSum(1);
            const byte255 = await redSum((255 / 204) ** 2);
            return { byte204, byte255 };
        });
        expect(errors).toEqual([]);
        expect(result.byte204).toBeGreaterThan(1000);
        // Without the scale in SplatReaderBlock both meshes render identically (ratio 1)
        expect(result.byte255 / result.byte204).toBeGreaterThan(1.3);
    });
}
