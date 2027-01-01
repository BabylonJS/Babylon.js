#define PBR_FRAGMENT_SHADER

#define CUSTOM_FRAGMENT_BEGIN

#include<prePassDeclaration>[SCENE_MRT_COUNT]
#include<oitDeclaration>

// Forces linear space for image processing
#ifndef FROMLINEARSPACE
    #define FROMLINEARSPACE
#endif

// Declaration
#include<pbrUboDeclaration>
#include<multiviewEyeDeclaration>

#include<pbrFragmentExtraDeclaration>
#include<lightUboDeclaration>[0..maxSimultaneousLights]
#include<pbrFragmentSamplersDeclaration>
#include<imageProcessingDeclaration>
#include<clipPlaneFragmentDeclaration>
#include<logDepthDeclaration>
#include<fogFragmentDeclaration>

// Helper Functions
#include<textureRepetitionFunctions>
#include<helperFunctions>
#include<subSurfaceScatteringFunctions>
#include<importanceSampling>
#include<pbrHelperFunctions>
#include<imageProcessingFunctions>
#include<shadowsFragmentFunctions>
#include<harmonicsFunctions>
#include<pbrDirectLightingSetupFunctions>
#include<pbrDirectLightingFalloffFunctions>
#include<pbrBRDFFunctions>
#include<hdrFilteringFunctions>
#include<pbrDirectLightingFunctions>
#include<pbrIBLFunctions>
#include<bumpFragmentMainFunctions>
#include<bumpFragmentFunctions>

#ifdef REFLECTION
    #include<reflectionFunction>
#endif

#define CUSTOM_FRAGMENT_DEFINITIONS

#include<pbrBlockAlbedoOpacity>
#include<pbrBlockReflectivity>
#include<pbrBlockAmbientOcclusion>
#include<pbrBlockAlphaFresnel>
#include<pbrBlockAnisotropic>
#include<pbrBlockReflection>
#include<pbrBlockSheen>
#include<pbrBlockClearcoat>
#include<pbrBlockIridescence>
#include<pbrBlockSubSurface>

