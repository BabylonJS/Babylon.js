import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { Animation } from "core/Animations/animation";
import { type Skeleton } from "core/Bones/skeleton";
import { NullEngine } from "core/Engines/nullEngine";
import { Quaternion } from "core/Maths/math.vector";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";
import { ReadBvh } from "loaders/BVH/bvhLoader";
import { BVHExporter } from "serializers/BVH/bvhSerializer";

const FixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../fixtures/dataset-1_walk_normal_001.bvh");

/** Returns the values of the MOTION section, one array per frame. */
function GetMotion(bvh: string): number[][] {
    const lines = bvh.slice(bvh.indexOf("Frame Time")).trim().split("\n").slice(1);
    return lines.map((line) => line.trim().split(/\s+/).map(Number));
}

describe("BVHExporter", () => {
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

    /** Loads a BVH and names its animations so that the exporter finds them. */
    function load(bvh: string): Skeleton {
        const skeleton = ReadBvh(bvh, scene, null, { loopMode: Animation.ANIMATIONLOOPMODE_CYCLE });
        for (const bone of skeleton.bones) {
            for (const animation of bone.animations) {
                animation.name = "default";
            }
        }
        skeleton.createAnimationRange("default", 0, GetMotion(bvh).length - 1);
        return skeleton;
    }

    it("writes the same motion that was loaded", () => {
        // The channels of this file are in the order that the exporter uses
        const bvh = readFileSync(FixturePath, "utf-8");
        const expected = GetMotion(bvh);
        const actual = GetMotion(BVHExporter.Export(load(bvh), ["default"], 0.0333333));

        expect(actual.length).toBe(expected.length);
        let maxDifference = 0;
        for (let frame = 0; frame < expected.length; frame++) {
            expect(actual[frame].length).toBe(expected[frame].length);
            for (let i = 0; i < expected[frame].length; i++) {
                maxDifference = Math.max(maxDifference, Math.abs(actual[frame][i] - expected[frame][i]));
            }
        }
        expect(maxDifference).toBeLessThan(0.001);
    });

    it.each([
        [30, 40, 50],
        [-120, 25, 70],
        [35, 90, 20],
        [35, -90, 20],
    ])("keeps the orientation for Z %d, X %d, Y %d", (z, x, y) => {
        const bvh = `HIERARCHY
ROOT hips
{
    OFFSET 0 0 0
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site
    {
        OFFSET 0 1 0
    }
}
MOTION
Frames: 1
Frame Time: 0.033333
${z} ${x} ${y}
`;
        const exported = GetMotion(BVHExporter.Export(load(bvh), ["default"], 0.033333))[0].map(Tools.ToRadians);

        const expected = Quaternion.RotationYawPitchRoll(0, 0, Tools.ToRadians(z))
            .multiply(Quaternion.RotationYawPitchRoll(0, Tools.ToRadians(x), 0))
            .multiply(Quaternion.RotationYawPitchRoll(Tools.ToRadians(y), 0, 0));
        const actual = Quaternion.RotationYawPitchRoll(0, 0, exported[0])
            .multiply(Quaternion.RotationYawPitchRoll(0, exported[1], 0))
            .multiply(Quaternion.RotationYawPitchRoll(exported[2], 0, 0));

        expect(Math.abs(Quaternion.Dot(actual, expected))).toBeCloseTo(1, 5);
    });
});
