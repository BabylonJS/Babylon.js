import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Matrix } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import "core/Meshes/thinInstanceMesh";
import { type Scene } from "core/scene";
import { CreateTestScene, ExportGltfWithBinaryAsync, ReadAccessor } from "./glTFTestUtils";

describe("glTF exporter - EXT_mesh_gpu_instancing", () => {
    let scene: Scene;
    let dispose: () => void;
    let box: Mesh;
    let matrixData: Float32Array;

    const exportTranslationsAsync = async () => {
        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);
        const node = gltf.nodes.find((node) => node.name === "box")!;
        return ReadAccessor(gltf, bin, node.extensions!["EXT_mesh_gpu_instancing"].attributes["TRANSLATION"]);
    };

    beforeEach(() => {
        ({ scene, dispose } = CreateTestScene());
        scene.useRightHandedSystem = true;
        box = CreateBox("box", {}, scene);

        matrixData = new Float32Array(2 * 16);
        Matrix.Translation(1, 0, 0).copyToArray(matrixData, 0);
        Matrix.Translation(2, 0, 0).copyToArray(matrixData, 16);
        box.thinInstanceSetBuffer("matrix", matrixData, 16, false);
    });

    afterEach(() => {
        dispose();
    });

    it("exports the current positions of thin instances that moved since the last export", async () => {
        expect(await exportTranslationsAsync()).toEqual([1, 0, 0, 2, 0, 0]);

        matrixData[12] = 10;
        matrixData[16 + 12] = 20;
        box.thinInstanceBufferUpdated("matrix");

        expect(await exportTranslationsAsync()).toEqual([10, 0, 0, 20, 0, 0]);
    });

    it("exports the thin instances that are left when their number was reduced since the last export", async () => {
        expect(await exportTranslationsAsync()).toEqual([1, 0, 0, 2, 0, 0]);

        box.thinInstanceCount = 1;

        expect(await exportTranslationsAsync()).toEqual([1, 0, 0]);
    });
});
