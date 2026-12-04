// This code reads uniforms and samples textures to fill up the base and specular
// layer properties for OpenPBR

// Base Layer Properties
// We don't include base_weight in our initial variables because it is multiplied
// into the base_color in this code snippet.
var base_color = vec3f(0.8);
var base_metalness: f32 = 0.0;
var base_diffuse_roughness: f32 = 0.0;

// Specular Layer Properties
var specular_weight: f32 = 1.0;
var specular_roughness: f32 = 0.3;
var specular_color: vec3f = vec3f(1.0);
var specular_roughness_anisotropy: f32 = 0.0;
var specular_retroreflectivity: f32 = 0.0;
var specular_ior: f32 = 1.5;
var alpha: f32 = 1.0;
var geometry_tangent: vec2f = vec2f(1.0, 0.0);
var geometry_thickness: f32 = 0.0;

// Sample Base Layer properties from textures
#ifdef BASE_WEIGHT
    let baseWeightFromTexture: vec4f = TEXRD(baseWeightSampler, baseWeightSamplerSampler, fragmentInputs.vBaseWeightUV + uvOffset);
#endif

#ifdef BASE_COLOR
    let baseColorFromTexture: vec4f = TEXRD(baseColorSampler, baseColorSamplerSampler, fragmentInputs.vBaseColorUV + uvOffset);
#endif

#ifdef BASE_METALNESS
    let metallicFromTexture: vec4f = TEXRD(baseMetalnessSampler, baseMetalnessSamplerSampler, fragmentInputs.vBaseMetalnessUV + uvOffset);
#endif

#ifdef BASE_DIFFUSE_ROUGHNESS
    let baseDiffuseRoughnessFromTexture: f32 = TEXRD(baseDiffuseRoughnessSampler, baseDiffuseRoughnessSamplerSampler, fragmentInputs.vBaseDiffuseRoughnessUV + uvOffset).r;
#endif

#ifdef GEOMETRY_TANGENT
    let geometryTangentFromTexture: vec3f = TEXRD(geometryTangentSampler, geometryTangentSamplerSampler, fragmentInputs.vGeometryTangentUV + uvOffset).rgb;
#endif

#ifdef SPECULAR_ROUGHNESS_ANISOTROPY
    let anisotropyFromTexture: f32 = TEXRD(specularRoughnessAnisotropySampler, specularRoughnessAnisotropySamplerSampler, fragmentInputs.vSpecularRoughnessAnisotropyUV + uvOffset).r * uniforms.vSpecularRoughnessAnisotropyInfos.y;
#endif

#ifdef SPECULAR_RETROREFLECTIVITY
    let retroreflectivityFromTexture: f32 = TEXRD(specularRetroreflectivitySampler, specularRetroreflectivitySamplerSampler, fragmentInputs.vSpecularRetroreflectivityUV + uvOffset).r;
#endif

#ifdef GEOMETRY_OPACITY
    let opacityFromTexture: vec4f = TEXRD(geometryOpacitySampler, geometryOpacitySamplerSampler, fragmentInputs.vGeometryOpacityUV + uvOffset);
#endif

#ifdef GEOMETRY_THICKNESS
    let thicknessFromTexture: vec4f = TEXRD(geometryThicknessSampler, geometryThicknessSamplerSampler, fragmentInputs.vGeometryThicknessUV + uvOffset);
#endif

#ifdef DECAL
    let decalFromTexture: vec4f = textureSample(decalSampler, decalSamplerSampler, fragmentInputs.vDecalUV + uvOffset);
#endif

#ifdef SPECULAR_COLOR
    let specularColorFromTexture: vec4f = TEXRD(specularColorSampler, specularColorSamplerSampler, fragmentInputs.vSpecularColorUV + uvOffset);
#endif

// If the specular weight is coming from the specular color texture's alpha channel, don't sample the
// weight sampler to avoid redundant texture fetches.
#if defined(SPECULAR_WEIGHT)
    // If loaded from a glTF, the specular_weight is stored in the alpha channel.
    // Otherwise, it's expected to just be a greyscale texture.
    #ifdef SPECULAR_WEIGHT_IN_ALPHA
        let specularWeightFromTexture: f32 = TEXRD(specularWeightSampler, specularWeightSamplerSampler, fragmentInputs.vSpecularWeightUV + uvOffset).a;
    #else
        let specularWeightFromTexture: f32 = TEXRD(specularWeightSampler, specularWeightSamplerSampler, fragmentInputs.vSpecularWeightUV + uvOffset).r;
    #endif
