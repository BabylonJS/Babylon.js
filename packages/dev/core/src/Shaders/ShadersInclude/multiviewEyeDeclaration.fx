#ifdef MULTIVIEW
    // With multiview, both eyes render in one draw. The vertex stage writes the eye it renders (gl_ViewID_OVR) first: it is also the layer of
    // the eye in the textures holding the view of each eye. The view data of that eye is selected from the scene UBO, which holds the data of
    // both eyes: each eye sees from its own position (view direction, reflections, refraction, parallax).
    flat varying float vEyeLayer;
    #define MULTIVIEW_EYE_LAYER

    #define sceneEyeData(left, right) (vEyeLayer < 0.5 ? (left) : (right))
    #define vEyePosition sceneEyeData(vEyePosition, vEyePositionR)
    #define sceneEyeView sceneEyeData(view, viewR)
    #define SCENE_EYE_DATA

    // The coordinates of a world position in the view of the current eye, as given by the texture matrix of a render target texture
    // in projection mode: the view of each eye, in a layer of the texture, is rendered with the view-projection of that eye
    vec3 eyeLayerProjectionCoords(vec3 positionW) {
        vec4 clip = (vEyeLayer < 0.5 ? viewProjection : viewProjectionR) * vec4(positionW, 1.0);
        return vec3(0.5 * (clip.x + clip.w), 0.5 * (clip.w - clip.y), clip.w);
    }
#endif
