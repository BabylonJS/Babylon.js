import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { openpbrDirectLighting } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";

const Languages = [
    ["GLSL", openpbrDirectLighting.shader, "WEBGL2"],
    ["WGSL", openpbrDirectLightingWGSL.shader, "WEBGPU"],
] as const;

const AreaLightDefines = ["AREALIGHT0", "AREALIGHTUSED", "AREALIGHTSUPPORTED"];

describe("OpenPBR coat under area lights", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor over the direct lighting include for light 0 and returns every statement
    // that assigns the coat Fresnel or composes the coat over the base, in order, with whitespace and WGSL
    // declarations removed.
    function coatStatements(source: string, defines: string[], platformName: string): string[] {
        const options = {
            defines: ["LIGHT0", "CONDUCTOR_SPECULAR_MODEL_GLTF 0", "CONDUCTOR_SPECULAR_MODEL_OPENPBR 1", "CONDUCTOR_SPECULAR_MODEL 1", ...defines].map(
                (define) => `#define ${define}`
            ),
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
        PreProcess(source.replace(/\{X\}/g, "0"), options, (processed) => (code = processed), engine);
        return code
            .replace(/\b(?:(?:let|var)\s+(\w+)\s*:\s*\w+|(?:vec3|float)\s+(\w+))\s*=/g, (_match, wgslName, glslName) => `${wgslName ?? glslName}=`)
            .replace(/\s+/g, "")
            .replace(/\bvec3\(/g, "vec3f(")
            .replace(/(\d\.\d+)f\b/g, "$1")
            .split(";")
            .map((statement) => statement.replace(/^[{}]+/, ""))
            .filter((statement) => /^(?:coatFresnel|material_coated_base)=/.test(statement));
    }

    for (const [language, source, platformName] of Languages) {
        it(`in ${language}, attenuates the base by the LTC coat Fresnel and adds the coat specular under an area light`, () => {
            expect(coatStatements(source, AreaLightDefines, platformName)).toEqual([
                "coatFresnel=0.0",
                "coatFresnel=computeOpenPBRAreaFresnel(preInfoCoat0,coatReflectance.F0,coatReflectance.F90)",
                "material_coated_base=material_base_substrate*coatAbsorption*(1.0-coatFresnel)+slab_coat",
            ]);
        });

        it(`in ${language}, keeps the punctual coat composition`, () => {
            expect(coatStatements(source, [], platformName)).toEqual([
                "coatFresnel=0.0",
                "coatFresnel=fresnelSchlickGGX(NdotH,coatReflectance.F0,coatReflectance.F90)",
                "material_coated_base=layer(material_base_substrate,slab_coat,coatFresnel,coatAbsorption,vec3f(1.0))",
            ]);
        });
    }
});
