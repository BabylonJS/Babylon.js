import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Node } from "core/node";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { type IInspectable, InspectableType } from "core/Misc/iInspectable";
import "core/Meshes/instancedMesh";
import "core/Meshes/thinInstanceMesh";

function transpileCoreSource(relativePath: string): string {
    const absolutePath = path.resolve(process.cwd(), "packages/dev/core/src", relativePath);
    const source = fs.readFileSync(absolutePath, "utf8");
    return ts.transpileModule(source, {
        compilerOptions: {
            target: ts.ScriptTarget.ES2021,
            module: ts.ModuleKind.ES2020,
            useDefineForClassFields: false,
        },
        fileName: absolutePath,
    }).outputText;
}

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

    it("emits constructor initializers under useDefineForClassFields=false so empty and geometry meshes share one layout", () => {
        const nodeJs = transpileCoreSource("node.ts");
        const transformNodeJs = transpileCoreSource("Meshes/transformNode.pure.ts");
        const abstractMeshJs = transpileCoreSource("Meshes/abstractMesh.pure.ts");
        const meshJs = transpileCoreSource("Meshes/mesh.pure.ts");

        expect(nodeJs).toMatch(/this\._internalMetadata\s*=[^\n;]*undefined/);
        expect(nodeJs).not.toMatch(/this\.inspectableCustomProperties\s*=/);
        expect(transformNodeJs).toMatch(/this\._currentParentWhenAttachingToBone\s*=\s*null/);
        expect(abstractMeshJs).toMatch(/this\._isPointerMovePickable\s*=\s*undefined/);
        expect(abstractMeshJs).toMatch(/this\.subMeshes\s*=\s*undefined/);
        expect(abstractMeshJs).toMatch(/this\._materialForRenderPass\s*=\s*undefined/);
        expect(meshJs).toMatch(/this\.manualUpdate\s*=\s*false/);
        expect(meshJs).toMatch(/this\._onBeforeRenderObservable\s*=\s*null/);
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

    it("keeps internal Mesh storage objects monomorphic across clones, observers, render-pass materials, and instancing flags", () => {
        const baseline = MeshBuilder.CreateBox("baseline", {}, scene);
        const baselineInternalAbstractKeys = Object.keys((baseline as any)._internalAbstractMeshDataInfo);
        const baselineInternalMeshKeys = Object.keys((baseline as any)._internalMeshDataInfo);
        const baselineInstanceStorageKeys = Object.keys(baseline._instanceDataStorage);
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
        withPassMaterial.setMaterialForRenderPass(1, new StandardMaterial("passMat", scene));

        const withInstancingFlags = MeshBuilder.CreateBox("withInstancingFlags", {}, scene);
        withInstancingFlags.manualUpdateOfWorldMatrixInstancedBuffer = true;
        withInstancingFlags.manualUpdateOfPreviousWorldMatrixInstancedBuffer = true;
        withInstancingFlags.forceWorldMatrixInstancedBufferUpdate = true;
        withInstancingFlags.overridenInstanceCount = 4;
        withInstancingFlags.freezeWorldMatrix();

        for (const candidate of [emptyRoot, cloned, withObservers, withPassMaterial, withInstancingFlags]) {
            expect(Object.keys((candidate as any)._internalAbstractMeshDataInfo)).toEqual(baselineInternalAbstractKeys);
            expect(Object.keys((candidate as any)._internalMeshDataInfo)).toEqual(baselineInternalMeshKeys);
            expect(Object.keys(candidate._instanceDataStorage)).toEqual(baselineInstanceStorageKeys);
            expect(Object.keys(candidate._thinInstanceDataStorage)).toEqual(baselineThinStorageKeys);
        }
    });

    it("uses null-prototype dictionaries for thin-instance user buffer storage so deleting attributes stays clean", () => {
        const mesh = MeshBuilder.CreateBox("thinBox", {}, scene);
        mesh.thinInstanceSetBuffer("matrix", new Float32Array(16), 16, false);
        mesh.thinInstanceSetBuffer("customColor", new Float32Array(4), 4, false);
        mesh.thinInstanceSetBuffer("tempAttr", new Float32Array(4), 4, false);

        const storage = mesh._userThinInstanceBuffersStorage;
        expect(Object.getPrototypeOf(storage.data)).toBeNull();
        expect(Object.getPrototypeOf(storage.sizes)).toBeNull();
        expect(Object.getPrototypeOf(storage.vertexBuffers)).toBeNull();
        expect(Object.getPrototypeOf(storage.strides)).toBeNull();

        mesh.thinInstanceSetBuffer("tempAttr", null);
        expect(storage.data["tempAttr"]).toBeUndefined();
        expect(storage.sizes["tempAttr"]).toBeUndefined();
        expect(storage.vertexBuffers["tempAttr"]).toBeUndefined();
        expect(storage.strides["tempAttr"]).toBeUndefined();
        expect(storage.data["customColor"]).toBeInstanceOf(Float32Array);

        const serialized: any = {};
        mesh.serialize(serialized);
        expect(serialized.thinInstances?.userThinInstance?.data?.customColor).toHaveLength(4);
        expect(serialized.thinInstances?.userThinInstance?.data?.tempAttr).toBeUndefined();
    });
});
