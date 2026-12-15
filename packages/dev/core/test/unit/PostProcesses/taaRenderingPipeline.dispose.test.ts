import { describe, it, expect } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { TAARenderingPipeline } from "core/PostProcesses/RenderPipeline/Pipelines/taaRenderingPipeline";
import { Scene } from "core/scene";

describe("TAARenderingPipeline dispose", () => {
    it("releases the TAA effect of the thin post process it lends to its post process", () => {
        const engine = new NullEngine();
        engine.getCaps().texelFetch = true;
        const scene = new Scene(engine);
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        const taaRefs = () => {
            let refs = 0;
            const compiledEffects = (engine as unknown as { _compiledEffects: Record<string, { _refCount: number }> })._compiledEffects;
            for (const key in compiledEffects) {
                if (key.startsWith("postprocess+taa@")) {
                    refs += compiledEffects[key]._refCount;
                }
            }
            return refs;
        };

        const pipeline = new TAARenderingPipeline("taa", scene, [camera]);
        expect(taaRefs()).toBeGreaterThan(0);

        pipeline.dispose();

        expect(taaRefs()).toBe(0);
        scene.dispose();
        engine.dispose();
    });
});
