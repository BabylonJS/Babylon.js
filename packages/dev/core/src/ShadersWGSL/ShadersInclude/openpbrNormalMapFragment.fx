var uvOffset: vec2f =  vec2f(0.0, 0.0);

#if defined(GEOMETRY_NORMAL) || defined(GEOMETRY_COAT_NORMAL) || defined(PARALLAX) || defined(DETAIL)
	#ifdef NORMALXYSCALE
		var normalScale: f32 = 1.0;
	#elif defined(GEOMETRY_NORMAL)
		var normalScale: f32 = uniforms.vGeometryNormalInfos.y;
	#else
		var normalScale: f32 = 1.0;
	#endif

	#if defined(TANGENT) && defined(NORMAL)
		var TBN: mat3x3f = mat3x3<f32>(input.vTBN0, input.vTBN1, input.vTBN2);	
	#elif defined(GEOMETRY_NORMAL)
		// flip the uv for the backface
		var TBNUV: vec2f = select(-fragmentInputs.vGeometryNormalUV, fragmentInputs.vGeometryNormalUV, fragmentInputs.frontFacing);
		var TBN: mat3x3f = cotangent_frame(normalW * normalScale, input.vPositionW, TBNUV, uniforms.vTangentSpaceParams);
	#elif defined(GEOMETRY_COAT_NORMAL)
		// TODO - In the case that we're deriving the TBN using the UV mapping,
		// the base noraml and coat normal should really be generating two different TBNs.
		// So this code isn't correct if we have both normal maps and they have different UVs.
		var TBNUV: vec2f = select(-fragmentInputs.vGeometryCoatNormalUV, fragmentInputs.vGeometryCoatNormalUV, fragmentInputs.frontFacing);
		var TBN: mat3x3f = cotangent_frame(normalW * normalScale, input.vPositionW, TBNUV, uniforms.vTangentSpaceParams);
	#else
		// flip the uv for the backface
		var TBNUV: vec2f = select(-fragmentInputs.vDetailUV, fragmentInputs.vDetailUV, fragmentInputs.frontFacing);
		var TBN: mat3x3f = cotangent_frame(normalW * normalScale, input.vPositionW, TBNUV,  vec2f(1., 1.));
	#endif
#elif defined(ANISOTROPIC) || defined(FUZZ)
	#if defined(TANGENT) && defined(NORMAL)
		var TBN: mat3x3f = mat3x3<f32>(input.vTBN0, input.vTBN1, input.vTBN2);
	#else
		// flip the uv for the backface
		var TBNUV: vec2f = select( -fragmentInputs.vMainUV1, fragmentInputs.vMainUV1, fragmentInputs.frontFacing);
		var TBN: mat3x3f = cotangent_frame(normalW, input.vPositionW, TBNUV,  vec2f(1., 1.));
	#endif
#endif

#ifdef PARALLAX
	var invTBN: mat3x3f = transposeMat3(TBN);

	#ifdef PARALLAXOCCLUSION
		// TODO: Implement parallax occlusion scale
		// uvOffset = parallaxOcclusion(invTBN * -viewDirectionW, invTBN * normalW, fragmentInputs.vGeometryNormalUV, uniforms.vGeometryNormalInfos.z);
	#else
		// uvOffset = parallaxOffset(invTBN * viewDirectionW, uniforms.vGeometryNormalInfos.z);
	#endif
#endif

#ifdef DETAIL
	var detailColor: vec4f = textureSample(detailSampler, detailSamplerSampler, fragmentInputs.vDetailUV + uvOffset);
    var detailNormalRG: vec2f = detailColor.wy * 2.0 - 1.0;
    var detailNormalB: f32 = sqrt(1. - saturate(dot(detailNormalRG, detailNormalRG)));
    var detailNormal: vec3f =  vec3f(detailNormalRG, detailNormalB);
#endif

#ifdef GEOMETRY_COAT_NORMAL
	#ifdef GEOMETRY_COAT_NORMAL_TWOCHANNEL
		coatNormalW = perturbNormalBase(TBN, decodeTwoChannelNormal(TEXRD(geometryCoatNormalSampler, geometryCoatNormalSamplerSampler, fragmentInputs.vGeometryCoatNormalUV + uvOffset).xy), uniforms.vGeometryCoatNormalInfos.y);
	#else
		coatNormalW = perturbNormal(TBN, TEXRD(geometryCoatNormalSampler, geometryCoatNormalSamplerSampler, fragmentInputs.vGeometryCoatNormalUV + uvOffset).xyz, uniforms.vGeometryCoatNormalInfos.y);
	#endif
