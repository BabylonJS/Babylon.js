import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FlyCamera } from "core/Cameras/flyCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";

describe("FlyCamera serialization", () => {
    let engine: NullEngine;
    let scene: Scene;
    let camera: FlyCamera;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);

        camera = new FlyCamera("fly", new Vector3(1, 2, 3), scene);
        camera.ellipsoid = new Vector3(2, 3, 4);
        camera.checkCollisions = true;
        camera.rollCorrect = 10;
        camera.bankedTurn = true;
        camera.bankedTurnLimit = 1;
        camera.bankedTurnMultiplier = 0.5;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it.each([
        ["clone", () => camera.clone("copy")],
        ["Parse", () => Camera.Parse(camera.serialize(), scene)],
    ])("keeps the type and the settings with %s", (_name, copyCamera) => {
        const copy = copyCamera() as FlyCamera;

        expect(copy).toBeInstanceOf(FlyCamera);
        expect(copy.position.asArray()).toEqual([1, 2, 3]);
        expect(copy.ellipsoid.asArray()).toEqual([2, 3, 4]);
        expect(copy.checkCollisions).toBe(true);
        expect(copy.rollCorrect).toBe(10);
        expect(copy.bankedTurn).toBe(true);
        expect(copy.bankedTurnLimit).toBe(1);
        expect(copy.bankedTurnMultiplier).toBe(0.5);
    });

    it("keeps the input settings with Parse", () => {
        camera.angularSensibility = 500;
        camera.keysForward = [87];

        const parsed = Camera.Parse(camera.serialize(), scene) as FlyCamera;

        expect(parsed.angularSensibility).toBe(500);
        expect(parsed.keysForward).toEqual([87]);
    });
});
