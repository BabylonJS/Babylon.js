import { afterEach, describe, expect, it, vi } from "vitest";
import "core/Misc/fileTools";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import * as WebGPUConstants from "core/Engines/WebGPU/webgpuConstants";
import { type IDecodedPixels } from "core/Engines/WebGPU/webgpuTextureHelper";
import { WebGPUClearQuad } from "core/Engines/WebGPU/webgpuClearQuad.pure";

// 1x1 RGBA PNG (colorType = 6) with pixel [200, 100, 50, 0]
const RgbaPngBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 56, 145, 98,
    196, 0, 0, 4, 181, 1, 95, 160, 141, 128, 208, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

// Minimal opaque RGB PNG header (colorType = 2) followed immediately by IDAT (no tRNS chunk)
const OpaqueRgbPngBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222, 0, 0, 0, 0, 73, 68, 65, 84, 0, 0, 0, 0,
]);

// Minimal JPEG header (FF D8 FF E0)
const JpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

interface IMockWebGLOptions {
    pixelBytes?: number[];
    maxTextureSize?: number;
    texImage2DError?: number;
    readPixelsError?: number;
    fbStatus?: number;
}

function createMockWebGLContext(opts: IMockWebGLOptions = {}) {
    const pixelBytes = opts.pixelBytes ?? [238, 51, 0, 0];
    let pendingError = 0;
    const pixelStoreCalls: Array<[number, number]> = [];
    const texImage2DCalls: Array<unknown[]> = [];
    const loseContext = vi.fn();
    const deleteTexture = vi.fn();
    const deleteFramebuffer = vi.fn();

    const gl = {
        NO_ERROR: 0,
        INVALID_OPERATION: 0x0502,
        OUT_OF_MEMORY: 0x0505,
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        NEAREST: 0x2600,
        CLAMP_TO_EDGE: 0x812f,
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        MAX_TEXTURE_SIZE: 0x0d33,
        UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9240,
        UNPACK_FLIP_Y_WEBGL: 0x9241,
        UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
        NONE: 0,
        isContextLost: vi.fn(() => false),
        getError: vi.fn(() => {
            const err = pendingError;
            pendingError = 0;
            return err;
        }),
        createTexture: vi.fn(() => ({ id: "tex" })),
        createFramebuffer: vi.fn(() => ({ id: "fb" })),
        getParameter: vi.fn((p: number) => (p === 0x0d33 ? (opts.maxTextureSize ?? 4096) : 0)),
        bindTexture: vi.fn(),
        texParameteri: vi.fn(),
        bindFramebuffer: vi.fn(),
        framebufferTexture2D: vi.fn(),
        pixelStorei: vi.fn((pname: number, param: number) => {
            pixelStoreCalls.push([pname, param]);
        }),
        texImage2D: vi.fn((...args: unknown[]) => {
            texImage2DCalls.push(args);
            // Only inject the error on the image upload (6-arg overload), not the 1x1 cleanup (9-arg overload).
            if (args.length === 6 && opts.texImage2DError) {
                pendingError = opts.texImage2DError;
            }
        }),
        checkFramebufferStatus: vi.fn(() => opts.fbStatus ?? 0x8cd5),
        readPixels: vi.fn((_x: number, _y: number, _w: number, _h: number, _fmt: number, _type: number, out: Uint8Array) => {
            if (opts.readPixelsError) {
                pendingError = opts.readPixelsError;
                return;
            }
            for (let i = 0; i < out.length; i++) {
                out[i] = pixelBytes[i % pixelBytes.length];
            }
        }),
        deleteTexture,
        deleteFramebuffer,
        getExtension: vi.fn((name: string) => (name === "WEBGL_lose_context" ? { loseContext } : null)),
    };

    return { gl, pixelStoreCalls, texImage2DCalls, loseContext, deleteTexture, deleteFramebuffer };
}

function createFakeBitmap(tag = "bitmap"): ImageBitmap {
    return { width: 1, height: 1, close: vi.fn(), _tag: tag } as unknown as ImageBitmap;
}

function createMinimalEngineForLoadImage(hasBug = true) {
    const engine = Object.create(WebGPUEngine.prototype) as any;
    engine._isDisposed = false;
    engine._initGeneration = 0;
    engine._hasUnpremultipliedImageBitmapBug = hasBug;
    engine._webglUnpacker = null;
    engine._features = { forceBitmapOverHTMLImageElement: true, needsInvertingBitmap: false };
    const fakeBitmap = createFakeBitmap();
    engine.createImageBitmap = vi.fn(async () => fakeBitmap);
    return { engine, fakeBitmap };
}

