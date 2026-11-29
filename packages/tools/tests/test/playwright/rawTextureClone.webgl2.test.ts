import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

test("RawTexture clones share one GPU texture until both are disposed", async ({ page }) => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html");
    await page.waitForFunction(() => !!window.BABYLON?.RawTexture);

    const result = await page.evaluate(async () => {
        const B = window.BABYLON;
        const engine = new B.Engine(document.createElement("canvas"));
        try {
            const scene = new B.Scene(engine);
            const createTexture = (pixel: number[]) =>
                new B.RawTexture(new Uint8Array(pixel), 1, 1, B.Constants.TEXTUREFORMAT_RGBA, scene, false, false, B.Texture.NEAREST_SAMPLINGMODE);

            const output = new B.RenderTargetTexture("readback", 1, scene, { generateDepthBuffer: false });
            const renderer = new B.EffectRenderer(engine);
            const copy = new B.EffectWrapper({
                engine,
                fragmentShader: "varying vec2 vUV; uniform sampler2D source; void main(void) { gl_FragColor = texture2D(source, vUV); }",
                samplerNames: ["source"],
            });
            await copy.effect.whenCompiledAsync();

            const sample = async (texture: InstanceType<typeof B.BaseTexture>) => {
                const observer = copy.onApplyObservable.add(() => copy.effect.setTexture("source", texture));
                renderer.render(copy, output);
                copy.onApplyObservable.remove(observer);
                const pixel = new Uint8Array(4);
                await output.readPixels(0, 0, pixel, true, false, 0, 0, 1, 1);
                return Array.from(pixel);
            };

            // Sample once first so textures the engine creates for its first draw are not counted.
            await sample(createTexture([0, 0, 0, 255]));
            const textureCount = () => engine.getLoadedTexturesCache().length;
            const baseline = textureCount();

            const source = createTexture([255, 0, 0, 255]);
            const afterSource = textureCount();
            const clone = source.clone();
            const afterClone = textureCount();

            source.update(new Uint8Array([0, 255, 0, 255]));
            const updatedThroughClone = await sample(clone);
            source.dispose();
            const afterSourceDisposed = textureCount();
            const cloneAfterSourceDisposed = await sample(clone);
            clone.dispose();
            const afterCloneDisposed = textureCount();

            return {
                addedBySource: afterSource - baseline,
                addedByClone: afterClone - afterSource,
                updatedThroughClone,
                releasedBySourceDisposal: afterClone - afterSourceDisposed,
                cloneAfterSourceDisposed,
                remainingAfterBothDisposed: afterCloneDisposed - baseline,
            };
        } finally {
            engine.dispose();
        }
    });

    expect(result).toEqual({
        addedBySource: 1,
        addedByClone: 0,
        updatedThroughClone: [0, 255, 0, 255],
        releasedBySourceDisposal: 0,
        cloneAfterSourceDisposed: [0, 255, 0, 255],
        remainingAfterBothDisposed: 0,
    });
});
