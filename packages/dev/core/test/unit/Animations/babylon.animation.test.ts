import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Engine } from "core/Engines/engine";
import { PerformanceConfigurator } from "core/Engines/performanceConfigurator";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";
import { Animation } from "core/Animations/animation";
import { AnimationKeyInterpolation } from "core/Animations/animationKey";
import { Color3, Color4 } from "core/Maths/math.color";
import { Matrix, Quaternion, Vector2, Vector3 } from "core/Maths/math.vector";
import { Size } from "core/Maths/math.size";
import "core/Animations/animatable";
import "core/Helpers/sceneHelpers";

/**
 * Describes the test suite.
 */
describe("Babylon Animation", function () {
    let subject: Engine;

    /**
     * Create a new engine subject before each test.
     */
    beforeEach(function () {
        subject = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });

        // Avoid creating normals in PBR materials.
        subject.getCaps().standardDerivatives = true;
    });

    afterEach(function () {
        subject.dispose();
        PerformanceConfigurator.SetMatrixPrecision(false);
    });

    /**
     * Animation tests.
     */
    describe("#Animation", () => {
        it("one key", () => {
            const scene = new Scene(subject);
            const box = MeshBuilder.CreateBox("box", { size: 1 }, scene);
            scene.createDefaultCamera();
            const animation = new Animation("anim", "position.x", 1, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([{ frame: 0, value: 1 }]);
            box.animations.push(animation);
            scene.beginAnimation(box, 0, 0);
            scene.render();
            expect(box.position.x).toBe(1);
        });
    });

    describe("#serialize", () => {
        it("keeps the keys of a Vector2 animation", () => {
            const animation = new Animation("anim", "targetScreenOffset", 30, Animation.ANIMATIONTYPE_VECTOR2);
            animation.setKeys([
                { frame: 0, value: new Vector2(1, 2), outTangent: new Vector2(3, 4) },
                { frame: 30, value: new Vector2(5, 6), inTangent: new Vector2(7, 8), interpolation: AnimationKeyInterpolation.STEP },
            ]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));
            const keys = parsed.getKeys();

            expect(keys[0].value).toEqual(new Vector2(1, 2));
            expect(keys[0].outTangent).toEqual(new Vector2(3, 4));
            expect(keys[1].value).toEqual(new Vector2(5, 6));
            expect(keys[1].inTangent).toEqual(new Vector2(7, 8));
            expect(keys[1].interpolation).toBe(AnimationKeyInterpolation.STEP);
        });

        it.each([
            ["Float", Animation.ANIMATIONTYPE_FLOAT, 1, 2],
            ["Vector2", Animation.ANIMATIONTYPE_VECTOR2, new Vector2(1, 2), new Vector2(3, 4)],
            ["Vector3", Animation.ANIMATIONTYPE_VECTOR3, new Vector3(1, 2, 3), new Vector3(4, 5, 6)],
            ["Quaternion", Animation.ANIMATIONTYPE_QUATERNION, new Quaternion(1, 2, 3, 4), new Quaternion(5, 6, 7, 8)],
        ])("keeps the interpolation of a %s key that only has an outTangent", (_name, dataType, value, outTangent) => {
            const animation = new Animation("anim", "property", 30, dataType);
            animation.setKeys([{ frame: 0, value, outTangent, interpolation: AnimationKeyInterpolation.STEP }]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));
            const key = parsed.getKeys()[0];

            expect(key.inTangent).toBeUndefined();
            expect(key.outTangent).toEqual(outTangent);
            expect(key.interpolation).toBe(AnimationKeyInterpolation.STEP);
        });

        it("keeps the tangents and interpolation of a Quaternion animation", () => {
            const animation = new Animation("anim", "rotationQuaternion", 30, Animation.ANIMATIONTYPE_QUATERNION);
            animation.setKeys([
                { frame: 0, value: new Quaternion(0, 0, 0, 1), outTangent: new Quaternion(0, 0.1, 0, 0) },
                { frame: 30, value: new Quaternion(0, 1, 0, 0), inTangent: new Quaternion(0, 0, 0, 0), interpolation: AnimationKeyInterpolation.STEP },
                { frame: 60, value: new Quaternion(0, 0, 0, 1), inTangent: new Quaternion(0, 0, 0, 0.1), outTangent: new Quaternion(0.1, 0, 0, 0) },
            ]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));
            const keys = parsed.getKeys();

            expect(keys[0].inTangent).toBeUndefined();
            expect(keys[0].outTangent).toEqual(new Quaternion(0, 0.1, 0, 0));
            expect(keys[1].inTangent).toEqual(new Quaternion(0, 0, 0, 0));
            expect(keys[1].outTangent).toBeUndefined();
            expect(keys[1].interpolation).toBe(AnimationKeyInterpolation.STEP);
            expect(keys[2].inTangent).toEqual(new Quaternion(0, 0, 0, 0.1));
            expect(keys[2].outTangent).toEqual(new Quaternion(0.1, 0, 0, 0));
            for (const frame of [15, 45]) {
                expect(parsed.evaluate(frame).asArray()).toEqual(animation.evaluate(frame).asArray());
            }
        });

        it("still parses Quaternion keys with flat tangents", () => {
            const parsed = Animation.Parse({
                name: "anim",
                property: "rotationQuaternion",
                framePerSecond: 30,
                dataType: Animation.ANIMATIONTYPE_QUATERNION,
                loopBehavior: Animation.ANIMATIONLOOPMODE_CYCLE,
                keys: [
                    { frame: 0, values: [0, 0, 0, 1] },
                    { frame: 30, values: [0, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, AnimationKeyInterpolation.STEP] },
                    { frame: 60, values: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0] },
                ],
            });
            const keys = parsed.getKeys();

            expect(keys[0].inTangent).toBeUndefined();
            expect(keys[1].inTangent).toEqual(new Quaternion(1, 2, 3, 4));
            expect(keys[1].outTangent).toEqual(new Quaternion(5, 6, 7, 8));
            expect(keys[1].interpolation).toBe(AnimationKeyInterpolation.STEP);
            expect(keys[2].inTangent).toBeUndefined();
            expect(keys[2].outTangent).toBeUndefined();
        });

        it("keeps the keys of a Size animation", () => {
            const animation = new Animation("anim", "size", 30, Animation.ANIMATIONTYPE_SIZE);
            animation.setKeys([
                { frame: 0, value: new Size(1, 2) },
                { frame: 30, value: new Size(3, 4), interpolation: AnimationKeyInterpolation.STEP },
            ]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));
            const keys = parsed.getKeys();

            expect(keys[0].value).toEqual(new Size(1, 2));
            expect(keys[1].value).toEqual(new Size(3, 4));
            expect(keys[1].interpolation).toBe(AnimationKeyInterpolation.STEP);
        });

        it.each([
            ["Vector3", Animation.ANIMATIONTYPE_VECTOR3, new Vector3(1, 2, 3)],
            ["Quaternion", Animation.ANIMATIONTYPE_QUATERNION, new Quaternion(1, 2, 3, 4)],
            ["Matrix", Animation.ANIMATIONTYPE_MATRIX, Matrix.Translation(1, 2, 3)],
            ["Color3", Animation.ANIMATIONTYPE_COLOR3, new Color3(1, 2, 3)],
            ["Vector2", Animation.ANIMATIONTYPE_VECTOR2, new Vector2(1, 2)],
            ["Size", Animation.ANIMATIONTYPE_SIZE, new Size(1, 2)],
            ["Color4", Animation.ANIMATIONTYPE_COLOR4, new Color4(1, 2, 3, 4)],
        ])("saves the current value of a %s key defined by a function", (_name, dataType, value) => {
            const getValue = vi.fn(() => value);
            const animation = new Animation("anim", "property", 30, dataType);
            animation.setKeys([{ frame: 0, value: getValue }]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));

            expect(getValue).toHaveBeenCalledTimes(1);
            expect(parsed.getKeys()[0].value.equals(value)).toBe(true);
        });

        it("keeps the function of a Float key when the serialized object is parsed directly", () => {
            const getValue = vi.fn(() => 1);
            const animation = new Animation("anim", "property", 30, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([{ frame: 0, value: getValue }]);

            const parsed = Animation.Parse(animation.serialize());

            expect(getValue).not.toHaveBeenCalled();
            expect(parsed.getKeys()[0].value).toBe(getValue);
        });

        it("saves a Vector2 key defined by plain objects", () => {
            const animation = new Animation("anim", "property", 30, Animation.ANIMATIONTYPE_VECTOR2);
            animation.setKeys([{ frame: 0, value: { x: 1, y: 2 }, outTangent: { x: 3, y: 4 } }]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));

            expect(parsed.getKeys()[0].value).toEqual(new Vector2(1, 2));
            expect(parsed.getKeys()[0].outTangent).toEqual(new Vector2(3, 4));
        });

        it.each([
            ["outTangent", { outTangent: null }],
            ["inTangent", { inTangent: null }],
            ["inTangent and outTangent", { inTangent: null, outTangent: null }],
        ])("keeps the interpolation of a key with a null %s", (_name, tangents) => {
            const animation = new Animation("anim", "property", 30, Animation.ANIMATIONTYPE_VECTOR2);
            animation.setKeys([{ frame: 0, value: new Vector2(1, 2), interpolation: AnimationKeyInterpolation.STEP, ...tangents }]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));
            const key = parsed.getKeys()[0];

            expect(key.inTangent).toBeUndefined();
            expect(key.outTangent).toBeUndefined();
            expect(key.interpolation).toBe(AnimationKeyInterpolation.STEP);
        });

        it.each([
            ["Vector2", Animation.ANIMATIONTYPE_VECTOR2, new Vector2(1, 2)],
            ["Size", Animation.ANIMATIONTYPE_SIZE, new Size(1, 2)],
            ["Quaternion", Animation.ANIMATIONTYPE_QUATERNION, new Quaternion(1, 2, 3, 4)],
        ])("keeps the NONE interpolation of a %s key", (_name, dataType, value) => {
            const animation = new Animation("anim", "property", 30, dataType);
            animation.setKeys([{ frame: 0, value, interpolation: AnimationKeyInterpolation.NONE }]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));

            expect(parsed.getKeys()[0].interpolation).toBe(AnimationKeyInterpolation.NONE);
        });

        it.each([
            ["32-bit", false],
            ["high-precision", true],
        ])("keeps the interpolation of a %s Matrix key with a null outTangent", (_name, useHighPrecisionMatrix) => {
            PerformanceConfigurator.SetMatrixPrecision(useHighPrecisionMatrix);
            const value = Matrix.Translation(1, 2, 3);
            const animation = new Animation("anim", "property", 30, Animation.ANIMATIONTYPE_MATRIX);
            animation.setKeys([{ frame: 0, value, outTangent: null, interpolation: AnimationKeyInterpolation.STEP }]);

            const parsed = Animation.Parse(JSON.parse(JSON.stringify(animation.serialize())));
            const key = parsed.getKeys()[0];

            expect(key.value.equals(value)).toBe(true);
            expect(key.interpolation).toBe(AnimationKeyInterpolation.STEP);
            expect(value.asArray()).toHaveLength(16);
        });
    });
});
