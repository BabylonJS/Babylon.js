import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { Scene } from "core/scene";
import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { Vector3 } from "core/Maths/math.vector";
import { FluidRenderingTargetRenderer } from "core/Rendering/fluidRenderer/fluidRenderingTargetRenderer";

// With a fixed thickness, the render post-process rebuilds its effect when the engine switches to or from a reversed depth buffer.
// updateEffect releases the effect it replaces, so the callback must not release it a second time: renderers sharing the effect
// would keep drawing with a disposed one.
describe("FluidRenderingTargetRenderer with a fixed thickness", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: ArcRotateCamera;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 64, renderWidth: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
        scene = new Scene(engine);
        camera = new ArcRotateCamera("camera", 0, 0, 10, Vector3.Zero(), scene);
        scene.activeCamera = camera;
    });

    afterEach(() => {
        engine.useReverseDepthBuffer = false;
        scene.dispose();
        engine.dispose();
    });

    const compilationSettled = async (effect: Effect) =>
        await new Promise<void>((resolve) => {
            if (effect.isReady() || effect.getCompilationError()) {
                resolve();
                return;
            }
            effect.onCompileObservable.addOnce(() => resolve());
            effect.onErrorObservable.addOnce(() => resolve());
        });

    const createRenderer = () => {
        const renderer = new FluidRenderingTargetRenderer(scene, camera);
        renderer.useFixedThickness = true;
        renderer._initialize();
        return renderer;
    };

    it("keeps the effect shared by two renderers alive while each one switches the depth buffer mode", async () => {
        const rendererA = createRenderer();
        const rendererB = createRenderer();
        const effectOf = (renderer: FluidRenderingTargetRenderer) => renderer._renderPostProcess!.getEffect();
        expect(effectOf(rendererB)).toBe(effectOf(rendererA));

        for (const useReverse of [true, false, true]) {
            const sharedEffect = effectOf(rendererB);
            // updateEffect releases an effect still preparing its shaders once its compilation settles (here, with an error: the
            // shaders cannot load in node)
            await compilationSettled(sharedEffect);
            engine.useReverseDepthBuffer = useReverse;

            rendererA._renderPostProcess!.onActivateObservable.notifyObservers(camera);
            // B has not rendered since the switch: it still draws with the effect it shared with A
            expect(effectOf(rendererB)).toBe(sharedEffect);
            expect(sharedEffect.isDisposed).toBe(false);

            rendererB._renderPostProcess!.onActivateObservable.notifyObservers(camera);
            expect(effectOf(rendererB)).toBe(effectOf(rendererA));
            expect(effectOf(rendererA).isDisposed).toBe(false);
            expect(effectOf(rendererA)._refCount).toBe(2);
            // Nobody uses the effect of the previous mode anymore
            expect(sharedEffect.isDisposed).toBe(true);
        }

        const effect = effectOf(rendererA);
        rendererA.dispose();
        expect(effect.isDisposed).toBe(false);
        rendererB.dispose();
    });
});
