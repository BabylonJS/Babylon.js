import { describe, it, expect, vi, beforeEach } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { type Engine } from "core/Engines/engine";
import { Constants } from "core/Engines/constants";
import { Material } from "core/Materials/material";
import { Color3 } from "core/Maths/math.color";
import { Vector2, Vector3 } from "core/Maths/math.vector";
import { FreeCamera } from "core/Cameras/freeCamera";
import { Mesh } from "core/Meshes/mesh";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { SubMesh } from "core/Meshes/subMesh";
import { OpenPBRMaterial, OpenPBRMaterialDefines } from "core/Materials/PBR/openpbrMaterial";
import { GeometryBufferRenderer } from "core/Rendering/geometryBufferRenderer";
import { type ICanvas } from "core/Engines/ICanvas";
import "core/Engines/Extensions/engine.dynamicTexture";
import { DynamicTexture } from "core/Materials/Textures/dynamicTexture";
import { ThinTexture } from "core/Materials/Textures/thinTexture";
import { Texture } from "core/Materials/Textures/texture";
import { BaseTexture } from "core/Materials/Textures/baseTexture";
import { CubeTexture } from "core/Materials/Textures/cubeTexture";
import { ProceduralTexture } from "core/Materials/Textures/Procedurals/proceduralTexture";
import { NoiseProceduralTexture } from "core/Materials/Textures/Procedurals/noiseProceduralTexture";
import { Logger } from "core/Misc/logger";
import { GetDirectStore, GetMergedStore } from "core/Misc/decorators.functions";
import { type Nullable } from "core/types";
import { Scene } from "core/scene";
import { openpbrDirectLighting as openpbrDirectLightingGLSL } from "core/Shaders/ShadersInclude/openpbrDirectLighting";
import { openpbrDirectLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrDirectLighting";
import { pbrDirectLightingFunctions as pbrDirectLightingFunctionsGLSL } from "core/Shaders/ShadersInclude/pbrDirectLightingFunctions";
import { pbrDirectLightingFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrDirectLightingFunctions";
import { openpbrEnvironmentLighting as openpbrEnvironmentLightingGLSL } from "core/Shaders/ShadersInclude/openpbrEnvironmentLighting";
import { openpbrEnvironmentLightingWGSL } from "core/ShadersWGSL/ShadersInclude/openpbrEnvironmentLighting";
import { pbrHelperFunctions as pbrHelperFunctionsGLSL } from "core/Shaders/ShadersInclude/pbrHelperFunctions";
import { pbrHelperFunctionsWGSL } from "core/ShadersWGSL/ShadersInclude/pbrHelperFunctions";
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
import { VertexBuffer } from "core/Buffers/buffer";
import { Skeleton } from "core/Bones/skeleton";
import { Bone } from "core/Bones/bone";
import { Effect } from "core/Materials/effect";
import { PointLight } from "core/Lights/pointLight";
import { SpotLight } from "core/Lights/spotLight";
import { DirectionalLight } from "core/Lights/directionalLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { _GetFragmentSamplerUnitsUsed } from "core/Materials/materialHelper.functions";
// Serializing a material serializes its image processing configuration, which needs the color curves.
import "core/Materials/colorCurves";
import "core/Shaders/openpbr.vertex";
// Load the shadow map shaders that ShadowGenerator imports on construction before the test environment is torn down.
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";

// the irradiance of the stand-in renderer in the index of the irradiance GeometryBufferRenderer renders
let standInIrradiance: ThinTexture | undefined;

// Makes a stand-in for a GeometryBufferRenderer the scene's renderer, and its irradiance the only one a renderer renders. The irradiance
// a GeometryBufferRenderer renders has no direct light; with irradianceHasDirectLight, it stands in for a renderer whose irradiance has
// it, as the prepass and the frame graph render it.
const useGeometryBufferRenderer = (scene: Scene, renderer: object | null, irradianceHasDirectLight = false) => {
    Object.defineProperty(scene, "geometryBufferRenderer", { configurable: true, value: renderer });
    const index = GeometryBufferRenderer["_IrradianceTexturesWithoutDirectLight"];
    if (standInIrradiance) {
        index.delete(standInIrradiance);
    }
    const standIn = renderer as GeometryBufferRenderer | null;
    standInIrradiance =
        standIn && standIn.enableIrradiance && !irradianceHasDirectLight
            ? standIn.getGBuffer().textures[standIn.getTextureIndex(GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE)]
            : undefined;
    if (standInIrradiance) {
        index.add(standInIrradiance);
    }
};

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

    it("reserves no extra samplers for fuzz, which needs neither a lookup table nor blue noise", () => {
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

            expect(defines.FUZZ).toBe(true);
            expect(defines.ENVIRONMENTBRDF).toBe(true);
            expect(defines.FUZZENVIRONMENTBRDF).toBe(false);
            // The light keeps its sampler slot.
            expect(defines.LIGHTCOUNT).toBe(1);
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
            expect(shader).toContain("slab_glossy=computeAreaSpecularLighting(");
            expect(shader).toContain("slab_metal=specular_weight*computeOpenPBRAreaConductorSpecularLighting(");
            expect(shader).toContain("slab_coat=computeAreaSpecularLighting(");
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
            [
                "GLSL",
                openpbrIblFunctionsGLSL.shader,
                "vec2 reflectionCoords=createReflectionCoordsFromDirection(positionW,sampleDirection)",
                "vec2 createReflectionCoordsFromDirection(in vec3 vPositionW,in vec3 directionW)",
                "normalize(vEyePosition.xyz-vPositionW)",
            ],
            [
                "WGSL",
                openpbrIblFunctionsWGSL.shader,
                "let reflectionCoords: vec2f=createReflectionCoordsFromDirection(positionW,sampleDirection)",
                "fn createReflectionCoordsFromDirection(vPositionW: vec3f,directionW: vec3f)->vec2f",
                "normalize(scene.vEyePosition.xyz-vPositionW)",
            ],
        ])("converts anisotropic non-cube rays to 2D coordinates in %s", (_language, shader, expectedCoordinates, expectedHelper, expectedEyePosition) => {
            // The anisotropic samples map their direction with the shared 2D helper.
            expect(shader).toContain(expectedCoordinates);
            // The helper reflects the view about the normal halfway between the view and the direction, falls back to a normal
            // perpendicular to the view when the direction is opposite it, and maps that normal as the 2D reflection does.
            expect(shader).toContain(expectedHelper);
            const helper = shader.slice(shader.indexOf(expectedHelper));
            expect(helper).toContain(expectedEyePosition);
            expect(helper).toMatch(/mappingNormalCandidate(?:: vec3f)?=originalViewDirectionW\+directionW/);
            expect(helper).toContain("dot(mappingNormalCandidate,mappingNormalCandidate)>Epsilon");
            expect(helper).toContain("mappingNormal=normalize(cross(originalViewDirectionW,perpendicularAxis))");
            expect(helper).toContain("return createReflectionCoords(vPositionW,mappingNormal)");
        });

        it("uses the same precomputed conductor Fresnel input in GLSL and WGSL", () => {
            expect(openpbrDirectLightingGLSL.shader).toContain(
                "slab_metal=computeSpecularLighting(preInfo{X},normalW,vec3(1.0),coloredFresnel,specular_roughness,shadowedLightColor)"
            );
            expect(openpbrDirectLightingWGSL.shader).toContain(
                "slab_metal=computeSpecularLighting(preInfo{X},normalW,vec3f(1.0f),coloredFresnel,specular_roughness,shadowedLightColor)"
            );
        });

        it.each([
            ["GLSL", openpbrDirectLightingGLSL.shader],
            ["WGSL", openpbrDirectLightingWGSL.shader],
        ])("applies the conductor Fresnel to the anisotropic metal lobe in %s", (_language, shader) => {
            // The OpenPBR anisotropic specular has no Fresnel term, so the metal lobe must apply the one the isotropic lobe uses.
            expect(shader).toContain(
                "slab_metal=computeAnisotropicSpecularLighting(preInfo{X},viewDirectionW,normalW,baseGeoInfo.anisotropicTangent,baseGeoInfo.anisotropicBitangent,baseGeoInfo.anisotropy,shadowedLightColor)*coloredFresnel"
            );
        });

        it.each([
            ["GLSL", pbrHelperFunctionsGLSL.shader],
            ["WGSL", pbrHelperFunctionsWGSL.shader],
        ])("maps the anisotropic roughness from alphaG without squaring it again in %s", (_language, shader) => {
            // alphaG is already the squared roughness, so the anisotropic alphas scale it linearly, as the IBL path does.
            expect(shader).toMatch(/alphaT(?:: f32)?=max\(alphaG\*sqrt\(2\.0\/\(1\.0\+\(1\.0-anisotropy\)\*\(1\.0-anisotropy\)\)\),MINIMUMVARIANCE\)/);
            expect(shader).not.toContain("alphaG*alphaG*sqrt");
        });
    });

    describe("Fuzz", () => {
        it.each([
            ["GLSL", openpbrPixelShaderGLSL.shader, openpbrDirectLightingGLSL.shader, openpbrEnvironmentLightingGLSL.shader],
            ["WGSL", openpbrPixelShaderWGSL.shader, openpbrDirectLightingWGSL.shader, openpbrEnvironmentLightingWGSL.shader],
        ])("weights the sheen lobe by its directional albedo at the view in both lighting paths in %s", (_language, fragment, direct, environment) => {
            // The fuzz normal faces the viewer before either lighting path sees it.
            expect(fragment).toMatch(
                /fuzzNormalW=dot\(fuzzNormalW,viewDirectionW\)<0\.0 \? -fuzzNormalW : fuzzNormalW;|fuzzNormalW: vec3f=select\(fuzzBlendedNormalW,-fuzzBlendedNormalW,dot\(fuzzBlendedNormalW,viewDirectionW\)<0\.0\);/
            );
            // Head-on, the LTC frame comes from the normal alone, not from a tangent frame the mesh may lack.
            expect(fragment).toMatch(
                /fuzzLtcX(?:: vec3f)?=(?:select\(fuzzAcrossNormal,|fuzzLtcXLengthSquared>1e-8 \? fuzzLtcX\*inversesqrt\(fuzzLtcXLengthSquared\) : fuzzAcrossNormal;)/
            );
            expect(fragment).not.toContain("fuzzTangent");
            // The albedo and the LTC are computed once, from N.V clamped to 1 and the roughness clamped to the fits' range.
            expect(fragment).toMatch(/fuzzNdotV(?:: f32)?=min\(fuzzGeoInfo\.NdotV,1\.0\);/);
            expect(fragment).toMatch(/fuzzLtcRoughness(?:: f32)?=clamp\(fuzz_roughness,0\.01,1\.0\);/);
            expect(fragment).toMatch(/fuzzAlbedo(?:: f32)?=getFuzzDirectionalAlbedo\(fuzzNdotV,fuzzLtcRoughness\);/);
            expect(fragment).toMatch(/fuzzLtcInverse(?:: vec2f)?=getFuzzLTCInverse\(fuzzNdotV,fuzzLtcRoughness\);/);
            // Each light evaluates the lobe in the view's frame, without the fuzz lookup table.
            expect(direct).toContain("fuzzFresnel=fuzzAlbedo;");
            expect(direct).toContain("slab_fuzz=shadowedLightColor*preInfo{X}.attenuation*evalFuzz(preInfo{X}.L,fuzzNormalW,fuzzLtcX,fuzzLtcY,fuzzLtcInverse);");
            expect(direct).not.toContain("getFuzzBRDFLookup");
            expect(direct).toMatch(/material_surface_direct\+=layer\(material_coated_base,slab_fuzz,fuzzFresnel\*fuzz_weight,vec3f?\(1\.0f?\),fuzz_color\);/);
            // The environment uses the same albedo, not twice the table's, and reflects the irradiance at the fuzz normal.
            expect(environment).toMatch(/fuzzIblFresnel(?:: f32)?=fuzzAlbedo;/);
            expect(environment).toMatch(/fuzzEnvironmentLight(?:: vec3f)?=sampleIrradiance\(\s*fuzzNormalW/);
            expect(environment).not.toContain("getFuzzBRDFLookup");
            expect(environment).not.toContain("FUZZ_IBL_SAMPLES");
            expect(environment).toMatch(/material_surface_ibl=layer\(material_coated_base_ibl,slab_fuzz_ibl,fuzzIblFresnel\*fuzz_weight,vec3f?\(1\.0f?\),fuzz_color\);/);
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
            // The metal's albedo is its F0 scaled by specular_weight, which the OpenPBR conductor model leaves to the lighting.
            expect(block).toMatch(
                /baseConductorAlbedo(?:: vec3f)?=baseConductorReflectance\.coloredF0;\n#if \(CONDUCTOR_SPECULAR_MODEL==CONDUCTOR_SPECULAR_MODEL_OPENPBR\)\nbaseConductorAlbedo\*=specular_weight;\n#endif\n/
            );
            expect(block).toMatch(/baseAlbedo(?:: vec3f)?=clamp\(mix\(baseDielectricAlbedo,baseConductorAlbedo,base_metalness\)/);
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

        it("falls back to dropping the shadow before switching a receiver skinned on the GPU to CPU skinning", () => {
            const caster = CreateBox("caster", {}, scene);
            new FreeCamera("camera", new Vector3(0, 5, -10), scene);
            new ShadowGenerator(64, new PointLight("light", new Vector3(0, 2, 0), scene)).addShadowCaster(caster);

            const mesh = CreateBox("receiver", {}, scene);
            const vertexCount = mesh.getTotalVertices();
            const weights = new Float32Array(vertexCount * 4);
            for (let i = 0; i < vertexCount; i++) {
                weights[i * 4] = 1;
            }
            mesh.setVerticesData(VertexBuffer.MatricesIndicesKind, new Float32Array(vertexCount * 4));
            mesh.setVerticesData(VertexBuffer.MatricesWeightsKind, weights);
            mesh.skeleton = new Skeleton("skeleton", "skeleton", scene);
            new Bone("bone", mesh.skeleton);
            mesh.numBoneInfluencers = 1;
            mesh.receiveShadows = true;
            mesh.material = new OpenPBRMaterial("mat", scene);

            const addCPUSkinningFallback = vi.spyOn(EffectFallbacks.prototype, "addCPUSkinningFallback");
            // The effect can compile on the null engine before the test reduces its fallbacks, which unbinds the mesh from them:
            // keep it bound, as it is while a compilation fails.
            const unBindMesh = vi.spyOn(EffectFallbacks.prototype, "unBindMesh").mockImplementation(() => {});
            mesh.material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            const fallbacks = addCPUSkinningFallback.mock.contexts[0] as EffectFallbacks;
            addCPUSkinningFallback.mockRestore();
            unBindMesh.mockRestore();
            const effect = mesh.subMeshes[0].effect!;
            expect(fallbacks).toBeInstanceOf(EffectFallbacks);
            expect(effect.defines).toContain("#define NUM_BONE_INFLUENCERS 1\n");
            expect(effect.defines).toContain("#define SHADOW0\n");

            // The first retry drops the shadow and keeps the mesh skinned on the GPU.
            const withoutShadow = fallbacks.reduce(effect.defines, effect);
            expect(withoutShadow).not.toContain("#define SHADOW0\n");
            expect(withoutShadow).toContain("#define NUM_BONE_INFLUENCERS 1\n");
            expect(mesh.computeBonesUsingShaders).toBe(true);
            expect(effect._bonesComputationForcedToCPU).toBe(false);

            // CPU skinning stays a fallback for when dropping the shadow is not enough.
            expect(fallbacks.hasMoreFallbacks).toBe(true);
            const withCPUSkinning = fallbacks.reduce(withoutShadow, effect);
            expect(withCPUSkinning).toContain("#define NUM_BONE_INFLUENCERS 0\n");
            expect(mesh.computeBonesUsingShaders).toBe(false);
            expect(effect._bonesComputationForcedToCPU).toBe(true);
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

    describe("clone", () => {
        it("preserves representative OpenPBR inputs", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColor = new Color3(0.2, 0.3, 0.4);
            material.specularRoughness = 0.61;
            material.specularRoughnessAnisotropy = 0.72;
            material.geometryTangent = new Vector2(0, 1);
            material.transmissionWeight = 0.43;
            material.subsurfaceWeight = 0.54;
            material.coatWeight = 0.65;
            material.fuzzWeight = 0.76;
            material.geometryThinWalled = 1;
            material.geometryOpacity = 0.87;
            material.emissionColor = new Color3(1.2, 0.4, 0.1);
            material.thinFilmWeight = 0.98;

            const clone = material.clone("clone");

            expect(clone.baseColor).toEqual(material.baseColor);
            expect(clone.baseColor).not.toBe(material.baseColor);
            expect(clone.specularRoughness).toBe(material.specularRoughness);
            expect(clone.specularRoughnessAnisotropy).toBe(material.specularRoughnessAnisotropy);
            expect(clone.geometryTangent).toEqual(material.geometryTangent);
            expect(clone.geometryTangent).not.toBe(material.geometryTangent);
            expect(clone.transmissionWeight).toBe(material.transmissionWeight);
            expect(clone.subsurfaceWeight).toBe(material.subsurfaceWeight);
            expect(clone.coatWeight).toBe(material.coatWeight);
            expect(clone.fuzzWeight).toBe(material.fuzzWeight);
            expect(clone.geometryThinWalled).toBe(material.geometryThinWalled);
            expect(clone.geometryOpacity).toBe(material.geometryOpacity);
            expect(clone.emissionColor).toEqual(material.emissionColor);
            expect(clone.thinFilmWeight).toBe(material.thinFilmWeight);
        });

        it("clones a shared OpenPBR texture only once by default", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const texture = new Texture(null, scene);
            texture.uScale = 2;
            const cloneTexture = vi.spyOn(texture, "clone");
            material.baseColorTexture = texture;
            material.geometryOpacityTexture = texture;
            material.backgroundRefractionTexture = texture;

            const clone = material.clone("clone");

            expect(cloneTexture).toHaveBeenCalledTimes(1);
            expect(clone.baseColorTexture).toBeInstanceOf(Texture);
            expect(clone.baseColorTexture).not.toBe(texture);
            expect(clone.baseColorTexture).toBe(clone.geometryOpacityTexture);
            expect(clone.backgroundRefractionTexture === clone.baseColorTexture).toBe(true);
            expect((clone.baseColorTexture as Texture).uScale).toBe(2);

            const dispose = vi.spyOn(clone.baseColorTexture!, "dispose");
            clone.dispose(false, true);
            expect(dispose).toHaveBeenCalledTimes(1);
        });

        it("clones each OpenPBR texture binding when texture reuse is disabled", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const texture = new Texture(null, scene);
            const cloneTexture = vi.spyOn(texture, "clone");
            material.baseColorTexture = texture;
            material.geometryOpacityTexture = texture;
            material.backgroundRefractionTexture = texture;

            const clone = material.clone("clone", false);

            expect(cloneTexture).toHaveBeenCalledTimes(3);
            expect(clone.backgroundRefractionTexture).toBeInstanceOf(Texture);
            expect(clone.backgroundRefractionTexture).not.toBe(clone.baseColorTexture);
            expect(clone.backgroundRefractionTexture).not.toBe(clone.geometryOpacityTexture);
            expect(clone.baseColorTexture).toBeInstanceOf(Texture);
            expect(clone.geometryOpacityTexture).toBeInstanceOf(Texture);
            expect(clone.baseColorTexture).not.toBe(clone.geometryOpacityTexture);

            const disposeBackground = vi.spyOn(clone.backgroundRefractionTexture!, "dispose");
            clone.dispose(false, true);
            expect(disposeBackground).toHaveBeenCalledTimes(1);
        });

        it("keeps a render target bound to the clone", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const texture = new RenderTargetTexture("render target", 16, scene);
            const cloneTexture = vi.spyOn(texture, "clone");
            material.baseColorTexture = texture;
            material.backgroundRefractionTexture = texture;

            const clone = material.clone("clone");

            expect(clone.baseColorTexture === texture).toBe(true);
            expect(clone.backgroundRefractionTexture === texture).toBe(true);
            expect(cloneTexture).not.toHaveBeenCalled();

            const dispose = vi.spyOn(texture, "dispose");
            clone.dispose(false, true);
            expect(dispose).not.toHaveBeenCalled();
        });

        // A subclass with its own class name, as AdvancedDynamicTexture is in the GUI package.
        class SubclassedDynamicTexture extends DynamicTexture {
            public override getClassName(): string {
                return "SubclassedDynamicTexture";
            }
        }

        it.each([
            ["a dynamic texture", DynamicTexture],
            ["a dynamic texture subclass", SubclassedDynamicTexture],
        ])("keeps %s bound to the clone when its image is a raw texture, as on Babylon Native", (_, DynamicTextureClass) => {
            // Babylon Native creates the image of a dynamic texture as a raw texture.
            vi.spyOn(engine, "createDynamicTexture").mockImplementation((width, height, generateMipMaps, samplingMode) =>
                engine.createRawTexture(new Uint8Array(width * height * 4), width, height, Constants.TEXTUREFORMAT_RGBA, generateMipMaps, false, samplingMode)
            );
            vi.spyOn(engine, "createCanvas").mockReturnValue({ width: 0, height: 0, getContext: () => ({}) } as unknown as ICanvas);
            const texture = new DynamicTextureClass("dynamic", 16, scene);
            expect(texture.getInternalTexture()?.source).toBe(InternalTextureSource.Raw);
            const cloneTexture = vi.spyOn(texture, "clone");
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = texture;

            const clone = material.clone("clone");

            expect(clone.baseColorTexture === texture).toBe(true);
            expect(cloneTexture).not.toHaveBeenCalled();

            const dispose = vi.spyOn(texture, "dispose");
            clone.dispose(false, true);
            expect(dispose).not.toHaveBeenCalled();
        });

        it("copies distinct engine-owned textures separately", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = new Texture("color.png", engine);
            material.geometryOpacityTexture = new Texture("opacity.png", engine);
            const clone = material.clone("clone");

            expect(clone.baseColorTexture).not.toBe(clone.geometryOpacityTexture);
            expect(clone.baseColorTexture?.getInternalTexture()?.url).toBe("color.png");
            expect(clone.geometryOpacityTexture?.getInternalTexture()?.url).toBe("opacity.png");
        });

        it("can load a cloned deferred texture from its original descriptor", () => {
            scene.useDelayedTextureLoading = true;
            const buffer = new Uint8Array([1, 2, 3, 4]);
            const material = new OpenPBRMaterial("mat", scene);
            const texture = new Texture("data:deferred", scene, { buffer, format: Constants.TEXTUREFORMAT_R, forcedExtension: ".png" });
            material.baseColorTexture = texture;
            expect(texture.getInternalTexture()).toBeNull();
            const create = vi.spyOn(engine, "createTexture");
            const clone = material.clone("clone");

            expect(clone.baseColorTexture).toBeInstanceOf(Texture);
            expect(clone.baseColorTexture!.getInternalTexture()).toBeNull();
            clone.baseColorTexture!.delayLoad();
            expect(clone.baseColorTexture!.isReady()).toBe(true);
            expect(create.mock.lastCall?.[0]).toBe("data:deferred");
            expect(create.mock.lastCall?.[7]).toBe(buffer);
            expect(create.mock.lastCall?.[9]).toBe(Constants.TEXTUREFORMAT_R);
            expect(create.mock.lastCall?.[10]).toBe(".png");
        });

        it.each(["https://example.invalid/texture.png", "data:image/png;base64,AA=="])("loads a cloned deferred texture with a serialized name of %s", (name) => {
            scene.useDelayedTextureLoading = true;
            const texture = Texture.Parse({ name, url: "" }, scene, "");
            expect(texture).toBeInstanceOf(Texture);
            expect((texture as Texture).url).toBe("");
            expect(texture!.delayLoadState).toBe(Constants.DELAYLOADSTATE_NOTLOADED);

            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = texture;
            const create = vi.spyOn(engine, "createTexture");
            const clonedTexture = material.clone("clone").baseColorTexture!;
            expect(clonedTexture.getInternalTexture()).toBeNull();

            clonedTexture.delayLoad();
            expect(create.mock.lastCall?.[0]).toBe(name);
            expect(clonedTexture.isReady()).toBe(true);
        });

        it("shares the subsurface irradiance and depth textures", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const irradiance = new ThinTexture(null);
            const depth = new ThinTexture(null);
            material.sssIrradianceTexture = irradiance;
            material.sssDepthTexture = depth;

            const clone = material.clone("clone", false);

            expect(clone.sssIrradianceTexture).toBe(irradiance);
            expect(clone.sssDepthTexture).toBe(depth);
        });

        it("resolves the current G-buffer after cloning a prepared material", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;
            const mesh = new Mesh("mesh", scene);
            const prepare = (source: OpenPBRMaterial) => {
                const defines = new OpenPBRMaterialDefines();
                source["_prepareDefines"](mesh, mesh, defines);
                return defines;
            };
            const useGBuffer = (textures: ThinTexture[]) => {
                useGeometryBufferRenderer(scene, {
                    enableIrradiance: true,
                    enableScreenspaceDepth: true,
                    getTextureIndex: (type: number) => (type === GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE ? 0 : 1),
                    getGBuffer: () => ({ textures }),
                });
            };
            useGBuffer([new ThinTexture(null), new ThinTexture(null)]);
            expect(prepare(material).USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER).toBe(true);

            const clone = material.clone("clone");
            const irradiance = new ThinTexture(null);
            const depth = new ThinTexture(null);
            useGBuffer([irradiance, depth]);
            expect(prepare(clone).USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER).toBe(true);
            expect(clone.sssIrradianceTexture).toBe(irradiance);
            expect(clone.sssDepthTexture).toBe(depth);

            clone.sssIrradianceTexture = new ThinTexture(null);
            const mixed = prepare(clone);
            expect(mixed.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING).toBe(true);
            expect(mixed.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER).toBe(false);
        });

        it("follows the irradiance input's source for G-buffer direct lighting when only depth is assigned", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;
            const mesh = new Mesh("mesh", scene);
            const prepare = () => {
                const defines = new OpenPBRMaterialDefines();
                material["_prepareDefines"](mesh, mesh, defines);
                return defines;
            };
            const irradiance = new ThinTexture(null);
            useGeometryBufferRenderer(scene, {
                enableIrradiance: true,
                enableScreenspaceDepth: true,
                getTextureIndex: (type: number) => (type === GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE ? 0 : 1),
                getGBuffer: () => ({ textures: [irradiance, new ThinTexture(null)] }),
            });
            material.sssDepthTexture = new ThinTexture(null);

            // The G-buffer's irradiance has no direct light, so the shader must still add it.
            const defines = prepare();
            expect(material.sssIrradianceTexture).toBe(irradiance);
            expect(defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING).toBe(true);
            expect(defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER).toBe(true);
            expect(defines.USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS).toBe(false);

            // An irradiance texture from elsewhere carries its own direct light.
            material.sssIrradianceTexture = new ThinTexture(null);
            expect(prepare().USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER).toBe(false);
        });

        it("rebuilds a compiled effect when the G-buffer scattering inputs appear or disappear", async () => {
            new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;
            // Report readiness only once the effect for the current inputs has compiled.
            material.allowShaderHotSwapping = false;
            const mesh = CreateBox("box", {}, scene);
            mesh.material = material;
            const subMesh = mesh.subMeshes[0];
            const readyTexture = () => {
                const texture = new ThinTexture(null);
                vi.spyOn(texture, "isReady").mockReturnValue(true);
                return texture;
            };
            const depth = readyTexture();
            const irradiance = readyTexture();
            // Stands in for GeometryBufferRenderer: screen-space depth comes before irradiance, and a disabled output keeps
            // its last index, which the next enabled output may now use.
            const setGBuffer = (outputs: { depth: boolean; irradiance: boolean } | null) => {
                const textures = outputs ? [...(outputs.depth ? [depth] : []), ...(outputs.irradiance ? [irradiance] : [])] : [];
                const depthIndex = 0;
                const irradianceIndex = outputs?.depth ? 1 : 0;
                useGeometryBufferRenderer(
                    scene,
                    outputs && {
                        enableIrradiance: outputs.irradiance,
                        enableScreenspaceDepth: outputs.depth,
                        getTextureIndex: (type: number) => (type === GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE ? irradianceIndex : depthIndex),
                        getGBuffer: () => ({ textures }),
                    }
                );
            };
            const nextFrame = async () => {
                scene.incrementRenderId();
                await material.forceCompilationAsync(mesh);
                expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true);
                return subMesh.effect!;
            };

            setGBuffer(null);
            const withoutGBuffer = await nextFrame();
            expect(withoutGBuffer.defines).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");

            setGBuffer({ depth: true, irradiance: true });
            const withGBuffer = await nextFrame();
            expect(withGBuffer).not.toBe(withoutGBuffer);
            expect(withGBuffer.defines).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");
            expect(await nextFrame()).toBe(withGBuffer);

            // Disabling depth alone moves irradiance into the depth output's old index.
            setGBuffer({ depth: false, irradiance: true });
            expect(material.sssDepthTexture).toBeNull();
            expect(material.sssIrradianceTexture).toBe(irradiance);
            const withoutDepth = await nextFrame();
            expect(withoutDepth.defines).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");

            setGBuffer({ depth: true, irradiance: true });
            expect((await nextFrame()).defines).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

            setGBuffer({ depth: true, irradiance: false });
            expect(material.sssIrradianceTexture).toBeNull();
            expect((await nextFrame()).defines).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");

            setGBuffer(null);
            const afterGBuffer = await nextFrame();
            expect(afterGBuffer.defines).not.toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
        });

        it("rebuilds a compiled effect when the resolved irradiance gains or loses the direct light", async () => {
            new FreeCamera("camera", new Vector3(0, 0, -5), scene);
            const material = new OpenPBRMaterial("mat", scene);
            material.subsurfaceWeight = 0.5;
            // Report readiness only once the effect for the current inputs has compiled.
            material.allowShaderHotSwapping = false;
            const mesh = CreateBox("box", {}, scene);
            mesh.material = material;
            const subMesh = mesh.subMeshes[0];
            const readyTexture = () => {
                const texture = new ThinTexture(null);
                vi.spyOn(texture, "isReady").mockReturnValue(true);
                return texture;
            };
            const useRenderer = (irradianceHasDirectLight: boolean) => {
                const textures = [readyTexture(), readyTexture()];
                useGeometryBufferRenderer(
                    scene,
                    {
                        enableIrradiance: true,
                        enableScreenspaceDepth: true,
                        getTextureIndex: (type: number) => (type === GeometryBufferRenderer.IRRADIANCE_TEXTURE_TYPE ? 0 : 1),
                        getGBuffer: () => ({ textures }),
                    },
                    irradianceHasDirectLight
                );
            };
            const nextFrame = async () => {
                scene.incrementRenderId();
                await material.forceCompilationAsync(mesh);
                expect(material.isReadyForSubMesh(mesh, subMesh)).toBe(true);
                const effect = subMesh.effect!;
                // both inputs resolve throughout, so the effect always samples them
                expect(effect.defines.split("\n")).toContain("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING");
                return effect;
            };
            const addsDirectLight = (effect: Effect) => effect.defines.split("\n").includes("#define USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER");

            // No setter sees the resolved irradiance change: only the defines prepared each frame do.
            useRenderer(false);
            const withoutDirectLight = await nextFrame();
            expect(addsDirectLight(withoutDirectLight)).toBe(true);
            expect(await nextFrame()).toBe(withoutDirectLight);

            // a renderer whose irradiance includes the direct light
            useRenderer(true);
            const withDirectLight = await nextFrame();
            expect(withDirectLight).not.toBe(withoutDirectLight);
            expect(addsDirectLight(withDirectLight)).toBe(false);
            expect(await nextFrame()).toBe(withDirectLight);

            useRenderer(false);
            const withoutDirectLightAgain = await nextFrame();
            expect(withoutDirectLightAgain).not.toBe(withDirectLight);
            expect(addsDirectLight(withoutDirectLightAgain)).toBe(true);
        });

        it("preserves authored quality settings and environment BRDF overrides", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const defaultBRDF = material.environmentBRDFTexture;
            expect(defaultBRDF).not.toBeNull();
            expect(material.clone("default").environmentBRDFTexture === defaultBRDF).toBe(true);

            material.refractionHighQualityBlur = false;
            material.sssQuality = OpenPBRMaterial.SSS_QUALITY_HIGH;
            material.realTimeFiltering = true;
            material.realTimeFilteringQuality = Constants.TEXTURE_FILTERING_QUALITY_HIGH;
            material.fuzzSampleNumber = 8;
            const customBRDF = new Texture("brdf.png", scene);
            material.environmentBRDFTexture = customBRDF;
            material.baseColorTexture = customBRDF;
            const clone = material.clone("custom");

            expect(clone.refractionHighQualityBlur).toBe(false);
            expect(clone.sssQuality).toBe(OpenPBRMaterial.SSS_QUALITY_HIGH);
            expect(clone.realTimeFiltering).toBe(true);
            expect(clone.realTimeFilteringQuality).toBe(Constants.TEXTURE_FILTERING_QUALITY_HIGH);
            expect(clone.fuzzSampleNumber).toBe(8);
            expect(clone.environmentBRDFTexture === clone.baseColorTexture).toBe(true);
            expect(clone.environmentBRDFTexture?.getInternalTexture()?.url).toBe("brdf.png");

            material.environmentBRDFTexture = null;
            expect(material.clone("disabled").environmentBRDFTexture).toBeNull();
        });

        it("preserves how packed glTF textures are read", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = new Texture(null, scene);
            material.baseColorTexture.hasAlpha = true;
            material.transparencyMode = Material.MATERIAL_ALPHABLEND;
            material._useAlphaFromBaseColorTexture = true;
            material.baseMetalnessTexture = new Texture(null, scene);
            material._useMetallicFromMetallicTextureBlue = true;
            material._useRoughnessFromMetallicTextureGreen = true;
            material._useGltfStyleAnisotropy = true;

            const clone = material.clone("clone");

            expect(clone._useAlphaFromBaseColorTexture).toBe(true);
            expect(clone._useMetallicFromMetallicTextureBlue).toBe(true);
            expect(clone._useRoughnessFromMetallicTextureGreen).toBe(true);
            expect(clone._useGltfStyleAnisotropy).toBe(true);
        });
    });

    // The OpenPBR inputs are kept in the material's registry of properties and samplers, rather than in serializable
    // properties, so serialize and Parse carry them over themselves. These tests go over the whole registry, so they
    // cover inputs added later too.
    describe("serialize and Parse", () => {
        interface IRegistry {
            _propertyList: Record<string, { defaultValue: any; value: any }>;
            _samplersList: Record<string, { value: Nullable<BaseTexture> }>;
        }
        const registryOf = (material: OpenPBRMaterial) => material as unknown as IRegistry;

        // Serializes the material to JSON text, and parses that into a scene of its own, as a .babylon file is.
        function roundTrip(material: OpenPBRMaterial, target = new Scene(engine)): OpenPBRMaterial {
            return OpenPBRMaterial.Parse(JSON.parse(JSON.stringify(material.serialize())), target, "");
        }

        // A value of the property's type that differs from its default, and from that of every other property.
        function nonDefaultValue(defaultValue: any, index: number): any {
            const offset = (index + 1) / 64;
            if (typeof defaultValue === "number") {
                return defaultValue + offset;
            }
            return defaultValue.constructor.FromArray(defaultValue.asArray().map((component: number, i: number) => component + offset + i / 8));
        }

        // Sets every property and sampler of the registry, the emission coat's included, and gives the emission its coat.
        function createMaterialWithEveryInput(): OpenPBRMaterial {
            const material = new OpenPBRMaterial("mat", scene);
            const registry = registryOf(material);
            Object.values(registry._propertyList).forEach((property, index) => {
                property.value = nonDefaultValue(property.defaultValue, index);
            });
            Object.entries(registry._samplersList).forEach(([key, sampler], index) => {
                // One cube texture, which must be parsed back as one.
                const texture = key === "_geometryThicknessTexture" ? new CubeTexture("cube.env", scene) : new Texture(`${key}.png`, scene);
                texture.level = 1 + index / 8;
                texture.coordinatesIndex = index % 4;
                sampler.value = texture;
            });
            const fields = material as any;
            material._setEmissionCoat(
                fields._emissionCoatWeight.value,
                fields._emissionCoatColor.value,
                fields._emissionCoatIor.value,
                fields._emissionCoatWeightTexture.value,
                fields._emissionCoatColorTexture.value,
                fields._emissionCoatNormalTexture.value
            );
            return material;
        }

        const describeTexture = (texture: Nullable<BaseTexture>) =>
            texture && { className: texture.getClassName(), name: texture.name, level: texture.level, coordinatesIndex: texture.coordinatesIndex };

        function expectSameInputs(parsed: OpenPBRMaterial, source: OpenPBRMaterial): void {
            const parsedRegistry = registryOf(parsed);
            const sourceRegistry = registryOf(source);
            for (const key in sourceRegistry._propertyList) {
                const value = sourceRegistry._propertyList[key].value;
                const parsedValue = parsedRegistry._propertyList[key].value;
                // Equal, and a vector or color of its own.
                expect({ key, value: parsedValue, shared: typeof value === "object" && parsedValue === value }).toEqual({ key, value, shared: false });
            }
            for (const key in sourceRegistry._samplersList) {
                const texture = sourceRegistry._samplersList[key].value;
                const parsedTexture = parsedRegistry._samplersList[key].value;
                expect(texture).not.toBeNull();
                expect({ key, texture: describeTexture(parsedTexture) }).toEqual({ key, texture: describeTexture(texture) });
                expect(parsedTexture).not.toBe(texture);
                expect(parsedTexture!.getScene()).toBe(parsed.getScene());
            }
        }

        it("round-trips every input value and texture", () => {
            const material = createMaterialWithEveryInput();

            const parsed = roundTrip(material);

            expectSameInputs(parsed, material);
            expect(parsed.baseColorTexture?.name).toBe("_baseColorTexture.png");
            expect(parsed.geometryThicknessTexture?.getClassName()).toBe("CubeTexture");
        });

        it("writes the inputs under the names of their properties, apart from the serializable properties", () => {
            const material = createMaterialWithEveryInput();
            const registry = registryOf(material);
            const serialized = material.serialize();
            const serializableNames = Object.entries(GetMergedStore(material)).map(([key, member]) => member.sourceName ?? key);

            const names = [...Object.keys(registry._propertyList), ...Object.keys(registry._samplersList)].map((key) => key.substring(1));
            expect(names.filter((name) => serializableNames.includes(name))).toEqual([]);
            // Each input has a property of that name, and the emission coat is written on its own.
            const inputs = names.filter((name) => !name.startsWith("emissionCoat"));
            expect(inputs.filter((name) => !(name in material) || !(name in serialized))).toEqual([]);
            expect(names.filter((name) => name in serialized)).toEqual(inputs);
            expect(serialized.baseColor).toEqual(material.baseColor.asArray());
            expect(serialized.customType).toBe("BABYLON.OpenPBRMaterial");
        });

        it("parses each serialized texture once", () => {
            const serialized = JSON.parse(JSON.stringify(createMaterialWithEveryInput().serialize()));
            const target = new Scene(engine);
            const parseTexture = vi.spyOn(Texture, "Parse");

            const parsed = OpenPBRMaterial.Parse(serialized, target, "");

            const textures = Object.values(registryOf(parsed)._samplersList).map((sampler) => sampler.value);
            expect(textures.every((texture) => texture && target.textures.includes(texture))).toBe(true);
            expect(new Set(textures).size).toBe(textures.length);
            expect(parseTexture).toHaveBeenCalledTimes(textures.length);
            parseTexture.mockRestore();
        });

        it("round-trips how the inputs read the channels of their textures", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const fields = material as any;
            // The flags of OpenPBRMaterial, not those of the classes it extends.
            const baseKeys = new Set(Object.getOwnPropertyNames(new (Object.getPrototypeOf(OpenPBRMaterial))("base", scene)));
            const flags = Object.getOwnPropertyNames(material).filter((key) => /^_use[A-Z]/.test(key) && typeof fields[key] === "boolean" && !baseKeys.has(key));
            expect(flags).toEqual(expect.arrayContaining(["_useSpecularWeightFromAlpha", "_useRoughnessFromMetallicTextureGreen", "_useAmbientOcclusionFromMetallicTextureRed"]));
            for (const flag of flags) {
                fields[flag] = !fields[flag];
            }

            const parsed = roundTrip(material) as any;

            for (const flag of flags) {
                expect({ flag, value: parsed[flag] }).toEqual({ flag, value: fields[flag] });
            }
        });

        it("round-trips the serializable properties", () => {
            const material = new OpenPBRMaterial("mat", scene) as any;
            // Those of OpenPBRMaterial that hold a value; the image processing configuration is serialized as it is for other materials.
            const keys = Object.keys(GetDirectStore(OpenPBRMaterial)).filter((key) => typeof material[key] === "boolean" || typeof material[key] === "number");
            for (const key of keys) {
                material[key] = typeof material[key] === "boolean" ? !material[key] : material[key] + 1;
            }
            const valuesOf = (target: any) => Object.fromEntries(keys.map((key) => [key, target[key]]));

            const parsed = roundTrip(material);

            expect(valuesOf(parsed)).toEqual(valuesOf(material));
            expect(valuesOf(parsed)).not.toEqual(valuesOf(new OpenPBRMaterial("default", scene)));
        });

        it("keeps a custom or disabled environment BRDF, and leaves the scene's default out", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const target = new Scene(engine);
            const targetDefault = new OpenPBRMaterial("default", target).environmentBRDFTexture;
            expect(targetDefault).not.toBeNull();

            expect(material.serialize()).not.toHaveProperty("environmentBRDFTexture");
            expect(roundTrip(material, target).environmentBRDFTexture).toBe(targetDefault);

            material.environmentBRDFTexture = new Texture("brdf.png", scene);
            const custom = roundTrip(material, target).environmentBRDFTexture;
            expect(custom?.name).toBe("brdf.png");
            expect(custom).not.toBe(material.environmentBRDFTexture);

            material.environmentBRDFTexture = null;
            expect(roundTrip(material, target).environmentBRDFTexture).toBeNull();
        });

        it("parses an object serialized before the inputs were, which keeps their defaults", () => {
            const source = {
                customType: "BABYLON.OpenPBRMaterial",
                name: "old",
                id: "old",
                directIntensity: 2,
                useParallax: true,
                _emissionCoat: { weight: 0.5, color: [0.9, 0.8, 0.7], ior: 1.6, colorTexture: { name: "color.png", url: "color.png" } },
            };

            const parsed = OpenPBRMaterial.Parse(source, scene, "") as any;

            const defaults = new OpenPBRMaterial("defaults", scene) as any;
            for (const key of Object.keys(defaults._propertyList).filter((key) => !key.startsWith("_emissionCoat"))) {
                expect({ key, value: parsed._propertyList[key].value }).toEqual({ key, value: defaults._propertyList[key].value });
            }
            for (const key of Object.keys(defaults._samplersList).filter((key) => key !== "_emissionCoatColorTexture")) {
                expect({ key, value: parsed._samplersList[key].value }).toEqual({ key, value: null });
            }
            // The flags that select texture channels, which back no serializable property.
            const serializable = GetMergedStore(defaults);
            for (const key of Object.getOwnPropertyNames(defaults).filter((key) => /^_use[A-Z]/.test(key) && !(key.substring(1) in serializable))) {
                expect({ key, value: parsed[key] }).toEqual({ key, value: defaults[key] });
            }
            expect(parsed.directIntensity).toBe(2);
            expect(parsed.useParallax).toBe(true);
            expect(parsed._emissionCoatWeight.value).toBe(0.5);
            expect(parsed._emissionCoatColor.value).toEqual(new Color3(0.9, 0.8, 0.7));
            expect(parsed._emissionCoatIor.value).toBe(1.6);
            expect(parsed._emissionCoatColorTexture.value?.name).toBe("color.png");
        });

        // Cloning or parsing a batch of materials, as instantiateModelsToScene does, shouldn't go over the scene's
        // submeshes for each one through the setters of the quality settings.
        it("doesn't dirty the scene's submeshes when cloning or parsing a material with default settings", () => {
            CreateBox("box", {}, scene);
            const material = new OpenPBRMaterial("mat", scene);
            const markDirty = vi.spyOn(OpenPBRMaterial.prototype as any, "_markAllSubMeshesAsDirty");

            material.clone("clone");
            OpenPBRMaterial.Parse(JSON.parse(JSON.stringify(material.serialize())), scene, "");
            const settings = ["sssQuality", "refractionHighQualityBlur", "realTimeFiltering", "realTimeFilteringQuality", "fuzzSampleNumber"] as const;
            for (const setting of settings) {
                (material as any)[setting] = material[setting];
            }
            expect(markDirty).not.toHaveBeenCalled();

            // fuzzSampleNumber no longer changes the shader, so it marks nothing.
            material.fuzzSampleNumber = 8;
            expect(markDirty).not.toHaveBeenCalled();
            // A change to a setting the shader uses still marks them.
            material.sssQuality = OpenPBRMaterial.SSS_QUALITY_HIGH;
            expect(markDirty).toHaveBeenCalledTimes(1);
            markDirty.mockRestore();
        });

        it("keeps non-default quality settings through clone and Parse without dirtying the scene's submeshes", () => {
            CreateBox("box", {}, scene);
            const material = new OpenPBRMaterial("mat", scene);
            material.sssQuality = OpenPBRMaterial.SSS_QUALITY_HIGH;
            material.refractionHighQualityBlur = false;
            material.realTimeFiltering = true;
            material.realTimeFilteringQuality = Constants.TEXTURE_FILTERING_QUALITY_HIGH;
            material.fuzzSampleNumber = 8;
            const settingsOf = (target: OpenPBRMaterial) => ({
                sssQuality: target.sssQuality,
                refractionHighQualityBlur: target.refractionHighQualityBlur,
                realTimeFiltering: target.realTimeFiltering,
                realTimeFilteringQuality: target.realTimeFilteringQuality,
                fuzzSampleNumber: target.fuzzSampleNumber,
            });
            const serialized = JSON.parse(JSON.stringify(material.serialize()));
            const markDirty = vi.spyOn(OpenPBRMaterial.prototype as any, "_markAllSubMeshesAsDirty");

            const clone = material.clone("clone");
            const parsed = OpenPBRMaterial.Parse(serialized, scene, "");

            expect(markDirty).not.toHaveBeenCalled();
            markDirty.mockRestore();
            expect(settingsOf(clone)).toEqual(settingsOf(material));
            expect(settingsOf(parsed)).toEqual(settingsOf(material));
            expect(settingsOf(parsed)).not.toEqual(settingsOf(new OpenPBRMaterial("default", scene)));
            // A malformed setting keeps its default.
            const malformed = OpenPBRMaterial.Parse({ ...serialized, sssQuality: "2", refractionHighQualityBlur: 0 }, scene, "");
            expect(malformed.sssQuality).toBe(OpenPBRMaterial.SSS_QUALITY_MEDIUM);
            expect(malformed.refractionHighQualityBlur).toBe(true);
        });

        it("keeps the defaults of malformed values", () => {
            const parsed = OpenPBRMaterial.Parse(
                {
                    customType: "BABYLON.OpenPBRMaterial",
                    name: "malformed",
                    baseColor: [1, "invalid", 0],
                    coatColor: [1, null, 0],
                    fuzzColor: [1, NaN, 0],
                    geometryTangent: [1],
                    specularRoughness: "0.5",
                    coatWeight: Infinity,
                    specularIor: 1.25,
                    _emissionCoat: { weight: "0.5", color: [0.9, "invalid", 0.7], ior: 1.6 },
                },
                scene,
                ""
            ) as any;

            const defaults = new OpenPBRMaterial("defaults", scene);
            expect(parsed.baseColor).toEqual(defaults.baseColor);
            expect(parsed.coatColor).toEqual(defaults.coatColor);
            expect(parsed.fuzzColor).toEqual(defaults.fuzzColor);
            expect(parsed.geometryTangent).toEqual(defaults.geometryTangent);
            expect(parsed.specularRoughness).toBe(defaults.specularRoughness);
            expect(parsed.coatWeight).toBe(defaults.coatWeight);
            // A well-formed value next to them is still read.
            expect(parsed.specularIor).toBe(1.25);
            expect(parsed._emissionCoatWeight.value).toBe((defaults as any)._emissionCoatWeight.value);
            expect(parsed._emissionCoatColor.value).toEqual((defaults as any)._emissionCoatColor.value);
            expect(parsed._emissionCoatIor.value).toBe(1.6);
        });

        // The glTF loader's texture processor generates ProceduralTextures with no parser of their own. They serialize as
        // render targets with neither their size nor their pixels, which Texture.Parse can't rebuild.
        function createProcessedTexture(): ProceduralTexture {
            const texture = new ProceduralTexture("processed", 4, "textureProcessor", scene, {
                generateDepthBuffer: false,
                generateMipMaps: false,
                skipSceneRegistration: true,
            });
            texture.refreshRate = -1;
            return texture;
        }

        it("leaves out the textures the texture processor generates", () => {
            const processed = createProcessedTexture();
            const shape = JSON.parse(JSON.stringify(processed.serialize()));
            expect(shape.isRenderTarget).toBe(true);
            expect(shape).not.toHaveProperty("renderTargetSize");
            expect(shape).not.toHaveProperty("base64String");
            expect(shape).not.toHaveProperty("customType");
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = processed;
            material.specularRoughnessTexture = new Texture("roughness.png", scene);
            material._setEmissionCoat(0.5, new Color3(0.9, 0.8, 0.7), 1.6, processed, new Texture("color.png", scene));

            const serialized = JSON.parse(JSON.stringify(material.serialize()));

            expect(serialized).not.toHaveProperty("baseColorTexture");
            expect(serialized._emissionCoat).not.toHaveProperty("weightTexture");
            const target = new Scene(engine);
            const parsed = OpenPBRMaterial.Parse(serialized, target, "") as any;
            expect(parsed.baseColorTexture).toBeNull();
            expect(parsed.specularRoughnessTexture?.name).toBe("roughness.png");
            expect(parsed._emissionCoatWeightTexture.value).toBeNull();
            expect(parsed._emissionCoatColorTexture.value?.name).toBe("color.png");
            expect(parsed._emissionCoatWeight.value).toBe(0.5);
        });

        it("parses an object that has such a texture without throwing, and leaves out only that texture", () => {
            const processed = JSON.parse(JSON.stringify(createProcessedTexture().serialize()));
            const serialized = JSON.parse(JSON.stringify(new OpenPBRMaterial("mat", scene).serialize()));
            serialized.baseColorTexture = processed;
            serialized.specularRoughnessTexture = { name: "roughness.png", url: "roughness.png" };
            serialized._emissionCoat = { weight: 0.5, color: [0.9, 0.8, 0.7], ior: 1.6, weightTexture: processed };
            const target = new Scene(engine);
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const parsed = OpenPBRMaterial.Parse(serialized, target, "") as any;

            expect(parsed.baseColorTexture).toBeNull();
            expect(parsed._emissionCoatWeightTexture.value).toBeNull();
            expect(parsed.specularRoughnessTexture?.name).toBe("roughness.png");
            expect(warn).toHaveBeenCalledTimes(2);
            // No render target was left half constructed in the scene.
            expect(target.textures.filter((texture) => texture.isRenderTarget)).toEqual([]);
            warn.mockRestore();
        });

        // A texture that wraps an image it didn't load serializes with only its name, which Parse would load as a URL.
        function createWrapper(name: string, source: InternalTextureSource): Texture {
            const texture = new Texture(null, scene);
            texture.name = name;
            texture._texture = new InternalTexture(engine, source);
            return texture;
        }

        it("leaves out the textures that wrap an image they didn't load", () => {
            const material = new OpenPBRMaterial("mat", scene);
            // As a multi render target or geometry buffer attachment, a depth texture, and a texture made around an image.
            material.baseColorTexture = createWrapper("gBuffer", InternalTextureSource.MultiRenderTarget);
            material.geometryOpacityTexture = createWrapper("depth", InternalTextureSource.Depth);
            material.coatWeightTexture = createWrapper("image", InternalTextureSource.Unknown);
            material.specularRoughnessTexture = new Texture("roughness.png", scene);
            material._setEmissionCoat(0.5, new Color3(0.9, 0.8, 0.7), 1.6, material.baseColorTexture);

            const serialized = JSON.parse(JSON.stringify(material.serialize()));

            expect(serialized).not.toHaveProperty("baseColorTexture");
            expect(serialized).not.toHaveProperty("geometryOpacityTexture");
            expect(serialized).not.toHaveProperty("coatWeightTexture");
            expect(serialized._emissionCoat).not.toHaveProperty("weightTexture");
            const target = new Scene(engine);
            const parsed = OpenPBRMaterial.Parse(serialized, target, "") as any;
            expect(parsed.baseColorTexture).toBeNull();
            expect(parsed.geometryOpacityTexture).toBeNull();
            expect(parsed.coatWeightTexture).toBeNull();
            expect(parsed._emissionCoatWeightTexture.value).toBeNull();
            expect(parsed.specularRoughnessTexture?.name).toBe("roughness.png");
            expect(target.textures.map((texture) => texture.name)).not.toEqual(expect.arrayContaining(["gBuffer"]));
        });

        it("writes a texture that wraps a loaded image when its image is serialized by reference", () => {
            const image = new InternalTexture(engine, InternalTextureSource.Url);
            engine.getLoadedTexturesCache().push(image);
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = new Texture(null, scene, { internalTexture: image });
            material.baseColorTexture.name = "image";
            const serializeIds = Texture._SerializeInternalTextureUniqueId;
            Texture._SerializeInternalTextureUniqueId = true;
            let serialized: any;
            try {
                serialized = JSON.parse(JSON.stringify(material.serialize()));
            } finally {
                Texture._SerializeInternalTextureUniqueId = serializeIds;
            }

            const parsed = OpenPBRMaterial.Parse(serialized, scene, "");

            expect(parsed.baseColorTexture?.getInternalTexture()).toBe(image);
        });

        it("writes the textures Texture.Parse recreates from their own fields", () => {
            const material = new OpenPBRMaterial("mat", scene);
            // Baked pixels, a render target with its size, and a texture with a parser of its own.
            material.baseColorTexture = Texture.CreateFromBase64String("data:image/png;base64,iVBORw0KGgo=", "pixels", scene);
            material.coatWeightTexture = new RenderTargetTexture("target", 4, scene);
            material.fuzzWeightTexture = new NoiseProceduralTexture("noise", 4, scene);

            const serialized = JSON.parse(JSON.stringify(material.serialize()));

            expect(serialized.baseColorTexture?.base64String).toBe("data:image/png;base64,iVBORw0KGgo=");
            expect(serialized.coatWeightTexture?.renderTargetSize).toBe(4);
            expect(serialized.fuzzWeightTexture?.customType).toBe("BABYLON.NoiseProceduralTexture");
            const parsed = OpenPBRMaterial.Parse(serialized, new Scene(engine), "");
            expect(parsed.baseColorTexture?.name).toBe("pixels");
            expect(parsed.coatWeightTexture).toBeInstanceOf(RenderTargetTexture);
            expect(parsed.fuzzWeightTexture).toBeInstanceOf(NoiseProceduralTexture);
        });

        it("writes a data URI texture, which keeps its data in its name, every time it is serialized", () => {
            const dataUri = "data:image/png;base64,iVBORw0KGgo=";
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = new Texture(dataUri, scene);

            const first = JSON.parse(JSON.stringify(material.serialize()));
            const second = JSON.parse(JSON.stringify(material.serialize()));

            // Texture.serialize clears the url of a data URI and keeps the data in its name.
            expect(first.baseColorTexture?.name).toBe(dataUri);
            expect(second.baseColorTexture?.name).toBe(dataUri);
            const otherEngine = new NullEngine();
            const parsed = OpenPBRMaterial.Parse(second, new Scene(otherEngine), "");
            expect(parsed.baseColorTexture?.getInternalTexture()?.url).toBe(dataUri);
            otherEngine.dispose();
        });

        it("leaves out a dynamic texture without a canvas to read, as on Babylon Native", () => {
            vi.spyOn(engine, "createCanvas").mockReturnValue({ width: 0, height: 0, getContext: () => ({}) } as unknown as ICanvas);
            const material = new OpenPBRMaterial("mat", scene);
            material.baseColorTexture = new DynamicTexture("dynamic", 16, scene);

            expect(JSON.parse(JSON.stringify(material.serialize()))).not.toHaveProperty("baseColorTexture");
            vi.restoreAllMocks();
        });

        it("keeps whether a custom environment BRDF is RGBD-encoded, in another engine", () => {
            const material = new OpenPBRMaterial("mat", scene);
            const brdf = new Texture("brdf.png", scene);
            brdf.isRGBD = true;
            material.environmentBRDFTexture = brdf;
            const serialized = JSON.parse(JSON.stringify(material.serialize()));
            const otherEngine = new NullEngine();

            // Parsed in another engine, so the image can't come from the source's cache.
            const parsed = OpenPBRMaterial.Parse(serialized, new Scene(otherEngine), "");
            expect(parsed.environmentBRDFTexture?.isRGBD).toBe(true);

            // And for a texture whose loading is deferred, once it loads. In an engine of its own, whose cache has no image to reuse.
            const deferredEngine = new NullEngine();
            const deferredScene = new Scene(deferredEngine);
            deferredScene.useDelayedTextureLoading = true;
            const deferred = OpenPBRMaterial.Parse(serialized, deferredScene, "").environmentBRDFTexture!;
            expect(deferred.getInternalTexture()).toBeNull();
            deferred.delayLoad();
            expect(deferred.getInternalTexture()).not.toBeNull();
            // A NullEngine loads no image, so this reports the load as the engine does once the image is loaded.
            (deferred as Texture).onLoadObservable.notifyObservers(deferred as Texture);
            expect(deferred.isRGBD).toBe(true);
            deferredEngine.dispose();

            // A table that isn't RGBD stays so.
            brdf.isRGBD = false;
            expect(roundTrip(material, new Scene(otherEngine)).environmentBRDFTexture?.isRGBD).toBe(false);
            otherEngine.dispose();
        });

        it("parses the other inputs when a texture fails to parse", () => {
            const serialized = JSON.parse(JSON.stringify(new OpenPBRMaterial("mat", scene).serialize()));
            serialized.baseColorTexture = { customType: "BABYLON.NotATexture", name: "unknown" };
            serialized.specularRoughnessTexture = { name: "roughness.png", url: "roughness.png" };
            serialized.specularRoughness = 0.25;
            const warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const parsed = OpenPBRMaterial.Parse(serialized, scene, "");

            expect(parsed.baseColorTexture).toBeNull();
            expect(parsed.specularRoughnessTexture?.name).toBe("roughness.png");
            expect(parsed.specularRoughness).toBe(0.25);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('the texture "unknown" could not be parsed'));
            warn.mockRestore();
        });

        it("is stable over a second round trip", () => {
            const material = createMaterialWithEveryInput();
            const withoutUniqueIds = (serialized: any) => JSON.parse(JSON.stringify(serialized, (key, value) => (key === "uniqueId" ? undefined : value)));

            const once = roundTrip(material);
            const twice = roundTrip(once);

            expectSameInputs(twice, material);
            expect(withoutUniqueIds(twice.serialize())).toEqual(withoutUniqueIds(once.serialize()));
        });

        it("prepares the same shader for the parsed material", () => {
            const textureReadiness = vi.spyOn(BaseTexture.prototype, "isReady").mockReturnValue(true);
            const definesOf = (material: OpenPBRMaterial) => {
                const mesh = CreateBox("box", {}, scene);
                mesh.material = material;
                material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                return mesh.subMeshes[0].materialDefines!.toString();
            };
            const material = createMaterialWithEveryInput();
            // As the glTF loader reads packed textures.
            material._useRoughnessFromMetallicTextureGreen = true;
            material._useMetallicFromMetallicTextureBlue = true;
            material._useSpecularWeightFromAlpha = true;

            const defines = definesOf(roundTrip(material, scene));

            expect(defines).toBe(definesOf(material));
            expect(defines).not.toBe(definesOf(new OpenPBRMaterial("default", scene)));
            textureReadiness.mockRestore();
        });
    });

    // The glTF loader gives the emission a coat of its own with _setEmissionCoat. It is not a serialized property,
    // so clone, serialize and Parse carry it over themselves.
    describe("Emission coat", () => {
        function emissionCoatOf(material: OpenPBRMaterial): { weight: number; color: Color3; ior: number } {
            const fields = material as any;
            return { weight: fields._emissionCoatWeight.value, color: fields._emissionCoatColor.value, ior: fields._emissionCoatIor.value };
        }

        function isEmissionCoatDefined(material: OpenPBRMaterial, mesh = CreateBox("box", {}, scene)): boolean {
            mesh.material = material;
            material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
            return (mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines).EMISSION_COAT;
        }

        function createMaterialWithEmissionCoat(): OpenPBRMaterial {
            const material = new OpenPBRMaterial("mat", scene);
            material.coatWeight = 1;
            material.emissionColor = new Color3(0.8, 0.8, 0.8);
            material._setEmissionCoat(0.5, new Color3(0.9, 0.8, 0.7), 1.6);
            return material;
        }

        it("is kept by a clone", () => {
            const material = createMaterialWithEmissionCoat();

            const clone = material.clone("clone");

            expect(isEmissionCoatDefined(clone)).toBe(true);
            expect(emissionCoatOf(clone)).toEqual({ weight: 0.5, color: new Color3(0.9, 0.8, 0.7), ior: 1.6 });
        });

        it("stays on a clone whose coat changes, and is independent of the source's", () => {
            const material = createMaterialWithEmissionCoat();
            const clone = material.clone("clone");
            const mesh = CreateBox("box", {}, scene);
            expect(isEmissionCoatDefined(clone, mesh)).toBe(true);

            clone.coatWeight = 0.25;
            clone.coatColor = new Color3(0.1, 0.2, 0.3);
            clone.coatIor = 1.3;

            expect(isEmissionCoatDefined(clone, mesh)).toBe(true);
            expect(emissionCoatOf(clone)).toEqual({ weight: 0.5, color: new Color3(0.9, 0.8, 0.7), ior: 1.6 });

            emissionCoatOf(clone).color.r = 1;
            clone._setEmissionCoat(0.1, new Color3(0.2, 0.2, 0.2), 1.2);

            expect(emissionCoatOf(material)).toEqual({ weight: 0.5, color: new Color3(0.9, 0.8, 0.7), ior: 1.6 });
        });

        it("round-trips through serialize and Parse", () => {
            const material = createMaterialWithEmissionCoat();

            const parsed = OpenPBRMaterial.Parse(material.serialize(), scene, "");

            expect(isEmissionCoatDefined(parsed)).toBe(true);
            expect(emissionCoatOf(parsed)).toEqual({ weight: 0.5, color: new Color3(0.9, 0.8, 0.7), ior: 1.6 });
        });

        it("stays off, and is not serialized, for a material without one", () => {
            const material = new OpenPBRMaterial("mat", scene);
            material.coatWeight = 1;

            const serialized = material.serialize();

            expect(serialized).not.toHaveProperty("_emissionCoat");
            expect(isEmissionCoatDefined(material)).toBe(false);
            expect(isEmissionCoatDefined(material.clone("clone"))).toBe(false);
            expect(isEmissionCoatDefined(OpenPBRMaterial.Parse(serialized, scene, ""))).toBe(false);
        });

        describe("textures", () => {
            const textureDefines = ["EMISSION_COAT_WEIGHT", "EMISSION_COAT_COLOR", "EMISSION_COAT_NORMAL"] as const;

            function emissionCoatTexturesOf(material: OpenPBRMaterial): Array<BaseTexture | null> {
                const fields = material as any;
                return [fields._emissionCoatWeightTexture.value, fields._emissionCoatColorTexture.value, fields._emissionCoatNormalTexture.value];
            }

            // Prepares the material for the mesh and returns which emission coat texture defines it set.
            function texturesDefinedFor(material: OpenPBRMaterial, mesh: Mesh): boolean[] {
                mesh.material = material;
                scene.incrementRenderId();
                material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                const defines = mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
                return textureDefines.map((define) => (defines as any)[define] === true);
            }

            // The fragment texture units the effect prepared uses: those of the material, its lights and their shadows, which
            // leave the emission coat textures out, and the emission coat textures it samples.
            function unitsUsedBy(material: OpenPBRMaterial, defines: OpenPBRMaterialDefines): number {
                return _GetFragmentSamplerUnitsUsed(scene, material, defines) + textureDefines.filter((define) => (defines as any)[define]).length;
            }

            // Holds the compilation of every effect but the one drawing the submesh, so that shader hot swapping keeps it.
            function holdOtherEffects(subMesh: SubMesh) {
                const drawing = subMesh.effect;
                const effectIsReady = Effect.prototype.isReady;
                return vi.spyOn(Effect.prototype, "isReady").mockImplementation(function (this: Effect) {
                    return this === drawing && effectIsReady.call(this);
                });
            }

            function createTextures(): Texture[] {
                return ["weight.png", "color.png", "normal.png"].map((name) => new Texture(name, scene));
            }

            function setTextures(material: OpenPBRMaterial, textures: Array<BaseTexture | null>): void {
                material._setEmissionCoat(0.5, new Color3(0.9, 0.8, 0.7), 1.6, textures[0], textures[1], textures[2]);
            }

            it("are sampled while set, and again after being cleared and set, and add no sampler otherwise", () => {
                const material = createMaterialWithEmissionCoat();
                const mesh = CreateBox("box", {}, scene);
                const defines = () => mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
                const textures = createTextures();

                // Without textures the emission coat adds no sampler: it uses as many as a material without one.
                expect(texturesDefinedFor(material, mesh)).toEqual([false, false, false]);
                const plain = new OpenPBRMaterial("plain", scene);
                const plainMesh = CreateBox("plainBox", {}, scene);
                texturesDefinedFor(plain, plainMesh);
                const plainDefines = plainMesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
                const withoutTextures = unitsUsedBy(material, defines());
                expect(withoutTextures).toBe(unitsUsedBy(plain, plainDefines));

                setTextures(material, textures);
                expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);
                expect(unitsUsedBy(material, defines())).toBe(withoutTextures + 3);
                // The light budget leaves them out: they take only the units the lights leave.
                expect(material._getMaterialSamplerCountForLightBudget(defines())).toBe(plain._getMaterialSamplerCountForLightBudget(plainDefines));
                for (const texture of textures) {
                    expect(material.hasTexture(texture)).toBe(true);
                    expect(material.getActiveTextures()).toContain(texture);
                }

                setTextures(material, [null, null, null]);
                expect(texturesDefinedFor(material, mesh)).toEqual([false, false, false]);
                expect(unitsUsedBy(material, defines())).toBe(withoutTextures);
                expect(textures.some((texture) => material.hasTexture(texture))).toBe(false);

                setTextures(material, [null, textures[1], null]);
                expect(texturesDefinedFor(material, mesh)).toEqual([false, true, false]);
                expect(unitsUsedBy(material, defines())).toBe(withoutTextures + 1);
            });

            it("give way when the fragment texture units run out, the normal texture first, and come back", () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                const textureReadiness = vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    engine.getCaps().textureLOD = true;
                    const material = createMaterialWithEmissionCoat();
                    const mesh = CreateBox("box", {}, scene);
                    const defines = () => mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
                    setTextures(material, createTextures());
                    const setUnits = (units: number) => {
                        engine.getCaps().maxTexturesImageUnits = units;
                        material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
                    };
                    const expectWithinUnits = () => expect(unitsUsedBy(material, defines())).toBeLessThanOrEqual(engine.getCaps().maxTexturesImageUnits);

                    // The control: with as many units as the material uses with all three, it samples all three.
                    setUnits(64);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);
                    const units = unitsUsedBy(material, defines());
                    setUnits(units);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);

                    // An environment takes a unit more, so the normal texture gives way.
                    const environment = new RenderTargetTexture("environment", 16, scene);
                    vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
                    scene.environmentTexture = environment;
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, false]);
                    expect(defines().REFLECTION).toBe(true);
                    expectWithinUnits();

                    // With a unit less, the color texture goes too.
                    setUnits(units - 1);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, false, false]);
                    expectWithinUnits();

                    // Without the environment, the color texture comes back, and with the units back, the normal texture.
                    scene.environmentTexture = null;
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, false]);
                    expectWithinUnits();
                    setUnits(units);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);

                    // WGSL declares a sampler with each texture, and a WebGPU device can allow fewer samplers than textures.
                    setUnits(64);
                    Object.defineProperty(engine, "currentLimits", { value: { maxSamplersPerShaderStage: units - 1 }, configurable: true });
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, false]);
                    expect(unitsUsedBy(material, defines())).toBe(units - 1);
                } finally {
                    textureReadiness.mockRestore();
                }
            });

            it("are not sampled while textures are disabled, and are again once they are enabled", () => {
                const material = createMaterialWithEmissionCoat();
                const mesh = CreateBox("box", {}, scene);
                setTextures(material, createTextures());
                expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);

                // The sampler loop leaves the defines alone while textures are disabled, when the UV sets they read are off.
                scene.texturesEnabled = false;
                expect(texturesDefinedFor(material, mesh)).toEqual([false, false, false]);

                scene.texturesEnabled = true;
                expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);
            });

            it("take only the units the lights and shadows leave, so the emission never changes the lighting", () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                const textureReadiness = vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    const material = createMaterialWithEmissionCoat();
                    const mesh = CreateBox("box", {}, scene);
                    mesh.receiveShadows = true;
                    const defines = () => mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
                    setTextures(material, createTextures());
                    // A light that samples a texture, a light whose shadow samples one, and a light that samples none.
                    const iesLight = new SpotLight("IES spotlight", Vector3.Zero(), new Vector3(0, -1, 0), Math.PI / 4, 2, scene);
                    iesLight.iesProfileTexture = new Texture(null, scene);
                    const shadowLight = new PointLight("shadow light", new Vector3(0, 2, 0), scene);
                    new ShadowGenerator(64, shadowLight).addShadowCaster(CreateBox("caster", {}, scene));
                    new PointLight("plain light", new Vector3(2, 2, 0), scene);
                    const lighting = () => {
                        const prepared = defines() as any;
                        return { lights: prepared.LIGHTCOUNT, ies: prepared.IESLIGHTTEXTURE0, shadow: prepared.SHADOW1, plain: prepared.LIGHT2 };
                    };
                    const lit = { lights: 3, ies: true, shadow: true, plain: true };
                    const setLimits = (textures: number, samplers?: number) => {
                        engine.getCaps().maxTexturesImageUnits = textures;
                        Object.defineProperty(engine, "currentLimits", { value: { maxSamplersPerShaderStage: samplers }, configurable: true });
                        material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
                    };

                    // The control: with units to spare, the material samples all three textures and keeps every light and shadow.
                    setLimits(64);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, true]);
                    expect(lighting()).toEqual(lit);
                    const units = unitsUsedBy(material, defines()) - 3;

                    // With only the units the material, its lights and the shadow take, the textures take none, whatever the
                    // emission, including one changed in place, and the lighting stays as it is.
                    setLimits(units);
                    const changes = [
                        () => (material.emissionColor = Color3.Black()),
                        () => (material.emissionColor = new Color3(0.8, 0.8, 0.8)),
                        () => material.emissionColor.set(0, 0, 0),
                        () => material.emissionColor.set(0.8, 0.8, 0.8),
                        () => (material.emissionLuminance = 0),
                        () => (material.emissionLuminance = 1),
                    ];
                    for (const change of [() => {}, ...changes]) {
                        change();
                        expect(texturesDefinedFor(material, mesh)).toEqual([false, false, false]);
                        expect(lighting()).toEqual(lit);
                    }

                    // Each unit more goes to a texture, the weight texture first, and the lighting stays.
                    setLimits(units + 1);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, false, false]);
                    expect(lighting()).toEqual(lit);
                    setLimits(units + 2);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, true, false]);
                    expect(lighting()).toEqual(lit);
                    material.emissionColor.set(0, 0, 0);
                    expect(texturesDefinedFor(material, mesh)).toEqual([false, false, false]);
                    expect(lighting()).toEqual(lit);
                    material.emissionColor.set(0.8, 0.8, 0.8);

                    // WGSL declares a sampler with each texture, and a WebGPU device can allow fewer samplers than textures: the
                    // textures also take only the samplers left, and the lighting stays.
                    setLimits(64, units + 1);
                    expect(texturesDefinedFor(material, mesh)).toEqual([true, false, false]);
                    expect(lighting()).toEqual(lit);
                } finally {
                    textureReadiness.mockRestore();
                }
            });

            it("enable the UV set of a texture only while they sample it", () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                const textureReadiness = vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    const material = createMaterialWithEmissionCoat();
                    const mesh = CreateBox("box", {}, scene);
                    const defines = () => mesh.subMeshes[0].materialDefines as OpenPBRMaterialDefines;
                    const normal = new Texture("normal.png", scene);
                    normal.coordinatesIndex = 1;
                    setTextures(material, [null, null, normal]);
                    // Whether the normal texture is sampled, and whether the second UV set is.
                    const sampled = () => [texturesDefinedFor(material, mesh)[2], defines().MAINUV2];
                    engine.getCaps().maxTexturesImageUnits = 64;
                    expect(sampled()).toEqual([true, true]);
                    const units = unitsUsedBy(material, defines());

                    // Without an emission.
                    material.emissionColor.set(0, 0, 0);
                    expect(sampled()).toEqual([false, false]);
                    material.emissionColor.set(0.8, 0.8, 0.8);
                    expect(sampled()).toEqual([true, true]);

                    // Given up for the texture units, and taken back, when only the lights are prepared again.
                    engine.getCaps().maxTexturesImageUnits = units - 1;
                    material.markAsDirty(Constants.MATERIAL_LightDirtyFlag);
                    expect(sampled()).toEqual([false, false]);
                    engine.getCaps().maxTexturesImageUnits = units;
                    material.markAsDirty(Constants.MATERIAL_LightDirtyFlag);
                    expect(sampled()).toEqual([true, true]);
                } finally {
                    textureReadiness.mockRestore();
                }
            });

            it("aren't probed for readiness while the effect drawing doesn't sample them", async () => {
                const material = createMaterialWithEmissionCoat();
                material.emissionColor = Color3.Black();
                const mesh = CreateBox("box", {}, scene);
                mesh.material = material;
                const subMesh = mesh.subMeshes[0];
                // A material checks again only in a new frame.
                const isReady = () => {
                    scene.incrementRenderId();
                    return material.isReadyForSubMesh(mesh, subMesh);
                };
                engine.getCaps().maxTexturesImageUnits = 64;
                const textures = createTextures();
                // Readiness, which starts a delayed load
                const readiness = textures.map((texture) => vi.spyOn(texture, "isReady").mockReturnValue(true));
                const delayLoads = textures.map((texture) => vi.spyOn(texture, "delayLoad"));
                const probed = () => [...readiness, ...delayLoads].some((spy) => spy.mock.calls.length > 0);
                try {
                    setTextures(material, textures);

                    // Without an emission, the textures aren't sampled, and aren't probed.
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(probed()).toBe(false);

                    // Nor while textures are disabled, with the emission back.
                    scene.texturesEnabled = false;
                    material.emissionColor.set(0.8, 0.8, 0.8);
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(probed()).toBe(false);

                    // Nor while shader hot swapping keeps the previous effect, which doesn't sample them, drawing.
                    const held = holdOtherEffects(subMesh);
                    scene.texturesEnabled = true;
                    expect(isReady()).toBe(true);
                    expect((subMesh.materialDefines as OpenPBRMaterialDefines).EMISSION_COAT_WEIGHT).toBe(true);
                    expect(probed()).toBe(false);
                    held.mockRestore();

                    // The control: once the effect drawing samples them, they are.
                    await vi.waitFor(() => {
                        expect(isReady()).toBe(true);
                        expect(subMesh.effect?.defines).toContain("#define EMISSION_COAT_WEIGHT");
                    });
                    expect(readiness.every((spy) => spy.mock.calls.length > 0)).toBe(true);
                } finally {
                    // Also the hold on the effects, if an expectation failed while it was on.
                    vi.restoreAllMocks();
                }
            });

            it("are waited for only while they are sampled", async () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                const textureReadiness = vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    const material = createMaterialWithEmissionCoat();
                    material.emissionColor = Color3.Black();
                    const mesh = CreateBox("box", {}, scene);
                    mesh.material = material;
                    const subMesh = mesh.subMeshes[0];
                    const defines = () => subMesh.materialDefines as OpenPBRMaterialDefines;
                    // A material checks again only in a new frame.
                    const isReady = () => {
                        scene.incrementRenderId();
                        return material.isReadyForSubMesh(mesh, subMesh);
                    };
                    engine.getCaps().maxTexturesImageUnits = 64;
                    // The control: the material becomes ready once its shader compiles.
                    await vi.waitFor(() => expect(isReady()).toBe(true));

                    // Without an emission, a pending texture isn't sampled, and the material stays ready.
                    const pending = new Texture("pending.png", scene);
                    const readiness = vi.spyOn(pending, "isReadyOrNotBlocking").mockReturnValue(false);
                    setTextures(material, [null, null, pending]);
                    expect(isReady()).toBe(true);
                    expect(defines().EMISSION_COAT_NORMAL).toBe(false);

                    // With one, the material waits for it, also once its shader has compiled.
                    material.emissionColor.set(0.8, 0.8, 0.8);
                    await vi.waitFor(() => {
                        isReady();
                        expect(subMesh.effect?.isReady()).toBe(true);
                        expect(subMesh.effect?.defines).toContain("#define EMISSION_COAT_NORMAL");
                    });
                    expect(isReady()).toBe(false);

                    // Given up for the texture units, it isn't waited for.
                    engine.getCaps().maxTexturesImageUnits = unitsUsedBy(material, defines()) - 1;
                    material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(defines().EMISSION_COAT_NORMAL).toBe(false);

                    // Taken back, it is again, until it loads.
                    engine.getCaps().maxTexturesImageUnits = 64;
                    material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
                    expect(isReady()).toBe(false);
                    readiness.mockReturnValue(true);
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(defines().EMISSION_COAT_NORMAL).toBe(true);
                } finally {
                    textureReadiness.mockRestore();
                }
            });

            it("are waited for while the effect that shader hot swapping keeps drawing samples them, and not kept once cleared", async () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    const material = createMaterialWithEmissionCoat();
                    const mesh = CreateBox("box", {}, scene);
                    mesh.material = material;
                    const subMesh = mesh.subMeshes[0];
                    const defines = () => subMesh.materialDefines as OpenPBRMaterialDefines;
                    // A material checks again only in a new frame.
                    const isReady = () => {
                        scene.incrementRenderId();
                        return material.isReadyForSubMesh(mesh, subMesh);
                    };
                    const drawsNormal = () => subMesh.effect?.defines.includes("#define EMISSION_COAT_NORMAL\n");
                    const textures = createTextures();
                    const normalReadiness = vi.spyOn(textures[2], "isReadyOrNotBlocking").mockReturnValue(true);
                    setTextures(material, textures);
                    engine.getCaps().maxTexturesImageUnits = 64;
                    isReady();
                    const units = unitsUsedBy(material, defines());
                    const setUnits = (value: number) => {
                        engine.getCaps().maxTexturesImageUnits = value;
                        material.markAsDirty(Constants.MATERIAL_TextureDirtyFlag);
                    };

                    // The control: without the normal texture, the material becomes ready once its shader compiles.
                    setUnits(units - 1);
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(drawsNormal()).toBe(false);

                    // The pending normal texture is taken back, but the shader that samples it hasn't compiled, and the
                    // previous one, which doesn't, keeps drawing.
                    let held = holdOtherEffects(subMesh);
                    normalReadiness.mockReturnValue(false);
                    setUnits(units);
                    expect(isReady()).toBe(true);
                    expect(defines().EMISSION_COAT_NORMAL).toBe(true);
                    expect(drawsNormal()).toBe(false);

                    // Once compiled and loaded, it is drawn.
                    held.mockRestore();
                    normalReadiness.mockReturnValue(true);
                    await vi.waitFor(() => {
                        expect(isReady()).toBe(true);
                        expect(drawsNormal()).toBe(true);
                    });

                    // Cleared while the shader that leaves it out compiles: the previous shader samples it, but bindForSubMesh
                    // no longer binds it, so that shader isn't kept, and the material waits for the new one.
                    held = holdOtherEffects(subMesh);
                    setTextures(material, [textures[0], textures[1], null]);
                    expect(isReady()).toBe(false);
                    expect(drawsNormal()).toBe(false);
                    held.mockRestore();
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(drawsNormal()).toBe(false);
                    // Set again, it is drawn once its shader compiles.
                    setTextures(material, textures);
                    await vi.waitFor(() => {
                        expect(isReady()).toBe(true);
                        expect(drawsNormal()).toBe(true);
                    });

                    // Pending again and given up: while the shader that leaves it out compiles, the previous one, which
                    // samples it, keeps drawing, and waits for it.
                    held = holdOtherEffects(subMesh);
                    normalReadiness.mockReturnValue(false);
                    setUnits(units - 1);
                    expect(isReady()).toBe(false);
                    expect(defines().EMISSION_COAT_NORMAL).toBe(false);
                    expect(drawsNormal()).toBe(true);
                    // Once the shader that leaves it out compiles, it draws.
                    held.mockRestore();
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(drawsNormal()).toBe(false);
                } finally {
                    // Also the hold on the effects, if an expectation failed while it was on.
                    vi.restoreAllMocks();
                }
            });

            it("are bound only for an effect that samples them, also while shader hot swapping keeps the previous one", async () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    const material = createMaterialWithEmissionCoat();
                    const mesh = CreateBox("box", {}, scene);
                    mesh.material = material;
                    const subMesh = mesh.subMeshes[0];
                    const defines = () => subMesh.materialDefines as OpenPBRMaterialDefines;
                    // A material checks again only in a new frame.
                    const isReady = () => {
                        scene.incrementRenderId();
                        return material.isReadyForSubMesh(mesh, subMesh);
                    };
                    // Which emission coat textures bindForSubMesh binds, with their texture infos and matrices, for the effect drawing.
                    const bound = () => {
                        const ubo = (material as any)._uniformBuffer;
                        const setTexture = vi.spyOn(ubo, "setTexture");
                        const updateFloat2 = vi.spyOn(ubo, "updateFloat2");
                        const updateMatrix = vi.spyOn(ubo, "updateMatrix");
                        // A new bind, rather than one the scene skips for the material bound last.
                        scene.resetCachedMaterial();
                        material.bindForSubMesh(mesh.getWorldMatrix(), mesh, subMesh);
                        const names = [setTexture, updateFloat2, updateMatrix].flatMap((spy) => spy.mock.calls.map((call) => call[0]));
                        setTexture.mockRestore();
                        updateFloat2.mockRestore();
                        updateMatrix.mockRestore();
                        return ["emissionCoatWeight", "emissionCoatColor", "emissionCoatNormal"].map((prefix) => {
                            const parts = [`${prefix}Sampler`, `v${prefix[0].toUpperCase()}${prefix.slice(1)}Infos`, `${prefix}Matrix`].map((name) => names.includes(name));
                            // All or nothing for each texture
                            expect(new Set(parts).size, prefix).toBe(1);
                            return parts[0];
                        });
                    };
                    setTextures(material, createTextures());
                    engine.getCaps().maxTexturesImageUnits = 64;
                    new FreeCamera("camera", new Vector3(0, 0, -5), scene);
                    scene.updateTransformMatrix(true);

                    // The control: an effect that samples the textures has them bound.
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(bound()).toEqual([true, true, true]);

                    // Not sampled without an emission, they aren't bound, though they are set.
                    material.emissionColor.set(0, 0, 0);
                    await vi.waitFor(() => expect(isReady()).toBe(true));
                    expect(bound()).toEqual([false, false, false]);

                    // With the emission back, while the shader that samples them compiles, the previous one, which doesn't,
                    // keeps drawing, and they still aren't bound.
                    let held = holdOtherEffects(subMesh);
                    material.emissionColor.set(0.8, 0.8, 0.8);
                    expect(isReady()).toBe(true);
                    expect(defines().EMISSION_COAT_WEIGHT).toBe(true);
                    expect(bound()).toEqual([false, false, false]);
                    held.mockRestore();
                    await vi.waitFor(() => {
                        expect(isReady()).toBe(true);
                        expect(bound()).toEqual([true, true, true]);
                    });

                    // Without the emission again, while the shader that leaves them out compiles, the previous one, which
                    // samples them, keeps drawing, and they stay bound.
                    held = holdOtherEffects(subMesh);
                    material.emissionColor.set(0, 0, 0);
                    expect(isReady()).toBe(true);
                    expect(defines().EMISSION_COAT_WEIGHT).toBe(false);
                    expect(bound()).toEqual([true, true, true]);
                    held.mockRestore();
                    await vi.waitFor(() => {
                        expect(isReady()).toBe(true);
                        expect(bound()).toEqual([false, false, false]);
                    });
                } finally {
                    // Also the hold on the effects, if an expectation failed while it was on.
                    vi.restoreAllMocks();
                }
            });

            it("are waited for", async () => {
                // The material's own textures, such as its BRDF lookup, load from data in a browser.
                const textureReadiness = vi.spyOn(Texture.prototype, "isReady").mockReturnValue(true);
                try {
                    const material = createMaterialWithEmissionCoat();
                    const mesh = CreateBox("box", {}, scene);
                    mesh.material = material;
                    // A material checks again only in a new frame.
                    const isReady = () => {
                        scene.incrementRenderId();
                        return material.isReadyForSubMesh(mesh, mesh.subMeshes[0]);
                    };
                    // The control: the material becomes ready once its shader compiles.
                    await vi.waitFor(() => expect(isReady()).toBe(true));

                    for (let slot = 0; slot < 3; slot++) {
                        const pending = new Texture(`pending${slot}.png`, scene);
                        const readiness = vi.spyOn(pending, "isReadyOrNotBlocking").mockReturnValue(false);
                        const textures: Array<BaseTexture | null> = [null, null, null];
                        textures[slot] = pending;
                        setTextures(material, textures);

                        expect(isReady(), textureDefines[slot]).toBe(false);
                        readiness.mockReturnValue(true);
                        await vi.waitFor(() => expect(isReady(), textureDefines[slot]).toBe(true));
                    }
                } finally {
                    textureReadiness.mockRestore();
                }
            });

            it("are disposed with the material's textures", () => {
                const material = createMaterialWithEmissionCoat();
                const textures = createTextures();
                setTextures(material, textures);

                material.dispose(false, true);

                for (const texture of textures) {
                    expect(scene.textures).not.toContain(texture);
                }
            });

            it("are cloned with the material, once each", () => {
                const material = createMaterialWithEmissionCoat();
                const textures = createTextures();
                // One texture in two of its slots and in one of the material's, which the clone shares as the source does.
                setTextures(material, [textures[0], textures[0], textures[2]]);
                material.coatWeightTexture = textures[0];
                const textureCount = scene.textures.length;

                const clone = material.clone("clone");

                const cloned = emissionCoatTexturesOf(clone);
                expect(cloned[0]).not.toBe(textures[0]);
                expect(cloned[0]?.name).toBe("weight.png");
                expect(cloned[1]).toBe(cloned[0]);
                expect(clone.coatWeightTexture).toBe(cloned[0]);
                expect(cloned[2]).not.toBe(textures[2]);
                expect(cloned[2]?.name).toBe("normal.png");
                // Each texture is cloned once, and no clone is left unused.
                expect(scene.textures.length).toBe(textureCount + 2);
                expect(texturesDefinedFor(clone, CreateBox("box", {}, scene))).toEqual([true, true, true]);

                // Disposing the clone with its textures leaves the source's.
                clone.dispose(false, true);
                expect(scene.textures.length).toBe(textureCount);
                expect(scene.textures).toContain(textures[0]);
                expect(scene.textures).toContain(textures[2]);
                expect(emissionCoatTexturesOf(material)).toEqual([textures[0], textures[0], textures[2]]);
            });

            it("round-trip through serialize and Parse", () => {
                const material = createMaterialWithEmissionCoat();
                setTextures(material, createTextures());

                const parsed = OpenPBRMaterial.Parse(material.serialize(), scene, "");

                expect(emissionCoatTexturesOf(parsed).map((texture) => texture?.name)).toEqual(["weight.png", "color.png", "normal.png"]);
                // The textures are only sampled for an emission, which the material has.
                expect(texturesDefinedFor(parsed, CreateBox("box", {}, scene))).toEqual([true, true, true]);
            });
        });
    });

    describe("Irradiance", () => {
        it("is never evaluated per vertex, even with nothing that needs it per pixel", () => {
            try {
                // A cube environment without an irradiance texture, whose harmonics the material evaluates.
                const environment = new RenderTargetTexture("environment", 16, scene);
                vi.spyOn(environment, "isCube", "get").mockReturnValue(true);
                vi.spyOn(environment, "isReadyOrNotBlocking").mockReturnValue(true);
                scene.environmentTexture = environment;
                // Varyings to spare, no texture, no real-time filtering, two-sided lighting or forceIrradianceInFragment:
                // PBRMaterial would evaluate the harmonics per vertex.
                engine.getCaps().maxVaryingVectors = 32;
                const material = new OpenPBRMaterial("material", scene);
                const mesh = CreateBox("box", {}, scene);
                mesh.material = material;
                const subMesh = mesh.subMeshes[0];
                material.isReadyForSubMesh(mesh, subMesh);
                const defines = subMesh.materialDefines as OpenPBRMaterialDefines;
                expect(defines.USESPHERICALFROMREFLECTIONMAP).toBe(true);
                expect(defines.USESPHERICALINVERTEX).toBe(false);

                // forceIrradianceInFragment is kept for compatibility, and changes nothing.
                material.forceIrradianceInFragment = true;
                scene.incrementRenderId();
                material.isReadyForSubMesh(mesh, subMesh);
                expect(defines.USESPHERICALFROMREFLECTIONMAP).toBe(true);
                expect(defines.USESPHERICALINVERTEX).toBe(false);
            } finally {
                scene.dispose();
                engine.dispose();
            }
        });
    });
});
