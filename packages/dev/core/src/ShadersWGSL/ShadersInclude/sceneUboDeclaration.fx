struct Scene {
    viewProjection : mat4x4<f32>,
#ifdef MULTIVIEW
	viewProjectionR : mat4x4<f32>,
#endif 
    view : mat4x4<f32>,
    projection : mat4x4<f32>,
    vEyePosition : vec4<f32>,
    inverseProjection : mat4x4<f32>,
#ifdef MULTIVIEW
    viewR : mat4x4<f32>,
    projectionR : mat4x4<f32>,
    inverseProjectionR : mat4x4<f32>,
    vEyePositionR : vec4<f32>,
    vEyePositionL : vec4<f32>,
#endif
    // the viewport in fragment coordinates: its origin (xy) and the inverse of its size (zw)
    viewportInfo : vec4<f32>,
    previousViewProjection : mat4x4<f32>,
    taaJitter : vec2<f32>,
#ifdef MULTIVIEW
    previousViewProjectionR : mat4x4<f32>,
#endif
};

#define SCENE_UBO

var<uniform> scene : Scene;
