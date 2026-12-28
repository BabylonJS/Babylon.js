import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { type FrameGraphRenderPass } from "core/FrameGraph/Passes/renderPass";
import { FrameGraphIblShadowsRendererTask } from "core/FrameGraph/Tasks/Rendering/iblShadowsRendererTask.pure";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Vector3 } from "core/Maths/math.vector";
import { _SceneBlueNoiseTextures } from "core/Misc/blueNoiseTextureTools";
import { Logger } from "core/Misc/logger";
import { Observable } from "core/Misc/observable";
import { IblShadowsRenderPipeline } from "core/Rendering/IBLShadows/iblShadowsRenderPipeline";
import { Scene } from "core/scene";
// Loaded up front so the effects of the task's stages do not request them over the network.
import "core/Shaders/iblShadowAccumulation.fragment";
import "core/Shaders/iblShadowSpatialBlur.fragment";
import "core/Shaders/iblShadowVoxelTracing.fragment";
import { expectGeneratedNoise, holdBlueNoiseRequests, type NoiseRequests } from "../Misc/helpers/blueNoiseRequests";

describe("IBL shadows blue noise texture", () => {
    let engine: NullEngine;
    let scene: Scene;
    let noise: NoiseRequests;
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        engine = new NullEngine({ renderHeight: 256, renderWidth: 256, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 1 });
        noise = holdBlueNoiseRequests(engine);
        warn = vi.spyOn(Logger, "Warn");
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        engine.dispose();
        vi.restoreAllMocks();
    });

    // Stands in a ready ICDF generator for the scene's: the real one renders procedural textures the NullEngine can't.
    const useReadyCdfGenerator = () => {
        const icdf = new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene);
        Object.defineProperty(scene, "iblCdfGenerator", {
            configurable: true,
            value: { isReady: () => true, getIcdfTexture: () => icdf, onTextureChangedObservable: new Observable(), onGeneratedObservable: new Observable() },
        });
    };

    describe("IblShadowsRenderPipeline", () => {
        // The NullEngine can't create the geometry buffer and voxel grid of a pipeline, so these tests run its noise and
        // readiness methods on a stand-in with the state they read: the scene, the placeholder texture and the stages, all ready.
        const createPipeline = () => {
            const ready = { isReady: () => true };
            return {
                scene,
                _dummyTexture2d: new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene),
                _voxelRenderer: ready,
                _voxelTracingPass: ready,
                _spatialBlurPass: ready,
                _accumulationPass: ready,
            };
        };
        type Pipeline = ReturnType<typeof createPipeline>;
        const getNoiseTexture = (pipeline: Pipeline) => IblShadowsRenderPipeline.prototype._getNoiseTexture.call(pipeline as unknown as IblShadowsRenderPipeline);
        const isReady = (pipeline: Pipeline) => IblShadowsRenderPipeline.prototype.isReady.call(pipeline as unknown as IblShadowsRenderPipeline);

        beforeEach(() => useReadyCdfGenerator());

        it("requests the scene's blue noise through the scene, and waits for it", () => {
            const pipeline = createPipeline();
            expect(noise.requests).toHaveLength(0);

            expect(isReady(pipeline)).toBe(false);
            expect(noise.requests).toHaveLength(1);
            expect(noise.requests[0].scene).toBe(scene);
            // The texture is shared, so binding it doesn't request it again.
            expect(getNoiseTexture(pipeline)).toBe(pipeline._dummyTexture2d);
            expect(noise.requests).toHaveLength(1);
        });

        it("traces with a placeholder while the blue noise loads, then with the loaded texture", () => {
            const pipeline = createPipeline();
            expect(getNoiseTexture(pipeline)).toBe(pipeline._dummyTexture2d);
            expect(noise.requests).toHaveLength(1);

            noise.requests[0].load();
            expect(getNoiseTexture(pipeline)).toBe(_SceneBlueNoiseTextures[scene.uniqueId]);
            expect(getNoiseTexture(pipeline).name).toContain("blue_noise_rgb.png");
            expect(isReady(pipeline)).toBe(true);
            expect(warn).not.toHaveBeenCalled();
        });

        it("becomes ready, and traces with generated blue noise, once the blue noise fails to load", () => {
            const pipeline = createPipeline();
            expect(isReady(pipeline)).toBe(false);

            noise.requests[0].fail("404");
            expect(isReady(pipeline)).toBe(true);
            expectGeneratedNoise(getNoiseTexture(pipeline));
            expect(warn).toHaveBeenCalledOnce();
            expect(noise.generated).toBe(1);

            scene.dispose();
            expect(noise.requests[0].texture._references).toBe(0);
        });
    });

    describe("FrameGraphIblShadowsRendererTask", () => {
        const createTask = () => {
            const frameGraph = new FrameGraph(scene);
            const task = new FrameGraphIblShadowsRendererTask("ibl", frameGraph);
            const createTarget = (name: string) =>
                frameGraph.textureManager.createRenderTargetTexture(name, {
                    size: { width: 16, height: 16 },
                    options: { createMipMaps: false, types: [Constants.TEXTURETYPE_UNSIGNED_BYTE], formats: [Constants.TEXTUREFORMAT_RGBA], samples: 1, useSRGBBuffers: [false] },
                    sizeIsPercentage: false,
                });
            task.depthTexture = createTarget("depth");
            task.normalTexture = createTarget("normal");
            task.positionTexture = createTarget("position");
            task.velocityTexture = createTarget("velocity");
            // Record the task alone: its stages record their own passes.
            const stages = task as unknown as Record<string, { record: () => void }>;
            for (const stage of ["_voxelizationTask", "_tracingTask", "_spatialBlurTask", "_accumulationTask"]) {
                vi.spyOn(stages[stage], "record").mockImplementation(() => {});
            }
            vi.spyOn(frameGraph, "addRenderPass").mockReturnValue({ setRenderTarget: () => {}, setExecuteFunc: () => {} } as unknown as FrameGraphRenderPass);
            return { frameGraph, task };
        };

        // Makes the ICDF and environment textures ready, which the task waits for with the blue noise texture.
        const readyExceptNoise = () => {
            useReadyCdfGenerator();
            scene.environmentTexture = new RawTexture(new Uint8Array(16 * 4), 4, 4, Constants.TEXTUREFORMAT_RGBA, scene);
        };

        const internals = (task: FrameGraphIblShadowsRendererTask) =>
            task as unknown as { _dependenciesResolved: boolean; _lastImportedBlueNoiseTexture: unknown; _tracingTask: { blueNoiseTexture?: number } };

        it("requests the scene's blue noise once it records its passes, through the scene", () => {
            const { task } = createTask();
            expect(noise.requests).toHaveLength(0);

            task.record();
            expect(noise.requests).toHaveLength(1);
            expect(noise.requests[0].scene).toBe(scene);
        });

        it("requests the scene's blue noise when it records its passes with delayed texture loading", () => {
            scene.useDelayedTextureLoading = true;
            const { task } = createTask();
            readyExceptNoise();
            task.record();
            expect(noise.requests).toHaveLength(1);

            noise.requests[0].load();
            expect(internals(task)._dependenciesResolved).toBe(true);
        });

        it("doesn't give its passes the blue noise texture while it loads", () => {
            const { task } = createTask();
            readyExceptNoise();
            task.record();
            expect(noise.requests).toHaveLength(1);
            expect(internals(task)._tracingTask.blueNoiseTexture).toBeUndefined();
            expect(internals(task)._lastImportedBlueNoiseTexture).toBeNull();
            expect(internals(task)._dependenciesResolved).toBe(false);
        });

        // The tests below don't render the scene: a frame graph executed on its own doesn't notify onBeforeRenderObservable, so
        // the task must learn of the blue noise texture from the texture itself.
        it("enables the shadows with generated blue noise once the blue noise fails to load", () => {
            const { task } = createTask();
            readyExceptNoise();
            task.record();
            expect(internals(task)._dependenciesResolved).toBe(false);

            noise.requests[0].fail("404");
            expect(internals(task)._dependenciesResolved).toBe(true);
            const generated = _SceneBlueNoiseTextures[scene.uniqueId];
            expectGeneratedNoise(generated);
            expect(internals(task)._lastImportedBlueNoiseTexture).toBe(generated.getInternalTexture());
            expect(internals(task)._tracingTask.blueNoiseTexture).toBeDefined();
            expect(warn).toHaveBeenCalledOnce();
        });

        it("enables the shadows with the blue noise once it loads", () => {
            const { task } = createTask();
            readyExceptNoise();
            task.record();
            expect(internals(task)._dependenciesResolved).toBe(false);

            noise.requests[0].load();
            expect(internals(task)._dependenciesResolved).toBe(true);
            expect(internals(task)._lastImportedBlueNoiseTexture).toBe(noise.requests[0].texture);
            expect(noise.generated).toBe(0);
        });

        it("stops listening for the blue noise once disposed", () => {
            const { task } = createTask();
            readyExceptNoise();
            task.record();
            task.dispose();

            const resolved = vi.spyOn(task as unknown as { _tryEnableShadowsTasks: () => boolean }, "_tryEnableShadowsTasks");
            noise.requests[0].load();
            expect(resolved).not.toHaveBeenCalled();
        });
    });
});
