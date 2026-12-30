// This code reads uniforms and samples textures to fill up the base and specular
// layer properties for OpenPBR

// Base Layer Properties
// We don't include base_weight in our initial variables because it is multiplied
// into the base_color in this code snippet.
vec3 base_color = vec3(0.8);
float base_metalness = 0.0;
float base_diffuse_roughness = 0.0;

// Specular Layer Properties
float specular_weight = 1.0;
float specular_roughness = 0.3;
vec3 specular_color = vec3(1.0);
float specular_roughness_anisotropy = 0.0;
float specular_ior = 1.5;
float alpha = 1.0;
vec2 geometry_tangent = vec2(1.0, 0.0);
float geometry_thickness = 0.0;

// Sample Base Layer properties from textures
#ifdef BASE_WEIGHT
    vec4 baseWeightFromTexture = TEXRD(baseWeightSampler, vBaseWeightUV + uvOffset);
#endif

#ifdef BASE_COLOR
    vec4 baseColorFromTexture = TEXRD(baseColorSampler, vBaseColorUV + uvOffset);
#endif

#ifdef BASE_METALNESS
    vec4 metallicFromTexture = TEXRD(baseMetalnessSampler, vBaseMetalnessUV + uvOffset);
#endif

#if defined(SPECULAR_ROUGHNESS_FROM_METALNESS_TEXTURE_GREEN) && defined(BASE_METALNESS)
    float roughnessFromTexture = metallicFromTexture.g;
#elif defined(SPECULAR_ROUGHNESS)
    float roughnessFromTexture = TEXRD(specularRoughnessSampler, vSpecularRoughnessUV + uvOffset).r;
#endif

#ifdef GEOMETRY_TANGENT
    vec3 geometryTangentFromTexture = TEXRD(geometryTangentSampler, vGeometryTangentUV + uvOffset).rgb;
#endif

#ifdef SPECULAR_ROUGHNESS_ANISOTROPY
    float anisotropyFromTexture = TEXRD(specularRoughnessAnisotropySampler, vSpecularRoughnessAnisotropyUV + uvOffset).r * vSpecularRoughnessAnisotropyInfos.y;
#endif

#ifdef BASE_DIFFUSE_ROUGHNESS
    float baseDiffuseRoughnessFromTexture = TEXRD(baseDiffuseRoughnessSampler, vBaseDiffuseRoughnessUV + uvOffset).r;
#endif

#ifdef GEOMETRY_OPACITY
    vec4 opacityFromTexture = TEXRD(geometryOpacitySampler, vGeometryOpacityUV + uvOffset);
#endif

#ifdef GEOMETRY_THICKNESS
    vec4 thicknessFromTexture = TEXRD(geometryThicknessSampler, vGeometryThicknessUV + uvOffset);
#endif

#ifdef DECAL
    vec4 decalFromTexture = texture2D(decalSampler, vDecalUV + uvOffset);
#endif

#ifdef SPECULAR_COLOR
    vec4 specularColorFromTexture = TEXRD(specularColorSampler, vSpecularColorUV + uvOffset);
#endif
// If the specular weight is coming from the specular color texture's alpha channel, don't sample the
// weight sampler to avoid redundant texture fetches.
#ifdef SPECULAR_WEIGHT
    #ifdef SPECULAR_WEIGHT_IN_ALPHA
        // If loaded from a glTF, the specular_weight is stored in the alpha channel.
        // Otherwise, it's expected to just be a greyscale texture.
        float specularWeightFromTexture = TEXRD(specularWeightSampler, vSpecularWeightUV + uvOffset).a;
    #else
        float specularWeightFromTexture = TEXRD(specularWeightSampler, vSpecularWeightUV + uvOffset).r;
    #endif
#endif

#if defined(ANISOTROPIC) || defined(FUZZ) || defined(REFRACTED_BACKGROUND) || defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING)
    #ifdef SCENE_VIEWPORT_INFO
        // the same noise at the same place in each viewport (eyes side by side in a framebuffer)
        vec3 noise = vec3(2.0) * TEXRD(blueNoiseSampler, (gl_FragCoord.xy - viewportInfo.xy) / 256.0).xyz - vec3(1.0);
    #else
        vec3 noise = vec3(2.0) * TEXRD(blueNoiseSampler, gl_FragCoord.xy / 256.0).xyz - vec3(1.0);
    #endif
#endif

// Initalize base layer properties from uniforms
base_color = vBaseColor.rgb;
#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
    base_color *= vColor.rgb;
#endif
base_color *= vec3(vBaseWeight);
alpha *= vBaseColor.a;
base_metalness = vReflectanceInfo.x;
base_diffuse_roughness = vBaseDiffuseRoughness;
specular_roughness = vReflectanceInfo.y;
specular_color = vSpecularColor.rgb;
specular_weight = vReflectanceInfo.a;
specular_ior = vReflectanceInfo.z;
specular_roughness_anisotropy = vSpecularAnisotropy.b;
geometry_tangent = vSpecularAnisotropy.rg;
geometry_thickness = vGeometryThickness;

