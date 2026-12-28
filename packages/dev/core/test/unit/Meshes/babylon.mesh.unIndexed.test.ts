import { NullEngine } from "core/Engines";
import { VertexBuffer } from "core/Buffers/buffer";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths";
import { Mesh, MeshBuilder, SubMesh, VertexData } from "core/Meshes";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Mesh without an index buffer", () => {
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

    // Same content as a glTF primitive without indices
    const createUnIndexedMesh = (x: number) => {
        const box = MeshBuilder.CreateBox("box", { size: 1 }, scene).convertToUnIndexedMesh();
        const mesh = new Mesh("unindexed", scene);
        mesh.isUnIndexed = true;
        const vertexData = new VertexData();
        vertexData.positions = box.getVerticesData(VertexBuffer.PositionKind);
        vertexData.normals = box.getVerticesData(VertexBuffer.NormalKind);
        vertexData.uvs = box.getVerticesData(VertexBuffer.UVKind);
        vertexData.applyToMesh(mesh);
        mesh.position.x = x;
        box.dispose();
        return mesh;
    };

    // Some faces of the box are not drawn, and the sub meshes are not in the order of the vertices
    const setSubMeshes = (mesh: Mesh) => {
        const indexCount = mesh.getTotalIndices();
        mesh.releaseSubMeshes();
        for (const [materialIndex, start, count] of [
            [0, 12, 6],
            [1, 3, 3],
        ]) {
            if (indexCount) {
                new SubMesh(materialIndex, 0, mesh.getTotalVertices(), start, count, mesh);
            } else {
                new SubMesh(materialIndex, start, count, 0, 0, mesh);
            }
        }
        return mesh;
    };

    const getDrawnVertices = (mesh: Mesh) => {
        const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!;
        const indices = mesh.getIndices()!;
        const world = mesh.computeWorldMatrix(true);
        const vertices: string[] = [];
        for (const subMesh of mesh.subMeshes) {
            const start = mesh.isUnIndexed ? subMesh.verticesStart : subMesh.indexStart;
            const count = mesh.isUnIndexed ? subMesh.verticesCount : subMesh.indexCount;
            for (let i = start; i < start + count; i++) {
                const vertex = Vector3.TransformCoordinates(Vector3.FromArray(positions, (mesh.isUnIndexed ? i : indices[i]) * 3), world);
                vertices.push(vertex.asArray().join());
            }
        }
        return vertices;
    };

    it.each([
        ["one sub mesh", false, false],
        ["sub meshes", true, false],
        ["a multi material", false, true],
    ])("is merged with other meshes into %s", (_, subdivideWithSubMeshes, multiMultiMaterials) => {
        const meshes = [createUnIndexedMesh(0), MeshBuilder.CreateBox("box", { size: 1 }, scene), createUnIndexedMesh(5)];
        const drawnVertices = meshes.flatMap(getDrawnVertices);
        expect(drawnVertices.length).toBe(3 * 36);

        const merged = Mesh.MergeMeshes(meshes, true, false, undefined, subdivideWithSubMeshes, multiMultiMaterials)!;

        expect(getDrawnVertices(merged)).toEqual(drawnVertices);
    });

    it.each([
        ["no index buffer", () => createUnIndexedMesh(0)],
        ["an index buffer", () => MeshBuilder.CreateBox("box", { size: 1 }, scene)],
    ])("keeps the sub meshes of a mesh with %s when it is merged into a multi material", (_, createMesh) => {
        const createMaterial = (name: string) => new StandardMaterial(name, scene);
        const withMultiMaterial = setSubMeshes(createMesh());
        const multiMaterial = new MultiMaterial("multi", scene);
        multiMaterial.subMaterials = [createMaterial("first"), createMaterial("second")];
        withMultiMaterial.material = multiMaterial;
        const withMaterial = setSubMeshes(createMesh());
        withMaterial.material = createMaterial("third");
        const last = createMesh();
        last.material = createMaterial("fourth");
        const meshes = [withMultiMaterial, withMaterial, last];
        const drawnVertices = meshes.flatMap(getDrawnVertices);
        expect(drawnVertices.length).toBe(9 + 9 + 36);

        const merged = Mesh.MergeMeshes(meshes, true, false, undefined, false, true)!;

        expect(getDrawnVertices(merged)).toEqual(drawnVertices);
        expect(merged.subMeshes.map((subMesh) => subMesh.getMaterial()!.name)).toEqual(["first", "second", "third", "third", "fourth"]);
    });

    it("keeps its sub meshes when it is merged without a material", () => {
        const meshes = [setSubMeshes(createUnIndexedMesh(0)), createUnIndexedMesh(5)];
        const drawnVertices = meshes.flatMap(getDrawnVertices);

        const merged = Mesh.MergeMeshes(meshes, true, false, undefined, false, true)!;

        expect(getDrawnVertices(merged)).toEqual(drawnVertices);
    });

    it.each(["convertToFlatShadedMesh", "convertToUnIndexedMesh"] as const)("keeps its sub meshes in %s", (method) => {
        const mesh = setSubMeshes(createUnIndexedMesh(0));
        const drawnVertices = getDrawnVertices(mesh);
        expect(drawnVertices.length).toBe(9);

        mesh[method]();

        expect(getDrawnVertices(mesh)).toEqual(drawnVertices);
        expect(mesh.subMeshes.map((subMesh) => [subMesh.materialIndex, subMesh.indexStart, subMesh.indexCount])).toEqual([
            [0, 12, 6],
            [1, 3, 3],
        ]);
    });

    it.each(["convertToFlatShadedMesh", "convertToUnIndexedMesh"] as const)("keeps its vertices in %s", (method) => {
        const mesh = createUnIndexedMesh(0);
        const drawnVertices = getDrawnVertices(mesh);
        const normals = mesh.getVerticesData(VertexBuffer.NormalKind)!;

        mesh[method]();

        expect(mesh.getTotalVertices()).toBe(36);
        expect(getDrawnVertices(mesh)).toEqual(drawnVertices);
        const newNormals = mesh.getVerticesData(VertexBuffer.NormalKind)!;
        expect(normals.every((value, index) => Math.abs(value - newNormals[index]) < 1e-6)).toBe(true);
    });
});
