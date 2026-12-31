import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";
import "loaders/OBJ/objFileLoader";
import { OBJFileLoader } from "loaders/OBJ/objFileLoader.pure";

const Vertices = ["v 0 0 0", "v 1 0 0", "v 1 1 0"];

describe("OBJ groups without faces", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        vi.spyOn(Tools, "LoadFile").mockImplementation((_url, onSuccess) => {
            queueMicrotask(() => onSuccess("newmtl wood\nKd 0.5 0.5 0.5\n"));
            return { abort: vi.fn() } as unknown as ReturnType<typeof Tools.LoadFile>;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it.each([
        // Maya writes the vertices of each object in a group named "default"
        [
            "Maya",
            ["g default", ...Vertices, "s off", "g pCube1", "usemtl wood", "f 1 2 3", "g default", ...Vertices, "s off", "g pCube2", "usemtl wood", "f 4 5 6"],
            ["pCube1", "pCube2"],
        ],
        // 3ds Max writes an object and a group for each object
        ["3ds Max", [...Vertices, "o Box001", "g Box001", "usemtl wood", "f 1 2 3", ...Vertices, "o Box002", "g Box002", "usemtl wood", "f 4 5 6"], ["Box001", "Box002"]],
        ["a material before the group", [...Vertices, "usemtl wood", "g body", "f 1 2 3"], ["body"]],
    ])("draws the triangles of the other groups in a file with the layout of %s", async (_name, lines, names) => {
        const { meshes } = await new OBJFileLoader().importMeshAsync(null, scene, ["mtllib model.mtl", ...lines].join("\n"), "/assets/");

        const withFaces = meshes.filter((mesh) => mesh.getTotalIndices() > 0);
        expect(withFaces.map((mesh) => mesh.name)).toEqual(names);
        expect(withFaces.map((mesh) => mesh.material?.name)).toEqual(names.map(() => "wood"));
        expect(withFaces.map((mesh) => mesh.material?.pointsCloud)).toEqual(names.map(() => false));
    });

    it("draws the points of a file that has only vertices", async () => {
        const { meshes } = await ImportMeshAsync(`data:${Vertices.join("\n")}`, scene, { pluginExtension: ".obj" });

        expect(meshes).toHaveLength(1);
        expect(meshes[0].getTotalVertices()).toBe(3);
        expect(meshes[0].material?.pointsCloud).toBe(true);
    });
});
