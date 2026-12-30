import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { Scene } from "core/scene";
import "loaders/OBJ/objFileLoader";

// Every kind of statement the loader reads, with one space between the values.
const Lines = [
    "o quad",
    "v 0 0 0 1 0 0",
    "v 1 0 0 0 1 0",
    "v 1 1 0 0 0 1",
    "v 0 1 0 1 1 0",
    "vt 0 0",
    "vt 1 0",
    "vt 1 1",
    "vt 0 1",
    "vn 0 0 1",
    "usemtl red",
    "f 1/1/1 2/2/1 3/3/1",
    "usemtl blue",
    "f 1/1/1 3/3/1 4/4/1",
    "g positions and normals",
    "f 1//1 2//1 3//1 4//1",
    "g positions and uvs",
    "f 1/1 2/2 3/3 4/4",
    "o positions",
    "f 1 2 3 4",
    "o lines",
    "l 1 2 3 4",
];

describe("OBJ whitespace", () => {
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

    async function loadAsync(lines: string[]) {
        const { meshes } = await ImportMeshAsync(`data:${lines.join("\n")}`, scene, { pluginExtension: ".obj", pluginOptions: { obj: { importVertexColors: true } } });
        return meshes.map((mesh) => ({
            name: mesh.name,
            indices: Array.from(mesh.getIndices() ?? []),
            positions: Array.from(mesh.getVerticesData(VertexBuffer.PositionKind) ?? []),
            uvs: Array.from(mesh.getVerticesData(VertexBuffer.UVKind) ?? []),
            normals: Array.from(mesh.getVerticesData(VertexBuffer.NormalKind) ?? []),
            colors: Array.from(mesh.getVerticesData(VertexBuffer.ColorKind) ?? []),
        }));
    }

    it.each([
        ["a tab", "\t"],
        ["three spaces", "   "],
        ["five spaces", "     "],
        ["a tab between two spaces", " \t "],
    ])("loads values separated by %s like values separated by one space", async (_name, separator) => {
        const expected = await loadAsync(Lines);
        const actual = await loadAsync(Lines.map((line) => line.replace(/ /g, separator)));

        expect(expected).toHaveLength(6);
        expect(expected.every((mesh) => mesh.indices.length > 0)).toBe(true);
        expect(actual).toEqual(expected);
    });

    it("loads the positions and the face of a triangle separated by tabs", async () => {
        const [triangle] = await loadAsync(["v\t1\t2\t3", "v\t4\t5\t6", "v\t7\t8\t10", "f\t1\t2\t3"]);

        expect(triangle.indices).toEqual([0, 1, 2]);
        expect(triangle.positions).toEqual([-1, 2, 3, -4, 5, 6, -7, 8, 10]);
    });
});
