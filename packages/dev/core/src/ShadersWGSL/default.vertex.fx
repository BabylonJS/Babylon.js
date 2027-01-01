#include<defaultUboDeclaration>
#include<multiviewEyeDeclaration>
// Attributes

#define CUSTOM_VERTEX_BEGIN

#ifndef USE_VERTEX_PULLING
attribute position: vec3f;
#ifdef NORMAL
attribute normal: vec3f;
#endif
#ifdef TANGENT
attribute tangent: vec4f;
#endif
#ifdef UV1
attribute uv: vec2f;
#endif
#include<uvAttributeDeclaration>[2..7]
#ifdef VERTEXCOLOR
attribute color: vec4f;
#endif
#endif

#include<helperFunctions>

#include<bonesDeclaration>
#include<bakedVertexAnimationDeclaration>

// Uniforms
#include<instancesDeclaration>
#include<prePassVertexDeclaration>

#include<mainUVVaryingDeclaration>[1..7]

#include<samplerVertexDeclaration>(_DEFINENAME_,DIFFUSE,_VARYINGNAME_,Diffuse)
#include<samplerVertexDeclaration>(_DEFINENAME_,DETAIL,_VARYINGNAME_,Detail)
#include<samplerVertexDeclaration>(_DEFINENAME_,AMBIENT,_VARYINGNAME_,Ambient)
#include<samplerVertexDeclaration>(_DEFINENAME_,OPACITY,_VARYINGNAME_,Opacity)
#include<samplerVertexDeclaration>(_DEFINENAME_,EMISSIVE,_VARYINGNAME_,Emissive)
#include<samplerVertexDeclaration>(_DEFINENAME_,LIGHTMAP,_VARYINGNAME_,Lightmap)
#if defined(SPECULARTERM)
#include<samplerVertexDeclaration>(_DEFINENAME_,SPECULAR,_VARYINGNAME_,Specular)
#endif
#include<samplerVertexDeclaration>(_DEFINENAME_,BUMP,_VARYINGNAME_,Bump)
#include<samplerVertexDeclaration>(_DEFINENAME_,DECAL,_VARYINGNAME_,Decal)

// Output
varying vPositionW: vec3f;
#ifdef NORMAL
varying vNormalW: vec3f;
#endif

#if defined(VERTEXCOLOR) || defined(INSTANCESCOLOR) && defined(INSTANCES)
varying vColor: vec4f;
#endif

#include<bumpVertexDeclaration>

#include<clipPlaneVertexDeclaration>

#include<fogVertexDeclaration>
#include<__decl__lightVxFragment>[0..maxSimultaneousLights]

#include<morphTargetsVertexGlobalDeclaration>
#include<morphTargetsVertexDeclaration>[0..maxSimultaneousMorphTargets]

#ifdef REFLECTIONMAP_SKYBOX
varying vPositionUVW: vec3f;
#endif

#if defined(REFLECTIONMAP_EQUIRECTANGULAR_FIXED) || defined(REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED)
varying vDirectionW: vec3f;
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
varying vViewDepth: f32;
#endif

#include<logDepthDeclaration>

#include<vertexPullingDeclaration>

#define CUSTOM_VERTEX_DEFINITIONS

