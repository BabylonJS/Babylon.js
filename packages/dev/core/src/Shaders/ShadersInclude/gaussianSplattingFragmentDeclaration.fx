vec4 gaussianColor(vec4 inColor)
{
    float A = -dot(vPosition, vPosition);
    if (A < -4.0) discard;
    float B = min(1.0, exp(A) * inColor.a);

#include<logDepthFragment>

    vec3 color = inColor.rgb;

#ifdef FOG
    #include<fogFragment>
#endif

    return vec4(color, B);
}
