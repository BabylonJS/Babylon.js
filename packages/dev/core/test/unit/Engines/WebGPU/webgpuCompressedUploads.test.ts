import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { afterEach, describe, expect, it, vi } from "vitest";

// A texture manager whose device takes both upload paths: queue.writeTexture, and a mapped staging buffer copied by a submitted encoder.
function createManager() {
    const writeTexture = vi.fn();
    const submit = vi.fn();
    const copyBufferToTexture = vi.fn();
    const createCommandEncoder = vi.fn(() => ({ copyBufferToTexture, finish: () => ({}) }));
    const mappedRanges: ArrayBuffer[] = [];
    const createRawBuffer = vi.fn((size: number) => {
        const range = new ArrayBuffer((size + 3) & ~3);
        mappedRanges.push(range);
        return { getMappedRange: () => range, unmap: vi.fn() };
    });
    const releaseBuffer = vi.fn();
    const manager = {
        _engine: {},
        _device: { createCommandEncoder, queue: { writeTexture, submit } },
        _bufferManager: { createRawBuffer, releaseBuffer },
    } as unknown as WebGPUTextureManager;
    return { manager, writeTexture, submit, copyBufferToTexture, createCommandEncoder, createRawBuffer, releaseBuffer, mappedRanges };
}

// A view that doesn't start at the beginning of its buffer, with distinct bytes
function createSubview(byteLength: number) {
    const bytes = new Uint8Array(new ArrayBuffer(16 + byteLength), 16, byteLength);
    for (let i = 0; i < byteLength; ++i) {
        bytes[i] = (i * 7 + 3) & 255;
    }
    return bytes;
}

