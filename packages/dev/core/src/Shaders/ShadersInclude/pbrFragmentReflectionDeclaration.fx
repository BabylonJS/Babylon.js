// Reflection
#ifdef REFLECTION
    #ifdef REFLECTIONMAP_3D
        #define sampleReflection(s, c) textureCube(s, c)

        uniform samplerCube reflectionSampler;

        #ifdef LODBASEDMICROSFURACE
            #define sampleReflectionLod(s, c, l) textureCubeLodEXT(s, c, l)
        #else
            uniform samplerCube reflectionSamplerLow;
            uniform samplerCube reflectionSamplerHigh;
        #endif

        #ifdef USEIRRADIANCEMAP
            uniform samplerCube irradianceSampler;
        #endif
    #elif defined(MULTIVIEW) && defined(REFLECTIONMAP_EYE_LAYERS)
        // the view of each eye in a layer (a mirror), rendered with the view-projection of that eye (see computeReflectionCoords)
        #ifdef REFLECTIONMAP_EYE_LAYERS_HIGHP
            #define reflectionSamplerType highp sampler2DArray
        #else
            #define reflectionSamplerType mediump sampler2DArray
        #endif
        #define sampleReflection(s, c) texture(s, vec3(c, vEyeLayer))
        #define sampleReflectionLod(s, c, l) textureLod(s, vec3(c, vEyeLayer), l)

        uniform reflectionSamplerType reflectionSampler;
    #else
        #define sampleReflection(s, c) texture2D(s, c)

        uniform sampler2D reflectionSampler;

        #ifdef LODBASEDMICROSFURACE
            #define sampleReflectionLod(s, c, l) texture2DLodEXT(s, c, l)
        #else
            uniform sampler2D reflectionSamplerLow;
            uniform sampler2D reflectionSamplerHigh;
        #endif

        #ifdef USEIRRADIANCEMAP
            uniform sampler2D irradianceSampler;
        #endif
    #endif

    #ifdef REFLECTIONMAP_SKYBOX
        varying vec3 vPositionUVW;
    #else
        #if defined(REFLECTIONMAP_EQUIRECTANGULAR_FIXED) || defined(REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED)
            varying vec3 vDirectionW;
        #endif
    #endif
#endif