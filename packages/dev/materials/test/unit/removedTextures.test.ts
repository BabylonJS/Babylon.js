/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { MaterialFlags } from "core/Materials/materialFlags";
import { type PushMaterial } from "core/Materials/pushMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";
import { CellMaterial } from "materials/cell/cellMaterial";
import { FireMaterial } from "materials/fire/fireMaterial";
import { FurMaterial } from "materials/fur/furMaterial";
import { GridMaterial } from "materials/grid/gridMaterial";
import { LavaMaterial } from "materials/lava/lavaMaterial";
import { MixMaterial } from "materials/mix/mixMaterial";
import { NormalMaterial } from "materials/normal/normalMaterial";
import { SimpleMaterial } from "materials/simple/simpleMaterial";
import { TerrainMaterial } from "materials/terrain/terrainMaterial";
import { TriPlanarMaterial } from "materials/triPlanar/triPlanarMaterial";
import { WaterMaterial } from "materials/water/waterMaterial";

const SetTextures = (material: PushMaterial, properties: string[], create: () => Texture | null) => {
    for (const property of properties) {
        (material as unknown as { [property: string]: Texture | null })[property] = create();
    }
};

const CreateMixMaterial = (scene: Scene) => {
    const material = new MixMaterial("material", scene);
    SetTextures(material, ["mixTexture1", ...[1, 2, 3, 4, 5, 6, 7, 8].map((index) => "diffuseTexture" + index)], () => new Texture("texture.png", scene));
    return material;
};

const CreateTerrainMaterial = (scene: Scene) => {
    const material = new TerrainMaterial("material", scene);
    SetTextures(material, ["mixTexture", "diffuseTexture1", "diffuseTexture2", "diffuseTexture3"], () => new Texture("texture.png", scene));
    return material;
};

/** The optional textures of each material, and the flag that turns them off. */
const Cases: [string, string[], (scene: Scene) => PushMaterial, "DiffuseTextureEnabled" | "BumpTextureEnabled" | "OpacityTextureEnabled" | null][] = [
    ["CellMaterial", ["diffuseTexture"], (scene) => new CellMaterial("material", scene), "DiffuseTextureEnabled"],
    ["FireMaterial", ["diffuseTexture"], (scene) => new FireMaterial("material", scene), "DiffuseTextureEnabled"],
    ["FurMaterial", ["diffuseTexture"], (scene) => new FurMaterial("material", scene), "DiffuseTextureEnabled"],
    ["FurMaterial", ["heightTexture"], (scene) => new FurMaterial("material", scene), null],
    ["GridMaterial", ["opacityTexture"], (scene) => new GridMaterial("material", scene), "OpacityTextureEnabled"],
    ["LavaMaterial", ["diffuseTexture"], (scene) => new LavaMaterial("material", scene), "DiffuseTextureEnabled"],
    ["MixMaterial", ["mixTexture2"], CreateMixMaterial, null],
    ["NormalMaterial", ["diffuseTexture"], (scene) => new NormalMaterial("material", scene), "DiffuseTextureEnabled"],
    ["SimpleMaterial", ["diffuseTexture"], (scene) => new SimpleMaterial("material", scene), "DiffuseTextureEnabled"],
    ["TerrainMaterial", ["bumpTexture1", "bumpTexture2", "bumpTexture3"], CreateTerrainMaterial, "BumpTextureEnabled"],
    ["TriPlanarMaterial", ["diffuseTextureX", "diffuseTextureY", "diffuseTextureZ"], (scene) => new TriPlanarMaterial("material", scene), "DiffuseTextureEnabled"],
    ["TriPlanarMaterial", ["normalTextureX", "normalTextureY", "normalTextureZ"], (scene) => new TriPlanarMaterial("material", scene), "BumpTextureEnabled"],
    ["WaterMaterial", ["bumpTexture"], (scene) => new WaterMaterial("material", scene), "BumpTextureEnabled"],
];

describe("Textures that a material of the library no longer uses", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        new HemisphericLight("light", new Vector3(0, 1, 0), scene);
        mesh = CreateBox("box", { size: 1 }, scene);
    });

    afterEach(() => {
        MaterialFlags.DiffuseTextureEnabled = true;
        MaterialFlags.BumpTextureEnabled = true;
        MaterialFlags.OpacityTextureEnabled = true;
        MaterialFlags.ReflectionTextureEnabled = true;
        scene.dispose();
        engine.dispose();
    });

    /** Compiles the shader for the current state of the material, and returns its defines. */
    const getDefinesAsync = async (material: PushMaterial) => {
        mesh.material = material;
        const subMesh = mesh.subMeshes[0];
        await vi.waitFor(() => {
            scene.incrementRenderId();
            expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true);
        });
        return subMesh.effect!.defines;
    };

    describe.each(Cases)("%s with %j", (_name, properties, create, flag) => {
        it("leaves out a removed texture", async () => {
            const material = create(scene);
            const without = await getDefinesAsync(material);

            SetTextures(material, properties, () => new Texture("texture.png", scene));
            expect(await getDefinesAsync(material)).not.toBe(without);

            SetTextures(material, properties, () => null);
            expect(await getDefinesAsync(material)).toBe(without);
        });

        it.skipIf(!flag)("leaves out a texture whose kind is turned off", async () => {
            const material = create(scene);
            MaterialFlags[flag!] = false;
            const without = await getDefinesAsync(material);

            MaterialFlags[flag!] = true;
            SetTextures(material, properties, () => new Texture("texture.png", scene));
            expect(await getDefinesAsync(material)).not.toBe(without);

            MaterialFlags[flag!] = false;
            expect(await getDefinesAsync(material)).toBe(without);
        });
    });

    it("leaves out the textures of a scene that turns them off", async () => {
        const material = CreateTerrainMaterial(scene);
        SetTextures(material, ["bumpTexture1", "bumpTexture2", "bumpTexture3"], () => new Texture("texture.png", scene));
        expect(await getDefinesAsync(material)).toMatch(/DIFFUSE[^]*BUMP|BUMP[^]*DIFFUSE/);

        scene.texturesEnabled = false;
        expect(await getDefinesAsync(material)).not.toMatch(/DIFFUSE|BUMP/);
    });

    it("leaves out the reflection of a WaterMaterial if reflections are turned off", async () => {
        const material = new WaterMaterial("material", scene);
        expect(await getDefinesAsync(material)).toContain("#define REFLECTION\n");

        MaterialFlags.ReflectionTextureEnabled = false;
        expect(await getDefinesAsync(material)).not.toContain("#define REFLECTION\n");
    });
});
