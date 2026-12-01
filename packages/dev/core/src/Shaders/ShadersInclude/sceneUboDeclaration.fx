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
#endif
};

