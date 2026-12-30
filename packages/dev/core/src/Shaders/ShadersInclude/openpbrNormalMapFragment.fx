vec2 uvOffset = vec2(0.0, 0.0);
#if defined(GEOMETRY_NORMAL) || defined(GEOMETRY_COAT_NORMAL) || defined(PARALLAX) || defined(DETAIL)
	#ifdef NORMALXYSCALE
		float normalScale = 1.0;
	#elif defined(GEOMETRY_NORMAL)
		float normalScale = vGeometryNormalInfos.y;
	#else
		float normalScale = 1.0;
	#endif

	#if defined(TANGENT) && defined(NORMAL)
		mat3 TBN = vTBN;
	#elif defined(GEOMETRY_NORMAL)
		// flip the uv for the backface
		vec2 TBNUV = gl_FrontFacing ? vGeometryNormalUV : -vGeometryNormalUV;
		mat3 TBN = cotangent_frame(normalW * normalScale, vPositionW, TBNUV, vTangentSpaceParams);
	#elif defined(GEOMETRY_COAT_NORMAL)
		// TODO - In the case that we're deriving the TBN using the UV mapping,
		// the base noraml and coat normal should really be generating two different TBNs.
		// So this code isn't correct if we have both normal maps and they have different UVs.
		vec2 TBNUV = gl_FrontFacing ? vGeometryCoatNormalUV : -vGeometryCoatNormalUV;
		mat3 TBN = cotangent_frame(normalW * normalScale, vPositionW, TBNUV, vTangentSpaceParams);
	#else
		// flip the uv for the backface
		vec2 TBNUV = gl_FrontFacing ? vDetailUV : -vDetailUV;
		mat3 TBN = cotangent_frame(normalW * normalScale, vPositionW, TBNUV, vec2(1., 1.));
	#endif
#elif defined(ANISOTROPIC) || defined(FUZZ)
	#if defined(TANGENT) && defined(NORMAL)
		mat3 TBN = vTBN;
	#else
		// flip the uv for the backface
		vec2 TBNUV = gl_FrontFacing ? vMainUV1 : -vMainUV1;
		mat3 TBN = cotangent_frame(normalW, vPositionW, TBNUV, vec2(1., 1.));
	#endif
#endif

#ifdef PARALLAX
	mat3 invTBN = transposeMat3(TBN);

	#ifdef PARALLAXOCCLUSION
		// TODO: Implement parallax occlusion scale
		// uvOffset = parallaxOcclusion(invTBN * -viewDirectionW, invTBN * normalW, vGeometryNormalUV, vGeometryNormalInfos.z);
	#else
		// uvOffset = parallaxOffset(invTBN * viewDirectionW, vGeometryNormalInfos.z);
	#endif
#endif

#ifdef DETAIL
	vec4 detailColor = texture2D(detailSampler, vDetailUV + uvOffset);
    vec2 detailNormalRG = detailColor.wy * 2.0 - 1.0;
    float detailNormalB = sqrt(1. - saturate(dot(detailNormalRG, detailNormalRG)));
    vec3 detailNormal = vec3(detailNormalRG, detailNormalB);
#endif

#ifdef GEOMETRY_COAT_NORMAL
	#ifdef GEOMETRY_COAT_NORMAL_TWOCHANNEL
		coatNormalW = perturbNormalBase(TBN, decodeTwoChannelNormal(TEXRD(geometryCoatNormalSampler, vGeometryCoatNormalUV + uvOffset).xy), vGeometryCoatNormalInfos.y);
	#else
		coatNormalW = perturbNormal(TBN, TEXRD(geometryCoatNormalSampler, vGeometryCoatNormalUV + uvOffset).xyz, vGeometryCoatNormalInfos.y);
	#endif
#endif

#ifdef EMISSION_COAT_NORMAL
	// vEmissionCoatNormalUV is the shared varying of the texture's UV set, so the texture matrix applies here.
	vec2 emissionCoatNormalUV = (emissionCoatNormalMatrix * vec4(vEmissionCoatNormalUV, 1.0, 0.0)).xy;
	// The emission coat normal has a frame of its own, so that sampling it or not leaves TBN, which the anisotropy and the
	// fuzz also use, as it is. Without vertex tangents, the frame comes from the texture's own UVs.
	#if defined(TANGENT) && defined(NORMAL)
		mat3 emissionCoatTBN = vTBN;
	#else
		mat3 emissionCoatTBN = cotangent_frame(normalW, vPositionW, gl_FrontFacing ? emissionCoatNormalUV : -emissionCoatNormalUV, vTangentSpaceParams);
	#endif
	emissionCoatNormalW = perturbNormal(emissionCoatTBN, TEXRD(emissionCoatNormalSampler, emissionCoatNormalUV + uvOffset).xyz, vEmissionCoatNormalInfos.y);
#endif

#ifdef GEOMETRY_NORMAL
	#ifdef OBJECTSPACE_NORMALMAP

		#define CUSTOM_FRAGMENT_BUMP_FRAGMENT

		normalW = normalize(TEXRD(geometryNormalSampler, vGeometryNormalUV).xyz  * 2.0 - 1.0);
		normalW = normalize(mat3(normalMatrix) * normalW);
	#elif !defined(DETAIL)
		#ifdef GEOMETRY_NORMAL_TWOCHANNEL
			normalW = perturbNormalBase(TBN, decodeTwoChannelNormal(TEXRD(geometryNormalSampler, vGeometryNormalUV + uvOffset).xy), vGeometryNormalInfos.y);
		#else
			normalW = perturbNormal(TBN, TEXRD(geometryNormalSampler, vGeometryNormalUV + uvOffset).xyz, vGeometryNormalInfos.y);
		#endif
    #else
        #ifdef GEOMETRY_NORMAL_TWOCHANNEL
            vec3 sampledNormal = decodeTwoChannelNormal(TEXRD(geometryNormalSampler, vGeometryNormalUV + uvOffset).xy);
        #else
            vec3 sampledNormal = TEXRD(geometryNormalSampler, vGeometryNormalUV + uvOffset).xyz * 2.0 - 1.0;
        #endif
        // Reference for normal blending: https://blog.selfshadow.com/publications/blending-in-detail/
        #if DETAIL_NORMALBLENDMETHOD == 0 // whiteout
            detailNormal.xy *= vDetailInfos.z;
            vec3 blendedNormal = normalize(vec3(sampledNormal.xy + detailNormal.xy, sampledNormal.z * detailNormal.z));
        #elif DETAIL_NORMALBLENDMETHOD == 1 // RNM
            detailNormal.xy *= vDetailInfos.z;
            sampledNormal += vec3(0.0, 0.0, 1.0);
            detailNormal *= vec3(-1.0, -1.0, 1.0);
            vec3 blendedNormal = sampledNormal * dot(sampledNormal, detailNormal) / sampledNormal.z - detailNormal;
        #endif
        normalW = perturbNormalBase(TBN, blendedNormal, vGeometryNormalInfos.y);
	#endif
#elif defined(DETAIL)
        detailNormal.xy *= vDetailInfos.z;
		normalW = perturbNormalBase(TBN, detailNormal, vDetailInfos.z);
#endif
