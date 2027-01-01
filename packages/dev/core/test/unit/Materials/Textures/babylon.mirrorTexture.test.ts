import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { MirrorTexture } from "core/Materials/Textures/mirrorTexture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Scene } from "core/scene";

/** Observable.remove() unregisters on the next macrotask, so wait for it before counting. */
async function FlushDeferredRemovalsAsync(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("MirrorTexture", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("removes its image processing observer when disposed", async () => {
        const onUpdateParameters = scene.imageProcessingConfiguration.onUpdateParameters;
        await FlushDeferredRemovalsAsync();
        const baseline = onUpdateParameters.observers.length;

        const count = 5;
        const mirrors: MirrorTexture[] = [];
        for (let i = 0; i < count; i++) {
            mirrors.push(new MirrorTexture(`mirror${i}`, 64, scene));
        }
        expect(onUpdateParameters.observers.length).toBe(baseline + count);

        for (const mirror of mirrors) {
            mirror.dispose();
        }
        await FlushDeferredRemovalsAsync();

        expect(onUpdateParameters.observers.length).toBe(baseline);
    });

    describe("with a ratio, when the size of the canvas changes", () => {
        // The NullEngine has no canvas
        const SetSize = (width: number, height: number) => {
            vi.spyOn(engine, "getRenderWidth").mockReturnValue(width);
            vi.spyOn(engine, "getRenderHeight").mockReturnValue(height);
            engine.onResizeObservable.notifyObservers(engine);
        };

        beforeEach(() => {
            SetSize(1024, 1024);
        });

        const Size = (mirror: RenderTargetTexture) => [mirror.getRenderWidth(), mirror.getRenderHeight(), mirror.getInternalTexture()!.width, mirror.getInternalTexture()!.height];

        it("gets the size that a new mirror gets", () => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            expect(Size(mirror)).toEqual([512, 512, 512, 512]);

            SetSize(4096, 2048);
            expect(Size(mirror)).toEqual(Size(new MirrorTexture("new mirror", { ratio: 0.5 }, scene)));
            expect(Size(mirror)).toEqual([2048, 1024, 2048, 1024]);

            SetSize(1024, 1024);
            expect(Size(mirror)).toEqual([512, 512, 512, 512]);
        });

        it("uses the ratio of the last resize", () => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            mirror.resize({ ratio: 1 });

            SetSize(2048, 2048);
            expect(Size(mirror)).toEqual([2048, 2048, 2048, 2048]);
        });

        it("keeps a size that was set", () => {
            const mirror = new MirrorTexture("mirror", 64, scene);
            const resized = new MirrorTexture("resized", { ratio: 0.5 }, scene);
            resized.resize(64);

            SetSize(2048, 2048);
            expect(Size(mirror)).toEqual([64, 64, 64, 64]);
            expect(Size(resized)).toEqual([64, 64, 64, 64]);
        });

        it("keeps its texture when its size stays the same", () => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            const texture = mirror.getInternalTexture();

            SetSize(1030, 1030);
            expect(mirror.getInternalTexture()).toBe(texture);
        });

        it("keeps its samples and its color space", () => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            // The NullEngine has no multisampling
            vi.spyOn(engine, "updateRenderTargetTextureSampleCount").mockImplementation((_renderTarget, samples) => samples);
            mirror.samples = 4;
            mirror.gammaSpace = false;

            SetSize(2048, 2048);
            expect(Size(mirror)).toEqual([1024, 1024, 1024, 1024]);
            expect(mirror.samples).toBe(4);
            expect(mirror.gammaSpace).toBe(false);
        });

        it("is rendered again when it is rendered only once", () => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            mirror.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
            expect(mirror._shouldRender()).toBe(true);
            expect(mirror._shouldRender()).toBe(false);

            SetSize(1030, 1030);
            expect(mirror._shouldRender()).toBe(false);
            SetSize(2048, 2048);
            expect(mirror._shouldRender()).toBe(true);
        });

        it.each(["blurKernel", "adaptiveBlurKernel"] as const)("blurs the new texture with %s", (kernel) => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            mirror[kernel] = 32;
            const blurred = () => (mirror as any)._postProcesses.map((postProcess: any) => postProcess._forcedOutputTexture);
            expect(blurred()[0]).toBe(mirror.renderTarget);

            // The kernel stays the same, because the ratio between the mirror and the canvas does
            const kernelX = mirror.blurKernelX;
            SetSize(2048, 2048);
            expect(mirror.blurKernelX).toBe(kernelX);
            expect(blurred()).toHaveLength(2);
            expect(blurred()[0]).toBe(mirror.renderTarget);
        });

        it("adapts its blur when its size stays the same", () => {
            const mirror = new MirrorTexture("mirror", 512, scene);
            mirror.adaptiveBlurKernel = 32;
            expect(mirror.blurKernelX).toBe(16);

            SetSize(2048, 4096);
            expect(mirror.blurKernelX).toBe(8);
            expect(mirror.blurKernelY).toBe(4);
        });

        it("adapts its blur when its size changes", () => {
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            mirror.adaptiveBlurKernel = 32;
            expect(mirror.blurKernelX).toBe(16);

            // The mirror is 1024 pixels wide, because its size is a power of two
            SetSize(1600, 1600);
            expect(mirror.getRenderWidth()).toBe(1024);
            expect(mirror.blurKernelX).toBeCloseTo((32 * 1024) / 1600, 5);
        });

        it("is not resized after it is disposed", async () => {
            await FlushDeferredRemovalsAsync();
            const baseline = engine.onResizeObservable.observers.length;
            const mirror = new MirrorTexture("mirror", { ratio: 0.5 }, scene);
            expect(engine.onResizeObservable.observers.length).toBe(baseline + 1);

            mirror.dispose();
            SetSize(2048, 2048);
            await FlushDeferredRemovalsAsync();
            expect(engine.onResizeObservable.observers.length).toBe(baseline);
        });
    });
});
