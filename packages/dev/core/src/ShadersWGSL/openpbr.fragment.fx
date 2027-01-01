#define OPENPBR_FRAGMENT_SHADER

#define CUSTOM_FRAGMENT_BEGIN

#include<prePassDeclaration>[SCENE_MRT_COUNT]
#include<oitDeclaration>

// Forces linear space for image processing
#ifndef FROMLINEARSPACE
    #define FROMLINEARSPACE
#endif

// Declaration
#include<openpbrUboDeclaration>
#include<multiviewEyeDeclaration>

#include<pbrFragmentExtraDeclaration>
#include<lightUboDeclaration>[0..maxSimultaneousLights]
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
fn openpbrStraightThroughWeight(anisotropy: f32, scatterDensity: vec3f, backwardStraightThrough: vec3f) -> vec3f {
    #ifdef GEOMETRY_THIN_WALLED
        return vec3f(0.5f + 0.5f * anisotropy);
    #else
        return mix(mix(backwardStraightThrough, 1.0f - scatterDensity, min(1.0f + anisotropy, 1.0f)), vec3f(1.0f), max(anisotropy, 0.0f));
    #endif
}

// The transmission slab's share of the straight-through light of a translucent term that blends it with the subsurface slab,
// in proportion to what each slab passes for its own anisotropy, weighted by its share of the dielectric.
fn openpbrTransmissionStraightThroughShare(transmissionFraction: f32, transmissionAnisotropy: f32, subsurfaceFraction: f32, subsurfaceAnisotropy: f32, scatterDensity: vec3f, backwardStraightThrough: vec3f) -> vec3f {
    let transmission: vec3f = transmissionFraction * openpbrStraightThroughWeight(transmissionAnisotropy, scatterDensity, backwardStraightThrough);
    let subsurface: vec3f = subsurfaceFraction * openpbrStraightThroughWeight(subsurfaceAnisotropy, scatterDensity, backwardStraightThrough);
    return transmission / max(transmission + subsurface, vec3f(1e-6f));
}

// Do a mix between layers with additional multipliers for each layer.
fn layer(slab_bottom: vec3f, slab_top: vec3f, lerp_factor: f32, bottom_multiplier: vec3f, top_multiplier: vec3f) -> vec3f {

    return mix(slab_bottom * bottom_multiplier, slab_top * top_multiplier, lerp_factor);
}

// _____________________________ MAIN FUNCTION ____________________________
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
#ifdef MULTIVIEW
    // the position of the eye rendered (see multiviewEyeDeclaration)
    multiviewEyePosition = select(scene.vEyePosition, scene.vEyePositionR, fragmentInputs.vEyeLayer != 0u).xyz;
#endif

    #if defined(PREPASS_IRRADIANCE) || DEBUGMODE == 50
        var total_direct_diffuse: vec3f = vec3f(0.0f);
    #endif
    #if DEBUGMODE == 51
        var total_direct_specular: vec3f = vec3f(0.0f);
    #endif

    #define CUSTOM_FRAGMENT_MAIN_BEGIN

    #include<clipPlaneFragment>

    // _____________________________ Geometry Information ____________________________
    #include<pbrBlockNormalGeometric>
    var coatNormalW: vec3f = normalW;
    #ifdef EMISSION_COAT
        // The normal of the emission's own coat: the geometric normal, unless openpbrNormalMapFragment perturbs it.
        var emissionCoatNormalW: vec3f = normalW;
    #endif

    #include<openpbrNormalMapFragment>

    #include<openpbrBlockNormalFinal>

    // ______________________ Read Base properties & Opacity ______________________________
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

    #define DEPTHPREPASS_SKIP_EARLY_RETURN
    #include<depthPrePass>

