#ifdef OUTLINELAYER_COLORS
flat varying vSelectionNumber: f32;
flat varying vSelectionColorIndex: f32;
#elif defined(INSTANCES) && !defined(THIN_INSTANCES)
flat varying vSelectionId: f32;
#else
uniform selectionId: f32;
#endif

#ifdef STORE_CAMERASPACE_Z
varying vViewPosZ: f32;
#else
varying vDepthMetric: f32;
#endif

#ifdef ALPHATEST
varying vUV: vec2f;
var diffuseSamplerSampler: sampler;
var diffuseSampler: texture_2d<f32>;
uniform alphaCutOff: f32;
uniform alphaTestFactor: f32;
#endif

#include<clipPlaneFragmentDeclaration>

#define CUSTOM_FRAGMENT_DEFINITIONS

@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {

#define CUSTOM_FRAGMENT_MAIN_BEGIN

#include<clipPlaneFragment>

#ifdef ALPHATEST
    if (textureSample(diffuseSampler, diffuseSamplerSampler, fragmentInputs.vUV).a * uniforms.alphaTestFactor < uniforms.alphaCutOff) {
        discard;
    }
#endif

#ifdef OUTLINELAYER_COLORS
    // The selection number, and the color index in the blue channel as colorIndex / (OUTLINELAYER_MAX_COLORS - 1)
    var id: f32 = floor(fragmentInputs.vSelectionNumber + 0.5);
    var color: f32 = floor(fragmentInputs.vSelectionColorIndex + 0.5) / f32(OUTLINELAYER_MAX_COLORS - 1);
#else
#if defined(INSTANCES) && !defined(THIN_INSTANCES)
    var id: f32 = fragmentInputs.vSelectionId;
#else
    var id: f32 = uniforms.selectionId;
#endif
    var color: f32 = 0.0;
#endif

#ifdef STORE_CAMERASPACE_Z
    fragmentOutputs.color = vec4(id, fragmentInputs.vViewPosZ, color, 1.0);
#else
    fragmentOutputs.color = vec4(id, fragmentInputs.vDepthMetric, color, 1.0);
#endif

#define CUSTOM_FRAGMENT_MAIN_END
}
