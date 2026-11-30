import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { Scene } from "core/scene";
import { OpenPBRMaterialLoadingAdapter } from "loaders/glTF/2.0/openpbrMaterialLoadingAdapter";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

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

    it("reads a specular weight texture that replaces the imported one from red", () => {
        const imported = new Texture(null, scene);
        const replacement = new Texture(null, scene);
        for (const texture of [imported, replacement]) {
            vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
        }
        const mesh = CreatePlane("plane", {}, scene);
        mesh.material = material;
        const weightInAlpha = () => {
            // Each check is a new frame, so the material prepares its defines again.
            scene.incrementRenderId();
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            return mesh.subMeshes[0].materialDefines!["SPECULAR_WEIGHT_IN_ALPHA"];
        };

        adapter.specularWeightTexture = imported;
        expect(weightInAlpha()).toBe(true);

        material.specularWeightTexture = replacement;
        expect(material._useSpecularWeightFromAlpha).toBe(false);
        expect(weightInAlpha()).toBe(false);

        // Assigning the imported texture through the adapter again selects alpha again.
        adapter.specularWeightTexture = imported;
        expect(weightInAlpha()).toBe(true);
    });
});