function installBrowserImageGlobals(options: {
    imageOutcome: "load" | "error";
    imageWidth?: number;
    imageHeight?: number;
    glContext?: ReturnType<typeof createMockWebGLContext>["gl"] | null;
    getContextImpl?: (type: string) => unknown;
}) {
    const createObjectURL = vi.fn(() => "blob:mock-url");
    const revokeObjectURL = vi.fn();
    let imageConstructCount = 0;

    class FakeHTMLImageElement {
        public naturalWidth = options.imageWidth ?? 1;
        public naturalHeight = options.imageHeight ?? 1;
        public width = options.imageWidth ?? 1;
        public height = options.imageHeight ?? 1;
        public onload: (() => void) | null = null;
        public onerror: (() => void) | null = null;
        constructor() {
            imageConstructCount++;
        }
        public set src(_value: string) {
            queueMicrotask(() => {
                if (options.imageOutcome === "load") {
                    this.onload?.();
                } else {
                    this.onerror?.();
                }
            });
        }
    }

    let canvasCreateCount = 0;
    const mockDocument = {
        createElement: vi.fn(() => {
            canvasCreateCount++;
            return {
                width: 0,
                height: 0,
                getContext: vi.fn((type: string) => (options.getContextImpl ? options.getContextImpl(type) : (options.glContext ?? null))),
            };
        }),
        removeEventListener: vi.fn(),
    };

    vi.stubGlobal("HTMLImageElement", FakeHTMLImageElement);
    vi.stubGlobal("Image", FakeHTMLImageElement);
    vi.stubGlobal("document", mockDocument);
    vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectURL);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);

    return {
        createObjectURL,
        revokeObjectURL,
        getImageConstructCount: () => imageConstructCount,
        getCanvasCreateCount: () => canvasCreateCount,
    };
}

