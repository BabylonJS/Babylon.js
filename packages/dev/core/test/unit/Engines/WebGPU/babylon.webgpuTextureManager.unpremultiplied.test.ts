import { afterEach, describe, expect, it, vi } from "vitest";
import "core/Misc/fileTools";
import { FileToolsOptions } from "core/Misc/fileTools.pure";
import { FilesInputStore } from "core/Misc/filesInputStore";
import "core/Buffers/buffer.align";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { ShaderStore } from "core/Engines/shaderStore";
import { type GlslangOptions, WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import * as WebGPUConstants from "core/Engines/WebGPU/webgpuConstants";
import { type IDecodedPixels } from "core/Engines/WebGPU/webgpuTextureHelper";
import { WebGPUClearQuad } from "core/Engines/WebGPU/webgpuClearQuad.pure";
import { type TwgslOptions, WebGPUTintWASM } from "core/Engines/WebGPU/webgpuTintWASM";
import { DrawWrapper } from "core/Materials/drawWrapper";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Mesh } from "core/Meshes/mesh";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";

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
    vi.stubGlobal("WebGLRenderingContext", function FakeWebGLRenderingContext() {});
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

    it("decodes transparent PNGs without a DOM image in a WebGPU-only host even when the alpha probe detects loss", async () => {
        const env = installBrowserImageGlobals({ imageOutcome: "load" });
        vi.stubGlobal("WebGLRenderingContext", undefined);
        vi.stubGlobal("WebGL2RenderingContext", undefined);
        const { engine, fakeBitmap } = createMinimalEngineForLoadImage(true);
        const image = await new Promise<ImageBitmap>((resolve, reject) => {
            engine._loadTextureImage(
                new Blob([RgbaPngBytes], { type: "image/png" }),
                resolve,
                (message: string, error: unknown) => reject(error ?? new Error(message)),
                null,
                "image/png"
            );
        });

        expect(image).toBe(fakeBitmap);
        expect(engine.createImageBitmap).toHaveBeenCalledTimes(1);
        expect(env.getImageConstructCount()).toBe(0);
        expect(env.createObjectURL).not.toHaveBeenCalled();
    });

    it("unpacks RGBA PNGs with alpha=0 via WebGL into IDecodedPixels and uploads exact bytes without copyExternalImageToTexture", async () => {
        const mockGl = createMockWebGLContext({ pixelBytes: [238, 51, 0, 0] });
        const env = installBrowserImageGlobals({ imageOutcome: "load", glContext: mockGl.gl });
        const { engine } = createMinimalEngineForLoadImage(true);
        const callOrder: string[] = [];
        const origTexImage2D = mockGl.gl.texImage2D;
        mockGl.gl.texImage2D = vi.fn((...args: unknown[]) => {
            if (args.length === 6) {
                callOrder.push("texImage2D");
            }
            return origTexImage2D(...args);
        });
        env.revokeObjectURL.mockImplementation(() => {
            callOrder.push("revokeObjectURL");
        });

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
        // Blob URL must remain valid through WebGL texImage2D upload and only be revoked afterward.
        expect(callOrder).toEqual(["texImage2D", "revokeObjectURL"]);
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
        manager._engine = engine;
        manager._device = fakeDevice;
        manager._bufferManager = fakeBufferManager;
        manager._enabledExtensions = [];
        manager._deferredReleaseTextures = [];
        manager.updateTexture(loaded, { label: "orm" } as any, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, false, false, 0, 0);

        expect(copyExternalSpy).not.toHaveBeenCalled();
        expect(Array.from(uploadedBytes!)).toEqual([238, 51, 0, 0]);
    });

    it("preserves alpha-zero RGB for byte-backed textures loaded through createTexture without an explicit format", async () => {
        const mockGl = createMockWebGLContext({ pixelBytes: [238, 51, 0, 0] });
        installBrowserImageGlobals({ imageOutcome: "load", glContext: mockGl.gl });

        const fakeCanvas = {
            width: 300,
            height: 150,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        } as unknown as HTMLCanvasElement;
        const engine = new WebGPUEngine(fakeCanvas, { doNotHandleContextLost: true }) as any;
        engine._hasUnpremultipliedImageBitmapBug = true;
        engine._features = { ...engine._features, forceBitmapOverHTMLImageElement: true, needsInvertingBitmap: false };
        engine._caps = { ...engine._caps, maxTextureSize: 4096 };
        engine.createImageBitmap = vi.fn(async () => createFakeBitmap("should-not-be-used"));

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
        manager._engine = engine;
        manager._device = fakeDevice;
        manager._bufferManager = fakeBufferManager;
        manager._enabledExtensions = [];
        manager._deferredReleaseTextures = [];
        manager.createTexture = vi.fn(() => ({ label: "orm" }));
        manager.createGPUTextureForInternalTexture = vi.fn((tex: any) => {
            const wrapper = {
                format: WebGPUConstants.TextureFormat.RGBA8Unorm,
                underlyingResource: { label: "orm" },
                set: vi.fn(),
                reset: vi.fn(),
                release: vi.fn(),
            };
            tex._hardwareTexture = wrapper;
            return wrapper;
        });
        manager.releaseHardwareTexture = vi.fn();
        engine._textureHelper = manager;
        engine._uploadEncoder = { copyBufferToTexture: vi.fn() };
        engine._prepareWorkingCanvas = vi.fn();
        engine.updateTextureSamplingMode = vi.fn();
        engine._internalTexturesCache = [];

        await new Promise<void>((resolve, reject) => {
            // Omit `format` (defaults to null, matching glTF embedded textures) and supply encoded RGBA PNG bytes.
            engine.createTexture(
                "data:orm",
                true,
                false,
                null,
                Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
                () => resolve(),
                (msg: string, err: unknown) => reject(err ?? new Error(msg)),
                RgbaPngBytes,
                undefined,
                null,
                undefined,
                undefined,
                undefined,
                "image/png"
            );
        });

        expect(engine.createImageBitmap).not.toHaveBeenCalled();
        expect(copyExternalSpy).not.toHaveBeenCalled();
        expect(Array.from(uploadedBytes!)).toEqual([238, 51, 0, 0]);
        engine.dispose();
    });

    it("applies shared PreprocessUrl resolution before LoadFile so rewritten file: URLs load from FilesInputStore", async () => {
        const mockGl = createMockWebGLContext({ pixelBytes: [238, 51, 0, 0] });
        installBrowserImageGlobals({ imageOutcome: "load", glContext: mockGl.gl });
        class FakeFileReader {
            public onload: ((ev: { target: { result: ArrayBuffer } }) => void) | null = null;
            public onerror: ((ev: unknown) => void) | null = null;
            public readAsArrayBuffer(blob: Blob): void {
                void blob.arrayBuffer().then((buf) => {
                    this.onload?.({ target: { result: buf } });
                });
            }
        }
        vi.stubGlobal("FileReader", FakeFileReader);
        const { engine } = createMinimalEngineForLoadImage(true);

        const prevPreprocess = FileToolsOptions.PreprocessUrl;
        const localFile = new File([RgbaPngBytes], "rewritten-orm.png", { type: "image/png" });
        FilesInputStore.FilesToLoad["rewritten-orm.png"] = localFile;
        FileToolsOptions.PreprocessUrl = (url: string) => (url === "https://virtual.invalid/orm.png" ? "file:rewritten-orm.png" : prevPreprocess(url));
        try {
            const loaded = await new Promise<IDecodedPixels>((resolve, reject) => {
                engine._loadTextureImage(
                    "https://virtual.invalid/orm.png",
                    (img: any) => resolve(img),
                    (msg: string, err: unknown) => reject(err ?? new Error(msg)),
                    null,
                    "image/png",
                    undefined,
                    Constants.TEXTUREFORMAT_RGBA,
                    Constants.TEXTURETYPE_UNSIGNED_BYTE
                );
            });

            expect(loaded.width).toBe(1);
            expect(loaded.height).toBe(1);
            expect(Array.from(new Uint8Array(loaded.data.buffer, loaded.data.byteOffset, loaded.data.byteLength))).toEqual([238, 51, 0, 0]);
        } finally {
            FileToolsOptions.PreprocessUrl = prevPreprocess;
            delete FilesInputStore.FilesToLoad["rewritten-orm.png"];
        }
    });

    it("bounds bytes read when classifying Blobs by reading only header and chunk-header slices", async () => {
        const makePngWithChunk = (colorType: number, extraChunks: Array<{ type: string; length: number }>, endChunk: "IDAT" | "IEND" | null) => {
            const chunks = [{ type: "IHDR", length: 13 }, ...extraChunks, ...(endChunk ? [{ type: endChunk, length: 0 }] : [])];
            const totalSize = 8 + chunks.reduce((sum, c) => sum + 12 + c.length, 0);
            const buf = new Uint8Array(totalSize);
            // PNG signature
            buf.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
            const view = new DataView(buf.buffer);
            let offset = 8;
            for (const c of chunks) {
                view.setUint32(offset, c.length, false);
                for (let i = 0; i < 4; i++) {
                    buf[offset + 4 + i] = c.type.charCodeAt(i);
                }
                if (c.type === "IHDR") {
                    view.setUint32(offset + 8, 1, false);
                    view.setUint32(offset + 12, 1, false);
                    buf[offset + 16] = 8;
                    buf[offset + 17] = colorType;
                }
                offset += 12 + c.length;
            }
            return buf;
        };

        const spyOnBlob = (bytes: Uint8Array<ArrayBuffer>) => {
            const blob = new Blob([bytes], { type: "image/png" });
            const arrayBufferSpy = vi.spyOn(blob, "arrayBuffer");
            let totalSlicedBytes = 0;
            const origSlice = blob.slice;
            vi.spyOn(blob, "slice").mockImplementation((start?: number, end?: number, contentType?: string) => {
                const sliced = origSlice.call(blob, start, end, contentType);
                totalSlicedBytes += sliced.size;
                return sliced;
            });
            return { blob, arrayBufferSpy, getTotalSlicedBytes: () => totalSlicedBytes };
        };

        // 1. Large opaque RGB PNG with a 100 KB tEXt metadata chunk before IDAT: skips payload, returns false.
        const opaqueLarge = spyOnBlob(makePngWithChunk(2, [{ type: "tEXt", length: 100_000 }], "IDAT"));
        expect(await (WebGPUEngine as any)._BlobMayHaveZeroAlphaAsync(opaqueLarge.blob)).toBe(false);
        expect(opaqueLarge.arrayBufferSpy).not.toHaveBeenCalled();
        expect(opaqueLarge.getTotalSlicedBytes()).toBeLessThan(128);

        // 2. Large palette PNG with a 100 KB tEXt chunk followed by tRNS: detects tRNS without copying payload.
        const trnsLarge = spyOnBlob(
            makePngWithChunk(
                3,
                [
                    { type: "tEXt", length: 100_000 },
                    { type: "tRNS", length: 4 },
                ],
                "IDAT"
            )
        );
        expect(await (WebGPUEngine as any)._BlobMayHaveZeroAlphaAsync(trnsLarge.blob)).toBe(true);
        expect(trnsLarge.arrayBufferSpy).not.toHaveBeenCalled();
        expect(trnsLarge.getTotalSlicedBytes()).toBeLessThan(128);

        // 3. Inconclusive scan (>64 ancillary chunks before IDAT): conservatively returns true.
        const manyChunks = Array.from({ length: 70 }, () => ({ type: "tEXt", length: 0 }));
        const inconclusive = spyOnBlob(makePngWithChunk(2, manyChunks, "IDAT"));
        expect(await (WebGPUEngine as any)._BlobMayHaveZeroAlphaAsync(inconclusive.blob)).toBe(true);
        expect(inconclusive.arrayBufferSpy).not.toHaveBeenCalled();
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
                    owner: label,
                    getMappedRange: () => mappedBuf.buffer,
                    mapAsync: vi.fn(async () => {}),
                    unmap: vi.fn(),
                    destroy: vi.fn(),
                })),
                createTexture: vi.fn(() => ({
                    owner: label,
                    createView: vi.fn(() => ({ owner: label })),
                    destroy: vi.fn(),
                })),
                createCommandEncoder: vi.fn(() => ({
                    copyTextureToBuffer: vi.fn(),
                    beginRenderPass: vi.fn(() => {
                        const assertOwner = (resource: any, kind: string) => {
                            if (!resource || resource.owner !== label) {
                                throw new Error(`WebGPU device mismatch on ${label}: ${kind} belongs to ${resource?.owner ?? "unknown"}`);
                            }
                        };
                        return {
                            owner: label,
                            setPipeline: vi.fn((pipeline: any) => assertOwner(pipeline, "pipeline")),
                            setVertexBuffer: vi.fn((_slot: number, buffer: any) => assertOwner(buffer, "vertexBuffer")),
                            setIndexBuffer: vi.fn((buffer: any) => assertOwner(buffer, "indexBuffer")),
                            setBindGroup: vi.fn((_slot: number, bindGroup: any) => assertOwner(bindGroup, "bindGroup")),
                            setViewport: vi.fn(),
                            setScissorRect: vi.fn(),
                            setStencilReference: vi.fn(),
                            setBlendConstant: vi.fn(),
                            draw: vi.fn(),
                            drawIndexed: vi.fn(),
                            end: vi.fn(),
                        };
                    }),
                    finish: vi.fn(() => ({ owner: label })),
                })),
                createBindGroupLayout: vi.fn(() => ({ owner: label })),
                createBindGroup: vi.fn((desc: any) => {
                    for (const entry of desc?.entries ?? []) {
                        const buf = entry?.resource?.buffer;
                        if (buf && buf.owner !== label) {
                            throw new Error(`WebGPU device mismatch on ${label}: bindGroup buffer belongs to ${buf.owner ?? "unknown"}`);
                        }
                    }
                    return { owner: label, desc };
                }),
                createPipelineLayout: vi.fn(() => ({ owner: label })),
                createSampler: vi.fn(() => ({ owner: label })),
                createShaderModule: vi.fn(() => ({
                    owner: label,
                    getCompilationInfo: vi.fn(async () => ({ messages: [] })),
                })),
                createRenderPipeline: vi.fn((desc: any) => ({
                    owner: label,
                    desc,
                    getBindGroupLayout: vi.fn(() => ({ owner: label })),
                })),
                createRenderBundleEncoder: vi.fn(() => ({
                    owner: label,
                    setPipeline: vi.fn(),
                    setBindGroup: vi.fn(),
                    draw: vi.fn(),
                    finish: vi.fn(() => ({ owner: label })),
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
        vi.spyOn(engine as any, "_rebuildGraphicsResources").mockImplementation(() => {});

        let restoredCount = 0;
        engine.onContextRestoredObservable.add(() => {
            restoredCount++;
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
        // Startup loss retries directly onto device2 without premature context restoration.
        resolveFirstDeviceLost({ reason: "destroyed", message: "lost during probe" } as GPUDeviceLostInfo);

        await initPromise;
        expect(restoredCount).toBe(0);
        expect((engine as any)._device).toBe(device2);
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);

        // Verify the replacement clear quad was recreated on device2 with device2-owned shader modules and buffers (none from device1).
        const clearQuad = (engine as any)._clearQuad;
        const clearEffect = clearQuad._effect;
        const clearPipelineContext = clearEffect._pipelineContext;
        expect(clearPipelineContext.stages.vertexStage.module.owner).toBe("dev2");
        expect(clearPipelineContext.stages.fragmentStage.module.owner).toBe("dev2");
        expect(clearPipelineContext.uniformBuffer.getBuffer().underlyingResource.owner).toBe("dev2");
        clearQuad.setColorFormat("bgra8unorm");
        const setPipelineSpy = vi.fn();
        device2.createRenderBundleEncoder.mockReturnValueOnce({
            owner: "dev2",
            setPipeline: setPipelineSpy,
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            finish: vi.fn(() => ({ owner: "dev2" })),
        });
        clearQuad.clear(null, { r: 0, g: 0, b: 0, a: 1 }, false, false, 1);
        expect(setPipelineSpy).toHaveBeenCalledTimes(1);
        const clearPipeline = setPipelineSpy.mock.calls[0][0];
        expect(clearPipeline.owner).toBe("dev2");
        expect(clearPipeline.desc.vertex.module.owner).toBe("dev2");
        expect(clearPipeline.desc.fragment.module.owner).toBe("dev2");
        expect(device2.createBindGroup).toHaveBeenCalled();
        const uboBindGroupCall = device2.createBindGroup.mock.calls.find((call: any[]) => call[0].entries?.length === 2);
        expect(uboBindGroupCall).toBeDefined();
        expect(uboBindGroupCall![0].entries[0].resource.buffer.owner).toBe("dev2");
        expect(uboBindGroupCall![0].entries[1].resource.buffer.owner).toBe("dev2");

        // Now resolve the stale first probe (which would have returned true for dev1): it must be discarded.
        const staleBmp = createFakeBitmap("probe1");
        resolveFirstProbeBitmap(staleBmp);
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(staleBmp.close).toHaveBeenCalledTimes(1);
        expect(device1.createTexture).not.toHaveBeenCalled();
        expect((engine as any)._device).toBe(device2);
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);
        engine.dispose();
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
            createShaderModule: vi.fn(() => ({
                getCompilationInfo: vi.fn(async () => ({ messages: [] })),
            })),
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
                    owner: label,
                    getMappedRange: () => mappedBuf.buffer,
                    mapAsync: vi.fn(async () => {}),
                    unmap: vi.fn(),
                    destroy: vi.fn(),
                })),
                createTexture: vi.fn(() => ({
                    owner: label,
                    createView: vi.fn(() => ({ owner: label })),
                    destroy: vi.fn(),
                })),
                createCommandEncoder: vi.fn(() => ({
                    copyTextureToBuffer: vi.fn(),
                    beginRenderPass: vi.fn(() => {
                        const assertOwner = (resource: any, kind: string) => {
                            if (!resource || resource.owner !== label) {
                                throw new Error(`WebGPU device mismatch on ${label}: ${kind} belongs to ${resource?.owner ?? "unknown"}`);
                            }
                        };
                        return {
                            owner: label,
                            setPipeline: vi.fn((pipeline: any) => assertOwner(pipeline, "pipeline")),
                            setVertexBuffer: vi.fn((_slot: number, buffer: any) => assertOwner(buffer, "vertexBuffer")),
                            setIndexBuffer: vi.fn((buffer: any) => assertOwner(buffer, "indexBuffer")),
                            setBindGroup: vi.fn((_slot: number, bindGroup: any) => assertOwner(bindGroup, "bindGroup")),
                            setViewport: vi.fn(),
                            setScissorRect: vi.fn(),
                            setStencilReference: vi.fn(),
                            setBlendConstant: vi.fn(),
                            draw: vi.fn(),
                            drawIndexed: vi.fn(),
                            end: vi.fn(),
                        };
                    }),
                    finish: vi.fn(() => ({ owner: label })),
                })),
                createBindGroupLayout: vi.fn(() => ({ owner: label })),
                createBindGroup: vi.fn((desc: any) => {
                    for (const entry of desc?.entries ?? []) {
                        const buf = entry?.resource?.buffer;
                        if (buf && buf.owner !== label) {
                            throw new Error(`WebGPU device mismatch on ${label}: bindGroup buffer belongs to ${buf.owner ?? "unknown"}`);
                        }
                    }
                    return { owner: label, desc };
                }),
                createPipelineLayout: vi.fn(() => ({ owner: label })),
                createSampler: vi.fn(() => ({ owner: label })),
                createShaderModule: vi.fn(() => ({
                    owner: label,
                    getCompilationInfo: vi.fn(async () => ({ messages: [] })),
                })),
                createRenderPipeline: vi.fn((desc: any) => ({
                    owner: label,
                    desc,
                    getBindGroupLayout: vi.fn(() => ({ owner: label })),
                })),
                createRenderBundleEncoder: vi.fn(() => ({
                    owner: label,
                    setPipeline: vi.fn(),
                    setBindGroup: vi.fn(),
                    draw: vi.fn(),
                    finish: vi.fn(() => ({ owner: label })),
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

        const stubEngineHooks = (eng: WebGPUEngine) => {
            vi.spyOn(eng as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
            vi.spyOn(eng as any, "_initializeMainAttachments").mockImplementation(() => {});
            vi.spyOn(eng, "resize").mockImplementation(() => {});
            vi.spyOn(eng, "createDrawContext").mockReturnValue({} as any);
            vi.spyOn(eng, "createMaterialContext").mockReturnValue({} as any);
            vi.spyOn(eng, "createImageBitmap").mockResolvedValue(createFakeBitmap("recoveredProbe"));
            return vi.spyOn(eng as any, "_rebuildGraphicsResources").mockImplementation(() => {});
        };

        // 1. With real unmocked _restoreEngineAfterContextLost, an already-lost initial device waits for recovery onto device2.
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
        const rebuildSpy = stubEngineHooks(engine);
        let restoredCount = 0;
        engine.onContextRestoredObservable.add(() => {
            restoredCount++;
        });

        await engine.initAsync();
        expect((engine as any)._device).toBe(healthyDevice2);
        expect((engine as any)._snapshotRendering).toBeDefined();
        expect((engine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);
        expect(engine._depthCullingState.depthFunc).toBe(Constants.LEQUAL);
        expect(rebuildSpy).not.toHaveBeenCalled();
        expect(restoredCount).toBe(0);
        engine.dispose();

        // 2. Chained startup losses (deviceA lost -> replacement deviceB lost -> deviceC healthy) resolve cleanly on deviceC without premature restoration.
        const chainA = makeMockDevice("chainA", Promise.resolve({ reason: "destroyed", message: "lost A" } as GPUDeviceLostInfo), 0);
        const chainB = makeMockDevice("chainB", Promise.resolve({ reason: "destroyed", message: "lost B" } as GPUDeviceLostInfo), 0);
        const chainC = makeMockDevice("chainC", new Promise(() => {}), 200);
        const chainDevices = [chainA, chainB, chainC];
        let chainIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: chainA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => chainDevices[chainIdx++]),
                })),
            },
        });
        const chainEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const chainRebuildSpy = stubEngineHooks(chainEngine);
        const restoredDevices: unknown[] = [];
        chainEngine.onContextRestoredObservable.add(() => {
            restoredDevices.push((chainEngine as any)._device);
        });

        await chainEngine.initAsync();
        // Wait an extra macrotask to ensure no delayed rebuild or notification fires.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((chainEngine as any)._device).toBe(chainC);
        expect(chainRebuildSpy).not.toHaveBeenCalled();
        expect(restoredDevices).toEqual([]);
        chainEngine.dispose();

        // 3. Disposing after post-startup recovery is scheduled settles cleanly and prevents the shared restore routine from rebuilding.
        let resolveLostThenDispose!: (info: GPUDeviceLostInfo) => void;
        const lostThenDisposeDev = makeMockDevice(
            "lostDispose",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveLostThenDispose = resolve;
            }),
            200
        );
        const unusedReplacement = makeMockDevice("unusedRepl", new Promise(() => {}), 200);
        let disposeReq = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: lostThenDisposeDev.limits,
                    info: {},
                    requestDevice: vi.fn(async () => (++disposeReq === 1 ? lostThenDisposeDev : unusedReplacement)),
                })),
            },
        });
        const disposeEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const disposeRebuildSpy = stubEngineHooks(disposeEngine);
        let disposeRestoredCount = 0;
        disposeEngine.onContextRestoredObservable.add(() => {
            disposeRestoredCount++;
        });
        disposeEngine.onContextLostObservable.add(() => {
            // Schedule disposal immediately after _restoreEngineAfterContextLost queues its timer.
            queueMicrotask(() => disposeEngine.dispose());
        });

        await disposeEngine.initAsync();
        resolveLostThenDispose({ reason: "destroyed", message: "lost" } as GPUDeviceLostInfo);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(disposeRebuildSpy).not.toHaveBeenCalled();
        expect(disposeRestoredCount).toBe(0);

        // 4. A throwing onContextLostObservable observer settles recovery without stranding it or running a rebuild.
        let resolveLostThrowObs!: (info: GPUDeviceLostInfo) => void;
        const lostThrowObsDev = makeMockDevice(
            "lostThrowObs",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveLostThrowObs = resolve;
            }),
            200
        );
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: lostThrowObsDev.limits,
                    info: {},
                    requestDevice: vi.fn(async () => lostThrowObsDev),
                })),
            },
        });
        const throwObsEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const throwObsRebuildSpy = stubEngineHooks(throwObsEngine);
        throwObsEngine.onContextLostObservable.add(() => {
            throw new Error("loss observer boom");
        });
        await throwObsEngine.initAsync();
        resolveLostThrowObs({ reason: "destroyed", message: "lost" } as GPUDeviceLostInfo);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((throwObsEngine as any)._contextLostRecovery).toBeNull();
        expect(throwObsRebuildSpy).not.toHaveBeenCalled();
        throwObsEngine.dispose();

        // 5. With doNotHandleContextLost: true, an already-lost initial device rejects initAsync() instead of fulfilling.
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
        engineNoRecover.dispose();

        // 6. When real recovery fails (adapter unavailable on retry), initAsync() rejects with the failure and does not rebuild.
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
        const failRebuildSpy = stubEngineHooks(engineFailRecover);
        await expect(engineFailRecover.initAsync()).rejects.toContain("Could not retrieve a WebGPU adapter");
        expect(failRebuildSpy).not.toHaveBeenCalled();
        engineFailRecover.dispose();

        // 7. A throwing _rebuildGraphicsResources() settles and clears the recovery owner so a subsequent device loss can still recover.
        let resolveRebuildDev1Lost!: (info: GPUDeviceLostInfo) => void;
        let resolveRebuildDev2Lost!: (info: GPUDeviceLostInfo) => void;
        const rebuildDev1 = makeMockDevice(
            "rebuildDev1",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveRebuildDev1Lost = resolve;
            }),
            200
        );
        const rebuildDev2 = makeMockDevice(
            "rebuildDev2",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveRebuildDev2Lost = resolve;
            }),
            200
        );
        const rebuildDev3 = makeMockDevice("rebuildDev3", new Promise(() => {}), 200);
        const rebuildDevices = [rebuildDev1, rebuildDev2, rebuildDev3];
        let rebuildDevIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: rebuildDev1.limits,
                    info: {},
                    requestDevice: vi.fn(async () => rebuildDevices[rebuildDevIdx++]),
                })),
            },
        });
        const rebuildThrowEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const throwOnceRebuildSpy = stubEngineHooks(rebuildThrowEngine);
        let rebuildAttempts = 0;
        throwOnceRebuildSpy.mockImplementation(() => {
            if (++rebuildAttempts === 1) {
                throw new Error("rebuild callback boom");
            }
        });
        const rebuildRestoredDevices: unknown[] = [];
        rebuildThrowEngine.onContextRestoredObservable.add(() => {
            rebuildRestoredDevices.push((rebuildThrowEngine as any)._device);
        });

        await rebuildThrowEngine.initAsync();
        resolveRebuildDev1Lost({ reason: "destroyed", message: "lost 1" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(rebuildAttempts).toBe(1));
        await vi.waitFor(() => expect((rebuildThrowEngine as any)._contextLostRecovery).toBeNull());
        expect(rebuildRestoredDevices).toEqual([]);

        // Trigger a subsequent device loss on rebuildDev2: recovery must not be stuck behind the failed owner.
        resolveRebuildDev2Lost({ reason: "destroyed", message: "lost 2" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(rebuildRestoredDevices).toEqual([rebuildDev3]));
        expect(rebuildAttempts).toBe(2);
        expect((rebuildThrowEngine as any)._device).toBe(rebuildDev3);
        expect((rebuildThrowEngine as any)._contextLostRecovery).toBeNull();
        rebuildThrowEngine.dispose();

        // 8. A->B->C where B is lost during a deferred bitmap probe: recovery wakes immediately and restores onto C BEFORE B's probe settles.
        let resolveBDeferredLost!: (info: GPUDeviceLostInfo) => void;
        let resolveBDeferredProbe!: (bmp: ImageBitmap) => void;
        const bDeferredProbePromise = new Promise<ImageBitmap>((resolve) => {
            resolveBDeferredProbe = resolve;
        });
        const defA = makeMockDevice("defA", Promise.resolve({ reason: "destroyed", message: "lost A" } as GPUDeviceLostInfo), 0);
        const defB = makeMockDevice(
            "defB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveBDeferredLost = resolve;
            }),
            0
        );
        const defC = makeMockDevice("defC", new Promise(() => {}), 200);
        const defDevices = [defA, defB, defC];
        let defIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: defA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => defDevices[defIdx++]),
                })),
            },
        });
        const defEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const defRebuildSpy = stubEngineHooks(defEngine);
        let defProbeCalls = 0;
        vi.spyOn(defEngine, "createImageBitmap").mockImplementation(() => {
            defProbeCalls++;
            if (defProbeCalls === 1) {
                return bDeferredProbePromise;
            }
            return Promise.resolve(createFakeBitmap("probeC"));
        });
        const defRestoredDevices: unknown[] = [];
        defEngine.onContextRestoredObservable.add(() => {
            defRestoredDevices.push((defEngine as any)._device);
        });

        const defInitPromise = defEngine.initAsync();
        await vi.waitFor(() => expect(defProbeCalls).toBe(1));

        // Lose B while its bitmap probe is still unresolved; C must complete startup before B's probe settles.
        resolveBDeferredLost({ reason: "destroyed", message: "lost B during probe" } as GPUDeviceLostInfo);
        await defInitPromise;
        expect((defEngine as any)._device).toBe(defC);
        expect(defRestoredDevices).toEqual([]);
        expect(defRebuildSpy).not.toHaveBeenCalled();
        expect((defEngine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);

        // Now settle B's stale probe after C already initialized: stale bitmap is closed without mutating C or notifying.
        const staleBmpB = createFakeBitmap("staleProbeB");
        resolveBDeferredProbe(staleBmpB);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(staleBmpB.close).toHaveBeenCalledTimes(1);
        expect((defEngine as any)._device).toBe(defC);
        expect(defRestoredDevices).toEqual([]);
        expect(defRebuildSpy).not.toHaveBeenCalled();
        expect((defEngine as any)._hasUnpremultipliedImageBitmapBug).toBe(false);
        defEngine.dispose();

        // 9a. Clear-quad readiness rejecting after B's loss retries onto C instead of stopping recovery.
        let resolveClearQuadBLost!: (info: GPUDeviceLostInfo) => void;
        let rejectClearQuadB!: (err: Error) => void;
        const clearQuadBPromise = new Promise<void>((_resolve, reject) => {
            rejectClearQuadB = reject;
        });
        const cqA = makeMockDevice("cqA", Promise.resolve({ reason: "destroyed", message: "lost A" } as GPUDeviceLostInfo), 0);
        const cqB = makeMockDevice(
            "cqB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveClearQuadBLost = resolve;
            }),
            0
        );
        const cqC = makeMockDevice("cqC", new Promise(() => {}), 200);
        const cqDevices = [cqA, cqB, cqC];
        let cqIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: cqA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => cqDevices[cqIdx++]),
                })),
            },
        });
        let cqWhenReadyCalls = 0;
        const cqSpy = vi.spyOn(WebGPUClearQuad.prototype, "whenReadyAsync").mockImplementation(() => {
            cqWhenReadyCalls++;
            if (cqWhenReadyCalls === 1) {
                return clearQuadBPromise;
            }
            return Promise.resolve();
        });
        const cqEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const cqRebuildSpy = stubEngineHooks(cqEngine);
        const cqRestoredDevices: unknown[] = [];
        cqEngine.onContextRestoredObservable.add(() => {
            cqRestoredDevices.push((cqEngine as any)._device);
        });

        const cqInitPromise = cqEngine.initAsync();
        await vi.waitFor(() => expect(cqWhenReadyCalls).toBe(1));
        resolveClearQuadBLost({ reason: "destroyed", message: "lost B before clearQuad reject" } as GPUDeviceLostInfo);
        rejectClearQuadB(new Error("device lost pipeline failure"));
        await cqInitPromise;
        expect((cqEngine as any)._device).toBe(cqC);
        expect(cqRestoredDevices).toEqual([]);
        expect(cqRebuildSpy).not.toHaveBeenCalled();
        cqEngine.dispose();

        // 9b. Clear-quad readiness rejecting on a still-active replacement device B preserves the genuine error without requesting C.
        const genA = makeMockDevice("genA", Promise.resolve({ reason: "destroyed", message: "lost A" } as GPUDeviceLostInfo), 0);
        const genB = makeMockDevice("genB", new Promise(() => {}), 200);
        const genC = makeMockDevice("genC", new Promise(() => {}), 200);
        const genDevices = [genA, genB, genC];
        let genIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: genA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => genDevices[genIdx++]),
                })),
            },
        });
        cqSpy.mockRejectedValueOnce(new Error("genuine clearQuad failure"));
        const genEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const genRebuildSpy = stubEngineHooks(genEngine);
        await expect(genEngine.initAsync()).rejects.toThrow("genuine clearQuad failure");
        expect(genIdx).toBe(2);
        expect(genRebuildSpy).not.toHaveBeenCalled();
        expect((genEngine as any)._contextLostRecovery).toBeNull();
        genEngine.dispose();
        cqSpy.mockResolvedValue(undefined);

        // 10. Subclass overriding initAsync runs its device-bound initialization on startup and on the restored replacement device (skipping lost intermediate devices).
        class SubclassWebGPUEngine extends WebGPUEngine {
            public readonly initializedDevices: unknown[] = [];

            public override async initAsync(glslangOptions?: any, twgslOptions?: any): Promise<void> {
                await super.initAsync(glslangOptions, twgslOptions);
                this.initializedDevices.push((this as any)._device);
            }
        }
        let resolveSubALost!: (info: GPUDeviceLostInfo) => void;
        let resolveSubBLost!: (info: GPUDeviceLostInfo) => void;
        let resolveSubBProbe!: (bmp: ImageBitmap) => void;
        const subBProbePromise = new Promise<ImageBitmap>((resolve) => {
            resolveSubBProbe = resolve;
        });
        const subA = makeMockDevice(
            "subA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSubALost = resolve;
            }),
            200
        );
        const subB = makeMockDevice(
            "subB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSubBLost = resolve;
            }),
            0
        );
        const subC = makeMockDevice("subC", new Promise(() => {}), 200);
        const subDevices = [subA, subB, subC];
        let subIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: subA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => subDevices[subIdx++]),
                })),
            },
        });
        const subEngine = new SubclassWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const subRebuildSpy = stubEngineHooks(subEngine);
        let subProbeCalls = 0;
        vi.spyOn(subEngine, "createImageBitmap").mockImplementation(() => {
            subProbeCalls++;
            if (subProbeCalls === 2) {
                return subBProbePromise;
            }
            return Promise.resolve(createFakeBitmap(`subProbe${subProbeCalls}`));
        });
        const subRestoredDevices: unknown[] = [];
        subEngine.onContextRestoredObservable.add(() => {
            subRestoredDevices.push((subEngine as any)._device);
        });

        await subEngine.initAsync();
        expect(subEngine.initializedDevices).toEqual([subA]);

        // Lose A -> B suspends on probe -> lose B -> C restores and runs subclass initAsync once on C.
        resolveSubALost({ reason: "destroyed", message: "lost subA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(subProbeCalls).toBe(2));
        resolveSubBLost({ reason: "destroyed", message: "lost subB" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(subRestoredDevices).toEqual([subC]));
        expect(subEngine.initializedDevices).toEqual([subA, subC]);
        expect(subRebuildSpy).toHaveBeenCalledTimes(1);

        // Settling B's stale probe late must not re-run subclass initAsync on lost device B.
        const staleSubBmpB = createFakeBitmap("staleSubProbeB");
        resolveSubBProbe(staleSubBmpB);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(staleSubBmpB.close).toHaveBeenCalledTimes(1);
        expect(subEngine.initializedDevices).toEqual([subA, subC]);
        expect(subRebuildSpy).toHaveBeenCalledTimes(1);
        subEngine.dispose();

        // 11. Startup loss on a subclass overriding initAsync gives the in-flight startup call sole ownership (exactly one post-init on B)
        // and does not report restoration before subclass post-init runs; a later post-startup loss reports restoration only after subclass init on C.
        let resolveStartSubBLost!: (info: GPUDeviceLostInfo) => void;
        const startSubA = makeMockDevice("startSubA", Promise.resolve({ reason: "destroyed", message: "lost startup A" } as GPUDeviceLostInfo), 0);
        const startSubB = makeMockDevice(
            "startSubB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveStartSubBLost = resolve;
            }),
            200
        );
        const startSubC = makeMockDevice("startSubC", new Promise(() => {}), 200);
        const startSubDevices = [startSubA, startSubB, startSubC];
        let startSubIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: startSubA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => startSubDevices[startSubIdx++]),
                })),
            },
        });
        const startSubEngine = new SubclassWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const startSubRebuildSpy = stubEngineHooks(startSubEngine);
        const observedRestoredState: Array<{ device: unknown; subclassInitialized: boolean }> = [];
        startSubEngine.onContextRestoredObservable.add(() => {
            const dev = (startSubEngine as any)._device;
            observedRestoredState.push({
                device: dev,
                subclassInitialized: startSubEngine.initializedDevices.includes(dev),
            });
        });

        await startSubEngine.initAsync();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((startSubEngine as any)._device).toBe(startSubB);
        expect(startSubEngine.initializedDevices).toEqual([startSubB]);
        expect(startSubRebuildSpy).not.toHaveBeenCalled();
        expect(observedRestoredState).toEqual([]);

        // Subsequent loss after startup completes restores onto C with subclass state already initialized inside the observer.
        resolveStartSubBLost({ reason: "destroyed", message: "lost ready B" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(observedRestoredState).toHaveLength(1));
        expect(observedRestoredState).toEqual([{ device: startSubC, subclassInitialized: true }]);
        expect(startSubEngine.initializedDevices).toEqual([startSubB, startSubC]);
        expect(startSubRebuildSpy).toHaveBeenCalledTimes(1);
        startSubEngine.dispose();

        // 12. Device B lost during async subclass post-init after super.initAsync(): recovery serializes B's completion before starting C.
        let resolveSerALost!: (info: GPUDeviceLostInfo) => void;
        let resolveSerBLost!: (info: GPUDeviceLostInfo) => void;
        let resolveSerBPostInit!: () => void;
        const serBPostInitPromise = new Promise<void>((resolve) => {
            resolveSerBPostInit = resolve;
        });
        const serA = makeMockDevice(
            "serA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSerALost = resolve;
            }),
            200
        );
        const serB = makeMockDevice(
            "serB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSerBLost = resolve;
            }),
            200
        );
        const serC = makeMockDevice("serC", new Promise(() => {}), 200);
        const serDevices = [serA, serB, serC];
        let serIdx = 0;
        const serOrder: string[] = [];
        let serPublishedDevice: unknown = null;
        class SerializedSubclassWebGPUEngine extends WebGPUEngine {
            public override async initAsync(glslangOptions?: any, twgslOptions?: any): Promise<void> {
                await super.initAsync(glslangOptions, twgslOptions);
                const dev = (this as any)._device;
                serOrder.push(`${dev.label}:start`);
                if (dev === serB) {
                    await serBPostInitPromise;
                }
                serPublishedDevice = dev;
                serOrder.push(`${dev.label}:end`);
            }
        }
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: serA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => serDevices[serIdx++]),
                })),
            },
        });
        const serEngine = new SerializedSubclassWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const serRebuildSpy = stubEngineHooks(serEngine);
        const serRestoredDevices: unknown[] = [];
        serEngine.onContextRestoredObservable.add(() => {
            serRestoredDevices.push((serEngine as any)._device);
        });

        await serEngine.initAsync();
        expect(serOrder).toEqual(["serA:start", "serA:end"]);

        resolveSerALost({ reason: "destroyed", message: "lost serA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(serOrder).toContain("serB:start"));

        // Lose B while its subclass post-init is suspended: C must not be requested until B's post-init finishes.
        resolveSerBLost({ reason: "destroyed", message: "lost serB during subclass post-init" } as GPUDeviceLostInfo);
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(serIdx).toBe(2);
        expect(serRestoredDevices).toEqual([]);

        resolveSerBPostInit();
        await vi.waitFor(() => expect(serRestoredDevices).toEqual([serC]));
        expect(serOrder).toEqual(["serA:start", "serA:end", "serB:start", "serB:end", "serC:start", "serC:end"]);
        expect(serPublishedDevice).toBe(serC);
        expect(serRebuildSpy).toHaveBeenCalledTimes(1);
        serEngine.dispose();

        // 13. A Promise-returning override throwing synchronously during recovery clears _recoveryAttempt so a later startup works cleanly.
        let resolveSyncThrowALost!: (info: GPUDeviceLostInfo) => void;
        const syncThrowA = makeMockDevice(
            "syncThrowA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSyncThrowALost = resolve;
            }),
            200
        );
        const syncThrowB = makeMockDevice("syncThrowB", new Promise(() => {}), 200);
        let syncThrowIdx = 0;
        let shouldThrowSync = false;
        let syncThrowObserved = false;
        class SyncThrowSubclassWebGPUEngine extends WebGPUEngine {
            public override initAsync(glslangOptions?: any, twgslOptions?: any): Promise<void> {
                if (shouldThrowSync) {
                    shouldThrowSync = false;
                    syncThrowObserved = true;
                    throw new Error("sync initAsync override failure");
                }
                return super.initAsync(glslangOptions, twgslOptions);
            }
        }
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: syncThrowA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => (++syncThrowIdx === 1 ? syncThrowA : syncThrowB)),
                })),
            },
        });
        const syncThrowEngine = new SyncThrowSubclassWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        stubEngineHooks(syncThrowEngine);
        await syncThrowEngine.initAsync();
        shouldThrowSync = true;
        resolveSyncThrowALost({ reason: "destroyed", message: "lost syncThrowA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(syncThrowObserved).toBe(true));
        await vi.waitFor(() => expect((syncThrowEngine as any)._contextLostRecovery).toBeNull());
        expect((syncThrowEngine as any)._recoveryAttempt).toBeNull();
        expect(Object.getOwnPropertyDescriptor(syncThrowEngine, "initAsync")).toBeUndefined();
        expect(syncThrowEngine.initAsync).toBe(SyncThrowSubclassWebGPUEngine.prototype.initAsync);

        // Subsequent public initAsync() must not inherit a stale recovery attempt slot.
        await syncThrowEngine.initAsync();
        expect((syncThrowEngine as any)._device).toBe(syncThrowB);
        syncThrowEngine.dispose();

        // 14. Disposing while recovery's requestDevice() is in flight destroys the late replacement device B without restoring context.
        let resolveLateDispALost!: (info: GPUDeviceLostInfo) => void;
        let resolveLateDispBRequest!: (dev: any) => void;
        const lateDispA = makeMockDevice(
            "lateDispA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveLateDispALost = resolve;
            }),
            200
        );
        const lateDispB = makeMockDevice("lateDispB", new Promise(() => {}), 200);
        let lateDispReqCount = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: lateDispA.limits,
                    info: {},
                    requestDevice: vi.fn(() => {
                        if (++lateDispReqCount === 1) {
                            return Promise.resolve(lateDispA);
                        }
                        return new Promise((resolve) => {
                            resolveLateDispBRequest = resolve;
                        });
                    }),
                })),
            },
        });
        const lateDispEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const lateDispRebuildSpy = stubEngineHooks(lateDispEngine);
        let lateDispRestoredCount = 0;
        lateDispEngine.onContextRestoredObservable.add(() => {
            lateDispRestoredCount++;
        });
        await lateDispEngine.initAsync();

        resolveLateDispALost({ reason: "destroyed", message: "lost lateDispA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(lateDispReqCount).toBe(2));

        // Dispose while requestDevice() for B is still pending, then resolve it with B.
        lateDispEngine.dispose();
        resolveLateDispBRequest(lateDispB);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(lateDispB.destroy).toHaveBeenCalledTimes(1);
        expect(lateDispRebuildSpy).not.toHaveBeenCalled();
        expect(lateDispRestoredCount).toBe(0);

        // 15. A superseded earlier startup initAsync() still blocked in A's probe does not cause B's later loss to skip subclass init on C,
        // and when A's probe (and even A's late loss) settles, the superseded call settles without running its post-super continuation or retrying.
        let resolveSupProbeA!: (bmp: ImageBitmap) => void;
        const supProbeAPromise = new Promise<ImageBitmap>((resolve) => {
            resolveSupProbeA = resolve;
        });
        let resolveSupALost!: (info: GPUDeviceLostInfo) => void;
        let resolveSupBLost!: (info: GPUDeviceLostInfo) => void;
        const supA = makeMockDevice(
            "supA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSupALost = resolve;
            }),
            0
        );
        const supB = makeMockDevice(
            "supB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveSupBLost = resolve;
            }),
            200
        );
        const supC = makeMockDevice("supC", new Promise(() => {}), 200);
        const supDevices = [supA, supB, supC];
        let supIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: supA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => supDevices[supIdx++]),
                })),
            },
        });
        const supEngine = new SubclassWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const supRebuildSpy = stubEngineHooks(supEngine);
        let supProbeCalls = 0;
        vi.spyOn(supEngine, "createImageBitmap").mockImplementation(() => {
            supProbeCalls++;
            if (supProbeCalls === 1) {
                return supProbeAPromise;
            }
            return Promise.resolve(createFakeBitmap(`supProbe${supProbeCalls}`));
        });
        const supRestoredState: Array<{ device: unknown; subclassInitialized: boolean }> = [];
        supEngine.onContextRestoredObservable.add(() => {
            const dev = (supEngine as any)._device;
            supRestoredState.push({
                device: dev,
                subclassInitialized: supEngine.initializedDevices.includes(dev),
            });
        });

        // Start init #1 on A and let it block in A's probe.
        const firstSupInit = supEngine.initAsync();
        await vi.waitFor(() => expect(supProbeCalls).toBe(1));

        // Second init #2 supersedes #1 and completes on B while #1 is still pending in A's probe.
        await supEngine.initAsync();
        expect((supEngine as any)._device).toBe(supB);
        expect(supEngine.initializedDevices).toEqual([supB]);

        // Lose B while #1's probe is still pending: recovery must run subclass init on C and report restoration after it.
        resolveSupBLost({ reason: "destroyed", message: "lost supB" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(supRestoredState).toHaveLength(1));
        expect(supRestoredState).toEqual([{ device: supC, subclassInitialized: true }]);
        expect(supEngine.initializedDevices).toEqual([supB, supC]);
        expect(supRebuildSpy).toHaveBeenCalledTimes(1);
        expect(supIdx).toBe(3);

        // Even if abandoned device A also reports loss before its probe settles, settling A's probe must neither
        // run #1's post-super subclass continuation nor retry/request a fourth device.
        resolveSupALost({ reason: "destroyed", message: "late loss on superseded supA" } as GPUDeviceLostInfo);
        const staleSupBmp = createFakeBitmap("staleSupProbeA");
        resolveSupProbeA(staleSupBmp);
        await expect(firstSupInit).rejects.toThrow("superseded");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(staleSupBmp.close).toHaveBeenCalledTimes(1);
        expect(supEngine.initializedDevices).toEqual([supB, supC]);
        expect(supIdx).toBe(3);
        expect((supEngine as any)._device).toBe(supC);
        supEngine.dispose();

        // 16. A superseded init #1 whose device A is lost while init #2 is still waiting in requestDevice() for B
        // rejects as superseded without retrying or requesting a third device, and init #2 completes cleanly on B.
        let resolveHoldALost!: (info: GPUDeviceLostInfo) => void;
        let resolveHoldAProbe!: (bmp: ImageBitmap) => void;
        let resolveHoldBDevice!: (dev: any) => void;
        const holdA = makeMockDevice(
            "holdA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveHoldALost = resolve;
            }),
            0
        );
        const holdB = makeMockDevice("holdB", new Promise(() => {}), 200);
        let holdReqCount = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: holdA.limits,
                    info: {},
                    requestDevice: vi.fn(() => {
                        holdReqCount++;
                        if (holdReqCount === 1) {
                            return Promise.resolve(holdA);
                        }
                        if (holdReqCount === 2) {
                            return new Promise((resolve) => {
                                resolveHoldBDevice = resolve;
                            });
                        }
                        return Promise.resolve(makeMockDevice(`unexpectedHold${holdReqCount}`, new Promise(() => {}), 200));
                    }),
                })),
            },
        });
        const holdEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        stubEngineHooks(holdEngine);
        let holdProbeCalls = 0;
        vi.spyOn(holdEngine, "createImageBitmap").mockImplementation(() => {
            holdProbeCalls++;
            if (holdProbeCalls === 1) {
                return new Promise<ImageBitmap>((resolve) => {
                    resolveHoldAProbe = resolve;
                });
            }
            return Promise.resolve(createFakeBitmap(`holdProbe${holdProbeCalls}`));
        });

        const holdInit1 = holdEngine.initAsync();
        await vi.waitFor(() => expect(holdProbeCalls).toBe(1));

        // Start init #2 and pause it in requestDevice() so `_device` is still holdA while `_initGeneration` has moved on.
        const holdInit2 = holdEngine.initAsync();
        await vi.waitFor(() => expect(holdReqCount).toBe(2));
        expect((holdEngine as any)._device).toBe(holdA);

        // Lose holdA while init #2 is still awaiting requestDevice(): init #1 must reject as superseded without retrying.
        resolveHoldALost({ reason: "destroyed", message: "lost superseded holdA" } as GPUDeviceLostInfo);
        await expect(holdInit1).rejects.toThrow("superseded");
        expect(holdReqCount).toBe(2);
        expect((holdEngine as any)._contextWasLost).toBe(false);
        expect((holdEngine as any)._contextLostRecovery).toBeNull();

        // Now complete init #2 on holdB.
        resolveHoldBDevice(holdB);
        await holdInit2;
        expect((holdEngine as any)._device).toBe(holdB);
        expect(holdReqCount).toBe(2);

        const staleHoldBmp = createFakeBitmap("staleHoldA");
        resolveHoldAProbe(staleHoldBmp);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(staleHoldBmp.close).toHaveBeenCalledTimes(1);
        holdEngine.dispose();

        // 16b. If init #2 starts in the gap AFTER init #1's inner attempt rejects for device loss
        // and BEFORE init #1's outer startup loop handles that rejection, init #1 must still reject
        // as superseded without retrying and init #2 must complete without an extra device request.
        let resolveGapALost!: (info: GPUDeviceLostInfo) => void;
        let resolveGapAProbe!: (bmp: ImageBitmap) => void;
        const gapA = makeMockDevice(
            "gapA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveGapALost = resolve;
            }),
            0
        );
        const gapB = makeMockDevice("gapB", new Promise(() => {}), 200);
        let gapReqCount = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: gapA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => {
                        gapReqCount++;
                        if (gapReqCount === 1) {
                            return gapA;
                        }
                        if (gapReqCount === 2) {
                            return gapB;
                        }
                        return makeMockDevice(`unexpectedGap${gapReqCount}`, new Promise(() => {}), 200);
                    }),
                })),
            },
        });
        const gapEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        stubEngineHooks(gapEngine);
        let gapProbeCalls = 0;
        vi.spyOn(gapEngine, "createImageBitmap").mockImplementation(() => {
            gapProbeCalls++;
            if (gapProbeCalls === 1) {
                return new Promise<ImageBitmap>((resolve) => {
                    resolveGapAProbe = resolve;
                });
            }
            return Promise.resolve(createFakeBitmap(`gapProbe${gapProbeCalls}`));
        });
        let gapInit2: Promise<void> | undefined;
        const origGapInitOnce = (gapEngine as any)._initOnceAsync;
        let hookedFirstGapOnce = false;
        vi.spyOn(gapEngine as any, "_initOnceAsync").mockImplementation((...args: unknown[]) => {
            const p = origGapInitOnce.apply(gapEngine, args) as Promise<void>;
            if (!hookedFirstGapOnce) {
                hookedFirstGapOnce = true;
                return p.catch((err) => {
                    // Start init #2 in the exact gap between inner loss rejection and outer retry handling.
                    gapInit2 = gapEngine.initAsync();
                    throw err;
                });
            }
            return p;
        });

        const gapInit1 = gapEngine.initAsync();
        await vi.waitFor(() => expect(gapProbeCalls).toBe(1));
        resolveGapALost({ reason: "destroyed", message: "lost gapA before retry" } as GPUDeviceLostInfo);
        await expect(gapInit1).rejects.toThrow("superseded");
        expect(gapInit2).toBeDefined();
        await gapInit2!;
        expect((gapEngine as any)._device).toBe(gapB);
        expect(gapReqCount).toBe(2);
        const staleGapBmp = createFakeBitmap("staleGapA");
        resolveGapAProbe(staleGapBmp);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(staleGapBmp.close).toHaveBeenCalledTimes(1);
        gapEngine.dispose();

        // 17. An overlapping public initAsync() during automatic recovery joins the active recovery instead of
        // replacing the recovered device: `_restoreEngineAfterContextLost` awaits the full virtual `initAsync()`
        // override (including a deferred post-super step), runs real `_rebuildGraphicsResources()` once onto B,
        // notifies restoration on B, and keeps B installed when the overlapping public initAsync() settles so
        // pre-existing scene resources can actually be drawn on the final device without device mismatch.
        let resolveOverlapALost!: (info: GPUDeviceLostInfo) => void;
        let resolveOverlapBProbe!: (bmp: ImageBitmap) => void;
        let resolveOverlapBPostSuper!: () => void;
        const overlapA = makeMockDevice(
            "overlapA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveOverlapALost = resolve;
            }),
            200
        );
        const overlapB = makeMockDevice("overlapB", new Promise(() => {}), 0);
        const overlapC = makeMockDevice("overlapC", new Promise(() => {}), 200);
        const overlapDevices = [overlapA, overlapB, overlapC];
        let overlapIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: overlapA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => overlapDevices[overlapIdx++]),
                })),
            },
        });
        let postSuperCallCount = 0;
        const postSuperStartedDevices: unknown[] = [];
        class DeferredPostSuperWebGPUEngine extends WebGPUEngine {
            public override async initAsync(glslangOptions?: any, twgslOptions?: any): Promise<void> {
                await super.initAsync(glslangOptions, twgslOptions);
                postSuperCallCount++;
                postSuperStartedDevices.push((this as any)._device);
                if (postSuperCallCount === 2) {
                    await new Promise<void>((resolve) => {
                        resolveOverlapBPostSuper = resolve;
                    });
                }
            }
        }
        const overlapEngine = new DeferredPostSuperWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        vi.spyOn(overlapEngine as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
        vi.spyOn(overlapEngine as any, "_initializeMainAttachments").mockImplementation(() => {});
        vi.spyOn(overlapEngine, "resize").mockImplementation(() => {});
        const overlapRebuildSpy = vi.spyOn(overlapEngine as any, "_rebuildGraphicsResources");
        let overlapProbeCalls = 0;
        vi.spyOn(overlapEngine, "createImageBitmap").mockImplementation(() => {
            overlapProbeCalls++;
            if (overlapProbeCalls === 2) {
                return new Promise<ImageBitmap>((resolve) => {
                    resolveOverlapBProbe = resolve;
                });
            }
            return Promise.resolve(createFakeBitmap(`overlapProbe${overlapProbeCalls}`));
        });
        const overlapRestoredDevices: unknown[] = [];
        overlapEngine.onContextRestoredObservable.add(() => {
            overlapRestoredDevices.push((overlapEngine as any)._device);
        });

        await overlapEngine.initAsync();
        expect((overlapEngine as any)._device).toBe(overlapA);

        // Create a pre-existing scene mesh (vertex + index buffers) and compiled WGSL effect on device A before context loss.
        ShaderStore.ShadersStoreWGSL["overlapDrawTestVertexShader"] = [
            "// Attributes",
            "attribute position: vec3f;",
            "@vertex",
            "fn main(input : VertexInputs) -> FragmentInputs {",
            "    vertexOutputs.position = vec4f(vertexInputs.position, 1.0);",
            "}",
        ].join("\n");
        ShaderStore.ShadersStoreWGSL["overlapDrawTestFragmentShader"] = [
            "@fragment",
            "fn main(input : FragmentInputs) -> FragmentOutputs {",
            "    fragmentOutputs.color = vec4f(1.0, 0.0, 0.0, 1.0);",
            "}",
        ].join("\n");
        const overlapScene = new Scene(overlapEngine);
        const overlapMesh = new Mesh("overlapTri", overlapScene);
        const overlapVData = new VertexData();
        overlapVData.positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
        overlapVData.indices = [0, 1, 2];
        overlapVData.applyToMesh(overlapMesh);
        const overlapEffect = overlapEngine.createEffect("overlapDrawTest", ["position"], [], [], "", undefined, undefined, undefined, undefined, ShaderLanguage.WGSL);
        await vi.waitFor(() => expect(overlapEffect.isReady()).toBe(true));
        expect((overlapMesh.getVertexBuffer("position")!.getBuffer()!.underlyingResource as any).owner).toBe("overlapA");
        expect((overlapMesh.geometry!.getIndexBuffer()!.underlyingResource as any).owner).toBe("overlapA");

        // Trigger automatic recovery onto B, pausing in B's probe.
        resolveOverlapALost({ reason: "destroyed", message: "lost overlapA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(overlapProbeCalls).toBe(2));
        expect((overlapEngine as any)._contextWasLost).toBe(true);

        // Start an overlapping public initAsync() while recovery is pending on B's probe.
        const overlappingPublicInit = overlapEngine.initAsync();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(overlapIdx).toBe(2);
        expect(overlapRebuildSpy).toHaveBeenCalledTimes(0);
        expect(overlapRestoredDevices).toEqual([]);

        // Finish B's probe so recovery enters the subclass's deferred post-super step: still no rebuild or restore!
        resolveOverlapBProbe(createFakeBitmap("overlapProbeB"));
        await vi.waitFor(() => expect(postSuperCallCount).toBe(2));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(postSuperStartedDevices).toEqual([overlapA, overlapB]);
        expect(overlapRebuildSpy).toHaveBeenCalledTimes(0);
        expect(overlapRestoredDevices).toEqual([]);
        expect((overlapEngine as any)._contextWasLost).toBe(true);
        expect(overlapIdx).toBe(2);

        // Complete B's post-super step: recovery rebuilds the pre-existing scene resources onto B, notifies
        // restoration once on B, and the overlapping public initAsync() resumes its virtual post-super work
        // on the restored device B without acquiring an extra device.
        resolveOverlapBPostSuper();
        await overlappingPublicInit;
        expect((overlapEngine as any)._device).toBe(overlapB);
        expect(postSuperStartedDevices).toEqual([overlapA, overlapB, overlapB]);
        expect(overlapRestoredDevices).toEqual([overlapB]);
        expect(overlapRebuildSpy).toHaveBeenCalledTimes(1);
        expect((overlapEngine as any)._contextWasLost).toBe(false);
        expect((overlapEngine as any)._contextLostRecovery).toBeNull();
        expect(overlapIdx).toBe(2);

        // Verify the pre-existing mesh buffers and effect were rebuilt onto the final installed device and can execute a real draw on it.
        await vi.waitFor(() => expect(overlapEffect.isReady()).toBe(true));
        const finalDevice = (overlapEngine as any)._device;
        expect((overlapMesh.getVertexBuffer("position")!.getBuffer()!.underlyingResource as any).owner).toBe(finalDevice.label);
        expect((overlapMesh.geometry!.getIndexBuffer()!.underlyingResource as any).owner).toBe(finalDevice.label);
        const finalPass = finalDevice.createCommandEncoder().beginRenderPass();
        (overlapEngine as any)._currentRenderPass = finalPass;
        const overlapDrawWrapper = new DrawWrapper(overlapEngine);
        overlapDrawWrapper.effect = overlapEffect;
        overlapEngine.enableEffect(overlapDrawWrapper);
        overlapEngine.bindBuffers(overlapMesh.geometry!.getVertexBuffers()!, overlapMesh.geometry!.getIndexBuffer(), overlapEffect);
        overlapEngine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 3);
        expect(finalPass.setPipeline).toHaveBeenCalledTimes(1);
        expect(finalPass.setVertexBuffer).toHaveBeenCalledWith(0, overlapMesh.getVertexBuffer("position")!.getBuffer()!.underlyingResource, 0);
        expect(finalPass.setIndexBuffer).toHaveBeenCalledWith(overlapMesh.geometry!.getIndexBuffer()!.underlyingResource, WebGPUConstants.IndexFormat.Uint16, 0);
        expect(finalPass.drawIndexed).toHaveBeenCalledWith(3, 1, 0, 0, 0);
        (overlapEngine as any)._currentRenderPass = null;
        delete ShaderStore.ShadersStoreWGSL["overlapDrawTestVertexShader"];
        delete ShaderStore.ShadersStoreWGSL["overlapDrawTestFragmentShader"];
        overlapScene.dispose();
        overlapEngine.dispose();

        // 17b. If a subclass defers BEFORE `super.initAsync()` on recovery while an independent public
        // `initAsync()` or a pre-loss retained method reference reaches `super.initAsync()` first,
        // the public calls stay pending until full rebuild + restoration (and reject if restoration fails),
        // while the recovery invocation's explicit identity lets it run base setup without deadlocking.
        let resolvePreSuperALost!: (info: GPUDeviceLostInfo) => void;
        let resolvePreSuperBLost!: (info: GPUDeviceLostInfo) => void;
        let resolvePreSuperGate!: () => void;
        let resolvePrePostSuperGate!: () => void;
        let resolvePreFailGate!: () => void;
        const preA = makeMockDevice(
            "preA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolvePreSuperALost = resolve;
            }),
            200
        );
        const preB = makeMockDevice(
            "preB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolvePreSuperBLost = resolve;
            }),
            0
        );
        const preC = makeMockDevice("preC", new Promise(() => {}), 200);
        const preDevices = [preA, preB, preC];
        let preIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: preA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => preDevices[preIdx++]),
                })),
            },
        });
        let preSuperCallCount = 0;
        const superEntryOrder: number[] = [];
        const superExitOrder: number[] = [];
        class PreSuperDeferredWebGPUEngine extends WebGPUEngine {
            public override async initAsync(glslangOptions?: any, twgslOptions?: any): Promise<void> {
                const callNum = ++preSuperCallCount;
                if (callNum === 2) {
                    await new Promise<void>((resolve) => {
                        resolvePreSuperGate = resolve;
                    });
                } else if (callNum === 5) {
                    await new Promise<void>((resolve) => {
                        resolvePreFailGate = resolve;
                    });
                }
                superEntryOrder.push(callNum);
                await super.initAsync(glslangOptions, twgslOptions);
                superExitOrder.push(callNum);
                if (callNum === 2) {
                    await new Promise<void>((resolve) => {
                        resolvePrePostSuperGate = resolve;
                    });
                }
            }
        }
        const preSuperEngine = new PreSuperDeferredWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        // Retain a pre-loss method reference to verify bypassing any own-property lookup still cannot steal recovery or resolve early.
        const savedPreSuperInitAsync = preSuperEngine.initAsync;
        const preRebuildSpy = stubEngineHooks(preSuperEngine);
        const preRestoredDevices: unknown[] = [];
        preSuperEngine.onContextRestoredObservable.add(() => {
            preRestoredDevices.push((preSuperEngine as any)._device);
        });

        await preSuperEngine.initAsync();
        expect((preSuperEngine as any)._device).toBe(preA);
        expect(superEntryOrder).toEqual([1]);
        expect(superExitOrder).toEqual([1]);

        // Lose preA so recovery invokes virtual initAsync() (call 2) and pauses BEFORE super.initAsync().
        resolvePreSuperALost({ reason: "destroyed", message: "lost preA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(preSuperCallCount).toBe(2));
        expect(superEntryOrder).toEqual([1]);

        // Invoke both a pre-loss retained method reference and a normal public initAsync() while recovery (call 2)
        // is paused before super.initAsync(): both dispatch virtually through the subclass and MUST stay pending
        // until full rebuild + restoration (never resolving early on a half-restored engine).
        let savedSettled = false;
        let independentSettled = false;
        const savedPreSuperInit = savedPreSuperInitAsync.call(preSuperEngine).then(() => {
            savedSettled = true;
        });
        const independentPreSuperInit = preSuperEngine.initAsync().then(() => {
            independentSettled = true;
        });
        await vi.waitFor(() => expect(superEntryOrder).toEqual([1, 3, 4]));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(preIdx).toBe(1);
        expect(savedSettled).toBe(false);
        expect(independentSettled).toBe(false);
        expect(preRebuildSpy).toHaveBeenCalledTimes(0);
        expect(preRestoredDevices).toEqual([]);

        // Release recovery's pre-super gate so base setup finishes on preB while recovery holds before rebuild:
        // public calls must STILL stay pending until rebuild + restoration complete.
        resolvePreSuperGate();
        await vi.waitFor(() => expect(superExitOrder).toEqual([1, 2]));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect((preSuperEngine as any)._device).toBe(preB);
        expect(preIdx).toBe(2);
        expect(preRebuildSpy).toHaveBeenCalledTimes(0);
        expect(preRestoredDevices).toEqual([]);
        expect(savedSettled).toBe(false);
        expect(independentSettled).toBe(false);

        // Release post-super gate: recovery rebuilds once, notifies restoration once on preB, and ONLY THEN
        // do both public calls resolve.
        resolvePrePostSuperGate();
        await Promise.all([savedPreSuperInit, independentPreSuperInit]);
        expect(savedSettled).toBe(true);
        expect(independentSettled).toBe(true);
        expect(preRestoredDevices).toEqual([preB]);
        expect(preRebuildSpy).toHaveBeenCalledTimes(1);
        expect((preSuperEngine as any)._contextWasLost).toBe(false);
        expect((preSuperEngine as any)._contextLostRecovery).toBeNull();
        expect(Object.getOwnPropertyDescriptor(preSuperEngine, "initAsync")).toBeUndefined();
        expect(preIdx).toBe(2);

        // Restoration failure case: if rebuild throws during recovery, an overlapping public call must stay
        // pending until failure and then reject with the restoration error.
        preRebuildSpy.mockImplementationOnce(() => {
            throw new Error("rebuild boom");
        });
        resolvePreSuperBLost({ reason: "destroyed", message: "lost preB" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(preSuperCallCount).toBe(5));
        let failCallSettled = false;
        const failJoinPromise = preSuperEngine.initAsync().finally(() => {
            failCallSettled = true;
        });
        // eslint-disable-next-line github/no-then
        failJoinPromise.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(failCallSettled).toBe(false);
        resolvePreFailGate();
        await expect(failJoinPromise).rejects.toThrow("rebuild boom");
        expect(preIdx).toBe(3);
        preSuperEngine.dispose();

        // 17c. Recovery invokes a subclass method override with the real engine as `this` (no Proxy),
        // so ECMAScript private fields, private methods, and WeakMap identity work on recovery as at startup,
        // while preserving virtual dispatch for overlapping public calls (including subclass rejections) without acquiring extra devices.
        let resolvePrivALost!: (info: GPUDeviceLostInfo) => void;
        let resolvePrivGate!: () => void;
        const privA = makeMockDevice(
            "privA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolvePrivALost = resolve;
            }),
            200
        );
        const privB = makeMockDevice("privB", new Promise(() => {}), 200);
        const privDevices = [privA, privB];
        let privIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: privA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => privDevices[privIdx++]),
                })),
            },
        });
        const privIdentityMap = new WeakMap<WebGPUEngine, string>();
        const privObservedIdentities: Array<string | undefined> = [];
        let rejectNextPrivCall = false;
        class PrivateStateWebGPUEngine extends WebGPUEngine {
            #state = 0;
            #recordPhase(phase: string): void {
                this.#state++;
                privObservedIdentities.push(`${phase}:${privIdentityMap.get(this)}:${this.#state}`);
            }
            public get privateStateCount(): number {
                return this.#state;
            }
            public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                if (rejectNextPrivCall) {
                    rejectNextPrivCall = false;
                    throw new Error("subclass validation rejected during recovery");
                }
                this.#recordPhase("pre");
                if (this.#state === 3) {
                    await new Promise<void>((resolve) => {
                        resolvePrivGate = resolve;
                    });
                }
                await super.initAsync(glslangOptions, twgslOptions);
                this.#recordPhase("post");
            }
        }
        const privEngine = new PrivateStateWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        privIdentityMap.set(privEngine, "real-engine");
        const privRebuildSpy = stubEngineHooks(privEngine);
        const privRestoredDevices: unknown[] = [];
        privEngine.onContextRestoredObservable.add(() => {
            privRestoredDevices.push((privEngine as any)._device);
        });

        await privEngine.initAsync();
        expect(privEngine.privateStateCount).toBe(2);
        expect(privObservedIdentities).toEqual(["pre:real-engine:1", "post:real-engine:2"]);

        resolvePrivALost({ reason: "destroyed", message: "lost privA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(privEngine.privateStateCount).toBe(3));
        // Virtual dispatch must still execute the subclass override on a public call during recovery,
        // surfacing subclass rejections immediately without acquiring any extra GPUDevice.
        rejectNextPrivCall = true;
        await expect(privEngine.initAsync()).rejects.toThrow("subclass validation rejected during recovery");
        expect(privIdx).toBe(1);
        expect(privRestoredDevices).toEqual([]);

        const privOverlappingInit = privEngine.initAsync();
        resolvePrivGate();
        await privOverlappingInit;
        await vi.waitFor(() => expect(privRestoredDevices).toEqual([privB]));
        expect(privObservedIdentities).toContain("pre:real-engine:3");
        expect(privObservedIdentities.every((entry) => entry?.includes(":real-engine:"))).toBe(true);
        expect((privEngine as any)._device).toBe(privB);
        expect(privRebuildSpy).toHaveBeenCalledTimes(1);
        expect(Object.getOwnPropertyDescriptor(privEngine, "initAsync")).toBeUndefined();
        expect(privIdx).toBe(2);
        privEngine.dispose();

        // 17d. An arrow-function class field `initAsync` override keeps its lexical `this` without deadlocking
        // on standalone recovery or when an overlapping public `initAsync()` arrives during pre-super deferral.
        let resolveArrowALost!: (info: GPUDeviceLostInfo) => void;
        let resolveArrowBLost!: (info: GPUDeviceLostInfo) => void;
        let resolveArrowCGate!: () => void;
        const arrowA = makeMockDevice(
            "arrowA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveArrowALost = resolve;
            }),
            200
        );
        const arrowB = makeMockDevice(
            "arrowB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveArrowBLost = resolve;
            }),
            200
        );
        const arrowC = makeMockDevice("arrowC", new Promise(() => {}), 200);
        const arrowDevices = [arrowA, arrowB, arrowC];
        let arrowIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: arrowA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => arrowDevices[arrowIdx++]),
                })),
            },
        });
        class ArrowFieldWebGPUEngine extends WebGPUEngine {
            #runs = 0;
            public get runs(): number {
                return this.#runs;
            }
            public override initAsync = async (glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> => {
                const run = ++this.#runs;
                if (run === 3) {
                    await new Promise<void>((resolve) => {
                        resolveArrowCGate = resolve;
                    });
                }
                await super.initAsync(glslangOptions, twgslOptions);
            };
        }
        const arrowEngine = new ArrowFieldWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        const originalArrowInitAsync = arrowEngine.initAsync;
        const arrowRebuildSpy = stubEngineHooks(arrowEngine);
        const arrowRestoredDevices: unknown[] = [];
        arrowEngine.onContextRestoredObservable.add(() => {
            arrowRestoredDevices.push((arrowEngine as any)._device);
        });

        await arrowEngine.initAsync();
        expect(arrowEngine.runs).toBe(1);
        expect((arrowEngine as any)._device).toBe(arrowA);

        // Standalone recovery (no overlapping public call): must complete onto arrowB without deadlocking.
        resolveArrowALost({ reason: "destroyed", message: "lost arrowA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(arrowRestoredDevices).toEqual([arrowB]));
        expect(arrowEngine.runs).toBe(2);
        expect((arrowEngine as any)._device).toBe(arrowB);
        expect(arrowEngine.initAsync).toBe(originalArrowInitAsync);

        // Second recovery with pre-super deferral and an overlapping public call: must complete onto arrowC with 1 device.
        resolveArrowBLost({ reason: "destroyed", message: "lost arrowB" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(arrowEngine.runs).toBe(3));
        const arrowOverlappingInit = arrowEngine.initAsync();
        resolveArrowCGate();
        await arrowOverlappingInit;
        await vi.waitFor(() => expect(arrowRestoredDevices).toEqual([arrowB, arrowC]));
        expect(arrowEngine.runs).toBe(4);
        expect((arrowEngine as any)._device).toBe(arrowC);
        expect(arrowRebuildSpy).toHaveBeenCalledTimes(2);
        expect(arrowEngine.initAsync).toBe(originalArrowInitAsync);
        expect(arrowIdx).toBe(3);
        arrowEngine.dispose();

        // 17e. Explicit compiler options on an overlapping public `initAsync()` joining recovery (using the real
        // `WebGPUTintWASM.prototype.initTwgsl` path):
        // - Before Tint is initialized, updated options are applied and used when `prepareGlslangAndTintAsync()` runs.
        // - Once this engine has loaded its compiler, incompatible options reject while compatible options succeed.
        // - If another engine has already initialized the shared `WebGPUTintWASM._Twgsl` module (Tint A), a WGSL-only
        //   engine joining recovery with an incompatible Tint B rejects instead of falsely succeeding while still using A.
        const savedSharedTwgsl = (WebGPUTintWASM as any)._Twgsl;
        const savedSharedTwgslOptions = (WebGPUTintWASM as any)._LoadedTwgslOptions;
        (WebGPUTintWASM as any)._Twgsl = null;
        (WebGPUTintWASM as any)._LoadedTwgslOptions = undefined;
        try {
            let resolveOptALost!: (info: GPUDeviceLostInfo) => void;
            let resolveOptBLost!: (info: GPUDeviceLostInfo) => void;
            let resolveOptBPreSuper!: () => void;
            let resolveOptCPreSuper!: () => void;
            const optA = makeMockDevice(
                "optA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveOptALost = resolve;
                }),
                200
            );
            const optB = makeMockDevice(
                "optB",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveOptBLost = resolve;
                }),
                200
            );
            const optC = makeMockDevice("optC", new Promise(() => {}), 200);
            const optDevices = [optA, optB, optC];
            let optIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: optA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => optDevices[optIdx++]),
                    })),
                },
            });
            let optInitCalls = 0;
            class CompilerOptionsSubclassEngine extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++optInitCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveOptBPreSuper = resolve;
                        });
                    } else if (call === 4) {
                        await new Promise<void>((resolve) => {
                            resolveOptCPreSuper = resolve;
                        });
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const optEngine = new CompilerOptionsSubclassEngine(makeCanvas(), { doNotHandleContextLost: false });
            stubEngineHooks(optEngine);
            const optRestoredDevices: unknown[] = [];
            optEngine.onContextRestoredObservable.add(() => {
                optRestoredDevices.push((optEngine as any)._device);
            });

            const fakeGlslangA = { compileGLSL: vi.fn(() => new Uint32Array([1])) };
            const fakeGlslangB = { compileGLSL: vi.fn(() => new Uint32Array([2])) };
            const fakeGlslangC = { compileGLSL: vi.fn(() => new Uint32Array([3])) };
            const fakeTintA = { convertSpirV2WGSL: vi.fn(() => "// wgsl from tint A") };
            const fakeTintB = { convertSpirV2WGSL: vi.fn(() => "// wgsl from tint B") };
            const fakeTintC = { convertSpirV2WGSL: vi.fn(() => "// wgsl from tint C") };
            const initialGlslang: GlslangOptions = { glslang: Promise.resolve(fakeGlslangA) };
            const initialTwgsl: TwgslOptions = { twgsl: fakeTintA };
            const updatedGlslang: GlslangOptions = { glslang: Promise.resolve(fakeGlslangB) };
            const updatedTwgsl: TwgslOptions = { twgsl: fakeTintB };
            const conflictingGlslang: GlslangOptions = { glslang: Promise.resolve(fakeGlslangC) };
            const conflictingTwgsl: TwgslOptions = { twgsl: fakeTintC };

            await optEngine.initAsync(initialGlslang, initialTwgsl);
            expect((optEngine as any)._device).toBe(optA);

            // WGSL-only so far: neither this engine nor the shared Tint module has loaded yet.
            // Lose optA and join with updated compiler options.
            resolveOptALost({ reason: "destroyed", message: "lost optA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(optInitCalls).toBe(2));
            const optUpdatedJoin = optEngine.initAsync(updatedGlslang, updatedTwgsl);
            resolveOptBPreSuper();
            await optUpdatedJoin;
            expect(optRestoredDevices).toEqual([optB]);
            expect((optEngine as any)._device).toBe(optB);
            expect(optIdx).toBe(2);

            // Real prepareGlslangAndTintAsync() / WebGPUTintWASM.prototype.initTwgsl() must install fakeTintB.
            await optEngine.prepareGlslangAndTintAsync();
            expect((optEngine as any)._tintWASM.convertSpirV2WGSL(new Uint32Array([2]))).toBe("// wgsl from tint B");
            expect(fakeTintB.convertSpirV2WGSL).toHaveBeenCalledTimes(1);
            expect(fakeTintA.convertSpirV2WGSL).not.toHaveBeenCalled();

            // Once this engine has initialized its compiler, incompatible options reject without disturbing recovery
            // or acquiring an extra device, while compatible options join and resolve on optC.
            resolveOptBLost({ reason: "destroyed", message: "lost optB" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(optInitCalls).toBe(4));
            await expect(optEngine.initAsync(conflictingGlslang)).rejects.toThrow("shader compiler options");
            await expect(optEngine.initAsync(undefined, conflictingTwgsl)).rejects.toThrow("shader compiler options");
            expect(optIdx).toBe(2);
            const optCompatibleJoin = optEngine.initAsync(updatedGlslang, { twgsl: fakeTintB });
            resolveOptCPreSuper();
            await optCompatibleJoin;
            expect(optRestoredDevices).toEqual([optB, optC]);
            expect((optEngine as any)._device).toBe(optC);
            expect(optIdx).toBe(3);

            // Cross-engine shared Tint cases (using the real WebGPUTintWASM loader):
            // 1. Atomic validation: a rejected join supplying BOTH a new GLSLang and an incompatible shared Tint
            //    must reject WITHOUT mutating the engine's lazy GLSLang options (first GLSL compile still uses original).
            // 2. Standalone subclass recovery with pre-super await configured with inherited Tint C while shared Tint B
            //    is already loaded must NOT reject its own inherited options and must restore cleanly.
            let resolveSharedALost!: (info: GPUDeviceLostInfo) => void;
            let resolveSharedBLost!: (info: GPUDeviceLostInfo) => void;
            let resolveSharedBPreSuper!: () => void;
            let resolveSharedCPreSuper!: () => void;
            const sharedA = makeMockDevice(
                "sharedA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveSharedALost = resolve;
                }),
                200
            );
            const sharedB = makeMockDevice(
                "sharedB",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveSharedBLost = resolve;
                }),
                200
            );
            const sharedC = makeMockDevice("sharedC", new Promise(() => {}), 200);
            const sharedDevices = [sharedA, sharedB, sharedC];
            let sharedIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: sharedA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => sharedDevices[sharedIdx++]),
                    })),
                },
            });
            let sharedInitCalls = 0;
            class SharedTintDeferredSubclassEngine extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++sharedInitCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveSharedBPreSuper = resolve;
                        });
                    } else if (call === 3) {
                        await new Promise<void>((resolve) => {
                            resolveSharedCPreSuper = resolve;
                        });
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const sharedEngine2 = new SharedTintDeferredSubclassEngine(makeCanvas(), { doNotHandleContextLost: false });
            const savedSharedInitAsync = sharedEngine2.initAsync;
            const sharedRebuildSpy = stubEngineHooks(sharedEngine2);
            const sharedRestored: unknown[] = [];
            sharedEngine2.onContextRestoredObservable.add(() => {
                sharedRestored.push((sharedEngine2 as any)._device);
            });

            // Initialize WGSL-only sharedEngine2 with initialGlslang (fakeGlslangA) and conflictingTwgsl (fakeTintC)
            // while optEngine already installed shared fakeTintB.
            await sharedEngine2.initAsync(initialGlslang, conflictingTwgsl);
            expect((sharedEngine2 as any)._device).toBe(sharedA);
            expect((sharedEngine2 as any)._workingGlslangAndTintPromise).toBeNull();

            // Standalone recovery (no public join) with pre-super await must NOT reject inherited fakeTintC.
            resolveSharedALost({ reason: "destroyed", message: "lost sharedA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(sharedInitCalls).toBe(2));
            resolveSharedBPreSuper();
            await vi.waitFor(() => expect(sharedRestored).toEqual([sharedB]));
            expect(sharedIdx).toBe(2);
            expect(sharedRebuildSpy).toHaveBeenCalledTimes(1);

            // Second loss: a retained pre-loss method reference submitting BOTH a new GLSLang (fakeGlslangC) and
            // incompatible Tint C must stay on the public readiness path, reject atomically without acquiring a device
            // or installing fakeGlslangC, and a retained reference with compatible Tint B must wait for full rebuild.
            resolveSharedBLost({ reason: "destroyed", message: "lost sharedB" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(sharedInitCalls).toBe(3));
            await expect(savedSharedInitAsync.call(sharedEngine2, conflictingGlslang, conflictingTwgsl)).rejects.toThrow("shader compiler options");
            expect(sharedIdx).toBe(2);
            let savedTintJoinSettled = false;
            const sharedMatchingJoin = savedSharedInitAsync.call(sharedEngine2, undefined, { twgsl: fakeTintB }).then(() => {
                savedTintJoinSettled = true;
            });
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(savedTintJoinSettled).toBe(false);
            expect(sharedIdx).toBe(2);
            expect(sharedRebuildSpy).toHaveBeenCalledTimes(1);
            resolveSharedCPreSuper();
            await sharedMatchingJoin;
            expect(savedTintJoinSettled).toBe(true);
            expect(sharedRestored).toEqual([sharedB, sharedC]);
            expect(sharedRebuildSpy).toHaveBeenCalledTimes(2);
            expect(sharedIdx).toBe(3);

            await sharedEngine2.prepareGlslangAndTintAsync();
            expect((sharedEngine2 as any)._glslang).toBe(fakeGlslangA);
            expect((sharedEngine2 as any)._tintWASM.convertSpirV2WGSL(new Uint32Array([2]))).toBe("// wgsl from tint B");
            expect(fakeTintB.convertSpirV2WGSL).toHaveBeenCalledTimes(2);
            expect(fakeTintC.convertSpirV2WGSL).not.toHaveBeenCalled();

            // 3. Installation DURING the wait: reset shared Tint to null, have a WGSL-only subclass join recovery
            //    requesting fakeTintC while recovery is paused before super, then have another engine install fakeTintA
            //    through the real loader during that wait — the overlapping public call must reject instead of succeeding.
            (WebGPUTintWASM as any)._Twgsl = null;
            (WebGPUTintWASM as any)._LoadedTwgslOptions = undefined;
            let resolveRaceALost!: (info: GPUDeviceLostInfo) => void;
            let resolveRaceBPreSuper!: () => void;
            const raceA = makeMockDevice(
                "raceA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveRaceALost = resolve;
                }),
                200
            );
            const raceB = makeMockDevice("raceB", new Promise(() => {}), 200);
            const installerDev = makeMockDevice("installerDev", new Promise(() => {}), 200);
            const raceDevices = [raceA, installerDev, raceB];
            let raceIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: raceA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => raceDevices[raceIdx++]),
                    })),
                },
            });
            let raceInitCalls = 0;
            class RaceDeferredSubclassEngine extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++raceInitCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveRaceBPreSuper = resolve;
                        });
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const raceEngine = new RaceDeferredSubclassEngine(makeCanvas(), { doNotHandleContextLost: false });
            stubEngineHooks(raceEngine);
            const raceRestored: unknown[] = [];
            raceEngine.onContextRestoredObservable.add(() => {
                raceRestored.push((raceEngine as any)._device);
            });
            await raceEngine.initAsync();
            const installerEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
            stubEngineHooks(installerEngine);
            await installerEngine.initAsync(initialGlslang, initialTwgsl);

            resolveRaceALost({ reason: "destroyed", message: "lost raceA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(raceInitCalls).toBe(2));
            // Join before shared Tint is installed, requesting fakeTintC.
            const raceJoin = raceEngine.initAsync(undefined, conflictingTwgsl);
            // eslint-disable-next-line github/no-then
            raceJoin.catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 10));
            // Another engine installs fakeTintA via the real Tint loader DURING the wait.
            await installerEngine.prepareGlslangAndTintAsync();
            // Release recovery: raceEngine restores onto raceB, but raceJoin MUST reject because shared Tint is now fakeTintA.
            resolveRaceBPreSuper();
            await expect(raceJoin).rejects.toThrow("shader compiler options");
            expect(raceRestored).toEqual([raceB]);

            installerEngine.dispose();
            raceEngine.dispose();
            sharedEngine2.dispose();
            optEngine.dispose();
        } finally {
            (WebGPUTintWASM as any)._Twgsl = savedSharedTwgsl;
            (WebGPUTintWASM as any)._LoadedTwgslOptions = savedSharedTwgslOptions;
        }

        // 17f. Explicit recovery boundary without diagnostic stack inspection:
        // - A deferred `initAsync()` override on a non-extensible subclass instance that awaits setup and passes a
        //   fresh normalized GLSLang options object (forwarding twgslOptions or spreading glslangOptions) completes
        //   standalone recovery and keeps overlapping public calls (both `engine.initAsync()` and a pre-loss retained
        //   reference) in two-gate public-first order on the public readiness path — even when `Error.prepareStackTrace`
        //   throws unconditionally (never invoking stack formatting on the recovery or public join path).
        // - A synchronous override discarding both incoming arguments completes standalone and with an overlapping
        //   public join while `Error.prepareStackTrace` throws.
        // - Concurrent two-engine recovery (including engine A passing its own recovery options into engine B's
        //   `initAsync()`) stays isolated per attempt and completes with one replacement device, one rebuild, and one
        //   restoration notification per engine with `Error.prepareStackTrace` throwing.
        const savedSharedTwgsl17f = (WebGPUTintWASM as any)._Twgsl;
        const savedSharedTwgslOptions17f = (WebGPUTintWASM as any)._LoadedTwgslOptions;
        (WebGPUTintWASM as any)._Twgsl = null;
        (WebGPUTintWASM as any)._LoadedTwgslOptions = undefined;
        try {
            const errorCtor = Error as ErrorConstructor & { prepareStackTrace?: (err: Error, stackTraces: unknown[]) => unknown };
            const withThrowingPrepareStackTrace = async <T>(fn: (prepareStackTraceSpy: ReturnType<typeof vi.fn>) => Promise<T>): Promise<T> => {
                const savedDescriptor = Object.getOwnPropertyDescriptor(errorCtor, "prepareStackTrace");
                const prepareStackTraceSpy = vi.fn(() => {
                    throw new Error("Error.prepareStackTrace must not run during recovery join");
                });
                errorCtor.prepareStackTrace = prepareStackTraceSpy;
                try {
                    return await fn(prepareStackTraceSpy);
                } finally {
                    if (savedDescriptor) {
                        Object.defineProperty(errorCtor, "prepareStackTrace", savedDescriptor);
                    } else {
                        Reflect.deleteProperty(errorCtor, "prepareStackTrace");
                    }
                }
            };

            let resolveNormALost!: (info: GPUDeviceLostInfo) => void;
            let resolveNormBLost!: (info: GPUDeviceLostInfo) => void;
            let resolveNormSetup!: () => void;
            let resolveNormRecoveryGate!: () => void;
            let resolveNormPublicGate!: () => void;
            const normA = makeMockDevice(
                "normA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveNormALost = resolve;
                }),
                200
            );
            const normB = makeMockDevice(
                "normB",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveNormBLost = resolve;
                }),
                200
            );
            const normC = makeMockDevice("normC", new Promise(() => {}), 200);
            const normDevices = [normA, normB, normC];
            let normIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: normA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => normDevices[normIdx++]),
                    })),
                },
            });
            const normOldGlslang = { compileGLSL: vi.fn(() => new Uint32Array([10])) };
            const normFreshGlslang = { compileGLSL: vi.fn(() => new Uint32Array([11])) };
            const normFreshGlslangPromise = Promise.resolve(normFreshGlslang);
            const normTint = { convertSpirV2WGSL: vi.fn(() => "// norm tint") };
            let normInitCalls = 0;
            let normRecoveryGate: Promise<void> | null = null;
            let normPublicGate: Promise<void> | null = null;
            class NormalizingDeferredWebGPUEngine extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++normInitCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveNormSetup = resolve;
                        });
                        // Pass a fresh GLSLang options object (no spread) while forwarding twgslOptions.
                        await super.initAsync({ glslang: normFreshGlslangPromise, jsPath: glslangOptions?.jsPath }, twgslOptions);
                        return;
                    }
                    if (call === 3 && normRecoveryGate) {
                        await normRecoveryGate;
                        // Pass a fresh spread GLSLang options object while omitting twgslOptions.
                        await super.initAsync({ ...glslangOptions, glslang: normFreshGlslangPromise });
                        return;
                    }
                    if ((call === 4 || call === 5) && normPublicGate) {
                        await normPublicGate;
                        await super.initAsync({ ...glslangOptions, glslang: normFreshGlslangPromise });
                        return;
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const normEngine = new NormalizingDeferredWebGPUEngine(makeCanvas(), {
                doNotHandleContextLost: false,
                twgslOptions: { twgsl: normTint },
            });
            const savedNormInitAsync = normEngine.initAsync;
            const normRebuildSpy = stubEngineHooks(normEngine);
            const normRestored: unknown[] = [];
            let resolveNormBRestored!: () => void;
            let resolveNormCRestored!: () => void;
            const normBRestoredPromise = new Promise<void>((resolve) => {
                resolveNormBRestored = resolve;
            });
            const normCRestoredPromise = new Promise<void>((resolve) => {
                resolveNormCRestored = resolve;
            });
            normEngine.onContextRestoredObservable.add(() => {
                const restoredDevice = (normEngine as any)._device;
                normRestored.push(restoredDevice);
                if (restoredDevice === normB) {
                    resolveNormBRestored();
                } else if (restoredDevice === normC) {
                    resolveNormCRestored();
                }
            });

            await normEngine.initAsync({ glslang: Promise.resolve(normOldGlslang) }, { twgsl: normTint });
            expect((normEngine as any)._device).toBe(normA);
            expect(normIdx).toBe(1);

            // Standalone recovery with pre-super await + fresh GLSLang options while Error.prepareStackTrace throws.
            resolveNormALost({ reason: "destroyed", message: "lost normA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(normInitCalls).toBe(2));
            await withThrowingPrepareStackTrace(async (prepareStackTraceSpy) => {
                resolveNormSetup();
                await normBRestoredPromise;
                expect(prepareStackTraceSpy).not.toHaveBeenCalled();
            });
            expect(normRestored).toEqual([normB]);
            expect(normIdx).toBe(2);
            expect(normRebuildSpy).toHaveBeenCalledTimes(1);
            expect((normEngine as any)._device).toBe(normB);
            expect(Object.getOwnPropertyDescriptor(normEngine, "initAsync")).toBeUndefined();
            expect(Object.getOwnPropertySymbols((normEngine as any)._glslangOptions ?? {})).toEqual([]);

            // Make the initialized subclass instance non-extensible to verify recovery never patches `this.initAsync`
            // or adds own properties during subsequent recovery.
            Object.preventExtensions(normEngine);
            expect(Object.isExtensible(normEngine)).toBe(false);

            // Second loss with two independent gates in public-first order while `Error.prepareStackTrace` throws:
            // overlapping public calls (both normal virtual dispatch and a pre-loss retained reference) resume BEFORE
            // recovery, must not reject when stack formatting throws, must stay pending until full restoration, and
            // must settle cleanly with restoration once recovery completes.
            normRecoveryGate = new Promise<void>((resolve) => {
                resolveNormRecoveryGate = resolve;
            });
            normPublicGate = new Promise<void>((resolve) => {
                resolveNormPublicGate = resolve;
            });
            resolveNormBLost({ reason: "destroyed", message: "lost normB" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(normInitCalls).toBe(3));
            let normPublicSettled = false;
            let normSavedPublicSettled = false;
            const normOverlappingPublic = normEngine.initAsync().then(() => {
                normPublicSettled = true;
            });
            const normSavedOverlappingPublic = savedNormInitAsync.call(normEngine).then(() => {
                normSavedPublicSettled = true;
            });
            await vi.waitFor(() => expect(normInitCalls).toBe(5));
            await withThrowingPrepareStackTrace(async (prepareStackTraceSpy) => {
                resolveNormPublicGate();
                await new Promise((resolve) => setTimeout(resolve, 20));
                expect(normPublicSettled).toBe(false);
                expect(normSavedPublicSettled).toBe(false);
                expect(normIdx).toBe(2);
                expect(normRebuildSpy).toHaveBeenCalledTimes(1);

                resolveNormRecoveryGate();
                await Promise.all([normOverlappingPublic, normSavedOverlappingPublic, normCRestoredPromise]);
                expect(prepareStackTraceSpy).not.toHaveBeenCalled();
            });
            expect(normPublicSettled).toBe(true);
            expect(normSavedPublicSettled).toBe(true);
            expect(normRestored).toEqual([normB, normC]);
            expect(normIdx).toBe(3);
            expect(normRebuildSpy).toHaveBeenCalledTimes(2);
            expect((normEngine as any)._device).toBe(normC);

            // Lazy compiler load after restoration must use the normalized GLSLang instance.
            await normEngine.prepareGlslangAndTintAsync();
            expect((normEngine as any)._glslang).toBe(normFreshGlslang);
            normEngine.dispose();

            // Synchronous override discarding BOTH incoming arguments (with deferred post-super step):
            // works standalone and with an overlapping public join even when `Error.prepareStackTrace` throws.
            let resolveSyncDropALost!: (info: GPUDeviceLostInfo) => void;
            let resolveSyncDropPostSuper!: () => void;
            const syncDropA = makeMockDevice(
                "syncDropA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveSyncDropALost = resolve;
                }),
                200
            );
            const syncDropB = makeMockDevice("syncDropB", new Promise(() => {}), 200);
            const syncDropDevices = [syncDropA, syncDropB];
            let syncDropIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: syncDropA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => syncDropDevices[syncDropIdx++]),
                    })),
                },
            });
            let syncDropCalls = 0;
            let syncDropPostSuperEntered = false;
            class SyncDiscardArgsWebGPUEngine extends WebGPUEngine {
                public override async initAsync(): Promise<void> {
                    const call = ++syncDropCalls;
                    await super.initAsync({ glslang: normFreshGlslangPromise });
                    if (call === 2) {
                        syncDropPostSuperEntered = true;
                        await new Promise<void>((resolve) => {
                            resolveSyncDropPostSuper = resolve;
                        });
                    }
                }
            }
            const syncDropEngine = new SyncDiscardArgsWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
            const syncDropRebuildSpy = stubEngineHooks(syncDropEngine);
            const syncDropRestored: unknown[] = [];
            let resolveSyncDropRestored!: () => void;
            const syncDropRestoredPromise = new Promise<void>((resolve) => {
                resolveSyncDropRestored = resolve;
            });
            syncDropEngine.onContextRestoredObservable.add(() => {
                syncDropRestored.push((syncDropEngine as any)._device);
                resolveSyncDropRestored();
            });
            await syncDropEngine.initAsync();
            resolveSyncDropALost({ reason: "destroyed", message: "lost syncDropA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(syncDropPostSuperEntered).toBe(true));
            await withThrowingPrepareStackTrace(async (prepareStackTraceSpy) => {
                const syncDropPublicJoin = syncDropEngine.initAsync();
                resolveSyncDropPostSuper();
                await Promise.all([syncDropPublicJoin, syncDropRestoredPromise]);
                expect(prepareStackTraceSpy).not.toHaveBeenCalled();
            });
            expect(syncDropRestored).toEqual([syncDropB]);
            expect(syncDropIdx).toBe(2);
            expect(syncDropRebuildSpy).toHaveBeenCalledTimes(1);
            syncDropEngine.dispose();

            // Cross-engine concurrent recovery without diagnostic stack inspection:
            // when engine A and engine B recover simultaneously (even while `Error.prepareStackTrace` throws and
            // engine A passes its own recovery option object into engine B's `initAsync()`), attempt tokens remain
            // isolated per engine/attempt so engine A joins engine B's public path and both engines recover cleanly
            // with one replacement device, one rebuild, and one restoration notification each.
            let resolveCrossALost!: (info: GPUDeviceLostInfo) => void;
            let resolveCrossBLost!: (info: GPUDeviceLostInfo) => void;
            let resolveCrossBRecoveryGate!: () => void;
            const crossA1 = makeMockDevice(
                "crossA1",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveCrossALost = resolve;
                }),
                200
            );
            const crossA2 = makeMockDevice("crossA2", new Promise(() => {}), 200);
            const crossB1 = makeMockDevice(
                "crossB1",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveCrossBLost = resolve;
                }),
                200
            );
            const crossB2 = makeMockDevice("crossB2", new Promise(() => {}), 200);
            let crossBRef!: WebGPUEngine;
            let crossAJoinedB = false;
            let crossACalls = 0;
            let crossBCalls = 0;
            const crossDeviceQueue = [crossA1, crossB1, crossB2, crossA2];
            let crossQueueIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: crossA1.limits,
                        info: {},
                        requestDevice: vi.fn(async () => crossDeviceQueue[crossQueueIdx++]),
                    })),
                },
            });
            class CrossEngineA extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++crossACalls;
                    if (call === 2) {
                        await Promise.resolve();
                        // Reach into engineB.initAsync() (even forwarding engineA's recovery options) while engineB is gated.
                        await crossBRef.initAsync(glslangOptions);
                        crossAJoinedB = true;
                        await super.initAsync({ ...glslangOptions, glslang: normFreshGlslangPromise }, twgslOptions);
                        return;
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            class CrossEngineB extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++crossBCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveCrossBRecoveryGate = resolve;
                        });
                        await super.initAsync({ ...glslangOptions, glslang: normFreshGlslangPromise }, twgslOptions);
                        return;
                    }
                    if (call === 3) {
                        await Promise.resolve();
                        await super.initAsync({ ...glslangOptions, glslang: normFreshGlslangPromise }, twgslOptions);
                        return;
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const crossEngineA = new CrossEngineA(makeCanvas(), { doNotHandleContextLost: false });
            const crossEngineB = new CrossEngineB(makeCanvas(), { doNotHandleContextLost: false });
            crossBRef = crossEngineB;
            const crossARebuildSpy = stubEngineHooks(crossEngineA);
            const crossBRebuildSpy = stubEngineHooks(crossEngineB);
            const crossARestored: unknown[] = [];
            const crossBRestored: unknown[] = [];
            let resolveCrossARestored!: () => void;
            let resolveCrossBRestored!: () => void;
            const crossARestoredPromise = new Promise<void>((resolve) => {
                resolveCrossARestored = resolve;
            });
            const crossBRestoredPromise = new Promise<void>((resolve) => {
                resolveCrossBRestored = resolve;
            });
            crossEngineA.onContextRestoredObservable.add(() => {
                crossARestored.push((crossEngineA as any)._device);
                resolveCrossARestored();
            });
            crossEngineB.onContextRestoredObservable.add(() => {
                crossBRestored.push((crossEngineB as any)._device);
                resolveCrossBRestored();
            });

            await crossEngineA.initAsync();
            await crossEngineB.initAsync();
            expect((crossEngineA as any)._device).toBe(crossA1);
            expect((crossEngineB as any)._device).toBe(crossB1);

            resolveCrossBLost({ reason: "destroyed", message: "lost crossB1" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(crossBCalls).toBe(2));
            await withThrowingPrepareStackTrace(async (prepareStackTraceSpy) => {
                resolveCrossALost({ reason: "destroyed", message: "lost crossA1" } as GPUDeviceLostInfo);
                await new Promise((resolve) => setTimeout(resolve, 20));
                expect(crossBCalls).toBe(3);
                // crossEngineA's call to crossEngineB.initAsync() must stay on engineB's public join path (not steal engineB's recovery).
                expect(crossAJoinedB).toBe(false);
                expect(crossQueueIdx).toBe(2);
                expect(crossBRebuildSpy).toHaveBeenCalledTimes(0);

                resolveCrossBRecoveryGate();
                await Promise.all([crossBRestoredPromise, crossARestoredPromise]);
                expect(prepareStackTraceSpy).not.toHaveBeenCalled();
            });
            expect(crossBRestored).toEqual([crossB2]);
            expect(crossARestored).toEqual([crossA2]);
            expect(crossAJoinedB).toBe(true);
            expect(crossQueueIdx).toBe(4);
            expect(crossBRebuildSpy).toHaveBeenCalledTimes(1);
            expect(crossARebuildSpy).toHaveBeenCalledTimes(1);
            crossEngineA.dispose();
            crossEngineB.dispose();

            // 17g. An override that mutates the supplied compiler options object in place before forwarding to
            // `super.initAsync()` must have its edits preserved so lazy compiler loading after restoration uses the
            // edited compiler instance instead of silently reverting to the pre-loss compiler.
            (WebGPUTintWASM as any)._Twgsl = null;
            (WebGPUTintWASM as any)._LoadedTwgslOptions = undefined;
            let resolveMutALost!: (info: GPUDeviceLostInfo) => void;
            let resolveMutPreSuper!: () => void;
            const mutA = makeMockDevice(
                "mutA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveMutALost = resolve;
                }),
                200
            );
            const mutB = makeMockDevice("mutB", new Promise(() => {}), 200);
            const mutDevices = [mutA, mutB];
            let mutIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: mutA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => mutDevices[mutIdx++]),
                    })),
                },
            });
            const mutOldGlslang = { compileGLSL: vi.fn(() => new Uint32Array([20])) };
            const mutNewGlslang = { compileGLSL: vi.fn(() => new Uint32Array([21])) };
            const mutTint = { convertSpirV2WGSL: vi.fn(() => "// mut tint") };
            let mutInitCalls = 0;
            class InPlaceMutatingWebGPUEngine extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++mutInitCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveMutPreSuper = resolve;
                        });
                        if (glslangOptions) {
                            glslangOptions.glslang = Promise.resolve(mutNewGlslang);
                        }
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const mutEngine = new InPlaceMutatingWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
            const mutRebuildSpy = stubEngineHooks(mutEngine);
            const mutRestored: unknown[] = [];
            mutEngine.onContextRestoredObservable.add(() => {
                mutRestored.push((mutEngine as any)._device);
            });

            await mutEngine.initAsync({ glslang: Promise.resolve(mutOldGlslang) }, { twgsl: mutTint });
            expect((mutEngine as any)._device).toBe(mutA);
            expect((mutEngine as any)._workingGlslangAndTintPromise).toBeNull();

            resolveMutALost({ reason: "destroyed", message: "lost mutA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(mutInitCalls).toBe(2));
            resolveMutPreSuper();
            await vi.waitFor(() => expect(mutRestored).toEqual([mutB]));
            expect(mutIdx).toBe(2);
            expect(mutRebuildSpy).toHaveBeenCalledTimes(1);
            expect((mutEngine as any)._device).toBe(mutB);
            expect(Object.getOwnPropertySymbols((mutEngine as any)._glslangOptions ?? {})).toEqual([]);

            // Lazy compiler load after restoration must load `mutNewGlslang`, not `mutOldGlslang`.
            await mutEngine.prepareGlslangAndTintAsync();
            expect((mutEngine as any)._glslang).toBe(mutNewGlslang);
            expect((mutEngine as any)._glslang).not.toBe(mutOldGlslang);
            mutEngine.dispose();

            // 17h. Omitting an option (`super.initAsync(undefined, twgslOptions)`) during recovery when the constructor
            // supplied GLSLang A and initial `initAsync()` supplied GLSLang B must clear `_glslangOptions` so lazy
            // compiler loading falls back to constructor GLSLang A instead of silently retaining B.
            (WebGPUTintWASM as any)._Twgsl = null;
            (WebGPUTintWASM as any)._LoadedTwgslOptions = undefined;
            let resolveOmitALost!: (info: GPUDeviceLostInfo) => void;
            let resolveOmitPreSuper!: () => void;
            const omitA = makeMockDevice(
                "omitA",
                new Promise<GPUDeviceLostInfo>((resolve) => {
                    resolveOmitALost = resolve;
                }),
                200
            );
            const omitB = makeMockDevice("omitB", new Promise(() => {}), 200);
            const omitDevices = [omitA, omitB];
            let omitIdx = 0;
            vi.stubGlobal("navigator", {
                gpu: {
                    getPreferredCanvasFormat: () => "bgra8unorm",
                    requestAdapter: vi.fn(async () => ({
                        features: new Set<string>(),
                        limits: omitA.limits,
                        info: {},
                        requestDevice: vi.fn(async () => omitDevices[omitIdx++]),
                    })),
                },
            });
            const omitCtorGlslangA = { compileGLSL: vi.fn(() => new Uint32Array([30])) };
            const omitInitGlslangB = { compileGLSL: vi.fn(() => new Uint32Array([31])) };
            const omitTint = { convertSpirV2WGSL: vi.fn(() => "// omit tint") };
            let omitInitCalls = 0;
            class OmittingGlslangWebGPUEngine extends WebGPUEngine {
                public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                    const call = ++omitInitCalls;
                    if (call === 2) {
                        await new Promise<void>((resolve) => {
                            resolveOmitPreSuper = resolve;
                        });
                        await super.initAsync(undefined, twgslOptions);
                        return;
                    }
                    await super.initAsync(glslangOptions, twgslOptions);
                }
            }
            const omitEngine = new OmittingGlslangWebGPUEngine(makeCanvas(), {
                doNotHandleContextLost: false,
                glslangOptions: { glslang: Promise.resolve(omitCtorGlslangA) },
                twgslOptions: { twgsl: omitTint },
            });
            const omitRebuildSpy = stubEngineHooks(omitEngine);
            const omitRestored: unknown[] = [];
            omitEngine.onContextRestoredObservable.add(() => {
                omitRestored.push((omitEngine as any)._device);
            });

            await omitEngine.initAsync({ glslang: Promise.resolve(omitInitGlslangB) }, { twgsl: omitTint });
            expect((omitEngine as any)._device).toBe(omitA);
            expect((omitEngine as any)._workingGlslangAndTintPromise).toBeNull();

            resolveOmitALost({ reason: "destroyed", message: "lost omitA" } as GPUDeviceLostInfo);
            await vi.waitFor(() => expect(omitInitCalls).toBe(2));
            resolveOmitPreSuper();
            await vi.waitFor(() => expect(omitRestored).toEqual([omitB]));
            expect(omitIdx).toBe(2);
            expect(omitRebuildSpy).toHaveBeenCalledTimes(1);
            expect((omitEngine as any)._device).toBe(omitB);

            // Lazy compiler load must fall back to constructor GLSLang A, not initial initAsync GLSLang B.
            await omitEngine.prepareGlslangAndTintAsync();
            expect((omitEngine as any)._glslang).toBe(omitCtorGlslangA);
            expect((omitEngine as any)._glslang).not.toBe(omitInitGlslangB);
            omitEngine.dispose();

            // 17i. Diagnostic warning on deferred drop-both-args subclass override vs silence on normal overlapping public calls:
            // - A subclass override that awaits before `super.initAsync()` and drops both incoming option parameters
            //   joins active recovery while its override attempt has not yet started base init -> must emit Logger.Warn
            //   with actionable guidance instead of hanging silently.
            // - Normal overlapping public `initAsync()` calls when `initAsync` is not overridden OR when an override's
            //   base init has already started must NOT emit that warning.
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
            const getOverrideJoinWarnings = () => warnSpy.mock.calls.filter(([msg]) => /context-lost recovery.*super\.initAsync/i.test(String(msg)));
            try {
                // (a) Deferred drop-both-args subclass override -> warns when joining recovery before base init starts.
                let resolveDropALost!: (info: GPUDeviceLostInfo) => void;
                let resolveDropGate!: () => void;
                const dropA = makeMockDevice(
                    "dropA",
                    new Promise<GPUDeviceLostInfo>((resolve) => {
                        resolveDropALost = resolve;
                    }),
                    200
                );
                const dropB = makeMockDevice("dropB", new Promise(() => {}), 200);
                const dropDevices = [dropA, dropB];
                let dropIdx = 0;
                vi.stubGlobal("navigator", {
                    gpu: {
                        getPreferredCanvasFormat: () => "bgra8unorm",
                        requestAdapter: vi.fn(async () => ({
                            features: new Set<string>(),
                            limits: dropA.limits,
                            info: {},
                            requestDevice: vi.fn(async () => dropDevices[dropIdx++]),
                        })),
                    },
                });
                let dropCalls = 0;
                class DeferredDroppingWebGPUEngine extends WebGPUEngine {
                    public override async initAsync(): Promise<void> {
                        const call = ++dropCalls;
                        if (call === 2) {
                            await new Promise<void>((resolve) => {
                                resolveDropGate = resolve;
                            });
                        }
                        await super.initAsync();
                    }
                }
                const dropEngine = new DeferredDroppingWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
                stubEngineHooks(dropEngine);
                let dropRestored = false;
                dropEngine.onContextRestoredObservable.add(() => {
                    dropRestored = true;
                });

                await dropEngine.initAsync();
                expect((dropEngine as any)._device).toBe(dropA);
                expect(getOverrideJoinWarnings()).toHaveLength(0);

                resolveDropALost({ reason: "destroyed", message: "lost dropA" } as GPUDeviceLostInfo);
                await vi.waitFor(() => expect(dropCalls).toBe(2));
                expect(getOverrideJoinWarnings()).toHaveLength(0);

                // Resuming the deferred override calls `super.initAsync()` with neither option forwarded.
                resolveDropGate();
                await vi.waitFor(() => expect(getOverrideJoinWarnings()).toHaveLength(1));
                expect(dropRestored).toBe(false);
                // Dispose cleanly settles the hanging recovery promise so no pending promise leaks.
                dropEngine.dispose();
                await new Promise((resolve) => setTimeout(resolve, 0));

                // (b) Normal overlapping public `engine.initAsync()` when `initAsync` is NOT overridden -> no warning.
                warnSpy.mockClear();
                let resolvePlainALost!: (info: GPUDeviceLostInfo) => void;
                let resolvePlainDeviceB!: (device: unknown) => void;
                const plainA = makeMockDevice(
                    "plainA",
                    new Promise<GPUDeviceLostInfo>((resolve) => {
                        resolvePlainALost = resolve;
                    }),
                    200
                );
                const plainB = makeMockDevice("plainB", new Promise(() => {}), 200);
                let plainRequestCount = 0;
                vi.stubGlobal("navigator", {
                    gpu: {
                        getPreferredCanvasFormat: () => "bgra8unorm",
                        requestAdapter: vi.fn(async () => ({
                            features: new Set<string>(),
                            limits: plainA.limits,
                            info: {},
                            requestDevice: vi.fn(async () => {
                                plainRequestCount++;
                                if (plainRequestCount === 1) {
                                    return plainA;
                                }
                                return await new Promise((resolve) => {
                                    resolvePlainDeviceB = resolve;
                                });
                            }),
                        })),
                    },
                });
                const plainEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
                stubEngineHooks(plainEngine);
                const plainRestored: unknown[] = [];
                plainEngine.onContextRestoredObservable.add(() => {
                    plainRestored.push((plainEngine as any)._device);
                });

                await plainEngine.initAsync();
                resolvePlainALost({ reason: "destroyed", message: "lost plainA" } as GPUDeviceLostInfo);
                await vi.waitFor(() => expect(plainRequestCount).toBe(2));
                const plainOverlap = plainEngine.initAsync();
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(getOverrideJoinWarnings()).toHaveLength(0);
                resolvePlainDeviceB(plainB);
                await plainOverlap;
                expect(plainRestored).toEqual([plainB]);
                expect(getOverrideJoinWarnings()).toHaveLength(0);
                plainEngine.dispose();

                // (c) Normal overlapping public `engine.initAsync()` when `initAsync` IS overridden and base init already started -> no warning.
                warnSpy.mockClear();
                let resolveSubALost!: (info: GPUDeviceLostInfo) => void;
                let resolveSubDeviceB!: (device: unknown) => void;
                const subA = makeMockDevice(
                    "subA",
                    new Promise<GPUDeviceLostInfo>((resolve) => {
                        resolveSubALost = resolve;
                    }),
                    200
                );
                const subB = makeMockDevice("subB", new Promise(() => {}), 200);
                let subRequestCount = 0;
                vi.stubGlobal("navigator", {
                    gpu: {
                        getPreferredCanvasFormat: () => "bgra8unorm",
                        requestAdapter: vi.fn(async () => ({
                            features: new Set<string>(),
                            limits: subA.limits,
                            info: {},
                            requestDevice: vi.fn(async () => {
                                subRequestCount++;
                                if (subRequestCount === 1) {
                                    return subA;
                                }
                                return await new Promise((resolve) => {
                                    resolveSubDeviceB = resolve;
                                });
                            }),
                        })),
                    },
                });
                class ForwardingSubclassWebGPUEngine extends WebGPUEngine {
                    public override async initAsync(glslangOptions?: GlslangOptions, twgslOptions?: TwgslOptions): Promise<void> {
                        await super.initAsync(glslangOptions, twgslOptions);
                    }
                }
                const subEngine = new ForwardingSubclassWebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
                stubEngineHooks(subEngine);
                const subRestored: unknown[] = [];
                subEngine.onContextRestoredObservable.add(() => {
                    subRestored.push((subEngine as any)._device);
                });

                await subEngine.initAsync();
                resolveSubALost({ reason: "destroyed", message: "lost subA" } as GPUDeviceLostInfo);
                await vi.waitFor(() => expect(subRequestCount).toBe(2));
                const subOverlap = subEngine.initAsync();
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(getOverrideJoinWarnings()).toHaveLength(0);
                resolveSubDeviceB(subB);
                await subOverlap;
                expect(subRestored).toEqual([subB]);
                expect(getOverrideJoinWarnings()).toHaveLength(0);
                subEngine.dispose();
            } finally {
                warnSpy.mockRestore();
            }
        } finally {
            (WebGPUTintWASM as any)._Twgsl = savedSharedTwgsl17f;
            (WebGPUTintWASM as any)._LoadedTwgslOptions = savedSharedTwgslOptions17f;
        }

        // 18. WebGPUClearQuad retires its Effect through full lifecycle across repeated recovery (with real `_rebuildEffects`),
        // `releaseEffects()`, and `engine.dispose()` without leaking observers, `_compiledEffects` entries, or uniform buffers.
        cqSpy.mockRestore();
        let resolveCqLifeALost!: (info: GPUDeviceLostInfo) => void;
        let resolveCqLifeBLost!: (info: GPUDeviceLostInfo) => void;
        const cqLifeA = makeMockDevice(
            "cqLifeA",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveCqLifeALost = resolve;
            }),
            200
        );
        const cqLifeB = makeMockDevice(
            "cqLifeB",
            new Promise<GPUDeviceLostInfo>((resolve) => {
                resolveCqLifeBLost = resolve;
            }),
            200
        );
        const cqLifeC = makeMockDevice("cqLifeC", new Promise(() => {}), 200);
        const cqLifeDevices = [cqLifeA, cqLifeB, cqLifeC];
        let cqLifeIdx = 0;
        vi.stubGlobal("navigator", {
            gpu: {
                getPreferredCanvasFormat: () => "bgra8unorm",
                requestAdapter: vi.fn(async () => ({
                    features: new Set<string>(),
                    limits: cqLifeA.limits,
                    info: {},
                    requestDevice: vi.fn(async () => cqLifeDevices[cqLifeIdx++]),
                })),
            },
        });
        // Restore LoadShadersAsync so real clearQuad WGSL shaders compile into real UniformBuffers.
        vi.mocked(WebGPUClearQuad.LoadShadersAsync).mockRestore();
        const cqLifeEngine = new WebGPUEngine(makeCanvas(), { doNotHandleContextLost: false });
        vi.spyOn(cqLifeEngine as any, "_initializeContextAndSwapChain").mockImplementation(() => {});
        vi.spyOn(cqLifeEngine as any, "_initializeMainAttachments").mockImplementation(() => {});
        vi.spyOn(cqLifeEngine, "resize").mockImplementation(() => {});
        vi.spyOn(cqLifeEngine, "createDrawContext").mockReturnValue({} as any);
        vi.spyOn(cqLifeEngine, "createMaterialContext").mockReturnValue({} as any);
        vi.spyOn(cqLifeEngine, "createImageBitmap").mockResolvedValue(createFakeBitmap("cqLifeProbe"));
        const cqLifeRestored: unknown[] = [];
        cqLifeEngine.onContextRestoredObservable.add(() => {
            cqLifeRestored.push((cqLifeEngine as any)._device);
        });

        await cqLifeEngine.initAsync();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect((cqLifeEngine as any)._clearQuad._effect.isReady()).toBe(true);
        expect((cqLifeEngine as any)._clearQuad._effect.getCompilationError()).toBe("");
        expect(Object.keys((cqLifeEngine as any)._compiledEffects)).toEqual([]);
        expect(cqLifeEngine.onReleaseEffectsObservable.observers).toHaveLength(1);
        expect((cqLifeEngine as any)._uniformBuffers).toHaveLength(1);
        expect((cqLifeEngine as any)._uniformBuffers[0].getBuffer().underlyingResource.owner).toBe("cqLifeA");

        // A distinct public cached effect created under the same shader name ("clearQuad") must remain separate
        // from `_clearQuad._effect`, must not be evicted when `_clearQuad` is disposed on recovery, and must still
        // be rebuilt onto the new device by `_rebuildEffects()`.
        const publicClearEffect = cqLifeEngine.createEffect(
            "clearQuad",
            [],
            ["color", "depthValue"],
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            ShaderLanguage.WGSL
        );
        await publicClearEffect.whenCompiledAsync();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(publicClearEffect.isReady()).toBe(true);
        expect(publicClearEffect.getCompilationError()).toBe("");
        expect(publicClearEffect).not.toBe((cqLifeEngine as any)._clearQuad._effect);
        expect((cqLifeEngine as any)._compiledEffects[publicClearEffect.key]).toBe(publicClearEffect);
        const publicClearCompileSpy = vi.spyOn(publicClearEffect, "_prepareEffect");

        // Recovery A -> B runs real `_rebuildGraphicsResources()` / `_rebuildEffects()`:
        // the distinct cached public effect is still in `_compiledEffects` and rebuilt onto cqLifeB,
        // while `_clearQuad`'s private effect is recreated once without leaking observers or uniform buffers.
        resolveCqLifeALost({ reason: "destroyed", message: "lost cqLifeA" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(cqLifeRestored).toEqual([cqLifeB]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect((cqLifeEngine as any)._clearQuad._effect.isReady()).toBe(true);
        expect((cqLifeEngine as any)._clearQuad._effect.getCompilationError()).toBe("");
        expect(publicClearEffect.isReady()).toBe(true);
        expect(publicClearEffect.getCompilationError()).toBe("");
        expect((cqLifeEngine as any)._compiledEffects[publicClearEffect.key]).toBe(publicClearEffect);
        expect(publicClearEffect).not.toBe((cqLifeEngine as any)._clearQuad._effect);
        expect(publicClearCompileSpy).toHaveBeenCalledTimes(1);
        expect((cqLifeEngine as any)._uniformBuffers.every((ub: any) => ub.getBuffer().underlyingResource.owner === "cqLifeB")).toBe(true);
        publicClearCompileSpy.mockRestore();
        publicClearEffect.dispose(true);
        expect(Object.keys((cqLifeEngine as any)._compiledEffects)).toEqual([]);
        await vi.waitFor(() => expect(cqLifeEngine.onReleaseEffectsObservable.observers).toHaveLength(1));
        expect((cqLifeEngine as any)._uniformBuffers).toHaveLength(1);
        expect((cqLifeEngine as any)._uniformBuffers[0].getBuffer().underlyingResource.owner).toBe("cqLifeB");

        // Calling `releaseEffects()` followed by recovery B -> C still releases B's uniform buffer cleanly.
        cqLifeEngine.releaseEffects();
        expect(cqLifeEngine.onReleaseEffectsObservable.hasObservers()).toBe(false);
        resolveCqLifeBLost({ reason: "destroyed", message: "lost cqLifeB" } as GPUDeviceLostInfo);
        await vi.waitFor(() => expect(cqLifeRestored).toEqual([cqLifeB, cqLifeC]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect((cqLifeEngine as any)._clearQuad._effect.isReady()).toBe(true);
        expect((cqLifeEngine as any)._clearQuad._effect.getCompilationError()).toBe("");
        expect(Object.keys((cqLifeEngine as any)._compiledEffects)).toEqual([]);
        expect(cqLifeEngine.onReleaseEffectsObservable.observers).toHaveLength(1);
        expect((cqLifeEngine as any)._uniformBuffers).toHaveLength(1);
        expect((cqLifeEngine as any)._uniformBuffers[0].getBuffer().underlyingResource.owner).toBe("cqLifeC");

        cqLifeEngine.dispose();
        expect(cqLifeEngine.onReleaseEffectsObservable.hasObservers()).toBe(false);
        await vi.waitFor(() => expect(cqLifeEngine.onReleaseEffectsObservable.observers).toHaveLength(0));
        expect((cqLifeEngine as any)._uniformBuffers).toHaveLength(0);
    });
});
