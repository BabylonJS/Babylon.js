import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type VertexBuffer } from "core/Buffers/buffer";
import { DataBuffer } from "core/Buffers/dataBuffer";
import { NullEngine } from "core/Engines/nullEngine";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import "core/Meshes/thinInstanceMesh";

/** A dynamic vertex buffer with the content the GPU would hold */
class FakeGPUBuffer extends DataBuffer {
    public constructor(public readonly content: Float32Array) {
        super();
        this.capacity = content.byteLength;
    }
}

describe("Thin instance buffers after a context loss", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        vi.spyOn(engine, "createDynamicVertexBuffer").mockImplementation((data) => {
            const buffer = new FakeGPUBuffer(typeof data === "number" ? new Float32Array(data / Float32Array.BYTES_PER_ELEMENT) : Float32Array.from(data as Float32Array));
            buffer.references = 1;
            return buffer;
        });
        vi.spyOn(engine, "updateDynamicVertexBuffer").mockImplementation((buffer, data, byteOffset = 0, byteLength) => {
            const source = data as Float32Array;
            const length = byteLength === undefined ? source.length : byteLength / Float32Array.BYTES_PER_ELEMENT;
            (buffer as FakeGPUBuffer).content.set(source.subarray(0, length), byteOffset / Float32Array.BYTES_PER_ELEMENT);
        });
        scene = new Scene(engine);
        box = MeshBuilder.CreateBox("box", {}, scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function content(kind: string): number[] {
        return Array.from(((box.getVertexBuffer(kind) as VertexBuffer).getBuffer() as FakeGPUBuffer).content);
    }

    it("hold the last order of the splats sorted on the CPU", () => {
        const order = Float32Array.from({ length: 32 }, (_, i) => i);
        box.thinInstanceSetBuffer("splatIndex", order, 16, false);
        // A new sort writes into the same array
        order.reverse();
        box.thinInstanceBufferUpdated("splatIndex");
        expect(content("splatIndex0")).toEqual(Array.from(order));
        const lost = box.getVertexBuffer("splatIndex0")!.getBuffer();

        // Two losses in a row
        for (let loss = 0; loss < 2; loss++) {
            scene._rebuildGeometries();
            expect(box.getVertexBuffer("splatIndex0")!.getBuffer()).not.toBe(lost);
            expect(content("splatIndex0")).toEqual(Array.from(order));
        }
    });

    it("hold the attributes of which a range was updated", () => {
        const colors = new Float32Array(12).fill(1);
        box.thinInstanceSetBuffer("color", colors, 4, false);
        colors.set([0.5, 0.25, 0.75], 4);
        box.thinInstancePartialBufferUpdate("color", 1, 1);
        expect(content("instanceColor")).toEqual(Array.from(colors));

        scene._rebuildGeometries();
        expect(content("instanceColor")).toEqual(Array.from(colors));
    });

    it("are uploaded once when the buffer has kept its data", () => {
        const order = new Float32Array(16).fill(3);
        box.thinInstanceSetBuffer("splatIndex", order, 16, false);

        scene._rebuildGeometries();
        expect(content("splatIndex0")).toEqual(Array.from(order));
        expect(engine.updateDynamicVertexBuffer).not.toHaveBeenCalled();
    });
});