#ifndef DEPTHPREPASS

    #define CUSTOM_FRAGMENT_BEFORE_LIGHTS

    // _____________________________ Compute Geometry info for coat layer _________________________
    #ifdef ANISOTROPIC_COAT
        let coatGeoInfo: geometryInfoAnisoOutParams = geometryInfoAniso(
            coatNormalW, viewDirectionW.xyz, coat_roughness, geometricNormalW
            , vec3f(geometry_coat_tangent.x, geometry_coat_tangent.y, coat_roughness_anisotropy), TBN
        );
    #else
        let coatGeoInfo: geometryInfoOutParams = geometryInfo(
            coatNormalW, viewDirectionW.xyz, coat_roughness, geometricNormalW
        );
    #endif

    // _____________________________ Compute Geometry info for base layer _________________________
    // Coat darkening depends on the roughness of the base itself, before the coat is accounted for.
    let coat_darkening_base_roughness: f32 = specular_roughness;
    // Adjust the base roughness to account for the coat layer. Equation 61 in OpenPBR spec.
    specular_roughness = mix(specular_roughness, pow(min(1.0f, pow(specular_roughness, 4.0f) + 2.0f * pow(coat_roughness, 4.0f)), 0.25f), coat_weight);

    #ifdef ANISOTROPIC_BASE
        let baseGeoInfo: geometryInfoAnisoOutParams = geometryInfoAniso(
            normalW, viewDirectionW.xyz, specular_roughness, geometricNormalW
            , vec3f(geometry_tangent.x, geometry_tangent.y, specular_roughness_anisotropy), TBN
        );
    #else
        let baseGeoInfo: geometryInfoOutParams = geometryInfo(
            normalW, viewDirectionW.xyz, specular_roughness, geometricNormalW
        );
    #endif

    #ifdef FUZZ
        // _____________________________ Compute Geometry info for fuzz layer _________________________
        let fuzzBlendedNormalW: vec3f = normalize(mix(normalW, coatNormalW, coat_weight));
        // Like the reference (mx_sheen_bsdf), both lighting paths see the fuzz from the viewer's side, even where a normal map
        // tilts the normal away from the viewer.
        let fuzzNormalW: vec3f = select(fuzzBlendedNormalW, -fuzzBlendedNormalW, dot(fuzzBlendedNormalW, viewDirectionW) < 0.0);

        let fuzzGeoInfo: geometryInfoOutParams = geometryInfo(
            fuzzNormalW, viewDirectionW.xyz, fuzz_roughness, geometricNormalW
        );

        // The fuzz lobe's directional albedo and inverse LTC (pbrBRDFFunctions) depend on the view alone. Its LTC frame
        // turns X towards the view. Looking straight down the normal, the lobe is symmetric about it and any direction across
        // it will do, so take one from the normal alone (Duff et al. 2017): the mesh may have no usable tangent.
        let fuzzNdotV: f32 = min(fuzzGeoInfo.NdotV, 1.0);
        let fuzzLtcRoughness: f32 = clamp(fuzz_roughness, 0.01, 1.0);
        let fuzzAlbedo: f32 = getFuzzDirectionalAlbedo(fuzzNdotV, fuzzLtcRoughness);
        let fuzzLtcInverse: vec2f = getFuzzLTCInverse(fuzzNdotV, fuzzLtcRoughness);
        let fuzzLtcProjectedView: vec3f = viewDirectionW - fuzzNormalW * fuzzGeoInfo.NdotVUnclamped;
        let fuzzLtcXLengthSquared: f32 = dot(fuzzLtcProjectedView, fuzzLtcProjectedView);
        let fuzzBasisSign: f32 = select(-1.0, 1.0, fuzzNormalW.z >= 0.0);
        let fuzzBasisScale: f32 = -1.0 / (fuzzBasisSign + fuzzNormalW.z);
        let fuzzAcrossNormal: vec3f = vec3f(1.0 + fuzzBasisSign * fuzzNormalW.x * fuzzNormalW.x * fuzzBasisScale, fuzzBasisSign * fuzzNormalW.x * fuzzNormalW.y * fuzzBasisScale, -fuzzBasisSign * fuzzNormalW.x);
        let fuzzLtcX: vec3f = select(fuzzAcrossNormal, fuzzLtcProjectedView * inverseSqrt(fuzzLtcXLengthSquared), fuzzLtcXLengthSquared > 1e-8);
        let fuzzLtcY: vec3f = cross(fuzzNormalW, fuzzLtcX);
    #endif

    // _______________________ F0 and F90 Reflectance _______________________________
    
    // Coat
    let coatReflectance: ReflectanceParams = dielectricReflectance(
        coat_ior // inside IOR
        , 1.0f // outside IOR is air
        , vec3f(1.0f)
        , coat_weight
    );

