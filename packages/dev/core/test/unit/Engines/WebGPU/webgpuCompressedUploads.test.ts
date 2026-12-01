import { WebGPUTextureManager } from "core/Engines/WebGPU/webgpuTextureManager";
import { describe, expect, it, vi } from "vitest";

describe("WebGPU typed texture uploads", () => {
    const texture = {} as GPUTexture;

    it.each([
        ["astc-5x4-unorm-srgb", 79, 7, 80, 8, 256],
        ["bc1-rgba-unorm", 128, 8, 128, 8, 256],
        ["etc2-rgba8unorm", 64, 8, 64, 8, 256],
        ["astc-4x4-unorm", 3, 5, 4, 8, 16],
    ] as const)("writes the supplied %s subview directly in block rows", (format, width, height, physicalWidth, physicalHeight, bytesPerRow) => {
        const writeTexture = vi.fn();
        const manager = { _device: { queue: { writeTexture } } } as unknown as WebGPUTextureManager;
        const bytes = new Uint8Array(new ArrayBuffer(16 + bytesPerRow * 4), 16);
        WebGPUTextureManager.prototype.updateTexture.call(manager, bytes, texture, width, height, 2, format, 1, 2);
        expect(writeTexture).toHaveBeenCalledExactlyOnceWith(
            { texture, origin: { x: 0, y: 0, z: 1 }, mipLevel: 2, premultipliedAlpha: false },
            bytes,
            { offset: 0, bytesPerRow, rowsPerImage: 2 },
            { width: physicalWidth, height: physicalHeight, depthOrArrayLayers: 2 }
        );
        expect(writeTexture.mock.calls[0][1]).toBe(bytes);
    });

    it("keeps the aligned uncompressed staging path", () => {
        const bytes = new Uint8Array(256);
        const buffer = { getMappedRange: () => new ArrayBuffer(256), unmap: vi.fn() };
        const encoder = { copyBufferToTexture: vi.fn(), finish: () => ({}) };
        const submit = vi.fn();
        const manager = {
            _device: { createCommandEncoder: () => encoder, queue: { submit } },
            _bufferManager: { createRawBuffer: () => buffer, releaseBuffer: vi.fn() },
        } as unknown as WebGPUTextureManager;
        WebGPUTextureManager.prototype.updateTexture.call(manager, bytes, texture, 64, 1, 1, "rgba8unorm");
        expect(encoder.copyBufferToTexture).toHaveBeenCalledOnce();
        expect(submit).toHaveBeenCalledOnce();
    });
});
