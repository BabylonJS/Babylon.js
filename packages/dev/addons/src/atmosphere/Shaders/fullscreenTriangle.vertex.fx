// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

precision highp float;

#include<__decl__atmosphereFragment>

#if POSITION_VEC2
attribute vec2 position;
#else
attribute vec3 position;
#endif

uniform float depth;

varying vec2 uv;
#if COMPUTE_WORLD_RAY
varying vec3 positionOnNearPlane;
#endif

#if COMPUTE_WORLD_RAY
#if USE_REVERSE_DEPTHBUFFER
const float nearPlaneNDC = 1.;
#elif IS_NDC_HALF_ZRANGE
const float nearPlaneNDC = 0.;
#else
const float nearPlaneNDC = -1.;
#endif
#endif

void main() {
    gl_Position = vec4(position.xy, depth, 1.);
    uv = 0.5 * position.xy + vec2(0.5);

    #if COMPUTE_WORLD_RAY
    #ifdef MULTIVIEW
    // Both eyes render at once: each eye sees the sky through its own view and (off-axis) projection.
    mat4 inverseViewProjectionOfEye = gl_ViewID_OVR == 0u ? inverseViewProjectionWithoutTranslation : inverseViewProjectionWithoutTranslationR;
    positionOnNearPlane = (inverseViewProjectionOfEye * vec4(position.xy, nearPlaneNDC, 1.)).xyz;
    #else
    positionOnNearPlane = (inverseViewProjectionWithoutTranslation * vec4(position.xy, nearPlaneNDC, 1.)).xyz;
    #endif
    #endif
}