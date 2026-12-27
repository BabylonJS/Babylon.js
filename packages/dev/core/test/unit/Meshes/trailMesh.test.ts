import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type ITrailMeshOptions, TrailMesh } from "core/Meshes/trailMesh";
import { VertexBuffer } from "core/Buffers/buffer";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { Scene } from "core/scene";
import "core/Loading/Plugins/babylonFileLoader";
import "core/Materials/standardMaterial";

describe("TrailMesh", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", Vector3.Zero(), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("keeps its options when it is serialized", async () => {
        const options: ITrailMeshOptions = { diameter: 0.2, length: 30, segments: 10, sections: 6, doNotTaper: true, autoStart: false };
        const generator = CreateBox("generator", {}, scene);
        const trail = new TrailMesh("trail", generator, scene, options);

        const serialized = JSON.stringify(SceneSerializer.Serialize(scene));
        const otherScene = new Scene(engine);
        await ImportMeshAsync("data:" + serialized, otherScene);
        const parsed = otherScene.getMeshByName("trail") as TrailMesh;
        const parsedGenerator = otherScene.getMeshByName("generator")!;
        expect(parsed.diameter).toBe(0.2);

        // Not started, like the original one
        expect(otherScene.onBeforeRenderObservable.hasObservers()).toBe(false);

        // Both trails follow their generator the same way
        for (const mesh of [generator, parsedGenerator]) {
            mesh.position.x = 5;
            mesh.computeWorldMatrix(true);
        }
        trail.update();
        parsed.update();
        expect(parsed.getVerticesData(VertexBuffer.PositionKind)).toEqual(trail.getVerticesData(VertexBuffer.PositionKind));
        expect(parsed.getVerticesData(VertexBuffer.NormalKind)).toEqual(trail.getVerticesData(VertexBuffer.NormalKind));

        otherScene.dispose();
    });

    it("stops when it is disposed", () => {
        const trail = new TrailMesh("trail", CreateBox("generator", {}, scene), scene);
        const update = vi.spyOn(trail, "update");
        scene.render();
        expect(update).toHaveBeenCalledTimes(1);

        trail.dispose();
        scene.render();
        expect(update).toHaveBeenCalledTimes(1);
        expect(scene.onBeforeRenderObservable.hasObservers()).toBe(false);
    });
});
