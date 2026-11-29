import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`A screenshot camera renders when SSAO2 is attached to the viewport on ${engineName}`, async ({ page }) => {
        const { baseUrl } = getGlobalConfig();
        await page.goto(baseUrl + "/empty.html");
        await page.waitForFunction(() => window.BABYLON?.SSAO2RenderingPipeline);
        if (engineName === "webgpu") {
            const supported = await page.evaluate(() => window.BABYLON.WebGPUEngine.IsSupportedAsync);
            test.skip(!supported, "WebGPU is not available");
        }

        const result = await page.evaluate(async (engineName) => {
            const B = window.BABYLON;
            const canvas = document.getElementById("babylon-canvas") as HTMLCanvasElement;
            const engine = engineName === "webgpu" ? new B.WebGPUEngine(canvas, { antialias: false }) : new B.Engine(canvas, false);
            if (engine instanceof B.WebGPUEngine) {
                await engine.initAsync();
            }

            const scene = new B.Scene(engine);
            try {
                scene.clearColor = new B.Color4(0, 0, 1, 1);
                const viewport = new B.FreeCamera("viewport", new B.Vector3(0, 0, -6), scene);
                viewport.setTarget(B.Vector3.Zero());
                const capture = new B.FreeCamera("capture", viewport.position.clone(), scene);
                capture.setTarget(B.Vector3.Zero());

                const box = B.MeshBuilder.CreateBox("box", { size: 2 }, scene);
                const material = new B.StandardMaterial("red", scene);
                material.emissiveColor = new B.Color3(1, 0, 0);
                box.material = material;

                new B.SSAO2RenderingPipeline("SSAO on viewport", scene, 0.5, [viewport]);
                const combine = viewport._postProcesses.find((postProcess) => postProcess?.name === "ssaoCombine");
                if (!combine) {
                    throw new Error("The viewport SSAO2 combine pass is missing");
                }

                const renderWithSSAO = () => new Promise<void>((resolve) => combine.onAfterRenderObservable.addOnce(() => resolve()));
                await scene.whenReadyAsync(true);
                engine.runRenderLoop(() => scene.render());
                await renderWithSSAO();

                const size = 128;
                const pixels = await new Promise<{ center: number[]; corner: number[] }>((resolve, reject) =>
                    B.CreateScreenshotUsingRenderTarget(
                        engine,
                        capture,
                        { width: size, height: size },
                        undefined,
                        "image/png",
                        1,
                        false,
                        undefined,
                        false,
                        true,
                        true,
                        undefined,
                        undefined,
                        (width, height, data) => {
                            const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
                            const rgba = data as Uint8Array;
                            resolve({ center: Array.from(rgba.slice(center, center + 4)), corner: Array.from(rgba.slice(0, 4)) });
                        },
                        10000,
                        () => reject(new Error("Screenshot did not become ready"))
                    )
                );

                await renderWithSSAO();
                return { ...pixels, activeCamera: scene.activeCamera?.name, captureHasPostProcesses: capture._postProcesses.some(Boolean) };
            } finally {
                engine.stopRenderLoop();
                scene.dispose();
                engine.dispose();
            }
        }, engineName);

        expect(result.center).toEqual([255, 0, 0, 255]);
        expect(result.corner).toEqual([0, 0, 255, 255]);
        expect(result.activeCamera).toBe("viewport");
        expect(result.captureHasPostProcesses).toBe(false);
    });
}
