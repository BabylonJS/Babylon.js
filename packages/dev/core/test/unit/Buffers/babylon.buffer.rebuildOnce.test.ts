import { describe, expect, it, vi } from "vitest";
import { AssetContainer } from "core/assetContainer";
import { VertexBuffer } from "core/Buffers/buffer";
import "core/Buffers/buffer.align";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("Buffer shared by several geometries", () => {
    it("is rebuilt once with the geometries of the scene", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const shared = new VertexBuffer(engine, new Float32Array(9), VertexBuffer.PositionKind, true);
        for (let i = 0; i < 3; i++) {
            new Mesh("mesh" + i, scene).setVerticesBuffer(
                i ? new VertexBuffer(engine, shared.getWrapperBuffer(), VertexBuffer.PositionKind, { takeBufferOwnership: true }) : shared
            );
        }
        const own = new VertexBuffer(engine, new Float32Array(9), VertexBuffer.PositionKind, true);
        new Mesh("own", scene).setVerticesBuffer(own);
        const before = [shared.getBuffer(), own.getBuffer()];
        const create = vi.spyOn(engine, "createDynamicVertexBuffer");

        scene._rebuildGeometries();

        expect(create).toHaveBeenCalledTimes(2);
        expect(shared.getBuffer()).not.toBe(before[0]);
        expect(own.getBuffer()).not.toBe(before[1]);

        // and again after another context loss
        scene._rebuildGeometries();
        expect(create).toHaveBeenCalledTimes(4);
        scene.dispose();
        engine.dispose();
    });

    it("is rebuilt once with the geometries of an asset container that is not in the scene", () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const container = new AssetContainer(scene);
        const shared = new VertexBuffer(engine, new Float32Array(9), VertexBuffer.PositionKind, true);
        for (let i = 0; i < 3; i++) {
            const mesh = new Mesh("mesh" + i, scene);
            mesh.setVerticesBuffer(i ? new VertexBuffer(engine, shared.getWrapperBuffer(), VertexBuffer.PositionKind, { takeBufferOwnership: true }) : shared);
            container.meshes.push(mesh);
            container.geometries.push(mesh.geometry!);
        }
        container.removeAllFromScene();
        expect(scene.geometries).toHaveLength(0);
        const before = shared.getBuffer();
        const create = vi.spyOn(engine, "createDynamicVertexBuffer");

        engine.onContextRestoredObservable.notifyObservers(engine);

        expect(create).toHaveBeenCalledTimes(1);
        expect(shared.getBuffer()).not.toBe(before);
        container.dispose();
        scene.dispose();
        engine.dispose();
    });
});
