import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { FxaaPostProcess } from "core/PostProcesses/fxaaPostProcess";
import { ImageProcessingPostProcess } from "core/PostProcesses/imageProcessingPostProcess";
import { ThinFXAAPostProcess } from "core/PostProcesses/thinFXAAPostProcess";
import { ThinImageProcessingPostProcess } from "core/PostProcesses/thinImageProcessingPostProcess";
import { type PostProcess } from "core/PostProcesses/postProcess";
import { Scene } from "core/scene";

// A post process must dispose the effect wrapper it created (subclasses create their own thin wrapper and pass it to the
// base class through options.effectWrapper), but not a wrapper lent by the caller, which may outlive the post process.
describe("PostProcess effect wrapper ownership", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        camera = new FreeCamera("camera", Vector3.Zero(), scene);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        engine.dispose();
    });

    const wrapperOf = (postProcess: PostProcess) => (postProcess as any)._effectWrapper;
    // Observable.remove unregisters the observer on the next tick
    const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("disposes the wrapper a subclass created", () => {
        const fxaa = new FxaaPostProcess("fxaa", 1, camera);
        const disposeSpy = vi.spyOn(wrapperOf(fxaa), "dispose");

        fxaa.dispose();

        expect(disposeSpy).toHaveBeenCalledTimes(1);
    });

    it("does not dispose a wrapper lent through options.effectWrapper", () => {
        const wrapper = new ThinFXAAPostProcess("fxaa", engine);
        const disposeSpy = vi.spyOn(wrapper, "dispose");
        const fxaa = new FxaaPostProcess("fxaa", { effectWrapper: wrapper, camera });
        expect(wrapperOf(fxaa)).toBe(wrapper);

        fxaa.dispose();

        expect(disposeSpy).not.toHaveBeenCalled();
        expect(wrapper.drawWrapper.effect).not.toBeNull();
        wrapper.dispose();
    });

    it("releases the image processing observer of the wrapper it created", async () => {
        const onUpdateParameters = scene.imageProcessingConfiguration.onUpdateParameters;
        const observerCount = onUpdateParameters.observers.length;

        for (let i = 0; i < 3; i++) {
            new ImageProcessingPostProcess("ip", 1, camera).dispose();
        }
        await nextTick();

        expect(onUpdateParameters.observers.length).toBe(observerCount);
        expect(scene.imageProcessingConfiguration.applyByPostProcess).toBe(false);
    });

    it("keeps the image processing observer of a lent wrapper", async () => {
        const onUpdateParameters = scene.imageProcessingConfiguration.onUpdateParameters;
        const observerCount = onUpdateParameters.observers.length;
        const wrapper = new ThinImageProcessingPostProcess("ip", engine, { scene });

        new ImageProcessingPostProcess("ip", { effectWrapper: wrapper, camera }).dispose();
        await nextTick();

        expect(onUpdateParameters.observers.length).toBe(observerCount + 1);

        wrapper.dispose();
        await nextTick();

        expect(onUpdateParameters.observers.length).toBe(observerCount);
    });
});
