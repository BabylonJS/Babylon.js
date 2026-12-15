import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { GPUParticleSystem } from "core/Particles/gpuParticleSystem";
import { ParticleSystem } from "core/Particles/particleSystem";
import { ThinParticleSystem } from "core/Particles/thinParticleSystem";
import { Scene } from "core/scene";
import "core/Particles/particleSystemComponent";

const sourceDir = join(fileURLToPath(new URL(".", import.meta.url)), "../../../src");

describe("ParticleSystem and GPUParticleSystem multiview support", () => {
    it("selects mono vs MULTIVIEW shader from the current draw target, including a mono RTT using the XR rig parent", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const xrCamera = new FreeCamera("xrRig", Vector3.Zero(), scene);
            xrCamera.cameraRigMode = Camera.RIG_MODE_CUSTOM;
            const multiviewOutput = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            xrCamera.outputRenderTarget = multiviewOutput;
            scene.activeCamera = xrCamera;

            const monoRtt = new RenderTargetTexture("monoRtt", 64, scene);
            monoRtt.activeCamera = xrCamera;

            const cpuUniforms = ThinParticleSystem._GetEffectCreationOptions();
            const gpuUniforms = GPUParticleSystem._GetEffectCreationOptions();
            for (const name of ["viewR", "projectionR", "invViewR", "eyePositionR"]) {
                expect(cpuUniforms).toContain(name);
                expect(gpuUniforms).toContain(name);
            }

            const ps = new ParticleSystem("ps", 16, scene);
            const gpuStub = {
                _scene: scene,
                _engine: engine,
                _isBillboardBased: true,
                billboardMode: ParticleSystem.BILLBOARDMODE_ALL,
                _isMultiviewTarget: (GPUParticleSystem.prototype as any)._isMultiviewTarget,
            };

            // 1. Bound to the mono RTT even while scene.activeCamera is the XR rig parent -> single-view shader.
            engine.bindFramebuffer(monoRtt.renderTarget!);
            const monoRttCpuDefines: string[] = [];
            ps.fillDefines(monoRttCpuDefines, ParticleSystem.BLENDMODE_ONEONE);
            expect(monoRttCpuDefines).not.toContain("#define MULTIVIEW");

            const monoRttGpuDefines: string[] = [];
            GPUParticleSystem.prototype.fillDefines.call(gpuStub, monoRttGpuDefines, 0, false);
            expect(monoRttGpuDefines).not.toContain("#define MULTIVIEW");
            engine.unBindFramebuffer(monoRtt.renderTarget!);

            // 2. Bound to the multiview target -> two-view MULTIVIEW shader.
            engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
            const mvCpuDefines: string[] = [];
            ps.fillDefines(mvCpuDefines, ParticleSystem.BLENDMODE_ONEONE);
            expect(mvCpuDefines).toContain("#define MULTIVIEW");

            const mvGpuDefines: string[] = [];
            GPUParticleSystem.prototype.fillDefines.call(gpuStub, mvGpuDefines, 0, false);
            expect(mvGpuDefines).toContain("#define MULTIVIEW");
            engine.unBindFramebuffer(multiviewOutput.renderTarget!);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("selects NodeMaterial particle variants before readiness and bind across mono and multiview targets", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const xrCamera = new FreeCamera("xrRig", Vector3.Zero(), scene);
            const multiviewOutput = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            xrCamera.outputRenderTarget = multiviewOutput;
            scene.activeCamera = xrCamera;

            const monoRtt = new RenderTargetTexture("monoRtt", 64, scene);
            monoRtt.activeCamera = xrCamera;

            const ps = new ParticleSystem("nodePs", 16, scene);
            const nodeMaterial = new NodeMaterial("particleNodeMat", scene);
            nodeMaterial.setToDefaultParticle();
            nodeMaterial.build(false);
            if (nodeMaterial.buildIsInProgress) {
                await new Promise<void>((resolve) => nodeMaterial.onBuildObservable.addOnce(() => resolve()));
            }
            nodeMaterial.createEffectForParticles(ps);

            // Alternating between multiview target and mono RTT selects the matching NodeMaterial variant BEFORE draw/bind.
            engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
            const mvWrapper = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            expect(mvWrapper.effect.name.fragmentElement).toContain("particleNodeMat");
            expect(mvWrapper.effect.defines).toContain("#define MULTIVIEW");
            engine.unBindFramebuffer(multiviewOutput.renderTarget!);

            // Leaving XR to mono RTT immediately selects the mono NodeMaterial variant BEFORE bind.
            engine.bindFramebuffer(monoRtt.renderTarget!);
            const monoWrapper = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            expect(monoWrapper.effect.name.fragmentElement).toContain("particleNodeMat");
            expect(monoWrapper.effect.defines).not.toContain("#define MULTIVIEW");
            engine.unBindFramebuffer(monoRtt.renderTarget!);

            // Switching back to multiview reuses the cached multiview DrawWrapper & Effect (no recompile / drawContext churn).
            engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
            const mvWrapper2 = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            expect(mvWrapper2).toBe(mvWrapper);
            expect(mvWrapper2.effect).toBe(mvWrapper.effect);
            engine.unBindFramebuffer(multiviewOutput.renderTarget!);

            // Leaving XR completely (outputRenderTarget = null) selects the cached mono DrawWrapper immediately.
            xrCamera.outputRenderTarget = null;
            const postXrWrapper = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            expect(postXrWrapper).toBe(monoWrapper);
            expect(postXrWrapper.effect).toBe(monoWrapper.effect);
            expect(postXrWrapper.effect.defines).not.toContain("#define MULTIVIEW");

            // Explicit setCustomEffect clears the resolver.
            ps.setCustomEffect(null, ParticleSystem.BLENDMODE_ONEONE);
            expect((ps as any)._customEffectResolvers?.[ParticleSystem.BLENDMODE_ONEONE]).toBeUndefined();
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("initializes eyePositionR to the fallback camera position when a two-view shader has fewer than 2 rig cameras", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            const camPos = new Vector3(1, 2, 3);
            const singleRigCam = new FreeCamera("singleRig", camPos, scene);
            const multiviewOutput = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            singleRigCam.outputRenderTarget = multiviewOutput;
            scene.activeCamera = singleRigCam;
            scene.updateTransformMatrix();

            engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);

            const cpuPs = new ParticleSystem("cpuFallback", 8, scene);
            cpuPs.billboardMode = ParticleSystem.BILLBOARDMODE_Y;
            const cpuWrapper = (cpuPs as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            const cpuSetVec3 = vi.spyOn(cpuWrapper.effect, "setVector3");
            (cpuPs as any)._render(ParticleSystem.BLENDMODE_ONEONE);
            expect(cpuSetVec3).toHaveBeenCalledWith("eyePosition", singleRigCam.globalPosition);
            expect(cpuSetVec3).toHaveBeenCalledWith("eyePositionR", singleRigCam.globalPosition);

            const fakeGpuEffect = {
                defines: "#define MULTIVIEW\n#define BILLBOARD\n#define BILLBOARDY",
                setMatrix: vi.fn(),
                setTexture: vi.fn(),
                setVector2: vi.fn(),
                setVector3: vi.fn(),
                setFloat3: vi.fn(),
                setFloat4: vi.fn(),
                setColor4: vi.fn(),
                setDirectColor4: vi.fn(),
                _multiTarget: false,
            };
            const gpuThis = {
                _scene: scene,
                _engine: engine,
                _getWrapper: () => ({ effect: fakeGpuEffect }),
                _isBillboardBased: true,
                particleTexture: null,
                translationPivot: { x: 0, y: 0 },
                worldOffset: Vector3.Zero(),
                colorDead: { r: 0, g: 0, b: 0, a: 0 },
                isLocal: false,
                useLogarithmicDepth: false,
                applyFog: false,
                _isAnimationSheetEnabled: false,
                _imageProcessingConfiguration: null,
                _colorGradientsTexture: null,
                _platform: { bindDrawBuffers: vi.fn() },
                _setEngineBasedOnBlendMode: vi.fn(),
                _currentRenderId: 0,
                _bufferIndex: 0,
                _onBeforeDrawParticlesObservable: null,
                activeParticleCount: 0,
            };
            (GPUParticleSystem.prototype as any)._render.call(gpuThis, 0, scene.getViewMatrix());
            expect(fakeGpuEffect.setVector3).toHaveBeenCalledWith("eyePosition", singleRigCam.globalPosition);
            expect(fakeGpuEffect.setVector3).toHaveBeenCalledWith("eyePositionR", singleRigCam.globalPosition);

            engine.unBindFramebuffer(multiviewOutput.renderTarget!);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("computes multiview fog distance from activeView in both CPU and GPU particle vertex shaders", () => {
        for (const shaderName of ["particles.vertex.fx", "gpuRenderParticles.vertex.fx"]) {
            const src = readFileSync(join(sourceDir, "Shaders", shaderName), "utf8");
            expect(src).toMatch(/#ifdef MULTIVIEW[\s\S]*#ifdef FOG[\s\S]*vFogDistance\s*=\s*\(activeView\s*\*\s*worldPos\)\.xyz;[\s\S]*#else[\s\S]*#include<fogVertex>/);
        }
    });
});
