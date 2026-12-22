import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Animation } from "core/Animations/animation";
import { AnimationGroup } from "core/Animations/animationGroup";
import { CubicEase } from "core/Animations/easing";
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

        it("keeps the easing function in AnimationGroup.ClipKeys", () => {
            const clipped = AnimationGroup.ClipKeys(CreateGroup(), 0, 1, "clipped").targetedAnimations[0].animation;

            expect(clipped).not.toBe(animation);
            expect(clipped.getEasingFunction()).toBe(easingFunction);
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

        it("keeps the easing function in Mesh.clone", () => {
            const mesh = new Mesh("mesh", scene);
            mesh.animations.push(animation);

            const clone = mesh.clone("clone").animations[0];

            expect(clone).not.toBe(animation);
            expect(clone.getEasingFunction()).toBe(easingFunction);
        });
    });
});