// Apply texture values to base layer properties
#ifdef BASE_COLOR
    #ifdef BASE_COLOR_GAMMA
        base_color *= toLinearSpace(baseColorFromTexture.rgb);
    #else
        base_color *= baseColorFromTexture.rgb;
    #endif

    base_color *= vBaseColorInfos.y;
#endif

#ifdef BASE_WEIGHT
    base_color *= baseWeightFromTexture.r;
#endif

// _____________________________ Alpha Information _______________________________
// Alpha-tested coverage uses the geometry opacity texture, or else the base color texture alpha.
#ifdef GEOMETRY_OPACITY
    #ifdef GEOMETRY_OPACITY_FROM_TEXTURE_ALPHA
        alpha *= opacityFromTexture.a;
    #else
        alpha *= opacityFromTexture.r;
    #endif
    alpha *= vGeometryOpacityInfos.y;
#elif defined(BASE_COLOR) && defined(ALPHA_FROM_BASE_COLOR_TEXTURE)
    alpha *= baseColorFromTexture.a;
#endif

#ifdef GEOMETRY_THICKNESS
    #ifdef GEOMETRY_THICKNESS_FROM_GREEN_CHANNEL
        geometry_thickness *= thicknessFromTexture.g;
    #else
        geometry_thickness *= thicknessFromTexture.r;
    #endif
    geometry_thickness *= vGeometryThicknessInfos.y;
#endif

#ifdef ALPHATEST
    #if DEBUGMODE != 88
        if (alpha < ALPHATESTVALUE)
            discard;
    #endif
#endif

// Base color texture alpha next to a geometry opacity texture, and vertex or instance color alpha, only affect
// blending, after the alpha test, so they don't change which fragments an alpha test discards. They apply only
// when the transparency mode blends.
#if defined(ALPHABLEND) && defined(TRANSPARENCY_MODE_BLENDS)
    #if defined(BASE_COLOR) && defined(ALPHA_FROM_BASE_COLOR_TEXTURE) && defined(GEOMETRY_OPACITY)
        alpha *= baseColorFromTexture.a;
    #endif
    #if defined(VERTEXALPHA) || defined(INSTANCESCOLOR) && defined(INSTANCES)
        alpha *= vColor.a;
    #endif
#else
    // The surface is opaque where it is drawn: don't write its opacity, which would blend it with the canvas. A material
    // blended only to fade with the mesh visibility, which is applied later, still fades.
    alpha = 1.0;
#endif

#ifdef BASE_METALNESS
    #ifdef BASE_METALNESS_FROM_METALNESS_TEXTURE_BLUE
        base_metalness *= metallicFromTexture.b;
    #else
        base_metalness *= metallicFromTexture.r;
    #endif
#endif

#ifdef BASE_DIFFUSE_ROUGHNESS
    base_diffuse_roughness *= baseDiffuseRoughnessFromTexture * vBaseDiffuseRoughnessInfos.y;
#endif

#ifdef SPECULAR_COLOR
    #ifdef SPECULAR_COLOR_GAMMA
        specular_color *= toLinearSpace(specularColorFromTexture.rgb);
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
    vec2 tangentFromTexture = normalize(geometryTangentFromTexture.xy * 2.0 - 1.0);
    float tangent_angle_texture = atan(tangentFromTexture.y, tangentFromTexture.x);
    float tangent_angle_uniform = atan(geometry_tangent.y, geometry_tangent.x);
    float tangent_angle = tangent_angle_texture + tangent_angle_uniform;
    geometry_tangent = vec2(cos(tangent_angle), sin(tangent_angle));
}
#endif

#if defined(GEOMETRY_TANGENT) &&                                               \
    defined(SPECULAR_ROUGHNESS_ANISOTROPY_FROM_TANGENT_TEXTURE)
specular_roughness_anisotropy *= geometryTangentFromTexture.b;
#elif defined(SPECULAR_ROUGHNESS_ANISOTROPY)
    specular_roughness_anisotropy *= anisotropyFromTexture;
#endif

#ifdef DETAIL
    float detailRoughness = mix(0.5, detailColor.b, vDetailInfos.w);
    float loLerp = mix(0., specular_roughness, detailRoughness * 2.);
    float hiLerp = mix(specular_roughness, 1., (detailRoughness - 0.5) * 2.);
    specular_roughness = mix(loLerp, hiLerp, step(detailRoughness, 0.5));
#endif

#ifdef USE_GLTF_STYLE_ANISOTROPY
    float baseAlpha = specular_roughness * specular_roughness;

    // From glTF to OpenPBR
    float roughnessT = mix(baseAlpha, 1.0, specular_roughness_anisotropy * specular_roughness_anisotropy);
    float roughnessB = baseAlpha;
    specular_roughness_anisotropy = 1.0 - roughnessB / max(roughnessT, 0.00001);
    specular_roughness = sqrt(roughnessT / sqrt(2.0 / (1.0 + (1.0 - specular_roughness_anisotropy) * (1.0 - specular_roughness_anisotropy))));
#endif