import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Animation } from "core/Animations/animation";
import "core/Animations/animatable";
import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { Material } from "core/Materials/material";
import { MaterialPluginEvent } from "core/Materials/materialPluginEvent";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { Texture } from "core/Materials/Textures/texture";
import { CreatePlane } from "core/Meshes/Builders/planeBuilder";
import { Scene } from "core/scene";
import { openpbrBaseLayerData } from "core/Shaders/ShadersInclude/openpbrBaseLayerData";
import { openpbrBaseLayerDataWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBaseLayerData";
// Loaded up front so the effect that isReadyForSubMesh starts does not import them after the test ends.
import "core/Shaders/openpbr.vertex";
import "core/Shaders/openpbr.fragment";

const Languages = [
    ["GLSL", openpbrBaseLayerData.shader, "WEBGL2"],
    ["WGSL", openpbrBaseLayerDataWGSL.shader, "WEBGPU"],
] as const;

describe("OpenPBR specular weight texture", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine();
        scene = new Scene(engine);
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor (the stage that resolves #if/#ifdef) over the include and returns
    // the right-hand side of every statement that scales specular_weight, with whitespace removed.
    function specularWeightFactors(source: string, defines: string[], platformName: string): string[] {
        const options = {
            defines,
            indexParameters: {},
            isFragment: true,
            shouldUseHighPrecisionShader: true,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore: {},
            processor: null,
            version: "300",
            platformName,
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        } as unknown as _IProcessingOptions;
        let code = "";
        PreProcess(source, options, (processed) => (code = processed), engine);
        return code
            .replace(/\s+/g, "")
            .split(";")
            .filter((statement) => statement.startsWith("specular_weight*="))
            .map((statement) => statement.substring("specular_weight*=".length));
    }

    // Each case lists the material defines and the texture reads that must scale specular_weight, in order.
    const cases: [string, string[], string[]][] = [
        ["no specular texture", [], []],
        ["a specular weight texture alone", ["SPECULAR_WEIGHT"], ["specularWeightFromTexture"]],
        ["separate specular weight and color textures", ["SPECULAR_WEIGHT", "SPECULAR_COLOR"], ["specularWeightFromTexture"]],
        ["a specular color texture alone", ["SPECULAR_COLOR"], []],
        ["weight in the specular color texture's alpha", ["SPECULAR_COLOR", "SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"], ["specularColorFromTexture.a"]],
        [
            "weight in the specular color texture's alpha with a weight texture also set",
            ["SPECULAR_WEIGHT", "SPECULAR_COLOR", "SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"],
            ["specularColorFromTexture.a"],
        ],
        ["the color-alpha flag without a specular color texture", ["SPECULAR_WEIGHT", "SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"], ["specularWeightFromTexture"]],
        ["the color-alpha flag alone", ["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"], []],
    ];

    for (const [language, source, platformName] of Languages) {
        it.each(cases)(`in ${language}, scales specular_weight correctly for %s`, (_name, defines, expected) => {
            expect(
                specularWeightFactors(
                    source,
                    defines.map((define) => `#define ${define}`),
                    platformName
                )
            ).toEqual(expected);
        });
    }

    it("applies a specular weight texture assigned without a specular color texture", () => {
        const material = new OpenPBRMaterial("mat", scene);
        const mesh = CreatePlane("plane", {}, scene);
        mesh.material = material;
        const weightTexture = new Texture(null, scene);
        vi.spyOn(weightTexture, "isReadyOrNotBlocking").mockReturnValue(true);
        material.specularWeightTexture = weightTexture;

        material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);

        const defines = mesh.subMeshes[0].materialDefines!;
        expect(defines["SPECULAR_WEIGHT"]).toBe(true);
        expect(defines["SPECULAR_COLOR"]).toBe(false);
        for (const [, source, platformName] of Languages) {
            expect(specularWeightFactors(source, defines.toString().split("\n"), platformName)).toEqual(["specularWeightFromTexture"]);
        }
    });

    describe("with the weight in the specular color texture's alpha", () => {
        let material: OpenPBRMaterial;
        let shared: Texture;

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

        beforeEach(() => {
            material = new OpenPBRMaterial("mat", scene);
            shared = new Texture(null, scene);
            // As the glTF loader packs a KHR_materials_specular texture shared by weight and color.
            material.specularColorTexture = shared;
            material._useSpecularWeightFromSpecularColorTexture = true;
            material._useSpecularWeightFromAlpha = true;
        });

        it.each([
            ["replaced", true],
            ["removed", false],
        ])("keeps reading the weight from the previous texture's alpha when the specular color texture is %s", (_name, replace) => {
            const replacement = replace ? new Texture(null, scene) : null;
            expect(prepareDefines(shared)["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(true);

            material.specularColorTexture = replacement;

            expect(material.specularColorTexture).toBe(replacement);
            expect(material.specularWeightTexture).toBe(shared);
            expect(material._useSpecularWeightFromSpecularColorTexture).toBe(false);
            const defines = prepareDefines(...(replacement ? [replacement] : []));
            expect(defines["SPECULAR_COLOR"]).toBe(replace);
            expect(defines["SPECULAR_WEIGHT"]).toBe(true);
            expect(defines["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
            expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
            for (const [, source, platformName] of Languages) {
                expect(specularWeightFactors(source, defines.toString().split("\n"), platformName)).toEqual(["specularWeightFromTexture"]);
            }
        });

        it("assigns the previous texture through the specularWeightTexture property, so its observers see it", () => {
            const setWeightTexture = vi.spyOn(material, "specularWeightTexture", "set");

            material.specularColorTexture = new Texture(null, scene);

            expect(setWeightTexture).toHaveBeenCalledWith(shared);
            expect(material._useSpecularWeightFromAlpha).toBe(true);
        });

        it("keeps the channel of a texture that an observer assigns in place of the previous one", () => {
            const replacement = new Texture(null, scene);
            const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
            // Replaces the moved texture from within the assignment, as a property observer can.
            Object.defineProperty(material, "specularWeightTexture", {
                configurable: true,
                get: property.get,
                set(value) {
                    property.set!.call(this, value);
                    if (value === shared) {
                        property.set!.call(this, replacement);
                    }
                },
            });

            material.specularColorTexture = null;

            expect(material.specularWeightTexture).toBe(replacement);
            expect(material._useSpecularWeightFromAlpha).toBe(false);
        });

        it("reads a texture that a setter wrapper substitutes for the moved one from red", () => {
            const replacement = new Texture(null, scene);
            const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
            Object.defineProperty(material, "specularWeightTexture", {
                configurable: true,
                get: property.get,
                set(value) {
                    property.set!.call(this, value === shared ? replacement : value);
                },
            });

            material.specularColorTexture = null;

            expect(material.specularWeightTexture).toBe(replacement);
            expect(material._useSpecularWeightFromAlpha).toBe(false);
        });

        it("reads the moved texture from alpha when an observer prepares the material during the move", () => {
            const replacement = new Texture(null, scene);
            const property = Object.getOwnPropertyDescriptor(OpenPBRMaterial.prototype, "specularWeightTexture")!;
            const inAlphaDuringMove: unknown[] = [];
            Object.defineProperty(material, "specularWeightTexture", {
                configurable: true,
                get: property.get,
                set(value) {
                    property.set!.call(this, value);
                    inAlphaDuringMove.push(prepareDefines(shared, replacement)["SPECULAR_WEIGHT_IN_ALPHA"]);
                },
            });

            material.specularColorTexture = replacement;

            expect(inAlphaDuringMove).toEqual([true]);
            expect(prepareDefines()["SPECULAR_WEIGHT_IN_ALPHA"]).toBe(true);
        });

        it.each([
            ["weight first", true],
            ["color first", false],
        ])("reads no weight after both textures are cleared, %s", (_name, weightFirst) => {
            if (weightFirst) {
                material.specularWeightTexture = null;
                material.specularColorTexture = null;
            } else {
                material.specularColorTexture = null;
                material.specularWeightTexture = null;
            }

            expect(material.specularColorTexture).toBeNull();
            expect(material.specularWeightTexture).toBeNull();
            const defines = prepareDefines();
            expect(defines["SPECULAR_COLOR"]).toBe(false);
            expect(defines["SPECULAR_WEIGHT"]).toBe(false);
            expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
        });

        it("animates a texture restored as the specular color texture once, although it is also the weight texture", () => {
            const animation = new Animation("uOffset", "uOffset", 30, Animation.ANIMATIONTYPE_FLOAT);
            animation.setKeys([
                { frame: 0, value: 0 },
                { frame: 30, value: 1 },
            ]);
            shared.animations = [animation];

            material.specularColorTexture = null;
            material.specularColorTexture = shared;

            expect(material.specularColorTexture).toBe(shared);
            expect(material.specularWeightTexture).toBe(shared);
            expect(material.getAnimatables()).toEqual([shared]);
            const animatable = scene.beginAnimation(material, 0, 30, true);
            expect(animatable.getAnimations().map((runtimeAnimation) => runtimeAnimation.target)).toEqual([shared]);
        });

        it("reads no weight from the specular color texture after the weight texture is cleared", () => {
            material.specularWeightTexture = null;

            const defines = prepareDefines(shared);
            expect(defines["SPECULAR_COLOR"]).toBe(true);
            expect(defines["SPECULAR_WEIGHT"]).toBe(false);
            expect(defines["SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE"]).toBe(false);
        });
    });

    it("reads the specular textures while the material is created", () => {
        // Material plugins are created from the Material constructor, before OpenPBRMaterial sets up its samplers.
        const read: unknown[] = [];
        const observer = Material.OnEventObservable.add((material) => {
            if (material instanceof OpenPBRMaterial) {
                read.push(material.specularColorTexture, material.specularWeightTexture);
            }
        }, MaterialPluginEvent.Created);
        try {
            new OpenPBRMaterial("mat", scene);
        } finally {
            Material.OnEventObservable.remove(observer);
        }

        expect(read).toEqual([null, null]);
    });

    it("does not read the weight from a specular color texture assigned while the color-alpha flag is set without one", () => {
        const material = new OpenPBRMaterial("mat", scene);
        material._useSpecularWeightFromSpecularColorTexture = true;
        const color = new Texture(null, scene);

        material.specularColorTexture = color;

        expect(material.specularWeightTexture).toBeNull();
        expect(material._useSpecularWeightFromSpecularColorTexture).toBe(false);
    });
});
