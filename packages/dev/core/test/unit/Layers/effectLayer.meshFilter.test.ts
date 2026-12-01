import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { ThinSelectionOutlineLayer } from "core/Layers/thinSelectionOutlineLayer";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { StandardMaterial } from "core/Materials/standardMaterial";

describe("Effect layer mesh filtering", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it.each(["glow", "selection"] as const)("skips batch and orientation work for excluded %s meshes", (kind) => {
        const mesh = MeshBuilder.CreateBox("box", {}, scene);
        mesh.material = new StandardMaterial("material", scene);
        const thin = kind === "glow" ? new ThinGlowLayer("glow", scene) : new ThinSelectionOutlineLayer("outline", scene);
        if (thin instanceof ThinSelectionOutlineLayer) {
            thin.addSelection(mesh);
        }
        thin.renderingGroupId = 1;
        const batch = mesh._getInstancesRenderList(0);
        const batches = vi.spyOn(mesh, "_getInstancesRenderList").mockReturnValue({ ...batch, mustReturn: true });
        const orientation = vi.spyOn(mesh, "_getWorldMatrixDeterminant");

        for (const group of [0, 1, 0]) {
            mesh.renderingGroupId = group;
            mesh._internalAbstractMeshDataInfo._isActiveIntermediate = true;
            thin["_renderSubMesh"](mesh.subMeshes[0]);
            expect(mesh._internalAbstractMeshDataInfo._isActiveIntermediate).toBe(false);
            expect(batches).toHaveBeenCalledTimes(group === 1 ? 1 : 0);
            expect(orientation).toHaveBeenCalledTimes(group === 1 ? 1 : 0);
            batches.mockClear();
            orientation.mockClear();
        }
        thin.dispose();
    });
});
