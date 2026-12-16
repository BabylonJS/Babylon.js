import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { GLTFFileLoader } from "loaders/glTF/glTFFileLoader.pure";
import "loaders/glTF/2.0/glTFLoader";

describe("glTF 2.1 sparse indices", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function loadSparsePositions(lowWord: number, highWord = 0, indexBytes = 16) {
        const bytes = new Uint8Array(36);
        const view = new DataView(bytes.buffer);
        view.setUint32(16, lowWord, true);
        view.setUint32(20, highWord, true);
        view.setFloat32(24, 1, true);
        const json = {
            asset: { version: "2.1", minVersion: "2.1" },
            scene: 0,
            scenes: [{ nodes: [0] }],
            nodes: [{ mesh: 0 }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
            accessors: [
                {
                    componentType: 5126,
                    count: 3,
                    type: "VEC3",
                    min: [0, 0, 0],
                    max: [1, 0, 0],
                    sparse: { count: 1, indices: { bufferView: 0, byteOffset: 8, componentType: 5135 }, values: { bufferView: 1 } },
                },
            ],
            bufferViews: [
                { buffer: 0, byteOffset: 8, byteLength: indexBytes },
                { buffer: 0, byteOffset: 24, byteLength: 12 },
            ],
            buffers: [{ byteLength: bytes.byteLength }],
        };
        const bin = { byteLength: bytes.byteLength, readAsync: async (offset: number, length: number) => bytes.subarray(offset, offset + length) };
        return new GLTFFileLoader().importMeshAsync(null, scene, { json, bin }, "");
    }

    it("reads a little-endian uint64 index at a nonzero offset", async () => {
        const result = await loadSparsePositions(2);
        expect(Array.from(result.meshes[1].getVerticesData("position")!)).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 0]);
    });

    it("does not truncate the high word of an out-of-range index", async () => {
        await expect(loadSparsePositions(2, 1)).rejects.toThrow(/64-bit index is out of range/i);
    });

    it("does not read indices past the end of their buffer view", async () => {
        await expect(loadSparsePositions(2, 0, 12)).rejects.toThrow(/64-bit index exceeds the buffer view/i);
    });
});
