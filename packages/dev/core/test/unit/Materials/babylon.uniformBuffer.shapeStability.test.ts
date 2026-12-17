import { describe, it, expect } from "vitest";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { Matrix } from "core/Maths/math.vector";

function createMockWebGpuEngine() {
    let nextId = 1;
    const engine = {
        supportsUniformBuffers: true,
        frameId: 1,
        uploads: 0,
        _uniformBuffers: [] as UniformBuffer[],
        _features: { trackUbosInFrame: true, checkUbosContentBeforeUpload: true, uniformBufferHardCheckMatrix: false },
        createUniformBuffer(data: Float32Array) {
            return { uniqueId: nextId++, gpu: data.slice() };
        },
        createDynamicUniformBuffer(data: Float32Array) {
            return { uniqueId: nextId++, gpu: data.slice() };
        },
        updateUniformBuffer(buffer: { gpu: Float32Array }, data: Float32Array) {
            engine.uploads++;
            buffer.gpu = data.slice();
        },
        _releaseBuffer() {
            return true;
        },
    };
    return engine;
}

function readGpuUniform(ubo: UniformBuffer, name: string, size: number): number[] {
    const location: number = (ubo as any)._uniformLocations[name];
    const gpu: Float32Array = (ubo.getBuffer() as any).gpu;
    return Array.from(gpu.subarray(location, location + size));
}

