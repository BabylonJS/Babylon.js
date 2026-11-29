import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

test("OpenPBR clones can sample live texture bindings", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html");
    await page.waitForFunction(() => !!window.BABYLON?.OpenPBRMaterial);

    const result = await page.evaluate(async () => {
        const B = window.BABYLON;
        const engine = new B.Engine(document.createElement("canvas"));
        try {
            const scene = new B.Scene(engine);
            const size = 4;
            const mrt = new B.MultiRenderTarget("live attachment", size, 2, scene, { generateDepthTexture: true });
            const gl = engine.getRenderingCanvas()!.getContext("webgl2")!;
            const clearAttachments = (depth: number) => {
                engine.bindFramebuffer(mrt.renderTarget!);
                engine.clear(new B.Color4(1, 0, 0, 1), true, false, false);
                gl.clearDepth(depth);
                gl.clear(gl.DEPTH_BUFFER_BIT);
                gl.clearDepth(1);
                engine.unBindFramebuffer(mrt.renderTarget!);
            };
            clearAttachments(0.25);

            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = size;
            const context = canvas.getContext("2d")!;
            context.fillStyle = "lime";
            context.fillRect(0, 0, size, size);
            const canvasTexture = new B.HtmlElementTexture("live canvas", canvas, { scene });

            const dynamicTexture = new B.DynamicTexture("dynamic canvas", size, scene, false);
            const paintDynamicTexture = (color: string) => {
                const dynamicContext = dynamicTexture.getContext();
                dynamicContext.fillStyle = color;
                dynamicContext.fillRect(0, 0, size, size);
                dynamicTexture.update();
            };
            paintDynamicTexture("blue");

            const material = new B.OpenPBRMaterial("source", scene);
            material.baseColorTexture = mrt.textures[0];
            material.geometryThicknessTexture = mrt.depthTexture;
            material.geometryOpacityTexture = canvasTexture;
            material.emissionColorTexture = dynamicTexture;
            const clone = material.clone("clone");

            const output = new B.RenderTargetTexture("readback", size, scene, { generateDepthBuffer: false });
            const renderer = new B.EffectRenderer(engine);
            const copy = new B.EffectWrapper({
                engine,
                fragmentShader: "varying vec2 vUV; uniform sampler2D source; void main(void) { gl_FragColor = texture2D(source, vUV); }",
                samplerNames: ["source"],
            });
            await copy.effect.whenCompiledAsync();

            const sample = async (texture: typeof material.baseColorTexture) => {
                const observer = copy.onApplyObservable.add(() => copy.effect.setTexture("source", texture));
                renderer.render(copy, output);
                copy.onApplyObservable.remove(observer);
                const pixel = new Uint8Array(4);
                await output.readPixels(0, 0, pixel, true, false, 0, 0, 1, 1);
                return Array.from(pixel);
            };

            const attachment = await sample(clone.baseColorTexture);
            const canvasPixel = await sample(clone.geometryOpacityTexture);
            const dynamicPixel = await sample(clone.emissionColorTexture);
            const depth = (await sample(clone.geometryThicknessTexture))[0];
            mrt.resize(size * 2);
            clearAttachments(0.75);
            const resizedDepth = (await sample(clone.geometryThicknessTexture))[0];
            paintDynamicTexture("yellow");
            const updatedDynamicPixel = await sample(clone.emissionColorTexture);
            clone.dispose(false, true);
            const sourceAttachment = await sample(material.baseColorTexture);
            const sourceDepth = (await sample(material.geometryThicknessTexture))[0];
            const sourceCanvasPixel = await sample(material.geometryOpacityTexture);
            const sourceDynamicPixel = await sample(material.emissionColorTexture);
            return { attachment, canvasPixel, dynamicPixel, updatedDynamicPixel, depth, resizedDepth, sourceAttachment, sourceDepth, sourceCanvasPixel, sourceDynamicPixel };
        } finally {
            engine.dispose();
        }
    });

    expect(result).toEqual({
        attachment: [255, 0, 0, 255],
        canvasPixel: [0, 255, 0, 255],
        dynamicPixel: [0, 0, 255, 255],
        updatedDynamicPixel: [255, 255, 0, 255],
        depth: 64,
        resizedDepth: 191,
        sourceAttachment: [255, 0, 0, 255],
        sourceDepth: 191,
        sourceCanvasPixel: [0, 255, 0, 255],
        sourceDynamicPixel: [255, 255, 0, 255],
    });
});
