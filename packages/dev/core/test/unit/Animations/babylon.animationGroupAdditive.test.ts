import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Animation, AnimationGroup } from "core/Animations";
import { NullEngine } from "core/Engines";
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
});
