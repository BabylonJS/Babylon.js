import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { GLTFFileLoader, type IGLTFLoaderData } from "loaders/glTF/glTFFileLoader.pure";
import { AccessorType, type IGLTF } from "babylonjs-gltf2interface";
import "loaders/glTF/2.0/glTFLoader";
import { KHR_character_expression, CharacterAssetData, CharacterSkeletonMapping } from "loaders/glTF/2.0/Extensions/KHR_character";
import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Quaternion, Vector3 } from "core/Maths/math.vector";
import type { TransformNode } from "core/Meshes/transformNode";
import {
    AggregateCharacterExpressionAdditive,
    ComposeCharacterExpressionRotation,
    ComputeCharacterExpressionMapping,
    ComputeCharacterExpressionSuppression,
} from "loaders/glTF/2.0/Extensions/characterExpressionEvaluator";

describe("KHR_character expression evaluator", () => {
    it("maps inputs as in the KHR_character_expression_mapping example", () => {
        const mapped = ComputeCharacterExpressionMapping(
            {
                happy: [
                    { source: 0, name: "happy_for_14", weight: 0.8 },
                    { source: 1, weight: 0.8 },
                ],
                relaxed: [{ source: 0, weight: 0.2 }],
                aa: [{ source: 2, weight: 1.0 }],
            },
            { happy: 0.5, relaxed: 0.25, aa: 0.25 },
            3
        );
        expect(mapped[0]).toBeCloseTo(0.45);
        expect(mapped[1]).toBeCloseTo(0.4);
        expect(mapped[2]).toBeCloseTo(0.25);
    });

    it("suppresses as in the KHR_character_expression_suppression example", () => {
        const suppressions = [
            { source: 1, target: 0, type: "blend", amount: 0.5 },
            { source: 2, target: 0, type: "block", amount: 1.0, threshold: 0.2 },
        ];
        expect(ComputeCharacterExpressionSuppression([1, 0.5, 0.1], suppressions)[0]).toBeCloseTo(0.75);
        expect(ComputeCharacterExpressionSuppression([1, 0.5, 0.6], suppressions)[0]).toBe(0);
    });

    it("ignores an unrecognized custom suppression type", () => {
        expect(ComputeCharacterExpressionSuppression([1, 1], [{ source: 1, target: 0, type: "ACME_expression_suppression_curve" }])[0]).toBe(1);
    });

    it("accumulates additive contributions relative to their neutral samples", () => {
        const result = AggregateCharacterExpressionAdditive(
            [0.5],
            [
                { sample: [0.75], neutral: [0.5] },
                { sample: [0.625], neutral: [0.5] },
            ]
        );
        expect(result[0]).toBeCloseTo(0.875);
    });

    it("does not wrap texture-transform rotation angles", () => {
        const result = AggregateCharacterExpressionAdditive([0], [{ sample: [6 * Math.PI], neutral: [2 * Math.PI] }]);
        expect(result[0]).toBeCloseTo(4 * Math.PI);
    });

    it("composes rotation deltas", () => {
        const half = (10 * Math.PI) / 360;
        const tenDegrees = [0, 0, Math.sin(half), Math.cos(half)];
        const identity = [0, 0, 0, 1];
        const result = ComposeCharacterExpressionRotation(identity, [
            { sample: tenDegrees, neutral: identity },
            { sample: tenDegrees, neutral: identity },
        ]);
        const angle = 2 * Math.atan2(result[2], result[3]);
        expect((angle * 180) / Math.PI).toBeCloseTo(20);
    });
});

