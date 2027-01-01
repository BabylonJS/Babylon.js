import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { geometryPixelShader } from "core/Shaders/geometry.fragment";
import { geometryPixelShaderWGSL } from "core/ShadersWGSL/geometry.fragment";

const Languages = [
    ["GLSL", geometryPixelShader.shader, "WEBGL2"],
    ["WGSL", geometryPixelShaderWGSL.shader, "WEBGPU"],
] as const;

const SpecularGlossiness = ["SCENE_MRT_COUNT 2", "REFLECTIVITY", "REFLECTIVITY_INDEX 1", "SPECULARGLOSSINESSTEXTURE", "GLOSSINESS"];

describe("Geometry buffer reflectivity", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor over the geometry fragment shader, without its includes, and returns the code
    // without whitespace.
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
        return code.replace(/\s+/g, "");
    }

    // The statements that set the alpha of the reflectivity, in order.
    const alphaStatements = (code: string) => code.split(";").filter((statement) => /^(?:reflectivity\.a\*?=|reflectivity=vec4f\(reflectivity\.rgb,)/.test(statement));

    for (const [language, source, platformName] of Languages) {
        it(`in ${language}, applies the glossiness of the specular-glossiness workflows, clamped, and the texture's alpha only when the material reads it`, () => {
            // WGSL reads the uniform from its uniform buffer.
            const glossiness = language === "WGSL" ? "uniforms.glossiness" : "glossiness";
            const withAlpha = preprocess(source, SpecularGlossiness, platformName);
            expect(withAlpha).toMatch(/reflectivity=texture(?:2D|Sample)\(reflectivitySampler,/);
            expect(alphaStatements(withAlpha)).toEqual([
                language === "WGSL"
                    ? `reflectivity=vec4f(reflectivity.rgb,clamp(reflectivity.a*${glossiness},0.0,1.0))`
                    : `reflectivity.a=clamp(reflectivity.a*${glossiness},0.0,1.0)`,
            ]);
            const withoutAlpha = preprocess(source, [...SpecularGlossiness, "REFLECTIVITY_ALPHA_UNUSED"], platformName);
            expect(alphaStatements(withoutAlpha)).toEqual(
                language === "WGSL"
                    ? ["reflectivity=vec4f(reflectivity.rgb,1.0)", `reflectivity=vec4f(reflectivity.rgb,clamp(reflectivity.a*${glossiness},0.0,1.0))`]
                    : ["reflectivity.a=1.0", `reflectivity.a=clamp(reflectivity.a*${glossiness},0.0,1.0)`]
            );
        });

        it(`in ${language}, derives the glossiness from the texture's color and the micro-surface texture as PBRMaterial does without the alpha`, () => {
            const uniform = (name: string) => (language === "WGSL" ? `uniforms.${name}` : name);
            const code = preprocess(source, [...SpecularGlossiness, "REFLECTIVITY_ALPHA_UNUSED", "MICROSURFACEAUTOMATIC", "MICROSURFACEMAP"], platformName);
            // At the coordinates of the material, displaced by its parallax, if any
            const microSurfaceTexel =
                language === "WGSL"
                    ? "textureSample(microSurfaceSampler,microSurfaceSamplerSampler,input.vMicroSurfaceUV+uvOffset).r"
                    : "texture2D(microSurfaceSampler,vMicroSurfaceUV+uvOffset).r";
            const automatic = `sqrt(getLuminance(${uniform("autoMicroSurfaceColorFactor")}*reflectivity.rgb))*0.95`;
            // The alpha is ignored, the luminance of the color replaces it, the micro-surface texture scales it, and the
            // micro-surface of the material scales the result, clamped.
            expect(alphaStatements(code)).toEqual(
                language === "WGSL"
                    ? [
                          "reflectivity=vec4f(reflectivity.rgb,1.0)",
                          `reflectivity=vec4f(reflectivity.rgb,${automatic})`,
                          `reflectivity=vec4f(reflectivity.rgb,reflectivity.a*${microSurfaceTexel}*${uniform("microSurfaceLevel")})`,
                          `reflectivity=vec4f(reflectivity.rgb,clamp(reflectivity.a*${uniform("glossiness")},0.0,1.0))`,
                      ]
                    : [
                          "reflectivity.a=1.0",
                          `reflectivity.a=${automatic}`,
                          `reflectivity.a*=${microSurfaceTexel}*${uniform("microSurfaceLevel")}`,
                          `reflectivity.a=clamp(reflectivity.a*${uniform("glossiness")},0.0,1.0)`,
                      ]
            );
        });
    }

    // Runs the preprocessor with the includes kept as markers (INCLUDE<name>;), to tell where and how often the shader includes them.
    function preprocessWithIncludeMarkers(source: string, defines: string[], platformName: string): string {
        return preprocess(source.replace(/^\s*#include<([^>]+)>.*$/gm, "INCLUDE<$1>;"), defines, platformName);
    }

    for (const [language, source, platformName] of Languages) {
        const sceneInclude = language === "WGSL" ? "INCLUDE<sceneUboDeclaration>;" : "INCLUDE<__decl__sceneFragment>;";
        const eye = language === "WGSL" ? "scene.vEyePosition.xyz" : "vEyePosition.xyz";
        const positionW = language === "WGSL" ? "input.vPositionW" : "vPositionW";
        const Irradiance = ["SCENE_MRT_COUNT 2", "IRRADIANCE", "IRRADIANCE_INDEX 1", "REFLECTION", "USEIRRADIANCEMAP"];
        const Parallax = ["SCENE_MRT_COUNT 2", "BUMP", "PARALLAX"];

        it(`in ${language}, declares the scene's eye position once for the parallax, the irradiance, or both`, () => {
            const count = (defines: string[]) => preprocessWithIncludeMarkers(source, defines, platformName).split(sceneInclude).length - 1;
            expect(count(["SCENE_MRT_COUNT 2", "BUMP"])).toBe(0);
            expect(count(Parallax)).toBe(1);
            expect(count(Irradiance)).toBe(1);
            expect(count([...Parallax, ...Irradiance.slice(1)])).toBe(1);
        });

        it(`in ${language}, displaces the texture coordinates as the material's parallax, from the direction to the scene's eye`, () => {
            const code = preprocessWithIncludeMarkers(
                source,
                [...Parallax, "PARALLAXOCCLUSION", "REFLECTIVITY", "REFLECTIVITY_INDEX 1", "SPECULARGLOSSINESSTEXTURE", "MICROSURFACEMAP"],
                platformName
            );
            const viewDirection = `viewDirectionW${language === "WGSL" ? ":vec3f" : ""}=normalize(${eye}-${positionW});`;
            expect(code).toContain(viewDirection);
            // computed before the bump fragment, which displaces the coordinates with it
            expect(code.indexOf(viewDirection)).toBeLessThan(code.indexOf("INCLUDE<bumpFragment>;"));
            const samples = code.match(/(?:vReflectivityUV|vMicroSurfaceUV)\+uvOffset/g) ?? [];
            expect(samples.length).toBe(2);
            expect(code.indexOf("vReflectivityUV+uvOffset")).toBeGreaterThan(code.indexOf("INCLUDE<bumpFragment>;"));
        });

        it(`in ${language}, alpha tests where the material samples its alpha: displaced by the parallax, once the bump fragment gives the offset`, () => {
            const alphaSample = (code: string) => code.search(/alphaTestValue(?::f32)?=texture(?:2D|Sample)\(diffuseSampler,/);
            const withoutParallax = preprocessWithIncludeMarkers(source, ["SCENE_MRT_COUNT 2", "BUMP", "ALPHATEST", "NEED_UV"], platformName);
            expect(alphaSample(withoutParallax)).toBeGreaterThan(-1);
            expect(alphaSample(withoutParallax)).toBeLessThan(withoutParallax.indexOf("INCLUDE<bumpFragment>;"));
            expect(withoutParallax).not.toMatch(/vUV\+uvOffset/);

            const withParallax = preprocessWithIncludeMarkers(source, [...Parallax, "ALPHATEST", "NEED_UV"], platformName);
            expect(withParallax.split("alphaTestValue<").length - 1).toBe(1);
            expect(alphaSample(withParallax)).toBeGreaterThan(withParallax.indexOf("INCLUDE<bumpFragment>;"));
            expect(withParallax).toMatch(/diffuseSampler(?:,diffuseSamplerSampler)?,(?:input\.)?vUV\+uvOffset\)/);
        });
    }

    it("in WGSL, converts a gamma albedo texture of the metallic workflow with the three-component helper", () => {
        const code = preprocess(
            geometryPixelShaderWGSL.shader,
            ["SCENE_MRT_COUNT 2", "REFLECTIVITY", "REFLECTIVITY_INDEX 1", "METALLICWORKFLOW", "ALBEDOTEXTURE", "GAMMAALBEDO"],
            "WEBGPU"
        );
        expect(code).toMatch(/color=toLinearSpaceVec3\(color\);/);
    });
});
