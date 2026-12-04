import { NullEngine } from "core/Engines/nullEngine";
import { type Effect } from "core/Materials/effect";
import { ThinPassCubePostProcess } from "core/PostProcesses/thinPassPostProcess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { WebGPUCacheRenderPipelineTree } from "core/Engines/WebGPU/webgpuCacheRenderPipelineTree";
import { type WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import { type VertexBuffer } from "core/Buffers/buffer";

describe("ThinPassCubePostProcess", () => {
    let engine: NullEngine;

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
    });

    afterEach(() => {
        engine.dispose();
    });

    const cachedEffects = () => Object.values((engine as any)._compiledEffects as { [key: string]: Effect });

    it("keeps the effect of each face it showed, so that going back to a face does not create a new effect", async () => {
        const pass = new ThinPassCubePostProcess("passCube", engine);
        await pass.effect.whenCompiledAsync();
        const positiveX = pass.effect;
        pass.face = 1;
        await pass.effect.whenCompiledAsync();
        const negativeX = pass.effect;
        expect(negativeX).not.toBe(positiveX);

        // After the warm-up, the pass alternates between the two compiled effects
        const effectIds = new Set<number>();
        for (let i = 0; i < 6; i++) {
            pass.face = i % 2;
            await pass.effect.whenCompiledAsync();
            expect(pass.effect.isReady()).toBe(true);
            effectIds.add(pass.effect.uniqueId);
        }

        expect(effectIds).toEqual(new Set([positiveX.uniqueId, negativeX.uniqueId]));
        expect(positiveX.isDisposed).toBe(false);
        expect(negativeX.isDisposed).toBe(false);
        // One reference for the face, one for the current effect of the wrapper
        expect(positiveX._refCount).toBe(1);
        expect(negativeX._refCount).toBe(2);
        expect(new Set(cachedEffects())).toEqual(new Set([positiveX, negativeX]));

        pass.dispose();
        expect(positiveX.isDisposed).toBe(true);
        expect(negativeX.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("does not create WebGPU render pipelines when drawing alternating faces after the warm-up", async () => {
        // The WebGPU render pipeline cache of the engine, with a mock device: the pipelines are keyed by the effect unique id
        const device = {
            limits: { maxVertexBufferArrayStride: 2048, maxVertexAttributes: 16 },
            createRenderPipeline: vi.fn(() => ({})),
            createPipelineLayout: vi.fn(() => ({})),
            createBindGroupLayout: vi.fn(() => ({})),
        } as unknown as GPUDevice;
        const emptyVertexBuffer = {
            getSize: () => 1,
            getIsInstanced: () => false,
            type: Constants.FLOAT,
            normalized: false,
            byteStride: 12,
            byteOffset: 0,
            effectiveByteStride: 12,
            effectiveByteOffset: 0,
            effectiveBuffer: null,
            hashCode: 12 << 12,
        } as unknown as VertexBuffer;
        WebGPUCacheRenderPipelineTree.ResetCache();
        const pipelineCache = new WebGPUCacheRenderPipelineTree(device, emptyVertexBuffer);
        pipelineCache.reset();
        // What a WebGPU pipeline context gives the cache for the current effect of the pass (same render state for every draw)
        const draw = (effect: Effect) =>
            pipelineCache.getRenderPipeline(
                Constants.MATERIAL_TriangleFillMode,
                {
                    uniqueId: effect.uniqueId,
                    getEngine: () => ({}),
                    _pipelineContext: {
                        stages: { vertexStage: { module: {}, entryPoint: "main" }, fragmentStage: { module: {}, entryPoint: "main" } },
                        shaderProcessingContext: {
                            attributeNamesFromEffect: [],
                            attributeLocationsFromEffect: [],
                            bindGroupLayoutEntries: [],
                            bindGroupEntries: [],
                            bindGroupLayoutEntryInfo: [],
                        },
                        bindGroupLayouts: {},
                    } as unknown as WebGPUPipelineContext,
                } as unknown as Effect,
                1
            );

        const pass = new ThinPassCubePostProcess("passCube", engine);
        // Warm-up: both faces drawn once
        for (const face of [0, 1]) {
            pass.face = face;
            await pass.effect.whenCompiledAsync();
            draw(pass.effect);
        }
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);

        for (let i = 0; i < 8; i++) {
            pass.face = i % 2;
            await pass.effect.whenCompiledAsync();
            draw(pass.effect);
        }

        expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        pass.dispose();
        WebGPUCacheRenderPipelineTree.ResetCache();
    });

    it("ignores a face that is not an integer, so that no effect is kept outside the six face slots", async () => {
        const pass = new ThinPassCubePostProcess("passCube", engine);
        const positiveX = pass.effect;
        pass.face = 2;
        const positiveY = pass.effect;
        await positiveY.whenCompiledAsync();

        pass.face = 0.5;
        expect(pass.face).toBe(2);
        // A rebuild keeps the effect in the slot of the current face
        pass.updateEffect("#define NEGATIVEZ");
        const rebuilt = pass.effect;
        await rebuilt.whenCompiledAsync();
        expect(rebuilt).not.toBe(positiveY);
        expect(positiveY.isDisposed).toBe(true);
        expect(new Set(cachedEffects())).toEqual(new Set([positiveX, rebuilt]));

        pass.dispose();
        expect(rebuilt.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("keeps a single reference when the face does not change", () => {
        const pass = new ThinPassCubePostProcess("passCube", engine);
        const effect = pass.effect;

        pass.face = 0;
        pass.face = 0;

        expect(pass.effect).toBe(effect);
        expect(effect._refCount).toBe(2);
        pass.dispose();
        expect(effect.isDisposed).toBe(true);
    });
});
