import { describe, it, expect, beforeEach, vi } from "vitest";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { WebGPUDrawContext } from "core/Engines/WebGPU/webgpuDrawContext";

/**
 * The checks a draw recorded by a snapshot relies on to be encoded again without binding: whether two draw contexts' slots of an
 * effect's leftover uniform buffer hold the same bytes, whether a flush used the draw context's own slot, and whether a shared
 * uniform buffer is on the first buffer of the frame. Same minimal engine as the owner-keyed slots tests.
 */
interface MockGpuBuffer {
    uniqueId: number;
    gpu: Float32Array;
}

function createEngine() {
    let nextId = 1;
    const engine = {
        supportsUniformBuffers: true,
        frameId: 1,
        _uniformBuffers: [] as UniformBuffer[],
        _features: { trackUbosInFrame: true, checkUbosContentBeforeUpload: true, uniformBufferHardCheckMatrix: false },
        createUniformBuffer(data: Float32Array): MockGpuBuffer {
            return { uniqueId: nextId++, gpu: data.slice() };
        },
        createDynamicUniformBuffer(data: Float32Array): MockGpuBuffer {
            return { uniqueId: nextId++, gpu: data.slice() };
        },
        updateUniformBuffer(buffer: MockGpuBuffer, data: Float32Array): void {
            buffer.gpu = data.slice();
        },
        _releaseBuffer(): boolean {
            return true;
        },
    };
    return engine;
}

function createOwner(): WebGPUDrawContext {
    return new WebGPUDrawContext({} as any, {} as any);
}

