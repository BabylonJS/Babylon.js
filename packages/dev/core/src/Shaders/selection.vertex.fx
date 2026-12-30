// Attributes
attribute vec3 position;
#if defined(INSTANCES) && !defined(THIN_INSTANCES)
#ifdef OUTLINELAYER_COLORS
// The selection id carries a color index, and needs every bit of a float to split exactly
attribute highp float instanceSelectionId;
#else
attribute float instanceSelectionId;
#endif
#endif

#include<bonesDeclaration>
#include<bakedVertexAnimationDeclaration>
#include<morphTargetsVertexGlobalDeclaration>
#include<morphTargetsVertexDeclaration>[0..maxSimultaneousMorphTargets]

#include<clipPlaneVertexDeclaration>

// Uniforms

#include<instancesDeclaration>
uniform mat4 viewProjection;

#ifdef STORE_CAMERASPACE_Z
uniform mat4 view;
#else
uniform vec2 depthValues;
#endif

#if defined(OUTLINELAYER_COLORS) && (!defined(INSTANCES) || defined(THIN_INSTANCES))
uniform highp float selectionId;
#endif

// Output
#ifdef OUTLINELAYER_COLORS
// The selection number and the color index, split from the selection id here, where high precision is always available
#ifdef INSTANCES
flat varying float vSelectionNumber;
flat varying float vSelectionColorIndex;
#else
varying float vSelectionNumber;
varying float vSelectionColorIndex;
#endif
#elif defined(INSTANCES) && !defined(THIN_INSTANCES)
flat varying float vSelectionId;
#endif

#ifdef STORE_CAMERASPACE_Z
varying float vViewPosZ;
#else
varying float vDepthMetric;
#endif

#ifdef ALPHATEST
varying vec2 vUV;
uniform mat4 diffuseMatrix;
#ifdef UV1
attribute vec2 uv;
#endif
#ifdef UV2
attribute vec2 uv2;
#endif
#endif

#define CUSTOM_VERTEX_DEFINITIONS

void main(void) {
    
#define CUSTOM_VERTEX_MAIN_BEGIN

    vec3 positionUpdated = position;
#ifdef UV1
    vec2 uvUpdated = uv;
#endif
#ifdef UV2
    vec2 uv2Updated = uv2;
#endif
#include<morphTargetsVertexGlobal>
#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]
#include<instancesVertex>
#include<bonesVertex>
#include<bakedVertexAnimation>
    vec4 worldPos = finalWorld * vec4(positionUpdated, 1.0);
    gl_Position = viewProjection * worldPos;

#ifdef ALPHATEST
#ifdef UV1
    vUV = vec2(diffuseMatrix * vec4(uvUpdated, 1.0, 0.0));
#endif
#ifdef UV2
    vUV = vec2(diffuseMatrix * vec4(uv2Updated, 1.0, 0.0));
#endif
#endif

    #ifdef STORE_CAMERASPACE_Z
        vViewPosZ = (view * worldPos).z;
    #else
        #ifdef USE_REVERSE_DEPTHBUFFER
            vDepthMetric = ((-gl_Position.z + depthValues.x) / (depthValues.y));
        #else
            vDepthMetric = ((gl_Position.z + depthValues.x) / (depthValues.y));
        #endif
    #endif

#ifdef OUTLINELAYER_COLORS
    // selectionId = (selectionNumber - 1) * OUTLINELAYER_MAX_COLORS + colorIndex + 1
#if defined(INSTANCES) && !defined(THIN_INSTANCES)
    highp float selectionIdWithColor = instanceSelectionId;
#else
    highp float selectionIdWithColor = selectionId;
#endif
    highp float selectionNumber = floor((selectionIdWithColor - 0.5) / float(OUTLINELAYER_MAX_COLORS)) + 1.0;
    vSelectionNumber = selectionNumber;
    vSelectionColorIndex = selectionIdWithColor - 1.0 - (selectionNumber - 1.0) * float(OUTLINELAYER_MAX_COLORS);
#elif defined(INSTANCES) && !defined(THIN_INSTANCES)
    vSelectionId = instanceSelectionId;
#endif

#include<clipPlaneVertex>

#define CUSTOM_VERTEX_MAIN_END
}
