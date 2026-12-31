import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Animation } from "core/Animations/animation";
import { AnimationEvent } from "core/Animations/animationEvent";
import { AnimationGroup } from "core/Animations/animationGroup";
import { AnimationKeyInterpolation, type IAnimationKey } from "core/Animations/animationKey";
import { CubicEase, EasingFunction } from "core/Animations/easing";
import { NullEngine } from "core/Engines/nullEngine";
import { Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";

function CreateAnimation(): Animation {
    const animation = new Animation("move", "position.x", 30, Animation.ANIMATIONTYPE_FLOAT);
    animation.setKeys([
        { frame: 0, value: 0 },
        { frame: 10, value: 10 },
    ]);
    return animation;
}

function GetFramesAndValues(animation: Animation): number[][] {
    return animation.getKeys().map((key) => [key.frame, key.value]);
}

describe("Animation.clone", () => {
    it("keeps the easing function", () => {
        const animation = CreateAnimation();
        const easingFunction = new CubicEase();
        animation.setEasingFunction(easingFunction);

        const clone = animation.clone();

        expect(clone.getEasingFunction()).toBe(easingFunction);
        // Eased, the value at the middle of the range is 10 * 0.5^3 = 1.25, not the linear 5.
        expect(clone.evaluate(5)).toBeCloseTo(1.25);
        expect(clone.evaluate(5)).toBeCloseTo(animation.evaluate(5));
    });

    it("leaves the clone without an easing function when the source has none", () => {
        const clone = CreateAnimation().clone();

        expect(clone.getEasingFunction()).toBeNull();
        expect(clone.evaluate(5)).toBeCloseTo(5);
    });

    it("copies the events, so that they can be changed on the clone only", () => {
        const action = vi.fn();
        const animation = CreateAnimation();
        animation.addEvent(new AnimationEvent(5, action, true));

        const clone = animation.clone();

        expect(clone.getEvents()).toEqual(animation.getEvents());
        expect(clone.getEvents()[0]).not.toBe(animation.getEvents()[0]);

        clone.removeEvents(5);
        expect(clone.getEvents()).toHaveLength(0);
        expect(animation.getEvents()).toHaveLength(1);
    });

    describe("when the animation is cloned along with its owner", () => {
        let engine: NullEngine;
        let scene: Scene;
        let animation: Animation;
        let easingFunction: CubicEase;

        beforeEach(() => {
            engine = new NullEngine();
            scene = new Scene(engine);

            animation = CreateAnimation();
            easingFunction = new CubicEase();
            animation.setEasingFunction(easingFunction);
        });

        afterEach(() => {
            scene.dispose();
            engine.dispose();
        });

        function CreateGroup(): AnimationGroup {
            const group = new AnimationGroup("group", scene);
            group.addTargetedAnimation(animation, new TransformNode("node", scene));
            return group;
        }

        it("keeps the easing function in AnimationGroup.clone with cloneAnimations", () => {
            const clone = CreateGroup().clone("clone", undefined, true).targetedAnimations[0].animation;

            expect(clone).not.toBe(animation);
            expect(clone.getEasingFunction()).toBe(easingFunction);
        });

        it("keeps the range of the group in AnimationGroup.clone when it is shorter than the animations", () => {
            const group = CreateGroup();
            group.from = 2;
            group.to = 4;
            const target = new TransformNode("target", scene);

            const clone = group.clone("clone", () => target);

            expect([clone.from, clone.to]).toEqual([2, 4]);
            clone.start();
            scene._animate(0);
            scene._animate(1000);
            // It stops at frame 4, where the value is 10 * 0.4^3, not at the last key
            expect(target.position.x).toBeCloseTo(0.64);
        });

        it("keeps the range of the group in AnimationGroup.clone when it is longer than the animations", () => {
            const group = CreateGroup();
            group.from = -5;
            group.to = 20;

            const clone = group.clone("clone");

            expect([clone.from, clone.to]).toEqual([-5, 20]);
        });

        it("takes the range of the animations added to the clone of an empty group", () => {
            const clone = new AnimationGroup("empty", scene).clone("clone");

            clone.addTargetedAnimation(animation, new TransformNode("node", scene));

            expect([clone.from, clone.to]).toEqual([0, 10]);
        });

        it("keeps the easing function in AnimationGroup.ClipKeys", () => {
            const clipped = AnimationGroup.ClipKeys(CreateGroup(), 0, 1, "clipped").targetedAnimations[0].animation;

            expect(clipped).not.toBe(animation);
            expect(clipped.getEasingFunction()).toBe(easingFunction);
        });

        it.each<[string, (group: AnimationGroup) => AnimationGroup]>([
            ["AnimationGroup.ClipFrames", (group) => AnimationGroup.ClipFrames(group, 5, 9)],
            ["AnimationGroup.ClipKeys", (group) => AnimationGroup.ClipKeys(group, 1, 2)],
            [
                "AnimationGroup.MakeAnimationAdditive",
                (group) =>
                    AnimationGroup.MakeAnimationAdditive(group, { cloneOriginalAnimationGroup: true, cloneOriginalAnimation: true, clipKeys: true, fromFrame: 5, toFrame: 9 }),
            ],
        ])("moves the events along with the keys in %s", (_name, clip) => {
            animation.setKeys([0, 5, 9, 10].map((frame) => ({ frame, value: frame })));
            for (const frame of [2, 5, 7, 10]) {
                animation.addEvent(new AnimationEvent(frame, () => {}));
            }

            const clipped = clip(CreateGroup()).targetedAnimations[0].animation;

            expect(clipped.getKeys().map((key) => key.frame)).toEqual([0, 4]);
            expect(clipped.getEvents().map((event) => event.frame)).toEqual([0, 2]);
            expect(animation.getEvents().map((event) => event.frame)).toEqual([2, 5, 7, 10]);
        });

        it("keeps the easing function of a key in AnimationGroup.ClipKeys", () => {
            animation.getKeys()[0].easingFunction = { ease: (gradient) => gradient };

            const clipped = AnimationGroup.ClipKeys(CreateGroup(), 0, 1, "clipped").targetedAnimations[0].animation;

            // The key is linear, which takes precedence over the cubic easing of the animation (1.25).
            expect(clipped.evaluate(5)).toBeCloseTo(5);
            expect(clipped.evaluate(5)).toBeCloseTo(animation.evaluate(5));
        });

        it("keeps the easing function of a key for the rest of a segment split by AnimationGroup.ClipFrames", () => {
            animation.getKeys()[0].easingFunction = { ease: (gradient) => gradient };

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 5, 10, "clipped").targetedAnimations[0].animation;

            // The key is linear, which takes precedence over the cubic easing of the animation (5.625).
            expect(clipped.evaluate(2.5)).toBeCloseTo(7.5);
            expect(clipped.evaluate(2.5)).toBeCloseTo(animation.evaluate(7.5));
        });

        it.each([
            ["ease in", EasingFunction.EASINGMODE_EASEIN, false],
            ["ease in, animations not cloned", EasingFunction.EASINGMODE_EASEIN, true],
            ["ease in and out", EasingFunction.EASINGMODE_EASEINOUT, false],
        ])("keeps the values of the source at both bounds of AnimationGroup.ClipFrames (%s)", (_name, easingMode, dontCloneAnimations) => {
            easingFunction.setEasingMode(easingMode);
            // Both frames are in the same segment. With ease in, the values are 1.25 and 5.12.
            const startValue = animation.evaluate(5);
            const endValue = animation.evaluate(8);

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 5, 8, "clipped", dontCloneAnimations).targetedAnimations[0].animation;

            expect(clipped.evaluate(0)).toBeCloseTo(startValue);
            expect(clipped.evaluate(3)).toBeCloseTo(endValue);
        });

        it("keeps the values of the source at both bounds of AnimationGroup.ClipFrames when only the key has an easing function", () => {
            animation.setEasingFunction(null);
            animation.getKeys()[0].easingFunction = easingFunction;
            const startValue = animation.evaluate(5);
            const endValue = animation.evaluate(8);

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 5, 8, "clipped").targetedAnimations[0].animation;

            expect(clipped.evaluate(0)).toBeCloseTo(startValue);
            expect(clipped.evaluate(3)).toBeCloseTo(endValue);
        });

        it.each<[string, IAnimationKey[]]>([
            [
                "tangents",
                [
                    { frame: 0, value: 0, outTangent: 0 },
                    { frame: 10, value: 10, inTangent: 0 },
                ],
            ],
            [
                "STEP interpolation",
                [
                    { frame: 0, value: 1, interpolation: AnimationKeyInterpolation.STEP },
                    { frame: 10, value: 10 },
                ],
            ],
        ])("keeps the values of the source at both bounds of AnimationGroup.ClipFrames without easing (%s)", (_name, keys) => {
            animation.setEasingFunction(null);
            animation.setKeys(keys);
            const startValue = animation.evaluate(5);
            const endValue = animation.evaluate(8);

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 5, 8, "clipped").targetedAnimations[0].animation;

            expect(clipped.evaluate(0)).toBeCloseTo(startValue);
            expect(clipped.evaluate(3)).toBeCloseTo(endValue);
        });

        it("creates the end key of AnimationGroup.ClipFrames when the segment split at the start is 0 there", () => {
            animation.setEasingFunction(null);
            animation.setKeys([
                { frame: 0, value: -15, easingFunction },
                { frame: 8, value: 49 },
            ]);

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 4, 6, "clipped").targetedAnimations[0].animation;

            // Between the new start key and the last key, the value at the end is -7 + 56 * 0.5^3 = 0.
            expect(GetFramesAndValues(clipped)).toEqual([
                [0, -7],
                [2, 12],
            ]);
        });

        it.each([
            ["start", 5, 8, [0, 0], [3, 6]],
            ["end", 2, 5, [0, -6], [3, 0]],
        ])("creates the %s key of AnimationGroup.ClipFrames when its value is 0", (_name, start, end, startKey, endKey) => {
            animation.setEasingFunction(null);
            animation.setKeys([
                { frame: 0, value: -10 },
                { frame: 10, value: 10 },
            ]);

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), start, end, "clipped").targetedAnimations[0].animation;

            expect(GetFramesAndValues(clipped)).toEqual([startKey, endKey]);
        });

        it("creates a single key in AnimationGroup.ClipFrames when both bounds are the same frame", () => {
            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 5, 5, "clipped").targetedAnimations[0].animation;

            expect(GetFramesAndValues(clipped)).toEqual([[0, 1.25]]);
        });

        it.each([
            ["on a key", 10, 2],
            ["after the last key", 30, 3],
        ])("doesn't call the value function of a key in AnimationGroup.ClipFrames when the end is %s", (_name, end, keyCount) => {
            const getValue = vi.fn(() => 20);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 10, value: 10 },
                { frame: 20, value: getValue },
            ]);

            const clipped = AnimationGroup.ClipFrames(CreateGroup(), 0, end, "clipped").targetedAnimations[0].animation;

            expect(getValue).not.toHaveBeenCalled();
            expect(clipped.getKeys()).toHaveLength(keyCount);
        });

        it("keeps the easing function in Mesh.clone", () => {
            const mesh = new Mesh("mesh", scene);
            mesh.animations.push(animation);

            const clone = mesh.clone("clone").animations[0];

            expect(clone).not.toBe(animation);
            expect(clone.getEasingFunction()).toBe(easingFunction);
        });
    });
});
