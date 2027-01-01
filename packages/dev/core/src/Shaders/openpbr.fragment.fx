#define OPENPBR_FRAGMENT_SHADER

#define CUSTOM_FRAGMENT_EXTENSION

#if defined(GEOMETRY_NORMAL) || defined(GEOMETRY_COAT_NORMAL) || defined(EMISSION_COAT_NORMAL) || !defined(NORMAL) || defined(FORCENORMALFORWARD) || defined(SPECULARAA)
#extension GL_OES_standard_derivatives : enable
#endif

#if defined(LODBASEDMICROSFURACE) || defined(IESLIGHTTEXTURELOD)
#extension GL_EXT_shader_texture_lod : enable
#endif

#define CUSTOM_FRAGMENT_BEGIN

#ifdef LOGARITHMICDEPTH
#extension GL_EXT_frag_depth : enable
#endif

#include<prePassDeclaration>[SCENE_MRT_COUNT]

precision highp float;
#include<oitDeclaration>

// Forces linear space for image processing
#ifndef FROMLINEARSPACE
    #define FROMLINEARSPACE
#endif

// Declaration
#include<__decl__openpbrFragment>
#include<multiviewEyeDeclaration>

#include<pbrFragmentExtraDeclaration>
#include<__decl__lightFragment>[0..maxSimultaneousLights]
#include<openpbrFragmentSamplersDeclaration>
#include<imageProcessingDeclaration>
#include<clipPlaneFragmentDeclaration>
#include<logDepthDeclaration>
#include<fogFragmentDeclaration>

// Helper Functions
#include<textureRepetitionFunctions>
#include<helperFunctions>
#include<subSurfaceScatteringFunctions>
#include<importanceSampling>
#include<pbrHelperFunctions>
#include<imageProcessingFunctions>
#include<shadowsFragmentFunctions>
#include<harmonicsFunctions>
#include<pbrDirectLightingSetupFunctions>
#include<pbrDirectLightingFalloffFunctions>
#include<pbrBRDFFunctions>
#include<hdrFilteringFunctions>
#include<pbrDirectLightingFunctions>
#include<openpbrDirectLightingFunctions>
#include<pbrIBLFunctions>
#include<openpbrNormalMapFragmentMainFunctions>
#include<openpbrNormalMapFragmentFunctions>

#ifdef REFLECTION
    #include<reflectionFunction>
#endif

#define CUSTOM_FRAGMENT_DEFINITIONS

#include<openpbrDielectricReflectance>
#include<openpbrConductorReflectance>
#if defined(PREPASS_REFLECTIVITY) || DEBUGMODE == 61 || DEBUGMODE == 82
    #include<openpbrBaseReflectivity>
#endif

#include<openpbrAmbientOcclusionFunctions>
#include<openpbrGeometryInfo>
#include<openpbrIblFunctions>
#include<openpbrVolumeFunctions>

// The share of a volume's light that the translucent compositions pass straight through, for its anisotropy g and the scatter
// density d. Thin walls pass (1 + g) / 2 in every lighting path. Otherwise the compositions blend, by g, a backward-scattering
// branch that keeps backwardStraightThrough of the light straight through, an isotropic one that keeps 1 - d, and a forward one
// that keeps all of it.
vec3 openpbrStraightThroughWeight(float anisotropy, vec3 scatterDensity, vec3 backwardStraightThrough) {
    #ifdef GEOMETRY_THIN_WALLED
        return vec3(0.5 + 0.5 * anisotropy);
    #else
        return mix(mix(backwardStraightThrough, 1.0 - scatterDensity, min(1.0 + anisotropy, 1.0)), vec3(1.0), max(anisotropy, 0.0));
    #endif
}

// The transmission slab's share of the straight-through light of a translucent term that blends it with the subsurface slab,
// in proportion to what each slab passes for its own anisotropy, weighted by its share of the dielectric.
vec3 openpbrTransmissionStraightThroughShare(float transmissionFraction, float transmissionAnisotropy, float subsurfaceFraction, float subsurfaceAnisotropy, vec3 scatterDensity, vec3 backwardStraightThrough) {
    vec3 transmission = transmissionFraction * openpbrStraightThroughWeight(transmissionAnisotropy, scatterDensity, backwardStraightThrough);
    vec3 subsurface = subsurfaceFraction * openpbrStraightThroughWeight(subsurfaceAnisotropy, scatterDensity, backwardStraightThrough);
    return transmission / max(transmission + subsurface, vec3(1e-6));
}

// Do a mix between layers with additional multipliers for each layer.
vec3 layer(vec3 slab_bottom, vec3 slab_top, float lerp_factor, vec3 bottom_multiplier, vec3 top_multiplier) {

    return mix(slab_bottom * bottom_multiplier, slab_top * top_multiplier, lerp_factor);
}

