import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import "core/Culling/ray";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateHotSpotQueryForPickingInfo } from "core/Meshes/abstractMesh.hotSpot";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { CreateDecal } from "core/Meshes/Builders/decalBuilder";
import { Mesh } from "core/Meshes/mesh";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { GreasedLineTools } from "core/Misc/greasedLineTools";
import { RecastJSPlugin } from "core/Navigation/Plugins/recastJSPlugin";
import { MeshParticleEmitter } from "core/Particles/EmitterTypes/meshParticleEmitter";
import { PointsCloudSystem } from "core/Particles/pointsCloudSystem";
import { SolidParticleSystem } from "core/Particles/solidParticleSystem";
import "core/Rendering/edgesRenderer";
import { Scene } from "core/scene";

describe("Triangles of a mesh without an index buffer", () => {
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

    // The same box, the second one is like the glTF loader creates it for a primitive without indices
    function createBoxes(): { indexed: Mesh; unindexed: Mesh } {
        const indexed = CreateBox("box", { size: 2 }, scene).convertToUnIndexedMesh();
        indexed.isUnIndexed = false;

        const unindexed = new Mesh("box", scene);
        unindexed.isUnIndexed = true;
        const vertexData = new VertexData();
        vertexData.positions = indexed.getVerticesData(VertexBuffer.PositionKind);
        vertexData.normals = indexed.getVerticesData(VertexBuffer.NormalKind);
        vertexData.uvs = indexed.getVerticesData(VertexBuffer.UVKind);
        vertexData.applyToMesh(unindexed);
        expect(unindexed.getTotalIndices()).toBe(0);
        return { indexed, unindexed };
    }

    const pick = (mesh: Mesh) => mesh.intersects(new Ray(new Vector3(0.2, 0.1, -5), new Vector3(0, 0, 1)));

    function createNavMesh(mesh: Mesh) {
        const build = vi.fn();
        const recast = {
            NavMesh: class {
                public build = build;
            },
            Vec3: class {},
            rcConfig: class {},
        };
        new RecastJSPlugin(recast).createNavMesh([mesh], {} as any);
        const [positions, vertexCount, indices, indexCount] = build.mock.calls[0];
        return { positions, vertexCount, indices, indexCount };
    }

    it.each<[string, (mesh: Mesh) => unknown]>([
        ["the texture coordinates of a pick", (mesh) => pick(mesh).getTextureCoordinates()!.asArray()],
        ["the hot spot of a pick", (mesh) => CreateHotSpotQueryForPickingInfo(pick(mesh))],
        [
            "a decal",
            (mesh) => Array.from(CreateDecal("decal", mesh, { position: new Vector3(0, 0, -1), normal: new Vector3(0, 0, -1) }).getVerticesData(VertexBuffer.PositionKind)!),
        ],
        ["the edges", (mesh) => mesh.enableEdgesRendering().edgesRenderer!.linesPositions.slice()],
        ["the edges of the first edge finder", (mesh) => mesh.enableEdgesRendering(0.95, true, { useAlternateEdgeFinder: false }).edgesRenderer!.linesPositions.slice()],
        [
            "the facets",
            (mesh) =>
                mesh
                    .updateFacetData()
                    .getFacetLocalPositions()
                    .map((position) => position.asArray()),
        ],
        ["the computed normals", (mesh) => Array.from(mesh.createNormals(true).getVerticesData(VertexBuffer.NormalKind)!)],
        ["the lines of the triangles", (mesh) => GreasedLineTools.MeshesToLines([mesh]).map((line) => line.map((point) => point.asArray()))],
        ["a navigation mesh", (mesh) => createNavMesh(mesh)],
        [
            "the shape of a solid particle",
            (mesh) => {
                const system = new SolidParticleSystem("system", scene);
                system.addShape(mesh, 1);
                return Array.from(system.buildMesh().getIndices()!);
            },
        ],
    ])("are used for %s", (_, use) => {
        const { indexed, unindexed } = createBoxes();
        const expected = use(indexed);

        // Not empty and not null
        expect(JSON.stringify(expected).length).toBeGreaterThan(4);
        expect(use(unindexed)).toEqual(expected);
    });

    it("are used to emit particles from the surface", () => {
        const position = new Vector3();

        new MeshParticleEmitter(createBoxes().unindexed).startPositionFunction(Matrix.Identity(), position, null as any, true);

        expect(Math.max(...position.asArray().map(Math.abs))).toBeCloseTo(1, 5);
    });

    it("are used to place points on the surface", async () => {
        const system = new PointsCloudSystem("system", 1, scene);
        system.addSurfacePoints(createBoxes().unindexed, 20);
        await system.buildMeshAsync();

        expect(system.particles.length).toBe(20);
        for (const particle of system.particles) {
            expect(Math.max(...particle.position.asArray().map(Math.abs))).toBeCloseTo(1, 5);
        }
    });

    it.each([Material.PointListDrawMode, Material.LineListDrawMode, Material.TriangleStripDrawMode])("are not made of other primitives (fill mode %i)", (fillMode) => {
        const { unindexed } = createBoxes();
        unindexed.material = new StandardMaterial("material", scene);
        unindexed.material.fillMode = fillMode;

        expect(unindexed.enableEdgesRendering().edgesRenderer!.linesPositions).toEqual([]);
        expect(unindexed.updateFacetData().facetNb).toBe(0);
    });
});
