import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { CreateGround } from "core/Meshes/Builders/groundBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("Mesh.subdivide", () => {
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

    // The first index of each submesh and the end of the last one, in triangles
    function getBoundaries(mesh: Mesh): number[] {
        const boundaries = [0];
        for (const subMesh of mesh.subMeshes) {
            expect(subMesh.indexStart / 3).toBe(boundaries[boundaries.length - 1]);
            boundaries.push((subMesh.indexStart + subMesh.indexCount) / 3);
        }
        return boundaries;
    }

    it("puts the triangles left over in the last submesh", () => {
        const mesh = CreateGround("ground", { subdivisions: 20 }, scene); // 800 triangles, 7 * 114 = 798
        mesh.subdivide(7);

        expect(getBoundaries(mesh)).toEqual([0, 114, 228, 342, 456, 570, 684, 800]);
    });

    it("makes submeshes of the same size when the count divides the triangles", () => {
        const mesh = CreateGround("ground", { subdivisions: 20 }, scene);
        mesh.subdivide(4);

        expect(getBoundaries(mesh)).toEqual([0, 200, 400, 600, 800]);
    });

    it("makes one submesh per triangle when there are fewer triangles than submeshes", () => {
        const mesh = CreateGround("ground", { subdivisions: 1 }, scene);
        mesh.subdivide(10);

        expect(getBoundaries(mesh)).toEqual([0, 1, 2]);
    });
});
