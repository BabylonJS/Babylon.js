import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { VertexBuffer } from "core/Buffers/buffer";
import { Ray } from "core/Culling/ray";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { GroundMesh } from "core/Meshes/groundMesh";
import { Scene } from "core/scene";
import "core/Culling/Octrees/octreeSceneComponent";
import "core/Materials/standardMaterial";

describe("GroundMesh.optimize", () => {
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

    // Every quad has other heights and another slope than the quads around it
    function createUnevenGround(): GroundMesh {
        const ground = CreateGround("ground", { width: 8, height: 4, subdivisionsX: 8, subdivisionsY: 4, updatable: true }, scene);
        const positions = ground.getVerticesData(VertexBuffer.PositionKind)!;
        for (let i = 0; i < positions.length; i += 3) {
            positions[i + 1] = (positions[i] * (positions[i] + positions[i + 2])) / 4;
        }
        ground.updateVerticesData(VertexBuffer.PositionKind, positions, true);
        return ground;
    }

    // Compares the heights and the normals with the triangle hit by a vertical ray, on both triangles of every quad
    function getLargestError(ground: GroundMesh): number {
        const errors: number[] = [];
        for (let x = -3.7; x < 4; x += 0.5) {
            for (let z = -1.9; z < 2; z += 0.5) {
                const hit = ground.intersects(new Ray(new Vector3(x, 20, z), Vector3.Down()));
                errors.push(Math.abs(ground.getHeightAtCoordinates(x, z) - hit.pickedPoint!.y));
                errors.push(Vector3.Distance(ground.getNormalAtCoordinates(x, z), hit.getNormal(true, false)!));
            }
        }
        return Math.max(...errors);
    }

    it("keeps the heights and the normals of the ground", () => {
        const ground = createUnevenGround();
        ground.optimize(2);

        expect(ground.subMeshes.length).toBe(2);
        expect(getLargestError(ground)).toBeLessThan(1e-5);
    });

    it("keeps the heights and the normals that were already computed", () => {
        const ground = createUnevenGround();
        expect(getLargestError(ground)).toBeLessThan(1e-5);

        ground.optimize(2);

        expect(getLargestError(ground)).toBeLessThan(1e-5);
        expect(getLargestError(ground.updateCoordinateHeights())).toBeLessThan(1e-5);
    });

    it("keeps the subdivisions, also when the ground is serialized", () => {
        const ground = createUnevenGround();
        ground.optimize(2);

        expect(ground.subdivisionsX).toBe(8);
        expect(ground.subdivisionsY).toBe(4);

        const serializationObject: any = {};
        ground.serialize(serializationObject);
        const parsed = GroundMesh.Parse(serializationObject, scene);
        expect(parsed.subdivisionsX).toBe(8);
        expect(parsed.subdivisionsY).toBe(4);
    });
});
