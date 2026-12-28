import { NullEngine } from "core/Engines";
import { VertexBuffer } from "core/Buffers/buffer";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths";
import { Mesh, MeshBuilder, SubMesh, VertexData } from "core/Meshes";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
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

    describe.each([
        ["without an index buffer", () => createUnIndexedMesh(0)],
        ["that is flat shaded", () => MeshBuilder.CreateBox("box", { size: 1 }, scene).convertToFlatShadedMesh()],
    ])("%s", (_, createMesh) => {
        /** The values of a vertex buffer or a morph target, grouped by triangle and vertex in the order they are drawn. */
        const getTriangles = (data: ArrayLike<number>, size: number) =>
            Array.from({ length: data.length / size / 3 }, (_triangle, triangle) =>
                [0, 1, 2].map((vertex) => Array.from({ length: size }, (_component, component) => data[(triangle * 3 + vertex) * size + component]))
            );

        /** Positive if the front faces of a closed mesh face outwards. */
        const getVolume = (mesh: Mesh) => {
            const matrix = mesh.computeWorldMatrix(true);
            let volume = 0;
            for (const triangle of getTriangles(mesh.getVerticesData(VertexBuffer.PositionKind)!, 3)) {
                const [a, b, c] = triangle.map((position) => Vector3.TransformCoordinates(Vector3.FromArray(position), matrix));
                volume -= Vector3.Dot(a, Vector3.Cross(b, c)) / 6;
            }
            // A mirrored world matrix reverses the front faces when the mesh is drawn
            return volume * Math.sign(matrix.determinant());
        };

        it("flips its faces with all the data of the vertices", () => {
            const mesh = createMesh();
            mesh.releaseSubMeshes();
            SubMesh.AddToMesh(0, 12, 6, 12, 6, mesh);
            SubMesh.AddToMesh(1, 3, 3, 3, 3, mesh);
            const target = new MorphTarget("target", 1, scene);
            target.setPositions(mesh.getVerticesData(VertexBuffer.PositionKind)!.map((value, index) => value + index));
            mesh.morphTargetManager = new MorphTargetManager(scene);
            mesh.morphTargetManager.addTarget(target);

            const getData = () => [
                getTriangles(mesh.getVerticesData(VertexBuffer.PositionKind)!, 3),
                getTriangles(mesh.getVerticesData(VertexBuffer.NormalKind)!, 3),
                getTriangles(mesh.getVerticesData(VertexBuffer.UVKind)!, 2),
                getTriangles(target.getPositions()!, 3),
            ];
            const getRanges = () => mesh.subMeshes.map((subMesh) => [subMesh.materialIndex, subMesh.verticesStart, subMesh.verticesCount]);
            const expected = getData().map((triangles) => triangles.map(([a, b, c]) => [a, c, b]));
            const ranges = getRanges();

            mesh.flipFaces();

            expect(getData()).toEqual(expected);
            expect(getRanges()).toEqual(ranges);
            expect(mesh.isUnIndexed).toBe(true);
        });

        it("still faces outwards when a mirrored transform is baked", () => {
            const mesh = createMesh();
            mesh.scaling.x = -2;
            expect(getVolume(mesh)).toBeCloseTo(2);

            mesh.bakeCurrentTransformIntoVertices();

            expect(getVolume(mesh)).toBeCloseTo(2);
        });
    });
});
