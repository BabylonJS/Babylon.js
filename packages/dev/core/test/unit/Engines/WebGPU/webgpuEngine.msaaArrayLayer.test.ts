import { describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { EngineStore } from "core/Engines/engineStore";
import { WebGPUCacheTextureView } from "core/Engines/WebGPU/webgpuCacheTextureView";
import { WebGPUBundleList } from "core/Engines/WebGPU/webgpuBundleList";
import { WebGPUHardwareTexture } from "core/Engines/WebGPU/webgpuHardwareTexture";
import { WebGPURenderTargetWrapper } from "core/Engines/WebGPU/webgpuRenderTargetWrapper";
import { WebGPUSnapshotRendering } from "core/Engines/WebGPU/webgpuSnapshotRendering";
import { WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { Constants } from "core/Engines/constants";
import { RegisterAbstractEngineLazyClear } from "core/Engines/AbstractEngine/abstractEngine.lazyClear.pure";
import { RegisterEnginesWebGPUExtensionsEngineMultiRender } from "core/Engines/WebGPU/Extensions/engine.multiRender.pure";

function createFakeTexture(label: string, format: GPUTextureFormat, depthOrArrayLayers = 1, options?: { width?: number; height?: number; sampleCount?: number }) {
    const createView = vi.fn((descriptor: GPUTextureViewDescriptor) => ({
        textureLabel: label,
        descriptor: { ...descriptor },
    }));
    return {
        label,
        format,
        depthOrArrayLayers,
        ...(options?.width !== undefined ? { width: options.width } : {}),
        ...(options?.height !== undefined ? { height: options.height } : {}),
        ...(options?.sampleCount !== undefined ? { sampleCount: options.sampleCount } : {}),
        createView,
    };
}

function createFakeInternalColorTexture(label: string, layers = 2) {
    const msaaByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
    const renderedDestinationByLayer = new Map<number, unknown>();
    const resolveTex = createFakeTexture(`${label}Resolve`, "rgba8unorm", layers);
    const getMSAA = vi.fn((_samples: number, layer = 0) => {
        let tex = msaaByLayer.get(layer);
        if (!tex) {
            tex = createFakeTexture(`${label}MsaaLayer${layer}`, "rgba8unorm", 1);
            msaaByLayer.set(layer, tex);
            renderedDestinationByLayer.set(layer, null);
        }
        return tex;
    });
    const internalTexture: any = {
        format: Constants.TEXTUREFORMAT_RGBA,
        type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
        generateMipMaps: false,
        is3D: false,
        isCube: false,
        is2DArray: layers > 1,
        depth: layers > 1 ? layers : 0,
        dispose: vi.fn(),
        _hardwareTexture: {
            underlyingResource: resolveTex,
            format: "rgba8unorm",
            originalFormat: "rgba8unorm",
            getMSAATexture: getMSAA,
            _hasMSAATexture: (tex: unknown, layer = 0) => msaaByLayer.get(layer) === tex,
            _getExistingMSAATexture: (layer = 0) => msaaByLayer.get(layer) ?? null,
            _setMSAARenderedDestination: (destination: unknown, layer = 0) => {
                renderedDestinationByLayer.set(layer, destination);
            },
            _getMSAARenderedDestination: (layer = 0) => renderedDestinationByLayer.get(layer) ?? null,
        },
    };
    return { internalTexture, resolveTex, msaaByLayer, getMSAA };
}

function createFakeInternalDepthTexture(label: string, layers = 2) {
    const msaaByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
    const renderedDestinationByLayer = new Map<number, unknown>();
    const resolveTex = createFakeTexture(`${label}Resolve`, "r32float", layers);
    const getMSAA = vi.fn((_samples: number, layer = 0) => {
        let tex = msaaByLayer.get(layer);
        if (!tex) {
            tex = createFakeTexture(`${label}MsaaLayer${layer}`, "depth24plus-stencil8", 1);
            msaaByLayer.set(layer, tex);
            renderedDestinationByLayer.set(layer, null);
        }
        return tex;
    });
    const internalTexture: any = {
        format: Constants.TEXTUREFORMAT_DEPTH24_STENCIL8,
        is3D: false,
        isCube: false,
        is2DArray: layers > 1,
        depth: layers > 1 ? layers : 0,
        dispose: vi.fn(),
        incrementReferences: vi.fn(),
        _hardwareTexture: {
            underlyingResource: resolveTex,
            format: "r32float",
            originalFormat: "depth24plus-stencil8",
            getMSAATexture: getMSAA,
            _hasMSAATexture: (tex: unknown, layer = 0) => msaaByLayer.get(layer) === tex,
            _getExistingMSAATexture: (layer = 0) => msaaByLayer.get(layer) ?? null,
            _setMSAARenderedDestination: (destination: unknown, layer = 0) => {
                renderedDestinationByLayer.set(layer, destination);
            },
            _getMSAARenderedDestination: (layer = 0) => renderedDestinationByLayer.get(layer) ?? null,
        },
    };
    return { internalTexture, resolveTex, msaaByLayer, getMSAA };
}

function createFakeEngine() {
    const submittedPasses: GPURenderPassDescriptor[] = [];
    const fakeEngine: any = Object.create(WebGPUEngine.prototype);
    fakeEngine._rttRenderPassWrapper = {
        depthAttachmentViewDescriptor: null,
        colorAttachmentViewDescriptor: null,
        colorAttachmentDepthSlice: undefined,
        boundFaceIndex: 0,
        boundLayer: 0,
        colorAttachmentGPUTextures: [],
        depthTextureFormat: undefined,
        renderPassDescriptor: null,
    };
    fakeEngine._colorResolveSubresourceScratch = [];
    fakeEngine._colorResolveSubresourceScratchCount = 0;
    fakeEngine._lazyClearBoundFaceIndex = 0;
    fakeEngine._lazyClearBoundLayer = 0;
    fakeEngine._cacheTextureViews = new WebGPUCacheTextureView();
    fakeEngine._cacheRenderPipeline = {
        setColorFormat: vi.fn(),
        setDepthStencilFormat: vi.fn(),
        setMRT: vi.fn(),
        setMRTAttachments: vi.fn(),
        setStencilEnabled: vi.fn(),
    };
    fakeEngine._depthCullingState = { depthTest: true, depthFunc: Constants.LEQUAL };
    fakeEngine._stencilState = { stencilTest: false };
    fakeEngine._stencilStateComposer = { enabled: false };
    fakeEngine._renderEncoder = {
        beginRenderPass: vi.fn((descriptor: GPURenderPassDescriptor) => {
            submittedPasses.push(descriptor);
            return {
                setViewport: vi.fn(),
                setScissorRect: vi.fn(),
                end: vi.fn(),
            };
        }),
        pushDebugGroup: vi.fn(),
        popDebugGroup: vi.fn(),
    };
    fakeEngine._viewportCached = { x: 0, y: 0, z: 512, w: 512 };
    fakeEngine._cachedViewport = null;
    fakeEngine._setDepthTextureFormat = vi.fn();
    fakeEngine._setColorFormat = vi.fn();
    fakeEngine._timestampQuery = { startPass: vi.fn(), endPass: vi.fn() };
    fakeEngine._setRenderTargetPassExtent = vi.fn();
    fakeEngine._resetRenderPassStates = vi.fn();
    fakeEngine._debugPushAfterStartOfEncoder = vi.fn();
    fakeEngine._debugPopBeforeEndOfEncoder = vi.fn();
    fakeEngine._snapshotRendering = { play: false, record: false };
    fakeEngine._viewport = vi.fn();
    fakeEngine.wipeCaches = vi.fn();
    fakeEngine._lazyClearPending = false;
    fakeEngine._lazyClearTarget = null;
    fakeEngine._mrtAttachments = [];
    fakeEngine._colorFormat = "rgba8unorm";
    fakeEngine._depthTextureFormat = "depth24plus-stencil8";
    fakeEngine._currentRenderPass = null;
    fakeEngine._currentRenderTarget = null;
    fakeEngine._currentSubTarget = 0;
    fakeEngine._internalFrameCounter = 0;
    fakeEngine._frameId = 1;
    fakeEngine.useReverseDepthBuffer = false;
    fakeEngine._clearDepthValue = 1;
    fakeEngine._clearStencilValue = 0;
    fakeEngine.enableGPUTimingMeasurements = false;
    fakeEngine._releaseRenderTargetWrapper = vi.fn();
    fakeEngine._textureHelper = {
        resolveMSAADepthTexture: vi.fn(),
    };
    fakeEngine._endCurrentRenderPass = vi.fn(() => {
        if (fakeEngine._currentRenderPass) {
            fakeEngine._currentRenderPass.end();
            fakeEngine._currentRenderPass = null;
        }
    });
    return { fakeEngine: fakeEngine as WebGPUEngine, submittedPasses };
}

function createLayeredRTWrapper(
    engine: WebGPUEngine,
    options?: {
        samples?: number;
        disableAutomaticMSAAResolve?: boolean;
        resolveMSAAColors?: boolean;
        resolveMSAADepth?: boolean;
        colorLayers?: number;
        depthLayers?: number;
        noColorAttachment?: boolean;
        label?: string;
    }
) {
    const colorLayers = options?.colorLayers ?? 2;
    const depthLayers = options?.depthLayers ?? 2;
    const noColorAttachment = options?.noColorAttachment ?? false;
    const prefix = options?.label ?? "A";
    const color = noColorAttachment ? null : createFakeInternalColorTexture(`color${prefix}`, colorLayers);
    const depth = createFakeInternalDepthTexture(`depth${prefix}`, depthLayers);

    const rtWrapper = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: colorLayers }, engine, options?.label ?? "xrStereoArray");
    rtWrapper._samples = options?.samples ?? 4;
    rtWrapper.disableAutomaticMSAAResolve = options?.disableAutomaticMSAAResolve ?? false;
    rtWrapper.resolveMSAAColors = options?.resolveMSAAColors ?? true;
    rtWrapper.resolveMSAADepth = options?.resolveMSAADepth ?? false;
    if (color) {
        rtWrapper.setTexture(color.internalTexture, 0, false);
    } else {
        rtWrapper.setTextures(null);
    }
    rtWrapper.setDepthStencilTexture(depth.internalTexture, false);

    return {
        rtWrapper,
        colorTexture: color?.internalTexture ?? null,
        depthTexture: depth.internalTexture,
        resolveColorTex: color?.resolveTex ?? null,
        resolveDepthTex: depth.resolveTex,
        msaaColorByLayer: color?.msaaByLayer ?? null,
        msaaDepthByLayer: depth.msaaByLayer,
        getColorMSAA: color?.getMSAA ?? null,
        getDepthMSAA: depth.getMSAA,
    };
}