describe("UniformBuffer shape stability", () => {
    it("keeps one consistent own-property layout across tracked, untracked, created, and bound UniformBuffers", () => {
        const engine = createMockWebGpuEngine();

        const baseline = new UniformBuffer(engine as any, undefined, false, "untracked-uncreated", false, false);
        const baselineKeys = Object.keys(baseline);

        const tracked = new UniformBuffer(engine as any, undefined, false, "tracked-created", false, true);
        tracked.addUniform("a", 4);
        tracked.create();

        const dynamicTracked = new UniformBuffer(engine as any, undefined, true, "dynamic-tracked", false, true);
        dynamicTracked.addUniform("m", 16);
        dynamicTracked.bindToEffect({} as any, "TestBlock");
        dynamicTracked.create();

        const boundAfterCreate = new UniformBuffer(engine as any, undefined, false, "bound-after", false, false);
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
        const ubo = new UniformBuffer(engine as any, undefined, false, "static-test", false, true);
        ubo.addUniform("f", 4);
        ubo.addUniform("m", 16);
        ubo.addUniform("arr", 4);
        ubo.create();
        ubo.update();

        // Word-staged write via _TempBuffer (change several non-exact float32 components at once)
        const initialWord = [1.1, 2.2, 3.3, 4.4];
        const uploadsBeforeWord = engine.uploads;
        ubo.updateFloat4("f", initialWord[0], initialWord[1], initialWord[2], initialWord[3]);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(2);
        ubo.update();
        expect(engine.uploads).toBe(uploadsBeforeWord + 1);
        expect(readGpuUniform(ubo, "f", 4)).toEqual(initialWord.map((v) => Math.fround(v)));

        // Identical word-staged write must not allocate another frame buffer or re-upload
        const uploadsAfterWord = engine.uploads;
        ubo.updateFloat4("f", initialWord[0], initialWord[1], initialWord[2], initialWord[3]);
        expect(ubo.isSync).toBe(true);
        expect(ubo._numBuffers).toBe(2);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterWord);
        expect(ubo._numBuffers).toBe(2);

        // Partial multi-component word-staged write must copy all changed components
        const updatedWord = [1.1, 5.5, 3.3, 6.6];
        ubo.updateFloat4("f", updatedWord[0], updatedWord[1], updatedWord[2], updatedWord[3]);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(3);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterWord + 1);
        expect(readGpuUniform(ubo, "f", 4)).toEqual(updatedWord.map((v) => Math.fround(v)));

        // Matrix write (size === 16, fast commit path)
        const mat = Matrix.Translation(3.1, 4.2, 5.3);
        const uploadsBeforeMatrix = engine.uploads;
        ubo.updateMatrix("m", mat);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(4);
        ubo.update();
        expect(engine.uploads).toBe(uploadsBeforeMatrix + 1);
        expect(readGpuUniform(ubo, "m", 16)).toEqual(Array.from(mat.asArray(), (v) => Math.fround(v)));

        // Plain number[] write via updateUniform with values float32 cannot represent exactly
        const initialArr = [0.1, 0.2, 0.3, 0.7];
        const uploadsBeforeArr = engine.uploads;
        ubo.updateUniform("arr", initialArr, 4);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(5);
        ubo.update();
        expect(engine.uploads).toBe(uploadsBeforeArr + 1);
        expect(readGpuUniform(ubo, "arr", 4)).toEqual(initialArr.map((v) => Math.fround(v)));

        // Identical plain number[] write must match via Math.fround and not allocate or re-upload
        const uploadsAfterArr = engine.uploads;
        ubo.updateUniform("arr", [0.1, 0.2, 0.3, 0.7], 4);
        expect(ubo.isSync).toBe(true);
        expect(ubo._numBuffers).toBe(5);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterArr);
        expect(ubo._numBuffers).toBe(5);

        // Changing several components at once (after an unchanged leading component) must upload all updated components
        const updatedArr = [0.1, 0.6, 0.9, 1.3];
        ubo.updateUniform("arr", updatedArr, 4);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(6);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterArr + 1);
        expect(readGpuUniform(ubo, "arr", 4)).toEqual(updatedArr.map((v) => Math.fround(v)));

        const uploadsAfterUpdatedArr = engine.uploads;
        ubo.updateUniform("arr", [0.1, 0.6, 0.9, 1.3], 4);
        expect(ubo.isSync).toBe(true);
        expect(ubo._numBuffers).toBe(6);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterUpdatedArr);
        expect(ubo._numBuffers).toBe(6);

        // Float32Array write via updateUniform (non-_TempBuffer, size !== 16)
        const floatArr = new Float32Array([0.4, 0.8, 0.9, 1.7]);
        ubo.updateUniform("arr", floatArr, 4);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(7);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterUpdatedArr + 1);
        expect(readGpuUniform(ubo, "arr", 4)).toEqual(Array.from(floatArr, (v) => Math.fround(v)));

        const uploadsAfterFloatArr = engine.uploads;
        ubo.updateUniform("arr", new Float32Array([0.4, 0.8, 0.9, 1.7]), 4);
        expect(ubo.isSync).toBe(true);
        expect(ubo._numBuffers).toBe(7);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterFloatArr);
        expect(ubo._numBuffers).toBe(7);

        // Earlier uniforms in the GPU buffer remain intact
        expect(readGpuUniform(ubo, "f", 4)).toEqual(updatedWord.map((v) => Math.fround(v)));
        expect(readGpuUniform(ubo, "m", 16)).toEqual(Array.from(mat.asArray(), (v) => Math.fround(v)));

        ubo.dispose();
    });

    it("checks 16-float matrix components when uniformBufferHardCheckMatrix is true", () => {
        const engine = createMockWebGpuEngine();
        engine._features.uniformBufferHardCheckMatrix = true;
        const ubo = new UniformBuffer(engine as any, undefined, false, "hard-check-matrix", false, true);
        ubo.addUniform("m", 16);
        ubo.create();
        ubo.update();

        const initialValues = [1, 0.1, 0.2, 0.3, 0, 1, 0.4, 0.6, 0, 0, 1, 0.7, 0.8, 0.9, 1.1, 1];
        const mat = Matrix.FromArray(initialValues);
        const uploadsBeforeFirst = engine.uploads;
        ubo.updateMatrix("m", mat);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(2);
        ubo.update();
        expect(engine.uploads).toBe(uploadsBeforeFirst + 1);
        expect(readGpuUniform(ubo, "m", 16)).toEqual(initialValues.map((v) => Math.fround(v)));

        // Unchanged 16-float matrix with a distinct updateFlag (so _cacheMatrix does not short-circuit)
        // must not mark the buffer as changed, allocate a frame buffer, or re-upload
        const sameMat = Matrix.FromArray(initialValues);
        expect(sameMat.updateFlag).not.toBe(mat.updateFlag);
        const uploadsAfterFirst = engine.uploads;
        ubo.updateMatrix("m", sameMat);
        expect(ubo.isSync).toBe(true);
        expect(ubo._numBuffers).toBe(2);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterFirst);
        expect(ubo._numBuffers).toBe(2);

        // Unchanged 16-element plain number[] via updateUniform must also match via Math.fround
        ubo.updateUniform("m", initialValues, 16);
        expect(ubo.isSync).toBe(true);
        expect(ubo._numBuffers).toBe(2);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterFirst);
        expect(ubo._numBuffers).toBe(2);

        // Changing several components in the 16-float matrix must mark changed and upload all updated values
        const changedValues = [1, 0.1, 0.2, 0.3, 0, 1, 1.4, 0.6, 0, 0, 1, 1.7, 2.1, 2.2, 2.3, 1];
        const changedMat = Matrix.FromArray(changedValues);
        ubo.updateMatrix("m", changedMat);
        expect(ubo.isSync).toBe(false);
        expect(ubo._numBuffers).toBe(3);
        ubo.update();
        expect(engine.uploads).toBe(uploadsAfterFirst + 1);
        expect(readGpuUniform(ubo, "m", 16)).toEqual(changedValues.map((v) => Math.fround(v)));

        ubo.dispose();
    });
});
