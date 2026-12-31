import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "core/Animations/animatable";
import { Animation } from "core/Animations/animation";
import { AnimationGroup } from "core/Animations/animationGroup";
import { AssetContainer } from "core/assetContainer";
import { Bone } from "core/Bones/bone";
import { Skeleton } from "core/Bones/skeleton";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PointLight } from "core/Lights/pointLight";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Color3 } from "core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
import { Logger } from "core/Misc/logger";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { Scene } from "core/scene";

type Track = [property: string, type: number, from: any, to: any];

describe("AssetContainer.mergeAnimationsTo", () => {
    let engine: NullEngine;
    let scene: Scene;
    let clipScene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        clipScene = new Scene(engine);
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        engine.dispose();
    });

    const vector3 = (property: string, to: number): Track => [property, Animation.ANIMATIONTYPE_VECTOR3, new Vector3(1, 1, 1), new Vector3(to, to, to)];
    const float = (property: string, to: number): Track => [property, Animation.ANIMATIONTYPE_FLOAT, 0, to];

    // Moves the objects with an animation group into a container and merges its animations into the main scene
    function mergeClip(tracks: [target: any, track: Track][], targetConverter?: (target: any) => any): AnimationGroup {
        const group = new AnimationGroup("clip", clipScene);
        for (const [target, [property, type, from, to]] of tracks) {
            const animation = new Animation(property, property, 60, type);
            animation.setKeys([
                { frame: 0, value: from },
                { frame: 60, value: to },
            ]);
            target.animations = target.animations || [];
            target.animations.push(animation);
            group.addTargetedAnimation(animation, target);
        }
        const container = new AssetContainer(clipScene);
        container.moveAllFromScene();

        const [mergedGroup] = container.mergeAnimationsTo(scene, [], targetConverter);
        container.dispose();
        return mergedGroup;
    }

    function goToEnd(group: AnimationGroup) {
        group.start();
        group.goToFrame(60);
    }

    function createMorphedBox(name: string, targetNames: string[], boxScene: Scene): MorphTarget[] {
        const box = CreateBox(name, {}, boxScene);
        box.morphTargetManager = new MorphTargetManager(boxScene);
        const targets = targetNames.map((targetName) => MorphTarget.FromMesh(box, targetName, 0));
        for (const target of targets) {
            box.morphTargetManager.addTarget(target);
        }
        return targets;
    }

    it("moves the meshes, not only the transform nodes", () => {
        const door = new Mesh("door", scene);
        const hinge = new TransformNode("hinge", scene);

        const doorInClip = new Mesh("door", clipScene);
        const group = mergeClip([
            [doorInClip, vector3("position", 3)],
            [doorInClip, ["rotationQuaternion", Animation.ANIMATIONTYPE_QUATERNION, Quaternion.Identity(), new Quaternion(1, 0, 0, 0)]],
            [new TransformNode("hinge", clipScene), vector3("position", 5)],
        ]);
        goToEnd(group);

        expect(door.position.x).toBe(3);
        expect(door.rotationQuaternion?.x).toBe(1);
        expect(hinge.position.x).toBe(5);
    });

    it("moves the mesh with the animation of a clip that has no geometry", () => {
        const door = new Mesh("door", scene);

        goToEnd(mergeClip([[new TransformNode("door", clipScene), vector3("position", 3)]]));

        expect(door.position.x).toBe(3);
    });

    it("animates the morph targets of the mesh that has the same name", () => {
        const face = createMorphedBox("face", ["smile", "blink"], scene);
        const eyelashes = createMorphedBox("eyelashes", ["blink"], scene);

        const faceInClip = createMorphedBox("face", ["smile", "blink"], clipScene);
        const eyelashesInClip = createMorphedBox("eyelashes", ["blink"], clipScene);
        const group = mergeClip([
            [faceInClip[1], float("influence", 0.25)],
            [eyelashesInClip[0], float("influence", 0.75)],
        ]);

        expect(group.targetedAnimations.map((targetedAnimation) => targetedAnimation.target)).toEqual([face[1], eyelashes[0]]);
        goToEnd(group);
        expect([...face, ...eyelashes].map((target) => target.influence)).toEqual([0, 0.25, 0.75]);
    });

    it("animates a morph target of another mesh when no mesh has the same name", () => {
        const [blink] = createMorphedBox("head", ["blink"], scene);

        const group = mergeClip([[createMorphedBox("face", ["blink"], clipScene)[0], float("influence", 1)]]);

        expect(group.targetedAnimations[0].target).toBe(blink);
    });

    it("animates objects of the same type when objects of several types have the same name", () => {
        const create = (s: Scene) => {
            // The glTF loader creates a transform node for the node and a camera or a light for its data
            const names = ["camera", "sun", "head", "hips"];
            const nodes = names.map((name) => new TransformNode(name, s));
            const meshes = ["head", "body", "hips"].map((name) => new Mesh(name, s));
            return {
                nodes,
                meshes,
                camera: new FreeCamera("camera", Vector3.Zero(), s),
                sun: new PointLight("sun", Vector3.Zero(), s),
                body: new StandardMaterial("body", s),
                hips: new Bone("hips", new Skeleton("skeleton", "skeleton", s), null, Matrix.Identity()),
            };
        };
        const expected = create(scene);

        const clip = create(clipScene);
        const group = mergeClip([
            [clip.camera, float("fov", 1)],
            [clip.sun, float("intensity", 1)],
            [clip.body, ["diffuseColor", Animation.ANIMATIONTYPE_COLOR3, Color3.Black(), Color3.White()]],
            [clip.nodes[2], vector3("scaling", 2)],
            [clip.hips, ["_matrix", Animation.ANIMATIONTYPE_MATRIX, Matrix.Identity(), Matrix.Translation(1, 0, 0)]],
        ]);

        const targets = [expected.camera, expected.sun, expected.body, expected.nodes[2], expected.hips];
        expect(group.targetedAnimations.map((targetedAnimation) => targets.indexOf(targetedAnimation.target))).toEqual([0, 1, 2, 3, 4]);
    });

    it.each(["position", "scaling"])("animates the %s of the mesh when a transform node has the same name", (property) => {
        // For example a pivot that the application adds to the model
        const pivot = new TransformNode("door", scene);
        const door = new Mesh("door", scene);
        door.parent = pivot;

        const group = mergeClip([[new Mesh("door", clipScene), vector3(property, 3)]]);

        expect(group.targetedAnimations[0].target).toBe(door);
    });

    it("plays the animations that have a target when others have none", () => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const arm = new TransformNode("arm", scene);

        const group = mergeClip([
            [new TransformNode("sword", clipScene), vector3("position", 2)],
            [new TransformNode("arm", clipScene), vector3("position", 3)],
            [new TransformNode("shield", clipScene), vector3("position", 4)],
        ]);
        goToEnd(group);

        expect(arm.position.x).toBe(3);
        expect(group.targetedAnimations.length).toBe(1);
        expect(warn).toHaveBeenCalledOnce();
        expect(warn.mock.calls[0][0]).toContain("sword, shield");
    });

    it.each([null, undefined])("leaves out the targets for which the converter returns %s", (missing) => {
        const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        const arm = new TransformNode("arm", scene);

        const group = mergeClip(
            [
                [new TransformNode("finger", clipScene), vector3("position", 2)],
                [new TransformNode("hand", clipScene), vector3("position", 3)],
            ],
            (target) => (target.name === "hand" ? arm : missing)
        );
        goToEnd(group);

        expect(arm.position.x).toBe(3);
        expect(warn).not.toHaveBeenCalled();
    });
});
