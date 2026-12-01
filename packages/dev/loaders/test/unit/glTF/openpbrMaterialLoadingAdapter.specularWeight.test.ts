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

    // Prepares the material's defines on a new frame, as rendering does.
    function prepareDefines(...textures: Texture[]) {
        for (const texture of textures) {
            vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
        }
        const mesh = scene.getMeshByName("plane") ?? CreatePlane("plane", {}, scene);
        mesh.material = material;
        scene.incrementRenderId();
        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
        return mesh.subMeshes[0].materialDefines!;
    }

    it("reads a specular weight texture that replaces the imported one from red", () => {
        const imported = new Texture(null, scene);
        const replacement = new Texture(null, scene);

        adapter.specularWeightTexture = imported;
        expect(prepareDefines(imported, replacement)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);

        material.specularWeightTexture = replacement;
        expect(material._useSpecularWeightFromAlpha).toBe(false);
        expect(prepareDefines()["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);

        // Assigning the imported texture through the adapter again selects alpha again.
        adapter.specularWeightTexture = imported;
        expect(prepareDefines()["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
    });

    it("reads a specular weight texture that replaces a shared color and weight texture from its own red channel", () => {
        const shared = new Texture(null, scene);
        const replacement = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared, replacement)["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);

        material.specularWeightTexture = replacement;

        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
    });

    it("reads a texture from alpha when the adapter assigns the texture already in place", () => {
        const texture = new Texture(null, scene);
        material.specularWeightTexture = texture;
        expect(prepareDefines(texture)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);

        adapter.specularWeightTexture = texture;

        expect(prepareDefines()["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
    });
});
