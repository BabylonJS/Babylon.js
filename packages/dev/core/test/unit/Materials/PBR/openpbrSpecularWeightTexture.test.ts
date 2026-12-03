import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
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
});