describe("KHR_character glTF loading", () => {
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

    function createAsset(): IGLTF {
        const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
        const target0 = [0, 0, 1, 0, 0, 1, 0, 0, 1];
        const target1 = [1, 0, 0, 1, 0, 0, 1, 0, 0];
        const times = [0, 1];
        const weights = [0, 0, 1, 0.5];
        const translations = [0, 0, 0, 0, 2, 0];
        const floats = [...positions, ...target0, ...target1, ...times, ...weights, ...translations];
        const bytes = new Uint8Array(new Float32Array(floats).buffer);
        const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
        const views: number[][] = [positions, target0, target1, times, weights, translations];
        let offset = 0;
        const bufferViews = views.map((view) => {
            const bufferView = { buffer: 0, byteOffset: offset, byteLength: view.length * 4 };
            offset += view.length * 4;
            return bufferView;
        });

        return {
            asset: { version: "2.0" },
            extensionsUsed: ["KHR_character", "KHR_character_expression", "KHR_character_expression_morphtarget", "KHR_character_expression_joint"],
            extensionsRequired: ["KHR_character_expression", "KHR_character_expression_morphtarget", "KHR_character_expression_joint"],
            extensions: {
                KHR_character_expression: {
                    expressions: [
                        { name: "smile", animation: 0, extensions: { KHR_character_expression_morphtarget: { channels: [0] } } },
                        { name: "raise", animation: 1, extensions: { KHR_character_expression_joint: { channels: [0] } } },
                    ],
                },
            },
            scene: 0,
            scenes: [{ nodes: [2] }],
            nodes: [
                { name: "face", mesh: 0 },
                { name: "head", translation: [1, 0, 0] },
                { name: "character", children: [0, 1] },
            ],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 1 }, { POSITION: 2 }] }], weights: [0, 0] }],
            animations: [
                { name: "smile", samplers: [{ input: 3, output: 4 }], channels: [{ sampler: 0, target: { node: 0, path: "weights" } }] },
                { name: "raise", samplers: [{ input: 3, output: 5 }], channels: [{ sampler: 0, target: { node: 1, path: "translation" } }] },
            ],
            accessors: [
                { bufferView: 0, componentType: 5126, count: 3, type: AccessorType.VEC3, min: [0, 0, 0], max: [1, 1, 0] },
                { bufferView: 1, componentType: 5126, count: 3, type: AccessorType.VEC3 },
                { bufferView: 2, componentType: 5126, count: 3, type: AccessorType.VEC3 },
                { bufferView: 3, componentType: 5126, count: 2, type: AccessorType.SCALAR, min: [0], max: [1] },
                { bufferView: 4, componentType: 5126, count: 4, type: AccessorType.SCALAR },
                { bufferView: 5, componentType: 5126, count: 2, type: AccessorType.VEC3 },
            ],
            bufferViews,
            buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${btoa(binary)}` }],
        } as IGLTF;
    }

    it("loads a required expression asset and drives morph weights and joint translation", async () => {
        const loader = new GLTFFileLoader();
        const data = (await loader.directLoad(scene, JSON.stringify(createAsset()))) as IGLTFLoaderData;
        const result = await loader.importMeshAsync(null, scene, data, "");
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(result.animationGroups.length).toBe(2);
        for (const group of result.animationGroups) {
            expect(group.isPlaying).toBeFalsy();
        }

        const controller = KHR_character_expression.GetController(result.meshes[0])!;
        expect(controller).not.toBeNull();
        expect(controller.expressionNames).toEqual(["smile", "raise"]);
        expect(controller.durations).toEqual([1, 1]);

        const face = result.meshes.find((mesh) => mesh.morphTargetManager)!;
        const head = scene.getTransformNodeByName("head")!;

        controller.setDriver("smile", 0.5);
        controller.setDriver("raise", 1);
        controller.update();
        expect(face.morphTargetManager!.getTarget(0).influence).toBeCloseTo(0.5);
        expect(face.morphTargetManager!.getTarget(1).influence).toBeCloseTo(0.25);
        expect(head.position.x).toBeCloseTo(1);
        expect(head.position.y).toBeCloseTo(2);
        expect(head.position.z).toBeCloseTo(0);

        controller.setDriver("smile", 0);
        controller.setDriver("raise", 0);
        controller.update();
        expect(face.morphTargetManager!.getTarget(0).influence).toBe(0);
        expect(face.morphTargetManager!.getTarget(1).influence).toBe(0);
        expect(head.position.asArray()).toEqual([1, 0, 0]);
    });

    function createWeightsAsset(elementFirst: boolean): IGLTF {
        const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
        const target = [0, 0, 1, 0, 0, 1, 0, 0, 1];
        const times = [0, 1];
        const whole = [0, 0, 0, 0.25, 0, -0.25];
        const element = [0, 0.25];
        const views: number[][] = [positions, target, times, whole, element];
        const bytes = new Uint8Array(new Float32Array(views.flat()).buffer);
        const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
        let offset = 0;
        const bufferViews = views.map((view) => {
            const bufferView = { buffer: 0, byteOffset: offset, byteLength: view.length * 4 };
            offset += view.length * 4;
            return bufferView;
        });
        const expressions = [
            { name: "whole", animation: 0, extensions: { KHR_character_expression_morphtarget: { channels: [0] } } },
            { name: "element", animation: 1, extensions: { KHR_character_expression_morphtarget: { channels: [0] } } },
        ];

        return {
            asset: { version: "2.0" },
            extensionsUsed: ["KHR_character", "KHR_character_expression", "KHR_character_expression_morphtarget", "KHR_animation_pointer"],
            extensions: {
                KHR_character_expression: { expressions: elementFirst ? expressions.reverse() : expressions },
            },
            scene: 0,
            scenes: [{ nodes: [0] }],
            nodes: [{ name: "face", mesh: 0, weights: [0.25, 0.5, 0.75] }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 1 }, { POSITION: 1 }, { POSITION: 1 }] }] }],
            animations: [
                { samplers: [{ input: 2, output: 3 }], channels: [{ sampler: 0, target: { node: 0, path: "weights" } }] },
                {
                    samplers: [{ input: 2, output: 4 }],
                    channels: [{ sampler: 0, target: { path: "pointer", extensions: { KHR_animation_pointer: { pointer: "/nodes/0/weights/1" } } } }],
                },
            ],
            accessors: [
                { bufferView: 0, componentType: 5126, count: 3, type: AccessorType.VEC3, min: [0, 0, 0], max: [1, 1, 0] },
                { bufferView: 1, componentType: 5126, count: 3, type: AccessorType.VEC3 },
                { bufferView: 2, componentType: 5126, count: 2, type: AccessorType.SCALAR, min: [0], max: [1] },
                { bufferView: 3, componentType: 5126, count: 6, type: AccessorType.SCALAR },
                { bufferView: 4, componentType: 5126, count: 2, type: AccessorType.SCALAR },
            ],
            bufferViews,
            buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${btoa(binary)}` }],
        } as IGLTF;
    }

    for (const elementFirst of [false, true]) {
        it(`aggregates whole-array and element weight targets into one vector (element first: ${elementFirst})`, async () => {
            const loader = new GLTFFileLoader();
            const data = (await loader.directLoad(scene, JSON.stringify(createWeightsAsset(elementFirst)))) as IGLTFLoaderData;
            const result = await loader.importMeshAsync(null, scene, data, "");

            const controller = KHR_character_expression.GetController(result.meshes[0])!;
            controller.setDriver("whole", 1);
            controller.setDriver("element", 1);
            controller.update();

            // Example from the KHR_character_expression_morphtarget specification.
            const manager = result.meshes.find((mesh) => mesh.morphTargetManager)!.morphTargetManager!;
            expect([0, 1, 2].map((i) => manager.getTarget(i).influence)).toEqual([0.5, 0.75, 0.5].map((v) => expect.closeTo(v)));
        });
    }

    function createDataAsset(): IGLTF {
        const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];
        const time = [0];
        const rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
        const views: number[][] = [positions, time, rotation];
        const bytes = new Uint8Array(new Float32Array(views.flat()).buffer);
        const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
        let offset = 0;
        const bufferViews = views.map((view) => {
            const bufferView = { buffer: 0, byteOffset: offset, byteLength: view.length * 4 };
            offset += view.length * 4;
            return bufferView;
        });
        const triangle = { attributes: { POSITION: 0 } };

        return {
            asset: { version: "2.0" },
            extensionsUsed: [
                "KHR_character",
                "KHR_character_skeleton_mapping",
                "KHR_character_reference_pose",
                "KHR_node_visibility_hint",
                "KHR_mesh_primitive_visibility_hint",
                "KHR_node_camera_hint",
                "KHR_node_lookat_target",
            ],
            extensions: {
                KHR_character_skeleton_mapping: { skeletalRigMappings: { test_rig: { hips: { node: 0 }, head: { node: 1, name: "Head" } } } },
            },
            scene: 0,
            scenes: [{ nodes: [7] }],
            nodes: [
                { name: "body", mesh: 0 },
                { name: "head", mesh: 1, translation: [0, 1, 0], children: [2], extensions: { KHR_node_visibility_hint: { roles: ["third_person"] } } },
                { name: "hat", mesh: 1, extensions: { KHR_node_visibility_hint: { roles: ["first_person"] } } },
                { name: "mirror", mesh: 1, extensions: { KHR_node_visibility_hint: { roles: ["ACME_mirror"] } } },
                { name: "front", camera: 0, translation: [0, 1, 3], extensions: { KHR_node_camera_hint: { role: "default_view", camera: 0, targetNode: 1 } } },
                { name: "full", translation: [0, 1, 5], extensions: { KHR_node_camera_hint: { role: "full_body", camera: 1, label: "Full body" } } },
                { name: "eyes", translation: [0, 2, 0], extensions: { KHR_node_lookat_target: { hint: "eyes" } } },
                { name: "character", children: [0, 1, 3, 4, 5, 6] },
            ],
            meshes: [{ primitives: [triangle, { ...triangle, extensions: { KHR_mesh_primitive_visibility_hint: { roles: ["first_person"] } } }] }, { primitives: [triangle] }],
            cameras: [
                { type: "perspective", perspective: { yfov: 0.5, znear: 0.1, zfar: 100 } },
                { type: "orthographic", orthographic: { xmag: 1, ymag: 2, znear: 0.01, zfar: 10 } },
            ],
            animations: [
                {
                    name: "t_pose",
                    samplers: [{ input: 1, output: 2 }],
                    channels: [{ sampler: 0, target: { node: 1, path: "rotation" } }],
                    extensions: { KHR_character_reference_pose: { poseType: "t_pose" } },
                },
            ],
            accessors: [
                { bufferView: 0, componentType: 5126, count: 3, type: AccessorType.VEC3, min: [0, 0, 0], max: [1, 1, 0] },
                { bufferView: 1, componentType: 5126, count: 1, type: AccessorType.SCALAR, min: [0], max: [0] },
                { bufferView: 2, componentType: 5126, count: 1, type: AccessorType.VEC4 },
            ],
            bufferViews,
            buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${btoa(binary)}` }],
        } as IGLTF;
    }

    async function loadDataAsset(designateAsCharacter = true): Promise<CharacterAssetData> {
        const loader = new GLTFFileLoader();
        const asset = createDataAsset();
        if (!designateAsCharacter) {
            asset.extensionsUsed = asset.extensionsUsed?.filter((name) => name !== "KHR_character");
        }
        const data = (await loader.directLoad(scene, JSON.stringify(asset))) as IGLTFLoaderData;
        const result = await loader.importMeshAsync(null, scene, data, "");
        return CharacterAssetData.Get(result.meshes[0])!;
    }

    it("recognizes KHR_character from extensionsUsed without an extension object", async () => {
        const asset = await loadDataAsset();
        expect(asset.isCharacter).toBe(true);
    });

    it("does not designate an asset when KHR_character is not in extensionsUsed", async () => {
        const asset = await loadDataAsset(false);
        expect(asset.isCharacter).toBe(false);
    });

    it("resolves skeleton mapping roles by node index", async () => {
        const asset = await loadDataAsset();
        const mapping = asset.skeletonMapping!;
        expect(mapping.getNode("test_rig", "hips")!.name).toBe("body");
        expect(mapping.sets.get("test_rig")!.get("head")!.name).toBe("Head");
        expect(mapping.getNode("test_rig", "Hips")).toBeNull();

        const target = new CharacterSkeletonMapping();
        target.sets.set("test_rig", new Map([["head", { role: "head", nodeIndex: 0, node: scene.getTransformNodeByName("eyes") }]]));
        expect([...CharacterSkeletonMapping.CreateNodeNameMap(mapping, target, "test_rig")]).toEqual([["head", "eyes"]]);
    });

    it("reads a reference pose and fills untargeted properties from the node", async () => {
        const asset = await loadDataAsset();
        const pose = asset.getReferencePose("t_pose")!;
        expect(pose.isValid).toBe(true);
        // Tagging does not change core playback, so the loader may autostart the group like any other.
        scene.animationGroups.forEach((group) => group.stop());

        const head = scene.getNodeByName("head") as TransformNode;
        const transform = pose.getLocalTransform(head)!;
        expect(transform.rotationQuaternion.asArray()).toEqual([0, 0, Math.SQRT1_2, Math.SQRT1_2].map((v) => expect.closeTo(v)));
        expect(transform.position.asArray()).toEqual([0, 1, 0]);

        head.rotationQuaternion!.set(0, 0, 0, 1);
        head.position.set(5, 5, 5);
        pose.apply();
        expect(head.rotationQuaternion!.z).toBeCloseTo(Math.SQRT1_2);
        expect(head.position.asArray()).toEqual([0, 1, 0]);
    });

    it("combines node visibility hints with ancestors and primitive hints", async () => {
        const asset = await loadDataAsset();
        const visibility = asset.visibility!;
        const mesh = (name: string) => scene.getMeshByName(name)!;
        const views = (name: string) => [visibility.isVisible(mesh(name), ["first_person"]), visibility.isVisible(mesh(name), ["third_person"])];

        expect(views("body_primitive0")).toEqual([true, true]);
        expect(views("body_primitive1")).toEqual([true, false]);
        expect(views("head")).toEqual([false, true]);
        // Ancestor "third_person" AND own "first_person" leaves no standard view.
        expect(views("hat")).toEqual([false, false]);
        // An unrecognized custom role imposes no restriction.
        expect(views("mirror")).toEqual([true, true]);
        expect(visibility.isVisible(mesh("mirror"), ["first_person"], ["first_person", "third_person", "ACME_mirror"])).toBe(false);
        // A standard role the application does not handle applies in every view.
        expect(visibility.isVisible(mesh("head"), ["first_person"], ["first_person"])).toBe(true);

        const bit = 0x10000000;
        const original = mesh("head").layerMask;
        visibility.applyFirstPersonLayerMask(bit);
        expect(mesh("body_primitive0").layerMask).toBe(original | bit);
        expect(mesh("body_primitive1").layerMask).toBe(bit);
        expect(mesh("head").layerMask).toBe(original & ~bit);
        expect(mesh("hat").layerMask).toBe(0);
        const camera = new FreeCamera("first-person", Vector3.Zero(), scene);
        visibility.setFirstPersonCamera(camera);
        const renders = (name: string) => (camera.layerMask & mesh(name).layerMask) !== 0;
        expect(renders("body_primitive0")).toBe(true);
        expect(renders("body_primitive1")).toBe(true);
        expect(renders("head")).toBe(false);
        expect(renders("hat")).toBe(false);
        visibility.reset();
        expect(mesh("hat").layerMask).toBe(original);
    });

    it.each([false, true])("creates cameras from glTF camera hints (right-handed: %s)", async (rightHanded) => {
        scene.useRightHandedSystem = rightHanded;
        const asset = await loadDataAsset();
        expect(asset.cameraHints.map((hint) => hint.displayName)).toEqual(["front", "Full body"]);
        // A hint does not stop the loader from creating the node's core camera, and creates none itself.
        expect(scene.cameras.length).toBe(1);

        const front = asset.getDefaultView()!;
        expect(front.isStandardRole).toBe(true);
        expect(front.targetNode!.name).toBe("head");
        front.node.rotationQuaternion = Quaternion.FromEulerAngles(0, Math.PI / 2, 0);
        const perspective = front.createCamera(scene);
        expect(perspective.fov).toBe(0.5);
        expect(perspective.parent).toBe(front.node);
        const cameraForward = perspective.getDirection(Vector3.Forward(rightHanded)).normalize();
        const hintForward = front.node.getDirection(Vector3.Forward(true)).normalize();
        expect(Vector3.Distance(cameraForward, hintForward)).toBeCloseTo(0, 6);

        const orthographic = asset.cameraHints[1].createCamera(scene);
        expect(orthographic.mode).toBe(Camera.ORTHOGRAPHIC_CAMERA);
        expect([orthographic.orthoLeft, orthographic.orthoTop]).toEqual([-1, 2]);
        expect(asset.cameraHints[1].getSubjectPoint()).toBeNull();
    });

    it("exposes look-at targets", async () => {
        const asset = await loadDataAsset();
        expect(asset.lookAtTargets.map((target) => target.hint)).toEqual(["eyes"]);
        expect(asset.lookAtTargets[0].getTargetPoint().y).toBeCloseTo(2);
    });
});
