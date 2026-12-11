// The reflectivity of the OpenPBR base specular lobe, as the prepass writes it for screen-space reflections: like
// PBRMaterial, its F0 color in rgb and its glossiness (1 - roughness) in alpha.
// The dielectric and metal F0, both scaled by the specular weight, blend by the metalness. With a thin film, the film's
// F0 at normal incidence is blended in as the lighting does it.
#define pbr_inline
vec4 openpbrBaseReflectivity(
    in ReflectanceParams dielectric
    , in ReflectanceParams conductor
    , in float metalness
    , in float roughness
    , in vec3 specularColor
    , in float specularWeight
#ifdef THIN_FILM
    , in float thinFilmOutsideIor
    , in float thinFilmIor
    , in float thinFilmThickness
    , in float thinFilmWeight
#endif
)
{
    vec3 dielectricF0 = dielectric.coloredF0;
    vec3 conductorF0 = conductor.coloredF0;
    #ifdef THIN_FILM
        float thinFilmDesaturation = (thinFilmIor - 1.0) * sqrt(thinFilmThickness * 0.001);
        float thinFilmIorScale = clamp(2.0 * abs(thinFilmIor - 1.0), 0.0, 1.0);
        vec3 thinFilmDielectricF0 = evalIridescence(thinFilmOutsideIor, thinFilmIor, 1.0, thinFilmThickness, vec3(dielectric.F0));
        thinFilmDielectricF0 = mix(thinFilmDielectricF0, vec3(dot(thinFilmDielectricF0, vec3(0.3333))), thinFilmDesaturation);
        dielectricF0 = mix(dielectricF0, thinFilmDielectricF0 * specularColor, thinFilmWeight * thinFilmIorScale);
        vec3 thinFilmConductorF0 = evalIridescence(thinFilmOutsideIor, thinFilmIor, 1.0, thinFilmThickness, conductor.coloredF0);
        thinFilmConductorF0 = mix(thinFilmConductorF0, vec3(dot(thinFilmConductorF0, vec3(0.3333))), thinFilmDesaturation);
        conductorF0 = mix(conductorF0, specularWeight * thinFilmConductorF0, thinFilmWeight * thinFilmIorScale);
    #endif
    return vec4(mix(dielectricF0, conductorF0, metalness), 1.0 - roughness);
}
