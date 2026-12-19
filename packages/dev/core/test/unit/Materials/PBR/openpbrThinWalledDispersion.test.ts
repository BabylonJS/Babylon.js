import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { OpenPBRMaterial, type OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

describe("OpenPBR dispersion on thin walls", () => {
    let engine: Engine;
    let scene: Scene;
    let material: OpenPBRMaterial;
    let mesh: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        material = new OpenPBRMaterial("material", scene);
        material.transmissionWeight = 1;
        material.transmissionDispersionScale = 1;
        mesh = CreatePlane("plane", {}, scene);
        mesh.material = material;
    });

    afterEach(() => {
        engine.dispose();
    });

    // Prepares the material's defines on a new frame, as rendering does.
    function prepareDefines(): OpenPBRMaterialDefines {
        scene.incrementRenderId();
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
    }

    it("disperses the transmission through a volume", () => {
        const defines = prepareDefines();

        expect(defines.GEOMETRY_THIN_WALLED).toBe(false);
        expect(defines.DISPERSION).toBe(true);
    });

    it("doesn't disperse the transmission through a thin wall, which doesn't refract it", () => {
        material.geometryThinWalled = 1;

        const defines = prepareDefines();

        expect(defines.GEOMETRY_THIN_WALLED).toBe(true);
        expect(defines.DISPERSION).toBe(false);
    });

    it("follows the thin-walled setting as it changes back and forth", () => {
        const dispersion: boolean[] = [];
        for (const geometryThinWalled of [0, 1, 0, 1]) {
            material.geometryThinWalled = geometryThinWalled;
            dispersion.push(prepareDefines().DISPERSION);
        }

        expect(dispersion).toEqual([true, false, true, false]);
    });
});
