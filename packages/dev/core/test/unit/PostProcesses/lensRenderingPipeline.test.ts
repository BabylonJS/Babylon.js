import "core/Shaders/depth.fragment";
import "core/Shaders/depth.vertex";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { LensRenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/lensRenderingPipeline";
import { Scene } from "core/scene";
import { describe, expect, it } from "vitest";

describe("LensRenderingPipeline", () => {
    it("releases the three shared passes without disposing another pipeline's passes", () => {
        const engine = new NullEngine();
        try {
            const scene = new Scene(engine);
            const cameras = [new FreeCamera("a", Vector3.Zero(), scene), new FreeCamera("b", Vector3.Zero(), scene)];
            const other = new LensRenderingPipeline("other", {}, scene);
            const before = engine.postProcesses.slice();
            const pipeline = new LensRenderingPipeline("lens", {}, scene, 1, cameras);
            expect(engine.postProcesses.length).toBe(before.length + 3);
            pipeline.dispose();
            expect(engine.postProcesses.length).toBe(before.length);
            before.forEach((pass, index) => expect(engine.postProcesses[index]).toBe(pass));
            other.dispose();
        } finally {
            engine.dispose();
        }
    });
});
