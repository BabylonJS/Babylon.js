import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { openpbrBlockPrePass } from "core/Shaders/ShadersInclude/openpbrBlockPrePass";
import { openpbrBlockPrePassWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBlockPrePass";

const Languages = [
    ["GLSL", openpbrBlockPrePass.shader, "WEBGL2"],
    ["WGSL", openpbrBlockPrePassWGSL.shader, "WEBGPU"],
] as const;

describe("OpenPBR prepass outputs", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor over the prepass block, without its nested includes, and returns the code.
    function preprocess(source: string, defines: string[], platformName: string): string {
        const options = {
            defines: defines.map((define) => `#define ${define}`),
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
        PreProcess(source.replace(/^\s*#include<.*$/gm, ""), options, (processed) => (code = processed), engine);
        return code;
    }

    // Returns the prepass outputs the processed code writes, by index name.
    function writtenOutputs(code: string): string[] {
        return Array.from(code.matchAll(/\b(?:WRITE_GEOMETRY_FRAGMENT_OUTPUT\(|fragData\[)(PREPASS_\w+_INDEX)\b/g), (match) => match[1]).sort();
    }

    // The WGSL block had diverged from the GLSL one: it skipped the color when it wrote the irradiance, and read
    // PBRMaterial's albedo, which OpenPBR doesn't declare.
    it("in WGSL, writes the color along with the irradiance", () => {
        const code = preprocess(
            openpbrBlockPrePassWGSL.shader,
            ["SCENE_MRT_COUNT 2", "PREPASS_COLOR", "PREPASS_COLOR_INDEX 0", "PREPASS_IRRADIANCE", "PREPASS_IRRADIANCE_INDEX 1"],
            "WEBGPU"
        );
        expect(writtenOutputs(code)).toEqual(["PREPASS_COLOR_INDEX", "PREPASS_IRRADIANCE_INDEX"]);
    });

    it("in WGSL, writes the albedo from the base color", () => {
        const code = preprocess(
            openpbrBlockPrePassWGSL.shader,
            ["SCENE_MRT_COUNT 2", "PREPASS_ALBEDO", "PREPASS_ALBEDO_INDEX 0", "PREPASS_ALBEDO_SQRT", "PREPASS_ALBEDO_SQRT_INDEX 1"],
            "WEBGPU"
        );
        expect(writtenOutputs(code)).toEqual(["PREPASS_ALBEDO_INDEX", "PREPASS_ALBEDO_SQRT_INDEX"]);
        // surfaceAlbedo is PBRMaterial's, which OpenPBR doesn't declare.
        expect(code).not.toMatch(/\bsurfaceAlbedo\b/);
        expect(code).toMatch(/\bsqrt\(\s*base_color\s*\)/);
    });

    for (const [language, source, platformName] of Languages) {
        it(`in ${language}, writes the base F0 and glossiness to the reflectivity`, () => {
            const code = preprocess(source, ["SCENE_MRT_COUNT 1", "PREPASS_REFLECTIVITY", "PREPASS_REFLECTIVITY_INDEX 0"], platformName);
            expect(writtenOutputs(code)).toEqual(["PREPASS_REFLECTIVITY_INDEX"]);
            // specularEnvironmentR0 and microSurface are PBRMaterial's, which OpenPBR doesn't declare.
            expect(code).not.toMatch(/\b(?:specularEnvironmentR0|microSurface)\b/);
            expect(code.replace(/\s+/g, "")).toMatch(
                /prePassReflectivity(?::vec4f)?=openpbrBaseReflectivity\(baseDielectricReflectance,baseConductorReflectance,base_metalness,specular_roughness,specular_color,specular_weight\)/
            );
            expect(code.replace(/\s+/g, "")).toMatch(/[[(]PREPASS_REFLECTIVITY_INDEX(?:\]=|,)prePassReflectivity\*writeGeometryInfo/);
        });
    }
});
