import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { Scene } from "core/scene";
import "loaders/OBJ/objFileLoader";

const Quad = ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0", "vt 0 0", "vt 1 0", "vt 1 1", "vt 0 1", "vn 0 0 1"];
const SecondQuad = ["v 0 0 5", "v 1 0 5", "v 1 1 5", "v 0 1 5", "vt 0 0", "vt 0.5 0", "vt 0.5 0.5", "vt 0 0.5", "vn 0 0 -1"];

describe("OBJ relative indices", () => {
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

    async function loadAsync(lines: string[]) {
        const { meshes } = await ImportMeshAsync(`data:${lines.join("\n")}`, scene, { pluginExtension: ".obj" });
        return meshes.map((mesh) => ({
            indices: Array.from(mesh.getIndices() ?? []),
            positions: Array.from(mesh.getVerticesData(VertexBuffer.PositionKind) ?? []),
            uvs: Array.from(mesh.getVerticesData(VertexBuffer.UVKind) ?? []),
            normals: Array.from(mesh.getVerticesData(VertexBuffer.NormalKind) ?? []),
        }));
    }

    it.each([
        ["v", "f -4 -3 -2 -1", "f 1 2 3 4", "f 5 6 7 8"],
        ["v/vt", "f -4/-4 -3/-3 -2/-2 -1/-1", "f 1/1 2/2 3/3 4/4", "f 5/5 6/6 7/7 8/8"],
        ["v//vn", "f -4//-1 -3//-1 -2//-1 -1//-1", "f 1//1 2//1 3//1 4//1", "f 5//2 6//2 7//2 8//2"],
        ["v/vt/vn", "f -4/-4/-1 -3/-3/-1 -2/-2/-1 -1/-1/-1", "f 1/1/1 2/2/1 3/3/1 4/4/1", "f 5/5/2 6/6/2 7/7/2 8/8/2"],
        ["line", "l -4 -3 -2", "l 1 2 3", "l 5 6 7"],
    ])("loads %s elements like their absolute form", async (_format, relative, first, second) => {
        const actual = await loadAsync(["o a", ...Quad, relative, "o b", ...SecondQuad, relative]);
        const expected = await loadAsync(["o a", ...Quad, first, "o b", ...SecondQuad, second]);

        expect(actual).toHaveLength(2);
        expect(actual[0].indices.length).toBeGreaterThan(0);
        expect(actual).toEqual(expected);
    });

    it("loads elements that mix relative and absolute indices", async () => {
        const actual = await loadAsync([...Quad, "f 1/-4 2/2 -2/-2"]);

        expect(actual).toEqual(await loadAsync([...Quad, "f 1/1 2/2 3/3"]));
    });

    it("loads relative indices that are separated by tabs", async () => {
        const actual = await loadAsync([...Quad, "f\t-4/-4/-1\t-3/-3/-1\t-2/-2/-1"]);

        expect(actual).toEqual(await loadAsync([...Quad, "f 1/1/1 2/2/1 3/3/1"]));
    });

    it("loads relative indices after a tab", async () => {
        const actual = await loadAsync([...Quad, "f\t-4/-4/-1 -3/-3/-1 -2/-2/-1"]);

        expect(actual).toEqual(await loadAsync([...Quad, "f 1/1/1 2/2/1 3/3/1"]));
    });
});
