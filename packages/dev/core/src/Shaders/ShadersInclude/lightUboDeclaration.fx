#ifdef LIGHT{X}
	uniform Light{X}
	{
		vec4 vLightData;

		vec4 vLightDiffuse;
		vec4 vLightSpecular;
		#ifdef SPOTLIGHT{X}
			vec4 vLightDirection;
			vec4 vLightFalloff;
		#elif defined(POINTLIGHT{X})
			vec4 vLightFalloff;
		#elif defined(HEMILIGHT{X})
			vec3 vLightGround;
		#elif defined(CLUSTLIGHT{X})
			vec4 vSliceData;
			vec2 vSliceRanges[CLUSTLIGHT_SLICES];
		#endif
		#if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
			vec4 vLightWidth;
			vec4 vLightHeight;
		#endif
		vec4 shadowsInfo;
		vec2 depthValues;
	} light{X};
#ifdef IESLIGHTTEXTURE{X}
	uniform mat4 iesLightMatrix{X};
	uniform sampler2D iesLightTexture{X};
#endif
#ifdef RECTAREALIGHTEMISSIONTEXTURE{X}
	uniform sampler2D rectAreaLightEmissionTexture{X};
#endif
#ifdef PROJECTEDLIGHTTEXTURE{X}
	uniform mat4 textureProjectionMatrix{X};
	uniform sampler2D projectionLightTexture{X};
#endif
#ifdef CLUSTLIGHT{X}
	uniform sampler2D lightDataTexture{X};
	// Ensure the mask is sampled with high precision
	uniform highp sampler2D tileMaskTexture{X};
#endif
#ifdef SHADOW{X}
	#ifdef SHADOWCSM{X}
		uniform mat4 lightMatrix{X}[SHADOWCSMNUM_CASCADES{X}];
		uniform float viewFrustumZ{X}[SHADOWCSMNUM_CASCADES{X}];
        uniform float frustumLengths{X}[SHADOWCSMNUM_CASCADES{X}];
        uniform float cascadeBlendFactor{X};

		varying vec4 vPositionFromLight{X}[SHADOWCSMNUM_CASCADES{X}];
		varying float vDepthMetric{X}[SHADOWCSMNUM_CASCADES{X}];
		varying vec4 vPositionFromCamera{X};

		#if defined(SHADOWPCSS{X})
			uniform highp sampler2DArrayShadow shadowTexture{X};
			uniform highp sampler2DArray depthTexture{X};
            uniform vec2 lightSizeUVCorrection{X}[SHADOWCSMNUM_CASCADES{X}];
            uniform float depthCorrection{X}[SHADOWCSMNUM_CASCADES{X}];
            uniform float penumbraDarkness{X};
		#elif defined(SHADOWPCF{X})
			uniform highp sampler2DArrayShadow shadowTexture{X};
		#else
			uniform highp sampler2DArray shadowTexture{X};
		#endif

        #ifdef SHADOWCSMDEBUG{X}
            const vec3 vCascadeColorsMultiplier{X}[8] = vec3[8]
            (
                vec3 ( 1.5, 0.0, 0.0 ),
                vec3 ( 0.0, 1.5, 0.0 ),
                vec3 ( 0.0, 0.0, 5.5 ),
                vec3 ( 1.5, 0.0, 5.5 ),
                vec3 ( 1.5, 1.5, 0.0 ),
                vec3 ( 1.0, 1.0, 1.0 ),
                vec3 ( 0.0, 1.0, 5.5 ),
                vec3 ( 0.5, 3.5, 0.75 )
            );
            vec3 shadowDebug{X};
        #endif

        #ifdef SHADOWCSMUSESHADOWMAXZ{X}
            int index{X} = -1;
        #else
            int index{X} = SHADOWCSMNUM_CASCADES{X} - 1;
        #endif

        float diff{X} = 0.;
	#elif defined(SHADOWCUBE{X})
		uniform samplerCube shadowTexture{X};		
	#else
		varying vec4 vPositionFromLight{X};
		varying float vDepthMetric{X};

		#if defined(SHADOWPCSS{X})
				uniform highp sampler2DShadow shadowTexture{X};
				uniform highp sampler2D depthTexture{X};
		#elif defined(SHADOWPCF{X})
			uniform highp sampler2DShadow shadowTexture{X};
		#else
			uniform sampler2D shadowTexture{X};
		#endif
		uniform mat4 lightMatrix{X};
	#endif
#endif

#endif