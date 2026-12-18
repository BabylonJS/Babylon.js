import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { Vector3 } from "core/Maths/math.vector";
import { DefaultRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { DepthOfFieldEffectBlurLevel } from "core/PostProcesses/depthOfFieldEffect";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The bloom and depth of field post processes use the effect wrappers of their thin effects without owning them: the bloom and
// depth of field effects must release them, or each pipeline leaves a reference on their compiled effects
describe("DefaultRenderingPipeline bloom and depth of field", () => {
    const shaders = /extractHighlights|kernelBlur|bloomMerge|circleOfConfusion|depthOfFieldMerge/;
    let engine: NullEngine;
    let scene: Scene;
    let camera: FreeCamera;

    beforeEach(() => {
        RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
        engine = new NullEngine();
        scene = new Scene(engine);
        camera = new FreeCamera("camera", Vector3.Zero(), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const compiledEffects = () => Object.entries((engine as any)._compiledEffects as { [key: string]: Effect });
    const bloomAndDofEffectRefCounts = () =>
        compiledEffects()
            .filter(([key]) => shaders.test(key))
            .map(([key, effect]) => [key, effect._refCount])
            .sort();

    // Lets the shader imports of the effects finish before the test ends
    const whenCompiledAsync = async () => await Promise.all(compiledEffects().map(([, effect]) => effect.whenCompiledAsync()));

    const createPipelineAsync = async () => {
        const pipeline = new DefaultRenderingPipeline("pipeline", true, scene, [camera]);
        pipeline.bloomEnabled = true;
        pipeline.depthOfFieldEnabled = true;
        await whenCompiledAsync();
        return pipeline;
    };

    it("releases the bloom and depth of field effects when the pipeline is disposed", async () => {
        const pipeline = await createPipelineAsync();
        expect(bloomAndDofEffectRefCounts().length).toBeGreaterThan(0);

        pipeline.dispose();

        expect(bloomAndDofEffectRefCounts()).toEqual([]);
    });

    it("releases the effects of the bloom and depth of field effects it replaces", async () => {
        const pipeline = await createPipelineAsync();
        const initialRefCounts = bloomAndDofEffectRefCounts();

        pipeline.bloomScale = 0.25;
        pipeline.depthOfFieldBlurLevel = DepthOfFieldEffectBlurLevel.Medium;
        await whenCompiledAsync();
        pipeline.bloomScale = 0.5;
        pipeline.depthOfFieldBlurLevel = DepthOfFieldEffectBlurLevel.Low;
        await whenCompiledAsync();

        expect(bloomAndDofEffectRefCounts()).toEqual(initialRefCounts);

        pipeline.dispose();
        expect(bloomAndDofEffectRefCounts()).toEqual([]);
    });
});