#ifdef THIN_FILM
    // Thin Film
    let thin_film_outside_ior: f32 = mix(1.0f, coat_ior, coat_weight);
#endif

    // Base Dielectric
    let baseDielectricReflectance: ReflectanceParams = dielectricReflectance(
        specular_ior // inside IOR
        , mix(1.0f, coat_ior, coat_weight) // outside IOR is coat
        , specular_color
        , specular_weight
    );

    // Base Metallic
    let baseConductorReflectance: ReflectanceParams = conductorReflectance(base_color, specular_color);

#if defined(THIN_FILM) && (defined(REFLECTION) || (defined(PREPASS) && defined(PREPASS_REFLECTIVITY) && !defined(UNLIT)) || DEBUGMODE == 61 || DEBUGMODE == 82)
    // The thin film's F0 at normal incidence over the base dielectric and conductor, which the environment lighting and the prepass
    // reflectivity (and debug modes 61 and 82) use, each desaturating and blending it in its own way.
    let thinFilmRawDielectricF0: vec3f = evalIridescence(thin_film_outside_ior, thin_film_ior, 1.0, thin_film_thickness, vec3f(baseDielectricReflectance.F0));
    let thinFilmRawConductorF0: vec3f = evalIridescence(thin_film_outside_ior, thin_film_ior, 1.0, thin_film_thickness, baseConductorReflectance.coloredF0);
