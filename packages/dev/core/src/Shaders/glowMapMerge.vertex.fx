// Attributes
attribute vec2 position;

#ifdef EMISSIVE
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

#ifdef EMISSIVE
	vec2 ndcPos = position * (mergeBounds.xy + vec2(1.0)) + mergeBounds.zw;
	vUV = ndcPos * madd + madd;
	gl_Position = vec4(ndcPos, 0.0, 1.0);
#else
	vUV = position * madd + madd;
#ifdef MULTIVIEW
	vEyeLayer = float(gl_ViewID_OVR);
#endif
	gl_Position = vec4(position, 0.0, 1.0);
#endif

#define CUSTOM_VERTEX_MAIN_END
}