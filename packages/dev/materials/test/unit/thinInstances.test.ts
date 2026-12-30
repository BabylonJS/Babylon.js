/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { type Material } from "core/Materials/material";
import { Texture } from "core/Materials/Textures/texture";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import "core/Meshes/thinInstanceMesh";
import { Scene } from "core/scene";
import { CellMaterial } from "materials/cell/cellMaterial";
import { FireMaterial } from "materials/fire/fireMaterial";
import { FurMaterial } from "materials/fur/furMaterial";
import { GradientMaterial } from "materials/gradient/gradientMaterial";
import { GridMaterial } from "materials/grid/gridMaterial";
import { LavaMaterial } from "materials/lava/lavaMaterial";
import { MixMaterial } from "materials/mix/mixMaterial";
import { NormalMaterial } from "materials/normal/normalMaterial";
import { ShadowOnlyMaterial } from "materials/shadowOnly/shadowOnlyMaterial";
import { SimpleMaterial } from "materials/simple/simpleMaterial";
import { TerrainMaterial } from "materials/terrain/terrainMaterial";
import { TriPlanarMaterial } from "materials/triPlanar/triPlanarMaterial";
import { WaterMaterial } from "materials/water/waterMaterial";

const CreateTexture = (scene: Scene) => new Texture("texture.png", scene);

const Materials: { [name: string]: (scene: Scene) => Material } = {
    CellMaterial: (scene) => new CellMaterial("material", scene),
    FireMaterial: (scene) => new FireMaterial("material", scene),
    FurMaterial: (scene) => new FurMaterial("material", scene),
    GradientMaterial: (scene) => new GradientMaterial("material", scene),
    GridMaterial: (scene) => new GridMaterial("material", scene),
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
    ShadowOnlyMaterial: (scene) => new ShadowOnlyMaterial("material", scene),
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

describe("Thin instances with the materials of the library", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        engine.getCaps().instancedArrays = true;
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        scene.updateTransformMatrix();
        new DirectionalLight("light", new Vector3(0, -1, 0), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it.each(Object.keys(Materials))("%s moves the thin instances with their mesh", async (name) => {
        const mesh = CreateBox("box", { size: 1 }, scene);
        mesh.position.x = 5;
        mesh.thinInstanceAdd(Matrix.Identity());
        const material = Materials[name](scene);
        mesh.material = material;
        const subMesh = mesh.subMeshes[0];

        await vi.waitFor(() => expect(material.isReadyForSubMesh(mesh, subMesh, true)).toBe(true));

        const effect = subMesh.effect!;
        const setMatrix = vi.spyOn(effect, "setMatrix");
        const world = mesh.computeWorldMatrix(true);
        material.bindForSubMesh(world, mesh, subMesh);

        // Without this define, the shader takes the matrices of the instances as world matrices
        expect(effect.defines).toContain("#define THIN_INSTANCES");
        expect(setMatrix).toHaveBeenCalledWith("world", world);
    });
});
