import { afterEach, describe, expect, it, vi } from "vitest";
import * as WebGPUConstants from "core/Engines/WebGPU/webgpuConstants";
import { type IDecodedPixels, WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { FromHalfFloat } from "core/Misc/halfFloat";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";

// A decoded image as a decoder record, not an instance of the platform's ImageData class.
function CreateDecodedPixels(width: number, height: number, data: number[]): IDecodedPixels {
    return { width, height, data: new Uint8ClampedArray(data), colorSpace: "srgb" };
}

// The unit tests run without a DOM; this stands in for the platform's ImageData class, whose data getter, like a
// platform attribute getter, rejects any other object.
class FakeImageData {
    readonly #data: Uint8ClampedArray;
    public readonly colorSpace = "srgb";
    public constructor(
        data: Uint8ClampedArray,
        public readonly width: number,
        public readonly height: number
    ) {
        this.#data = data;
    }
    public get data(): Uint8ClampedArray {
        return this.#data;
    }
}

// A manager on a device that only records uploads. Without copyExternalImageToTexture, the device is like the
// WebGPU hosts that can't copy external images.
function CreateManager(withCopyExternalImage: boolean) {
    // The internal pipelines need a full engine to preprocess their shaders.
    vi.spyOn(WebGPUTextureManager.prototype as any, "_getPipeline").mockReturnValue([{}, {}]);
    const queue: Partial<GPUQueue> = { writeTexture: vi.fn(), submit: vi.fn() };
    if (withCopyExternalImage) {
        queue.copyExternalImageToTexture = vi.fn();
    }
    const device = {
        createSampler: vi.fn(() => ({})),
        // Used by the external video pipeline, which some versions compile on construction.
        createShaderModule: vi.fn(() => ({})),
        createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: () => ({}) })),
        queue,
    } as unknown as GPUDevice;
    const bufferManager = { createBuffer: vi.fn(() => ({ underlyingResource: {} })) } as any;
    const manager = new WebGPUTextureManager({} as any, device, bufferManager, []);
    return { manager, queue: queue as GPUQueue };
}

// Returns the bytes of the single writeTexture upload.
function UploadedBytes(queue: GPUQueue): Uint8Array {
    expect(queue.writeTexture).toHaveBeenCalledOnce();
    const data = vi.mocked(queue.writeTexture).mock.calls[0][1] as Uint8Array;
    expect(data).toBeInstanceOf(Uint8Array);
    return data;
}

