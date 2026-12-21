import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { Scene } from "core/scene";
import "loaders/OBJ/objFileLoader";

describe("OBJ vertex colors", () => {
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

    it("preserves vertex colors on f v/vt/vn faces when importVertexColors is true", async () => {
        const obj = ["v 0 0 0 1 0 0", "v 1 0 0 0 1 0", "v 0 1 0 0 0 1", "vt 0 0", "vt 1 0", "vt 0 1", "vn 0 0 1", "f 1/1/1 2/2/1 3/3/1"].join("\n");

        const result = await ImportMeshAsync(`data:${obj}`, scene, {
            pluginExtension: ".obj",
            pluginOptions: { obj: { importVertexColors: true } },
        });
        const colors = result.meshes[0].getVerticesData(VertexBuffer.ColorKind);

        expect(colors).not.toBeNull();
        expect(Array.from(colors!)).toEqual([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]);
    });

    it("omits vertex colors on f v/vt/vn faces when vertices are XYZ-only and importVertexColors is true", async () => {
        const obj = ["v 0 0 0", "v 1 0 0", "v 0 1 0", "vt 0 0", "vt 1 0", "vt 0 1", "vn 0 0 1", "f 1/1/1 2/2/1 3/3/1"].join("\n");

        const result = await ImportMeshAsync(`data:${obj}`, scene, {
            pluginExtension: ".obj",
            pluginOptions: { obj: { importVertexColors: true } },
        });

        expect(result.meshes[0].getVerticesData(VertexBuffer.ColorKind)).toBeNull();
    });

    it("keeps fallback gray aligned for partially colored f v/vt/vn faces", async () => {
        const obj = ["v 0 0 0 1 0 0", "v 1 0 0", "v 0 1 0 0 0 1", "vt 0 0", "vt 1 0", "vt 0 1", "vn 0 0 1", "f 1/1/1 2/2/1 3/3/1"].join("\n");

        const result = await ImportMeshAsync(`data:${obj}`, scene, {
            pluginExtension: ".obj",
            pluginOptions: { obj: { importVertexColors: true } },
        });
        const colors = result.meshes[0].getVerticesData(VertexBuffer.ColorKind);

        expect(colors).not.toBeNull();
        expect(Array.from(colors!)).toEqual([1, 0, 0, 1, 0.5, 0.5, 0.5, 1, 0, 0, 1, 1]);
    });

    it("omits vertex colors on f v/vt/vn faces when importVertexColors is false", async () => {
        const obj = ["v 0 0 0 1 0 0", "v 1 0 0 0 1 0", "v 0 1 0 0 0 1", "vt 0 0", "vt 1 0", "vt 0 1", "vn 0 0 1", "f 1/1/1 2/2/1 3/3/1"].join("\n");

        const result = await ImportMeshAsync(`data:${obj}`, scene, {
            pluginExtension: ".obj",
            pluginOptions: { obj: { importVertexColors: false } },
        });

        expect(result.meshes[0].getVerticesData(VertexBuffer.ColorKind)).toBeNull();
    });
});
