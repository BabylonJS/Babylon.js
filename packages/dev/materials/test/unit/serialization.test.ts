/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FreeCamera } from "core/Cameras/freeCamera";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { DirectionalLight } from "core/Lights/directionalLight";
import { Material } from "core/Materials/material";
import { DynamicTexture } from "core/Materials/Textures/dynamicTexture";
import { Texture } from "core/Materials/Textures/texture";
import { Color3 } from "core/Maths/math.color";
import { Vector2, Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { FireMaterial } from "materials/fire/fireMaterial";
import { FurMaterial } from "materials/fur/furMaterial";
import { MixMaterial } from "materials/mix/mixMaterial";
import { ShadowOnlyMaterial } from "materials/shadowOnly/shadowOnlyMaterial";
import { WaterMaterial } from "materials/water/waterMaterial";

const Load = <T extends Material>(source: any, scene: Scene) => Material.Parse(JSON.parse(JSON.stringify(source)), scene, "") as T;

const Copies: [string, <T extends Material>(material: T, scene: Scene) => T][] = [
    ["saved and loaded", (material, scene) => Load(material.serialize(), scene)],
    ["cloned", <T extends Material>(material: T) => material.clone("clone") as T],
];

describe("Copies of the materials of the library", () => {
    let engine: NullEngine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    describe.each(Copies)("%s", (_name, copy) => {
        it("keeps all the textures of a MixMaterial", () => {
            const names = ["mixTexture1", "mixTexture2", ...[1, 2, 3, 4, 5, 6, 7, 8].map((index) => "diffuseTexture" + index)] as "mixTexture1"[];
            const material = new MixMaterial("mix", scene);
            for (const name of names) {
                material[name] = new Texture(name + ".png", scene);
            }

            const result = copy(material, scene);

            expect(names.map((name) => result[name]?.name)).toEqual(names.map((name) => name + ".png"));
        });

        it("keeps the settings of a FireMaterial", () => {
            const values = {
                alpha: 0.5,
                backFaceCulling: false,
                depthFunction: Constants.LEQUAL,
                disableColorWrite: true,
                disableDepthWrite: true,
                fogEnabled: false,
                pointSize: 3,
                sideOrientation: Constants.MATERIAL_ClockWiseSideOrientation,
                speed: 2,
                wireframe: true,
                zOffset: 4,
            };
            const material = Object.assign(new FireMaterial("fire", scene), values);
            material.diffuseColor = new Color3(0.25, 0.5, 0.75);
            material.diffuseTexture = new Texture("diffuse.png", scene);
            material.distortionTexture = new Texture("distortion.png", scene);
            material.opacityTexture = new Texture("opacity.png", scene);

            const result = copy(material, scene);

            expect(result).toMatchObject(values);
            expect(result.diffuseColor.asArray()).toEqual([0.25, 0.5, 0.75]);
            expect([result.diffuseTexture, result.distortionTexture, result.opacityTexture].map((texture) => texture?.name)).toEqual([
                "diffuse.png",
                "distortion.png",
                "opacity.png",
            ]);
        });

        it("keeps the color and the light of a ShadowOnlyMaterial", () => {
            new DirectionalLight("first", new Vector3(0, -1, 0), scene);
            const light = new DirectionalLight("second", new Vector3(1, -1, 0), scene);
            const material = new ShadowOnlyMaterial("shadowOnly", scene);
            material.shadowColor = new Color3(0.25, 0.5, 0.75);
            material.activeLight = light;

            const result = copy(material, scene);

            expect(result.shadowColor.asArray()).toEqual([0.25, 0.5, 0.75]);
            expect(result.activeLight).toBe(light);
        });

        it("keeps the size of the reflection and of the refraction of a WaterMaterial", () => {
            const result = copy(new WaterMaterial("water", scene, new Vector2(256, 128)), scene);

            expect(result.renderTargetSize.asArray()).toEqual([256, 128]);
            expect(result.reflectionTexture!.getSize()).toEqual({ width: 256, height: 128 });
            expect(result.refractionTexture!.getSize()).toEqual({ width: 256, height: 128 });
        });
    });

    it("reflect the same meshes as the cloned WaterMaterial", () => {
        const box = CreateBox("box", {}, scene);
        const material = new WaterMaterial("water", scene);
        material.addToRenderList(box);

        const clone = material.clone("clone");

        for (const texture of [clone.reflectionTexture!, clone.refractionTexture!]) {
            expect(texture.renderList!.map((mesh) => mesh.name)).toEqual(["box"]);
        }

        // Each material has its own list
        clone.removeFromRenderList(box);
        expect(material.getRenderList()).toHaveLength(1);
    });

    it("keep the fur texture of the cloned FurMaterial", () => {
        const material = new FurMaterial("fur", scene);
        material.furTexture = new DynamicTexture("fur", 64, scene);

        expect(material.clone("clone").furTexture).toBe(material.furTexture);
    });

    it("read the textures 5 to 8 of a MixMaterial from an old file, which has them under the names of the textures 1 to 4", () => {
        const source = new MixMaterial("mix", scene).serialize();
        for (const [name, url] of [
            ["mixTexture2", "mixTexture2.png"],
            ["diffuseTexture1", "diffuseTexture5.png"],
            ["diffuseTexture2", "diffuseTexture6.png"],
            ["diffuseTexture3", "diffuseTexture7.png"],
            ["diffuseTexture4", "diffuseTexture8.png"],
        ]) {
            source[name] = new Texture(url, scene).serialize();
        }

        const { diffuseTexture5, diffuseTexture6, diffuseTexture7, diffuseTexture8 } = Load<MixMaterial>(source, scene);

        expect([diffuseTexture5, diffuseTexture6, diffuseTexture7, diffuseTexture8].map((texture) => texture?.name)).toEqual([
            "diffuseTexture5.png",
            "diffuseTexture6.png",
            "diffuseTexture7.png",
            "diffuseTexture8.png",
        ]);
    });

    it("read the color of a FireMaterial from an old file", () => {
        const { diffuse, ...source } = new FireMaterial("fire", scene).serialize();
        source.diffuseColor = [0.25, 0.5, 0.75];

        expect(Load<FireMaterial>(source, scene).diffuseColor.asArray()).toEqual([0.25, 0.5, 0.75]);
    });
});
