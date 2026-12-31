import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { type Mesh } from "core/Meshes/mesh";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { Scene } from "core/scene";

describe("Texture.hasAlpha", () => {
    let engine: NullEngine;
    let scene: Scene;
    let texture: Texture;
    let leaf: Mesh;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
        texture = new Texture("leaf.png", scene);
        leaf = CreatePlane("leaf", {}, scene);
    });

    afterEach(() => {
        scene.dispose();
        engine.dispose();
    });

    const hasAlphaTest = () => {
        leaf.material!.isReadyForSubMesh(leaf, leaf.subMeshes[0]);
        return (leaf.subMeshes[0].materialDefines as unknown as { ALPHATEST: boolean }).ALPHATEST;
    };

    it.each([
        [
            "StandardMaterial",
            () => {
                const material = new StandardMaterial("leaf", scene);
                material.diffuseTexture = texture;
                return material;
            },
        ],
        [
            "PBRMaterial",
            () => {
                const material = new PBRMaterial("leaf", scene);
                material.albedoTexture = texture;
                return material;
            },
        ],
    ])("turns the alpha test of a %s on and off after the material was prepared", (_name, createMaterial) => {
        leaf.material = createMaterial();
        expect(hasAlphaTest()).toBe(false);

        texture.hasAlpha = true;
        expect(leaf.material.needAlphaTesting()).toBe(true);
        expect(hasAlphaTest()).toBe(true);

        texture.hasAlpha = false;
        expect(hasAlphaTest()).toBe(false);
    });
});
