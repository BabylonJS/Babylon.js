import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { PassPostProcess } from "core/PostProcesses/passPostProcess";
import { PostProcessRenderEffect } from "core/PostProcesses/RenderPipeline/postProcessRenderEffect";
import { PostProcessRenderPipeline } from "core/PostProcesses/RenderPipeline/postProcessRenderPipeline";
import { PostProcessRenderPipelineManager } from "core/PostProcesses/RenderPipeline/postProcessRenderPipelineManager";
import { Scene } from "core/scene";
import { describe, expect, it } from "vitest";

describe("PostProcessRenderPipeline camera attachment", () => {
    it("attaches only new cameras in a unique batch without changing the caller’s list", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const manager = new PostProcessRenderPipelineManager();
        const pipeline = new PostProcessRenderPipeline(engine, "pipeline");
        const pass = new PassPostProcess("pass", 1, null, undefined, engine, true);
        try {
            pipeline.addEffect(new PostProcessRenderEffect(engine, "effect", () => pass));
            manager.addPipeline(pipeline);
            const first = new FreeCamera("first", Vector3.Zero(), scene);
            const second = new FreeCamera("second", Vector3.Zero(), scene);
            const third = new FreeCamera("third", Vector3.Zero(), scene);
            manager.attachCamerasToRenderPipeline("pipeline", [first, second], true);
            const batch = [first, second, third];
            manager.attachCamerasToRenderPipeline("pipeline", batch, true);
            for (const camera of [third, first, second]) {
                expect(camera._postProcesses.filter((p) => p === pass)).toHaveLength(1);
            }
            expect(batch).toEqual([first, second, third]);
            manager.attachCamerasToRenderPipeline("pipeline", third, false);
            expect(third._postProcesses.filter((p) => p === pass)).toHaveLength(2);
        } finally {
            manager.dispose();
            pass.dispose();
            scene.dispose();
            engine.dispose();
        }
    });
});
