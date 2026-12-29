#if  DEBUGMODE > 0
if (input.vClipSpacePosition.x / input.vClipSpacePosition.w >= uniforms.vDebugMode.x) {

    var color: vec3f;
// The modes of pbrDebug (the inspector lists the same ones), showing what OpenPBRMaterial computes in their place. Modes for
// features that OpenPBR doesn't have, or doesn't compute this way, fall through to the stripes.
    #if DEBUGMODE == 61 || DEBUGMODE == 82
        // The F0 of the base specular lobe, as the prepass reflectivity computes it.
        let debugBaseF0: vec3f = openpbrBaseReflectivity(
            baseDielectricReflectance
            , baseConductorReflectance
            , base_metalness
            , specular_roughness
            , specular_color
            , specular_weight
        #ifdef THIN_FILM
            , thinFilmRawDielectricF0
            , thinFilmRawConductorF0
            , thin_film_ior
            , thin_film_thickness
            , thin_film_weight
        #endif
        ).rgb;
    #endif
// Geometry
    #if   DEBUGMODE == 1
        color = fragmentInputs.vPositionW.rgb;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 2 && defined(NORMAL)
        color = fragmentInputs.vNormalW.rgb;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 3 && (defined(GEOMETRY_NORMAL) || defined(PARALLAX) || defined(ANISOTROPIC))
        // Tangents
        color = TBN[0];
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 4 && (defined(GEOMETRY_NORMAL) || defined(PARALLAX) || defined(ANISOTROPIC))
        // BiTangents
        color = TBN[1];
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 5
        // Bump Normals
        color = normalW;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 6 && defined(MAINUV1)
        color =  vec3f(input.vMainUV1, 0.0);
    #elif DEBUGMODE == 7 && defined(MAINUV2)
        color =  vec3f(input.vMainUV2, 0.0);
    #elif DEBUGMODE == 12 && defined(ANISOTROPIC_BASE)
        color = baseGeoInfo.anisotropicTangent;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 13 && defined(ANISOTROPIC_BASE)
        color = baseGeoInfo.anisotropicBitangent;
        #define DEBUGMODE_NORMALIZE
// Env
    #elif DEBUGMODE == 41 && defined(REFLECTION) && !defined(UNLIT)
        color = baseSpecularEnvironmentLight;
        #ifndef GAMMAREFLECTION
            #define DEBUGMODE_GAMMA
        #endif
// Lighting
    #elif DEBUGMODE == 50
        // The diffuse lighting of the lights, before the base color.
        color = total_direct_diffuse;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 51
        // The specular lobes of the base (dielectric and metal) under the lights, without the coat and fuzz.
        color = total_direct_specular;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 54 && defined(REFLECTION) && !defined(UNLIT)
        color = baseDiffuseEnvironmentLight;
        #ifndef GAMMAREFLECTION
            #define DEBUGMODE_GAMMA
        #endif
// Lighting Params
    #elif DEBUGMODE == 60
        color = base_color;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 61
        color = debugBaseF0;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 63
        color = vec3f(specular_roughness);
    #elif DEBUGMODE == 64
        color = vec3f(convertRoughnessToAverageSlope(specular_roughness));
    #elif DEBUGMODE == 65
        color = vec3f(baseGeoInfo.NdotV);
    #elif DEBUGMODE == 72
        color = vec3f(1.0 - specular_roughness);
    #elif DEBUGMODE == 73
        color = uniforms.vBaseColor.rgb;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 74
        color = uniforms.vSpecularColor.rgb;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 75
        color = uniforms.vEmissionColor;
        #define DEBUGMODE_GAMMA
// Misc
    #elif DEBUGMODE == 80
        color = vec3f(specular_ambient_occlusion);
    #elif DEBUGMODE == 82 && defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
        color = getEnergyConservationFactor(debugBaseF0, baseGeoInfo.environmentBrdf);
    #elif DEBUGMODE == 83 && defined(REFLECTION) && !defined(UNLIT)
        color = mix(dielectricIblColoredFresnel, conductorIblFresnel, base_metalness);
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 87
        color =  vec3f(alpha);
    #elif DEBUGMODE == 89
        color = ambient_occlusion;
    // Does Not Exist
    #else
        var stripeWidth: f32 = 30.;
        var stripePos: f32 = abs(floor(input.position.x / stripeWidth));
        var whichColor: f32 = ((stripePos)%(2.));
        var color1: vec3f =  vec3f(.6,.2,.2);
        var color2: vec3f =  vec3f(.3,.1,.1);
        color = mix(color1, color2, whichColor);
    #endif

    color *= uniforms.vDebugMode.y;
    #ifdef DEBUGMODE_NORMALIZE
        color = normalize(color) * 0.5 + 0.5;
    #endif
    #ifdef DEBUGMODE_GAMMA
        color = toGammaSpaceVec3(color);
    #endif

    fragmentOutputs.color = vec4f(color, 1.0);
    #ifdef PREPASS
        #if SCENE_MRT_COUNT > 0 && (!defined(PREPASS_MESH_BLEND_TAG) || PREPASS_MESH_BLEND_TAG_INDEX != 0) && (!defined(PREPASS_OBJECT_ID) || PREPASS_OBJECT_ID_INDEX != 0)
            fragmentOutputs.fragData0 = vec4f(toLinearSpaceVec3(color), 1.0); // linear to cancel gamma transform in prepass
        #endif
        #if SCENE_MRT_COUNT > 1 && (!defined(PREPASS_MESH_BLEND_TAG) || PREPASS_MESH_BLEND_TAG_INDEX != 1) && (!defined(PREPASS_OBJECT_ID) || PREPASS_OBJECT_ID_INDEX != 1)
            fragmentOutputs.fragData1 = vec4f(0., 0., 0., 0.); // tag as no SSS
        #endif
    #endif

    #ifdef DEBUGMODE_FORCERETURN
        return fragmentOutputs;
    #endif
}
#endif