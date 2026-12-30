#ifdef OUTLINELAYER_COLORS
#ifdef INSTANCES
flat varying float vSelectionNumber;
flat varying float vSelectionColorIndex;
#else
varying float vSelectionNumber;
varying float vSelectionColorIndex;
#endif
#elif defined(INSTANCES) && !defined(THIN_INSTANCES)
flat varying float vSelectionId;
#else
uniform float selectionId;
#endif

#ifdef STORE_CAMERASPACE_Z
varying float vViewPosZ;
#else
varying float vDepthMetric;
#endif

#ifdef ALPHATEST
varying vec2 vUV;
uniform sampler2D diffuseSampler;
uniform float alphaCutOff;
uniform float alphaTestFactor;
#endif

#include<clipPlaneFragmentDeclaration>

#define CUSTOM_FRAGMENT_DEFINITIONS

void main(void) {

#define CUSTOM_FRAGMENT_MAIN_BEGIN

#include<clipPlaneFragment>

#ifdef ALPHATEST
    if (texture2D(diffuseSampler, vUV).a * alphaTestFactor < alphaCutOff)
        discard;
#endif

#ifdef OUTLINELAYER_COLORS
    // The selection number, and the color index in the blue channel as colorIndex / (OUTLINELAYER_MAX_COLORS - 1)
    float id = floor(vSelectionNumber + 0.5);
    float color = floor(vSelectionColorIndex + 0.5) / float(OUTLINELAYER_MAX_COLORS - 1);
#else
#if defined(INSTANCES) && !defined(THIN_INSTANCES)
    float id = vSelectionId;
#else
    float id = selectionId;
#endif
    float color = 0.0;
#endif

#ifdef STORE_CAMERASPACE_Z
    gl_FragColor = vec4(id, vViewPosZ, color, 1.0);
#else
    gl_FragColor = vec4(id, vDepthMetric, color, 1.0);
#endif

#define CUSTOM_FRAGMENT_MAIN_END
}
