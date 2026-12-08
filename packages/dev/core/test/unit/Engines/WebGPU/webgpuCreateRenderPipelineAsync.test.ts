import { describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { RegisterEnginesWebGPUExtensionsEngineAlpha } from "core/Engines/WebGPU/Extensions/engine.alpha.pure";
import { RegisterAbstractEngineStates } from "core/Engines/AbstractEngine/abstractEngine.states.pure";
import { WebGPUCacheRenderPipelineTree } from "core/Engines/WebGPU/webgpuCacheRenderPipelineTree";
import { WebGPUMaterialContext } from "core/Engines/WebGPU/webgpuMaterialContext";
import { type WebGPUPipelineContext } from "core/Engines/WebGPU/webgpuPipelineContext";
import { Constants } from "core/Engines/constants";
import { AlphaState } from "core/States/alphaCullingState";
import { DepthCullingState } from "core/States/depthCullingState";
import { type VertexBuffer } from "core/Buffers/buffer";
import { type Effect } from "core/Materials/effect";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { type AbstractMesh } from "core/Meshes/abstractMesh";

const colorTexture = { uniqueId: 1, format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_UNSIGNED_BYTE } as InternalTexture;
const depthTexture = { uniqueId: 2, format: Constants.TEXTUREFORMAT_DEPTH32_FLOAT, type: Constants.TEXTURETYPE_UNSIGNED_BYTE } as InternalTexture;
const floatTexture = { uniqueId: 3, format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_FLOAT } as InternalTexture;

function createEffect(textureNames: string[]): Effect {
    return {
        uniqueId: 1,
        getEngine: () => ({}),
        _pipelineContext: {
            stages: {
                vertexStage: { module: {}, entryPoint: "main" },
                fragmentStage: { module: {}, entryPoint: "main" },
            },
            shaderProcessingContext: {
                attributeNamesFromEffect: [],
                attributeLocationsFromEffect: [],
                bindGroupLayoutEntries: [],
                bindGroupEntries: [],
                bindGroupLayoutEntryInfo: [],
                textureNames,
            },
            bindGroupLayouts: {},
            uniformBuffer: null,
        } as unknown as WebGPUPipelineContext,
    } as unknown as Effect;
}

// An engine with a real pipeline cache on a device that records which pipelines it creates, and the real prewarm and draw paths.
// Its tracked states are the ones a prewarm uses by default (an opaque mesh), so that a draw looks up the pipeline a prewarm created.
function createEngine(textureFloatLinearFiltering: boolean) {
    const device = {
        limits: { maxVertexBufferArrayStride: 2048, maxVertexAttributes: 16 },
        createRenderPipeline: vi.fn((descriptor: GPURenderPipelineDescriptor) => ({ sync: true, descriptor })),
        createRenderPipelineAsync: vi.fn(async (descriptor: GPURenderPipelineDescriptor) => ({ async: true, descriptor })),
        createPipelineLayout: vi.fn(() => ({})),
        createBindGroupLayout: vi.fn(() => ({})),
    };
    const emptyVertexBuffer = { getSize: () => 1, getIsInstanced: () => false, type: Constants.FLOAT, effectiveByteStride: 12, effectiveByteOffset: 0, hashCode: 0 };
    WebGPUCacheRenderPipelineTree.ResetCache();
    const cache = new WebGPUCacheRenderPipelineTree(device as unknown as GPUDevice, emptyVertexBuffer as unknown as VertexBuffer);
    const indexBuffer = { underlyingResource: {}, is32Bits: true };
    const renderPass = { setPipeline: vi.fn(), setIndexBuffer: vi.fn(), setVertexBuffer: vi.fn(), setBindGroup: vi.fn(), drawIndexed: vi.fn() };
    const depthCullingState = new DepthCullingState();
    depthCullingState.depthFunc = Constants.LEQUAL;
    depthCullingState.frontFace = 1; // the canvas winding of a draw whose side isn't reversed, which setState sets and a prewarm defaults to

    const engine = Object.create(WebGPUEngine.prototype) as WebGPUEngine;
    Object.assign(engine, {
        _device: device,
        _caps: { textureFloatLinearFiltering },
        _cacheRenderPipeline: cache,
        _cacheBindGroups: { getBindGroups: () => [] },
        _colorFormat: "bgra8unorm",
        _depthTextureFormat: "depth24plus-stencil8",
        _mainPassSampleCount: 1,
        _currentRenderTarget: null,
        _alphaState: new AlphaState(false),
        _alphaMode: [Constants.ALPHA_DISABLE],
        _depthCullingState: depthCullingState,
        _stencilStateComposer: { enabled: false },
        _colorWriteLocal: true,
        _currentVertexBuffers: {},
        _currentIndexBuffer: indexBuffer,
        _currentOverrideVertexBuffers: null,
        _compatibilityMode: true,
        _renderPassCommandRecorderProvider: null,
        _renderPassCommandBatching: null,
        _snapshotRendering: { record: false, play: false },
        _getCurrentRenderPass: () => renderPass,
        _bundleList: {},
        applyStates: vi.fn(),
        bindUniformBufferBase: vi.fn(),
        _applyRenderPassChanges: vi.fn(),
        _currentDrawContext: { setVertexPulling: vi.fn(), indirectDrawBuffer: null, _enableIndirectDrawInCompatMode: false },
        _counters: { numBundleCreationNonCompatMode: 0, numBundleReuseNonCompatMode: 0 },
        _reportDrawCall: vi.fn(),
    });
    engine.setState(true);

    const mesh = { geometry: { getVertexBuffers: () => ({}), getIndexBuffer: () => indexBuffer } } as unknown as AbstractMesh;

    // draws with an effect and the textures a material binds, by name
    const draw = (effect: Effect, textures: { [name: string]: InternalTexture }) => {
        const materialContext = new WebGPUMaterialContext();
        for (const name in textures) {
            materialContext.setTexture(name, textures[name]);
        }
        Object.assign(engine, { _currentEffect: effect, _currentMaterialContext: materialContext });
        engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 3);
    };

    return { engine, device, mesh, draw, cache, renderPass };
}

