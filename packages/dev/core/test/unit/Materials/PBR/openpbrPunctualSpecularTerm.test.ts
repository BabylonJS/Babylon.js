import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { openpbrDirectLighting } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { pbrDirectLightingFunctions } from "core/Shaders/ShadersInclude/pbrDirectLightingFunctions";
import { pbrDirectLightingSetupFunctions } from "core/Shaders/ShadersInclude/pbrDirectLightingSetupFunctions";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { pbrDirectLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrDirectLightingFunctions";
import { pbrDirectLightingSetupFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrDirectLightingSetupFunctions";

const Languages = [
    ["GLSL", openpbrDirectLighting.shader, pbrDirectLightingFunctions.shader, pbrDirectLightingSetupFunctions.shader, "WEBGL2"],
    ["WGSL", openpbrDirectLightingWGSL.shader, pbrDirectLightingFunctionsWGSL.shader, pbrDirectLightingSetupFunctionsWGSL.shader, "WEBGPU"],
] as const;

// Set by the OpenPBR fragment shader itself.
const OpenPBR = "OPENPBR_FRAGMENT_SHADER";

// The punctual lights, and the material features whose lobes evaluate them with the specular helpers.
const Lights = [
    ["a point, spot or directional light", [], "computeDiffuseLighting"],
    ["a hemispheric light", ["HEMILIGHT0"], "computeHemisphericDiffuseLighting"],
] as const;

const Features = [
    ["isotropic lobes", []],
    ["an anisotropic base", ["ANISOTROPIC", "ANISOTROPIC_OPENPBR", "ANISOTROPIC_BASE"]],
    ["a thin film", ["THIN_FILM"]],
    ["transmission", ["REFRACTED_LIGHTS"]],
    ["anisotropic transmission", ["REFRACTED_LIGHTS", "ANISOTROPIC", "ANISOTROPIC_OPENPBR", "ANISOTROPIC_BASE"]],
    ["dispersion", ["REFRACTED_LIGHTS", "DISPERSION"]],
    ["subsurface scattering", ["REFRACTED_LIGHTS", "SCATTERING"]],
    ["thin-walled subsurface scattering", ["REFRACTED_LIGHTS", "SCATTERING", "GEOMETRY_THIN_WALLED"]],
] as const;

// The helpers the punctual lobes evaluate the specular with.
const SpecularHelpers = ["computeSpecularLighting", "computeAnisotropicSpecularLighting"];

describe("OpenPBR punctual lights without SPECULARTERM", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor over a shader include for light 0 and returns the processed code.
    function preprocess(source: string, defines: readonly string[], platformName: string): string {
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

    // Returns the names of the functions the lighting functions include defines under the given defines. Its nested
    // includes (clustered lighting) are dropped, since the preprocessor would try to load them.
    function definedFunctions(functionsSource: string, defines: readonly string[], platformName: string): Set<string> {
        const code = preprocess(functionsSource.replace(/^\s*#include<.*$/gm, ""), defines, platformName);
        return new Set(Array.from(code.matchAll(/\b(?:fn|vec3|vec4|float)\s+(\w+)\s*\(/g), (match) => match[1]));
    }

    // Returns the names of the given functions that the processed code calls.
    function calledFunctions(code: string, names: Iterable<string>): string[] {
        return Array.from(names)
            .filter((name) => new RegExp(`\\b${name}\\s*\\(`).test(code))
            .sort();
    }

    for (const [language, source, functionsSource, setupSource, platformName] of Languages) {
        for (const [lightName, lightDefines, diffuseHelper] of Lights) {
            for (const [featureName, featureDefines] of Features) {
                it(`in ${language}, keeps the punctual specular lobes without SPECULARTERM, for ${featureName} under ${lightName}`, () => {
                    // A light with a black specular color drops SPECULARTERM. OpenPBR's punctual lobes are lit by the
                    // light's diffuse color and don't depend on it: every helper they call must exist without it.
                    const defines = [OpenPBR, ...lightDefines, ...featureDefines];
                    const withoutSpecular = preprocess(source, defines, platformName);
                    const withSpecular = preprocess(source, [...defines, "SPECULARTERM"], platformName);
                    const called = calledFunctions(withoutSpecular, SpecularHelpers);
                    expect(called).toEqual(calledFunctions(withSpecular, SpecularHelpers));
                    expect(called).not.toEqual([]);
                    expect(calledFunctions(withoutSpecular, [diffuseHelper])).toEqual([diffuseHelper]);
                    const defined = definedFunctions(functionsSource, defines, platformName);
                    expect(called.filter((name) => !defined.has(name))).toEqual([]);
                });
            }
        }

        it(`in ${language}, gives OpenPBR, not PBRMaterial, the specular helper and a hemispheric light's half vector without SPECULARTERM`, () => {
            // PBRMaterial's punctual specular still depends on SPECULARTERM.
            expect(definedFunctions(functionsSource, [OpenPBR], platformName).has("computeSpecularLighting")).toBe(true);
            expect(definedFunctions(functionsSource, [], platformName).has("computeSpecularLighting")).toBe(false);
            expect(definedFunctions(functionsSource, ["SPECULARTERM"], platformName).has("computeSpecularLighting")).toBe(true);
            const hemispheric = (defines: string[]) => {
                const code = preprocess(setupSource.replace(/^\s*#include<.*$/gm, ""), defines, platformName);
                const start = code.indexOf("computeHemisphericPreLightingInfo");
                return code.slice(start, code.indexOf("return", start)).replace(/\s+/g, "");
            };
            expect(hemispheric([OpenPBR])).toMatch(/result\.H=normalize\(V\+result\.L\)/);
            expect(hemispheric([])).not.toMatch(/result\.H=/);
        });
    }
});
