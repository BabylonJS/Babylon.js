import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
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
});
