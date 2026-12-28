import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Engine } from "core/Engines/engine";
import { Constants } from "core/Engines/constants";
import { NullEngine } from "core/Engines/nullEngine";
import { type _IProcessingOptions } from "core/Engines/Processors/shaderProcessingOptions";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { DirectionalLight } from "core/Lights/directionalLight";
import { Effect } from "core/Materials/effect";
import { Material } from "core/Materials/material";
import { MaterialFlags } from "core/Materials/materialFlags";
import { OpenPBRMaterial, type OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Texture } from "core/Materials/Textures/texture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { Scene } from "core/scene";
import { openpbrDirectLighting } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingFunctions } from "core/Shaders/ShadersInclude/openpbrDirectLightingFunctions";
import { pbrBRDFFunctions } from "core/Shaders/ShadersInclude/pbrBRDFFunctions";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLightingFunctions";
import { pbrBRDFFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrBRDFFunctions";

const Languages = [
    ["GLSL", openpbrDirectLighting.shader, openpbrDirectLightingFunctions.shader, pbrBRDFFunctions.shader, "WEBGL2"],
    ["WGSL", openpbrDirectLightingWGSL.shader, openpbrDirectLightingFunctionsWGSL.shader, pbrBRDFFunctionsWGSL.shader, "WEBGPU"],
] as const;

const Compensation = ["MS_BRDF_ENERGY_CONSERVATION", "ENVIRONMENTBRDF"];
const AreaLight = ["AREALIGHT0", "AREALIGHTUSED", "AREALIGHTSUPPORTED", "SPECULARTERM"];

// The compensation statements of the punctual lobes, written as `statements` returns them.
const PunctualSpecular = [
    "specularEnergyConservationFactor=getEnergyConservationFactor(specularLobeFresnel,baseLightEnvironmentBrdf)",
    "specularColoredFresnel*=specularEnergyConservationFactor",
    "specularLobeFresnel=min(specularLobeFresnel*specularEnergyConservationFactor,vec3(1.0))",
];
// The metal's factor takes its Fresnel before the specular weight, so the lobe stays linear in the weight.
const PunctualMetal = "slab_metal*=getEnergyConservationFactor(metalLobeFresnel,baseLightEnvironmentBrdf)";
const PunctualCoat = "coatFresnel=min(coatFresnel*getEnergyConservationFactor(vec3(coatFresnel),coatLightEnvironmentBrdf).x,1.0)";

// The lookups of the punctual lobes, at the roughness the light's radius broadens them to.
const BroadenedBase = "baseLightEnvironmentBrdf=getBroadenedBRDFLookup(baseGeoInfo.environmentBrdf,baseGeoInfo.NdotV,specular_roughness,baseLightRoughness)";
const BroadenedCoat = "coatLightEnvironmentBrdf=getBroadenedBRDFLookup(coatGeoInfo.environmentBrdf,coatGeoInfo.NdotV,coat_roughness,coatLightRoughness)";
// The roughness each lookup takes: the broadened one, or for an anisotropic lobe the isotropic roughness of its average slope.
const BaseRoughness = "baseLightRoughness=preInfo0.roughness";
const CoatRoughness = "coatLightRoughness=preInfoCoat0.roughness";
const AnisotropicBaseRoughness = "baseLightRoughness=getAnisotropicAverageRoughness(preInfo0.roughness,baseGeoInfo.anisotropy)";
const AnisotropicCoatRoughness = "coatLightRoughness=getAnisotropicAverageRoughness(preInfoCoat0.roughness,coatGeoInfo.anisotropy)";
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

    for (const [language, source, functionsSource, pbrFunctionsSource, platformName] of Languages) {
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
            // Only OpenPBR includes them, so the classic PBR shaders don't carry them.
            expect(pbrFunctionsSource).toContain("getEnergyConservationFactor");
            expect(pbrFunctionsSource).not.toMatch(/getBroadenedBRDFLookup|getGGXDirectionalAlbedoAnalytic/);
            expect(all).toContain(BaseRoughness);
            expect(all).toContain(CoatRoughness);
            // Without the compensation, and for area lights, which don't broaden the lobes, nothing is looked up.
            expect(broadenedLookups(statements(source, ["MS_BRDF_ENERGY_CONSERVATION"], platformName))).toEqual([]);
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

        it(`in ${language}, compensates the anisotropic lobes of punctual lights as the isotropic lobes of their average slope`, () => {
            // Every lobe is compensated whatever its anisotropy. Only the roughness its lookup takes changes.
            for (const [anisotropic, baseRoughness, coatRoughness] of [
                [["ANISOTROPIC_BASE"], AnisotropicBaseRoughness, CoatRoughness],
                [["ANISOTROPIC_COAT"], BaseRoughness, AnisotropicCoatRoughness],
                [["ANISOTROPIC_BASE", "ANISOTROPIC_COAT"], AnisotropicBaseRoughness, AnisotropicCoatRoughness],
            ] as const) {
                const all = statements(source, [...Compensation, "ANISOTROPIC", ...anisotropic], platformName);
                expect(compensationStatements(all), anisotropic.join(",")).toEqual([...PunctualSpecular, PunctualMetal, PunctualCoat]);
                expect(broadenedLookups(all), anisotropic.join(",")).toEqual([BroadenedBase, BroadenedCoat]);
                expect(indexOf(all, baseRoughness)).toBeLessThan(indexOf(all, BroadenedBase));
                expect(indexOf(all, coatRoughness)).toBeLessThan(indexOf(all, BroadenedCoat));
            }
            // The average slope is sqrt(alphaT * alphaB) of the lobe drawn, from the same anisotropic roughness, as MaterialX.
            const functions = preprocess(functionsSource, ["MS_BRDF_ENERGY_CONSERVATION", "ANISOTROPIC"], platformName).replace(/\s+/g, "");
            expect(functions).toMatch(/getAnisotropicRoughness\(convertRoughnessToAverageSlope\(roughness\),anisotropy\);returnsqrt\(sqrt\(alphaTB\.x\*alphaTB\.y\)\);/);
            // The lookup hands over to the analytic albedo whichever way the roughness changes: anisotropy narrows the lobe.
            expect(functions).toMatch(/handover(?::f32)?=clamp\(abs\(lightRoughness-roughness\)\/BROADENED_ALBEDO_HANDOVER,0\.0,1\.0\);/);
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

        it(`in ${language}, defines the factor and the broadened lookup under the same define as the lighting that calls them`, () => {
            expect(preprocess(functionsSource, ["MS_BRDF_ENERGY_CONSERVATION"], platformName)).toContain("getBroadenedBRDFLookup");
            expect(preprocess(functionsSource, ["ENVIRONMENTBRDF"], platformName)).not.toContain("getBroadenedBRDFLookup");
            const code = preprocess(pbrFunctionsSource, ["MS_BRDF_ENERGY_CONSERVATION"], platformName).replace(/\s+/g, "");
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

        function prepareAgain(material: OpenPBRMaterial): OpenPBRMaterialDefines {
            const mesh = scene.meshes.find((candidate) => candidate.material === material)!;
            scene.incrementRenderId();
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            return mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
        }

        it("enables the compensation for direct lights without an environment", () => {
            const defines = definesFor(new OpenPBRMaterial("direct only", scene));
            expect(defines.REFLECTION).toBe(false);
            expect(defines.MS_BRDF_ENERGY_CONSERVATION).toBe(true);
            expect(defines.ENVIRONMENTBRDF).toBe(true);
        });

        it("keeps the BRDF lookup table whether the scene disables textures before or after the first render", () => {
            const toggled = new OpenPBRMaterial("disabled after rendering", scene);
            expect(definesFor(toggled).ENVIRONMENTBRDF).toBe(true);
            scene.texturesEnabled = false;
            expect(prepareAgain(toggled).ENVIRONMENTBRDF).toBe(true);
            expect(definesFor(new OpenPBRMaterial("disabled before rendering", scene)).ENVIRONMENTBRDF).toBe(true);
            scene.texturesEnabled = true;
            expect(prepareAgain(toggled).ENVIRONMENTBRDF).toBe(true);
        });

        /**
         * Waits until a condition holds, failing after a deadline.
         * @param condition the condition to wait for
         * @param description what is waited for, for the failure message
         */
        async function waitForAsync(condition: () => boolean, description: string) {
            const deadline = performance.now() + 5000;
            while (!condition()) {
                if (performance.now() > deadline) {
                    throw new Error(`Timed out waiting until ${description}`);
                }
                await new Promise((resolve) => setTimeout(resolve, 1));
            }
        }

        it("doesn't keep drawing with an effect that reads the BRDF lookup table once the table is removed", async () => {
            const material = new OpenPBRMaterial("table removed", scene);
            definesFor(material);
            const mesh = scene.meshes.find((candidate) => candidate.material === material)!;
            const isReady = () => {
                scene.incrementRenderId();
                return material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            };
            await waitForAsync(isReady, "the effect with the lookup table is ready");
            const effectWithTable = mesh.subMeshes[0].effect!;
            expect(effectWithTable.defines).toContain("#define ENVIRONMENTBRDF\n");

            // Hold back the compilation of the replacement, so that shader hot swapping would keep the effect with the table.
            const effectIsReady = Effect.prototype.isReady;
            const heldEffects = vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
                return this === effectWithTable && effectIsReady.call(this);
            });
            material.environmentBRDFTexture = null;
            for (let check = 0; check < 3; check++) {
                // Nothing would be bound to the table that effect divides by.
                expect(isReady()).toBe(false);
                expect(mesh.subMeshes[0].effect).not.toBe(effectWithTable);
            }

            // The replacement doesn't read the table, so once it compiles the material is ready without one.
            heldEffects.mockRestore();
            await waitForAsync(isReady, "the material is ready with the replacement");
            expect(mesh.subMeshes[0].effect!.defines).not.toContain("#define ENVIRONMENTBRDF\n");
        });

        it("waits for the BRDF lookup table only when the material uses it", async () => {
            const table = new Texture(null, scene);
            let tableReady = false;
            // An own property: spying on the instance would reuse the spy on Texture.prototype that the other textures need.
            table.isReady = () => tableReady;
            const reflectionTextureEnabled = vi.spyOn(MaterialFlags, "ReflectionTextureEnabled", "get");

            // Without reflection textures, the material doesn't use the table, so it doesn't wait for it.
            reflectionTextureEnabled.mockReturnValue(false);
            const withoutTable = new OpenPBRMaterial("without the table", scene);
            withoutTable.environmentBRDFTexture = table;
            definesFor(withoutTable);
            const withoutTableMesh = scene.meshes.find((candidate) => candidate.material === withoutTable)!;
            await waitForAsync(() => {
                scene.incrementRenderId();
                return withoutTable.isReadyForSubMesh(withoutTableMesh, withoutTableMesh.subMeshes[0]);
            }, "the material without the table is ready while the table isn't");
            expect(withoutTableMesh.subMeshes[0].effect!.defines).not.toContain("#define ENVIRONMENTBRDF\n");

            // Positive control: with reflection textures, the same table keeps the material waiting until it is ready.
            reflectionTextureEnabled.mockReturnValue(true);
            const withTable = new OpenPBRMaterial("with the table", scene);
            withTable.environmentBRDFTexture = table;
            definesFor(withTable);
            const withTableMesh = scene.meshes.find((candidate) => candidate.material === withTable)!;
            const withTableReady = () => {
                scene.incrementRenderId();
                return withTable.isReadyForSubMesh(withTableMesh, withTableMesh.subMeshes[0]);
            };
            for (let check = 0; check < 3; check++) {
                expect(withTableReady()).toBe(false);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            tableReady = true;
            await waitForAsync(withTableReady, "the material is ready with the table");
        });

        it("reads whether the BRDF lookup table is RGBD once the table has loaded", async () => {
            // A table that only knows it is RGBD once loaded, as when its load callback sets isRGBD. Own properties: spying on
            // the instance would reuse the spy on Texture.prototype that the other textures need.
            const table = new Texture(null, scene);
            let loaded = false;
            table.isReady = () => loaded;
            Object.defineProperty(table, "isRGBD", { get: () => loaded, configurable: true });
            const material = new OpenPBRMaterial("RGBD table", scene);
            material.environmentBRDFTexture = table;
            const defines = definesFor(material);
            const mesh = scene.meshes.find((candidate) => candidate.material === material)!;
            const isReady = () => {
                scene.incrementRenderId();
                return material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            };
            for (let check = 0; check < 3; check++) {
                expect(isReady()).toBe(false);
                await new Promise((resolve) => setTimeout(resolve, 10));
            }

            loaded = true;
            await waitForAsync(isReady, "the material is ready with the loaded table");
            expect(defines.ENVIRONMENTBRDF_RGBD).toBe(true);
            expect(mesh.subMeshes[0].effect!.defines).toContain("#define ENVIRONMENTBRDF_RGBD\n");
        });

        /**
         * Creates a lookup texture whose readiness and RGBD encoding the test controls. Own properties: spying on the instance
         * would reuse the spy on Texture.prototype that the other textures need.
         * @param state whether the table is ready and whether it is RGBD
         * @param state.ready whether the table is ready
         * @param state.rgbd whether the table is RGBD
         * @returns the table
         */
        function createTable(state: { ready: boolean; rgbd: boolean }): Texture {
            const table = new Texture(null, scene);
            table.isReady = () => state.ready;
            Object.defineProperty(table, "isRGBD", { get: () => state.rgbd, configurable: true });
            return table;
        }

        /**
         * Prepares a material until it is ready.
         * @param material the material
         * @returns a function that checks again whether the material is ready, as a new frame does, and the mesh
         */
        async function readyMaterialAsync(material: OpenPBRMaterial) {
            definesFor(material);
            const mesh = scene.meshes.find((candidate) => candidate.material === material)!;
            const isReady = () => {
                scene.incrementRenderId();
                return material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            };
            await waitForAsync(isReady, `the "${material.name}" material is ready`);
            return { isReady, mesh };
        }

        it("stops reporting ready while the BRDF lookup table it uses becomes unavailable again", async () => {
            const state = { ready: true, rgbd: false };
            const material = new OpenPBRMaterial("table reloading", scene);
            material.environmentBRDFTexture = createTable(state);
            const { isReady, mesh } = await readyMaterialAsync(material);
            expect(mesh.subMeshes[0].effect!.defines).toContain("#define ENVIRONMENTBRDF\n");

            // Without marking anything dirty, as when the table starts loading again.
            state.ready = false;
            for (let check = 0; check < 3; check++) {
                expect(isReady()).toBe(false);
            }
            state.ready = true;
            expect(isReady()).toBe(true);

            // A material that doesn't use the table doesn't wait for it.
            vi.spyOn(MaterialFlags, "ReflectionTextureEnabled", "get").mockReturnValue(false);
            const unused = new OpenPBRMaterial("table unused", scene);
            unused.environmentBRDFTexture = material.environmentBRDFTexture;
            const unusedMaterial = await readyMaterialAsync(unused);
            state.ready = false;
            expect(unusedMaterial.isReady()).toBe(true);
        });

        it("prepares the defines that read the BRDF lookup table again when the table is reloaded", async () => {
            const state = { ready: true, rgbd: false };
            const table = createTable(state);
            const material = new OpenPBRMaterial("table reloaded", scene);
            material.environmentBRDFTexture = table;
            const { isReady, mesh } = await readyMaterialAsync(material);
            expect(mesh.subMeshes[0].effect!.defines).not.toContain("#define ENVIRONMENTBRDF_RGBD\n");

            // The table reloads as RGBD. Texture.updateURL and the isRGBD setter mark the materials that have the texture.
            state.rgbd = true;
            scene.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag, (candidate) => candidate.hasTexture(table));
            await waitForAsync(() => isReady() && mesh.subMeshes[0].effect!.defines.includes("#define ENVIRONMENTBRDF_RGBD\n"), "the material decodes the table as RGBD");
        });

        it("doesn't keep drawing with an effect that decodes the BRDF lookup table differently from the table now set", async () => {
            const material = new OpenPBRMaterial("table encoding changed", scene);
            material.environmentBRDFTexture = createTable({ ready: true, rgbd: false });
            const { isReady, mesh } = await readyMaterialAsync(material);
            const linearEffect = mesh.subMeshes[0].effect!;
            expect(linearEffect.defines).not.toContain("#define ENVIRONMENTBRDF_RGBD\n");

            // Hold back the replacement, so that shader hot swapping would keep the effect that doesn't decode RGBD.
            const effectIsReady = Effect.prototype.isReady;
            const heldEffects = vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
                return this === linearEffect && effectIsReady.call(this);
            });
            material.environmentBRDFTexture = createTable({ ready: true, rgbd: true });
            for (let check = 0; check < 3; check++) {
                expect(isReady()).toBe(false);
                expect(mesh.subMeshes[0].effect).not.toBe(linearEffect);
            }

            heldEffects.mockRestore();
            await waitForAsync(isReady, "the material is ready with the replacement");
            expect(mesh.subMeshes[0].effect!.defines).toContain("#define ENVIRONMENTBRDF_RGBD\n");
        });

        it("drops the compensation with the BRDF lookup table when reflection textures are disabled", () => {
            vi.spyOn(MaterialFlags, "ReflectionTextureEnabled", "get").mockReturnValue(false);
            const defines = definesFor(new OpenPBRMaterial("no lookup table", scene));
            expect(defines.ENVIRONMENTBRDF).toBe(false);
        });

        it("keeps the BRDF lookup table for the environment lighting that disabled textures leave in place", () => {
            // Disabled textures leave REFLECTION and REFRACTED_BACKGROUND as they were, and the environment lighting can't
            // compile without the table, so turning reflection textures off then must keep it.
            const environment = new RenderTargetTexture("environment", 16, scene);
            vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
            scene.environmentTexture = environment;
            const material = new OpenPBRMaterial("environment", scene);
            material.transmissionWeight = 1;
            const background = new RenderTargetTexture("background", 16, scene);
            vi.spyOn(background, "isReadyOrNotBlocking").mockReturnValue(true);
            material.backgroundRefractionTexture = background;
            const defines = definesFor(material);
            expect([defines.REFLECTION, defines.REFRACTED_BACKGROUND, defines.ENVIRONMENTBRDF]).toEqual([true, true, true]);

            scene.texturesEnabled = false;
            const reflectionTextureEnabled = vi.spyOn(MaterialFlags, "ReflectionTextureEnabled", "get").mockReturnValue(false);
            material.markAsDirty(Material.TextureDirtyFlag);
            prepareAgain(material);
            expect([defines.REFLECTION, defines.REFRACTED_BACKGROUND, defines.ENVIRONMENTBRDF]).toEqual([true, true, true]);

            // With textures enabled, turning reflection textures off removes the environment, and the table with it.
            scene.texturesEnabled = true;
            material.backgroundRefractionTexture = null;
            prepareAgain(material);
            expect([defines.REFLECTION, defines.REFRACTED_BACKGROUND, defines.ENVIRONMENTBRDF]).toEqual([false, false, false]);
            reflectionTextureEnabled.mockRestore();
        });
    });
});
