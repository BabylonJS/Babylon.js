import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { Camera } from "core/Cameras/camera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe("ArcRotateCamera serialization", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: ArcRotateCamera;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        camera = new ArcRotateCamera("arc", 0, 1, 10, Vector3.Zero(), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it.each([
        ["clone", () => camera.clone("copy")],
        ["Parse", () => Camera.Parse(camera.serialize(), scene)],
    ])("keeps the collision settings and the panning axis with %s", (_name, copyCamera) => {
        camera.checkCollisions = true;
        camera.collisionRadius = new Vector3(1, 2, 3);
        camera.panningAxis = new Vector3(1, 0, 1);

        const copy = copyCamera() as ArcRotateCamera;

        expect(copy.checkCollisions).toBe(true);
        expect(copy.collisionRadius.asArray()).toEqual([1, 2, 3]);
        expect(copy.collisionRadius).not.toBe(camera.collisionRadius);
        expect(copy.panningAxis.asArray()).toEqual([1, 0, 1]);
        expect(copy.panningAxis).not.toBe(camera.panningAxis);
    });

    it("keeps the defaults for data saved without these values", () => {
        const serialized = camera.serialize();
        delete serialized.checkCollisions;
        delete serialized.collisionRadius;
        delete serialized.panningAxis;

        const parsed = Camera.Parse(serialized, scene) as ArcRotateCamera;

        expect(parsed.checkCollisions).toBe(false);
        expect(parsed.collisionRadius.asArray()).toEqual([0.5, 0.5, 0.5]);
        expect(parsed.panningAxis.asArray()).toEqual([1, 1, 0]);
    });
});
