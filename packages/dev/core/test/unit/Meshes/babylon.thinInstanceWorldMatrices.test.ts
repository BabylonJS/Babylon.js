import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Matrix } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import "core/Meshes/thinInstanceMesh";

describe("thinInstanceGetWorldMatrices", () => {
    let engine: NullEngine;
    let scene: Scene;
    let box: Mesh;
    let matrixData: Float32Array;

    const getX = () => box.thinInstanceGetWorldMatrices().map((matrix) => matrix.m[12]);

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        scene = new Scene(engine);
        box = MeshBuilder.CreateBox("box", {}, scene);

        matrixData = new Float32Array(3 * 16);
        for (let i = 0; i < 3; i++) {
            Matrix.Translation(i + 1, 0, 0).copyToArray(matrixData, i * 16);
        }
        box.thinInstanceSetBuffer("matrix", matrixData, 16, false);

        // The first call creates the cached matrices
        box.thinInstanceGetWorldMatrices();
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("keeps the matrix of each instance when they are set from the same Matrix object", () => {
        const matrix = new Matrix();
        for (let i = 0; i < 3; i++) {
            Matrix.TranslationToRef(10 + i, 0, 0, matrix);
            box.thinInstanceSetMatrixAt(i, matrix, i === 2);
        }

        expect(getX()).toEqual([10, 11, 12]);
    });

    it("keeps the matrix of each instance when they are added from the same Matrix object", () => {
        const matrix = new Matrix();
        for (let i = 0; i < 2; i++) {
            Matrix.TranslationToRef(10 + i, 0, 0, matrix);
            box.thinInstanceAdd(matrix);
        }

        expect(getX()).toEqual([1, 2, 3, 10, 11]);
    });

    it("doesn't return Matrix.IdentityReadOnly itself after thinInstanceAddSelf", () => {
        const index = box.thinInstanceAddSelf();
        const matrix = box.thinInstanceGetWorldMatrices()[index];

        expect(matrix).not.toBe(Matrix.IdentityReadOnly);
        expect(matrix.equals(Matrix.IdentityReadOnly)).toBe(true);
    });

    it("returns the new matrices after thinInstanceBufferUpdated", () => {
        matrixData[12] = 10;
        box.thinInstanceBufferUpdated("matrix");

        expect(getX()).toEqual([10, 2, 3]);
    });

    it("returns the new matrices after thinInstancePartialBufferUpdate", () => {
        matrixData[16 + 12] = 10;
        box.thinInstancePartialBufferUpdate("matrix", 1, 1);

        expect(getX()).toEqual([1, 10, 3]);
    });

    it("returns as many matrices as there are instances after thinInstanceCount changes", () => {
        box.thinInstanceCount = 1;
        expect(getX()).toEqual([1]);

        box.thinInstanceCount = 3;
        expect(getX()).toEqual([1, 2, 3]);
    });

    it("keeps the returned matrices that are edited and set back one by one", () => {
        const matrices = box.thinInstanceGetWorldMatrices();
        for (const matrix of matrices) {
            matrix.setTranslationFromFloats(matrix.m[12] * 10, 0, 0);
        }
        for (let i = 0; i < 3; i++) {
            box.thinInstanceSetMatrixAt(i, box.thinInstanceGetWorldMatrices()[i]);
        }

        expect(box.thinInstanceGetWorldMatrices()).toBe(matrices);
        expect(getX()).toEqual([10, 20, 30]);
        expect([matrixData[12], matrixData[28], matrixData[44]]).toEqual([10, 20, 30]);
    });

    it("doesn't change a matrix returned earlier, so that it can be set back", () => {
        const original = box.thinInstanceGetWorldMatrices()[1];
        box.thinInstanceSetMatrixAt(1, Matrix.Translation(10, 0, 0));
        expect(getX()).toEqual([1, 10, 3]);

        box.thinInstanceSetMatrixAt(1, original);
        expect(getX()).toEqual([1, 2, 3]);
    });
});
