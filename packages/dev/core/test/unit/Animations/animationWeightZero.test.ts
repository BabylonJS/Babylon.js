import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Animation } from "core/Animations";
import { NullEngine } from "core/Engines";
import { Quaternion, Vector3 } from "core/Maths";
import { TransformNode } from "core/Meshes";
import { Scene } from "core/scene";

describe("Animation with a weight of 0", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.useConstantAnimationDeltaTime = true;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("puts the original rotationQuaternion back, like the original position", () => {
        const original = Quaternion.RotationAxis(Vector3.Up(), 0.2);
        const animated = Quaternion.RotationAxis(Vector3.Up(), 1);
        const node = new TransformNode("node", scene);
        node.rotationQuaternion = original.clone();
        node.position.x = 0.2;
        const turn = new Animation("turn", "rotationQuaternion", 60, Animation.ANIMATIONTYPE_QUATERNION);
        turn.setKeys([
            { frame: 0, value: animated },
            { frame: 60, value: animated },
        ]);
        const move = new Animation("move", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
        move.setKeys([
            { frame: 0, value: 1 },
            { frame: 60, value: 1 },
        ]);
        const animatable = scene.beginDirectAnimation(node, [turn, move], 0, 60, true);

        animatable.weight = 1;
        scene.animate();
        expect(node.position.x).toBeCloseTo(1);
        expect(node.rotationQuaternion.equalsWithEpsilon(animated)).toBe(true);

        animatable.weight = 0;
        scene.animate();
        expect(node.position.x).toBeCloseTo(0.2);
        expect(node.rotationQuaternion.equalsWithEpsilon(original)).toBe(true);
    });
});
