import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { QuadraticErrorSimplification } from "core/Meshes/meshSimplification";
import { Scene } from "core/scene";

describe("QuadraticErrorSimplification", () => {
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

    async function simplifyAsync(mesh: Mesh, quality: number, optimizeMesh?: boolean): Promise<Mesh> {
        return await new Promise((resolve) => new QuadraticErrorSimplification(mesh).simplify({ quality, distance: 1, optimizeMesh }, resolve));
    }

    // The faces of a mesh made of planes keep their area as long as there are no holes and the outline does not change
    function getArea(mesh: Mesh): number {
        const positions = mesh.getVerticesData(VertexBuffer.PositionKind)!;
        const indices = mesh.getIndices()!;
        let area = 0;
        for (let i = 0; i < indices.length; i += 3) {
            const [a, b, c] = [0, 1, 2].map((corner) => Vector3.FromArray(positions, indices[i + corner] * 3));
            area += Vector3.Cross(b.subtract(a), c.subtract(a)).length() / 2;
        }
        return area;
    }

    it.each([false, true])("keeps the outline of an open mesh (optimizeMesh: %s)", async (optimizeMesh) => {
        const ground = CreateGround("ground", { width: 10, height: 10, subdivisions: 20 }, scene);

        const simplified = await simplifyAsync(ground, 0.5, optimizeMesh);

        expect(simplified.getTotalIndices()).toBe(ground.getTotalIndices() / 2);
        expect(getArea(simplified)).toBeCloseTo(100, 3);
    });

    it("does not open holes where faces do not share their vertices", async () => {
        const box = CreateBox("box", { size: 2 }, scene);
        box.increaseVertices(10);

        const simplified = await simplifyAsync(box, 0.5);

        expect(simplified.getTotalIndices()).toBe(box.getTotalIndices() / 2);
        expect(getArea(simplified)).toBeCloseTo(24, 3);
    });
});
