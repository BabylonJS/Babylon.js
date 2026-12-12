import { describe, it, expect, beforeEach } from "vitest";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";

/**
 * Integer uniforms are staged in the float staging array of the uniform buffer. As floats, some integers are -0 (0x80000000)
 * or NaN (for example every int from -8388607 to -1), so they must be compared and copied as 32-bit words to reach the GPU unchanged.
 */
interface MockGpuBuffer {
    gpu: Float32Array;
}

function createEngine(trackUbosInFrame = false) {
    const engine = {
        supportsUniformBuffers: true,
        frameId: 1,
        uploads: 0,
        _uniformBuffers: [] as UniformBuffer[],
        _features: { trackUbosInFrame, checkUbosContentBeforeUpload: trackUbosInFrame, uniformBufferHardCheckMatrix: false },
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

    it("writes a dynamic int array with the padded array layout", () => {
        const ubo = createUbo(true);
        ubo.updateIntArray("ia", new Int32Array([-4194305, -1, 7]));
        ubo.update();
        // arrays of scalars are padded to a vec4 per element, as in a static buffer
        expect(gpuInt32(ubo, "ia", 12)).toEqual([-4194305, 0, 0, 0, -1, 0, 0, 0, 7, 0, 0, 0]);
    });

    it("uploads 0x80000000 over a zero slot in an owner-keyed flush (WebGPU tracking)", () => {
        engine = createEngine(true);
        const ubo = createUbo();
        const owner = new WebGPUDrawContext({} as any, {} as any);
        ubo._updateOwnerKeyed(owner);
        expect(gpuUInt32(ubo, "u")).toBe(0);
        engine.frameId++;
        ubo.updateUInt("u", 0x80000000);
        ubo._updateOwnerKeyed(owner);
        expect(gpuUInt32(ubo, "u")).toBe(0x80000000);
        engine.frameId++;
        ubo.updateUInt("u", 0);
        ubo._updateOwnerKeyed(owner);
        expect(gpuUInt32(ubo, "u")).toBe(0);
    });

    it("uploads 0x80000000 when update() goes back to a slot holding 0 (WebGPU tracking)", () => {
        engine = createEngine(true);
        const ubo = createUbo();
        // frame 1: slot 0 is flushed, then a write in the same frame moves to slot 1, which receives 0x80000000; slot 0 keeps 0
        ubo.updateUInt("u", 0);
        ubo.update();
        ubo.updateUInt("u", 0x80000000);
        ubo.update();
        expect(ubo._numBuffers).toBe(2);
        expect(gpuUInt32(ubo, "u")).toBe(0x80000000);
        // frame 2: back to slot 0, which still holds 0 on the GPU
        engine.frameId++;
        ubo.updateUInt("u", 0x80000000);
        ubo.update();
        expect((ubo as any)._bufferIndex).toBe(0);
        expect(gpuUInt32(ubo, "u")).toBe(0x80000000);
    });

    it("keeps a single slot's CPU copy in step, so reusing it for its initial NaN word uploads (WebGPU tracking)", () => {
        engine = createEngine(true);
        const ubo = new UniformBuffer(engine as any, undefined, false, "int-staging-test");
        ubo.addUniform("u", [NaN]); // slot 0 is created holding a NaN word (its encoding is up to the engine)
        ubo.create();
        const staged: Float32Array = (ubo as any)._bufferData;
        const initialWord = new Uint32Array(staged.buffer, staged.byteOffset, staged.length)[(ubo as any)._uniformLocations["u"]];
        expect(Number.isNaN(new Float32Array(new Uint32Array([initialWord]).buffer)[0])).toBe(true);
        ubo.update();
        expect(gpuUInt32(ubo, "u")).toBe(initialWord);
        // frame 2: slot 0 is still the only slot and is overwritten, then a second write in the frame moves to slot 1
        engine.frameId++;
        ubo.updateUInt("u", 5);
        ubo.update();
        expect(ubo._numBuffers).toBe(1);
        expect(gpuUInt32(ubo, "u")).toBe(5);
        ubo.updateUInt("u", 6);
        ubo.update();
        expect(ubo._numBuffers).toBe(2);
        // frame 3: back to slot 0, which holds 5 on the GPU, with its initial word staged
        engine.frameId++;
        ubo.updateUInt("u", initialWord);
        ubo.update();
        expect((ubo as any)._bufferIndex).toBe(0);
        expect(gpuUInt32(ubo, "u")).toBe(initialWord);
    });

    it("copies dynamic int arrays word for word for flat uniforms and already padded input", () => {
        const ubo = new UniformBuffer(engine as any, undefined, true, "int-staging-test");
        ubo.addUniform("packed", 4);
        ubo.addUniform("ia", 1, 3);
        ubo.addUniform("after", 4);
        ubo.create();
        ubo.update();
        // a flat uniform has no array layout: the words are copied as they come
        ubo.updateUIntArray("packed", new Uint32Array([0xff8000ff, 0x80000000, 1, 2]));
        ubo.updateInt4("after", 11, 12, 13, 14);
        // input already padded to a vec4 per element is not padded a second time (it would overwrite "after")
        ubo.updateIntArray("ia", new Int32Array([-4194305, 0, 0, 0, -1, 0, 0, 0, 7, 0, 0, 0]));
        ubo.update();
        expect(gpuInt32(ubo, "packed", 4).map((v) => v >>> 0)).toEqual([0xff8000ff, 0x80000000, 1, 2]);
        expect(gpuInt32(ubo, "ia", 12)).toEqual([-4194305, 0, 0, 0, -1, 0, 0, 0, 7, 0, 0, 0]);
        expect(gpuInt32(ubo, "after", 4)).toEqual([11, 12, 13, 14]);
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
