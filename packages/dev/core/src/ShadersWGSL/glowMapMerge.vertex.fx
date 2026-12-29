// Attributes
attribute position: vec2f;

#if defined(EMISSIVE) || defined(MERGE_BOUNDS)
// Uniforms
uniform mergeBounds: vec4f;
#endif

// Output
varying vUV: vec2f;

#define CUSTOM_VERTEX_DEFINITIONS

@vertex
fn main(input : VertexInputs) -> FragmentInputs {
	const madd: vec2f =  vec2f(0.5, 0.5);

#define CUSTOM_VERTEX_MAIN_BEGIN

#if defined(EMISSIVE) || defined(MERGE_BOUNDS)
	let ndcPos: vec2f = vertexInputs.position * (uniforms.mergeBounds.xy + vec2f(1.0, 1.0)) + uniforms.mergeBounds.zw;
	vertexOutputs.vUV = ndcPos * madd + madd;
	vertexOutputs.position = vec4f(ndcPos, 0.0, 1.0);
#else
	vertexOutputs.vUV = vertexInputs.position * madd + madd;
	vertexOutputs.position =  vec4f(vertexInputs.position, 0.0, 1.0);
#endif

#define CUSTOM_VERTEX_MAIN_END
}