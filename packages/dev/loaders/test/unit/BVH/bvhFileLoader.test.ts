import { NullEngine } from "core/Engines";
import { type Skeleton } from "core/Bones/skeleton";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { Scene } from "core/scene";
import { BVHFileLoader } from "loaders/BVH";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const Bvh = `HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Spine
  {
    OFFSET 0 5 0
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
      OFFSET 0 2 0
    }
  }
}
MOTION
Frames: 2
Frame Time: 0.04
0 1 0 0 0 0 0 0 0
0 2 0 0 0 90 0 0 0
`;

describe("BVHFileLoader", () => {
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

    const expectWalk = (skeleton: Skeleton) => {
        expect(skeleton.bones.map((bone) => bone.name)).toEqual(["Hips", "Spine", "ENDSITE"]);
        expect(skeleton.bones[1].getParent()).toBe(skeleton.bones[0]);
        expect(skeleton.bones[1].getPosition().asArray()).toEqual([0, 5, 0]);

        const [position, rotation] = skeleton.bones[0].animations;
        expect(position.framePerSecond).toBeCloseTo(25);
        expect(position.getKeys().map(({ frame, value }) => [frame, value])).toEqual([
            [0, new Vector3(0, 1, 0)],
            [1, new Vector3(0, 2, 0)],
        ]);
        const quarterTurn = Quaternion.RotationAxis(Vector3.Up(), Math.PI / 2);
        expect(Math.abs(Quaternion.Dot(rotation.getKeys()[1].value, quarterTurn))).toBeCloseTo(1);
    };

    it.each([
        { name: "Unix line endings", text: Bvh },
        { name: "Windows line endings", text: Bvh.replace(/\n/g, "\r\n") },
        { name: "spaces after the header", text: Bvh.replace("HIERARCHY", "HIERARCHY  ") },
    ])("loads a file with $name", async ({ text }) => {
        const loader = new BVHFileLoader();
        expect(loader.canDirectLoad(text)).toBe(true);

        const result = await loader.importMeshAsync(null, scene, text);
        expect(result.skeletons.length).toBe(1);
        expectWalk(result.skeletons[0]);

        const container = await loader.loadAssetContainerAsync(scene, text);
        expect(container.skeletons.length).toBe(1);
        expectWalk(container.skeletons[0]);
    });

    it("rejects a text without the BVH header", async () => {
        const loader = new BVHFileLoader();
        expect(loader.canDirectLoad("MOTION\r\nHIERARCHY")).toBe(false);
        await expect(loader.importMeshAsync(null, scene, "MOTION\r\nHIERARCHY")).rejects.toBe("BVH loader expects HIERARCHY header.");
    });
});
