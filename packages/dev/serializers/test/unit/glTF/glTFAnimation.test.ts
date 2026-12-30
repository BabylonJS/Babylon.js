import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Animation } from "core/Animations/animation";
import { AnimationGroup } from "core/Animations/animationGroup";
import { OptimizeAnimations } from "core/Animations/animation.optimizations";
import "core/Animations/animatable";
import { AnimationKeyInterpolation } from "core/Animations/animationKey";
import { ImportMeshAsync } from "core/Loading/sceneLoader";
import { CubicEase, PowerEase, QuadraticEase } from "core/Animations/easing";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { TransformNode } from "core/Meshes/transformNode";
import { Logger } from "core/Misc/logger";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { type Scene } from "core/scene";
import { AnimationChannelTargetPath, type IAccessor, type IAnimationChannelTarget, type IAnimationSampler } from "babylonjs-gltf2interface";
import { GLTF2Export } from "serializers/glTF/2.0";
import { _GLTFAnimation } from "serializers/glTF/2.0/glTFAnimation";
import { GLTFExporter } from "serializers/glTF/2.0/glTFExporter";
import {
    CreateTestScene,
    CreateTriangleGltf,
    ExportGltfAsync,
    ExportGltfWithBinaryAsync,
    ImportGltfAsync,
    ReadAccessor,
    RoundTripGltfWithBinaryAsync,
    ToDataUri,
    type GltfJson,
} from "./glTFTestUtils";

/** A triangle whose node is animated with translation (STEP) and scale (LINEAR) channels. */
function createAnimatedGltf(): GltfJson {
    const gltf = CreateTriangleGltf();
    const times = new Float32Array([0, 0.5, 1]);
    const translations = new Float32Array([0, 0, 0, 1, 0, 0, 1, 2, 0]);
    const scales = new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3]);
    const base = 80;
    gltf.buffers[0].uri = ToDataUri(
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        new Uint16Array([0, 1, 2, 0]),
        times,
        translations,
        scales
    );
    gltf.buffers[0].byteLength = base + times.byteLength + translations.byteLength + scales.byteLength;
    gltf.bufferViews.push(
        { buffer: 0, byteOffset: base, byteLength: 12 },
        { buffer: 0, byteOffset: base + 12, byteLength: 36 },
        { buffer: 0, byteOffset: base + 48, byteLength: 36 }
    );
    gltf.accessors.push(
        { bufferView: 3, componentType: 5126, count: 3, type: "SCALAR" as IAccessor["type"], min: [0], max: [1] },
        { bufferView: 4, componentType: 5126, count: 3, type: "VEC3" as IAccessor["type"] },
        { bufferView: 5, componentType: 5126, count: 3, type: "VEC3" as IAccessor["type"] }
    );
    gltf.animations = [
        {
            name: "move",
            samplers: [
                { input: 3, output: 4, interpolation: "STEP" as IAnimationSampler["interpolation"] },
                { input: 3, output: 5, interpolation: "LINEAR" as IAnimationSampler["interpolation"] },
            ],
            channels: [
                { sampler: 0, target: { node: 0, path: "translation" as IAnimationChannelTarget["path"] } },
                { sampler: 1, target: { node: 0, path: "scale" as IAnimationChannelTarget["path"] } },
            ],
        },
    ];
    return gltf;
}

