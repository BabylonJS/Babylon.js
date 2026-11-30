import { expect, test } from "@playwright/test";
import { getGlobalConfig } from "@tools/test-tools";

test.describe("RawTexture.clone", () => {
    test.skip(!!process.env.CDN_BASE_URL?.startsWith("https://cdn.babylonjs.com"), "Tests a fix that is not in the published build yet");

    test.beforeEach(async ({ page }) => {
        await page.goto(getGlobalConfig().baseUrl + "/empty.html");
        await page.waitForFunction(() => !!window.BABYLON?.RawTexture);
    });

    test("RawTexture clones share one GPU texture until both are disposed", async ({ page }) => {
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

    test("Cloning a RawTexture between two sampler binds keeps the first sampler bound", async ({ page }) => {
        const result = await page.evaluate(async () => {
            const B = window.BABYLON;
            const engine = new B.Engine(document.createElement("canvas"));
            try {
                const scene = new B.Scene(engine);
                const createTexture = (pixel: number[]) =>
                    new B.RawTexture(new Uint8Array(pixel), 1, 1, B.Constants.TEXTUREFORMAT_RGBA, scene, false, false, B.Texture.NEAREST_SAMPLINGMODE);

                const output = new B.RenderTargetTexture("readback", 1, scene, { generateDepthBuffer: false });
                const renderer = new B.EffectRenderer(engine);
                const combine = new B.EffectWrapper({
                    engine,
                    fragmentShader:
                        "varying vec2 vUV; uniform sampler2D first; uniform sampler2D second; void main(void) { gl_FragColor = vec4(texture2D(first, vUV).r, texture2D(second, vUV).g, 0.0, 1.0); }",
                    samplerNames: ["first", "second"],
                });
                await combine.effect.whenCompiledAsync();

                const first = createTexture([255, 0, 0, 255]);
                const source = createTexture([0, 255, 0, 255]);
                const clones: InstanceType<typeof B.BaseTexture>[] = [];
                combine.onApplyObservable.add(() => {
                    combine.effect.setTexture("first", first);
                    const clone = source.clone();
                    clones.push(clone);
                    combine.effect.setTexture("second", clone);
                });
                renderer.render(combine, output);

                const pixel = new Uint8Array(4);
                await output.readPixels(0, 0, pixel, true, false, 0, 0, 1, 1);
                for (const clone of clones) {
                    clone.dispose();
                }
                return { clones: clones.length, pixel: Array.from(pixel) };
            } finally {
                engine.dispose();
            }
        });

        expect(result).toEqual({ clones: 1, pixel: [255, 255, 0, 255] });
    });
});
