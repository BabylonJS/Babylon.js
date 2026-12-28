import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { EnvironmentHelper, type IEnvironmentHelperOptions } from "core/Helpers/environmentHelper";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

describe("EnvironmentHelper", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        engine.dispose();
    });

    // no texture is loaded: the textures are given, and the environment texture is not set up
    const createHelper = (options: Partial<IEnvironmentHelperOptions>) =>
        new EnvironmentHelper({ groundTexture: new BaseTexture(scene), skyboxTexture: new BaseTexture(scene), setupImageProcessing: false, ...options }, scene);

    const meshSize = (mesh: Mesh) => {
        mesh.computeWorldMatrix(true);
        const extendSize = mesh.getBoundingInfo().boundingBox.extendSize;
        return { x: extendSize.x * 2, y: extendSize.y * 2, z: extendSize.z * 2 };
    };

    describe("updateOptions", () => {
        it("resizes the ground and the skybox to the new sizes, keeping the meshes and their settings", () => {
            const helper = createHelper({ sizeAuto: false, groundSize: 10, skyboxSize: 20, enableGroundShadow: true });
            const ground = helper.ground!;
            const skybox = helper.skybox!;
            const groundMaterial = helper.groundMaterial;
            const skyboxMaterial = helper.skyboxMaterial;
            expect(meshSize(ground).x).toBeCloseTo(10);
            expect(meshSize(skybox).x).toBeCloseTo(20);
            const meshCount = scene.meshes.length;
            const geometryCount = scene.geometries.length;

            helper.updateOptions({ groundSize: 30, skyboxSize: 40 });

            expect(helper.ground).toBe(ground);
            expect(helper.skybox).toBe(skybox);
            expect(meshSize(ground).x).toBeCloseTo(30);
            expect(meshSize(ground).y).toBeCloseTo(30);
            expect(meshSize(skybox).x).toBeCloseTo(40);
            expect(meshSize(skybox).y).toBeCloseTo(40);
            expect(meshSize(skybox).z).toBeCloseTo(40);
            expect(ground.material).toBe(groundMaterial);
            expect(skybox.material).toBe(skyboxMaterial);
            expect(ground.receiveShadows).toBe(true);
            expect(ground.parent).toBe(helper.rootMesh);
            expect(skybox.parent).toBe(helper.rootMesh);
            expect(scene.meshes.length).toBe(meshCount);
            expect(scene.geometries.length).toBe(geometryCount);

            // and back
            helper.updateOptions({ groundSize: 10, skyboxSize: 20 });
            expect(meshSize(ground).x).toBeCloseTo(10);
            expect(meshSize(skybox).x).toBeCloseTo(20);
            expect(scene.meshes.length).toBe(meshCount);
            expect(scene.geometries.length).toBe(geometryCount);
        });

        it("resizes the ground and the skybox to the scene when sizeAuto is set", () => {
            const box = CreateBox("box", { size: 4 }, scene);
            const helper = createHelper({ groundSize: 1, skyboxSize: 1 });
            const ground = helper.ground!;
            const skybox = helper.skybox!;
            const groundSize = meshSize(ground).x;
            const skyboxSize = meshSize(skybox).x;
            expect(groundSize).toBeGreaterThan(4);

            box.scaling.setAll(3);
            box.computeWorldMatrix(true);
            helper.updateOptions({});

            expect(helper.ground).toBe(ground);
            expect(meshSize(ground).x).toBeCloseTo(groundSize * 3, 4);
            expect(meshSize(skybox).x).toBeCloseTo(skyboxSize * 3, 4);
            expect(helper.rootMesh.position.y).toBeCloseTo(-6);
        });

        it("keeps the sizes it was created with in a scene with no other mesh, until one is added and removed", () => {
            const helper = createHelper({});
            const ground = helper.ground!;
            const skybox = helper.skybox!;
            expect(meshSize(ground).x).toBeCloseTo(15);
            expect(meshSize(skybox).x).toBeCloseTo(20);

            // the ground and the skybox of the helper are not meshes of the scene to fit
            helper.updateOptions({});
            expect(meshSize(ground).x).toBeCloseTo(15);
            expect(meshSize(skybox).x).toBeCloseTo(20);
            expect(helper.rootMesh.position.asArray()).toEqual([0, 0, 0]);

            const box = CreateBox("box", { size: 20 }, scene);
            helper.updateOptions({});
            expect(meshSize(ground).x).toBeGreaterThan(20);
            expect(helper.rootMesh.position.y).toBeCloseTo(-10);

            box.dispose();
            helper.updateOptions({});
            expect(meshSize(ground).x).toBeCloseTo(15);
            expect(meshSize(skybox).x).toBeCloseTo(20);
            expect(helper.rootMesh.position.asArray()).toEqual([0, 0, 0]);
        });

        const meshesOutsideTheExtents: [string, (scene: Scene) => Mesh][] = [
            ["a mesh without geometry", (scene) => new Mesh("root", scene)],
            [
                "a mesh at infinite distance",
                (scene) => {
                    const box = CreateBox("box", { size: 20 }, scene);
                    box.infiniteDistance = true;
                    return box;
                },
            ],
        ];
        for (const [description, createMesh] of meshesOutsideTheExtents) {
            it(`does not fit ${description}, which has no extents`, () => {
                const helper = createHelper({});
                createMesh(scene);

                helper.updateOptions({});

                expect(meshSize(helper.ground!).x).toBeCloseTo(15);
                expect(meshSize(helper.skybox!).x).toBeCloseTo(20);
                expect(helper.rootMesh.position.asArray()).toEqual([0, 0, 0]);
            });
        }

        it("leaves the clones of the ground and the skybox at their size", () => {
            const box = CreateBox("box", { size: 4 }, scene);
            const helper = createHelper({});
            // detached from the helper root, which moves with the scene extents they are part of
            const groundClone = helper.ground!.clone("groundClone");
            groundClone.parent = null;
            const skyboxClone = helper.skybox!.clone("skyboxClone");
            skyboxClone.parent = null;
            const groundCloneSize = meshSize(groundClone).x;
            const skyboxCloneSize = meshSize(skyboxClone).x;

            // the clones are meshes of the scene: the sizes fit them once, then stay
            helper.updateOptions({});
            const groundSize = meshSize(helper.ground!).x;
            const skyboxSize = meshSize(helper.skybox!).x;
            expect(groundSize).toBeGreaterThan(groundCloneSize);
            helper.updateOptions({});
            helper.updateOptions({});
            expect(meshSize(helper.ground!).x).toBeCloseTo(groundSize);
            expect(meshSize(helper.skybox!).x).toBeCloseTo(skyboxSize);
            expect(meshSize(groundClone).x).toBeCloseTo(groundCloneSize);
            expect(meshSize(skyboxClone).x).toBeCloseTo(skyboxCloneSize);

            box.scaling.setAll(100);
            box.computeWorldMatrix(true);
            helper.updateOptions({});
            expect(meshSize(helper.ground!).x).toBeGreaterThan(400);
            expect(meshSize(groundClone).x).toBeCloseTo(groundCloneSize);
            expect(meshSize(skyboxClone).x).toBeCloseTo(skyboxCloneSize);
        });

        it("keeps the ground mirror render list and moves its plane with the ground", () => {
            const box = CreateBox("box", { size: 2 }, scene);
            const helper = createHelper({ sizeAuto: false, groundSize: 10, enableGroundMirror: true, rootPosition: new Vector3(0, 1, 0) });
            const mirror = helper.groundMirror!;
            expect(mirror.renderList!.length).toBe(1);
            expect(mirror.renderList![0]).toBe(box);
            expect(mirror.mirrorPlane.d).toBeCloseTo(1);

            helper.updateOptions({ groundSize: 20, rootPosition: new Vector3(0, -2, 0) });

            expect(helper.groundMirror).toBe(mirror);
            expect(helper.groundMaterial!.reflectionTexture).toBe(mirror);
            expect(mirror.renderList!.length).toBe(1);
            expect(mirror.renderList![0]).toBe(box);
            expect(meshSize(helper.ground!).x).toBeCloseTo(20);
            expect(helper.rootMesh.position.y).toBeCloseTo(-2);
            expect(mirror.mirrorPlane.d).toBeCloseTo(-2);
        });

        it("creates a ground of the current size when it was removed and comes back", () => {
            const helper = createHelper({ sizeAuto: false, groundSize: 10 });
            helper.updateOptions({ createGround: false });
            expect(helper.ground).toBeNull();

            helper.updateOptions({ createGround: true, groundSize: 25 });
            expect(meshSize(helper.ground!).x).toBeCloseTo(25);

            helper.ground!.dispose();
            helper.updateOptions({ groundSize: 5 });
            expect(meshSize(helper.ground!).x).toBeCloseTo(5);
        });
    });

    it("disposes its meshes after the sizes changed", () => {
        const box = CreateBox("box", { size: 2 }, scene);
        const geometryCount = scene.geometries.length;
        const helper = createHelper({ sizeAuto: false, groundSize: 10, skyboxSize: 20, enableGroundMirror: true });
        helper.updateOptions({ groundSize: 30, skyboxSize: 40 });

        helper.dispose();

        expect(scene.meshes).toEqual([box]);
        expect(scene.geometries.length).toBe(geometryCount);
        expect(scene.materials.filter((material) => material.name.startsWith("Background"))).toEqual([]);
    });
});