describe("WebGPUEngine.createRenderPipelineAsync", () => {
    it("reuses blended and opaque pipelines prepared together without changing the live alpha mode or depth mask", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect([]);
        engine.setDepthWrite(false); // independent of the current opaque blend mode
        const entries = [Constants.ALPHA_MULTIPLY, Constants.ALPHA_DISABLE, Constants.ALPHA_ADD].map((alphaMode) => ({ effect, mesh, alphaMode, depthWrite: false }));

        await Promise.all(engine.createRenderPipelineAsync(entries));

        expect(engine.getAlphaMode()).toBe(Constants.ALPHA_DISABLE);
        expect(engine.getDepthWrite()).toBe(false);
        for (const entry of entries) {
            engine.setAlphaMode(entry.alphaMode, true);
            draw(effect, {});
        }
        expect(device.createRenderPipeline).not.toHaveBeenCalled();
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(3);
    });

    it("keeps the current blend equation and other targets' blend state when preparing a different blend mode", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw, renderPass } = createEngine(true);
        const effect = createEffect([]);
        engine.setAlphaMode(Constants.ALPHA_ADD, true, 1);
        engine.setAlphaMode(Constants.ALPHA_ONEONE_ONEONE, true);
        engine.alphaState.setAlphaEquationParameters(Constants.GL_ALPHA_EQUATION_MAX, Constants.GL_ALPHA_EQUATION_MAX);

        const warmed = await Promise.all(
            engine.createRenderPipelineAsync([
                { effect, mesh, alphaMode: Constants.ALPHA_MULTIPLY },
                { effect, mesh, alphaMode: Constants.ALPHA_ONEONE_ONEONE },
            ])
        );

        expect(engine.alphaState._blendEquationParameters[0]).toBe(Constants.GL_ALPHA_EQUATION_MAX);
        expect(engine.getAlphaMode(1)).toBe(Constants.ALPHA_ADD);

        const maxDescriptor = device.createRenderPipelineAsync.mock.calls[1][0] as GPURenderPipelineDescriptor;
        const maxBlend = (maxDescriptor.fragment?.targets?.[0] as GPUColorTargetState | undefined)?.blend;
        expect(maxBlend).toEqual({
            color: { srcFactor: "one", dstFactor: "one", operation: "max" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "max" },
        });

        draw(effect, {});
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(warmed[1]);
        engine.setAlphaMode(Constants.ALPHA_MULTIPLY, true);
        draw(effect, {});
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(warmed[0]);
        expect(device.createRenderPipeline).not.toHaveBeenCalled();
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(2);
    });

    it("keeps MRT blend keys order-sensitive so prewarming target 0 cannot collide with a draw swapping targets 0 and 1", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw, cache, renderPass } = createEngine(true);
        const effect = createEffect([]);
        const mrtTarget0 = { _hardwareTexture: { format: "bgra8unorm" } } as unknown as InternalTexture;
        const mrtTarget1 = { _hardwareTexture: { format: "rgba8unorm" } } as unknown as InternalTexture;
        cache.setMRT([mrtTarget0, mrtTarget1]);

        engine.setAlphaMode(Constants.ALPHA_ONEONE, true, 0);
        engine.setAlphaMode(Constants.ALPHA_ONEONE, true, 1);

        const [prewarmedPipeline] = await Promise.all(engine.createRenderPipelineAsync({ effect, mesh, alphaMode: Constants.ALPHA_PREMULTIPLIED }));

        // Draw with PREMULTIPLIED on target 1 and ONEONE on target 0 (swapped from prewarm).
        engine.setAlphaMode(Constants.ALPHA_PREMULTIPLIED, true, 1);
        draw(effect, {});

        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const swappedDescriptor = device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor;
        const swappedTargets = swappedDescriptor.fragment?.targets as GPUColorTargetState[];
        expect(swappedTargets[0].blend?.color).toEqual({ srcFactor: "one", dstFactor: "one", operation: "add" });
        expect(swappedTargets[1].blend?.color).toEqual({ srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" });
        const swappedPipeline = device.createRenderPipeline.mock.results[0].value;
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(swappedPipeline);
        expect(swappedPipeline).not.toBe(prewarmedPipeline);

        // Drawing with the matching orientation (PREMULTIPLIED on target 0, ONEONE on target 1) reuses the prewarmed pipeline.
        engine.setAlphaMode(Constants.ALPHA_PREMULTIPLIED, true, 0);
        engine.setAlphaMode(Constants.ALPHA_ONEONE, true, 1);
        draw(effect, {});
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(prewarmedPipeline);
    });

    it("restores the live cache blend state and color write mask when GPU submission throws after state installation", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect([]);

        engine.setAlphaMode(Constants.ALPHA_COMBINE, true);
        engine.setColorWrite(false);

        device.createRenderPipelineAsync.mockImplementationOnce(() => {
            throw new Error("gpu submission failed");
        });

        expect(() => engine.createRenderPipelineAsync({ effect, mesh, alphaMode: Constants.ALPHA_ADD, writeMask: 0xf })).toThrow("gpu submission failed");

        expect(engine.getAlphaMode()).toBe(Constants.ALPHA_COMBINE);
        expect(engine.getColorWrite()).toBe(false);
        draw(effect, {});

        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const drawDescriptor = device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor;
        const drawTarget = drawDescriptor.fragment?.targets?.[0] as GPUColorTargetState | undefined;
        expect(drawTarget?.writeMask).toBe(0);
        expect(drawTarget?.blend?.color).toEqual({ srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" });
    });

    it("preserves secondary-target blending in MRT batches mixing ALPHA_DISABLE and blended primary entries", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw, cache, renderPass } = createEngine(true);
        const effect = createEffect([]);
        const mrtTarget0 = { _hardwareTexture: { format: "bgra8unorm" } } as unknown as InternalTexture;
        const mrtTarget1 = { _hardwareTexture: { format: "rgba8unorm" } } as unknown as InternalTexture;
        cache.setMRT([mrtTarget0, mrtTarget1]);

        engine.setAlphaMode(Constants.ALPHA_COMBINE, true, 0);
        engine.setAlphaMode(Constants.ALPHA_ADD, true, 1);

        const warmed = await Promise.all(
            engine.createRenderPipelineAsync([
                { effect, mesh, alphaMode: Constants.ALPHA_DISABLE },
                { effect, mesh, alphaMode: Constants.ALPHA_MULTIPLY },
                { effect, mesh, alphaMode: Constants.ALPHA_COMBINE },
            ])
        );

        expect(engine.getAlphaMode(0)).toBe(Constants.ALPHA_COMBINE);
        expect(engine.getAlphaMode(1)).toBe(Constants.ALPHA_ADD);

        const disabledPrimaryDescriptor = device.createRenderPipelineAsync.mock.calls[0][0] as GPURenderPipelineDescriptor;
        const disabledPrimaryTargets = disabledPrimaryDescriptor.fragment?.targets as GPUColorTargetState[];
        expect(disabledPrimaryTargets[0].blend).toBeUndefined();
        expect(disabledPrimaryTargets[1].blend).toEqual({
            color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
            alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" },
        });

        engine.setAlphaMode(Constants.ALPHA_DISABLE, true, 0);
        draw(effect, {});
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(warmed[0]);

        engine.setAlphaMode(Constants.ALPHA_MULTIPLY, true, 0);
        draw(effect, {});
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(warmed[1]);

        engine.setAlphaMode(Constants.ALPHA_COMBINE, true, 0);
        draw(effect, {});
        expect(renderPass.setPipeline).toHaveBeenLastCalledWith(warmed[2]);

        expect(device.createRenderPipeline).not.toHaveBeenCalled();
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(3);
    });

    it("keys the full channel writeMask and MRT attachment-enable mask in the pipeline cache", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw, cache } = createEngine(true);
        const effect = createEffect([]);
        const mrtTarget0 = { _hardwareTexture: { format: "bgra8unorm" } } as unknown as InternalTexture;
        const mrtTarget1 = { _hardwareTexture: { format: "rgba8unorm" } } as unknown as InternalTexture;
        cache.setMRT([mrtTarget0, mrtTarget1]);

        engine.setAlphaMode(Constants.ALPHA_DISABLE, true, 0);
        engine.setAlphaMode(Constants.ALPHA_ADD, true, 1);

        // Prewarm with red-only writeMask (0x1); subsequent full-write draw must not reuse it
        await Promise.all(engine.createRenderPipelineAsync({ effect, mesh, alphaMode: Constants.ALPHA_DISABLE, writeMask: 0x1 }));
        const warmedTargets = (device.createRenderPipelineAsync.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(warmedTargets[0].writeMask).toBe(0x1);
        expect(warmedTargets[1].writeMask).toBe(0x1);

        draw(effect, {});
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const fullWriteTargets = (device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(fullWriteTargets[0].writeMask).toBe(0xf);
        expect(fullWriteTargets[1].writeMask).toBe(0xf);

        // Changing MRT attachment-enable mask must produce a distinct pipeline
        cache.setMRTAttachments([1, 0]);
        draw(effect, {});
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(2);
        const maskedMrtTargets = (device.createRenderPipeline.mock.calls[1][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(maskedMrtTargets[0].writeMask).toBe(0xf);
        expect(maskedMrtTargets[1].writeMask).toBe(0);
    });

    it("preserves target-0 blend inheritance for untouched trailing MRT attachments alongside secondary-target overrides", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw, cache } = createEngine(true);
        const effect = createEffect([]);
        const mrtTarget0 = { _hardwareTexture: { format: "bgra8unorm" } } as unknown as InternalTexture;
        const mrtTarget1 = { _hardwareTexture: { format: "rgba8unorm" } } as unknown as InternalTexture;
        const mrtTarget2 = { _hardwareTexture: { format: "rgba8unorm" } } as unknown as InternalTexture;
        cache.setMRT([mrtTarget0, mrtTarget1, mrtTarget2]);

        engine.setAlphaMode(Constants.ALPHA_COMBINE, true, 0);
        engine.setAlphaMode(Constants.ALPHA_ADD, true, 1);

        // Target 2 was not explicitly configured and must inherit target 0's COMBINE blend on both live draw and prewarm.
        draw(effect, {});
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const drawTargets = (device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(drawTargets[0].blend).toEqual({
            color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
        });
        expect(drawTargets[1].blend).toEqual({
            color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
            alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" },
        });
        expect(drawTargets[2].blend).toEqual(drawTargets[0].blend);

        // Prewarming with a different primary blend mode preserves target 1's ADD and inherits target 0's new blend on target 2.
        await Promise.all(engine.createRenderPipelineAsync({ effect, mesh, alphaMode: Constants.ALPHA_MULTIPLY }));
        const prewarmTargets = (device.createRenderPipelineAsync.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(prewarmTargets[0].blend).toEqual({
            color: { srcFactor: "dst", dstFactor: "zero", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
        });
        expect(prewarmTargets[1].blend).toEqual(drawTargets[1].blend);
        expect(prewarmTargets[2].blend).toEqual(prewarmTargets[0].blend);
    });

    it("refreshes scratch secondary MRT blend settings when a later entry's winding observer mutates target 1", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect([]);

        const makeAttachment = (format: string) => ({ _hardwareTexture: { format } }) as unknown as InternalTexture;
        (engine as any)._cacheRenderPipeline.setMRT([makeAttachment("bgra8unorm"), makeAttachment("rgba8unorm")]);

        // Live MRT state: target 0 = COMBINE, target 1 = ADD.
        engine.setAlphaMode(Constants.ALPHA_COMBINE, false, 0);
        engine.setAlphaMode(Constants.ALPHA_ADD, false, 1);

        // Entry 1 uses scratch state while target 1 is still ADD; entry 2's observer then changes target 1 to ONEONE.
        const secondMesh = {
            geometry: mesh.geometry,
            subMeshes: [
                {
                    effect,
                    getMaterial: () => ({ _isReverseSide: () => false }),
                    getRenderingMesh: () => ({ _getDrawSideOrientation: () => 0 }),
                },
            ],
            computeWorldMatrix: () => {
                engine.setAlphaMode(Constants.ALPHA_ONEONE, false, 1);
            },
        } as unknown as AbstractMesh;

        await Promise.all(
            engine.createRenderPipelineAsync([
                { effect, mesh, alphaMode: Constants.ALPHA_SUBTRACT, depthWrite: false },
                { effect, mesh: secondMesh, alphaMode: Constants.ALPHA_MULTIPLY, depthWrite: false },
            ])
        );

        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(2);
        const firstTargets = (device.createRenderPipelineAsync.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        const secondTargets = (device.createRenderPipelineAsync.mock.calls[1][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(firstTargets[0].blend).toEqual({
            color: { srcFactor: "zero", dstFactor: "one-minus-src", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
        });
        expect(firstTargets[1].blend).toEqual({
            color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
            alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" },
        });
        expect(secondTargets[0].blend).toEqual({
            color: { srcFactor: "dst", dstFactor: "zero", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
        });
        expect(secondTargets[1].blend).toEqual({
            color: { srcFactor: "one", dstFactor: "one", operation: "add" },
            alpha: { srcFactor: "zero", dstFactor: "one", operation: "add" },
        });

        // Matching draw with target 0 = MULTIPLY and target 1 = ONEONE must hit the warmed pipeline without synchronous compilation.
        engine.setAlphaMode(Constants.ALPHA_MULTIPLY, false, 0);
        engine.setAlphaMode(Constants.ALPHA_ONEONE, false, 1);
        draw(effect, {});
        expect(device.createRenderPipeline).not.toHaveBeenCalled();
    });

    it("restores live pipeline cache before invoking a later entry's winding observer so draws inside it see live blend state", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect([]);

        // Live blend state is COMBINE.
        engine.setAlphaMode(Constants.ALPHA_COMBINE, true);

        // Entry 2 warms COMBINE on a mesh whose world-matrix observer draws synchronously.
        const secondMesh = {
            geometry: mesh.geometry,
            subMeshes: [
                {
                    effect,
                    getMaterial: () => ({ _isReverseSide: () => false }),
                    getRenderingMesh: () => ({ _getDrawSideOrientation: () => 0 }),
                },
            ],
            computeWorldMatrix: () => {
                draw(effect, {});
            },
        } as unknown as AbstractMesh;

        await Promise.all(
            engine.createRenderPipelineAsync([
                { effect, mesh, alphaMode: Constants.ALPHA_ADD },
                { effect, mesh: secondMesh, alphaMode: Constants.ALPHA_COMBINE },
            ])
        );

        // The synchronous draw inside the second callback must see live COMBINE, not entry 1's temporary ADD factors.
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const callbackDrawTarget = (device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets?.[0] as GPUColorTargetState | undefined;
        expect(callbackDrawTarget?.blend).toEqual({
            color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
            alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
        });
    });

    it("treats null frontFace like omitted frontFace for cache restoration, winding inference, and cull-state key isolation", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect([]);

        // Live blend state is COMBINE, live rasterization is unculled clockwise.
        engine.setAlphaMode(Constants.ALPHA_COMBINE, true);
        engine.setState(false, 0, true, true, true);

        const inferredObserver = vi.fn(() => {
            // Confirm cache was restored to live COMBINE before this callback runs.
            const liveCache = (engine as any)._cacheRenderPipeline;
            expect(liveCache._alphaBlendFuncParams).toBe((engine as any)._alphaState._blendFunctionParameters);
        });
        const nullFrontFaceMesh = {
            geometry: mesh.geometry,
            subMeshes: [
                {
                    effect,
                    getMaterial: () => ({ _isReverseSide: () => false }),
                    getRenderingMesh: () => ({ _getDrawSideOrientation: () => Constants.MATERIAL_CounterClockWiseSideOrientation }),
                },
            ],
            computeWorldMatrix: inferredObserver,
        } as unknown as AbstractMesh;

        await Promise.all(
            engine.createRenderPipelineAsync([
                { effect, mesh, alphaMode: Constants.ALPHA_ADD, frontFace: 2 },
                { effect, mesh: nullFrontFaceMesh, alphaMode: Constants.ALPHA_DISABLE, cullEnabled: true, frontFace: null as unknown as number },
            ])
        );

        expect(inferredObserver).toHaveBeenCalledTimes(1);
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(2);
        const prewarmedDesc = device.createRenderPipelineAsync.mock.calls[1][0] as GPURenderPipelineDescriptor;
        expect(prewarmedDesc.primitive?.frontFace).toBe("ccw");
        expect(prewarmedDesc.primitive?.cullMode).toBe("back");

        // An otherwise identical unculled clockwise draw must not collide with the back-culled prewarmed pipeline.
        engine.setAlphaMode(Constants.ALPHA_DISABLE, true);
        engine.setState(false, 0, true, true, true);
        draw(effect, {});
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const drawDesc = device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor;
        expect(drawDesc.primitive?.cullMode).toBe("none");
        expect(drawDesc.primitive?.frontFace).toBe("cw");
    });

    it("rejects out-of-range writeMask values at the prewarm boundary regardless of cache state", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh } = createEngine(true);
        const effect = createEffect([]);

        // Cold cache: invalid writeMask values reject before invoking WebGPU.
        for (const invalidMask of [0x10, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(() => engine.createRenderPipelineAsync({ effect, mesh, writeMask: invalidMask })).toThrow(RangeError);
        }
        expect(device.createRenderPipelineAsync).not.toHaveBeenCalled();

        // Warm cache with writeMask: 0: writeMask: 0x10 must still throw instead of hitting the masked 0 key.
        await Promise.all(engine.createRenderPipelineAsync({ effect, mesh, writeMask: 0 }));
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
        expect(() => engine.createRenderPipelineAsync({ effect, mesh, writeMask: 0x10 })).toThrow(RangeError);
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);

        // Mixed valid/invalid batch: validate every entry synchronously before starting any GPU compilation.
        expect(() =>
            engine.createRenderPipelineAsync([
                { effect, mesh, writeMask: 0xf },
                { effect, mesh, writeMask: 0x10 },
            ])
        ).toThrow(RangeError);
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);

        // Mutating writeMask between preflight and submission (e.g. from a world-matrix observer during winding derivation)
        // must carry the preflight-checked mask forward instead of reading the mutated 0x10 and hitting the cached 0 pipeline.
        const entryWithObserver: { effect: Effect; mesh: AbstractMesh; writeMask?: number } = {
            effect,
            mesh: {
                geometry: mesh.geometry,
                subMeshes: [
                    {
                        effect,
                        getMaterial: () => ({ _isReverseSide: () => false }),
                        getRenderingMesh: () => ({ _getDrawSideOrientation: () => 0 }),
                    },
                ],
                computeWorldMatrix: () => {
                    entryWithObserver.writeMask = 0x10;
                },
            } as unknown as AbstractMesh,
            writeMask: 0xf,
        };
        const promises = engine.createRenderPipelineAsync(entryWithObserver);
        expect(promises).toHaveLength(1);
        await Promise.all(promises);
        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(2);
        const submittedTargets = (device.createRenderPipelineAsync.mock.calls[1][0] as GPURenderPipelineDescriptor).fragment?.targets as GPUColorTargetState[];
        expect(submittedTargets[0].writeMask).toBe(0xf);
    });

    it("throws missing-geometry error (not TypeError) if an earlier entry's winding observer detaches a later mesh's geometry", async () => {
        RegisterEnginesWebGPUExtensionsEngineAlpha();
        RegisterAbstractEngineStates();
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect([]);

        engine.setAlphaMode(Constants.ALPHA_COMBINE, true);
        engine.setColorWrite(false);

        const secondObserver = vi.fn();
        const secondMesh = {
            geometry: mesh.geometry,
            subMeshes: [
                {
                    effect,
                    getMaterial: () => ({ _isReverseSide: () => false }),
                    getRenderingMesh: () => ({ _getDrawSideOrientation: () => 0 }),
                },
            ],
            computeWorldMatrix: secondObserver,
        } as {
            geometry: AbstractMesh["geometry"];
            subMeshes: any[];
            computeWorldMatrix: typeof secondObserver;
        };
        const firstMesh = {
            geometry: mesh.geometry,
            subMeshes: [
                {
                    effect,
                    getMaterial: () => ({ _isReverseSide: () => false }),
                    getRenderingMesh: () => ({ _getDrawSideOrientation: () => 0 }),
                },
            ],
            computeWorldMatrix: () => {
                secondMesh.geometry = null;
            },
        } as unknown as AbstractMesh;

        expect(() =>
            engine.createRenderPipelineAsync([
                { effect, mesh: firstMesh, alphaMode: Constants.ALPHA_ADD, writeMask: 0xf },
                { effect, mesh: secondMesh as unknown as AbstractMesh, alphaMode: Constants.ALPHA_ADD, writeMask: 0xf },
            ])
        ).toThrow("mesh has no geometry");
        expect(secondObserver).not.toHaveBeenCalled();

        // A mesh whose own winding observer detaches its geometry must also throw the missing-geometry error.
        const selfDetachingMesh = {
            geometry: mesh.geometry,
            subMeshes: [
                {
                    effect,
                    getMaterial: () => ({ _isReverseSide: () => false }),
                    getRenderingMesh: () => ({ _getDrawSideOrientation: () => 0 }),
                },
            ],
            computeWorldMatrix: () => {
                selfDetachingMesh.geometry = null;
            },
        } as { geometry: AbstractMesh["geometry"]; subMeshes: any[]; computeWorldMatrix: () => void };
        expect(() => engine.createRenderPipelineAsync({ effect, mesh: selfDetachingMesh as unknown as AbstractMesh, alphaMode: Constants.ALPHA_ADD })).toThrow(
            "mesh has no geometry"
        );

        // Cache state must still be restored after the mid-batch throw.
        draw(effect, {});
        expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
        const drawTarget = (device.createRenderPipeline.mock.calls[0][0] as GPURenderPipelineDescriptor).fragment?.targets?.[0] as GPUColorTargetState | undefined;
        expect(drawTarget?.writeMask).toBe(0);
        expect(drawTarget?.blend?.color).toEqual({ srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" });
    });

    it("prewarms the pipeline of the draws that bind a depth texture, like the shadow map of a light with percentage closer filtering", async () => {
        const { engine, device, mesh, draw } = createEngine(true);
        const effect = createEffect(["albedoSampler", "shadowTexture0"]);

        await Promise.all(engine.createRenderPipelineAsync({ effect, mesh, textures: { shadowTexture0: depthTexture } }));
        draw(effect, { albedoSampler: colorTexture, shadowTexture0: depthTexture });

        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
        expect(device.createRenderPipeline).not.toHaveBeenCalled();
    });

    it.each([false, true])("prewarms the pipeline of the draws that bind a float texture, with linear filtering of float textures %s", async (textureFloatLinearFiltering) => {
        const { engine, device, mesh, draw } = createEngine(textureFloatLinearFiltering);
        const effect = createEffect(["albedoSampler", "dataSampler"]);

        await Promise.all(engine.createRenderPipelineAsync({ effect, mesh, textures: { dataSampler: floatTexture } }));
        draw(effect, { albedoSampler: colorTexture, dataSampler: floatTexture });

        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
        expect(device.createRenderPipeline).not.toHaveBeenCalled();
    });

    it("prewarms the pipeline of the draws that bind neither when no texture is given", async () => {
        const { engine, device, mesh, draw } = createEngine(false);
        const effect = createEffect(["albedoSampler", "shadowTexture0"]);

        await Promise.all(engine.createRenderPipelineAsync({ effect, mesh }));
        draw(effect, { albedoSampler: colorTexture });

        expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(1);
        expect(device.createRenderPipeline).not.toHaveBeenCalled();
    });
});
