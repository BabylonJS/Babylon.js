// The reflectivity of the OpenPBR base specular lobe, as the prepass writes it for screen-space reflections: like
// PBRMaterial, its F0 color in rgb and its glossiness (1 - roughness) in alpha.
// The dielectric and metal F0, both scaled by the specular weight, blend by the metalness. In the OpenPBR conductor model,
// conductorReflectance returns the unweighted F82 parameters and each lighting path scales the metal Fresnel by the
// specular weight, so the metal F0 is weighted here the same way. With a thin film, the film's F0 at normal incidence
// (from evalIridescence, computed once for the environment lighting too) is desaturated for normal incidence and blended
// in as the lighting does it.
#define pbr_inline
vec4 openpbrBaseReflectivity(
    in ReflectanceParams dielectric
    , in ReflectanceParams conductor
    , in float metalness
    , in float roughness
    , in vec3 specularColor
    , in float specularWeight
#ifdef THIN_FILM
    , in vec3 thinFilmRawDielectricF0
    , in vec3 thinFilmRawConductorF0
    , in float thinFilmIor
    , in float thinFilmThickness
    , in float thinFilmWeight
#endif
)
{
    vec3 dielectricF0 = dielectric.coloredF0;
    vec3 conductorF0 = conductor.coloredF0;
    #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
        conductorF0 *= specularWeight;
    #endif
    #ifdef THIN_FILM
        float thinFilmDesaturation = (thinFilmIor - 1.0) * sqrt(thinFilmThickness * 0.001);
        float thinFilmIorScale = clamp(2.0 * abs(thinFilmIor - 1.0), 0.0, 1.0);
        vec3 thinFilmDielectricF0 = mix(thinFilmRawDielectricF0, vec3(dot(thinFilmRawDielectricF0, vec3(0.3333))), thinFilmDesaturation);
        dielectricF0 = mix(dielectricF0, thinFilmDielectricF0 * specularColor, thinFilmWeight * thinFilmIorScale);
        vec3 thinFilmConductorF0 = mix(thinFilmRawConductorF0, vec3(dot(thinFilmRawConductorF0, vec3(0.3333))), thinFilmDesaturation);
        conductorF0 = mix(conductorF0, specularWeight * thinFilmConductorF0, thinFilmWeight * thinFilmIorScale);
    #endif
    return vec4(mix(dielectricF0, conductorF0, metalness), 1.0 - roughness);
}
