#ifdef MULTIVIEW
    // With multiview, both eyes render in one draw. The vertex stage writes the eye it renders (vertexInputs.viewIndex) first: it is also the
    // layer of the eye in the textures holding the view of each eye. The view data of that eye is selected from the scene UBO, which holds the
    // data of both eyes: each eye sees from its own position (view direction, reflections, refraction, parallax).
    flat varying vEyeLayer: u32;
    #define MULTIVIEW_EYE_LAYER

    // The position of the eye rendered, which each stage selects first thing in main
    var<private> multiviewEyePosition: vec3f;

    // The WGSL shader processor replaces an in-code define by searching its name in the code: the reads of the position below, in these
    // shaders and their includes, read the position of the eye rendered. The w of the position, the same for both eyes, is read as is.
    #define scene.vEyePosition.xyz multiviewEyePosition
#endif
