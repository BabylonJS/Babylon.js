import { describe, expect, it } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import "core/Buffers/buffer.align";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("Buffer rebuilt after a context loss", () => {
    it.each([
        ["with its data", true],
        ["without its data", false],
    ])("keeps its owners (%s)", (_name, hasData) => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const vertexBuffer = new VertexBuffer(engine, new Float32Array(9), VertexBuffer.PositionKind, true);
        const first = new Mesh("first", scene);
        first.setVerticesBuffer(vertexBuffer);
        const second = new Mesh("second", scene);
        second.setVerticesBuffer(new VertexBuffer(engine, vertexBuffer.getWrapperBuffer(), VertexBuffer.PositionKind, { takeBufferOwnership: true }));
        if (!hasData) {
            // a partial update drops the data
            vertexBuffer.getWrapperBuffer()._data = null;
            vertexBuffer.getBuffer()!.capacity = 36;
        }
        const before = vertexBuffer.getBuffer()!;
        expect(before.references).toBe(2);

        first.geometry!._rebuild();
        second.geometry!._rebuild();

        const buffer = vertexBuffer.getBuffer()!;
        expect(buffer).not.toBe(before);
        expect(buffer.references).toBe(2);
        second.dispose();
        expect(vertexBuffer.getBuffer()).toBe(buffer);
        first.dispose();
        expect(buffer.references).toBe(0);
        scene.dispose();
        engine.dispose();
    });
});
