import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { openpbrConductorReflectance } from "core/Shaders/ShadersInclude/openpbrConductorReflectance";
import { openpbrDirectLighting } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { openpbrEnvironmentLighting } from "core/Shaders/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrConductorReflectanceWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrConductorReflectance";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";

const Languages = [
    ["GLSL", "WEBGL2", openpbrConductorReflectance.shader, openpbrDirectLighting.shader, openpbrEnvironmentLighting.shader],
    ["WGSL", "WEBGPU", openpbrConductorReflectanceWGSL.shader, openpbrDirectLightingWGSL.shader, openpbrEnvironmentLightingWGSL.shader],
] as const;

// The OpenPBR metallic Fresnel is specular_weight * F82(base_color, specular_color): the weight scales the Fresnel once,
// after F82 is evaluated, and never enters F0 or the edge tint.
describe("OpenPBR metal specular weight", () => {
    let engine: Engine;

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    // Runs Babylon's shader preprocessor (the stage that resolves #if/#ifdef) over the include, as the OpenPBR material
    // configures it, and returns its statements with whitespace, declarations, zero initializations and the WGSL
    // uniforms prefix removed.
    function statements(source: string, defines: string[], platformName: string): string[] {
        const options = {
            defines: ["CONDUCTOR_SPECULAR_MODEL_GLTF 0", "CONDUCTOR_SPECULAR_MODEL_OPENPBR 1", "CONDUCTOR_SPECULAR_MODEL 1", ...defines].map((define) => `#define ${define}`),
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
            .replace(/\s+/g, "")
            .replace(/\buniforms\./g, "")
            .split(";")
            .map((statement) =>
                statement
                    .replace(/^[{}]+/, "")
                    .replace(/^(?:vec3|var|let)(?=[A-Za-z_]\w*(?::vec3f)?=)/, "")
                    .replace(/^(\w+):vec3f=/, "$1=")
            )
            .filter((statement) => !/=vec3f?\(0\./.test(statement));
    }

    for (const [language, platformName, reflectance, directLighting, environmentLighting] of Languages) {
        it(`in ${language}, leaves the specular weight out of the F82 parameters`, () => {
            const assignments = statements(reflectance, [], platformName).filter((statement) => statement.startsWith("outParams.colored"));
            expect(assignments).toEqual(["outParams.coloredF0=baseColor", "outParams.coloredF90=specularColor"]);
        });

        it(`in ${language}, weights the F82 Fresnel of a punctual light once`, () => {
            const fresnel = statements(directLighting, ["LIGHT0"], platformName).filter((statement) => /^(?:metalLobeFresnel|coloredFresnel|slab_metal)=/.test(statement));
            expect(fresnel).toEqual([
                "metalLobeFresnel=getF82Specular(preInfo0.VdotH,baseConductorReflectance.coloredF0,baseConductorReflectance.coloredF90,specular_roughness)",
                "coloredFresnel=specular_weight*metalLobeFresnel",
                `slab_metal=computeSpecularLighting(preInfo0,normalW,${language === "WGSL" ? "vec3f(1.0f)" : "vec3(1.0)"},coloredFresnel,specular_roughness,shadowedLightColor)`,
            ]);
        });

        it(`in ${language}, weights the F82 Fresnel of an area light once`, () => {
            const fresnel = statements(directLighting, ["LIGHT0", "AREALIGHT0", "AREALIGHTUSED", "AREALIGHTSUPPORTED", "SPECULARTERM"], platformName).filter((statement) =>
                statement.startsWith("slab_metal=")
            );
            expect(fresnel).toEqual([
                "slab_metal=specular_weight*computeOpenPBRAreaConductorSpecularLighting(preInfo0,shadowedLightSpecular,baseConductorReflectance.coloredF0,baseConductorReflectance.coloredF90)",
            ]);
        });

        it(`in ${language}, weights the F82 Fresnel of the environment once`, () => {
            const fresnel = statements(environmentLighting, ["REFLECTION", "ENVIRONMENTBRDF"], platformName).filter((statement) =>
                /^(?:conductorIblFresnel|slab_metal_ibl)\*?=/.test(statement)
            );
            expect(fresnel).toEqual([
                "conductorIblFresnel=computeConductorIblFresnel(baseConductorReflectance,baseGeoInfo.environmentBrdf)",
                "conductorIblFresnel*=specular_weight",
                "slab_metal_ibl=baseSpecularEnvironmentLight*conductorIblFresnel*vLightingIntensity.z",
                "slab_metal_ibl*=specular_ambient_occlusion",
            ]);
        });
    }
});
