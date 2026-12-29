// Light Computing
struct lightingInfo
{
	vec3 diffuse;
#ifdef SPECULARTERM
	vec3 specular;
#endif
#ifdef NDOTL
	float ndl;
#endif
};

lightingInfo computeLighting(vec3 viewDirectionW, vec3 vNormal, vec4 lightData, vec3 diffuseColor, vec3 specularColor, float range, float glossiness) {
	lightingInfo result;

	vec3 lightVectorW;
	float attenuation = 1.0;
	if (lightData.w == 0.)
	{
		vec3 direction = lightData.xyz - vPositionW;

#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
		// Opt-in (StandardMaterial.skipOutOfRangeLighting): outside the light's range both color terms are zero, so
		// skip them. Squared distances keep the sqrt and divide off the skipped path. NDOTL callers consume the
		// unattenuated N dot L and keep the full path.
		if (dot(direction, direction) >= range * range) {
			result.diffuse = vec3(0.);
#ifdef SPECULARTERM
			result.specular = vec3(0.);
#endif
			return result;
		}
#endif

		attenuation = max(0., 1.0 - length(direction) / range);
		lightVectorW = normalize(direction);
	}
	else
	{
		lightVectorW = normalize(-lightData.xyz);
	}

	// diffuse
	float ndl = max(0., dot(vNormal, lightVectorW));
#ifdef NDOTL
	result.ndl = ndl;
#endif
	result.diffuse = ndl * diffuseColor * attenuation;
#ifdef SPECULARTERM
	// Specular
	vec3 angleW = normalize(viewDirectionW + lightVectorW);
	float specComp = max(0., dot(vNormal, angleW));
	specComp = pow(specComp, max(1., glossiness));

	result.specular = specComp * specularColor * attenuation;
#endif
	return result;
}

float getAttenuation(float cosAngle, float exponent) {
	return max(0., pow(cosAngle, exponent));
}

float getIESAttenuation(vec3 directionToLightCenterW, mat4 iesLightMatrix, sampler2D iesLightSampler) {
	// iesLightMatrix takes the direction from the light to the surface to the photometric frame of the light: z at the vertical
	// angle 0 and x at the horizontal angle 0. The profile's u follows the vertical angle and its v the horizontal angle.
	vec3 photometricDirection = (iesLightMatrix * vec4(-directionToLightCenterW, 0.)).xyz;
	// The first and last columns hold the poles at their centers: read between them, so that the wrap doesn't blend the poles. The
	// last element of iesLightMatrix is the width of the profile.
	float profileWidth = iesLightMatrix[3][3];
	float verticalAngle = (acos(clamp(photometricDirection.z, -1., 1.)) / PI * (profileWidth - 1.) + 0.5) / profileWidth;
	// acos of the normalized x is defined wherever the direction is off the vertical axis, where every horizontal angle gives
	// the same direction, and the sign of y picks the half turn.
	float horizontalLength = length(photometricDirection.xy);
	float horizontalAngle = horizontalLength > 0. ? acos(clamp(photometricDirection.x / horizontalLength, -1., 1.)) / (2. * PI) : 0.;
	if (photometricDirection.y < 0.) {
		horizontalAngle = 1. - horizontalAngle;
	}
#if defined(WEBGL2) || defined(WEBGPU) || defined(NATIVE) || defined(IESLIGHTTEXTURELOD)
	// An explicit level of detail: the horizontal angle wraps around from 1 to 0, so the derivatives must not pick a smaller mip
	// there, and anisotropic filtering, which would spread a lookup at a pole into the other pole, doesn't apply.
	return texture2DLodEXT(iesLightSampler, vec2(verticalAngle, horizontalAngle), 0.).r;
#else
	// WebGL1 without EXT_shader_texture_lod: a large negative bias keeps the derivatives from picking a smaller mip. Anisotropic
	// filtering still applies, so a profile texture needs an anisotropicFilteringLevel of 1 there.
	return texture2D(iesLightSampler, vec2(verticalAngle, horizontalAngle), -16.).r;
#endif
}

lightingInfo basicSpotLighting(vec3 viewDirectionW, vec3 lightVectorW, vec3 vNormal, float attenuation, vec3 diffuseColor, vec3 specularColor, float glossiness) {
	lightingInfo result;	

	// Diffuse
	float ndl = max(0., dot(vNormal, lightVectorW));
#ifdef NDOTL
	result.ndl = ndl;
#endif
	result.diffuse = ndl * diffuseColor * attenuation;
#ifdef SPECULARTERM
	// Specular
	vec3 angleW = normalize(viewDirectionW + lightVectorW);
	float specComp = max(0., dot(vNormal, angleW));
	specComp = pow(specComp, max(1., glossiness));

	result.specular = specComp * specularColor * attenuation;
#endif
	return result;
}

