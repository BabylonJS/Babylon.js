import { VertexBuffer } from "core/Buffers";
import { NullEngine } from "core/Engines";
import { Matrix, Vector3 } from "core/Maths";
import { Mesh, MeshBuilder, VertexData } from "core/Meshes";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Normals and tangents of transformed vertices", () => {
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

    // A sphere with a tangent frame. The sign of its bitangents changes from one vertex to the next one
    const createSphere = () => {
        const sphere = MeshBuilder.CreateSphere("sphere", { diameter: 2, segments: 4 }, scene);
        const normals = sphere.getVerticesData(VertexBuffer.NormalKind)!;
        const tangents: number[] = [];
        for (let i = 0; i < normals.length / 3; i++) {
            const normal = Vector3.FromArray(normals, i * 3);
            const tangent = Vector3.Cross(Math.abs(normal.y) < 0.9 ? Vector3.Up() : Vector3.Right(), normal).normalize();
            tangents.push(...tangent.asArray(), i % 2 === 0 ? 1 : -1);
        }
        sphere.setVerticesData(VertexBuffer.TangentKind, tangents);
        return sphere;
    };

    const getFrames = (data: { normals: ArrayLike<number>; tangents: ArrayLike<number> }, start = 0) => {
        const frames: { normal: Vector3; tangent: Vector3; bitangent: Vector3 }[] = [];
        for (let i = start; i < data.normals.length / 3; i++) {
            const normal = Vector3.FromArray(data.normals, i * 3);
            const tangent = Vector3.FromArray(data.tangents, i * 4);
            // Same cross product as in the shaders
            const bitangent = Vector3.Cross(normal, tangent).scale(data.tangents[i * 4 + 3]);
            frames.push({ normal, tangent, bitangent });
        }
        return frames;
    };

    const getFramesOfMesh = (mesh: Mesh, start = 0) =>
        getFrames({ normals: mesh.getVerticesData(VertexBuffer.NormalKind)!, tangents: mesh.getVerticesData(VertexBuffer.TangentKind)! }, start);

    const methods: { name: string; transform: (mesh: Mesh) => ReturnType<typeof getFrames> }[] = [
        {
            name: "Mesh.bakeCurrentTransformIntoVertices",
            transform: (mesh) => getFramesOfMesh(mesh.bakeCurrentTransformIntoVertices()),
        },
        {
            name: "Mesh.MergeMeshes, first mesh",
            transform: (mesh) => {
                const count = mesh.getTotalVertices();
                return getFramesOfMesh(Mesh.MergeMeshes([mesh, createSphere()])!).slice(0, count);
            },
        },
        {
            name: "Mesh.MergeMeshes, second mesh",
            transform: (mesh) => {
                const first = createSphere();
                const start = first.getTotalVertices();
                return getFramesOfMesh(Mesh.MergeMeshes([first, mesh])!, start);
            },
        },
        {
            name: "VertexData.transform",
            transform: (mesh) => {
                const { normals, tangents } = VertexData.ExtractFromMesh(mesh, true, true).transform(mesh.computeWorldMatrix(true));
                return getFrames({ normals: normals!, tangents: tangents! });
            },
        },
    ];

    for (const { name, transform } of methods) {
        describe(name, () => {
            it.each([
                [2, 2, 2],
                [3, 0.5, 1],
                [-1, 1, 1],
                [-1, -1, -1],
                [1, 1, -4],
                [-2, -1, 3],
            ])("keeps the tangent frame of the surface with the scaling %d, %d, %d", (x, y, z) => {
                const sphere = createSphere();
                sphere.scaling.set(x, y, z);
                sphere.rotation.set(0.3, 0.8, -0.5);
                sphere.position.set(1, 2, 3);

                // The normals of an ellipsoid with the radii a, b and c are (x / a, y / b, z / c) for the normal (x, y, z) of the sphere.
                // The tangents and the bitangents are vectors on the surface: they follow the world matrix.
                const world = sphere.computeWorldMatrix(true).clone();
                const rotation = Matrix.RotationYawPitchRoll(sphere.rotation.y, sphere.rotation.x, sphere.rotation.z);
                const expected = getFramesOfMesh(sphere).map(({ normal, tangent, bitangent }) => ({
                    normal: Vector3.TransformNormal(new Vector3(normal.x / x, normal.y / y, normal.z / z), rotation),
                    tangent: Vector3.TransformNormal(tangent, world),
                    bitangent: Vector3.TransformNormal(bitangent, world),
                }));

                const actual = transform(sphere);

                expect(actual.length).toBe(expected.length);
                for (let i = 0; i < expected.length; i++) {
                    const getCosine = (key: "normal" | "tangent" | "bitangent") => Vector3.Dot(actual[i][key].normalizeToNew(), expected[i][key].normalizeToNew());
                    expect(getCosine("normal")).toBeCloseTo(1, 4);
                    expect(getCosine("tangent")).toBeCloseTo(1, 4);
                    // The cross product stays orthogonal to the tangent, which is not the case of the transformed bitangent: it is only on the same side
                    expect(getCosine("bitangent")).toBeGreaterThan(0);
                }
            });

            it("does not give invalid normals when the mesh is flattened", () => {
                const sphere = createSphere();
                sphere.scaling.y = 0;
                for (const { normal } of transform(sphere)) {
                    expect(Number.isFinite(normal.length())).toBe(true);
                }
            });
        });
    }

    it("keeps the length of the normals of VertexData.transform relative to a uniform scaling", () => {
        const { normals } = VertexData.ExtractFromMesh(createSphere(), true, true).transform(Matrix.Scaling(0.01, 0.01, 0.01));
        for (let i = 0; i < normals!.length; i += 3) {
            expect(Vector3.FromArray(normals!, i).length()).toBeCloseTo(0.01, 6);
        }
    });
});
