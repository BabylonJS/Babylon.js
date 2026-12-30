import { describe, it, expect, beforeEach, vi } from "vitest";
import { WebGPUCacheRenderPipeline } from "core/Engines/WebGPU/webgpuCacheRenderPipeline";
import { WebGPUCacheRenderPipelineTree } from "core/Engines/WebGPU/webgpuCacheRenderPipelineTree";
import { Constants } from "core/Engines/constants";
import { type Effect } from "core/Materials/effect";
import { type VertexBuffer } from "core/Buffers/buffer";
import { type WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { RegisterEnginesWebGPUExtensionsEngineAlphaToCoverage } from "core/Engines/WebGPU/Extensions/engine.alphaToCoverage.pure";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { Logger } from "core/Misc/logger";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Geometry } from "core/Meshes/geometry";
import { Mesh } from "core/Meshes/mesh";
import { Buffer, VertexBuffer as ConcreteVertexBuffer } from "core/Buffers/buffer";
import { WebGPUDataBuffer } from "core/Meshes/WebGPU/webgpuDataBuffer";
import "core/Buffers/buffer.align";

// Minimal mock types for the pipeline cache tests
function createMockDevice(): GPUDevice {
    const asyncMockPipeline = { label: "mock-pipeline-async" } as unknown as GPURenderPipeline;
    let pipelineId = 0;

    return {
        limits: { maxVertexBufferArrayStride: 2048, maxVertexAttributes: 16 },
        createRenderPipeline: vi.fn(() => ({ label: `mock-pipeline-${pipelineId++}` }) as unknown as GPURenderPipeline),
        createRenderPipelineAsync: vi.fn(() => Promise.resolve(asyncMockPipeline)),
        createPipelineLayout: vi.fn(() => ({})),
        createBindGroupLayout: vi.fn(() => ({})),
    } as unknown as GPUDevice;
}

function createMockEffect(uniqueId: number, attributes: string[] = []): Effect {
    return {
        uniqueId,
        getEngine: () => ({}),
        _pipelineContext: {
            stages: {
                vertexStage: { module: {}, entryPoint: "main" },
                fragmentStage: { module: {}, entryPoint: "main" },
            },
            shaderProcessingContext: {
                attributeNamesFromEffect: attributes,
                attributeLocationsFromEffect: attributes.map((_, index) => index),
                bindGroupLayoutEntries: [],
                bindGroupEntries: [],
                bindGroupLayoutEntryInfo: [],
            },
            bindGroupLayouts: {},
        } as unknown as WebGPUPipelineContext,
    } as unknown as Effect;
}

function createMockVertexBuffer(buffer: unknown = null, effectiveByteOffset = 0, effectiveByteStride = 12): VertexBuffer {
    return {
        getSize: (sizeInBytes?: boolean) => (sizeInBytes ? 4 : 1),
        getIsInstanced: () => false,
        type: Constants.FLOAT,
        normalized: false,
        byteStride: effectiveByteStride,
        byteOffset: effectiveByteOffset,
        effectiveByteStride,
        effectiveByteOffset,
        effectiveBuffer: buffer ? { underlyingResource: buffer } : null,
        hashCode: effectiveByteStride << 12,
        _validOffsetRange: undefined,
    } as unknown as VertexBuffer;
}