lightingInfo computeIESSpotLighting(vec3 viewDirectionW, vec3 vNormal, vec4 lightData, vec4 lightDirection, vec3 diffuseColor, vec3 specularColor, float range, float glossiness, sampler2D iesLightSampler, mat4 iesLightMatrix) {	
	vec3 direction = lightData.xyz - vPositionW;
#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
	// Opt-in (StandardMaterial.skipOutOfRangeLighting): see computeLighting.
	if (dot(direction, direction) >= range * range) {
		lightingInfo result;
		result.diffuse = vec3(0.);
#ifdef SPECULARTERM
		result.specular = vec3(0.);
#endif
		return result;
	}
#endif
	vec3 lightVectorW = normalize(direction);
	float attenuation = max(0., 1.0 - length(direction) / range);

	// diffuse
	float dotProduct = dot(lightDirection.xyz, -lightVectorW);
	float cosAngle = max(0., dotProduct);

	if (cosAngle >= lightDirection.w)
	{		
		attenuation *= getIESAttenuation(lightVectorW, iesLightMatrix, iesLightSampler);
		return basicSpotLighting(viewDirectionW, lightVectorW, vNormal, attenuation, diffuseColor, specularColor, glossiness);
	}

	lightingInfo result;
	result.diffuse = vec3(0.);
#ifdef SPECULARTERM
	result.specular = vec3(0.);
#endif
#ifdef NDOTL
	result.ndl = 0.;
#endif

	return result;
}

lightingInfo computeIESPointLighting(vec3 viewDirectionW, vec3 vNormal, vec4 lightData, vec3 diffuseColor, vec3 specularColor, float range, float glossiness, sampler2D iesLightSampler, mat4 iesLightMatrix) {
	vec3 direction = lightData.xyz - vPositionW;
#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
	// Opt-in (StandardMaterial.skipOutOfRangeLighting): see computeLighting.
	if (dot(direction, direction) >= range * range) {
		lightingInfo result;
		result.diffuse = vec3(0.);
#ifdef SPECULARTERM
		result.specular = vec3(0.);
#endif
		return result;
	}
#endif
	vec3 lightVectorW = normalize(direction);
	float attenuation = max(0., 1.0 - length(direction) / range) * getIESAttenuation(lightVectorW, iesLightMatrix, iesLightSampler);
	return basicSpotLighting(viewDirectionW, lightVectorW, vNormal, attenuation, diffuseColor, specularColor, glossiness);
}

lightingInfo computeSpotLighting(vec3 viewDirectionW, vec3 vNormal, vec4 lightData, vec4 lightDirection, vec3 diffuseColor, vec3 specularColor, float range, float glossiness) {
	vec3 direction = lightData.xyz - vPositionW;
#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
	// Opt-in (StandardMaterial.skipOutOfRangeLighting): see computeLighting.
	if (dot(direction, direction) >= range * range) {
		lightingInfo result;
		result.diffuse = vec3(0.);
#ifdef SPECULARTERM
		result.specular = vec3(0.);
#endif
		return result;
	}
#endif
	vec3 lightVectorW = normalize(direction);
	float attenuation = max(0., 1.0 - length(direction) / range);

	// diffuse
	float cosAngle = max(0., dot(lightDirection.xyz, -lightVectorW));

	if (cosAngle >= lightDirection.w)
	{		
		attenuation *= getAttenuation(cosAngle, lightData.w);
		return basicSpotLighting(viewDirectionW, lightVectorW, vNormal, attenuation, diffuseColor, specularColor, glossiness);
	}

	lightingInfo result;
	result.diffuse = vec3(0.);
#ifdef SPECULARTERM
	result.specular = vec3(0.);
#endif
#ifdef NDOTL
	result.ndl = 0.;
#endif

	return result;
}

lightingInfo computeHemisphericLighting(vec3 viewDirectionW, vec3 vNormal, vec4 lightData, vec3 diffuseColor, vec3 specularColor, vec3 groundColor, float glossiness) {
	lightingInfo result;

	// Diffuse
	float ndl = dot(vNormal, lightData.xyz) * 0.5 + 0.5;
#ifdef NDOTL
	result.ndl = ndl;
#endif

	result.diffuse = mix(groundColor, diffuseColor, ndl);

#ifdef SPECULARTERM
	// Specular
	vec3 angleW = normalize(viewDirectionW + lightData.xyz);
	float specComp = max(0., dot(vNormal, angleW));
	specComp = pow(specComp, max(1., glossiness));

	result.specular = specComp * specularColor;
#endif
		return result;
}

#define inline
vec3 computeProjectionTextureDiffuseLighting(sampler2D projectionLightSampler, mat4 textureProjectionMatrix, vec3 posW){
	vec4 strq = textureProjectionMatrix * vec4(posW, 1.0);
	strq /= strq.w;
	vec3 textureColor = texture2D(projectionLightSampler, strq.xy).rgb;
	return textureColor;
}