// _____________________________ MAIN FUNCTION ____________________________
void main(void) {

    #if defined(PREPASS_IRRADIANCE) || DEBUGMODE == 50
        vec3 total_direct_diffuse = vec3(0.0);
    #endif
    #if DEBUGMODE == 51
        vec3 total_direct_specular = vec3(0.0);
    #endif

    #define CUSTOM_FRAGMENT_MAIN_BEGIN

    #include<clipPlaneFragment>

    // _____________________________ Geometry Information ____________________________
    #include<pbrBlockNormalGeometric>
    vec3 coatNormalW = normalW;
    #ifdef EMISSION_COAT
        // The normal of the emission's own coat: the geometric normal, unless openpbrNormalMapFragment perturbs it.
        vec3 emissionCoatNormalW = normalW;
    #endif

    #include<openpbrNormalMapFragment>

    #include<openpbrBlockNormalFinal>

    // ______________________ Read Base, Specular properties & Opacity ______________________________
    #include<openpbrBaseLayerData>

    // _____________________________ Read Transmission Layer properties ______________________
    #include<openpbrTransmissionLayerData>

    // _____________________________ Read Subsurface Layer properties ______________________
    #include<openpbrSubsurfaceLayerData>

    // _____________________________ Read Coat Layer properties ______________________
    #include<openpbrCoatLayerData>

    #include<openpbrThinFilmLayerData>

    // _____________________________ Read Fuzz Layer properties ______________________
    #include<openpbrFuzzLayerData>

    // _____________________________ Read AO Properties _______________________________
    #include<openpbrAmbientOcclusionData>

    #define CUSTOM_FRAGMENT_UPDATE_ALPHA

    #include<depthPrePass>

    #define CUSTOM_FRAGMENT_BEFORE_LIGHTS

    // _____________________________ Compute Geometry info for coat layer _________________________
    #ifdef ANISOTROPIC_COAT
        geometryInfoAnisoOutParams coatGeoInfo = geometryInfoAniso(
            coatNormalW, viewDirectionW.xyz, coat_roughness, geometricNormalW
            , vec3(geometry_coat_tangent.x, geometry_coat_tangent.y, coat_roughness_anisotropy), TBN
        );
    #else
        geometryInfoOutParams coatGeoInfo = geometryInfo(
            coatNormalW, viewDirectionW.xyz, coat_roughness, geometricNormalW
        );
    #endif

    // _____________________________ Compute Geometry info for base layer _________________________
    // Coat darkening depends on the roughness of the base itself, before the coat is accounted for.
    float coat_darkening_base_roughness = specular_roughness;
    // Adjust the base roughness to account for the coat layer. Equation 61 in OpenPBR spec.
    specular_roughness = mix(specular_roughness, pow(min(1.0, pow(specular_roughness, 4.0) + 2.0 * pow(coat_roughness, 4.0)), 0.25), coat_weight);

    #ifdef ANISOTROPIC_BASE
        geometryInfoAnisoOutParams baseGeoInfo = geometryInfoAniso(
            normalW, viewDirectionW.xyz, specular_roughness, geometricNormalW
            , vec3(geometry_tangent.x, geometry_tangent.y, specular_roughness_anisotropy), TBN
        );
    #else
        geometryInfoOutParams baseGeoInfo = geometryInfo(
            normalW, viewDirectionW.xyz, specular_roughness, geometricNormalW
        );
    #endif

    #ifdef FUZZ
        // _____________________________ Compute Geometry info for fuzz layer _________________________
        vec3 fuzzNormalW = normalize(mix(normalW, coatNormalW, coat_weight));
        // Like the reference (mx_sheen_bsdf), both lighting paths see the fuzz from the viewer's side, even where a normal map
        // tilts the normal away from the viewer.
        fuzzNormalW = dot(fuzzNormalW, viewDirectionW) < 0.0 ? -fuzzNormalW : fuzzNormalW;
        geometryInfoOutParams fuzzGeoInfo = geometryInfo(
            fuzzNormalW, viewDirectionW.xyz, fuzz_roughness, geometricNormalW
        );

        // The fuzz lobe's directional albedo and inverse LTC (pbrBRDFFunctions) depend on the view alone. Its LTC frame
        // turns X towards the view. Looking straight down the normal, the lobe is symmetric about it and any direction across
        // it will do, so take one from the normal alone (Duff et al. 2017): the mesh may have no usable tangent.
        float fuzzNdotV = min(fuzzGeoInfo.NdotV, 1.0);
        float fuzzLtcRoughness = clamp(fuzz_roughness, 0.01, 1.0);
        float fuzzAlbedo = getFuzzDirectionalAlbedo(fuzzNdotV, fuzzLtcRoughness);
        vec2 fuzzLtcInverse = getFuzzLTCInverse(fuzzNdotV, fuzzLtcRoughness);
        vec3 fuzzLtcX = viewDirectionW - fuzzNormalW * fuzzGeoInfo.NdotVUnclamped;
        float fuzzLtcXLengthSquared = dot(fuzzLtcX, fuzzLtcX);
        float fuzzBasisSign = fuzzNormalW.z >= 0.0 ? 1.0 : -1.0;
        float fuzzBasisScale = -1.0 / (fuzzBasisSign + fuzzNormalW.z);
        vec3 fuzzAcrossNormal = vec3(1.0 + fuzzBasisSign * fuzzNormalW.x * fuzzNormalW.x * fuzzBasisScale, fuzzBasisSign * fuzzNormalW.x * fuzzNormalW.y * fuzzBasisScale, -fuzzBasisSign * fuzzNormalW.x);
        fuzzLtcX = fuzzLtcXLengthSquared > 1e-8 ? fuzzLtcX * inversesqrt(fuzzLtcXLengthSquared) : fuzzAcrossNormal;
        vec3 fuzzLtcY = cross(fuzzNormalW, fuzzLtcX);
    #endif

    // _______________________ F0 and F90 Reflectance _______________________________
    
    // Coat
    ReflectanceParams coatReflectance;
    coatReflectance = dielectricReflectance(
        coat_ior // inside IOR
        , 1.0 // outside IOR is air
        , vec3(1.0)
        , coat_weight
    );

#ifdef THIN_FILM
    // Thin Film
    float thin_film_outside_ior = mix(1.0, coat_ior, coat_weight);
#endif

    // Base Dielectric
    ReflectanceParams baseDielectricReflectance;
    {
        float effectiveCoatIor = mix(1.0, coat_ior, coat_weight);
        baseDielectricReflectance = dielectricReflectance(
            specular_ior // inside IOR
            , effectiveCoatIor // outside IOR is coat
            , specular_color
            , specular_weight
        );
    }

    // Base Metallic
    ReflectanceParams baseConductorReflectance;
    baseConductorReflectance = conductorReflectance(base_color, specular_color);

#if defined(THIN_FILM) && (defined(REFLECTION) || (defined(PREPASS) && defined(PREPASS_REFLECTIVITY) && !defined(UNLIT)) || DEBUGMODE == 61 || DEBUGMODE == 82)
    // The thin film's F0 at normal incidence over the base dielectric and conductor, which the environment lighting and the prepass
    // reflectivity (and debug modes 61 and 82) use, each desaturating and blending it in its own way.
    vec3 thinFilmRawDielectricF0 = evalIridescence(thin_film_outside_ior, thin_film_ior, 1.0, thin_film_thickness, vec3(baseDielectricReflectance.F0));
    vec3 thinFilmRawConductorF0 = evalIridescence(thin_film_outside_ior, thin_film_ior, 1.0, thin_film_thickness, baseConductorReflectance.coloredF0);
#endif

    // Absorption for entire volume thickness
    vec3 volume_absorption = vec3(1.0);
    // Surface constant tint for transmission
    vec3 transmission_tint = vec3(1.0);
    float surface_translucency_weight = 0.0;
    // Coat darkening (below) sets the transmission slab apart from the subsurface slab it shares the translucent light
    // with: its share of the base's dielectric weight, the albedo of the light its volume sends back, and its share of the
    // translucent light that passes straight through the base, under the direct lights, the environment, and the refracted
    // background alone.
    float coat_darkening_transmission_fraction = 0.0;
    vec3 coat_darkening_transmission_albedo = vec3(0.0);
    vec3 coat_darkening_transmission_share = vec3(0.0);
    vec3 coat_darkening_transmission_share_ibl = vec3(0.0);
    vec3 coat_darkening_transmission_share_background = vec3(0.0);
    #if defined(REFRACTED_BACKGROUND) || defined(REFRACTED_ENVIRONMENT) || defined(REFRACTED_LIGHTS)
        #if defined(GEOMETRY_THIN_WALLED)
            vec3 refractedViewVector = -viewDirectionW;
        #else
            #ifdef DISPERSION
                vec3 refractedViewVectors[3];
                float iorDispersionSpread = transmission_dispersion_scale / transmission_dispersion_abbe_number * (specular_ior - 1.0);
                vec3 dispersion_iors = vec3(specular_ior - iorDispersionSpread, specular_ior, specular_ior + iorDispersionSpread);
                for (int i = 0; i < 3; i++) {
                    refractedViewVectors[i] = double_refract(-viewDirectionW, normalW, dispersion_iors[i]);    
                }
            #else
                vec3 refractedViewVector = double_refract(-viewDirectionW, normalW, specular_ior);
            #endif
        #endif
        #ifdef GEOMETRY_THIN_WALLED
            float transmission_roughness = specular_roughness;
        #else
            // Transmission blurriness is affected by IOR so we scale the roughness accordingly
            float transmission_roughness = specular_roughness * clamp(4.0 * (specular_ior - 1.0), 0.001, 1.0);
        #endif

        #if (defined(TRANSMISSION_SLAB) || defined(SUBSURFACE_SLAB))
        
            OpenPBRHomogeneousVolume volumeParams;
            // Each slab's own anisotropy, which coat darkening needs once the slabs are blended.
            float transmission_slab_anisotropy = 0.0;
            float subsurface_slab_anisotropy = 0.0;
            {
                #if defined(TRANSMISSION_SLAB)
                    OpenPBRHomogeneousVolume transmissionVolumeParams = computeOpenPBRTransmissionVolume(
                        transmission_color.rgb,
                        transmission_depth,
                        transmission_scatter.rgb,
                        transmission_scatter_anisotropy
                    );
                    transmission_slab_anisotropy = transmissionVolumeParams.anisotropy;
                #endif
                #if defined(SUBSURFACE_SLAB)
                    OpenPBRHomogeneousVolume subsurfaceVolumeParams = computeOpenPBRSubsurfaceVolume(
                        subsurface_color.rgb,
                        subsurface_radius,
                        subsurface_radius_scale.rgb,
                        subsurface_scatter_anisotropy
                    );
                    subsurface_slab_anisotropy = subsurfaceVolumeParams.anisotropy;
                #endif
                // Handle constant transmission with subsurface
                // Also, handle thin-walled geometry
                #if !defined(TRANSMISSION_SLAB)
                    volumeParams = subsurfaceVolumeParams;
                    surface_translucency_weight = subsurface_weight;
                #elif !defined(SUBSURFACE_SLAB)
                    volumeParams = transmissionVolumeParams;
                    #ifdef TRANSMISSION_SLAB_VOLUME
                        volumeParams.multi_scatter_color = singleScatterToMultiScatterAlbedo(volumeParams.ss_albedo);
                    #endif
                    surface_translucency_weight = transmission_weight;
                #else
                    float subsurface_fraction_of_dielectric = (1.0f - transmission_weight) * subsurface_weight;
                    float subsurface_and_transmission_fraction_of_dielectric = subsurface_fraction_of_dielectric + transmission_weight;
                    float reciprocal_of_subsurface_and_transmission_fraction_of_dielectric =
                        1.0f / maxEps(subsurface_and_transmission_fraction_of_dielectric);
                    float trans_weight = transmission_weight * reciprocal_of_subsurface_and_transmission_fraction_of_dielectric;
                    float subsurf_weight = subsurface_fraction_of_dielectric * reciprocal_of_subsurface_and_transmission_fraction_of_dielectric;
                    volumeParams.scatter_coeff = transmissionVolumeParams.scatter_coeff * trans_weight + subsurfaceVolumeParams.scatter_coeff * subsurf_weight;
                    volumeParams.absorption_coeff = transmissionVolumeParams.absorption_coeff * trans_weight + subsurfaceVolumeParams.absorption_coeff * subsurf_weight;
                    volumeParams.anisotropy = (transmissionVolumeParams.anisotropy * trans_weight + subsurfaceVolumeParams.anisotropy * subsurf_weight) / maxEps(trans_weight + subsurf_weight);
                    volumeParams.extinction_coeff = volumeParams.absorption_coeff + volumeParams.scatter_coeff;
                    volumeParams.ss_albedo = volumeParams.scatter_coeff / maxEps(volumeParams.extinction_coeff);
                    volumeParams.multi_scatter_color = singleScatterToMultiScatterAlbedo(volumeParams.ss_albedo);
                    surface_translucency_weight = subsurface_and_transmission_fraction_of_dielectric;
                #endif
            }
            volume_absorption = exp(-volumeParams.absorption_coeff * geometry_thickness);
            
            // Calculate approximate colour resulting from scattering. This will be used to colour diffuse lighting.
            vec3 backscatter_color = vec3(1.0);
            {
                vec3 reduced_scatter = volumeParams.scatter_coeff * vec3(1.0 - volumeParams.anisotropy);
                // A volume that absorbs nothing in a channel and scatters only forward (anisotropy 1) has neither, so keep
                // the division finite: such a volume sends nothing back.
                vec3 reduced_albedo = reduced_scatter / maxEps(volumeParams.absorption_coeff + reduced_scatter);
                vec3 sqrt_term = max(sqrt(1.0 - reduced_albedo), 0.0001);
                backscatter_color = (1.0 - sqrt_term) / (1.0 + sqrt_term);
            }

        #elif defined(TRANSMISSION_SLAB)
            // If we only have a transmission slab and no subsurface, use the transmission_weight directly
            surface_translucency_weight = transmission_weight;
        #endif

        #ifdef SCATTERING
            // Transmission Scattering
            #ifdef GEOMETRY_THIN_WALLED
                vec3 iso_scatter_density = vec3(1.0);
                // transmission_roughness_alpha = transmission_roughness;
            #else

                // With multiview, each eye convolves the irradiance of its own view, which the geometry buffer holds for each eye
                #if defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) && (!defined(MULTIVIEW) || defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING_EYE_TARGETS))
                    // If we have a precomputed multi-scatter texture, we can use the scatter vector to sample it and get a more accurate scattered environment light.
                    // This allows us to capture higher order scattering effects that aren't possible with just a single scatter sample.
                    vec3 mfp = vec3(100.0) / volumeParams.extinction_coeff;
                    #ifdef MULTIVIEW
                        vec3 scattered_light_from_irradiance_texture;
                        if (vEyeLayer < 0.5) {
                            scattered_light_from_irradiance_texture = sss_convolve(sceneIrradianceSampler, sceneDepthSampler, renderTargetSize, sssFragmentViewport, sssTextureViewport, mfp, projection, inverseProjection, SSS_SAMPLE_COUNT, noise.xy);
                        } else {
                            scattered_light_from_irradiance_texture = sss_convolve(sceneIrradianceSamplerR, sceneDepthSamplerR, renderTargetSize, sssFragmentViewport, sssTextureViewport, mfp, projectionR, inverseProjectionR, SSS_SAMPLE_COUNT, noise.xy);
                        }
                    #else
                        vec3 scattered_light_from_irradiance_texture = sss_convolve(sceneIrradianceSampler, sceneDepthSampler, renderTargetSize, sssFragmentViewport, sssTextureViewport, mfp, projection, inverseProjection, SSS_SAMPLE_COUNT, noise.xy);
                    #endif
                    float numLights = float(LIGHTCOUNT);
                    #ifdef REFLECTION
                        numLights += 1.0;
                    #endif
                    scattered_light_from_irradiance_texture /= numLights;
                #else
                    vec3 scattered_light_from_irradiance_texture = vec3(0.0);
                #endif
                
                float back_to_iso_scattering_blend = min(1.0 + volumeParams.anisotropy, 1.0);
                float iso_to_forward_scattering_blend = max(volumeParams.anisotropy, 0.0);
                // The 0.2 exponent is an empirical fit to match reference renderers - check if it works broadly
                vec3 iso_scatter_transmittance = pow(exp(-volumeParams.scatter_coeff * geometry_thickness), vec3(0.2));
                vec3 iso_scatter_density = clamp(vec3(1.0) - iso_scatter_transmittance, 0.0, 1.0);
            
                // Refraction roughness is modified by the density of the scattering and also by the anisotropy.
                transmission_roughness = min(transmission_roughness + pow((1.0 - abs(volumeParams.anisotropy)) * max3(iso_scatter_density * iso_scatter_density), 3.0), 1.0);
            #endif

            // Blend the multi-scatter color towards single-scatter based on the scatter density
            // This is an empirical approximation to account for weaker scattering at low densities where scattering isn't strong enough to reach the multiple scattering colour.
            volumeParams.multi_scatter_color = mix(volumeParams.ss_albedo, volumeParams.multi_scatter_color, max3(iso_scatter_density));
        #endif

        #if defined(TRANSMISSION_SLAB) && (!defined(TRANSMISSION_SLAB_VOLUME) || defined(GEOMETRY_THIN_WALLED))
            // Geometry is either thin-walled or we have a transmission slab with depth=0

            // Apply surface tinting.
            transmission_tint *= transmission_color.rgb;
            #ifdef GEOMETRY_THIN_WALLED
                float sin2 = 1.0 - baseGeoInfo.NdotV * baseGeoInfo.NdotV;
                // Divide by the square of the relative IOR (eta) of the incident medium and surface. This
                // is just specular_ior since the incident medium is air (IOR = 1.0).
                sin2 = sin2 / (specular_ior * specular_ior);
                float cos_t = sqrt(1.0 - sin2);
                float pathLength = 1.0 / cos_t;
                transmission_tint = pow(transmission_tint, vec3(pathLength));
            #else
                // If this material is volumetric (i.e. not thin-walled), we'll
                // assume that the mesh is manifold and light enters and exits through the surface, leading to double-tinting.
                transmission_tint *= transmission_color.rgb;
            #endif
        #endif
        #if defined(SUBSURFACE_SLAB) && defined(GEOMETRY_THIN_WALLED)
            // When subsurface is also present, we need to blend some values between transmission and subsurface slabs.
            float unweighted_translucency = max(mix(subsurface_weight, 1.0f, transmission_weight), 0.0001);
            transmission_tint = mix(vec3(1.0), transmission_tint, transmission_weight / unweighted_translucency);
            // Roughness for transmission is just surface roughness while, for subsurface, transmission is fully diffuse.
            transmission_roughness = mix(1.0, transmission_roughness, transmission_weight / unweighted_translucency);
        #endif

        #ifdef TRANSMISSION_SLAB
            coat_darkening_transmission_fraction = min(transmission_weight, surface_translucency_weight);
            #if defined(SCATTERING) && defined(SUBSURFACE_SLAB)
                // The lighting blends both slabs into one translucent term with the blended anisotropy, so each path's
                // straight-through light is split between them by what that path's composition passes for each slab's own
                // anisotropy. In the backward-scattering branch, the direct lights keep all the light straight through, the
                // environment keeps what is not scattered, and the refracted background alone keeps none.
                float coat_darkening_subsurface_fraction = surface_translucency_weight - coat_darkening_transmission_fraction;
                coat_darkening_transmission_share = openpbrTransmissionStraightThroughShare(coat_darkening_transmission_fraction, transmission_slab_anisotropy, coat_darkening_subsurface_fraction, subsurface_slab_anisotropy, iso_scatter_density, vec3(1.0));
                coat_darkening_transmission_share_ibl = openpbrTransmissionStraightThroughShare(coat_darkening_transmission_fraction, transmission_slab_anisotropy, coat_darkening_subsurface_fraction, subsurface_slab_anisotropy, iso_scatter_density, 1.0 - iso_scatter_density);
                coat_darkening_transmission_share_background = openpbrTransmissionStraightThroughShare(coat_darkening_transmission_fraction, transmission_slab_anisotropy, coat_darkening_subsurface_fraction, subsurface_slab_anisotropy, iso_scatter_density, vec3(0.0));
            #else
                // With one slab, or without scattering, where every slab passes all of its light, the split is by weight.
                coat_darkening_transmission_share = vec3(coat_darkening_transmission_fraction / max(surface_translucency_weight, 1e-6));
                coat_darkening_transmission_share_ibl = coat_darkening_transmission_share;
                coat_darkening_transmission_share_background = coat_darkening_transmission_share;
            #endif
            // The albedo of the light the transmission slab's volume sends back, as the lighting composes it for its anisotropy.
            #ifdef SCATTERING
                #ifdef GEOMETRY_THIN_WALLED
                    // A thin wall sends (1 - g) / 2 of the light back with the multi-scatter color.
                    coat_darkening_transmission_albedo = (0.5 - 0.5 * transmission_slab_anisotropy) * volumeParams.multi_scatter_color;
                #else
                    // The volume scatters iso_scatter_density of the light. It sends the isotropic part back with the
                    // multi-scatter color and the backward part with the backscatter color.
                    coat_darkening_transmission_albedo = iso_scatter_density * (1.0 - max(transmission_slab_anisotropy, 0.0)) * mix(backscatter_color, volumeParams.multi_scatter_color, min(1.0 + transmission_slab_anisotropy, 1.0)) * transmission_tint;
                #endif
            #endif
        #endif

        float transmission_roughness_alpha = transmission_roughness * transmission_roughness;
    #endif
    // Unlit materials skip the background refraction, the environment and the lights: they show the base color and the emission.
    #ifndef UNLIT
    // _____________________________ Coat Darkening _______________________________
    // The coat reflects part of the light leaving the base back down into it, which darkens the base. Following the
    // OpenPBR spec (coat darkening section), the whole base is scaled by mix(1, Delta, coat_weight * coat_darkening)
    // with Delta = (1 - K) / (1 - E_b * K), where E_b is the albedo of the base at normal incidence and K the fraction of
    // the light leaving the base that the coat returns to it. Both lighting paths apply it to the light the base reflects or
    // scatters back. Unlike the spec, which scales the whole base, they leave the light that passes straight through the
    // transmission slab alone: it leaves the base as a beam, so the coat reflects back only its Fresnel share (already
    // counted by the coat's own transmission), not the diffuse internal reflection K describes.
    vec3 coat_base_darkening = vec3(1.0);
    float coat_darkening_weight = coat_weight * coat_darkening;
    if (coat_darkening_weight > 0.0) {
        // For a rough base, K_r = 1 - (1 - E_F) / eta^2, where E_F is the hemispherical albedo of the coat's Fresnel
        // factor, from the d'Eon (2021) fit given by the spec for eta in [1, 3]. Below 1, K_r reduces to E_F(1 / eta).
        float coatEta = coat_ior >= 1.0 ? coat_ior : 1.0 / max(coat_ior, 0.01);
        float fitEta = min(coatEta, 3.0);
        float coatFresnelAlbedo = log((10893.0 * fitEta - 1438.2) / (-774.4 * fitEta * fitEta + 10212.0 * fitEta + 1.0));
        float roughBaseK = coat_ior >= 1.0 ? 1.0 - (1.0 - coatFresnelAlbedo) / (coatEta * coatEta) : coatFresnelAlbedo;
        // For a smooth base, K_s is the coat's Fresnel factor in the view direction, from the coat's own F0 and F90 (not
        // weighted by coat_weight). dielectricReflectance takes F90 to 0 as the coat's IOR approaches air's, so an
        // index-matched coat returns no light.
        ReflectanceParams coatInterfaceReflectance = dielectricReflectance(coat_ior, 1.0, vec3(1.0), 1.0);
        float smoothBaseK = fresnelSchlickGGX(clamp(coatGeoInfo.NdotV, 0.0, 1.0), coatInterfaceReflectance.F0, coatInterfaceReflectance.F90);
        // Blend the two by the base roughness. The dielectric base counts as rough except where its specular lobe reflects.
        float baseDielectricRoughness = mix(1.0, coat_darkening_base_roughness, clamp(baseDielectricReflectance.F0, 0.0, 1.0));
        float baseRoughness = mix(baseDielectricRoughness, coat_darkening_base_roughness, base_metalness);
        // Keep K below 1 so that a white base at grazing incidence gets Delta = 1 rather than 0 / 0.
        float K = min(mix(smoothBaseK, roughBaseK, baseRoughness), 0.9999);
        // E_b blends the normal-incidence albedos of the base slabs with the weights the lighting composes them with. The
        // dielectric reflects specularly over the diffuse slab (base_color), the subsurface slab (subsurface_color) and
        // the transmission slab, whose albedo is the light its volume scatters back: the light that passes through leaves
        // the base on the other side. The metal's albedo is its F0 scaled by specular_weight, the Emetal of the MaterialX
        // reference: in the OpenPBR conductor model conductorReflectance returns the unweighted F0 and each lighting path
        // applies specular_weight to the metal Fresnel, so the weight is applied here as well.
        vec3 baseDiffuseAlbedo = (1.0 - surface_translucency_weight) * base_color + coat_darkening_transmission_fraction * coat_darkening_transmission_albedo;
        #ifdef SUBSURFACE_SLAB
            // The subsurface uniforms are only uploaded while SUBSURFACE_SLAB is defined.
            baseDiffuseAlbedo += (surface_translucency_weight - coat_darkening_transmission_fraction) * subsurface_color;
        #endif
        vec3 baseDielectricAlbedo = baseDielectricReflectance.coloredF0 + (1.0 - baseDielectricReflectance.F0) * baseDiffuseAlbedo;
        vec3 baseConductorAlbedo = baseConductorReflectance.coloredF0;
        #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
            baseConductorAlbedo *= specular_weight;
        #endif
        vec3 baseAlbedo = clamp(mix(baseDielectricAlbedo, baseConductorAlbedo, base_metalness), 0.0, 1.0);
        coat_base_darkening = mix(vec3(1.0), (1.0 - K) / (1.0 - baseAlbedo * K), coat_darkening_weight);
    }

    // __________________ Transmitted Light From Background Refraction ___________________________
    #include<openpbrBackgroundTransmission>
    
    // ________________________ Environment (IBL) Lighting ____________________________
    vec3 material_surface_ibl = vec3(0., 0., 0.);
    #include<openpbrEnvironmentLighting>

    // __________________________ Direct Lighting ____________________________
    vec3 material_surface_direct = vec3(0., 0., 0.);
    
    #if defined(LIGHT0)
        float aggShadow = 0.;
        #include<openpbrDirectLightingInit>[0..maxSimultaneousLights]
        #include<openpbrDirectLightingShadow>[0..maxSimultaneousLights]
        #include<openpbrDirectLighting>[0..maxSimultaneousLights]
        
    #endif
    #endif

    // _________________________ Emissive Lighting _______________________________
    vec3 material_surface_emission = vEmissionColor;
    #ifdef EMISSION_COLOR
        vec3 emissionColorTex = TEXRD(emissionColorSampler, vEmissionColorUV + uvOffset).rgb;
        #ifdef EMISSION_COLOR_GAMMA
            material_surface_emission *= toLinearSpace(emissionColorTex.rgb);
        #else
            material_surface_emission *= emissionColorTex.rgb;
        #endif
        material_surface_emission *=  vEmissionColorInfos.y;
    #endif
    material_surface_emission *= vLightingIntensity.y;
    // Unlit, the emission isn't seen through the coat either.
    #ifndef UNLIT
    // OpenPBR puts emission beneath the coat. As in the reference open_pbr_surface graph, the coat tints it by
    // coat_color and passes its Fresnel transmission: lerp(1, coat_color * (1 - F_coat(NdotV)), coat_weight).
    // The reflectance has coat_weight folded into F0 and F90, so its Schlick value is coat_weight * F_coat.
    #ifdef EMISSION_COAT
        // The emission has a coat of its own (OpenPBRMaterial._setEmissionCoat): its color and weight are in
        // vEmissionCoat, its IOR in vEmissionCoatIor, and its textures apply as the coat's own do.
        vec3 emission_coat_color = vEmissionCoat.rgb;
        float emission_coat_weight = vEmissionCoat.a;
        // Its textures read the shared varying of their UV set, so their texture matrix applies here.
        #ifdef EMISSION_COAT_WEIGHT
            vec2 emissionCoatWeightUV = (emissionCoatWeightMatrix * vec4(vEmissionCoatWeightUV, 1.0, 0.0)).xy;
            emission_coat_weight *= TEXRD(emissionCoatWeightSampler, emissionCoatWeightUV + uvOffset).r;
        #endif
        #ifdef EMISSION_COAT_COLOR
            vec2 emissionCoatColorUV = (emissionCoatColorMatrix * vec4(vEmissionCoatColorUV, 1.0, 0.0)).xy;
            vec3 emissionCoatColorFromTexture = TEXRD(emissionCoatColorSampler, emissionCoatColorUV + uvOffset).rgb;
            #ifdef EMISSION_COAT_COLOR_GAMMA
                emission_coat_color *= toLinearSpace(emissionCoatColorFromTexture);
            #else
                emission_coat_color *= emissionCoatColorFromTexture;
            #endif
            emission_coat_color *= vEmissionCoatColorInfos.y;
        #endif
        ReflectanceParams emissionCoatReflectance = dielectricReflectance(vEmissionCoatIor, 1.0, vec3(1.0), emission_coat_weight);
        // As geometryInfo takes NdotV for the coat.
        float emissionCoatNdotV = absEps(dot(emissionCoatNormalW, viewDirectionW));
    #else
        vec3 emission_coat_color = coat_color;
        float emission_coat_weight = coat_weight;
        ReflectanceParams emissionCoatReflectance = coatReflectance;
        float emissionCoatNdotV = coatGeoInfo.NdotV;
    #endif
    float coatEmissionFresnel = fresnelSchlickGGX(min(emissionCoatNdotV, 1.0), emissionCoatReflectance.F0, emissionCoatReflectance.F90);
    material_surface_emission *= mix(vec3(1.0), emission_coat_color, emission_coat_weight) - emission_coat_color * coatEmissionFresnel;
    #endif

    // _____________________________ Final Color Composition ________________________
    #define CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION


    #ifdef UNLIT
        vec4 finalColor = vec4(base_color + material_surface_emission, alpha);
    #else
        vec4 finalColor = vec4(material_surface_ibl + material_surface_direct + material_surface_emission, alpha);
    #endif


    #define CUSTOM_FRAGMENT_BEFORE_FOG

    // _____________________________ Finally ___________________________________________
    finalColor = max(finalColor, 0.0);

    #include<logDepthFragment>
    #include<fogFragment>(color, finalColor)
    // The mesh visibility fades only a surface that blends: one that doesn't is opaque.
    #ifdef ALPHABLEND
        float blendedVisibility = visibility;
    #else
        float blendedVisibility = 1.0;
    #endif
    #include<pbrBlockImageProcessing>(visibility,blendedVisibility)

    #define CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR

#ifdef PREPASS
    #include<openpbrBlockPrePass>
#endif

#if !defined(PREPASS) || defined(WEBGL2)
    gl_FragColor = finalColor;
#endif

    #include<oitFragment>

#if ORDER_INDEPENDENT_TRANSPARENCY
	if (fragDepth == nearestDepth) {
		frontColor.rgb += finalColor.rgb * finalColor.a * alphaMultiplier;
        // Cancels the 1 - a initial value operation
		frontColor.a = 1.0 - alphaMultiplier * (1.0 - finalColor.a);
	} else {
		backColor += finalColor;
	}
#endif

    #include<openpbrDebug>

    #define CUSTOM_FRAGMENT_MAIN_END

}
