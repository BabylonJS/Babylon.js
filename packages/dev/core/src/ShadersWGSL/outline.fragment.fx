uniform color: vec4f;

#ifdef ALPHATEST
varying vUV: vec2f;
var diffuseSamplerSampler: sampler;
var diffuseSampler: texture_2d<f32>;
uniform alphaCutOff: f32;
uniform alphaTestFactor: f32;
#endif
#include<clipPlaneFragmentDeclaration>
#include<logDepthDeclaration>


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
#include<logDepthFragment>
    fragmentOutputs.color = uniforms.color;

#define CUSTOM_FRAGMENT_MAIN_END
}