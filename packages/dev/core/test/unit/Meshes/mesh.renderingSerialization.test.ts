import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { LoadSceneAsync } from "core/Loading/sceneLoader";
import { Color3 } from "core/Maths/math.color";
import { type Mesh } from "core/Meshes/mesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { SceneComponentConstants } from "core/sceneComponent";
import { Scene } from "core/scene";
import "core/Loading/Plugins/babylonFileLoader";
import "core/Rendering/outlineRenderer";

describe("Mesh rendering settings serialization", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        engine.dispose();
    });

    async function SaveAndLoadAsync(change?: (parsedMesh: any) => void): Promise<Mesh> {
        const serialized = await SceneSerializer.SerializeAsync(scene);
        change?.(serialized.meshes[0]);
        const loaded = await LoadSceneAsync("data:" + JSON.stringify(serialized), engine);
        return loaded.getMeshByName("box") as Mesh;
    }

    it("keeps the rendering group when a scene is saved and loaded", async () => {
        CreateBox("box", {}, scene).renderingGroupId = 2;

        const box = await SaveAndLoadAsync();

        expect(box.renderingGroupId).toBe(2);
    });

    it("keeps the outline when a scene is saved and loaded", async () => {
        const source = CreateBox("box", {}, scene);
        source.renderOutline = true;
        source.outlineColor = new Color3(0, 1, 0.5);
        source.outlineWidth = 0.1;

        const box = await SaveAndLoadAsync();

        expect(box.renderOutline).toBe(true);
        expect(box.outlineColor).toBeInstanceOf(Color3);
        expect(box.outlineColor.asArray()).toEqual([0, 1, 0.5]);
        expect(box.outlineWidth).toBe(0.1);
        // The component that draws the outline is only created on demand
        expect(box.getScene()._getComponent(SceneComponentConstants.NAME_OUTLINERENDERER)).toBeTruthy();
    });

    it("keeps the defaults for data saved without these values", async () => {
        CreateBox("box", {}, scene);

        const box = await SaveAndLoadAsync((parsedMesh) => {
            delete parsedMesh.renderingGroupId;
            delete parsedMesh.renderOutline;
            delete parsedMesh.outlineColor;
            delete parsedMesh.outlineWidth;
        });

        expect(box.renderingGroupId).toBe(0);
        expect(box.renderOutline).toBeFalsy();
        expect(box.outlineColor.asArray()).toEqual([1, 0, 0]);
        expect(box.outlineWidth).toBe(0.02);
        expect(box.getScene()._getComponent(SceneComponentConstants.NAME_OUTLINERENDERER)).toBeFalsy();
    });
});
