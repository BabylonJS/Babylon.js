float reflectanceF0 = reflectivityOut.reflectanceF0;
vec3 specularEnvironmentR0 = reflectivityOut.colorReflectanceF0;
vec3 specularEnvironmentR90 = reflectivityOut.colorReflectanceF90;
#if CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR
    // The dielectric and F82 metal lobes each take their own F0, not the F0 blended by metalness: the lobes are mixed afterwards.
    // Like specularEnvironmentR0, both go through iridescence and the clear coat F0 remapping.
    vec3 dielectricEnvironmentR0 = reflectivityOut.dielectricColorF0;
    vec3 conductorEnvironmentR0 = reflectivityOut.conductorColorF0;
    // The conductor F90 holds the F82 edge tint, which is not a reflectance: at grazing angles metals reflect everything.
    specularEnvironmentR90 = mix(reflectivityOut.dielectricColorF90, vec3(1.0), reflectivityOut.metallic);
#endif

// Back Compat
#ifdef ALPHAFRESNEL
    float reflectance90 = fresnelGrazingReflectance(reflectanceF0);
    specularEnvironmentR90 = specularEnvironmentR90 * reflectance90;
#endif
