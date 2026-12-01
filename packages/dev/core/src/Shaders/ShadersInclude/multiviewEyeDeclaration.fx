#ifdef MULTIVIEW
    // With multiview, both eyes render in one draw. The vertex stage writes the eye it renders (gl_ViewID_OVR) first: it is also the layer of
    // the eye in the textures holding the view of each eye. The view data of that eye is selected from the scene UBO, which holds the data of
    // both eyes: each eye sees from its own position (view direction, reflections, refraction, parallax).
    flat varying float vEyeLayer;
    #define MULTIVIEW_EYE_LAYER

    #define sceneEyeData(left, right) (vEyeLayer < 0.5 ? (left) : (right))
    #define vEyePosition sceneEyeData(vEyePosition, vEyePositionR)
#endif
