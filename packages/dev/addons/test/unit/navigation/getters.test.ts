import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GetPositionsAndIndices } from "addons/navigation/common/getters";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("GetPositionsAndIndices", () => {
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

    function createFloor(isUnIndexed: boolean): Mesh {
        const mesh = new Mesh("floor", scene);
        mesh.isUnIndexed = isUnIndexed;
        mesh.setVerticesData("position", [0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0]);
        if (!isUnIndexed) {
            mesh.setIndices([0, 1, 2, 3, 4, 5]);
        }
        return mesh;
    }

    it.each([
        { doNotReverseIndices: false, expected: [0, 2, 1, 3, 5, 4] },
        { doNotReverseIndices: true, expected: [0, 1, 2, 3, 4, 5] },
    ])("returns the triangles of meshes with and without an index buffer (doNotReverseIndices: $doNotReverseIndices)", ({ doNotReverseIndices, expected }) => {
        const [positions, indices] = GetPositionsAndIndices([createFloor(true), createFloor(false)], { doNotReverseIndices });

        expect(positions.length).toBe(36);
        expect(Array.from(indices)).toEqual([...expected, ...expected.map((index) => index + 6)]);
    });

    it("does not change the indices of the mesh", () => {
        const floor = createFloor(false);

        GetPositionsAndIndices([floor]);

        expect(Array.from(floor.getIndices()!)).toEqual([0, 1, 2, 3, 4, 5]);
    });
});
