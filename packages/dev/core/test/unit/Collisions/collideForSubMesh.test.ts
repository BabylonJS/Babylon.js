import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VertexBuffer } from "core/Buffers/buffer";
import "core/Collisions/collisionCoordinator";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { SubMesh } from "core/Meshes/subMesh";
import { Scene } from "core/scene";

describe("Collisions with submeshes", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.collisionsEnabled = true;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // A wavy ground of 40 x 40 quads, whose rows are cut into 40 submeshes
    const createGround = (range: (indices: number[]) => [start: number, count: number]) => {
        const ground = MeshBuilder.CreateGround("ground", { width: 40, height: 40, subdivisions: 40, updatable: true }, scene);
        const positions = ground.getVerticesData(VertexBuffer.PositionKind)!;
        for (let i = 0; i < positions.length; i += 3) {
            positions[i + 1] = Math.sin(positions[i]) * 0.5 + Math.cos(positions[i + 2]) * 0.5;
        }
        ground.updateVerticesData(VertexBuffer.PositionKind, positions);
        ground.checkCollisions = true;
        const indices = Array.from(ground.getIndices()!);
        const count = 40 * 6;
        ground.releaseSubMeshes();
        ground.subMeshes = [];
        for (let start = 0; start < indices.length; start += count) {
            const [verticesStart, verticesCount] = range(indices.slice(start, start + count));
            new SubMesh(0, verticesStart, verticesCount, start, count, ground);
        }
        return ground;
    };
    const allVertices = (): [number, number] => [0, 41 * 41];
    const ownVertices = (indices: number[]): [number, number] => {
        const first = Math.min(...indices);
        return [first, Math.max(...indices) - first + 1];
    };

    // Falls on the mesh from above and returns the heights it stops at
    const drop = (mesh: Mesh) => {
        const heights: number[] = [];
        const player = MeshBuilder.CreateBox("player", { size: 1 }, scene);
        player.ellipsoid = new Vector3(0.5, 0.5, 0.5);
        for (let x = -15; x <= 15; x += 3.7) {
            for (let z = -15; z <= 15; z += 4.3) {
                player.position.set(x, 3, z);
                player.computeWorldMatrix(true);
                player.moveWithCollisions(new Vector3(0.1, -5, 0.1));
                heights.push(player.position.y);
            }
        }
        player.dispose();
        expect(mesh.isDisposed()).toBe(false);
        return heights;
    };

    it("collides the same whatever the vertex ranges of the submeshes", () => {
        const own = createGround(ownVertices);
        const expected = drop(own);
        own.dispose();

        expect(expected.every((height) => height > -1 && height < 3)).toBe(true);
        expect(drop(createGround(allVertices))).toEqual(expected);
    });

    it("transforms only the vertices of the triangles", () => {
        const ground = createGround(allVertices);
        drop(ground);

        const collided = ground.subMeshes.filter((subMesh) => subMesh._lastColliderWorldVertices);
        expect(collided.length).toBeGreaterThan(0);
        for (const subMesh of collided) {
            // two rows of 41 vertices
            expect(new Set(subMesh._lastColliderWorldVertices).size).toBe(82);
        }
    });

    // Every triangle becomes a point: nothing is left to collide with
    it.each<[string, (ground: Mesh) => void]>([
        ["updateIndices", (ground) => ground.updateIndices(new Array(ground.getTotalIndices()).fill(0))],
        ["setIndices", (ground) => ground.setIndices(new Array(ground.getTotalIndices()).fill(0), null, true, true)],
        ["setIndices with the same array", (ground) => ground.setIndices((ground.getIndices() as number[]).fill(0), null, true, true)],
    ])("follows indices changed with %s", (_name, change) => {
        const ground = createGround(allVertices);
        ground.setIndices(Array.from(ground.getIndices()!), null, true, true);
        expect(drop(ground).every((height) => height > -1)).toBe(true);

        change(ground);

        expect(ground.subMeshes).toHaveLength(40);
        expect(drop(ground).every((height) => height === -2)).toBe(true);
    });

    // Every triangle becomes a point or a line at the edge of the ground, away from the player. The bounding box stays the same
    it.each<[string, (ground: Mesh, positions: Float32Array) => void]>([
        ["updateVerticesData", (ground, positions) => ground.updateVerticesData(VertexBuffer.PositionKind, positions)],
        ["setVerticesData", (ground, positions) => ground.setVerticesData(VertexBuffer.PositionKind, positions, true)],
    ])("follows positions changed with %s", (_name, change) => {
        const ground = createGround(allVertices);
        expect(drop(ground).every((height) => height > -1)).toBe(true);
        const { minimum, maximum } = ground.getBoundingInfo();
        const corners = [minimum, new Vector3(maximum.x, minimum.y, minimum.z), maximum];
        const total = ground.getTotalVertices();
        const positions = new Float32Array(total * 3);
        for (let i = 0; i < total; i++) {
            corners[Math.floor((i * corners.length) / total)].toArray(positions, i * 3);
        }

        change(ground, positions);

        expect(ground.subMeshes).toHaveLength(40);
        expect(drop(ground).every((height) => height === -2)).toBe(true);
    });

    it("does not fail when the indices are only on the GPU", () => {
        const ground = MeshBuilder.CreateGround("ground", { width: 40, height: 40, subdivisions: 2 }, scene);
        ground.checkCollisions = true;
        ground.geometry!.setIndexBuffer(engine.createIndexBuffer([0, 1, 3]), ground.getTotalVertices(), 3);

        expect(() => drop(ground)).not.toThrow();
    });

    it("follows a new index range", () => {
        const ground = createGround(allVertices);
        const subMesh = ground.subMeshes[0];
        ground.subMeshes = [subMesh];
        const player = MeshBuilder.CreateBox("player", { size: 1 }, scene);
        player.ellipsoid = new Vector3(0.5, 0.5, 0.5);
        const fall = (z: number) => {
            player.position.set(0, 3, z);
            player.computeWorldMatrix(true);
            player.moveWithCollisions(new Vector3(0, -5, 0));
            return player.position.y;
        };
        // the first row of quads is at one side of the ground
        const [first, last] = [19.5, -19.5];
        expect(fall(first)).toBeGreaterThan(-1);
        expect(fall(last)).toBe(-2);

        subMesh.indexStart = 39 * 40 * 6;

        expect(fall(first)).toBe(-2);
        expect(fall(last)).toBeGreaterThan(-1);
    });
});
