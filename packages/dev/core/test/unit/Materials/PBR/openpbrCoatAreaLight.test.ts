import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { openpbrDirectLighting } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingInit } from "core/Shaders/ShadersInclude/openpbrDirectLightingInit";
import { pbrDirectLightingFunctions } from "core/Shaders/ShadersInclude/pbrDirectLightingFunctions";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingInitWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLightingInit";
import { pbrDirectLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrDirectLightingFunctions";

const Languages = [
    ["GLSL", openpbrDirectLighting.shader, pbrDirectLightingFunctions.shader, openpbrDirectLightingInit.shader, "WEBGL2"],
    ["WGSL", openpbrDirectLightingWGSL.shader, pbrDirectLightingFunctionsWGSL.shader, openpbrDirectLightingInitWGSL.shader, "WEBGPU"],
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

    // Runs Babylon's shader preprocessor over a shader include for light 0 and returns the processed code.
    function preprocess(source: string, defines: string[], platformName: string): string {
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
        return code;
    }

    // Returns every statement of the direct lighting include that assigns the coat Fresnel or composes the coat over
    // the base, in order, with whitespace and WGSL declarations removed.
    function coatStatements(source: string, defines: string[], platformName: string): string[] {
        return preprocess(source, defines, platformName)
            .replace(/\b(?:(?:let|var)\s+(\w+)\s*:\s*\w+|(?:vec3|float)\s+(\w+))\s*=/g, (_match, wgslName, glslName) => `${wgslName ?? glslName}=`)
            .replace(/\s+/g, "")
            .replace(/\bvec3\(/g, "vec3f(")
            .replace(/(\d\.\d+)f\b/g, "$1")
            .split(";")
            .map((statement) => statement.replace(/^[{}]+/, ""))
            .filter((statement) => /^(?:coatFresnel|material_coated_base)=/.test(statement));
    }

    // Returns the names of the functions the lighting functions include defines under the given defines. Its nested
    // includes (clustered lighting) are dropped, since the preprocessor would try to load them.
    function definedFunctions(functionsSource: string, defines: string[], platformName: string): Set<string> {
        const code = preprocess(functionsSource.replace(/^\s*#include<.*$/gm, ""), defines, platformName);
        return new Set(Array.from(code.matchAll(/\b(?:fn|vec3|vec4|float)\s+(\w+)\s*\(/g), (match) => match[1]));
    }

    // Returns the names of the given functions that the processed code calls.
    function calledFunctions(code: string, names: Iterable<string>): string[] {
        return Array.from(names)
            .filter((name) => new RegExp(`\\b${name}\\s*\\(`).test(code))
            .sort();
    }

    for (const [language, source, functionsSource, initSource, platformName] of Languages) {
        it(`in ${language}, attenuates the base by the LTC coat Fresnel and adds the coat specular under an area light`, () => {
            expect(coatStatements(source, [...AreaLightDefines, "SPECULARTERM"], platformName)).toEqual([
                "coatFresnel=0.0",
                "coatFresnel=computeOpenPBRAreaFresnel(preInfoCoat0,coatReflectance.F0,coatReflectance.F90)",
                "material_coated_base=material_base_substrate*coatAbsorption*(1.0-coatFresnel)+slab_coat",
            ]);
        });

        it(`in ${language}, keeps the punctual coat composition`, () => {
            expect(coatStatements(source, ["SPECULARTERM"], platformName)).toEqual([
                "coatFresnel=0.0",
                "coatFresnel=fresnelSchlickGGX(preInfoCoat0.VdotH,coatReflectance.F0,coatReflectance.F90)",
                "material_coated_base=layer(material_base_substrate,slab_coat,coatFresnel,coatAbsorption,vec3f(1.0))",
            ]);
        });

        it(`in ${language}, only calls the area-light specular helpers when SPECULARTERM defines them`, () => {
            const withSpecular = definedFunctions(functionsSource, [...AreaLightDefines, "SPECULARTERM"], platformName);
            const withoutSpecular = definedFunctions(functionsSource, AreaLightDefines, platformName);
            const specularOnly = Array.from(withSpecular).filter((name) => !withoutSpecular.has(name));
            expect(specularOnly).toEqual(
                expect.arrayContaining(["computeOpenPBRAreaSpecularLighting", "computeOpenPBRAreaConductorSpecularLighting", "computeOpenPBRAreaFresnel"])
            );

            // A rect light with a black specular color keeps the area-light defines but drops SPECULARTERM: the
            // diffuse lobe must remain and no helper that only exists with SPECULARTERM may be called.
            const diffuseOnly = preprocess(source, AreaLightDefines, platformName);
            expect(calledFunctions(diffuseOnly, specularOnly)).toEqual([]);
            expect(calledFunctions(diffuseOnly, ["computeAreaDiffuseLighting"])).toEqual(["computeAreaDiffuseLighting"]);

            // With SPECULARTERM the base, metal and coat lobes all use the LTC specular helpers.
            const specular = preprocess(source, [...AreaLightDefines, "SPECULARTERM"], platformName);
            expect(calledFunctions(specular, specularOnly)).toEqual([
                "computeOpenPBRAreaConductorSpecularLighting",
                "computeOpenPBRAreaFresnel",
                "computeOpenPBRAreaSpecularLighting",
            ]);
            expect(specular.match(/\bcomputeOpenPBRAreaFresnel\s*\(\s*preInfoCoat0\b/g)).toHaveLength(1);
        });

        it(`in ${language}, gives the coat a light cosine under an area light`, () => {
            // The coat darkening reads preInfoCoat0.NdotL, which area prelighting doesn't set.
            const statements = preprocess(initSource, [...AreaLightDefines, "SPECULARTERM"], platformName)
                .replace(/\s+/g, "")
                .split(";")
                .filter((statement) => /^preInfoCoat0\.NdotL=/.test(statement));
            expect(statements).toEqual(["preInfoCoat0.NdotL=saturateEps(preInfoCoat0.NdotLUnclamped)"]);
        });
    }
});
