import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { FSR1RenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/fsr1RenderingPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { RegisterPostProcessRenderPipelineManagerSceneComponent } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManagerSceneComponent.pure";
import { Scene } from "core/scene";
import { expect, it, vi } from "vitest";

it.each([0, 2])("replaces only the FSR1 upscale pass when resizing with %i cameras", async (count) => {
    RegisterPostProcessRenderPipelineManagerSceneComponent(PostProcessRenderPipelineManager);
    const engine = new NullEngine();
    Object.defineProperty(engine, "version", { value: 2 });
    const scene = new Scene(engine);
    try {
        const cameras = Array.from({ length: count }, (_, i) => new FreeCamera("camera" + i, Vector3.Zero(), scene));
        const pipeline = new FSR1RenderingPipeline("fsr", scene, cameras);
        const first = engine.postProcesses.slice();
        expect(first).toHaveLength(2);
        await Promise.all(first.map((pass) => pass.getEffect()?.whenCompiledAsync()));

        pipeline.scaleFactor = 2;
        const passes = engine.postProcesses.slice();
        expect(passes).toHaveLength(2);
        expect(passes.filter((pass) => first.includes(pass))).toHaveLength(1);
        await Promise.all(passes.map((pass) => pass.getEffect()?.whenCompiledAsync()));
        const disposals = passes.map((pass) => vi.spyOn(pass, "dispose"));
        for (const camera of cameras) {
            expect(camera._getFirstPostProcess()).toBe(passes[1]);
        }

        pipeline.dispose();
        expect(engine.postProcesses).toHaveLength(0);
        expect(scene.postProcessRenderPipelineManager.supportedPipelines).not.toContain(pipeline);
        for (const camera of cameras) {
            expect(camera._getFirstPostProcess()).toBeNull();
        }
        disposals.forEach((dispose) => expect(dispose).toHaveBeenCalledTimes(1));
    } finally {
        scene.dispose();
        engine.dispose();
    }
});