describe("WebGPUTextureManager raw data uploads", () => {
    const texture = {} as GPUTexture;

    it.each([
        // format, width, height, layers, block-rounded width, block-rounded height, bytes per (block) row, (block) rows per image
        ["astc-5x4-unorm-srgb", 79, 7, 2, 80, 8, 256, 2],
        ["bc1-rgba-unorm", 128, 8, 1, 128, 8, 256, 2],
        ["etc2-rgba8unorm", 64, 8, 1, 64, 8, 256, 2],
        ["astc-4x4-unorm", 3, 5, 2, 4, 8, 16, 2],
        ["rgba8unorm", 64, 2, 1, 64, 2, 256, 2],
    ] as const)(
        "writes a small %s upload, with or without aligned rows, through the queue in block rows",
        (format, width, height, layers, physicalWidth, physicalHeight, bytesPerRow, rowsPerImage) => {
            const { manager, writeTexture, createCommandEncoder, submit } = createManager();
            const bytes = createSubview(bytesPerRow * rowsPerImage * layers);
            WebGPUTextureManager.prototype.updateTexture.call(manager, bytes, texture, width, height, layers, format, 1, 2);
            expect(writeTexture).toHaveBeenCalledExactlyOnceWith(
                { texture, origin: { x: 0, y: 0, z: 1 }, mipLevel: 2, premultipliedAlpha: false },
                bytes,
                { offset: 0, bytesPerRow, rowsPerImage },
                { width: physicalWidth, height: physicalHeight, depthOrArrayLayers: layers }
            );
            expect(writeTexture.mock.calls[0][1]).toBe(bytes);
            expect(createCommandEncoder).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();
        }
    );

    // The sizes are written out rather than derived from the limit, so that changing the limit fails these cases.
    it.each([
        // format, width, height, layers, data size, path
        ["astc-4x4-unorm", 64, 1024, 1, 65536, "queue"],
        ["astc-4x4-unorm", 64, 1028, 1, 65792, "staging"],
        ["astc-5x4-unorm-srgb", 79, 7, 128, 65536, "queue"],
        ["astc-5x4-unorm-srgb", 79, 7, 129, 66048, "staging"],
        ["rgba8unorm", 64, 256, 1, 65536, "queue"],
        ["rgba8unorm", 64, 257, 1, 65792, "staging"],
    ] as const)("uploads %s rows aligned to 256 bytes (%ix%i, %i layers, %i bytes) through the %s path", (format, width, height, layers, byteLength, path) => {
        const { manager, writeTexture, submit } = createManager();
        WebGPUTextureManager.prototype.updateTexture.call(manager, createSubview(byteLength), texture, width, height, layers, format);
        expect(writeTexture).toHaveBeenCalledTimes(path === "queue" ? 1 : 0);
        expect(submit).toHaveBeenCalledTimes(path === "staging" ? 1 : 0);
    });

    it("copies a large upload with aligned rows from a staging buffer holding the view's bytes, in the layout of the queue path", () => {
        const { manager, writeTexture, submit, copyBufferToTexture, createRawBuffer, releaseBuffer, mappedRanges } = createManager();
        // 2 block rows of 256 bytes per layer, 129 layers
        const bytes = createSubview(66048);
        WebGPUTextureManager.prototype.updateTexture.call(manager, bytes, texture, 79, 7, 129, "astc-5x4-unorm-srgb", 1, 2);
        expect(writeTexture).not.toHaveBeenCalled();
        expect(createRawBuffer).toHaveBeenCalledOnce();
        expect(createRawBuffer.mock.calls[0][0]).toBe(66048);
        expect(new Uint8Array(mappedRanges[0])).toEqual(bytes);
        const buffer = createRawBuffer.mock.results[0].value;
        expect(copyBufferToTexture).toHaveBeenCalledExactlyOnceWith(
            { buffer, offset: 0, bytesPerRow: 256, rowsPerImage: 2 },
            { texture, origin: { x: 0, y: 0, z: 1 }, mipLevel: 2, premultipliedAlpha: false },
            { width: 80, height: 8, depthOrArrayLayers: 129 }
        );
        expect(submit).toHaveBeenCalledOnce();
        expect(releaseBuffer).toHaveBeenCalledExactlyOnceWith(buffer);
    });

    it("writes a large upload whose rows aren't aligned to 256 bytes through the queue", () => {
        const { manager, writeTexture, submit } = createManager();
        // 12-byte rows: a buffer copy requires bytesPerRow to be a multiple of 256
        const bytes = createSubview(12 * 8192);
        WebGPUTextureManager.prototype.updateTexture.call(manager, bytes, texture, 3, 8192, 1, "rgba8unorm");
        expect(writeTexture).toHaveBeenCalledOnce();
        expect(writeTexture.mock.calls[0][2]).toEqual({ offset: 0, bytesPerRow: 12, rowsPerImage: 8192 });
        expect(submit).not.toHaveBeenCalled();
    });

    describe("MaxWriteTextureUploadSize", () => {
        const defaultLimit = WebGPUTextureManager.MaxWriteTextureUploadSize;

        afterEach(() => {
            WebGPUTextureManager.MaxWriteTextureUploadSize = defaultLimit;
        });

        it("defaults to 65536 bytes", () => {
            expect(defaultLimit).toBe(65536);
        });

        it.each([
            ["astc-4x4-unorm", 64, 1028, 65792],
            ["rgba8unorm", 64, 8192, 2097152],
        ] as const)("sends a large %s upload with aligned rows (%ix%i, %i bytes) through the queue when set to Infinity", (format, width, height, byteLength) => {
            WebGPUTextureManager.MaxWriteTextureUploadSize = Infinity;
            const { manager, writeTexture, createCommandEncoder, submit } = createManager();
            const bytes = createSubview(byteLength);
            WebGPUTextureManager.prototype.updateTexture.call(manager, bytes, texture, width, height, 1, format);
            expect(writeTexture).toHaveBeenCalledOnce();
            expect(writeTexture.mock.calls[0][1]).toBe(bytes);
            expect(createCommandEncoder).not.toHaveBeenCalled();
            expect(submit).not.toHaveBeenCalled();
        });

        it.each([
            ["rgba8unorm", 64, 2, 512],
            ["bc1-rgba-unorm", 128, 8, 512],
        ] as const)("sends a small %s upload with aligned rows (%ix%i, %i bytes) through the staging buffer when set to 0", (format, width, height, byteLength) => {
            WebGPUTextureManager.MaxWriteTextureUploadSize = 0;
            const { manager, writeTexture, copyBufferToTexture, submit } = createManager();
            WebGPUTextureManager.prototype.updateTexture.call(manager, createSubview(byteLength), texture, width, height, 1, format);
            expect(writeTexture).not.toHaveBeenCalled();
            expect(copyBufferToTexture).toHaveBeenCalledOnce();
            expect(submit).toHaveBeenCalledOnce();
        });

        it("still writes an upload whose rows aren't aligned to 256 bytes through the queue when set to 0", () => {
            WebGPUTextureManager.MaxWriteTextureUploadSize = 0;
            const { manager, writeTexture, submit } = createManager();
            WebGPUTextureManager.prototype.updateTexture.call(manager, createSubview(64), texture, 3, 5, 2, "astc-4x4-unorm");
            expect(writeTexture).toHaveBeenCalledOnce();
            expect(submit).not.toHaveBeenCalled();
        });
    });
});
