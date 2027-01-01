layout(std140, column_major) uniform;

uniform Scene {
    mat4 viewProjection;
#ifdef MULTIVIEW
	mat4 viewProjectionR;
#endif 
	mat4 view;
	mat4 projection;
    vec4 vEyePosition;
	mat4 inverseProjection;
#ifdef MULTIVIEW
	mat4 viewR;
	mat4 projectionR;
	mat4 inverseProjectionR;
	vec4 vEyePositionR;
	vec4 vEyePositionL;
#endif
	vec4 viewportInfo;
};

// The viewport in fragment coordinates: its origin (xy) and the inverse of its size (zw). What is indexed by the position of a fragment
// on the screen (noise, vignette) is indexed relative to it to be the same in each viewport (eyes side by side in a framebuffer)
#define SCENE_VIEWPORT_INFO

