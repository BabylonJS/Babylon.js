import { describe, expect, it, vi } from "vitest";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { type RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { GPUParticleSystem } from "core/Particles/gpuParticleSystem";
import { ParticleSystem } from "core/Particles/particleSystem";
import { ThinParticleSystem } from "core/Particles/thinParticleSystem";
import { Scene } from "core/scene";

describe("ParticleSystem and GPUParticleSystem multiview support", () => {
    it("emits MULTIVIEW defines and stereo uniform names only when activeCamera renders multiview", async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        try {
            const camera = new FreeCamera("cam", Vector3.Zero(), scene);
            scene.activeCamera = camera;

            const cpuUniforms = ThinParticleSystem._GetEffectCreationOptions();
            const gpuUniforms = GPUParticleSystem._GetEffectCreationOptions();
            for (const name of ["viewR", "projectionR", "invViewR", "eyePositionR"]) {
                expect(cpuUniforms).toContain(name);
                expect(gpuUniforms).toContain(name);
            }

            const ps = new ParticleSystem("ps", 16, scene);
            const monoDefines: string[] = [];
            ps.fillDefines(monoDefines, ParticleSystem.BLENDMODE_ONEONE);
            expect(monoDefines).not.toContain("#define MULTIVIEW");

            camera.outputRenderTarget = { getViewCount: () => 2 } as unknown as RenderTargetTexture;
            const mvDefines: string[] = [];
            ps.fillDefines(mvDefines, ParticleSystem.BLENDMODE_ONEONE);
            expect(mvDefines).toContain("#define MULTIVIEW");

            const gpuDefines: string[] = [];
            GPUParticleSystem.prototype.fillDefines.call({ _scene: scene, _isBillboardBased: true, billboardMode: ParticleSystem.BILLBOARDMODE_ALL }, gpuDefines, 0, false);
            expect(gpuDefines).toContain("#define MULTIVIEW");
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });
});
