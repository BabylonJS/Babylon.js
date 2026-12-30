/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { type PushMaterial } from "core/Materials/pushMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { CellMaterial } from "materials/cell/cellMaterial";
import { FurMaterial } from "materials/fur/furMaterial";
import { GradientMaterial } from "materials/gradient/gradientMaterial";
import { LavaMaterial } from "materials/lava/lavaMaterial";
import { MixMaterial } from "materials/mix/mixMaterial";
import { NormalMaterial } from "materials/normal/normalMaterial";
import { SimpleMaterial } from "materials/simple/simpleMaterial";
import { TerrainMaterial } from "materials/terrain/terrainMaterial";
import { TriPlanarMaterial } from "materials/triPlanar/triPlanarMaterial";
import { WaterMaterial } from "materials/water/waterMaterial";

const CreateTexture = (scene: Scene) => new Texture("texture.png", scene);

const Materials: { [name: string]: (scene: Scene) => PushMaterial & { maxSimultaneousLights: number } } = {
    CellMaterial: (scene) => new CellMaterial("material", scene),
    FurMaterial: (scene) => new FurMaterial("material", scene),
    GradientMaterial: (scene) => new GradientMaterial("material", scene),
    LavaMaterial: (scene) => new LavaMaterial("material", scene),
    MixMaterial: (scene) => {
        const material = new MixMaterial("material", scene);
        material.mixTexture1 = CreateTexture(scene);
        material.diffuseTexture1 = CreateTexture(scene);
        material.diffuseTexture2 = CreateTexture(scene);
        material.diffuseTexture3 = CreateTexture(scene);
        material.diffuseTexture4 = CreateTexture(scene);
        return material;
    },
    NormalMaterial: (scene) => new NormalMaterial("material", scene),
    SimpleMaterial: (scene) => new SimpleMaterial("material", scene),
    TerrainMaterial: (scene) => {
        const material = new TerrainMaterial("material", scene);
        material.mixTexture = CreateTexture(scene);
        material.diffuseTexture1 = CreateTexture(scene);
        material.diffuseTexture2 = CreateTexture(scene);
        material.diffuseTexture3 = CreateTexture(scene);
        return material;
    },
    TriPlanarMaterial: (scene) => new TriPlanarMaterial("material", scene),
    WaterMaterial: (scene) => new WaterMaterial("material", scene),
};

describe("maxSimultaneousLights of the materials of the library", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.updateTransformMatrix();
        for (let i = 0; i < 8; i++) {
            new DirectionalLight("light" + i, new Vector3(0, -1, 0), scene);
        }
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe.each(Object.keys(Materials))("%s", (name) => {
        it.each([1, 4, 6])("uses all the lights if the maximum is %i", async (count) => {
            const material = Materials[name](scene);
            material.maxSimultaneousLights = count;
            const mesh = CreateBox("box", { size: 1 }, scene);
            mesh.material = material;
            const subMesh = mesh.subMeshes[0];

            await vi.waitFor(() => expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true));

            // The lights that the fragment shader adds up
            const effect = subMesh.effect!;
            const included = Array.from(effect.fragmentSourceCode.matchAll(/vec4 diffuse(\d+) ?=/g), (match) => +match[1]);
            const computed = new Set(included.filter((index) => effect.defines.includes(`#define LIGHT${index}\n`)));

            // The lights that send their values to the shader
            const bound = new Set<number>();
            scene.lights.forEach((light, index) => vi.spyOn(light, "_bindLight").mockImplementation(() => bound.add(index)));
            material.bindForSubMesh(mesh.computeWorldMatrix(true), mesh, subMesh);

            const expected = new Set(Array.from({ length: count }, (_, index) => index));
            expect(computed).toEqual(expected);
            expect(bound).toEqual(expected);
        });
    });
});
