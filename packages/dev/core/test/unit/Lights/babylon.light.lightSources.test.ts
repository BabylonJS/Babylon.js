import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { ClusteredLightContainer } from "core/Lights/Clustered/clusteredLightContainer";
import { PointLight } from "core/Lights/pointLight";
import { Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/instancedMesh";
import { type Mesh } from "core/Meshes/mesh";
import { TransformNode } from "core/Meshes/transformNode";
import { Scene } from "core/scene";

describe("Light sources of the meshes", () => {
    let engine: NullEngine;
    let scene: Scene;
    let meshes: Mesh[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        meshes = ["a", "b", "c", "d"].map((name) => CreateBox(name, {}, scene));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    const createLight = (name: string) => new PointLight(name, Vector3.Zero(), scene);
    const litMeshes = (light: PointLight) =>
        scene.meshes
            .filter((mesh) => mesh.lightSources.includes(light))
            .map((mesh) => mesh.name)
            .join("");
    const lightsOf = (mesh: AbstractMesh) => mesh.lightSources.map((light) => light.name).join("");

    describe("includedOnlyMeshes", () => {
        it("lights the listed meshes, and every mesh when the list is empty", () => {
            const light = createLight("1");
            expect(litMeshes(light)).toBe("abcd");

            light.includedOnlyMeshes.push(meshes[1]);
            expect(litMeshes(light)).toBe("b");

            light.includedOnlyMeshes.push(meshes[3], meshes[0]);
            expect(litMeshes(light)).toBe("abd");

            light.includedOnlyMeshes.splice(0, 2);
            expect(litMeshes(light)).toBe("a");

            light.includedOnlyMeshes.splice(0, 1);
            expect(litMeshes(light)).toBe("abcd");
        });

        it("checks only the meshes that are added or removed", () => {
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0]);

            const resync = vi.spyOn(meshes[3], "_resyncLightSource");
            light.includedOnlyMeshes.push(meshes[1]);
            light.includedOnlyMeshes.push(meshes[2]);
            light.includedOnlyMeshes.splice(1, 1);

            expect(resync).not.toHaveBeenCalled();
            expect(litMeshes(light)).toBe("ac");
        });

        it("notices on the next change that the length of the list was set", () => {
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0], meshes[1], meshes[2]);

            light.includedOnlyMeshes.length = 2;
            light.includedOnlyMeshes.push(meshes[3]);
            expect(litMeshes(light)).toBe("abd");

            light.includedOnlyMeshes.length = 0;
            light.includedOnlyMeshes.push(meshes[2]);
            expect(litMeshes(light)).toBe("c");
        });

        it("notices pop, shift and unshift on the next change", () => {
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0], meshes[1], meshes[2]);

            expect(light.includedOnlyMeshes.pop()).toBe(meshes[2]);
            light.includedOnlyMeshes.push(meshes[3]);
            expect(litMeshes(light)).toBe("abd");

            expect(light.includedOnlyMeshes.shift()).toBe(meshes[0]);
            expect(light.includedOnlyMeshes.unshift(meshes[2])).toBe(3);
            light.includedOnlyMeshes.splice(1, 1);
            expect(litMeshes(light)).toBe("cd");
        });

        it("does not update the other meshes when the list is emptied and filled again", () => {
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0]);

            const markAsLightDirty = vi.spyOn(meshes[3], "_markSubMeshesAsLightDirty");
            light.includedOnlyMeshes.length = 0;
            light.includedOnlyMeshes.push(meshes[1]);
            light.includedOnlyMeshes.pop();
            light.includedOnlyMeshes.push(meshes[2]);

            expect(markAsLightDirty).not.toHaveBeenCalled();
            expect(litMeshes(light)).toBe("c");
        });

        it("does not bring back a removed or disposed light when the list is emptied", () => {
            const removed = createLight("1");
            const disposed = createLight("2");
            removed.includedOnlyMeshes.push(meshes[0]);
            disposed.includedOnlyMeshes.push(meshes[0]);

            scene.removeLight(removed);
            removed.includedOnlyMeshes.shift();
            disposed.dispose();
            disposed.includedOnlyMeshes.pop();
            expect(meshes.map(lightsOf)).toEqual(["", "", "", ""]);
        });

        it("accepts entries without light sources", () => {
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0]);

            light.includedOnlyMeshes.push(scene.getMeshByName("missing")!, new TransformNode("node", scene) as unknown as AbstractMesh, meshes[1]);
            expect(litMeshes(light)).toBe("ab");

            light.includedOnlyMeshes.splice(1, 2);
            expect(litMeshes(light)).toBe("ab");
        });

        it("does not light the meshes directly when the light is in a clustered container", () => {
            vi.spyOn(ClusteredLightContainer, "IsLightSupported").mockReturnValue(true);
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0], meshes[1]);
            new ClusteredLightContainer("cluster", [], scene).addLight(light);
            expect(litMeshes(light)).toBe("");

            light.includedOnlyMeshes.push(meshes[2]);
            light.includedOnlyMeshes.splice(0, 1);
            expect(litMeshes(light)).toBe("");
        });

        it("forgets the disposed meshes", () => {
            const light = createLight("1");
            light.includedOnlyMeshes.push(meshes[0], meshes[1]);

            meshes[0].dispose();
            expect(litMeshes(light)).toBe("b");

            meshes[1].dispose();
            expect(litMeshes(light)).toBe("cd");
        });
    });

    describe("excludedMeshes", () => {
        it("checks only the meshes that are added or removed", () => {
            const light = createLight("1");

            const resync = vi.spyOn(meshes[3], "_resyncLightSource");
            light.excludedMeshes.push(meshes[0]);
            light.excludedMeshes.splice(0, 1);

            expect(resync).not.toHaveBeenCalled();
            expect(litMeshes(light)).toBe("abcd");
        });
    });

    describe("addLight", () => {
        it("updates the meshes when the length of a list was set before", () => {
            const first = createLight("1");
            const second = createLight("2");
            first.includedOnlyMeshes.push(meshes[0]);
            second.excludedMeshes.push(meshes[0], meshes[1]);
            expect(meshes.map(lightsOf)).toEqual(["1", "", "2", "2"]);

            first.includedOnlyMeshes.length = 0;
            second.excludedMeshes.length = 1;
            createLight("3");
            expect(meshes.map(lightsOf)).toEqual(["13", "123", "123", "123"]);
        });

        it("updates the meshes when pop, shift or unshift was used before", () => {
            const light = createLight("1");
            light.excludedMeshes.push(meshes[0], meshes[1], meshes[2]);

            light.excludedMeshes.pop();
            light.excludedMeshes.unshift(meshes[3]);
            createLight("2");
            expect(litMeshes(light)).toBe("c");

            light.excludedMeshes.shift();
            createLight("3");
            expect(litMeshes(light)).toBe("cd");
        });

        it("keeps the lights of a mesh in the order of the lights of the scene", () => {
            const first = createLight("1");
            createLight("2");
            first.setEnabled(false);
            first.setEnabled(true);

            createLight("3");
            expect(meshes.map(lightsOf)).toEqual(["123", "123", "123", "123"]);
        });

        it("does not check the other lights again", () => {
            const light = createLight("1");
            const canAffectMesh = vi.spyOn(light, "canAffectMesh");

            createLight("2");
            expect(canAffectMesh).not.toHaveBeenCalled();
            expect(meshes.map(lightsOf)).toEqual(["12", "12", "12", "12"]);
        });

        it("adds a removed light only to the meshes it affects", () => {
            meshes[1].createInstance("instance");
            const light = createLight("1");
            light.excludedMeshes.push(meshes[1]);

            scene.removeLight(light);
            expect(litMeshes(light)).toBe("");

            scene.addLight(light);
            expect(litMeshes(light)).toBe("acd");
        });

        it("does not add a disabled light to the meshes", () => {
            const light = createLight("1");
            scene.removeLight(light);
            light.setEnabled(false);

            scene.addLight(light);
            expect(litMeshes(light)).toBe("");

            light.setEnabled(true);
            expect(litMeshes(light)).toBe("abcd");
        });

        it("marks the materials of the meshes as light dirty", () => {
            const markAsLightDirty = meshes.map((mesh) => vi.spyOn(mesh, "_markSubMeshesAsLightDirty"));
            const light = createLight("1");
            scene.removeLight(light);
            markAsLightDirty.forEach((spy) => spy.mockClear());

            scene.addLight(light);
            markAsLightDirty.forEach((spy) => expect(spy).toHaveBeenCalledTimes(1));
        });
    });
});
