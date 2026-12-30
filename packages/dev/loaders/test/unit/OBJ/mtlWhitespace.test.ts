import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Tools } from "core/Misc/tools";
import { Scene } from "core/scene";
import { type StandardMaterial } from "core/Materials/standardMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { type Nullable } from "core/types";
import "loaders/OBJ/objFileLoader";
import { MTLFileLoader } from "loaders/OBJ/mtlFileLoader";
import { OBJFileLoader } from "loaders/OBJ/objFileLoader.pure";

// Every statement the MTL loader reads, with one space after the keyword.
const Lines = [
    "newmtl red",
    "Ka 0.1 0.2 0.3",
    "Kd 1 0 0",
    "Ks 0.4 0.5 0.6",
    "Ke 0.7 0.8 0.9",
    "Ns 32",
    "d 0.5",
    "map_Ka ambient.png",
    "map_Kd -s 2 2 diffuse.png",
    "map_Ks specular.png",
    "map_d opacity.png",
    "map_Bump -bm 0.25 normal.png",
    "newmtl blue",
    "Kd 0 0 1",
];

function urlOf(texture: Nullable<BaseTexture>): Nullable<string> | undefined {
    return (texture as Nullable<Texture>)?.url;
}

describe("MTL whitespace", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        scene.dispose();
        engine.dispose();
    });

    function parse(lines: string[]): StandardMaterial[] {
        const loader = new MTLFileLoader();
        loader.parseMTL(scene, lines.join("\n"), "/assets/", null);
        return loader.materials;
    }

    function describeMaterials(materials: StandardMaterial[]) {
        return materials.map((material) => ({
            name: material.name,
            ambientColor: material.ambientColor.asArray(),
            diffuseColor: material.diffuseColor.asArray(),
            specularColor: material.specularColor.asArray(),
            emissiveColor: material.emissiveColor.asArray(),
            specularPower: material.specularPower,
            alpha: material.alpha,
            ambientTexture: urlOf(material.ambientTexture),
            diffuseTexture: urlOf(material.diffuseTexture),
            specularTexture: urlOf(material.specularTexture),
            opacityTexture: urlOf(material.opacityTexture),
            bumpTexture: urlOf(material.bumpTexture),
            bumpLevel: material.bumpTexture?.level,
        }));
    }

    it.each([
        ["a tab", "\t"],
        ["a tab and a space", "\t "],
        ["a space and a tab", " \t"],
    ])("reads statements whose keyword is followed by %s like statements with one space", (_name, separator) => {
        const expected = describeMaterials(parse(Lines));
        const actual = describeMaterials(parse(Lines.map((line) => line.replace(" ", separator))));

        expect(expected).toHaveLength(2);
        expect(expected[0].diffuseColor).toEqual([1, 0, 0]);
        expect(expected[0].diffuseTexture).toBe("/assets/diffuse.png");
        expect(expected[0].bumpLevel).toBe(0.25);
        expect(actual).toEqual(expected);
    });

    it("keeps spaces and tabs inside material and texture file names", () => {
        const [material] = parse(["newmtl\tmetal  blue", "map_Kd\tmy\ttexture.png"]);

        expect(material.name).toBe("metal  blue");
        expect(urlOf(material.diffuseTexture)).toBe("/assets/my\ttexture.png");
    });

    it("applies an MTL material separated by tabs to the OBJ meshes that use it", async () => {
        vi.spyOn(Tools, "LoadFile").mockImplementation((_url, onSuccess) => {
            queueMicrotask(() => onSuccess("newmtl\tred\nKd\t1\t0\t0\n"));
            return { abort: vi.fn() } as unknown as ReturnType<typeof Tools.LoadFile>;
        });
        const lines = ["mtllib\tmodel.mtl", "v\t0\t0\t0", "v\t1\t0\t0", "v\t0\t1\t0", "usemtl\tred", "f\t1\t2\t3"];

        const { meshes } = await new OBJFileLoader().importMeshAsync(null, scene, lines.join("\n"), "/assets/");

        expect(meshes).toHaveLength(1);
        expect(meshes[0].material?.name).toBe("red");
        expect((meshes[0].material as StandardMaterial).diffuseColor.asArray()).toEqual([1, 0, 0]);
    });
});
