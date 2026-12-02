import { Constants } from "core/Engines/constants";
import { WebGPUBufferManager } from "core/Engines/WebGPU/webgpuBufferManager";
import { WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { describe, expect, it } from "vitest";

const read = async (bytes: ArrayBuffer, bytesPerRow: number, type: number, destination: ArrayBufferView | null, raw = false) => {
    const manager = new WebGPUBufferManager({ uniqueId: 0 } as any, {} as GPUDevice);
    const gpuBuffer = { mapAsync: async () => {}, getMappedRange: () => bytes, unmap: () => {} } as unknown as GPUBuffer;
    return await manager.readDataFromBuffer(gpuBuffer, bytes.byteLength, 3, 2, bytesPerRow, 256, type, 0, destination, false, raw);
};

describe("WebGPUBufferManager texture readback", () => {
    it("writes both rows of RGBA pixels into a view of a larger buffer", async () => {
        const bytes = new Uint8Array(512).fill(160);
        const expected = Uint8Array.from({ length: 24 }, (_, i) => i + 1);
        bytes.set(expected.subarray(0, 12));
        bytes.set(expected.subarray(12), 256);
        const backing = new Uint8Array(32).fill(99);
        const destination = backing.subarray(4, 28);

        const result = await read(bytes.buffer, 12, Constants.TEXTURETYPE_UNSIGNED_BYTE, destination);

        expect(destination).toEqual(expected);
        expect(Array.from(backing.subarray(0, 4))).toEqual([99, 99, 99, 99]);
        expect(Array.from(backing.subarray(28))).toEqual([99, 99, 99, 99]);
        expect(result).toBe(destination);
    });

    it("returns packed raw half floats with their original array type", async () => {
        const bits = new Uint16Array(256).fill(0x7e00);
        bits.fill(0x3c00, 0, 12);
        bits.fill(0xc000, 128, 140);

        const result = await read(bits.buffer, 24, Constants.TEXTURETYPE_HALF_FLOAT, null, true);

        expect(result).toEqual(Uint16Array.from([...Array(12).fill(0x3c00), ...Array(12).fill(0xc000)]));
    });

    it("keeps negative values when reading raw signed 32-bit textures", async () => {
        const pixels = new Int32Array(128);
        pixels.set([-1, 0, 1]);
        pixels.set([-10, 0, 10], 64);

        const type = WebGPUTextureHelper.GetTextureTypeFromFormat("r32sint");
        const result = await read(pixels.buffer, 12, type, null, true);

        expect(result).toEqual(new Int32Array([-1, 0, 1, -10, 0, 10]));
    });

    it("converts half floats into a short destination ending in the second row", async () => {
        const bits = new Uint16Array(256).fill(0x7e00);
        bits.fill(0x3c00, 0, 12);
        bits.fill(0xc000, 128, 140);
        const backing = new Float32Array(18).fill(3);
        const destination = backing.subarray(1, 16);

        const result = await read(bits.buffer, 24, Constants.TEXTURETYPE_HALF_FLOAT, destination);

        expect(result).toBe(destination);
        expect(Array.from(backing)).toEqual([3, ...Array(12).fill(1), -2, -2, -2, 3, 3]);
    });
});
