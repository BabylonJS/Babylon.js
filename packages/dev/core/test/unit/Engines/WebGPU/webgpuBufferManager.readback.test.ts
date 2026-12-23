import { Constants } from "core/Engines/constants";
import { WebGPUBufferManager } from "core/Engines/WebGPU/webgpuBufferManager";
import { WebGPUTextureHelper } from "core/Engines/WebGPU/webgpuTextureHelper";
import { describe, expect, it } from "vitest";

const read = async (bytes: ArrayBuffer, bytesPerRow: number, type: number, destination: ArrayBufferView | null, raw = false, width = 3, height = 2) => {
    const manager = new WebGPUBufferManager({ uniqueId: 0 } as any, {} as GPUDevice);
    const gpuBuffer = { mapAsync: async () => {}, getMappedRange: () => bytes, unmap: () => {} } as unknown as GPUBuffer;
    return await manager.readDataFromBuffer(gpuBuffer, bytes.byteLength, width, height, bytesPerRow, 256, type, 0, destination, false, raw);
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

    it("returns only the packed pixels from an oversized scratch view", async () => {
        const source = new Uint8Array(512).fill(1);
        source.fill(2, 256);
        const backing = new Uint8Array(520).fill(99);
        const destination = backing.subarray(4, 516);

        const result = (await read(source.buffer, 12, Constants.TEXTURETYPE_UNSIGNED_BYTE, destination)) as Uint8Array;

        expect(result.buffer).toBe(backing.buffer);
        expect(result.byteOffset).toBe(destination.byteOffset);
        expect(result).toEqual(Uint8Array.from([...Array(12).fill(1), ...Array(12).fill(2)]));
        expect(backing.subarray(0, 4).every((value) => value === 99)).toBe(true);
        expect(backing.subarray(28).every((value) => value === 99)).toBe(true);
    });

    it("converts an aligned half-float row into all elements of a byte destination", async () => {
        const bits = new Uint16Array(128).fill(0x3c00);
        bits[127] = 0x4000;
        const destination = new Uint8Array(128).fill(99);

        const result = await read(bits.buffer, 256, Constants.TEXTURETYPE_HALF_FLOAT, destination, false, 32, 1);

        expect(result).toBe(destination);
        expect(destination).toEqual(Uint8Array.from([...Array(127).fill(1), 2]));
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
