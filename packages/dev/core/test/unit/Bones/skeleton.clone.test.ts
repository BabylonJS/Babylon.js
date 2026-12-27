import { Bone } from "core/Bones/bone";
import { BoneIKController } from "core/Bones/boneIKController";
import { Skeleton } from "core/Bones/skeleton";
import { NullEngine } from "core/Engines/nullEngine";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { TransformNode } from "core/Meshes/transformNode";
import { Logger } from "core/Misc/logger";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("Skeleton.clone", () => {
    let engine: NullEngine;
    let scene: Scene;
    let source: Skeleton;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        source = new Skeleton("arm", "arm", scene);
        const upperArm = new Bone("upperArm", source, null, Matrix.Identity());
        upperArm.length = 2;
        const forearm = new Bone("forearm", source, upperArm, Matrix.Translation(0, 2, 0));
        forearm.length = 1.5;
        forearm.metadata = { side: "left" };
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    it("keeps the length and the metadata of the bones", () => {
        const clone = source.clone("clone");

        expect(clone.bones.map((bone) => bone.length)).toEqual([2, 1.5]);
        expect(clone.bones[1].metadata).toEqual({ side: "left" });
    });

    it("keeps its own copy of the dimensions at rest", () => {
        source.dimensionsAtRest = new Vector3(1, 2, 3);

        const clone = source.clone("clone");

        expect(clone.dimensionsAtRest.asArray()).toEqual([1, 2, 3]);
        expect(clone.dimensionsAtRest).not.toBe(source.dimensionsAtRest);
    });

    it("leaves the dimensions at rest unset when the source has none", () => {
        expect(source.clone("clone").dimensionsAtRest).toBeUndefined();
    });

    it("can drive a leaf bone of the clone with a BoneIKController", () => {
        const logError = vi.spyOn(Logger, "Error").mockImplementation(() => {});
        const mesh = new TransformNode("mesh", scene);
        const target = new TransformNode("target", scene);
        target.position.set(1, 1, 0);
        const reach = (skeleton: Skeleton) => {
            const controller = new BoneIKController(mesh, skeleton.bones[1], { targetMesh: target });
            controller.update();
            return skeleton.bones.map((bone) => bone.getLocalMatrix().asArray().slice());
        };

        const clone = source.clone("clone");
        const atRest = clone.bones.map((bone) => bone.getLocalMatrix().asArray().slice());
        const moved = reach(clone);

        expect(logError).not.toHaveBeenCalled();
        expect(moved).not.toEqual(atRest);
        expect(moved).toEqual(reach(source));
    });
});