#endif

#ifdef EMISSION_COAT_NORMAL
	// vEmissionCoatNormalUV is the shared varying of the texture's UV set, so the texture matrix applies here.
	let emissionCoatNormalUV: vec2f = (uniforms.emissionCoatNormalMatrix * vec4f(fragmentInputs.vEmissionCoatNormalUV, 1.0, 0.0)).xy;
	// The emission coat normal has a frame of its own, so that sampling it or not leaves TBN, which the anisotropy and the
	// fuzz also use, as it is. Without vertex tangents, the frame comes from the texture's own UVs.
	#if defined(TANGENT) && defined(NORMAL)
		var emissionCoatTBN: mat3x3f = mat3x3<f32>(input.vTBN0, input.vTBN1, input.vTBN2);
	#else
		var emissionCoatTBN: mat3x3f = cotangent_frame(normalW, input.vPositionW, select(-emissionCoatNormalUV, emissionCoatNormalUV, fragmentInputs.frontFacing), uniforms.vTangentSpaceParams);
	#endif
	emissionCoatNormalW = perturbNormal(emissionCoatTBN, TEXRD(emissionCoatNormalSampler, emissionCoatNormalSamplerSampler, emissionCoatNormalUV + uvOffset).xyz, uniforms.vEmissionCoatNormalInfos.y);
#endif

#ifdef GEOMETRY_NORMAL
	#ifdef OBJECTSPACE_NORMALMAP

		#define CUSTOM_FRAGMENT_BUMP_FRAGMENT

		normalW = normalize(TEXRD(geometryNormalSampler, geometryNormalSamplerSampler, fragmentInputs.vGeometryNormalUV).xyz  * 2.0 - 1.0);
		normalW = normalize(mat3x3f(uniforms.normalMatrix[0].xyz, uniforms.normalMatrix[1].xyz, uniforms.normalMatrix[2].xyz) * normalW);
	#elif !defined(DETAIL)
		#ifdef GEOMETRY_NORMAL_TWOCHANNEL
			normalW = perturbNormalBase(TBN, decodeTwoChannelNormal(TEXRD(geometryNormalSampler, geometryNormalSamplerSampler, fragmentInputs.vGeometryNormalUV + uvOffset).xy), uniforms.vGeometryNormalInfos.y);
		#else
			normalW = perturbNormal(TBN, TEXRD(geometryNormalSampler, geometryNormalSamplerSampler, fragmentInputs.vGeometryNormalUV + uvOffset).xyz, uniforms.vGeometryNormalInfos.y);
		#endif
    #else
        #ifdef GEOMETRY_NORMAL_TWOCHANNEL
            var sampledNormal: vec3f = decodeTwoChannelNormal(TEXRD(geometryNormalSampler, geometryNormalSamplerSampler, fragmentInputs.vGeometryNormalUV + uvOffset).xy);
        #else
            var sampledNormal: vec3f = TEXRD(geometryNormalSampler, geometryNormalSamplerSampler, fragmentInputs.vGeometryNormalUV + uvOffset).xyz * 2.0 - 1.0;
        #endif
        // Reference for normal blending: https://blog.selfshadow.com/publications/blending-in-detail/
        #if DETAIL_NORMALBLENDMETHOD == 0 // whiteout
            detailNormal = vec3f(detailNormal.xy * uniforms.vDetailInfos.z, detailNormal.z);
            var blendedNormal: vec3f = normalize( vec3f(sampledNormal.xy + detailNormal.xy, sampledNormal.z * detailNormal.z));
        #elif DETAIL_NORMALBLENDMETHOD == 1 // RNM
            detailNormal = vec3f(detailNormal.xy * uniforms.vDetailInfos.z, detailNormal.z);
            sampledNormal +=  vec3f(0.0, 0.0, 1.0);
            detailNormal *=  vec3f(-1.0, -1.0, 1.0);
            var blendedNormal: vec3f = sampledNormal * dot(sampledNormal, detailNormal) / sampledNormal.z - detailNormal;
        #endif
        normalW = perturbNormalBase(TBN, blendedNormal, uniforms.vGeometryNormalInfos.y);
	#endif
#elif defined(DETAIL)
        detailNormal = vec3f(detailNormal.xy * uniforms.vDetailInfos.z, detailNormal.z);
		normalW = perturbNormalBase(TBN, detailNormal, uniforms.vDetailInfos.z);
#endif
