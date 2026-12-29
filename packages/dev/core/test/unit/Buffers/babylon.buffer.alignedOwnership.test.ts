import { describe, expect, it } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import "core/Buffers/buffer.align";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("Aligned copy of a vertex buffer", () => {
    it("is kept when a mesh that shares it is disposed", () => {
        const engine = new NullEngine();
        engine._features.forceVertexBufferStrideAndOffsetMultiple4Bytes = true;
        const scene = new Scene(engine);
        const options = { size: 3, type: VertexBuffer.UNSIGNED_BYTE, normalized: true };
        const createMesh = (name: string, colors: VertexBuffer) => {
            const mesh = new Mesh(name, scene);
            mesh.setVerticesBuffer(new VertexBuffer(engine, new Float32Array(9), VertexBuffer.PositionKind));
            mesh.setVerticesBuffer(colors);
            return mesh;
        };
        // 3 bytes per vertex: WebGPU needs a copy with 4
        const colors = new VertexBuffer(engine, new Uint8Array(9), VertexBuffer.ColorKind, options);
        const first = createMesh("first", colors);
        const aligned = colors.effectiveBuffer!;
        expect(colors.getWrapperBuffer().getBuffer()).toBe(aligned);
        const second = createMesh("second", new VertexBuffer(engine, colors.getWrapperBuffer(), VertexBuffer.ColorKind, { ...options, takeBufferOwnership: true }));
        expect(aligned.references).toBe(2);

        second.dispose();
        expect(aligned.references).toBe(1);
        expect(colors.effectiveBuffer).toBe(aligned);

        first.dispose();
        expect(aligned.references).toBe(0);
        scene.dispose();
        engine.dispose();
    });
});
