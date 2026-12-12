import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as WebGPUConstants from "core/Engines/WebGPU/webgpuConstants";
import { type IDecodedPixels, WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { type InternalTexture } from "core/Materials/Textures/internalTexture";
import { FromHalfFloat } from "core/Misc/halfFloat";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { AbstractEngine, type ISceneLike } from "core/Engines/abstractEngine.pure";
import { EngineFunctionContext } from "core/Engines/abstractEngine.functions";
import { Constants } from "core/Engines/constants";
import { EngineStore } from "core/Engines/engineStore";
import { LoadImage } from "core/Misc/fileTools.pure";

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
function CreateManager(withCopyExternalImage: boolean, enabledExtensions: string[] = []) {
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
    const manager = new WebGPUTextureManager({} as any, device, bufferManager, enabledExtensions as GPUFeatureName[]);
    return { manager, queue: queue as GPUQueue };
}

// Returns the bytes of the single writeTexture upload.
function UploadedBytes(queue: GPUQueue): Uint8Array {
    expect(queue.writeTexture).toHaveBeenCalledOnce();
    const data = vi.mocked(queue.writeTexture).mock.calls[0][1] as Uint8Array;
    expect(data).toBeInstanceOf(Uint8Array);
    return data;
}

// A promise that records the promises chained from it, so that a test can follow a callback chain it doesn't hold.
class ChainedPromise<T> extends Promise<T> {
    public static Chain: Promise<unknown>[] = [];
    public constructor(executor: (resolve: (value: T | PromiseLike<T>) => void, reject: (reason?: unknown) => void) => void) {
        super(executor);
        ChainedPromise.Chain.push(this);
    }
}

// Waits for the last promise chained so far, and returns its rejection reason, or null if it resolves.
async function LastChainedRejectionAsync(): Promise<unknown> {
    const last = ChainedPromise.Chain[ChainedPromise.Chain.length - 1];
    return await last.then(
        () => null,
        (reason: unknown) => reason
    );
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
        // Malformed records are decoded pixels too, so that they are rejected rather than taken for a size placeholder.
        expect(WebGPUTextureHelper.IsDecodedPixels({ data: new Uint8ClampedArray(4) })).toBe(true);
        expect(WebGPUTextureHelper.IsDecodedPixels({ width: 1.5, height: 1, data: new Uint8ClampedArray(4) })).toBe(true);
    });

    it.each([
        ["no width", { height: 1, data: new Uint8ClampedArray(4) }, /positive integer/],
        ["a fractional width", { width: 1.5, height: 1, data: new Uint8ClampedArray(6) }, /positive integer/],
        ["a zero height", { width: 1, height: 0, data: new Uint8ClampedArray(0) }, /positive integer/],
        ["a negative width", { width: -1, height: -1, data: new Uint8ClampedArray(4) }, /positive integer/],
        ["too few values", { width: 2, height: 2, data: new Uint8ClampedArray(new ArrayBuffer(64), 0, 12) }, /need 16 values, not 12/],
        ["too many values", { width: 1, height: 1, data: new Uint8ClampedArray(8) }, /need 4 values, not 8/],
        ["a DataView", { width: 1, height: 1, data: new DataView(new ArrayBuffer(4)) }, /need 4 values, not undefined/],
    ])("rejects decoded pixels with %s", (_name, pixels, message) => {
        expect(() => WebGPUTextureHelper.ValidateDecodedPixels(pixels as IDecodedPixels)).toThrow(message);
    });

    it("accepts decoded pixels with four values per pixel", () => {
        expect(() => WebGPUTextureHelper.ValidateDecodedPixels(CreateDecodedPixels(1, 2, [1, 2, 3, 4, 5, 6, 7, 8]))).not.toThrow();
        expect(() => WebGPUTextureHelper.ValidateDecodedPixels({ width: 1, height: 1, data: new Int8Array(4) })).not.toThrow();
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

    it("writes ImageData to an integer texture as raw data even when the device has copyExternalImageToTexture", () => {
        // copyExternalImageToTexture can't copy to an integer texture, and reports it as a validation error, not an exception.
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]), 1, 2) as unknown as ImageData;

        manager.updateTexture(image, {} as GPUTexture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Uint, 0, 0, true);

        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(Array.from(UploadedBytes(queue))).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
    });

    // A texture wrapped as wrapWebGPUTexture wraps it.
    function WrapTexture(usage: number) {
        return { dispose: () => {}, _hardwareTexture: { underlyingResource: { usage } } } as unknown as InternalTexture;
    }

    it.each([
        ["a platform ImageData", () => new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4, 5, 6, 7, 8]), 1, 2)],
        ["a decoder record", () => CreateDecodedPixels(1, 2, [1, 2, 3, 4, 5, 6, 7, 8])],
    ])("writes %s as raw data to a wrapped texture that can't be rendered to", (_name, createSource) => {
        // copyExternalImageToTexture also needs the render attachment usage, and reports its absence as a validation error.
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const texture = WrapTexture(WebGPUConstants.TextureUsage.CopyDst | WebGPUConstants.TextureUsage.TextureBinding);

        manager.updateTexture(createSource() as unknown as ImageData, texture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm, 0, 0, true);

        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(Array.from(UploadedBytes(queue))).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
    });

    it("copies ImageData externally to a wrapped texture that can be rendered and copied to", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const texture = WrapTexture(WebGPUConstants.TextureUsage.CopyDst | WebGPUConstants.TextureUsage.TextureBinding | WebGPUConstants.TextureUsage.RenderAttachment);
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1) as unknown as ImageData;

        manager.updateTexture(image, texture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm);

        expect(queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
        expect(queue.writeTexture).not.toHaveBeenCalled();
    });

    it.each([
        [WebGPUConstants.TextureFormat.RGBA16Unorm, WebGPUConstants.FeatureName.TextureFormatsTier1, true],
        [WebGPUConstants.TextureFormat.RGBA16Unorm, WebGPUConstants.FeatureName.TextureFormatsTier1, false],
        [WebGPUConstants.TextureFormat.RG11B10UFloat, WebGPUConstants.FeatureName.RG11B10UFloatRenderable, true],
        [WebGPUConstants.TextureFormat.RG11B10UFloat, WebGPUConstants.FeatureName.RG11B10UFloatRenderable, false],
    ])("copies ImageData to a %s texture externally only with %s (enabled: %s)", (format, feature, enabled) => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true, enabled ? [feature] : []);
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1) as unknown as ImageData;

        const upload = () => manager.updateTexture(image, {} as GPUTexture, 1, 1, 1, format);

        if (enabled) {
            upload();
            expect(queue.copyExternalImageToTexture).toHaveBeenCalledOnce();
        } else {
            // Without the feature, the texture can't be a destination, and the raw data upload doesn't take the format.
            expect(upload).toThrow(format);
            expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        }
    });

    it("rejects ImageData for a format that neither copyExternalImageToTexture nor the raw data upload takes", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { manager, queue } = CreateManager(true);
        const image = new FakeImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1) as unknown as ImageData;

        expect(() => manager.updateTexture(image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA16Uint)).toThrow(/rgba16uint/);
        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(queue.writeTexture).not.toHaveBeenCalled();
    });

    it("classifies the source once, and checks for copyExternalImageToTexture before checking for a platform ImageData", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const isDecodedPixels = vi.spyOn(WebGPUTextureHelper, "IsDecodedPixels");
        const isPlatformImageData = vi.spyOn(WebGPUTextureHelper, "IsPlatformImageData");
        const { manager } = CreateManager(false);

        manager.updateTexture(CreateDecodedPixels(1, 1, [1, 2, 3, 4]), {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm);

        expect(isDecodedPixels).toHaveBeenCalledOnce();
        expect(isPlatformImageData).not.toHaveBeenCalled();
    });

    it("rejects ImageData it can't convert without copyExternalImageToTexture", () => {
        const { manager, queue } = CreateManager(false);

        expect(() => manager.updateTexture(CreateDecodedPixels(1, 1, [1, 2, 3, 4]), {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.BGRA8Unorm)).toThrow(/bgra8unorm/);
        expect(() => manager.updateTexture(CreateDecodedPixels(1, 1, [1, 2, 3, 4]), {} as GPUTexture, 2, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/smaller/);
        const displayP3Image = { ...CreateDecodedPixels(1, 1, [1, 2, 3, 4]), colorSpace: "display-p3" as const };
        expect(() => manager.updateTexture(displayP3Image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/display-p3/);
        // A decoder view shorter than its dimensions, backed by a larger buffer.
        const shortImage = { width: 1, height: 2, data: new Uint8ClampedArray(new ArrayBuffer(16), 0, 4) };
        expect(() => manager.updateTexture(shortImage, {} as GPUTexture, 1, 2, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/need 8 values, not 4/);
        const noDimensions = { data: new Uint8ClampedArray(4) } as unknown as IDecodedPixels;
        expect(() => manager.updateTexture(noDimensions, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/positive integer/);
        const float16Image = { width: 1, height: 1, data: new Uint16Array(4) };
        expect(() => manager.updateTexture(float16Image, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA16Float)).toThrow(/8-bit/);
        const dataViewImage = { width: 1, height: 1, data: new DataView(new ArrayBuffer(4)) };
        expect(() => manager.updateTexture(dataViewImage, {} as GPUTexture, 1, 1, 1, WebGPUConstants.TextureFormat.RGBA8Unorm)).toThrow(/values/);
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

describe("WebGPUEngine decoded pixel loads", () => {
    const fallbackUrl = "data:image/png;base64,RkFMTEJBQ0s=";
    const useFallbackTexture = EngineStore.UseFallbackTexture;
    const fallbackTexture = EngineStore.FallbackTexture;
    const loadImage = EngineFunctionContext.loadImage;

    beforeEach(() => {
        EngineStore.UseFallbackTexture = true;
        EngineStore.FallbackTexture = fallbackUrl;
    });

    afterEach(() => {
        EngineStore.UseFallbackTexture = useFallbackTexture;
        EngineStore.FallbackTexture = fallbackTexture;
        EngineFunctionContext.loadImage = loadImage;
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    // A WebGPU engine whose texture manager uploads to a device that only records uploads, so that createTexture
    // runs the shared loading code, the WebGPU texture preparation and the upload routing for real.
    function CreateEngine(withCopyExternalImage: boolean) {
        const { manager, queue } = CreateManager(withCopyExternalImage);
        const createGPUTexture = vi.spyOn(manager, "createGPUTextureForInternalTexture").mockImplementation((texture: InternalTexture) => {
            const wrapper = { underlyingResource: {}, format: WebGPUTextureHelper.GetWebGPUTextureFormat(texture.type, texture.format) };
            texture._hardwareTexture = wrapper as any;
            return wrapper as any;
        });
        vi.spyOn(manager, "releaseHardwareTexture").mockImplementation(() => {});
        const engine = Object.create(WebGPUEngine.prototype) as WebGPUEngine;
        Object.assign(engine, {
            _textureHelper: manager,
            _internalTexturesCache: [],
            _features: { needsInvertingBitmap: false, forceBitmapOverHTMLImageElement: false },
            _caps: { supportSRGBBuffers: false },
            _createHardwareTexture: () => null,
        });
        const scene = { addPendingData: vi.fn(), removePendingData: vi.fn(), offlineProvider: null } as unknown as ISceneLike;
        return { engine, queue, scene, createGPUTexture };
    }

    // Loads a texture and records the callbacks it gets.
    function Load(engine: WebGPUEngine, scene: ISceneLike, url: string | null, buffer: unknown, format: number | null = null, noMipmap = true) {
        const callbacks: string[] = [];
        const texture = engine.createTexture(
            url,
            noMipmap,
            false,
            scene,
            Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            () => callbacks.push("onLoad"),
            (message, exception) => callbacks.push(`onError: ${message}: ${String(exception)}`),
            buffer as ImageBitmap,
            null,
            format
        );
        return { texture, callbacks };
    }

    const pixels = [1, 2, 3, 4, 5, 6, 7, 8];

    it.each([
        ["a decoder record", () => CreateDecodedPixels(1, 2, pixels)],
        ["a platform ImageData", () => new FakeImageData(new Uint8ClampedArray(pixels), 1, 2)],
    ])("uploads %s passed as the buffer of a texture without a URL", (_name, createSource) => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { engine, queue, scene } = CreateEngine(false);

        const { texture, callbacks } = Load(engine, scene, null, createSource());

        expect(callbacks).toEqual(["onLoad"]);
        expect(texture.isReady).toBe(true);
        expect(Array.from(UploadedBytes(queue))).toEqual(pixels);
        expect(scene.removePendingData).toHaveBeenCalledWith(texture);
    });

    it("writes ImageData loaded into an integer texture before reporting it loaded", () => {
        vi.stubGlobal("ImageData", FakeImageData);
        const { engine, queue, scene } = CreateEngine(true);

        const { texture, callbacks } = Load(engine, scene, null, new FakeImageData(new Uint8ClampedArray(pixels), 1, 2), Constants.TEXTUREFORMAT_RGBA_INTEGER);

        expect((texture._hardwareTexture as any).format).toBe(WebGPUConstants.TextureFormat.RGBA8Uint);
        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(Array.from(UploadedBytes(queue))).toEqual(pixels);
        expect(callbacks).toEqual(["onLoad"]);
    });

    it("rejects decoded pixels for an integer texture with mipmaps before allocating a texture for them", () => {
        // The mipmaps are generated by rendering, which can't sample an integer texture.
        EngineStore.UseFallbackTexture = false;
        vi.stubGlobal("ImageData", FakeImageData);
        const { engine, queue, scene, createGPUTexture } = CreateEngine(true);

        const { texture, callbacks } = Load(engine, scene, null, new FakeImageData(new Uint8ClampedArray(pixels), 1, 2), Constants.TEXTUREFORMAT_RGBA_INTEGER, false);

        expect(callbacks).toEqual([
            "onError: Unable to upload the decoded pixels: Error: WebGPU engine: can't generate mipmaps for an integer texture. Load decoded pixels into it with noMipmap set to true.",
        ]);
        expect(createGPUTexture).not.toHaveBeenCalled();
        expect(queue.copyExternalImageToTexture).not.toHaveBeenCalled();
        expect(queue.writeTexture).not.toHaveBeenCalled();
        expect(texture.isReady).toBe(false);
    });

    it.each([
        ["a fractional width", { width: 1.5, height: 2, data: new Uint8ClampedArray(12) }, /positive integer/],
        ["a zero width", { width: 0, height: 1, data: new Uint8ClampedArray(0) }, /positive integer/],
        ["too few values", { width: 2, height: 2, data: new Uint8Array(4) }, /need 16 values, not 4/],
    ])("reports decoded pixels with %s as a failed load before allocating a texture for them", (_name, buffer, message) => {
        const { engine, queue, scene, createGPUTexture } = CreateEngine(false);
        const loaded: unknown[] = [];
        EngineFunctionContext.loadImage = (input, onLoad) => {
            loaded.push(input);
            onLoad(CreateDecodedPixels(1, 1, [9, 9, 9, 9]) as unknown as ImageBitmap);
            return null;
        };

        const { texture, callbacks } = Load(engine, scene, null, buffer);

        expect(callbacks).toHaveLength(1);
        expect(callbacks[0]).toMatch(/^onError: Unable to upload the decoded pixels - Fallback texture was used: Error: /);
        expect(callbacks[0]).toMatch(message);
        // The only texture allocated is the fallback's, which is loaded in place of the rejected pixels.
        expect(loaded).toEqual([fallbackUrl]);
        expect(createGPUTexture).toHaveBeenCalledOnce();
        expect(createGPUTexture.mock.calls[0][1]).toBe(1);
        expect(Array.from(UploadedBytes(queue))).toEqual([9, 9, 9, 9]);
        expect(texture.isReady).toBe(true);
        expect(texture._loadError).toMatchObject({ exception: { message: expect.stringMatching(message) } });
    });

    // A host loader that decodes the image itself and calls back without catching, or the engine's createImageBitmap hook.
    it.each([
        ["an injected loadImage", false],
        ["createImageBitmap", true],
    ])("reports pixels that %s decodes but the upload rejects as a failed load", async (_name, useCreateImageBitmap) => {
        const { engine, queue, scene } = CreateEngine(false);
        // display-p3 pixels, which only copyExternalImageToTexture converts.
        const rejected = { ...CreateDecodedPixels(1, 1, [1, 2, 3, 4]), colorSpace: "display-p3" };
        const fallback = CreateDecodedPixels(1, 1, [9, 9, 9, 9]);
        // The decoder picks its result from what it is given: the fallback's pixels only for the fallback image's bytes.
        const decoded: string[] = [];
        const decode = (bytes: string) => {
            decoded.push(bytes);
            return (bytes === "FALLBACK" ? fallback : rejected) as unknown as ImageBitmap;
        };
        if (useCreateImageBitmap) {
            engine._features.forceBitmapOverHTMLImageElement = true;
            engine.createImageBitmap = async (blob) => decode(new TextDecoder().decode(await (blob as Blob).arrayBuffer()));
            EngineFunctionContext.loadImage = LoadImage;
        } else {
            EngineFunctionContext.loadImage = (input, onLoad) => {
                onLoad(decode(input === fallbackUrl ? "FALLBACK" : new TextDecoder().decode(input as Uint8Array)));
                return null;
            };
        }

        const { texture, callbacks } = Load(engine, scene, "data:image.png", new TextEncoder().encode("ORIGINAL"));
        await vi.waitFor(() => expect(texture.isReady).toBe(true));

        expect(callbacks).toHaveLength(1);
        expect(callbacks[0]).toMatch(/^onError: Unable to upload the decoded pixels - Fallback texture was used: Error: .*display-p3/);
        expect(decoded).toEqual(["ORIGINAL", "FALLBACK"]);
        expect(Array.from(UploadedBytes(queue))).toEqual([9, 9, 9, 9]);
        // The scene stops waiting for the texture when the upload fails, and the fallback load doesn't add it again.
        expect(scene.removePendingData).toHaveBeenCalledWith(texture);
        expect(vi.mocked(scene.addPendingData).mock.calls.length).toBe(vi.mocked(scene.removePendingData).mock.calls.length);
    });

    it("loads the fallback URL, not the bytes whose decoded pixels the upload rejected", async () => {
        const { engine, queue, scene } = CreateEngine(false);
        // A fallback that a texture loader reads, which would take the original bytes if the retry were given them.
        EngineStore.FallbackTexture = "fallback.tex";
        const read: string[] = [];
        vi.spyOn(AbstractEngine, "GetCompatibleTextureLoader").mockImplementation((extension) =>
            extension === ".tex"
                ? Promise.resolve({
                      supportCascades: false,
                      loadCubeData: () => {},
                      loadData: (data, texture, callback) => {
                          const bytes = new TextDecoder().decode(data);
                          read.push(bytes);
                          const pixels = bytes === "FALLBACK" ? [9, 9, 9, 9] : [1, 2, 3, 4];
                          callback(1, 1, false, false, () => engine._uploadDataToTextureDirectly(texture, new Uint8Array(pixels)));
                      },
                  })
                : null
        );
        const requested: string[] = [];
        engine._loadFile = ((url: string, onSuccess: (data: ArrayBuffer) => void) => {
            requested.push(url);
            onSuccess(new TextEncoder().encode("FALLBACK").buffer);
            return null;
        }) as unknown as WebGPUEngine["_loadFile"];
        // display-p3 pixels, which only copyExternalImageToTexture converts.
        EngineFunctionContext.loadImage = (_input, onLoad) => {
            onLoad({ ...CreateDecodedPixels(1, 1, [1, 2, 3, 4]), colorSpace: "display-p3" } as unknown as ImageBitmap);
            return null;
        };

        const { texture, callbacks } = Load(engine, scene, "data:image.png", new TextEncoder().encode("ORIGINAL"));
        await vi.waitFor(() => expect(texture.isReady).toBe(true));

        expect(callbacks).toHaveLength(1);
        expect(callbacks[0]).toMatch(/^onError: Unable to upload the decoded pixels - Fallback texture was used: Error: .*display-p3/);
        expect(requested).toEqual(["fallback.tex"]);
        expect(read).toEqual(["FALLBACK"]);
        expect(Array.from(UploadedBytes(queue))).toEqual([9, 9, 9, 9]);
    });

    it("reports a rejected upload once, and lets the exception of its onError callback reach the loader", () => {
        EngineStore.UseFallbackTexture = false;
        const { engine, scene } = CreateEngine(false);
        const callbackError = new Error("onError failed");
        const onError = vi.fn(() => {
            throw callbackError;
        });
        // A loader that, like the built-in one, passes an exception of its success callback to its error callback.
        let loaderSaw: unknown = null;
        EngineFunctionContext.loadImage = (_input, onLoad, onLoadError) => {
            try {
                onLoad({ width: 2, height: 2, data: new Uint8Array(4) } as unknown as ImageBitmap);
            } catch (e) {
                try {
                    onLoadError("Error while trying to load image", e);
                } catch (passedOn) {
                    loaderSaw = passedOn;
                }
            }
            return null;
        };

        const texture = engine.createTexture(
            "data:image.png",
            true,
            false,
            scene,
            Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            null,
            onError,
            new Uint8Array([1, 2, 3]) as unknown as ImageBitmap
        );

        expect(onError).toHaveBeenCalledOnce();
        expect(loaderSaw).toBe(callbackError);
        expect(texture._loadError).toMatchObject({ message: "Unable to upload the decoded pixels" });
    });

    it("lets an exception of an onLoad callback reach the loader once the pixels are uploaded", () => {
        const { engine, queue, scene } = CreateEngine(false);
        EngineFunctionContext.loadImage = (_input, onLoad) => {
            onLoad(CreateDecodedPixels(1, 2, pixels) as unknown as ImageBitmap);
            return null;
        };
        const onError = vi.fn();

        expect(() =>
            engine.createTexture(
                "data:image.png",
                true,
                false,
                scene,
                Constants.TEXTURE_NEAREST_SAMPLINGMODE,
                () => {
                    throw new Error("onLoad failed");
                },
                onError,
                new Uint8Array([1, 2, 3]) as unknown as ImageBitmap
            )
        ).toThrow("onLoad failed");
        expect(onError).not.toHaveBeenCalled();
        expect(Array.from(UploadedBytes(queue))).toEqual(pixels);
    });

    // The built-in loader calls back from a promise, and passes an exception of its success callback to its error callback.
    function UseBuiltInBitmapLoader(engine: WebGPUEngine, decode: () => unknown) {
        engine._features.forceBitmapOverHTMLImageElement = true;
        ChainedPromise.Chain = [];
        const createImageBitmap = vi.fn(() => ChainedPromise.resolve(decode() as ImageBitmap));
        engine.createImageBitmap = createImageBitmap;
        EngineFunctionContext.loadImage = LoadImage;
        return createImageBitmap;
    }

    it.each([
        ["decoded pixels", false, () => CreateDecodedPixels(1, 2, pixels)],
        ["an ImageBitmap", true, () => ({ width: 1, height: 2, close: () => {} })],
    ])("keeps an exception of onLoad out of the built-in loader's failure path after an upload of %s", async (_name, withCopyExternalImage, decode) => {
        const { engine, queue, scene } = CreateEngine(withCopyExternalImage);
        const createImageBitmap = UseBuiltInBitmapLoader(engine, decode);
        const callbackError = new Error("onLoad failed");
        const onError = vi.fn();

        const texture = engine.createTexture(
            "data:image.png",
            true,
            false,
            scene,
            Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            () => {
                throw callbackError;
            },
            onError,
            new TextEncoder().encode("ORIGINAL") as unknown as ImageBitmap
        );

        // The exception isn't reported as a failed load, but still reaches the host, at the end of the loader's promise chain.
        expect(await LastChainedRejectionAsync()).toBe(callbackError);
        expect(onError).not.toHaveBeenCalled();
        expect(texture._loadError).toBeNull();
        expect(texture.isReady).toBe(true);
        // The callbacks are released, as when a load completes.
        expect(texture.onLoadedObservable.hasObservers()).toBe(false);
        // No fallback was loaded in place of the texture.
        expect(createImageBitmap).toHaveBeenCalledOnce();
        expect(withCopyExternalImage ? queue.copyExternalImageToTexture : queue.writeTexture).toHaveBeenCalledOnce();
    });

    it("gives the onLoad callback of a built-in loader load the texture as the last return value", async () => {
        const { engine, scene } = CreateEngine(true);
        UseBuiltInBitmapLoader(engine, () => ({ width: 1, height: 2, close: () => {} }));
        // The event state is reused once the callback returns.
        const lastReturnValues: unknown[] = [];
        const onLoad = (_texture: InternalTexture, state?: { lastReturnValue?: unknown }) => {
            lastReturnValues.push(state?.lastReturnValue);
        };

        const texture = engine.createTexture(
            "data:image.png",
            true,
            false,
            scene,
            Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            onLoad,
            null,
            new TextEncoder().encode("ORIGINAL") as unknown as ImageBitmap
        );

        expect(await LastChainedRejectionAsync()).toBeNull();
        expect(lastReturnValues).toEqual([texture]);
    });

    it("reports an upload that throws after marking the texture ready as a failed load", async () => {
        // As the WebGL engine does, which marks the texture ready before it uploads the image.
        EngineStore.UseFallbackTexture = false;
        const { engine, scene } = CreateEngine(true);
        UseBuiltInBitmapLoader(engine, () => ({ width: 1, height: 2, close: () => {} }));
        const uploadError = new Error("upload failed");
        const onLoad = vi.fn();
        const onError = vi.fn();
        const prepareTexture = (texture: InternalTexture) => {
            texture.isReady = true;
            throw uploadError;
        };

        const texture: InternalTexture = (engine as any)._createTextureBase(
            "data:image.png",
            true,
            false,
            scene,
            Constants.TEXTURE_NEAREST_SAMPLINGMODE,
            onLoad,
            onError,
            prepareTexture,
            () => false,
            new TextEncoder().encode("ORIGINAL")
        );

        expect(await LastChainedRejectionAsync()).toBeNull();
        expect(onLoad).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.calls[0][1]).toBe(uploadError);
        expect(texture._loadError).toMatchObject({ exception: uploadError });
        expect(scene.removePendingData).toHaveBeenCalledWith(texture);
    });
});
