#ifdef SAMPLE_LOD
#extension GL_EXT_shader_texture_lod : enable
#endif

precision highp float;

#ifndef USE_EXACT_SRGB_CONVERSIONS
#define USE_EXACT_SRGB_CONVERSIONS
#endif
#include<helperFunctions>

varying vec2 vUV;
uniform sampler2D textureSampler;
uniform float lod;
uniform vec2 texSize;
uniform int gamma; // 0: display gamma, 1: preserve channels, 2: restore hardware sRGB.
void main(void)
{
#if defined(WEBGL2) || defined(WEBGPU) || defined(NATIVE)
    ivec2 textureDimensions = textureSize(textureSampler, 0);
    gl_FragColor = texelFetch(textureSampler, ivec2(vUV * vec2(textureDimensions)), int(lod));
#elif defined(SAMPLE_LOD)
    gl_FragColor = texture2DLodEXT(textureSampler, vUV, lod);
#else
    // WebGL 1 has no texelFetch: the base level is sampled without filtering, at the texel each pixel falls on.
    gl_FragColor = texture2D(textureSampler, vUV);
#endif
    if (gamma == 0) {
        gl_FragColor.rgb = pow(gl_FragColor.rgb, vec3(GammaEncodePowerApprox));
    } else if (gamma == 2) {
        gl_FragColor.rgb = toGammaSpaceExact(gl_FragColor.rgb);
    }
}
