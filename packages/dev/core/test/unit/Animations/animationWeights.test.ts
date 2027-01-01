import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Animation, AnimationGroup } from "core/Animations";
import { NullEngine } from "core/Engines";
import { Quaternion, Vector3 } from "core/Maths";
import { TransformNode } from "core/Meshes";
import { Scene } from "core/scene";

describe("Animation weights", () => {
    let engine: NullEngine;
    let scene: Scene;
    let node: TransformNode;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        scene.useConstantAnimationDeltaTime = true;
        node = new TransformNode("node", scene);
        node.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), 0.2);
        node.position.x = 0.2;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    // Turns the node about the y axis by the same number as it moves it along the x axis, so both must always be equal
    const startGroup = (value: number) => {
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
        const group = new AnimationGroup("group", scene);
        group.addTargetedAnimation(turn, node);
        group.addTargetedAnimation(move, node);
        return group.start(true);
    };

    const animate = (groups: AnimationGroup[], weights: number[]) => {
        groups.forEach((group, index) => group.setWeightForAllAnimatables(weights[index]));
        scene.animate();
        const { y, w } = node.rotationQuaternion!;
        return { angle: 2 * Math.atan2(y, w), x: node.position.x };
    };

    it.each([
        { weights: [0, 0, 1], expected: 1 },
        { weights: [0, 0, 0, 1], expected: 1.2 },
        { weights: [0, 0, 1, 1], expected: 1.1 },
    ])("mixes rotations when the first weights reach 0 in the same frame: $weights", ({ weights, expected }) => {
        const groups = [0.1, 0.5, 1, 1.2].slice(0, weights.length).map(startGroup);
        animate(
            groups,
            weights.map(() => 1 / weights.length)
        );

        const { angle, x } = animate(groups, weights);

        expect(x).toBeCloseTo(expected);
        expect(angle).toBeCloseTo(expected);
    });
});
