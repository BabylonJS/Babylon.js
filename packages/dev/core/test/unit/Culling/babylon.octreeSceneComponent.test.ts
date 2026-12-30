import { ArcRotateCamera } from "core/Cameras/arcRotateCamera";
import { OctreeSceneComponent } from "core/Culling/Octrees/octreeSceneComponent";
import { Ray } from "core/Culling/ray";
import { Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import "core/Materials/standardMaterial";
import { Vector3 } from "core/Maths/math.vector";
import { Mesh } from "core/Meshes/mesh";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import { Scene } from "core/scene";

describe("OctreeSceneComponent", () => {
    describe("getActiveMeshCandidates", () => {
        let engine: Engine;
        let scene: Scene;

        const boxPositions = [
            [0, 1, 0],
            [1, 0, 1],
            [0, 0, 0],
            [0, 1, 1],
            [1, 1, 0],
            [1, 5, 1],
            [1, 1, 1],
            [1, -1, -1],
            [-1, 5, 1],
            [-1, -5, 1],
            [0, 8, 0],
            [8, 0, 8],
            [0, 0, 0],
            [0, 8, 8],
            [8, 8, 0],
            [8, 5, 8],
            [8, 8, 8],
            [8, -8, -8],
            [-4, 9, 4],
            [-4, -9, 4],
            [0, 4, 0],
            [-4, 0, 4],
            [0, 0, 0],
            [0, 4, 4],
            [-4, 4, 0],
            [-4, 9, 4],
            [-4, 4, 4],
            [-4, -4, -4],
            [4, 9, 4],
            [4, -9, 4],
        ];

        beforeEach(function () {
            engine = new NullEngine({
                renderHeight: 256,
                renderWidth: 256,
                textureSize: 256,
                deterministicLockstep: false,
                lockstepMaxSteps: 1,
            });
            scene = new Scene(engine);

            new ArcRotateCamera("Camera", 0, Math.PI / 2, 5, new Vector3(0, 0, 0), scene);
        });

        afterEach(function () {
            engine.dispose();
        });

        it("should return nothing if scene has no meshes", () => {
            const component = new OctreeSceneComponent(scene);
            const activeMeshes = component.getActiveMeshCandidates();

            expect(activeMeshes.length).toEqual(0);
        });

        it("should return all items when octree didn't created", () => {
            boxPositions.forEach((pos, i) => {
                MeshBuilder.CreateBox(`box_${i}`, { size: 1 }, scene).position.set(pos[0], pos[1], pos[2]);
            });
            scene.render();

            const component = new OctreeSceneComponent(scene);
            const activeMeshes = component.getActiveMeshCandidates();

            expect(activeMeshes.length).toEqual(30);
        });

        it("should return part of all items by created octree with maxCapacity 4", () => {
            boxPositions.forEach((pos, i) => {
                MeshBuilder.CreateBox(`box_${i}`, { size: 1 }, scene).position.set(pos[0], pos[1], pos[2]);
            });
            scene.render();

            const component = new OctreeSceneComponent(scene);
            scene.createOrUpdateSelectionOctree(4);

            const activeMeshes = component.getActiveMeshCandidates();

            expect(activeMeshes.length).toEqual(22);
            expect(activeMeshes.data.filter(Boolean).map((x) => x.id)).toEqual([
                "box_27",
                "box_2",
                "box_7",
                "box_12",
                "box_22",
                "box_9",
                "box_21",
                "box_1",
                "box_24",
                "box_0",
                "box_4",
                "box_20",
                "box_8",
                "box_26",
                "box_3",
                "box_5",
                "box_6",
                "box_23",
                "box_17",
                "box_11",
                "box_29",
                "box_14",
            ]);
        });

        it("should return part of all items by created octree with maxCapacity 6", () => {
            boxPositions.forEach((pos, i) => {
                MeshBuilder.CreateBox(`box_${i}`, { size: 1 }, scene).position.set(pos[0], pos[1], pos[2]);
            });
            scene.render();

            const component = new OctreeSceneComponent(scene);
            scene.createOrUpdateSelectionOctree(6);

            const activeMeshes = component.getActiveMeshCandidates();

            expect(activeMeshes.length).toEqual(25);
            expect(activeMeshes.data.filter(Boolean).map((x) => x.id)).toEqual([
                "box_2",
                "box_7",
                "box_12",
                "box_22",
                "box_27",
                "box_9",
                "box_21",
                "box_1",
                "box_24",
                "box_0",
                "box_4",
                "box_20",
                "box_8",
                "box_26",
                "box_3",
                "box_5",
                "box_6",
                "box_23",
                "box_17",
                "box_11",
                "box_29",
                "box_14",
                "box_15",
                "box_16",
                "box_28",
            ]);
        });
    });

    describe("scene.getActiveMeshCandidates", () => {
        let engine: Engine;
        let scene: Scene;

        beforeEach(() => {
            engine = new NullEngine();
            scene = new Scene(engine);
        });

        afterEach(() => {
            scene.dispose();
            engine.dispose();
        });

        it("keeps a custom function when a submesh octree is created", () => {
            const custom = () => scene._getDefaultMeshCandidates();
            scene.getActiveMeshCandidates = custom;

            MeshBuilder.CreateGround("ground", { width: 10, height: 10, subdivisions: 4 }, scene).createOrUpdateSubmeshesOctree();

            expect(scene.getActiveMeshCandidates).toBe(custom);
        });

        it("selects with the octree of the scene, also when a submesh octree was created before", () => {
            const ground = MeshBuilder.CreateGround("ground", { width: 10, height: 10, subdivisions: 4 }, scene);
            ground.createOrUpdateSubmeshesOctree();
            new ArcRotateCamera("Camera", 0, Math.PI / 2, 5, Vector3.Zero(), scene);
            scene.render();

            const octree = scene.createOrUpdateSelectionOctree();

            expect(scene.getActiveMeshCandidates()).toBe(octree.select(scene.frustumPlanes));
        });

        it("keeps a function set between the submesh octree and the octree of the scene", () => {
            MeshBuilder.CreateGround("ground", { width: 10, height: 10, subdivisions: 4 }, scene).createOrUpdateSubmeshesOctree();
            const custom = () => scene._getDefaultMeshCandidates();
            scene.getActiveMeshCandidates = custom;

            scene.createOrUpdateSelectionOctree();

            expect(scene.getActiveMeshCandidates).toBe(custom);
        });

        it.each([true, false])("replaces a function set before with the octree of the scene (submesh octree created in between: %s)", (withSubmeshOctree) => {
            const custom = () => scene._getDefaultMeshCandidates();
            scene.getActiveMeshCandidates = custom;
            const ground = MeshBuilder.CreateGround("ground", { width: 10, height: 10, subdivisions: 4 }, scene);
            if (withSubmeshOctree) {
                ground.createOrUpdateSubmeshesOctree();
            }

            scene.createOrUpdateSelectionOctree();

            expect(scene.getActiveMeshCandidates).not.toBe(custom);
        });

        it("keeps a function set after the octree of the scene when that octree is updated", () => {
            MeshBuilder.CreateBox("box", { size: 1 }, scene);
            scene.createOrUpdateSelectionOctree();
            const custom = () => scene._getDefaultMeshCandidates();
            scene.getActiveMeshCandidates = custom;

            scene.createOrUpdateSelectionOctree();

            expect(scene.getActiveMeshCandidates).toBe(custom);
        });
    });

    describe("picking with a submesh octree", () => {
        it("should not hit a mesh when the ray only crosses empty blocks", () => {
            const engine = new NullEngine();
            const scene = new Scene(engine);

            // Two boxes at opposite corners of the bounding box of the merged mesh, each with its own submesh
            const corners = [-8, 8].map((position) => {
                const box = MeshBuilder.CreateBox("box", { size: 2 }, scene);
                box.position.setAll(position);
                return box;
            });
            const mesh = Mesh.MergeMeshes(corners, true, true, undefined, true)!;
            mesh.createOrUpdateSubmeshesOctree();
            const wall = MeshBuilder.CreateBox("wall", { width: 40, height: 40, depth: 1 }, scene);
            wall.position.z = 20;
            wall.computeWorldMatrix(true);

            const throughBox = new Ray(new Vector3(8, 8, -20), Vector3.Forward());
            expect(throughBox.intersectsMesh(mesh).pickedPoint!.z).toBeCloseTo(7);
            expect(scene.pickWithRay(throughBox)!.pickedMesh!.id).toBe(mesh.id);

            const betweenBoxes = new Ray(new Vector3(-6, 6, -20), Vector3.Forward());
            expect(betweenBoxes.intersectsMesh(mesh).hit).toBe(false);
            const pick = scene.pickWithRay(betweenBoxes)!;
            expect(pick.pickedMesh!.id).toBe(wall.id);
            expect(pick.pickedPoint!.z).toBeCloseTo(19.5);

            scene.dispose();
            engine.dispose();
        });
    });
});
