import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Animation } from "core/Animations/animation";
import { AnimationGroup } from "core/Animations/animationGroup";
import { AnimationKeyInterpolation } from "core/Animations/animationKey";
import { Bone } from "core/Bones/bone";
import { Skeleton } from "core/Bones/skeleton";
import { VertexBuffer } from "core/Buffers/buffer";
import { Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { TransformNode } from "core/Meshes/transformNode";
import { MorphTarget } from "core/Morph/morphTarget";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { Matrix } from "core/Maths/math.vector";
import {
    CreateTestScene,
    CreateTriangleGltf,
    ExportGltfWithBinaryAsync,
    ImportGltfAsync,
    ReadAccessor,
    RoundTripGltfWithBinaryAsync,
    ToDataUri,
    type GltfJson,
} from "./glTFTestUtils";
import { type IAccessor } from "babylonjs-gltf2interface";

const TrianglePositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
const TriangleNormals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
const TriangleIndices = new Uint16Array([0, 1, 2, 0]);

/** Appends extra binary data after the base triangle data and registers a view and accessor for each entry. */
function appendAccessors(gltf: GltfJson, entries: { data: ArrayBufferView; accessor: IAccessor }[]): void {
    const base = [TrianglePositions, TriangleNormals, TriangleIndices];
    let offset = 80;
    for (const { data, accessor } of entries) {
        gltf.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength });
        gltf.accessors.push({ bufferView: gltf.bufferViews.length - 1, ...accessor });
        offset += data.byteLength;
    }
    gltf.buffers[0].uri = ToDataUri(...base, ...entries.map((e) => e.data));
    gltf.buffers[0].byteLength = offset;
}

function expectValuesClose(actual: number[], expected: number[]): void {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index], 5));
}

function createSkinnedTriangle(scene: ReturnType<typeof CreateTestScene>["scene"]): {
    mesh: Mesh;
    rootNode: TransformNode;
    childNode: TransformNode;
} {
    const mesh = new Mesh("skinned", scene);
    mesh.setVerticesData(VertexBuffer.PositionKind, TrianglePositions);
    mesh.setVerticesData(VertexBuffer.NormalKind, TriangleNormals);
    mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, [0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0], false, 4);
    mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, new Float32Array([1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0]), false, 4);
    mesh.setIndices([0, 1, 2]);

    const skeleton = new Skeleton("skeleton", "skeleton", scene);
    const rootBone = new Bone("root", skeleton, null, Matrix.Identity(), null, Matrix.Identity(), 1);
    const childBone = new Bone("child", skeleton, rootBone, Matrix.Translation(0, 1, 0), null, Matrix.Translation(0, 1, 0), 0);
    const rootNode = new TransformNode("root", scene);
    const childNode = new TransformNode("child", scene);
    childNode.parent = rootNode;
    rootBone.linkTransformNode(rootNode);
    childBone.linkTransformNode(childNode);
    mesh.skeleton = skeleton;

    return { mesh, rootNode, childNode };
}

