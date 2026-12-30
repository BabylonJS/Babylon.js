// Light Computing
struct lightingInfo
{
	diffuse: vec3f,
#ifdef SPECULARTERM
	specular: vec3f,
#endif
#ifdef NDOTL
	ndl: f32,
#endif
};

fn computeLighting(viewDirectionW: vec3f, vNormal: vec3f, lightData: vec4f, diffuseColor: vec3f, specularColor: vec3f, range: f32, glossiness: f32) -> lightingInfo {
	var result: lightingInfo;

	var lightVectorW: vec3f;
	var attenuation: f32 = 1.0;
	if (lightData.w == 0.)
	{
		var direction: vec3f = lightData.xyz - fragmentInputs.vPositionW;

#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
		// Opt-in (StandardMaterial.skipOutOfRangeLighting): outside the light's range both color terms are zero, so
		// skip them. Squared distances keep the sqrt and divide off the skipped path. NDOTL callers consume the
		// unattenuated N dot L and keep the full path.
		if (dot(direction, direction) >= range * range) {
			result.diffuse = vec3f(0.);
#ifdef SPECULARTERM
			result.specular = vec3f(0.);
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
	var ndl: f32 = max(0., dot(vNormal, lightVectorW));
#ifdef NDOTL
	result.ndl = ndl;
#endif
	result.diffuse = ndl * diffuseColor * attenuation;
#ifdef SPECULARTERM
	// Specular
	var angleW: vec3f = normalize(viewDirectionW + lightVectorW);
	var specComp: f32 = max(0., dot(vNormal, angleW));
	specComp = pow(specComp, max(1., glossiness));

	result.specular = specComp * specularColor * attenuation;
#endif
	return result;
}

fn getAttenuation(cosAngle: f32, exponent: f32) -> f32 {
	return max(0., pow(cosAngle, exponent));
}

fn getIESAttenuation(directionToLightCenterW: vec3f, iesLightMatrix: mat4x4f, iesLightTexture: texture_2d<f32>, iesLightTextureSampler: sampler) -> f32 {
	// iesLightMatrix takes the direction from the light to the surface to the photometric frame of the light: z at the vertical
	// angle 0 and x at the horizontal angle 0. The profile's u follows the vertical angle and its v the horizontal angle.
	var photometricDirection: vec3f = (iesLightMatrix * vec4f(-directionToLightCenterW, 0.)).xyz;
	// The first and last columns hold the poles at their centers: read between them, so that the wrap doesn't blend the poles. The
	// last element of iesLightMatrix is the width of the profile.
	var profileWidth: f32 = iesLightMatrix[3][3];
	var verticalAngle: f32 = (acos(clamp(photometricDirection.z, -1., 1.)) / PI * (profileWidth - 1.) + 0.5) / profileWidth;
	// acos of the normalized x is defined wherever the direction is off the vertical axis, where every horizontal angle gives
	// the same direction, and the sign of y picks the half turn.
	var horizontalLength: f32 = length(photometricDirection.xy);
	var horizontalAngle: f32 = 0.;
	if (horizontalLength > 0.) {
		horizontalAngle = acos(clamp(photometricDirection.x / horizontalLength, -1., 1.)) / (2. * PI);
	}
	if (photometricDirection.y < 0.) {
		horizontalAngle = 1. - horizontalAngle;
	}
	return textureSampleLevel(iesLightTexture, iesLightTextureSampler, vec2f(verticalAngle, horizontalAngle), 0.).r;
}

fn computeBasicSpotLighting(viewDirectionW: vec3f, lightVectorW: vec3f, vNormal: vec3f, attenuation: f32, diffuseColor: vec3f, specularColor: vec3f, glossiness: f32) -> lightingInfo {
	var result: lightingInfo;

	// Diffuse
	var ndl: f32 = max(0., dot(vNormal, lightVectorW));
#ifdef NDOTL
	result.ndl = ndl;
#endif
	result.diffuse = ndl * diffuseColor * attenuation;
#ifdef SPECULARTERM
	// Specular
	var angleW: vec3f = normalize(viewDirectionW + lightVectorW);
	var specComp: f32 = max(0., dot(vNormal, angleW));
	specComp = pow(specComp, max(1., glossiness));

	result.specular = specComp * specularColor * attenuation;
#endif
	return result;
}

fn computeIESSpotLighting(viewDirectionW: vec3f, vNormal: vec3f, lightData: vec4f, lightDirection: vec4f, diffuseColor: vec3f, specularColor: vec3f, range: f32, glossiness: f32, iesLightTexture: texture_2d<f32>, iesLightTextureSampler: sampler, iesLightMatrix: mat4x4f) -> lightingInfo {
	var direction: vec3f = lightData.xyz - fragmentInputs.vPositionW;
#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
	// Opt-in (StandardMaterial.skipOutOfRangeLighting): see computeLighting.
	if (dot(direction, direction) >= range * range) {
		var result: lightingInfo;
		result.diffuse = vec3f(0.);
#ifdef SPECULARTERM
		result.specular = vec3f(0.);
#endif
		return result;
	}
#endif
	var lightVectorW: vec3f = normalize(direction);
	var attenuation: f32 = max(0., 1.0 - length(direction) / range);

	// diffuse
	var dotProduct = dot(lightDirection.xyz, -lightVectorW);
	var cosAngle: f32 = max(0., dotProduct);

	if (cosAngle >= lightDirection.w)
	{
		attenuation *= getIESAttenuation(lightVectorW, iesLightMatrix, iesLightTexture, iesLightTextureSampler);
		return computeBasicSpotLighting(viewDirectionW, lightVectorW, vNormal, attenuation, diffuseColor, specularColor, glossiness);
	}

	var result: lightingInfo;

	result.diffuse = vec3f(0.);
#ifdef SPECULARTERM
	result.specular = vec3f(0.);
#endif
#ifdef NDOTL
	result.ndl = 0.;
#endif

	return result;
}

fn computeIESPointLighting(viewDirectionW: vec3f, vNormal: vec3f, lightData: vec4f, diffuseColor: vec3f, specularColor: vec3f, range: f32, glossiness: f32, iesLightTexture: texture_2d<f32>, iesLightTextureSampler: sampler, iesLightMatrix: mat4x4f) -> lightingInfo {
	var direction: vec3f = lightData.xyz - fragmentInputs.vPositionW;
#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
	// Opt-in (StandardMaterial.skipOutOfRangeLighting): see computeLighting.
	if (dot(direction, direction) >= range * range) {
		var result: lightingInfo;
		result.diffuse = vec3f(0.);
#ifdef SPECULARTERM
		result.specular = vec3f(0.);
#endif
		return result;
	}
#endif
	var lightVectorW: vec3f = normalize(direction);
	var attenuation: f32 = max(0., 1.0 - length(direction) / range) * getIESAttenuation(lightVectorW, iesLightMatrix, iesLightTexture, iesLightTextureSampler);
	return computeBasicSpotLighting(viewDirectionW, lightVectorW, vNormal, attenuation, diffuseColor, specularColor, glossiness);
}

fn computeSpotLighting(viewDirectionW: vec3f, vNormal: vec3f , lightData: vec4f, lightDirection: vec4f, diffuseColor: vec3f, specularColor: vec3f, range: f32, glossiness: f32) -> lightingInfo {
	var direction: vec3f = lightData.xyz - fragmentInputs.vPositionW;
#if defined(SKIP_OUT_OF_RANGE_LIGHTING) && !defined(NDOTL)
	// Opt-in (StandardMaterial.skipOutOfRangeLighting): see computeLighting.
	if (dot(direction, direction) >= range * range) {
		var result: lightingInfo;
		result.diffuse = vec3f(0.);
#ifdef SPECULARTERM
		result.specular = vec3f(0.);
#endif
		return result;
	}
#endif
	var lightVectorW: vec3f = normalize(direction);
	var attenuation: f32 = max(0., 1.0 - length(direction) / range);

	// diffuse
	var cosAngle: f32 = max(0., dot(lightDirection.xyz, -lightVectorW));

	if (cosAngle >= lightDirection.w)
	{
		attenuation *= getAttenuation(cosAngle, lightData.w);
		return computeBasicSpotLighting(viewDirectionW, lightVectorW, vNormal, attenuation, diffuseColor, specularColor, glossiness);
	}

	var result: lightingInfo;

	result.diffuse = vec3f(0.);
#ifdef SPECULARTERM
	result.specular = vec3f(0.);
#endif
#ifdef NDOTL
	result.ndl = 0.;
#endif

	return result;
}

fn computeHemisphericLighting(viewDirectionW: vec3f, vNormal: vec3f, lightData: vec4f, diffuseColor: vec3f, specularColor: vec3f, groundColor: vec3f, glossiness: f32) -> lightingInfo {
	var result: lightingInfo;

	// Diffuse
	var ndl: f32 = dot(vNormal, lightData.xyz) * 0.5 + 0.5;
#ifdef NDOTL
	result.ndl = ndl;
#endif

	result.diffuse = mix(groundColor, diffuseColor, ndl);

#ifdef SPECULARTERM
	// Specular
	var angleW: vec3f = normalize(viewDirectionW + lightData.xyz);
	var specComp: f32 = max(0., dot(vNormal, angleW));
	specComp = pow(specComp, max(1., glossiness));

	result.specular = specComp * specularColor;
#endif
		return result;
}

fn computeProjectionTextureDiffuseLighting(projectionLightTexture: texture_2d<f32>, projectionLightSampler: sampler, textureProjectionMatrix: mat4x4f, posW: vec3f) -> vec3f {
	var strq: vec4f = textureProjectionMatrix * vec4f(posW, 1.0);
	strq /= strq.w;
	var textureColor: vec3f = textureSample(projectionLightTexture, projectionLightSampler, strq.xy).rgb;
	return textureColor;
}

#if defined(AREALIGHTUSED) &&  defined(AREALIGHTSUPPORTED)
#include<ltcHelperFunctions>

var areaLightsLTC1SamplerSampler: sampler;
var areaLightsLTC1Sampler: texture_2d<f32>;
var areaLightsLTC2SamplerSampler: sampler;
var areaLightsLTC2Sampler: texture_2d<f32>;

fn computeAreaLighting(ltc1: texture_2d<f32>, ltc1Sampler:sampler, ltc2:texture_2d<f32>, ltc2Sampler:sampler, viewDirectionW: vec3f, vNormal:vec3f, vPosition:vec3f, lightPosition:vec3f, halfWidth:vec3f,  halfHeight:vec3f, diffuseColor:vec3f, specularColor:vec3f, roughness:f32 ) -> lightingInfo
{
	var result: lightingInfo;
	var data: areaLightData = computeAreaLightSpecularDiffuseFresnel(ltc1, ltc1Sampler, ltc2, ltc2Sampler, viewDirectionW, vNormal, vPosition, lightPosition, halfWidth, halfHeight, roughness);
#ifdef SPECULARTERM
	var fresnel:vec3f = ( specularColor * data.Fresnel.x + ( vec3f( 1.0 ) - specularColor ) * data.Fresnel.y );
	result.specular += specularColor * fresnel * data.Specular;
#endif
	result.diffuse += diffuseColor * data.Diffuse;
	return result;
}

fn computeAreaLightingWithTexture(ltc1: texture_2d<f32>, ltc1Sampler:sampler, ltc2:texture_2d<f32>, ltc2Sampler:sampler, emissionTexture: texture_2d<f32>, emissionTextureSampler:sampler, viewDirectionW: vec3f, vNormal:vec3f, vPosition:vec3f, lightPosition:vec3f, halfWidth:vec3f,  halfHeight:vec3f, diffuseColor:vec3f, specularColor:vec3f, roughness:f32 ) -> lightingInfo
{
	var result: lightingInfo;
	var data: areaLightData = computeAreaLightSpecularDiffuseFresnelWithEmission(ltc1, ltc1Sampler, ltc2, ltc2Sampler, emissionTexture, emissionTextureSampler, viewDirectionW, vNormal, vPosition, lightPosition, halfWidth, halfHeight, roughness);

#ifdef SPECULARTERM
	var fresnel: vec3f = ( specularColor * data.Fresnel.x + ( vec3f( 1.0 ) - specularColor ) * data.Fresnel.y );
	result.specular += specularColor * fresnel * data.Specular;
#endif

	result.diffuse += diffuseColor * data.Diffuse;
	return result;
}

// End Area Light
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
#include<clusteredLightingFunctions>
#include<clusteredLightingCompute>[0..maxSimultaneousLights]
#endif