describe("WebGPUEngine unpremultiplied alpha-zero image preservation", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it("unpacks RGBA PNGs with alpha=0 via WebGL into IDecodedPixels and uploads exact bytes without copyExternalImageToTexture", async () => {
        const mockGl = createMockWebGLContext({ pixelBytes: [238, 51, 0, 0] });
        const env = installBrowserImageGlobals({ imageOutcome: "load", glContext: mockGl.gl });
        const { engine } = createMinimalEngineForLoadImage(true);

        const loaded = await new Promise<IDecodedPixels>((resolve, reject) => {
            engine._loadTextureImage(
                RgbaPngBytes,
                (img: any) => resolve(img),
                reject,
                null,
                "image/png",
                undefined,
                Constants.TEXTUREFORMAT_RGBA,
                Constants.TEXTURETYPE_UNSIGNED_BYTE
            );
        });

        expect(loaded.width).toBe(1);
        expect(loaded.height).toBe(1);
        expect(loaded.data).toBeInstanceOf(Uint8Array);
        expect(Array.from(new Uint8Array(loaded.data.buffer, loaded.data.byteOffset, loaded.data.byteLength))).toEqual([238, 51, 0, 0]);
        expect(engine.createImageBitmap).not.toHaveBeenCalled();
        expect(env.revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
        expect(mockGl.pixelStoreCalls).toContainEqual([mockGl.gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0]);
        expect(mockGl.pixelStoreCalls).toContainEqual([mockGl.gl.UNPACK_FLIP_Y_WEBGL, 0]);
        // Scratch texture must be shrunk back to 1x1 null in finally.
        const lastTexCall = mockGl.texImage2DCalls[mockGl.texImage2DCalls.length - 1];
        expect(lastTexCall.slice(3, 5)).toEqual([1, 1]);
        expect(lastTexCall[8]).toBeNull();

        // Feed the resulting IDecodedPixels into WebGPUTextureManager.updateTexture and verify raw upload (no copyExternalImageToTexture).
        let uploadedBytes: Uint8Array | null = null;
        const copyExternalSpy = vi.fn();
        const fakeDevice = {
            queue: {
                copyExternalImageToTexture: copyExternalSpy,
                writeTexture: vi.fn((_dest: unknown, data: ArrayBufferView) => {
                    uploadedBytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
                }),
                submit: vi.fn(),
            },
            createCommandEncoder: vi.fn(() => ({
                copyBufferToTexture: vi.fn(),
                finish: vi.fn(() => ({})),
            })),
        };
        const fakeBufferManager = {
            createRawBuffer: vi.fn(() => ({
                getMappedRange: () => new ArrayBuffer(256),
                unmap: vi.fn(),
            })),
            releaseBuffer: vi.fn(),
        };
        const manager = Object.create(WebGPUTextureManager.prototype) as any;
        manager._device = fakeDevice;
        manager._bufferManager = fakeBufferManager;
        manager._enabledExtensions = [];
        manager.updateTexture(loaded, { label: "orm" } as any, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, false, false, 0, 0);

        expect(copyExternalSpy).not.toHaveBeenCalled();
        expect(Array.from(uploadedBytes!)).toEqual([238, 51, 0, 0]);
    });

    it("keeps opaque byte-backed textures on createImageBitmap without blob: URLs, and falls back to createImageBitmap when img-src CSP blocks blob:", async () => {
        const env = installBrowserImageGlobals({ imageOutcome: "error", glContext: null });
        const { engine, fakeBitmap } = createMinimalEngineForLoadImage(true);

        // 1. Opaque JPEG and opaque RGB PNG (no tRNS) skip blob: URL creation entirely.
        const jpegRes = await new Promise<ImageBitmap>((resolve, reject) => {
            engine._loadTextureImage(JpegBytes, resolve, reject, null, "", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(jpegRes).toBe(fakeBitmap);
        expect(env.createObjectURL).not.toHaveBeenCalled();
        expect(env.getImageConstructCount()).toBe(0);

        const rgbPngRes = await new Promise<ImageBitmap>((resolve, reject) => {
            engine._loadTextureImage(OpaqueRgbPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(rgbPngRes).toBe(fakeBitmap);
        expect(env.createObjectURL).not.toHaveBeenCalled();
        expect(env.getImageConstructCount()).toBe(0);

        // 2. RGBA PNG whose blob: URL is rejected by CSP (img.onerror) falls back to createImageBitmap instead of failing.
        const cspFallbackRes = await new Promise<ImageBitmap>((resolve, reject) => {
            engine._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(cspFallbackRes).toBe(fakeBitmap);
        expect(env.createObjectURL).toHaveBeenCalledTimes(1);
        expect(env.revokeObjectURL).toHaveBeenCalledTimes(1);
        expect(engine.createImageBitmap).toHaveBeenCalledTimes(3);
    });

    it("falls back to createImageBitmap when WebGL context is unavailable, texture exceeds MAX_TEXTURE_SIZE, or destination format is unsupported", async () => {
        // Unavailable WebGL context
        installBrowserImageGlobals({ imageOutcome: "load", glContext: null });
        const { engine: engNoGl, fakeBitmap: bmpNoGl } = createMinimalEngineForLoadImage(true);
        const resNoGl = await new Promise<ImageBitmap>((resolve, reject) => {
            engNoGl._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resNoGl).toBe(bmpNoGl);
        expect(engNoGl.createImageBitmap).toHaveBeenCalledTimes(1);

        // Image exceeds MAX_TEXTURE_SIZE
        vi.restoreAllMocks();
        const smallGl = createMockWebGLContext({ maxTextureSize: 512 });
        installBrowserImageGlobals({ imageOutcome: "load", imageWidth: 1024, imageHeight: 1024, glContext: smallGl.gl });
        const { engine: engBig, fakeBitmap: bmpBig } = createMinimalEngineForLoadImage(true);
        const resBig = await new Promise<ImageBitmap>((resolve, reject) => {
            engBig._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resBig).toBe(bmpBig);
        expect(engBig.createImageBitmap).toHaveBeenCalledTimes(1);

        // Unsupported destination format (TEXTUREFORMAT_RED) bypasses WebGL unpack immediately
        vi.restoreAllMocks();
        const envFmt = installBrowserImageGlobals({ imageOutcome: "load", glContext: smallGl.gl });
        const { engine: engRed, fakeBitmap: bmpRed } = createMinimalEngineForLoadImage(true);
        const resRed = await new Promise<ImageBitmap>((resolve, reject) => {
            engRed._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RED, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resRed).toBe(bmpRed);
        expect(envFmt.createObjectURL).not.toHaveBeenCalled();

        // Exception thrown during scratch WebGL context creation falls back to createImageBitmap
        vi.restoreAllMocks();
        installBrowserImageGlobals({
            imageOutcome: "load",
            getContextImpl: () => {
                throw new Error("WebGL context creation blocked");
            },
        });
        const { engine: engThrowCtx, fakeBitmap: bmpThrowCtx } = createMinimalEngineForLoadImage(true);
        const resThrowCtx = await new Promise<ImageBitmap>((resolve, reject) => {
            engThrowCtx._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resThrowCtx).toBe(bmpThrowCtx);
        expect(engThrowCtx.createImageBitmap).toHaveBeenCalledTimes(1);

        // Exception thrown midway through scratch FBO/texture setup cleans up partial resources and falls back to createImageBitmap
        vi.restoreAllMocks();
        const failingSetupGl = createMockWebGLContext();
        failingSetupGl.gl.framebufferTexture2D.mockImplementation(() => {
            throw new Error("framebufferTexture2D failed");
        });
        installBrowserImageGlobals({ imageOutcome: "load", glContext: failingSetupGl.gl });
        const { engine: engThrowSetup, fakeBitmap: bmpThrowSetup } = createMinimalEngineForLoadImage(true);
        const resThrowSetup = await new Promise<ImageBitmap>((resolve, reject) => {
            engThrowSetup._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resThrowSetup).toBe(bmpThrowSetup);
        expect(engThrowSetup.createImageBitmap).toHaveBeenCalledTimes(1);
        expect(failingSetupGl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(failingSetupGl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(failingSetupGl.loseContext).toHaveBeenCalledTimes(1);
        expect(engThrowSetup._webglUnpacker).toBeNull();
    });

    it("rejects unpacked pixels and falls back to createImageBitmap when texImage2D or readPixels sets a GL error without throwing", async () => {
        // Error on texImage2D (framebuffer still reports FRAMEBUFFER_COMPLETE!)
        const texErrGl = createMockWebGLContext({ texImage2DError: 0x0505 });
        installBrowserImageGlobals({ imageOutcome: "load", glContext: texErrGl.gl });
        const { engine: engTexErr, fakeBitmap: bmpTexErr } = createMinimalEngineForLoadImage(true);
        const resTexErr = await new Promise<ImageBitmap>((resolve, reject) => {
            engTexErr._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resTexErr).toBe(bmpTexErr);
        expect(engTexErr.createImageBitmap).toHaveBeenCalledTimes(1);
        expect(texErrGl.gl.readPixels).not.toHaveBeenCalled();

        // Error on readPixels (leaving zeroed Uint8Array!)
        vi.restoreAllMocks();
        const readErrGl = createMockWebGLContext({ readPixelsError: 0x0502 });
        installBrowserImageGlobals({ imageOutcome: "load", glContext: readErrGl.gl });
        const { engine: engReadErr, fakeBitmap: bmpReadErr } = createMinimalEngineForLoadImage(true);
        const resReadErr = await new Promise<ImageBitmap>((resolve, reject) => {
            engReadErr._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        expect(resReadErr).toBe(bmpReadErr);
        expect(engReadErr.createImageBitmap).toHaveBeenCalledTimes(1);
    });

    it("reuses one engine-owned WebGL unpacker across loads/restorations and releases it on engine dispose", async () => {
        const mockGl = createMockWebGLContext({ pixelBytes: [10, 20, 30, 0] });
        const env = installBrowserImageGlobals({ imageOutcome: "load", glContext: mockGl.gl });
        const fakeCanvas = {
            width: 300,
            height: 150,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        } as unknown as HTMLCanvasElement;
        const engine = new WebGPUEngine(fakeCanvas, { doNotHandleContextLost: true }) as any;
        engine._hasUnpremultipliedImageBitmapBug = true;
        engine._features = { ...engine._features, forceBitmapOverHTMLImageElement: true, needsInvertingBitmap: false };

        await new Promise((resolve, reject) => {
            engine._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });
        // Simulate WebGPU texture-manager replacement during device restoration: unpacker is engine-owned and reused.
        const destroyDeferredTextures = vi.fn();
        engine._textureHelper = { destroyDeferredTextures };
        engine._bufferManager = { destroyDeferredBuffers: vi.fn() };
        engine._device = { destroy: vi.fn() };
        await new Promise((resolve, reject) => {
            engine._loadTextureImage(RgbaPngBytes, resolve, reject, null, "image/png", undefined, Constants.TEXTUREFORMAT_RGBA, Constants.TEXTURETYPE_UNSIGNED_BYTE);
        });

        expect(env.getCanvasCreateCount()).toBe(1);

        engine.dispose();
        expect(mockGl.deleteFramebuffer).toHaveBeenCalledTimes(1);
        expect(mockGl.deleteTexture).toHaveBeenCalledTimes(1);
        expect(mockGl.loseContext).toHaveBeenCalledTimes(1);
        expect(destroyDeferredTextures).toHaveBeenCalledTimes(1);

        // Also verify minimal NullEngine disposal fixtures (which only supply _textureHelper.destroyDeferredTextures) do not throw.
        const nullFixture = Object.assign(new NullEngine(), {
            _isWebGPU: true,
            _timestampQuery: { dispose: vi.fn() },
            _mainTexture: null,
            _depthTexture: null,
            _textureHelper: { destroyDeferredTextures: vi.fn() },
            _bufferManager: { destroyDeferredBuffers: vi.fn() },
            _device: { destroy: vi.fn() },
        });
        expect(() => WebGPUEngine.prototype.dispose.call(nullFixture as unknown as WebGPUEngine)).not.toThrow();
        expect(nullFixture._textureHelper.destroyDeferredTextures).toHaveBeenCalledTimes(1);
    });

    it("initializes snapshot state before awaiting the probe and discards stale probe results on device loss", async () => {
        let resolveFirstDeviceLost!: (info: GPUDeviceLostInfo) => void;
        const firstDeviceLost = new Promise<GPUDeviceLostInfo>((resolve) => {
            resolveFirstDeviceLost = resolve;
        });

        let resolveFirstProbeBitmap!: (bmp: ImageBitmap) => void;
        const firstProbeBitmapPromise = new Promise<ImageBitmap>((resolve) => {
            resolveFirstProbeBitmap = resolve;
        });

        const makeMockDevice = (label: string, lostPromise: Promise<GPUDeviceLostInfo>, probeReadbackR: number) => {
            const mappedBuf = new Uint8Array(256);
            mappedBuf[0] = probeReadbackR;
            return {
                label,
                features: new Set<string>(),
                limits: {
                    maxTextureDimension2D: 4096,
                    maxTextureDimension3D: 2048,
                    maxTextureArrayLayers: 256,
                    maxSampledTexturesPerShaderStage: 16,
                    maxUniformBufferBindingSize: 65536,
                    maxStorageBufferBindingSize: 134217728,
                    maxBindGroups: 4,
                    maxVertexBuffers: 8,
                    maxVertexAttributes: 16,
                    maxVertexBufferArrayStride: 2048,
                    maxColorAttachments: 4,
                    minUniformBufferOffsetAlignment: 256,
                    minStorageBufferOffsetAlignment: 256,
                },
                lost: lostPromise,
                addEventListener: vi.fn(),
                destroy: vi.fn(),
                createBuffer: vi.fn(() => ({
                    getMappedRange: () => mappedBuf.buffer,
                    mapAsync: vi.fn(async () => {}),
                    unmap: vi.fn(),
                    destroy: vi.fn(),
                })),
                createTexture: vi.fn(() => ({
                    createView: vi.fn(() => ({})),
                    destroy: vi.fn(),
                })),
                createCommandEncoder: vi.fn(() => ({
                    copyTextureToBuffer: vi.fn(),
                    finish: vi.fn(() => ({})),
                })),
                createBindGroupLayout: vi.fn(() => ({})),
                createPipelineLayout: vi.fn(() => ({})),
                createSampler: vi.fn(() => ({})),
                createShaderModule: vi.fn(() => ({})),
                createRenderPipeline: vi.fn(() => ({
                    getBindGroupLayout: vi.fn(() => ({})),
                })),
                queue: {
                    writeBuffer: vi.fn(),
                    copyExternalImageToTexture: vi.fn(),
                    submit: vi.fn(),
                },
            };
        };

        // First device reports R=0 (buggy), second device reports R=200 (clean).
        const device1 = makeMockDevice("dev1", firstDeviceLost, 0);
        const device2 = makeMockDevice("dev2", new Promise(() => {}), 200);
        let requestDeviceCount = 0;

        vi.stubGlobal("HTMLImageElement", class {});
        vi.stubGlobal("createImageBitmap", vi.fn());
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: device1.limits,
                    info: {},
                    requestDevice: vi.fn(async () => (++requestDeviceCount === 1 ? device1 : device2)),
                })),
            },
        });
        vi.spyOn(WebGPUClearQuad, "LoadShadersAsync").mockResolvedValue(undefined);

        const canvas = {
            width: 300,
            height: 150,
            getContext: vi.fn(() => ({
                configure: vi.fn(),
                getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({})) })),
            })),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        } as unknown as HTMLCanvasElement;

        const engine = new WebGPUEngine(canvas, { doNotHandleContextLost: false });
        vi.spyOn(engine as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
        vi.spyOn(engine as any, "_initializeMainAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "resize").mockImplementation(() => {});
        vi.spyOn(engine, "createDrawContext").mockReturnValue({} as any);
        vi.spyOn(engine, "createMaterialContext").mockReturnValue({} as any);
        vi.spyOn(WebGPUClearQuad.prototype, "whenReadyAsync").mockResolvedValue(undefined);

        let restorePromise: Promise<void> | null = null;
        let restoreError: unknown = null;
        vi.spyOn(engine as any, "_restoreEngineAfterContextLost").mockImplementation((fn: any) => {
            restorePromise = Promise.resolve()
                .then(() => (fn as () => Promise<void>)())
                .catch((err) => {
                    restoreError = err;
                });
        });

        let probeCall = 0;
        vi.spyOn(engine, "createImageBitmap").mockImplementation(() => {
            probeCall++;
            if (probeCall === 1) {
                return firstProbeBitmapPromise;
            }
            return Promise.resolve(createFakeBitmap("probe2"));
        });

        const initPromise = engine.initAsync();

        // Wait until the first probe has started awaiting createImageBitmap.
        await vi.waitFor(() => expect(probeCall).toBe(1));

        // Trigger device loss while the first probe is still suspended.
        // snapshotRenderingMode and all loss-handler dependencies must already be initialized!
        resolveFirstDeviceLost({ reason: "destroyed", message: "lost during probe" } as GPUDeviceLostInfo);

        await vi.waitFor(() => expect(restorePromise).not.toBeNull());
        await restorePromise;
        expect(restoreError).toBeNull();
        expect((engine as any)._device).toBe(device2);
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);

        // Now resolve the stale first probe (which would have returned true for dev1): it must be discarded.
        const staleBmp = createFakeBitmap("probe1");
        resolveFirstProbeBitmap(staleBmp);
        await initPromise;

        expect(staleBmp.close).toHaveBeenCalledTimes(1);
        expect(device1.createTexture).not.toHaveBeenCalled();
        expect((engine as any)._device).toBe(device2);
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);
    });

    it("discards a deferred probe result cleanly when the engine is disposed while awaiting the probe", async () => {
        let resolveProbeBitmap!: (bmp: ImageBitmap) => void;
        const probeBitmapPromise = new Promise<ImageBitmap>((resolve) => {
            resolveProbeBitmap = resolve;
        });

        const mappedBuf = new Uint8Array(256);
        mappedBuf[0] = 0; // Would have flipped the bug flag to true if not discarded.
        const device = {
            label: "devDispose",
            features: new Set<string>(),
            limits: {
                maxTextureDimension2D: 4096,
                maxTextureDimension3D: 2048,
                maxTextureArrayLayers: 256,
                maxSampledTexturesPerShaderStage: 16,
                maxUniformBufferBindingSize: 65536,
                maxStorageBufferBindingSize: 134217728,
                maxBindGroups: 4,
                maxVertexBuffers: 8,
                maxVertexAttributes: 16,
                maxVertexBufferArrayStride: 2048,
                maxColorAttachments: 4,
                minUniformBufferOffsetAlignment: 256,
                minStorageBufferOffsetAlignment: 256,
            },
            lost: new Promise(() => {}),
            addEventListener: vi.fn(),
            destroy: vi.fn(),
            createBuffer: vi.fn(() => ({
                getMappedRange: () => mappedBuf.buffer,
                mapAsync: vi.fn(async () => {}),
                unmap: vi.fn(),
                destroy: vi.fn(),
            })),
            createTexture: vi.fn(() => ({
                createView: vi.fn(() => ({})),
                destroy: vi.fn(),
            })),
            createCommandEncoder: vi.fn(() => ({
                copyTextureToBuffer: vi.fn(),
                finish: vi.fn(() => ({})),
            })),
            createBindGroupLayout: vi.fn(() => ({})),
            createPipelineLayout: vi.fn(() => ({})),
            createSampler: vi.fn(() => ({})),
            createShaderModule: vi.fn(() => ({})),
            createRenderPipeline: vi.fn(() => ({
                getBindGroupLayout: vi.fn(() => ({})),
            })),
            queue: {
                writeBuffer: vi.fn(),
                copyExternalImageToTexture: vi.fn(),
                submit: vi.fn(),
            },
        };

        vi.stubGlobal("HTMLImageElement", class {});
        vi.stubGlobal("createImageBitmap", vi.fn());
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: device.limits,
                    info: {},
                    requestDevice: vi.fn(async () => device),
                })),
            },
        });
        vi.spyOn(WebGPUClearQuad, "LoadShadersAsync").mockResolvedValue(undefined);
        vi.spyOn(WebGPUClearQuad.prototype, "whenReadyAsync").mockResolvedValue(undefined);

        const canvas = {
            width: 300,
            height: 150,
            getContext: vi.fn(() => ({
                configure: vi.fn(),
                getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({})) })),
            })),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        } as unknown as HTMLCanvasElement;

        const engine = new WebGPUEngine(canvas, { doNotHandleContextLost: true });
        vi.spyOn(engine as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
        vi.spyOn(engine as any, "_initializeMainAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "resize").mockImplementation(() => {});
        vi.spyOn(engine, "createDrawContext").mockReturnValue({} as any);
        vi.spyOn(engine, "createMaterialContext").mockReturnValue({} as any);

        let probeStarted = false;
        vi.spyOn(engine, "createImageBitmap").mockImplementation(() => {
            probeStarted = true;
            return probeBitmapPromise;
        });

        const initPromise = engine.initAsync();
        await vi.waitFor(() => expect(probeStarted).toBe(true));

        engine.dispose();
        const lateBmp = createFakeBitmap("lateDisposeProbe");
        resolveProbeBitmap(lateBmp);
        await initPromise;

        expect(lateBmp.close).toHaveBeenCalledTimes(1);
        expect(device.createTexture).not.toHaveBeenCalled();
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);
    });

    it("waits for recovery or rejects when the first acquired device is already lost before snapshot creation", async () => {
        const makeMockDevice = (label: string, lostPromise: Promise<GPUDeviceLostInfo>, probeReadbackR: number) => {
            const mappedBuf = new Uint8Array(256);
            mappedBuf[0] = probeReadbackR;
            return {
                label,
                features: new Set<string>(),
                limits: {
                    maxTextureDimension2D: 4096,
                    maxTextureDimension3D: 2048,
                    maxTextureArrayLayers: 256,
                    maxSampledTexturesPerShaderStage: 16,
                    maxUniformBufferBindingSize: 65536,
                    maxStorageBufferBindingSize: 134217728,
                    maxBindGroups: 4,
                    maxVertexBuffers: 8,
                    maxVertexAttributes: 16,
                    maxVertexBufferArrayStride: 2048,
                    maxColorAttachments: 4,
                    minUniformBufferOffsetAlignment: 256,
                    minStorageBufferOffsetAlignment: 256,
                },
                lost: lostPromise,
                addEventListener: vi.fn(),
                destroy: vi.fn(),
                createBuffer: vi.fn(() => ({
                    getMappedRange: () => mappedBuf.buffer,
                    mapAsync: vi.fn(async () => {}),
                    unmap: vi.fn(),
                    destroy: vi.fn(),
                })),
                createTexture: vi.fn(() => ({
                    createView: vi.fn(() => ({})),
                    destroy: vi.fn(),
                })),
                createCommandEncoder: vi.fn(() => ({
                    copyTextureToBuffer: vi.fn(),
                    finish: vi.fn(() => ({})),
                })),
                createBindGroupLayout: vi.fn(() => ({})),
                createPipelineLayout: vi.fn(() => ({})),
                createSampler: vi.fn(() => ({})),
                createShaderModule: vi.fn(() => ({})),
                createRenderPipeline: vi.fn(() => ({
                    getBindGroupLayout: vi.fn(() => ({})),
                })),
                queue: {
                    writeBuffer: vi.fn(),
                    copyExternalImageToTexture: vi.fn(),
                    submit: vi.fn(),
                },
            };
        };

        const makeCanvas = () =>
            ({
                width: 300,
                height: 150,
                getContext: vi.fn(() => ({
                    configure: vi.fn(),
                    getCurrentTexture: vi.fn(() => ({ createView: vi.fn(() => ({})) })),
                })),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            }) as unknown as HTMLCanvasElement;

        // 1. With context-loss handling enabled, initAsync() waits for restoration and completes on device2.
        const lostDevice1 = makeMockDevice("lostDev1", Promise.resolve({ reason: "destroyed", message: "already lost" } as GPUDeviceLostInfo), 0);
        const healthyDevice2 = makeMockDevice("healthyDev2", new Promise(() => {}), 200);
        let requestCount = 0;

        vi.stubGlobal("HTMLImageElement", class {});
        vi.stubGlobal("createImageBitmap", vi.fn());
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: lostDevice1.limits,
                    info: {},
                    requestDevice: vi.fn(async () => (++requestCount === 1 ? lostDevice1 : healthyDevice2)),
                })),
            },
        });
        vi.spyOn(WebGPUClearQuad, "LoadShadersAsync").mockResolvedValue(undefined);
        vi.spyOn(WebGPUClearQuad.prototype, "whenReadyAsync").mockResolvedValue(undefined);

        const engine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        vi.spyOn(engine as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
        vi.spyOn(engine as any, "_initializeMainAttachments").mockImplementation(() => {});
        vi.spyOn(engine, "resize").mockImplementation(() => {});
        vi.spyOn(engine, "createDrawContext").mockReturnValue({} as any);
        vi.spyOn(engine, "createMaterialContext").mockReturnValue({} as any);
        vi.spyOn(engine, "createImageBitmap").mockResolvedValue(createFakeBitmap("recoveredProbe"));

        let runDeferredRestore!: () => Promise<void>;
        let restoreScheduled = false;
        vi.spyOn(engine as any, "_restoreEngineAfterContextLost").mockImplementation((fn: any) => {
            restoreScheduled = true;
            runDeferredRestore = fn as () => Promise<void>;
        });

        let initSettled = false;
        const initPromise = engine.initAsync().then(() => {
            initSettled = true;
        });

        await vi.waitFor(() => expect(restoreScheduled).toBe(true));
        // Flush microtasks: initAsync() must NOT fulfill before recovery runs!
        await Promise.resolve();
        await Promise.resolve();
        expect(initSettled).toBe(false);
        expect((engine as any)._snapshotRendering).toBeUndefined();

        // Running restoration reads snapshotRenderingMode without throwing and brings up healthyDevice2.
        await runDeferredRestore();
        await initPromise;

        expect(initSettled).toBe(true);
        expect((engine as any)._device).toBe(healthyDevice2);
        expect((engine as any)._snapshotRendering).toBeDefined();
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);
        expect(engine._depthCullingState.depthFunc).toBe(Constants.LEQUAL);

        // 2. With doNotHandleContextLost: true, an already-lost initial device rejects initAsync() instead of fulfilling.
        const lostDeviceNoRecover = makeMockDevice("lostNoRecover", Promise.resolve({ reason: "destroyed", message: "lost" } as GPUDeviceLostInfo), 0);
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: lostDeviceNoRecover.limits,
                    info: {},
                    requestDevice: vi.fn(async () => lostDeviceNoRecover),
                })),
            },
        });
        const engineNoRecover = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: true });
        await expect(engineNoRecover.initAsync()).rejects.toThrow("WebGPU device was lost during initialization.");

        // 3. When recovery itself fails (e.g., adapter unavailable on retry), initAsync() rejects with the failure.
        const lostDeviceFailRecover = makeMockDevice("lostFailRecover", Promise.resolve({ reason: "destroyed", message: "lost" } as GPUDeviceLostInfo), 0);
        let adapterCall = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () =>
                    ++adapterCall === 1
                        ? {
                              features: new Set<string>(),
                              limits: lostDeviceFailRecover.limits,
                              info: {},
                              requestDevice: vi.fn(async () => lostDeviceFailRecover),
                          }
                        : null
                ),
            },
        });
        const engineFailRecover = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        vi.spyOn(engineFailRecover as any, "_restoreEngineAfterContextLost").mockImplementation((fn: any) => {
            void Promise.resolve()
                .then(() => (fn as () => Promise<void>)())
                .catch(() => {});
        });
        await expect(engineFailRecover.initAsync()).rejects.toContain("Could not retrieve a WebGPU adapter");
    });
});
