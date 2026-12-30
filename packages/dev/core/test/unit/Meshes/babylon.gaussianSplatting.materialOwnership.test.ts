import { AssetContainer } from "core/assetContainer";
import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { type Material } from "core/Materials/material";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { GaussianSplattingCompoundMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingCompoundMesh";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe.each([true, false])("Material of a Gaussian splat mesh (useMaterialMeshMap: %s)", (useMaterialMeshMap) => {
    let engine: NullEngine;
    let scene: Scene;
    let removed: Material[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine, { useMaterialMeshMap });
        new FreeCamera("camera", new Vector3(0, 0, -5), scene);
        removed = [];
        scene.onMaterialRemovedObservable.add((material) => {
            // Without the materials that the splat materials make for the shadow
            if (!(material instanceof ShaderMaterial)) {
                removed.push(material);
            }
        });
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const createSplats = (name: string) => {
        const mesh = new GaussianSplattingMesh(name, null, scene);
        mesh.disableDepthSort = true; // no worker in the unit tests
        mesh.updateData(new ArrayBuffer(32));
        return mesh;
    };
    // Without the hidden meshes that a splat mesh makes for the cameras
    const boundSplats = (material: Material) =>
        material
            .getBindedMeshes()
            .filter((mesh) => mesh instanceof GaussianSplattingMesh)
            .map((mesh) => mesh.name);
    const splatMaterials = () => scene.materials.filter((material) => material instanceof GaussianSplattingMaterial);

    it.runIf(useMaterialMeshMap)("is bound to the mesh that uses it", () => {
        const mesh = createSplats("splats");
        const defaultMaterial = mesh.material!;
        expect(boundSplats(defaultMaterial)).toEqual(["splats"]);

        const material = new GaussianSplattingMaterial("user", scene);
        mesh.material = material;
        expect(boundSplats(material)).toEqual(["splats"]);
        expect(boundSplats(defaultMaterial)).toEqual([]);

        mesh.material = defaultMaterial;
        expect(boundSplats(defaultMaterial)).toEqual(["splats"]);
        expect(boundSplats(material)).toEqual([]);
        expect(removed).toEqual([]);
    });

    it("is null for all its meshes once the material is disposed", () => {
        const mesh = createSplats("splats");
        const clone = mesh.clone("clone");
        const material = mesh.material!;

        material.dispose();
        expect(mesh.material).toBeNull();
        expect(clone.material).toBeNull();

        mesh.dispose();
        clone.dispose();
        expect(removed.filter((other) => other === material)).toHaveLength(1);
        expect(splatMaterials()).toEqual([]);
    });

    it.each([GaussianSplattingMesh, GaussianSplattingCompoundMesh])("of the user is only disposed on request (%o)", (type) => {
        const mesh = new type("splats", null, scene);
        const other = new type("other", null, scene);
        const material = new StandardMaterial("user", scene);
        mesh.material = other.material = material;

        mesh.dispose();
        expect(removed).not.toContain(material);
        expect(other.material).toBe(material);

        other.dispose(false, true);
        expect(removed.filter((other) => other === material)).toHaveLength(1);
        expect(splatMaterials()).toEqual([]);
    });

    it("of the user draws the splats of the mesh that still uses it, or that uses it next", () => {
        const [first, second, third] = ["first", "second", "third"].map(createSplats);
        const secondMaterial = second.material;
        const material = new GaussianSplattingMaterial("user", scene);
        second.material = first.material = material;
        material.setSourceMesh(first);

        first.dispose();
        expect(material.getSourceMesh()).toBe(second);

        second.material = secondMaterial;
        third.material = material;
        expect(material.getSourceMesh()).toBe(third);

        third.dispose();
        expect(material.getSourceMesh()).toBeNull();

        second.material = material;
        expect(material.getSourceMesh()).toBe(second);
    });

    it("draws a mesh that uses it, the first one that has used it first", () => {
        const [a, b] = ["a", "b"].map(createSplats);
        const defaultMaterial = a.material as GaussianSplattingMaterial;
        const other = new GaussianSplattingMaterial("other", scene);
        const shared = new GaussianSplattingMaterial("user", scene);

        a.material = other;
        b.material = defaultMaterial;
        expect(defaultMaterial.getSourceMesh()).toBe(b);
        a.material = defaultMaterial;
        expect(defaultMaterial.getSourceMesh()).toBe(a);

        a.material = shared;
        b.material = shared;
        expect(shared.getSourceMesh()).toBe(a);
        a.material = other;
        expect(shared.getSourceMesh()).toBe(b);
        a.material = shared;
        expect(shared.getSourceMesh()).toBe(a);
    });

    it("keeps the source that the application sets until this source is disposed or stops using it", () => {
        const [a, b, c] = ["a", "b", "c"].map(createSplats);
        const material = new GaussianSplattingMaterial("user", scene);
        a.material = material;
        b.material = material;

        material.setSourceMesh(b);
        c.material = material;
        expect(material.getSourceMesh()).toBe(b);
        b.material = null;
        expect(material.getSourceMesh()).toBe(a);

        // b does not use it anymore, and is still the choice of the application
        material.setSourceMesh(b);
        c.material = null;
        expect(material.getSourceMesh()).toBe(b);

        const unused = createSplats("unused");
        material.setSourceMesh(unused);
        c.material = material;
        expect(material.getSourceMesh()).toBe(unused);
        unused.dispose();
        expect(material.getSourceMesh()).toBe(a);
    });

    it("of a child of the splats is only disposed on request", () => {
        const material = new StandardMaterial("user", scene);
        for (const disposeMaterial of [false, true]) {
            const mesh = createSplats("splats");
            const child = new Mesh("child", scene);
            child.parent = mesh;
            child.material = material;

            mesh.dispose(false, disposeMaterial);
            expect(removed.includes(material)).toBe(disposeMaterial);
        }
    });

    it("made by a mesh for itself is disposed with the last mesh that has used it", () => {
        const alreadyDisposed = createSplats("already disposed");
        alreadyDisposed.dispose();
        removed.length = 0;

        const mesh = createSplats("splats");
        const other = createSplats("other");
        const material = mesh.material as GaussianSplattingMaterial;
        const otherMaterial = other.material as GaussianSplattingMaterial;
        alreadyDisposed.material = other.material = material;

        // The Inspector replaces the material for a while
        const temporary = new GaussianSplattingMaterial("temporary", scene);
        mesh.material = other.material = temporary;
        mesh.dispose();
        expect(removed).toEqual([]);

        other.material = material;
        expect(material.getSourceMesh()).toBe(other);

        other.dispose();
        expect(new Set(removed)).toEqual(new Set([material, otherMaterial]));
        expect(removed).toHaveLength(2);
        expect(splatMaterials()).toEqual([temporary]);
    });

    it("is kept by a clone, also when the original is disposed first", () => {
        const mesh = createSplats("splats");
        const material = mesh.material as GaussianSplattingMaterial;
        const clone = mesh.clone("clone");

        mesh.dispose();
        expect(clone.material).toBe(material);
        expect(material.getSourceMesh()).toBe(clone);

        clone.dispose();
        expect(splatMaterials()).toEqual([]);
        expect(new Set(removed).size).toBe(removed.length);
    });

    it.runIf(useMaterialMeshMap)("is removed once when the scene is disposed", () => {
        const mesh = createSplats("splats");
        mesh.clone("clone");
        new GaussianSplattingCompoundMesh("compound", null, scene);
        createSplats("splats with another material").material = new StandardMaterial("user", scene);
        const materials = scene.materials.filter((material) => !(material instanceof ShaderMaterial));
        expect(materials).toHaveLength(5);

        scene.dispose();

        expect(removed).toHaveLength(5);
        expect(new Set(removed)).toEqual(new Set(materials));
    });

    describe("of copies made by an asset container", () => {
        let container: AssetContainer;
        let source: GaussianSplattingMesh;

        beforeEach(() => {
            // Like the loaders: the material of the splats is not in the lists of the container
            container = new AssetContainer(scene);
            scene._executeWithBlockedEntityCollection(true, () => {
                source = createSplats("source");
            });
            source._parentContainer = container;
            container.meshes.push(source);
        });

        it("is shared until the last copy and the container are disposed", () => {
            const material = source.material as GaussianSplattingMaterial;
            const [first, second] = [container.instantiateModelsToScene(), container.instantiateModelsToScene()];
            const [firstCopy, secondCopy] = [first, second].map((entries) => entries.rootNodes[0] as GaussianSplattingMesh);
            expect(firstCopy.material).toBe(material);

            first.dispose(true);
            expect(secondCopy.material).toBe(material);
            expect(source.material).toBe(material);

            container.dispose();
            expect(secondCopy.material).toBe(material);
            expect(material.getSourceMesh()).toBe(secondCopy);

            second.dispose();
            expect(splatMaterials()).toEqual([]);
            expect(removed.filter((other) => other === material)).toHaveLength(1);
        });

        it("is taken from the mesh of a detached container when it is disposed", () => {
            const material = source.material!;
            let changes = 0;
            source.onMaterialChangedObservable.add(() => changes++);

            material.dispose();
            expect(source.material).toBeNull();
            expect(changes).toBe(1);
            expect(removed).toEqual([material]);
        });

        it("is disposed on request when the materials are cloned", () => {
            const [first, second] = [container.instantiateModelsToScene(undefined, true), container.instantiateModelsToScene(undefined, true)];
            const [firstMaterial, secondMaterial] = [first, second].map((entries) => (entries.rootNodes[0] as GaussianSplattingMesh).material as GaussianSplattingMaterial);
            expect(firstMaterial).not.toBe(secondMaterial);

            first.dispose(true);
            expect(removed.filter((material) => material === firstMaterial)).toHaveLength(1);

            second.dispose();
            expect(removed).not.toContain(secondMaterial);
            expect(splatMaterials()).toEqual([secondMaterial]);
        });
    });
});
