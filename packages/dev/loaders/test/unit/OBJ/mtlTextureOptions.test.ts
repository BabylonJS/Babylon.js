import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { type StandardMaterial } from "core/Materials/standardMaterial.pure";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { type Nullable } from "core/types";
import { MTLFileLoader } from "loaders/OBJ/mtlFileLoader";

describe("MTL texture map options", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    function parseMaterial(data: string, rootUrl = "/assets/"): StandardMaterial {
        const loader = new MTLFileLoader();
        loader.parseMTL(scene, data, rootUrl, null);
        expect(loader.materials).toHaveLength(1);
        return loader.materials[0];
    }

    function urlOf(texture: Nullable<BaseTexture>): Nullable<string> | undefined {
        return (texture as Nullable<Texture>)?.url;
    }

    it("loads the file named after the -o and -s options", () => {
        // Blender's OBJ exporter writes -o and -s before the file name when a texture's mapping has an offset or a scale.
        const material = parseMaterial("newmtl m\nmap_Kd -o 0.500000 0.250000 0.000000 -s 2.000000 2.000000 1.000000 color.png\n");

        expect(urlOf(material.diffuseTexture)).toBe("/assets/color.png");
    });

    it("skips options on every supported texture map", () => {
        const material = parseMaterial(
            [
                "newmtl m",
                "map_Ka -s 2 2 ambient.png",
                "map_Ks -blendu off -blendv off -clamp on specular.png",
                "map_d -mm 0 1 -imfchan m opacity.png",
                "map_Kd -texres 512 -t 0.1 0.1 diffuse.png",
            ].join("\n")
        );

        expect(urlOf(material.ambientTexture)).toBe("/assets/ambient.png");
        expect(urlOf(material.specularTexture)).toBe("/assets/specular.png");
        expect(urlOf(material.opacityTexture)).toBe("/assets/opacity.png");
        expect(urlOf(material.diffuseTexture)).toBe("/assets/diffuse.png");
    });

    it("keeps the bump multiplier and skips the other bump map options", () => {
        const material = parseMaterial("newmtl m\nmap_Bump -s 2.000000 2.000000 1.000000 -bm 0.500000 normal.png\nmap_Ka -bm 2 -o 1 1 ambient.png\n");

        expect(urlOf(material.bumpTexture)).toBe("/assets/normal.png");
        expect(material.bumpTexture!.level).toBe(0.5);
        expect(urlOf(material.ambientTexture)).toBe("/assets/ambient.png");
    });

    it("reads only numbers as the optional arguments of -o, -s and -t", () => {
        const material = parseMaterial("newmtl m\nmap_Kd -s 2 2.png\nmap_Ka -o 1 2 3 4.png\n");

        expect(urlOf(material.diffuseTexture)).toBe("/assets/2.png");
        expect(urlOf(material.ambientTexture)).toBe("/assets/4.png");
    });

    it("keeps file names without options as they are", () => {
        const material = parseMaterial("newmtl m\nmap_Kd my texture.png\nmap_Ka -s.png\nmap_Ks textures/-o.png\n");

        expect(urlOf(material.diffuseTexture)).toBe("/assets/my texture.png");
        expect(urlOf(material.ambientTexture)).toBe("/assets/-s.png");
        expect(urlOf(material.specularTexture)).toBe("/assets/textures/-o.png");
    });

    it("skips options before taking the file name of a local file", () => {
        const material = parseMaterial("newmtl m\nmap_Kd -s 2 2 1 C:\\models\\color.png\n", "file:");

        expect(urlOf(material.diffuseTexture)).toBe("file:color.png");
    });
});
