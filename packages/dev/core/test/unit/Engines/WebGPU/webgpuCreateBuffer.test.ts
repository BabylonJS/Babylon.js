import { describe, expect, it, vi } from "vitest";
import { Constants } from "core/Engines/constants";
import { WebGPUBufferManager } from "core/Engines/WebGPU/webgpuBufferManager";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { type DataArray } from "core/types";

// Runs the real WebGPUEngine.prototype._createBuffer and buffer manager on a stub device, so no GPU is needed
function CreateStorageBuffer(data: DataArray | number) {
    vi.stubGlobal("GPUBufferUsage", { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256 });
    try {
        const device = { createBuffer: vi.fn((descriptor: GPUBufferDescriptor) => ({ size: descriptor.size })), queue: { writeBuffer: vi.fn() } };
        const engine = { uniqueId: 0, _bufferManager: undefined as unknown };
        engine._bufferManager = new WebGPUBufferManager(engine as any, device as unknown as GPUDevice);
        const buffer = WebGPUEngine.prototype._createBuffer.call(engine as any, data, Constants.BUFFER_CREATIONFLAG_READWRITE | Constants.BUFFER_CREATIONFLAG_STORAGE);
        return { buffer, size: device.createBuffer.mock.calls[0][0].size, writeBuffer: device.queue.writeBuffer };
    } finally {
        vi.unstubAllGlobals();
    }
}

describe("WebGPUEngine._createBuffer", () => {
    it("uploads nothing when only a size is given", () => {
        const { buffer, size, writeBuffer } = CreateStorageBuffer(1022);

        expect(size).toBe(1024);
        expect(buffer.capacity).toBe(1024);
        expect(writeBuffer).not.toHaveBeenCalled();
    });

    it.each([
        ["an array", [1, 2]],
        ["a typed array", new Float32Array([1, 2])],
        ["an array buffer", new Float32Array([1, 2]).buffer],
    ])("uploads the content of %s", (_name, data) => {
        const { size, writeBuffer } = CreateStorageBuffer(data as DataArray);

        expect(size).toBe(8);
        expect(writeBuffer).toHaveBeenCalledOnce();
        const [, offset, source, sourceOffset, byteLength] = writeBuffer.mock.calls[0];
        expect([offset, byteLength]).toEqual([0, 8]);
        expect(Array.from(new Float32Array(source, sourceOffset, 2))).toEqual([1, 2]);
    });
});
