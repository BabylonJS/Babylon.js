// The reflectivity of the OpenPBR base specular lobe, as the prepass writes it for screen-space reflections: like
// PBRMaterial, its F0 color in rgb and its glossiness (1 - roughness) in alpha.
// The dielectric and metal F0, both scaled by the specular weight, blend by the metalness. With a thin film, the film's
// F0 at normal incidence is blended in as the lighting does it.
#define pbr_inline
fn openpbrBaseReflectivity(
    dielectric: ReflectanceParams
    , conductor: ReflectanceParams
    , metalness: f32
    , roughness: f32
    , specularColor: vec3f
    , specularWeight: f32
#ifdef THIN_FILM
    , thinFilmOutsideIor: f32
    , thinFilmIor: f32
    , thinFilmThickness: f32
    , thinFilmWeight: f32
#endif
) -> vec4f
{
    var dielectricF0: vec3f = dielectric.coloredF0;
    var conductorF0: vec3f = conductor.coloredF0;
    #ifdef THIN_FILM
        let thinFilmDesaturation: f32 = (thinFilmIor - 1.0f) * sqrt(thinFilmThickness * 0.001f);
        let thinFilmIorScale: f32 = clamp(2.0f * abs(thinFilmIor - 1.0f), 0.0f, 1.0f);
        var thinFilmDielectricF0: vec3f = evalIridescence(thinFilmOutsideIor, thinFilmIor, 1.0f, thinFilmThickness, vec3f(dielectric.F0));
        thinFilmDielectricF0 = mix(thinFilmDielectricF0, vec3f(dot(thinFilmDielectricF0, vec3f(0.3333f))), thinFilmDesaturation);
        dielectricF0 = mix(dielectricF0, thinFilmDielectricF0 * specularColor, thinFilmWeight * thinFilmIorScale);
        var thinFilmConductorF0: vec3f = evalIridescence(thinFilmOutsideIor, thinFilmIor, 1.0f, thinFilmThickness, conductor.coloredF0);
        thinFilmConductorF0 = mix(thinFilmConductorF0, vec3f(dot(thinFilmConductorF0, vec3f(0.3333f))), thinFilmDesaturation);
        conductorF0 = mix(conductorF0, specularWeight * thinFilmConductorF0, thinFilmWeight * thinFilmIorScale);
    #endif
    return vec4f(mix(dielectricF0, conductorF0, metalness), 1.0f - roughness);
}
