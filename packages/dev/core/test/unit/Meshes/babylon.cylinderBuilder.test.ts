import { describe, expect, it } from "vitest";
import { CreateCylinderVertexData } from "core/Meshes/Builders/cylinderBuilder";
import { Vector4 } from "core/Maths/math.vector";

describe("CreateCylinderVertexData", () => {
    it("ignores enclose with hasRings when the cylinder is a full circle", () => {
        const options = { hasRings: true, subdivisions: 3, tessellation: 8 };
        const enclosed = CreateCylinderVertexData({ ...options, enclose: true });
        const open = CreateCylinderVertexData({ ...options, enclose: false });

        expect(enclosed.positions).toEqual(open.positions);
        expect(enclosed.normals).toEqual(open.normals);
        expect(enclosed.indices).toEqual(open.indices);
        expect(enclosed.uvs).toEqual(open.uvs);
    });

    it("gives every ring its own face UV when enclose is set on a full circle", () => {
        const subdivisions = 3;
        const tessellation = 8;
        // bottom cap, one surface per ring, top cap
        const faceUV = Array.from({ length: subdivisions + 2 }, (_, i) => new Vector4(i, 0, i + 0.5, 1));
        const uvs = CreateCylinderVertexData({ hasRings: true, enclose: true, subdivisions, tessellation, faceUV }).uvs!;

        for (let ring = 0; ring < subdivisions; ring++) {
            // each ring has a bottom and a top row of tessellation + 1 vertices
            const firstVertex = ring * 2 * (tessellation + 1);
            expect(uvs[firstVertex * 2]).toBe(ring + 1);
            expect(uvs[(firstVertex + tessellation + 1) * 2]).toBe(ring + 1);
        }
    });
});
