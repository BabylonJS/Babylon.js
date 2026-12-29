import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { Scene } from "core/scene";

describe("GroundMesh.getNormalAtCoordinates", () => {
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

    it.each([
        ["not scaled", new Vector3(1, 1, 1)],
        ["scaled uniformly", new Vector3(3, 3, 3)],
        ["scaled along y", new Vector3(1, 4, 1)],
        ["scaled along x and z", new Vector3(2, 1, 0.5)],
    ])("returns a unit vector orthogonal to a ground that is %s", (_name, scaling) => {
        const ground = CreateGround("ground", { width: 4, height: 4, subdivisions: 4, updatable: true }, scene);
        const positions = ground.getVerticesData(VertexBuffer.PositionKind)!;
        for (let i = 0; i < positions.length; i += 3) {
            positions[i + 1] = positions[i] + positions[i + 2] / 2;
        }
        ground.updateVerticesData(VertexBuffer.PositionKind, positions);
        ground.scaling = scaling;
        ground.rotation.y = 0.3;
        ground.computeWorldMatrix(true);

        const normal = ground.getNormalAtCoordinates(0.1, 0.2);

        // Two directions on the surface
        const world = ground.getWorldMatrix();
        const alongX = Vector3.TransformNormal(new Vector3(1, 1, 0), world);
        const alongZ = Vector3.TransformNormal(new Vector3(0, 0.5, 1), world);
        expect(normal.length()).toBeCloseTo(1);
        expect(Vector3.Dot(normal, alongX)).toBeCloseTo(0);
        expect(Vector3.Dot(normal, alongZ)).toBeCloseTo(0);
        expect(normal.y).toBeGreaterThan(0);
    });
});