@vertex
fn main(input : VertexInputs) -> FragmentInputs {
#ifdef MULTIVIEW
    // the eye rendered, for the fragment stage, and its position (see multiviewEyeDeclaration)
    vertexOutputs.vEyeLayer = vertexInputs.viewIndex;
    multiviewEyePosition = select(scene.vEyePositionL, scene.vEyePositionR, vertexInputs.viewIndex != 0u).xyz;
#endif

	#define CUSTOM_VERTEX_MAIN_BEGIN

#ifdef USE_VERTEX_PULLING
	var positionUpdated: vec3f = vec3f(0.0);
    #ifdef NORMAL
	var normalUpdated: vec3f = vec3f(0.0);
    #endif
    #ifdef TANGENT
	var tangentUpdated: vec4f = vec4f(0.0);
    #endif
    #ifdef UV1
	var uvUpdated: vec2f = vec2f(0.0);
    #endif
    #ifdef UV2
    var uv2Updated: vec2f = vec2f(0.0);
    #endif
    #ifdef VERTEXCOLOR
    var colorUpdated: vec4f = vec4f(0.0);
    #endif
#else
	var positionUpdated: vec3f = vertexInputs.position;
    #ifdef NORMAL
	var normalUpdated: vec3f = vertexInputs.normal;
    #endif
    #ifdef TANGENT
	var tangentUpdated: vec4f = vertexInputs.tangent;
    #endif
    #ifdef UV1
	var uvUpdated: vec2f = vertexInputs.uv;
    #endif
    #ifdef UV2
    var uv2Updated: vec2f = vertexInputs.uv2;
    #endif
    #ifdef VERTEXCOLOR
    var colorUpdated: vec4f = vertexInputs.color;
    #endif
#endif

#include<vertexPullingVertex>

#include<morphTargetsVertexGlobal>
#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]

#ifdef REFLECTIONMAP_SKYBOX
	vertexOutputs.vPositionUVW = positionUpdated;
#endif

#define CUSTOM_VERTEX_UPDATE_POSITION

#define CUSTOM_VERTEX_UPDATE_NORMAL

#include<instancesVertex>

#if defined(PREPASS) && ((defined(PREPASS_VELOCITY) || defined(PREPASS_VELOCITY_LINEAR)) && !defined(BONES_VELOCITY_ENABLED)
    // Compute velocity before bones computation
    vertexOutputs.vCurrentPosition = scene.viewProjection * finalWorld * vec4f(positionUpdated, 1.0);
    vertexOutputs.vPreviousPosition = scene.previousViewProjection * finalPreviousWorld * vec4f(positionUpdated, 1.0);
#endif

#ifdef USE_VERTEX_PULLING
#include<bonesVertex>(vertexInputs.matricesIndices,vp_matricesIndices,vertexInputs.matricesWeights,vp_matricesWeights,vertexInputs.matricesIndicesExtra,vp_matricesIndicesExtra,vertexInputs.matricesWeightsExtra,vp_matricesWeightsExtra)
#include<bakedVertexAnimation>(vertexInputs.matricesIndices,vp_matricesIndices,vertexInputs.matricesWeights,vp_matricesWeights,vertexInputs.matricesIndicesExtra,vp_matricesIndicesExtra,vertexInputs.matricesWeightsExtra,vp_matricesWeightsExtra)
#else
#include<bonesVertex>
#include<bakedVertexAnimation>
#endif

	var worldPos: vec4f = finalWorld * vec4f(positionUpdated, 1.0);

#ifdef NORMAL
	var normalWorld: mat3x3f =  mat3x3f(finalWorld[0].xyz, finalWorld[1].xyz, finalWorld[2].xyz);

    #if defined(INSTANCES) && defined(THIN_INSTANCES)
        vertexOutputs.vNormalW = normalUpdated /  vec3f(dot(normalWorld[0], normalWorld[0]), dot(normalWorld[1], normalWorld[1]), dot(normalWorld[2], normalWorld[2]));
        vertexOutputs.vNormalW = normalize(normalWorld * vertexOutputs.vNormalW);
    #else
        #ifdef NONUNIFORMSCALING
            normalWorld = transposeMat3(inverseMat3(normalWorld));
        #endif

        vertexOutputs.vNormalW = normalize(normalWorld * normalUpdated);
    #endif
#endif

#define CUSTOM_VERTEX_UPDATE_WORLDPOS

#ifdef MULTIVIEW
	if (vertexInputs.viewIndex == 0u) {
		vertexOutputs.position = scene.viewProjection * worldPos;
	} else {
		vertexOutputs.position = scene.viewProjectionR * worldPos;
	}
#else
	vertexOutputs.position = scene.viewProjection * worldPos;
#endif

	vertexOutputs.vPositionW =  worldPos.xyz;

#ifdef PREPASS
    #include<prePassVertex>
#endif

#if defined(REFLECTIONMAP_EQUIRECTANGULAR_FIXED) || defined(REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED)
	vertexOutputs.vDirectionW = normalize((finalWorld *  vec4f(positionUpdated, 0.0)).xyz);
#endif

#if defined(CLUSTLIGHT_BATCH) && CLUSTLIGHT_BATCH > 0
    // each eye finds the depth slice of a fragment from its own view (the slices of a light cover its depths in both eyes)
    #ifdef MULTIVIEW
        var clusteredView = scene.view;
        if (vertexInputs.viewIndex != 0u) {
            clusteredView = scene.viewR;
        }
        vertexOutputs.vViewDepth = (clusteredView * worldPos).z;
        #ifdef RIGHT_HANDED
            vertexOutputs.vViewDepth = -vertexOutputs.vViewDepth;
        #endif
    #else
        #ifdef RIGHT_HANDED
            vertexOutputs.vViewDepth = -(scene.view * worldPos).z;
        #else
            vertexOutputs.vViewDepth = (scene.view * worldPos).z;
        #endif
    #endif
#endif

	// Texture coordinates
#ifndef UV1
	var uvUpdated: vec2f = vec2f(0., 0.);
#endif
#ifdef MAINUV1
	vertexOutputs.vMainUV1 = uvUpdated;
#endif
#ifndef UV2
    var uv2Updated: vec2f = vec2f(0., 0.);
#endif
#ifdef MAINUV2
    vertexOutputs.vMainUV2 = uv2Updated;
#endif
    #include<uvVariableDeclaration>[3..7]

    #include<samplerVertexImplementation>(_DEFINENAME_,DIFFUSE,_VARYINGNAME_,Diffuse,_MATRIXNAME_,diffuse,_INFONAME_,DiffuseInfos.x)
    #include<samplerVertexImplementation>(_DEFINENAME_,DETAIL,_VARYINGNAME_,Detail,_MATRIXNAME_,detail,_INFONAME_,DetailInfos.x)
    #include<samplerVertexImplementation>(_DEFINENAME_,AMBIENT,_VARYINGNAME_,Ambient,_MATRIXNAME_,ambient,_INFONAME_,AmbientInfos.x)
    #include<samplerVertexImplementation>(_DEFINENAME_,OPACITY,_VARYINGNAME_,Opacity,_MATRIXNAME_,opacity,_INFONAME_,OpacityInfos.x)
    #include<samplerVertexImplementation>(_DEFINENAME_,EMISSIVE,_VARYINGNAME_,Emissive,_MATRIXNAME_,emissive,_INFONAME_,EmissiveInfos.x)
    #include<samplerVertexImplementation>(_DEFINENAME_,LIGHTMAP,_VARYINGNAME_,Lightmap,_MATRIXNAME_,lightmap,_INFONAME_,LightmapInfos.x)
    #if defined(SPECULARTERM)
    #include<samplerVertexImplementation>(_DEFINENAME_,SPECULAR,_VARYINGNAME_,Specular,_MATRIXNAME_,specular,_INFONAME_,SpecularInfos.x)
    #endif
    #include<samplerVertexImplementation>(_DEFINENAME_,BUMP,_VARYINGNAME_,Bump,_MATRIXNAME_,bump,_INFONAME_,BumpInfos.x)
    #include<samplerVertexImplementation>(_DEFINENAME_,DECAL,_VARYINGNAME_,Decal,_MATRIXNAME_,decal,_INFONAME_,DecalInfos.x)

#include<bumpVertex>
#include<clipPlaneVertex>
#include<fogVertex>
#include<shadowsVertex>[0..maxSimultaneousLights]

#include<vertexColorMixing>

#include<logDepthVertex>

#define CUSTOM_VERTEX_MAIN_END

}
