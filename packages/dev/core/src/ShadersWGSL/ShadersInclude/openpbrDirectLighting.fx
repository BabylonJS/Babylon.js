#ifdef LIGHT{X}
{
    // The light's shadow scales its color before any lobe is evaluated, so every locally lit term is shadowed while
    // light scattered in from the irradiance texture, which carries its own shadowing, is not.
    // A shadow fallback can remove SHADOW{X} and with it the cascade index and debug color this reads.
    #if defined(SHADOW{X}) && defined(SHADOWCSMDEBUG{X})
        // Past the last cascade no debug color is written and the shadow keeps its neutral value.
        let lightShadow: vec3f = select(vec3f(shadow{X}), shadowDebug{X}, index{X} >= 0);
    #else
        let lightShadow: vec3f = vec3f(shadow{X});
    #endif
    let shadowedLightColor: vec3f = lightColor{X}.rgb * lightShadow;
    let shadowedLightSpecular: vec3f = light{X}.vLightSpecular.rgb * lightShadow;

    var slab_diffuse: vec3f = vec3f(0.f, 0.f, 0.f);
    var slab_translucent: vec3f = vec3f(0.f, 0.f, 0.f);
    var slab_glossy: vec3f = vec3f(0.f, 0.f, 0.f);
    var specularFresnel: f32 = 0.0f;
    var specularColoredFresnel: vec3f = vec3f(0.f, 0.f, 0.f);
    var slab_metal: vec3f = vec3f(0.f, 0.f, 0.f);
    var slab_coat: vec3f = vec3f(0.f, 0.f, 0.f);
    var coatFresnel: f32 = 0.0f;
    var slab_fuzz: vec3f = vec3f(0.f, 0.f, 0.f);
    var fuzzFresnel: f32 = 0.0f;

    // _____________________________ Geometry Information _____________________________

    // Diffuse Lobe
    #ifdef HEMILIGHT{X}
        slab_diffuse = computeHemisphericDiffuseLighting(preInfo{X}, shadowedLightColor, light{X}.vLightGround);
    #elif defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        slab_diffuse = computeAreaDiffuseLighting(preInfo{X}, shadowedLightColor);
    #else
        slab_diffuse = computeDiffuseLighting(preInfo{X}, shadowedLightColor);
    #endif

    #ifdef PROJECTEDLIGHTTEXTURE{X}
        slab_diffuse *= computeProjectionTextureDiffuseLighting(projectionLightTexture{X}, textureProjectionMatrix{X}, fragmentInputs.vPositionW);
    #endif

    #ifdef FUZZ
        let fuzzNdotH: f32 = max(dot(fuzzNormalW, preInfo{X}.H), 0.0f);
        let fuzzBrdf: vec3f = getFuzzBRDFLookup(fuzzNdotH, sqrt(fuzz_roughness));
    #endif

    #ifdef THIN_FILM
        let thin_film_desaturation_scale: f32 = (thin_film_ior - 1.0f) * sqrt(thin_film_thickness * 0.001f);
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
                let specularEnergyConservationFactor: f32 = getEnergyConservationFactor(vec3f(baseDielectricReflectance.F0), baseGeoInfo.environmentBrdf).x;
                slab_glossy *= specularEnergyConservationFactor;
                specularFresnel = min(specularFresnel * specularEnergyConservationFactor, 1.0f);
            #endif
        #endif
    #else
        // The light's radius broadens the base lobes (openpbrDirectLightingInit), so compensate the lobe drawn rather than the
        // material's. An anisotropic lobe takes the Ess of the isotropic lobe with its average slope, as MaterialX does.
        #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
            #ifdef ANISOTROPIC_BASE
                let baseLightRoughness: f32 = getAnisotropicAverageRoughness(preInfo{X}.roughness, baseGeoInfo.anisotropy);
            #else
                let baseLightRoughness: f32 = preInfo{X}.roughness;
            #endif
            let baseLightEnvironmentBrdf: vec3f = getBroadenedBRDFLookup(baseGeoInfo.environmentBrdf, baseGeoInfo.NdotV, specular_roughness, baseLightRoughness);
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
                var thinFilmDielectricFresnel: vec3f = evalIridescence(thin_film_outside_ior, thin_film_ior, preInfo{X}.VdotH, thin_film_thickness, vec3f(baseDielectricReflectance.F0));
                // Desaturate the thin film fresnel based on thickness and angle - this brings the results much
                // closer to path-tracing reference.
                thinFilmDielectricFresnel = mix(thinFilmDielectricFresnel, vec3f(dot(thinFilmDielectricFresnel, vec3f(0.3333f))), thin_film_desaturation_scale);
                specularColoredFresnel = mix(specularColoredFresnel, thinFilmDielectricFresnel * specular_color, thin_film_weight * thin_film_ior_scale);
            #endif
            // The lobe's uncolored Fresnel. With a thin film, the film's reflectance, mixed in by the film's weight like the
            // colored Fresnel above.
            #ifdef THIN_FILM
                var specularLobeFresnel: vec3f = mix(vec3f(specularFresnel), min(thinFilmDielectricFresnel, vec3f(1.0)), thin_film_weight * thin_film_ior_scale);
            #else
                var specularLobeFresnel: vec3f = vec3f(specularFresnel);
            #endif
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                // Multiple-scattering compensation (see the area light case), with the Fresnel for this light as F, like MaterialX.
                let specularEnergyConservationFactor: vec3f = getEnergyConservationFactor(specularLobeFresnel, baseLightEnvironmentBrdf);
                specularColoredFresnel *= specularEnergyConservationFactor;
                specularLobeFresnel = min(specularLobeFresnel * specularEnergyConservationFactor, vec3f(1.0f));
            #endif
            // The base below loses what the lobe reflects. As in the thin film IBL path, use the largest channel, so that no
            // channel gains energy. Without a thin film or compensation, this leaves specularFresnel as it is.
            specularFresnel = max(specularLobeFresnel.r, max(specularLobeFresnel.g, specularLobeFresnel.b));
        }
    #endif

    // Refraction Lobe
    #ifdef REFRACTED_LIGHTS
        var forwardScatteredLight: vec3f = vec3f(0.0f);
        #if AREALIGHT{X}
            // TODO
        #else
            {
                var preInfoTrans = preInfo{X};
                #ifdef SCATTERING
                    preInfoTrans.roughness = sqrt(sqrt(max(transmission_roughness_alpha, 0.05f)));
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
                    let refractNormalW: vec3f = viewDirectionW;
                #else
                    let refractNormalW: vec3f = normalW;
                #endif

                preInfoTrans.NdotL = 0.5f * max(dot(-refractNormalW, preInfoTrans.L), 0.0f) + 0.5f;

                #if defined(DISPERSION) && !defined(GEOMETRY_THIN_WALLED)
                    // This is a hack to try to boost the separation of the dispersion effect.
                    // Especially with refraction, this effect is very subtle and we might question
                    // if it's needed for analytical lights at all...
                    var dispersion_iors_local: vec3f = dispersion_iors;
                    let diff: f32 = min(dispersion_iors_local[2] - dispersion_iors_local[0], max(dispersion_iors_local[0] - 1.0f, 1.0f));
                    dispersion_iors_local[2] += diff;
                    dispersion_iors_local[0] -= diff;
                    for (var i: i32 = 0; i < 3; i++) {
                        let eta: f32 = 1.0f / dispersion_iors_local[i];
                #elif defined(GEOMETRY_THIN_WALLED)
                    let eta: f32 = 1.0f;
                #else
                    let eta: f32 = 1.0f / specular_ior;
                #endif
                    preInfoTrans.H = preInfoTrans.L + min(eta, 0.95f) * viewDirectionW;
                    let len2: f32 = dot(preInfoTrans.H, preInfoTrans.H);
                    if (len2 < 1e-6f) {
                        // Degenerate case: L == -V and etaI == etaT
                        preInfoTrans.H = preInfoTrans.L;
                    } else {
                        preInfoTrans.H = preInfoTrans.H * inverseSqrt(len2);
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
                    computeSpecularLighting(preInfoTrans, -refractNormalW, vec3f(1.0f), vec3f(1.0f), transmission_roughness_alpha, shadowedLightColor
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
                    forwardScatteredLight = mix(forwardScatteredLight, 0.25f * preInfoTrans.attenuation * shadowedLightColor, clamp(1.0f - pow(baseGeoInfo.NdotV, transmission_roughness_alpha), 0.0f, 1.0f));
                #endif

                #ifdef REFRACTED_BACKGROUND
                    // Scale the light refraction so that we only see it at higher roughnesses
                    // At low blurriness the transmitted light is mostly coming from the background geometry which are assumed
                    // to be in front of the direct lights.
                    // At high blurriness, the refracted light will be coming from more directions
                    // and so we want to include more of this indirect lighting.
                    #ifdef GEOMETRY_THIN_WALLED
                        forwardScatteredLight = mix(vec3f(0.0f), forwardScatteredLight.rgb, 0.2 * transmission_roughness_alpha);
                    #else
                        forwardScatteredLight = max(vec3f(0.0f), mix(vec3f(0.0f), forwardScatteredLight, transmission_roughness_alpha));
                    #endif
                #endif

                #ifdef SCATTERING
                
                    #if !defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) || defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER)
                        // Compute forward-scattered light that has been completely diffused. This will be used when
                        // scattering is very strong.
                        preInfoTrans.roughness = 1.0f;
                        let diffused_forward_scattered_light: vec3f = computeSpecularLighting(preInfoTrans, normalW, vec3f(1.0f), vec3f(1.0f), 1.0f, shadowedLightColor) * volume_absorption;
                    #endif

                    #ifdef GEOMETRY_THIN_WALLED
                        // Direct Transmission (aka forward-scattered light from back side) 
                        let forward_scattered_light: vec3f = forwardScatteredLight * transmission_tint * volumeParams.multi_scatter_color;
                        // Back Scattering
                        let back_scattered_light: vec3f = slab_diffuse * volumeParams.multi_scatter_color;
                        // Lerp between the back and forward scattering.
                        slab_translucent = mix(back_scattered_light, forward_scattered_light, 0.5f + 0.5f * volumeParams.anisotropy);
                    #else
                        
                        // Compute back-scattered light
                        let back_scattered_normal: vec3f = normalize(normalW + viewDirectionW);
                        preInfoTrans.NdotL = max(dot(back_scattered_normal, preInfoTrans.L), 0.0f);
                        preInfoTrans.NdotV = dot(back_scattered_normal, viewDirectionW);
                        preInfoTrans.H = normalize(viewDirectionW + preInfoTrans.L);
                        preInfoTrans.VdotH = clamp(dot(viewDirectionW, preInfoTrans.H), 0.0f, 1.0f);
                        preInfoTrans.roughness = 0.2f;
                        let back_scattered_light: vec3f = computeSpecularLighting(preInfoTrans, viewDirectionW, vec3f(1.0f), vec3f(0.08f), 0.0f, shadowedLightColor);
                        // Direct Transmission (aka forward-scattered light from back side)
                        let forward_scattered_light: vec3f = (forwardScatteredLight * volume_absorption);
                        
                        // Use the diffuse lobe as the isotropic scattered light component
                        let iso_scattered_light: vec3f = slab_diffuse;
                        // Back Scattering
                        let back_scattering: vec3f = mix(forward_scattered_light, forward_scattered_light + back_scattered_light * backscatter_color, iso_scatter_density);
                        // Iso Scattering
                        #if defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) && !defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_GBUFFER)
                            let iso_scattering: vec3f = mix(forward_scattered_light, scattered_light_from_irradiance_texture * volumeParams.multi_scatter_color, iso_scatter_density);
                        #else
                            let iso_scattering: vec3f = mix(forward_scattered_light, (diffused_forward_scattered_light + iso_scattered_light) * volumeParams.multi_scatter_color, iso_scatter_density);
                        #endif
                        // Lerp between the three based on the anisotropy
                        slab_translucent = mix(back_scattering, iso_scattering, back_to_iso_scattering_blend);
                        slab_translucent = mix(slab_translucent, forward_scattered_light, iso_to_forward_scattering_blend) * transmission_tint;
                    #endif
                #else
                    // Simple transmission without scattering
                    slab_translucent = forwardScatteredLight * transmission_tint * volume_absorption;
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
                var metalLobeFresnel: vec3f = getF82Specular(preInfo{X}.VdotH, baseConductorReflectance.coloredF0, baseConductorReflectance.coloredF90, specular_roughness);
                var coloredFresnel: vec3f = specular_weight * metalLobeFresnel;
            #else
                var metalLobeFresnel: vec3f = fresnelSchlickGGX(preInfo{X}.VdotH, baseConductorReflectance.coloredF0, baseConductorReflectance.coloredF90);
                var coloredFresnel: vec3f = metalLobeFresnel;
            #endif

            #ifdef THIN_FILM
                // getF82Specular clamps cos_theta = max(specular_roughness, VdotH) to prevent the
                // Schlick curve from reaching white for rough surfaces. Without the same clamp,
                // evalIridescence evaluates at VdotH=0 and returns 1.0 (Schlick F90=1), while the
                // F82 baseline evaluates at max(roughness, 0) = roughness — a much lower value.
                // Applying the same floor makes the thin film Fresnel match the F82 baseline magnitude.
                let thinFilmConductorAngle: f32 = max(preInfo{X}.VdotH, specular_roughness);
                var thinFilmConductorFresnel: vec3f = evalIridescence(thin_film_outside_ior, thin_film_ior, thinFilmConductorAngle, thin_film_thickness, baseConductorReflectance.coloredF0);
                // Desaturate the thin film fresnel based on thickness and angle - this brings the results much
                // closer to path-tracing reference.
                thinFilmConductorFresnel = mix(thinFilmConductorFresnel, vec3f(dot(thinFilmConductorFresnel, vec3f(0.3333f))), thin_film_desaturation_scale);
                coloredFresnel = mix(coloredFresnel, specular_weight * thinFilmConductorFresnel, thin_film_weight * thin_film_ior_scale);
                metalLobeFresnel = mix(metalLobeFresnel, thinFilmConductorFresnel, thin_film_weight * thin_film_ior_scale);
            #endif

            #ifdef ANISOTROPIC_BASE
                slab_metal = computeAnisotropicSpecularLighting(preInfo{X}, viewDirectionW, normalW, baseGeoInfo.anisotropicTangent, baseGeoInfo.anisotropicBitangent, baseGeoInfo.anisotropy, shadowedLightColor) * coloredFresnel;
            #else
                slab_metal = computeSpecularLighting(preInfo{X}, normalW, vec3f(1.0f), coloredFresnel, specular_roughness, shadowedLightColor);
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
                vec3f(coatReflectance.F0),
                vec3f(coatReflectance.F90)
            );
            coatFresnel = computeOpenPBRAreaFresnel(preInfoCoat{X}, coatReflectance.F0, coatReflectance.F90);
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                let coatEnergyConservationFactor: f32 = getEnergyConservationFactor(vec3f(coatReflectance.F0), coatGeoInfo.environmentBrdf).x;
                slab_coat *= coatEnergyConservationFactor;
                coatFresnel = min(coatFresnel * coatEnergyConservationFactor, 1.0f);
            #endif
        #endif
    #else
        {
            #ifdef ANISOTROPIC_COAT
                slab_coat = computeAnisotropicSpecularLighting(preInfoCoat{X}, viewDirectionW, coatNormalW, 
                    coatGeoInfo.anisotropicTangent, coatGeoInfo.anisotropicBitangent, coatGeoInfo.anisotropy, 
                    shadowedLightColor);
            #else
                slab_coat = computeSpecularLighting(preInfoCoat{X}, coatNormalW, vec3f(coatReflectance.F0), vec3f(1.0f), coat_roughness, shadowedLightColor);
            #endif

            // The Fresnel of the microfacets that reflect the light, at V.H like the base lobes.
            coatFresnel = fresnelSchlickGGX(preInfoCoat{X}.VdotH, coatReflectance.F0, coatReflectance.F90);
            #if defined(MS_BRDF_ENERGY_CONSERVATION) && defined(ENVIRONMENTBRDF)
                // The lobe drawn, broadened by the light's radius like the base lobes, and averaged if anisotropic.
                #ifdef ANISOTROPIC_COAT
                    let coatLightRoughness: f32 = getAnisotropicAverageRoughness(preInfoCoat{X}.roughness, coatGeoInfo.anisotropy);
                #else
                    let coatLightRoughness: f32 = preInfoCoat{X}.roughness;
                #endif
                let coatLightEnvironmentBrdf: vec3f = getBroadenedBRDFLookup(coatGeoInfo.environmentBrdf, coatGeoInfo.NdotV, coat_roughness, coatLightRoughness);
                // layer() weights the coat lobe and attenuates the base by the same Fresnel.
                coatFresnel = min(coatFresnel * getEnergyConservationFactor(vec3f(coatFresnel), coatLightEnvironmentBrdf).x, 1.0f);
            #endif
        }
    #endif

    var coatAbsorption = vec3f(1.0f);
    if (coat_weight > 0.0) {
        // __________ Coat Darkening _____________
        let cosTheta_view: f32 = max(preInfoCoat{X}.NdotV, 0.001f);
        let cosTheta_light: f32 = max(preInfoCoat{X}.NdotL, 0.001f);

        // Fresnel reflectance for view direction
        let fresnel_view: f32 = coatReflectance.F0 + (1.0f - coatReflectance.F0) * pow(1.0f - cosTheta_view, 5.0);

        // Fresnel reflectance for light direction
        let fresnel_light: f32 = coatReflectance.F0 + (1.0f - coatReflectance.F0) * pow(1.0f - cosTheta_light, 5.0);

        // Average reflectance for the round trip (light in, view out)
        let averageReflectance: f32 = (fresnel_view + fresnel_light) * 0.5;

        // Calculate transmission through multiple internal reflections
        // This uses the geometric series for infinite reflections:
        // T = (1-R) / (1 + R + R² + R³ + ...) = (1-R) / (1/(1-R)) = (1-R)²
        var darkened_transmission: f32 = (1.0f - averageReflectance) / (1.0f + averageReflectance);
        darkened_transmission = mix(1.0f, darkened_transmission, coat_darkening);

        // View-dependent coat absorption.
        // At normal incidence, coat absorption is simply the coat_color.
        // At grazing angles, there is increased darkening and saturation.
        var sin2: f32 = 1.0f - coatGeoInfo.NdotV * coatGeoInfo.NdotV;
        // Divide by the square of the relative IOR (eta) of the incident medium and coat. This
        // is just coat_ior since the incident medium is air (IOR = 1.0).
        sin2 = sin2 / (coat_ior * coat_ior) * coat_weight;
        let cos_t: f32 = sqrt(1.0f - sin2);
        let coatPathLength = 1.0f / cos_t;
        // Scale the optical path length by coat_weight (thickness model) so that
        // a strongly-absorbing coat_color retains significant color at reduced weight.
        let effectivePathLength = coatPathLength * coat_weight;
        let colored_transmission: vec3f = pow(coat_color, vec3f(effectivePathLength));
        coatAbsorption = colored_transmission * mix(1.0f, darkened_transmission, coat_weight);
    }

    #ifdef FUZZ
        fuzzFresnel = fuzzBrdf.z;
        let fuzzNormalW = mix(normalW, coatNormalW, coat_weight);
        let fuzzNdotV: f32 = max(dot(fuzzNormalW, viewDirectionW.xyz), 0.0f);
        let fuzzNdotL: f32 = max(dot(fuzzNormalW, preInfo{X}.L), 0.0);
        slab_fuzz = shadowedLightColor * preInfo{X}.attenuation * evalFuzz(preInfo{X}.L, fuzzNdotL, fuzzNdotV, fuzzTangent, fuzzBitangent, fuzzBrdf);
    #else
        let fuzz_color = vec3f(0.0);
    #endif

    #if defined(PREPASS_IRRADIANCE) || DEBUGMODE == 50
        total_direct_diffuse += slab_diffuse;
    #endif
    let material_dielectric_base: vec3f = mix(slab_diffuse * base_color.rgb, slab_translucent, surface_translucency_weight);
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        let material_dielectric_gloss: vec3f = material_dielectric_base * (1.0f - specularFresnel) + slab_glossy;
    #else
        let material_dielectric_gloss: vec3f = material_dielectric_base * (1.0f - specularFresnel) + slab_glossy * specularColoredFresnel;
    #endif
    let material_base_substrate: vec3f = mix(material_dielectric_gloss, slab_metal, base_metalness);
    #if DEBUGMODE == 51
        // The base's specular lobes alone: its substrate without the diffuse and translucent light.
        total_direct_specular += material_base_substrate - material_dielectric_base * (1.0 - specularFresnel) * (1.0 - base_metalness);
    #endif
    #if defined(AREALIGHT{X}) && defined(AREALIGHTUSED) && defined(AREALIGHTSUPPORTED)
        let material_coated_base: vec3f = material_base_substrate * coatAbsorption * (1.0f - coatFresnel) + slab_coat;
    #else
        let material_coated_base: vec3f = layer(material_base_substrate, slab_coat, coatFresnel, coatAbsorption, vec3f(1.0f));
    #endif
    material_surface_direct += layer(material_coated_base, slab_fuzz, fuzzFresnel * fuzz_weight, vec3f(1.0f), fuzz_color);
}
#endif