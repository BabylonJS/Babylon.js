import { describe, it, expect, beforeEach } from "vitest";
import { UniformBuffer } from "core/Materials/uniformBuffer";

/**
 * Integer uniforms are staged in the float staging array of the uniform buffer. As floats, some integers are -0 (0x80000000)
 * or NaN (for example every int from -8388607 to -1), so they must be compared and copied as 32-bit words to reach the GPU unchanged.
 */
interface MockGpuBuffer {
    gpu: Float32Array;
}

function createEngine() {
    const engine = {
        supportsUniformBuffers: true,
        frameId: 1,
        uploads: 0,
        _uniformBuffers: [] as UniformBuffer[],
        _features: { trackUbosInFrame: false, checkUbosContentBeforeUpload: false, uniformBufferHardCheckMatrix: false },
        createUniformBuffer(data: Float32Array): MockGpuBuffer {
            return { gpu: data.slice() };
        },
        createDynamicUniformBuffer(data: Float32Array): MockGpuBuffer {
            return { gpu: data.slice() };
        },
        updateUniformBuffer(buffer: MockGpuBuffer, data: Float32Array): void {
            engine.uploads++;
            buffer.gpu = data.slice();
        },
        bindUniformBufferBase(): void {},
        _releaseBuffer(): boolean {
            return true;
        },
    };
    return engine;
}

describe("UniformBuffer integer staging", () => {
    let engine: ReturnType<typeof createEngine>;

    function createUbo(dynamic = false): UniformBuffer {
        const ubo = new UniformBuffer(engine as any, undefined, dynamic, "int-staging-test");
        ubo.addUniform("i", 1);
        ubo.addUniform("u", 1);
        ubo.addUniform("i4", 4);
        ubo.addUniform("ia", 1, 3);
        ubo.create();
        ubo.update();
        return ubo;
    }

    function gpuInt32(ubo: UniformBuffer, uniform: string, count = 1): number[] {
        const location = (ubo as any)._uniformLocations[uniform];
        const gpu: Float32Array = (ubo as any)._buffer.gpu;
        return Array.from(new Int32Array(gpu.buffer, gpu.byteOffset + location * 4, count));
    }

    function gpuUInt32(ubo: UniformBuffer, uniform: string): number {
        const location = (ubo as any)._uniformLocations[uniform];
        const gpu: Float32Array = (ubo as any)._buffer.gpu;
        return new Uint32Array(gpu.buffer, gpu.byteOffset + location * 4, 1)[0];
    }

    beforeEach(() => {
        engine = createEngine();
    });

    it("uploads ints whose bit pattern is a signaling NaN unchanged", () => {
        const ubo = createUbo();
        ubo.updateInt("i", -4194305);
        ubo.updateInt4("i4", -8388607, -4194305, 2139095041, -5000000);
        ubo.update();
        expect(gpuInt32(ubo, "i")).toEqual([-4194305]);
        expect(gpuInt32(ubo, "i4", 4)).toEqual([-8388607, -4194305, 2139095041, -5000000]);
    });

    it("uploads a packed color uint whose bit pattern is a signaling NaN unchanged", () => {
        const ubo = createUbo();
        ubo.updateUInt("u", 0xff8000ff);
        ubo.update();
        expect(gpuUInt32(ubo, "u")).toBe(0xff8000ff);
    });

    it("sees 0 staged over 0x80000000 as a change", () => {
        const ubo = createUbo();
        ubo.updateUInt("u", 0x80000000);
        ubo.update();
        expect(gpuUInt32(ubo, "u")).toBe(0x80000000);
        ubo.updateUInt("u", 0);
        ubo.update();
        expect(gpuUInt32(ubo, "u")).toBe(0);
    });

    it("does not upload again when a negative int is staged unchanged", () => {
        const ubo = createUbo();
        ubo.updateInt("i", -1);
        ubo.update();
        const uploads = engine.uploads;
        ubo.updateInt("i", -1);
        ubo.update();
        expect(engine.uploads).toBe(uploads);
        expect(gpuInt32(ubo, "i")).toEqual([-1]);
    });

    it("stages int arrays as words", () => {
        const ubo = createUbo();
        ubo.updateIntArray("ia", new Int32Array([-4194305, -1, 7]));
        ubo.update();
        const uploads = engine.uploads;
        // arrays of scalars are padded to a vec4 per element
        expect([gpuInt32(ubo, "ia")[0], gpuInt32(ubo, "ia", 5)[4], gpuInt32(ubo, "ia", 9)[8]]).toEqual([-4194305, -1, 7]);
        ubo.updateIntArray("ia", new Int32Array([-4194305, -1, 7]));
        ubo.update();
        expect(engine.uploads).toBe(uploads);
    });

    it("keeps the bit pattern of ints in a dynamic uniform buffer", () => {
        const ubo = createUbo(true);
        ubo.updateInt("i", -4194305);
        ubo.updateUInt("u", 0xff8000ff);
        ubo.update();
        expect(gpuInt32(ubo, "i")).toEqual([-4194305]);
        expect(gpuUInt32(ubo, "u")).toBe(0xff8000ff);
    });

    it("still stages floats", () => {
        const ubo = createUbo();
        ubo.updateFloat("i", 0.1);
        ubo.update();
        const location = (ubo as any)._uniformLocations["i"];
        expect((ubo as any)._buffer.gpu[location]).toBe(Math.fround(0.1));
        const uploads = engine.uploads;
        ubo.updateFloat("i", 0.1);
        ubo.update();
        expect(engine.uploads).toBe(uploads);
    });
});