#endif

#if defined(ANISOTROPIC) || defined(FUZZ) || defined(REFRACTED_BACKGROUND) || defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING)
    let noise = vec3f(2.0) * textureSample(blueNoiseSampler, blueNoiseSamplerSampler, fragmentInputs.position.xy / 256.0).xyz - vec3f(1.0);
#endif

#if defined(SPECULAR_ROUGHNESS_FROM_METALNESS_TEXTURE_GREEN) && defined(BASE_METALNESS)
    let roughnessFromTexture: f32 = metallicFromTexture.g;
#elif defined(SPECULAR_ROUGHNESS)
    let roughnessFromTexture: f32 = TEXRD(specularRoughnessSampler, specularRoughnessSamplerSampler, fragmentInputs.vSpecularRoughnessUV + uvOffset).r;
#endif

// Initalize base layer properties from uniforms
base_color = uniforms.vBaseColor.rgb;
#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
    base_color *= fragmentInputs.vColor.rgb;
#endif
base_color *= vec3(uniforms.vBaseWeight);
alpha *= uniforms.vBaseColor.a;
base_metalness = uniforms.vReflectanceInfo.x;
base_diffuse_roughness = uniforms.vBaseDiffuseRoughness;
specular_roughness = uniforms.vReflectanceInfo.y;
specular_color = uniforms.vSpecularColor.rgb;
specular_weight = uniforms.vReflectanceInfo.a;
specular_ior = uniforms.vReflectanceInfo.z;
specular_roughness_anisotropy = uniforms.vSpecularAnisotropy.b;
specular_retroreflectivity = uniforms.vSpecularColor.a;
geometry_tangent = uniforms.vSpecularAnisotropy.rg;
geometry_thickness = uniforms.vGeometryThickness;

// Apply texture values to base layer properties
#ifdef BASE_COLOR
    #ifdef BASE_COLOR_GAMMA
        base_color *= toLinearSpaceVec3(baseColorFromTexture.rgb);
    #else
        base_color *= baseColorFromTexture.rgb;
    #endif

    base_color *= uniforms.vBaseColorInfos.y;
#endif

#ifdef BASE_WEIGHT
    base_color *= baseWeightFromTexture.r;
#endif

// _____________________________ Alpha Information _______________________________
// Alpha-tested coverage uses the geometry opacity texture, or else the base color texture alpha.
#ifdef GEOMETRY_OPACITY
    alpha *= opacityFromTexture.r;
    alpha *= uniforms.vGeometryOpacityInfos.y;
#elif defined(BASE_COLOR) && defined(ALPHA_FROM_BASE_COLOR_TEXTURE)
    alpha *= baseColorFromTexture.a;
#endif

#ifdef GEOMETRY_THICKNESS
    #ifdef GEOMETRY_THICKNESS_FROM_GREEN_CHANNEL
        geometry_thickness *= thicknessFromTexture.g;
    #else
        geometry_thickness *= thicknessFromTexture.r;
    #endif
    geometry_thickness *= uniforms.vGeometryThicknessInfos.y;
#endif

#ifdef ALPHATEST
    #if DEBUGMODE != 88
        if (alpha < ALPHATESTVALUE) {
            discard;
        }
    #endif

    #ifndef ALPHABLEND
        // Prevent to blend with the canvas.
        alpha = 1.0;
    #endif
#endif

// Base color texture alpha next to a geometry opacity texture, and vertex or instance color alpha, only affect
// blending, after the alpha test, so they don't change which fragments an alpha test discards. They apply only
// when the transparency mode blends: geometry opacity also makes opaque and alpha-tested materials blend.
#if defined(ALPHABLEND) && defined(TRANSPARENCY_MODE_BLENDS)
    #if defined(BASE_COLOR) && defined(ALPHA_FROM_BASE_COLOR_TEXTURE) && defined(GEOMETRY_OPACITY)
        alpha *= baseColorFromTexture.a;
    #endif
    #if defined(VERTEXALPHA) || defined(INSTANCESCOLOR) && defined(INSTANCES)
        alpha *= fragmentInputs.vColor.a;
    #endif
