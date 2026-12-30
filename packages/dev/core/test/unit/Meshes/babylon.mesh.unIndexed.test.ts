import { NullEngine } from "core/Engines";
import { VertexBuffer } from "core/Buffers/buffer";
import { Material } from "core/Materials/material";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths";
import { Mesh, MeshBuilder, SubMesh, VertexData } from "core/Meshes";
import { Logger } from "core/Misc/logger";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

    describe("flips its faces", () => {
        const getTriangles = (mesh: Mesh) => {
            const vertices = getDrawnVertices(mesh);
            return Array.from({ length: vertices.length / 3 }, (_, triangle) => vertices.slice(triangle * 3, triangle * 3 + 3));
        };
        const getFlippedTriangles = (mesh: Mesh) => getTriangles(mesh).map(([a, b, c]) => [a, c, b]);
        const getVertexRanges = (mesh: Mesh) => mesh.subMeshes.map((subMesh) => [subMesh.materialIndex, subMesh.verticesStart, subMesh.verticesCount]);
        const createFlatShadedMesh = () => MeshBuilder.CreateBox("box", { size: 1 }, scene).convertToFlatShadedMesh();
        const setVertexRanges = (mesh: Mesh, ranges: [start: number, count: number][]) => {
            mesh.releaseSubMeshes();
            ranges.forEach(([start, count], materialIndex) => new SubMesh(materialIndex, start, count, 0, 0, mesh));
            return mesh;
        };
        const setFillMode = (mesh: Mesh, fillMode: number) => {
            mesh.material = new StandardMaterial("material", scene);
            mesh.material.fillMode = fillMode;
            return mesh;
        };

        /** Positive if the front faces of a closed mesh face outwards. */
        const getVolume = (mesh: Mesh) => {
            const volume = getTriangles(mesh).reduce((sum, triangle) => {
                const [a, b, c] = triangle.map((vertex) => Vector3.FromArray(vertex.split(",").map(Number)));
                return sum - Vector3.Dot(a, Vector3.Cross(b, c)) / 6;
            }, 0);
            // A mirrored world matrix reverses the front faces when the mesh is drawn
            return volume * Math.sign(mesh.computeWorldMatrix(true).determinant());
        };

        describe.each([
            ["no index buffer", () => createUnIndexedMesh(0)],
            ["an index buffer that is not in use", createFlatShadedMesh],
        ])("with %s", (_, createMesh) => {
            it.each<[string, [start: number, count: number][]]>([
                ["one sub mesh", [[0, 36]]],
                [
                    "sub meshes",
                    [
                        [12, 6],
                        [3, 3],
                    ],
                ],
                ["a sub mesh that starts inside a triangle", [[2, 6]]],
                [
                    "sub meshes that overlap",
                    [
                        [0, 6],
                        [2, 6],
                        [3, 3],
                        [0, 6],
                    ],
                ],
            ])("and %s", (_ranges, ranges) => {
                const mesh = setVertexRanges(createMesh(), ranges);
                const triangles = getTriangles(mesh);
                const flippedTriangles = getFlippedTriangles(mesh);
                const vertexRanges = getVertexRanges(mesh);

                mesh.flipFaces();
                expect(getTriangles(mesh)).toEqual(flippedTriangles);
                expect(getVertexRanges(mesh)).toEqual(vertexRanges);

                mesh.flipFaces();
                expect(getTriangles(mesh)).toEqual(triangles);
            });

            it("when a mirrored transform is baked", () => {
                const mesh = setVertexRanges(createMesh(), [
                    [18, 18],
                    [0, 18],
                ]);
                mesh.scaling.x = -2;
                expect(getVolume(mesh)).toBeCloseTo(2);

                mesh.bakeCurrentTransformIntoVertices();

                expect(getVolume(mesh)).toBeCloseTo(2);
                expect(getVertexRanges(mesh)).toEqual([
                    [0, 18, 18],
                    [1, 0, 18],
                ]);
            });
        });

        it("if its sub meshes have other ranges in an index buffer that is not in use", () => {
            const mesh = createFlatShadedMesh();
            mesh.releaseSubMeshes();
            new SubMesh(0, 12, 6, 0, 3, mesh);
            const flippedTriangles = getFlippedTriangles(mesh);
            expect(flippedTriangles.length).toBe(2);

            mesh.flipFaces();

            expect(getTriangles(mesh)).toEqual(flippedTriangles);
        });

        it("without the vertices of an incomplete triangle", () => {
            const mesh = setVertexRanges(createUnIndexedMesh(0), [
                [0, 8],
                [9, 3],
            ]);
            const triangles = getFlippedTriangles(
                setVertexRanges(createUnIndexedMesh(0), [
                    [0, 6],
                    [9, 3],
                ])
            );

            mesh.flipFaces();

            expect(getTriangles(mesh)).toEqual(triangles);
        });

        it("and keeps the vertices, so morph targets still fit", () => {
            const source = createUnIndexedMesh(0);
            const target = new MorphTarget("target", 1, scene);
            const manager = new MorphTargetManager(scene);
            const positions = source.getVerticesData(VertexBuffer.PositionKind)!.map((value, index) => value + index);
            const uvs = source.getVerticesData(VertexBuffer.UVKind)!.map((value, index) => value + index);
            target.setPositions(positions.slice());
            target.setUV2s(uvs.slice());
            manager.addTarget(target);
            source.morphTargetManager = manager;
            // A clone has the same morph target manager, also with its own geometry
            const clone = source.clone("clone").makeGeometryUnique();
            const triangles = getTriangles(source);
            const flippedTriangles = getFlippedTriangles(clone);
            const clonePositions = clone.getVerticesData(VertexBuffer.PositionKind)!.slice();

            clone.flipFaces();

            expect(getTriangles(clone)).toEqual(flippedTriangles);
            expect(getTriangles(source)).toEqual(triangles);
            expect(source.isUnIndexed).toBe(true);
            expect(clone.getVerticesData(VertexBuffer.PositionKind)).toEqual(clonePositions);
            expect(clone.morphTargetManager).toBe(manager);
            expect(target.getPositions()).toEqual(positions);
            expect(target.getUV2s()).toEqual(uvs);
        });

        it("with a morph target that has no positions", () => {
            const mesh = createUnIndexedMesh(0);
            const target = new MorphTarget("target", 1, scene);
            target.setNormals(mesh.getVerticesData(VertexBuffer.NormalKind)!);
            mesh.morphTargetManager = new MorphTargetManager(scene);
            mesh.morphTargetManager.areUpdatesFrozen = true;
            mesh.morphTargetManager.addTarget(target);
            const flippedTriangles = getFlippedTriangles(mesh);

            mesh.flipFaces();

            expect(getTriangles(mesh)).toEqual(flippedTriangles);
        });

        it("together with clones that have the same geometry and other sub meshes", () => {
            const mesh = setVertexRanges(createFlatShadedMesh(), [
                [0, 18],
                [18, 18],
            ]);
            const unIndexedClone = setVertexRanges(mesh.clone("unIndexedClone"), [
                [12, 6],
                [0, 36],
            ]);
            const indexedClone = mesh.clone("indexedClone");
            indexedClone.isUnIndexed = false;
            indexedClone.releaseSubMeshes();
            new SubMesh(0, 0, 36, 24, 12, indexedClone);
            const meshes = [mesh, unIndexedClone, indexedClone];
            const flippedTriangles = meshes.map(getFlippedTriangles);
            const vertexRanges = meshes.map(getVertexRanges);

            mesh.flipFaces();

            expect(meshes.map(getTriangles)).toEqual(flippedTriangles);
            expect(meshes.map(getVertexRanges)).toEqual(vertexRanges);
            // Each triangle is there only once
            expect(mesh.getTotalIndices()).toBe(36);
        });

        it.each([
            ["complete", 36],
            ["incomplete", 34],
        ])("and keeps the indices of a clone that uses an index buffer with %s triangles", (_, indexCount) => {
            const clone = MeshBuilder.CreateBox("box", { size: 1 }, scene);
            clone.setIndices(clone.getIndices()!.slice(0, indexCount));
            const mesh = clone.clone("mesh");
            mesh.isUnIndexed = true;
            setVertexRanges(mesh, [[3, 18]]);
            clone.releaseSubMeshes();
            new SubMesh(0, 0, 24, 6, 12, clone);
            const meshes = [mesh, clone];
            const flippedTriangles = meshes.map(getFlippedTriangles);

            mesh.flipFaces();
            expect(meshes.map(getTriangles)).toEqual(flippedTriangles);

            mesh.flipFaces();
            expect(meshes.map(getFlippedTriangles)).toEqual(flippedTriangles);
        });

        it.each([
            ["no index buffer", () => createUnIndexedMesh(0)],
            ["an index buffer that is not in use", createFlatShadedMesh],
        ])("but not those of a clone that draws points with %s", (_, createMesh) => {
            const mesh = setVertexRanges(createMesh(), [[0, 6]]);
            const clone = setFillMode(mesh.clone("clone"), Material.PointListDrawMode);
            clone.releaseSubMeshes();
            new SubMesh(0, 0, 18, 0, 18, clone);
            new SubMesh(1, 18, 18, 18, 18, clone);
            const vertices = getDrawnVertices(clone);
            const vertexRanges = getVertexRanges(clone);

            mesh.flipFaces();

            expect(mesh.isUnIndexed).toBe(false);
            expect(clone.isUnIndexed).toBe(true);
            expect(getDrawnVertices(clone)).toEqual(vertices);
            expect(getVertexRanges(clone)).toEqual(vertexRanges);
        });

        it("only if it has vertices and sub meshes", () => {
            const meshWithoutGeometry = new Mesh("meshWithoutGeometry", scene);
            const meshWithoutVertices = new Mesh("meshWithoutVertices", scene);
            meshWithoutVertices.setVerticesData(VertexBuffer.NormalKind, [0, 0, 1]);
            meshWithoutVertices.subMeshes = [];
            new SubMesh(0, 0, 3, 0, 0, meshWithoutVertices, undefined, false);
            const meshWithoutSubMeshes = createUnIndexedMesh(0);
            meshWithoutSubMeshes.subMeshes = [];

            for (const mesh of [meshWithoutGeometry, meshWithoutVertices, meshWithoutSubMeshes]) {
                mesh.isUnIndexed = true;
                mesh.flipFaces();
                expect(mesh.isUnIndexed).toBe(true);
                expect(mesh.getTotalIndices()).toBe(0);
            }
        });

        it.each([
            ["no index buffer", () => createUnIndexedMesh(0)],
            ["an index buffer that is not in use", createFlatShadedMesh],
        ])("without adding a sub mesh when a mirrored transform is baked with %s", (_, createMesh) => {
            const mesh = createMesh();
            mesh.subMeshes = [];
            mesh.scaling.x = -1;

            mesh.bakeCurrentTransformIntoVertices();

            expect(mesh.subMeshes.length).toBe(0);
        });

        it.each([
            ["triangle strip", Material.TriangleStripDrawMode, 1],
            ["triangle fan", Material.TriangleFanDrawMode, 1],
            ["line list", Material.LineListDrawMode, 0],
            ["point list", Material.PointListDrawMode, 0],
        ])("but not if it is a %s", (_, fillMode, warningCount) => {
            const mesh = setVertexRanges(createUnIndexedMesh(0), [[0, 5]]);
            const overriddenMesh = mesh.clone("overriddenMesh").makeGeometryUnique();
            setFillMode(mesh, fillMode);
            overriddenMesh.overrideRenderingFillMode = fillMode;
            // One of the sub meshes is enough
            const mixedMesh = setVertexRanges(createUnIndexedMesh(0), [
                [0, 6],
                [6, 5],
            ]);
            const material = new MultiMaterial("multi", scene);
            material.subMaterials = [new StandardMaterial("triangles", scene), mesh.material];
            mixedMesh.material = material;
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            for (const [meshToFlip, warnings] of [
                [mesh, warningCount],
                [overriddenMesh, warningCount],
                [mixedMesh, 1],
            ] as const) {
                const drawnVertices = getDrawnVertices(meshToFlip);
                warn.mockClear();

                meshToFlip.flipFaces();

                expect(warn).toHaveBeenCalledTimes(warnings);
                expect(meshToFlip.isUnIndexed).toBe(true);
                expect(getDrawnVertices(meshToFlip)).toEqual(drawnVertices);
            }
            warn.mockRestore();
        });
    });
});
