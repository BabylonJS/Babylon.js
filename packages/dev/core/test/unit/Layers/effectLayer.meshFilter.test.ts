import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { ThinGlowLayer } from "core/Layers/thinGlowLayer";
import { ThinSelectionOutlineLayer } from "core/Layers/thinSelectionOutlineLayer";
import { type SubMesh } from "core/Meshes/subMesh";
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

    it.each(["glow", "selection"] as const)("draws %s meshes of the layer's group and skips all work for excluded ones", async (kind) => {
        const mesh = MeshBuilder.CreateBox("box", {}, scene);
        mesh.material = new StandardMaterial("material", scene);
        const thin = kind === "glow" ? new ThinGlowLayer("glow", scene) : new ThinSelectionOutlineLayer("outline", scene);
        if (thin instanceof ThinSelectionOutlineLayer) {
            thin.addSelection(mesh);
        }
        thin.renderingGroupId = 1;

        // A trivial effect stands in for the layer shader, so that readiness does not compile it and the draw path still runs.
        const effect = engine.createEffect(
            { vertexSource: "void main() {}", fragmentSource: "void main() {}" },
            { attributes: ["position"], uniformsNames: [], samplers: [], defines: "", fallbacks: null, onCompiled: null, onError: null },
            engine
        );
        await new Promise<void>((resolve) => effect.executeWhenCompiled(() => resolve()));
        const ready = vi.spyOn(thin, "_isSubMeshReady").mockImplementation((subMesh: SubMesh) => {
            subMesh._getDrawWrapper(undefined, true)!.setEffect(effect, "");
            return true;
        });
        const batches = vi.spyOn(mesh, "_getInstancesRenderList");
        const orientation = vi.spyOn(mesh, "_getWorldMatrixDeterminant");
        const cullState = vi.spyOn(engine, "setState");
        const draws = vi.spyOn(engine, "drawElementsType");

        for (const group of [0, 1, 0]) {
            mesh.renderingGroupId = group;
            mesh._internalAbstractMeshDataInfo._isActiveIntermediate = true;
            thin["_renderSubMesh"](mesh.subMeshes[0]);
            const visits = group === 1 ? 1 : 0;
            expect(mesh._internalAbstractMeshDataInfo._isActiveIntermediate).toBe(false);
            expect(orientation).toHaveBeenCalledTimes(visits);
            expect(batches).toHaveBeenCalledTimes(visits);
            expect(cullState).toHaveBeenCalledTimes(visits);
            expect(ready).toHaveBeenCalledTimes(visits);
            expect(draws).toHaveBeenCalledTimes(visits);
            vi.clearAllMocks();
        }
        thin.dispose();
    });
});
