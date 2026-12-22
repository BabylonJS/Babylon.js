
#define pbr_inline
ReflectanceParams conductorReflectance(in vec3 baseColor, in vec3 specularColor)
{
    ReflectanceParams outParams;

    #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
        // F82 parameters. OpenPBR scales the resulting Fresnel by specular_weight, so the weight
        // is applied to the evaluated Fresnel by each lighting path rather than to F0 and the tint.
        outParams.coloredF0 = baseColor;
        outParams.coloredF90 = specularColor;
    #else
        outParams.coloredF0 = baseColor;
        outParams.coloredF90 = vec3(1.0);
    #endif
    outParams.F0 = 1.0;
    outParams.F90 = 1.0;
    return outParams;
}