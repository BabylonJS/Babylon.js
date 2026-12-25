#if SCENE_MRT_COUNT > 0

#ifdef ALPHATEST
    float writeGeometryInfo = 1.0;
#else
    float writeGeometryInfo = finalColor.a > ALPHATESTVALUE ? 1.0 : 0.0;
#endif

#ifdef PREPASS_POSITION
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_POSITION_INDEX, vec4(vPositionW, writeGeometryInfo));
#endif

#ifdef PREPASS_OBJECT_ID
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_OBJECT_ID_INDEX, encodeObjectId(objectId) * writeGeometryInfo);
#endif
#ifdef PREPASS_MESH_BLEND_TAG
    meshBlendTagOutput = writeGeometryInfo > 0.0 ? uvec4(uint(meshBlendTag), 0u, 0u, 0u) : uvec4(0u);
#endif

#ifdef PREPASS_LOCAL_POSITION
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_LOCAL_POSITION_INDEX, vec4(vPosition, writeGeometryInfo));
#endif

#if defined(PREPASS_VELOCITY)
    vec2 a = (vCurrentPosition.xy / vCurrentPosition.w) * 0.5 + 0.5;
    vec2 b = (vPreviousPosition.xy / vPreviousPosition.w) * 0.5 + 0.5;

    vec2 velocity = abs(a - b);
    velocity = vec2(pow(velocity.x, 1.0 / 3.0), pow(velocity.y, 1.0 / 3.0)) * sign(a - b) * 0.5 + 0.5;

    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_VELOCITY_INDEX, vec4(velocity, 0.0, writeGeometryInfo));
#elif defined(PREPASS_VELOCITY_LINEAR)
    vec2 velocity = vec2(0.5) * ((vPreviousPosition.xy / vPreviousPosition.w) - (vCurrentPosition.xy / vCurrentPosition.w));

    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_VELOCITY_LINEAR_INDEX, vec4(velocity, 0.0, writeGeometryInfo));
#endif

#ifdef PREPASS_ALBEDO
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_ALBEDO_INDEX, vec4(base_color, writeGeometryInfo));
#endif

#ifdef PREPASS_ALBEDO_SQRT
    vec3 sqAlbedo = sqrt(base_color);
#endif

#ifdef PREPASS_IRRADIANCE
    vec3 irradiance = total_direct_diffuse;
    #ifndef UNLIT
        #ifdef REFLECTION
            irradiance += slab_diffuse_ibl;
        #endif
    #endif

    #ifdef SCATTERING
        float scatter_mask = min(subsurface_weight + transmission_weight, 1.0);
    #else
        float scatter_mask = 0.0;
    #endif

    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4(irradiance, writeGeometryInfo * scatter_mask));
#endif
#if defined(PREPASS_COLOR)
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_COLOR_INDEX, vec4(finalColor.rgb, finalColor.a));
#endif

#ifdef PREPASS_DEPTH
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_DEPTH_INDEX, vec4(vViewPos.z, 0.0, 0.0, writeGeometryInfo)); // Linear depth
#endif

#ifdef PREPASS_SCREENSPACE_DEPTH
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_SCREENSPACE_DEPTH_INDEX, vec4(gl_FragCoord.z, 0.0, 0.0, writeGeometryInfo));
#endif

#ifdef PREPASS_NORMALIZED_VIEW_DEPTH
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_NORMALIZED_VIEW_DEPTH_INDEX, vec4(vNormViewDepth, 0.0, 0.0, writeGeometryInfo));
#endif

#ifdef PREPASS_NORMAL
    #ifdef PREPASS_NORMAL_WORLDSPACE
        WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_NORMAL_INDEX, vec4(normalW, writeGeometryInfo));
    #else
        // with multiview, in the view of the eye of the fragment
        #ifdef MULTIVIEW
            WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_NORMAL_INDEX, vec4(normalize((sceneEyeData(view, viewR) * vec4(normalW, 0.0)).rgb), writeGeometryInfo));
        #else
            WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_NORMAL_INDEX, vec4(normalize((view * vec4(normalW, 0.0)).rgb), writeGeometryInfo));
        #endif
    #endif
#endif

#ifdef PREPASS_WORLD_NORMAL
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_WORLD_NORMAL_INDEX, vec4(normalW * 0.5 + 0.5, writeGeometryInfo)); // Normal
#endif

#ifdef PREPASS_ALBEDO_SQRT
    WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_ALBEDO_SQRT_INDEX, vec4(sqAlbedo, writeGeometryInfo)); // albedo, for pre and post scatter
#endif

#ifdef PREPASS_REFLECTIVITY
    #ifndef UNLIT
        vec4 prePassReflectivity = openpbrBaseReflectivity(
            baseDielectricReflectance
            , baseConductorReflectance
            , base_metalness
            , specular_roughness
            , specular_color
            , specular_weight
        #ifdef THIN_FILM
            , thinFilmRawDielectricF0
            , thinFilmRawConductorF0
            , thin_film_ior
            , thin_film_thickness
            , thin_film_weight
        #endif
        );
        WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_REFLECTIVITY_INDEX, prePassReflectivity * writeGeometryInfo);
    #else
        WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_REFLECTIVITY_INDEX, vec4( 0.0, 0.0, 0.0, 1.0 ) * writeGeometryInfo);
    #endif
#endif

#endif