describe("WebGPUEngine single-target MSAA on non-zero 2D array layers", () => {
    it("uses distinct per-layer MSAA color and depth resources and baseArrayLayer 0 views across layers 0 and 1", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, msaaColorByLayer, msaaDepthByLayer, getDepthMSAA } = createLayeredRTWrapper(fakeEngine, { samples: 4 });

        // Render layer 0 -> layer 1 -> reload layer 0 on the same layered target wrapper.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, true, { r: 0, g: 0, b: 0, a: 1 }, true, true);
        fakeEngine.unBindFramebuffer(rtWrapper);

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, true, { r: 0, g: 0, b: 0, a: 1 }, true, true);
        fakeEngine.unBindFramebuffer(rtWrapper);

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(3);
        expect(getDepthMSAA).toHaveBeenNthCalledWith(1, 4, 0);
        expect(getDepthMSAA).toHaveBeenNthCalledWith(2, 4, 1);
        expect(getDepthMSAA).toHaveBeenNthCalledWith(3, 4, 0);

        const pass0Color = Array.from(submittedPasses[0].colorAttachments)[0]!;
        const pass1Color = Array.from(submittedPasses[1].colorAttachments)[0]!;
        const pass2Color = Array.from(submittedPasses[2].colorAttachments)[0]!;

        expect((pass0Color.view as any).textureLabel).toBe("colorAMsaaLayer0");
        expect((pass0Color.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((pass0Color.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);

        expect((pass1Color.view as any).textureLabel).toBe("colorAMsaaLayer1");
        expect((pass1Color.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((pass1Color.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);

        // Reloading layer 0 uses layer 0's cached MSAA depth/color views, distinct from layer 1's resources.
        expect((submittedPasses[0].depthStencilAttachment!.view as any).textureLabel).toBe("depthAMsaaLayer0");
        expect((submittedPasses[1].depthStencilAttachment!.view as any).textureLabel).toBe("depthAMsaaLayer1");
        expect((submittedPasses[2].depthStencilAttachment!.view as any).textureLabel).toBe("depthAMsaaLayer0");
        expect((submittedPasses[1].depthStencilAttachment!.view as any).descriptor.baseArrayLayer).toBe(0);
        expect(submittedPasses[2].depthStencilAttachment!.view as any).toBe(submittedPasses[0].depthStencilAttachment!.view);
        expect(pass2Color.view).toBe(pass0Color.view);

        // Per-layer MSAA textures were created once per layer and their views cached.
        expect(msaaColorByLayer.get(0)!.createView).toHaveBeenCalledTimes(1);
        expect(msaaColorByLayer.get(1)!.createView).toHaveBeenCalledTimes(1);
        expect(msaaDepthByLayer.get(0)!.createView).toHaveBeenCalledTimes(1);
        expect(msaaDepthByLayer.get(1)!.createView).toHaveBeenCalledTimes(1);
    });

    it("carries the rendered non-zero array layer through explicit resolveFramebuffer for both color and depth", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAADepth: true,
        });

        // Draw to layer 1 with automatic resolve disabled.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(1);
        expect(Array.from(submittedPasses[0].colorAttachments)[0]!.resolveTarget).toBeUndefined();
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Explicit resolve must target layer 1, not layer 0, for both color and depth.
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(2);
        const resolveColorAttachment = Array.from(submittedPasses[1].colorAttachments)[0]!;
        expect((resolveColorAttachment.view as any).textureLabel).toBe("colorAMsaaLayer1");
        expect((resolveColorAttachment.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolveColorAttachment.resolveTarget as any).textureLabel).toBe("colorAResolve");
        expect((resolveColorAttachment.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect(rtWrapper.disableAutomaticMSAAResolve).toBe(true);
        expect(rtWrapper.resolveMSAADepth).toBe(true);

        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);
    });

    it("resolves all rendered layers when explicit resolveFramebuffer follows multi-layer draws", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAADepth: true,
        });

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(4);
        const resolvePass0 = Array.from(submittedPasses[2].colorAttachments)[0]!;
        const resolvePass1 = Array.from(submittedPasses[3].colorAttachments)[0]!;
        expect((resolvePass0.view as any).textureLabel).toBe("colorAMsaaLayer0");
        expect((resolvePass0.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolvePass1.view as any).textureLabel).toBe("colorAMsaaLayer1");
        expect((resolvePass1.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);

        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(2);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenNthCalledWith(
            1,
            msaaDepthByLayer.get(0),
            resolveDepthTex,
            (fakeEngine as any)._renderEncoder,
            0
        );
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenNthCalledWith(
            2,
            msaaDepthByLayer.get(1),
            resolveDepthTex,
            (fakeEngine as any)._renderEncoder,
            1
        );
    });

    it("resolves every rendered layer when resolveMSAAColors and resolveMSAADepth are enabled only after the draws", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: false,
            resolveMSAAColors: false,
            resolveMSAADepth: false,
        });

        // Draw layers 0 and 1 while both resolve flags are disabled.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(2);
        expect(Array.from(submittedPasses[0].colorAttachments)[0]!.resolveTarget).toBeUndefined();
        expect(Array.from(submittedPasses[1].colorAttachments)[0]!.resolveTarget).toBeUndefined();
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Enable both resolve flags right before explicit resolveMSAATextures().
        rtWrapper.resolveMSAAColors = true;
        rtWrapper.resolveMSAADepth = true;
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(4);
        const resolvePass0 = Array.from(submittedPasses[2].colorAttachments)[0]!;
        const resolvePass1 = Array.from(submittedPasses[3].colorAttachments)[0]!;
        expect((resolvePass0.view as any).textureLabel).toBe("colorAMsaaLayer0");
        expect((resolvePass0.resolveTarget as any).textureLabel).toBe("colorAResolve");
        expect((resolvePass0.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolvePass1.view as any).textureLabel).toBe("colorAMsaaLayer1");
        expect((resolvePass1.resolveTarget as any).textureLabel).toBe("colorAResolve");
        expect((resolvePass1.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);

        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(2);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenNthCalledWith(
            1,
            msaaDepthByLayer.get(0),
            resolveDepthTex,
            (fakeEngine as any)._renderEncoder,
            0
        );
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenNthCalledWith(
            2,
            msaaDepthByLayer.get(1),
            resolveDepthTex,
            (fakeEngine as any)._renderEncoder,
            1
        );
    });

    it("uses depth slot and destination layer 0 for a single-layer depth texture paired with a layered MSAA color target", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer, getDepthMSAA } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
            colorLayers: 2,
            depthLayers: 1,
        });

        // Draw color layers 0 and 1 sharing a single-layer depth texture.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        // Pass setup must always use depth slot 0 and baseArrayLayer 0.
        expect(getDepthMSAA).toHaveBeenCalledWith(4, 0);
        expect(getDepthMSAA).not.toHaveBeenCalledWith(4, 1);
        expect((submittedPasses[0].depthStencilAttachment!.view as any).textureLabel).toBe("depthAMsaaLayer0");
        expect((submittedPasses[1].depthStencilAttachment!.view as any).textureLabel).toBe("depthAMsaaLayer0");
        expect((submittedPasses[1].depthStencilAttachment!.view as any).descriptor.baseArrayLayer).toBe(0);

        // Explicit resolve: both color layers resolve to their own array layers, depth resolves only layer 0.
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(4);
        expect((Array.from(submittedPasses[2].colorAttachments)[0]!.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect((Array.from(submittedPasses[3].colorAttachments)[0]!.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(0), resolveDepthTex, (fakeEngine as any)._renderEncoder, 0);

        // Automatic resolve path on color layer 1 also resolves single-layer depth into layer 0.
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();
        rtWrapper.disableAutomaticMSAAResolve = false;
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(0), resolveDepthTex, (fakeEngine as any)._renderEncoder, 0);
        expect(getDepthMSAA).not.toHaveBeenCalledWith(4, 1);
    });

    it("invalidates pending resolves when color or depth attachments are swapped via setTexture/setDepthStencilTexture at the same sample count", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
        });
        const colorB = createFakeInternalColorTexture("colorB", 2);
        const depthB = createFakeInternalDepthTexture("depthB", 2);

        // Draw A's layer 1.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        // Swap color to B at the same sample count, then draw only B's layer 0.
        rtWrapper.setTexture(colorB.internalTexture, 0, false);
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.resolveMSAATextures();

        // Only B's layer 0 must resolve (never replaying A's layer 1 into B's untouched layer 1).
        expect(submittedPasses).toHaveLength(3);
        const resolveColor = Array.from(submittedPasses[2].colorAttachments)[0]!;
        expect((resolveColor.view as any).textureLabel).toBe("colorBMsaaLayer0");
        expect((resolveColor.resolveTarget as any).textureLabel).toBe("colorBResolve");
        expect((resolveColor.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect(colorB.getMSAA).not.toHaveBeenCalledWith(4, 1);

        // Depth A was NOT swapped, so both rendered depth layers (1 and 0) resolved.
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(2);

        // Now draw depthA layer 1, swap depth to depthB at the same sample count, draw layer 0, and resolve.
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();
        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.setDepthStencilTexture(depthB.internalTexture, false);
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.resolveMSAATextures();

        // Color B was NOT swapped, so both layers 1 and 0 resolve; depth B only resolves layer 0.
        expect(submittedPasses).toHaveLength(4);
        expect((Array.from(submittedPasses[2].colorAttachments)[0]!.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((Array.from(submittedPasses[3].colorAttachments)[0]!.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(
            depthB.msaaByLayer.get(0),
            depthB.resolveTex,
            (fakeEngine as any)._renderEncoder,
            0
        );
        expect(depthB.getMSAA).not.toHaveBeenCalledWith(4, 1);
    });

    it("rejects stale pending resolves when an attachment's underlying GPUTexture is replaced in place", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, colorTexture } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: false,
        });

        // Draw layer 1 against the first underlying GPUTexture.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        // Replace underlying GPUTexture in place (as updateWrappedWebGPUTexture does) without calling setTexture.
        const replacementGpuTex = createFakeTexture("colorAReplacementResolve", "rgba8unorm", 2);
        colorTexture._hardwareTexture.underlyingResource = replacementGpuTex;

        // Draw only layer 0 against the replacement GPUTexture, then resolve.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(3);
        const resolveColor = Array.from(submittedPasses[2].colorAttachments)[0]!;
        expect((resolveColor.resolveTarget as any).textureLabel).toBe("colorAReplacementResolve");
        expect((resolveColor.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
    });

    it("writes resolved MSAA depth into the requested baseArrayLayer while reading layer 0 of the single-layer MSAA depth texture", () => {
        const msaaDepth = createFakeTexture("msaaDepthLayer1", "depth24plus-stencil8");
        const outputDepth = createFakeTexture("outputDepthArray", "r32float", 2);
        const fakePass = {
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            end: vi.fn(),
        };
        const fakeEncoder: any = {
            pushDebugGroup: vi.fn(),
            popDebugGroup: vi.fn(),
            beginRenderPass: vi.fn(() => fakePass),
        };
        const fakeHelper: any = Object.create(WebGPUTextureManager.prototype);
        fakeHelper._engine = { uniqueId: 1 };
        fakeHelper._device = {
            createBindGroup: vi.fn(() => ({})),
        };
        fakeHelper._getPipeline = vi.fn(() => [{}, {}]);

        (fakeHelper as WebGPUTextureManager).resolveMSAADepthTexture(msaaDepth as any, outputDepth as any, fakeEncoder, 1);

        expect(outputDepth.createView).toHaveBeenCalledWith(expect.objectContaining({ baseArrayLayer: 1, arrayLayerCount: 1 }));
        expect(msaaDepth.createView).toHaveBeenCalledWith(expect.objectContaining({ baseArrayLayer: 0, arrayLayerCount: 1, aspect: "depth-only" }));
    });

    it("skips the color resolve pass for a depth-only MSAA target even when resolveMSAAColors remains true", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            noColorAttachment: true,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
        });

        expect(rtWrapper.texture).toBeNull();
        expect(rtWrapper.resolveMSAAColors).toBe(true);

        // Draw depth to layer 1.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, true, null, true, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(1);
        expect(Array.from(submittedPasses[0].colorAttachments)).toEqual([null]);
        expect(submittedPasses[0].depthStencilAttachment).toBeDefined();
        expect((submittedPasses[0].depthStencilAttachment!.view as any).textureLabel).toBe("depthAMsaaLayer1");

        // Explicit resolve with default resolveMSAAColors = true must NOT submit a [null]-color, no-depth pass;
        // it must only resolve the rendered MSAA depth layer.
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);

        // With resolveMSAADepth disabled too, explicit resolve does nothing even though resolveMSAAColors is true.
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();
        rtWrapper.resolveMSAADepth = false;
        rtWrapper.resolveMSAATextures();
        expect(submittedPasses).toHaveLength(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();
    });

    it("does not fall back to resolving layer 0 after replacing color or depth attachments without a subsequent draw", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
        });
        const colorB = createFakeInternalColorTexture("colorB", 2);
        const depthB = createFakeInternalDepthTexture("depthB", 2);

        // Draw layer 1 of A, then swap color to B and resolve immediately without drawing B.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.setTexture(colorB.internalTexture, 0, false);
        rtWrapper.resolveMSAATextures();

        // Color B must NOT resolve an undrawn layer 0; unchanged depth A still resolves layer 1.
        expect(submittedPasses).toHaveLength(1);
        expect(colorB.getMSAA).not.toHaveBeenCalled();
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);

        // Now draw layer 1 of color B + depth A, then swap depth to depth B and resolve immediately without drawing depth B.
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        rtWrapper.setDepthStencilTexture(depthB.internalTexture, false);
        rtWrapper.resolveMSAATextures();

        // Unchanged color B resolves layer 1; replaced depth B must NOT resolve an undrawn layer 0.
        expect(submittedPasses).toHaveLength(2);
        const resolveColor = Array.from(submittedPasses[1].colorAttachments)[0]!;
        expect((resolveColor.view as any).textureLabel).toBe("colorBMsaaLayer1");
        expect((resolveColor.resolveTarget as any).textureLabel).toBe("colorBResolve");
        expect((resolveColor.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();
        expect(depthB.getMSAA).not.toHaveBeenCalled();
    });

    it("does not fall back to resolving layer 0 when all pending color or depth records are rejected after in-place GPUTexture replacement", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, colorTexture, depthTexture, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
        });

        // Draw layers 0 and 1 so layer 0 MSAA textures exist too before in-place replacement.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        // Replace color's underlying GPUTexture in place (as updateWrappedWebGPUTexture does) and immediately resolve.
        const replacementColorGpu = createFakeTexture("colorAReplacementResolve", "rgba8unorm", 2);
        colorTexture._hardwareTexture.underlyingResource = replacementColorGpu;

        rtWrapper.resolveMSAATextures();
        // A second immediate resolve must also stay a no-op for the undrawn color replacement.
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(2);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(0), resolveDepthTex, (fakeEngine as any)._renderEncoder, 0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);

        // Now draw layer 1 with the replacement color + depth A, then replace depth's underlying GPUTexture in place and resolve immediately.
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        const replacementDepthGpu = createFakeTexture("depthAReplacementResolve", "r32float", 2);
        depthTexture._hardwareTexture.underlyingResource = replacementDepthGpu;

        rtWrapper.resolveMSAATextures();
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(3);
        const resolveColor = Array.from(submittedPasses[1].colorAttachments)[0]!;
        expect((resolveColor.resolveTarget as any).textureLabel).toBe("colorAReplacementResolve");
        expect((resolveColor.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();
    });

    it("preserves another target's deferred depth clear flushed while resolveFramebuffer binds its own target", () => {
        RegisterAbstractEngineLazyClear();
        vi.stubGlobal("navigator", { userAgent: "", gpu: { getPreferredCanvasFormat: () => "bgra8unorm" } });
        const canvas = { width: 64, height: 64, clientWidth: 64, clientHeight: 64, style: {}, addEventListener: () => {}, removeEventListener: () => {}, setAttribute: () => {} };
        const engine = new WebGPUEngine(canvas as unknown as HTMLCanvasElement, { antialias: false });
        try {
            const internals = engine as any;
            engine.lazyClear = true;
            const submittedPasses: GPURenderPassDescriptor[] = [];
            internals._renderEncoder = {
                beginRenderPass: vi.fn((descriptor: GPURenderPassDescriptor) => {
                    submittedPasses.push(descriptor);
                    return {
                        setViewport: vi.fn(),
                        setScissorRect: vi.fn(),
                        end: vi.fn(),
                    };
                }),
                pushDebugGroup: vi.fn(),
                popDebugGroup: vi.fn(),
            };
            internals._cacheTextureViews = new WebGPUCacheTextureView();
            internals._cacheRenderPipeline = new Proxy({}, { get: () => () => {} });
            internals._timestampQuery = { startPass: vi.fn(), endPass: vi.fn() };
            internals._snapshotRendering = { enabled: false, play: false, record: false, endRenderPass: () => false };
            internals._textureHelper = {
                resolveMSAADepthTexture: vi.fn(),
                releaseTexture: vi.fn(),
            };

            const targetA = createLayeredRTWrapper(engine, {
                label: "A",
                samples: 4,
                disableAutomaticMSAAResolve: true,
                resolveMSAAColors: true,
                resolveMSAADepth: false,
            });
            const targetB = createLayeredRTWrapper(engine, {
                label: "B",
                samples: 4,
                colorLayers: 1,
                depthLayers: 1,
                disableAutomaticMSAAResolve: false,
                resolveMSAAColors: true,
                resolveMSAADepth: false,
            });

            // Draw layer 1 on target A with automatic resolve disabled.
            engine.bindFramebuffer(targetA.rtWrapper, 0, undefined, undefined, true, 0, 1);
            engine._startRenderTargetRenderPass(targetA.rtWrapper, false, null, false, false);
            engine.unBindFramebuffer(targetA.rtWrapper);

            // Bind target B and record a deferred depth clear on it, then enable depth resolve so unbinding B flushes the clear.
            engine.bindFramebuffer(targetB.rtWrapper, 0, undefined, undefined, true, 0, 0);
            engine._deferClears = true;
            engine.clear(null, false, true, false);
            engine._deferClears = false;
            expect(internals._lazyClearPending).toBe(true);
            expect(internals._lazyClearTarget).toBe(targetB.rtWrapper);
            targetB.rtWrapper.resolveMSAADepth = true;

            // Resolving target A binds A (unbinding B and flushing B's deferred depth clear), then runs A's color-only resolve pass.
            targetA.rtWrapper.resolveMSAATextures();

            expect(submittedPasses).toHaveLength(3);
            // Pass 1 is B's flushed deferred depth clear: it must keep B's depth attachment and depth clear op.
            const targetBClearPass = submittedPasses[1];
            expect(targetBClearPass.depthStencilAttachment).toBeDefined();
            expect(targetBClearPass.depthStencilAttachment!.depthLoadOp).toBe("clear");
            expect((targetBClearPass.depthStencilAttachment!.view as any).textureLabel).toBe("depthBMsaaLayer0");
            expect(internals._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
            expect(internals._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(targetB.msaaDepthByLayer.get(0), targetB.resolveDepthTex, internals._renderEncoder, 0);

            // Pass 2 is A's color-resolve pass: it must omit depth and resolve A's layer 1.
            const targetAResolvePass = submittedPasses[2];
            expect(targetAResolvePass.depthStencilAttachment).toBeUndefined();
            const resolveColor = Array.from(targetAResolvePass.colorAttachments)[0]!;
            expect((resolveColor.view as any).textureLabel).toBe("colorAMsaaLayer1");
            expect((resolveColor.resolveTarget as any).textureLabel).toBe("colorAResolve");
            expect((resolveColor.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        } finally {
            (engine as any)._device = undefined;
            const idx = EngineStore.Instances.indexOf(engine);
            if (idx !== -1) {
                EngineStore.Instances.splice(idx, 1);
            }
            vi.unstubAllGlobals();
        }
    });

    it("derives the depth array layer from the bound subresource when shared depth is swapped for layered depth before the first draw", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
            colorLayers: 2,
            depthLayers: 1,
        });
        const depthLayered = createFakeInternalDepthTexture("depthLayered", 2);

        // Bind layer 1 while the target still has a single-layer shared depth texture (descriptor baseArrayLayer is normalized to 0).
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        expect((fakeEngine as any)._rttRenderPassWrapper.depthAttachmentViewDescriptor.baseArrayLayer).toBe(0);

        // Swap to a 2-layer depth texture before the lazy render pass starts.
        rtWrapper.setDepthStencilTexture(depthLayered.internalTexture, false);
        fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect(depthLayered.getMSAA).toHaveBeenCalledWith(4, 1);
        expect(depthLayered.getMSAA).not.toHaveBeenCalledWith(4, 0);
        expect((submittedPasses[0].depthStencilAttachment!.view as any).textureLabel).toBe("depthLayeredMsaaLayer1");
        expect((submittedPasses[0].depthStencilAttachment!.view as any).descriptor.baseArrayLayer).toBe(0);

        rtWrapper.resolveMSAATextures();
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(
            depthLayered.msaaByLayer.get(1),
            depthLayered.resolveTex,
            (fakeEngine as any)._renderEncoder,
            1
        );

        // Same swap for a non-MSAA target must bind the layered depth view at baseArrayLayer 1.
        submittedPasses.length = 0;
        const singleSample = createLayeredRTWrapper(fakeEngine, {
            label: "Single",
            samples: 1,
            colorLayers: 2,
            depthLayers: 1,
        });
        const depthLayeredSingle = createFakeInternalDepthTexture("depthLayeredSingle", 2);

        fakeEngine.bindFramebuffer(singleSample.rtWrapper, 0, undefined, undefined, true, 0, 1);
        singleSample.rtWrapper.setDepthStencilTexture(depthLayeredSingle.internalTexture, false);
        fakeEngine._startRenderTargetRenderPass(singleSample.rtWrapper, false, null, false, false);
        fakeEngine.unBindFramebuffer(singleSample.rtWrapper);

        expect((submittedPasses[0].depthStencilAttachment!.view as any).textureLabel).toBe("depthLayeredSingleResolve");
        expect((submittedPasses[0].depthStencilAttachment!.view as any).descriptor.baseArrayLayer).toBe(1);
    });

    it("returns early from resolveFramebuffer without reading attachment identities or depth topology when neither aspect needs resolving, while still allowing later resolves", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, colorTexture, depthTexture, resolveColorTex, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper(fakeEngine, {
            samples: 4,
            disableAutomaticMSAAResolve: false,
            resolveMSAAColors: false,
            resolveMSAADepth: false,
        });

        let colorResourceReads = 0;
        let depthResourceReads = 0;
        let countReads = false;
        Object.defineProperty(colorTexture._hardwareTexture, "underlyingResource", {
            configurable: true,
            get: () => {
                if (countReads) {
                    colorResourceReads++;
                }
                return resolveColorTex;
            },
        });
        Object.defineProperty(depthTexture._hardwareTexture, "underlyingResource", {
            configurable: true,
            get: () => {
                if (countReads) {
                    depthResourceReads++;
                }
                return resolveDepthTex;
            },
        });

        const depthLayerSpy = vi.spyOn(fakeEngine as any, "_getDepthAttachmentBaseArrayLayer");

        // Render layers 0 and 1; each automatic unbind calls resolveFramebuffer(rtWrapper, false) while resolveMSAADepth is false.
        for (let layer = 0; layer < 2; layer++) {
            fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, layer);
            fakeEngine._startRenderTargetRenderPass(rtWrapper, false, null, false, false);
            depthLayerSpy.mockClear();
            colorResourceReads = 0;
            depthResourceReads = 0;
            countReads = true;
            fakeEngine.unBindFramebuffer(rtWrapper);
            countReads = false;

            expect(depthLayerSpy).not.toHaveBeenCalled();
            expect(colorResourceReads).toBe(0);
            expect(depthResourceReads).toBe(0);
        }

        // Explicit resolve while both resolve flags are off also returns early without touching identities or topology.
        depthLayerSpy.mockClear();
        colorResourceReads = 0;
        depthResourceReads = 0;
        countReads = true;
        rtWrapper.resolveMSAATextures();
        countReads = false;

        expect(depthLayerSpy).not.toHaveBeenCalled();
        expect(colorResourceReads).toBe(0);
        expect(depthResourceReads).toBe(0);
        expect(submittedPasses).toHaveLength(2);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Enabling both resolve flags later still resolves both recorded layers because dirty tracking remained active during pass setup.
        rtWrapper.resolveMSAAColors = true;
        rtWrapper.resolveMSAADepth = true;
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(4);
        expect((Array.from(submittedPasses[2].colorAttachments)[0]!.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect((Array.from(submittedPasses[3].colorAttachments)[0]!.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(2);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenNthCalledWith(
            1,
            msaaDepthByLayer.get(0),
            resolveDepthTex,
            (fakeEngine as any)._renderEncoder,
            0
        );
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenNthCalledWith(
            2,
            msaaDepthByLayer.get(1),
            resolveDepthTex,
            (fakeEngine as any)._renderEncoder,
            1
        );
    });

    it("preserves the selected non-zero array layer when explicitly resolving a shared MSAA color source through a second wrapper without drawing", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const {
            rtWrapper: wrapperA,
            colorTexture,
            msaaColorByLayer,
            getColorMSAA,
        } = createLayeredRTWrapper(fakeEngine, {
            label: "SharedColorA",
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: false,
        });

        // Wrapper A draws only layer 1 with automatic resolve off, so only MSAA slot 1 exists.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        expect(msaaColorByLayer!.has(0)).toBe(false);
        expect(msaaColorByLayer!.has(1)).toBe(true);

        // Second wrapper shares the same color attachment, binds layer 1, and resolves without drawing through it.
        const wrapperB = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "SharedColorB");
        wrapperB._samples = 4;
        wrapperB.disableAutomaticMSAAResolve = true;
        wrapperB.resolveMSAAColors = true;
        wrapperB.resolveMSAADepth = false;
        wrapperB.setTexture(colorTexture, 0, false);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColorB = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorB.view as any).textureLabel).toBe("colorSharedColorAMsaaLayer1");
        expect((resolveColorB.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolveColorB.resolveTarget as any).textureLabel).toBe("colorSharedColorAResolve");
        expect((resolveColorB.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect(msaaColorByLayer!.has(0)).toBe(false);
        expect(getColorMSAA).not.toHaveBeenCalledWith(4, 0);

        // Also works after unbinding the second wrapper without drawing (even if another target is bound in between).
        const wrapperC = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "SharedColorC");
        wrapperC._samples = 4;
        wrapperC.disableAutomaticMSAAResolve = true;
        wrapperC.resolveMSAAColors = true;
        wrapperC.resolveMSAADepth = false;
        wrapperC.setTexture(colorTexture, 0, false);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(wrapperC, 0, undefined, undefined, true, 0, 1);
        fakeEngine.unBindFramebuffer(wrapperC);
        wrapperC.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColorC = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorC.view as any).textureLabel).toBe("colorSharedColorAMsaaLayer1");
        expect((resolveColorC.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect(msaaColorByLayer!.has(0)).toBe(false);

        // Selecting layer 0 while only slot 1 exists must skip the resolve without creating slot 0.
        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(wrapperC, 0, undefined, undefined, true, 0, 0);
        wrapperC.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect(msaaColorByLayer!.has(0)).toBe(false);

        // When slot 0 also exists, binding layer 1 on a fresh wrapper must still resolve layer 1 (not layer 0).
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);
        expect(msaaColorByLayer!.has(0)).toBe(true);
        expect(msaaColorByLayer!.has(1)).toBe(true);

        const wrapperD = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "SharedColorD");
        wrapperD._samples = 4;
        wrapperD.disableAutomaticMSAAResolve = true;
        wrapperD.resolveMSAAColors = true;
        wrapperD.resolveMSAADepth = false;
        wrapperD.setTexture(colorTexture, 0, false);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(wrapperD, 0, undefined, undefined, true, 0, 1);
        wrapperD.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColorD = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorD.view as any).textureLabel).toBe("colorSharedColorAMsaaLayer1");
        expect((resolveColorD.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);

        // Replacing the bound destination GPUTexture in place on a second wrapper without rebinding must invalidate and skip.
        const wrapperE = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "SharedColorE");
        wrapperE._samples = 4;
        wrapperE.disableAutomaticMSAAResolve = true;
        wrapperE.resolveMSAAColors = true;
        wrapperE.resolveMSAADepth = false;
        wrapperE.setTexture(colorTexture, 0, false);

        fakeEngine.bindFramebuffer(wrapperE, 0, undefined, undefined, true, 0, 1);
        fakeEngine.unBindFramebuffer(wrapperE);
        const replacementColorGpu = createFakeTexture("colorSharedColorAReplacement", "rgba8unorm", 2);
        colorTexture._hardwareTexture.underlyingResource = replacementColorGpu;

        submittedPasses.length = 0;
        wrapperE.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect(wrapperE._colorResolveInvalidated).toBe(true);
    });

    it("preserves the selected non-zero array layer when resolving MSAA depth shared via shareDepth() through a second wrapper without drawing", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const {
            rtWrapper: wrapperA,
            colorTexture,
            resolveDepthTex,
            msaaColorByLayer,
            msaaDepthByLayer,
            getDepthMSAA,
        } = createLayeredRTWrapper(fakeEngine, {
            label: "SharedDepthA",
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
        });

        // Wrapper A draws only layer 1 with automatic resolve off, so only color and depth MSAA slot 1 exist.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        expect(msaaColorByLayer!.has(0)).toBe(false);
        expect(msaaColorByLayer!.has(1)).toBe(true);
        expect(msaaDepthByLayer.has(0)).toBe(false);
        expect(msaaDepthByLayer.has(1)).toBe(true);

        // Second wrapper shares both color and depth (via shareDepth()), binds layer 1, and resolves without drawing through it.
        const wrapperB = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "SharedDepthB");
        wrapperB._samples = 4;
        wrapperB.disableAutomaticMSAAResolve = true;
        wrapperB.resolveMSAAColors = true;
        wrapperB.resolveMSAADepth = true;
        wrapperB.setTexture(colorTexture, 0, false);
        wrapperA.shareDepth(wrapperB);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        expect(submittedPasses[0].depthStencilAttachment).toBeUndefined();
        const resolveColorB = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorB.view as any).textureLabel).toBe("colorSharedDepthAMsaaLayer1");
        expect((resolveColorB.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);
        expect(msaaDepthByLayer.has(0)).toBe(false);
        expect(getDepthMSAA).not.toHaveBeenCalledWith(4, 0);

        // Selecting layer 0 while only depth slot 1 exists must skip without allocating slot 0.
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();
        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 0);
        fakeEngine.unBindFramebuffer(wrapperB);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();
        expect(msaaDepthByLayer.has(0)).toBe(false);

        // When depth slot 0 also exists, binding layer 1 on a fresh shared wrapper must still resolve depth layer 1 (not layer 0).
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);
        expect(msaaDepthByLayer.has(0)).toBe(true);
        expect(msaaDepthByLayer.has(1)).toBe(true);

        const wrapperC = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "SharedDepthC");
        wrapperC._samples = 4;
        wrapperC.disableAutomaticMSAAResolve = true;
        wrapperC.resolveMSAAColors = false;
        wrapperC.resolveMSAADepth = true;
        wrapperA.shareDepth(wrapperC);

        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();
        fakeEngine.bindFramebuffer(wrapperC, 0, undefined, undefined, true, 0, 1);
        fakeEngine.unBindFramebuffer(wrapperC);
        wrapperC.resolveMSAATextures();

        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);
    });

    it.each([
        { label: "recording", record: true, play: false },
        { label: "playback", record: false, play: true },
    ])("keeps the snapshot-mode ($label) bind pass out of color-only resolve and leaves a just-replaced undrawn depth attachment clean", ({ record, play }) => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        (fakeEngine as any)._snapshotRendering = { record, play };
        const { rtWrapper } = createLayeredRTWrapper(fakeEngine, {
            label: "Snapshot",
            samples: 4,
            disableAutomaticMSAAResolve: true,
            resolveMSAAColors: true,
            resolveMSAADepth: true,
        });
        const replacementDepth = createFakeInternalDepthTexture("depthReplacement", 2);

        // Bind layer 1 in snapshot mode (eagerly starts the draw pass with color + original depth), then unbind.
        fakeEngine.bindFramebuffer(rtWrapper, 0, undefined, undefined, true, 0, 1);
        fakeEngine.unBindFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(1);
        expect(submittedPasses[0].depthStencilAttachment).toBeDefined();

        // Replace depth with a fresh, undrawn depth attachment right before resolving.
        rtWrapper.setDepthStencilTexture(replacementDepth.internalTexture, false);
        expect(rtWrapper._unresolvedDepthLayerCount).toBe(0);
        expect(rtWrapper._depthResolveInvalidated).toBe(true);

        // Resolve (pending color subresource replay path): must submit exactly ONE pass with NO depth attachment
        // and must NOT allocate or mark the replaced undrawn depth attachment dirty.
        submittedPasses.length = 0;
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        expect(submittedPasses[0].depthStencilAttachment).toBeUndefined();
        const resolveColor1 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColor1.view as any).textureLabel).toBe("colorSnapshotMsaaLayer1");
        expect((resolveColor1.resolveTarget as any).textureLabel).toBe("colorSnapshotResolve");
        expect((resolveColor1.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect(replacementDepth.getMSAA).not.toHaveBeenCalled();
        expect(rtWrapper._unresolvedDepthLayerCount).toBe(0);
        expect(rtWrapper._lastRenderedDepthTexture).toBeNull();
        expect(rtWrapper._depthResolveInvalidated).toBe(true);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // A second explicit resolve (fallback path with pending colors already drained) must also stay color-only
        // and leave the replaced undrawn depth attachment clean.
        submittedPasses.length = 0;
        rtWrapper.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        expect(submittedPasses[0].depthStencilAttachment).toBeUndefined();
        const resolveColor2 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColor2.view as any).textureLabel).toBe("colorSnapshotMsaaLayer1");
        expect((resolveColor2.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect(replacementDepth.getMSAA).not.toHaveBeenCalled();
        expect(rtWrapper._unresolvedDepthLayerCount).toBe(0);
        expect(rtWrapper._lastRenderedDepthTexture).toBeNull();
        expect(rtWrapper._depthResolveInvalidated).toBe(true);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();
    });

    it("normalizes requested sample count (samples: 2 -> GPU sampleCount: 4) when resolving a shared MSAA color and depth source", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const colorMsaaByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
        const depthMsaaByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
        const colorRenderedDestByLayer = new Map<number, unknown>();
        const depthRenderedDestByLayer = new Map<number, unknown>();
        const colorResolveTex = createFakeTexture("colorSample2Resolve", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 });
        const depthResolveTex = createFakeTexture("depthSample2Resolve", "r32float", 2, { width: 512, height: 512, sampleCount: 1 });

        const colorTexture: any = {
            format: Constants.TEXTUREFORMAT_RGBA,
            type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            generateMipMaps: false,
            is3D: false,
            isCube: false,
            is2DArray: true,
            depth: 2,
            dispose: vi.fn(),
            _hardwareTexture: {
                underlyingResource: colorResolveTex,
                format: "rgba8unorm",
                originalFormat: "rgba8unorm",
                getMSAATexture: vi.fn((samples: number, layer = 0) => {
                    let tex = colorMsaaByLayer.get(layer);
                    if (!tex) {
                        tex = createFakeTexture(`colorSample2MsaaLayer${layer}`, "rgba8unorm", 1, {
                            width: 512,
                            height: 512,
                            sampleCount: WebGPUTextureHelper.GetSample(samples),
                        });
                        colorMsaaByLayer.set(layer, tex);
                        colorRenderedDestByLayer.set(layer, null);
                    }
                    return tex;
                }),
                _hasMSAATexture: (tex: unknown, layer = 0) => colorMsaaByLayer.get(layer) === tex,
                _getExistingMSAATexture: (layer = 0) => colorMsaaByLayer.get(layer) ?? null,
                _setMSAARenderedDestination: (destination: unknown, layer = 0) => {
                    colorRenderedDestByLayer.set(layer, destination);
                },
                _getMSAARenderedDestination: (layer = 0) => colorRenderedDestByLayer.get(layer) ?? null,
            },
        };
        const depthTexture: any = {
            format: Constants.TEXTUREFORMAT_DEPTH24_STENCIL8,
            is3D: false,
            isCube: false,
            is2DArray: true,
            depth: 2,
            dispose: vi.fn(),
            incrementReferences: vi.fn(),
            _hardwareTexture: {
                underlyingResource: depthResolveTex,
                format: "r32float",
                originalFormat: "depth24plus-stencil8",
                getMSAATexture: vi.fn((samples: number, layer = 0) => {
                    let tex = depthMsaaByLayer.get(layer);
                    if (!tex) {
                        tex = createFakeTexture(`depthSample2MsaaLayer${layer}`, "depth24plus-stencil8", 1, {
                            width: 512,
                            height: 512,
                            sampleCount: WebGPUTextureHelper.GetSample(samples),
                        });
                        depthMsaaByLayer.set(layer, tex);
                        depthRenderedDestByLayer.set(layer, null);
                    }
                    return tex;
                }),
                _hasMSAATexture: (tex: unknown, layer = 0) => depthMsaaByLayer.get(layer) === tex,
                _getExistingMSAATexture: (layer = 0) => depthMsaaByLayer.get(layer) ?? null,
                _setMSAARenderedDestination: (destination: unknown, layer = 0) => {
                    depthRenderedDestByLayer.set(layer, destination);
                },
                _getMSAARenderedDestination: (layer = 0) => depthRenderedDestByLayer.get(layer) ?? null,
            },
        };

        const wrapperA = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "Sample2A");
        wrapperA._samples = 2;
        wrapperA.disableAutomaticMSAAResolve = true;
        wrapperA.resolveMSAAColors = true;
        wrapperA.resolveMSAADepth = true;
        wrapperA.setTexture(colorTexture, 0, false);
        wrapperA.setDepthStencilTexture(depthTexture, false);

        // Wrapper A draws layer 1 with requested samples: 2; WebGPU allocates 4-sample MSAA color & depth sources.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        expect(colorMsaaByLayer.get(1)!.sampleCount).toBe(4);
        expect(depthMsaaByLayer.get(1)!.sampleCount).toBe(4);

        // Undrawn shared Wrapper B also requests samples: 2, binds layer 1, and resolves color + depth.
        const wrapperB = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "Sample2B");
        wrapperB._samples = 2;
        wrapperB.disableAutomaticMSAAResolve = true;
        wrapperB.resolveMSAAColors = true;
        wrapperB.resolveMSAADepth = true;
        wrapperB.setTexture(colorTexture, 0, false);
        wrapperA.shareDepth(wrapperB);

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColorB = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorB.view as any).textureLabel).toBe("colorSample2MsaaLayer1");
        expect((resolveColorB.resolveTarget as any).textureLabel).toBe("colorSample2Resolve");
        expect((resolveColorB.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(depthMsaaByLayer.get(1), depthResolveTex, (fakeEngine as any)._renderEncoder, 1);

        // Also works on a drawn wrapper switching to another layer whose MSAA source has GPU sampleCount: 4.
        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(wrapperB, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperB);
        wrapperB.resolveMSAATextures();

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColorB2 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorB2.view as any).textureLabel).toBe("colorSample2MsaaLayer1");
        expect((resolveColorB2.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(depthMsaaByLayer.get(1), depthResolveTex, (fakeEngine as any)._renderEncoder, 1);

        // Still rejects a mismatched single-sampled GPU source (sampleCount: 1) against requested samples: 2 (normalized 4).
        colorMsaaByLayer.get(1)!.sampleCount = 1;
        depthMsaaByLayer.get(1)!.sampleCount = 1;
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        const wrapperC = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "Sample2C");
        wrapperC._samples = 2;
        wrapperC.disableAutomaticMSAAResolve = true;
        wrapperC.resolveMSAAColors = true;
        wrapperC.resolveMSAADepth = true;
        wrapperC.setTexture(colorTexture, 0, false);
        wrapperA.shareDepth(wrapperC);

        fakeEngine.bindFramebuffer(wrapperC, 0, undefined, undefined, true, 0, 1);
        wrapperC.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();
    });

    it("skips stale shared color and depth resolves when a wrapped array texture is replaced before the second wrapper binds, and resolves once redrawn", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const createdMsaaTextures: ReturnType<typeof createFakeTexture>[] = [];
        (fakeEngine as any)._textureHelper.createMSAATexture = vi.fn((gpuTexture: GPUTexture, format: GPUTextureFormat, samples: number) => {
            const msaa = createFakeTexture(`${gpuTexture.label}_msaa_${createdMsaaTextures.length}`, format, 1, {
                width: gpuTexture.width,
                height: gpuTexture.height,
                sampleCount: WebGPUTextureHelper.GetSample(samples),
            });
            createdMsaaTextures.push(msaa);
            return msaa;
        });
        (fakeEngine as any)._textureHelper.releaseTexture = vi.fn();

        const colorGpu1 = createFakeTexture("wrappedColor1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const colorGpu2 = createFakeTexture("wrappedColor2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const depthGpu1 = createFakeTexture("wrappedDepth1", "r32float", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const depthGpu2 = createFakeTexture("wrappedDepth2", "r32float", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;

        const colorInternal = fakeEngine.wrapWebGPUTexture(colorGpu1, false);
        colorInternal.format = Constants.TEXTUREFORMAT_RGBA;
        colorInternal.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        colorInternal.is2DArray = true;
        colorInternal.depth = 2;

        const depthInternal = fakeEngine.wrapWebGPUTexture(depthGpu1, false);
        depthInternal.format = Constants.TEXTUREFORMAT_DEPTH24_STENCIL8;
        depthInternal.is2DArray = true;
        depthInternal.depth = 2;
        (depthInternal._hardwareTexture as WebGPUHardwareTexture).originalFormat = "depth24plus-stencil8";

        const wrapperA = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "WrappedA");
        wrapperA._samples = 4;
        wrapperA.disableAutomaticMSAAResolve = true;
        wrapperA.resolveMSAAColors = true;
        wrapperA.resolveMSAADepth = true;
        wrapperA.setTexture(colorInternal, 0, false);
        wrapperA.setDepthStencilTexture(depthInternal, false);

        // Frame 1: Wrapper A draws layer 1 against colorGpu1 and depthGpu1, populating cached MSAA slot 1.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        const colorHw = colorInternal._hardwareTexture as WebGPUHardwareTexture;
        const depthHw = depthInternal._hardwareTexture as WebGPUHardwareTexture;
        const cachedColorMsaa1 = colorHw._getExistingMSAATexture(1);
        const cachedDepthMsaa1 = depthHw._getExistingMSAATexture(1);
        expect(cachedColorMsaa1).not.toBeNull();
        expect(cachedDepthMsaa1).not.toBeNull();

        // Replace both wrapped GPUTextures BEFORE Wrapper B binds (e.g. XR compositor rotating swapchain images).
        fakeEngine.updateWrappedWebGPUTexture(colorInternal, colorGpu2);
        fakeEngine.updateWrappedWebGPUTexture(depthInternal, depthGpu2);

        const wrapperB = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "WrappedB");
        wrapperB._samples = 4;
        wrapperB.disableAutomaticMSAAResolve = true;
        wrapperB.resolveMSAAColors = true;
        wrapperB.resolveMSAADepth = true;
        wrapperB.setTexture(colorInternal, 0, false);
        wrapperA.shareDepth(wrapperB);

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        // Wrapper B binds layer 1 (recording colorGpu2/depthGpu2) and resolves without drawing:
        // stale MSAA slot 1 pixels from colorGpu1/depthGpu1 must NOT be resolved onto colorGpu2/depthGpu2.
        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Drawing only layer 0 against colorGpu2/depthGpu2 must NOT re-enable stale slot 1 on Wrapper B.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 0);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Once layer 1 is actually drawn against colorGpu2/depthGpu2, resolving through Wrapper B succeeds.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColor = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColor.resolveTarget as any).textureLabel).toBe("wrappedColor2");
        expect((resolveColor.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(cachedDepthMsaa1, depthGpu2, (fakeEngine as any)._renderEncoder, 1);

        // Rotating back to an earlier GPUTexture handle (colorGpu1/depthGpu1) must also invalidate slot 1 until redrawn,
        // and once Wrapper A redraws layer 1 against colorGpu1/depthGpu1, Wrapper B resolves the new frame cleanly.
        fakeEngine.updateWrappedWebGPUTexture(colorInternal, colorGpu1);
        fakeEngine.updateWrappedWebGPUTexture(depthInternal, depthGpu1);

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();
        wrapperA.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperB, 0, undefined, undefined, true, 0, 1);
        wrapperB.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolveColorFrame3 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColorFrame3.resolveTarget as any).textureLabel).toBe("wrappedColor1");
        expect((resolveColorFrame3.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(cachedDepthMsaa1, depthGpu1, (fakeEngine as any)._renderEncoder, 1);
        expect((fakeEngine as any)._textureHelper.releaseTexture).not.toHaveBeenCalled();
    });

    it("stamps MRT MSAA rendered destinations only when a draw or clear writes enabled attachments, not on bindAttachments() toggles alone", () => {
        RegisterEnginesWebGPUExtensionsEngineMultiRender();
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const createdMsaaTextures: ReturnType<typeof createFakeTexture>[] = [];
        (fakeEngine as any)._textureHelper.createMSAATexture = vi.fn((gpuTexture: GPUTexture, format: GPUTextureFormat, samples: number) => {
            const msaa = createFakeTexture(`${gpuTexture.label}_msaa_${createdMsaaTextures.length}`, format, 1, {
                width: gpuTexture.width,
                height: gpuTexture.height,
                sampleCount: WebGPUTextureHelper.GetSample(samples),
            });
            createdMsaaTextures.push(msaa);
            return msaa;
        });
        (fakeEngine as any)._textureHelper.releaseTexture = vi.fn();
        const pipeline = { label: "mrtPipeline" };
        const indexBuffer = { underlyingResource: { label: "indexBuffer" }, is32Bits: true };
        const fakeRenderPassOps = {
            setViewport: vi.fn(),
            setScissorRect: vi.fn(),
            setStencilReference: vi.fn(),
            setPipeline: vi.fn(),
            setIndexBuffer: vi.fn(),
            setVertexBuffer: vi.fn(),
            setBindGroup: vi.fn(),
            drawIndexed: vi.fn(),
            draw: vi.fn(),
            executeBundles: vi.fn(),
            end: vi.fn(),
        };
        (fakeEngine as any)._renderEncoder.beginRenderPass = vi.fn((descriptor: GPURenderPassDescriptor) => {
            submittedPasses.push(descriptor);
            return { ...fakeRenderPassOps };
        });
        Object.assign(fakeEngine as any, {
            _compatibilityMode: true,
            _colorWriteLocal: true,
            _renderPassCommandRecorderProvider: null,
            _renderPassCommandBatching: null,
            _recordedDrawContext: null,
            _currentEffect: { _pipelineContext: { uniformBuffer: null } },
            _currentDrawContext: {
                setVertexPulling: vi.fn(),
                setIndirectData: vi.fn(),
                isDirty: () => false,
                _invalidateFastBundles: vi.fn(),
                indirectDrawBuffer: null,
                _enableIndirectDrawInCompatMode: false,
                _externalIndirectDrawBuffer: null,
                _externalIndirectDrawByteOffset: 0,
            },
            _currentMaterialContext: {
                useVertexPulling: false,
                updateId: 0,
                isDirty: false,
                forceBindGroupCreation: false,
                hasFloatOrDepthTextures: false,
                textureState: 0,
            },
            _currentVertexBuffers: {},
            _currentOverrideVertexBuffers: null,
            _currentIndexBuffer: indexBuffer,
            _cacheRenderPipeline: {
                ...(fakeEngine as any)._cacheRenderPipeline,
                indexBuffer,
                vertexBuffers: [],
                colorFormats: ["rgba8unorm", "rgba8unorm", "rgba8unorm"],
                setWriteMask: vi.fn(),
                getRenderPipeline: vi.fn(() => pipeline),
            },
            _cacheBindGroups: { getBindGroups: () => [] },
            applyStates: vi.fn(),
            bindUniformBufferBase: vi.fn(),
            _applyRenderPassChanges: vi.fn(),
            _bundleList: new WebGPUBundleList({} as GPUDevice),
            _snapshotRendering: { enabled: false, play: false, record: false, endRenderPass: () => false },
            _clearQuad: {
                setColorFormat: vi.fn(),
                setDepthStencilFormat: vi.fn(),
                setMRTAttachments: vi.fn(),
                clear: vi.fn(() => null),
            },
            _scissorCached: { x: 0, y: 0, z: 0, w: 0 },
            _scissorsCurrent: { x: 0, y: 0, w: 0, h: 0 },
            _scissorEnabled: false,
            _renderPassWidth: 512,
            _renderPassHeight: 512,
            _renderPassIsMain: false,
            _deferClears: false,
            _enableGPUDebugMarkers: false,
            _timestampIndex: 0,
            _reportDrawCall: vi.fn(),
            _endCurrentRenderPass: WebGPUEngine.prototype._endCurrentRenderPass,
        });

        const color0Gpu1 = createFakeTexture("colorMrt0Gpu1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color0Gpu2 = createFakeTexture("colorMrt0Gpu2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color1Gpu1 = createFakeTexture("colorMrt1Gpu1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color1Gpu2 = createFakeTexture("colorMrt1Gpu2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color1Gpu3 = createFakeTexture("colorMrt1Gpu3", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color2Gpu1 = createFakeTexture("colorMrt2Gpu1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;

        const color0 = fakeEngine.wrapWebGPUTexture(color0Gpu1, false);
        const color1 = fakeEngine.wrapWebGPUTexture(color1Gpu1, false);
        const color2 = fakeEngine.wrapWebGPUTexture(color2Gpu1, false);
        for (const tex of [color0, color1, color2]) {
            tex.format = Constants.TEXTUREFORMAT_RGBA;
            tex.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
            tex.is2DArray = true;
            tex.depth = 2;
        }

        const mrtWrapper = new WebGPURenderTargetWrapper(true, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "MrtMidPass");
        mrtWrapper._samples = 4;
        mrtWrapper.disableAutomaticMSAAResolve = true;
        mrtWrapper.resolveMSAAColors = true;
        mrtWrapper.resolveMSAADepth = false;
        mrtWrapper._attachments = [1, 2, 3];
        mrtWrapper._defaultAttachments = [1, 0, 0];
        mrtWrapper.setTextures([color0, color1, color2]);
        mrtWrapper.setLayerAndFaceIndices([0, 1, 0], [0, 0, 0]);

        const createSingleWrapper = (label: string, tex: typeof color0) => {
            const wrapper = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, label);
            wrapper._samples = 4;
            wrapper.disableAutomaticMSAAResolve = true;
            wrapper.resolveMSAAColors = true;
            wrapper.resolveMSAADepth = false;
            wrapper.setTexture(tex, 0, false);
            return wrapper;
        };
        const singleWrapper0 = createSingleWrapper("SingleFromMrt0", color0);
        const singleWrapper1 = createSingleWrapper("SingleFromMrt1", color1);
        const singleWrapper2 = createSingleWrapper("SingleFromMrt2", color2);

        // Populate MSAA slot 1 on frame 1 against color1Gpu1 and give singleWrapper1 prior render history, then replace with color1Gpu2.
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(singleWrapper1, false, null, false, false);
        fakeEngine.unBindFramebuffer(singleWrapper1);
        fakeEngine.updateWrappedWebGPUTexture(color1, color1Gpu2);

        // Negative case 1: open MRT pass with loadOp: Load and toggle attachment 1 on and off with NO draw or clear.
        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine._startRenderTargetRenderPass(mrtWrapper, false, null, false, false);
        fakeEngine.bindAttachments([1, 2, 0]);
        fakeEngine.bindAttachments([1, 0, 0]);
        fakeEngine.unBindFramebuffer(mrtWrapper);

        expect((color0._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(0)).toBeNull();
        expect((color1._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(1)).toBeNull();
        expect((color2._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(0)).toBeNull();

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine.resolveFramebuffer(singleWrapper1);
        expect(submittedPasses).toHaveLength(0);

        // Negative case 2: depth-only draw (colorWrite = false) while attachment 1 is enabled must NOT stamp color slots.
        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine._startRenderTargetRenderPass(mrtWrapper, false, null, false, false);
        fakeEngine.bindAttachments([1, 2, 0]);
        fakeEngine.setColorWrite(false);
        fakeEngine.drawElementsType(0, 0, 3);
        fakeEngine.setColorWrite(true);
        fakeEngine.bindAttachments([1, 0, 0]);
        fakeEngine.unBindFramebuffer(mrtWrapper);

        expect((color1._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(1)).toBeNull();

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine.resolveFramebuffer(singleWrapper1);
        expect(submittedPasses).toHaveLength(0);

        // Positive case 1: enable attachment 1 mid-pass and issue an actual color draw, then toggle attachment 1 back off.
        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine._startRenderTargetRenderPass(mrtWrapper, false, null, false, false);
        fakeEngine.bindAttachments([1, 2, 0]);
        fakeEngine.drawElementsType(0, 0, 3);
        fakeEngine.bindAttachments([1, 0, 0]);
        fakeEngine.unBindFramebuffer(mrtWrapper);

        // Calling bindAttachments with no active render pass must not stamp disabled attachment 2.
        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine.bindAttachments([1, 2, 3]);
        fakeEngine.unBindFramebuffer(mrtWrapper);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine.resolveFramebuffer(singleWrapper1);

        expect(submittedPasses).toHaveLength(1);
        const resolveColor1 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColor1.view as any).textureLabel).toBe("colorMrt1Gpu1_msaa_0");
        expect((resolveColor1.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolveColor1.resolveTarget as any).textureLabel).toBe("colorMrt1Gpu2");
        expect((resolveColor1.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);

        // Attachment 2 was never written during an active pass, so resolving it must still SKIP.
        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper2, 0, undefined, undefined, true, 0, 0);
        fakeEngine.resolveFramebuffer(singleWrapper2);
        expect(submittedPasses).toHaveLength(0);

        // Positive case 2: starting an MRT pass with loadOp: Clear stamps ONLY the attachments cleared at pass start.
        fakeEngine.updateWrappedWebGPUTexture(color0, color0Gpu2);
        fakeEngine.updateWrappedWebGPUTexture(color1, color1Gpu3);

        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine._startRenderTargetRenderPass(mrtWrapper, true, { r: 0, g: 0, b: 0, a: 1 }, false, false);
        fakeEngine.unBindFramebuffer(mrtWrapper);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper0, 0, undefined, undefined, true, 0, 0);
        fakeEngine.resolveFramebuffer(singleWrapper0);
        expect(submittedPasses).toHaveLength(1);
        const resolveColor0 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColor0.resolveTarget as any).textureLabel).toBe("colorMrt0Gpu2");
        expect((resolveColor0.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine.resolveFramebuffer(singleWrapper1);
        expect(submittedPasses).toHaveLength(0);

        // Positive/negative case 3: scissored clear (_clearFullQuad) stamps enabled MRT attachments ONLY when clearing color.
        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine._startRenderTargetRenderPass(mrtWrapper, false, null, false, false);
        fakeEngine.bindAttachments([1, 2, 0]);
        fakeEngine.enableScissor(0, 0, 64, 64);
        fakeEngine.clear(null, false, true, false);
        fakeEngine.disableScissor();
        fakeEngine.unBindFramebuffer(mrtWrapper);

        expect((color1._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(1)).toBeNull();

        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine._startRenderTargetRenderPass(mrtWrapper, false, null, false, false);
        fakeEngine.bindAttachments([1, 2, 0]);
        fakeEngine.enableScissor(0, 0, 64, 64);
        fakeEngine.clear({ r: 0, g: 0, b: 0, a: 1 }, true, false, false);
        fakeEngine.disableScissor();
        fakeEngine.unBindFramebuffer(mrtWrapper);

        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine.resolveFramebuffer(singleWrapper1);
        expect(submittedPasses).toHaveLength(1);
        const resolveColor1Cleared = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolveColor1Cleared.resolveTarget as any).textureLabel).toBe("colorMrt1Gpu3");
        expect((resolveColor1Cleared.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
    });

    it("preserves MRT MSAA resolve eligibility across fast snapshot playback after wrapped destinations rotate", () => {
        RegisterEnginesWebGPUExtensionsEngineMultiRender();
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const createdMsaaTextures: ReturnType<typeof createFakeTexture>[] = [];
        (fakeEngine as any)._textureHelper.createMSAATexture = vi.fn((gpuTexture: GPUTexture, format: GPUTextureFormat, samples: number) => {
            const msaa = createFakeTexture(`${gpuTexture.label}_msaa_${createdMsaaTextures.length}`, format, 1, {
                width: gpuTexture.width,
                height: gpuTexture.height,
                sampleCount: WebGPUTextureHelper.GetSample(samples),
            });
            createdMsaaTextures.push(msaa);
            return msaa;
        });
        (fakeEngine as any)._textureHelper.releaseTexture = vi.fn();

        const pipeline = { label: "snapshotMrtPipeline" };
        const indexBuffer = { underlyingResource: { label: "snapshotIndexBuffer" }, is32Bits: true };
        const recordedBundle = { label: "snapshotMrtBundle" } as unknown as GPURenderBundle;
        const bundleEncoder = {
            setPipeline: vi.fn(),
            setIndexBuffer: vi.fn(),
            setVertexBuffer: vi.fn(),
            setBindGroup: vi.fn(),
            drawIndexed: vi.fn(),
            draw: vi.fn(),
            finish: vi.fn(() => recordedBundle),
        };
        const fakeDevice = {
            createRenderBundleEncoder: vi.fn(() => bundleEncoder),
        } as unknown as GPUDevice;
        const passEncoders: Array<{ executeBundles: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> }> = [];
        (fakeEngine as any)._renderEncoder.beginRenderPass = vi.fn((descriptor: GPURenderPassDescriptor) => {
            submittedPasses.push(descriptor);
            const passEncoder = {
                setViewport: vi.fn(),
                setScissorRect: vi.fn(),
                executeBundles: vi.fn(),
                end: vi.fn(),
            };
            passEncoders.push(passEncoder);
            return passEncoder;
        });

        const bundleList = new WebGPUBundleList(fakeDevice);
        const snapshotRendering = new WebGPUSnapshotRendering(fakeEngine, Constants.SNAPSHOTRENDERING_FAST, bundleList);
        Object.assign(fakeEngine as any, {
            _compatibilityMode: true,
            _colorWriteLocal: true,
            _renderPassCommandRecorderProvider: null,
            _renderPassCommandBatching: null,
            _recordedDrawContext: null,
            _currentEffect: { _pipelineContext: { uniformBuffer: null } },
            _currentDrawContext: {
                setVertexPulling: vi.fn(),
                setIndirectData: vi.fn(),
                isDirty: () => false,
                _invalidateFastBundles: vi.fn(),
                indirectDrawBuffer: null,
                _enableIndirectDrawInCompatMode: false,
                _externalIndirectDrawBuffer: null,
                _externalIndirectDrawByteOffset: 0,
            },
            _currentMaterialContext: {
                useVertexPulling: false,
                updateId: 0,
                isDirty: false,
                forceBindGroupCreation: false,
                hasFloatOrDepthTextures: false,
                textureState: 0,
            },
            _currentVertexBuffers: {},
            _currentOverrideVertexBuffers: null,
            _currentIndexBuffer: indexBuffer,
            _cacheRenderPipeline: {
                ...(fakeEngine as any)._cacheRenderPipeline,
                indexBuffer,
                vertexBuffers: [],
                colorFormats: ["rgba8unorm", "rgba8unorm", "rgba8unorm"],
                setWriteMask: vi.fn(),
                getRenderPipeline: vi.fn(() => pipeline),
            },
            _cacheBindGroups: { getBindGroups: () => [] },
            applyStates: vi.fn(),
            bindUniformBufferBase: vi.fn(),
            _applyRenderPassChanges: vi.fn(),
            _device: fakeDevice,
            _bundleList: bundleList,
            _snapshotRendering: snapshotRendering,
            _enableGPUDebugMarkers: false,
            _timestampIndex: 0,
            _reportDrawCall: vi.fn(),
            _endCurrentRenderPass: WebGPUEngine.prototype._endCurrentRenderPass,
        });

        const color0Gpu1 = createFakeTexture("snapColor0Gpu1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color0Gpu2 = createFakeTexture("snapColor0Gpu2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color1Gpu1 = createFakeTexture("snapColor1Gpu1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color1Gpu2 = createFakeTexture("snapColor1Gpu2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color2Gpu1 = createFakeTexture("snapColor2Gpu1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const color2Gpu2 = createFakeTexture("snapColor2Gpu2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;

        const color0 = fakeEngine.wrapWebGPUTexture(color0Gpu1, false);
        const color1 = fakeEngine.wrapWebGPUTexture(color1Gpu1, false);
        const color2 = fakeEngine.wrapWebGPUTexture(color2Gpu1, false);
        for (const tex of [color0, color1, color2]) {
            tex.format = Constants.TEXTUREFORMAT_RGBA;
            tex.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
            tex.is2DArray = true;
            tex.depth = 2;
        }

        const mrtWrapper = new WebGPURenderTargetWrapper(true, false, { width: 512, height: 512, layers: 2 }, fakeEngine, "MrtFastSnapshot");
        mrtWrapper._samples = 4;
        mrtWrapper.disableAutomaticMSAAResolve = true;
        mrtWrapper.resolveMSAAColors = true;
        mrtWrapper.resolveMSAADepth = false;
        mrtWrapper._attachments = [1, 2, 3];
        mrtWrapper._defaultAttachments = [1, 0, 0];
        mrtWrapper.setTextures([color0, color1, color2]);
        mrtWrapper.setLayerAndFaceIndices([0, 1, 0], [0, 0, 0]);

        const createSingleWrapper = (label: string, tex: typeof color0) => {
            const wrapper = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, label);
            wrapper._samples = 4;
            wrapper.disableAutomaticMSAAResolve = true;
            wrapper.resolveMSAAColors = true;
            wrapper.resolveMSAADepth = false;
            wrapper.setTexture(tex, 0, false);
            return wrapper;
        };
        const singleWrapper0 = createSingleWrapper("SnapSingle0", color0);
        const singleWrapper1 = createSingleWrapper("SnapSingle1", color1);
        const singleWrapper2 = createSingleWrapper("SnapSingle2", color2);

        // Recording frame: attachment 1 starts disabled at pass start, is enabled mid-pass via bindAttachments(), and drawn to.
        // Attachment 2 is only toggled without a color write (and drawn with colorWrite = false), so it must NOT become eligible.
        fakeEngine.snapshotRenderingMode = Constants.SNAPSHOTRENDERING_FAST;
        fakeEngine.snapshotRendering = true;
        expect(snapshotRendering.record).toBe(true);

        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine.bindAttachments([1, 2, 0]);
        fakeEngine.drawElementsType(0, 0, 3);
        fakeEngine.bindAttachments([1, 0, 3]);
        fakeEngine.setColorWrite(false);
        fakeEngine.drawElementsType(0, 0, 3);
        fakeEngine.setColorWrite(true);
        fakeEngine.bindAttachments([1, 0, 0]);
        fakeEngine.unBindFramebuffer(mrtWrapper);
        snapshotRendering.endFrame();

        expect(snapshotRendering.play).toBe(true);
        expect(snapshotRendering.mode).toBe(Constants.SNAPSHOTRENDERING_FAST);

        // Rotate wrapped destinations (e.g. XR compositor swapchain rotation), clearing prior MSAA rendered-destination stamps.
        fakeEngine.updateWrappedWebGPUTexture(color0, color0Gpu2);
        fakeEngine.updateWrappedWebGPUTexture(color1, color1Gpu2);
        fakeEngine.updateWrappedWebGPUTexture(color2, color2Gpu2);
        expect((color0._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(0)).toBeNull();
        expect((color1._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(1)).toBeNull();
        expect((color2._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(0)).toBeNull();

        // Fast snapshot playback frame: bind/unbind MRT pass WITHOUT repeating bindAttachments() or draw calls.
        passEncoders.length = 0;
        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(mrtWrapper);
        fakeEngine.unBindFramebuffer(mrtWrapper);
        snapshotRendering.endFrame();

        expect(submittedPasses).toHaveLength(1);
        expect(passEncoders[0].executeBundles).toHaveBeenCalledExactlyOnceWith([recordedBundle]);

        // Recorded written attachment mask must have stamped rotated destinations for attachments 0 & 1, leaving 2 unstamped.
        expect((color0._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(0)).toBe(color0Gpu2);
        expect((color1._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(1)).toBe(color1Gpu2);
        expect((color2._hardwareTexture as WebGPUHardwareTexture)._getMSAARenderedDestination(0)).toBeNull();

        // Explicit shared resolves on layer 0 work directly even while snapshot playback remains active (no bind pass started).
        submittedPasses.length = 0;
        fakeEngine.resolveFramebuffer(singleWrapper0);
        expect(submittedPasses).toHaveLength(1);
        const resolvedColor0 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolvedColor0.resolveTarget as any).textureLabel).toBe("snapColor0Gpu2");
        expect((resolvedColor0.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);

        // Attachment 2 (never color-written during recording) must still SKIP.
        submittedPasses.length = 0;
        fakeEngine.resolveFramebuffer(singleWrapper2);
        expect(submittedPasses).toHaveLength(0);

        // Explicit shared resolve of attachment 1 (layer 1, enabled mid-pass during recording, rotated before playback) must SUCCEED
        // without drawing through singleWrapper1.
        fakeEngine.snapshotRendering = false;
        submittedPasses.length = 0;
        fakeEngine.bindFramebuffer(singleWrapper1, 0, undefined, undefined, true, 0, 1);
        fakeEngine.resolveFramebuffer(singleWrapper1);

        expect(submittedPasses).toHaveLength(1);
        const resolvedColor1 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolvedColor1.resolveTarget as any).textureLabel).toBe("snapColor1Gpu2");
        expect((resolvedColor1.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
    });

    it("resolves a shared G2 color and depth slot when a wrapper that previously rendered G1 rebinds after another wrapper redraws G2, while skipping before redraw or without rebinding", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const createdMsaaTextures: ReturnType<typeof createFakeTexture>[] = [];
        (fakeEngine as any)._textureHelper.createMSAATexture = vi.fn((gpuTexture: GPUTexture, format: GPUTextureFormat, samples: number) => {
            const msaa = createFakeTexture(`${gpuTexture.label}_msaa_${createdMsaaTextures.length}`, format, 1, {
                width: gpuTexture.width,
                height: gpuTexture.height,
                sampleCount: WebGPUTextureHelper.GetSample(samples),
            });
            createdMsaaTextures.push(msaa);
            return msaa;
        });
        (fakeEngine as any)._textureHelper.releaseTexture = vi.fn();

        const colorGpu1 = createFakeTexture("historyColor1", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const colorGpu2 = createFakeTexture("historyColor2", "rgba8unorm", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const depthGpu1 = createFakeTexture("historyDepth1", "r32float", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;
        const depthGpu2 = createFakeTexture("historyDepth2", "r32float", 2, { width: 512, height: 512, sampleCount: 1 }) as unknown as GPUTexture;

        const colorInternal = fakeEngine.wrapWebGPUTexture(colorGpu1, false);
        colorInternal.format = Constants.TEXTUREFORMAT_RGBA;
        colorInternal.type = Constants.TEXTURETYPE_UNSIGNED_BYTE;
        colorInternal.is2DArray = true;
        colorInternal.depth = 2;

        const depthInternal = fakeEngine.wrapWebGPUTexture(depthGpu1, false);
        depthInternal.format = Constants.TEXTUREFORMAT_DEPTH24_STENCIL8;
        depthInternal.is2DArray = true;
        depthInternal.depth = 2;
        (depthInternal._hardwareTexture as WebGPUHardwareTexture).originalFormat = "depth24plus-stencil8";

        const createSharedWrapper = (label: string, shareDepthFrom?: WebGPURenderTargetWrapper) => {
            const wrapper = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: 2 }, fakeEngine, label);
            wrapper._samples = 4;
            wrapper.disableAutomaticMSAAResolve = true;
            wrapper.resolveMSAAColors = true;
            wrapper.resolveMSAADepth = true;
            wrapper.setTexture(colorInternal, 0, false);
            if (shareDepthFrom) {
                shareDepthFrom.shareDepth(wrapper);
            } else {
                wrapper.setDepthStencilTexture(depthInternal, false);
            }
            return wrapper;
        };

        const wrapperA = createSharedWrapper("HistoryA");
        const wrapperBSkipBeforeRedraw = createSharedWrapper("HistoryBSkipBeforeRedraw", wrapperA);
        const wrapperBNoRebind = createSharedWrapper("HistoryBNoRebind", wrapperA);
        const wrapperBRebindAfterRedraw = createSharedWrapper("HistoryBRebindAfterRedraw", wrapperA);
        const wrapperBUnresolvedNoRebind = createSharedWrapper("HistoryBUnresolvedNoRebind", wrapperA);
        const wrapperBUnresolvedRebindAfterRedraw = createSharedWrapper("HistoryBUnresolvedRebindAfterRedraw", wrapperA);

        // Frame 1: every B wrapper renders layer 1 against G1/D1, building local _lastRendered* (and for the unresolved
        // variants, pending unresolved subresource) history against G1/D1.
        for (const wrapper of [wrapperBSkipBeforeRedraw, wrapperBNoRebind, wrapperBRebindAfterRedraw]) {
            fakeEngine.bindFramebuffer(wrapper, 0, undefined, undefined, true, 0, 1);
            fakeEngine._startRenderTargetRenderPass(wrapper, false, null, false, false);
            fakeEngine.unBindFramebuffer(wrapper);
            wrapper.resolveMSAATextures();
        }
        for (const wrapper of [wrapperBUnresolvedNoRebind, wrapperBUnresolvedRebindAfterRedraw]) {
            fakeEngine.bindFramebuffer(wrapper, 0, undefined, undefined, true, 0, 1);
            fakeEngine._startRenderTargetRenderPass(wrapper, false, null, false, false);
            fakeEngine.unBindFramebuffer(wrapper);
        }

        const cachedDepthMsaa1 = (depthInternal._hardwareTexture as WebGPUHardwareTexture)._getExistingMSAATexture(1);
        expect(cachedDepthMsaa1).not.toBeNull();

        // Swap wrapped color and depth handles to G2/D2.
        fakeEngine.updateWrappedWebGPUTexture(colorInternal, colorGpu2);
        fakeEngine.updateWrappedWebGPUTexture(depthInternal, depthGpu2);

        // Case 1: A has NOT drawn G2/D2 yet. Even after rebinding layer 1, B must SKIP both color and depth resolves.
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperBSkipBeforeRedraw, 0, undefined, undefined, true, 0, 1);
        wrapperBSkipBeforeRedraw.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Wrapper A now draws layer 1 against G2/D2, stamping slot 1 for G2/D2.
        fakeEngine.bindFramebuffer(wrapperA, 0, undefined, undefined, true, 0, 1);
        fakeEngine._startRenderTargetRenderPass(wrapperA, false, null, false, false);
        fakeEngine.unBindFramebuffer(wrapperA);

        // Case 2: B did NOT rebind after the swap to G2/D2 -> must STILL SKIP (both resolved and unresolved G1 history).
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        wrapperBNoRebind.resolveMSAATextures();
        wrapperBUnresolvedNoRebind.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(0);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).not.toHaveBeenCalled();

        // Case 3: B that previously rendered & resolved G1/D1 rebinds layer 1 and resolves -> must SUCCEED on G2/D2.
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperBRebindAfterRedraw, 0, undefined, undefined, true, 0, 1);
        wrapperBRebindAfterRedraw.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolvedColor1 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolvedColor1.resolveTarget as any).textureLabel).toBe("historyColor2");
        expect((resolvedColor1.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(cachedDepthMsaa1, depthGpu2, (fakeEngine as any)._renderEncoder, 1);

        // Case 4: B that previously rendered G1/D1 WITHOUT resolving also succeeds once rebound to layer 1 on G2/D2.
        submittedPasses.length = 0;
        (fakeEngine as any)._textureHelper.resolveMSAADepthTexture.mockClear();

        fakeEngine.bindFramebuffer(wrapperBUnresolvedRebindAfterRedraw, 0, undefined, undefined, true, 0, 1);
        wrapperBUnresolvedRebindAfterRedraw.resolveMSAATextures();

        expect(submittedPasses).toHaveLength(1);
        const resolvedColor2 = Array.from(submittedPasses[0].colorAttachments)[0]!;
        expect((resolvedColor2.resolveTarget as any).textureLabel).toBe("historyColor2");
        expect((resolvedColor2.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(cachedDepthMsaa1, depthGpu2, (fakeEngine as any)._renderEncoder, 1);
    });
});
