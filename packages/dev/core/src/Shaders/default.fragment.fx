#define CUSTOM_FRAGMENT_EXTENSION

#include<__decl__defaultFragment>
#include<multiviewEyeDeclaration>

#if defined(BUMP) || !defined(NORMAL)
#extension GL_OES_standard_derivatives : enable
#endif

#ifdef IESLIGHTTEXTURELOD
#extension GL_EXT_shader_texture_lod : enable
#endif

#include<prePassDeclaration>[SCENE_MRT_COUNT]
#include<oitDeclaration>

#define CUSTOM_FRAGMENT_BEGIN

#ifdef LOGARITHMICDEPTH
#extension GL_EXT_frag_depth : enable
#endif

// Input
varying vec3 vPositionW;

#ifdef NORMAL
varying vec3 vNormalW;
#endif

#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
varying vec4 vColor;
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
varying float vViewDepth;
#endif

#include<mainUVVaryingDeclaration>[1..7]

// Helper functions
#include<helperFunctions>

// Lights
#include<__decl__lightFragment>[0..maxSimultaneousLights]

#include<lightsFragmentFunctions>
#include<shadowsFragmentFunctions>

// Samplers
#include<samplerFragmentDeclaration>(_DEFINENAME_,DIFFUSE,_VARYINGNAME_,Diffuse,_SAMPLERNAME_,diffuse)
#include<samplerFragmentDeclaration>(_DEFINENAME_,AMBIENT,_VARYINGNAME_,Ambient,_SAMPLERNAME_,ambient)
#include<samplerFragmentDeclaration>(_DEFINENAME_,OPACITY,_VARYINGNAME_,Opacity,_SAMPLERNAME_,opacity)
#include<samplerFragmentDeclaration>(_DEFINENAME_,EMISSIVE,_VARYINGNAME_,Emissive,_SAMPLERNAME_,emissive)
#include<samplerFragmentDeclaration>(_DEFINENAME_,LIGHTMAP,_VARYINGNAME_,Lightmap,_SAMPLERNAME_,lightmap)
#include<samplerFragmentDeclaration>(_DEFINENAME_,DECAL,_VARYINGNAME_,Decal,_SAMPLERNAME_,decal)

#ifdef REFRACTION

#ifdef REFRACTIONMAP_3D
uniform samplerCube refractionCubeSampler;
#elif defined(MULTIVIEW) && defined(REFRACTIONMAP_EYE_LAYERS)
// the view of each eye in a layer, rendered with the view-projection of that eye (see eyeLayerProjectionCoords)
#ifdef REFRACTIONMAP_EYE_LAYERS_HIGHP
#define refraction2DSamplerType highp sampler2DArray
#else
#define refraction2DSamplerType mediump sampler2DArray
#endif
uniform refraction2DSamplerType refraction2DSampler;
#else
uniform sampler2D refraction2DSampler;
#endif

#endif

#if defined(SPECULARTERM)
    #include<samplerFragmentDeclaration>(_DEFINENAME_,SPECULAR,_VARYINGNAME_,Specular,_SAMPLERNAME_,specular)
#endif

// Fresnel
#include<fresnelFunction>

// Reflection
#ifdef REFLECTION
#ifdef REFLECTIONMAP_3D
uniform samplerCube reflectionCubeSampler;
#elif defined(MULTIVIEW) && defined(REFLECTIONMAP_EYE_LAYERS)
// the view of each eye in a layer (a mirror), rendered with the view-projection of that eye (see computeReflectionCoords)
#ifdef REFLECTIONMAP_EYE_LAYERS_HIGHP
#define reflection2DSamplerType highp sampler2DArray
#else
#define reflection2DSamplerType mediump sampler2DArray
#endif
uniform reflection2DSamplerType reflection2DSampler;
#else
uniform sampler2D reflection2DSampler;
#endif

