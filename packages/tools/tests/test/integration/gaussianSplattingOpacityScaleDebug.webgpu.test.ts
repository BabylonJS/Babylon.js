import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

// Debug opacity-range filters compare the final opacity (normalized bytes * the part's opacity scale), so a CPU SOG v3 splat
// (byte 255, scale (255/204)^2 => A = 1.5625) matches the same splat decoded on the GPU. Saturate mode must not exceed 1.
for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`${engineName} debug opacity culling uses the SOG v3 opacity range`, async ({ page }) => {
        test.setTimeout(60000);
        const config = getGlobalConfig();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(message.text());
            }
        });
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

            const mesh = new B.GaussianSplattingMesh("v3", null, scene, true);
            mesh.disableDepthSort = true;
            const data = new ArrayBuffer(32);
            new Float32Array(data).set([1.5, 0, 0, 0.5, 0.5, 0.5]);
            new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
            mesh.updateData(data, undefined, { flipY: false, opacityScale: (255 / 204) ** 2 });

            const centerRed = async () => {
                for (let frame = 0; frame < 150; frame++) {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                }
                engine.beginFrame();
                scene.render();
                engine.endFrame();
                const pixels = await engine.readPixels(0, 0, width, height);
                let max = 0;
                for (let i = 0; i < width * height; i++) {
                    max = Math.max(max, pixels[i * 4]);
                }
                return max;
            };

            const baseline = await centerRed();
            const plugin = new B.GaussianSplattingDebugger();
            plugin.addMesh(mesh);
            plugin.opacityCulling = { min: 1.2, max: 2 };
            const inside = await centerRed();
            plugin.opacityCulling = { min: 0, max: 1.1 };
            const outside = await centerRed();
            return { baseline, inside, outside };
        });

        expect(errors).toEqual([]);
        expect(result.baseline).toBeGreaterThan(150);
        expect(result.inside).toBeGreaterThan(150);
        expect(result.outside).toBeLessThan(10);
    });
}

// Compound meshes filter per part (the opacity range is divided by each part's scale in the part data texture): the v1 part (A = 200/255) and the v3 part (A = 1.5625) must be separated by range.
for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`${engineName} debug opacity culling filters compound parts by their own opacity scale`, async ({ page }) => {
        test.setTimeout(60000);
        const config = getGlobalConfig();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(message.text());
            }
        });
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

            const createPart = (name: string, x: number, alpha: number, opacityScale: number) => {
                const part = new B.GaussianSplattingMesh(name, null, scene, true);
                part.disableDepthSort = true;
                const data = new ArrayBuffer(32);
                new Float32Array(data).set([x, 0, 0, 0.5, 0.5, 0.5]);
                new Uint8Array(data).set([255, 255, 255, alpha, 255, 128, 128, 128], 24);
                part.updateData(data, undefined, { flipY: false, opacityScale });
                return part;
            };
            const compound = new B.GaussianSplattingCompoundMesh("compound", null, scene, true);
            compound.disableDepthSort = true;
            compound.addParts([createPart("plain", -1.5, 200, 1), createPart("v3", 1.5, 255, (255 / 204) ** 2)], true);

            const sideRed = async () => {
                for (let frame = 0; frame < 150; frame++) {
                    engine.beginFrame();
                    scene.render();
                    engine.endFrame();
                    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                }
                engine.beginFrame();
                scene.render();
                engine.endFrame();
                const pixels = await engine.readPixels(0, 0, width, height);
                let left = 0;
                let right = 0;
                for (let y = 0; y < height; y++) {
                    for (let x = 0; x < width; x++) {
                        const red = pixels[(y * width + x) * 4];
                        if (x < width / 2) {
                            left = Math.max(left, red);
                        } else {
                            right = Math.max(right, red);
                        }
                    }
                }
                return { left, right };
            };

            const plugin = new B.GaussianSplattingDebugger();
            plugin.addMesh(compound);
            plugin.opacityCulling = { min: 1.2, max: 2 };
            const onlyV3 = await sideRed();
            plugin.opacityCulling = { min: 0, max: 1.1 };
            const onlyPlain = await sideRed();
            return { onlyV3, onlyPlain };
        });

        expect(errors).toEqual([]);
        expect(result.onlyV3.right).toBeGreaterThan(150);
        expect(result.onlyV3.left).toBeLessThan(10);
        expect(result.onlyPlain.left).toBeGreaterThan(20);
        expect(result.onlyPlain.right).toBeLessThan(10);
    });
}
