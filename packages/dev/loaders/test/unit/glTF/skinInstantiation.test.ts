import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { LoadAssetContainerFromSerializedScene } from "core/Loading/Plugins/babylonFileLoader";
import "core/Materials/imageProcessingConfiguration";
import { Mesh } from "core/Meshes/mesh";
import "core/Meshes/transformNode";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { Scene } from "core/scene";
import { GLTFFileLoader, type IGLTFLoaderData } from "loaders/glTF/glTFFileLoader.pure";
import "loaders/glTF/2.0/glTFLoader";
import "loaders/glTF/2.0/Extensions/MSFT_lod";

type AssetOptions = { mixed?: boolean; unskinned?: boolean; skeleton?: boolean; twoJoints?: boolean; meshAncestor?: boolean; animated?: boolean; lod?: boolean };

function createAsset(options: AssetOptions = {}) {
    const bytes = new Uint8Array(options.animated ? 128 : 96);
    new Float32Array(bytes.buffer, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    new Float32Array(bytes.buffer, 48, 12).set([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    if (options.animated) {
        new Float32Array(bytes.buffer, 96, 2).set([0, 1]);
        new Float32Array(bytes.buffer, 104, 6).set([-1, 1, 1, 1, 1, 1]);
    }
    const attributes = { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 };
    const primitives = [{ attributes: options.unskinned ? { POSITION: 0 } : attributes }, ...(options.mixed ? [{ attributes: { POSITION: 0 } }] : [])];
    return {
        asset: { version: "2.0" },
        ...(options.lod ? { extensionsUsed: ["MSFT_lod"] } : {}),
        scene: 0,
        scenes: [{ nodes: options.meshAncestor ? [0] : [0, 1] }],
        nodes: [
            {
                name: "meshNode",
                mesh: 0,
                skin: 0,
                scale: [-1, 1, 1],
                ...(options.meshAncestor ? { children: [1] } : {}),
                ...(options.lod ? { extensions: { MSFT_lod: { ids: [3] } } } : {}),
            },
            { name: "root", children: options.twoJoints ? [2, 3] : [2] },
            { name: "joint" },
            ...(options.twoJoints ? [{ name: "joint2" }] : []),
            ...(options.lod ? [{ name: "lowDetail", mesh: 0, skin: 0 }] : []),
        ],
        meshes: [{ primitives }],
        skins: [{ joints: options.twoJoints ? [2, 3] : [2], ...(options.skeleton ? { skeleton: 1 } : {}) }],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
            { bufferView: 1, componentType: 5121, count: 3, type: "VEC4" },
            { bufferView: 2, componentType: 5126, count: 3, type: "VEC4" },
            ...(options.animated
                ? [
                      { bufferView: 3, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
                      { bufferView: 4, componentType: 5126, count: 2, type: "VEC3" },
                  ]
                : []),
        ],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: 36 },
            { buffer: 0, byteOffset: 36, byteLength: 12 },
            { buffer: 0, byteOffset: 48, byteLength: 48 },
            ...(options.animated
                ? [
                      { buffer: 0, byteOffset: 96, byteLength: 8 },
                      { buffer: 0, byteOffset: 104, byteLength: 24 },
                  ]
                : []),
        ],
        ...(options.animated
            ? {
                  animations: [{ channels: [{ sampler: 0, target: { node: 0, path: "scale" } }], samplers: [{ input: 3, output: 4 }] }],
              }
            : {}),
        buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${btoa(String.fromCharCode(...bytes))}` }],
    };
}

describe("glTF skinned mesh instantiation", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().maxVertexUniformVectors = 256;
        scene = new Scene(engine);
        scene.useRightHandedSystem = true;
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    async function load(options: AssetOptions) {
        const loader = new GLTFFileLoader();
        const data = (await loader.directLoad(scene, JSON.stringify(createAsset(options)))) as IGLTFLoaderData;
        await loader.importMeshAsync(null, scene, data, "");
    }

    it.each([
        { skeleton: true, rightHanded: true },
        { skeleton: false, rightHanded: true },
        { skeleton: true, rightHanded: false },
        { skeleton: false, rightHanded: false },
    ])("tracks the selected skeleton root determinant ($skeleton, $rightHanded)", async ({ skeleton, rightHanded }) => {
        scene.useRightHandedSystem = rightHanded;
        await load({ skeleton });
        const mesh = scene.getMeshByName("meshNode") as Mesh;
        const root = scene.getTransformNodeByName(skeleton ? "root" : "joint")!;
        mesh.computeWorldMatrix(true);
        const initial = mesh._getDrawSideOrientation(mesh.material!);
        root.scaling.x = -1;
        root.computeWorldMatrix(true);
        mesh.computeWorldMatrix(true);
        expect(mesh._getDrawSideOrientation(mesh.material!)).not.toBe(initial);
        root.scaling.x = 1;
        root.computeWorldMatrix(true);
        expect(mesh._getDrawSideOrientation(mesh.material!)).toBe(initial);
    });

    it("uses the lowest common ancestor when the skeleton root is omitted", async () => {
        await load({ twoJoints: true });
        const mesh = scene.getMeshByName("meshNode") as Mesh;
        const root = scene.getTransformNodeByName("root")!;
        const joint = scene.getTransformNodeByName("joint")!;
        const initial = mesh._getDrawSideOrientation(mesh.material!);
        joint.scaling.x = -1;
        joint.computeWorldMatrix(true);
        expect(mesh._getDrawSideOrientation(mesh.material!)).toBe(initial);
        root.scaling.x = -1;
        root.computeWorldMatrix(true);
        expect(mesh._getDrawSideOrientation(mesh.material!)).not.toBe(initial);
    });

    it("applies the mesh node transform only to the unskinned primitive", async () => {
        await load({ mixed: true, skeleton: true });
        const skinned = scene.getMeshByName("meshNode_primitive0") as Mesh;
        const unskinned = scene.getMeshByName("meshNode_primitive1") as Mesh;
        expect(unskinned.parent?.name).toBe("meshNode");
        expect((unskinned.parent as Mesh).scaling.x).toBe(-1);
        expect(skinned.computeWorldMatrix(true).determinant()).toBeGreaterThan(0);
        expect(unskinned.computeWorldMatrix(true).determinant()).toBeLessThan(0);
        expect(skinned._getDrawSideOrientation(skinned.material!)).not.toBe(unskinned._getDrawSideOrientation(unskinned.material!));
        (unskinned.parent as Mesh).scaling.x = 1;
        expect(unskinned.computeWorldMatrix(true).determinant()).toBeGreaterThan(0);
        expect(skinned.computeWorldMatrix(true).determinant()).toBeGreaterThan(0);
    });

    it("uses the node transform when no primitive uses skinning", async () => {
        await load({ unskinned: true });
        const mesh = scene.getMeshByName("meshNode") as Mesh;
        expect(mesh.skeleton).toBeNull();
        expect(mesh.computeWorldMatrix(true).determinant()).toBeLessThan(0);
    });

    it("animates the node transform of unskinned primitives without transforming skinned primitives", async () => {
        await load({ skeleton: true, mixed: true, animated: true });
        const skinned = scene.getMeshByName("meshNode_primitive0") as Mesh;
        const unskinned = scene.getMeshByName("meshNode_primitive1") as Mesh;
        const group = scene.animationGroups[0];
        expect(group.targetedAnimations[0].target).toBe(unskinned.parent);
        expect(unskinned.computeWorldMatrix(true).determinant()).toBeLessThan(0);
        group.goToFrame(60);
        expect(unskinned.computeWorldMatrix(true).determinant()).toBeGreaterThan(0);
        expect(skinned.computeWorldMatrix(true).determinant()).toBeGreaterThan(0);
    });

    it("keeps a skinned mesh node's transform when it is an ancestor of its skeleton", async () => {
        await load({ skeleton: true, meshAncestor: true });
        const mesh = scene.getMeshByName("meshNode") as Mesh;
        const root = scene.getTransformNodeByName("root")!;
        expect(root.computeWorldMatrix(true).determinant()).toBeLessThan(0);
        expect(mesh.computeWorldMatrix(true).determinant()).toBeLessThan(0);
        expect(mesh._getWorldMatrixDeterminantForOrientation()).toBeLessThan(0);
    });

    it("uses each cloned skeleton root for winding", async () => {
        const loader = new GLTFFileLoader();
        const data = (await loader.directLoad(scene, JSON.stringify(createAsset({ skeleton: true, mixed: true })))) as IGLTFLoaderData;
        const container = await loader.loadAssetContainerAsync(scene, data, "");
        container.instantiateModelsToScene((name) => `copy_${name}`, false, { doNotInstantiate: true });
        const mesh = scene.getMeshByName("copy_meshNode_primitive0") as Mesh;
        const root = scene.getTransformNodeByName("copy_root")!;
        const initial = mesh._getDrawSideOrientation(mesh.material!);
        root.scaling.x = -1;
        root.computeWorldMatrix(true);
        expect(mesh._getDrawSideOrientation(mesh.material!)).not.toBe(initial);
        const originalRoot = container.transformNodes.find((node) => node.name === "root")!;
        expect(originalRoot.scaling.x).toBe(1);
    });

    it("disposes the detached skinned mesh when replacing a node level of detail", async () => {
        const loader = new GLTFFileLoader();
        const data = (await loader.directLoad(scene, JSON.stringify(createAsset({ skeleton: true, lod: true })))) as IGLTFLoaderData;
        const enabledWhileLoading: boolean[] = [];
        loader.onSkinLoadedObservable.add(({ skinnedNode }) => {
            enabledWhileLoading.push(skinnedNode.isEnabled(false));
        });
        const complete = loader.whenCompleteAsync();
        await loader.importMeshAsync(null, scene, data, "");
        await complete;
        expect(enabledWhileLoading).toEqual([false, false]);
        expect(scene.getMeshByName("lowDetail")).toBeNull();
        expect(scene.getMeshByName("meshNode")!.isEnabled()).toBe(true);
    });

    it("preserves the skeleton root used for winding through scene serialization", async () => {
        await load({ skeleton: true, mixed: true });
        const serialized = SceneSerializer.Serialize(scene);
        const loadedScene = new Scene(engine);
        try {
            const container = LoadAssetContainerFromSerializedScene(loadedScene, serialized, "");
            container.addAllToScene();
            const mesh = loadedScene.getMeshByName("meshNode_primitive0") as Mesh;
            const root = loadedScene.getTransformNodeByName("root")!;
            const initial = mesh._getWorldMatrixDeterminantForOrientation();
            root.scaling.x = -1;
            root.computeWorldMatrix(true);
            expect(mesh._getWorldMatrixDeterminantForOrientation()).toBe(-initial);
        } finally {
            loadedScene.dispose();
        }
    });
});
