import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

// A hosted MRT atlas (reserveStreamingPart) keeps colors in a half-float/float attachment. writeSplats receives raw .splat bytes,
// so they must be converted to normalized values before upload (uploading raw bytes would corrupt the attachment).
for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`${engineName} hosted atlas writeSplats converts byte colors for the float color attachment`, async ({ page }) => {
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

            const compound = new B.GaussianSplattingMesh("hosted", null, scene, true);
            const part = compound.reserveStreamingPart(2);
            // Splat 0: color bytes (200, 100, 50, 204); splat 1: (255, 255, 255, 255). Two small splats, one left and one right.
            const data = new ArrayBuffer(64);
            new Float32Array(data, 0, 6).set([-1.5, 0, 0, 0.5, 0.5, 0.5]);
            new Float32Array(data, 32, 6).set([1.5, 0, 0, 0.5, 0.5, 0.5]);
            new Uint8Array(data).set([200, 100, 50, 204, 255, 128, 128, 128], 24);
            new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 56);
            part.writeSplats(0, 2, data);
            part.setActiveRanges([{ offset: 0, count: 2 }]);

            const colorsTexture = part.colorsTexture!;
            const colorType = colorsTexture.getInternalTexture()!.type;
            const raw = (await colorsTexture.readPixels()) as ArrayBufferView;
            const toFloat = (v: number) => {
                if (raw instanceof Float32Array) {
                    return v;
                }
                if (raw instanceof Uint16Array) {
                    // half-float decode
                    const e = (v >> 10) & 0x1f;
                    const m = v & 0x3ff;
                    const s = v & 0x8000 ? -1 : 1;
                    return e === 0 ? s * Math.pow(2, -14) * (m / 1024) : s * Math.pow(2, e - 15) * (1 + m / 1024);
                }
                return v / 255;
            };
            const arr = raw as unknown as ArrayLike<number>;
            const texels = [0, 1].map((i) => [0, 1, 2, 3].map((c) => toFloat(arr[i * 4 + c])));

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
            const maxRed = (x0: number, x1: number) => {
                let max = 0;
                for (let y = 0; y < height; y++) {
                    for (let x = x0; x < x1; x++) {
                        max = Math.max(max, pixels[(y * width + x) * 4]);
                    }
                }
                return max;
            };
            return {
                colorType,
                floatType: B.Constants.TEXTURETYPE_FLOAT,
                halfType: B.Constants.TEXTURETYPE_HALF_FLOAT,
                texels,
                leftRed: maxRed(0, width / 2),
                rightRed: maxRed(width / 2, width),
            };
        });
        expect(errors).toEqual([]);
        // Bytes must have been converted to normalized float values, not uploaded as raw 0..255 / reinterpreted bits.
        expect([result.floatType, result.halfType]).toContain(result.colorType);
        const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
        expect(near(result.texels[0][0], 200 / 255)).toBe(true);
        expect(near(result.texels[0][1], 100 / 255)).toBe(true);
        expect(near(result.texels[0][2], 50 / 255)).toBe(true);
        expect(near(result.texels[0][3], 204 / 255)).toBe(true);
        expect(near(result.texels[1][0], 1)).toBe(true);
        expect(near(result.texels[1][3], 1)).toBe(true);
        // Both splats render (a corrupted attachment would render nothing or saturate uniformly). The absolute level of the
        // non-saturated left splat differs between WebGL2 and WebGPU for plain CPU meshes too, so only a floor is asserted.
        expect(result.leftRed).toBeGreaterThan(20);
        expect(result.rightRed).toBeGreaterThan(200);
        expect(result.leftRed).toBeLessThan(result.rightRed);
    });
}
