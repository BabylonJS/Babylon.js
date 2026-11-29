import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { Scene } from "core/scene";
import { OpenPBRMaterialLoadingAdapter } from "loaders/glTF/2.0/openpbrMaterialLoadingAdapter";

// KHR_materials_specular stores the specular weight in the alpha channel of `specularTexture`.
describe("OpenPBRMaterialLoadingAdapter specular weight texture", () => {
    let engine: NullEngine;
    let scene: Scene;
    let material: OpenPBRMaterial;
    let adapter: OpenPBRMaterialLoadingAdapter;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        material = new OpenPBRMaterial("mat", scene);
        adapter = new OpenPBRMaterialLoadingAdapter(material);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    it("reads a specular texture without a specular color texture from alpha", () => {
        const weight = new Texture(null, scene);

        adapter.specularWeightTexture = weight;

        expect(material.specularWeightTexture).toBe(weight);
        expect(material._useSpecularWeightFromAlpha).toBe(true);
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(false);
    });

    it.each([
        ["before", true],
        ["after", false],
    ])("reads a separate specular texture assigned %s the specular color texture from alpha", (_order, weightFirst) => {
        const weight = new Texture(null, scene);
        const color = new Texture(null, scene);

        if (weightFirst) {
            adapter.specularWeightTexture = weight;
            adapter.specularColorTexture = color;
        } else {
            adapter.specularColorTexture = color;
            adapter.specularWeightTexture = weight;
        }

        expect(material.specularWeightTexture).toBe(weight);
        expect(material.specularColorTexture).toBe(color);
        expect(material._useSpecularWeightFromAlpha).toBe(true);
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(false);
    });

    it("reads the weight from the specular color texture's alpha when both use the same texture", () => {
        const texture = new Texture(null, scene);

        adapter.specularColorTexture = texture;
        adapter.specularWeightTexture = texture;

        expect(material.specularWeightTexture).toBeNull();
        expect(material._useSpecularWeightFromAlpha).toBe(true);
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(true);
    });
});