describe("UniformBuffer checks for recorded draws", () => {
    let engine: ReturnType<typeof createEngine>;
    let ubo: UniformBuffer;
    let owners: WebGPUDrawContext[];

    // a draw of a material: the material's values written in the effect's leftover buffer, then flushed for the draw context
    function draw(owner: WebGPUDrawContext, value: number): void {
        ubo.updateFloat4("color", value, value, value, 1);
        ubo._updateOwnerKeyed(owner);
    }

    beforeEach(() => {
        engine = createEngine();
        ubo = new UniformBuffer(engine as any, undefined, false, "leftOver-test");
        ubo.addUniform("color", 4);
        ubo.create();
        owners = Array.from({ length: 4 }, () => createOwner());
    });

    it("finds the slots of two draws flushed with the same values equal, and different values different", () => {
        draw(owners[0], 1);
        draw(owners[1], 1);
        draw(owners[2], 2);
        expect(ubo._isOwnerSlotEqual(owners[1], owners[0])).toBe(true);
        expect(ubo._isOwnerSlotEqual(owners[2], owners[0])).toBe(false);
    });

    it("finds equal bytes flushed under different generations (two materials sharing an effect), then compares in O(1)", () => {
        // frame 1: a draw of material A, one of material B, one of A again: the data generation moves on although A's bytes come back
        draw(owners[0], 1);
        draw(owners[1], 2);
        draw(owners[2], 1);
        // frame 2: the first draw of A binds again; the other draw of A was recorded under another generation
        engine.frameId = 2;
        draw(owners[2], 1);
        const compare = vi.spyOn(ubo as any, "_buffersEqual");
        expect(ubo._isOwnerSlotEqual(owners[0], owners[2])).toBe(true);
        expect(compare).toHaveBeenCalledTimes(1);
        // the slot took the reference's generation: no byte comparison the second time
        expect(ubo._isOwnerSlotEqual(owners[0], owners[2])).toBe(true);
        expect(compare).toHaveBeenCalledTimes(1);
        expect(ubo._isOwnerSlotEqual(owners[1], owners[2])).toBe(false);
    });

    it("sees a value changed since the draw was recorded", () => {
        draw(owners[0], 1);
        draw(owners[1], 1);
        engine.frameId = 2;
        // the material's value changed in place: its first draw of the frame writes the new value
        draw(owners[1], 5);
        expect(ubo._isOwnerSlotEqual(owners[0], owners[1])).toBe(false);
    });

    it("has nothing to compare for a draw context without a slot", () => {
        draw(owners[0], 1);
        expect(ubo._isOwnerSlotEqual(owners[3], owners[0])).toBe(false);
        expect(ubo._isOwnerSlotEqual(owners[0], owners[3])).toBe(false);
    });

    it("tells whether a flush used the draw context's own slot", () => {
        draw(owners[0], 1);
        expect(ubo._isOwnerSlotBound(owners[0])).toBe(true);
        // a second flush of the same draw context in the frame with other values goes to a slot it does not own
        draw(owners[0], 2);
        expect(ubo._isOwnerSlotBound(owners[0])).toBe(false);
        engine.frameId = 2;
        draw(owners[0], 3);
        expect(ubo._isOwnerSlotBound(owners[0])).toBe(true);
    });

    it("tells whether a shared buffer is on the first buffer of the frame", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared.update();
        expect(shared._isFirstBufferBound()).toBe(true);
        // other content in the same frame: the buffer moves to a second GPU buffer
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared.update();
        expect(shared._isFirstBufferBound()).toBe(false);
        engine.frameId = 2;
        shared.updateFloat4("value", 3, 3, 3, 3);
        shared.update();
        expect(shared._isFirstBufferBound()).toBe(true);
    });

    it("keeps the buffer a draw encoded again binds from being written by the first write of the frame, which goes to a new buffer", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared.update();
        const first = (shared as any)._buffers[0][0] as MockGpuBuffer;
        // the next frame: a draw encoded again binds the first buffer without updating it, then a full draw writes other values
        engine.frameId = 2;
        shared._markBufferUsed();
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared.update();
        expect(first.gpu[0]).toBe(1);
        expect(shared._isFirstBufferBound()).toBe(false);
    });

    it("flushes values still pending from an earlier frame to a new buffer when a draw encoded again binds the current one", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared.update();
        const first = (shared as any)._buffers[0][0] as MockGpuBuffer;
        // the next frame stages other values without flushing them
        engine.frameId = 2;
        shared.updateFloat4("value", 2, 2, 2, 2);
        // the frame after: a draw encoded again binds the first buffer, then a write of the already staged values and a flush
        engine.frameId = 3;
        shared._markBufferUsed();
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared.update();
        expect(first.gpu[0]).toBe(1);
        expect(shared._isFirstBufferBound()).toBe(false);
        expect(((shared as any)._buffers[1][0] as MockGpuBuffer).gpu[0]).toBe(2);
    });

    it("runs the frame rollover before a flush without a write, so a buffer referenced by a draw of the frame is not written again", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared.update();
        // the next frame: values staged, a draw encoded again binds the first buffer, nothing flushed
        engine.frameId = 2;
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared._markBufferUsed();
        // the frame after: a flush without a write, then a draw referencing the bound buffer
        engine.frameId = 3;
        shared.update();
        const drawBuffer = shared.getBuffer() as unknown as MockGpuBuffer;
        expect(drawBuffer.gpu[0]).toBe(2);
        // the same values written and flushed again, then other values
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared.update();
        shared.updateFloat4("value", 3, 3, 3, 3);
        shared.update();
        expect(drawBuffer.gpu[0]).toBe(2);
        expect((shared.getBuffer() as unknown as MockGpuBuffer).gpu[0]).toBe(3);
    });

    it("keeps the current buffer bound, without an upload, when it already holds the values pending from an earlier frame", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        // two frames with values 1 then 2: the first buffer holds 1 and the second 2 (the CPU copy of each is kept from the second frame)
        for (const frameId of [1, 2]) {
            engine.frameId = frameId;
            shared.updateFloat4("value", 1, 1, 1, 1);
            shared.update();
            shared.updateFloat4("value", 2, 2, 2, 2);
            shared.update();
        }
        const second = (shared as any)._buffers[1][0] as MockGpuBuffer;
        // the next frame: the first buffer's values staged again, a draw encoded again binds the first buffer, then a flush
        engine.frameId = 3;
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared._markBufferUsed();
        const upload = vi.spyOn(engine, "updateUniformBuffer");
        shared.update();
        expect(upload).not.toHaveBeenCalled();
        expect(shared._isFirstBufferBound()).toBe(true);
        expect(second.gpu[0]).toBe(2);
    });

    it("keeps the first buffer bound, without an upload, in the frame right after the second buffer is added", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        // one frame: 1 flushed while the first buffer is the only one, then 2, which goes to a second buffer
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared.update();
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared.update();
        expect((shared as any)._buffers.length).toBe(2);
        const first = (shared as any)._buffers[0][0] as MockGpuBuffer;
        const second = (shared as any)._buffers[1][0] as MockGpuBuffer;
        // the next frame: 1 staged again, a draw encoded again binds the first buffer, then a flush
        engine.frameId = 2;
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared._markBufferUsed();
        const upload = vi.spyOn(engine, "updateUniformBuffer");
        shared.update();
        expect(upload).not.toHaveBeenCalled();
        expect(shared._isFirstBufferBound()).toBe(true);
        expect(first.gpu[0]).toBe(1);
        expect(second.gpu[0]).toBe(2);
    });

    it("flushes the values the first buffer held at creation to another buffer when it was written since, while it was the only buffer", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("value", 4);
        shared.create();
        // one frame: 1 flushed while the first buffer (created with zeros) is the only one, then 2, which goes to a second buffer
        shared.updateFloat4("value", 1, 1, 1, 1);
        shared.update();
        shared.updateFloat4("value", 2, 2, 2, 2);
        shared.update();
        const first = (shared as any)._buffers[0][0] as MockGpuBuffer;
        // the next frame: zeros staged, a draw encoded again binds the first buffer, then a flush and a later draw
        engine.frameId = 2;
        shared.updateFloat4("value", 0, 0, 0, 0);
        shared._markBufferUsed();
        shared.update();
        expect(first.gpu[0]).toBe(1);
        expect(shared._isFirstBufferBound()).toBe(false);
        expect((shared.getBuffer() as unknown as MockGpuBuffer).gpu[0]).toBe(0);
    });

    it("compares integer uniforms as packed words, so 0 staged after 0x80000000 (a float -0) is flushed to another buffer", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("mask", [5]); // nonzero initial word, so 0x80000000 is a change for the staging cache
        shared.create();
        const words = (buffer: MockGpuBuffer) => new Uint32Array(buffer.gpu.buffer, buffer.gpu.byteOffset, buffer.gpu.length);
        // one frame: 0x80000000 flushed while the first buffer is the only one, then 2, which goes to a second buffer
        shared.updateUInt("mask", 0x80000000);
        shared.update();
        shared.updateUInt("mask", 2);
        shared.update();
        const first = (shared as any)._buffers[0][0] as MockGpuBuffer;
        // the next frame: 0 staged, a draw encoded again binds the first buffer, then a flush and a later draw
        engine.frameId = 2;
        shared.updateUInt("mask", 0);
        shared._markBufferUsed();
        shared.update();
        expect(words(first)[0]).toBe(0x80000000);
        expect(shared._isFirstBufferBound()).toBe(false);
        expect(words(shared.getBuffer() as unknown as MockGpuBuffer)[0]).toBe(0);
    });

    it("keeps the first buffer bound, without an upload, when it holds an integer whose word is a float NaN (-1)", () => {
        const shared = new UniformBuffer(engine as any, undefined, false, "shared-test");
        shared.addUniform("index", 1);
        shared.create();
        // one frame: -1 (0xFFFFFFFF, a NaN as a float) flushed while the first buffer is the only one, then 2 to a second buffer
        shared.updateInt("index", -1);
        shared.update();
        shared.updateInt("index", 2);
        shared.update();
        const first = (shared as any)._buffers[0][0] as MockGpuBuffer;
        // the next frame: -1 staged again, then a flush
        engine.frameId = 2;
        shared.updateInt("index", -1);
        const upload = vi.spyOn(engine, "updateUniformBuffer");
        shared.update();
        expect(upload).not.toHaveBeenCalled();
        expect(shared._isFirstBufferBound()).toBe(true);
        expect(new Int32Array(first.gpu.buffer, first.gpu.byteOffset, first.gpu.length)[0]).toBe(-1);
    });

    describe("a draw encoded again from its recorded commands, which references the slot of its draw context", () => {
        const slotOf = (owner: WebGPUDrawContext) => (ubo as any)._buffers[(ubo as any)._slotByOwner.get(owner)][0] as MockGpuBuffer;

        it("keeps its slot from being overwritten by a later flush of the same draw context with other values", () => {
            draw(owners[0], 1);
            engine.frameId = 2;
            ubo._markOwnerSlotUsed(owners[0]);
            draw(owners[0], 2);
            expect(slotOf(owners[0]).gpu[0]).toBe(1);
        });

        it("keeps its slot from being taken by another draw context once its own is released", () => {
            draw(owners[0], 1);
            const slot = slotOf(owners[0]);
            engine.frameId = 2;
            ubo._markOwnerSlotUsed(owners[0]);
            ubo._releaseOwnerSlot(owners[0]);
            draw(owners[1], 3);
            expect(slot.gpu[0]).toBe(1);
        });
    });

    it("compares UBO shadow buffers without WeakMap word-view lookups and supports Object.prototype uniform names", () => {
        const protoNamed = new UniformBuffer(engine as unknown as AbstractEngine, undefined, false, "proto", false, true);
        protoNamed.addUniform("toString", 1);
        protoNamed.addUniform("constructor", 1);
        protoNamed.create();
        protoNamed.updateFloat("toString", 42);
        protoNamed.updateFloat("constructor", 7);
        protoNamed.update();

        draw(owners[0], 1);
        engine.frameId = 2;
        const weakMapGetSpy = vi.spyOn(WeakMap.prototype, "get");
        try {
            draw(owners[0], 2);
            const floatArrayLookups = weakMapGetSpy.mock.calls.filter(([key]) => key instanceof Float32Array);
            expect(floatArrayLookups).toHaveLength(0);
        } finally {
            weakMapGetSpy.mockRestore();
        }
    });
});
