// Attributes
attribute vec2 position;

// Output
varying vec2 vUV;
#ifdef MULTIVIEW
varying float vEyeLayer;
#endif

const vec2 madd = vec2(0.5, 0.5);


#define CUSTOM_VERTEX_DEFINITIONS

void main(void) {

#define CUSTOM_VERTEX_MAIN_BEGIN

	vUV = position * madd + madd;
#ifdef MULTIVIEW
	vEyeLayer = float(gl_ViewID_OVR);
#endif
	gl_Position = vec4(position, 0.0, 1.0);

#define CUSTOM_VERTEX_MAIN_END
}