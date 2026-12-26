import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { VertexBuffer } from "core/Buffers/buffer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Ray } from "core/Culling/ray";
import { LoadSceneAsync } from "core/Loading/sceneLoader";
import { type ShaderMaterial } from "core/Materials/shaderMaterial";
import { Color4 } from "core/Maths/math.color";
import { Vector3 } from "core/Maths/math.vector";
import { CreateLines } from "core/Meshes/Builders/linesBuilder";
import { type LinesMesh } from "core/Meshes/linesMesh";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { Scene } from "core/scene";
import "core/Culling/ray";
import "core/Meshes/linesMesh";
import "core/Loading/Plugins/babylonFileLoader";

describe("LinesMesh", () => {
    let engine: NullEngine;
    let scene: Scene;

    const points = [new Vector3(0, 0, 0), new Vector3(1, 0, 0)];
    const colors = [new Color4(1, 0, 0, 1), new Color4(0, 0, 1, 0.5)];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    async function SaveAndLoadAsync(change?: (parsedMesh: any) => void): Promise<LinesMesh> {
        const serialized = await SceneSerializer.SerializeAsync(scene);
        change?.(serialized.meshes[0]);
        const loaded = await LoadSceneAsync("data:" + JSON.stringify(serialized), engine);
        return loaded.getMeshByName("lines") as LinesMesh;
    }

    function ShaderOptions(lines: LinesMesh) {
        return (lines.material as ShaderMaterial).options;
    }

    it("keeps the vertex colors when a scene is saved and loaded", async () => {
        CreateLines("lines", { points, colors, useVertexAlpha: true }, scene);

        const lines = await SaveAndLoadAsync();

        expect(lines.getVerticesData(VertexBuffer.ColorKind)).toHaveLength(8);
        expect(lines.useVertexColor).toBe(true);
        expect(lines.useVertexAlpha).toBe(true);
        expect(ShaderOptions(lines).attributes).toContain(VertexBuffer.ColorKind);
        expect(ShaderOptions(lines).defines).toEqual(["#define VERTEXALPHA", "#define VERTEXCOLOR"]);
        expect(ShaderOptions(lines).needAlphaBlending).toBe(true);
    });

    it("keeps the vertex colors without alpha when a scene is saved and loaded", async () => {
        CreateLines("lines", { points, colors, useVertexAlpha: false }, scene);

        const lines = await SaveAndLoadAsync();

        expect(ShaderOptions(lines).defines).toEqual(["#define VERTEXCOLOR"]);
        expect(ShaderOptions(lines).needAlphaBlending).toBe(false);
    });

    it("keeps the intersection threshold when it is cloned or when a scene is saved and loaded", async () => {
        const lines = CreateLines("lines", { points }, scene);
        lines.intersectionThreshold = 0.5;
        const ray = new Ray(new Vector3(0.5, 0.3, -1), new Vector3(0, 0, 1));
        expect(lines.intersects(ray).hit).toBe(true);

        const loaded = await SaveAndLoadAsync();
        for (const copy of [lines.clone("clone"), loaded]) {
            expect(copy.intersectionThreshold).toBe(0.5);
            expect(copy.intersects(ray).hit).toBe(true);
        }
    });

    it("keeps the defaults for data saved without these values", async () => {
        CreateLines("lines", { points }, scene);

        const lines = await SaveAndLoadAsync((parsedMesh) => {
            delete parsedMesh.useVertexColor;
            delete parsedMesh.useVertexAlpha;
            delete parsedMesh.intersectionThreshold;
        });

        expect(lines.intersectionThreshold).toBe(0.1);
        expect(ShaderOptions(lines).defines).toEqual([]);
    });
});
