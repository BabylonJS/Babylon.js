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

    it("keeps reading a weight texture assigned to the material from red when the adapter assigns it as the color texture", () => {
        const texture = new Texture(null, scene);
        material.specularWeightTexture = texture;

        adapter.specularColorTexture = texture;

        expect(material.specularWeightTexture).toBe(texture);
        expect(material._useSpecularWeightFromAlpha).toBe(false);
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(false);
    });

    it("returns the shared texture as the weight texture, so assigning it back keeps the weight", () => {
        const shared = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;

        const weightTexture = adapter.specularWeightTexture;
        expect(weightTexture).toBe(shared);
        adapter.specularWeightTexture = weightTexture;

        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(true);
        expect(prepareDefines(shared)["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);
    });

    it("does not mark the material dirty when the shared texture is assigned again", () => {
        const shared = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;
        const markDirty = vi.spyOn(material, "markAsDirty");
        const markTexturesDirty = vi.spyOn(material as unknown as { _markAllSubMeshesAsTexturesDirty(): void }, "_markAllSubMeshesAsTexturesDirty");

        adapter.specularWeightTexture = shared;

        expect(markDirty).not.toHaveBeenCalled();
        expect(markTexturesDirty).not.toHaveBeenCalled();
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(true);
    });

    it("keeps reading the weight from a shared texture's alpha when the specular color texture is replaced", () => {
        const shared = new Texture(null, scene);
        const replacement = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared, replacement)["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);

        adapter.specularColorTexture = replacement;

        expect(material.specularColorTexture).toBe(replacement);
        expect(material.specularWeightTexture).toBe(shared);
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
    });

    // Prepares the material from within each assignment of specularWeightTexture, as a synchronous property observer
    // can, and records the given define as seen there.
    function prepareDefinesOnWeightTextureAssignment(define: string) {
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        const seen: unknown[] = [];
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                property.set!.call(this, value);
                seen.push(prepareDefines()[define]);
            },
        });
        return seen;
    }

    it("reads a distinct specular texture from alpha when an observer prepares the material during the assignment", () => {
        const previous = new Texture(null, scene);
        const weight = new Texture(null, scene);
        material.specularWeightTexture = previous;
        expect(prepareDefines(previous, weight)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
        const inAlphaDuringAssignment = prepareDefinesOnWeightTextureAssignment("SPECULAR_WEIGHT_IN_ALPHA");

        adapter.specularWeightTexture = weight;

        expect(material.specularWeightTexture).toBe(weight);
        expect(inAlphaDuringAssignment).toEqual([true]);
        // On a later frame, as well as during the assignment.
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
    });

    it("does not assign a specular texture again when an observer echoes it through the adapter", () => {
        const weight = new Texture(null, scene);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        let calls = 0;
        // Writes the assigned texture back through the adapter, as a synchronous observer can. Bounded, so a repeated
        // assignment fails the test instead of overflowing the stack.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                property.set!.call(this, value);
                calls++;
                if (value && calls < 5) {
                    adapter.specularWeightTexture = value;
                }
            },
        });

        adapter.specularWeightTexture = weight;

        expect(calls).toBe(1);
        expect(prepareDefines(weight)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
    });

    it("reads a distinct specular texture from alpha when a setter wrapper clears the previous texture first", () => {
        const previous = new Texture(null, scene);
        const weight = new Texture(null, scene);
        material.specularWeightTexture = previous;
        expect(prepareDefines(previous, weight)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        // Releases the previous texture before forwarding the new one, as a setter wrapper can.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                if (value && property.get!.call(this)) {
                    property.set!.call(this, null);
                }
                property.set!.call(this, value);
            },
        });

        adapter.specularWeightTexture = weight;

        expect(material.specularWeightTexture).toBe(weight);
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
    });

    it("clears a packed weight when an observer clears the weight texture through the material after the packing", () => {
        const shared = new Texture(null, scene);
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        let cleared = false;
        // Clears the weight texture through the material in response to the packing clear, as a synchronous
        // property observer can.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                property.set!.call(this, value);
                if (!value && !cleared) {
                    cleared = true;
                    material.specularWeightTexture = null;
                }
            },
        });

        adapter.specularColorTexture = shared;

        expect(cleared).toBe(true);
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
    });

    it("reads a moved shared texture from red when an observer clears it and assigns it again", () => {
        const shared = new Texture(null, scene);
        const replacement = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared, replacement)["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        // Forwards the move, then clears the texture and assigns it again as an ordinary assignment.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                property.set!.call(this, value);
                if (value === shared) {
                    property.set!.call(this, null);
                    property.set!.call(this, shared);
                }
            },
        });

        adapter.specularColorTexture = replacement;

        expect(material.specularWeightTexture).toBe(shared);
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
    });

    it("does not read the weight from the color texture when an observer clears the specular texture through the adapter while packing", () => {
        const shared = new Texture(null, scene);
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        let cleared = false;
        // Clears the specular texture through the adapter in response to the packing clear.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                property.set!.call(this, value);
                if (!value && !cleared) {
                    cleared = true;
                    adapter.specularWeightTexture = null;
                }
            },
        });

        adapter.specularColorTexture = shared;

        expect(cleared).toBe(true);
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
    });

    it("clears the specular texture when a setter wrapper clears it through the adapter before forwarding the packing, and again after it", () => {
        const shared = new Texture(null, scene);
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        const replacement = new Texture(null, scene);
        let cleared = false;
        let afterClear: unknown = undefined;
        // Clears the specular texture through the adapter before forwarding the packing clear, then assigns a
        // replacement and clears it directly on the material.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                if (!value && !cleared) {
                    cleared = true;
                    adapter.specularWeightTexture = null;
                    afterClear = adapter.specularWeightTexture;
                    property.set!.call(this, value);
                    material.specularWeightTexture = replacement;
                    material.specularWeightTexture = null;
                    return;
                }
                property.set!.call(this, value);
            },
        });

        adapter.specularColorTexture = shared;

        expect(cleared).toBe(true);
        expect(afterClear).toBeNull();
        expect(adapter.specularWeightTexture).toBeNull();
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
    });

    it("does not read the weight from a replacement color texture when a setter wrapper clears through the adapter and replaces both textures before forwarding the packing", () => {
        const shared = new Texture(null, scene);
        const color = new Texture(null, scene);
        const weight = new Texture(null, scene);
        adapter.specularWeightTexture = shared;
        expect(prepareDefines(shared, color, weight)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
        let cleared = false;
        // Clears the specular texture through the adapter and assigns distinct color and weight textures before
        // forwarding the packing clear.
        Object.defineProperty(material, "specularWeightTexture", {
            configurable: true,
            get: property.get,
            set(value) {
                if (!value && !cleared) {
                    cleared = true;
                    adapter.specularWeightTexture = null;
                    adapter.specularColorTexture = color;
                    adapter.specularWeightTexture = weight;
                }
                property.set!.call(this, value);
            },
        });

        adapter.specularColorTexture = shared;

        expect(cleared).toBe(true);
        expect(material.specularColorTexture).toBe(color);
        // The forwarded clear clears the replacement weight texture instead of packing the weight in the color texture.
        expect(adapter.specularWeightTexture).toBeNull();
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
    });

    it("reads the weight from a restored shared texture's alpha when an observer prepares the material during the restore", () => {
        const shared = new Texture(null, scene);
        const replacement = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;
        adapter.specularColorTexture = replacement;
        expect(prepareDefines(shared, replacement)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        const fromColorDuringRestore = prepareDefinesOnWeightTextureAssignment("SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE");

        adapter.specularColorTexture = shared;

        expect(material.specularWeightTexture).toBeNull();
        // On a later frame, as well as during the restore.
        const defines = prepareDefines();
        expect(defines["SPECULAR_WEIGHT"]).toBe(false);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);
        expect(fromColorDuringRestore).toEqual([true]);
    });

    it("reads the weight from the shared texture's alpha again when it is packed after a render without it", () => {
        const shared = new Texture(null, scene);
        adapter.specularColorTexture = shared;
        adapter.specularWeightTexture = shared;
        material.specularWeightTexture = null;
        expect(prepareDefines(shared)["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);

        adapter.specularWeightTexture = shared;

        expect(prepareDefines()["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);
    });

    it.each([
        ["specular texture", true],
        ["specular color texture", false],
    ])("does not read the weight from a specular color texture assigned after clearing the %s", (_name, clearWeight) => {
        const color = new Texture(null, scene);
        if (clearWeight) {
            adapter.specularWeightTexture = null;
        } else {
            adapter.specularColorTexture = null;
        }
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(false);

        adapter.specularColorTexture = color;

        const defines = prepareDefines(color);
        expect(defines["SPECULAR_COLOR"]).toBe(true);
        expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
    });

    it("reads a texture from alpha when the adapter assigns the texture already in place", () => {
        const texture = new Texture(null, scene);
        material.specularWeightTexture = texture;
        expect(prepareDefines(texture)["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(false);
        const inAlphaDuringAssignment = prepareDefinesOnWeightTextureAssignment("SPECULAR_WEIGHT_IN_ALPHA");

        adapter.specularWeightTexture = texture;

        // The texture is unchanged, but the assignment still goes through the property, which sees alpha.
        expect(inAlphaDuringAssignment).toEqual([true]);
        expect(prepareDefines()["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
    });
});
