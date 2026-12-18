import { NullEngine } from "core/Engines/nullEngine";
import { Material } from "core/Materials/material";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { Scene } from "core/scene";
import { CustomMaterial } from "materials/custom/customMaterial";
import { PBRCustomMaterial } from "materials/custom/pbrCustomMaterial";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Custom shader code can change the alpha that the alpha test compares, so the depth passes keep testing the texture alpha alone.
describe("Custom materials' alpha test factor", () => {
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

    it("is 1 for a CustomMaterial that alpha tests the material alpha times the diffuse alpha", () => {
        const material = new CustomMaterial("custom", scene);
        const texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
        texture.hasAlpha = true;
        material.diffuseTexture = texture;
        material.useAlphaFromDiffuseTexture = true;
        material.transparencyMode = Material.MATERIAL_ALPHATEST;
        material.alpha = 0.5;
        material.Fragment_Custom_Alpha("result = baseColor.a;");
        expect(material._getAlphaTestFactor()).toBe(1);
    });

    it("is 1 for a PBRCustomMaterial", () => {
        const material = new PBRCustomMaterial("custom", scene);
        material.alpha = 0.5;
        expect(material._getAlphaTestFactor()).toBe(1);
    });
});
