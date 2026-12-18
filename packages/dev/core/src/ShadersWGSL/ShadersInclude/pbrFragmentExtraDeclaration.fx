// Input
varying vPositionW: vec3f;
#if defined(MULTIVIEW) && (defined(REFRACTED_BACKGROUND_EYE_LAYERS) || defined(SS_REFRACTIONMAP_EYE_LAYERS))
    // The coordinates of a world position in the view of the current eye, as given by the texture matrix of a render target texture
    // in projection mode: the view of each eye, in a layer of the texture, is rendered with the view-projection of that eye
    fn eyeLayerProjectionCoords(positionW: vec3f) -> vec3f {
        var clip: vec4f;
        if (fragmentInputs.vEyeLayer == 0u) {
            clip = scene.viewProjection * vec4f(positionW, 1.0);
        } else {
            clip = scene.viewProjectionR * vec4f(positionW, 1.0);
        }
        return vec3f(0.5 * (clip.x + clip.w), 0.5 * (clip.w - clip.y), clip.w);
    }
#endif

#if DEBUGMODE > 0
    varying vClipSpacePosition: vec4f;
#endif

#include<mainUVVaryingDeclaration>[1..7]

#ifdef NORMAL
    varying vNormalW: vec3f;
    #if defined(USESPHERICALFROMREFLECTIONMAP) && defined(USESPHERICALINVERTEX)
        varying vEnvironmentIrradiance: vec3f;
    #endif
#endif

#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
    varying vColor: vec4f;
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
    varying vViewDepth: f32;
#endif
