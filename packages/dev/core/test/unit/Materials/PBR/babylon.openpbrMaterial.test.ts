import { describe, it, expect, vi, beforeEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { type Engine } from "core/Engines/engine";
import { Mesh } from "core/Meshes/mesh";
import { SubMesh } from "core/Meshes/subMesh";
import { OpenPBRMaterial, type OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { ThinTexture } from "core/Materials/Textures/thinTexture";
import { Texture } from "core/Materials/Textures/texture";
import { Scene } from "core/scene";
import { openpbrDirectLighting as openpbrDirectLightingGLSL } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { pbrDirectLightingFunctions as pbrDirectLightingFunctionsGLSL } from "core/Shaders/ShadersInclude/pbrDirectLightingFunctions";
import { pbrDirectLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrDirectLightingFunctions";
import { openpbrEnvironmentLighting as openpbrEnvironmentLightingGLSL } from "core/Shaders/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrIblFunctions as openpbrIblFunctionsGLSL } from "core/Shaders/ShadersInclude/openpbrIblFunctions";
import { openpbrIblFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrIblFunctions";
import { openpbrDirectLightingInit as openpbrDirectLightingInitGLSL } from "core/Shaders/ShadersInclude/openpbrDirectLightingInit";
import { openpbrDirectLightingInitWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLightingInit";
import { openpbrDirectLightingShadow as openpbrDirectLightingShadowGLSL } from "core/Shaders/ShadersInclude/openpbrDirectLightingShadow";
import { openpbrDirectLightingShadowWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLightingShadow";
import { lightFragment as lightFragmentGLSL } from "core/Shaders/ShadersInclude/lightFragment";
import { lightFragmentWGSL } from "core/ShadersWGSL/ShadersInclude/lightFragment";
import { openpbrPixelShader as openpbrPixelShaderGLSL } from "core/Shaders/openpbr.fragment";
import { openpbrPixelShaderWGSL } from "core/ShadersWGSL/openpbr.fragment";
import { EffectFallbacks } from "core/Materials/effectFallbacks";
import { PointLight } from "core/Lights/pointLight";
import { SpotLight } from "core/Lights/spotLight";
import { DirectionalLight } from "core/Lights/directionalLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { FreeCamera } from "core/Cameras/freeCamera";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
// Load the shadow map shaders that ShadowGenerator imports on construction before the test environment is torn down.
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";

describe("OpenPBRMaterial", () => {
    let engine: Engine;
    let scene: Scene;

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
    });

    it("reserves the fuzz BRDF and blue noise samplers when fuzz is enabled", () => {
        const textureReadiness = vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
        try {
            engine.getCaps().maxTexturesImageUnits = 4;
            engine.getCaps().textureLOD = true;
            const environment = new RenderTargetTexture("environment", 16, scene);
            vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
            scene.environmentTexture = environment;
            const material = new OpenPBRMaterial("fuzz budget", scene);
            const mesh = CreateBox("box", {}, scene);
            mesh.material = material;
            const light = new SpotLight("IES spotlight", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI / 4, 2, scene);
            light.iesProfileTexture = new Texture(null, scene);
            const subMesh = mesh.subMeshes[0];
            material.isReadyForSubMesh(mesh, subMesh);
            const defines = subMesh.materialDefines as OpenPBRMaterialDefines;
            expect(defines.REFLECTION).toBe(true);
            expect(defines.LIGHTCOUNT).toBe(1);

            material.fuzzWeight = 1;
            scene.incrementRenderId();
            material.isReadyForSubMesh(mesh, subMesh);

            expect(defines.ENVIRONMENTBRDF).toBe(true);
            expect(defines.FUZZENVIRONMENTBRDF).toBe(true);
            expect(defines.LIGHTCOUNT).toBe(0);
        } finally {
            textureReadiness.mockRestore();
            scene.dispose();
            engine.dispose();
        }
    });

    describe("SSS texture readiness blocking", () => {
        it("isReadyForSubMesh returns false when sssIrradianceTexture is assigned but not ready", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;

            const mesh = new Mesh("testMesh", scene);
            mesh.subMeshes = [];
            mesh.material = material;
            // createBoundingBox=false avoids computing bounding info on a geometry-less mesh
            new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false);

            const notReadyTexture = new ThinTexture(null);
            vi.spyOn(notReadyTexture, "isReady").mockReturnValue(false);
            const readyTexture = new ThinTexture(null);
            vi.spyOn(readyTexture, "isReady").mockReturnValue(true);

            // Assign textures before the first isReadyForSubMesh call so the
            // freshly-created MaterialDefines see them with _areTexturesDirty=true.
            material.sssIrradianceTexture = notReadyTexture;
            material.sssDepthTexture = readyTexture;

            expect(material.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(false);
        });

        it("isReadyForSubMesh returns false when sssDepthTexture is assigned but not ready", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;

            const mesh = new Mesh("testMesh", scene);
            mesh.subMeshes = [];
            mesh.material = material;
            new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false);

            const readyTexture = new ThinTexture(null);
            vi.spyOn(readyTexture, "isReady").mockReturnValue(true);
            const notReadyTexture = new ThinTexture(null);
            vi.spyOn(notReadyTexture, "isReady").mockReturnValue(false);

            material.sssIrradianceTexture = readyTexture;
            material.sssDepthTexture = notReadyTexture;

            expect(material.isReadyForSubMesh(mesh, mesh.subMeshes[0])).toBe(false);
        });

        it("scene.isReady() returns false while sssIrradianceTexture is not ready", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;

            const mesh = new Mesh("testMesh", scene);
            mesh.subMeshes = [];
            mesh.material = material;
            new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false);

            const notReadyTexture = new ThinTexture(null);
            vi.spyOn(notReadyTexture, "isReady").mockReturnValue(false);
            const readyTexture = new ThinTexture(null);
            vi.spyOn(readyTexture, "isReady").mockReturnValue(true);

            material.sssIrradianceTexture = notReadyTexture;
            material.sssDepthTexture = readyTexture;

            expect(scene.isReady()).toBe(false);
        });

        it("scene.isReady() returns false while sssDepthTexture is not ready", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;

            const mesh = new Mesh("testMesh", scene);
            mesh.subMeshes = [];
            mesh.material = material;
            new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false);

            const readyTexture = new ThinTexture(null);
            vi.spyOn(readyTexture, "isReady").mockReturnValue(true);
            const notReadyTexture = new ThinTexture(null);
            vi.spyOn(notReadyTexture, "isReady").mockReturnValue(false);

            material.sssIrradianceTexture = readyTexture;
            material.sssDepthTexture = notReadyTexture;

            expect(scene.isReady()).toBe(false);
        });

        it("scene.onReadyObservable does not fire while SSS textures are not ready", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;

            const mesh = new Mesh("testMesh", scene);
            mesh.subMeshes = [];
            mesh.material = material;
            new SubMesh(0, 0, 0, 0, 0, mesh, undefined, false);

            const notReadyTexture = new ThinTexture(null);
            vi.spyOn(notReadyTexture, "isReady").mockReturnValue(false);

            material.sssIrradianceTexture = notReadyTexture;
            material.sssDepthTexture = notReadyTexture;

            const readyCallback = vi.fn();
            scene.onReadyObservable.add(readyCallback);

            // scene.isReady() is false so _checkIsReady would not notify the observable
            expect(scene.isReady()).toBe(false);
            expect(readyCallback).not.toHaveBeenCalled();
        });
    });

    describe("Shader backend consistency", () => {
        it.each([
            ["GLSL", openpbrDirectLightingGLSL.shader],
            ["WGSL", openpbrDirectLightingWGSL.shader],
        ])("applies OpenPBR area-light Fresnel once in %s", (_language, shader) => {
            expect(shader).toContain("slab_glossy=computeOpenPBRAreaSpecularLighting(");
            expect(shader).toContain("slab_metal=computeOpenPBRAreaConductorSpecularLighting(");
            expect(shader).toContain("slab_coat=computeOpenPBRAreaSpecularLighting(");
            expect(shader).toContain("baseDielectricReflectance.coloredF0");
            expect(shader).toContain("baseConductorReflectance.coloredF0");
            expect(shader).toMatch(
                /material_dielectric_gloss(?:: vec3f)?\s*=\s*material_dielectric_base\s*\*\s*\(1\.0f?\s*-\s*specularFresnel\)\s*\+\s*slab_glossy\s*\*\s*coat_base_darkening\s*;/
            );
        });

        it.each([
            ["GLSL", pbrDirectLightingFunctionsGLSL.shader],
            ["WGSL", pbrDirectLightingFunctionsWGSL.shader],
        ])("computes OpenPBR area-light Fresnel independently of light color in %s", (_language, shader) => {
            expect(shader).toMatch(
                /fresnel(?:: vec3f)?\s*=\s*reflectance0\s*\*\s*info\.areaLightFresnel\.x\s*\+\s*\(reflectance90\s*-\s*reflectance0\)\s*\*\s*info\.areaLightFresnel\.y/
            );
            expect(shader).toMatch(/return lightColor\s*\*\s*fresnel\s*\*\s*info\.areaLightSpecular/);
            expect(shader).toMatch(/return reflectance0\s*\*\s*info\.areaLightFresnel\.x\s*\+\s*\(reflectance90\s*-\s*reflectance0\)\s*\*\s*info\.areaLightFresnel\.y/);
        });

        it.each([
            ["GLSL", pbrDirectLightingFunctionsGLSL.shader],
            ["WGSL", pbrDirectLightingFunctionsWGSL.shader],
        ])("preserves white F90 in the OpenPBR conductor area-light approximation in %s", (_language, shader) => {
            expect(shader).toContain("computeOpenPBRAreaConductorSpecularLighting");
            expect(shader).toContain("getF82B(reflectance0,edgeTint)");
            expect(shader).toMatch(/fresnel(?:: vec3f)?=reflectance0\*info\.areaLightFresnel\.x\+\(vec3f?\(1\.0f?\)-reflectance0\)\*info\.areaLightFresnel\.y-b\*f82DipMoment/);
        });

        it("preserves the GLSL vec4 area-light data argument", () => {
            expect(openpbrDirectLightingInitGLSL.shader).toContain("light{X}.vLightData,light{X}.vLightWidth.xyz");
        });

        it("passes WGSL area-light textures, samplers, and center explicitly", () => {
            expect(openpbrDirectLightingInitWGSL.shader).toContain(
                "computeAreaPreLightingInfo(areaLightsLTC1Sampler,areaLightsLTC1SamplerSampler,areaLightsLTC2Sampler,areaLightsLTC2SamplerSampler"
            );
            expect(openpbrDirectLightingInitWGSL.shader).toContain("light{X}.vLightData.xyz");
        });

        it.each([
            ["GLSL", openpbrIblFunctionsGLSL.shader, "vec2 reflectionCoords=createReflectionCoords(positionW,mappingNormal)", "normalize(vEyePosition.xyz-positionW)"],
            ["WGSL", openpbrIblFunctionsWGSL.shader, "let reflectionCoords: vec2f=createReflectionCoords(positionW,mappingNormal)", "normalize(scene.vEyePosition.xyz-positionW)"],
        ])("converts anisotropic non-cube rays to 2D coordinates in %s", (_language, shader, expectedCoordinates, expectedEyePosition) => {
            expect(shader).toContain(expectedCoordinates);
            expect(shader).toContain(expectedEyePosition);
            expect(shader).toMatch(/mappingNormalCandidate(?:: vec3f)?=originalViewDirectionW\+sampleDirection/);
            expect(shader).toContain("dot(mappingNormalCandidate,mappingNormalCandidate)>Epsilon");
            expect(shader).toContain("mappingNormal=normalize(cross(originalViewDirectionW,perpendicularAxis))");
        });

        it("uses the same precomputed conductor Fresnel input in GLSL and WGSL", () => {
            expect(openpbrDirectLightingGLSL.shader).toContain(
                "slab_metal=computeSpecularLighting(preInfo{X},normalW,vec3(1.0),coloredFresnel,specular_roughness,shadowedLightColor)"
            );
            expect(openpbrDirectLightingWGSL.shader).toContain(
                "slab_metal=computeSpecularLighting(preInfo{X},normalW,vec3f(1.0f),coloredFresnel,specular_roughness,shadowedLightColor)"
            );
        });
    });

    describe("Coat darkening", () => {
        it.each([
            ["GLSL", openpbrPixelShaderGLSL.shader, openpbrDirectLightingGLSL.shader, openpbrEnvironmentLightingGLSL.shader],
            ["WGSL", openpbrPixelShaderWGSL.shader, openpbrDirectLightingWGSL.shader, openpbrEnvironmentLightingWGSL.shader],
        ])("computes the spec's darkening once and applies it in both lighting paths in %s", (_language, fragment, direct, environment) => {
            // Delta = (1 - K) / (1 - E_b * K), weighted by coat_weight * coat_darkening, before either lighting path runs.
            const darkening = fragment.search(/coat_base_darkening=mix\(vec3f?\(1\.0f?\),\(1\.0f?-K\)\/\(1\.0f?-baseAlbedo\*K\),coat_darkening_weight\)/);
            expect(darkening).toBeGreaterThan(-1);
            expect(fragment).toMatch(/coat_darkening_weight(?:: f32)?=coat_weight\*coat_darkening;/);
            expect(fragment.indexOf("#include<openpbrEnvironmentLighting>")).toBeGreaterThan(darkening);
            expect(fragment.indexOf("#include<openpbrDirectLighting>[0..maxSimultaneousLights]")).toBeGreaterThan(darkening);
            // E_b weights the slabs as the lighting composes them, which is only known once the translucency weight is.
            const blockStart = fragment.indexOf("coat_darkening_weight>0.0");
            const block = fragment.slice(blockStart, darkening);
            expect(blockStart).toBeGreaterThan(fragment.lastIndexOf("surface_translucency_weight="));
            // The transmission slab adds the albedo of the light its volume scatters back, by its share of the dielectric.
            expect(block).toMatch(
                /baseDiffuseAlbedo(?:: vec3f)?=\(1\.0f?-surface_translucency_weight\)\*base_color\+coat_darkening_transmission_fraction\*coat_darkening_transmission_albedo;/
            );
            // The subsurface uniforms are not uploaded without SUBSURFACE_SLAB, so they are only read under it.
            expect(block).toMatch(/#ifdef SUBSURFACE_SLAB\n[^#]*subsurface_color;\n#endif/);
            expect(block.replace(/#ifdef SUBSURFACE_SLAB\n[^#]*\n#endif/, "")).not.toContain("subsurface_");
            // K_s uses the coat's own F0 and F90, so an index-matched coat returns no light.
            expect(block).toMatch(/coatInterfaceReflectance(?:: ReflectanceParams)?=dielectricReflectance\(coat_ior,1\.0f?,vec3f?\(1\.0f?\),1\.0f?\)/);
            expect(block).toContain("coatInterfaceReflectance.F0,coatInterfaceReflectance.F90)");
            for (const lighting of [direct, environment]) {
                // The coat's absorption keeps only its tint; the darkening goes on the parts of the base that reflect.
                expect(lighting).toContain("coatAbsorption=colored_transmission;");
                // The translucent slab keeps the light that passed straight through its transmission share and darkens the rest.
                expect(lighting).toMatch(
                    /slab_diffuse(?:_ibl)?\*base_color\.rgb\*coat_base_darkening,mix\(slab_translucent_forward(?:_ibl)?\*coat_darkening_transmission_share(?:_ibl)?,slab_translucent(?:_base_ibl)?,coat_base_darkening\),surface_translucency_weight\)/
                );
                expect(lighting).toMatch(/slab_metal(?:_ibl)?\*coat_base_darkening,base_metalness\)/);
                expect(lighting).not.toContain("darkened_transmission");
            }
            expect(direct).toContain("slab_glossy*specularColoredFresnel*coat_base_darkening;");
            expect(environment).toContain("slab_glossy_ibl*dielectricIblColoredFresnel*coat_base_darkening;");
            // Every assignment of the translucent slab has a matching forward part, outside the branch without the environment.
            expect(direct.match(/[;{}\n]slab_translucent=/g)?.length).toBe(4);
            expect(direct.match(/[;{}\n]slab_translucent_forward=/g)?.length).toBe(3);
            expect(direct).toContain("slab_translucent_forward=slab_translucent;");
            // Without the environment, the translucent slab is all light that came straight through, so only its subsurface
            // share is darkened.
            expect(environment).toContain(
                "mix(slab_translucent_base_ibl.rgb*coat_darkening_transmission_share_background,slab_translucent_base_ibl.rgb,coat_base_darkening),surface_translucency_weight)"
            );
            expect(environment.match(/[;{}\n]slab_translucent_forward_ibl\+?=/g)?.length).toBe(3);
        });

        it.each([
            ["GLSL", openpbrPixelShaderGLSL.shader],
            ["WGSL", openpbrPixelShaderWGSL.shader],
        ])("separates the transmission slab from the subsurface slab it is blended with in %s", (_language, fragment) => {
            // Both quantities come from the slabs' own anisotropies, once the volume is set up and before the darkening uses them.
            const darkening = fragment.indexOf("coat_darkening_weight>0.0");
            expect(fragment).toContain("transmission_slab_anisotropy=transmissionVolumeParams.anisotropy;");
            expect(fragment).toContain("subsurface_slab_anisotropy=subsurfaceVolumeParams.anisotropy;");
            const albedoAssignments = [...fragment.matchAll(/[;{}\n]coat_darkening_transmission_albedo=/g)].map((match) => match.index);
            const shareAssignments = [...fragment.matchAll(/[;{}\n]coat_darkening_transmission_share(?:_ibl|_background)?=/g)].map((match) => match.index);
            expect(albedoAssignments.length).toBe(2);
            expect(shareAssignments.length).toBe(6);
            for (const index of [...albedoAssignments, ...shareAssignments]) {
                expect(index).toBeGreaterThan(fragment.indexOf("multi_scatter_color=mix(volumeParams.ss_albedo"));
                expect(index).toBeLessThan(darkening);
            }
            // The backscatter color it reads stays finite for a volume that absorbs nothing and scatters only forward, where
            // the reduced albedo would be 0 / 0.
            expect(fragment).toMatch(/reduced_albedo(?:: vec3f)?=reduced_scatter\/maxEps(?:Vec3)?\(volumeParams\.absorption_coeff\+reduced_scatter\);/);
            // The albedo is the light the volume scatters back, without the light that passes straight through.
            expect(fragment).toMatch(/coat_darkening_transmission_albedo=\(0\.5f?-0\.5f?\*transmission_slab_anisotropy\)\*volumeParams\.multi_scatter_color;/);
            expect(fragment).toMatch(
                /coat_darkening_transmission_albedo=iso_scatter_density\*\(1\.0f?-max\(transmission_slab_anisotropy,0\.0f?\)\)\*mix\(backscatter_color,volumeParams\.multi_scatter_color,min\(1\.0f?\+transmission_slab_anisotropy,1\.0f?\)\)\*transmission_tint;/
            );
            // With one slab, or without scattering, the straight-through light is split by weight, which gives a single
            // transmission slab all of it, as before.
            expect(fragment).toMatch(
                /#else\ncoat_darkening_transmission_share=vec3f?\(coat_darkening_transmission_fraction\/max\(surface_translucency_weight,1e-6f?\)\);coat_darkening_transmission_share_ibl=coat_darkening_transmission_share;coat_darkening_transmission_share_background=coat_darkening_transmission_share;\n#endif/
            );
            expect(fragment).toContain("return transmission/max(transmission+subsurface,vec3");
        });

        it.each([
            ["GLSL", openpbrPixelShaderGLSL.shader, openpbrDirectLightingGLSL.shader, openpbrEnvironmentLightingGLSL.shader],
            ["WGSL", openpbrPixelShaderWGSL.shader, openpbrDirectLightingWGSL.shader, openpbrEnvironmentLightingWGSL.shader],
        ])("splits each lighting path's straight-through light by that path's own composition in %s", (_language, fragment, direct, environment) => {
            // Evaluates a shader expression on scalars, with every vector holding the same value in each channel.
            const evaluate = (expression: string, variables: Record<string, number>): number => {
                const js = expression
                    .replace(/(\d+\.\d*)f\b/g, "$1")
                    .replace(/\.rgb\b/g, "")
                    .replace(/volumeParams\.anisotropy/g, "anisotropy")
                    .replace(/\bvec3f?\(/g, "(");
                const names = Object.keys(variables);
                const mix = (x: number, y: number, a: number) => x * (1 - a) + y * a;
                return new Function("mix", "min", "max", ...names, `return ${js};`)(mix, Math.min, Math.max, ...names.map((name) => variables[name]));
            };
            const statement = (source: string, pattern: RegExp): string => {
                const match = source.match(pattern);
                expect(match, String(pattern)).not.toBeNull();
                return match![1];
            };
            const background = environment.slice(environment.indexOf("#elif defined(REFRACTED_BACKGROUND)"));
            expect(background.length).toBeLessThan(environment.length);

            // Each path multiplies its straight-through light by its own share.
            expect(direct).toContain("mix(slab_translucent_forward*coat_darkening_transmission_share,");
            expect(environment).toContain("mix(slab_translucent_forward_ibl*coat_darkening_transmission_share_ibl,");
            expect(background).toContain("mix(slab_translucent_base_ibl.rgb*coat_darkening_transmission_share_background,");

            // The straight-through weight the fragment shader gives each path, from the slab's anisotropy and the scatter density.
            const thinWeight = statement(fragment, /#ifdef GEOMETRY_THIN_WALLED\nreturn (vec3f?\(0\.5[^;]*);/);
            const thickWeight = statement(fragment, /return (mix\(mix\(backwardStraightThrough[^;]*);/);
            const backwardArgument = (share: string) =>
                statement(fragment, new RegExp(`[;{}\\n]${share}=openpbrTransmissionStraightThroughShare\\([^;]*,iso_scatter_density,([^;]*)\\);`));
            const paths = [
                {
                    name: "direct",
                    backward: backwardArgument("coat_darkening_transmission_share"),
                    thin: statement(direct, /[;{}\n]slab_translucent_forward=(forward_scattered_light\*\(0\.5[^;]*);/),
                    thick: (variables: Record<string, number>) =>
                        evaluate(statement(direct, /[;{}\n]slab_translucent_forward=(mix\(mix\(forward_scattered_light[^;]*);/), variables),
                },
                {
                    name: "environment",
                    backward: backwardArgument("coat_darkening_transmission_share_ibl"),
                    thin: statement(environment, /[;{}\n]slab_translucent_forward_ibl=(forward_scattered_light\*\(0\.5[^;]*);/),
                    thick: (variables: Record<string, number>) => evaluate(statement(environment, /[;{}\n]slab_translucent_forward_ibl=(mix[^;]*);/), variables),
                },
                {
                    name: "background",
                    backward: backwardArgument("coat_darkening_transmission_share_background"),
                    thin: statement(background, /[;{}\n]slab_translucent_base_ibl=(mix\(black,forward_scattered_light,0\.5[^;]*);/),
                    // Without the environment, all of the translucent term is straight-through light.
                    thick: (variables: Record<string, number>) => {
                        const iso = evaluate(statement(background, /iso_scattered_light(?:: vec3f)?=(\(1\.0f?-iso_scatter_density\)[^;]*);/), variables);
                        const blended = evaluate(statement(background, /[;{}\n]slab_translucent_base_ibl=(mix\(black,iso_scattered_light[^;]*);/), {
                            ...variables,
                            iso_scattered_light: iso,
                        });
                        return evaluate(statement(background, /[;{}\n]slab_translucent_base_ibl=(mix\(slab_translucent_base_ibl,[^;]*);/), {
                            ...variables,
                            slab_translucent_base_ibl: blended,
                        });
                    },
                },
            ];
            for (const path of paths) {
                for (let anisotropy = -1; anisotropy <= 1.0001; anisotropy += 0.25) {
                    const light = { forward_scattered_light: 1, transmission_tint: 1, black: 0, anisotropy };
                    const thinExpected = evaluate(path.thin, light);
                    expect(evaluate(thinWeight, { anisotropy }), `${path.name}, thin wall, g = ${anisotropy}`).toBeCloseTo(thinExpected, 9);
                    for (const density of [0, 0.3, 0.7, 1]) {
                        const composed = path.thick({
                            ...light,
                            iso_scatter_density: density,
                            back_to_iso_scattering_blend: Math.min(1 + anisotropy, 1),
                            iso_to_forward_scattering_blend: Math.max(anisotropy, 0),
                        });
                        const backwardStraightThrough = evaluate(path.backward, { iso_scatter_density: density });
                        const weight = evaluate(thickWeight, { anisotropy, scatterDensity: density, backwardStraightThrough });
                        expect(weight, `${path.name}, g = ${anisotropy}, d = ${density}`).toBeCloseTo(composed, 9);
                    }
                }
            }
        });
    });

    describe("Shadows", () => {
        it.each([
            ["GLSL", openpbrPixelShaderGLSL.shader],
            ["WGSL", openpbrPixelShaderWGSL.shader],
        ])("evaluates each light's shadow between its setup and its lighting in %s", (_language, shader) => {
            const init = shader.indexOf("#include<openpbrDirectLightingInit>[0..maxSimultaneousLights]");
            const shadow = shader.indexOf("#include<openpbrDirectLightingShadow>[0..maxSimultaneousLights]");
            const lighting = shader.indexOf("#include<openpbrDirectLighting>[0..maxSimultaneousLights]");
            expect(init).toBeGreaterThan(-1);
            expect(shadow).toBeGreaterThan(init);
            expect(lighting).toBeGreaterThan(shadow);
        });

        it.each([
            ["GLSL", lightFragmentGLSL.shader, openpbrDirectLightingShadowGLSL.shader],
            ["WGSL", lightFragmentWGSL.shader, openpbrDirectLightingShadowWGSL.shader],
        ])("evaluates shadows exactly as PBRMaterial does in %s", (_language, pbrLighting, openpbrShadow) => {
            // PBRMaterial's per-light shadow block, with its shared `shadow` variable renamed to OpenPBR's per-light one.
            const start = pbrLighting.indexOf("#ifdef SHADOW{X}");
            const end = pbrLighting.indexOf("aggShadow+=shadow;") + "aggShadow+=shadow;".length;
            expect(start).toBeGreaterThan(-1);
            expect(end).toBeGreaterThan(start);
            const pbrShadow = pbrLighting.slice(start, end).replace(/\bshadow\b/g, "shadow{X}");
            expect(openpbrShadow).toContain(pbrShadow);
        });

        it.each([
            [
                "GLSL",
                openpbrDirectLightingGLSL.shader,
                "vec3 lightShadow=index{X}>=0 ? shadowDebug{X} : vec3(shadow{X});",
                "vec3 lightShadow=vec3(shadow{X});",
                "vec3 shadowedLightColor=lightColor{X}.rgb*lightShadow;vec3 shadowedLightSpecular=light{X}.vLightSpecular.rgb*lightShadow;",
            ],
            [
                "WGSL",
                openpbrDirectLightingWGSL.shader,
                "let lightShadow: vec3f=select(vec3f(shadow{X}),shadowDebug{X},index{X}>=0);",
                "let lightShadow: vec3f=vec3f(shadow{X});",
                "let shadowedLightColor: vec3f=lightColor{X}.rgb*lightShadow;let shadowedLightSpecular: vec3f=light{X}.vLightSpecular.rgb*lightShadow;",
            ],
        ])("shadows each light's color before its lobes are evaluated in %s", (_language, shader, debugShadow, shadow, shadowedColors) => {
            // Past the last cascade no debug color is written, so the neutral shadow is used. A shadow fallback removes
            // SHADOW{X} and the cascade state with it, so the debug color is read only while the light has its shadow.
            expect(shader).toContain(`#if defined(SHADOW{X}) && defined(SHADOWCSMDEBUG{X})\n${debugShadow}\n#else\n${shadow}\n#endif\n${shadowedColors}`);
            // Every lobe takes the shadowed colors: the unshadowed ones appear only where the shadowed ones are made.
            expect(shader.match(/lightColor\{X\}\.rgb/g)).toHaveLength(1);
            expect(shader.match(/light\{X\}\.vLightSpecular\.rgb/g)).toHaveLength(1);
            expect(shader.match(/shadowedLightColor/g)!.length).toBeGreaterThan(10);
            // Light scattered in from the irradiance texture carries its own shadowing and is not shadowed again.
            expect(shader).toMatch(
                /iso_scattering(?:: vec3f)?=mix\(forward_scattered_light,scattered_light_from_irradiance_texture\*volumeParams\.multi_scatter_color,iso_scatter_density\)/
            );
            expect(shader).toContain("total_direct_diffuse+=slab_diffuse;");
            expect(shader).toMatch(/material_surface_direct\+=layer\(material_coated_base,slab_fuzz,fuzzFresnel\*fuzz_weight,vec3f?\(1\.0f?\),fuzz_color\);/);
        });

        // The fallback ranks the material registers for a receiver lit by the given lights: a point light with or
        // without a shadow, or a directional light with a cascaded shadow.
        const fallbackRanksFor = (lights: (boolean | "cascaded")[], multiview = false) => {
            const caster = CreateBox("caster", {}, scene);
            const camera = new FreeCamera("camera", new Vector3(0, 5, -10), scene);
            if (multiview) {
                // Only the view count of the camera's output target decides MULTIVIEW.
                camera.outputRenderTarget = { getViewCount: () => 2 } as unknown as RenderTargetTexture;
            }
            lights.forEach((shadow, index) => {
                if (shadow === "cascaded") {
                    // NullEngine reports no CSM support and cannot allocate the depth texture CSM asks for.
                    engine._features.supportCSM = true;
                    vi.spyOn(engine, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.DepthStencil));
                    const light = new DirectionalLight("light" + index, new Vector3(0, -1, 0), scene);
                    new CascadedShadowGenerator(64, light).addShadowCaster(caster);
                    return;
                }
                const light = new PointLight("light" + index, new Vector3(index, 2, 0), scene);
                if (shadow) {
                    new ShadowGenerator(64, light).addShadowCaster(caster);
                }
            });

            const material = new OpenPBRMaterial("mat", scene);
            const mesh = CreateBox("receiver", {}, scene);
            mesh.receiveShadows = true;
            mesh.material = material;

            const addFallback = vi.spyOn(EffectFallbacks.prototype, "addFallback");
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            const calls = addFallback.mock.calls.slice();
            addFallback.mockRestore();
            return {
                rankOf: (define: string) => calls.filter(([, name]) => name === define).map(([rank]) => rank),
                ranks: calls.map(([rank]) => rank),
                definesAt: (rank: number) => calls.filter(([fallbackRank]) => fallbackRank === rank).map(([, name]) => name),
            };
        };

        it("falls back to dropping every shadow first, and keeps the lights", () => {
            // Two shadowed lights around an unshadowed one.
            const { rankOf, ranks, definesAt } = fallbackRanksFor([true, false, true]);

            const [shadowRank] = rankOf("SHADOW0");
            expect(shadowRank).toBeDefined();
            // The first retry removes the shadows and nothing else.
            expect(Math.min(...ranks)).toBe(shadowRank);
            expect(definesAt(shadowRank).sort()).toEqual(["SHADOW0", "SHADOW2"]);
            // The first light is never removed, and the others only after the shadows.
            expect(rankOf("LIGHT0")).toEqual([]);
            expect(rankOf("LIGHT1")[0]).toBeGreaterThan(shadowRank);
            expect(rankOf("LIGHT2")[0]).toBeGreaterThan(rankOf("LIGHT1")[0]);
        });

        it("falls back to dropping a single light's shadow on its own", () => {
            const { rankOf, ranks, definesAt } = fallbackRanksFor([true]);

            const [shadowRank] = rankOf("SHADOW0");
            expect(Math.min(...ranks)).toBe(shadowRank);
            expect(definesAt(shadowRank)).toEqual(["SHADOW0"]);
            // HandleFallbacksForShadows returns 0 with a single light: what follows it still comes after the shadow.
            expect(rankOf("SPECULARTERM")[0]).toBeGreaterThan(shadowRank);
            expect(rankOf("NORMAL")[0]).toBeGreaterThan(shadowRank);
        });

        it("falls back to dropping the shadows before multiview", () => {
            const { rankOf, definesAt } = fallbackRanksFor([true], true);

            const [shadowRank] = rankOf("SHADOW0");
            expect(definesAt(shadowRank)).toEqual(["SHADOW0"]);
            expect(rankOf("MULTIVIEW")[0]).toBeGreaterThan(shadowRank);
        });

        it("falls back to dropping a cascaded shadow with its cascades", () => {
            // The vertex shader writes the cascades' varyings under SHADOWCSM alone, so it goes with SHADOW.
            const { rankOf } = fallbackRanksFor([false, "cascaded"]);

            const [shadowRank] = rankOf("SHADOW1");
            expect(shadowRank).toBeDefined();
            expect(rankOf("SHADOWCSM1")).toEqual([shadowRank]);
            expect(rankOf("SHADOW0")).toEqual([]);
            expect(rankOf("SHADOWCSM0")).toEqual([]);
        });
    });

    describe("Per-frame uniform gating", () => {
        // The 5 subsurface-scattering uniforms are only read by the shader inside
        // `#ifdef SUBSURFACE_SLAB`, so the per-frame UBO update loop in
        // `bindForSubMesh` skips them when SSS is inactive. The skip is wired by
        // the `requiredDefine` field on the cached `_uniformsArray` entries; this
        // test asserts the wiring is in place. The actual per-frame skip is then
        // a plain inline check in `bindForSubMesh`:
        //   `if (uniform.requiredDefine !== undefined && !defines[uniform.requiredDefine]) continue;`
        // Driving that loop end-to-end from a unit test would require a real GPU
        // pipeline context, so we cover its runtime behavior via the playground
        // perf benchmark documented in the PR instead.
        it("tags SSS uniforms with requiredDefine = 'SUBSURFACE_SLAB' and leaves other uniforms ungated", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const uniformsArray: { name: string; requiredDefine?: string }[] = (material as any)._uniformsArray;

            expect(uniformsArray.length).toBeGreaterThan(0);

            const sssUniformNames = ["vSubsurfaceWeight", "vSubsurfaceColor", "vSubsurfaceRadius", "vSubsurfaceRadiusScale", "vSubsurfaceScatterAnisotropy"];
            for (const name of sssUniformNames) {
                const uniform = uniformsArray.find((u) => u.name === name);
                expect(uniform, `expected uniform ${name} to be present`).toBeDefined();
                expect(uniform!.requiredDefine, `expected ${name} to be gated by SUBSURFACE_SLAB`).toBe("SUBSURFACE_SLAB");
            }

            // A representative non-SSS uniform must not be gated, otherwise we'd silently
            // stop pushing base-layer values to the UBO.
            const baseWeight = uniformsArray.find((u) => u.name === "vBaseWeight");
            expect(baseWeight, "expected vBaseWeight to be present").toBeDefined();
            expect(baseWeight!.requiredDefine).toBeUndefined();
        });

        it("caches firstLinkedKey on each Uniform so the per-frame loop avoids Object.keys allocation", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const uniformsArray: { name: string; firstLinkedKey: string; linkedProperties: Record<string, unknown> }[] = (material as any)._uniformsArray;

            expect(uniformsArray.length).toBeGreaterThan(0);
            for (const uniform of uniformsArray) {
                expect(uniform.firstLinkedKey, `expected ${uniform.name} to have a cached firstLinkedKey`).not.toBe("");
                expect(uniform.linkedProperties[uniform.firstLinkedKey], `cached firstLinkedKey on ${uniform.name} must point to a real linked property`).toBeDefined();
            }
        });
    });
});
