import { describe, it, expect } from "vitest";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { Matrix } from "core/Maths/math.vector";

function createMockWebGpuEngine() {
    let nextId = 1;
    return {
        supportsUniformBuffers: true,
        frameId: 1,
        _uniformBuffers: [] as UniformBuffer[],
        _features: { trackUbosInFrame: true, checkUbosContentBeforeUpload: true, uniformBufferHardCheckMatrix: false },
        createUniformBuffer(data: Float32Array) {
            return { uniqueId: nextId++, gpu: data.slice() };
        },
        createDynamicUniformBuffer(data: Float32Array) {
            return { uniqueId: nextId++, gpu: data.slice() };
        },
        updateUniformBuffer(buffer: { gpu: Float32Array }, data: Float32Array) {
            buffer.gpu = data.slice();
        },
        _releaseBuffer() {
            return true;
        },
    } as any;
}

describe("UniformBuffer shape stability", () => {
    it("keeps one consistent own-property layout across tracked, untracked, created, and bound UniformBuffers", () => {
        const engine = createMockWebGpuEngine();

        const baseline = new UniformBuffer(engine, undefined, false, "untracked-uncreated", false, false);
        const baselineKeys = Object.keys(baseline);

        const tracked = new UniformBuffer(engine, undefined, false, "tracked-created", false, true);
        tracked.addUniform("a", 4);
        tracked.create();

        const dynamicTracked = new UniformBuffer(engine, undefined, true, "dynamic-tracked", false, true);
        dynamicTracked.addUniform("m", 16);
        dynamicTracked.bindToEffect({} as any, "TestBlock");
        dynamicTracked.create();

        const boundAfterCreate = new UniformBuffer(engine, undefined, false, "bound-after", false, false);
        boundAfterCreate.addUniform("x", 1);
        boundAfterCreate.create();
        boundAfterCreate.bindToEffect({} as any, "OtherBlock");

        expect(Object.keys(tracked)).toEqual(baselineKeys);
        expect(Object.keys(dynamicTracked)).toEqual(baselineKeys);
        expect(Object.keys(boundAfterCreate)).toEqual(baselineKeys);

        baseline.dispose();
        tracked.dispose();
        dynamicTracked.dispose();
        boundAfterCreate.dispose();
    });

    it("preserves static updateUniform change detection across word-staged, matrix, and float array writes", () => {
        const engine = createMockWebGpuEngine();
        const ubo = new UniformBuffer(engine, undefined, false, "static-test", false, true);
        ubo.addUniform("f", 4);
        ubo.addUniform("m", 16);
        ubo.addUniform("arr", 4);
        ubo.create();
        ubo.update();

        // Word-staged write via _TempBuffer
        ubo.updateFloat4("f", 1, 2, 3, 4);
        expect(ubo._numBuffers).toBe(2);
        ubo.update();

        // Identical write must not allocate another frame buffer
        ubo.updateFloat4("f", 1, 2, 3, 4);
        expect(ubo._numBuffers).toBe(2);

        // Matrix write (size === 16, fast commit path)
        const mat = Matrix.Translation(3, 4, 5);
        ubo.updateMatrix("m", mat);
        expect(ubo._numBuffers).toBe(3);
        ubo.update();

        // Plain number[] write via updateUniform
        ubo.updateUniform("arr", [0.25, 0.5, 0.75, 1.0], 4);
        expect(ubo._numBuffers).toBe(4);
        ubo.update();

        // Identical plain number[] write must not allocate another frame buffer
        ubo.updateUniform("arr", [0.25, 0.5, 0.75, 1.0], 4);
        expect(ubo._numBuffers).toBe(4);

        ubo.dispose();
    });
});
