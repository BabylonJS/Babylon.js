import { describe, it, expect, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ReflectionProbe } from "core/Probes/reflectionProbe";
import { Scene } from "core/scene";

describe("ReflectionProbe", () => {
    it("is disposed with its scene, releasing its per face scene uniform buffers", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const probe = new ReflectionProbe("probe", 16, scene);
        const ubos = Array.from({ length: 6 }, () => ({ dispose: vi.fn() }));
        // The null engine does not support uniform buffers, so give the probe the per face UBOs it creates on WebGL2 and WebGPU
        (probe as any)._sceneUBOs = ubos;
        const dispose = vi.spyOn(probe, "dispose");

        scene.dispose();

        expect(dispose).toHaveBeenCalledTimes(1);
        for (const ubo of ubos) {
            expect(ubo.dispose).toHaveBeenCalledTimes(1);
        }
        expect(scene.reflectionProbes.length).toBe(0);
        engine.dispose();
    });
});
