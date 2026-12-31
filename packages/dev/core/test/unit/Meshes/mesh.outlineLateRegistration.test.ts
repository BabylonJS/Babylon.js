import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { LoadSceneAsync } from "core/Loading/sceneLoader";
import { type Mesh } from "core/Meshes/mesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { _IsSideEffectImplemented } from "core/Misc/devTools";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { SceneComponentConstants } from "core/sceneComponent";
import { Scene } from "core/scene";
import "core/Loading/Plugins/babylonFileLoader";

// The outline renderer must not be imported at the top of this file: the test registers it after the scenes are loaded
describe("Mesh outline loaded before the outline renderer is registered", () => {
    let engine: NullEngine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    async function LoadBoxAsync(renderOutline: boolean): Promise<Mesh> {
        const scene = new Scene(engine);
        CreateBox("box", {}, scene);
        const serialized = await SceneSerializer.SerializeAsync(scene);
        serialized.meshes[0].renderOutline = renderOutline;
        const loaded = await LoadSceneAsync("data:" + JSON.stringify(serialized), engine);
        return loaded.getMeshByName("box") as Mesh;
    }

    const hasOutlineRenderer = (mesh: Mesh) => !!mesh.getScene()._getComponent(SceneComponentConstants.NAME_OUTLINERENDERER);

    it("draws the saved outline and keeps the setter working", async () => {
        const outlined = await LoadBoxAsync(true);
        const plain = await LoadBoxAsync(false);
        expect(_IsSideEffectImplemented(outlined.getScene().getOutlineRenderer)).toBe(false);

        // The value is still saved while the renderer is missing
        expect(outlined.serialize().renderOutline).toBe(true);

        await import("core/Rendering/outlineRenderer");

        expect(outlined.renderOutline).toBe(true);
        expect(hasOutlineRenderer(outlined)).toBe(true);

        expect(plain.renderOutline).toBe(false);
        expect(hasOutlineRenderer(plain)).toBe(false);

        plain.renderOutline = true;

        expect(plain.renderOutline).toBe(true);
        expect(hasOutlineRenderer(plain)).toBe(true);
    });
});
