// Attributes
attribute vec2 position;

#if defined(EMISSIVE) || defined(MERGE_BOUNDS)
// Uniforms
uniform vec4 mergeBounds;
#endif

// Output
varying vec2 vUV;
#ifdef MULTIVIEW
varying float vEyeLayer;
#endif

const vec2 madd = vec2(0.5, 0.5);


#define CUSTOM_VERTEX_DEFINITIONS

void main(void) {

#define CUSTOM_VERTEX_MAIN_BEGIN

#if defined(EMISSIVE) || defined(MERGE_BOUNDS)
	vec2 ndcPos = position * (mergeBounds.xy + vec2(1.0)) + mergeBounds.zw;
	vUV = ndcPos * madd + madd;
	gl_Position = vec4(ndcPos, 0.0, 1.0);
#else
	vUV = position * madd + madd;
	gl_Position = vec4(position, 0.0, 1.0);
#endif
#ifdef MULTIVIEW
	vEyeLayer = float(gl_ViewID_OVR);
#endif

#define CUSTOM_VERTEX_MAIN_END
}