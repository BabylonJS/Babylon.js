import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { fileURLToPath } from "url";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Effect } from "core/Materials/effect";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { Observable } from "core/Misc/observable";
import { type IParticleSystem } from "core/Particles/IParticleSystem";
import { GPUParticleSystem } from "core/Particles/gpuParticleSystem";
import { ParticleSystem } from "core/Particles/particleSystem";
import { ThinParticleSystem } from "core/Particles/thinParticleSystem";
import { Scene } from "core/scene";
import "core/Particles/particleSystemComponent";
import "core/Particles/webgl2ParticleSystem";

const sourceDir = join(fileURLToPath(new URL(".", import.meta.url)), "../../../src");

describe("ParticleSystem and GPUParticleSystem multiview support", () => {
    it("selects mono vs MULTIVIEW shader from the current draw target, including a mono RTT using the XR rig parent", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            vi.spyOn(engine, "recordVertexArrayObject").mockReturnValue({} as any);
            vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation(() => {});
            vi.spyOn(engine, "bindArrayBuffer").mockImplementation(() => {});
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
            vi.spyOn(engine, "recordVertexArrayObject").mockReturnValue({} as any);
            vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation(() => {});
            vi.spyOn(engine, "bindArrayBuffer").mockImplementation(() => {});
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

    it("preserves blend-specific setCustomEffect precedence, cloning, NodeMaterial rebuild eviction, and rebuild() drawContext recreation for CPU and GPU particles", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        try {
            vi.spyOn(engine, "recordVertexArrayObject").mockReturnValue({} as any);
            vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation(() => {});
            vi.spyOn(engine, "bindArrayBuffer").mockImplementation(() => {});
            const xrCamera = new FreeCamera("xrRig", Vector3.Zero(), scene);
            const multiviewOutput = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            xrCamera.outputRenderTarget = null;
            scene.activeCamera = xrCamera;

            const nodeMaterial = new NodeMaterial("particleNodeMat2", scene);
            nodeMaterial.setToDefaultParticle();
            nodeMaterial.build(false);
            if (nodeMaterial.buildIsInProgress) {
                await new Promise<void>((resolve) => nodeMaterial.onBuildObservable.addOnce(() => resolve()));
            }

            const systems = [
                { label: "CPU", system: new ParticleSystem("cpuPs", 16, scene) },
                { label: "GPU", system: new GPUParticleSystem("gpuPs", { capacity: 16 }, scene) },
            ];

            for (const { system } of systems) {
                // Install NodeMaterial resolvers in mono (installs ONEONE = 0 and MULTIPLY = 2).
                xrCamera.outputRenderTarget = null;
                nodeMaterial.createEffectForParticles(system);

                // 1. Blend-specific setCustomEffect(custom, BLENDMODE_STANDARD) takes precedence over slot-0 resolver.
                const explicitStdEffect = engine.createEffectForParticles("particles", [], [], "#define CUSTOM_STD", undefined, undefined, undefined, system);
                system.setCustomEffect(explicitStdEffect, ParticleSystem.BLENDMODE_STANDARD);
                const stdWrapper = (system as any)._getWrapper(ParticleSystem.BLENDMODE_STANDARD);
                expect(stdWrapper.effect).toBe(explicitStdEffect);
                expect(system.getCustomEffect(ParticleSystem.BLENDMODE_STANDARD)).toBe(explicitStdEffect);

                // Un-overridden blend mode (BLENDMODE_ADD = 3) still falls back to slot-0 resolver.
                const addWrapper = (system as any)._getWrapper(ParticleSystem.BLENDMODE_ADD);
                expect(addWrapper.effect.name.fragmentElement).toContain("particleNodeMat2");
                expect(system.getCustomEffect(ParticleSystem.BLENDMODE_ADD)).toBe(addWrapper.effect);

                // Explicitly clearing BLENDMODE_STANDARD with setCustomEffect(null, STANDARD) falls back to built-in shader (not slot 0)
                // and getCustomEffect(BLENDMODE_STANDARD) returns null rather than slot 0.
                system.setCustomEffect(null, ParticleSystem.BLENDMODE_STANDARD);
                expect(system.getCustomEffect(ParticleSystem.BLENDMODE_STANDARD)).toBeNull();
                const builtinStdWrapper = (system as any)._getWrapper(ParticleSystem.BLENDMODE_STANDARD);
                const builtinName = String(builtinStdWrapper.effect.name?.fragmentElement ?? builtinStdWrapper.effect.name);
                expect(builtinName).not.toContain("particleNodeMat2");

                // 2. Clone created in mono switches cleanly to MULTIVIEW when rendered on a multiview target.
                const cloned = system.clone(`${system.name}_clone`, Vector3.Zero());
                xrCamera.outputRenderTarget = multiviewOutput;
                engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);

                const origMvWrapper = (system as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                const cloneMvWrapper = (cloned as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                expect(origMvWrapper.effect.defines).toContain("#define MULTIVIEW");
                expect(cloneMvWrapper.effect.defines).toContain("#define MULTIVIEW");
                expect(cloneMvWrapper).not.toBe(origMvWrapper);

                // Cache both mono and multiview variants on original, then switch back to mono so multiview is inactive.
                engine.unBindFramebuffer(multiviewOutput.renderTarget!);
                xrCamera.outputRenderTarget = null;
                const origMonoWrapper = (system as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                expect(origMonoWrapper.effect.defines).not.toContain("#define MULTIVIEW");
                expect((system as any)._resolvedCustomWrappers[ParticleSystem.BLENDMODE_ONEONE].size).toBe(2);

                // 3. rebuild() recreates drawContext for BOTH active (mono) and inactive (multiview) cached wrappers.
                const activeRecreateSpy = vi.spyOn(origMonoWrapper, "_recreateDrawContext");
                const inactiveRecreateSpy = vi.spyOn(origMvWrapper, "_recreateDrawContext");
                system.rebuild();
                expect(activeRecreateSpy).toHaveBeenCalledTimes(1);
                expect(inactiveRecreateSpy).toHaveBeenCalledTimes(1);

                // 4. Rebuilding NodeMaterial in place evicts stale resolved wrappers from BOTH original and clone.
                const oldEffect = origMonoWrapper.effect;
                const oldCloneEffect = cloneMvWrapper.effect;
                nodeMaterial.build(false);
                if (nodeMaterial.buildIsInProgress) {
                    await new Promise<void>((resolve) => nodeMaterial.onBuildObservable.addOnce(() => resolve()));
                }

                const rebuiltOrigWrapper = (system as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                expect(rebuiltOrigWrapper.effect).not.toBe(oldEffect);
                const origCacheAfterRebuild: Map<unknown, unknown> | undefined = (system as any)._resolvedCustomWrappers?.[ParticleSystem.BLENDMODE_ONEONE];
                expect(origCacheAfterRebuild?.has(oldEffect)).toBeFalsy();
                expect(origCacheAfterRebuild?.has(origMvWrapper.effect)).toBeFalsy();

                xrCamera.outputRenderTarget = multiviewOutput;
                engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
                const rebuiltCloneWrapper = (cloned as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                expect(rebuiltCloneWrapper.effect).not.toBe(oldCloneEffect);
                expect(rebuiltCloneWrapper.effect.defines).toContain("#define MULTIVIEW");
                const cloneCacheAfterRebuild: Map<unknown, unknown> | undefined = (cloned as any)._resolvedCustomWrappers?.[ParticleSystem.BLENDMODE_ONEONE];
                expect(cloneCacheAfterRebuild?.has(oldCloneEffect)).toBeFalsy();
                engine.unBindFramebuffer(multiviewOutput.renderTarget!);

                cloned.dispose();
            }
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });

    it("keeps one target-independent onBind observer per shared NodeMaterial effect and disposes clone-owned drawContexts exactly once", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        // Give every DrawWrapper a trackable drawContext (mirroring WebGPU indirect-buffer contexts).
        vi.spyOn(engine, "createDrawContext").mockImplementation(
            () =>
                ({
                    uniqueId: Math.random(),
                    useInstancing: false,
                    reset: vi.fn(),
                    dispose: vi.fn(),
                }) as any
        );
        const scene = new Scene(engine);
        try {
            vi.spyOn(engine, "recordVertexArrayObject").mockReturnValue({} as any);
            vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation(() => {});
            vi.spyOn(engine, "bindArrayBuffer").mockImplementation(() => {});

            const xrCamera = new FreeCamera("xrRig", Vector3.Zero(), scene);
            const multiviewOutput = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            xrCamera.outputRenderTarget = null;
            scene.activeCamera = xrCamera;

            const nodeMaterial = new NodeMaterial("particleCloneLifecycleMat", scene);
            nodeMaterial.setToDefaultParticle();
            nodeMaterial.build(false);
            if (nodeMaterial.buildIsInProgress) {
                await new Promise<void>((resolve) => nodeMaterial.onBuildObservable.addOnce(() => resolve()));
            }
            const checkInternalsSpy = vi.spyOn(nodeMaterial as any, "_checkInternals");

            const systems = [new ParticleSystem("cpuLifecycle", 16, scene), new GPUParticleSystem("gpuLifecycle", { capacity: 16 }, scene)];

            for (const system of systems) {
                xrCamera.outputRenderTarget = null;
                nodeMaterial.createEffectForParticles(system);

                const origOneOneCtx = (system as any)._customWrappers[ParticleSystem.BLENDMODE_ONEONE].drawContext;
                const origMultCtx = (system as any)._customWrappers[ParticleSystem.BLENDMODE_MULTIPLY].drawContext;

                // 1. Clone disposed BEFORE its first variant switch disposes its clone-owned drawContexts exactly once.
                const shortLivedClone = system.clone(`${system.name}_short`, Vector3.Zero());
                const shortOneOneCtx = (shortLivedClone as any)._customWrappers[ParticleSystem.BLENDMODE_ONEONE].drawContext;
                const shortMultCtx = (shortLivedClone as any)._customWrappers[ParticleSystem.BLENDMODE_MULTIPLY].drawContext;
                expect(shortOneOneCtx).not.toBe(origOneOneCtx);
                expect(shortMultCtx).not.toBe(origMultCtx);

                shortLivedClone.dispose();
                expect(shortOneOneCtx.dispose).toHaveBeenCalledTimes(1);
                expect(shortMultCtx.dispose).toHaveBeenCalledTimes(1);
                // Re-disposing does not double-dispose, and original drawContexts are untouched.
                shortLivedClone.dispose();
                expect(shortOneOneCtx.dispose).toHaveBeenCalledTimes(1);
                expect(shortMultCtx.dispose).toHaveBeenCalledTimes(1);
                expect(origOneOneCtx.dispose).not.toHaveBeenCalled();
                expect(origMultCtx.dispose).not.toHaveBeenCalled();

                // 2. Repeated clone/resolve/dispose cycles do not accumulate onBindObservable observers,
                // leak clones, or increment Effect._refCount.
                const sharedMonoEffect = (system as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                expect(sharedMonoEffect._refCount).toBe(1);

                let sharedMvEffect: any = null;
                for (let i = 0; i < 4; i++) {
                    const c = system.clone(`${system.name}_cycle_${i}`, Vector3.Zero());
                    const monoCtx = (c as any)._customWrappers[ParticleSystem.BLENDMODE_ONEONE].drawContext;
                    const multCtx = (c as any)._customWrappers[ParticleSystem.BLENDMODE_MULTIPLY].drawContext;

                    // Resolve mono first, then multiview.
                    expect((c as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect).toBe(sharedMonoEffect);
                    expect(sharedMonoEffect._refCount).toBe(1);

                    xrCamera.outputRenderTarget = multiviewOutput;
                    engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
                    const mvWrapper = (c as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                    sharedMvEffect = mvWrapper.effect;
                    const mvCtx = mvWrapper.drawContext;
                    engine.unBindFramebuffer(multiviewOutput.renderTarget!);
                    xrCamera.outputRenderTarget = null;

                    expect(sharedMvEffect.onBindObservable.observers.length).toBe(1);
                    expect(sharedMvEffect._refCount).toBe(1);
                    c.dispose();
                    expect(monoCtx.dispose).toHaveBeenCalledTimes(1);
                    expect(mvCtx.dispose).toHaveBeenCalledTimes(1);
                    expect(multCtx.dispose).toHaveBeenCalledTimes(1);
                    expect(sharedMonoEffect._refCount).toBe(1);
                    expect(sharedMvEffect._refCount).toBe(1);
                }

                // Binding the shared multiview effect runs _checkInternals exactly once regardless of prior clones.
                checkInternalsSpy.mockClear();
                sharedMvEffect.onBindObservable.notifyObservers(sharedMvEffect);
                expect(checkInternalsSpy).toHaveBeenCalledTimes(1);
            }

            // 3. Rebuilding NodeMaterial with a synchronous warm effect-cache hit keeps getCustomEffect valid
            // inside onCompiled, evicts old drawContexts, and keeps Effect._refCount balanced.
            const rebuildMat = new NodeMaterial("particleWarmRebuildMat", scene);
            rebuildMat.setToDefaultParticle();
            rebuildMat.build(false);
            if (rebuildMat.buildIsInProgress) {
                await new Promise<void>((resolve) => rebuildMat.onBuildObservable.addOnce(() => resolve()));
            }
            const rebuildPs = new ParticleSystem("warmRebuildPs", 16, scene);
            const seenCustomEffectsInOnCompiled: Array<unknown> = [];
            let onCompiledCalls = 0;
            rebuildMat.createEffectForParticles(rebuildPs, () => {
                onCompiledCalls++;
                seenCustomEffectsInOnCompiled.push(rebuildPs.getCustomEffect(ParticleSystem.BLENDMODE_ONEONE));
            });
            const initialBuildId = rebuildMat.buildId;
            const initialWrapper = (rebuildPs as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            const initialEffect = initialWrapper.effect;
            const initialCtx = initialWrapper.drawContext;
            expect(initialEffect._refCount).toBe(1);

            // Rebuild in place -> old build's effect is evicted (_refCount -> 0).
            rebuildMat.build(false);
            if (rebuildMat.buildIsInProgress) {
                await new Promise<void>((resolve) => rebuildMat.onBuildObservable.addOnce(() => resolve()));
            }
            const secondBuildId = rebuildMat.buildId;
            const secondWrapper = (rebuildPs as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            const secondEffect = secondWrapper.effect;
            const secondCtx = secondWrapper.drawContext;
            expect(secondEffect).not.toBe(initialEffect);
            expect(initialEffect._refCount).toBe(0);
            expect(initialEffect.isDisposed).toBe(true);
            expect(initialCtx.dispose).toHaveBeenCalledTimes(1);
            expect(secondEffect._refCount).toBe(1);

            // Now force a warm effect-cache hit by pre-warming buildId + 1 in the engine cache (isReady() === true)
            // so createEffectForParticles invokes onCompiled synchronously during rebuild resolution.
            const warmBuildId = secondBuildId + 100;
            const warmShaderName = `${rebuildMat.name}${warmBuildId}_${ParticleSystem.BLENDMODE_ONEONE}`;
            const prewarmedEffect = engine.createEffectForParticles(
                warmShaderName,
                (rebuildMat as any)._fragmentCompilationState.uniforms,
                (rebuildMat as any)._fragmentCompilationState.samplers,
                secondEffect.defines,
                undefined,
                undefined,
                undefined,
                rebuildPs,
                rebuildMat.shaderLanguage
            );
            vi.spyOn(prewarmedEffect, "isReady").mockReturnValue(true);
            const prewarmRefBefore = prewarmedEffect._refCount;

            onCompiledCalls = 0;
            seenCustomEffectsInOnCompiled.length = 0;
            rebuildMat.buildId = warmBuildId;
            const warmWrapper = (rebuildPs as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
            expect(warmWrapper.effect).toBe(prewarmedEffect);
            expect(onCompiledCalls).toBe(1);
            expect(seenCustomEffectsInOnCompiled[0]).toBe(secondEffect);
            expect(secondCtx.dispose).toHaveBeenCalledTimes(1);
            expect(secondEffect._refCount).toBe(0);
            expect(prewarmedEffect._refCount).toBe(prewarmRefBefore + 1);
            expect(warmBuildId).not.toBe(initialBuildId);

            // Disposing the NodeMaterial releases its acquired variant effect reference cleanly.
            rebuildMat.dispose();
            expect(prewarmedEffect._refCount).toBe(prewarmRefBefore);
            prewarmedEffect.dispose();

            // 4. Legacy customShader clone gets its own DrawWrapper/drawContext (never overwriting or sharing the source's
            // NodeMaterial slot-0 wrapper) and keeps working after the source system is disposed (both CPU & GPU).
            const legacyMat = new NodeMaterial("particleLegacyCloneMat", scene);
            legacyMat.setToDefaultParticle();
            legacyMat.build(false);
            if (legacyMat.buildIsInProgress) {
                await new Promise<void>((resolve) => legacyMat.onBuildObservable.addOnce(() => resolve()));
            }
            const legacySources = [new ParticleSystem("cpuLegacySrc", 16, scene), new GPUParticleSystem("gpuLegacySrc", { capacity: 16 }, scene)];
            for (const src of legacySources) {
                legacyMat.createEffectForParticles(src);
                const srcWrapperBefore = (src as any)._customWrappers[ParticleSystem.BLENDMODE_ONEONE];
                const srcEffectBefore = src.getCustomEffect(ParticleSystem.BLENDMODE_ONEONE);
                const srcCtxBefore = srcWrapperBefore.drawContext;

                src.customShader = {
                    shaderPath: { fragmentElement: "legacyCustomClone" },
                    shaderOptions: { uniforms: [], samplers: [], defines: ["#define LEGACY_CUSTOM"] },
                };
                Effect.ShadersStore["legacyCustomClonePixelShader"] = "void main(void) { gl_FragColor = vec4(1.0); }";

                const legacyClone = src.clone(`${src.name}_legacyClone`, Vector3.Zero());
                // Source's slot-0 NodeMaterial wrapper and effect were NOT overwritten by cloning.
                expect((src as any)._customWrappers[ParticleSystem.BLENDMODE_ONEONE]).toBe(srcWrapperBefore);
                expect(src.getCustomEffect(ParticleSystem.BLENDMODE_ONEONE)).toBe(srcEffectBefore);

                const cloneWrapper = (legacyClone as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE);
                const cloneCtx = cloneWrapper.drawContext;
                expect(cloneWrapper).not.toBe(srcWrapperBefore);
                expect(cloneCtx).not.toBe(srcCtxBefore);
                expect(cloneWrapper.effect.defines).toContain("#define LEGACY_CUSTOM");

                // Disposing the source disposes source's drawContext but leaves the clone's drawContext intact and renderable.
                src.dispose();
                expect(srcCtxBefore.dispose).toHaveBeenCalledTimes(1);
                expect(cloneCtx.dispose).not.toHaveBeenCalled();
                expect((legacyClone as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE)).toBe(cloneWrapper);
                expect(legacyClone.getCustomEffect(ParticleSystem.BLENDMODE_ONEONE)).toBe(cloneWrapper.effect);

                const enableEffectSpy = vi.spyOn(engine, "enableEffect");
                await vi.dynamicImportSettled();
                scene.updateTransformMatrix();
                if (legacyClone instanceof GPUParticleSystem) {
                    vi.spyOn((legacyClone as any)._platform, "bindDrawBuffers").mockImplementation(() => {});
                    (legacyClone as any)._render(0, scene.getViewMatrix());
                } else {
                    (legacyClone as any)._render(ParticleSystem.BLENDMODE_ONEONE);
                }
                expect(enableEffectSpy).toHaveBeenCalledWith(cloneWrapper);
                expect(cloneCtx.dispose).not.toHaveBeenCalled();
                enableEffectSpy.mockRestore();

                // Disposing the clone disposes its own legacy customShader drawContext exactly once.
                legacyClone.dispose();
                expect(cloneCtx.dispose).toHaveBeenCalledTimes(1);
            }
        } finally {
            delete Effect.ShadersStore["legacyCustomClonePixelShader"];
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

    it("releases NodeMaterial particle variant caches and Effect references when sequential systems, clones, or resolvers are gone", async () => {
        const engine = new NullEngine({ enableMultiview: true });
        const scene = new Scene(engine);
        const getCacheCount = (mat: NodeMaterial): number => {
            const caches = (mat as any)._particleEffectCaches;
            if (!caches) {
                return 0;
            }
            return typeof caches.size === "number" ? caches.size : caches.length;
        };
        try {
            vi.spyOn(engine, "recordVertexArrayObject").mockReturnValue({} as any);
            vi.spyOn(engine, "releaseVertexArrayObject").mockImplementation(() => {});
            vi.spyOn(engine, "bindArrayBuffer").mockImplementation(() => {});

            const xrCamera = new FreeCamera("xrRig", Vector3.Zero(), scene);
            const multiviewOutput = new MultiviewRenderTarget(scene, { width: 64, height: 64 });
            xrCamera.outputRenderTarget = null;
            scene.activeCamera = xrCamera;

            const nodeMaterial = new NodeMaterial("particleSequentialCacheMat", scene);
            nodeMaterial.setToDefaultParticle();
            nodeMaterial.build(false);
            if (nodeMaterial.buildIsInProgress) {
                await new Promise<void>((resolve) => nodeMaterial.onBuildObservable.addOnce(() => resolve()));
            }

            const factories = [
                {
                    label: "CPU",
                    create: (name: string) => new ParticleSystem(name, 16, scene),
                },
                {
                    label: "GPU",
                    create: (name: string) => new GPUParticleSystem(name, { capacity: 16 }, scene),
                },
            ];

            // 1. Sequential short-lived systems on one long-lived NodeMaterial (both CPU & GPU):
            // disposing each system releases its variant cache, drops Effect._refCount back to 0, and leaves no caches on the material.
            for (const { label, create } of factories) {
                const acquiredEffects: Array<Effect> = [];
                for (let i = 0; i < 4; i++) {
                    const ps = create(`${label}_seq_${i}`);
                    xrCamera.outputRenderTarget = null;
                    nodeMaterial.createEffectForParticles(ps);

                    const monoEffect: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                    const multEffect: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_MULTIPLY).effect;

                    xrCamera.outputRenderTarget = multiviewOutput;
                    engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
                    const mvEffect: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                    engine.unBindFramebuffer(multiviewOutput.renderTarget!);
                    xrCamera.outputRenderTarget = null;

                    expect(getCacheCount(nodeMaterial)).toBe(2);
                    expect(monoEffect._refCount).toBe(1);
                    expect(mvEffect._refCount).toBe(1);
                    expect(multEffect._refCount).toBe(1);
                    acquiredEffects.push(monoEffect, mvEffect, multEffect);

                    ps.dispose();

                    expect(getCacheCount(nodeMaterial)).toBe(0);
                    expect((nodeMaterial as any)._particleEffectCaches?.size ?? 0).toBe(0);
                    expect(monoEffect._refCount).toBe(0);
                    expect(monoEffect.isDisposed).toBe(true);
                    expect(mvEffect._refCount).toBe(0);
                    expect(mvEffect.isDisposed).toBe(true);
                    expect(multEffect._refCount).toBe(0);
                    expect(multEffect.isDisposed).toBe(true);
                }

                for (const effect of acquiredEffects) {
                    expect(effect._refCount).toBe(0);
                    expect(effect.isDisposed).toBe(true);
                }

                // Material remains reusable after all prior systems are disposed.
                const reusedPs = create(`${label}_reused`);
                nodeMaterial.createEffectForParticles(reusedPs);
                const reusedEffect: Effect = (reusedPs as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                expect(reusedEffect._refCount).toBe(1);
                expect(getCacheCount(nodeMaterial)).toBe(2);
                reusedPs.dispose();
                expect(getCacheCount(nodeMaterial)).toBe(0);
                expect(reusedEffect._refCount).toBe(0);
                expect(reusedEffect.isDisposed).toBe(true);
            }

            // 2. Clone outliving source (both CPU & GPU):
            // disposing source keeps the shared cache alive while clone renders; disposing clone releases the cache and effects.
            for (const { label, create } of factories) {
                const src = create(`${label}_cloneSrc`);
                xrCamera.outputRenderTarget = null;
                nodeMaterial.createEffectForParticles(src);

                const monoEffect: Effect = (src as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                const multEffect: Effect = (src as any)._getWrapper(ParticleSystem.BLENDMODE_MULTIPLY).effect;
                xrCamera.outputRenderTarget = multiviewOutput;
                engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
                const mvEffect: Effect = (src as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                engine.unBindFramebuffer(multiviewOutput.renderTarget!);
                xrCamera.outputRenderTarget = null;

                const clone = src.clone(`${label}_cloneSurviving`, Vector3.Zero());
                expect(getCacheCount(nodeMaterial)).toBe(2);

                // Disposing source keeps cache & effects alive for the surviving clone.
                src.dispose();
                expect(getCacheCount(nodeMaterial)).toBe(2);
                expect(monoEffect._refCount).toBe(1);
                expect(mvEffect._refCount).toBe(1);
                expect(multEffect._refCount).toBe(1);

                // Clone still resolves mono and multiview cleanly after source is gone.
                expect((clone as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect).toBe(monoEffect);
                xrCamera.outputRenderTarget = multiviewOutput;
                engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
                expect((clone as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect).toBe(mvEffect);
                engine.unBindFramebuffer(multiviewOutput.renderTarget!);
                xrCamera.outputRenderTarget = null;
                expect(monoEffect._refCount).toBe(1);
                expect(mvEffect._refCount).toBe(1);

                // Disposing clone drops the last reference and releases caches and effects.
                clone.dispose();
                expect(getCacheCount(nodeMaterial)).toBe(0);
                expect(monoEffect._refCount).toBe(0);
                expect(monoEffect.isDisposed).toBe(true);
                expect(mvEffect._refCount).toBe(0);
                expect(mvEffect.isDisposed).toBe(true);
                expect(multEffect._refCount).toBe(0);
                expect(multEffect.isDisposed).toBe(true);
            }

            // 3. Resolver replaced without disposing the system (both CPU & GPU):
            // re-applying createEffectForParticles repeatedly and calling setCustomEffect(null, blendMode) release old caches immediately.
            for (const { label, create } of factories) {
                const ps = create(`${label}_replaceResolver`);
                xrCamera.outputRenderTarget = null;
                nodeMaterial.createEffectForParticles(ps);

                const firstMono: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                const firstMult: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_MULTIPLY).effect;
                xrCamera.outputRenderTarget = multiviewOutput;
                engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
                const firstMv: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                engine.unBindFramebuffer(multiviewOutput.renderTarget!);
                xrCamera.outputRenderTarget = null;

                // Re-applying createEffectForParticles replaces prior resolvers without growing caches or leaking effects.
                nodeMaterial.createEffectForParticles(ps);
                nodeMaterial.createEffectForParticles(ps);
                expect(getCacheCount(nodeMaterial)).toBe(2);
                const latestMono: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
                const latestMult: Effect = (ps as any)._getWrapper(ParticleSystem.BLENDMODE_MULTIPLY).effect;
                expect(latestMono).toBe(firstMono);
                expect(latestMono._refCount).toBe(1);
                expect(latestMult).toBe(firstMult);
                expect(latestMult._refCount).toBe(1);
                expect(firstMv._refCount).toBe(0);
                expect(firstMv.isDisposed).toBe(true);

                // Clearing slot 0 releases only slot 0's cache immediately (before ps.dispose() or nodeMaterial.dispose()).
                ps.setCustomEffect(null, ParticleSystem.BLENDMODE_ONEONE);
                expect(getCacheCount(nodeMaterial)).toBe(1);
                expect(latestMono._refCount).toBe(0);
                expect(latestMono.isDisposed).toBe(true);
                expect(latestMult._refCount).toBe(1);

                // Clearing slot 2 releases the remaining cache immediately.
                ps.setCustomEffect(null, ParticleSystem.BLENDMODE_MULTIPLY);
                expect(getCacheCount(nodeMaterial)).toBe(0);
                expect(latestMult._refCount).toBe(0);
                expect(latestMult.isDisposed).toBe(true);

                // Subsequent dispose is idempotent.
                ps.dispose();
                expect(getCacheCount(nodeMaterial)).toBe(0);
                expect(latestMono._refCount).toBe(0);
                expect(latestMult._refCount).toBe(0);
            }

            // 4. Two concurrent systems on the same NodeMaterial: disposing one preserves the other's registered shader and effects.
            const concurrentA = new ParticleSystem("concurrentA", 16, scene);
            const concurrentB = new ParticleSystem("concurrentB", 16, scene);
            nodeMaterial.createEffectForParticles(concurrentA);
            nodeMaterial.createEffectForParticles(concurrentB);
            const sharedEffectA: Effect = (concurrentA as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
            const sharedEffectB: Effect = (concurrentB as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
            expect(sharedEffectB).toBe(sharedEffectA);
            expect(sharedEffectA._refCount).toBe(2);
            expect(getCacheCount(nodeMaterial)).toBe(4);
            const shaderKey0 = `${nodeMaterial.name}${nodeMaterial.buildId}_${ParticleSystem.BLENDMODE_ONEONE}PixelShader`;
            expect(Effect.ShadersStore[shaderKey0]).toBeDefined();

            concurrentA.dispose();
            expect(getCacheCount(nodeMaterial)).toBe(2);
            expect(sharedEffectB._refCount).toBe(1);
            expect(sharedEffectB.isDisposed).toBe(false);
            expect(Effect.ShadersStore[shaderKey0]).toBeDefined();

            // concurrentB can still resolve a new variant cleanly.
            xrCamera.outputRenderTarget = multiviewOutput;
            engine.bindMultiviewFramebuffer(multiviewOutput.renderTarget!);
            const mvB: Effect = (concurrentB as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
            engine.unBindFramebuffer(multiviewOutput.renderTarget!);
            xrCamera.outputRenderTarget = null;
            expect(mvB.defines).toContain("#define MULTIVIEW");
            expect(mvB._refCount).toBe(1);

            concurrentB.dispose();
            expect(getCacheCount(nodeMaterial)).toBe(0);
            expect(sharedEffectB._refCount).toBe(0);
            expect(sharedEffectB.isDisposed).toBe(true);
            expect(mvB._refCount).toBe(0);
            expect(mvB.isDisposed).toBe(true);
            expect(Effect.ShadersStore[shaderKey0]).toBeUndefined();

            // 5. Fallback IParticleSystem without _setCustomEffectResolver releases its cache on onDisposeObservable.
            const fallbackDisposeObservable = new Observable<IParticleSystem>();
            const fallbackEffects: Record<number, Effect | null> = {};
            const fallbackPs = {
                fillDefines: (defines: string[]) => {
                    defines.push("#define FALLBACK_CUSTOM_PS");
                },
                fillUniformsAttributesAndSamplerNames: () => {},
                setCustomEffect: (effect: Effect | null, blendMode: number) => {
                    fallbackEffects[blendMode] = effect;
                },
                onDisposeObservable: fallbackDisposeObservable,
            } as unknown as IParticleSystem;
            nodeMaterial.createEffectForParticles(fallbackPs);
            expect(getCacheCount(nodeMaterial)).toBe(2);
            const fb0 = fallbackEffects[ParticleSystem.BLENDMODE_ONEONE]!;
            const fb2 = fallbackEffects[ParticleSystem.BLENDMODE_MULTIPLY]!;
            expect(fb0._refCount).toBe(1);
            expect(fb2._refCount).toBe(1);

            fallbackDisposeObservable.notifyObservers(fallbackPs);
            expect(getCacheCount(nodeMaterial)).toBe(0);
            expect(fb0._refCount).toBe(0);
            expect(fb0.isDisposed).toBe(true);
            expect(fb2._refCount).toBe(0);
            expect(fb2.isDisposed).toBe(true);

            // 6. Disposing a particle system while an async NodeMaterial build is pending cancels deferred attachment,
            // and disposing a NodeMaterial before its attached system is idempotent when the system later disposes.
            const asyncMat = new NodeMaterial("particleAsyncDisposeMat", scene);
            asyncMat.setToDefaultParticle();
            const disposedBeforeBuild = new ParticleSystem("disposedBeforeBuild", 16, scene);
            asyncMat.createEffectForParticles(disposedBeforeBuild);
            expect(asyncMat.buildIsInProgress).toBe(true);
            disposedBeforeBuild.dispose();
            await new Promise<void>((resolve) => asyncMat.onBuildObservable.addOnce(() => resolve()));
            expect(getCacheCount(asyncMat)).toBe(0);

            const matDisposedFirstPs = new ParticleSystem("matDisposedFirstPs", 16, scene);
            asyncMat.createEffectForParticles(matDisposedFirstPs);
            const matFirstEffect: Effect = (matDisposedFirstPs as any)._getWrapper(ParticleSystem.BLENDMODE_ONEONE).effect;
            expect(matFirstEffect._refCount).toBe(1);
            asyncMat.dispose();
            expect(getCacheCount(asyncMat)).toBe(0);
            expect(matFirstEffect._refCount).toBe(0);
            expect(matFirstEffect.isDisposed).toBe(true);
            matDisposedFirstPs.dispose();
            expect(matFirstEffect._refCount).toBe(0);
        } finally {
            await vi.dynamicImportSettled();
            scene.dispose();
            engine.dispose();
        }
    });
});
