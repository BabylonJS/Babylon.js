import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";
import "loaders/OBJ/objFileLoader";
import { OBJFileLoader } from "loaders/OBJ/objFileLoader.pure";

// A square with an antenna: Blender writes the edges without a face as line elements of the same object
const Vertices = ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0", "v 0 2 0"];
const Faces = ["f 1 2 3", "f 1 3 4"];
const Line = "l 4 5";

describe("OBJ objects with lines and faces", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        vi.spyOn(Tools, "LoadFile").mockImplementation((_url, onSuccess) => {
            queueMicrotask(() => onSuccess("newmtl red\nKd 1 0 0\nnewmtl blue\nKd 0 0 1\n"));
            return { abort: vi.fn() } as unknown as ReturnType<typeof Tools.LoadFile>;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    async function loadAsync(lines: string[]) {
        const { meshes } = await new OBJFileLoader().importMeshAsync(null, scene, lines.join("\n"), "/assets/");
        return meshes.map((mesh) => {
            const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
            return {
                name: mesh.name,
                parent: mesh.parent?.name,
                wireframe: mesh.material?.wireframe ?? false,
                corners: positions ? Array.from(mesh.getIndices()!).map((index) => [-positions[index * 3] + 0, positions[index * 3 + 1]].join(",")) : [],
            };
        });
    }

    const Triangles = ["0,0", "1,0", "1,1", "0,0", "1,1", "0,1"];
    const Segment = ["0,1", "0,1", "0,2"];

    it.each([
        ["after", [...Faces, Line]],
        ["before", [Line, ...Faces]],
        ["between", [Faces[0], Line, Faces[1]]],
    ])("draws the triangles when the line comes %s the faces", async (_name, elements) => {
        expect(await loadAsync(["o house", ...Vertices, ...elements])).toEqual([
            { name: "house", parent: undefined, wireframe: false, corners: Triangles },
            { name: "house_lines", parent: "house", wireframe: true, corners: Segment },
        ]);
    });

    it("draws the triangles of an object with a material", async () => {
        const meshes = await loadAsync(["mtllib model.mtl", "o house", ...Vertices, "usemtl red", ...Faces, Line]);

        expect(meshes.map((mesh) => [mesh.name, mesh.wireframe])).toEqual([
            ["house", false],
            ["house_lines", true],
        ]);
        expect(scene.meshes.map((mesh) => mesh.material?.name)).toEqual(["red", "red_line"]);
    });

    it("draws the triangles of a file without objects", async () => {
        const meshes = await loadAsync([...Vertices, ...Faces, Line]);

        expect(meshes.map((mesh) => [mesh.wireframe, mesh.corners])).toEqual([
            [false, Triangles],
            [true, Segment],
        ]);
    });

    it("keeps the lines with the faces of their object and material", async () => {
        const meshes = await loadAsync([
            "mtllib model.mtl",
            "o a",
            ...Vertices,
            "usemtl red",
            Faces[0],
            "l -2 -1",
            "v 5 5 0",
            "usemtl blue",
            Faces[1],
            "o b",
            "l 1 6",
            "o c",
            Faces[0],
        ]);

        expect(meshes.map((mesh) => [mesh.name, mesh.wireframe, mesh.corners.join(" ")])).toEqual([
            ["a", false, "0,0 1,0 1,1"],
            ["a_lines", true, "0,1 0,1 0,2"],
            ["mesh_mm1", false, "0,0 1,1 0,1"],
            ["b", true, "0,0 0,0 5,5"],
            ["c", false, "0,0 1,0 1,1"],
        ]);
    });

    it("reads lines with uvs that use indices above 9", async () => {
        const [mesh] = await loadAsync(["o line", ...Vertices, ...Vertices, ...Vertices, "vt 0 0", "vt 1 0", "l 14/1 15/2"]);

        expect(mesh).toEqual({ name: "line", parent: undefined, wireframe: true, corners: Segment });
    });
});
