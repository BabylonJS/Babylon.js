import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NullEngine } from "core/Engines/nullEngine";
import { type Light } from "core/Lights/light";
import { PointLight } from "core/Lights/pointLight";
import { Vector3 } from "core/Maths/math.vector";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";

// A material uses the first maxSimultaneousLights lights of the light list of a mesh, so the order of the list decides which lights are seen.
describe("Order of the lights of a mesh", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: AbstractMesh;
    let lamps: Light[];

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        mesh = CreateBox("box", {}, scene);
        lamps = ["1", "2", "3", "4", "5"].map((name) => new PointLight(name, Vector3.Zero(), scene));
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const namesOf = (lights: Light[]) => lights.map((light) => light.name).join("");

    it.each<[string, (lamp: Light) => void, (lamp: Light) => void]>([
        ["disabled and enabled", (lamp) => lamp.setEnabled(false), (lamp) => lamp.setEnabled(true)],
        ["kept from the mesh with excludedMeshes", (lamp) => (lamp.excludedMeshes = [mesh]), (lamp) => (lamp.excludedMeshes = [])],
        ["kept from the mesh with a layer mask", (lamp) => (lamp.includeOnlyWithLayerMask = 0x10000000), (lamp) => (lamp.includeOnlyWithLayerMask = 0)],
    ])("puts a light back at its place after it was %s", (_name, remove, restore) => {
        for (const lamp of [lamps[0], lamps[2], lamps[4]]) {
            const others = namesOf(lamps.filter((other) => other !== lamp));

            remove(lamp);
            expect(namesOf(mesh.lightSources)).toBe(others);

            restore(lamp);
            expect(namesOf(mesh.lightSources)).toBe("12345");
        }
    });

    it("keeps the order of the lights that were enabled in another order", () => {
        lamps.forEach((lamp) => lamp.setEnabled(false));
        for (const index of [3, 0, 4, 2, 1]) {
            lamps[index].setEnabled(true);
        }

        expect(namesOf(mesh.lightSources)).toBe("12345");
    });

    it("applies the render priority to the meshes that already exist", () => {
        lamps[4].renderPriority = 2;
        lamps[2].renderPriority = 1;

        expect(namesOf(scene.lights)).toBe("53124");
        expect(namesOf(mesh.lightSources)).toBe("53124");
        expect(namesOf(CreateBox("later", {}, scene).lightSources)).toBe("53124");

        lamps[4].setEnabled(false);
        lamps[4].setEnabled(true);
        expect(namesOf(mesh.lightSources)).toBe("53124");
    });
});
