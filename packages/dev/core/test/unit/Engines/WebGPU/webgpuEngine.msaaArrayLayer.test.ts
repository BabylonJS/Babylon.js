import { describe, expect, it, vi } from "vitest";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { Constants } from "core/Engines/constants";

describe("WebGPUEngine single-target MSAA on non-zero 2D array layers", () => {
    it("uses baseArrayLayer 0 for single-layer MSAA color and depth views when resolving into layer 1", () => {
        const viewCalls: Array<{ texture: unknown; descriptor: GPUTextureViewDescriptor }> = [];
        const msaaColorTex = { label: "msaaColorLayer1" };
        const msaaDepthTex = { label: "msaaDepth", format: "depth24plus-stencil8" };
        const resolveColorTex = { label: "resolveColorArray" };
        const resolveDepthTex = { label: "resolveDepthArray" };

        const fakeEngine: any = Object.create(WebGPUEngine.prototype);
        fakeEngine._rttRenderPassWrapper = {
            depthAttachmentViewDescriptor: {
                dimension: "2d",
                baseArrayLayer: 1,
                arrayLayerCount: 1,
                baseMipLevel: 0,
                mipLevelCount: 1,
            },
            colorAttachmentViewDescriptor: {
                dimension: "2d",
                baseArrayLayer: 1,
                arrayLayerCount: 1,
                baseMipLevel: 0,
                mipLevelCount: 1,
            },
            renderPassDescriptor: null,
            renderPass: null,
        };
        fakeEngine._cacheTextureViews = {
            getView: vi.fn((texture: unknown, descriptor: GPUTextureViewDescriptor) => {
                viewCalls.push({ texture, descriptor: { ...descriptor } });
                return { texture, descriptor };
            }),
        };
        fakeEngine._cacheRenderPipeline = {
            setColorFormat: vi.fn(),
            setDepthStencilFormat: vi.fn(),
            setMRT: vi.fn(),
            setMRTAttachments: vi.fn(),
            setStencilEnabled: vi.fn(),
        };
        fakeEngine._depthCullingState = { depthTest: true, depthFunc: Constants.LEQUAL };
        fakeEngine._stencilState = { stencilTest: false };
        fakeEngine._renderEncoder = {
            beginRenderPass: vi.fn(() => ({
                setViewport: vi.fn(),
                setScissorRect: vi.fn(),
            })),
        };
        fakeEngine._viewportCached = { x: 0, y: 0, z: 512, w: 512 };
        fakeEngine._setDepthTextureFormat = vi.fn();
        fakeEngine._setColorFormat = vi.fn();
        fakeEngine._timestampQuery = { startPass: vi.fn() };
        fakeEngine._setRenderTargetPassExtent = vi.fn();
        fakeEngine._resetRenderPassStates = vi.fn();
        fakeEngine._currentRenderPass = null;
        fakeEngine._currentRenderTarget = null;
        fakeEngine._internalFrameCounter = 0;
        fakeEngine._frameId = 1;
        fakeEngine.useReverseDepthBuffer = false;
        fakeEngine._clearDepthValue = 1;
        fakeEngine._clearStencilValue = 0;

        const rtWrapper: any = {
            label: "xrRightEye",
            samples: 4,
            isMulti: false,
            is3D: false,
            width: 512,
            height: 512,
            disableAutomaticMSAAResolve: false,
            resolveMSAAColors: true,
            depthReadOnly: false,
            stencilReadOnly: false,
            _depthStencilTextureWithStencil: true,
            _depthStencilTexture: {
                _hardwareTexture: {
                    underlyingResource: resolveDepthTex,
                    format: "depth24plus-stencil8",
                    getMSAATexture: vi.fn(() => msaaDepthTex),
                },
            },
            texture: {
                format: Constants.TEXTUREFORMAT_RGBA,
                type: Constants.TEXTURETYPE_UNSIGNED_BYTE,
                _hardwareTexture: {
                    underlyingResource: resolveColorTex,
                    format: "rgba8unorm",
                    getMSAATexture: vi.fn(() => msaaColorTex),
                },
            },
        };

        (fakeEngine as WebGPUEngine)["_startRenderTargetRenderPass"](rtWrapper, false, null, false, false);

        const msaaDepthCall = viewCalls.find((c) => c.texture === msaaDepthTex);
        const msaaColorCall = viewCalls.find((c) => c.texture === msaaColorTex);
        const resolveColorCall = viewCalls.find((c) => c.texture === resolveColorTex);

        expect(msaaDepthCall?.descriptor.baseArrayLayer).toBe(0);
        expect(msaaColorCall?.descriptor.baseArrayLayer).toBe(0);
        expect(resolveColorCall?.descriptor.baseArrayLayer).toBe(1);
    });
});