// _____________________________ MAIN FUNCTION ____________________________
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
#ifdef MULTIVIEW
    // the position of the eye rendered (see multiviewEyeDeclaration)
    multiviewEyePosition = select(scene.vEyePositionL, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;
#endif

    #define CUSTOM_FRAGMENT_MAIN_BEGIN

    #include<clipPlaneFragment>

    // _____________________________ Geometry Information ____________________________
    #include<pbrBlockNormalGeometric>

    #ifdef BENTNORMAL
        let bentNormalBaseW: vec3f = normalW;
    #endif

    #include<bumpFragment>

    #ifdef BENTNORMAL
        // Reuse a compatible UV0 frame only when its normal needs no scale correction.
        // Thin-instance matrices can contain nonuniform scaling independently of the mesh.
        #if defined(TANGENT) && defined(NORMAL) && BENTNORMALDIRECTUV == 1 && (!defined(BUMP) || BUMPDIRECTUV == 1) && !defined(NONUNIFORMSCALING) && !defined(THIN_INSTANCES)
            let bentNormalTBN: mat3x3f = mat3x3f(input.vTBN0, input.vTBN1, input.vTBN2);
        #else
            let bentNormalUV: vec2f = select(-fragmentInputs.vBentNormalUV, fragmentInputs.vBentNormalUV, fragmentInputs.frontFacing);
            let bentNormalTBN: mat3x3f = cotangent_frame(bentNormalBaseW, input.vPositionW, bentNormalUV, uniforms.vTangentSpaceParams);
        #endif
        var bentNormalW: vec3f = normalize(bentNormalTBN * (TEXRD(bentNormalSampler, bentNormalSamplerSampler, fragmentInputs.vBentNormalUV + uvOffset).rgb * 2.0 - 1.0));
        let bentNormalStrength: f32 = saturate(uniforms.vBentNormalInfos.y);
    #endif

    #include<pbrBlockNormalFinal>

    // _____________________________ Albedo & Opacity ______________________________
    var albedoOpacityOut: albedoOpacityOutParams;

#ifdef ALBEDO
    var albedoTexture: vec4f = TEXRD(albedoSampler, albedoSamplerSampler, fragmentInputs.vAlbedoUV + uvOffset);
#endif

#ifdef BASE_WEIGHT
    var baseWeightTexture: vec4f = TEXRD(baseWeightSampler, baseWeightSamplerSampler, fragmentInputs.vBaseWeightUV + uvOffset);
#endif

#ifdef OPACITY
    var opacityMap: vec4f = TEXRD(opacitySampler, opacitySamplerSampler, fragmentInputs.vOpacityUV + uvOffset);
#endif

#ifdef DECAL
    var decalColor: vec4f = textureSample(decalSampler, decalSamplerSampler, fragmentInputs.vDecalUV + uvOffset);
#endif

    albedoOpacityOut = albedoOpacityBlock(
        uniforms.vAlbedoColor
    #ifdef ALBEDO
        , albedoTexture
        , uniforms.vAlbedoInfos
    #endif
        , uniforms.baseWeight
    #ifdef BASE_WEIGHT
        , baseWeightTexture
        , uniforms.vBaseWeightInfos
    #endif
    #ifdef OPACITY
        , opacityMap
        , uniforms.vOpacityInfos
    #endif
    #ifdef DETAIL
        , detailColor
        , uniforms.vDetailInfos
    #endif
    #ifdef DECAL
        , decalColor
        , uniforms.vDecalInfos
    #endif
    );

    var surfaceAlbedo: vec3f = albedoOpacityOut.surfaceAlbedo;
    var alpha: f32 = albedoOpacityOut.alpha;

    #define CUSTOM_FRAGMENT_UPDATE_ALPHA

    #define DEPTHPREPASS_SKIP_EARLY_RETURN
    #include<depthPrePass>

#ifndef DEPTHPREPASS

    #define CUSTOM_FRAGMENT_BEFORE_LIGHTS

    // _____________________________ AO  _______________________________
    var aoOut: ambientOcclusionOutParams;

#ifdef AMBIENT
    var ambientOcclusionColorMap: vec3f = TEXRD(ambientSampler, ambientSamplerSampler, fragmentInputs.vAmbientUV + uvOffset).rgb;
#endif

    aoOut = ambientOcclusionBlock(
    #ifdef AMBIENT
        ambientOcclusionColorMap,
        uniforms.vAmbientInfos
    #endif
    );

    #include<pbrBlockLightmapInit>

#ifdef UNLIT
    var diffuseBase: vec3f =  vec3f(1., 1., 1.);
#else

    // _____________________________ Reflectivity _______________________________
    var baseColor: vec3f = surfaceAlbedo;

    var reflectivityOut: reflectivityOutParams;

#if defined(REFLECTIVITY)
    var surfaceMetallicOrReflectivityColorMap: vec4f = TEXRD(reflectivitySampler, reflectivitySamplerSampler, fragmentInputs.vReflectivityUV + uvOffset);
    var baseReflectivity: vec4f = surfaceMetallicOrReflectivityColorMap;
    #ifndef METALLICWORKFLOW
        #ifdef REFLECTIVITY_GAMMA
            surfaceMetallicOrReflectivityColorMap = toLinearSpaceVec4(surfaceMetallicOrReflectivityColorMap);
        #endif
        surfaceMetallicOrReflectivityColorMap = vec4f(surfaceMetallicOrReflectivityColorMap.rgb * uniforms.vReflectivityInfos.y, surfaceMetallicOrReflectivityColorMap.a);
    #endif
#endif

#if defined(MICROSURFACEMAP)
    var microSurfaceTexel: vec4f = TEXRD(microSurfaceSampler, microSurfaceSamplerSampler, fragmentInputs.vMicroSurfaceSamplerUV + uvOffset) * uniforms.vMicroSurfaceSamplerInfos.y;
#endif

#ifdef BASE_DIFFUSE_ROUGHNESS
    var baseDiffuseRoughnessTexture: f32 = TEXRD(baseDiffuseRoughnessSampler, baseDiffuseRoughnessSamplerSampler, fragmentInputs.vBaseDiffuseRoughnessUV + uvOffset).x;
#endif

#ifdef METALLICWORKFLOW
    var metallicReflectanceFactors: vec4f = uniforms.vMetallicReflectanceFactors;
    #ifdef REFLECTANCE
        var reflectanceFactorsMap: vec4f = TEXRD(reflectanceSampler, reflectanceSamplerSampler, fragmentInputs.vReflectanceUV + uvOffset);
        #ifdef REFLECTANCE_GAMMA
            reflectanceFactorsMap = toLinearSpaceVec4(reflectanceFactorsMap);
        #endif

        metallicReflectanceFactors = vec4f(metallicReflectanceFactors.rgb * reflectanceFactorsMap.rgb, metallicReflectanceFactors.a);
    #endif
    #ifdef METALLIC_REFLECTANCE
        var metallicReflectanceFactorsMap: vec4f = TEXRD(metallicReflectanceSampler, metallicReflectanceSamplerSampler, fragmentInputs.vMetallicReflectanceUV + uvOffset);
        #ifdef METALLIC_REFLECTANCE_GAMMA
            metallicReflectanceFactorsMap = toLinearSpaceVec4(metallicReflectanceFactorsMap);
        #endif

        #ifndef METALLIC_REFLECTANCE_USE_ALPHA_ONLY
            metallicReflectanceFactors = vec4f(metallicReflectanceFactors.rgb * metallicReflectanceFactorsMap.rgb, metallicReflectanceFactors.a);
        #endif
        metallicReflectanceFactors.a *= metallicReflectanceFactorsMap.a;
    #endif
#endif

    reflectivityOut = reflectivityBlock(
        uniforms.vReflectivityColor
    #ifdef METALLICWORKFLOW
        , surfaceAlbedo
        , metallicReflectanceFactors
    #endif
        , uniforms.baseDiffuseRoughness
    #ifdef BASE_DIFFUSE_ROUGHNESS
        , baseDiffuseRoughnessTexture
        , uniforms.vBaseDiffuseRoughnessInfos
    #endif
    #ifdef REFLECTIVITY
        , uniforms.vReflectivityInfos
        , surfaceMetallicOrReflectivityColorMap
    #endif
    #if defined(METALLICWORKFLOW) && defined(REFLECTIVITY)  && defined(AOSTOREINMETALMAPRED)
        , aoOut.ambientOcclusionColor
    #endif
    #ifdef MICROSURFACEMAP
        , microSurfaceTexel
    #endif
    #ifdef DETAIL
        , detailColor
        , uniforms.vDetailInfos
    #endif
    );

    var microSurface: f32 = reflectivityOut.microSurface;
    var roughness: f32 = reflectivityOut.roughness;
    var diffuseRoughness: f32 = reflectivityOut.diffuseRoughness;

    #ifdef METALLICWORKFLOW
        surfaceAlbedo = reflectivityOut.surfaceAlbedo;
    #endif
    #if defined(METALLICWORKFLOW) && defined(REFLECTIVITY) && defined(AOSTOREINMETALMAPRED)
        aoOut.ambientOcclusionColor = reflectivityOut.ambientOcclusionColor;
    #endif

    // _____________________________ Alpha Fresnel ___________________________________
    #ifdef ALPHAFRESNEL
        #if defined(ALPHATEST) || defined(ALPHABLEND)
            var alphaFresnelOut: alphaFresnelOutParams;

            alphaFresnelOut = alphaFresnelBlock(
                normalW,
                viewDirectionW,
                alpha,
                microSurface
            );

            alpha = alphaFresnelOut.alpha;
        #endif
    #endif

    // _____________________________ Compute Geometry info _________________________________
    #include<pbrBlockGeometryInfo>

    // _____________________________ Anisotropy _______________________________________
    #ifdef ANISOTROPIC
        var anisotropicOut: anisotropicOutParams;

        #ifdef ANISOTROPIC_TEXTURE
            var anisotropyMapData: vec3f = TEXRD(anisotropySampler, anisotropySamplerSampler, fragmentInputs.vAnisotropyUV + uvOffset).rgb * uniforms.vAnisotropyInfos.y;
        #endif

        anisotropicOut = anisotropicBlock(
            uniforms.vAnisotropy,
            roughness,
        #ifdef ANISOTROPIC_TEXTURE
            anisotropyMapData,
        #endif
            TBN,
            normalW,
            viewDirectionW
        );
    #endif

    // _____________________________ Reflection Info _______________________________________
    #ifdef REFLECTION
        var reflectionOut: reflectionOutParams;

        #ifndef USE_CUSTOM_REFLECTION
            reflectionOut = reflectionBlock(
                fragmentInputs.vPositionW
                , normalW
                , alphaG
                , uniforms.vReflectionMicrosurfaceInfos
                , uniforms.vReflectionInfos
                , uniforms.vReflectionColor
            #ifdef ANISOTROPIC
                , anisotropicOut
            #endif
            #if defined(LODINREFLECTIONALPHA) && !defined(REFLECTIONMAP_SKYBOX)
                , NdotVUnclamped
            #endif
            #ifdef LINEARSPECULARREFLECTION
                , roughness
            #endif
                , reflectionSampler
                , reflectionSamplerSampler
            #if defined(NORMAL) && defined(USESPHERICALINVERTEX)
                , fragmentInputs.vEnvironmentIrradiance
            #endif
            #if (defined(USESPHERICALFROMREFLECTIONMAP) && (!defined(NORMAL) || !defined(USESPHERICALINVERTEX))) || (defined(USEIRRADIANCEMAP) && defined(REFLECTIONMAP_3D))
                , uniforms.reflectionMatrix
            #endif
            #ifdef USEIRRADIANCEMAP
                , irradianceSampler
                , irradianceSamplerSampler
                #ifdef USE_IRRADIANCE_DOMINANT_DIRECTION
                    , uniforms.vReflectionDominantDirection
                #endif
            #endif
            #ifndef LODBASEDMICROSFURACE
                , reflectionLowSampler
                , reflectionLowSamplerSampler
                , reflectionHighSampler
                , reflectionHighSamplerSampler
            #endif
            #ifdef REALTIME_FILTERING
                , uniforms.vReflectionFilteringInfo
                #ifdef IBL_CDF_FILTERING
                    , icdfSampler
                    , icdfSamplerSampler
                #endif
            #endif
                , viewDirectionW
                , diffuseRoughness
                , surfaceAlbedo
            );
        #else
            #define CUSTOM_REFLECTION
        #endif
    #endif

    // ___________________ Compute Reflectance aka R0 F0 info _________________________
    #include<pbrBlockReflectance0>

    // ________________________________ Sheen ______________________________
    #ifdef SHEEN
        var sheenOut: sheenOutParams;

        #ifdef SHEEN_TEXTURE
            var sheenMapData: vec4f = TEXRD(sheenSampler, sheenSamplerSampler, fragmentInputs.vSheenUV + uvOffset);
        #endif
        #if defined(SHEEN_ROUGHNESS) && defined(SHEEN_TEXTURE_ROUGHNESS) && !defined(SHEEN_USE_ROUGHNESS_FROM_MAINTEXTURE)
            var sheenMapRoughnessData: vec4f = TEXRD(sheenRoughnessSampler, sheenRoughnessSamplerSampler, fragmentInputs.vSheenRoughnessUV + uvOffset) * uniforms.vSheenInfos.w;
        #endif

        sheenOut = sheenBlock(
            uniforms.vSheenColor
        #ifdef SHEEN_ROUGHNESS
            , uniforms.vSheenRoughness
            #if defined(SHEEN_TEXTURE_ROUGHNESS) && !defined(SHEEN_USE_ROUGHNESS_FROM_MAINTEXTURE)
                , sheenMapRoughnessData
            #endif
        #endif
            , roughness
        #ifdef SHEEN_TEXTURE
            , sheenMapData
            , uniforms.vSheenInfos.y
        #endif
            , reflectanceF0
        #ifdef SHEEN_LINKWITHALBEDO
            , baseColor
            , surfaceAlbedo
        #endif
        #ifdef ENVIRONMENTBRDF
            , NdotV
            , environmentBrdf
        #endif
        #if defined(REFLECTION) && defined(ENVIRONMENTBRDF)
            , AARoughnessFactors
            , uniforms.vReflectionMicrosurfaceInfos
            , uniforms.vReflectionInfos
            , uniforms.vReflectionColor
            , uniforms.vLightingIntensity
            , reflectionSampler
            , reflectionSamplerSampler
            , reflectionOut.reflectionCoords
            , NdotVUnclamped
            #ifndef LODBASEDMICROSFURACE
                , reflectionLowSampler
                , reflectionLowSamplerSampler
                , reflectionHighSampler
                , reflectionHighSamplerSampler
            #endif
            #ifdef REALTIME_FILTERING
                , uniforms.vReflectionFilteringInfo
            #endif
            #if !defined(REFLECTIONMAP_SKYBOX) && defined(RADIANCEOCCLUSION)
                , seo
            #endif
            #if !defined(REFLECTIONMAP_SKYBOX) && defined(HORIZONOCCLUSION) && defined(BUMP) && defined(REFLECTIONMAP_3D)
                , eho
            #endif
        #endif
        );

        #ifdef SHEEN_LINKWITHALBEDO
            surfaceAlbedo = sheenOut.surfaceAlbedo;
        #endif
    #endif

    // _____________ Shared Iridescence and Clear Coat data _________________
    #ifdef CLEARCOAT
        #ifdef CLEARCOAT_TEXTURE
            var clearCoatMapData: vec2f = TEXRD(clearCoatSampler, clearCoatSamplerSampler, fragmentInputs.vClearCoatUV + uvOffset).rg * uniforms.vClearCoatInfos.y;
        #endif
    #endif

    // _____________________________ Iridescence ____________________________
    #ifdef IRIDESCENCE
        var iridescenceOut: iridescenceOutParams;

        #ifdef IRIDESCENCE_TEXTURE
            var iridescenceMapData: vec2f = TEXRD(iridescenceSampler, iridescenceSamplerSampler, fragmentInputs.vIridescenceUV + uvOffset).rg * uniforms.vIridescenceInfos.y;
        #endif
        #ifdef IRIDESCENCE_THICKNESS_TEXTURE
            var iridescenceThicknessMapData: vec2f = TEXRD(iridescenceThicknessSampler, iridescenceThicknessSamplerSampler, fragmentInputs.vIridescenceThicknessUV + uvOffset).rg * uniforms.vIridescenceInfos.w;
        #endif

        iridescenceOut = iridescenceBlock(
            uniforms.vIridescenceParams
            , NdotV
            #ifdef METALLICWORKFLOW
                , interfaceEnvironmentR0
            #else
                , specularEnvironmentR0
            #endif
            #if CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR
                , dielectricEnvironmentR0
                , conductorEnvironmentR0
            #endif
            #ifdef IRIDESCENCE_TEXTURE
                , iridescenceMapData
            #endif
            #ifdef IRIDESCENCE_THICKNESS_TEXTURE
                , iridescenceThicknessMapData
            #endif
            #ifdef CLEARCOAT
                , NdotVUnclamped
                , uniforms.vClearCoatParams
                #ifdef CLEARCOAT_TEXTURE
                    , clearCoatMapData
                #endif
            #endif
        );

        var iridescenceIntensity: f32 = iridescenceOut.iridescenceIntensity;
        #ifdef METALLICWORKFLOW
            interfaceEnvironmentR0 = iridescenceOut.specularEnvironmentR0;
            specularEnvironmentR0 = reflectivityOut.interfaceF0Weight * interfaceEnvironmentR0;
        #else
            specularEnvironmentR0 = iridescenceOut.specularEnvironmentR0;
        #endif
        #if CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR
            dielectricEnvironmentR0 = iridescenceOut.dielectricEnvironmentR0;
            conductorEnvironmentR0 = iridescenceOut.conductorEnvironmentR0;
        #endif
    #endif

    // _____________________________ Clear Coat ____________________________
    var clearcoatOut: clearcoatOutParams;

    #ifdef CLEARCOAT
        #if defined(CLEARCOAT_TEXTURE_ROUGHNESS) && !defined(CLEARCOAT_USE_ROUGHNESS_FROM_MAINTEXTURE)
            var clearCoatMapRoughnessData: vec4f = TEXRD(clearCoatRoughnessSampler, clearCoatRoughnessSamplerSampler, fragmentInputs.vClearCoatRoughnessUV + uvOffset) * uniforms.vClearCoatInfos.w;
        #endif

        #if defined(CLEARCOAT_TINT) && defined(CLEARCOAT_TINT_TEXTURE)
            var clearCoatTintMapData: vec4f = TEXRD(clearCoatTintSampler, clearCoatTintSamplerSampler, fragmentInputs.vClearCoatTintUV + uvOffset);
        #endif

        #ifdef CLEARCOAT_BUMP
            var clearCoatBumpMapData: vec4f = TEXRD(clearCoatBumpSampler, clearCoatBumpSamplerSampler, fragmentInputs.vClearCoatBumpUV + uvOffset);
        #endif

        clearcoatOut = clearcoatBlock(
            fragmentInputs.vPositionW
            , geometricNormalW
            , viewDirectionW
            , uniforms.vClearCoatParams
            #if defined(CLEARCOAT_TEXTURE_ROUGHNESS) && !defined(CLEARCOAT_USE_ROUGHNESS_FROM_MAINTEXTURE)
                , clearCoatMapRoughnessData
            #endif
        #ifdef METALLICWORKFLOW
            , interfaceEnvironmentR0
            , reflectivityOut.specularWeight
            , reflectivityOut.metallic
        #else
            , specularEnvironmentR0
        #endif
        #if CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR
            , dielectricEnvironmentR0
            , conductorEnvironmentR0
        #endif
        #ifdef CLEARCOAT_TEXTURE
            , clearCoatMapData
        #endif
        #ifdef CLEARCOAT_TINT
            , uniforms.vClearCoatTintParams
            , uniforms.clearCoatColorAtDistance
            , uniforms.vClearCoatRefractionParams
            #ifdef CLEARCOAT_TINT_TEXTURE
                , clearCoatTintMapData
            #endif
        #endif
        #ifdef CLEARCOAT_BUMP
            , uniforms.vClearCoatBumpInfos
            , clearCoatBumpMapData
            , fragmentInputs.vClearCoatBumpUV
            #if defined(TANGENT) && defined(NORMAL)
                , mat3x3<f32>(input.vTBN0, input.vTBN1, input.vTBN2)
            #else
                , uniforms.vClearCoatTangentSpaceParams
            #endif
            #ifdef OBJECTSPACE_NORMALMAP
                , uniforms.normalMatrix
            #endif
        #endif
        #if defined(FORCENORMALFORWARD) && defined(NORMAL)
            , faceNormal
        #endif
        #ifdef REFLECTION
            , uniforms.vReflectionMicrosurfaceInfos
            , uniforms.vReflectionInfos
            , uniforms.vReflectionColor
            , uniforms.vLightingIntensity
            , reflectionSampler
            , reflectionSamplerSampler
            #ifndef LODBASEDMICROSFURACE
                , reflectionLowSampler
                , reflectionLowSamplerSampler
                , reflectionHighSampler
                , reflectionHighSamplerSampler
            #endif
            #ifdef REALTIME_FILTERING
                , uniforms.vReflectionFilteringInfo
            #endif
        #endif
        #if defined(CLEARCOAT_BUMP) || defined(TWOSIDEDLIGHTING)
            , select(-1., 1., fragmentInputs.frontFacing)
        #endif
        );
    #else
        clearcoatOut.specularEnvironmentR0 = specularEnvironmentR0;
        #if CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR
            clearcoatOut.dielectricEnvironmentR0 = reflectivityOut.specularWeight * dielectricEnvironmentR0;
            clearcoatOut.conductorEnvironmentR0 = conductorEnvironmentR0;
        #endif
    #endif

    // _________________________ Specular Environment Reflectance __________________________
    #include<pbrBlockReflectance>

    // ___________________________________ SubSurface ______________________________________
    var subSurfaceOut: subSurfaceOutParams;

    #ifdef SUBSURFACE
        #ifdef SS_THICKNESSANDMASK_TEXTURE
            var thicknessMap: vec4f = TEXRD(thicknessSampler, thicknessSamplerSampler, fragmentInputs.vThicknessUV + uvOffset);
        #endif

        #ifdef SS_REFRACTIONINTENSITY_TEXTURE
            var refractionIntensityMap: vec4f = TEXRD(refractionIntensitySampler, refractionIntensitySamplerSampler, fragmentInputs.vRefractionIntensityUV + uvOffset);
        #endif

        #ifdef SS_TRANSLUCENCYINTENSITY_TEXTURE
            var translucencyIntensityMap: vec4f = TEXRD(translucencyIntensitySampler, translucencyIntensitySamplerSampler, fragmentInputs.vTranslucencyIntensityUV + uvOffset);
        #endif

        #ifdef SS_TRANSLUCENCYCOLOR_TEXTURE
            var translucencyColorMap: vec4f = TEXRD(translucencyColorSampler, translucencyColorSamplerSampler, fragmentInputs.vTranslucencyColorUV + uvOffset);
            #ifdef SS_TRANSLUCENCYCOLOR_TEXTURE_GAMMA
                translucencyColorMap = toLinearSpaceVec4(translucencyColorMap);
            #endif
        #endif

        subSurfaceOut = subSurfaceBlock(
            uniforms.vSubSurfaceIntensity
            , uniforms.vThicknessParam
            , uniforms.vTintColor
            , normalW
        #ifdef LEGACY_SPECULAR_ENERGY_CONSERVATION
            , vec3f(max(colorSpecularEnvironmentReflectance.r, max(colorSpecularEnvironmentReflectance.g, colorSpecularEnvironmentReflectance.b)))
        #else
            , baseSpecularEnvironmentReflectance
        #endif
        #ifdef SS_THICKNESSANDMASK_TEXTURE
            , thicknessMap
        #endif
        #ifdef SS_REFRACTIONINTENSITY_TEXTURE
            , refractionIntensityMap
        #endif
        #ifdef SS_TRANSLUCENCYINTENSITY_TEXTURE
            , translucencyIntensityMap
        #endif
        #ifdef REFLECTION
            #ifdef SS_TRANSLUCENCY
                , uniforms.reflectionMatrix
                #ifdef USESPHERICALFROMREFLECTIONMAP
                    #if !defined(NORMAL) || !defined(USESPHERICALINVERTEX)
                        , reflectionOut.irradianceVector
                    #endif
                    #if defined(REALTIME_FILTERING)
                        , reflectionSampler
                        , reflectionSamplerSampler
                        , uniforms.vReflectionFilteringInfo
                        #ifdef IBL_CDF_FILTERING
                            , icdfSampler
                            , icdfSamplerSampler
                        #endif
                    #endif
                #endif
                #ifdef USEIRRADIANCEMAP
                    , irradianceSampler
                    , irradianceSamplerSampler
                #endif
            #endif
        #endif
        #if defined(SS_REFRACTION) || defined(SS_TRANSLUCENCY)
            , surfaceAlbedo
        #endif
        #ifdef SS_REFRACTION
            , fragmentInputs.vPositionW
            , viewDirectionW
            , scene.view
            , uniforms.vRefractionInfos
            , uniforms.refractionMatrix
            , uniforms.vRefractionMicrosurfaceInfos
            , uniforms.vLightingIntensity
            #ifdef SS_LINKREFRACTIONTOTRANSPARENCY
                , alpha
            #endif
            #ifdef SS_LODINREFRACTIONALPHA
                , NdotVUnclamped
            #endif
            #ifdef SS_LINEARSPECULARREFRACTION
                , roughness
            #endif
            , alphaG
            , refractionSampler
            , refractionSamplerSampler
            #ifndef LODBASEDMICROSFURACE
                , refractionLowSampler
                , refractionLowSamplerSampler
                , refractionHighSampler
                , refractionHighSamplerSampler
            #endif
            #ifdef ANISOTROPIC
                , anisotropicOut
            #endif
            #ifdef REALTIME_FILTERING
                , uniforms.vRefractionFilteringInfo
            #endif
            #ifdef SS_USE_LOCAL_REFRACTIONMAP_CUBIC
                , uniforms.vRefractionPosition
                , uniforms.vRefractionSize
            #endif
            #ifdef SS_DISPERSION
                , uniforms.dispersion
            #endif
        #endif
        #ifdef SS_TRANSLUCENCY
            , uniforms.vDiffusionDistance
            , uniforms.vTranslucencyColor
            #ifdef SS_TRANSLUCENCYCOLOR_TEXTURE
                , translucencyColorMap
            #endif
        #endif
        );

        #ifdef SS_REFRACTION
            surfaceAlbedo = subSurfaceOut.surfaceAlbedo;
            #ifdef SS_LINKREFRACTIONTOTRANSPARENCY
                alpha = subSurfaceOut.alpha;
            #endif
        #endif
    #else
        subSurfaceOut.specularEnvironmentReflectance = colorSpecularEnvironmentReflectance;
    #endif

    // _____________________________ Direct Lighting Info __________________________________
    #include<pbrBlockDirectLighting>

    #include<lightFragment>[0..maxSimultaneousLights]

    // _____________________________ Compute Final Lit Components ________________________
    #include<pbrBlockFinalLitComponents>
#endif // UNLIT

    #include<pbrBlockFinalUnlitComponents>

    #define CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION

    #include<pbrBlockFinalColorComposition>

    #include<logDepthFragment>
    #include<fogFragment>(color, finalColor)
    #include<pbrBlockImageProcessing>

    #define CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR

#ifdef PREPASS
    #include<pbrBlockPrePass>
#endif

#if !defined(PREPASS) && !defined(ORDER_INDEPENDENT_TRANSPARENCY)
    fragmentOutputs.color = finalColor;
#endif

    #include<oitFragment>

#if ORDER_INDEPENDENT_TRANSPARENCY
	if (fragDepth == nearestDepth) {
		fragmentOutputs.frontColor = vec4f(fragmentOutputs.frontColor.rgb + finalColor.rgb * finalColor.a * alphaMultiplier, 1.0 - alphaMultiplier * (1.0 - finalColor.a));
	} else {
		fragmentOutputs.backColor += finalColor;
	}
#endif

    #include<pbrDebug>

    #define CUSTOM_FRAGMENT_MAIN_END

#endif

}
