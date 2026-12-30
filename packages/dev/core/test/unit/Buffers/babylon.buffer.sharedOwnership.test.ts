import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import "core/Buffers/buffer.align";
import { NullEngine } from "core/Engines/nullEngine";
import { Geometry } from "core/Meshes/geometry";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";

describe("Buffer shared between geometries", () => {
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

    const share = (from: VertexBuffer) => new VertexBuffer(engine, from.getWrapperBuffer(), VertexBuffer.PositionKind, { takeBufferOwnership: true });

    const shareWithMesh = (from: Mesh) => {
        const mesh = new Mesh("sharing", scene);
        mesh.setVerticesBuffer(share(from.getVertexBuffer(VertexBuffer.PositionKind)!), false, from.getTotalVertices());
        return mesh;
    };

    it("keeps the buffer of a mesh when a mesh that shares it is disposed", () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const buffer = box.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()!;
        const sharing = shareWithMesh(box);
        expect(buffer.references).toBe(2);

        sharing.dispose();
        expect(buffer.references).toBe(1);
        expect(box.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()).toBe(buffer);

        box.dispose();
        expect(buffer.references).toBe(0);
    });

    it("keeps the buffer when the mesh that created it is disposed first", () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const buffer = box.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()!;
        const sharing = shareWithMesh(box);

        box.dispose();
        expect(buffer.references).toBe(1);
        expect(sharing.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()).toBe(buffer);

        sharing.dispose();
        expect(buffer.references).toBe(0);
    });

    it.each([true, false])("keeps its count when a geometry is given the buffer it has already (disposeExistingBuffer = %s)", (disposeExistingBuffer) => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const vertexBuffer = box.getVertexBuffer(VertexBuffer.PositionKind)!;
        const buffer = vertexBuffer.getBuffer()!;
        const sharing = shareWithMesh(box);

        box.geometry!.setVerticesBuffer(vertexBuffer, box.getTotalVertices(), disposeExistingBuffer);
        expect(buffer.references).toBe(2);

        sharing.dispose();
        expect(buffer.references).toBe(1);
        expect(vertexBuffer.getBuffer()).toBe(buffer);
        box.dispose();
        expect(buffer.references).toBe(0);
    });

    it.each([VertexBuffer.PositionKind, VertexBuffer.NormalKind])("does not count a geometry again when a buffer it kept comes back (%s)", (kind) => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const original = box.getVertexBuffer(kind)!;
        const buffer = original.getBuffer()!;
        const other = new VertexBuffer(engine, new Float32Array(box.getTotalVertices() * 3), kind);
        const otherBuffer = other.getBuffer()!;

        for (let i = 0; i < 3; i++) {
            box.setVerticesBuffer(other, false);
            box.setVerticesBuffer(original, false);
        }
        expect(buffer.references).toBe(1);
        expect(otherBuffer.references).toBe(1);

        box.dispose();
        other.dispose();
        expect(buffer.references).toBe(0);
        expect(otherBuffer.references).toBe(0);
    });

    it("counts a geometry again when the buffer it kept was disposed in the meantime", () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const original = box.getVertexBuffer(VertexBuffer.PositionKind)!;
        const buffer = original.getBuffer()!;
        const sharing = shareWithMesh(box);

        box.setVerticesBuffer(new VertexBuffer(engine, new Float32Array(72), VertexBuffer.PositionKind), false);
        original.dispose();
        expect(buffer.references).toBe(1);
        box.setVerticesBuffer(original);
        expect(buffer.references).toBe(2);

        box.dispose();
        expect(sharing.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()).toBe(buffer);
        sharing.dispose();
        expect(buffer.references).toBe(0);
    });

    it("counts a geometry once when a buffer that was disposed is kept again", () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const original = box.getVertexBuffer(VertexBuffer.PositionKind)!;
        const buffer = original.getBuffer()!;
        const sharing = shareWithMesh(box);
        const other = new VertexBuffer(engine, new Float32Array(72), VertexBuffer.PositionKind);
        box.setVerticesBuffer(other, false);
        original.dispose();

        for (let i = 0; i < 3; i++) {
            box.setVerticesBuffer(original, false);
            expect(buffer.references).toBe(2);
            box.setVerticesBuffer(other, false);
        }
        box.setVerticesBuffer(original, false);

        box.dispose();
        sharing.dispose();
        expect(buffer.references).toBe(0);
    });

    it("counts a geometry again when another one took the disposed buffer first", () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const original = box.getVertexBuffer(VertexBuffer.PositionKind)!;
        const buffer = original.getBuffer()!;
        const sharing = shareWithMesh(box);
        box.setVerticesBuffer(new VertexBuffer(engine, new Float32Array(72), VertexBuffer.PositionKind), false);
        original.dispose();

        const second = new Mesh("second", scene);
        second.setVerticesBuffer(original, false, 24);
        box.setVerticesBuffer(original, false);
        expect(buffer.references).toBe(3);

        second.dispose();
        box.dispose();
        expect(sharing.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()).toBe(buffer);
        sharing.dispose();
        expect(buffer.references).toBe(0);
    });

    it("starts again with one owner when a released buffer is used again", () => {
        const box = MeshBuilder.CreateBox("box", {}, scene);
        const vertexBuffer = box.getVertexBuffer(VertexBuffer.NormalKind)!;
        const normals = new Float32Array(box.getVerticesData(VertexBuffer.NormalKind)!);
        box.geometry!.removeVerticesData(VertexBuffer.NormalKind);
        expect(vertexBuffer.getBuffer()).toBeNull();

        box.setVerticesBuffer(vertexBuffer);
        vertexBuffer.update(normals);

        expect(vertexBuffer.getBuffer()!.references).toBe(1);
    });

    // Without a mesh, a geometry postpones the creation of its GPU buffers
    const createPostponed = () => {
        const first = new Geometry("first", scene);
        first.setVerticesData(VertexBuffer.PositionKind, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
        const vertexBuffer = first.getVertexBuffer(VertexBuffer.PositionKind)!;
        expect(vertexBuffer.getBuffer()).toBeNull();
        return { first, vertexBuffer };
    };

    it("counts the owners it got before the GPU buffer was created", () => {
        const { first, vertexBuffer } = createPostponed();
        const second = new Geometry("second", scene);
        second.setVerticesBuffer(share(vertexBuffer), 3);

        first.applyToMesh(new Mesh("mesh", scene));
        const buffer = vertexBuffer.getBuffer()!;
        expect(buffer.references).toBe(2);

        second.dispose();
        expect(buffer.references).toBe(1);
        first.dispose();
        expect(buffer.references).toBe(0);
    });

    it("does not count an owner that left before the GPU buffer was created", () => {
        const { first, vertexBuffer } = createPostponed();
        const second = new Geometry("second", scene);
        second.setVerticesBuffer(share(vertexBuffer), 3);
        first.dispose();

        second.applyToMesh(new Mesh("mesh", scene));
        expect(second.getVertexBuffer(VertexBuffer.PositionKind)!.getBuffer()!.references).toBe(1);
    });
});
