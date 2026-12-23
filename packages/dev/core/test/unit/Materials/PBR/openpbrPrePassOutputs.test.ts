import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { openpbrPixelShader } from "core/Shaders/openpbr.fragment";
import { openpbrBaseReflectivity } from "core/Shaders/ShadersInclude/openpbrBaseReflectivity";
import { openpbrBlockPrePass } from "core/Shaders/ShadersInclude/openpbrBlockPrePass";
import { openpbrEnvironmentLighting } from "core/Shaders/ShadersInclude/openpbrEnvironmentLighting";
import { pbrBlockPrePass } from "core/Shaders/ShadersInclude/pbrBlockPrePass";
import { openpbrPixelShaderWGSL } from "core/ShadersWGSL/openpbr.fragment";
import { openpbrBaseReflectivityWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBaseReflectivity";
import { openpbrBlockPrePassWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrBlockPrePass";
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";
import { pbrBlockPrePassWGSL } from "core/ShadersWGSL/ShadersInclude/pbrBlockPrePass";

const Languages = [
    ["GLSL", openpbrBlockPrePass.shader, "WEBGL2"],
    ["WGSL", openpbrBlockPrePassWGSL.shader, "WEBGPU"],
] as const;

// Runs Babylon's shader preprocessor over a prepass block, without its nested includes, and returns the code.
function preprocess(engine: Engine, source: string, defines: string[], platformName: string): string {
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

describe("OpenPBR prepass outputs", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // The WGSL block had diverged from the GLSL one: it skipped the color when it wrote the irradiance, and read
    // PBRMaterial's albedo, which OpenPBR doesn't declare.
    it("in WGSL, writes the color along with the irradiance", () => {
        const code = preprocess(
            engine,
            openpbrBlockPrePassWGSL.shader,
            ["SCENE_MRT_COUNT 2", "PREPASS_COLOR", "PREPASS_COLOR_INDEX 0", "PREPASS_IRRADIANCE", "PREPASS_IRRADIANCE_INDEX 1"],
            "WEBGPU"
        );
        expect(writtenOutputs(code)).toEqual(["PREPASS_COLOR_INDEX", "PREPASS_IRRADIANCE_INDEX"]);
    });

    it("in WGSL, writes the albedo from the base color", () => {
        const code = preprocess(
            engine,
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
            const code = preprocess(engine, source, ["SCENE_MRT_COUNT 1", "PREPASS_REFLECTIVITY", "PREPASS_REFLECTIVITY_INDEX 0"], platformName);
            expect(writtenOutputs(code)).toEqual(["PREPASS_REFLECTIVITY_INDEX"]);
            // specularEnvironmentR0 and microSurface are PBRMaterial's, which OpenPBR doesn't declare.
            expect(code).not.toMatch(/\b(?:specularEnvironmentR0|microSurface)\b/);
            expect(code.replace(/\s+/g, "")).toMatch(
                /prePassReflectivity(?::vec4f)?=openpbrBaseReflectivity\(baseDielectricReflectance,baseConductorReflectance,base_metalness,specular_roughness,specular_color,specular_weight\)/
            );
            expect(code.replace(/\s+/g, "")).toMatch(/[[(]PREPASS_REFLECTIVITY_INDEX(?:\]=|,)prePassReflectivity\*writeGeometryInfo/);
        });
    }

    // The thin film's F0 at normal incidence costs two spectral evaluations per lobe: the environment lighting and the prepass
    // reflectivity share the ones the fragment shader computes once.
    for (const [language, fragment, environmentLighting, baseReflectivity] of [
        ["GLSL", openpbrPixelShader.shader, openpbrEnvironmentLighting.shader, openpbrBaseReflectivity.shader],
        ["WGSL", openpbrPixelShaderWGSL.shader, openpbrEnvironmentLightingWGSL.shader, openpbrBaseReflectivityWGSL.shader],
    ] as const) {
        it(`in ${language}, evaluates the thin film's F0 at normal incidence once for the environment lighting and the prepass reflectivity`, () => {
            const normalIncidence = /evalIridescence\([^,]+,[^,]+,\s*1\.0f?\s*,/g;
            expect(fragment.match(normalIncidence)?.length).toBe(2);
            expect(environmentLighting.match(normalIncidence)).toBeNull();
            expect(baseReflectivity).not.toMatch(/evalIridescence/);
        });

        // In the OpenPBR conductor model, conductorReflectance returns the unweighted base color as F0 and each lighting
        // path scales the metal Fresnel by specular_weight, so the reflectivity has to weight the metal F0 itself. The glTF
        // conductor model doesn't weight the metal Fresnel. In both, the thin film's metal term is weighted.
        for (const [model, weighted] of [
            ["OpenPBR", true],
            ["glTF", false],
        ] as const) {
            for (const thinFilm of [false, true]) {
                it(`in ${language}, ${weighted ? "weights" : "doesn't weight"} the metal F0 of the reflectivity in the ${model} conductor model${thinFilm ? ", with a thin film" : ""}`, () => {
                    const defines = [
                        "CONDUCTOR_SPECULAR_MODEL_GLTF 0",
                        "CONDUCTOR_SPECULAR_MODEL_OPENPBR 1",
                        `CONDUCTOR_SPECULAR_MODEL ${weighted ? 1 : 0}`,
                        ...(thinFilm ? ["THIN_FILM"] : []),
                    ];
                    const code = preprocess(engine, baseReflectivity, defines, language === "GLSL" ? "WEBGL2" : "WEBGPU").replace(/\s+/g, "");
                    const conductorWrites = Array.from(code.matchAll(/conductorF0(?::vec3f)?\*?=[^;]+/g), (match) => match[0].replace(":vec3f", ""));
                    expect(conductorWrites).toEqual([
                        "conductorF0=conductor.coloredF0",
                        ...(weighted ? ["conductorF0*=specularWeight"] : []),
                        ...(thinFilm ? ["conductorF0=mix(conductorF0,specularWeight*thinFilmConductorF0,thinFilmWeight*thinFilmIorScale)"] : []),
                    ]);
                });
            }
        }
    }
});

describe("PBRMaterial prepass outputs", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    for (const [language, source, platformName] of [
        ["GLSL", pbrBlockPrePass.shader, "WEBGL2"],
        ["WGSL", pbrBlockPrePassWGSL.shader, "WEBGPU"],
    ] as const) {
        for (const scattering of [false, true]) {
            it(`in ${language}, writes both irradiance textures when both are requested${scattering ? ", splitting the scene color for subsurface scattering" : ""}`, () => {
                const defines = [
                    "SCENE_MRT_COUNT 3",
                    "PREPASS_COLOR",
                    "PREPASS_COLOR_INDEX 0",
                    "PREPASS_IRRADIANCE_LEGACY",
                    "PREPASS_IRRADIANCE_LEGACY_INDEX 1",
                    "PREPASS_IRRADIANCE",
                    "PREPASS_IRRADIANCE_INDEX 2",
                    ...(scattering ? ["SS_SCATTERING"] : []),
                ];
                const code = preprocess(engine, source, defines, platformName);
                expect(writtenOutputs(code)).toEqual(["PREPASS_COLOR_INDEX", "PREPASS_IRRADIANCE_INDEX", "PREPASS_IRRADIANCE_LEGACY_INDEX"]);
                const compact = code.replace(/\s+/g, "");
                // The modern irradiance is the unscaled irradiance, with its coverage alpha; the legacy split is unchanged.
                expect(compact).toMatch(/[[(]PREPASS_IRRADIANCE_INDEX(?:\]=|,)vec4f?\(irradiance,writeGeometryInfo\)/);
                if (scattering) {
                    expect(compact).toMatch(/[[(]PREPASS_COLOR_INDEX(?:\]=|,)vec4f?\(finalColor\.rgb-irradiance,finalColor\.a\)/);
                    expect(compact).toMatch(/irradiance\/sqAlbedo/);
                } else {
                    expect(compact).toMatch(/[[(]PREPASS_COLOR_INDEX(?:\]=|,)finalColor[;)]/);
                }
            });
        }
    }
});
