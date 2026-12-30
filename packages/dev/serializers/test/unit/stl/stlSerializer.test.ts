import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type InstancedMesh } from "core/Meshes/instancedMesh";
import { Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { TransformNode } from "core/Meshes/transformNode";
import "core/Meshes/thinInstanceMesh";
import { Material } from "core/Materials/material";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { STLFileLoader } from "loaders/STL/stlFileLoader.pure";
import { STLExport } from "serializers/stl/stlSerializer";

function CreateTriangleMesh(name: string, scene: Scene): Mesh {
    const mesh = new Mesh(name, scene);
    mesh.setVerticesData(VertexBuffer.PositionKind, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    mesh.setIndices([0, 1, 2]);
    return mesh;
}

/** Signed volume of an ASCII STL. It is positive when the facets wind counter-clockwise seen from outside, as the format requires. */
function GetSignedVolume(stl: string): number {
    const v = Array.from(stl.matchAll(/vertex (\S+) (\S+) (\S+)/g), (match) => new Vector3(Number(match[1]), Number(match[2]), Number(match[3])));
    let volume = 0;
    for (let i = 0; i < v.length; i += 3) {
        volume += Vector3.Dot(v[i], Vector3.Cross(v[i + 1], v[i + 2])) / 6;
    }
    return volume;
}

describe("STLExport", () => {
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

    it("emits matching solid and endsolid mesh names when exportIndividualMeshes is true", () => {
        const first = CreateTriangleMesh("FirstMesh", scene);
        const second = CreateTriangleMesh("SecondMesh", scene);

        const stl = STLExport.CreateSTL([first, second], false, "out", false, false, true, false, true) as string;

        expect(stl).toContain("solid FirstMesh\r\n");
        expect(stl).toContain("endsolid FirstMesh\r\n");
        expect(stl).toContain("solid SecondMesh\r\n");
        expect(stl).toContain("endsolid SecondMesh\r\n");
    });

    it("emits a single solid stlmesh block when exportIndividualMeshes is false", () => {
        const mesh = CreateTriangleMesh("SingleMesh", scene);

        const stl = STLExport.CreateSTL([mesh], false, "out", false, false, true, false, false) as string;

        expect(stl.startsWith("solid stlmesh\r\n")).toBe(true);
        expect(stl.endsWith("endsolid stlmesh")).toBe(true);
    });

    it.each(["Outer solid shell", " Outer"])("round trips %j followed by Inner through STLFileLoader", (firstName) => {
        const first = CreateTriangleMesh(firstName, scene);
        const second = CreateTriangleMesh("Inner", scene);

        const stl = STLExport.CreateSTL([first, second], false, "out", false, false, true, false, true) as string;

        const importScene = new Scene(engine);
        try {
            const loadedMeshes: AbstractMesh[] = [];
            const ok = new STLFileLoader().importMesh("", importScene, stl, "", loadedMeshes);
            expect(ok).toBe(true);
            expect(loadedMeshes).toHaveLength(2);
        } finally {
            importScene.dispose();
        }
    });

    it("preserves distinct full single-line labels in the exported STL text", () => {
        const left = CreateTriangleMesh("Panel Left", scene);
        const right = CreateTriangleMesh("Panel Right", scene);

        const stl = STLExport.CreateSTL([left, right], false, "out", false, false, true, false, true) as string;
        const delimiterLines = stl.split("\r\n").filter((line) => line.startsWith("solid ") || line.startsWith("endsolid "));

        expect(delimiterLines).toEqual(["solid Panel Left", "endsolid Panel Left", "solid Panel Right", "endsolid Panel Right"]);
    });

    it.each(["Bracket faceted", "Bracket faceted vertex", "Bracket faceted normal"])("preserves distinct full labels for %s without facet data", (prefix) => {
        const left = CreateTriangleMesh(`${prefix} left`, scene);
        const right = CreateTriangleMesh(`${prefix} right`, scene);

        const stl = STLExport.CreateSTL([left, right], false, "out", false, false, true, false, true) as string;
        const delimiterLines = stl.split("\r\n").filter((line) => line.startsWith("solid ") || line.startsWith("endsolid "));

        expect(delimiterLines).toEqual([`solid ${prefix} left`, `endsolid ${prefix} left`, `solid ${prefix} right`, `endsolid ${prefix} right`]);
    });

    it("keeps label text containing facet keywords out of imported triangle normals", () => {
        const mesh = CreateTriangleMesh("Panel facet normal 1 0 0", scene);

        const stl = STLExport.CreateSTL([mesh], false, "out", false, false, true, false, true) as string;

        const importScene = new Scene(engine);
        try {
            const loadedMeshes: AbstractMesh[] = [];
            const ok = new STLFileLoader().importMesh("", importScene, stl, "", loadedMeshes);
            expect(ok).toBe(true);
            expect(loadedMeshes).toHaveLength(1);
            const normals = Array.from(loadedMeshes[0].getVerticesData(VertexBuffer.NormalKind)!, (v) => v || 0);
            expect(normals).toEqual([0, 0, -1, 0, 0, -1, 0, 0, -1]);
        } finally {
            importScene.dispose();
        }
    });

    it("keeps label text containing facet vertex keywords out of imported positions and indices", () => {
        const mesh = CreateTriangleMesh("Panel facet vertex 2 0 0", scene);

        const stl = STLExport.CreateSTL([mesh], false, "out", false, false, true, false, true) as string;

        const importScene = new Scene(engine);
        try {
            const loadedMeshes: AbstractMesh[] = [];
            const ok = new STLFileLoader().importMesh("", importScene, stl, "", loadedMeshes);
            expect(ok).toBe(true);
            expect(loadedMeshes).toHaveLength(1);
            const positions = Array.from(loadedMeshes[0].getVerticesData(VertexBuffer.PositionKind)!, (v) => v || 0);
            expect(positions).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
            expect(Array.from(loadedMeshes[0].getIndices()!)).toEqual([0, 1, 2]);
        } finally {
            importScene.dispose();
        }
    });

    it("preserves distinct opening tokens for selective STL import", () => {
        const first = CreateTriangleMesh("Left Wing", scene);
        const second = CreateTriangleMesh("Left_Wing", scene);

        const stl = STLExport.CreateSTL([first, second], false, "out", false, false, true, false, true) as string;

        const importScene = new Scene(engine);
        try {
            const loadedMeshes: AbstractMesh[] = [];
            const ok = new STLFileLoader().importMesh("Left_Wing", importScene, stl, "", loadedMeshes);
            expect(ok).toBe(true);
            expect(loadedMeshes.map((mesh) => mesh.name)).toEqual(["Left_Wing"]);
        } finally {
            importScene.dispose();
        }
    });

    it("keeps matching solid and endsolid labels when a world-matrix observer renames the mesh during transform baking", () => {
        const mesh = CreateTriangleMesh("Before", scene);
        mesh.onAfterWorldMatrixUpdateObservable.addOnce(() => {
            mesh.name = "After";
        });

        const stl = STLExport.CreateSTL([mesh], false, "out", false, false, false, false, true) as string;

        expect(stl).toContain("solid Before\r\n");
        expect(stl).toContain("endsolid Before\r\n");
        expect(stl).not.toContain("After");
    });

    describe.each([false, true])("with useRightHandedSystem %s", (useRightHandedSystem) => {
        beforeEach(() => {
            scene.useRightHandedSystem = useRightHandedSystem;
        });

        it.each([
            ["baked", false, false],
            ["not baked", true, false],
            ["supportInstancedMeshes", false, true],
        ])("keeps the facets of a mesh with the opposite side orientation facing outwards (%s)", (_, doNotBakeTransform, supportInstancedMeshes) => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            const expected = STLExport.CreateSTL([mesh], false) as string;

            // The glTF, FBX and USD loaders create their meshes like this
            mesh.flipFaces();
            mesh.sideOrientation = useRightHandedSystem ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;

            const stl = STLExport.CreateSTL([mesh], false, "out", false, true, doNotBakeTransform, supportInstancedMeshes) as string;

            expect(GetSignedVolume(stl)).toBeCloseTo(1);
            expect(stl).toBe(expected);
        });

        it.each([
            ["positive", new Vector3(1, 2, 3)],
            ["mirrored on one axis", new Vector3(-1, 2, 3)],
            ["mirrored on two axes", new Vector3(-1, -2, 3)],
            ["mirrored on three axes", new Vector3(-1, -2, -3)],
        ])("keeps the facets of meshes and instances facing outwards with a scaling %s (supportInstancedMeshes)", (_, scaling) => {
            const source = CreateBox("source", { size: 1 }, scene);
            const instance = source.createInstance("instance");
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            for (const node of [instance, mesh]) {
                node.position.set(4, 5, 6);
                node.rotation.set(0.1, 0.2, 0.3);
                node.scaling.copyFrom(scaling);
            }

            const instanceStl = STLExport.CreateSTL([instance], false, "out", false, true, false, true) as string;
            const meshStl = STLExport.CreateSTL([mesh], false, "out", false, true, false, true) as string;
            const bakedStl = STLExport.CreateSTL([mesh], false) as string;

            expect(GetSignedVolume(bakedStl)).toBeCloseTo(6);
            expect(GetSignedVolume(instanceStl)).toBeCloseTo(6);
            expect(meshStl).toBe(bakedStl);
            expect(instanceStl).toBe(bakedStl);
        });

        it("follows the side orientation of the material of each submesh", () => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            const expected = STLExport.CreateSTL([mesh], false) as string;

            // Reverse the indices of the second half and compensate with the side orientation of its material
            const indices = Array.from(mesh.getIndices()!);
            for (let i = 18; i < 36; i += 3) {
                [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
            }
            mesh.setIndices(indices);
            mesh.subMeshes = [];
            new SubMesh(0, 0, 24, 0, 18, mesh);
            new SubMesh(1, 0, 24, 18, 18, mesh);

            const multiMaterial = new MultiMaterial("multi", scene);
            multiMaterial.subMaterials = [new StandardMaterial("default", scene), new StandardMaterial("reversed", scene)];
            multiMaterial.subMaterials[1]!.sideOrientation = useRightHandedSystem ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;
            // The submaterials are rendered, not the multi material
            multiMaterial.sideOrientation = multiMaterial.subMaterials[1]!.sideOrientation;
            mesh.material = multiMaterial;

            const instance = mesh.createInstance("instance");
            expect(STLExport.CreateSTL([instance], false, "out", false, true, false, true)).toBe(expected);
            expect(STLExport.CreateSTL([mesh], false)).toBe(expected);
        });

        it("follows the side orientation of the default material of the scene", () => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            const expected = STLExport.CreateSTL([mesh], false) as string;

            mesh.flipFaces();
            scene.defaultMaterial.sideOrientation = useRightHandedSystem ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;

            expect(STLExport.CreateSTL([mesh], false)).toBe(expected);
        });

        it("does not reverse the facets when the handedness of the scene changes after the creation of the mesh", () => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            const imported = CreateBox("imported", { size: 1 }, scene);
            const expected = STLExport.CreateSTL([mesh], false) as string;
            imported.flipFaces();
            imported.sideOrientation = useRightHandedSystem ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;

            scene.useRightHandedSystem = !useRightHandedSystem;

            expect(GetSignedVolume(expected)).toBeCloseTo(1);
            expect(STLExport.CreateSTL([mesh], false)).toBe(expected);
            expect(STLExport.CreateSTL([imported], false)).toBe(expected);

            // The orientation of the new handedness, to render the mesh as before
            mesh.sideOrientation = useRightHandedSystem ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;
            expect(STLExport.CreateSTL([mesh], false)).toBe(expected);
        });

        it.each(["cloned", "merged"])("does not reverse the facets of a mesh %s after the handedness of the scene changes", (operation) => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            const imported = CreateBox("imported", { size: 1 }, scene);
            const expected = STLExport.CreateSTL([mesh], false) as string;
            imported.flipFaces();
            imported.sideOrientation = useRightHandedSystem ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;

            scene.useRightHandedSystem = !useRightHandedSystem;

            for (const source of [mesh, imported]) {
                const copy = operation === "cloned" ? source.clone("copy") : Mesh.MergeMeshes([source], false)!;
                expect(STLExport.CreateSTL([copy], false)).toBe(expected);
            }
        });
    });

    describe("transforms", () => {
        /** The center of each solid, back in the axes of the scene. */
        function GetCenters(stl: string): number[][] {
            return stl
                .split("endsolid")
                .slice(0, -1)
                .map((solid) => {
                    const vertices = Array.from(solid.matchAll(/vertex (\S+) (\S+) (\S+)/g), (match) => [Number(match[1]), Number(match[3]), Number(match[2])]);
                    return [0, 1, 2].map((axis) => {
                        const values = vertices.map((vertex) => vertex[axis]);
                        return Math.round((Math.min(...values) + Math.max(...values)) * 500) / 1000 + 0;
                    });
                });
        }

        /** The centers of the bounding boxes in the scene. */
        function GetSceneCenters(meshes: AbstractMesh[]): number[][] {
            return meshes.map((mesh) => {
                mesh.computeWorldMatrix(true);
                mesh.refreshBoundingInfo({});
                return mesh
                    .getBoundingInfo()
                    .boundingBox.centerWorld.asArray()
                    .map((value) => Math.round(value * 1000) / 1000 + 0);
            });
        }

        function Export(meshes: Array<Mesh | InstancedMesh>): string {
            return STLExport.CreateSTL(meshes, false, "out", false, true, false, false, true) as string;
        }

        it("exports clones where they are and leaves them there", () => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            mesh.position.x = 5;
            const clone = mesh.clone("clone");
            clone.position.set(10, 1, 2);
            clone.scaling.x = -1;
            const centers = [
                [5, 0, 0],
                [10, 1, 2],
            ];

            const stl = Export([mesh, clone]);

            expect(GetCenters(stl)).toEqual(centers);
            expect(GetSignedVolume(stl.split("endsolid")[1])).toBeCloseTo(1);
            expect(GetSceneCenters([mesh, clone])).toEqual(centers);
            expect(Export([mesh, clone])).toBe(stl);
        });

        it("exports a hierarchy where it is and leaves it there, whatever the order of the meshes", () => {
            const root = new TransformNode("root", scene);
            root.position.x = 5;
            const parent = CreateBox("parent", { size: 1 }, scene);
            parent.parent = root;
            parent.position.y = 2;
            const child = CreateBox("child", { size: 1 }, scene);
            child.parent = parent;
            child.position.z = 3;
            const centers = [
                [5, 2, 3],
                [5, 2, 0],
            ];

            const stl = Export([child, parent]);

            expect(GetCenters(stl)).toEqual(centers);
            expect(GetSceneCenters([child, parent])).toEqual(centers);
            expect(Export([child, parent])).toBe(stl);
        });

        it("leaves the instances of an exported mesh where they are", () => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            mesh.position.x = 5;
            const instance = mesh.createInstance("instance");
            instance.position.x = 10;
            const thin = CreateBox("thin", { size: 1 }, scene);
            thin.position.x = 5;
            engine.getCaps().instancedArrays = true;
            thin.thinInstanceAdd([Matrix.Identity(), Matrix.RotationY(1)]);
            const thinPositions = thin.getVerticesData(VertexBuffer.PositionKind)!.slice();

            const stl = Export([mesh, instance, thin]);

            expect(GetCenters(stl)).toEqual([
                [5, 0, 0],
                [10, 0, 0],
                [5, 0, 0],
            ]);
            expect(GetSceneCenters([mesh, instance])).toEqual([
                [5, 0, 0],
                [10, 0, 0],
            ]);
            expect(thin.position.x).toBe(5);
            expect(thin.getVerticesData(VertexBuffer.PositionKind)).toEqual(thinPositions);
        });

        it("still bakes the transform of a mesh that nothing else depends on", () => {
            const mesh = CreateBox("mesh", { size: 1 }, scene);
            mesh.position.x = 5;

            expect(GetCenters(Export([mesh]))).toEqual([[5, 0, 0]]);
            expect(mesh.position.x).toBe(0);
            expect(GetSceneCenters([mesh])).toEqual([[5, 0, 0]]);
        });
    });

    describe("meshes without an index buffer", () => {
        /** A box with 3 vertices per triangle. Without indices it is like the ones that the glTF loader creates for primitives without indices. */
        function createBox(withIndices: boolean): Mesh {
            const box = CreateBox("box", { size: 1 }, scene);
            box.convertToUnIndexedMesh();
            const mesh = new Mesh("mesh", scene);
            mesh.isUnIndexed = !withIndices;
            mesh.setVerticesData(VertexBuffer.PositionKind, box.getVerticesData(VertexBuffer.PositionKind)!);
            if (withIndices) {
                mesh.setIndices(Array.from({ length: 36 }, (_, i) => i));
            }
            return mesh;
        }

        const exportToBytes = (mesh: Mesh) => new Uint8Array((STLExport.CreateSTL([mesh], false, "out", true) as DataView).buffer as ArrayBuffer);

        it("writes their facets", () => {
            const stl = STLExport.CreateSTL([createBox(false)], false) as string;

            expect(stl.match(/endfacet/g)).toHaveLength(12);
            expect(stl).toBe(STLExport.CreateSTL([createBox(true)], false));
        });

        it("writes their facets to a binary STL, also for instances", () => {
            const [binary, expected] = [false, true].map((withIndices) => {
                const mesh = createBox(withIndices);
                return STLExport.CreateSTL([mesh, mesh.createInstance("instance")], false, "out", true, true, false, true) as DataView;
            });

            expect(binary.getUint32(80, true)).toBe(24);
            expect(new Uint8Array(binary.buffer as ArrayBuffer)).toEqual(new Uint8Array(expected.buffer as ArrayBuffer));
        });

        it("follows the side orientation of the material of each submesh", () => {
            const material = new MultiMaterial("multi", scene);
            material.subMaterials.push(new StandardMaterial("front", scene), new StandardMaterial("back", scene));
            material.subMaterials[1]!.sideOrientation = Material.ClockWiseSideOrientation;

            const [stl, expected] = [false, true].map((withIndices) => {
                const mesh = createBox(withIndices);
                mesh.material = material;
                mesh.subMeshes = [];
                new SubMesh(0, 0, 18, 0, withIndices ? 18 : 0, mesh);
                new SubMesh(1, 18, 18, withIndices ? 18 : 0, withIndices ? 18 : 0, mesh);
                return STLExport.CreateSTL([mesh], false) as string;
            });

            expect(stl.match(/endfacet/g)).toHaveLength(12);
            expect(stl).toBe(expected);
        });

        it("keeps the facets of a mirrored mesh facing outwards, in the file and in the scene", () => {
            const [mesh, expected] = [createBox(false), createBox(true)];
            for (const box of [mesh, expected]) {
                box.position.x = 5;
                box.scaling.x = -2;
            }

            const stl = STLExport.CreateSTL([mesh], false) as string;

            expect(GetSignedVolume(stl)).toBeCloseTo(2);
            expect(mesh.scaling.x).toBe(-2);
            expect(STLExport.CreateSTL([mesh], false)).toBe(stl);
            expect(exportToBytes(mesh)).toEqual(exportToBytes(expected));
            expect(stl).toBe(STLExport.CreateSTL([expected], false));
        });

        it("writes nothing if they have no geometry", () => {
            const mesh = new Mesh("mesh", scene);
            mesh.isUnIndexed = true;

            expect(STLExport.CreateSTL([mesh], false)).not.toContain("facet");
        });

        it("writes only the vertices that its submeshes draw", () => {
            const [mesh, expected] = [createBox(false), createBox(true)];
            expected.setIndices([12, 13, 14, 15, 16, 17, 3, 4, 5]);
            mesh.subMeshes = [];
            new SubMesh(0, 12, 6, 0, 0, mesh);
            new SubMesh(0, 3, 4, 0, 0, mesh);

            expect(exportToBytes(mesh)).toEqual(exportToBytes(expected));
            expect(STLExport.CreateSTL([mesh], false)).toBe(STLExport.CreateSTL([expected], false));
        });

        it.each([
            ["wireframe", Material.WireFrameFillMode, [1, 2, 3]],
            ["point cloud", Material.PointFillMode, [1, 2, 3]],
            ["triangle strip", Material.TriangleStripDrawMode, [1, 2, 3, 3, 2, 4, 3, 4, 5]],
            ["triangle fan", Material.TriangleFanDrawMode, [1, 2, 3, 1, 3, 4, 1, 4, 5]],
            ["line strip", Material.LineStripDrawMode, []],
            ["point list", Material.PointListDrawMode, []],
        ])("writes the facets of a %s", (_, fillMode, indices) => {
            const createMesh = (withIndices: boolean) => {
                const mesh = new Mesh("mesh", scene);
                mesh.isUnIndexed = !withIndices;
                mesh.setVerticesData(VertexBuffer.PositionKind, [9, 9, 9, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 2, 0, 2]);
                if (withIndices) {
                    mesh.setIndices(indices);
                } else {
                    mesh.material = new StandardMaterial("material", scene);
                    mesh.material.fillMode = fillMode;
                    mesh.subMeshes = [];
                    new SubMesh(0, 1, 5, 0, 0, mesh);
                }
                return mesh;
            };

            expect(exportToBytes(createMesh(false))).toEqual(exportToBytes(createMesh(true)));
            expect(STLExport.CreateSTL([createMesh(false)], false)).toBe(STLExport.CreateSTL([createMesh(true)], false));

            const mesh = createMesh(false);
            mesh.material = null;
            mesh.overrideRenderingFillMode = fillMode;
            expect(STLExport.CreateSTL([mesh], false)).toBe(STLExport.CreateSTL([createMesh(true)], false));
        });
    });
});