#endif

#ifdef BASE_METALNESS
    #ifdef BASE_METALNESS_FROM_METALNESS_TEXTURE_BLUE
        base_metalness *= metallicFromTexture.b;
    #else
        base_metalness *= metallicFromTexture.r;
    #endif
#endif

#ifdef BASE_DIFFUSE_ROUGHNESS
    base_diffuse_roughness *= baseDiffuseRoughnessFromTexture * uniforms.vBaseDiffuseRoughnessInfos.y;
#endif

#ifdef SPECULAR_COLOR
    #ifdef SPECULAR_COLOR_GAMMA
        specular_color *= toLinearSpaceVec3(specularColorFromTexture.rgb);
    #else
        specular_color *= specularColorFromTexture.rgb;
    #endif
#endif

#if defined(SPECULAR_COLOR) && defined(SPECULAR_WEIGHT_FROM_SPECULAR_COLOR_TEXTURE)
    specular_weight *= specularColorFromTexture.a;
#elif defined(SPECULAR_WEIGHT)
    specular_weight *= specularWeightFromTexture;
#endif

#if defined(SPECULAR_ROUGHNESS) || (defined(SPECULAR_ROUGHNESS_FROM_METALNESS_TEXTURE_GREEN) && defined(BASE_METALNESS))
    specular_roughness *= roughnessFromTexture;
#endif

#ifdef GEOMETRY_TANGENT
{
    // TODO - optimize this. Currently, we're computing the tangent angle from both the texture and the uniform,
    // then combining them. If we ignored the uniform when the texture was used, we wouldn't have to do any of this.
    // Or, at least, we could pass the uniform in as an angle to avoid one of the atan's.
    let tangentFromTexture: vec2f = normalize(geometryTangentFromTexture.xy * vec2f(2.0f) - vec2f(1.0f));
    let tangent_angle_texture: f32 = atan2(tangentFromTexture.y, tangentFromTexture.x);
    let tangent_angle_uniform: f32 = atan2(geometry_tangent.y, geometry_tangent.x);
    let tangent_angle: f32 = tangent_angle_texture + tangent_angle_uniform;
    geometry_tangent = vec2f(cos(tangent_angle), sin(tangent_angle));
}
#endif

#if defined(GEOMETRY_TANGENT) && defined(SPECULAR_ROUGHNESS_ANISOTROPY_FROM_TANGENT_TEXTURE)
    specular_roughness_anisotropy *= geometryTangentFromTexture.b;
#elif defined(SPECULAR_ROUGHNESS_ANISOTROPY)
    specular_roughness_anisotropy *= anisotropyFromTexture;
#endif

#ifdef SPECULAR_RETROREFLECTIVITY
    specular_retroreflectivity *= retroreflectivityFromTexture;
#endif

#ifdef DETAIL
    let detailRoughness: f32 = mix(0.5f, detailColor.b, vDetailInfos.w);
    let loLerp: f32 = mix(0.f, specular_roughness, detailRoughness * 2.f);
    let hiLerp: f32 = mix(specular_roughness, 1.f, (detailRoughness - 0.5f) * 2.f);
    specular_roughness = mix(loLerp, hiLerp, step(detailRoughness, 0.5f));
#endif

#ifdef USE_GLTF_STYLE_ANISOTROPY
    // From glTF to OpenPBR
    let baseAlpha: f32 = specular_roughness * specular_roughness;
    let roughnessT: f32 = mix(baseAlpha, 1.0f, specular_roughness_anisotropy * specular_roughness_anisotropy);
    let roughnessB: f32 = baseAlpha;
    specular_roughness_anisotropy = 1.0f - roughnessB / max(roughnessT, 0.00001f);
    specular_roughness = sqrt(roughnessT / sqrt(2.0f / (1.0f + (1.0f - specular_roughness_anisotropy) * (1.0f - specular_roughness_anisotropy))));
#endif