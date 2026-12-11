import { describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUCacheTextureView } from "core/Engines/WebGPU/webgpuCacheTextureView";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { Constants } from "core/Engines/constants";

function createFakeTexture(label: string, format: GPUTextureFormat) {
    const createView = vi.fn((descriptor: GPUTextureViewDescriptor) => ({
        textureLabel: label,
        descriptor: { ...descriptor },
    }));
    return {
        label,
        format,
        createView,
    };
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

function createLayeredRTWrapper(options?: { samples?: number; disableAutomaticMSAAResolve?: boolean; resolveMSAADepth?: boolean }) {
    const msaaColorByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
    const msaaDepthByLayer = new Map<number, ReturnType<typeof createFakeTexture>>();
    const resolveColorTex = createFakeTexture("resolveColorArray", "rgba8unorm");
    const resolveDepthTex = createFakeTexture("resolveDepthArray", "r32float");

    const getColorMSAA = vi.fn((_samples: number, layer = 0) => {
        let tex = msaaColorByLayer.get(layer);
        if (!tex) {
            tex = createFakeTexture(`msaaColorLayer${layer}`, "rgba8unorm");
            msaaColorByLayer.set(layer, tex);
        }
        return tex;
    });
    const getDepthMSAA = vi.fn((_samples: number, layer = 0) => {
        let tex = msaaDepthByLayer.get(layer);
        if (!tex) {
            tex = createFakeTexture(`msaaDepthLayer${layer}`, "depth24plus-stencil8");
            msaaDepthByLayer.set(layer, tex);
        }
        return tex;
    });

    const rtWrapper: any = {
        label: "xrStereoArray",
        samples: options?.samples ?? 4,
        isMulti: false,
        isCube: false,
        is3D: false,
        is2DArray: true,
        width: 512,
        height: 512,
        disableAutomaticMSAAResolve: options?.disableAutomaticMSAAResolve ?? false,
        resolveMSAAColors: true,
        resolveMSAADepth: options?.resolveMSAADepth ?? false,
        depthReadOnly: false,
        stencilReadOnly: false,
        _depthStencilTextureWithStencil: true,
        _depthStencilTexture: {
            format: Constants.TEXTUREFORMAT_DEPTH24_STENCIL8,
            is3D: false,
            isCube: false,
            is2DArray: true,
            _hardwareTexture: {
                underlyingResource: resolveDepthTex,
                format: "r32float",
                originalFormat: "depth24plus-stencil8",
                getMSAATexture: getDepthMSAA,
            },
        },
        texture: {
            format: Constants.TEXTUREFORMAT_RGBA,
            type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
            generateMipMaps: false,
            _hardwareTexture: {
                underlyingResource: resolveColorTex,
                format: "rgba8unorm",
                originalFormat: "rgba8unorm",
                getMSAATexture: getColorMSAA,
            },
        },
    };

    return { rtWrapper, resolveColorTex, resolveDepthTex, msaaColorByLayer, msaaDepthByLayer, getColorMSAA, getDepthMSAA };
}

describe("WebGPUEngine single-target MSAA on non-zero 2D array layers", () => {
    it("uses distinct per-layer MSAA color and depth resources and baseArrayLayer 0 views across layers 0 and 1", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, msaaColorByLayer, msaaDepthByLayer, getDepthMSAA } = createLayeredRTWrapper({ samples: 4 });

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

        expect((pass0Color.view as any).textureLabel).toBe("msaaColorLayer0");
        expect((pass0Color.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((pass0Color.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);

        expect((pass1Color.view as any).textureLabel).toBe("msaaColorLayer1");
        expect((pass1Color.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((pass1Color.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);

        // Reloading layer 0 uses layer 0's cached MSAA depth/color views, distinct from layer 1's resources.
        expect((submittedPasses[0].depthStencilAttachment!.view as any).textureLabel).toBe("msaaDepthLayer0");
        expect((submittedPasses[1].depthStencilAttachment!.view as any).textureLabel).toBe("msaaDepthLayer1");
        expect((submittedPasses[2].depthStencilAttachment!.view as any).textureLabel).toBe("msaaDepthLayer0");
        expect((submittedPasses[1].depthStencilAttachment!.view as any).descriptor.baseArrayLayer).toBe(0);
        expect(submittedPasses[2].depthStencilAttachment!.view).toBe(submittedPasses[0].depthStencilAttachment!.view);
        expect(pass2Color.view).toBe(pass0Color.view);

        // Per-layer MSAA textures were created once per layer and their views cached.
        expect(msaaColorByLayer.get(0)!.createView).toHaveBeenCalledTimes(1);
        expect(msaaColorByLayer.get(1)!.createView).toHaveBeenCalledTimes(1);
        expect(msaaDepthByLayer.get(0)!.createView).toHaveBeenCalledTimes(1);
        expect(msaaDepthByLayer.get(1)!.createView).toHaveBeenCalledTimes(1);
    });

    it("carries the rendered non-zero array layer through explicit resolveFramebuffer for both color and depth", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper({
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
        fakeEngine.resolveFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(2);
        const resolveColorAttachment = Array.from(submittedPasses[1].colorAttachments)[0]!;
        expect((resolveColorAttachment.view as any).textureLabel).toBe("msaaColorLayer1");
        expect((resolveColorAttachment.view as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolveColorAttachment.resolveTarget as any).textureLabel).toBe("resolveColorArray");
        expect((resolveColorAttachment.resolveTarget as any).descriptor.baseArrayLayer).toBe(1);
        expect(rtWrapper.disableAutomaticMSAAResolve).toBe(true);
        expect(rtWrapper.resolveMSAADepth).toBe(true);

        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledTimes(1);
        expect((fakeEngine as any)._textureHelper.resolveMSAADepthTexture).toHaveBeenCalledWith(msaaDepthByLayer.get(1), resolveDepthTex, (fakeEngine as any)._renderEncoder, 1);
    });

    it("resolves all rendered layers when explicit resolveFramebuffer follows multi-layer draws", () => {
        const { fakeEngine, submittedPasses } = createFakeEngine();
        const { rtWrapper, resolveDepthTex, msaaDepthByLayer } = createLayeredRTWrapper({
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

        fakeEngine.resolveFramebuffer(rtWrapper);

        expect(submittedPasses).toHaveLength(4);
        const resolvePass0 = Array.from(submittedPasses[2].colorAttachments)[0]!;
        const resolvePass1 = Array.from(submittedPasses[3].colorAttachments)[0]!;
        expect((resolvePass0.view as any).textureLabel).toBe("msaaColorLayer0");
        expect((resolvePass0.resolveTarget as any).descriptor.baseArrayLayer).toBe(0);
        expect((resolvePass1.view as any).textureLabel).toBe("msaaColorLayer1");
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

    it("writes resolved MSAA depth into the requested baseArrayLayer while reading layer 0 of the single-layer MSAA depth texture", () => {
        const msaaDepth = createFakeTexture("msaaDepthLayer1", "depth24plus-stencil8");
        const outputDepth = createFakeTexture("outputDepthArray", "r32float");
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