#endif

    // Absorption for entire volume thickness
    var volume_absorption: vec3f = vec3f(1.0f);
    // Surface constant tint for transmission
    var transmission_tint: vec3f = vec3f(1.0f);
    var surface_translucency_weight: f32 = 0.0f;
    // Coat darkening (below) sets the transmission slab apart from the subsurface slab it shares the translucent light
    // with: its share of the base's dielectric weight, the albedo of the light its volume sends back, and its share of the
    // translucent light that passes straight through the base, under the direct lights, the environment, and the refracted
    // background alone.
    var coat_darkening_transmission_fraction: f32 = 0.0f;
    var coat_darkening_transmission_albedo: vec3f = vec3f(0.0f);
    var coat_darkening_transmission_share: vec3f = vec3f(0.0f);
    var coat_darkening_transmission_share_ibl: vec3f = vec3f(0.0f);
    var coat_darkening_transmission_share_background: vec3f = vec3f(0.0f);
    #if defined(REFRACTED_BACKGROUND) || defined(REFRACTED_ENVIRONMENT) || defined(REFRACTED_LIGHTS)
        #if defined(GEOMETRY_THIN_WALLED)
            let refractedViewVector: vec3f = -viewDirectionW;
        #else
            #ifdef DISPERSION
                var refractedViewVectors: array<vec3f, 3>;
                let iorDispersionSpread: f32 = transmission_dispersion_scale / transmission_dispersion_abbe_number * (specular_ior - 1.0f);
                let dispersion_iors: vec3f = vec3f(specular_ior - iorDispersionSpread, specular_ior, specular_ior + iorDispersionSpread);
                for (var i: i32 = 0; i < 3; i++) {
                    refractedViewVectors[i] = double_refract(-viewDirectionW, normalW, dispersion_iors[i]);    
                }
            #else
                let refractedViewVector: vec3f = double_refract(-viewDirectionW, normalW, specular_ior);
            #endif
        #endif
        #ifdef GEOMETRY_THIN_WALLED
            var transmission_roughness: f32 = specular_roughness;
        #else
            // Transmission blurriness is affected by IOR so we scale the roughness accordingly
            var transmission_roughness: f32 = specular_roughness * clamp(4.0f * (specular_ior - 1.0f), 0.001f, 1.0f);
        #endif

        #if (defined(TRANSMISSION_SLAB) || defined(SUBSURFACE_SLAB))
        
            var volumeParams: OpenPBRHomogeneousVolume;
            // Each slab's own anisotropy, which coat darkening needs once the slabs are blended.
            var transmission_slab_anisotropy: f32 = 0.0f;
            var subsurface_slab_anisotropy: f32 = 0.0f;
            {
                #if defined(TRANSMISSION_SLAB)
                    let transmissionVolumeParams: OpenPBRHomogeneousVolume = computeOpenPBRTransmissionVolume(
                        transmission_color.rgb,
                        transmission_depth,
                        transmission_scatter.rgb,
                        transmission_scatter_anisotropy
                    );
                    transmission_slab_anisotropy = transmissionVolumeParams.anisotropy;
                #endif
                #if defined(SUBSURFACE_SLAB)
                    let subsurfaceVolumeParams: OpenPBRHomogeneousVolume = computeOpenPBRSubsurfaceVolume(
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
                    let subsurface_fraction_of_dielectric: f32 = (1.0f - transmission_weight) * subsurface_weight;
                    let subsurface_and_transmission_fraction_of_dielectric: f32 = subsurface_fraction_of_dielectric + transmission_weight;
                    let reciprocal_of_subsurface_and_transmission_fraction_of_dielectric: f32 =
                        1.0f / maxEps(subsurface_and_transmission_fraction_of_dielectric);
                    let trans_weight: f32 = transmission_weight * reciprocal_of_subsurface_and_transmission_fraction_of_dielectric;
                    let subsurf_weight: f32 = subsurface_fraction_of_dielectric * reciprocal_of_subsurface_and_transmission_fraction_of_dielectric;
                    volumeParams.scatter_coeff = transmissionVolumeParams.scatter_coeff * trans_weight + subsurfaceVolumeParams.scatter_coeff * subsurf_weight;
                    volumeParams.absorption_coeff = transmissionVolumeParams.absorption_coeff * trans_weight + subsurfaceVolumeParams.absorption_coeff * subsurf_weight;
                    volumeParams.anisotropy = (transmissionVolumeParams.anisotropy * trans_weight + subsurfaceVolumeParams.anisotropy * subsurf_weight) / maxEps(trans_weight + subsurf_weight);
                    volumeParams.extinction_coeff = volumeParams.absorption_coeff + volumeParams.scatter_coeff;
                    volumeParams.ss_albedo = volumeParams.scatter_coeff / maxEpsVec3(volumeParams.extinction_coeff);
                    volumeParams.multi_scatter_color = singleScatterToMultiScatterAlbedo(volumeParams.ss_albedo);
                    surface_translucency_weight = subsurface_and_transmission_fraction_of_dielectric;
                #endif
            }
            volume_absorption = exp(-volumeParams.absorption_coeff * geometry_thickness);
            
            // Calculate approximate colour resulting from scattering. This will be used to colour diffuse lighting.
            var backscatter_color: vec3f = vec3f(1.0f);
            {
                let reduced_scatter: vec3f = volumeParams.scatter_coeff * vec3f(1.0f - volumeParams.anisotropy);
                // A volume that absorbs nothing in a channel and scatters only forward (anisotropy 1) has neither, so keep
                // the division finite: such a volume sends nothing back.
                let reduced_albedo: vec3f = reduced_scatter / maxEpsVec3(volumeParams.absorption_coeff + reduced_scatter);
                let sqrt_term: vec3f = max(sqrt(vec3f(1.0f) - reduced_albedo), vec3f(0.0001f));
                backscatter_color = (vec3f(1.0f) - sqrt_term) / (vec3f(1.0f) + sqrt_term);
            }
        #elif defined(TRANSMISSION_SLAB)
            // If we only have a transmission slab and no subsurface, use the transmission_weight directly
            surface_translucency_weight = transmission_weight;
        #endif

        #ifdef SCATTERING
            // Transmission Scattering
            #ifdef GEOMETRY_THIN_WALLED
                var iso_scatter_density: vec3f = vec3f(1.0f);
            #else

                // With multiview, the geometry buffer holds the view of the left eye only: the right eye would convolve the irradiance
                // of other pixels
                #if defined(USE_IRRADIANCE_TEXTURE_FOR_SCATTERING) && !defined(MULTIVIEW)
                    // If we have a precomputed multi-scatter texture, we can use the scatter vector to sample it and get a more accurate scattered environment light.
                    // This allows us to capture higher order scattering effects that aren't possible with just a single scatter sample.
                    let mfp: vec3f = vec3f(100.0f) / volumeParams.extinction_coeff;
                    var scattered_light_from_irradiance_texture: vec3f = sss_convolve(sceneIrradianceSampler, sceneDepthSampler, uniforms.renderTargetSize, uniforms.sssFragmentViewport, uniforms.sssTextureViewport, mfp, scene.projection, scene.inverseProjection, SSS_SAMPLE_COUNT, noise.xy);
                    var numLights = f32(LIGHTCOUNT);
                    #ifdef REFLECTION
                        numLights += 1.0f;
                    #endif
                    scattered_light_from_irradiance_texture /= vec3f(numLights);
                #else
                    let scattered_light_from_irradiance_texture: vec3f = vec3f(0.0f);
                #endif
                
                let back_to_iso_scattering_blend: f32 = min(1.0f + volumeParams.anisotropy, 1.0f);
                let iso_to_forward_scattering_blend: f32 = max(volumeParams.anisotropy, 0.0f);
                // The 0.2 exponent is an empirical fit to match reference renderers - check if it works broadly
                let iso_scatter_transmittance: vec3f = pow(exp(-volumeParams.scatter_coeff * geometry_thickness), vec3f(0.2f));
                var iso_scatter_density: vec3f = clamp(vec3f(1.0f) - iso_scatter_transmittance, vec3f(0.0f), vec3f(1.0f));
            
                // Refraction roughness is modified by the density of the scattering and also by the anisotropy.
                transmission_roughness = min(transmission_roughness + pow((1.0f - abs(volumeParams.anisotropy)) * max3(iso_scatter_density * iso_scatter_density), 3.0f), 1.0f);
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
                var sin2: f32 = 1.0f - baseGeoInfo.NdotV * baseGeoInfo.NdotV;
                // Divide by the square of the relative IOR (eta) of the incident medium and surface. This
                // is just specular_ior since the incident medium is air (IOR = 1.0).
                sin2 = sin2 / (specular_ior * specular_ior);
                let cos_t: f32 = sqrt(1.0f - sin2);
                let pathLength: f32 = 1.0f / cos_t;
                transmission_tint = pow(transmission_tint, vec3f(pathLength));
            #else
                // If this material is volumetric (i.e. not thin-walled), we'll
                // assume that the mesh is manifold and light enters and exits through the surface, leading to double-tinting.
                transmission_tint *= transmission_color.rgb;
            #endif
        #endif
        #if defined(SUBSURFACE_SLAB) && defined(GEOMETRY_THIN_WALLED)
            // When subsurface is also present, we need to blend some values between transmission and subsurface slabs.
            let unweighted_translucency: f32 = max(mix(subsurface_weight, 1.0f, transmission_weight), 0.0001f);
            transmission_tint = mix(vec3f(1.0f), transmission_tint, transmission_weight / unweighted_translucency);
            // Roughness for transmission is just surface roughness while, for subsurface, transmission is fully diffuse.
            transmission_roughness = mix(1.0f, transmission_roughness, transmission_weight / unweighted_translucency);
        #endif

        #ifdef TRANSMISSION_SLAB
            coat_darkening_transmission_fraction = min(transmission_weight, surface_translucency_weight);
            #if defined(SCATTERING) && defined(SUBSURFACE_SLAB)
                // The lighting blends both slabs into one translucent term with the blended anisotropy, so each path's
                // straight-through light is split between them by what that path's composition passes for each slab's own
                // anisotropy. In the backward-scattering branch, the direct lights keep all the light straight through, the
                // environment keeps what is not scattered, and the refracted background alone keeps none.
                let coat_darkening_subsurface_fraction: f32 = surface_translucency_weight - coat_darkening_transmission_fraction;
                coat_darkening_transmission_share = openpbrTransmissionStraightThroughShare(coat_darkening_transmission_fraction, transmission_slab_anisotropy, coat_darkening_subsurface_fraction, subsurface_slab_anisotropy, iso_scatter_density, vec3f(1.0f));
                coat_darkening_transmission_share_ibl = openpbrTransmissionStraightThroughShare(coat_darkening_transmission_fraction, transmission_slab_anisotropy, coat_darkening_subsurface_fraction, subsurface_slab_anisotropy, iso_scatter_density, 1.0f - iso_scatter_density);
                coat_darkening_transmission_share_background = openpbrTransmissionStraightThroughShare(coat_darkening_transmission_fraction, transmission_slab_anisotropy, coat_darkening_subsurface_fraction, subsurface_slab_anisotropy, iso_scatter_density, vec3f(0.0f));
            #else
                // With one slab, or without scattering, where every slab passes all of its light, the split is by weight.
                coat_darkening_transmission_share = vec3f(coat_darkening_transmission_fraction / max(surface_translucency_weight, 1e-6f));
                coat_darkening_transmission_share_ibl = coat_darkening_transmission_share;
                coat_darkening_transmission_share_background = coat_darkening_transmission_share;
            #endif
            // The albedo of the light the transmission slab's volume sends back, as the lighting composes it for its anisotropy.
            #ifdef SCATTERING
                #ifdef GEOMETRY_THIN_WALLED
                    // A thin wall sends (1 - g) / 2 of the light back with the multi-scatter color.
                    coat_darkening_transmission_albedo = (0.5f - 0.5f * transmission_slab_anisotropy) * volumeParams.multi_scatter_color;
                #else
                    // The volume scatters iso_scatter_density of the light. It sends the isotropic part back with the
                    // multi-scatter color and the backward part with the backscatter color.
                    coat_darkening_transmission_albedo = iso_scatter_density * (1.0f - max(transmission_slab_anisotropy, 0.0f)) * mix(backscatter_color, volumeParams.multi_scatter_color, min(1.0f + transmission_slab_anisotropy, 1.0f)) * transmission_tint;
                #endif
            #endif
        #endif

        let transmission_roughness_alpha: f32 = transmission_roughness * transmission_roughness;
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
    var coat_base_darkening: vec3f = vec3f(1.0f);
    let coat_darkening_weight: f32 = coat_weight * coat_darkening;
    if (coat_darkening_weight > 0.0f) {
        // For a rough base, K_r = 1 - (1 - E_F) / eta^2, where E_F is the hemispherical albedo of the coat's Fresnel
        // factor, from the d'Eon (2021) fit given by the spec for eta in [1, 3]. Below 1, K_r reduces to E_F(1 / eta).
        let coatEta: f32 = select(1.0f / max(coat_ior, 0.01f), coat_ior, coat_ior >= 1.0f);
        let fitEta: f32 = min(coatEta, 3.0f);
        let coatFresnelAlbedo: f32 = log((10893.0f * fitEta - 1438.2f) / (-774.4f * fitEta * fitEta + 10212.0f * fitEta + 1.0f));
        let roughBaseK: f32 = select(coatFresnelAlbedo, 1.0f - (1.0f - coatFresnelAlbedo) / (coatEta * coatEta), coat_ior >= 1.0f);
        // For a smooth base, K_s is the coat's Fresnel factor in the view direction, from the coat's own F0 and F90 (not
        // weighted by coat_weight). dielectricReflectance takes F90 to 0 as the coat's IOR approaches air's, so an
        // index-matched coat returns no light.
        let coatInterfaceReflectance: ReflectanceParams = dielectricReflectance(coat_ior, 1.0f, vec3f(1.0f), 1.0f);
        let smoothBaseK: f32 = fresnelSchlickGGX(clamp(coatGeoInfo.NdotV, 0.0f, 1.0f), coatInterfaceReflectance.F0, coatInterfaceReflectance.F90);
        // Blend the two by the base roughness. The dielectric base counts as rough except where its specular lobe reflects.
        let baseDielectricRoughness: f32 = mix(1.0f, coat_darkening_base_roughness, clamp(baseDielectricReflectance.F0, 0.0f, 1.0f));
        let baseRoughness: f32 = mix(baseDielectricRoughness, coat_darkening_base_roughness, base_metalness);
        // Keep K below 1 so that a white base at grazing incidence gets Delta = 1 rather than 0 / 0.
        let K: f32 = min(mix(smoothBaseK, roughBaseK, baseRoughness), 0.9999f);
        // E_b blends the normal-incidence albedos of the base slabs with the weights the lighting composes them with. The
        // dielectric reflects specularly over the diffuse slab (base_color), the subsurface slab (subsurface_color) and
        // the transmission slab, whose albedo is the light its volume scatters back: the light that passes through leaves
        // the base on the other side. The metal's albedo is its F0 scaled by specular_weight, the Emetal of the MaterialX
        // reference: in the OpenPBR conductor model conductorReflectance returns the unweighted F0 and each lighting path
        // applies specular_weight to the metal Fresnel, so the weight is applied here as well.
        var baseDiffuseAlbedo: vec3f = (1.0f - surface_translucency_weight) * base_color + coat_darkening_transmission_fraction * coat_darkening_transmission_albedo;
        #ifdef SUBSURFACE_SLAB
            // The subsurface uniforms are only uploaded while SUBSURFACE_SLAB is defined.
            baseDiffuseAlbedo += (surface_translucency_weight - coat_darkening_transmission_fraction) * subsurface_color;
        #endif
        let baseDielectricAlbedo: vec3f = baseDielectricReflectance.coloredF0 + (1.0f - baseDielectricReflectance.F0) * baseDiffuseAlbedo;
        var baseConductorAlbedo: vec3f = baseConductorReflectance.coloredF0;
        #if (CONDUCTOR_SPECULAR_MODEL == CONDUCTOR_SPECULAR_MODEL_OPENPBR)
            baseConductorAlbedo *= specular_weight;
        #endif
        let baseAlbedo: vec3f = clamp(mix(baseDielectricAlbedo, baseConductorAlbedo, base_metalness), vec3f(0.0f), vec3f(1.0f));
        coat_base_darkening = mix(vec3f(1.0f), (1.0f - K) / (1.0f - baseAlbedo * K), coat_darkening_weight);
    }

    // __________________ Transmitted Light From Background Refraction ___________________________
    #include<openpbrBackgroundTransmission>

    // ________________________ Environment (IBL) Lighting ____________________________
    var material_surface_ibl: vec3f = vec3f(0.f, 0.f, 0.f);
    #include<openpbrEnvironmentLighting>

    // __________________________ Direct Lighting ____________________________
    var material_surface_direct: vec3f = vec3f(0.f, 0.f, 0.f);
    #if defined(LIGHT0)
        var aggShadow: f32 = 0.f;
        #include<openpbrDirectLightingInit>[0..maxSimultaneousLights]
        #include<openpbrDirectLightingShadow>[0..maxSimultaneousLights]
        #include<openpbrDirectLighting>[0..maxSimultaneousLights]
    #endif
    #endif

    // _________________________ Emissive Lighting _______________________________
    var material_surface_emission: vec3f = uniforms.vEmissionColor;
    #ifdef EMISSION_COLOR
        let emissionColorTex: vec3f = textureSample(emissionColorSampler, emissionColorSamplerSampler, fragmentInputs.vEmissionColorUV + uvOffset).rgb;
        #ifdef EMISSION_COLOR_GAMMA
            material_surface_emission *= toLinearSpaceVec3(emissionColorTex.rgb);
        #else
            material_surface_emission *= emissionColorTex.rgb;
        #endif
        material_surface_emission *=  uniforms.vEmissionColorInfos.y;
    #endif
    material_surface_emission *= uniforms.vLightingIntensity.y;
    // Unlit, the emission isn't seen through the coat either.
    #ifndef UNLIT
    // OpenPBR puts emission beneath the coat. As in the reference open_pbr_surface graph, the coat tints it by
    // coat_color and passes its Fresnel transmission: lerp(1, coat_color * (1 - F_coat(NdotV)), coat_weight).
    // The reflectance has coat_weight folded into F0 and F90, so its Schlick value is coat_weight * F_coat.
    #ifdef EMISSION_COAT
        // The emission has a coat of its own (OpenPBRMaterial._setEmissionCoat): its color and weight are in
        // vEmissionCoat, its IOR in vEmissionCoatIor, and its textures apply as the coat's own do.
        var emission_coat_color: vec3f = uniforms.vEmissionCoat.rgb;
        var emission_coat_weight: f32 = uniforms.vEmissionCoat.a;
        // Its textures read the shared varying of their UV set, so their texture matrix applies here.
        #ifdef EMISSION_COAT_WEIGHT
            let emissionCoatWeightUV: vec2f = (uniforms.emissionCoatWeightMatrix * vec4f(fragmentInputs.vEmissionCoatWeightUV, 1.0, 0.0)).xy;
            emission_coat_weight *= TEXRD(emissionCoatWeightSampler, emissionCoatWeightSamplerSampler, emissionCoatWeightUV + uvOffset).r;
        #endif
        #ifdef EMISSION_COAT_COLOR
            let emissionCoatColorUV: vec2f = (uniforms.emissionCoatColorMatrix * vec4f(fragmentInputs.vEmissionCoatColorUV, 1.0, 0.0)).xy;
            let emissionCoatColorFromTexture: vec3f = TEXRD(emissionCoatColorSampler, emissionCoatColorSamplerSampler, emissionCoatColorUV + uvOffset).rgb;
            #ifdef EMISSION_COAT_COLOR_GAMMA
                emission_coat_color *= toLinearSpaceVec3(emissionCoatColorFromTexture);
            #else
                emission_coat_color *= emissionCoatColorFromTexture;
            #endif
            emission_coat_color *= uniforms.vEmissionCoatColorInfos.y;
        #endif
        let emissionCoatReflectance: ReflectanceParams = dielectricReflectance(uniforms.vEmissionCoatIor, 1.0f, vec3f(1.0f), emission_coat_weight);
        // As geometryInfo takes NdotV for the coat.
        let emissionCoatNdotV: f32 = absEps(dot(emissionCoatNormalW, viewDirectionW));
    #else
        let emission_coat_color: vec3f = coat_color;
        let emission_coat_weight: f32 = coat_weight;
        let emissionCoatReflectance: ReflectanceParams = coatReflectance;
        let emissionCoatNdotV: f32 = coatGeoInfo.NdotV;
    #endif
    let coatEmissionFresnel: f32 = fresnelSchlickGGX(min(emissionCoatNdotV, 1.0f), emissionCoatReflectance.F0, emissionCoatReflectance.F90);
    material_surface_emission *= mix(vec3f(1.0f), emission_coat_color, emission_coat_weight) - emission_coat_color * coatEmissionFresnel;
    #endif

    // _____________________________ Final Color Composition ________________________
    #define CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION

    #ifdef UNLIT
        var finalColor: vec4f = vec4f(base_color + material_surface_emission, alpha);
    #else
        var finalColor: vec4f = vec4f(material_surface_ibl + material_surface_direct + material_surface_emission, alpha);
    #endif

    #define CUSTOM_FRAGMENT_BEFORE_FOG

    // _____________________________ Finally ___________________________________________
    finalColor = max(finalColor, vec4f(0.0));

    #include<logDepthFragment>
    #include<fogFragment>(color, finalColor)
    // The mesh visibility fades only a surface that blends: one that doesn't is opaque.
    #ifdef ALPHABLEND
        let blendedVisibility: f32 = mesh.visibility;
    #else
        let blendedVisibility: f32 = 1.0;
    #endif
    #include<pbrBlockImageProcessing>(mesh\.visibility,blendedVisibility)

    #define CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR

#ifdef PREPASS
    #include<openpbrBlockPrePass>
#endif

#if !defined(PREPASS) && !defined(ORDER_INDEPENDENT_TRANSPARENCY)
    fragmentOutputs.color = finalColor;
#endif

    #include<oitFragment>

#if ORDER_INDEPENDENT_TRANSPARENCY
	if (fragDepth == nearestDepth) {
		fragmentOutputs.frontColor = vec4f(fragmentOutputs.frontColor.rgb + finalColor.rgb * finalColor.a * alphaMultiplier, 1.0 - alphaMultiplier * (1.0 - finalColor.a));
	} else {
		fragmentOutputs.backColor += finalColor;
	}
#endif

    #include<openpbrDebug>

    #define CUSTOM_FRAGMENT_MAIN_END

#endif

}
