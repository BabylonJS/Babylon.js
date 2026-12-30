import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { LoadSceneAsync } from "core/Loading/sceneLoader";
import { Vector3 } from "core/Maths/math.vector";
import { type Mesh } from "core/Meshes/mesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { SceneSerializer } from "core/Misc/sceneSerializer";
import { Scene } from "core/scene";
import "core/Collisions/collisionCoordinator";
import "core/Loading/Plugins/babylonFileLoader";
import "core/Meshes/instancedMesh";

describe("Mesh collision settings serialization", () => {
    let engine: NullEngine;
    let scene: Scene;
    let player: Mesh;
    let wall: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        player = CreateBox("player", {}, scene);
        player.ellipsoid = new Vector3(0.5, 0.5, 0.5);
        wall = CreateBox("wall", { width: 10, height: 10, depth: 1 }, scene);
        wall.position.z = 3;
        wall.checkCollisions = true;
    });

    afterEach(() => {
        engine.dispose();
    });

    async function SaveAndLoadAsync(change?: (parsedMesh: any) => void): Promise<Scene> {
        const serialized = await SceneSerializer.SerializeAsync(scene);
        serialized.meshes.forEach((parsedMesh: any) => change?.(parsedMesh));
        return await LoadSceneAsync("data:" + JSON.stringify(serialized), engine);
    }

    function MoveThroughWall(target: Scene): number {
        for (const mesh of target.meshes) {
            mesh.computeWorldMatrix(true);
        }
        const mover = target.getMeshByName("player")!;
        mover.moveWithCollisions(new Vector3(0, 0, 6));
        return mover.position.z;
    }

    it("keeps the collision group and mask when a scene is saved and loaded", async () => {
        player.collisionMask = 1;
        wall.collisionGroup = 2;

        const loaded = await SaveAndLoadAsync();

        expect(loaded.getMeshByName("player")!.collisionMask).toBe(1);
        expect(loaded.getMeshByName("wall")!.collisionGroup).toBe(2);
        // The player ignores the wall in both scenes
        expect(MoveThroughWall(scene)).toBeCloseTo(6);
        expect(MoveThroughWall(loaded)).toBeCloseTo(6);
    });

    it("keeps the collision response and retry count when a scene is saved and loaded", async () => {
        player.collisionResponse = false;
        player.collisionRetryCount = 5;

        const loadedPlayer = (await SaveAndLoadAsync()).getMeshByName("player")!;

        expect(loadedPlayer.collisionResponse).toBe(false);
        expect(loadedPlayer.collisionRetryCount).toBe(5);
    });

    it("keeps the collision settings of an instance when a scene is saved and loaded", async () => {
        const door = wall.createInstance("door");
        door.checkCollisions = true;
        door.collisionMask = 4;
        door.collisionGroup = 2;
        door.collisionResponse = false;
        door.collisionRetryCount = 5;

        const loaded = await SaveAndLoadAsync();

        const loadedDoor = loaded.getMeshByName("door")!;
        expect(loadedDoor.collisionMask).toBe(4);
        expect(loadedDoor.collisionGroup).toBe(2);
        expect(loadedDoor.collisionResponse).toBe(false);
        expect(loadedDoor.collisionRetryCount).toBe(5);
        // The settings of the mesh it was created from are separate
        expect(loaded.getMeshByName("wall")!.collisionGroup).toBe(-1);
    });

    it("keeps the defaults for data saved without these values", async () => {
        wall.createInstance("door");

        const loaded = await SaveAndLoadAsync((parsedMesh) => {
            for (const parsed of [parsedMesh, ...parsedMesh.instances]) {
                delete parsed.collisionMask;
                delete parsed.collisionGroup;
                delete parsed.collisionResponse;
                delete parsed.collisionRetryCount;
            }
        });

        for (const name of ["player", "door"]) {
            const mesh = loaded.getMeshByName(name)!;
            expect(mesh.collisionMask).toBe(-1);
            expect(mesh.collisionGroup).toBe(-1);
            expect(mesh.collisionResponse).toBe(true);
            expect(mesh.collisionRetryCount).toBe(3);
        }
        expect(MoveThroughWall(loaded)).toBeLessThan(2.1);
    });
});
