// Input
varying vec3 vPositionW;
#if defined(MULTIVIEW) && (defined(REFRACTED_BACKGROUND_EYE_LAYERS) || defined(SS_REFRACTIONMAP_EYE_LAYERS))
    varying float vEyeLayer;

    // The coordinates of a world position in the view of the current eye, as given by the texture matrix of a render target texture
    // in projection mode: the view of each eye, in a layer of the texture, is rendered with the view-projection of that eye
    vec3 eyeLayerProjectionCoords(vec3 positionW) {
        vec4 clip = (vEyeLayer < 0.5 ? viewProjection : viewProjectionR) * vec4(positionW, 1.0);
        return vec3(0.5 * (clip.x + clip.w), 0.5 * (clip.w - clip.y), clip.w);
    }
#endif

#if DEBUGMODE > 0
    varying vec4 vClipSpacePosition;
#endif

#include<mainUVVaryingDeclaration>[1..7]

#ifdef NORMAL
    varying vec3 vNormalW;
    #if defined(USESPHERICALFROMREFLECTIONMAP) && defined(USESPHERICALINVERTEX)
        varying vec3 vEnvironmentIrradiance;
    #endif
#endif

#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
    varying vec4 vColor;
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
    varying float vViewDepth;
#endif
