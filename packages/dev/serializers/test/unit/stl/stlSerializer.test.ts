import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { STLFileLoader } from "loaders/STL/stlFileLoader.pure";
import { STLExport } from "serializers/stl/stlSerializer";

function CreateTriangleMesh(name: string, scene: Scene): Mesh {
    const mesh = new Mesh(name, scene);
    mesh.setVerticesData(VertexBuffer.PositionKind, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
    mesh.setIndices([0, 1, 2]);
    return mesh;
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

        expect(stl).toContain("solid Panel Left\r\n");
        expect(stl).toContain("endsolid Panel Left\r\n");
        expect(stl).toContain("solid Panel Right\r\n");
        expect(stl).toContain("endsolid Panel Right\r\n");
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
});
