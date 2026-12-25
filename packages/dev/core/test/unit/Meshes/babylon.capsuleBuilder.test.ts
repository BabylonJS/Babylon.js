import { describe, expect, it } from "vitest";
import { Vector3 } from "core/Maths/math.vector";
import { CreateCapsuleVertexData } from "core/Meshes/Builders/capsuleBuilder";

describe("CreateCapsuleVertexData", () => {
    it.each([
        ["up", new Vector3(0, 1, 0)],
        ["right", new Vector3(1, 0, 0)],
        ["left", new Vector3(-1, 0, 0)],
        ["forward", new Vector3(0, 0, 1)],
        ["diagonal", new Vector3(1, 2, 3).normalize()],
    ])("has normals pointing out of the surface with orientation %s", (_name, orientation) => {
        const { positions, normals, indices } = CreateCapsuleVertexData({ orientation, height: 4, radius: 0.5 });

        let faceCount = 0;
        for (let i = 0; i < indices!.length; i += 3) {
            const [a, b, c] = [0, 1, 2].map((k) => Vector3.FromArray(positions!, indices![i + k] * 3));
            const faceNormal = Vector3.Cross(c.subtract(a), b.subtract(a));
            if (faceNormal.length() < 1e-6) {
                // The triangles at the poles are degenerate
                continue;
            }
            faceNormal.normalize();
            faceCount++;
            for (let k = 0; k < 3; k++) {
                const normal = Vector3.FromArray(normals!, indices![i + k] * 3);
                expect(normal.length()).toBeCloseTo(1);
                expect(Vector3.Dot(normal, faceNormal)).toBeGreaterThan(0.9);
            }
        }
        expect(faceCount).toBeGreaterThan(0);
    });
});
