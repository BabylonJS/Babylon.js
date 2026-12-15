import { describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUCacheTextureView } from "core/Engines/WebGPU/webgpuCacheTextureView";
import { WebGPURenderTargetWrapper } from "core/Engines/WebGPU/webgpuRenderTargetWrapper";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { Constants } from "core/Engines/constants";

function createFakeTexture(label: string, format: GPUTextureFormat, depthOrArrayLayers = 1) {
    const createView = vi.fn((descriptor: GPUTextureViewDescriptor) => ({
        textureLabel: label,
        descriptor: { ...descriptor },
    }));
    return {
        label,
        format,
        depthOrArrayLayers,
        createView,
    };
}

function createFakeInternalColorTexture(label: string, layers = 2) {
    const msaaByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
    const resolveTex = createFakeTexture(`${label}Resolve`, "rgba8unorm", layers);
    const getMSAA = vi.fn((_samples: number, layer = 0) => {
        let tex = msaaByLayer.get(layer);
        if (!tex) {
            tex = createFakeTexture(`${label}MsaaLayer${layer}`, "rgba8unorm", 1);
            msaaByLayer.set(layer, tex);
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
        },
    };
    return { internalTexture, resolveTex, msaaByLayer, getMSAA };
}

function createFakeInternalDepthTexture(label: string, layers = 2) {
    const msaaByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
    const resolveTex = createFakeTexture(`${label}Resolve`, "r32float", layers);
    const getMSAA = vi.fn((_samples: number, layer = 0) => {
        let tex = msaaByLayer.get(layer);
        if (!tex) {
            tex = createFakeTexture(`${label}MsaaLayer${layer}`, "depth24plus-stencil8", 1);
            msaaByLayer.set(layer, tex);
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
        colorAttachmentGPUTextures: [],
        depthTextureFormat: undefined,
        renderPassDescriptor: null,
    };
    fakeEngine._isResolvingMSAAFramebuffer = false;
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
    }
) {
    const colorLayers = options?.colorLayers ?? 2;
    const depthLayers = options?.depthLayers ?? 2;
    const color = createFakeInternalColorTexture("colorA", colorLayers);
    const depth = createFakeInternalDepthTexture("depthA", depthLayers);

    const rtWrapper = new WebGPURenderTargetWrapper(false, false, { width: 512, height: 512, layers: colorLayers }, engine, "xrStereoArray");
    rtWrapper._samples = options?.samples ?? 4;
    rtWrapper.disableAutomaticMSAAResolve = options?.disableAutomaticMSAAResolve ?? false;
    rtWrapper.resolveMSAAColors = options?.resolveMSAAColors ?? true;
    rtWrapper.resolveMSAADepth = options?.resolveMSAADepth ?? false;
    rtWrapper.setTexture(color.internalTexture, 0, false);
    rtWrapper.setDepthStencilTexture(depth.internalTexture, false);

    return {
        rtWrapper,
        colorTexture: color.internalTexture,
        depthTexture: depth.internalTexture,
        resolveColorTex: color.resolveTex,
        resolveDepthTex: depth.resolveTex,
        msaaColorByLayer: color.msaaByLayer,
        msaaDepthByLayer: depth.msaaByLayer,
        getColorMSAA: color.getMSAA,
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
});
