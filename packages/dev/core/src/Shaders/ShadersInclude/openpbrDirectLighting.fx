#ifdef LIGHT{X}
{
    // The light's shadow scales its color before any lobe is evaluated, so every locally lit term is shadowed while
    // light scattered in from the irradiance texture, which carries its own shadowing, is not.
    // A shadow fallback can remove SHADOW{X} and with it the cascade index and debug color this reads.
    #if defined(SHADOW{X}) && defined(SHADOWCSMDEBUG{X})
        // Past the last cascade no debug color is written and the shadow keeps its neutral value.
        vec3 lightShadow = index{X} >= 0 ? shadowDebug{X} : vec3(shadow{X});
    #else
        vec3 lightShadow = vec3(shadow{X});
    #endif
    vec3 shadowedLightColor = lightColor{X}.rgb * lightShadow;
    vec3 shadowedLightSpecular = light{X}.vLightSpecular.rgb * lightShadow;

    vec3 slab_diffuse = vec3(0., 0., 0.);
    vec3 slab_translucent = vec3(0., 0., 0.);
    // The part of slab_translucent that passes straight through the base, which coat darkening leaves alone.
    vec3 slab_translucent_forward = vec3(0., 0., 0.);
    vec3 slab_glossy = vec3(0., 0., 0.);
    float specularFresnel = 0.0;
    vec3 specularColoredFresnel = vec3(0., 0., 0.);
    vec3 slab_metal = vec3(0., 0., 0.);
    vec3 slab_coat = vec3(0., 0., 0.);
    float coatFresnel = 0.0;
    vec3 slab_fuzz = vec3(0., 0., 0.);
    float fuzzFresnel = 0.0;

    // Diffuse Lobe
    #ifdef HEMILIGHT{X}
        slab_diffuse = computeHemisphericDiffuseLighting(preInfo{X}, shadowedLightColor, light{X}.vLightGround);
    #elif defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        slab_diffuse = computeAreaDiffuseLighting(preInfo{X}, shadowedLightColor);
    #else
        slab_diffuse = computeDiffuseLighting(preInfo{X}, shadowedLightColor);
    #endif

    #ifdef PROJECTEDLIGHTTEXTURE{X}
        slab_diffuse *= computeProjectionTextureDiffuseLighting(projectionLightTexture{X}, textureProjectionMatrix{X}, vPositionW);
    #endif

    #ifdef FUZZ
        float fuzzNdotH = max(dot(fuzzNormalW, preInfo{X}.H), 0.0);
        vec3 fuzzBrdf = getFuzzBRDFLookup(fuzzNdotH, sqrt(fuzz_roughness));
    #endif

    #ifdef THIN_FILM
        float thin_film_desaturation_scale = (thin_film_ior - 1.0) * sqrt(thin_film_thickness * 0.001);
    #endif

    // Specular Lobe
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        // The LTC specular helpers, and the preLightingInfo terms they read, only exist with SPECULARTERM.
        #ifdef SPECULARTERM
            slab_glossy = computeAreaSpecularLighting(
                preInfo{X},
                shadowedLightSpecular,
                baseDielectricReflectance.coloredF0,
                baseDielectricReflectance.coloredF90
            );
            specularFresnel = computeOpenPBRAreaFresnel(preInfo{X}, baseDielectricReflectance.F0, baseDielectricReflectance.F90);
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                // GGX only models single scattering, so its lobes lose energy as roughness grows. Like MaterialX
                // (mx_ggx_energy_compensation, Turquin 2019), scale each lobe by 1 + F (1 - Ess) / Ess, with Ess from the
                // BRDF LUT, and attenuate the layer below by the same factor. Under an area light, the LTC integrates the
                // Fresnel over the light, so the lobe's normal-incidence reflectance stands in for F.
                float specularEnergyConservationFactor = getEnergyConservationFactor(vec3(baseDielectricReflectance.F0), baseGeoInfo.environmentBrdf).x;
                slab_glossy *= specularEnergyConservationFactor;
                specularFresnel = min(specularFresnel * specularEnergyConservationFactor, 1.0);
            #endif
        #endif
    #else
        // The light's radius broadens the base lobes (openpbrDirectLightingInit), so compensate the lobe drawn rather than the
        // material's. An anisotropic lobe takes the Ess of the isotropic lobe with its average slope, as MaterialX does.
        #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
            #ifdef ANISOTROPIC_BASE
                float baseLightRoughness = getAnisotropicAverageRoughness(preInfo{X}.roughness, baseGeoInfo.anisotropy);
            #else
                float baseLightRoughness = preInfo{X}.roughness;
            #endif
            vec3 baseLightEnvironmentBrdf = getBroadenedBRDFLookup(baseGeoInfo.environmentBrdf, baseGeoInfo.NdotV, specular_roughness, baseLightRoughness);
        #endif
        {
            #ifdef ANISOTROPIC_BASE
                slab_glossy = computeAnisotropicSpecularLighting(preInfo{X}, viewDirectionW, normalW, 
                    baseGeoInfo.anisotropicTangent, baseGeoInfo.anisotropicBitangent, baseGeoInfo.anisotropy, 
                    shadowedLightColor);
            #else
                // We're passing in vec3(1.0) for both F0 and F90 here because the actual Fresnel is computed below
                // Also computeSpecularLighting does some iridescence work using these values that we don't want.
                slab_glossy = computeSpecularLighting(preInfo{X}, normalW, vec3(1.0), vec3(1.0), specular_roughness, shadowedLightColor);
            #endif
            specularFresnel = fresnelSchlickGGX(preInfo{X}.VdotH, baseDielectricReflectance.F0, baseDielectricReflectance.F90);
            specularColoredFresnel = specularFresnel * specular_color;
            
            #ifdef THIN_FILM
                // evalIridescence recovers IOR from baseDielectricReflectance.F0 internally.
                // F0 already bakes in specular_weight as mix(0, F0_ior, weight), so the
                // specular_weight → thin-film-strength relationship is preserved. The maxR1
                // guard inside evalIridescence suppresses spurious colour when film IOR matches
                // the substrate IOR (e.g. specular_ior == thin_film_ior at weight=1).
                vec3 thinFilmDielectricFresnel = evalIridescence(thin_film_outside_ior, thin_film_ior, preInfo{X}.VdotH, thin_film_thickness, vec3(baseDielectricReflectance.F0));
                // Desaturate the thin film fresnel based on thickness and angle - this brings the results much
                // closer to path-tracing reference.
                thinFilmDielectricFresnel = mix(thinFilmDielectricFresnel, vec3(dot(thinFilmDielectricFresnel, vec3(0.3333))), thin_film_desaturation_scale);
                specularColoredFresnel = mix(specularColoredFresnel, thinFilmDielectricFresnel * specular_color, thin_film_weight * thin_film_ior_scale);
            #endif
            // The lobe's uncolored Fresnel. With a thin film, the film's reflectance, mixed in by the film's weight like the
            // colored Fresnel above.
            #ifdef THIN_FILM
                vec3 specularLobeFresnel = mix(vec3(specularFresnel), min(thinFilmDielectricFresnel, vec3(1.0)), thin_film_weight * thin_film_ior_scale);
            #else
                vec3 specularLobeFresnel = vec3(specularFresnel);
            #endif
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                // Multiple-scattering compensation (see the area light case), with the Fresnel for this light as F, like MaterialX.
                vec3 specularEnergyConservationFactor = getEnergyConservationFactor(specularLobeFresnel, baseLightEnvironmentBrdf);
                specularColoredFresnel *= specularEnergyConservationFactor;
                specularLobeFresnel = min(specularLobeFresnel * specularEnergyConservationFactor, vec3(1.0));
            #endif
            // The base below loses what the lobe reflects. As in the thin film IBL path, use the largest channel, so that no
            // channel gains energy. Without a thin film or compensation, this leaves specularFresnel as it is.
            specularFresnel = max(specularLobeFresnel.r, max(specularLobeFresnel.g, specularLobeFresnel.b));
        }
    #endif

    // Refraction Lobe
    #ifdef REFRACTED_LIGHTS
        vec3 forwardScatteredLight = vec3(0.0);
        #if AREALIGHT{X}
            // TODO
        #else
            {
                preLightingInfo preInfoTrans = preInfo{X};
                #ifdef SCATTERING
                    preInfoTrans.roughness = sqrt(sqrt(max(transmission_roughness_alpha, 0.05)));
                #else
                    preInfoTrans.roughness = transmission_roughness;
                #endif
                // On the side of the surface facing away from the light, we'll modify
                // the VdotH used for the Fresnel calculation. This is to avoid the maxed-out
                // Fresnel from obscuring the transmitted light.
                if (preInfoTrans.NdotLUnclamped <= 0.0) {
                    specularFresnel = 0.0;
                    specularColoredFresnel = specularFresnel * specular_color;
                }

                #ifdef GEOMETRY_THIN_WALLED
                    vec3 refractNormalW = viewDirectionW;
                #else
                    vec3 refractNormalW = normalW;
                #endif

                preInfoTrans.NdotL = 0.5 * max(dot(-refractNormalW, preInfoTrans.L), 0.0) + 0.5;

                #if defined(DISPERSION) && !defined(GEOMETRY_THIN_WALLED)
                    // This is a hack to try to boost the separation of the dispersion effect.
                    // Especially with refraction, this effect is very subtle and we might question
                    // if it's needed for analytical lights at all...
                    // Spread a copy: dispersion_iors is shared by every light, so spreading it in place would widen it again for each one.
                    vec3 dispersion_iors_local = dispersion_iors;
                    float diff = min(dispersion_iors_local[2] - dispersion_iors_local[0], max(dispersion_iors_local[0] - 1.0, 1.0));
                    dispersion_iors_local[2] += diff;
                    dispersion_iors_local[0] -= diff;
                    for (int i = 0; i < 3; i++) {
                        float eta = 1.0 / dispersion_iors_local[i];
                #elif defined(GEOMETRY_THIN_WALLED)
                    float eta = 1.0;
                #else
                    float eta = 1.0 / specular_ior;
                #endif
                    preInfoTrans.H = preInfoTrans.L + min(eta, 0.95) * viewDirectionW;
                    float len2 = dot(preInfoTrans.H, preInfoTrans.H);
                    if (len2 < 1e-6) {
                        // Degenerate case: L == -V and etaI == etaT
                        preInfoTrans.H = preInfoTrans.L;
                    } else {
                        preInfoTrans.H = preInfoTrans.H * inversesqrt(len2);
                    }
                    #ifdef ANISOTROPIC_BASE
                        preInfoTrans.H = -preInfoTrans.H;
                    #endif
                    preInfoTrans.VdotH = dot(viewDirectionW, preInfoTrans.H);
                
                #if defined(DISPERSION) && !defined(GEOMETRY_THIN_WALLED)
                    forwardScatteredLight[i] += 
                #else
                    forwardScatteredLight += 
                #endif
                
                #if defined(ANISOTROPIC_BASE)
                    computeAnisotropicSpecularLighting(preInfoTrans, viewDirectionW, refractNormalW, 
                        baseGeoInfo.anisotropicTangent, baseGeoInfo.anisotropicBitangent, baseGeoInfo.anisotropy, 
                        shadowedLightColor
                #else
                    // We're passing in vec3(1.0) for both F0 and F90 here because the actual Fresnel is computed below
                    // Also computeSpecularLighting does some legacy iridescence work using these values that we don't want.
                    computeSpecularLighting(preInfoTrans, -refractNormalW, vec3(1.0), vec3(1.0), transmission_roughness_alpha, shadowedLightColor
                #endif
                #if defined(DISPERSION) && !defined(GEOMETRY_THIN_WALLED)
                    )[i];
                }
                #else
                    );
                #endif

                // Empirical scattered light contribution for transmission
                // As roughness increases, we add a small ambient term to simulate scattering of internal reflections
                // This only makes sense for solid materials, so we skip it for thin-walled geometry.
                #if !defined(GEOMETRY_THIN_WALLED)
                    forwardScatteredLight = mix(forwardScatteredLight, 0.25 * preInfoTrans.attenuation * shadowedLightColor, clamp(1.0 - pow(baseGeoInfo.NdotV, transmission_roughness_alpha), 0.0, 1.0));
                #endif

                #ifdef REFRACTED_BACKGROUND
                    // Scale the light refraction so that we only see it at higher roughnesses
                    // At low blurriness the transmitted light is mostly coming from the background geometry which are assumed
                    // to be in front of the direct lights.
                    // At high blurriness, the refracted light will be coming from more directions
                    // and so we want to include more of this indirect lighting.
                    #ifdef GEOMETRY_THIN_WALLED
                        forwardScatteredLight = mix(vec3(0.0), forwardScatteredLight.rgb, 0.2 * transmission_roughness_alpha);
                    #else
                        forwardScatteredLight = max(vec3(0.0), mix(vec3(0.0), forwardScatteredLight, transmission_roughness_alpha));
                    #endif
                #endif

                #ifdef SCATTERING
                
                    #if !defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) || defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER)
                        // Compute forward-scattered light that has been completely diffused. This will be used when
                        // scattering is very strong.
                        preInfoTrans.roughness = 1.0;
                        vec3 diffused_forward_scattered_light = computeSpecularLighting(preInfoTrans, normalW, vec3(1.0), vec3(1.0), 1.0, shadowedLightColor) * volume_absorption;
                    #endif

                    #ifdef GEOMETRY_THIN_WALLED
                        // Direct Transmission (aka forward-scattered light from back side) 
                        vec3 forward_scattered_light = forwardScatteredLight * transmission_tint * volumeParams.multi_scatter_color;
                        // Back Scattering
                        vec3 back_scattered_light = slab_diffuse * volumeParams.multi_scatter_color;
                        // Lerp between the back and forward scattering.
                        slab_translucent = mix(back_scattered_light, forward_scattered_light, 0.5 + 0.5 * volumeParams.anisotropy);
                        slab_translucent_forward = forward_scattered_light * (0.5 + 0.5 * volumeParams.anisotropy);
                    #else
                        
                        // Compute back-scattered light
                        vec3 back_scattered_normal = normalize(normalW + viewDirectionW);
                        preInfoTrans.NdotL = max(dot(back_scattered_normal, preInfoTrans.L), 0.0);
                        preInfoTrans.NdotV = dot(back_scattered_normal, viewDirectionW);
                        preInfoTrans.H = normalize(viewDirectionW + preInfoTrans.L);
                        preInfoTrans.VdotH = clamp(dot(viewDirectionW, preInfoTrans.H), 0.0, 1.0);
                        preInfoTrans.roughness = 0.2;
                        vec3 back_scattered_light = computeSpecularLighting(preInfoTrans, viewDirectionW, vec3(1.0), vec3(0.08), 0.0, shadowedLightColor);
                        // Direct Transmission (aka forward-scattered light from back side)
                        vec3 forward_scattered_light = (forwardScatteredLight * volume_absorption);
                        
                        // Use the diffuse lobe as the isotropic scattered light component
                        vec3 iso_scattered_light = slab_diffuse;
                        // Back Scattering
                        vec3 back_scattering = mix(forward_scattered_light, forward_scattered_light + back_scattered_light * backscatter_color, iso_scatter_density);
                        // Iso Scattering
                        #if defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) && !defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER)
                            vec3 iso_scattering = mix(forward_scattered_light, scattered_light_from_irradiance_texture * volumeParams.multi_scatter_color, iso_scatter_density);
                        #else
                            vec3 iso_scattering = mix(forward_scattered_light, (diffused_forward_scattered_light + iso_scattered_light) * volumeParams.multi_scatter_color, iso_scatter_density);
                        #endif
                        // Lerp between the three based on the anisotropy
                        slab_translucent = mix(back_scattering, iso_scattering, back_to_iso_scattering_blend);
                        slab_translucent = mix(slab_translucent, forward_scattered_light, iso_to_forward_scattering_blend) * transmission_tint;
                        // The same blend without the scattered light leaves the part that passed straight through.
                        slab_translucent_forward = mix(mix(forward_scattered_light, (1.0 - iso_scatter_density) * forward_scattered_light, back_to_iso_scattering_blend), forward_scattered_light, iso_to_forward_scattering_blend) * transmission_tint;
                    #endif
                #else
                    // Simple transmission without scattering
                    slab_translucent = forwardScatteredLight * transmission_tint * volume_absorption;
                    slab_translucent_forward = slab_translucent;
                #endif
            }
        #endif
    #endif

    // Metal Lobe
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        #ifdef SPECULARTERM
            #if CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR
                slab_metal = specular_weight * computeOpenPBRAreaConductorSpecularLighting(
                    preInfo{X},
                    shadowedLightSpecular,
                    baseConductorReflectance.coloredF0,
                    baseConductorReflectance.coloredF90
                );
            #else
                slab_metal = computeAreaSpecularLighting(
                    preInfo{X},
                    shadowedLightSpecular,
                    baseConductorReflectance.coloredF0,
                    baseConductorReflectance.coloredF90
                );
            #endif
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                slab_metal *= getEnergyConservationFactor(baseConductorReflectance.coloredF0, baseGeoInfo.environmentBrdf);
            #endif
        #endif
    #else
        {
            // For OpenPBR, we use the F82 specular model for metallic materials and mix with the
            // usual Schlick lobe.
            #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
                vec3 metalLobeFresnel = getF82Specular(preInfo{X}.VdotH, baseConductorReflectance.coloredF0, baseConductorReflectance.coloredF90, specular_roughness);
                vec3 coloredFresnel = specular_weight * metalLobeFresnel;
            #else
                vec3 metalLobeFresnel = fresnelSchlickGGX(preInfo{X}.VdotH, baseConductorReflectance.coloredF0, baseConductorReflectance.coloredF90);
                vec3 coloredFresnel = metalLobeFresnel;
            #endif

            #ifdef THIN_FILM
                // getF82Specular clamps cos_theta = max(specular_roughness, VdotH) to prevent the
                // Schlick curve from reaching white for rough surfaces. Without the same clamp,
                // evalIridescence evaluates at VdotH=0 and returns 1.0 (Schlick F90=1), while the
                // F82 baseline evaluates at max(roughness, 0) = roughness — a much lower value.
                // Applying the same floor makes the thin film Fresnel match the F82 baseline magnitude.
                float thinFilmConductorAngle = max(preInfo{X}.VdotH, specular_roughness);
                vec3 thinFilmConductorFresnel = evalIridescence(thin_film_outside_ior, thin_film_ior, thinFilmConductorAngle, thin_film_thickness, baseConductorReflectance.coloredF0);
                // Desaturate the thin film fresnel based on thickness and angle - this brings the results much
                // closer to path-tracing reference.
                thinFilmConductorFresnel = mix(thinFilmConductorFresnel, vec3(dot(thinFilmConductorFresnel, vec3(0.3333))), thin_film_desaturation_scale);
                coloredFresnel = mix(coloredFresnel, specular_weight * thinFilmConductorFresnel, thin_film_weight * thin_film_ior_scale);
                metalLobeFresnel = mix(metalLobeFresnel, thinFilmConductorFresnel, thin_film_weight * thin_film_ior_scale);
            #endif

            #ifdef ANISOTROPIC_BASE
                slab_metal = computeAnisotropicSpecularLighting(preInfo{X}, viewDirectionW, normalW, baseGeoInfo.anisotropicTangent, baseGeoInfo.anisotropicBitangent, baseGeoInfo.anisotropy, shadowedLightColor) * coloredFresnel;
            #else
                slab_metal = computeSpecularLighting(preInfo{X}, normalW, vec3(1.0), coloredFresnel, specular_roughness, shadowedLightColor);
            #endif
            // Compensate with the lobe's Fresnel before the specular weight, which coloredFresnel already applies once, so that
            // the lobe stays linear in the weight.
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                slab_metal *= getEnergyConservationFactor(metalLobeFresnel, baseLightEnvironmentBrdf);
            #endif
        }
    #endif

    // Coat Lobe
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        #ifdef SPECULARTERM
            slab_coat = computeAreaSpecularLighting(
                preInfoCoat{X},
                shadowedLightSpecular,
                vec3(coatReflectance.F0),
                vec3(coatReflectance.F90)
            );
            coatFresnel = computeOpenPBRAreaFresnel(preInfoCoat{X}, coatReflectance.F0, coatReflectance.F90);
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                float coatEnergyConservationFactor = getEnergyConservationFactor(vec3(coatReflectance.F0), coatGeoInfo.environmentBrdf).x;
                slab_coat *= coatEnergyConservationFactor;
                coatFresnel = min(coatFresnel * coatEnergyConservationFactor, 1.0);
            #endif
        #endif
    #else
        {
            #ifdef ANISOTROPIC_COAT
                slab_coat = computeAnisotropicSpecularLighting(preInfoCoat{X}, viewDirectionW, coatNormalW, 
                    coatGeoInfo.anisotropicTangent, coatGeoInfo.anisotropicBitangent, coatGeoInfo.anisotropy, 
                    shadowedLightColor);
            #else
                slab_coat = computeSpecularLighting(preInfoCoat{X}, coatNormalW, vec3(coatReflectance.F0), vec3(1.0), coat_roughness, shadowedLightColor);
            #endif

            // The Fresnel of the microfacets that reflect the light, at V.H like the base lobes.
            coatFresnel = fresnelSchlickGGX(preInfoCoat{X}.VdotH, coatReflectance.F0, coatReflectance.F90);
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                // The lobe drawn, broadened by the light's radius like the base lobes, and averaged if anisotropic.
                #ifdef ANISOTROPIC_COAT
                    float coatLightRoughness = getAnisotropicAverageRoughness(preInfoCoat{X}.roughness, coatGeoInfo.anisotropy);
                #else
                    float coatLightRoughness = preInfoCoat{X}.roughness;
                #endif
                vec3 coatLightEnvironmentBrdf = getBroadenedBRDFLookup(coatGeoInfo.environmentBrdf, coatGeoInfo.NdotV, coat_roughness, coatLightRoughness);
                // layer() weights the coat lobe and attenuates the base by the same Fresnel.
                coatFresnel = min(coatFresnel * getEnergyConservationFactor(vec3(coatFresnel), coatLightEnvironmentBrdf).x, 1.0);
            #endif
        }
    #endif

    vec3 coatAbsorption = vec3(1.0);
    if (coat_weight > 0.0) {
        float cosTheta_view = max(preInfoCoat{X}.NdotV, 0.001);

        // View-dependent coat absorption.
        // At normal incidence, coat absorption is simply the coat_color.
        // At grazing angles, there is increased darkening and saturation.
        float sin2 = 1.0 - cosTheta_view * cosTheta_view;
        // Divide by the square of the relative IOR (eta) of the incident medium and coat. This
        // is just coat_ior since the incident medium is air (IOR = 1.0).
        sin2 = sin2 / (coat_ior * coat_ior) * coat_weight;
        float cos_t = sqrt(1.0 - sin2);
        float coatPathLength = 1.0 / cos_t;
        // Scale the optical path length by coat_weight (thickness model) so that
        // a strongly-absorbing coat_color retains significant color at reduced weight,
        // matching the Beer-Lambert expectation. Using a linear mix of the final
        // absorption value instead would rapidly bleach the color toward white at
        // half-weight for any strongly absorbing coat_color.
        float effectivePathLength = coatPathLength * coat_weight;
        vec3 colored_transmission = pow(coat_color, vec3(effectivePathLength));
        coatAbsorption = colored_transmission;
    }

    #ifdef FUZZ
        fuzzFresnel = fuzzBrdf.z;
        vec3 fuzzNormalW = mix(normalW, coatNormalW, coat_weight);
        float fuzzNdotV = max(dot(fuzzNormalW, viewDirectionW.xyz), 0.0);
        float fuzzNdotL = max(dot(fuzzNormalW, preInfo{X}.L), 0.0);
        slab_fuzz = shadowedLightColor * preInfo{X}.attenuation * evalFuzz(preInfo{X}.L, fuzzNdotL, fuzzNdotV, fuzzTangent, fuzzBitangent, fuzzBrdf);
    #else
        vec3 fuzz_color = vec3(0.0);
    #endif

    #if defined(PREPASS_IRRADIANCE) || DEBUGMODE == 50
        total_direct_diffuse += slab_diffuse;
    #endif
    // Coat darkening scales the light the base reflects or scatters back, but not the light that passes straight through
    // its transmission slab.
    vec3 material_dielectric_base = mix(slab_diffuse * base_color.rgb * coat_base_darkening, mix(slab_translucent_forward * coat_darkening_transmission_share, slab_translucent, coat_base_darkening), surface_translucency_weight);
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        vec3 material_dielectric_gloss = material_dielectric_base * (1.0 - specularFresnel) + slab_glossy * coat_base_darkening;
    #else
        vec3 material_dielectric_gloss = material_dielectric_base * (1.0 - specularFresnel) + slab_glossy * specularColoredFresnel * coat_base_darkening;
    #endif
    vec3 material_base_substrate = mix(material_dielectric_gloss, slab_metal * coat_base_darkening, base_metalness);
    #if DEBUGMODE == 51
        // The base's specular lobes alone: its substrate without the diffuse and translucent light.
        total_direct_specular += material_base_substrate - material_dielectric_base * (1.0 - specularFresnel) * (1.0 - base_metalness);
    #endif
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        vec3 material_coated_base = material_base_substrate * coatAbsorption * (1.0 - coatFresnel) + slab_coat;
    #else
        vec3 material_coated_base = layer(material_base_substrate, slab_coat, coatFresnel, coatAbsorption, vec3(1.0));
    #endif
    material_surface_direct += layer(material_coated_base, slab_fuzz, fuzzFresnel * fuzz_weight, vec3(1.0), fuzz_color);
}
#endif