import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { VertexBuffer } from "core/Buffers/buffer";
import { NullEngine } from "core/Engines/nullEngine";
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

    // A ramp along x and z: the height at any point is x + z / 2
    function createRamp(): GroundMesh {
        const ground = CreateGround("ground", { width: 8, height: 4, subdivisionsX: 8, subdivisionsY: 4, updatable: true }, scene);
        const positions = ground.getVerticesData(VertexBuffer.PositionKind)!;
        for (let i = 0; i < positions.length; i += 3) {
            positions[i + 1] = positions[i] + positions[i + 2] / 2;
        }
        ground.updateVerticesData(VertexBuffer.PositionKind, positions, true);
        return ground;
    }

    function getMaximumHeightError(ground: GroundMesh): number {
        const errors: number[] = [];
        for (let x = -3.75; x < 4; x += 0.5) {
            for (let z = -1.75; z < 2; z += 0.5) {
                errors.push(Math.abs(ground.getHeightAtCoordinates(x, z) - (x + z / 2)));
            }
        }
        return Math.max(...errors);
    }

    it("keeps the heights of the ground", () => {
        const ground = createRamp();
        ground.optimize(2);

        expect(ground.subMeshes.length).toBe(2);
        expect(getMaximumHeightError(ground)).toBeLessThan(1e-5);
    });

    it("keeps the heights that were already computed", () => {
        const ground = createRamp();
        expect(getMaximumHeightError(ground)).toBeLessThan(1e-5);

        ground.optimize(2);

        expect(getMaximumHeightError(ground)).toBeLessThan(1e-5);
        expect(getMaximumHeightError(ground.updateCoordinateHeights())).toBeLessThan(1e-5);
    });

    it("keeps the subdivisions, also when the ground is serialized", () => {
        const ground = createRamp();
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
