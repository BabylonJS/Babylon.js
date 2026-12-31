import { Engine } from "core/Engines/engine";
import { Scene } from "core/scene";
import { TransformNode } from "core/Meshes/transformNode";
import { Mesh } from "core/Meshes/mesh";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { AssetContainer, type InstantiatedEntries } from "core/assetContainer";
import { Animation } from "core/Animations/animation";
import { AnimationGroup } from "core/Animations/animationGroup";
import "core/Animations/animatable";
import { Bone } from "core/Bones/bone";
import { Skeleton } from "core/Bones/skeleton";
import { Matrix } from "core/Maths/math.vector";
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

        describe("animation groups", () => {
            const play = (entries: InstantiatedEntries) => {
                entries.animationGroups[0].start();
                entries.animationGroups[0].goToFrame(60);
            };

            it("move the bones of the clones of a .babylon file", () => {
                const matrix = (y: number) => Matrix.Translation(0, y, 0).asArray();
                const mesh = { type: 0, skeletonId: 1, position: [0, 0, 0], rotation: [0, 0, 0], scaling: [1, 1, 1] };
                // The 3ds Max exporter writes the bones as the targets of the animation groups
                const container = LoadAssetContainerFromSerializedScene(
                    scene,
                    {
                        meshes: [
                            { ...mesh, name: "body", id: "body", uniqueId: 1 },
                            { ...mesh, name: "clothes", id: "clothes", uniqueId: 2 },
                        ],
                        skeletons: [
                            {
                                id: 1,
                                name: "skeleton",
                                bones: [
                                    { id: "hips-bone", index: 0, name: "hips", parentBoneIndex: -1, matrix: matrix(0) },
                                    { id: "arm-bone", index: 1, name: "arm", parentBoneIndex: 0, matrix: matrix(1) },
                                ],
                            },
                        ],
                        animationGroups: [
                            {
                                name: "walk",
                                from: 0,
                                to: 60,
                                targetedAnimations: ["hips-bone", "arm-bone"].map((targetId, index) => ({
                                    targetId,
                                    animation: {
                                        name: "_matrix",
                                        property: "_matrix",
                                        dataType: Animation.ANIMATIONTYPE_MATRIX,
                                        framePerSecond: 60,
                                        loopBehavior: Animation.ANIMATIONLOOPMODE_CYCLE,
                                        keys: [
                                            { frame: 0, values: matrix(index) },
                                            { frame: 60, values: matrix(index + 3) },
                                        ],
                                    },
                                })),
                            },
                        ],
                    },
                    ""
                );
                const [skeleton] = container.skeletons;
                const [walk] = container.animationGroups;
                expect(walk.targetedAnimations.map(({ target }) => target)).toEqual(skeleton.bones);

                const first = container.instantiateModelsToScene();
                const second = container.instantiateModelsToScene();
                play(first);

                const heights = (skeleton: Skeleton) => skeleton.bones.map((bone) => bone.getLocalMatrix().getTranslation().y);
                expect(first.skeletons).toHaveLength(1);
                expect(first.rootNodes.map((node) => (node as Mesh).skeleton)).toEqual([first.skeletons[0], first.skeletons[0]]);
                expect(heights(first.skeletons[0])).toEqual([3, 4]);
                expect(heights(second.skeletons[0])).toEqual([0, 1]);
                expect(heights(skeleton)).toEqual([0, 1]);
                expect(walk.targetedAnimations.map(({ target }) => target)).toEqual(skeleton.bones);
            });

            it("move the shared skeleton when the predicate keeps it from being cloned", () => {
                const mesh = CreateBox("body", {}, scene);
                const skeleton = new Skeleton("skeleton", "skeleton", scene);
                const bone = new Bone("hips", skeleton, null, Matrix.Identity());
                mesh.skeleton = skeleton;
                const group = new AnimationGroup("walk", scene);
                const animation = new Animation("walk", "position.x", 60, Animation.ANIMATIONTYPE_FLOAT);
                animation.setKeys([
                    { frame: 0, value: 0 },
                    { frame: 60, value: 1 },
                ]);
                group.addTargetedAnimation(animation, bone);
                const container = new AssetContainer(scene);
                container.moveAllFromScene();

                const entries = container.instantiateModelsToScene(undefined, false, { predicate: (entity) => entity !== skeleton });
                expect((entries.rootNodes[0] as Mesh).skeleton).toBe(skeleton);
                expect(entries.animationGroups[0].targetedAnimations[0].target).toBe(bone);
            });

            it("reach every clone of the meshes that share a morph target manager", () => {
                const face = CreateBox("face", {}, scene);
                face.morphTargetManager = new MorphTargetManager(scene);
                const smile = new MorphTarget("smile", 0, scene);
                face.morphTargetManager.addTarget(smile);
                face.clone("outline");
                const group = new AnimationGroup("smile", scene);
                const animation = new Animation("smile", "influence", 60, Animation.ANIMATIONTYPE_FLOAT);
                animation.setKeys([
                    { frame: 0, value: 0 },
                    { frame: 60, value: 1 },
                ]);
                group.addTargetedAnimation(animation, smile);
                const container = new AssetContainer(scene);
                container.moveAllFromScene();

                const entries = container.instantiateModelsToScene();
                play(entries);
                const managers = entries.rootNodes.map((node) => (node as Mesh).morphTargetManager!);
                expect(managers.map((manager) => manager.getTarget(0).influence)).toEqual([1, 1]);
                expect(smile.influence).toBe(0);
                expect(scene.morphTargetManagers).toEqual([managers[0]]);

                entries.dispose();
                expect(scene.morphTargetManagers).toEqual([]);
            });
        });
    });
});
