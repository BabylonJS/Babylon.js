import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { OBJFileLoader } from "loaders/OBJ/objFileLoader.pure";
import { OBJExport } from "serializers/OBJ/objSerializer";

describe("OBJExport", () => {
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

    function createTriangle(name: string, normals: number[] | null, uvs: number[] | null): Mesh {
        const mesh = new Mesh(name, scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
        if (normals) {
            mesh.setVerticesData(VertexBuffer.NormalKind, normals);
        }
        if (uvs) {
            mesh.setVerticesData(VertexBuffer.UVKind, uvs);
        }
        mesh.setIndices([0, 1, 2]);
        return mesh;
    }

    function getFaces(obj: string): string[] {
        return obj.split("\n").filter((line) => line.startsWith("f "));
    }

    async function loadAsync(obj: string): Promise<AbstractMesh[]> {
        return (await new OBJFileLoader().importMeshAsync("", scene, obj, "")).meshes;
    }

    const Normals = [0, 0, 1, 0, 1, 0, 1, 0, 0];
    const UVs = [0, 0, 1, 0, 0, 1];

    it.each([
        ["positions only", null, null, "f 1 2 3"],
        ["uvs", null, UVs, "f 1/1 2/2 3/3"],
        ["normals", Normals, null, "f 1//1 2//2 3//3"],
        ["normals and uvs", Normals, UVs, "f 1/1/1 2/2/2 3/3/3"],
    ])("writes faces that can be loaded again for a mesh with %s", async (_, normals, uvs, face) => {
        const obj = OBJExport.OBJ([createTriangle("triangle", normals, uvs)]);
        expect(getFaces(obj)).toEqual([face]);

        const meshes = await loadAsync(obj);
        expect(meshes.length).toBe(1);
        expect(meshes[0].getTotalVertices()).toBe(3);
        expect(meshes[0].getTotalIndices()).toBe(3);
    });

    it("points to the right normals after a mesh that has none", async () => {
        const obj = OBJExport.OBJ([createTriangle("a", null, null), createTriangle("b", Normals, UVs), createTriangle("c", Normals, null)]);
        expect(getFaces(obj)).toEqual(["f 1 2 3", "f 4/1/1 5/2/2 6/3/3", "f 7//4 8//5 9//6"]);

        const meshes = await loadAsync(obj);
        expect(meshes.map((mesh) => mesh.name)).toEqual(["a", "b", "c"]);
        for (const mesh of [meshes[1], meshes[2]]) {
            // "+ 0" turns the -0 of the mirrored X axis into 0
            expect(Array.from(mesh.getVerticesData(VertexBuffer.NormalKind)!, (value) => value + 0)).toEqual(Normals);
        }
    });
});