#ifdef REFLECTIONMAP_SKYBOX
varying vec3 vPositionUVW;
#else
#if defined(REFLECTIONMAP_EQUIRECTANGULAR_FIXED) || defined(REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED)
varying vec3 vDirectionW;
#endif

#endif

#include<reflectionFunction>

#endif

#include<imageProcessingDeclaration>

#include<imageProcessingFunctions>

#include<textureRepetitionFunctions>
#include<bumpFragmentMainFunctions>
#include<bumpFragmentFunctions>
#include<clipPlaneFragmentDeclaration>
#include<logDepthDeclaration>
#include<fogFragmentDeclaration>

#define CUSTOM_FRAGMENT_DEFINITIONS

void main(void) {

#define CUSTOM_FRAGMENT_MAIN_BEGIN

#include<clipPlaneFragment>



	vec3 viewDirectionW = normalize(vEyePosition.xyz - vPositionW);

	// Base color
	vec4 baseColor = vec4(1., 1., 1., 1.);
	vec3 diffuseColor = vDiffuseColor.rgb;



	// Alpha
	float alpha = vDiffuseColor.a;

	// Bump
#ifdef NORMAL
	vec3 normalW = normalize(vNormalW);
#else
	vec3 normalW = normalize(cross(dFdx(vPositionW), dFdy(vPositionW))) * vEyePosition.w;
#endif

#include<bumpFragment>

#ifdef TWOSIDEDLIGHTING
	normalW = gl_FrontFacing ? normalW : -normalW;
#endif

#ifdef DIFFUSE
	baseColor = TEXRD(diffuseSampler, vDiffuseUV + uvOffset);

	#if defined(ALPHATEST) && !defined(ALPHATEST_AFTERALLALPHACOMPUTATIONS)
		if (baseColor.a < alphaCutOff)
			discard;
	#endif

	#ifdef ALPHAFROMDIFFUSE
		alpha *= baseColor.a;
	#endif

	#define CUSTOM_FRAGMENT_UPDATE_ALPHA

	baseColor.rgb *= vDiffuseInfos.y;
#endif

#if defined(DECAL) && !defined(DECAL_AFTER_DETAIL)
	vec4 decalColor = texture2D(decalSampler, vDecalUV + uvOffset);
	#include<decalFragment>(surfaceAlbedo, baseColor, GAMMADECAL, _GAMMADECAL_NOTUSED_)
#endif

// The depth pre-pass must discard the same texels as the colour pass, so it evaluates every alpha
// contribution (not only the diffuse texture) before exiting.
#ifdef DEPTHPREPASS
#include<defaultFragmentAlpha>
#endif

#include<depthPrePass>

#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
	baseColor.rgb *= vColor.rgb;
#endif

#ifdef DETAIL
    baseColor.rgb = baseColor.rgb * 2.0 * mix(0.5, detailColor.r, vDetailInfos.y);
#endif

#if defined(DECAL) && defined(DECAL_AFTER_DETAIL)
	vec4 decalColor = texture2D(decalSampler, vDecalUV + uvOffset);
	#include<decalFragment>(surfaceAlbedo, baseColor, GAMMADECAL, _GAMMADECAL_NOTUSED_)
#endif

#define CUSTOM_FRAGMENT_UPDATE_DIFFUSE

	// Ambient color
	vec3 baseAmbientColor = vec3(1., 1., 1.);

#ifdef AMBIENT
	baseAmbientColor = TEXRD(ambientSampler, vAmbientUV + uvOffset).rgb * vAmbientInfos.y;
#endif

#define CUSTOM_FRAGMENT_BEFORE_LIGHTS

	float glossiness = vSpecularColor.a;
	vec3 specularColor = vSpecularColor.rgb;
	// Specular map
#ifdef SPECULARTERM
	#ifdef SPECULAR
		vec4 specularMapColor = TEXRD(specularSampler, vSpecularUV + uvOffset);
		specularColor = specularMapColor.rgb;
		#ifdef GLOSSINESS
			glossiness = glossiness * specularMapColor.a;
		#endif
	#endif
#endif

	// Lighting
	vec3 diffuseBase = vec3(0., 0., 0.);
	lightingInfo info;
#ifdef SPECULARTERM
	vec3 specularBase = vec3(0., 0., 0.);
#endif
	float shadow = 1.;
	float aggShadow = 0.;
	float numLights = 0.;

#ifdef LIGHTMAP
	vec4 lightmapColor = TEXRD(lightmapSampler, vLightmapUV + uvOffset);
    #ifdef RGBDLIGHTMAP
        lightmapColor.rgb = fromRGBD(lightmapColor);
    #endif
	lightmapColor.rgb *= vLightmapInfos.y;
#endif

#include<lightFragment>[0..maxSimultaneousLights]

	aggShadow = aggShadow / numLights;

	// Refraction
	vec4 refractionColor = vec4(0., 0., 0., 1.);

#ifdef REFRACTION
	vec3 refractionVector = normalize(refract(-viewDirectionW, normalW, vRefractionInfos.y));
	#ifdef REFRACTIONMAP_3D
        #ifdef USE_LOCAL_REFRACTIONMAP_CUBIC
            refractionVector = parallaxCorrectNormal(vPositionW, refractionVector, vRefractionSize, vRefractionPosition);
        #endif
		refractionVector.y = refractionVector.y * vRefractionInfos.w;

		vec4 refractionLookup = textureCube(refractionCubeSampler, refractionVector);
		if (dot(refractionVector, viewDirectionW) < 1.0) {
			refractionColor = refractionLookup;
		}
	#else
		#if defined(MULTIVIEW) && defined(REFRACTIONMAP_EYE_LAYERS)
			vec3 vRefractionUVW = eyeLayerProjectionCoords(vPositionW + refractionVector * vRefractionInfos.z);
		#else
			vec3 vRefractionUVW = vec3(refractionMatrix * (view * vec4(vPositionW + refractionVector * vRefractionInfos.z, 1.0)));
		#endif

		vec2 refractionCoords = vRefractionUVW.xy / vRefractionUVW.z;

		refractionCoords.y = 1.0 - refractionCoords.y;

		#if defined(MULTIVIEW) && defined(REFRACTIONMAP_EYE_LAYERS)
			refractionColor = texture(refraction2DSampler, vec3(refractionCoords, vEyeLayer));
		#else
			refractionColor = texture2D(refraction2DSampler, refractionCoords);
		#endif
	#endif
    #ifdef RGBDREFRACTION
        refractionColor.rgb = fromRGBD(refractionColor);
    #endif
	#ifdef IS_REFRACTION_LINEAR
		refractionColor.rgb = toGammaSpace(refractionColor.rgb);
	#endif
	refractionColor.rgb *= vRefractionInfos.x;
#endif

// Reflection
vec4 reflectionColor = vec4(0., 0., 0., 1.);

#ifdef REFLECTION
	vec3 vReflectionUVW = computeReflectionCoords(vec4(vPositionW, 1.0), normalW);
	#ifdef REFLECTIONMAP_OPPOSITEZ
		vReflectionUVW.z *= -1.0;
	#endif

	#ifdef REFLECTIONMAP_3D
		#ifdef ROUGHNESS
			float bias = vReflectionInfos.y;

			#ifdef SPECULARTERM
				#ifdef SPECULAR
					#ifdef GLOSSINESS
						bias *= (1.0 - specularMapColor.a);
					#endif
				#endif
			#endif

			reflectionColor = textureCube(reflectionCubeSampler, vReflectionUVW, bias);
		#else
			reflectionColor = textureCube(reflectionCubeSampler, vReflectionUVW);
		#endif
	#else
		vec2 coords = vReflectionUVW.xy;

		#ifdef REFLECTIONMAP_PROJECTION
			coords /= vReflectionUVW.z;
		#endif

		coords.y = 1.0 - coords.y;
		#if defined(MULTIVIEW) && defined(REFLECTIONMAP_EYE_LAYERS)
			reflectionColor = texture(reflection2DSampler, vec3(coords, vEyeLayer));
		#else
			reflectionColor = texture2D(reflection2DSampler, coords);
		#endif
	#endif
    #ifdef RGBDREFLECTION
        reflectionColor.rgb = fromRGBD(reflectionColor);
    #endif
	#ifdef IS_REFLECTION_LINEAR
		reflectionColor.rgb = toGammaSpace(reflectionColor.rgb);
	#endif
	reflectionColor.rgb *= vReflectionInfos.x;
	#ifdef REFLECTIONFRESNEL
		float reflectionFresnelTerm = computeFresnelTerm(viewDirectionW, normalW, reflectionRightColor.a, reflectionLeftColor.a);

		#ifdef REFLECTIONFRESNELFROMSPECULAR
			#ifdef SPECULARTERM
				reflectionColor.rgb *= specularColor.rgb * (1.0 - reflectionFresnelTerm) + reflectionFresnelTerm * reflectionRightColor.rgb;
			#else
				reflectionColor.rgb *= reflectionLeftColor.rgb * (1.0 - reflectionFresnelTerm) + reflectionFresnelTerm * reflectionRightColor.rgb;
			#endif
		#else
			reflectionColor.rgb *= reflectionLeftColor.rgb * (1.0 - reflectionFresnelTerm) + reflectionFresnelTerm * reflectionRightColor.rgb;
		#endif
	#endif
#endif

#ifdef REFRACTIONFRESNEL
	float refractionFresnelTerm = computeFresnelTerm(viewDirectionW, normalW, refractionRightColor.a, refractionLeftColor.a);

	refractionColor.rgb *= refractionLeftColor.rgb * (1.0 - refractionFresnelTerm) + refractionFresnelTerm * refractionRightColor.rgb;
#endif

#ifndef DEPTHPREPASS
#include<defaultFragmentAlpha>
#endif

	// Emissive
	vec3 emissiveColor = vEmissiveColor;
#ifdef EMISSIVE
	emissiveColor += TEXRD(emissiveSampler, vEmissiveUV + uvOffset).rgb * vEmissiveInfos.y;
#endif

#ifdef EMISSIVEFRESNEL
	float emissiveFresnelTerm = computeFresnelTerm(viewDirectionW, normalW, emissiveRightColor.a, emissiveLeftColor.a);

	emissiveColor *= emissiveLeftColor.rgb * (1.0 - emissiveFresnelTerm) + emissiveFresnelTerm * emissiveRightColor.rgb;
#endif

	// Fresnel
#ifdef DIFFUSEFRESNEL
	float diffuseFresnelTerm = computeFresnelTerm(viewDirectionW, normalW, diffuseRightColor.a, diffuseLeftColor.a);

	diffuseBase *= diffuseLeftColor.rgb * (1.0 - diffuseFresnelTerm) + diffuseFresnelTerm * diffuseRightColor.rgb;
#endif

	// Composition
#ifdef EMISSIVEASILLUMINATION
	vec3 finalDiffuse = clamp(diffuseBase * diffuseColor + vAmbientColor, 0.0, 1.0) * baseColor.rgb;
#else
#ifdef LINKEMISSIVEWITHDIFFUSE
	vec3 finalDiffuse = clamp((diffuseBase + emissiveColor) * diffuseColor + vAmbientColor, 0.0, 1.0) * baseColor.rgb;
#else
	vec3 finalDiffuse = clamp(diffuseBase * diffuseColor + emissiveColor + vAmbientColor, 0.0, 1.0) * baseColor.rgb;
#endif
#endif

#ifdef SPECULARTERM
	vec3 finalSpecular = specularBase * specularColor;
	#ifdef SPECULAROVERALPHA
		alpha = clamp(alpha + dot(finalSpecular, vec3(0.3, 0.59, 0.11)), 0., 1.);
	#endif
#else
	vec3 finalSpecular = vec3(0.0);
#endif

#ifdef REFLECTIONOVERALPHA
	alpha = clamp(alpha + dot(reflectionColor.rgb, vec3(0.3, 0.59, 0.11)), 0., 1.);
#endif

	// Composition
#ifdef EMISSIVEASILLUMINATION
	vec4 color = vec4(clamp(finalDiffuse * baseAmbientColor + finalSpecular + reflectionColor.rgb + emissiveColor + refractionColor.rgb, 0.0, 1.0), alpha);
#else
	vec4 color = vec4(finalDiffuse * baseAmbientColor + finalSpecular + reflectionColor.rgb + refractionColor.rgb, alpha);
#endif

//Old lightmap calculation method
#ifdef LIGHTMAP
    #ifndef LIGHTMAPEXCLUDED
        #ifdef USELIGHTMAPASSHADOWMAP
            color.rgb *= lightmapColor.rgb;
        #else
            color.rgb += lightmapColor.rgb;
        #endif
    #endif
#endif

#define CUSTOM_FRAGMENT_BEFORE_FOG
color.rgb = max(color.rgb, 0.);
#include<logDepthFragment>
#include<fogFragment>

// Apply image processing if relevant. As this applies in linear space,
// We first move from gamma to linear.
#ifdef IMAGEPROCESSINGPOSTPROCESS
	color.rgb = toLinearSpace(color.rgb);
#else
	#ifdef IMAGEPROCESSING
		color.rgb = toLinearSpace(color.rgb);
		color = applyImageProcessing(color);
	#endif
#endif

	color.a *= visibility;

#ifdef PREMULTIPLYALPHA
	// Convert to associative (premultiplied) format if needed.
	color.rgb *= color.a;
#endif

#define CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR
#ifdef PREPASS
#if SCENE_MRT_COUNT > 0
	#ifdef ALPHATEST
		float writeGeometryInfo = 1.0;
	#else
		float writeGeometryInfo = color.a > 0.4 ? 1.0 : 0.0;
	#endif

    #ifdef PREPASS_COLOR
		WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_COLOR_INDEX, color); // We can't split irradiance on std material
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

	#ifdef PREPASS_IRRADIANCE
		WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_IRRADIANCE_INDEX, vec4(0.0, 0.0, 0.0,	writeGeometryInfo)); //  We can't split irradiance on std material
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
		WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_WORLD_NORMAL_INDEX, vec4(normalW * 0.5 + 0.5, writeGeometryInfo));
	#endif

	#ifdef PREPASS_ALBEDO
		WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_ALBEDO_INDEX, vec4(baseColor.rgb, writeGeometryInfo));
	#endif

	#ifdef PREPASS_ALBEDO_SQRT
		WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_ALBEDO_SQRT_INDEX, vec4(sqrt(baseColor.rgb), writeGeometryInfo));
	#endif

	#ifdef PREPASS_REFLECTIVITY
		#if defined(SPECULAR)
			WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_REFLECTIVITY_INDEX, vec4(toLinearSpace(specularMapColor)) * writeGeometryInfo); // no specularity if no visibility
		#else
			WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_REFLECTIVITY_INDEX, vec4(toLinearSpace(specularColor), 1.0) * writeGeometryInfo);
		#endif
	#endif
#endif
#endif

#if !defined(PREPASS) || defined(WEBGL2)
	gl_FragColor = color;
#endif
#include<oitFragment>

#if ORDER_INDEPENDENT_TRANSPARENCY
	if (fragDepth == nearestDepth) {
		frontColor.rgb += color.rgb * color.a * alphaMultiplier;
		frontColor.a = 1.0 - alphaMultiplier * (1.0 - color.a);
	} else {
		backColor += color;
	}
#endif

#define CUSTOM_FRAGMENT_MAIN_END

}
