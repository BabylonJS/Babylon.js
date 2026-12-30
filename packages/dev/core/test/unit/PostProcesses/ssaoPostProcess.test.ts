import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { SSAORenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/ssaoRenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Scene } from "core/scene";
import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import { expect, it, vi } from "vitest";

it.each([0, 2])("disposes each shared SSAO pass once with %i cameras", async (count) => {
    RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
    const engine = new NullEngine();
    const scene = new Scene(engine);
    try {
        const cameras = Array.from({ length: count }, (_, i) => new FreeCamera("camera" + i, Vector3.Zero(), scene));
        const pipeline = new SSAORenderingPipeline("ssao", scene, 1, cameras);
        const passes = engine.postProcesses.slice();
        expect(passes).toHaveLength(5);
        await Promise.all(passes.map((pass) => pass.getEffect()?.whenCompiledAsync()));
        const disposals = passes.map((pass) => vi.spyOn(pass, "dispose"));

        pipeline.dispose();

        expect(engine.postProcesses).toHaveLength(0);
        disposals.forEach((dispose) => expect(dispose).toHaveBeenCalledTimes(1));
        expect(pipeline.cameras).toHaveLength(0);
        for (const camera of cameras) {
            expect(camera._getFirstPostProcess()).toBeNull();
        }
    } finally {
        scene.dispose();
        engine.dispose();
    }
});
