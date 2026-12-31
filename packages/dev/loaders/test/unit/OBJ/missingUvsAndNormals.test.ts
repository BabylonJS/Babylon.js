import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { Scene } from "core/scene";
import "loaders/OBJ/objFileLoader";

// A square in the xy plane that faces +z, made of two triangles
const Square = ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0"];
const Uvs = ["vt 0.25 0", "vt 0.5 0", "vt 0.75 1"];

describe("OBJ faces without uvs or normals", () => {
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

    /**
     * Loads an OBJ file with one mesh.
     * @param lines The lines of the file
     * @returns The corners of the triangles, with the x of the file
     */
    async function loadCornersAsync(lines: string[]) {
        const { meshes } = await ImportMeshAsync(`data:${lines.join("\n")}`, scene, { pluginExtension: ".obj" });
        expect(meshes).toHaveLength(1);
        const sign = scene.useRightHandedSystem ? 1 : -1;
        const read = (kind: string, size: number, index: number) => {
            const data = meshes[0].getVerticesData(kind);
            return data ? Array.from(data.slice(index * size, index * size + size)) : null;
        };
        const flipX = (vector: number[] | null) => (vector ? [vector[0] * sign + 0, vector[1], vector[2]] : null);
        return Array.from(meshes[0].getIndices()!).map((index) => ({
            position: flipX(read(VertexBuffer.PositionKind, 3, index)),
            uv: read(VertexBuffer.UVKind, 2, index),
            normal: flipX(read(VertexBuffer.NormalKind, 3, index)),
        }));
    }

    const WithUvs = "f 1/1 2/2 3/3";
    const WithoutUvs = "f 1 3 4";

    it.each([
        ["first", [WithUvs, WithoutUvs]],
        ["last", [WithoutUvs, WithUvs]],
    ])("keeps the uvs of the faces that have them when they come %s", async (_name, faces) => {
        const corners = await loadCornersAsync([...Square, ...Uvs, ...faces]);

        const first = faces.indexOf(WithUvs) * 3;
        const last = faces.indexOf(WithoutUvs) * 3;
        expect(corners.slice(first, first + 3).map((corner) => [corner.position, corner.uv])).toEqual([
            [
                [0, 0, 0],
                [0.25, 0],
            ],
            [
                [1, 0, 0],
                [0.5, 0],
            ],
            [
                [1, 1, 0],
                [0.75, 1],
            ],
        ]);
        expect(corners.slice(last, last + 3).map((corner) => [corner.position, corner.uv])).toEqual([
            [
                [0, 0, 0],
                [0, 0],
            ],
            [
                [1, 1, 0],
                [0, 0],
            ],
            [
                [0, 1, 0],
                [0, 0],
            ],
        ]);
    });

    it.each([false, true])("computes the normals of the faces that have none (right handed: %s)", async (useRightHandedSystem) => {
        scene.useRightHandedSystem = useRightHandedSystem;
        const corners = await loadCornersAsync([...Square, "vn 0 0.6 0.8", "f 1//1 2//1 3//1", "f 1 3 4"]);

        expect(corners).toHaveLength(6);
        for (const { normal } of corners.slice(0, 3)) {
            expect(normal![1]).toBeCloseTo(0.6);
            expect(normal![2]).toBeCloseTo(0.8);
        }
        for (const { normal } of corners.slice(3)) {
            expect(normal![1]).toBeCloseTo(0);
            expect(normal![2]).toBeCloseTo(1);
        }
    });

    it("loads faces that refer to uvs and normals the file does not have", async () => {
        const corners = await loadCornersAsync([...Square, ...Uvs, "vn 0 0 1", "f 1/1/1 2/2/1 3/3/1", "f 1/11/11 3/13/13 4/14/14"]);

        expect(corners.map((corner) => corner.uv)).toEqual([
            [0.25, 0],
            [0.5, 0],
            [0.75, 1],
            [0, 0],
            [0, 0],
            [0, 0],
        ]);
        expect(corners.map((corner) => corner.normal![2])).toEqual([1, 1, 1, 1, 1, 1]);
    });

    it("does not add uvs when no face has them", async () => {
        const corners = await loadCornersAsync([...Square, "f 1 2 3", "f 1 3 4"]);

        expect(corners.map((corner) => corner.uv)).toEqual([null, null, null, null, null, null]);
        expect(corners.map((corner) => corner.normal![2])).toEqual([1, 1, 1, 1, 1, 1]);
    });

    it("loads each object with the uvs and normals of its own faces", async () => {
        const { meshes } = await ImportMeshAsync(`data:${["o a", ...Square, ...Uvs, "f 1/1 2/2 3/3", "f 1 3 4", "o b", "f 1 2 3"].join("\n")}`, scene, {
            pluginExtension: ".obj",
        });

        expect(meshes.map((mesh) => [mesh.name, mesh.getTotalVertices(), mesh.getVerticesData(VertexBuffer.UVKind)?.length])).toEqual([
            ["a", 6, 12],
            ["b", 3, undefined],
        ]);
    });
});
