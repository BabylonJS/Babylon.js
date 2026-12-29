import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Animation, AnimationEvent, AnimationGroup } from "core/Animations";
import { NullEngine } from "core/Engines";
import { Vector3 } from "core/Maths";
import { TransformNode } from "core/Meshes";
import { Scene } from "core/scene";

describe("AnimationGroup.MakeAnimationAdditive", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("applies clonedName to the cloned AnimationGroup in the positional overload", () => {
        const node = new TransformNode("node", scene);
        const anim = new Animation("anim", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
        anim.setKeys([
            { frame: 0, value: 0 },
            { frame: 10, value: 1 },
        ]);

        const group = new AnimationGroup("walk", scene);
        group.addTargetedAnimation(anim, node);

        const cloned = AnimationGroup.MakeAnimationAdditive(group, 0, undefined, true, "walk_additive");

        expect(cloned).not.toBe(group);
        expect(cloned.name).toBe("walk_additive");
        expect(group.name).toBe("walk");
        expect(cloned.isAdditive).toBe(true);
    });

    it("fires the events of the source animations on the clone", () => {
        const anim = new Animation("anim", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
        anim.setKeys([
            { frame: 0, value: 0 },
            { frame: 60, value: 1 },
        ]);
        const frames: number[] = [];
        anim.addEvent(new AnimationEvent(30, (frame) => frames.push(frame)));
        const group = new AnimationGroup("walk", scene);
        group.addTargetedAnimation(anim, new TransformNode("node", scene));

        AnimationGroup.MakeAnimationAdditive(group, 0, undefined, true).start(false);
        scene._animate(0);
        expect(frames).toHaveLength(0);
        scene._animate(1000);
        expect(frames).toHaveLength(1);
    });

    it.each([
        ["the positional overload", (group: AnimationGroup) => AnimationGroup.MakeAnimationAdditive(group, 0, undefined, true)],
        ["the options", (group: AnimationGroup) => AnimationGroup.MakeAnimationAdditive(group, { cloneOriginalAnimationGroup: true, cloneOriginalAnimation: true })],
    ])("converts the keys of the clone and leaves the source as it was with %s", (_, makeAdditive) => {
        const node = new TransformNode("node", scene);
        const anim = new Animation("anim", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        anim.setKeys([
            { frame: 0, value: new Vector3(1, 2, 3) },
            { frame: 10, value: new Vector3(4, 4, 4) },
        ]);
        const group = new AnimationGroup("walk", scene);
        group.addTargetedAnimation(anim, node);

        const cloned = makeAdditive(group);

        const getValues = (animationGroup: AnimationGroup) => animationGroup.targetedAnimations[0].animation.getKeys().map((key) => key.value.asArray());
        expect(getValues(cloned)).toEqual([
            [0, 0, 0],
            [3, 2, 1],
        ]);
        expect(getValues(group)).toEqual([
            [1, 2, 3],
            [4, 4, 4],
        ]);
    });

    it("converts only the keys of the range in a cloned animation", () => {
        const anim = new Animation("anim", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
        anim.setKeys([
            { frame: 0, value: 1 },
            { frame: 10, value: 2 },
            { frame: 20, value: 4 },
        ]);

        const cloned = Animation.MakeAnimationAdditive(anim, { referenceFrame: 10, fromFrame: 10, toFrame: 20, cloneOriginalAnimation: true });

        expect(cloned.getKeys().map((key) => key.value)).toEqual([1, 0, 2]);
        expect(anim.getKeys().map((key) => key.value)).toEqual([1, 2, 4]);
    });
});
