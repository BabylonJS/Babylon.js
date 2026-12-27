#if  DEBUGMODE > 0
if (vClipSpacePosition.x / vClipSpacePosition.w >= vDebugMode.x) {

// The modes of pbrDebug (the inspector lists the same ones), showing what OpenPBRMaterial computes in their place. Modes for
// features that OpenPBR doesn't have, or doesn't compute this way, fall through to the stripes.
    #if DEBUGMODE == 61 || DEBUGMODE == 82
        // The F0 of the base specular lobe, as the prepass reflectivity computes it.
        vec3 debugBaseF0 = openpbrBaseReflectivity(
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
        gl_FragColor.rgb = vPositionW.rgb;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 2 && defined(NORMAL)
        gl_FragColor.rgb = vNormalW.rgb;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 3 && (defined(GEOMETRY_NORMAL) || defined(PARALLAX) || defined(ANISOTROPIC))
        // Tangents
        gl_FragColor.rgb = TBN[0];
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 4 && (defined(GEOMETRY_NORMAL) || defined(PARALLAX) || defined(ANISOTROPIC))
        // BiTangents
        gl_FragColor.rgb = TBN[1];
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 5
        // Bump Normals
        gl_FragColor.rgb = normalW;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 6 && defined(MAINUV1)
        gl_FragColor.rgb = vec3(vMainUV1, 0.0);
    #elif DEBUGMODE == 7 && defined(MAINUV2)
        gl_FragColor.rgb = vec3(vMainUV2, 0.0);
    #elif DEBUGMODE == 12 && defined(ANISOTROPIC_BASE)
        gl_FragColor.rgb = baseGeoInfo.anisotropicTangent;
        #define DEBUGMODE_NORMALIZE
    #elif DEBUGMODE == 13 && defined(ANISOTROPIC_BASE)
        gl_FragColor.rgb = baseGeoInfo.anisotropicBitangent;
        #define DEBUGMODE_NORMALIZE
// Env
    #elif DEBUGMODE == 41 && defined(REFLECTION) && !defined(UNLIT)
        gl_FragColor.rgb = baseSpecularEnvironmentLight;
        #ifndef GAMMAREFLECTION
            #define DEBUGMODE_GAMMA
        #endif
// Lighting
    #elif DEBUGMODE == 50
        // The diffuse lighting of the lights, before the base color.
        gl_FragColor.rgb = total_direct_diffuse;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 51
        // The specular lobes of the base (dielectric and metal) under the lights, without the coat and fuzz.
        gl_FragColor.rgb = total_direct_specular;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 54 && defined(REFLECTION) && !defined(UNLIT)
        gl_FragColor.rgb = baseDiffuseEnvironmentLight;
        #ifndef GAMMAREFLECTION
            #define DEBUGMODE_GAMMA
        #endif
// Lighting Params
    #elif DEBUGMODE == 60
        gl_FragColor.rgb = base_color;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 61
        gl_FragColor.rgb = debugBaseF0;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 63
        gl_FragColor.rgb = vec3(specular_roughness);
    #elif DEBUGMODE == 64
        gl_FragColor.rgb = vec3(convertRoughnessToAverageSlope(specular_roughness));
    #elif DEBUGMODE == 65
        gl_FragColor.rgb = vec3(baseGeoInfo.NdotV);
    #elif DEBUGMODE == 72
        gl_FragColor.rgb = vec3(1.0 - specular_roughness);
    #elif DEBUGMODE == 73
        gl_FragColor.rgb = vBaseColor.rgb;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 74
        gl_FragColor.rgb = vSpecularColor.rgb;
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 75
        gl_FragColor.rgb = vEmissionColor;
        #define DEBUGMODE_GAMMA
// Misc
    #elif DEBUGMODE == 80
        gl_FragColor.rgb = vec3(specular_ambient_occlusion);
    #elif DEBUGMODE == 82 && defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
        gl_FragColor.rgb = getEnergyConservationFactor(debugBaseF0, baseGeoInfo.environmentBrdf);
    #elif DEBUGMODE == 83 && defined(REFLECTION) && !defined(UNLIT)
        gl_FragColor.rgb = mix(dielectricIblColoredFresnel, conductorIblFresnel, base_metalness);
        #define DEBUGMODE_GAMMA
    #elif DEBUGMODE == 87
        gl_FragColor.rgb = vec3(alpha);
    #elif DEBUGMODE == 89
        gl_FragColor.rgb = ambient_occlusion;
    // Does Not Exist
    #else
        float stripeWidth = 30.;
        float stripePos = floor(gl_FragCoord.x / stripeWidth);
        float whichColor = mod(stripePos, 2.);
        vec3 color1 = vec3(.6,.2,.2);
        vec3 color2 = vec3(.3,.1,.1);
        gl_FragColor.rgb = mix(color1, color2, whichColor);
    #endif

    gl_FragColor.rgb *= vDebugMode.y;
    #ifdef DEBUGMODE_NORMALIZE
        gl_FragColor.rgb = normalize(gl_FragColor.rgb) * 0.5 + 0.5;
    #endif
    #ifdef DEBUGMODE_GAMMA
        gl_FragColor.rgb = toGammaSpace(gl_FragColor.rgb);
    #endif

    gl_FragColor.a = 1.0;
    #ifdef PREPASS
        #if !defined(PREPASS_OBJECT_ID) || PREPASS_OBJECT_ID_INDEX != 0
            WRITE_GEOMETRY_FRAGMENT_OUTPUT(0, toLinearSpace(gl_FragColor)); // linear to cancel gamma transform in prepass
        #endif
        #if !defined(PREPASS_OBJECT_ID) || PREPASS_OBJECT_ID_INDEX != 1
            WRITE_GEOMETRY_FRAGMENT_OUTPUT(1, vec4(0., 0., 0., 0.)); // tag as no SSS
        #endif
    #endif
#ifdef DEBUGMODE_FORCERETURN
    return;
#endif
}
#endif