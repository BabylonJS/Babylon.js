// Samplers
varying vec2 vUV;
#ifdef MULTIVIEW
varying float vEyeLayer;
#endif
uniform sampler2D textureSampler;
#ifdef EMISSIVE
    uniform sampler2D textureSampler2;
#endif
#ifdef MULTIVIEW
    uniform sampler2D textureSamplerR;
    #ifdef EMISSIVE
        uniform sampler2D textureSampler2R;
    #endif
#endif

// Offset
uniform float offset;


#define CUSTOM_FRAGMENT_DEFINITIONS

void main(void) {

#define CUSTOM_FRAGMENT_MAIN_BEGIN

    #ifdef MULTIVIEW
        vec4 baseColor = vEyeLayer < 0.5 ? texture2D(textureSampler, vUV) : texture2D(textureSamplerR, vUV);
    #else
        vec4 baseColor = texture2D(textureSampler, vUV);
    #endif

    #ifdef EMISSIVE
        #ifdef MULTIVIEW
            baseColor += vEyeLayer < 0.5 ? texture2D(textureSampler2, vUV) : texture2D(textureSampler2R, vUV);
        #else
            baseColor += texture2D(textureSampler2, vUV);
        #endif
        baseColor *= offset;
    #else
        baseColor.a = abs(offset - baseColor.a);

        #ifdef STROKE
            float alpha = smoothstep(.0, .1, baseColor.a);
            baseColor.a = alpha;
            baseColor.rgb = baseColor.rgb * alpha;
        #endif
    #endif

    #if LDR
        baseColor = clamp(baseColor, 0., 1.0);
    #endif

    gl_FragColor = baseColor;

#define CUSTOM_FRAGMENT_MAIN_END
}