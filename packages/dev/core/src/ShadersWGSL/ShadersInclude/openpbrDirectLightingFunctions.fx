#ifdef MS_BRDF_ENERGY_CONSERVATION
    // The directional albedo of a GGX lobe with a white Fresnel, by the analytic fit of MaterialX
    // (mx_ggx_dir_albedo_analytic). alpha is the squared roughness.
    fn getGGXDirectionalAlbedoAnalytic(NdotV: f32, alpha: f32) -> f32 {
        let x: f32 = NdotV;
        let y: f32 = alpha;
        let x2: f32 = x * x;
        let y2: f32 = y * y;
        let r: vec4f = vec4f(0.1003, 0.9345, 1.0, 1.0) +
                       vec4f(-0.6303, -2.323, -1.765, 0.2281) * x +
                       vec4f(9.748, 2.229, 8.263, 15.94) * y +
                       vec4f(-2.038, -3.748, 11.53, -55.83) * x * y +
                       vec4f(29.34, 1.424, 28.96, 13.08) * x2 +
                       vec4f(-8.245, -0.7684, -7.507, 41.26) * y2 +
                       vec4f(-26.44, 1.436, -36.11, 54.9) * x2 * y +
                       vec4f(19.99, 0.2913, 15.86, 300.2) * x * y2 +
                       vec4f(-5.448, 0.6286, 33.37, -285.1) * x2 * y2;
        let AB: vec2f = clamp(r.xy / r.zw, vec2f(0.0), vec2f(1.0));
        return AB.x + AB.y;
    }

    // The BRDF lookup for a GGX lobe that a punctual light broadens from roughness to lightRoughness
    // (adjustRoughnessFromLightProperties), or that anisotropy narrows to the isotropic lobe of its average slope, given the
    // lookup at roughness, without sampling the table again. getEnergyConservationFactor reads only its directional albedo, y.
    // Without a change of roughness it is the table's. As the change grows either way, it hands over from the table's albedo
    // scaled by the ratio of the analytic albedos at the two roughnesses, to the analytic albedo at lightRoughness, by
    // BROADENED_ALBEDO_HANDOVER of roughness. Near grazing angles the fit's
    // trend between two roughnesses is less accurate than its value: against numerical integration, the ratio alone is off by
    // up to 12% for N.V >= 0.1, and this by up to 7%. The albedo is at most 1, so that the compensation never removes light.
    const BROADENED_ALBEDO_HANDOVER: f32 = 0.1;
    fn getBroadenedBRDFLookup(environmentBrdf: vec3f, NdotV: f32, roughness: f32, lightRoughness: f32) -> vec3f {
        let broadenedAlbedo: f32 = getGGXDirectionalAlbedoAnalytic(NdotV, lightRoughness * lightRoughness);
        let scaledTableAlbedo: f32 = environmentBrdf.y * broadenedAlbedo / getGGXDirectionalAlbedoAnalytic(NdotV, roughness * roughness);
        let handover: f32 = clamp(abs(lightRoughness - roughness) / BROADENED_ALBEDO_HANDOVER, 0.0, 1.0);
        return vec3f(environmentBrdf.x, min(mix(scaledTableAlbedo, broadenedAlbedo, handover), 1.0), environmentBrdf.z);
    }

    #ifdef ANISOTROPIC
        // The perceptual roughness of the isotropic lobe that stands in for an anisotropic one in the compensation: the one with
        // its average slope, sqrt(alphaT * alphaB), as MaterialX's mx_average_alpha. roughness is the perceptual roughness the
        // anisotropic lobe is drawn with, and anisotropy its anisotropy, as computeAnisotropicSpecularLighting takes them.
        fn getAnisotropicAverageRoughness(roughness: f32, anisotropy: f32) -> f32 {
            let alphaTB: vec2f = getAnisotropicRoughness(convertRoughnessToAverageSlope(roughness), anisotropy);
            return sqrt(sqrt(alphaTB.x * alphaTB.y));
        }
    #endif
#endif