describe("glTF Exporter - animations", () => {
    it.each(["gltf", "glb"])("raises the loop event of a reversed group read back from .%s only when it loops", async (extension) => {
        const { scene, dispose } = CreateTestScene();
        await ImportGltfAsync(scene, createAnimatedGltf());
        let source: string | Uint8Array;
        if (extension === "glb") {
            const { files } = await GLTF2Export.GLBAsync(scene, "test", { exportWithoutWaitingForScene: true });
            source = new Uint8Array(await (files["test.glb"] as Blob).arrayBuffer());
        } else {
            const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);
            gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
            source = `data:${JSON.stringify(gltf)}`;
        }
        dispose();

        const loaded = CreateTestScene();
        await ImportMeshAsync(source, loaded.scene, { pluginExtension: `.${extension}` });
        const [group] = loaded.scene.animationGroups;
        const play = (jump: boolean) => {
            const loopSteps: number[] = [];
            let step = 0;
            const observer = group.onAnimationGroupLoopObservable.add(() => loopSteps.push(step));
            group.stop();
            group.start(true, -1);
            if (jump) {
                group.goToFrame(group.from);
            }
            for (; step < 15; step++) {
                loaded.scene._animate(100);
            }
            group.onAnimationGroupLoopObservable.remove(observer);
            return loopSteps;
        };
        expect(group.to).toBe(60);
        expect(play(false)).toEqual([10]);
        expect(play(true)).toEqual([0, 10]);
        loaded.dispose();
    });

    let testScene: ReturnType<typeof CreateTestScene>;

    beforeEach(() => {
        testScene = CreateTestScene();
    });

    afterEach(() => {
        testScene.dispose();
    });

    it("round trips animation channels, interpolation modes and keyframe times", async () => {
        const { gltf, bin } = await RoundTripGltfWithBinaryAsync(testScene.scene, createAnimatedGltf());

        const animations = gltf.animations;
        if (!animations) {
            throw new Error("Expected exported animations");
        }
        expect(animations).toHaveLength(1);
        const animation = animations[0];
        if (!animation) {
            throw new Error("Expected an exported animation");
        }
        expect(animation.name).toBe("move");
        const interpolationByPath = Object.fromEntries(animation.channels.map((channel) => [channel.target.path, animation.samplers[channel.sampler].interpolation]));
        expect(interpolationByPath).toEqual({ translation: "STEP", scale: "LINEAR" });
        for (const channel of animation.channels) {
            const nodeIndex = channel.target.node;
            if (nodeIndex === undefined) {
                throw new Error("Expected animation channels to target nodes");
            }
            expect(gltf.nodes[nodeIndex].name).toBe("triangle");
            const sampler = animation.samplers[channel.sampler];
            expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 0.5, 1]);
            expect(ReadAccessor(gltf, bin, sampler.output)).toEqual(channel.target.path === "translation" ? [0, 0, 0, 1, 0, 0, 1, 2, 0] : [1, 1, 1, 2, 2, 2, 3, 3, 3]);
        }
    });

    it.each([
        { label: "animation-wide", sampleInterval: undefined, expectedTimes: Array.from({ length: 61 }, (_, i) => i / 60) },
        { label: "per-keyframe", sampleInterval: 0.3, expectedTimes: [0, 0.3, 0.6, 0.9, 1] },
    ])("bakes $label easing into the exported translation curve", async ({ sampleInterval, expectedTimes }) => {
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("move", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        const easing = new QuadraticEase();
        animation.setKeys([
            { frame: 0, value: Vector3.Zero(), easingFunction: sampleInterval === undefined ? undefined : easing },
            { frame: 60, value: Vector3.One() },
        ]);
        if (sampleInterval === undefined) {
            animation.setEasingFunction(easing);
            node.animations.push(animation);
        } else {
            const group = new AnimationGroup("group", testScene.scene);
            group.addTargetedAnimation(animation, node);
        }

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: sampleInterval });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }

        expect(sampler.interpolation).toBe("LINEAR");
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual(expectedTimes.map(Math.fround));
        const expectedValues = expectedTimes.flatMap((time) => {
            const value = Math.fround(time * time);
            return [-value, value, value];
        });
        expect(ReadAccessor(gltf, bin, sampler.output)).toEqual(expectedValues);
    });

    it("bakes an optimized eased follower independently of the playback position", async () => {
        testScene.scene.useRightHandedSystem = true;
        const leader = new TransformNode("leader", testScene.scene);
        const follower = new TransformNode("follower", testScene.scene);
        const leaderAnimation = new Animation("lead", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        const followerAnimation = new Animation("follow", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        leaderAnimation.setKeys([0, 30, 60].map((frame) => ({ frame, value: new Vector3(frame, 0, 0) })));
        followerAnimation.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 30, value: new Vector3(10, 0, 0), easingFunction: new CubicEase() },
            { frame: 60, value: new Vector3(20, 0, 0) },
        ]);
        followerAnimation.setEasingFunction(new QuadraticEase());
        followerAnimation.vector3InterpolateFunction = (start, end, gradient) => Vector3.Lerp(start, end, gradient * gradient);
        const group = new AnimationGroup("optimized", testScene.scene);
        group.addTargetedAnimation(leaderAnimation, leader);
        group.addTargetedAnimation(followerAnimation, follower);
        group.start();
        OptimizeAnimations(testScene.scene, { mergeRuntimeAnimations: true, mergeKeyFrames: true });

        for (const playbackFrame of [15, 45]) {
            group.goToFrame(playbackFrame);
            const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.25 });
            const exported = gltf.animations?.[0];
            const channel = exported?.channels.find(({ target }) => target.node !== undefined && gltf.nodes[target.node].name === "follower");
            if (!exported || !channel) {
                throw new Error("Expected an exported follower channel");
            }
            const sampler = exported.samplers[channel.sampler];
            expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 0.25, 0.5, 0.75, 1]);
            expect(ReadAccessor(gltf, bin, sampler.output).filter((_, index) => index % 3 === 0)).toEqual([0, 0.625, 10, 10.15625, 20]);
        }
    });

    it("holds a step until the next eased segment starts", async () => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("move", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            { frame: 0, value: Vector3.Zero(), interpolation: AnimationKeyInterpolation.STEP },
            { frame: 60, value: new Vector3(10, 0, 0), easingFunction: new QuadraticEase() },
            { frame: 120, value: new Vector3(20, 0, 0) },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }
        expect(sampler.interpolation).toBe("LINEAR");
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 1 - 2 ** -24, 1, 1.5, 2]);
        expect(ReadAccessor(gltf, bin, sampler.output).filter((_, index) => index % 3 === 0)).toEqual([0, 0, 10, 12.5, 20]);

        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(testScene.scene, gltf);
        const [loaded] = testScene.scene.animationGroups[0].targetedAnimations;
        const fps = loaded.animation.framePerSecond;
        expect(loaded.animation.evaluate(0.75 * fps)).toEqual(Vector3.Zero());
        expect(loaded.animation.evaluate(fps)).toEqual(new Vector3(10, 0, 0));
        expect(loaded.animation.evaluate(1.25 * fps)).toEqual(new Vector3(11.25, 0, 0));
    });

    it.each([
        {
            label: "discontinuous",
            easing: new PowerEase(0),
            times: [0, 1 - 2 ** -24, 1, 1.5, 2],
            values: [0, Math.fround(10 * (1 - 2 ** -24)), 20, 20, 20],
            boundary: 20,
        },
        { label: "continuous", easing: new QuadraticEase(), times: [0, 1, 1.5, 2], values: [0, 10, 12.5, 20], boundary: 10 },
    ])("preserves the preceding linear span before $label easing", async ({ easing, times, values, boundary }) => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("move", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 60, value: new Vector3(10, 0, 0), easingFunction: easing },
            { frame: 120, value: new Vector3(20, 0, 0) },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual(times);
        expect(ReadAccessor(gltf, bin, sampler.output).filter((_, index) => index % 3 === 0)).toEqual(values);

        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(testScene.scene, gltf);
        const [loaded] = testScene.scene.animationGroups[0].targetedAnimations;
        const fps = loaded.animation.framePerSecond;
        expect(loaded.animation.evaluate(0.5 * fps).x).toBeCloseTo(5, 6);
        expect(loaded.animation.evaluate(fps).x).toBe(boundary);
    });

    it.each(["position", "position.x"])("preserves a small float32 %s jump after a linear hold", async (property) => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const scalar = property === "position.x";
        const animation = new Animation("move", property, 60, scalar ? Animation.ANIMATIONTYPE_FLOAT : Animation.ANIMATIONTYPE_VECTOR3);
        const positionValue = (x: number) => (scalar ? x : new Vector3(x, 0, 0));
        animation.setKeys([
            { frame: 0, value: positionValue(0) },
            { frame: 60, value: positionValue(0), easingFunction: new PowerEase(0) },
            { frame: 120, value: positionValue(5e-8) },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(testScene.scene, gltf);
        const { animation: loaded } = testScene.scene.animationGroups[0].targetedAnimations[0];
        const fps = loaded.framePerSecond;
        expect(loaded.evaluate(0.75 * fps).x).toBe(0);
        expect(loaded.evaluate(fps).x).toBe(Math.fround(5e-8));
    });

    it("writes unit quaternions for eased rotation without normalizing authored keys in place", async () => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("rotate", "rotationQuaternion", 60, Animation.ANIMATIONTYPE_QUATERNION);
        const start = new Quaternion(0, 0, 0, 2);
        const end = new Quaternion(0, 0, 2, 0);
        animation.setKeys([
            { frame: 0, value: start, easingFunction: new QuadraticEase() },
            { frame: 60, value: end },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }
        const values = ReadAccessor(gltf, bin, sampler.output);
        expect(values).toHaveLength(12);
        expect(values.slice(0, 4)).toEqual([0, 0, 0, 1]);
        expect(Math.hypot(...values.slice(4, 8))).toBeCloseTo(1, 6);
        expect(values.slice(8)).toEqual([0, 0, 1, 0]);
        expect(start.w).toBe(2);
        expect(end.z).toBe(2);
    });

    it.each(["position", "scaling"])("preserves the endpoints of a long linear %s span after easing", async (property) => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("move", property, 60, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            { frame: 0, value: Vector3.One(), easingFunction: new QuadraticEase() },
            { frame: 60, value: Vector3.One().scale(2) },
            { frame: 36000, value: Vector3.One().scale(3) },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene);
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([...Array.from({ length: 61 }, (_, i) => Math.fround(i / 60)), 600]);
        expect(ReadAccessor(gltf, bin, sampler.output).slice(-6)).toEqual([2, 2, 2, 3, 3, 3]);
    });

    it("keeps a long uneased quaternion span on its authored endpoints", async () => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        node.rotationQuaternion = Quaternion.Identity();
        const animation = new Animation("rotate", "rotationQuaternion", 60, Animation.ANIMATIONTYPE_QUATERNION);
        const middle = Quaternion.RotationAxis(Vector3.Up(), Math.PI / 4);
        const end = Quaternion.RotationAxis(Vector3.Up(), Math.PI / 2);
        animation.setKeys([
            { frame: 0, value: Quaternion.Identity(), easingFunction: new QuadraticEase() },
            { frame: 60, value: middle },
            { frame: 1080060, value: end },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene);
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported rotation sampler");
        }
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([...Array.from({ length: 61 }, (_, i) => Math.fround(i / 60)), 18001]);
        expect(ReadAccessor(gltf, bin, sampler.output).slice(-8)).toEqual([...middle.asArray(), ...end.asArray()].map(Math.fround));
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(testScene.scene, gltf);
        const { animation: loaded } = testScene.scene.animationGroups[0].targetedAnimations[0];
        const midpoint = loaded.evaluate(9001 * loaded.framePerSecond) as Quaternion;
        expect(midpoint.isApprox(Quaternion.Slerp(middle, end, 0.5), 1e-6)).toBe(true);
    });

    it.each(["after", "before"])("keeps a stable nearly orthogonal span within the endpoint-only budget %s continuous easing", (placement) => {
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("rotate", "rotationQuaternion", 1, Animation.ANIMATIONTYPE_QUATERNION);
        const halfTurn = new Quaternion(0, 0, 1, 5e-7).normalize();
        const ease = new QuadraticEase();
        const easingFollows = placement === "before";
        animation.setKeys([
            { frame: 0, value: Quaternion.Identity(), easingFunction: easingFollows ? undefined : ease },
            { frame: 1, value: easingFollows ? halfTurn : Quaternion.Identity(), easingFunction: easingFollows ? ease : undefined },
            { frame: 2, value: easingFollows ? Quaternion.Identity() : halfTurn },
        ]);

        const context = { sampleInterval: 1, remainingSamples: easingFollows ? 4 : 3 };
        const data = _GLTFAnimation._CreateNodeAnimation(node, animation, AnimationChannelTargetPath.ROTATION, true, context, false);
        expect(data?.inputs).toEqual([0, 1, 2]);
        expect(data?.outputs[1]).toEqual((easingFollows ? halfTurn : Quaternion.Identity()).asArray());
        expect(context.remainingSamples).toBe(0);
    });

    it.each([
        { label: "regular interval", animationSampleRate: 0.5, startTime: 1, endTime: 2, interiorTime: 1.5 },
        { label: "coarse interval", animationSampleRate: 2, startTime: 1, endTime: 2, interiorTime: 1.5 },
        { label: "handedness conversion", animationSampleRate: 2, startTime: 1, endTime: 2, interiorTime: 1.5, convertToRightHanded: true },
        { label: "rounded midpoint", animationSampleRate: 2, startTime: 18000, endTime: 18000 + 9 * 2 ** -9, interiorTime: 18000 + 4 * 2 ** -9 },
    ])("preserves a nearly orthogonal quaternion arc after float32 packing ($label)", async ({ animationSampleRate, startTime, endTime, interiorTime, convertToRightHanded }) => {
        testScene.scene.useRightHandedSystem = !convertToRightHanded;
        const node = new TransformNode("animated", testScene.scene);
        node.rotationQuaternion = Quaternion.Identity();
        const animation = new Animation("rotate", "rotationQuaternion", 1, Animation.ANIMATIONTYPE_QUATERNION);
        const start = new Quaternion(0, 0, 0.6, 0.8);
        const end = new Quaternion(0, 0, -0.800000001, 0.6).normalize().scale(convertToRightHanded ? -1 : 1);
        animation.setKeys([
            { frame: startTime - 1, value: Quaternion.Identity(), easingFunction: new QuadraticEase() },
            { frame: startTime, value: start },
            { frame: endTime, value: end },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported rotation sampler");
        }
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        testScene.scene.useRightHandedSystem = true;
        await ImportGltfAsync(testScene.scene, gltf);
        const { animation: loaded } = testScene.scene.animationGroups[0].targetedAnimations[0];
        const value = loaded.evaluate(interiorTime * loaded.framePerSecond) as Quaternion;
        const gradient = (interiorTime - startTime) / (endTime - startTime);
        const expected = Quaternion.Slerp(start, end, gradient);
        if (convertToRightHanded) {
            expected.z *= -1;
        }
        expect(value.isApprox(expected, 1e-6)).toBe(true);
        expect(ReadAccessor(gltf, bin, sampler.input).slice(-3)).toEqual([startTime, interiorTime, endTime]);
    });

    it.each(["easing", "a timestamp collision"])("preserves the quaternion arc when %s replaces a sparse span's endpoint", async (boundary) => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        node.rotationQuaternion = Quaternion.Identity();
        const animation = new Animation("rotate", "rotationQuaternion", 1, Animation.ANIMATIONTYPE_QUATERNION);
        const start = Quaternion.Identity();
        const end = new Quaternion(0, 0, 1, 2.5e-8).normalize();
        const spanStart = boundary === "easing" ? 0 : 1;
        if (boundary === "easing") {
            animation.setKeys([
                { frame: 0, value: start },
                { frame: 1, value: end, easingFunction: new PowerEase(0) },
                { frame: 2, value: new Quaternion(0, 0, 1, -2.5e-8).normalize() },
            ]);
        } else {
            const earlier = new Quaternion(0, 0, -5e-8, 1).normalize();
            animation.setKeys([
                { frame: 0, value: earlier, easingFunction: new QuadraticEase() },
                { frame: 1 - 2 ** -26, value: earlier },
                { frame: 1, value: start },
                { frame: 2, value: end },
            ]);
        }
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(testScene.scene, gltf);
        const { animation: loaded } = testScene.scene.animationGroups[0].targetedAnimations[0];
        const midpoint = loaded.evaluate((spanStart + 0.5) * loaded.framePerSecond) as Quaternion;
        expect(midpoint.isApprox(Quaternion.Slerp(start, end, 0.5), 1e-6)).toBe(true);
    });

    it("preserves the left-handed rotation arc into a pre-jump sample", async () => {
        testScene.scene.useRightHandedSystem = false;
        const node = new TransformNode("animated", testScene.scene);
        node.rotationQuaternion = Quaternion.Identity();
        const animation = new Animation("rotate", "rotationQuaternion", 1, Animation.ANIMATIONTYPE_QUATERNION);
        const start = new Quaternion(-4, 0, 5, -1).normalize();
        const end = new Quaternion(6, -5, 5, 1).normalize().add(start.scale(1e-12)).normalize();
        // The jump rounds up to 1 second, and packing the sample just before it reverses the endpoint-only arc.
        const jumpFrame = 1 - 2 ** -25 + 2 ** -45;
        const postJump = Quaternion.Slerp(start, end, 0.5);
        animation.setKeys([
            { frame: 0, value: start },
            { frame: jumpFrame, value: end, easingFunction: new PowerEase(0) },
            { frame: 2, value: postJump },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        testScene.scene.useRightHandedSystem = true;
        await ImportGltfAsync(testScene.scene, gltf);
        const { animation: loaded } = testScene.scene.animationGroups[0].targetedAnimations[0];
        for (const time of [0.5, 0.99]) {
            const expected = Quaternion.Slerp(start, end, time / jumpFrame);
            expected.y *= -1;
            expected.z *= -1;
            const rotation = loaded.evaluate(time * loaded.framePerSecond) as Quaternion;
            expect(rotation.isApprox(expected, 1e-6)).toBe(true);
        }
    });

    it.each([false, true])("round trips a quaternion hold before discontinuous easing (custom interpolation: %s)", async (custom) => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        node.rotationQuaternion = Quaternion.Identity();
        const animation = new Animation("rotate", "rotationQuaternion", 60, Animation.ANIMATIONTYPE_QUATERNION);
        const end = Quaternion.RotationAxis(Vector3.Up(), Math.PI / 2);
        animation.setKeys([
            { frame: 0, value: Quaternion.Identity() },
            { frame: 60, value: Quaternion.Identity(), easingFunction: new PowerEase(0) },
            { frame: 120, value: end },
        ]);
        if (custom) {
            const scratchRotation = Quaternion.Identity();
            animation.quaternionInterpolateFunction = (start, end, amount) => Quaternion.SlerpToRef(start, end, amount, scratchRotation);
        }
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.5 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported rotation sampler");
        }
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(testScene.scene, gltf);
        const { animation: loaded } = testScene.scene.animationGroups[0].targetedAnimations[0];
        const fps = loaded.framePerSecond;
        expect((loaded.evaluate(0.75 * fps) as Quaternion).isApprox(Quaternion.Identity(), 1e-6)).toBe(true);
        expect((loaded.evaluate(fps) as Quaternion).isApprox(end, 1e-6)).toBe(true);
        const times = ReadAccessor(gltf, bin, sampler.input);
        expect(times).toEqual(custom ? [0, 0.5, 1 - 2 ** -24, 1, 1.5, 2] : [0, 1 - 2 ** -24, 1, 1.5, 2]);
    });

    it.each([1e-10, 1 / 600_000])("rejects an oversized eased bake at interval %s before evaluating any samples", async (animationSampleRate) => {
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("move", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        const ease = vi.fn(() => {
            throw new Error("The exporter began sampling before rejecting the interval");
        });
        animation.setEasingFunction({ ease });
        animation.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 60, value: Vector3.One() },
            { frame: 120, value: Vector3.One().scale(2) },
        ]);
        node.animations.push(animation);

        await expect(ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate })).rejects.toThrow(/Increase animationSampleRate/);
        expect(ease).not.toHaveBeenCalled();
    });

    it.each(["GLTFAsync", "GLBAsync"] as const)("%s disposes exporter extensions when an eased bake exceeds the budget", async (exportMethod) => {
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("move", "position", 60, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            { frame: 0, value: Vector3.Zero(), easingFunction: new QuadraticEase() },
            { frame: 60, value: Vector3.One() },
        ]);
        node.animations.push(animation);
        const dispose = vi.fn();
        const cleanupError = new Error("Extension cleanup failed");
        const originalLogError = Logger.Error;
        const originalOnNewCacheEntry = Logger.OnNewCacheEntry;
        const logError = vi.spyOn(Logger, "Error").mockImplementation(() => {});
        const name = "TEST_animation_bake_cleanup";
        const cleanupMessage = `glTF exporter: the ${name} extension failed to dispose: ${cleanupError.message}`;
        GLTFExporter.RegisterExtension(name, () => ({ name, enabled: true, required: false, wasUsed: false, dispose }));
        try {
            const exportAt = (animationSampleRate: number) => GLTF2Export[exportMethod](testScene.scene, "animation", { animationSampleRate, exportWithoutWaitingForScene: true });
            await expect(exportAt(1e-10)).rejects.toThrow(/sample budget.*Increase animationSampleRate/);
            expect(dispose).toHaveBeenCalledTimes(1);

            dispose.mockImplementation(() => {
                throw cleanupError;
            });
            await expect(exportAt(1e-10)).rejects.toThrow(/sample budget.*Increase animationSampleRate/);
            expect(dispose).toHaveBeenCalledTimes(2);
            expect(logError).toHaveBeenCalledWith(cleanupMessage);

            const logCallback = vi.fn(() => {
                throw new Error("Application log callback failed");
            });
            Logger.OnNewCacheEntry = logCallback;
            logError.mockImplementation(originalLogError);
            await expect(exportAt(1e-10)).rejects.toThrow(/sample budget.*Increase animationSampleRate/);
            expect(logCallback).toHaveBeenCalledWith(expect.stringContaining(cleanupMessage));
            expect(dispose).toHaveBeenCalledTimes(3);
            Logger.OnNewCacheEntry = originalOnNewCacheEntry;

            logError.mockClear();
            await expect(exportAt(0.5)).rejects.toBe(cleanupError);
            expect(dispose).toHaveBeenCalledTimes(4);
            expect(logError).toHaveBeenCalledWith(cleanupMessage);
        } finally {
            GLTFExporter.UnregisterExtension(name);
            Logger.OnNewCacheEntry = originalOnNewCacheEntry;
            logError.mockRestore();
        }
    });

    it.each([
        { interval: undefined, times: Array.from({ length: 61 }, (_, i) => i / 60) },
        { interval: 0.3, times: [0, 0.3, 0.6, 0.9, 1] },
        { interval: Number.MAX_VALUE, times: [0, 1] },
        ...[0, -1, NaN, Infinity].map((interval) => ({ interval, times: Array.from({ length: 61 }, (_, i) => i / 60) })),
    ])("bakes Euler rotation into quaternions with animationSampleRate=$interval", async ({ interval, times }) => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const endRotation = new Vector3(1, 2, 0);
        const animation = new Animation("rotate", "rotation", 30, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 30, value: endRotation },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: interval });
        const exportedAnimation = gltf.animations?.[0];
        if (!exportedAnimation) {
            throw new Error("Expected an exported animation");
        }
        const channel = exportedAnimation.channels[0];
        const sampler = exportedAnimation.samplers[channel.sampler];
        const inputs = ReadAccessor(gltf, bin, sampler.input);
        const outputs = ReadAccessor(gltf, bin, sampler.output);

        expect(channel.target.path).toBe("rotation");
        expect(inputs).toEqual(times.map(Math.fround));
        expect(outputs).toHaveLength(inputs.length * 4);
        const intermediateIndex = Math.floor(times.length / 2);
        const expectedRotation = Quaternion.FromEulerVector(endRotation.scale(times[intermediateIndex])).asArray().map(Math.fround);
        expect(outputs.slice(intermediateIndex * 4, (intermediateIndex + 1) * 4)).toEqual(expectedRotation);
    });

    it("rejects excessive bake work before evaluating the curve", async () => {
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("rotate", "rotation", 30, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            {
                frame: 0,
                value: () => {
                    throw new Error("The curve must not be sampled");
                },
            },
            { frame: 1800, value: Vector3.One() },
        ]);
        node.animations.push(animation);

        await expect(ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.000001 })).rejects.toThrow(/sample budget.*shouldExportAnimation/);
    });

    it("samples optimized Euler tracks independently of the playback cursor", async () => {
        const scene = testScene.scene;
        scene.useRightHandedSystem = true;
        const driverNode = new TransformNode("driver", scene);
        const dependentNode = new TransformNode("dependent", scene);
        const driver = new Animation("driver", "position", 30, Animation.ANIMATIONTYPE_VECTOR3);
        driver.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 15, value: Vector3.One() },
            { frame: 30, value: Vector3.One() },
        ]);
        const dependent = new Animation("dependent", "rotation", 30, Animation.ANIMATIONTYPE_VECTOR3);
        dependent.vector3InterpolateFunction = (start, end, gradient) => Vector3.Lerp(start, end, gradient * gradient);
        dependent.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 15, value: new Vector3(1, 2, 0), outTangent: new Vector3(0.1, 0, 0) },
            { frame: 30, value: new Vector3(2, 3, 0), inTangent: Vector3.Zero() },
        ]);
        scene.beginDirectAnimation(driverNode, [driver], 0, 30);
        scene.beginDirectAnimation(dependentNode, [dependent], 0, 30);
        OptimizeAnimations(scene, { mergeRuntimeAnimations: true, mergeKeyFrames: true });
        driver.evaluate(20);
        dependentNode.animations.push(dependent);
        const dependentPlaybackKey = dependent._key;

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.25 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 0.25, 0.5, 0.75, 1]);
        const outputs = ReadAccessor(gltf, bin, sampler.output);
        expect(outputs.slice(4, 8)).toEqual(Quaternion.FromEulerAngles(0.25, 0.5, 0).asArray().map(Math.fround));
        expect(outputs.slice(12, 16)).toEqual(Quaternion.FromEulerAngles(1.6875, 2.5, 0).asArray().map(Math.fround));
        expect(driver._key).toBe(1);
        expect(dependent._key).toBe(dependentPlaybackKey);
    });

    it.each([
        { handedness: "left", useRightHandedSystem: false },
        { handedness: "right", useRightHandedSystem: true },
    ])("keeps the curves between spline keys of a $handedness-handed scene", async ({ useRightHandedSystem }) => {
        const { scene } = testScene;
        scene.useRightHandedSystem = useRightHandedSystem;
        const node = CreateBox("animated", {}, scene);
        const group = new AnimationGroup("group", scene);

        const move = new Animation("move", "position", 30, Animation.ANIMATIONTYPE_VECTOR3);
        move.setKeys([
            { frame: 0, value: Vector3.Zero(), inTangent: Vector3.Zero(), outTangent: new Vector3(0.2, 0.3, 0) },
            { frame: 30, value: new Vector3(1, 0, 0), inTangent: new Vector3(0, 0.3, 0.1), outTangent: Vector3.Zero() },
        ]);
        group.addTargetedAnimation(move, node);

        // Two thirds of a turn between keys, at a constant speed. The scalar part changes its sign on the way.
        const spin = new Animation("spin", "rotationQuaternion", 30, Animation.ANIMATIONTYPE_QUATERNION);
        const speed = (Math.PI * 4) / 3 / 10;
        spin.setKeys(
            [0, 10, 20, 30].map((frame) => {
                const halfAngle = (frame * speed) / 2;
                const tangent = new Quaternion(0, Math.cos(halfAngle), 0, -Math.sin(halfAngle)).scale(speed / 2);
                return { frame, value: new Quaternion(0, Math.sin(halfAngle), 0, Math.cos(halfAngle)), inTangent: tangent, outTangent: tangent };
            })
        );
        group.addTargetedAnimation(spin, node);

        const stretch = new Animation("stretch", "scaling.y", 30, Animation.ANIMATIONTYPE_FLOAT);
        stretch.setKeys([
            { frame: 0, value: 1, inTangent: 0, outTangent: 0 },
            { frame: 30, value: 2, inTangent: 0.2, outTangent: 0 },
        ]);
        group.addTargetedAnimation(stretch, node);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);
        expect(gltf.animations![0].samplers.map((sampler) => sampler.interpolation)).toEqual(["CUBICSPLINE", "CUBICSPLINE", "CUBICSPLINE"]);

        const getCorner = (animatedScene: Scene, time: number, x: number) => {
            const animationGroup = animatedScene.animationGroups[0];
            animationGroup.start();
            animationGroup.pause();
            animationGroup.goToFrame(time * animationGroup.targetedAnimations[0].animation.framePerSecond);
            return Vector3.TransformCoordinates(new Vector3(x, 2, 3), animatedScene.getNodeByName("animated")!.computeWorldMatrix(true));
        };
        const imported = CreateTestScene();
        try {
            imported.scene.useRightHandedSystem = useRightHandedSystem;
            gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
            await ImportGltfAsync(imported.scene, gltf);
            for (const time of [0, 0.1, 0.25, 0.4, 0.5, 0.75, 0.9, 1]) {
                const expected = getCorner(scene, time, 1);
                // The exporter mirrors the geometry of a left-handed scene.
                const actual = getCorner(imported.scene, time, useRightHandedSystem ? 1 : -1);
                expect(Vector3.Distance(actual, expected), `at ${time} s`).toBeLessThan(1e-4);
            }
        } finally {
            imported.dispose();
        }
    });

    it.each([
        {
            label: "linear, as the second key has no in-tangent",
            keys: [
                { frame: 0, value: 0, outTangent: 0 },
                { frame: 30, value: 3 },
            ],
            interpolation: "LINEAR",
            inputs: [0, 1],
        },
        {
            label: "stepped, whatever the tangents are",
            keys: [
                { frame: 0, value: 1, inTangent: 0, outTangent: 0, interpolation: AnimationKeyInterpolation.STEP },
                { frame: 30, value: 3, inTangent: 0, outTangent: 0 },
            ],
            interpolation: "STEP",
            inputs: [0, 1],
        },
        {
            label: "stepped, then linear",
            keys: [
                { frame: 0, value: 1, interpolation: AnimationKeyInterpolation.STEP },
                { frame: 15, value: 3 },
                { frame: 30, value: 2 },
            ],
            interpolation: "LINEAR",
            inputs: [0, 0.5 - 2 ** -25, 0.5, 1],
        },
        {
            label: "a spline, then linear and stepped",
            keys: [
                { frame: 0, value: 0, outTangent: 0.4 },
                { frame: 15, value: 1, inTangent: -0.2 },
                { frame: 45, value: 3, interpolation: AnimationKeyInterpolation.STEP },
                { frame: 60, value: 2 },
            ],
            interpolation: "LINEAR",
            inputs: [0, 0.125, 0.25, 0.375, 0.5, 1.5, 2 - 2 ** -23, 2],
        },
    ])("exports the segments of a track as they are played: $label", async ({ keys, interpolation, inputs }) => {
        const { scene } = testScene;
        scene.useRightHandedSystem = true;
        const animation = new Animation("move", "position.x", 30, Animation.ANIMATIONTYPE_FLOAT);
        animation.setKeys(keys);
        new AnimationGroup("group", scene).addTargetedAnimation(animation, new TransformNode("animated", scene));

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.125 });

        const sampler = gltf.animations![0].samplers[0];
        expect(sampler.interpolation).toBe(interpolation);
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual(inputs);

        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(scene, gltf);
        const { animation: loaded } = scene.animationGroups[1].targetedAnimations[0];
        // 0.125 s are 3.75 frames: the samples of the spline and points inside of the other segments
        for (let frame = 0; frame < keys[keys.length - 1].frame; frame += 3.75) {
            expect(loaded.evaluate((frame / 30) * loaded.framePerSecond).x, `at frame ${frame}`).toBeCloseTo(animation.evaluate(frame), 5);
        }
    });

    it.each([
        { label: "linear track", tangent: undefined, base: Quaternion.Identity() },
        { label: "spline track with flat tangents", tangent: 0, base: new Quaternion(0.5, 0.5, 0.5, 0.5) },
        { label: "spline track over a quaternion that is not normalized", tangent: 0.05, base: new Quaternion(0.6, 0, 0, 1) },
    ])("exports one unit quaternion per key for a single component: $label", async ({ tangent, base }) => {
        const { scene } = testScene;
        scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", scene);
        node.rotationQuaternion = base.clone();
        const animation = new Animation("turn", "rotationQuaternion.x", 30, Animation.ANIMATIONTYPE_FLOAT);
        animation.setKeys([
            { frame: 0, value: -0.5, inTangent: tangent, outTangent: tangent },
            { frame: 30, value: 1, inTangent: tangent, outTangent: tangent },
        ]);
        new AnimationGroup("group", scene).addTargetedAnimation(animation, node);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.1 });

        const sampler = gltf.animations![0].samplers[0];
        expect(sampler.interpolation).toBe("LINEAR");
        expect(gltf.accessors[sampler.output].count).toBe(gltf.accessors[sampler.input].count);

        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(scene, gltf);
        const { animation: loaded } = scene.animationGroups[1].targetedAnimations[0];
        for (let frame = 0; frame <= 30; frame += 3) {
            const expected = new Quaternion(animation.evaluate(frame), base.y, base.z, base.w).normalize();
            expect(Math.abs(Quaternion.Dot(loaded.evaluate((frame / 30) * loaded.framePerSecond), expected)), `at frame ${frame}`).toBeCloseTo(1, 6);
        }
    });

    it.each([
        { source: "group", interpolation: "CUBICSPLINE" },
        { source: "group", interpolation: "STEP" },
        { source: "target", interpolation: "CUBICSPLINE" },
        { source: "target", interpolation: "STEP" },
    ])("keeps the $interpolation interpolation of a morph target from the $source next to one that is not animated", async ({ source, interpolation }) => {
        const { scene } = testScene;
        const mesh = CreateBox("morphed", {}, scene);
        const targets = new MorphTargetManager(scene);
        mesh.morphTargetManager = targets;
        for (const name of ["still", "animated"]) {
            const target = new MorphTarget(name, 0, scene);
            target.setPositions(mesh.getVerticesData("position")!);
            targets.addTarget(target);
        }
        const animation = new Animation("weight", "influence", 30, Animation.ANIMATIONTYPE_FLOAT);
        animation.setKeys(
            interpolation === "STEP"
                ? [
                      { frame: 0, value: 0.25, interpolation: AnimationKeyInterpolation.STEP },
                      { frame: 30, value: 0.5 },
                  ]
                : [
                      { frame: 0, value: 0.25, outTangent: 0 },
                      { frame: 30, value: 0.5, inTangent: 0.25 },
                  ]
        );
        if (source === "group") {
            new AnimationGroup("weights", scene).addTargetedAnimation(animation, targets.getTarget(1));
        } else {
            targets.getTarget(1).animations.push(animation);
        }

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

        const sampler = gltf.animations![0].samplers[0];
        expect(sampler.interpolation).toBe(interpolation);
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 1]);
        expect(ReadAccessor(gltf, bin, sampler.output)).toEqual(interpolation === "STEP" ? [0, 0.25, 0, 0.5] : [0, 0, 0, 0.25, 0, 0, 0, 7.5, 0, 0.5, 0, 0]);
    });

    it("writes the spline tangents and weights of several morph targets in the glTF order", async () => {
        const { scene } = testScene;
        const mesh = CreateBox("morphed", {}, scene);
        const targets = new MorphTargetManager(scene);
        mesh.morphTargetManager = targets;
        const group = new AnimationGroup("weights", scene);
        const keys = [
            [
                { frame: 0, value: 0.25, inTangent: 0, outTangent: 0 },
                { frame: 30, value: 0.5, inTangent: 0.25, outTangent: 0.5 },
            ],
            [
                { frame: 0, value: 0.75, inTangent: 1, outTangent: 2 },
                { frame: 30, value: 1, inTangent: 3, outTangent: 4 },
            ],
        ];
        for (const targetKeys of keys) {
            const target = new MorphTarget("target", 0, scene);
            target.setPositions(mesh.getVerticesData("position")!);
            targets.addTarget(target);
            const animation = new Animation("weight", "influence", 30, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys(targetKeys);
            group.addTargetedAnimation(animation, target);
        }

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

        const sampler = gltf.animations![0].samplers[0];
        expect(sampler.interpolation).toBe("CUBICSPLINE");
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 1]);
        // For each keyframe the in-tangents, the values and the out-tangents of both targets, with tangents per second
        expect(ReadAccessor(gltf, bin, sampler.output)).toEqual([0, 30, 0.25, 0.75, 0, 60, 7.5, 90, 0.5, 1, 15, 120]);
    });

    // https://forum.babylonjs.com/t/the-function-call-is-missing-parameter-shouldexportanimation/55466
    it("exports only animation-group channels accepted by shouldExportAnimation", async () => {
        const node = new TransformNode("animated", testScene.scene);
        const kept = new Animation("kept", "position", 30, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CYCLE);
        kept.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 30, value: Vector3.One() },
        ]);
        const skipped = new Animation("skipped", "scaling", 30, Animation.ANIMATIONTYPE_VECTOR3, Animation.ANIMATIONLOOPMODE_CYCLE);
        skipped.setKeys([
            { frame: 0, value: Vector3.One() },
            { frame: 30, value: Vector3.One().scale(2) },
        ]);
        const group = new AnimationGroup("group", testScene.scene);
        group.addTargetedAnimation(kept, node);
        group.addTargetedAnimation(skipped, node);
        const visited: string[] = [];

        const gltf = await ExportGltfAsync(testScene.scene, {
            shouldExportAnimation: (animation) => {
                visited.push(animation.name);
                return animation === kept;
            },
        });

        const animations = gltf.animations;
        if (!animations) {
            throw new Error("Expected an exported animation group");
        }
        expect(visited).toEqual(["kept", "skipped"]);
        expect(animations).toHaveLength(1);
        expect(animations[0].channels).toHaveLength(1);
        expect(animations[0].channels[0].target.path).toBe("translation");
    });

    // https://forum.babylonjs.com/t/able-to-corrupt-gltf-file-by-adding-an-animation-that-rotates/36620
    it("exports Euler rotation animations with matching finite sampler counts", async () => {
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("rotate", "rotation.y", 30, Animation.ANIMATIONTYPE_FLOAT, Animation.ANIMATIONLOOPMODE_CYCLE);
        animation.setKeys([
            { frame: 0, value: 0 },
            { frame: 30, value: 0.4 },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene);
        const exportedAnimation = gltf.animations?.[0];
        if (!exportedAnimation) {
            throw new Error("Expected an exported animation");
        }
        const channel = exportedAnimation.channels[0];
        const sampler = exportedAnimation.samplers[channel.sampler];
        const inputs = ReadAccessor(gltf, bin, sampler.input);
        const outputs = ReadAccessor(gltf, bin, sampler.output);

        expect(channel.target.path).toBe("rotation");
        expect(outputs).toHaveLength(inputs.length * 4);
        expect(outputs.every(Number.isFinite)).toBe(true);
        for (let index = 0; index < outputs.length; index += 4) {
            expect(Math.hypot(...outputs.slice(index, index + 4))).toBeCloseTo(1);
        }
    });

    it("holds a stepped Euler rotation until the next key", async () => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("rotate", "rotation.y", 30, Animation.ANIMATIONTYPE_FLOAT);
        animation.setKeys([
            { frame: 0, value: 0, interpolation: AnimationKeyInterpolation.STEP },
            { frame: 30, value: Math.PI },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene);
        const sampler = gltf.animations![0].samplers[0];
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 1 - 2 ** -24, 1]);
        expect(ReadAccessor(gltf, bin, sampler.output).slice(0, 8)).toEqual([0, 0, 0, 1, 0, 0, 0, 1]);
    });

    it("preserves an Euler rotation hold before the first moving segment", async () => {
        testScene.scene.useRightHandedSystem = true;
        const node = new TransformNode("animated", testScene.scene);
        const animation = new Animation("rotate", "rotation", 30, Animation.ANIMATIONTYPE_VECTOR3);
        animation.setKeys([
            { frame: 0, value: Vector3.Zero() },
            { frame: 15, value: Vector3.Zero() },
            { frame: 30, value: Vector3.One() },
        ]);
        node.animations.push(animation);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene, { animationSampleRate: 0.25 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported animation sampler");
        }
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 0.25, 0.5, 0.75, 1]);
        expect(ReadAccessor(gltf, bin, sampler.output).slice(0, 12)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
    });

    describe("animations of single components of a property", () => {
        const createAnimation = (targetProperty: string, valuesByFrame: Record<number, number>, framePerSecond = 30, interpolation?: AnimationKeyInterpolation) => {
            const animation = new Animation(targetProperty, targetProperty, framePerSecond, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys(Object.entries(valuesByFrame).map(([frame, value]) => ({ frame: Number(frame), value, interpolation })));
            return animation;
        };
        const exportChannelsAsync = async (animations: Animation[], source = "an animation group", rotationQuaternion: Quaternion | null = null) => {
            const { scene } = testScene;
            scene.useRightHandedSystem = true;
            const node = new TransformNode("animated", scene);
            node.position.set(7, 8, 9);
            node.rotationQuaternion = rotationQuaternion?.clone() ?? null;
            if (source === "running animations") {
                node.animations.push(...animations);
                scene.beginAnimation(node, 0, 30);
            } else {
                const group = new AnimationGroup("group", scene);
                animations.forEach((animation) => group.addTargetedAnimation(animation, node));
            }

            const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.25 });
            expect(gltf.animations).toHaveLength(1);
            const { channels, samplers } = gltf.animations![0];
            return channels.map(({ target, sampler }) => ({
                path: target.path,
                interpolation: samplers[sampler].interpolation,
                input: ReadAccessor(gltf, bin, samplers[sampler].input),
                output: ReadAccessor(gltf, bin, samplers[sampler].output),
            }));
        };

        it.each(["an animation group", "running animations"])("merges linear tracks of %s with other keys and frame rates", async (source) => {
            const animations = [
                createAnimation("position.x", { 0: 0, 30: 4 }),
                createAnimation("scaling.y", { 0: 1, 30: 2 }),
                createAnimation("position.z", { 15: 1, 30: 2, 120: 5 }, 60),
            ];

            expect(await exportChannelsAsync(animations, source)).toEqual([
                { path: "translation", interpolation: "LINEAR", input: [0, 0.25, 0.5, 1, 2], output: [0, 8, 1, 1, 8, 1, 2, 8, 2, 4, 8, 3, 4, 8, 5] },
                { path: "scale", interpolation: "LINEAR", input: [0, 1], output: [1, 1, 1, 1, 2, 1] },
            ]);
        });

        it("keeps the keys of tracks that hold their values until the next key", async () => {
            const animations = [
                createAnimation("scaling.x", { 0: 1, 30: 2 }, 30, AnimationKeyInterpolation.STEP),
                createAnimation("scaling.y", { 0: 1, 30: 2, 60: 3 }, 60, AnimationKeyInterpolation.STEP),
            ];

            expect(await exportChannelsAsync(animations)).toEqual([{ path: "scale", interpolation: "STEP", input: [0, 0.5, 1], output: [1, 1, 1, 1, 2, 1, 2, 3, 1] }]);
        });

        it.each([
            { curve: "eased", input: [0, 0.25, 0.5, 0.75, 1], values: [0, 1, 4, 9, 16] },
            { curve: "spline", input: [0, 0.25, 0.5, 0.75, 1], values: [0, 9, 8, 3, 0] },
            // The third time is the last one before the value changes.
            { curve: "held", input: [0, 0.25, 0.5 - 2 ** -25, 0.5, 0.75, 1], values: [1, 1, 1, 2, 2, 2] },
            { curve: "held until the last key", input: [0, 0.25, 0.5, 0.75, 1 - 2 ** -24, 1], values: [1, 1, 1, 1, 1, 2] },
        ])("samples the curve of the $curve track merged with a linear one", async ({ curve, input, values }) => {
            const valuesByCurve: Record<string, Record<number, number>> = {
                eased: { 0: 0, 30: 16 },
                spline: { 0: 0, 30: 0 },
                held: { 0: 1, 15: 2, 30: 2 },
                "held until the last key": { 0: 1, 30: 2 },
            };
            const animation = createAnimation("scaling.x", valuesByCurve[curve]);
            const keys = animation.getKeys();
            if (curve === "eased") {
                animation.setEasingFunction(new QuadraticEase());
            } else if (curve === "spline") {
                keys[0].outTangent = 64 / 30;
                keys[1].inTangent = 0;
            } else {
                keys[0].interpolation = AnimationKeyInterpolation.STEP;
            }

            const channels = await exportChannelsAsync([animation, createAnimation("scaling.z", { 0: 0, 30: 1 })]);

            expect(channels).toHaveLength(1);
            expect(channels[0]).toMatchObject({ path: "scale", interpolation: "LINEAR" });
            const samples = input.map((time, index) => [time, values[index], 1, time]);
            const { input: times, output } = channels[0];
            expect(times).toHaveLength(input.length);
            times.forEach((time, index) => [time, ...output.slice(index * 3, index * 3 + 3)].forEach((value, i) => expect(value).toBeCloseTo(samples[index][i], 5)));
        });

        it.each(["an animation group", "running animations"])("merges the quaternion components of %s with the ones that are not animated", async (source) => {
            const base = new Quaternion(0, 0.5, 0, 1);
            const animations = [
                createAnimation("rotationQuaternion.x", { 0: 0, 30: 1 }),
                createAnimation("rotationQuaternion.w", { 0: 1, 30: 0.5, 60: -1 }, 60),
                createAnimation("rotationQuaternion.z", { 0: 0, 15: 1, 30: -1 }, 30, AnimationKeyInterpolation.STEP),
            ];

            const channels = await exportChannelsAsync(animations, source, base);

            expect(channels).toHaveLength(1);
            const { path, interpolation, input, output } = channels[0];
            expect(path).toBe("rotation");
            expect(interpolation).toBe("LINEAR");
            expect(input).toEqual([0, 0.25, 0.5 - 2 ** -25, 0.5, 0.75, 1 - 2 ** -24, 1]);
            input.forEach((time, index) => {
                const [x, w, z] = animations.map((animation) => animation.evaluate(time * animation.framePerSecond));
                const expected = new Quaternion(x, base.y, z, w).normalize().asArray();
                output.slice(index * 4, index * 4 + 4).forEach((value, component) => expect(value).toBeCloseTo(expected[component], 6));
            });
        });

        it.each(["an animation group", "running animations"])("keeps the keys of quaternion components of %s that hold their values", async (source) => {
            const animations = [
                createAnimation("rotationQuaternion.w", { 0: 1, 30: 0 }, 30, AnimationKeyInterpolation.STEP),
                createAnimation("rotationQuaternion.x", { 0: 0, 15: 1, 30: -1 }, 30, AnimationKeyInterpolation.STEP),
            ];

            const half = Math.fround(Math.SQRT1_2);
            expect(await exportChannelsAsync(animations, source, Quaternion.Identity())).toEqual([
                { path: "rotation", interpolation: "STEP", input: [0, 0.5, 1], output: [0, 0, 0, 1, half, 0, 0, half, -1, 0, 0, 0] },
            ]);
        });

        it("merges Euler angles before it converts them to quaternions", async () => {
            const channels = await exportChannelsAsync([createAnimation("rotation.x", { 0: 0, 30: 1 }), createAnimation("rotation.y", { 0: 0, 30: 2 })]);

            const times = [0, 0.25, 0.5, 0.75, 1];
            const output = times.flatMap((time) =>
                Quaternion.FromEulerAngles(time, time * 2, 0)
                    .asArray()
                    .map(Math.fround)
            );
            expect(channels).toEqual([{ path: "rotation", interpolation: "LINEAR", input: times, output }]);
        });
    });
});