#if defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
#include<ltcHelperFunctions>

uniform sampler2D areaLightsLTC1Sampler;
uniform sampler2D areaLightsLTC2Sampler;

#define inline
lightingInfo computeAreaLighting(sampler2D ltc1, sampler2D ltc2, vec3 viewDirectionW, vec3 vNormal, vec3 vPosition, vec3 lightPosition, vec3 halfWidth, vec3 halfHeight, vec3 diffuseColor, vec3 specularColor, float roughness) 
{
	lightingInfo result;
	areaLightData data = computeAreaLightSpecularDiffuseFresnel(ltc1, ltc2, viewDirectionW, vNormal, vPosition, lightPosition, halfWidth, halfHeight, roughness);

#ifdef SPECULARTERM
	vec3 fresnel = ( specularColor * data.Fresnel.x + ( vec3( 1.0 ) - specularColor ) * data.Fresnel.y );
	result.specular += specularColor * fresnel * data.Specular;
#endif
	
	result.diffuse += diffuseColor * data.Diffuse;
	return result;
}

lightingInfo computeAreaLightingWithTexture(sampler2D ltc1, sampler2D ltc2, sampler2D emissionTexture, vec3 viewDirectionW, vec3 vNormal, vec3 vPosition, vec3 lightPosition, vec3 halfWidth, vec3 halfHeight, vec3 diffuseColor, vec3 specularColor, float roughness) 
{
	lightingInfo result;
	areaLightData data = computeAreaLightSpecularDiffuseFresnelWithEmission(ltc1, ltc2, emissionTexture, viewDirectionW, vNormal, vPosition, lightPosition, halfWidth, halfHeight, roughness);

#ifdef SPECULARTERM
	vec3 fresnel = ( specularColor * data.Fresnel.x + ( vec3( 1.0 ) - specularColor ) * data.Fresnel.y );
	result.specular += specularColor * fresnel * data.Specular;
#endif
	
	result.diffuse += diffuseColor * data.Diffuse;
	return result;
}

// End Area Light
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
#include<clusteredLightingFunctions>

#define inline
lightingInfo computeClusteredLighting(
	sampler2D lightDataTexture,
	sampler2D tileMaskTexture,
	vec3 viewDirectionW,
	vec3 vNormal,
	vec4 lightData,
	vec2 viewportOrigin,
	ivec2 sliceRange,
	float glossiness
) {
	lightingInfo result;
	// The tiles cover the viewport: eyes side by side in a framebuffer each have their own
	ivec2 tilePosition = ivec2((gl_FragCoord.xy - viewportOrigin) * lightData.xy);
	int maskHeight = int(lightData.z);
	tilePosition.y = min(tilePosition.y, maskHeight - 1);
	#ifdef MULTIVIEW_EYE_LAYER
		// Each eye has its masks, after the masks of the eyes before
		tilePosition.y += maskHeight * int(lightData.w) * int(vEyeLayer);
	#endif

	ivec2 batchRange = sliceRange / CLUSTLIGHT_BATCH;
	int batchOffset = batchRange.x * CLUSTLIGHT_BATCH;
	tilePosition.y += maskHeight * batchRange.x;

	for (int i = batchRange.x; i <= batchRange.y; i += 1) {
		uint mask = uint(texelFetch(tileMaskTexture, tilePosition, 0).r);
		tilePosition.y += maskHeight;
		// Mask out the bits outside the range
		int maskOffset = max(sliceRange.x - batchOffset, 0);
		int maskWidth = min(sliceRange.y - batchOffset + 1, CLUSTLIGHT_BATCH);
		mask = extractBits(mask, maskOffset, maskWidth);

		while (mask != 0u) {
			// This gets the lowest set bit
			uint bit = mask & -mask;
			mask ^= bit;
			int position = onlyBitPosition(bit);
			ClusteredLight light = getClusteredLight(lightDataTexture, batchOffset + maskOffset + position);

			lightingInfo info;
			if (light.vLightDirection.w < 0.0) {
				// Assume an angle greater than 180º is a point light
				info = computeLighting(viewDirectionW, vNormal, light.vLightData, light.vLightDiffuse.rgb, light.vLightSpecular.rgb, light.vLightDiffuse.a, glossiness);
			} else {
				info = computeSpotLighting(viewDirectionW, vNormal, light.vLightData, light.vLightDirection, light.vLightDiffuse.rgb, light.vLightSpecular.rgb, light.vLightDiffuse.a, glossiness);
			}
			result.diffuse += info.diffuse;
			#ifdef SPECULARTERM
				result.specular += info.specular;
			#endif
		}
		batchOffset += CLUSTLIGHT_BATCH;
	}
	return result;
}
#endif