describe("WebGPUTextureManager ImageData uploads", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("recognizes decoded pixels", () => {
        expect(WebGPUTextureHelper.IsDecodedPixels(CreateDecodedPixels(1, 1, [0, 0, 0, 0]))).toBe(true);
        expect(WebGPUTextureHelper.IsDecodedPixels({ width: 1, height: 1, close: () => {} })).toBe(false);
        expect(WebGPUTextureHelper.IsDecodedPixels({ width: 1, height: 1 })).toBe(false);
        expect(WebGPUTextureHelper.IsDecodedPixels(new Uint8Array(4))).toBe(false);
        expect(WebGPUTextureHelper.IsDecodedPixels(undefined)).toBe(false);
        expect(WebGPUTextureHelper.IsDecodedPixels({ data: new Uint8ClampedArray(4) })).toBe(false);
        expect(WebGPUTextureHelper.IsDecodedPixels({ width: 1.5, height: 1, data: new Uint8ClampedArray(4) })).toBe(false);
    });

    it("tells platform ImageData from decoder records shaped or tagged like it", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const tagged = { ...CreateDecodedPixels(1, 1, [1, 2, 3, 4]), [Symbol.toStringTag]: "ImageData" };

        expect(WebGPUTextureHelper.IsPlatformImageData(new FakeImageData(new Uint8ClampedArray(4), 1, 1))).toBe(true);
        expect(WebGPUTextureHelper.IsPlatformImageData(CreateDecodedPixels(1, 1, [1, 2, 3, 4]))).toBe(false);
        expect(WebGPUTextureHelper.IsPlatformImageData(tagged)).toBe(false);
        vi.unstubAllGlobals();
        expect(WebGPUTextureHelper.IsPlatformImageData(new FakeImageData(new Uint8ClampedArray(4), 1, 1))).toBe(false);
    });

    it("copies ImageData with copyExternalImageToTexture when the device supports it", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1) as unknown as ImageData;

        manager.updateTexture(image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA16Float, 0, 0, true);

        expect(queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
        expect(vi.mocked(queue.copyExternalImageToTexture).mock.calls[0][0]).toEqual({ source: image, flipY: true });
        expect(queue.writeTexture).not.toHaveBeenCalled();
    });

    it.each([
        ["a decoder record", false],
        ["a decoder record tagged as ImageData", true],
    ])("uploads %s as raw data even when the device has copyExternalImageToTexture", (_name, tagged) => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const record = CreateDecodedPixels(1, 2, [1, 2, 3, 4, 5, 6, 7, 8]);
        const image = tagged ? { ...record, [Symbol.toStringTag]: "ImageData" } : record;

        manager.updateTexture(image, {} as GPUTexture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, true);

        // copyExternalImageToTexture rejects sources that are not real ImageData.
        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(Array.from(UploadedBytes(queue))).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
    });

    it("copies a polyfilled ImageData that copyExternalImageToTexture rejects as raw data", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        vi.mocked(queue.copyExternalImageToTexture).mockImplementation(() => {
            throw new TypeError("not an external image");
        });
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]), 1, 2) as unknown as ImageData;

        manager.updateTexture(image, {} as GPUTexture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, true);

        expect(queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
        expect(Array.from(UploadedBytes(queue))).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
    });

    it("rethrows other errors of copyExternalImageToTexture", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        vi.mocked(queue.copyExternalImageToTexture).mockImplementation(() => {
            throw new Error("device lost");
        });
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1) as unknown as ImageData;

        expect(() => manager.updateTexture(image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow("device lost");
        expect(queue.writeTexture).not.toHaveBeenCalled();
    });

    it.each([
        ["a platform ImageData", true],
        ["a decoder record", false],
    ])("rejects %s for more than one layer without submitting a copy", (_name, platform) => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const image = platform ? (new FakeImageData(new Uint8ClampedArray(4), 1, 1) as unknown as ImageData) : CreateDecodedPixels(1, 1, [1, 2, 3, 4]);

        expect(() => manager.updateTexture(image, {} as GPUTexture, 1, 1, 2, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/single layer/);
        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(queue.writeTexture).not.toHaveBeenCalled();
    });

    it.each([WebGPUConstants.TextureFormat.RGBA8Unorm, WebGPUConstants.TextureFormat.RGBA8UnormSRGB])(
        "writes ImageData bytes unchanged to a %s texture without copyExternalImageToTexture",
        (format) => {
            const { manager, queue } = CreateManager(false);

            // Two rows, of which the upload covers the first.
            const image = CreateDecodedPixels(1, 2, [0, 127, 255, 64, 9, 9, 9, 9]);

            manager.updateTexture(image, {} as GPUTexture, 1, 1, 1, format);

            const bytes = UploadedBytes(queue);
            expect(Array.from(bytes)).toEqual([0, 127, 255, 64]);
            // The pixels are uploaded without a copy.
            expect(bytes.buffer).toBe(image.data.buffer);
        }
    );

    it("converts ImageData to half floats for an RGBA16F texture without copyExternalImageToTexture", () => {
        const { manager, queue } = CreateManager(false);

        manager.updateTexture(CreateDecodedPixels(1, 1, [0, 127, 255, 64]), {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA16Float);

        const bytes = UploadedBytes(queue);
        expect(bytes.byteLength).toBe(8);
        const values = Array.from(new Uint16Array(bytes.buffer, bytes.byteOffset, 4), FromHalfFloat);
        expect(values[0]).toBe(0);
        expect(values[1]).toBeCloseTo(127 / 255, 3);
        expect(values[2]).toBe(1);
        expect(values[3]).toBeCloseTo(64 / 255, 3);
    });

    it("reads the channels of a signed byte decoder record as unsigned bytes", () => {
        const { manager, queue } = CreateManager(false);
        const image = { width: 1, height: 1, data: new Int8Array([-1, -1, -1, -128]) };

        manager.updateTexture(image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA32Float);

        const bytes = UploadedBytes(queue);
        expect(Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, 4))).toEqual([1, 1, 1, Math.fround(128 / 255)]);
    });

    it("converts ImageData to floats for an RGBA32F texture without copyExternalImageToTexture", () => {
        const { manager, queue } = CreateManager(false);

        manager.updateTexture(CreateDecodedPixels(1, 1, [0, 127, 255, 64]), {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA32Float);

        const bytes = UploadedBytes(queue);
        expect(Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, 4))).toEqual([0, Math.fround(127 / 255), 1, Math.fround(64 / 255)]);
    });

    it("uploads only the requested region of a larger ImageData", () => {
        const { manager, queue } = CreateManager(false);
        // Three pixels wide and two high; the upload covers the left two columns of both rows.
        const image = CreateDecodedPixels(3, 2, [1, 1, 1, 1, 2, 2, 2, 2, 9, 9, 9, 9, 3, 3, 3, 3, 4, 4, 4, 4, 9, 9, 9, 9]);

        manager.updateTexture(image, {} as GPUTexture, 2, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm);

        expect(Array.from(UploadedBytes(queue))).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]);
        expect(vi.mocked(queue.writeTexture).mock.calls[0][2]).toMatchObject({ bytesPerRow: 8, rowsPerImage: 2 });
    });

    it.each([
        ["an internal texture", true],
        ["a GPU texture", false],
    ])("flips and premultiplies ImageData on the CPU for %s without copyExternalImageToTexture", (_name, internal) => {
        const { manager, queue } = CreateManager(false);
        const invertYPreMultiplyAlpha = vi.spyOn(manager, "invertYPreMultiplyAlpha");
        const texture = internal ? ({ dispose: vi.fn(), _hardwareTexture: { underlyingResource: {} }, width: 1, height: 2 } as unknown as InternalTexture) : ({} as GPUTexture);
        // One column, two rows: opaque white on top, half-transparent red below.
        const image = CreateDecodedPixels(1, 2, [255, 255, 255, 255, 255, 0, 0, 128]);

        manager.updateTexture(image, texture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, true, true);

        expect(Array.from(UploadedBytes(queue))).toEqual([128, 0, 0, 128, 255, 255, 255, 255]);
        expect(invertYPreMultiplyAlpha).not.toHaveBeenCalled();
    });

    it("flips RGBA8 ImageData rows without converting them without copyExternalImageToTexture", () => {
        const { manager, queue } = CreateManager(false);

        manager.updateTexture(CreateDecodedPixels(1, 2, [1, 2, 3, 4, 5, 6, 7, 8]), {} as GPUTexture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, true);

        expect(Array.from(UploadedBytes(queue))).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
    });

    it.each([
        [WebGPUConstants.TextureFormat.RGBA8UnormSRGB, [128, 0, 0, 128]],
        [WebGPUConstants.TextureFormat.RGBA32Float, [Math.fround(128 / 255), 0, 0, Math.fround(128 / 255)]],
    ])("premultiplies the stored values of a %s texture without copyExternalImageToTexture", (format, expected) => {
        const { manager, queue } = CreateManager(false);

        manager.updateTexture(CreateDecodedPixels(1, 1, [255, 0, 0, 128]), {} as GPUTexture, 1, 1, 1, format, 0, 0, false, true);

        const bytes = UploadedBytes(queue);
        const values = format === WebGPUConstants.TextureFormat.RGBA32Float ? new Float32Array(bytes.buffer, bytes.byteOffset, 4) : bytes;
        expect(Array.from(values)).toEqual(expected);
    });

    it("writes an ImageData region at the requested offset without copyExternalImageToTexture", () => {
        const { manager, queue } = CreateManager(false);

        manager.updateTexture(CreateDecodedPixels(1, 1, [1, 2, 3, 4]), {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 2, 3, true, false, 5, 6);

        expect(vi.mocked(queue.writeTexture).mock.calls[0][0]).toMatchObject({ origin: { x: 5, y: 6, z: 2 }, mipLevel: 3 });
        expect(Array.from(UploadedBytes(queue))).toEqual([1, 2, 3, 4]);
    });

    it("rejects ImageData it can't convert without copyExternalImageToTexture", () => {
        const { manager, queue } = CreateManager(false);

        expect(() => manager.updateTexture(CreateDecodedPixels(1, 1, [1, 2, 3, 4]), {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.BGRA8Unorm)).toThrow(/bgra8unorm/);
        expect(() => manager.updateTexture(CreateDecodedPixels(1, 1, [1, 2, 3, 4]), {} as GPUTexture, 2, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/smaller/);
        const displayP3Image = { ...CreateDecodedPixels(1, 1, [1, 2, 3, 4]), colorSpace: "display-p3" as const };
        expect(() => manager.updateTexture(displayP3Image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/display-p3/);
        // A decoder view shorter than its dimensions, backed by a larger buffer.
        const shortImage = { width: 1, height: 2, data: new Uint8ClampedArray(new ArrayBuffer(16), 0, 4) };
        expect(() => manager.updateTexture(shortImage, {} as GPUTexture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/fewer/);
        // Pixels without dimensions are not treated as decoded pixels at all.
        const noDimensions = { data: new Uint8ClampedArray(4) } as unknown as IDecodedPixels;
        expect(() => manager.updateTexture(noDimensions, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow();
        const float16Image = { width: 1, height: 1, data: new Uint16Array(4) };
        expect(() => manager.updateTexture(float16Image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA16Float)).toThrow(/8-bit/);
        const dataViewImage = { width: 1, height: 1, data: new DataView(new ArrayBuffer(4)) };
        expect(() => manager.updateTexture(dataViewImage, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/8-bit/);
        expect(queue.writeTexture).not.toHaveBeenCalled();
    });
});

describe("WebGPUEngine ImageData texture loading", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // A texture helper stub whose GPU textures are plain wrappers.
    function CreateTextureHelper(updateTexture: () => void) {
        return {
            createGPUTextureForInternalTexture: vi.fn((texture: InternalTexture) => {
                const wrapper = { underlyingResource: {}, format: WebGPUConstants.TextureFormat.RGBA8Unorm };
                texture._hardwareTexture = wrapper as any;
                return wrapper;
            }),
            updateTexture: vi.fn(updateTexture),
            releaseHardwareTexture: vi.fn(),
        };
    }

    it("releases the GPU texture of a failed upload so that a fallback load uploads again", () => {
        // createTexture hands its preparation callback to _createTextureBase, which a fallback load calls again with the same texture.
        let prepareTexture!: (...args: unknown[]) => void;
        const texture = { format: -1, type: -1, depth: 1, _hardwareTexture: null, onLoadedObservable: { notifyObservers: vi.fn(), clear: vi.fn() } } as unknown as InternalTexture;
        const failingHelper = CreateTextureHelper(() => {
            throw new Error("upload failed");
        });
        const engine = {
            _textureHelper: failingHelper,
            _createTextureBase: (...args: unknown[]) => {
                prepareTexture = args[7] as typeof prepareTexture;
                return texture;
            },
        };
        WebGPUEngine.prototype.createTexture.call(engine, "image.png", true, false, null);
        const process = () => false;

        expect(() => prepareTexture(texture, ".png", null, CreateDecodedPixels(1, 1, [1, 2, 3, 4]), false, true, false, process)).toThrow("upload failed");

        const failedWrapper = failingHelper.createGPUTextureForInternalTexture.mock.results[0].value;
        expect(texture._hardwareTexture).toBeNull();
        expect(failingHelper.releaseHardwareTexture).toHaveBeenCalledWith(failedWrapper);
        expect(texture.isReady).not.toBe(true);

        const fallbackHelper = CreateTextureHelper(() => {});
        engine._textureHelper = fallbackHelper;
        prepareTexture(texture, ".png", null, CreateDecodedPixels(1, 1, [5, 6, 7, 8]), false, true, false, process);

        expect(fallbackHelper.createGPUTextureForInternalTexture).toHaveBeenCalledOnce();
        expect(fallbackHelper.updateTexture).toHaveBeenCalledOnce();
        expect(texture.isReady).toBe(true);
    });

    it("uploads ImageData to a texture on hosts without HTMLImageElement", () => {
        expect(typeof HTMLImageElement).toBe("undefined");
        const helper = CreateTextureHelper(() => {});
        const texture = { width: 1, height: 2, depth: 1, invertY: true, _hardwareTexture: null } as unknown as InternalTexture;
        const image = CreateDecodedPixels(1, 2, [1, 2, 3, 4, 5, 6, 7, 8]);

        WebGPUEngine.prototype._uploadImageToTexture.call({ _textureHelper: helper } as unknown as WebGPUEngine, texture, image as unknown as ImageBitmap, 0, 0);

        expect(helper.updateTexture).toHaveBeenCalledWith(image, texture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, true, false, 0, 0);
    });
});
