import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Layer } from "core/Layers/layer";
import { LensFlare } from "core/LensFlares/lensFlare";
import { LensFlareSystem } from "core/LensFlares/lensFlareSystem";
import "core/LensFlares/lensFlareSystemSceneComponent";
import { PointLight } from "core/Lights/pointLight";
import { type Effect } from "core/Materials/effect";
import { NoiseProceduralTexture } from "core/Materials/Textures/Procedurals/noiseProceduralTexture";
import { Color3 } from "core/Maths/math.color";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

/**
 * Objects that create their effect through a private DrawWrapper must release it when they are disposed,
 * otherwise the effect (and its program / uniform buffer) stays referenced by the engine cache forever.
 */
describe("Scene objects release their effect on dispose", () => {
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

    // DrawWrapper.dispose() releases the effect at the end of the next frame
    async function flushDeferredReleaseAsync() {
        await new Promise((resolve) => setTimeout(resolve, 10));
        engine.endFrame();
    }

    function getEffect(owner: object): Effect {
        return (owner as unknown as { _drawWrapper: { effect: Effect } })._drawWrapper.effect;
    }

    it("Layer", async () => {
        const layer = new Layer("layer", null, scene);
        layer.isReady();
        const effect = getEffect(layer);
        expect(effect).toBeTruthy();

        scene.dispose();
        await flushDeferredReleaseAsync();

        expect(effect.isDisposed).toBe(true);
    });

    it("LensFlare", async () => {
        const system = new LensFlareSystem("system", new PointLight("light", Vector3.Zero(), scene), scene);
        const flare = new LensFlare(0.2, 0, new Color3(1, 1, 1), "", system);
        await new Promise<void>((resolve) => system._onShadersLoaded.addOnce(() => resolve()));
        const effect = getEffect(flare);
        expect(effect).toBeTruthy();

        scene.dispose();
        await flushDeferredReleaseAsync();

        expect(effect.isDisposed).toBe(true);
    });

    it("ProceduralTexture", async () => {
        const texture = new NoiseProceduralTexture("noise", 64, scene);
        texture.isReady();
        const effect = getEffect(texture);
        expect(effect).toBeTruthy();

        scene.dispose();
        await flushDeferredReleaseAsync();

        expect(effect.isDisposed).toBe(true);
    });
});
