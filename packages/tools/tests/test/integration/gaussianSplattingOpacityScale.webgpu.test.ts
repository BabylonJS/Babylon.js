import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";

// SOG v3 alpha is (byte/204)^2 and reaches 1.5625 for byte 255. The coefficient must survive Gaussian falloff
// (and antialias compensation) and only the final blend alpha is clamped to 1.
// The CPU representation keeps normalized bytes plus an `opacityScale`: byte 255 with scale 1 is a v3 byte 204 (A = 1),
// byte 255 with scale (255/204)^2 is a v3 byte 255 (A = 1.5625).
for (const engineName of ["webgl2", "webgpu"] as const) {
    for (const mode of ["single", "compound"] as const) {
        for (const compensation of [false, true]) {
            test(`${engineName} ${mode} meshes apply the SOG v3 opacity scale before the final clamp (compensation ${compensation})`, async ({ page }) => {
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

                const result = await page.evaluate(
                    async (args: { mode: string; compensation: boolean }) => {
                        const B = window.BABYLON;
                        const engine = window.engine!;
                        const width = 256;
                        const height = 128;
                        engine.setSize(width, height);
                        const scene = new B.Scene(engine);
                        scene.clearColor = new B.Color4(0, 0, 0, 1);
                        const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -6), scene);
                        camera.setTarget(B.Vector3.Zero());
                        const v3Scale = (255 / 204) ** 2;

                        const makeMesh = (name: string, x: number, opacityScale: number) => {
                            const mesh = new B.GaussianSplattingMesh(name, null, scene, true);
                            mesh.disableDepthSort = true;
                            const data = new ArrayBuffer(32);
                            new Float32Array(data).set([x, 0, 0, 0.5, 0.5, 0.5]);
                            new Uint8Array(data).set([255, 255, 255, 255, 255, 128, 128, 128], 24);
                            mesh.updateData(data, undefined, { flipY: false });
                            mesh.opacityScale = opacityScale;
                            return mesh;
                        };
                        const left = makeMesh("v3Byte204", -1.5, 1);
                        const right = makeMesh("v3Byte255", 1.5, v3Scale);
                        if (args.mode === "compound") {
                            const compound = new B.GaussianSplattingCompoundMesh("compound", null, scene, true);
                            compound.disableDepthSort = true;
                            compound.addParts([left, right]);
                            (compound.material as any).compensation = args.compensation;
                        } else {
                            (left.material as any).compensation = args.compensation;
                            (right.material as any).compensation = args.compensation;
                        }

                        for (let frame = 0; frame < 40; frame++) {
                            engine.beginFrame();
                            scene.render();
                            engine.endFrame();
                            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                        }
                        engine.beginFrame();
                        scene.render();
                        engine.endFrame();
                        const pixels = await engine.readPixels(0, 0, width, height);
                        const row = (x: number) => pixels[((height >> 1) * width + x) * 4];

                        const project = (x: number) =>
                            B.Vector3.Project(new B.Vector3(x, 0, 0), B.Matrix.Identity(), scene.getTransformMatrix(), camera.viewport.toGlobal(width, height)).x;
                        const leftCenter = project(-1.5);
                        const rightCenter = project(1.5);
                        // Compare mirrored outward offsets where the left (A = 1) value is well below saturation.
                        const ratios: number[] = [];
                        const samples: number[][] = [];
                        const sampleAt = (position: number) => {
                            const i = Math.floor(position - 0.5);
                            const t = position - 0.5 - i;
                            return row(i) * (1 - t) + row(i + 1) * t;
                        };
                        for (let distance = 4; leftCenter - distance - 1 >= 0 && rightCenter + distance + 1 < width; distance += 0.5) {
                            const l = sampleAt(leftCenter - distance);
                            const r = sampleAt(rightCenter + distance);
                            if (l >= 50 && l <= 140) {
                                ratios.push(r / l);
                                samples.push([distance, l, r]);
                            }
                        }
                        return { ratios, samples };
                    },
                    { mode, compensation }
                );

                expect(errors).toEqual([]);
                expect(result.ratios.length).toBeGreaterThan(5);
                const mean = result.ratios.reduce((a, b) => a + b, 0) / result.ratios.length;
                // Without the fix both values were clamped to 1 at decode, giving a ratio of ~1.0.
                expect(mean).toBeGreaterThan(1.53);
                expect(mean).toBeLessThan(1.6);
            });
        }
    }
}
