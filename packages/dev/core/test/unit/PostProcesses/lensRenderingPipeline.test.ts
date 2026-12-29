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

    it("detaches the lens passes even when a camera is temporarily outside the scene", () => {
        const engine = new NullEngine();
        try {
            const scene = new Scene(engine);
            const active = new FreeCamera("active", Vector3.Zero(), scene);
            const removed = new FreeCamera("removed", Vector3.Zero(), scene);
            const pipeline = new LensRenderingPipeline("lens", {}, scene, 1, [active, removed]);
            scene.removeCamera(removed);
            expect(removed._getFirstPostProcess()).not.toBeNull();

            pipeline.dispose();
            scene.addCamera(removed);

            expect(removed._getFirstPostProcess()).toBeNull();
            expect(active._getFirstPostProcess()).toBeNull();
            expect(pipeline.cameras).toHaveLength(0);
        } finally {
            engine.dispose();
        }
    });

    it("keeps the second camera tracked when the first is detached twice, then detaches it on disposal", () => {
        const engine = new NullEngine();
        try {
            const scene = new Scene(engine);
            const first = new FreeCamera("first", Vector3.Zero(), scene);
            const second = new FreeCamera("second", Vector3.Zero(), scene);
            const pipeline = new LensRenderingPipeline("lens", {}, scene, 1, [first, second]);
            const manager = scene.postProcessRenderPipelineManager;
            manager.detachCamerasFromRenderPipeline("lens", first);
            manager.detachCamerasFromRenderPipeline("lens", first);

            expect(first._getFirstPostProcess()).toBeNull();
            expect(second._getFirstPostProcess()).not.toBeNull();
            expect(pipeline.cameras).toHaveLength(1);
            expect(pipeline.cameras[0]).toBe(second);

            pipeline.dispose();
            expect(second._getFirstPostProcess()).toBeNull();
            expect(pipeline.cameras).toHaveLength(0);
        } finally {
            engine.dispose();
        }
    });
});
