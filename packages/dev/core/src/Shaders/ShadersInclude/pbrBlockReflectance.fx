#if defined(ENVIRONMENTBRDF) && !defined(REFLECTIONMAP_SKYBOX)
    // "Base" specular reflectance is the amount of light prevented from penetrating the diffuse surface by the specular lobe.
    // For dielectric materials, this is a greyscale value derived from the IOR and the maximum component of the specular colour.
    // For metallic materials, this is vec3(1.0). i.e. no light penetrates to the diffuse surface.
    vec3 baseSpecularEnvironmentReflectance = getReflectanceFromBRDFLookup(vec3(reflectanceF0), reflectivityOut.reflectanceF90, environmentBrdf);
    
    #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
        // For OpenPBR, we use a different specular lobe for metallic materials and then blend based on metalness.
        // Each lobe takes the unblended F0 and F90 of its own material, so that they are blended only once.
        vec3 metalEnvironmentReflectance = reflectivityOut.specularWeight * getF82Specular(NdotV, clearcoatOut.conductorEnvironmentR0, reflectivityOut.conductorColorF90, reflectivityOut.roughness);
        vec3 dielectricEnvironmentReflectance = getReflectanceFromBRDFLookup(clearcoatOut.dielectricEnvironmentR0, reflectivityOut.dielectricColorF90, environmentBrdf);
        vec3 colorSpecularEnvironmentReflectance = mix(dielectricEnvironmentReflectance, metalEnvironmentReflectance, reflectivityOut.metallic);
    #else
        vec3 colorSpecularEnvironmentReflectance = getReflectanceFromBRDFLookup(clearcoatOut.specularEnvironmentR0, reflectivityOut.colorReflectanceF90, environmentBrdf);
    #endif

    #if defined(RADIANCEOCCLUSION) && !defined(BENTNORMAL)
        colorSpecularEnvironmentReflectance *= seo;
    #endif

    #ifdef HORIZONOCCLUSION
        #ifdef BUMP
            #ifdef REFLECTIONMAP_3D
                colorSpecularEnvironmentReflectance *= eho;
            #endif
        #endif
    #endif
#else
    // Jones implementation of a well balanced fast analytical solution.
    #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
        // As with the BRDF lookup, each lobe takes its own F0 and F90, and the metal lobe is the weighted F82 one.
        // specularEnvironmentR90 is the F90 of the diffuse energy loss, which is 1 for the metal, not its edge tint.
        vec3 metalEnvironmentReflectance = reflectivityOut.specularWeight * getF82Specular(NdotV, clearcoatOut.conductorEnvironmentR0, reflectivityOut.conductorColorF90, reflectivityOut.roughness);
        vec3 dielectricEnvironmentR90 = reflectivityOut.dielectricColorF90;
        #ifdef ALPHAFRESNEL
            // Alpha Fresnel scales the F90 of the analytical Fresnel, as pbrBlockReflectance0 does for the blended F90, but by
            // the dielectric lobe's own F0, so that metalness changes this lobe only through the final blend.
            dielectricEnvironmentR90 *= fresnelGrazingReflectance(reflectivityOut.dielectricReflectanceF0);
        #endif
        vec3 dielectricEnvironmentReflectance = getReflectanceFromAnalyticalBRDFLookup_Jones(NdotV, clearcoatOut.dielectricEnvironmentR0, dielectricEnvironmentR90, sqrt(microSurface));
        vec3 colorSpecularEnvironmentReflectance = mix(dielectricEnvironmentReflectance, metalEnvironmentReflectance, reflectivityOut.metallic);
    #else
        vec3 colorSpecularEnvironmentReflectance = getReflectanceFromAnalyticalBRDFLookup_Jones(NdotV, clearcoatOut.specularEnvironmentR0, specularEnvironmentR90, sqrt(microSurface));
    #endif
    vec3 baseSpecularEnvironmentReflectance = getReflectanceFromAnalyticalBRDFLookup_Jones(NdotV, vec3(reflectanceF0), reflectivityOut.reflectanceF90, sqrt(microSurface));
#endif

#ifdef CLEARCOAT
    colorSpecularEnvironmentReflectance *= clearcoatOut.conservationFactor;
    #if defined(CLEARCOAT_TINT)
        colorSpecularEnvironmentReflectance *= clearcoatOut.absorption;
    #endif
#endif
