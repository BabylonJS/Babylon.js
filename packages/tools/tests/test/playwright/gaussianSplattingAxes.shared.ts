import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** What one pass stores at each point, compared with an empty corner of its image. */
type SplatSamples = {
    /** The center of the splat with equal scales. */
    circle: number;
    /** The splat stretched horizontally, one standard deviation of its long axis to the right of its center. */
    alongStretch: number;
    /** The same distance above its center, three standard deviations of its short axis away. */
    acrossStretch: number;
};

/** Everything the Gaussian splatting axes tests read back. */
export type GaussianSplattingAxesResults = {
    color: SplatSamples;
    depth: SplatSamples;
    shadow: SplatSamples;
    gpuErrors: string[];
};

/**
 * Render two splats in an orthographic view: one with equal scales, which is a circle on screen, and one stretched
 * exactly horizontally. Read back the canvas, the map of a depth renderer and the map of a shadow generator.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the values read back from each pass
 */
export const renderGaussianSplattingAxesAsync = async (page: Page, engineName: string): Promise<GaussianSplattingAxesResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.GaussianSplattingMesh);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const gpuErrors: string[] = [];
            const device = (engine as unknown as { _device?: GPUDevice })._device;
            device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

            // The camera and the light see the same square from the same side, in images of the same size: the axes of the
            // splats depend on float rounding, so on the size.
            const size = 512;
            const halfExtent = 1.5;
            engine.setSize(size, size);
            const scene = new B.Scene(engine);
            scene.clearColor = new B.Color4(0, 0, 0, 1);
            const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -5), scene);
            camera.mode = B.Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = camera.orthoBottom = -halfExtent;
            camera.orthoRight = camera.orthoTop = halfExtent;
            camera.maxZ = 10;
            const light = new B.DirectionalLight("light", new B.Vector3(0, 0, 1), scene);
            light.position = camera.position;
            light.autoUpdateExtends = false;
            light.orthoLeft = light.orthoBottom = -halfExtent;
            light.orthoRight = light.orthoTop = halfExtent;
            light.shadowMinZ = 1;
            light.shadowMaxZ = 10;

            // Position and scales (floats), color and rotation quaternion (w, x, y, z) (bytes)
            const data = new ArrayBuffer(64);
            const floats = new Float32Array(data);
            const bytes = new Uint8Array(data);
            floats.set([-0.75, 0, 0, 0.2, 0.2, 0.2]);
            bytes.set([255, 255, 255, 255, 255, 128, 128, 128], 24);
            // Taller than wide, turned by exactly 90 degrees around z
            floats.set([0.6, 0, 0, 0.1, 0.3, 0.1], 8);
            bytes.set([255, 255, 255, 255, 218, 128, 128, 218], 56);
            const splats = new B.GaussianSplattingMesh("splats", null, scene);
            splats.updateData(data);

            const generator = new B.ShadowGenerator(size, light);
            generator.setTransparencyShadow(true);
            generator.addShadowCaster(splats);
            const depthRenderer = scene.enableDepthRenderer();
            depthRenderer.forceDepthWriteTransparentMeshes = true;
            await scene.whenReadyAsync();

            // Read the canvas during a frame: a WebGPU canvas texture cannot be read once the frame is presented.
            let canvasPixels: Promise<ArrayBufferView>;
            scene.onAfterRenderObservable.addOnce(() => {
                canvasPixels = engine.readPixels(0, 0, size, size);
            });
            engine.beginFrame();
            scene.render();
            engine.endFrame();

            const sample = (pixels: ArrayBufferView): SplatSamples => {
                const values = pixels as Uint8Array | Float32Array;
                const channels = values.length / (size * size);
                const at = (x: number, y: number) => {
                    const toPixel = (coordinate: number) => Math.round((coordinate / halfExtent + 1) * 0.5 * size);
                    return Math.abs(values[(toPixel(y) * size + toPixel(x)) * channels] - values[0]);
                };
                return { circle: at(-0.75, 0), alongStretch: at(0.9, 0), acrossStretch: at(0.6, 0.3) };
            };
            const results = {
                color: sample(await canvasPixels!),
                depth: sample((await depthRenderer.getDepthMap().readPixels())!),
                shadow: sample((await generator.getShadowMap()!.readPixels())!),
                gpuErrors,
            };
            scene.dispose();
            return results;
        });
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/**
 * Expect every pass to draw the circle, and to stretch the other splat horizontally.
 * @param results the values read back from each pass
 */
export const expectGaussianSplattingAxes = ({ gpuErrors, color, depth, shadow }: GaussianSplattingAxesResults) => {
    expect.soft(gpuErrors).toEqual([]);
    // The splats are white, and both are 5 units away: 4/9 of the depth range of the camera and of the light.
    for (const [pass, samples, drawn] of [
        ["color", color, 100],
        ["depth map", depth, 0.1],
        ["shadow map", shadow, 0.1],
    ] as const) {
        expect.soft(samples.circle, `${pass}: splat with equal scales`).toBeGreaterThan(drawn);
        expect.soft(samples.alongStretch, `${pass}: along the stretched splat`).toBeGreaterThan(drawn);
        expect.soft(samples.acrossStretch, `${pass}: across the stretched splat`).toBeLessThan(drawn / 5);
    }
};
