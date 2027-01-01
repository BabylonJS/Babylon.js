import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Animation, AnimationGroup } from "core/Animations";
import { NullEngine } from "core/Engines";
import { Quaternion, Vector3 } from "core/Maths";
import { TransformNode } from "core/Meshes";
import { Scene } from "core/scene";

describe("Rotation of animations that got a weight after a start without one", () => {
    let engine: NullEngine;
    let scene: Scene;
    let node: TransformNode;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.useConstantAnimationDeltaTime = true;
        node = new TransformNode("node", scene);
        node.rotationQuaternion = Quaternion.Identity();
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // Turns the node about the y axis by the same number as it moves it along the x axis, so both must always be equal
    const createAnimations = (value: number) => {
        const rotation = Quaternion.RotationAxis(Vector3.Up(), value);
        const turn = new Animation("turn", "rotationQuaternion", 60, Animation.ANIMATIONTYPE_QUATERNION);
        turn.setKeys([
            { frame: 0, value: rotation },
            { frame: 60, value: rotation },
        ]);
        const move = new Animation("move", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
        move.setKeys([
            { frame: 0, value },
            { frame: 60, value },
        ]);
        return [turn, move];
    };

    const expectRotationAndPosition = (expected: number) => {
        scene.animate();
        const { y, w } = node.rotationQuaternion!;
        expect(node.position.x).toBeCloseTo(expected);
        expect(2 * Math.atan2(y, w)).toBeCloseTo(expected);
    };

    it("mixes groups that played a frame without a weight", () => {
        const groups = [0.2, 0.5, 1].map((value) => {
            const group = new AnimationGroup("group", scene);
            createAnimations(value).forEach((animation) => group.addTargetedAnimation(animation, node));
            return group.start(true);
        });
        scene.animate();

        groups.forEach((group, index) => group.setWeightForAllAnimatables([0.3, 0.3, 0.4][index]));

        expectRotationAndPosition(0.61);
        expectRotationAndPosition(0.61);
    });

    it.each([
        { additive: false, weight: 0.4, expected: 0.48 },
        { additive: true, weight: 1, expected: 1.2 },
    ])("mixes animations started with beginWeightedAnimation: $expected", ({ additive, weight, expected }) => {
        node.animations = createAnimations(0.2);
        scene.beginWeightedAnimation(node, 0, 60, weight, true);
        node.animations = createAnimations(1);
        scene.beginWeightedAnimation(node, 0, 60, weight, true, 1, undefined, undefined, undefined, undefined, additive);

        expectRotationAndPosition(expected);
        expectRotationAndPosition(expected);
    });
});
