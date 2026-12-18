import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { DirectionalLight } from "core/Lights/directionalLight";
import { MaterialFlags } from "core/Materials/materialFlags";
import { OpenPBRMaterial, type OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { openpbrDirectLighting } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { pbrBRDFFunctions } from "core/Shaders/ShadersInclude/pbrBRDFFunctions";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { pbrBRDFFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrBRDFFunctions";

const Languages = [
    ["GLSL", openpbrDirectLighting.shader, pbrBRDFFunctions.shader, "WEBGL2"],
    ["WGSL", openpbrDirectLightingWGSL.shader, pbrBRDFFunctionsWGSL.shader, "WEBGPU"],
] as const;

const Compensation = ["MS_BRDF_ENERGY_CONSERVATION", "ENVIRONMENTBRDF"];
const AreaLight = ["AREALIGHT0", "AREALIGHTUSED", "AREALIGHTSUPPORTED", "SPECULARTERM"];

// The compensation statements of the punctual lobes, written as `statements` returns them.
const PunctualSpecular = [
    "specularEnergyConservationFactor=getEnergyConservationFactor(specularLobeFresnel,baseLightEnvironmentBrdf)",
    "specularColoredFresnel*=specularEnergyConservationFactor",
    "specularLobeFresnel=min(specularLobeFresnel*specularEnergyConservationFactor,vec3(1.0))",
];
const PunctualMetal = "slab_metal*=getEnergyConservationFactor(coloredFresnel,baseLightEnvironmentBrdf)";
const PunctualCoat = "coatFresnel=min(coatFresnel*getEnergyConservationFactor(vec3(coatFresnel),coatLightEnvironmentBrdf).x,1.0)";

// The lookups of the punctual lobes, at the roughness the light's radius broadens them to.
const BroadenedBase = "baseLightEnvironmentBrdf=getBroadenedBRDFLookup(baseGeoInfo.environmentBrdf,baseGeoInfo.NdotV,specular_roughness,preInfo0.roughness)";
const BroadenedCoat = "coatLightEnvironmentBrdf=getBroadenedBRDFLookup(coatGeoInfo.environmentBrdf,coatGeoInfo.NdotV,coat_roughness,preInfoCoat0.roughness)";
// The coat's Fresnel for a punctual light, at the microfacets' V.H like the base lobes.
const PunctualCoatFresnel = "coatFresnel=fresnelSchlickGGX(preInfoCoat0.VdotH,coatReflectance.F0,coatReflectance.F90)";

// Under an area light, the normal-incidence reflectance stands in for the Fresnel.
const AreaLightStatements = [
    "specularEnergyConservationFactor=getEnergyConservationFactor(vec3(baseDielectricReflectance.F0),baseGeoInfo.environmentBrdf).x",
    "slab_glossy*=specularEnergyConservationFactor",
    "specularFresnel=min(specularFresnel*specularEnergyConservationFactor,1.0)",
    "slab_metal*=getEnergyConservationFactor(baseConductorReflectance.coloredF0,baseGeoInfo.environmentBrdf)",
    "coatEnergyConservationFactor=getEnergyConservationFactor(vec3(coatReflectance.F0),coatGeoInfo.environmentBrdf).x",
    "slab_coat*=coatEnergyConservationFactor",
    "coatFresnel=min(coatFresnel*coatEnergyConservationFactor,1.0)",
];

describe("OpenPBR multiple-scattering energy compensation", () => {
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

    // Returns the statements of the processed direct lighting include, in order, without whitespace, with WGSL
    // declarations, literal suffixes and vector types written the GLSL way.
    function statements(source: string, defines: string[], platformName: string): string[] {
        return preprocess(source, defines, platformName)
            .replace(/\b(?:(?:let|var)\s+(\w+)\s*:\s*\w+|(?:vec3|float)\s+(\w+))\s*=/g, (_match, wgslName, glslName) => `${wgslName ?? glslName}=`)
            .replace(/\s+/g, "")
            .replace(/\bvec3f\(/g, "vec3(")
            .replace(/(\d\.\d*)f\b/g, "$1")
            .split(";")
            .map((statement) => statement.replace(/^[{}]+/, ""));
    }

    function compensationStatements(all: string[]): string[] {
        return all.filter((statement) => statement.includes("EnergyConservationFactor"));
    }

    function broadenedLookups(all: string[]): string[] {
        return all.filter((statement) => statement.includes("getBroadenedBRDFLookup("));
    }

    // Returns the index of the only statement that starts with the given prefix.
    function indexOf(all: string[], prefix: string): number {
        const matches = all.flatMap((statement, index) => (statement.startsWith(prefix) ? [index] : []));
        expect(matches, prefix).toHaveLength(1);
        return matches[0];
    }

    for (const [language, source, functionsSource, platformName] of Languages) {
        it(`in ${language}, scales each punctual lobe by 1 + F (1 - Ess) / Ess with the lobe's Fresnel for the light`, () => {
            const all = statements(source, Compensation, platformName);
            expect(compensationStatements(all)).toEqual([...PunctualSpecular, PunctualMetal, PunctualCoat]);

            // Each factor is applied after its lobe and Fresnel are computed, and before the lobes are layered.
            const dielectricFresnel = indexOf(all, "specularFresnel=fresnelSchlickGGX(preInfo0.VdotH,");
            const dielectricFactor = indexOf(all, "specularEnergyConservationFactor=");
            const metalLobe = indexOf(all, "slab_metal=computeSpecularLighting(");
            const metalFactor = indexOf(all, "slab_metal*=");
            const coatFresnel = indexOf(all, PunctualCoatFresnel);
            const coatFactor = indexOf(all, "coatFresnel=min(");
            const composition = indexOf(all, "material_dielectric_gloss=");
            expect(dielectricFresnel).toBeLessThan(dielectricFactor);
            expect(metalLobe).toBeLessThan(metalFactor);
            expect(coatFresnel).toBeLessThan(coatFactor);
            expect(Math.max(dielectricFactor, metalFactor, coatFactor)).toBeLessThan(composition);
        });

        it(`in ${language}, compensates the lobes a punctual light's radius broadens, without sampling the lookup table again`, () => {
            const all = statements(source, Compensation, platformName);
            expect(broadenedLookups(all)).toEqual([BroadenedBase, BroadenedCoat]);
            // Each lobe's factor reads the lookup at the broadened roughness, which only rescales the table's Ess.
            expect(indexOf(all, BroadenedBase)).toBeLessThan(indexOf(all, "specularEnergyConservationFactor="));
            expect(indexOf(all, BroadenedBase)).toBeLessThan(indexOf(all, "slab_metal*="));
            expect(indexOf(all, BroadenedCoat)).toBeLessThan(indexOf(all, "coatFresnel=min("));
            expect(preprocess(source, Compensation, platformName)).not.toMatch(/getBRDFLookup\(|\btexture\w*\(/);
            const functions = preprocess(functionsSource, ["MS_BRDF_ENERGY_CONSERVATION"], platformName);
            const broadened = functions.slice(functions.indexOf("getGGXDirectionalAlbedoAnalytic"));
            expect(broadened).toContain("getBroadenedBRDFLookup");
            expect(broadened).not.toMatch(/\btexture\w*\(/);
            // Without the compensation, for the anisotropic lobes, and for area lights, which don't broaden the lobes, nothing is looked up.
            expect(broadenedLookups(statements(source, ["MS_BRDF_ENERGY_CONSERVATION"], platformName))).toEqual([]);
            expect(broadenedLookups(statements(source, [...Compensation, "ANISOTROPIC", "ANISOTROPIC_BASE"], platformName))).toEqual([BroadenedCoat]);
            expect(broadenedLookups(statements(source, [...Compensation, "ANISOTROPIC", "ANISOTROPIC_COAT"], platformName))).toEqual([BroadenedBase]);
            expect(broadenedLookups(statements(source, [...Compensation, ...AreaLight], platformName))).toEqual([]);
        });

        it(`in ${language}, takes the coat's Fresnel for a punctual light at V.H with or without the compensation`, () => {
            for (const defines of [Compensation, [], [...Compensation, "ANISOTROPIC", "ANISOTROPIC_COAT"]]) {
                const all = statements(source, defines, platformName);
                expect(indexOf(all, PunctualCoatFresnel), defines.join(",")).toBeLessThan(indexOf(all, "material_coated_base="));
                expect(
                    all.filter((statement) => statement.includes("NdotH")),
                    defines.join(",")
                ).toEqual([]);
            }
        });

        it(`in ${language}, leaves the anisotropic lobes of punctual lights uncompensated`, () => {
            // Their alpha is squared twice, so the lookup table's Ess doesn't describe them.
            expect(compensationStatements(statements(source, [...Compensation, "ANISOTROPIC", "ANISOTROPIC_BASE"], platformName))).toEqual([PunctualCoat]);
            expect(compensationStatements(statements(source, [...Compensation, "ANISOTROPIC", "ANISOTROPIC_COAT"], platformName))).toEqual([...PunctualSpecular, PunctualMetal]);
            expect(compensationStatements(statements(source, [...Compensation, "ANISOTROPIC", "ANISOTROPIC_BASE", "ANISOTROPIC_COAT"], platformName))).toEqual([]);
            // The area light lobes are isotropic whatever the material's anisotropy.
            expect(compensationStatements(statements(source, [...Compensation, ...AreaLight, "ANISOTROPIC", "ANISOTROPIC_BASE", "ANISOTROPIC_COAT"], platformName))).toEqual(
                AreaLightStatements
            );
        });

        it(`in ${language}, compensates the dielectric lobe with the thin film's Fresnel`, () => {
            const all = statements(source, [...Compensation, "THIN_FILM"], platformName);
            expect(compensationStatements(all)).toEqual([...PunctualSpecular, PunctualMetal, PunctualCoat]);
            // The film's Fresnel is final before the factor is computed from it.
            expect(indexOf(all, "specularColoredFresnel=mix(specularColoredFresnel,thinFilmDielectricFresnel")).toBeLessThan(indexOf(all, "specularLobeFresnel=mix("));
            expect(indexOf(all, "specularLobeFresnel=mix(")).toBeLessThan(indexOf(all, "specularEnergyConservationFactor="));
        });

        it(`in ${language}, attenuates the base by the thin film's Fresnel with or without the compensation`, () => {
            // Without the lookup table, or for an anisotropic lobe, the base must still lose what the film reflects. The film's
            // reflectance can exceed 1 at grazing angles, so it is clamped, or the base would subtract light.
            for (const defines of [Compensation, [], [...Compensation, "ANISOTROPIC", "ANISOTROPIC_BASE"]]) {
                const all = statements(source, [...defines, "THIN_FILM"], platformName);
                const film = indexOf(all, "specularLobeFresnel=mix(vec3(specularFresnel),min(thinFilmDielectricFresnel,vec3(1.0)),thin_film_weight*thin_film_ior_scale)");
                const attenuation = indexOf(all, "specularFresnel=max(specularLobeFresnel.r,max(specularLobeFresnel.g,specularLobeFresnel.b))");
                expect(film, defines.join(",")).toBeLessThan(attenuation);
                expect(attenuation, defines.join(",")).toBeLessThan(indexOf(all, "material_dielectric_gloss="));
            }
        });

        it(`in ${language}, uses the normal-incidence reflectance as the Fresnel under an area light`, () => {
            const all = statements(source, [...Compensation, ...AreaLight], platformName);
            expect(compensationStatements(all)).toEqual(AreaLightStatements);
            expect(indexOf(all, "specularFresnel=computeOpenPBRAreaFresnel(")).toBeLessThan(indexOf(all, "specularEnergyConservationFactor="));
            expect(indexOf(all, "coatFresnel=computeOpenPBRAreaFresnel(")).toBeLessThan(indexOf(all, "coatEnergyConservationFactor="));
        });

        it(`in ${language}, leaves the lobes alone without the define or the BRDF lookup table`, () => {
            for (const defines of [["MS_BRDF_ENERGY_CONSERVATION"], ["ENVIRONMENTBRDF"], []]) {
                expect(compensationStatements(statements(source, defines, platformName)), defines.join(",")).toEqual([]);
                expect(compensationStatements(statements(source, [...defines, ...AreaLight], platformName)), defines.join(",")).toEqual([]);
            }
        });

        it(`in ${language}, defines the factor under the same define as the lighting that calls it`, () => {
            const code = preprocess(functionsSource, ["MS_BRDF_ENERGY_CONSERVATION"], platformName).replace(/\s+/g, "");
            expect(code).toMatch(/(?:fn|vec3)getEnergyConservationFactor\([^)]*\)(?:->vec3f)?\{return1\.0\+specularEnvironmentR0\*\(1\.0\/environmentBrdf\.y-1\.0\);\}/);
        });
    }

    describe("material defines", () => {
        let scene: Scene;

        beforeEach(() => {
            scene = new Scene(engine);
            vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
        });

        afterEach(() => {
            vi.restoreAllMocks();
            scene.dispose();
        });

        function definesFor(material: OpenPBRMaterial): OpenPBRMaterialDefines {
            const mesh = CreateBox("box", {}, scene);
            mesh.material = material;
            new DirectionalLight("light", new Vector3(0, -1, 0), scene);
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            return mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
        }

        it("enables the compensation for direct lights without an environment", () => {
            const defines = definesFor(new OpenPBRMaterial("direct only", scene));
            expect(defines.REFLECTION).toBe(false);
            expect(defines.MS_BRDF_ENERGY_CONSERVATION).toBe(true);
            expect(defines.ENVIRONMENTBRDF).toBe(true);
        });

        it("drops the BRDF lookup table and the environment when an existing submesh's scene disables textures", () => {
            const environment = new RenderTargetTexture("environment", 16, scene);
            vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
            scene.environmentTexture = environment;
            const material = new OpenPBRMaterial("textures toggled", scene);
            // Transmission with a background texture, so that the refraction defines are set too.
            material.transmissionWeight = 1;
            const background = new RenderTargetTexture("background", 16, scene);
            vi.spyOn(background, "isReadyOrNotBlocking").mockReturnValue(true);
            material.backgroundRefractionTexture = background;
            const defines = definesFor(material);
            const mesh = scene.getMeshByName("box")!;
            const prepare = () => {
                scene.incrementRenderId();
                material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                return {
                    ENVIRONMENTBRDF: defines.ENVIRONMENTBRDF,
                    REFLECTION: defines.REFLECTION,
                    REFRACTED_BACKGROUND: defines.REFRACTED_BACKGROUND,
                    REFRACTED_ENVIRONMENT: defines.REFRACTED_ENVIRONMENT,
                    REFRACTED_LIGHTS: defines.REFRACTED_LIGHTS,
                };
            };
            const allSet = { ENVIRONMENTBRDF: true, REFLECTION: true, REFRACTED_BACKGROUND: true, REFRACTED_ENVIRONMENT: true, REFRACTED_LIGHTS: true };
            expect(prepare()).toEqual(allSet);

            // bindForSubMesh no longer binds the lookup table, the environment or the background, so the shader must not
            // read them. The light transmitted directly through the surface needs no texture, so it stays.
            scene.texturesEnabled = false;
            expect(prepare()).toEqual({ ENVIRONMENTBRDF: false, REFLECTION: false, REFRACTED_BACKGROUND: false, REFRACTED_ENVIRONMENT: false, REFRACTED_LIGHTS: true });
            expect(defines.ENVIRONMENTBRDF_RGBD).toBe(false);

            scene.texturesEnabled = true;
            expect(prepare()).toEqual(allSet);
        });

        it("transmits direct light the same whether textures were disabled before or after the first render", () => {
            const environment = new RenderTargetTexture("environment", 16, scene);
            vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
            scene.environmentTexture = environment;
            const createTransmissive = (name: string) => {
                const material = new OpenPBRMaterial(name, scene);
                material.transmissionWeight = 1;
                const mesh = CreateBox(name, {}, scene);
                mesh.material = material;
                return { material, mesh };
            };
            new DirectionalLight("light", new Vector3(0, -1, 0), scene);
            const prepare = ({ material, mesh }: ReturnType<typeof createTransmissive>) => {
                scene.incrementRenderId();
                material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                return mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
            };

            const transmission = (defines: OpenPBRMaterialDefines) => ({
                TRANSMISSION_SLAB: defines.TRANSMISSION_SLAB,
                REFRACTED_LIGHTS: defines.REFRACTED_LIGHTS,
                REFRACTED_BACKGROUND: defines.REFRACTED_BACKGROUND,
                REFRACTED_ENVIRONMENT: defines.REFRACTED_ENVIRONMENT,
                REFLECTION: defines.REFLECTION,
                ENVIRONMENTBRDF: defines.ENVIRONMENTBRDF,
            });

            const toggled = createTransmissive("disabled after rendering");
            expect(transmission(prepare(toggled))).toEqual({
                TRANSMISSION_SLAB: true,
                REFRACTED_LIGHTS: true,
                REFRACTED_BACKGROUND: false,
                REFRACTED_ENVIRONMENT: true,
                REFLECTION: true,
                ENVIRONMENTBRDF: true,
            });
            scene.texturesEnabled = false;
            const fresh = createTransmissive("disabled before rendering");
            const disabled = {
                TRANSMISSION_SLAB: true,
                REFRACTED_LIGHTS: true,
                REFRACTED_BACKGROUND: false,
                REFRACTED_ENVIRONMENT: false,
                REFLECTION: false,
                ENVIRONMENTBRDF: false,
            };
            expect(transmission(prepare(fresh))).toEqual(disabled);
            expect(transmission(prepare(toggled))).toEqual(disabled);

            // The transmission weight still controls the direct transmission while textures are disabled.
            toggled.material.transmissionWeight = 0;
            expect(prepare(toggled).REFRACTED_LIGHTS).toBe(false);
            toggled.material.transmissionWeight = 1;
            expect(prepare(toggled).REFRACTED_LIGHTS).toBe(true);
        });

        it("drops the compensation with the BRDF lookup table when reflection textures are disabled", () => {
            vi.spyOn(MaterialFlags, "ReflectionTextureEnabled", "get").mockReturnValue(false);
            const defines = definesFor(new OpenPBRMaterial("no lookup table", scene));
            expect(defines.ENVIRONMENTBRDF).toBe(false);
        });
    });
});