describe("glTF Exporter - skins and morph targets", () => {
    let testScene: ReturnType<typeof CreateTestScene>;

    beforeEach(() => {
        testScene = CreateTestScene();
    });

    afterEach(() => {
        testScene.dispose();
    });

    // https://forum.babylonjs.com/t/glbexporter-exports-bones-facing-opposite-direction-to-mesh/35330
    it.each([false, true])("round trips a parented skin with useRightHandedSystem=%s", async (useRightHandedSystem) => {
        testScene.scene.useRightHandedSystem = useRightHandedSystem;
        const source = CreateTriangleGltf();
        const joints = new Uint8Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
        const weights = new Float32Array([1, 0, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0]);
        const inverseBindMatrices = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]);
        appendAccessors(source, [
            { data: joints, accessor: { componentType: 5121, count: 3, type: "VEC4" as IAccessor["type"] } },
            { data: weights, accessor: { componentType: 5126, count: 3, type: "VEC4" as IAccessor["type"] } },
            { data: inverseBindMatrices, accessor: { componentType: 5126, count: 2, type: "MAT4" as IAccessor["type"] } },
        ]);
        source.meshes[0].primitives[0].attributes.JOINTS_0 = 3;
        source.meshes[0].primitives[0].attributes.WEIGHTS_0 = 4;
        source.nodes = [
            { name: "parent", translation: [1, 2, 3], children: [1] },
            { name: "skinned", mesh: 0, skin: 0 },
            { name: "root", children: [3] },
            { name: "tip", translation: [0, 1, 0] },
        ];
        source.scenes[0].nodes = [0, 2];
        source.skins = [{ name: "skin", joints: [2, 3], inverseBindMatrices: 5 }];

        const { gltf, bin } = await RoundTripGltfWithBinaryAsync(testScene.scene, source);

        const skins = gltf.skins;
        if (!skins || skins.length !== 1) {
            throw new Error("Expected one exported skin");
        }
        const skin = skins[0];
        if (!skin) {
            throw new Error("Expected an exported skin");
        }
        expect(skin.joints.map((i) => gltf.nodes[i].name)).toEqual(["root", "tip"]);
        if (skin.inverseBindMatrices === undefined) {
            throw new Error("Expected inverse bind matrices");
        }
        expect(gltf.accessors[skin.inverseBindMatrices]).toMatchObject({ count: 2, type: "MAT4", componentType: 5126 });
        // Only vertex attribute buffer views may define a byteStride
        const inverseBindMatrixBufferView = gltf.accessors[skin.inverseBindMatrices].bufferView;
        if (inverseBindMatrixBufferView === undefined) {
            throw new Error("Expected an inverse bind matrix buffer view");
        }
        expect(gltf.bufferViews[inverseBindMatrixBufferView].byteStride).toBeUndefined();
        expectValuesClose(ReadAccessor(gltf, bin, skin.inverseBindMatrices), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1]);
        const skinnedNode = gltf.nodes.find((n) => n.skin !== undefined);
        const parent = gltf.nodes.find((n) => n.name === "parent");
        if (!skinnedNode || !parent || !parent.children || skinnedNode.mesh === undefined) {
            throw new Error("Expected the parented skinned mesh");
        }
        expect(parent.translation).toEqual([1, 2, 3]);
        expect(parent.children.map((i) => gltf.nodes[i].name)).toEqual(["skinned"]);
        expect(skinnedNode.skin).toBe(0);
        const attributes = gltf.meshes[skinnedNode.mesh].primitives[0].attributes;
        expect(gltf.accessors[attributes.JOINTS_0]).toMatchObject({ count: 3, type: "VEC4" });
        expect(gltf.accessors[attributes.WEIGHTS_0]).toMatchObject({ count: 3, type: "VEC4" });
        expect(ReadAccessor(gltf, bin, attributes.JOINTS_0)).toEqual(Array.from(joints));
        expectValuesClose(ReadAccessor(gltf, bin, attributes.WEIGHTS_0), Array.from(weights));
    });

    // https://forum.babylonjs.com/t/gltf-export-bug-skinning-has-errors/13744
    it("orders skin joints by their shader indices", async () => {
        createSkinnedTriangle(testScene.scene);

        const { gltf, bin } = await ExportGltfWithBinaryAsync(testScene.scene);
        const skin = gltf.skins?.[0];
        if (!skin) {
            throw new Error("Expected an exported skin");
        }
        const meshNode = gltf.nodes.find((node) => node.skin !== undefined);
        if (!meshNode || meshNode.mesh === undefined) {
            throw new Error("Expected a skinned mesh node");
        }
        const jointsAccessor = gltf.meshes[meshNode.mesh].primitives[0].attributes.JOINTS_0;

        expect(skin.joints.map((index) => gltf.nodes[index].name)).toEqual(["child", "root"]);
        expect(ReadAccessor(gltf, bin, jointsAccessor)).toEqual([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]);
    });

    // https://forum.babylonjs.com/t/how-to-exclude-all-disabled-nodes-from-export/38780
    it("does not export skins whose linked bone nodes are excluded", async () => {
        const { rootNode, childNode } = createSkinnedTriangle(testScene.scene);

        const { gltf } = await ExportGltfWithBinaryAsync(testScene.scene, {
            shouldExportNode: (node) => node !== rootNode && node !== childNode,
        });

        expect(gltf.skins).toBeUndefined();
        expect(gltf.nodes.find((node) => node.name === "skinned")?.skin).toBeUndefined();
    });

    // https://forum.babylonjs.com/t/gltf-export-bug-faulty-export-if-skeleton-bones-length-0/30003
    it("does not export empty skins", async () => {
        const skeleton = new Skeleton("empty", "empty", testScene.scene);
        const mesh = new Mesh("mesh", testScene.scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, TrianglePositions);
        mesh.setIndices([0, 1, 2]);
        mesh.skeleton = skeleton;

        const { gltf } = await ExportGltfWithBinaryAsync(testScene.scene);

        expect(gltf.skins).toBeUndefined();
    });

    it("round trips morph targets with their default weights and names", async () => {
        const source = CreateTriangleGltf();
        appendAccessors(source, [
            { data: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), accessor: { componentType: 5126, count: 3, type: "VEC3" as IAccessor["type"], min: [0, 0, 1], max: [0, 0, 1] } },
            { data: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), accessor: { componentType: 5126, count: 3, type: "VEC3" as IAccessor["type"], min: [0, 1, 0], max: [0, 1, 0] } },
        ]);
        source.meshes[0].primitives[0].targets = [{ POSITION: 3 }, { POSITION: 4 }];
        source.meshes[0].weights = [0.25, 0.75];
        source.meshes[0].extras = { targetNames: ["forward", "up"] };

        const { gltf, bin } = await RoundTripGltfWithBinaryAsync(testScene.scene, source);

        const mesh = gltf.meshes[0];
        const targets = mesh.primitives[0].targets;
        if (!targets || targets[0].POSITION === undefined || targets[1].POSITION === undefined) {
            throw new Error("Expected position morph target data");
        }
        expect(targets).toHaveLength(2);
        expect(mesh.weights).toEqual([0.25, 0.75]);
        expect(mesh.extras.targetNames).toEqual(["forward", "up"]);
        expect(gltf.accessors[targets[0].POSITION]).toMatchObject({ count: 3, type: "VEC3" });
        expect(ReadAccessor(gltf, bin, targets[0].POSITION)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
        expect(ReadAccessor(gltf, bin, targets[1].POSITION)).toEqual([0, 1, 0, 0, 1, 0, 0, 1, 0]);
    });

    it.each([
        { source: "group", custom: false, midpoint: 0.375 },
        { source: "group", custom: true, midpoint: 0.25 },
        { source: "target", custom: true, midpoint: 0.25 },
    ])("bakes a single morph target's spline segment from the $source (custom interpolation: $custom)", async ({ source, custom, midpoint }) => {
        const { scene } = testScene;
        const mesh = new Mesh("morphed", scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, TrianglePositions);
        mesh.setIndices([0, 1, 2]);
        const target = new MorphTarget("up", 0, scene);
        target.setPositions(TrianglePositions.map((value, index) => (index % 3 === 1 ? value + 1 : value)));
        const targets = new MorphTargetManager(scene);
        targets.addTarget(target);
        mesh.morphTargetManager = targets;
        const animation = new Animation("morph", "influence", 30, Animation.ANIMATIONTYPE_FLOAT);
        animation.setKeys([
            { frame: 0, value: 0, outTangent: 0.3 },
            { frame: 15, value: 0, inTangent: 0.1 },
            { frame: 30, value: 0 },
        ]);
        if (custom) {
            animation.floatInterpolateFunctionWithTangents = (start, _outTangent, end, _inTangent, gradient) => start + (end - start) * gradient + gradient * (1 - gradient);
        }
        if (source === "group") {
            new AnimationGroup("weights", scene).addTargetedAnimation(animation, target);
        } else {
            target.animations.push(animation);
        }

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.25 });
        const sampler = gltf.animations?.[0]?.samplers[0];
        if (!sampler) {
            throw new Error("Expected an exported morph sampler");
        }
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 0.25, 0.5, 0.75, 1]);
        expect(ReadAccessor(gltf, bin, sampler.output)).toEqual([0, midpoint, 0, 0, 0]);
    });

    it("samples the weight of every morph target when a group mixes spline and linear tracks", async () => {
        const { scene } = testScene;
        const mesh = new Mesh("morphed", scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, TrianglePositions);
        mesh.setIndices([0, 1, 2]);
        const targets = new MorphTargetManager(scene);
        mesh.morphTargetManager = targets;
        const group = new AnimationGroup("weights", scene);
        for (const isSpline of [true, false]) {
            const target = new MorphTarget(isSpline ? "up" : "down", 0, scene);
            target.setPositions(TrianglePositions.map((value, index) => (index % 3 === 1 ? value + (isSpline ? 1 : -1) : value)));
            targets.addTarget(target);
            const animation = new Animation(target.name, "influence", 30, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: isSpline ? 0 : 0.25, outTangent: isSpline ? 0.25 : undefined },
                { frame: 30, value: isSpline ? 1 : 0.75, inTangent: isSpline ? 0.25 : undefined },
            ]);
            group.addTargetedAnimation(animation, target);
        }

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.25 });
        const animation = gltf.animations?.[0];
        if (!animation) {
            throw new Error("Expected exported morph weights");
        }
        expect(animation.channels[0].target.path).toBe("weights");
        const sampler = animation.samplers[animation.channels[0].sampler];
        expect(sampler.interpolation).toBe("LINEAR");
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual([0, 0.25, 0.5, 0.75, 1]);
        expect(ReadAccessor(gltf, bin, sampler.output)).toEqual([0, 0.25, 0.859375, 0.375, 0.5, 0.5, 0.140625, 0.625, 1, 0.75]);
    });

    it.each([{ withLinear: true }, { withLinear: false }])("plays stepped and spline tracks of one mesh as before (with a linear one: $withLinear)", async ({ withLinear }) => {
        const { scene } = testScene;
        const mesh = new Mesh("morphed", scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, TrianglePositions);
        mesh.setIndices([0, 1, 2]);
        mesh.morphTargetManager = new MorphTargetManager(scene);
        const group = new AnimationGroup("weights", scene);
        const tracks = [
            [
                { frame: 0, value: 0.75, interpolation: AnimationKeyInterpolation.STEP },
                { frame: 30, value: 0.25 },
            ],
            [
                { frame: 0, value: 0, outTangent: 0.1 },
                { frame: 30, value: 1, inTangent: -0.05 },
            ],
            ...(withLinear
                ? [
                      [
                          { frame: 0, value: 1 },
                          { frame: 12, value: 0 },
                          { frame: 30, value: 0.5 },
                      ],
                  ]
                : []),
        ];
        const animations = tracks.map((keys, index) => {
            const target = new MorphTarget(`target${index}`, 0, scene);
            target.setPositions(TrianglePositions);
            mesh.morphTargetManager!.addTarget(target);
            const animation = new Animation(target.name, "influence", 30, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys(keys);
            group.addTargetedAnimation(animation, target);
            return animation;
        });

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene, { animationSampleRate: 0.1 });
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(scene, gltf);

        const loaded = scene.animationGroups[1].targetedAnimations.map(({ animation }) => animation);
        const evaluate = (animation: Animation, frame: number) => animation.evaluate((frame / 30) * animation.framePerSecond) as number;
        for (let frame = 0; frame <= 30; frame += 3) {
            expectValuesClose(
                loaded.map((animation) => evaluate(animation, frame)),
                animations.map((animation) => evaluate(animation, frame))
            );
        }
        // Held until the end
        expect(evaluate(loaded[0], 29.99)).toBeCloseTo(0.75);
    });

    interface ITrack {
        frames: number[];
        values: number[];
        framePerSecond?: number;
        /** For all the keys, or for each of them */
        interpolation?: AnimationKeyInterpolation | AnimationKeyInterpolation[];
    }
    const none = AnimationKeyInterpolation.NONE;
    const step = AnimationKeyInterpolation.STEP;

    // The keys of each morph target, or the influence of a target that is not animated
    it.each<{ name: string; tracks: (number | ITrack)[]; withoutGroup?: boolean; expected: { interpolation: string; input: number[]; output: number[] } }>([
        {
            name: "only a target that is not the first is animated",
            tracks: [0.25, { frames: [0, 30, 60], values: [0, 1, 0] }],
            expected: { interpolation: "LINEAR", input: [0, 1, 2], output: [0.25, 0, 0.25, 1, 0.25, 0] },
        },
        {
            name: "a target has more keys than the others",
            tracks: [
                { frames: [0, 60], values: [0, 1] },
                { frames: [0, 30, 60], values: [0, 1, 0] },
            ],
            expected: { interpolation: "LINEAR", input: [0, 1, 2], output: [0, 0, 0.5, 1, 1, 0] },
        },
        {
            name: "the last target has fewer keys than the others",
            tracks: [
                { frames: [0, 30, 60], values: [0, 1, 0] },
                { frames: [0, 60], values: [0, 1] },
            ],
            expected: { interpolation: "LINEAR", input: [0, 1, 2], output: [0, 0, 1, 0.5, 0, 1] },
        },
        {
            name: "the targets have as many keys at other frames",
            tracks: [
                { frames: [0, 15, 60], values: [0, 1, 0] },
                { frames: [30, 45, 60], values: [0, 1, 0] },
            ],
            expected: { interpolation: "LINEAR", input: [0, 0.5, 1, 1.5, 2], output: [0, 0, 1, 0, 0.66667, 0, 0.33333, 1, 0, 0] },
        },
        {
            name: "the targets have other frame rates",
            tracks: [
                { frames: [0, 30], values: [0, 1] },
                { frames: [0, 60], values: [0, 1], framePerSecond: 60 },
            ],
            expected: { interpolation: "LINEAR", input: [0, 1], output: [0, 0, 1, 1] },
        },
        {
            name: "the values are held until the next key",
            tracks: [0.25, { frames: [0, 60], values: [0, 1], interpolation: step }, { frames: [0, 30, 60], values: [0, 1, 0], interpolation: step }],
            expected: { interpolation: "STEP", input: [0, 1, 2], output: [0.25, 0, 0, 0.25, 0, 1, 0.25, 1, 0] },
        },
        {
            name: "the values are held until a key of a target with another frame rate",
            // Frame 31 at 100 fps is 9.3 at 30 fps, which converts back to a bit less than 31
            tracks: [
                { frames: [0, 31, 200], values: [0, 1, 0], framePerSecond: 100, interpolation: step },
                { frames: [0, 60], values: [0, 1], interpolation: step },
            ],
            expected: { interpolation: "STEP", input: [0, 0.31, 2], output: [0, 0, 1, 0, 0, 1] },
        },
        {
            name: "a held value is mixed with a linear one that has more keys",
            tracks: [
                { frames: [0, 60], values: [0, 1], interpolation: step },
                { frames: [0, 30, 60], values: [0, 1, 0] },
            ],
            // The held value is repeated right before the last key, at the previous number that a float can hold
            expected: { interpolation: "LINEAR", input: [0, 1, 2 - 2 ** -23, 2], output: [0, 0, 0, 1, 0, 0, 1, 0] },
        },
        {
            name: "a held value is mixed with a linear one at the same frames",
            tracks: [0.25, { frames: [0, 60], values: [0, 1] }, { frames: [0, 60], values: [0, 1], interpolation: step }],
            expected: { interpolation: "LINEAR", input: [0, 2 - 2 ** -23, 2], output: [0.25, 0, 0, 0.25, 1, 0, 0.25, 1, 1] },
        },
        {
            name: "one of the targets has both held and linear values",
            tracks: [0.25, { frames: [0, 15, 30, 60], values: [0, 1, 0.5, 1], interpolation: [none, step, none, none] }],
            expected: { interpolation: "LINEAR", input: [0, 0.5, 1 - 2 ** -24, 1, 2], output: [0.25, 0, 0.25, 1, 0.25, 1, 0.25, 0.5, 0.25, 1] },
        },
        {
            name: "the target with held values is not in a group",
            tracks: [0, { frames: [0, 30, 60], values: [0, 1, 0], interpolation: step }],
            withoutGroup: true,
            expected: { interpolation: "STEP", input: [0, 1, 2], output: [0, 0, 0, 1, 0, 0] },
        },
        {
            name: "the target with both held and linear values is not in a group",
            tracks: [{ frames: [0, 30, 60], values: [0, 1, 0], interpolation: [step, none, none] }, 0],
            withoutGroup: true,
            expected: { interpolation: "LINEAR", input: [0, 1 - 2 ** -24, 1, 2], output: [0, 0, 0, 0, 1, 0, 0, 0] },
        },
    ])("exports the weights of every morph target at each key when $name", async ({ tracks, withoutGroup, expected }) => {
        const { scene } = testScene;
        const mesh = new Mesh("morphed", scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, TrianglePositions);
        mesh.setIndices([0, 1, 2]);
        const targets = new MorphTargetManager(scene);
        mesh.morphTargetManager = targets;
        const animations: (Animation | undefined)[] = [];
        for (const track of tracks) {
            const target = new MorphTarget("target", typeof track === "number" ? track : 0, scene);
            target.setPositions(TrianglePositions);
            targets.addTarget(target);
            let animation: Animation | undefined;
            if (typeof track !== "number") {
                const { frames, values, framePerSecond = 30, interpolation } = track;
                animation = new Animation("weight", "influence", framePerSecond, Animation.ANIMATIONTYPE_FLOAT);
                animation.setKeys(
                    frames.map((frame, index) => ({ frame, value: values[index], interpolation: Array.isArray(interpolation) ? interpolation[index] : interpolation }))
                );
            }
            animations.push(animation);
        }
        const group = withoutGroup ? null : new AnimationGroup("weights", scene);
        animations.forEach((animation, index) => {
            const target = targets.getTarget(index);
            if (animation && group) {
                group.addTargetedAnimation(animation, target);
            } else if (animation) {
                target.animations.push(animation);
            }
        });

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);

        const animation = gltf.animations![0];
        expect(animation.channels.map((channel) => channel.target.path)).toEqual(["weights"]);
        const sampler = animation.samplers[animation.channels[0].sampler];
        expect(sampler.interpolation).toBe(expected.interpolation);
        expect(ReadAccessor(gltf, bin, sampler.input)).toEqual(expected.input.map(Math.fround));
        expect(gltf.accessors[sampler.input]).toMatchObject({ min: [expected.input[0]], max: [expected.input[expected.input.length - 1]] });
        expectValuesClose(ReadAccessor(gltf, bin, sampler.output), expected.output);

        // The loaded weights change like the original ones, between the keys too
        gltf.buffers[0].uri = ToDataUri(new Uint8Array(bin));
        await ImportGltfAsync(scene, gltf);
        const loadedAnimations = scene.animationGroups[scene.animationGroups.length - 1].targetedAnimations.map((targetedAnimation) => targetedAnimation.animation);
        expect(loadedAnimations).toHaveLength(tracks.length);
        for (const time of [0.1, 0.3, 0.4, 0.6, 0.9, 1.1, 1.4, 1.6, 1.9]) {
            const evaluate = (evaluatedAnimation: Animation) => evaluatedAnimation.evaluate(time * evaluatedAnimation.framePerSecond) as number;
            expectValuesClose(
                loadedAnimations.map(evaluate),
                tracks.map((track, index) => (typeof track === "number" ? track : evaluate(animations[index]!)))
            );
        }
    });

    // https://forum.babylonjs.com/t/gltfexporter-not-working-with-morph-targets/51337
    it("exports morph target deltas on each sub mesh primitive", async () => {
        const { scene } = testScene;
        const mesh = new Mesh("morphed", scene);
        const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]);
        mesh.setVerticesData("position", positions);
        mesh.setIndices([0, 1, 2, 3, 4, 5]);
        mesh.subMeshes = [];
        const materials = new MultiMaterial("multi", scene);
        materials.subMaterials.push(new PBRMaterial("first", scene), new PBRMaterial("second", scene));
        mesh.material = materials;
        new SubMesh(0, 0, 6, 0, 3, mesh);
        new SubMesh(1, 0, 6, 3, 3, mesh);

        const targets = new MorphTargetManager(scene);
        const firstTarget = new MorphTarget("up", 0.25, scene);
        firstTarget.setPositions(positions.map((value, index) => (index % 3 === 1 ? value + Math.floor(index / 3) * 0.25 + 0.5 : value)));
        const secondTarget = new MorphTarget("slight-up", 0.75, scene);
        secondTarget.setPositions(positions.map((value, index) => (index % 3 === 1 ? value + Math.floor(index / 3) * 0.25 + 0.25 : value)));
        targets.addTarget(firstTarget);
        targets.addTarget(secondTarget);
        mesh.morphTargetManager = targets;

        const { gltf, bin } = await ExportGltfWithBinaryAsync(scene);
        const primitives = gltf.meshes[0].primitives;
        expect(primitives).toHaveLength(2);
        for (const primitive of primitives) {
            expect(primitive.targets).toHaveLength(2);
            const [first, second] = primitive.targets!;
            if (first.POSITION === undefined || second.POSITION === undefined) {
                throw new Error("Expected exported position morph targets");
            }
            expect(gltf.accessors[first.POSITION].count).toBe(gltf.accessors[primitive.attributes.POSITION].count);
            expect(gltf.accessors[second.POSITION].count).toBe(gltf.accessors[primitive.attributes.POSITION].count);
            expectValuesClose(ReadAccessor(gltf, bin, first.POSITION), [0, 0.5, 0, 0, 0.75, 0, 0, 1, 0, 0, 1.25, 0, 0, 1.5, 0, 0, 1.75, 0]);
            expectValuesClose(ReadAccessor(gltf, bin, second.POSITION), [0, 0.25, 0, 0, 0.5, 0, 0, 0.75, 0, 0, 1, 0, 0, 1.25, 0, 0, 1.5, 0]);
        }
    });
});
