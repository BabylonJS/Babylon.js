import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { CreateGreasedLine } from "core/Meshes";
import { GreasedLineMeshMaterialType } from "core/Materials/GreasedLine/greasedLineMaterialInterfaces";
import { GreasedLineMaterialDefaults } from "core/Materials/GreasedLine/greasedLineMaterialDefaults";
import type { GreasedLineSimpleMaterial } from "core/Materials/GreasedLine/greasedLineSimpleMaterial";
import { vi } from "vitest";

describe("GreasedLine", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        // Reset shared state
        GreasedLineMaterialDefaults.EmptyColorsTexture = null;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("should preserve the submesh when setPoints keeps the same geometry range", () => {
        const line = CreateGreasedLine("line", { points: [-1, 0, 0, 1, 0, 0] }, {}, scene);
        const subMesh = line.subMeshes[0];
        const indices = line.getIndices()!;
        const slice = vi.spyOn(indices, "slice");

        line.setPoints([[-1, 1, 0, 1, -1, 0]]);

        expect(line.subMeshes[0]).toBe(subMesh);
        expect(slice).not.toHaveBeenCalled();
        slice.mockRestore();
    });

    it("should recreate the submesh when setPoints increases the geometry range", () => {
        const line = CreateGreasedLine("line", { points: [-1, 0, 0, 1, 0, 0] }, {}, scene);
        const subMesh = line.subMeshes[0];

        line.setPoints([[-2, 0, 0, -1, 0, 0, 0, 1, 0, 1, 0, 0, 2, 1, 0, 3, 0, 0, 4, 1, 0, 5, 0, 0, 6, 1, 0, 7, 0, 0]]);

        expect(line.subMeshes[0]).not.toBe(subMesh);
    });

    it("should recreate the submesh when same-range topology changes", () => {
        const line = CreateGreasedLine(
            "line",
            {
                points: [
                    [-1, 0, 0, 1, 0, 0],
                    [-2, 0, 0, 0, 1, 0, 2, 0, 0],
                ],
            },
            {},
            scene
        );
        const subMesh = line.subMeshes[0];

        line.setPoints([
            [-1, 0, 0, 0, 1, 0, 1, 0, 0],
            [-2, 0, 0, 2, 0, 0],
        ]);

        expect(line.subMeshes[0]).not.toBe(subMesh);
    });

    it("should invalidate collision geometry when same-range points move", () => {
        const line = CreateGreasedLine("line", { points: [-1, 0, 0, 1, 0, 0] }, {}, scene);
        const subMesh = line.subMeshes[0];
        subMesh._lastColliderWorldVertices = [{ x: 0, y: 0, z: 0 }];
        subMesh._trianglePlanes = [{} as never];

        line.setPoints([[-1, 1, 0, 1, -1, 0]]);

        expect(subMesh._lastColliderWorldVertices).toBeNull();
        expect(subMesh._trianglePlanes).toHaveLength(0);
    });

    describe("dispose and recreate with MATERIAL_TYPE_SIMPLE", () => {
        it("should not dispose the shared EmptyColorsTexture when a simple material is disposed", () => {
            const points = [-1, 0, 0, 1, 0, 0];

            const line1 = CreateGreasedLine("line1", { points }, { materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE }, scene);
            expect(GreasedLineMaterialDefaults.EmptyColorsTexture).toBeTruthy();

            line1.dispose(false, true);

            // The shared texture must survive individual material dispose
            const sharedTex = GreasedLineMaterialDefaults.EmptyColorsTexture!;
            expect(sharedTex.getInternalTexture()).toBeTruthy();

            // A second line should work correctly
            const line2 = CreateGreasedLine("line2", { points }, { materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE }, scene);
            const simpleMat = line2.material as GreasedLineSimpleMaterial;
            expect(simpleMat.colorsTexture).toBeTruthy();
            expect(simpleMat.colorsTexture!.getInternalTexture()).toBeTruthy();

            line2.dispose(false, true);
        });

        it("should allow creating multiple SIMPLE lines after dispose cycles with valid textures", () => {
            const points = [-1, 0, 0, 1, 0, 0];

            for (let i = 0; i < 3; i++) {
                const line = CreateGreasedLine(`line${i}`, { points }, { materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE }, scene);
                expect(line).toBeTruthy();
                expect(line.material).toBeTruthy();
                line.dispose(false, true);

                expect(GreasedLineMaterialDefaults.EmptyColorsTexture).toBeTruthy();
                expect(GreasedLineMaterialDefaults.EmptyColorsTexture!.getInternalTexture()).toBeTruthy();
            }

            const finalLine = CreateGreasedLine("finalLine", { points }, { materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE }, scene);
            const simpleMat = finalLine.material as GreasedLineSimpleMaterial;
            expect(simpleMat.colorsTexture).toBeTruthy();
            expect(simpleMat.colorsTexture!.getInternalTexture()).toBeTruthy();
            finalLine.dispose(false, true);
        });

        it("should clear the shared EmptyColorsTexture when the scene is disposed and recreate it for a new scene", () => {
            const points = [-1, 0, 0, 1, 0, 0];

            const line1 = CreateGreasedLine("line1", { points }, { materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE }, scene);
            expect(GreasedLineMaterialDefaults.EmptyColorsTexture).toBeTruthy();
            line1.dispose(false, true);

            // Dispose the scene — the shared texture's onDisposeObservable should null the static
            scene.dispose();
            expect(GreasedLineMaterialDefaults.EmptyColorsTexture).toBeNull();

            // Create a new scene and a new line — should get a fresh shared texture
            scene = new Scene(engine);
            const line2 = CreateGreasedLine("line2", { points }, { materialType: GreasedLineMeshMaterialType.MATERIAL_TYPE_SIMPLE }, scene);
            expect(GreasedLineMaterialDefaults.EmptyColorsTexture).toBeTruthy();
            const simpleMat = line2.material as GreasedLineSimpleMaterial;
            expect(simpleMat.colorsTexture).toBeTruthy();
            expect(simpleMat.colorsTexture!.getInternalTexture()).toBeTruthy();

            line2.dispose(false, true);
        });
    });
});