describe("WebGPUCacheRenderPipeline", () => {
    let device: GPUDevice;
    let cache: WebGPUCacheRenderPipelineTree;
    let effect: Effect;

    beforeEach(() => {
        device = createMockDevice();
        const emptyVB = createMockVertexBuffer();
        cache = new WebGPUCacheRenderPipelineTree(device, emptyVB);
        effect = createMockEffect(1);

        WebGPUCacheRenderPipelineTree.ResetCache();
        cache.reset();
    });

    describe("getRenderPipeline", () => {
        it.each(["r32float", "r8uint"] as const)("does not enable blending on a write-masked %s attachment", (format) => {
            const textures = ["rgba8unorm", format].map((textureFormat) => ({ _hardwareTexture: { format: textureFormat } }) as unknown as InternalTexture);
            cache.setMRT(textures);
            cache.setMRTAttachments([1, 0]);
            cache.setAlphaBlendEnabled([true], 1);

            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledWith(
                expect.objectContaining({
                    fragment: expect.objectContaining({
                        targets: [expect.objectContaining({ format: "rgba8unorm", writeMask: 15, blend: expect.any(Object) }), { format, writeMask: 0 }],
                    }),
                })
            );
        });

        it("should create a pipeline on cache miss", () => {
            const pipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(pipeline).toBeDefined();
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        });

        it("should return cached pipeline on second call with same state", () => {
            const pipeline1 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            const pipeline2 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(pipeline1).toBe(pipeline2);
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        });

        it("should create a new pipeline when effect changes", () => {
            const effect2 = createMockEffect(2);

            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect2, 1, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        });

        it("should create a new pipeline when fill mode changes", () => {
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            cache.getRenderPipeline(Constants.MATERIAL_WireFrameFillMode, effect, 1, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        });

        it("should create a new pipeline when the vertex buffer merge structure changes", () => {
            effect = createMockEffect(1, ["position", "normal"]);
            const sharedBuffer = {};

            cache.setBuffers(
                {
                    position: createMockVertexBuffer(sharedBuffer, 0, 16),
                    normal: createMockVertexBuffer(sharedBuffer, 4, 16),
                },
                null,
                null
            );
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            cache.setBuffers(
                {
                    position: createMockVertexBuffer({}, 0, 16),
                    normal: createMockVertexBuffer({}, 4, 16),
                },
                null,
                null
            );
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        });

        it("should create a new pipeline when merged vertex attribute offsets change", () => {
            effect = createMockEffect(1, ["position", "normal"]);
            const firstBuffer = {};

            cache.setBuffers(
                {
                    position: createMockVertexBuffer(firstBuffer, 0, 16),
                    normal: createMockVertexBuffer(firstBuffer, 4, 16),
                },
                null,
                null
            );
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            const secondBuffer = {};
            cache.setBuffers(
                {
                    position: createMockVertexBuffer(secondBuffer, 4, 16),
                    normal: createMockVertexBuffer(secondBuffer, 8, 16),
                },
                null,
                null
            );
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        });

        it("should make all the vertices read the single element of the empty vertex buffer when an attribute is missing", () => {
            effect = createMockEffect(1, ["position", "size"]);
            const position = createMockVertexBuffer({});
            const getVertexBufferLayouts = () => vi.mocked(device.createRenderPipeline).mock.lastCall![0].vertex.buffers;

            cache.setBuffers({ position }, null, null);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(getVertexBufferLayouts()).toEqual([expect.objectContaining({ arrayStride: 12 }), expect.objectContaining({ arrayStride: 0 })]);

            // Same format and stride as the empty vertex buffer
            cache.setBuffers({ position, size: createMockVertexBuffer({}) }, null, null);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(getVertexBufferLayouts()).toEqual([expect.objectContaining({ arrayStride: 12 }), expect.objectContaining({ arrayStride: 12 })]);
        });

        it("should reuse a pipeline when only the underlying vertex buffer changes", () => {
            effect = createMockEffect(1, ["position", "normal"]);
            const firstBuffer = {};

            cache.setBuffers(
                {
                    position: createMockVertexBuffer(firstBuffer, 0, 16),
                    normal: createMockVertexBuffer(firstBuffer, 4, 16),
                },
                null,
                null
            );
            const firstPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            const differentLayoutBuffer = {};
            cache.setBuffers(
                {
                    position: createMockVertexBuffer(differentLayoutBuffer, 4, 16),
                    normal: createMockVertexBuffer(differentLayoutBuffer, 8, 16),
                },
                null,
                null
            );
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            const secondBuffer = {};
            cache.setBuffers(
                {
                    position: createMockVertexBuffer(secondBuffer, 0, 16),
                    normal: createMockVertexBuffer(secondBuffer, 4, 16),
                },
                null,
                null
            );
            const reusedPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(reusedPipeline).toBe(firstPipeline);
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        });

        it("should reuse a pipeline when invalid vertex offsets change", () => {
            effect = createMockEffect(1, ["position"]);

            cache.setBuffers({ position: createMockVertexBuffer({}, 16, 16) }, null, null);
            const firstPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            cache.setBuffers({ position: createMockVertexBuffer({}, 32, 16) }, null, null);
            const reusedPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(reusedPipeline).toBe(firstPipeline);
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        });

        it("should enable alpha-to-coverage in multisampled pipelines", () => {
            RegisterEnginesWebGPUExtensionsEngineAlphaToCoverage();
            cache.setAlphaToCoverage(true);

            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 4, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledWith(
                expect.objectContaining({
                    multisample: {
                        count: 4,
                        alphaToCoverageEnabled: true,
                    },
                })
            );
        });

        it("should create a new pipeline when alpha-to-coverage changes", () => {
            RegisterEnginesWebGPUExtensionsEngineAlphaToCoverage();
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 4, 0);
            cache.setAlphaToCoverage(true);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 4, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        });

        it("should disable alpha-to-coverage in single-sample pipeline descriptors", () => {
            RegisterEnginesWebGPUExtensionsEngineAlphaToCoverage();
            cache.setAlphaToCoverage(true);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            cache.setAlphaToCoverage(false);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
            expect(device.createRenderPipeline).toHaveBeenCalledWith(
                expect.objectContaining({
                    multisample: {
                        count: 1,
                        alphaToCoverageEnabled: false,
                    },
                })
            );
        });

        it("keeps every cached pipeline state key within 31-bit signed Smi bounds across MRT, stencil, float slope scale, and 32-bit textureState", () => {
            effect = createMockEffect(7, ["position", "normal"]);
            const sharedBuffer = {};
            const textures = ["rgba8unorm", "rgba16float", "r32float", "rg16float", "bgra8unorm", "rgba8unorm-srgb", "r16float", "rg8unorm"].map(
                (textureFormat) => ({ _hardwareTexture: { format: textureFormat } }) as unknown as InternalTexture
            );

            cache.setMRT(textures);
            cache.setStencilState(
                true,
                Constants.LEQUAL,
                Constants.INCR,
                Constants.REPLACE,
                Constants.KEEP,
                0xaa,
                0x55,
                Constants.GEQUAL,
                Constants.DECR,
                Constants.INVERT,
                Constants.ZERO
            );
            cache.setDepthCullingState(true, 1, 2, -1.25, -1000, true, true, Constants.LESS);
            cache.setAlphaBlendEnabled([true, true], 2);
            cache.setAlphaBlendFactors(
                [Constants.GL_ALPHA_FUNCTION_SRC_ALPHA, Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA, 1, Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA, 1, 1, 1, 1],
                [Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD]
            );
            cache.setBuffers(
                {
                    position: createMockVertexBuffer(sharedBuffer, 0, 32),
                    normal: createMockVertexBuffer(sharedBuffer, 12, 32),
                },
                null,
                null
            );

            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 4, 0xffffffff >>> 0);

            const paths = WebGPUCacheRenderPipelineTree.GetPipelines();
            expect(paths).toHaveLength(1);
            for (const word of paths[0]) {
                expect(Number.isInteger(word)).toBe(true);
                expect(word).toBeGreaterThanOrEqual(-0x40000000);
                expect(word).toBeLessThanOrEqual(0x3fffffff);
            }
        });

        it("distinguishes MRT target-0 blend inheritance from an explicitly disabled secondary target blend", () => {
            const textures = ["rgba8unorm", "rgba8unorm"].map((textureFormat) => ({ _hardwareTexture: { format: textureFormat } }) as unknown as InternalTexture);
            cache.setMRT(textures);
            cache.setAlphaBlendFactors(
                [1, 1, 1, 1, 1, 1, 1, 1],
                [Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD]
            );

            // Target 1 inherits target 0's blend when numTargetEnabled === 1.
            cache.setAlphaBlendEnabled([true], 1);
            const inheritedPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            // Target 1 explicitly disables blending when numTargetEnabled === 2.
            cache.setAlphaBlendEnabled([true, false], 2);
            const disabledSecondaryPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(disabledSecondaryPipeline).not.toBe(inheritedPipeline);
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
            expect(vi.mocked(device.createRenderPipeline).mock.calls[0][0].fragment?.targets).toEqual([
                expect.objectContaining({ blend: expect.any(Object) }),
                expect.objectContaining({ blend: expect.any(Object) }),
            ]);
            expect(vi.mocked(device.createRenderPipeline).mock.calls[1][0].fragment?.targets).toEqual([
                expect.objectContaining({ blend: expect.any(Object) }),
                expect.not.objectContaining({ blend: expect.any(Object) }),
            ]);
        });

        it("distinguishes swapped MRT target blend modes, disabled target 0 with blended target 1, and fractional zOffset slope scales", () => {
            const textures = ["rgba8unorm", "rgba8unorm"].map((textureFormat) => ({ _hardwareTexture: { format: textureFormat } }) as unknown as InternalTexture);
            cache.setMRT(textures);

            const premul = [1, Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA, 1, Constants.GL_ALPHA_FUNCTION_ONE_MINUS_SRC_ALPHA];
            const additive = [1, 1, 1, 1];
            const addEq = [Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD];

            cache.setAlphaBlendEnabled([true, true], 2);
            cache.setAlphaBlendFactors([...premul, ...additive], addEq);
            const p1 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            cache.setAlphaBlendFactors([...additive, ...premul], addEq);
            const p2 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            cache.setAlphaBlendEnabled([false, true], 1);
            cache.setAlphaBlendFactors([1, 0, 1, 0, ...additive], addEq);
            const p3 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            cache.setDepthBiasSlopeScale(-1.25);
            const p4 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            cache.setDepthBiasSlopeScale(-1.75);
            const p5 = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(new Set([p1, p2, p3, p4, p5]).size).toBe(5);
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(5);
        });
    });

    describe("ReleaseEffect", () => {
        it("forgets the pipelines of a released effect and keeps the others", () => {
            const effect2 = createMockEffect(2);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            cache.getRenderPipeline(Constants.MATERIAL_WireFrameFillMode, effect, 1, 0);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect2, 1, 0);
            expect(WebGPUCacheRenderPipelineTree.GetNodeCounts().pipelineCount).toBe(3);

            WebGPUCacheRenderPipelineTree.ReleaseEffect(effect.uniqueId);

            expect(WebGPUCacheRenderPipelineTree.GetNodeCounts().pipelineCount).toBe(1);
            expect(WebGPUCacheRenderPipelineTree.GetPipelines().every((path) => !path.includes(effect.uniqueId))).toBe(true);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect2, 1, 0);
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(3);
        });
    });

    describe("preWarmPipeline", () => {
        it("should return null when pipeline is already cached", () => {
            // First, create the pipeline synchronously
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            // Pre-warming the same state should return null (already cached)
            const result = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(result).toBeNull();
            expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
        });

        it("should return a Promise on cache miss", () => {
            const result = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(result).toBeInstanceOf(Promise);
            expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
        });

        it("should resolve with the compiled pipeline", async () => {
            const promise = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(promise).not.toBeNull();
            const pipeline = await promise!;
            expect(pipeline).toBeDefined();
            expect(pipeline.label).toBe("mock-pipeline-async");
        });

        it("should store the pipeline in cache after async completion", async () => {
            const promise = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            await promise;

            // Now getRenderPipeline should find it cached (no sync creation needed)
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            // createRenderPipeline (sync) should NOT have been called
            expect(device.createRenderPipeline).not.toHaveBeenCalled();
        });

        it("should allow multiple pre-warms via Promise.all", async () => {
            const effect2 = createMockEffect(2);
            const effect3 = createMockEffect(3);

            const promises: Promise<GPURenderPipeline>[] = [];

            const p1 = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            if (p1) {
                promises.push(p1);
            }

            const p2 = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect2, 1, 0);
            if (p2) {
                promises.push(p2);
            }

            const p3 = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect3, 1, 0);
            if (p3) {
                promises.push(p3);
            }

            expect(promises).toHaveLength(3);
            expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(3);

            await Promise.all(promises);

            // All three should now be cached
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect2, 1, 0);
            cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect3, 1, 0);

            expect(device.createRenderPipeline).not.toHaveBeenCalled();
        });

        it("should create a pipeline configuration once while it is pending", async () => {
            const p1 = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);
            const p2 = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(p2).toBe(p1);
            expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
            expect(WebGPUCacheRenderPipelineTree.NumPendingPipelines).toBe(1);

            await p1;
            expect(WebGPUCacheRenderPipelineTree.NumPendingPipelines).toBe(0);
        });
    });

    describe("tryGetRenderPipeline", () => {
        it("should return null while the pipeline is created asynchronously, then the cached pipeline", async () => {
            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);

            const pipeline = await cache.lastPendingPipeline!;

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBe(pipeline);
            expect(device.createRenderPipeline).not.toHaveBeenCalled();
        });

        it("should share the creation started by preWarmPipeline", () => {
            const prewarm = cache.preWarmPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            expect(cache.lastPendingPipeline).toBe(prewarm);
            expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
        });

        it("should report a failed creation and create the pipeline synchronously at the next miss", async () => {
            vi.mocked(device.createRenderPipelineAsync).mockImplementationOnce(() => Promise.reject(new Error("invalid pipeline")));
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            await expect(cache.lastPendingPipeline!).rejects.toThrow("invalid pipeline");
            expect(error).toHaveBeenCalledTimes(1);

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).not.toBeNull();
            expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
            error.mockRestore();
        });

        it("should create the pipeline synchronously when the cache is disabled", () => {
            cache.disabled = true;

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).not.toBeNull();
            expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();
        });

        it("should forget a pending creation when the cache is reset (a device change), and ignore it when it completes", async () => {
            let resolve!: (pipeline: GPURenderPipeline) => void;
            vi.mocked(device.createRenderPipelineAsync).mockImplementationOnce(() => new Promise((r) => (resolve = r)));

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            const late = cache.lastPendingPipeline!;
            WebGPUCacheRenderPipelineTree.ResetCache();
            expect(WebGPUCacheRenderPipelineTree.NumPendingPipelines).toBe(0);

            const misses = WebGPUCacheRenderPipelineTree.NumCacheMiss;
            resolve({ label: "from the previous device" } as unknown as GPURenderPipeline);
            await late;
            expect(WebGPUCacheRenderPipelineTree.NumCacheMiss).toBe(misses);
        });

        it("should neither report nor mark as failed a creation that fails after the cache was reset", async () => {
            let reject!: (error: Error) => void;
            vi.mocked(device.createRenderPipelineAsync).mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
            const error = vi.spyOn(Logger, "Error").mockImplementation(() => {});

            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            const late = cache.lastPendingPipeline!;
            WebGPUCacheRenderPipelineTree.ResetCache();
            reject(new Error("device lost"));
            await expect(late).rejects.toThrow("device lost");
            expect(error).not.toHaveBeenCalled();

            // the next miss is created asynchronously again, not synchronously as after a failure
            expect(cache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0)).toBeNull();
            expect(device.createRenderPipeline).not.toHaveBeenCalled();
            error.mockRestore();
        });
    });

    describe("the creations an engine waits for", () => {
        // a WebGPU engine that opts in to asynchronous pipeline creation, with its own cache (one per engine, on its own device), and
        // what it resets when its device is lost
        const newEngine = (engineCache: WebGPUCacheRenderPipelineTree) =>
            Object.assign(Object.create(WebGPUEngine.prototype), {
                asynchronousPipelineCreation: true,
                _cacheRenderPipeline: engineCache,
                _snapshotPendingPipelines: new Set(),
                _pendingPipelinesGeneration: 0,
            }) as WebGPUEngine;
        const newCache = () => {
            const engineCache = new WebGPUCacheRenderPipelineTree(createMockDevice(), createMockVertexBuffer());
            engineCache.reset();
            return engineCache;
        };
        // the next asynchronous creation on the cache's device completes when the test says so
        const nextCreation = (engineCache: WebGPUCacheRenderPipelineTree) => {
            let resolve!: (pipeline: GPURenderPipeline) => void;
            vi.mocked(engineCache["_device"].createRenderPipelineAsync).mockImplementationOnce(() => new Promise((r) => (resolve = r)));
            return async () => {
                resolve({ label: "created" } as unknown as GPURenderPipeline);
                await new Promise((r) => setTimeout(r, 0));
            };
        };
        const draw = (engineCache: WebGPUCacheRenderPipelineTree) => engineCache.tryGetRenderPipeline(Constants.MATERIAL_TriangleFillMode, effect, 1, 0);

        it("keeps an engine ready while another engine creates a pipeline it does not draw", async () => {
            const other = newCache();
            const engines = [newEngine(cache), newEngine(other)];
            const complete = nextCreation(cache);

            // a draw of the first engine waits for its pipeline
            expect(draw(cache)).toBeNull();
            expect(engines.map((engine) => engine.areAllEffectsReady())).toEqual([false, true]);
            // the creations of all the engines, for diagnostics
            expect(WebGPUCacheRenderPipelineTree.NumPendingPipelines).toBe(1);

            await complete();
            expect(engines.map((engine) => engine.areAllEffectsReady())).toEqual([true, true]);
            expect(WebGPUCacheRenderPipelineTree.NumPendingPipelines).toBe(0);
        });

        it("makes an engine wait for a pipeline another engine is creating once it draws it too", async () => {
            const other = newCache();
            const engines = [newEngine(cache), newEngine(other)];
            const complete = nextCreation(cache);

            expect(draw(cache)).toBeNull();
            // the second engine draws the same pipeline configuration: it shares the creation, and waits for it
            expect(draw(other)).toBeNull();
            expect(other.lastPendingPipeline).toBe(cache.lastPendingPipeline);
            expect(engines.map((engine) => engine.areAllEffectsReady())).toEqual([false, false]);

            await complete();
            expect(engines.map((engine) => engine.areAllEffectsReady())).toEqual([true, true]);
        });

        it("forgets the creations an engine waits for when its device is lost, and a creation that completes after it", async () => {
            const engine = newEngine(cache);
            const complete = nextCreation(cache);
            expect(draw(cache)).toBeNull();
            expect(engine.areAllEffectsReady()).toBe(false);

            // what the engine resets when its device is lost (WebGPUEngine._restoreEngineAfterContextLost)
            WebGPUCacheRenderPipelineTree.ResetCache();
            (engine as unknown as { _forgetPendingPipelines: () => void })._forgetPendingPipelines();
            expect(engine.areAllEffectsReady()).toBe(true);

            // a draw waits again, for a new creation: the late completion of the forgotten one does not end it
            const completeAgain = nextCreation(cache);
            expect(draw(cache)).toBeNull();
            await complete();
            expect(engine.areAllEffectsReady()).toBe(false);
            await completeAgain();
            expect(engine.areAllEffectsReady()).toBe(true);
        });
    });

    describe("Geometry vertex state cache", () => {
        const createEngineWithGpuResources = () => {
            const nullEngine = new NullEngine();
            vi.spyOn(nullEngine, "createVertexBuffer").mockImplementation(() => new WebGPUDataBuffer({} as GPUBuffer));
            return nullEngine;
        };

        const bindGeometryToCache = (geometry: Geometry, targetEffect: Effect, overrides?: { [kind: string]: VertexBuffer | null }) => {
            const hostEngine = geometry.getScene().getEngine() as unknown as WebGPUEngine & { _cacheRenderPipeline: WebGPUCacheRenderPipelineTree };
            const prevPipelineCache = hostEngine._cacheRenderPipeline;
            hostEngine._cacheRenderPipeline = cache;
            const bindSpy = vi.spyOn(hostEngine, "bindBuffers").mockImplementation(function (this: WebGPUEngine, vbs, ib, eff, ov) {
                WebGPUEngine.prototype.bindBuffers.call(this, vbs, ib, eff, ov);
            });
            try {
                geometry._bind(targetEffect, null, overrides);
            } finally {
                bindSpy.mockRestore();
                hostEngine._cacheRenderPipeline = prevPipelineCache;
            }
        };

        it("reuses cached Geometry vertex state across stereo and multi-pass draws without re-probing effectiveBuffer", () => {
            const nullEngine = createEngineWithGpuResources();
            const scene = new Scene(nullEngine);
            try {
                const geometry = new Geometry("stereo-geom", scene);
                const interleavedData = new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
                const sharedBuffer = new Buffer(nullEngine, interleavedData, false, 6);
                const posVB = sharedBuffer.createVertexBuffer(ConcreteVertexBuffer.PositionKind, 0, 3);
                const normVB = sharedBuffer.createVertexBuffer(ConcreteVertexBuffer.NormalKind, 3, 3);
                const uvVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 1, 0, 0, 1]), ConcreteVertexBuffer.UVKind, false);
                geometry.setVerticesBuffer(posVB, 3);
                geometry.setVerticesBuffer(normVB, 3);
                geometry.setVerticesBuffer(uvVB, 3);

                const mainEffect = createMockEffect(101, ["position", "normal", "uv"]);
                const depthEffect = createMockEffect(102, ["position"]);

                bindGeometryToCache(geometry, mainEffect);
                const mainPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, mainEffect, 1, 0);
                expect(cache.vertexBuffers).toEqual([posVB, uvVB]);

                bindGeometryToCache(geometry, depthEffect);
                const depthPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, depthEffect, 1, 0);
                expect(cache.vertexBuffers).toEqual([posVB]);

                const effectiveBufferDesc = Object.getOwnPropertyDescriptor(ConcreteVertexBuffer.prototype, "effectiveBuffer")!;
                const effectiveBufferGetterSpy = vi.fn(effectiveBufferDesc.get!);
                Object.defineProperty(ConcreteVertexBuffer.prototype, "effectiveBuffer", {
                    ...effectiveBufferDesc,
                    get: effectiveBufferGetterSpy,
                });
                try {
                    // Simulate Eye 0 + Eye 1 draws for both main and depth passes
                    for (let eye = 0; eye < 2; eye++) {
                        bindGeometryToCache(geometry, mainEffect);
                        expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, mainEffect, 1, 0)).toBe(mainPipeline);
                        expect(cache.vertexBuffers).toEqual([posVB, uvVB]);

                        bindGeometryToCache(geometry, depthEffect);
                        expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, depthEffect, 1, 0)).toBe(depthPipeline);
                        expect(cache.vertexBuffers).toEqual([posVB]);
                    }
                    expect(effectiveBufferGetterSpy).not.toHaveBeenCalled();
                } finally {
                    Object.defineProperty(ConcreteVertexBuffer.prototype, "effectiveBuffer", effectiveBufferDesc);
                }
            } finally {
                scene.dispose();
                nullEngine.dispose();
            }
        });

        it("invalidates cached Geometry vertex state on buffer replacement, removal, rebuild, overrides, and missing-buffer logging", () => {
            const nullEngine = createEngineWithGpuResources();
            const scene = new Scene(nullEngine);
            const prevLog = WebGPUCacheRenderPipeline.LogErrorIfNoVertexBuffer;
            try {
                const geometry = new Geometry("mutating-geom", scene);
                const sharedBuffer = new Buffer(nullEngine, new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), false, 6);
                const posVB = sharedBuffer.createVertexBuffer(ConcreteVertexBuffer.PositionKind, 0, 3);
                const separateNormVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), ConcreteVertexBuffer.NormalKind, false);
                geometry.setVerticesBuffer(posVB, 3);
                geometry.setVerticesBuffer(separateNormVB, 3);

                const litEffect = createMockEffect(201, ["position", "normal"]);
                bindGeometryToCache(geometry, litEffect);
                const unmergedPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                expect(cache.vertexBuffers).toEqual([posVB, separateNormVB]);

                // Replace normal buffer with one sharing position's DataBuffer -> layout merges into 1 slot
                const mergedNormVB = sharedBuffer.createVertexBuffer(ConcreteVertexBuffer.NormalKind, 3, 3);
                geometry.setVerticesBuffer(mergedNormVB, 3);
                bindGeometryToCache(geometry, litEffect);
                const mergedPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                expect(mergedPipeline).not.toBe(unmergedPipeline);
                expect(cache.vertexBuffers).toEqual([posVB]);

                // Override normal buffer for a single draw -> bypasses Geometry cache, then resumes Geometry cache
                const overrideNormVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), ConcreteVertexBuffer.NormalKind, false);
                bindGeometryToCache(geometry, litEffect, { normal: overrideNormVB });
                expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0)).toBe(unmergedPipeline);
                expect(cache.vertexBuffers).toEqual([posVB, overrideNormVB]);

                bindGeometryToCache(geometry, litEffect);
                expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0)).toBe(mergedPipeline);
                expect(cache.vertexBuffers).toEqual([posVB]);

                // Rebuild underlying buffer (e.g. context/device restore) -> invalidates Buffer._stateVersion
                posVB._rebuild();
                bindGeometryToCache(geometry, litEffect);
                expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0)).toBe(mergedPipeline);

                // Remove normal attribute -> binds empty vertex buffer and still logs every draw when LogErrorIfNoVertexBuffer is enabled
                geometry.removeVerticesData(ConcreteVertexBuffer.NormalKind);
                WebGPUCacheRenderPipeline.LogErrorIfNoVertexBuffer = true;
                const errorSpy = vi.spyOn(Logger, "Error").mockImplementation(() => {});
                try {
                    bindGeometryToCache(geometry, litEffect);
                    cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                    bindGeometryToCache(geometry, litEffect);
                    cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                    expect(errorSpy).toHaveBeenCalledTimes(2);
                } finally {
                    errorSpy.mockRestore();
                }
                overrideNormVB.dispose();
            } finally {
                WebGPUCacheRenderPipeline.LogErrorIfNoVertexBuffer = prevLog;
                scene.dispose();
                nullEngine.dispose();
            }
        });

        it("invalidates cached Geometry vertex state when VertexBuffer.instanceDivisor toggles stepMode in place", () => {
            const nullEngine = createEngineWithGpuResources();
            const scene = new Scene(nullEngine);
            try {
                const geometry = new Geometry("divisor-geom", scene);
                const posVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), ConcreteVertexBuffer.PositionKind, false);
                const normVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), ConcreteVertexBuffer.NormalKind, false);
                geometry.setVerticesBuffer(posVB, 3);
                geometry.setVerticesBuffer(normVB, 3);

                const litEffect = createMockEffect(301, ["position", "normal"]);
                bindGeometryToCache(geometry, litEffect);
                const perVertexPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                expect(vi.mocked(device.createRenderPipeline).mock.lastCall?.[0].vertex.buffers).toEqual([
                    expect.objectContaining({ stepMode: "vertex" }),
                    expect.objectContaining({ stepMode: "vertex" }),
                ]);

                // Toggle instanceDivisor in place on the same VertexBuffer and underlying Buffer
                geometry.getVertexBuffer(ConcreteVertexBuffer.NormalKind)!.instanceDivisor = 1;
                bindGeometryToCache(geometry, litEffect);
                const instancedNormalPipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                expect(instancedNormalPipeline).not.toBe(perVertexPipeline);
                expect(vi.mocked(device.createRenderPipeline).mock.lastCall?.[0].vertex.buffers).toEqual([
                    expect.objectContaining({ stepMode: "vertex" }),
                    expect.objectContaining({ stepMode: "instance" }),
                ]);

                // Toggle back to per-vertex -> returns to the cached per-vertex pipeline
                geometry.getVertexBuffer(ConcreteVertexBuffer.NormalKind)!.instanceDivisor = 0;
                bindGeometryToCache(geometry, litEffect);
                expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0)).toBe(perVertexPipeline);
            } finally {
                scene.dispose();
                nullEngine.dispose();
            }
        });

        it("keeps Geometry vertex state cached when unrelated buffers are created, rebuilt, or disposed, and invalidates on aligned buffer re-creation", () => {
            const nullEngine = createEngineWithGpuResources();
            vi.spyOn(nullEngine, "createDynamicVertexBuffer").mockImplementation(() => new WebGPUDataBuffer({} as GPUBuffer));
            nullEngine._features.forceVertexBufferStrideAndOffsetMultiple4Bytes = true;
            const scene = new Scene(nullEngine);
            try {
                const geometry = new Geometry("scoped-geom", scene);
                const posVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), ConcreteVertexBuffer.PositionKind, false);
                const colors3VB = new ConcreteVertexBuffer(nullEngine, new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255]), "colors3", {
                    updatable: true,
                    stride: 3,
                    size: 3,
                    type: ConcreteVertexBuffer.UNSIGNED_BYTE,
                    normalized: true,
                    useBytes: true,
                });
                geometry.setVerticesBuffer(posVB, 3);
                geometry.setVerticesBuffer(colors3VB, 3);

                const colorEffect = createMockEffect(401, ["position", "colors3"]);
                bindGeometryToCache(geometry, colorEffect);
                const pipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, colorEffect, 1, 0);

                // Creating, rebuilding, and disposing an unrelated Buffer must not evict geometry's cached vertex state
                const unrelatedBuffer = new Buffer(nullEngine, new Float32Array([1, 2, 3, 4]), true, 4);
                unrelatedBuffer._rebuild();
                unrelatedBuffer.dispose();

                const effectiveBufferDesc = Object.getOwnPropertyDescriptor(ConcreteVertexBuffer.prototype, "effectiveBuffer")!;
                const effectiveBufferGetterSpy = vi.fn(effectiveBufferDesc.get!);
                Object.defineProperty(ConcreteVertexBuffer.prototype, "effectiveBuffer", {
                    ...effectiveBufferDesc,
                    get: effectiveBufferGetterSpy,
                });
                try {
                    bindGeometryToCache(geometry, colorEffect);
                    expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, colorEffect, 1, 0)).toBe(pipeline);
                    expect(effectiveBufferGetterSpy).not.toHaveBeenCalled();

                    // Updating the 3-byte-stride VertexBuffer recreates its 4-byte-aligned GPU buffer -> invalidates geometry's cache
                    colors3VB.update(new Uint8Array([0, 0, 255, 255, 0, 0, 0, 255, 0]));
                    bindGeometryToCache(geometry, colorEffect);
                    expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, colorEffect, 1, 0)).toBe(pipeline);
                    expect(effectiveBufferGetterSpy).toHaveBeenCalled();
                } finally {
                    Object.defineProperty(ConcreteVertexBuffer.prototype, "effectiveBuffer", effectiveBufferDesc);
                }
            } finally {
                scene.dispose();
                nullEngine.dispose();
            }
        });

        it("hits cached vertex state across multiple draws from one bindBuffers call and releases all Geometry/Scene/cache references on disposal without another draw", () => {
            const nullEngine = createEngineWithGpuResources();
            const webgpuLikeEngine = nullEngine as unknown as WebGPUEngine & { _cacheRenderPipeline: WebGPUCacheRenderPipelineTree };
            webgpuLikeEngine._cacheRenderPipeline = cache;
            vi.spyOn(webgpuLikeEngine, "bindBuffers").mockImplementation(function (this: WebGPUEngine, vbs, ib, eff, ov) {
                WebGPUEngine.prototype.bindBuffers.call(this, vbs, ib, eff, ov);
            });
            vi.spyOn(webgpuLikeEngine, "_releaseVertexStateCache").mockImplementation(function (this: WebGPUEngine, vertexStateCache, vertexBuffers) {
                WebGPUEngine.prototype._releaseVertexStateCache.call(this, vertexStateCache, vertexBuffers);
            });

            const scene = new Scene(nullEngine);
            try {
                const geometry = new Geometry("disposable-geom", scene);
                const otherGeometry = new Geometry("other-geom", scene);
                const sceneMesh = new Mesh("scene-mesh", scene);
                const sceneGeometry = new Geometry("scene-owned-geom", scene, undefined, false, sceneMesh);
                const posVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), ConcreteVertexBuffer.PositionKind, false);
                const normVB = new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), ConcreteVertexBuffer.NormalKind, false);
                geometry.setVerticesBuffer(posVB, 3);
                geometry.setVerticesBuffer(normVB, 3);
                otherGeometry.setVerticesBuffer(new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), ConcreteVertexBuffer.PositionKind, false), 3);
                sceneGeometry.setVerticesBuffer(new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), ConcreteVertexBuffer.PositionKind, false), 3);
                sceneGeometry.setVerticesBuffer(new ConcreteVertexBuffer(nullEngine, new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), ConcreteVertexBuffer.NormalKind, false), 3);

                const litEffect = createMockEffect(501, ["position", "normal"]);
                geometry._bind(litEffect);
                const trianglePipeline = cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                const wireframePipeline = cache.getRenderPipeline(Constants.MATERIAL_WireFrameFillMode, litEffect, 1, 0);
                expect(wireframePipeline).not.toBe(trianglePipeline);

                // Even while geometry's vertex state cache is actively bound, neither cache nor engine retains a Geometry or Scene reference
                for (const value of Object.values(cache as unknown as Record<string, unknown>)) {
                    expect(value).not.toBeInstanceOf(Geometry);
                    expect(value).not.toBeInstanceOf(Scene);
                }
                expect((cache as unknown as { _vertexStateCache: unknown })._vertexStateCache).toBe(geometry._webgpuVertexStateCache);
                expect(Object.values(geometry._webgpuVertexStateCache).some((v) => v instanceof Geometry || v instanceof Scene)).toBe(false);

                const effectiveBufferDesc = Object.getOwnPropertyDescriptor(ConcreteVertexBuffer.prototype, "effectiveBuffer")!;
                const effectiveBufferGetterSpy = vi.fn(effectiveBufferDesc.get!);
                Object.defineProperty(ConcreteVertexBuffer.prototype, "effectiveBuffer", {
                    ...effectiveBufferDesc,
                    get: effectiveBufferGetterSpy,
                });
                try {
                    // Single bindBuffers followed by multiple getRenderPipeline calls (e.g. multi-instance loop or multi-pass draws)
                    geometry._bind(litEffect);
                    expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0)).toBe(trianglePipeline);
                    expect(cache.getRenderPipeline(Constants.MATERIAL_WireFrameFillMode, litEffect, 1, 0)).toBe(wireframePipeline);
                    expect(effectiveBufferGetterSpy).not.toHaveBeenCalled();

                    // Disposing an unrelated geometry must not evict the currently bound geometry's vertex state cache
                    otherGeometry.dispose();
                    expect((cache as unknown as { _vertexStateCache: unknown })._vertexStateCache).toBe(geometry._webgpuVertexStateCache);
                    expect(cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0)).toBe(trianglePipeline);
                    expect(effectiveBufferGetterSpy).not.toHaveBeenCalled();
                } finally {
                    Object.defineProperty(ConcreteVertexBuffer.prototype, "effectiveBuffer", effectiveBufferDesc);
                }

                // Disposing the bound geometry directly (without wipeCaches or another draw) immediately releases it from the pipeline cache
                geometry.dispose();
                expect((cache as unknown as { _vertexStateCache: unknown })._vertexStateCache).toBeNull();
                expect((cache as unknown as { _vertexBuffers: unknown })._vertexBuffers).toBeNull();
                expect(cache.vertexBuffers).toHaveLength(0);
                expect(cache.indexBuffer).toBeNull();
                expect(geometry._webgpuVertexStateCache.slot0).toBeNull();
                expect(geometry._webgpuVertexStateCache.slot1).toBeNull();

                // Draw another geometry and then dispose the entire scene while retaining engine + pipeline cache with no further draws
                sceneGeometry._bind(litEffect);
                cache.getRenderPipeline(Constants.MATERIAL_TriangleFillMode, litEffect, 1, 0);
                expect((cache as unknown as { _vertexStateCache: unknown })._vertexStateCache).toBe(sceneGeometry._webgpuVertexStateCache);

                scene.dispose();
                expect((cache as unknown as { _vertexStateCache: unknown })._vertexStateCache).toBeNull();
                expect((cache as unknown as { _vertexBuffers: unknown })._vertexBuffers).toBeNull();
                expect(cache.vertexBuffers).toHaveLength(0);
                expect(cache.indexBuffer).toBeNull();
                expect(sceneGeometry._webgpuVertexStateCache.slot0).toBeNull();
                expect(sceneGeometry._webgpuVertexStateCache.slot1).toBeNull();
            } finally {
                if (!scene.isDisposed) {
                    scene.dispose();
                }
                nullEngine.dispose();
            }
        });
    });
});
