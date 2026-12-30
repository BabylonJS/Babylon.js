import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";
import { evaluateInitEngineForVisualization } from "../playwright/visualizationPlaywright.utils";
import { skipOnPublishedBuildsUpToAsync } from "../playwright/publishedBuild.utils";

for (const engineName of ["webgl2", "webgpu"] as const) {
    test(`GetTextureDataAsync writes every texel of a texture it reads back by drawing it, whatever the engine's states, on ${engineName}`, async ({ page }) => {
        const { baseUrl } = getGlobalConfig();
        await page.goto(baseUrl + "/empty.html");
        await page.waitForFunction(() => !!window.BABYLON?.Engine);
        await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
        await page.evaluate(evaluateInitEngineForVisualization, {
            engineName,
            useLargeWorldRendering: false,
            useReverseDepthBuffer: "false",
            useNonCompatibilityMode: "false",
            baseUrl,
        });
        const result = await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = window.engine!;
            const scene = new B.Scene(engine);
            const gl = engine.isWebGPU ? null : (engine as InstanceType<typeof B.Engine>)._gl;
            try {
                // A 4x4 texture whose texels all differ, with no channel zero.
                const texels = Array.from({ length: 64 }, (_, i) => 20 + ((i * 37) % 220));
                const texture = new B.RawTexture(new Uint8Array(texels), 4, 4, B.Constants.TEXTUREFORMAT_RGBA, scene, false, false, B.Texture.NEAREST_SAMPLINGMODE);
                texture.gammaSpace = true;
                // Reads the texture by drawing it into a render target, as a compressed texture is read, with color writes on or off, a
                // scissor test on the first texel or none, and, on WebGL, the rasterizer discarding or not.
                const read = async (colorWrite: boolean, scissor: boolean, rasterizerDiscard: boolean) => {
                    engine.setColorWrite(colorWrite);
                    if (scissor) {
                        engine.enableScissor(0, 0, 1, 1);
                    }
                    if (rasterizerDiscard) {
                        (engine as InstanceType<typeof B.Engine>).setRasterizerState(false);
                    }
                    try {
                        const pixels = await B.GetTextureDataAsync(texture, 4, 4, 0, 0, true, 0, false);
                        return {
                            pixels: Array.from(pixels),
                            colorWrite: engine.getColorWrite(),
                            scissor: engine._scissorRectEnabled ? { ...engine._scissorRect } : null,
                            // The states WebGL itself has
                            scissorTest: gl ? gl.isEnabled(gl.SCISSOR_TEST) : null,
                            scissorBox: gl ? Array.from(gl.getParameter(gl.SCISSOR_BOX) as Int32Array) : null,
                            rasterizerDiscard: gl ? gl.isEnabled(gl.RASTERIZER_DISCARD) : null,
                        };
                    } finally {
                        engine.setColorWrite(true);
                        engine.disableScissor();
                        if (rasterizerDiscard) {
                            (engine as InstanceType<typeof B.Engine>).setRasterizerState(true);
                        }
                    }
                };
                return {
                    texels,
                    // The positive control
                    plain: await read(true, false, false),
                    colorWritesOff: await read(false, false, false),
                    colorWritesOffAndScissor: await read(false, true, false),
                    rasterizerDiscard: gl ? await read(true, false, true) : null,
                };
            } finally {
                engine.setColorWrite(true);
                scene.dispose();
                engine.dispose();
                window.engine = null;
            }
        });

        expect(result.plain.pixels, "the texels read with the engine's default states").toEqual(result.texels);
        expect(result.plain).toMatchObject({ colorWrite: true, scissor: null });

        // With color writes off, the readback draws with them on, and leaves them off.
        expect(result.colorWritesOff.pixels, "the texels read with color writes off").toEqual(result.texels);
        expect(result.colorWritesOff.colorWrite).toBe(false);

        // With a scissor test on the first texel, the readback draws without it, and enables it again.
        expect(result.colorWritesOffAndScissor.pixels, "the texels read with color writes off and a scissor test").toEqual(result.texels);
        expect(result.colorWritesOffAndScissor.colorWrite).toBe(false);
        expect(result.colorWritesOffAndScissor.scissor).toEqual({ x: 0, y: 0, width: 1, height: 1 });
        if (engineName === "webgl2") {
            expect(result.colorWritesOffAndScissor.scissorTest, "WebGL's scissor test").toBe(true);
            expect(result.colorWritesOffAndScissor.scissorBox, "WebGL's scissor box").toEqual([0, 0, 1, 1]);

            // With the rasterizer discarding, the readback draws with it on, and discards again.
            expect(result.rasterizerDiscard!.pixels, "the texels read with the rasterizer discarding").toEqual(result.texels);
            expect(result.rasterizerDiscard!.rasterizerDiscard, "WebGL's rasterizer discard").toBe(true);
        }
    });
}
