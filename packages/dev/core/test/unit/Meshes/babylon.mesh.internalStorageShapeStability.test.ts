import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Node } from "core/node";
import { TransformNode } from "core/Meshes/transformNode";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { type SubMesh } from "core/Meshes/subMesh";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Vector3 } from "core/Maths/math.vector";
import { Skeleton } from "core/Bones/skeleton";
import { Bone } from "core/Bones/bone";
import { Material } from "core/Materials/material";
import { type IInspectable, InspectableType } from "core/Misc/iInspectable";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";

describe("Babylon Mesh internal storage and field shape stability", () => {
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

    it("eagerly initializes internal Node, TransformNode, and AbstractMesh fields so lazy writes preserve own-property key order", () => {
        const baselineNode = new Node("baselineNode", scene);
        const baselineNodeKeys = Object.keys(baselineNode);
        expect(Object.prototype.hasOwnProperty.call(baselineNode, "_internalMetadata")).toBe(true);

        const nodeWithMetadata = new Node("nodeWithMetadata", scene);
        nodeWithMetadata._internalMetadata = { gltf: { pointers: ["/nodes/0"] } };
        expect(Object.keys(nodeWithMetadata)).toEqual(baselineNodeKeys);

        const baselineTransform = new TransformNode("baselineTransform", scene);
        const baselineTransformKeys = Object.keys(baselineTransform);
        expect(Object.prototype.hasOwnProperty.call(baselineTransform, "_currentParentWhenAttachingToBone")).toBe(true);

        const skeleton = new Skeleton("skeleton", "skeletonId", scene);
        const bone = new Bone("bone", skeleton);
        const affectedNode = new TransformNode("affectedNode", scene);
        const attachedTransform = new TransformNode("attachedTransform", scene);
        attachedTransform.attachToBone(bone, affectedNode);
        attachedTransform.detachFromBone(true);
        expect(Object.keys(attachedTransform)).toEqual(baselineTransformKeys);

        const baselineMesh = MeshBuilder.CreateBox("baselineMesh", {}, scene);
        const baselineMeshKeys = Object.keys(baselineMesh);
        expect(Object.prototype.hasOwnProperty.call(baselineMesh, "_isPointerMovePickable")).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(baselineMesh, "_internalMetadata")).toBe(true);

        const mutatedMesh = MeshBuilder.CreateBox("mutatedMesh", {}, scene);
        mutatedMesh._isPointerMovePickable = true;
        mutatedMesh._internalMetadata = { gltf: { pointers: ["/meshes/0"] } };
        expect(Object.keys(mutatedMesh)).toEqual(baselineMeshKeys);
    });

    it("allows JS subclasses with a getter-only prototype inspectableCustomProperties to construct without throwing", () => {
        const getterProperties: IInspectable[] = [{ label: "Custom Flag", propertyName: "customFlag", type: InspectableType.Checkbox }];
        class GetterOnlyInspectableNode extends Node {}
        Object.defineProperty(GetterOnlyInspectableNode.prototype, "inspectableCustomProperties", {
            get() {
                return getterProperties;
            },
            enumerable: true,
            configurable: true,
        });

        let getterNode: GetterOnlyInspectableNode | undefined;
        expect(() => {
            getterNode = new GetterOnlyInspectableNode("getterInspectable", scene);
        }).not.toThrow();
        expect(Object.prototype.hasOwnProperty.call(getterNode, "inspectableCustomProperties")).toBe(false);
        expect(getterNode!.inspectableCustomProperties).toBe(getterProperties);
    });

    it("does not shadow a JS subclass prototype default inspectableCustomProperties array with an own undefined property", () => {
        const defaultProperties: IInspectable[] = [{ label: "Default Flag", propertyName: "defaultFlag", type: InspectableType.Checkbox }];
        class PrototypeDefaultInspectableNode extends Node {}
        (PrototypeDefaultInspectableNode.prototype as { inspectableCustomProperties?: IInspectable[] }).inspectableCustomProperties = defaultProperties;

        const protoDefaultNode = new PrototypeDefaultInspectableNode("protoDefaultInspectable", scene);
        expect(Object.prototype.hasOwnProperty.call(protoDefaultNode, "inspectableCustomProperties")).toBe(false);
        expect(protoDefaultNode.inspectableCustomProperties).toBe(defaultProperties);
    });

    it("allows JS subclasses with a getter-only prototype subMeshes to construct without throwing", () => {
        const getterSubMeshes: SubMesh[] = [];
        class GetterOnlySubMeshesMesh extends Mesh {}
        Object.defineProperty(GetterOnlySubMeshesMesh.prototype, "subMeshes", {
            get() {
                return getterSubMeshes;
            },
            enumerable: true,
            configurable: true,
        });

        let getterMesh: GetterOnlySubMeshesMesh | undefined;
        expect(() => {
            getterMesh = new GetterOnlySubMeshesMesh("getterSubMeshes", scene);
        }).not.toThrow();
        expect(Object.prototype.hasOwnProperty.call(getterMesh, "subMeshes")).toBe(false);
        expect(getterMesh!.subMeshes).toBe(getterSubMeshes);

        expect(() => {
            getterMesh!.releaseSubMeshes();
            getterMesh!._freeze();
        }).not.toThrow();
        expect(Object.prototype.hasOwnProperty.call(getterMesh, "subMeshes")).toBe(false);
        expect(getterMesh!._instanceDataStorage.isFrozen).toBe(true);
    });

    it("does not shadow a JS subclass prototype default subMeshes array with an own undefined property", () => {
        const defaultSubMeshes: SubMesh[] = [];
        class PrototypeDefaultSubMeshesMesh extends Mesh {}
        (PrototypeDefaultSubMeshesMesh.prototype as { subMeshes?: SubMesh[] }).subMeshes = defaultSubMeshes;

        const protoDefaultMesh = new PrototypeDefaultSubMeshesMesh("protoDefaultSubMeshes", scene);
        expect(Object.prototype.hasOwnProperty.call(protoDefaultMesh, "subMeshes")).toBe(false);
        expect(protoDefaultMesh.subMeshes).toBe(defaultSubMeshes);

        protoDefaultMesh._freeze();
        expect(Object.prototype.hasOwnProperty.call(protoDefaultMesh, "subMeshes")).toBe(false);
        expect(protoDefaultMesh._instanceDataStorage.isFrozen).toBe(true);
    });

    it("keeps internal Mesh storage objects monomorphic across clones, observers, render-pass materials, instancing flags, and render freeze", () => {
        const baseline = MeshBuilder.CreateBox("baseline", {}, scene);
        const baselineInternalAbstractKeys = Object.keys((baseline as any)._internalAbstractMeshDataInfo);
        const baselineInternalMeshKeys = Object.keys((baseline as any)._internalMeshDataInfo);
        const baselineInstanceStorageKeys = Object.keys(baseline._instanceDataStorage);
        const baselineRenderPassKeys = Object.keys(baseline._instanceDataStorage.dataStorageRenderPass);
        const baselineThinStorageKeys = Object.keys(baseline._thinInstanceDataStorage);

        const emptyRoot = new Mesh("__root__", scene);
        const cloned = baseline.clone("cloned")!;
        const withObservers = MeshBuilder.CreateBox("withObservers", {}, scene);
        withObservers.onBeforeRenderObservable.add(() => {});
        withObservers.onBeforeBindObservable.add(() => {});
        withObservers.onAfterRenderObservable.add(() => {});
        withObservers.onBeforeDrawObservable.add(() => {});
        withObservers.onBetweenPassObservable.add(() => {});

        const withPassMaterial = MeshBuilder.CreateBox("withPassMaterial", {}, scene);
        withPassMaterial.setMaterialForRenderPass(1, new Material("passMat", scene));

        const withInstancingFlags = MeshBuilder.CreateBox("withInstancingFlags", {}, scene);
        withInstancingFlags.manualUpdateOfWorldMatrixInstancedBuffer = true;
        withInstancingFlags.manualUpdateOfPreviousWorldMatrixInstancedBuffer = true;
        withInstancingFlags.forceWorldMatrixInstancedBufferUpdate = true;
        withInstancingFlags.overridenInstanceCount = 4;

        const frozenDirectly = MeshBuilder.CreateBox("frozenDirectly", {}, scene);
        frozenDirectly._freeze();
        expect(frozenDirectly._instanceDataStorage.isFrozen).toBe(true);

        const withThinInstances = MeshBuilder.CreateBox("withThinInstances", {}, scene);
        withThinInstances.thinInstanceSetBuffer("matrix", new Float32Array(16), 16, false);
        withThinInstances.thinInstanceSetBuffer("previousMatrix", new Float32Array(16), 16, false);

        for (const candidate of [emptyRoot, cloned, withObservers, withPassMaterial, withInstancingFlags, frozenDirectly, withThinInstances]) {
            expect(Object.keys((candidate as any)._internalAbstractMeshDataInfo)).toEqual(baselineInternalAbstractKeys);
            expect(Object.keys((candidate as any)._internalMeshDataInfo)).toEqual(baselineInternalMeshKeys);
            expect(Object.keys(candidate._instanceDataStorage)).toEqual(baselineInstanceStorageKeys);
            expect(Object.keys(candidate._instanceDataStorage.dataStorageRenderPass)).toEqual(baselineRenderPassKeys);
            expect(Object.keys(candidate._thinInstanceDataStorage)).toEqual(baselineThinStorageKeys);
        }

        frozenDirectly._unFreeze();
        expect(frozenDirectly._instanceDataStorage.isFrozen).toBe(false);
        expect(Object.keys(frozenDirectly._instanceDataStorage)).toEqual(baselineInstanceStorageKeys);
        expect(Object.keys(frozenDirectly._instanceDataStorage.dataStorageRenderPass)).toEqual(baselineRenderPassKeys);
    });

    it("keeps internal Mesh storage objects monomorphic across scene.freezeActiveMeshes() and unfreezeActiveMeshes()", () => {
        const camera = new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.activeCamera = camera;

        const mesh = MeshBuilder.CreateBox("frozenViaScene", {}, scene);
        mesh.material = new Material("readyMat", scene);
        mesh.alwaysSelectAsActiveMesh = true;

        const preFreezeInternalAbstractKeys = Object.keys((mesh as any)._internalAbstractMeshDataInfo);
        const preFreezeInternalMeshKeys = Object.keys((mesh as any)._internalMeshDataInfo);
        const preFreezeInstanceStorageKeys = Object.keys(mesh._instanceDataStorage);
        const preFreezeRenderPassKeys = Object.keys(mesh._instanceDataStorage.dataStorageRenderPass);
        const preFreezeThinStorageKeys = Object.keys(mesh._thinInstanceDataStorage);

        expect(mesh._instanceDataStorage.isFrozen).toBe(false);
        scene.freezeActiveMeshes();
        try {
            expect(mesh._instanceDataStorage.isFrozen).toBe(true);
            expect(Object.keys((mesh as any)._internalAbstractMeshDataInfo)).toEqual(preFreezeInternalAbstractKeys);
            expect(Object.keys((mesh as any)._internalMeshDataInfo)).toEqual(preFreezeInternalMeshKeys);
            expect(Object.keys(mesh._instanceDataStorage)).toEqual(preFreezeInstanceStorageKeys);
            expect(Object.keys(mesh._instanceDataStorage.dataStorageRenderPass)).toEqual(preFreezeRenderPassKeys);
            expect(Object.keys(mesh._thinInstanceDataStorage)).toEqual(preFreezeThinStorageKeys);
        } finally {
            scene.unfreezeActiveMeshes();
        }

        expect(mesh._instanceDataStorage.isFrozen).toBe(false);
        expect(Object.keys(mesh._instanceDataStorage)).toEqual(preFreezeInstanceStorageKeys);
        expect(Object.keys(mesh._instanceDataStorage.dataStorageRenderPass)).toEqual(preFreezeRenderPassKeys);
    });

    it("keeps _instanceDataStorage and lazy per-render-pass storage entries monomorphic under useMonoDataStorageRenderPass === false", () => {
        const baseline = MeshBuilder.CreateBox("monoBaseline", {}, scene);
        const baselineInstanceStorageKeys = Object.keys(baseline._instanceDataStorage);
        const baselineRenderPassKeys = Object.keys(baseline._instanceDataStorage.dataStorageRenderPass);

        let multiPassMesh: Mesh;
        (engine as any)._isWebGPU = true;
        try {
            multiPassMesh = MeshBuilder.CreateBox("multiPassMesh", {}, scene);
        } finally {
            (engine as any)._isWebGPU = false;
        }

        expect(multiPassMesh._instanceDataStorage.useMonoDataStorageRenderPass).toBe(false);
        expect(multiPassMesh._instanceDataStorage.dataStorageRenderPass).toBeUndefined();
        expect(Object.keys(multiPassMesh._instanceDataStorage)).toEqual(baselineInstanceStorageKeys);

        const instance = multiPassMesh.createInstance("multiPassInstance");
        const previousRenderPassId = engine.currentRenderPassId;
        try {
            engine.currentRenderPassId = 1;
            const pass1Storage = multiPassMesh._getInstanceDataStorage();
            expect(Object.keys(pass1Storage)).toEqual(baselineRenderPassKeys);

            engine.currentRenderPassId = 2;
            multiPassMesh._preActivate();
            multiPassMesh._registerInstanceForRenderId(instance, 1);
            multiPassMesh._getInstancesRenderList(0);
            multiPassMesh._freeze();
            const pass2Storage = multiPassMesh._instanceDataStorage.renderPasses[2];

            expect(pass2Storage).toBeDefined();
            expect(pass2Storage).not.toBe(pass1Storage);
            expect(multiPassMesh._instanceDataStorage.isFrozen).toBe(true);
            expect(Object.keys(pass2Storage)).toEqual(baselineRenderPassKeys);
            expect(Object.keys(pass2Storage)).toEqual(Object.keys(pass1Storage));
            expect(Object.keys(multiPassMesh._instanceDataStorage)).toEqual(baselineInstanceStorageKeys);

            multiPassMesh._unFreeze();
            expect(Object.keys(pass2Storage)).toEqual(baselineRenderPassKeys);
        } finally {
            engine.currentRenderPassId = previousRenderPassId;
        }
    });
});
