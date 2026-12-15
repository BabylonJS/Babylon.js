import { Engine } from "core/Engines/engine";
import { Scene } from "core/scene";
import { TransformNode } from "core/Meshes/transformNode";
import { Mesh } from "core/Meshes/mesh";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { AssetContainer } from "core/assetContainer";
import { NullEngine } from "core/Engines/nullEngine";
import { LoadAssetContainerFromSerializedScene } from "core/Loading/Plugins/babylonFileLoader";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { MorphTargetManager } from "core/Morph/morphTargetManager";
import { MorphTarget } from "core/Morph/morphTarget";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { ParticleSystem } from "core/Particles/particleSystem";
// the particle system loads its shaders on creation: load them with the test
import "core/Shaders/particles.vertex";
import "core/Shaders/particles.fragment";
import { Layer } from "core/Layers/layer";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Describes the test suite.
 */
describe("Babylon AssetContainer", () => {
    console.log("Babylon AssetContainer Tests");
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });

        scene = new Scene(engine);
    });

    it("dispose", () => {
        // Arrange
        const assetCount = 4;
        const assetContainer = new AssetContainer(scene);
        for (let i = 0; i < assetCount; i++) {
            assetContainer.transformNodes.push(new TransformNode(`transformNode${i}`, scene));
            assetContainer.transformNodes[i]._parentContainer = assetContainer;
            assetContainer.meshes.push(new Mesh(`mesh${i}`, scene));
            assetContainer.meshes[i]._parentContainer = assetContainer;
            assetContainer.meshes[i].parent = assetContainer.transformNodes[i];
            assetContainer.materials.push(new PBRMaterial(`material${i}`, scene));
            assetContainer.materials[i]._parentContainer = assetContainer;
        }

        // Act
        assetContainer.dispose();

        // Assert
        expect(scene.transformNodes.length).toBe(0);
        expect(scene.meshes.length).toBe(0);
        expect(scene.materials.length).toBe(0);
    });

    it("LoadAssetContainerFromSerializedScene preserves parent-child and material linking", () => {
        // Minimal serialized .babylon scene: a mesh parented to a transform node, with a material
        const serializedScene = {
            meshes: [
                {
                    name: "childMesh",
                    id: "childMesh",
                    uniqueId: 1,
                    parentId: "parentNode",
                    materialId: "testMat",
                    type: 0,
                    position: [0, 0, 0],
                    rotation: [0, 0, 0],
                    scaling: [1, 1, 1],
                    isEnabled: true,
                    isVisible: true,
                    infiniteDistance: false,
                    pickable: true,
                    receiveShadows: false,
                    billboardMode: 0,
                    visibility: 1,
                    checkCollisions: false,
                    isBlocker: false,
                },
            ],
            transformNodes: [
                {
                    name: "parentNode",
                    id: "parentNode",
                    uniqueId: 2,
                    position: [0, 1, 0],
                    rotation: [0, 0, 0],
                    scaling: [1, 1, 1],
                },
            ],
            materials: [
                {
                    name: "testMat",
                    id: "testMat",
                    uniqueId: 3,
                    customType: "BABYLON.StandardMaterial",
                },
            ],
            lights: [],
            cameras: [],
        };

        const container = LoadAssetContainerFromSerializedScene(scene, serializedScene, "");

        expect(container.meshes.length).toBe(1);
        expect(container.transformNodes.length).toBe(1);
        expect(container.materials.length).toBe(1);

        const mesh = container.meshes[0];
        const parentNode = container.transformNodes[0];

        expect(mesh.parent).toBe(parentNode);
        expect(mesh.material).not.toBeNull();
        expect(mesh.material!.name).toBe("testMat");

        expect(scene.meshes.length).toBe(0);
        expect(scene.transformNodes.length).toBe(0);
    });

    it("LoadAssetContainerFromSerializedScene does not fire scene observables", () => {
        let meshObservableFired = false;
        let transformNodeObservableFired = false;
        scene.onNewMeshAddedObservable.add(() => {
            meshObservableFired = true;
        });
        scene.onNewTransformNodeAddedObservable.add(() => {
            transformNodeObservableFired = true;
        });

        const serializedScene = {
            meshes: [
                {
                    name: "testMesh",
                    id: "testMesh",
                    uniqueId: 1,
                    type: 0,
                    position: [0, 0, 0],
                    rotation: [0, 0, 0],
                    scaling: [1, 1, 1],
                    isEnabled: true,
                    isVisible: true,
                    infiniteDistance: false,
                    pickable: true,
                    receiveShadows: false,
                    billboardMode: 0,
                    visibility: 1,
                    checkCollisions: false,
                    isBlocker: false,
                },
            ],
            transformNodes: [
                {
                    name: "testNode",
                    id: "testNode",
                    uniqueId: 2,
                    position: [0, 0, 0],
                    rotation: [0, 0, 0],
                    scaling: [1, 1, 1],
                },
            ],
            materials: [],
            lights: [],
            cameras: [],
        };

        LoadAssetContainerFromSerializedScene(scene, serializedScene, "");

        expect(meshObservableFired).toBe(false);
        expect(transformNodeObservableFired).toBe(false);
    });

    it("disposeObservers", () => {
        vi.useFakeTimers();

        // Arrange
        const assetContainer = new AssetContainer(scene);
        const sceneOnDisposeObserver = scene.onDisposeObservable.observers[0];
        const engineOnContextRestoredObserver = engine.onContextRestoredObservable.observers[0];

        expect(sceneOnDisposeObserver).toBeDefined();
        expect(engineOnContextRestoredObserver).toBeDefined();

        const testObserver = scene.onDisposeObservable.add(() => {});

        // Act
        assetContainer.dispose();
        vi.advanceTimersByTime(5);

        // Assert
        expect(scene.onDisposeObservable.observers.includes(sceneOnDisposeObserver)).toBe(false);
        expect(engine.onContextRestoredObservable.observers.includes(engineOnContextRestoredObserver)).toBe(false);
        expect(scene.onDisposeObservable.observers.includes(testObserver)).toBe(true);

        vi.useRealTimers();
    });

    it("sceneDispose", () => {
        // Arrange
        const assetCount = 4;
        const assetContainer = new AssetContainer(scene);
        for (let i = 0; i < assetCount; i++) {
            assetContainer.transformNodes.push(new TransformNode(`transformNode${i}`, scene));
            assetContainer.transformNodes[i]._parentContainer = assetContainer;
            assetContainer.meshes.push(new Mesh(`mesh${i}`, scene));
            assetContainer.meshes[i]._parentContainer = assetContainer;
            assetContainer.meshes[i].parent = assetContainer.transformNodes[i];
            assetContainer.materials.push(new PBRMaterial(`material${i}`, scene));
            assetContainer.materials[i]._parentContainer = assetContainer;
        }

        const spyObserver = vi.fn();
        scene.onDisposeObservable.add(spyObserver);

        // Act
        scene.onDisposeObservable.notifyObservers(scene);

        // Assert
        expect(scene.transformNodes.length).toBe(0);
        expect(scene.meshes.length).toBe(0);
        expect(scene.materials.length).toBe(0);
        expect(spyObserver).toHaveBeenCalledOnce();
    });

    describe("instantiateModelsToScene", () => {
        // A root with two boxes sharing a textured PBR material (with a render target texture, which clones share), and a
        // morphed box using a multi material, all moved from the scene into a container
        function createContainer() {
            const root = new TransformNode("root", scene);

            const pbr = new PBRMaterial("pbr", scene);
            pbr.albedoTexture = new Texture("albedo.png", scene);
            pbr.reflectionTexture = new RenderTargetTexture("renderTarget", 16, scene);

            const multi = new MultiMaterial("multi", scene);
            for (let i = 0; i < 2; i++) {
                const subMaterial = new StandardMaterial(`sub${i}`, scene);
                subMaterial.diffuseTexture = new Texture(`sub${i}.png`, scene);
                multi.subMaterials.push(subMaterial);
            }

            for (const name of ["box0", "box1"]) {
                const box = CreateBox(name, {}, scene);
                box.parent = root;
                box.material = pbr;
            }

            const morphed = CreateBox("morphed", {}, scene);
            morphed.parent = root;
            morphed.material = multi;
            morphed.morphTargetManager = new MorphTargetManager(scene);
            morphed.morphTargetManager.addTarget(new MorphTarget("target", 0, scene));

            const container = new AssetContainer(scene);
            container.moveAllFromScene();

            const containerAssets = [...container.materials, ...container.multiMaterials, ...container.textures, ...container.morphTargetManagers];
            const disposeSpies = containerAssets.map((asset) => vi.spyOn(asset, "dispose"));

            return { container, multi, subMaterials: multi.subMaterials.slice(), disposeSpies };
        }

        it("disposes the cloned materials, textures and morph target managers but not the container ones, when asked to", () => {
            const { container, multi, subMaterials, disposeSpies } = createContainer();
            expect(scene.materials.length).toBe(0);
            expect(scene.textures.length).toBe(0);

            // Instantiate twice to check the container is left intact
            for (let i = 0; i < 2; i++) {
                const entries = container.instantiateModelsToScene(undefined, true);

                // pbr + two sub materials, the multi material, their three textures (not the render target), the morph target manager
                expect(scene.materials.length).toBe(3);
                expect(scene.multiMaterials.length).toBe(1);
                expect(scene.textures.length).toBe(3);
                expect(scene.morphTargetManagers.length).toBe(1);
                expect(scene.multiMaterials[0].subMaterials.every((subMaterial) => scene.materials.includes(subMaterial!))).toBe(true);
                expect(multi.subMaterials.every((subMaterial, index) => subMaterial === subMaterials[index])).toBe(true);

                entries.dispose(true);

                expect(scene.materials.length).toBe(0);
                expect(scene.multiMaterials.length).toBe(0);
                expect(scene.textures.length).toBe(0);
                expect(scene.morphTargetManagers.length).toBe(0);
            }

            for (const spy of disposeSpies) {
                expect(spy).not.toHaveBeenCalled();
            }
        });

        it("keeps the cloned materials, textures and morph target managers a clone of the entries still uses", () => {
            const { container } = createContainer();
            const entries = container.instantiateModelsToScene(undefined, true);
            // Mesh.clone shares the material and the morph target manager of its source
            const survivor = (entries.rootNodes[0] as TransformNode).clone("survivor", null)!;
            const survivorMeshes = survivor.getChildMeshes();
            const used = survivorMeshes.map((mesh) => [mesh.material, mesh.morphTargetManager]);
            const textureCount = scene.textures.length;

            entries.dispose(true);

            expect(survivorMeshes.map((mesh) => [mesh.material, mesh.morphTargetManager])).toEqual(used);
            expect(survivorMeshes.every((mesh) => [...scene.materials, ...scene.multiMaterials].includes(mesh.material!))).toBe(true);
            expect(scene.materials.length).toBe(3);
            expect(scene.multiMaterials.length).toBe(1);
            expect(scene.textures.length).toBe(textureCount);
            expect(scene.morphTargetManagers.length).toBe(1);

            // once the survivor is gone, the entries of another instantiation release everything they cloned
            survivor.dispose(false, true);
            const others = container.instantiateModelsToScene(undefined, true);
            others.dispose(true);
            expect(scene.multiMaterials.length).toBe(0);
        });

        it("keeps the cloned materials and textures by default, which other objects of the scene can use", () => {
            const { container } = createContainer();
            const entries = container.instantiateModelsToScene(undefined, true);
            const [texture] = scene.textures;
            const [material] = scene.materials;
            scene.environmentTexture = texture;
            new ParticleSystem("particles", 1, scene).particleTexture = texture;
            new Layer("layer", null, scene).texture = texture as Texture;
            scene.defaultMaterial = material;
            const textures = scene.textures.slice();
            const materials = scene.materials.slice();

            entries.dispose();

            expect(scene.textures).toEqual(textures);
            expect(scene.materials).toEqual(materials);
            expect(scene.multiMaterials.length).toBe(1);
            // no mesh uses the morph target manager cloned for the entries anymore
            expect(scene.morphTargetManagers.length).toBe(0);
        });

        it("does not dispose the shared materials and textures when materials are not cloned", () => {
            const { container, disposeSpies } = createContainer();

            const entries = container.instantiateModelsToScene(undefined, false);
            expect(scene.textures.length).toBe(0);
            expect(scene.morphTargetManagers.length).toBe(1);

            entries.dispose();

            expect(scene.morphTargetManagers.length).toBe(0);
            for (const spy of disposeSpies) {
                expect(spy).not.toHaveBeenCalled();
            }
        });
    });
});
