
#define pbr_inline
fn conductorReflectance(baseColor: vec3f, specularColor: vec3f) -> ReflectanceParams
{
    var outParams: ReflectanceParams;

    #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
        // F82 parameters. OpenPBR scales the resulting Fresnel by specular_weight, so the weight
        // is applied to the evaluated Fresnel by each lighting path rather than to F0 and the tint.
        outParams.coloredF0 = baseColor;
        outParams.coloredF90 = specularColor;
    #else
        outParams.coloredF0 = baseColor;
        outParams.coloredF90 = vec3f(1.0f);
    #endif
    outParams.F0 = 1.0f;
    outParams.F90 = 1.0f;
    return outParams;
}