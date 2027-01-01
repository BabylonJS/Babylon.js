import { Logger } from "../Misc/logger";
import { type Scene } from "../scene";
import { type Effect, type IEffectCreationOptions } from "./effect";
import { type AbstractMesh } from "../Meshes/abstractMesh";
import { Constants } from "../Engines/constants";
import { EngineStore } from "../Engines/engineStore";
import { type Mesh } from "../Meshes/mesh";
import { type UniformBuffer } from "./uniformBuffer";
import { type BaseTexture } from "./Textures/baseTexture";
import { type PrePassConfiguration } from "./prePassConfiguration";
import { type Light } from "../Lights/light";
import { MaterialDrawBindFlags, type MaterialDefines } from "./materialDefines";
import { type EffectFallbacks } from "./effectFallbacks";
import { LightConstants } from "../Lights/lightConstants";
import { type AbstractEngine } from "../Engines/abstractEngine";
import { type Material } from "./material";
import { type Nullable } from "../types";
import { PrepareDefinesForClipPlanes } from "./clipPlaneMaterialHelper";
import { type MorphTargetManager } from "../Morph/morphTargetManager";
import { type IColor3Like } from "core/Maths/math.like";
import { MaterialFlags } from "./materialFlags";
import { type CubeTexture } from "./Textures/cubeTexture";
import { type Color3 } from "core/Maths/math.color";
import { ShaderLanguage } from "./shaderLanguage";
import { type Camera } from "../Cameras/camera";
import { type RenderTargetTexture } from "./Textures/renderTargetTexture";
import { type ThinTexture } from "./Textures/thinTexture";

/**
 * Binds the logarithmic depth information from the scene to the effect for the given defines.
 * @param defines The generated defines used in the effect
 * @param effect The effect we are binding the data to
 * @param scene The scene we are willing to render with logarithmic scale for
 */
export function BindLogDepth(defines: any, effect: Effect, scene: Scene): void {
    const enabled = !defines
        ? true
        : typeof defines === "string" || Array.isArray(defines)
          ? defines.indexOf("LOGARITHMICDEPTH") >= 0
          : typeof defines._drawBindFlags === "number" && !defines.isDirty && (defines._drawBindFlags & MaterialDrawBindFlags.Initialized) !== 0
            ? (defines._drawBindFlags & MaterialDrawBindFlags.LogarithmicDepth) !== 0
            : Boolean(defines["LOGARITHMICDEPTH"]);
    if (enabled) {
        const camera = scene.activeCamera as Camera;
        if (camera.mode === Constants.ORTHOGRAPHIC_CAMERA) {
            Logger.Error("Logarithmic depth is not compatible with orthographic cameras!", 20);
        }
        effect.setFloat("logarithmicDepthConstant", 2.0 / (Math.log(camera.maxZ + 1.0) / Math.LN2));
    }
}

// Temps
const TempFogColor: IColor3Like = { r: 0, g: 0, b: 0 };
const TmpMorphInfluencers = {
    NUM_MORPH_INFLUENCERS: 0,
    NORMAL: false,
    TANGENT: false,
    UV: false,
    UV2: false,
    COLOR: false,
};

/**
 * Binds the fog information from the scene to the effect for the given mesh.
 * @param scene The scene the lights belongs to
 * @param mesh The mesh we are binding the information to render
 * @param effect The effect we are binding the data to
 * @param linearSpace Defines if the fog effect is applied in linear space
 */
export function BindFogParameters(scene: Scene, mesh?: AbstractMesh, effect?: Effect, linearSpace = false): void {
    if (effect && scene.fogEnabled && (!mesh || mesh.applyFog) && scene.fogMode !== Constants.FOGMODE_NONE) {
        effect.setFloat4("vFogInfos", scene.fogMode, scene.fogStart, scene.fogEnd, scene.fogDensity);
        // Convert fog color to linear space if used in a linear space computed shader.
        if (linearSpace) {
            scene.fogColor.toLinearSpaceToRef(TempFogColor, scene.getEngine().useExactSrgbConversions);
            effect.setColor3("vFogColor", TempFogColor);
        } else {
            effect.setColor3("vFogColor", scene.fogColor);
        }
    }
}

/**
 * Prepares the list of attributes and defines required for morph targets.
 * @param morphTargetManager The manager for the morph targets
 * @param defines The current list of defines
 * @param attribs The current list of attributes
 * @param mesh The mesh to prepare the defines and attributes for
 * @param usePositionMorph Whether the position morph target is used
 * @param useNormalMorph Whether the normal morph target is used
 * @param useTangentMorph Whether the tangent morph target is used
 * @param useUVMorph Whether the UV morph target is used
 * @param useUV2Morph Whether the UV2 morph target is used
 * @param useColorMorph Whether the color morph target is used
 * @returns The maxSimultaneousMorphTargets for the effect
 */
export function PrepareDefinesAndAttributesForMorphTargets(
    morphTargetManager: MorphTargetManager,
    defines: string[],
    attribs: string[],
    mesh: AbstractMesh,
    usePositionMorph: boolean,
    useNormalMorph: boolean,
    useTangentMorph: boolean,
    useUVMorph: boolean,
    useUV2Morph: boolean,
    useColorMorph: boolean
): number {
    const numMorphInfluencers = morphTargetManager.numMaxInfluencers || morphTargetManager.numInfluencers;
    if (numMorphInfluencers <= 0) {
        return 0;
    }

    defines.push("#define MORPHTARGETS");

    if (morphTargetManager.hasPositions) {
        defines.push("#define MORPHTARGETTEXTURE_HASPOSITIONS");
    }
    if (morphTargetManager.hasNormals) {
        defines.push("#define MORPHTARGETTEXTURE_HASNORMALS");
    }
    if (morphTargetManager.hasTangents) {
        defines.push("#define MORPHTARGETTEXTURE_HASTANGENTS");
    }
    if (morphTargetManager.hasUVs) {
        defines.push("#define MORPHTARGETTEXTURE_HASUVS");
    }
    if (morphTargetManager.hasUV2s) {
        defines.push("#define MORPHTARGETTEXTURE_HASUV2S");
    }
    if (morphTargetManager.hasColors) {
        defines.push("#define MORPHTARGETTEXTURE_HASCOLORS");
    }

    if (morphTargetManager.supportsPositions && usePositionMorph) {
        defines.push("#define MORPHTARGETS_POSITION");
    }
    if (morphTargetManager.supportsNormals && useNormalMorph) {
        defines.push("#define MORPHTARGETS_NORMAL");
    }
    if (morphTargetManager.supportsTangents && useTangentMorph) {
        defines.push("#define MORPHTARGETS_TANGENT");
    }
    if (morphTargetManager.supportsUVs && useUVMorph) {
        defines.push("#define MORPHTARGETS_UV");
    }
    if (morphTargetManager.supportsUV2s && useUV2Morph) {
        defines.push("#define MORPHTARGETS_UV2");
    }
    if (morphTargetManager.supportsColors && useColorMorph) {
        defines.push("#define MORPHTARGETS_COLOR");
    }

    defines.push("#define NUM_MORPH_INFLUENCERS " + numMorphInfluencers);

    if (morphTargetManager.isUsingTextureForTargets) {
        defines.push("#define MORPHTARGETS_TEXTURE");
    }

    TmpMorphInfluencers.NUM_MORPH_INFLUENCERS = numMorphInfluencers;
    TmpMorphInfluencers.NORMAL = useNormalMorph;
    TmpMorphInfluencers.TANGENT = useTangentMorph;
    TmpMorphInfluencers.UV = useUVMorph;
    TmpMorphInfluencers.UV2 = useUV2Morph;
    TmpMorphInfluencers.COLOR = useColorMorph;

    PrepareAttributesForMorphTargets(attribs, mesh, TmpMorphInfluencers, usePositionMorph);
    return numMorphInfluencers;
}

/**
 * Prepares the list of attributes required for morph targets according to the effect defines.
 * @param attribs The current list of supported attribs
 * @param mesh The mesh to prepare the morph targets attributes for
 * @param influencers The number of influencers
 */
export function PrepareAttributesForMorphTargetsInfluencers(attribs: string[], mesh: AbstractMesh, influencers: number): void {
    TmpMorphInfluencers.NUM_MORPH_INFLUENCERS = influencers;
    TmpMorphInfluencers.NORMAL = false;
    TmpMorphInfluencers.TANGENT = false;
    TmpMorphInfluencers.UV = false;
    TmpMorphInfluencers.UV2 = false;
    TmpMorphInfluencers.COLOR = false;
    PrepareAttributesForMorphTargets(attribs, mesh, TmpMorphInfluencers, true);
}

/**
 * Prepares the list of attributes required for morph targets according to the effect defines.
 * @param attribs The current list of supported attribs
 * @param mesh The mesh to prepare the morph targets attributes for
 * @param defines The current Defines of the effect
 * @param usePositionMorph Whether the position morph target is used
 */
export function PrepareAttributesForMorphTargets(attribs: string[], mesh: AbstractMesh, defines: any, usePositionMorph = true): void {
    const influencers = defines["NUM_MORPH_INFLUENCERS"];

    if (influencers > 0 && EngineStore.LastCreatedEngine) {
        const maxAttributesCount = EngineStore.LastCreatedEngine.getCaps().maxVertexAttribs;
        const manager = (mesh as Mesh).morphTargetManager;
        if (manager?.isUsingTextureForTargets) {
            return;
        }
        const position = manager && manager.supportsPositions && usePositionMorph;
        const normal = manager && manager.supportsNormals && defines["NORMAL"];
        const tangent = manager && manager.supportsTangents && defines["TANGENT"];
        const uv = manager && manager.supportsUVs && defines["UV1"];
        const uv2 = manager && manager.supportsUV2s && defines["UV2"];
        const color = manager && manager.supportsColors && defines["VERTEXCOLOR"];
        for (let index = 0; index < influencers; index++) {
            if (position) {
                attribs.push(Constants.PositionKind + index);
            }

            if (normal) {
                attribs.push(Constants.NormalKind + index);
            }

            if (tangent) {
                attribs.push(Constants.TangentKind + index);
            }

            if (uv) {
                attribs.push(Constants.UVKind + "_" + index);
            }

            if (uv2) {
                attribs.push(Constants.UV2Kind + "_" + index);
            }

            if (color) {
                attribs.push(Constants.ColorKind + index);
            }

            if (attribs.length > maxAttributesCount) {
                Logger.Error("Cannot add more vertex attributes for mesh " + mesh.name);
            }
        }
    }
}

/**
 * Add the list of attributes required for instances to the attribs array.
 * @param attribs The current list of supported attribs
 * @param needsPreviousMatrices If the shader needs previous matrices
 */
export function PushAttributesForInstances(attribs: string[], needsPreviousMatrices: boolean = false): void {
    attribs.push("world0");
    attribs.push("world1");
    attribs.push("world2");
    attribs.push("world3");
    if (needsPreviousMatrices) {
        attribs.push("previousWorld0");
        attribs.push("previousWorld1");
        attribs.push("previousWorld2");
        attribs.push("previousWorld3");
    }
}

/**
 * Binds the morph targets information from the mesh to the effect.
 * @param abstractMesh The mesh we are binding the information to render
 * @param effect The effect we are binding the data to
 */
export function BindMorphTargetParameters(abstractMesh: AbstractMesh, effect: Effect): void {
    const manager = (<Mesh>abstractMesh).morphTargetManager;
    if (!abstractMesh || !manager) {
        return;
    }

    effect.setFloatArray("morphTargetInfluences", manager.influences);
}

/**
 * Binds the scene's uniform buffer to the effect.
 * @param effect defines the effect to bind to the scene uniform buffer
 * @param sceneUbo defines the uniform buffer storing scene data
 */
export function BindSceneUniformBuffer(effect: Effect, sceneUbo: UniformBuffer): void {
    sceneUbo.bindToEffect(effect, "Scene");
}

/**
 * Update parameters for IBL
 * @param scene The scene
 * @param defines The list of shader defines for the material
 * @param ubo The uniform buffer to update
 * @param reflectionColor The color to use for the reflection
 * @param reflectionTexture The IBL texture
 * @param realTimeFiltering Whether realtime filtering of IBL texture is being used
 * @param supportTextureInfo Whether the texture info is supported
 * @param supportLocalProjection Whether local projection is supported
 * @param usePBR Whether PBR is being used
 * @param supportSH Whether spherical harmonics are supported
 * @param useColor Whether to use the reflection color
 * @param reflectionBlur The level of blur of the reflection
 */
export function BindIBLParameters(
    scene: Scene,
    defines: any,
    ubo: UniformBuffer,
    reflectionColor: Color3,
    reflectionTexture: Nullable<BaseTexture> = null,
    realTimeFiltering: boolean = false,
    supportTextureInfo: boolean = false,
    supportLocalProjection: boolean = false,
    usePBR: boolean = false,
    supportSH: boolean = false,
    useColor: boolean = false,
    reflectionBlur: number = 0
): void {
    if (scene.texturesEnabled) {
        if (reflectionTexture && MaterialFlags.ReflectionTextureEnabled) {
            ubo.updateMatrix("reflectionMatrix", reflectionTexture.getReflectionTextureMatrix());
            ubo.updateFloat2("vReflectionInfos", reflectionTexture.level * scene.iblIntensity, reflectionBlur);

            if (supportLocalProjection && (<any>reflectionTexture).boundingBoxSize) {
                const cubeTexture = <CubeTexture>reflectionTexture;

                ubo.updateVector3("vReflectionPosition", cubeTexture.boundingBoxPosition);
                ubo.updateVector3("vReflectionSize", cubeTexture.boundingBoxSize);
            }

            if (realTimeFiltering) {
                const width = reflectionTexture.getSize().width;
                ubo.updateFloat2("vReflectionFilteringInfo", width, Math.log2(width));
            }

            if (supportSH && !defines.USEIRRADIANCEMAP) {
                const polynomials = reflectionTexture.sphericalPolynomial;
                if (defines.USESPHERICALFROMREFLECTIONMAP && polynomials) {
                    if (defines.SPHERICAL_HARMONICS) {
                        const preScaledHarmonics = polynomials.preScaledHarmonics;
                        ubo.updateVector3("vSphericalL00", preScaledHarmonics.l00);
                        ubo.updateVector3("vSphericalL1_1", preScaledHarmonics.l1_1);
                        ubo.updateVector3("vSphericalL10", preScaledHarmonics.l10);
                        ubo.updateVector3("vSphericalL11", preScaledHarmonics.l11);
                        ubo.updateVector3("vSphericalL2_2", preScaledHarmonics.l2_2);
                        ubo.updateVector3("vSphericalL2_1", preScaledHarmonics.l2_1);
                        ubo.updateVector3("vSphericalL20", preScaledHarmonics.l20);
                        ubo.updateVector3("vSphericalL21", preScaledHarmonics.l21);
                        ubo.updateVector3("vSphericalL22", preScaledHarmonics.l22);
                    } else {
                        ubo.updateFloat3("vSphericalX", polynomials.x.x, polynomials.x.y, polynomials.x.z);
                        ubo.updateFloat3("vSphericalY", polynomials.y.x, polynomials.y.y, polynomials.y.z);
                        ubo.updateFloat3("vSphericalZ", polynomials.z.x, polynomials.z.y, polynomials.z.z);
                        ubo.updateFloat3("vSphericalXX_ZZ", polynomials.xx.x - polynomials.zz.x, polynomials.xx.y - polynomials.zz.y, polynomials.xx.z - polynomials.zz.z);
                        ubo.updateFloat3("vSphericalYY_ZZ", polynomials.yy.x - polynomials.zz.x, polynomials.yy.y - polynomials.zz.y, polynomials.yy.z - polynomials.zz.z);
                        ubo.updateFloat3("vSphericalZZ", polynomials.zz.x, polynomials.zz.y, polynomials.zz.z);
                        ubo.updateFloat3("vSphericalXY", polynomials.xy.x, polynomials.xy.y, polynomials.xy.z);
                        ubo.updateFloat3("vSphericalYZ", polynomials.yz.x, polynomials.yz.y, polynomials.yz.z);
                        ubo.updateFloat3("vSphericalZX", polynomials.zx.x, polynomials.zx.y, polynomials.zx.z);
                    }
                }
            } else if (usePBR) {
                // If we're using an irradiance map with a dominant direction assigned, set it.
                if (defines.USEIRRADIANCEMAP && defines.USE_IRRADIANCE_DOMINANT_DIRECTION && reflectionTexture.irradianceTexture) {
                    ubo.updateVector3("vReflectionDominantDirection", reflectionTexture.irradianceTexture!._dominantDirection!);
                }
            }

            if (supportTextureInfo) {
                ubo.updateFloat3("vReflectionMicrosurfaceInfos", reflectionTexture.getSize().width, reflectionTexture.lodGenerationScale, reflectionTexture.lodGenerationOffset);
            }
        }
    }
    if (useColor) {
        ubo.updateColor3("vReflectionColor", reflectionColor);
    }
}

/**
 * Update parameters for IBL
 * @param scene The scene
 * @param defines The list of shader defines for the material
 * @param ubo The uniform buffer to update
 * @param reflectionTexture The IBL texture
 * @param realTimeFiltering Whether realtime filtering of IBL texture is being used
 * @param effect The effect drawing (its defines select the sampler bound for a mirror's eye layers in multiview)
 */
export function BindIBLSamplers(
    scene: Scene,
    defines: any,
    ubo: UniformBuffer,
    reflectionTexture: Nullable<BaseTexture> = null,
    realTimeFiltering: boolean = false,
    effect: Nullable<Effect> = null
): void {
    if (reflectionTexture && MaterialFlags.ReflectionTextureEnabled) {
        const hasPackedFlags = typeof defines?._drawBindFlags === "number" && !defines.isDirty && (defines._drawBindFlags & MaterialDrawBindFlags.Initialized) !== 0;
        const lodBased = hasPackedFlags ? (defines._drawBindFlags & MaterialDrawBindFlags.LodBasedMicrosurface) !== 0 : Boolean(defines.LODBASEDMICROSFURACE);
        const multiviewOrEyeLayers = hasPackedFlags
            ? (defines._drawBindFlags & (MaterialDrawBindFlags.Multiview | MaterialDrawBindFlags.ReflectionMapEyeLayers)) !== 0
            : Boolean(defines.MULTIVIEW || defines.REFLECTIONMAP_EYE_LAYERS);
        const useIrradianceMap = hasPackedFlags ? (defines._drawBindFlags & MaterialDrawBindFlags.UseIrradianceMap) !== 0 : Boolean(defines.USEIRRADIANCEMAP);
        if (lodBased) {
            // (bound for each draw: a single view checks no more than its defines)
            ubo.setTexture("reflectionSampler", multiviewOrEyeLayers ? GetReflectionSamplerTexture(reflectionTexture, defines, effect) : reflectionTexture);
        } else if (multiviewOrEyeLayers && EffectHasDefine(effect, "REFLECTIONMAP_EYE_LAYERS")) {
            // sampled with texture LOD (the background material's TEXTURELODSUPPORT)
            ubo.setTexture("reflectionSampler", GetReflectionSamplerTexture(reflectionTexture, defines, effect));
        } else {
            ubo.setTexture("reflectionSampler", reflectionTexture._lodTextureMid || reflectionTexture);
            ubo.setTexture("reflectionSamplerLow", reflectionTexture._lodTextureLow || reflectionTexture);
            ubo.setTexture("reflectionSamplerHigh", reflectionTexture._lodTextureHigh || reflectionTexture);
        }

        if (useIrradianceMap) {
            ubo.setTexture("irradianceSampler", reflectionTexture.irradianceTexture);
        }

        //if realtime filtering and using CDF maps, set them.
        const cdfGenerator = scene.iblCdfGenerator;
        if (realTimeFiltering && cdfGenerator) {
            ubo.setTexture("icdfSampler", cdfGenerator.getIcdfTexture());
        }
    }
}

/**
 * Tells whether a texture stores only red and green channels in [0, 1]: a normal map in it holds the X and Y of its normals,
 * and the shader rebuilds Z, which would read 0. These are RG (8 bit, half and full float, 16 bit normalized) and BC5 (RGTC2).
 * The signed formats are left out: they store [-1, 1], which normal maps are not decoded from. So are the integer formats,
 * which materials can't sample as floats.
 * @param texture the texture to check
 * @returns true if the texture has the red and green channels only, unsigned and normalized or float
 */
export function IsTwoChannelTexture(texture: Nullable<BaseTexture>): boolean {
    const internalTexture = texture?.getInternalTexture();
    if (!internalTexture) {
        return false;
    }
    switch (internalTexture.format) {
        case Constants.TEXTUREFORMAT_RG:
            // with bytes, it is RG8_SNORM
            return internalTexture.type !== Constants.TEXTURETYPE_BYTE;
        case Constants.TEXTUREFORMAT_RG16_UNORM:
        case Constants.TEXTUREFORMAT_COMPRESSED_RED_GREEN_RGTC2:
            return true;
    }
    return false;
}

/**
 * Helps preparing the defines values about the UVs in used in the effect.
 * UVs are shared as much as we can across channels in the shaders.
 * @param texture The texture we are preparing the UVs for
 * @param defines The defines to update
 * @param key The channel key "diffuse", "specular"... used in the shader
 */
export function PrepareDefinesForMergedUV(texture: BaseTexture, defines: any, key: string): void {
    defines._needUVs = true;
    defines[key] = true;
    if (texture.optimizeUVAllocation && texture.getTextureMatrix().isIdentityAs3x2()) {
        defines[key + "DIRECTUV"] = texture.coordinatesIndex + 1;
        defines["MAINUV" + (texture.coordinatesIndex + 1)] = true;
    } else {
        defines[key + "DIRECTUV"] = 0;
    }
}

/**
 * Binds a texture matrix value to its corresponding uniform
 * @param texture The texture to bind the matrix for
 * @param uniformBuffer The uniform buffer receiving the data
 * @param key The channel key "diffuse", "specular"... used in the shader
 */
export function BindTextureMatrix(texture: BaseTexture, uniformBuffer: UniformBuffer, key: string): void {
    const matrix = texture.getTextureMatrix();

    uniformBuffer.updateMatrix(key + "Matrix", matrix);
}

/**
 * Prepares the list of attributes required for baked vertex animations according to the effect defines.
 * @param attribs The current list of supported attribs
 * @param mesh The mesh to prepare for baked vertex animations
 * @param defines The current Defines of the effect
 */
export function PrepareAttributesForBakedVertexAnimation(attribs: string[], mesh: AbstractMesh, defines: any): void {
    const enabled = defines["BAKED_VERTEX_ANIMATION_TEXTURE"] && defines["INSTANCES"];

    if (enabled) {
        attribs.push("bakedVertexAnimationSettingsInstanced");
    }
}

// Copies the bones transformation matrices into the target array and returns the target's reference
function CopyBonesTransformationMatrices(source: Float32Array, target: Float32Array): Float32Array {
    target.set(source);

    return target;
}

/**
 * Binds the bones information from the mesh to the effect.
 * @param mesh The mesh we are binding the information to render
 * @param effect The effect we are binding the data to
 * @param prePassConfiguration Configuration for the prepass, in case prepass is activated
 */
export function BindBonesParameters(mesh?: AbstractMesh, effect?: Effect, prePassConfiguration?: PrePassConfiguration): void {
    if (!effect || !mesh) {
        return;
    }
    if (mesh.computeBonesUsingShaders && effect._bonesComputationForcedToCPU) {
        mesh.computeBonesUsingShaders = false;
    }

    if (mesh.useBones && mesh.computeBonesUsingShaders && mesh.skeleton) {
        const skeleton = mesh.skeleton;

        if (skeleton.isUsingTextureForMatrices && effect.getUniformIndex("boneTextureInfo") > -1) {
            const boneTexture = skeleton.getTransformMatrixTexture(mesh);
            effect.setTexture("boneSampler", boneTexture);
            effect.setFloat2("boneTextureInfo", skeleton._textureWidth, skeleton._textureHeight);
        } else {
            const matrices = skeleton.getTransformMatrices(mesh);

            if (matrices) {
                effect.setMatrices("mBones", matrices);
                const scene = mesh.getScene();
                const prePassRenderer = scene.prePassRenderer;
                const currentPrePassRT = prePassRenderer?.getRenderTarget?.();
                const effectWritesSkinnedVelocity =
                    typeof effect.defines === "string"
                        ? EffectHasDefine(effect, "BONES_VELOCITY_ENABLED") && (EffectHasDefine(effect, "PREPASS_VELOCITY") || EffectHasDefine(effect, "PREPASS_VELOCITY_LINEAR"))
                        : true;
                if (
                    prePassConfiguration &&
                    prePassRenderer &&
                    prePassRenderer.enabled &&
                    (!currentPrePassRT || currentPrePassRT.enabled) &&
                    effectWritesSkinnedVelocity &&
                    (prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_TEXTURE_TYPE) !== -1 || prePassRenderer.getIndex(Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE) !== -1)
                ) {
                    const isExcluded = !!prePassRenderer.excludedSkinnedMesh && prePassRenderer.excludedSkinnedMesh.indexOf(mesh) !== -1;
                    if (isExcluded) {
                        // When a mesh is excluded after a velocity-writing shader is already compiled and still bound,
                        // bind the current pose as mPreviousBones so bone velocity is zero without advancing or allocating history.
                        if (typeof effect.defines === "string") {
                            effect.setMatrices("mPreviousBones", matrices);
                        }
                    } else {
                        // the bones of the prepass target and view being rendered (each target and rig eye has its own)
                        const history = prePassConfiguration._getEyeConfiguration(scene, currentPrePassRT);
                        if (!history.previousBones[mesh.uniqueId]) {
                            history.previousBones[mesh.uniqueId] = matrices.slice();
                        }
                        effect.setMatrices("mPreviousBones", history.previousBones[mesh.uniqueId]);
                        CopyBonesTransformationMatrices(matrices, history.previousBones[mesh.uniqueId]);
                    }
                }
            }
        }
    }
}

/**
 * Binds the light information to the effect.
 * @param light The light containing the generator
 * @param effect The effect we are binding the data to
 * @param lightIndex The light index in the effect used to render
 */
export function BindLightProperties(light: Light, effect: Effect, lightIndex: number): void {
    light.transferToEffect(effect, lightIndex + "");
}

/**
 * Binds the lights information from the scene to the effect for the given mesh.
 * @param light Light to bind
 * @param lightIndex Light index
 * @param scene The scene where the light belongs to
 * @param effect The effect we are binding the data to
 * @param useSpecular Defines if specular is supported
 * @param receiveShadows Defines if the effect (mesh) we bind the light for receives shadows
 */
export function BindLight(light: Light, lightIndex: number, scene: Scene, effect: Effect, useSpecular: boolean, receiveShadows = true): void {
    light._bindLight(lightIndex, scene, effect, useSpecular, receiveShadows);
}

/**
 * Uniform buffers the vertex stage binds in addition to the per-light ones: Scene, Mesh and Material.
 *
 * LeftOver is the buffer WebGPU's shader processor synthesises for uniforms declared outside of a uniform
 * block; it is given both vertex and fragment visibility as soon as any such uniform exists in either stage,
 * which is the case for virtually every material (per-light shadow matrices, logarithmicDepthConstant,
 * vClipPlane and so on).
 * It is counted unconditionally: reserving one buffer too many merely costs a light in the rare shader that
 * has no leftover uniforms, whereas reserving one too few brings back the black screen this guards against.
 * @param engine the engine compiling the shader
 * @returns the number of fixed vertex-stage uniform buffers
 */
function GetNonLightVertexUniformBufferCount(engine: AbstractEngine): number {
    return engine.isWebGPU ? 4 : 3;
}

/** Light budget warnings already emitted, per engine. */
const _LightBudgetWarnedEngines = new WeakMap<AbstractEngine, Set<string>>();

function GetSharedSamplerCount(scene: Scene, material: Material | undefined, defines: any): number {
    const materialSamplerCount = material?._getMaterialSamplerCountForLightBudget?.(defines);
    const activeTextures = materialSamplerCount === undefined ? material?.getActiveTextures() : undefined;
    let samplerCount =
        materialSamplerCount === undefined ? (activeTextures?.length ?? 0) : materialSamplerCount + (material?.pluginManager?._getFragmentSamplerCountForLightBudget(defines) ?? 0);

    const nodeReflectionSamplers = defines._nodeReflectionSamplers;
    if (nodeReflectionSamplers !== undefined) {
        samplerCount += nodeReflectionSamplers;
    }
    if (defines["REFLECTION"]) {
        if (nodeReflectionSamplers === undefined) {
            const reflectionSamplers = (defines["LODBASEDMICROSFURACE"] ?? defines["TEXTURELODSUPPORT"] ?? true) ? 1 : 3;
            samplerCount += reflectionSamplers;
            if (activeTextures) {
                const reflectionTexture = (material as (Material & { reflectionTexture?: Nullable<BaseTexture> }) | undefined)?.reflectionTexture ?? scene.environmentTexture;
                if (reflectionTexture && activeTextures.includes(reflectionTexture)) {
                    samplerCount--;
                }
            }
        }
        if (defines["USEIRRADIANCEMAP"]) {
            samplerCount++;
        }
        if (defines["IBL_CDF_FILTERING"]) {
            samplerCount++;
        }
    }
    if (defines["ENVIRONMENTBRDF"]) {
        samplerCount++;
    }
    if (defines["ORDER_INDEPENDENT_TRANSPARENCY"]) {
        samplerCount += 2;
    }
    if (defines["COLORGRADING"]) {
        samplerCount++;
    }

    return samplerCount;
}

function GetLightSamplerCount(defines: any, lightIndex: number, isWebGPU: boolean): number {
    let samplerCount = 0;

    if (defines["PROJECTEDLIGHTTEXTURE" + lightIndex]) {
        samplerCount++;
    }
    if (defines["IESLIGHTTEXTURE" + lightIndex]) {
        samplerCount++;
    }
    if (defines["RECTAREALIGHTEMISSIONTEXTURE" + lightIndex]) {
        samplerCount++;
    }
    if (defines["CLUSTLIGHT" + lightIndex]) {
        samplerCount += isWebGPU ? 1 : 2;
    }

    return samplerCount;
}

/**
 * @internal
 * Counts the fragment texture units an effect uses once PrepareDefinesForLights has prepared its defines, as that function
 * counts them: the units of the material, the environment and the renderer, and those the lights and shadows it kept take.
 * @param scene the scene the effect renders
 * @param material the material of the effect
 * @param defines the defines of the effect, with its lights prepared
 * @returns the number of fragment texture units
 */
export function _GetFragmentSamplerUnitsUsed(scene: Scene, material: Material, defines: any): number {
    const isWebGPU = scene.getEngine().isWebGPU;
    let samplerCount = GetSharedSamplerCount(scene, material, defines);
    if (defines["AREALIGHTUSED"]) {
        samplerCount += 2;
    }
    if (defines["SPECULARTERM"] && defines["SPECULAR"]) {
        samplerCount++;
    }
    for (let lightIndex = 0; lightIndex < (defines["LIGHTCOUNT"] ?? 0); lightIndex++) {
        samplerCount += GetLightSamplerCount(defines, lightIndex, isWebGPU);
        // As BudgetShadowSamplers counts them
        if (defines["SHADOW" + lightIndex]) {
            samplerCount += defines["SHADOWPCSS" + lightIndex] ? 2 : 1;
        }
    }
    return samplerCount;
}

function BudgetShadowSamplers(engine: AbstractEngine, defines: any, lightCount: number, samplerUnitsAvailable: number): boolean {
    let hasShadows = false;
    let shadowsDropped = false;

    // Spend the remaining units on shadows only after reserving the samplers needed by all accepted lights.
    for (let lightIndex = 0; lightIndex < lightCount; lightIndex++) {
        if (!defines["SHADOW" + lightIndex]) {
            continue;
        }

        const samplerCount = defines["SHADOWPCSS" + lightIndex] ? 2 : 1;
        if (samplerCount > samplerUnitsAvailable) {
            ResetLightShadowDefines(defines, lightIndex);
            shadowsDropped = true;
        } else {
            samplerUnitsAvailable -= samplerCount;
            hasShadows = true;
        }
    }

    if (shadowsDropped && ShouldWarnAboutLightBudget(engine, "shadows")) {
        Logger.Warn("Some light shadows were disabled because their samplers would exceed the fragment texture unit limit. The lights remain enabled.");
    }

    return hasShadows;
}

/**
 * Returns the number of simultaneous lights the engine can actually render, which may be lower than the
 * requested maximum.
 *
 * Engines that declare one uniform buffer per light in the vertex shader (WebGPU and WebGL2, through
 * lightVxUboDeclaration) are bounded by maxUniformBuffersPerShaderStage: past that limit every pipeline
 * creation is rejected and nothing renders at all. The limit is reported for WebGPU and WebGL2; engines that
 * do not report it leave the requested count unchanged.
 * @param scene The scene that will be rendered
 * @param maxSimultaneousLights The requested maximum number of simultaneous lights
 * @returns The number of simultaneous lights supported, clamped to the engine's capabilities
 */
export function GetSupportedSimultaneousLights(scene: Scene, maxSimultaneousLights: number): number {
    const engine = scene.getEngine();
    const maxUniformBuffersPerShaderStage = engine.getCaps().maxUniformBuffersPerShaderStage;

    // The limit only applies while the shader uses one uniform buffer per light.
    if (engine.supportsUniformBuffers === false) {
        return maxSimultaneousLights;
    }

    // Engines that do not report the limit (for example WebGL1 and native) do not enforce it: leave the count untouched.
    // Tested against null rather than for truthiness so that a limit of 0, however unlikely, still clamps.
    if (maxUniformBuffersPerShaderStage == null) {
        return maxSimultaneousLights;
    }

    // Keep at least one light: a scene lit by a single light is far more useful than an unlit one, and it
    // matches what the device can do even with an unusually low reported limit.
    const supported = Math.max(maxUniformBuffersPerShaderStage - GetNonLightVertexUniformBufferCount(engine), 1);

    return Math.min(maxSimultaneousLights, supported);
}

/**
 * Decides, for each light with cascaded shadows (SHADOWCSM define), whether WGSL receivers read the cascades from the
 * CascadedShadowGenerator's own uniform buffer (SHADOWCSMUBO define) or from effect uniforms, as GLSL receivers do.
 *
 * The cascades buffer is one more uniform buffer per CSM light, declared in both stages. It is only used while it fits
 * within maxUniformBuffersPerShaderStage next to the light buffers and the four buffers GetSupportedSimultaneousLights
 * reserves (in a WGSL material shader: Scene, Mesh, Internals and LeftOver). Every light that fits without cascades
 * buffers still fits, and the CSM lights past the limit keep the effect uniforms.
 * @param scene The scene that will be rendered
 * @param defines The defines to update
 * @param lightCount The number of lights the effect is prepared for
 */
function PrepareDefinesForCascadesUniformBuffers(scene: Scene, defines: any, lightCount: number): void {
    const engine = scene.getEngine();
    const maxUniformBuffersPerShaderStage = engine.isWebGPU ? engine.getCaps().maxUniformBuffersPerShaderStage : undefined;

    // Cascades uniform buffers are only used by WGSL receivers.
    let freeUniformBuffers = maxUniformBuffersPerShaderStage == null ? 0 : maxUniformBuffersPerShaderStage - GetNonLightVertexUniformBufferCount(engine) - lightCount;

    for (let lightIndex = 0; lightIndex < lightCount; lightIndex++) {
        const useCascadesBuffer = !!defines["SHADOWCSM" + lightIndex] && freeUniformBuffers > 0;
        defines["SHADOWCSMUBO" + lightIndex] = useCascadesBuffer;
        if (useCascadesBuffer) {
            freeUniformBuffers--;
        }
    }
}

function ShouldWarnAboutLightBudget(engine: AbstractEngine, warningKey: string): boolean {
    let warned = _LightBudgetWarnedEngines.get(engine);
    if (!warned) {
        warned = new Set<string>();
        _LightBudgetWarnedEngines.set(engine, warned);
    }
    if (warned.has(warningKey)) {
        return false;
    }
    warned.add(warningKey);
    return true;
}

function WarnAboutClampedLights(
    engine: AbstractEngine,
    requested: number,
    supported: number,
    lightsInUse: number,
    uniformBuffersNeeded?: number,
    fragmentSamplerUnitsNeeded?: number,
    fragmentSamplerUnitsAvailable?: number
): void {
    if (!ShouldWarnAboutLightBudget(engine, `${requested}:${supported}`)) {
        return;
    }
    let message =
        `maxSimultaneousLights is ${requested} but this effect can use at most ${supported} simultaneous lights. ` +
        `The ${lightsInUse} lights affecting this mesh exceed the available resource budget.`;

    if (uniformBuffersNeeded !== undefined) {
        message +=
            ` They would need ${uniformBuffersNeeded} uniform buffers including the fixed shader buffers, over ` +
            `the device limit of ${engine.getCaps().maxUniformBuffersPerShaderStage} per shader stage.`;
    }

    if (fragmentSamplerUnitsNeeded !== undefined && fragmentSamplerUnitsAvailable !== undefined) {
        message += ` Their light samplers need at least ${fragmentSamplerUnitsNeeded} fragment texture units, but only ${fragmentSamplerUnitsAvailable} are available after reserving material and renderer samplers.`;
    }

    Logger.Warn(
        `${message} The light count has been clamped to ${supported}, so the extra lights will not contribute to the render. ` +
            `Set maxSimultaneousLights to ${supported} or less to silence this warning.`
    );
}

/**
 * Binds the lights information from the scene to the effect for the given mesh.
 * @param scene The scene the lights belongs to
 * @param mesh The mesh we are binding the information to render
 * @param effect The effect we are binding the data to
 * @param defines The generated defines for the effect
 * @param maxSimultaneousLights The maximum number of light that can be bound to the effect
 */
export function BindLights(scene: Scene, mesh: AbstractMesh, effect: Effect, defines: any, maxSimultaneousLights = 4): void {
    const len = Math.min(mesh.lightSources.length, maxSimultaneousLights);
    if (len === 0) {
        return;
    }
    const useSpecular =
        typeof defines === "boolean"
            ? defines
            : typeof defines?._drawBindFlags === "number" && !defines.isDirty && (defines._drawBindFlags & MaterialDrawBindFlags.Initialized) !== 0
              ? (defines._drawBindFlags & MaterialDrawBindFlags.SpecularTerm) !== 0
              : Boolean(defines?.["SPECULARTERM"]);

    for (let i = 0; i < len; i++) {
        const light = mesh.lightSources[i];
        BindLight(light, i, scene, effect, useSpecular, mesh.receiveShadows);
    }
}

/**
 * Prepares the list of attributes required for bones according to the effect defines.
 * @param attribs The current list of supported attribs
 * @param mesh The mesh to prepare the bones attributes for
 * @param defines The current Defines of the effect
 * @param fallbacks The current effect fallback strategy
 */
export function PrepareAttributesForBones(attribs: string[], mesh: AbstractMesh, defines: any, fallbacks: EffectFallbacks): void {
    if (defines["NUM_BONE_INFLUENCERS"] > 0) {
        fallbacks.addCPUSkinningFallback(0, mesh);

        attribs.push(Constants.MatricesIndicesKind);
        attribs.push(Constants.MatricesWeightsKind);
        if (defines["NUM_BONE_INFLUENCERS"] > 4) {
            attribs.push(Constants.MatricesIndicesExtraKind);
            attribs.push(Constants.MatricesWeightsExtraKind);
        }
    }
}

/**
 * Check and prepare the list of attributes required for instances according to the effect defines.
 * @param attribs The current list of supported attribs
 * @param defines The current MaterialDefines of the effect
 */
export function PrepareAttributesForInstances(attribs: string[], defines: MaterialDefines): void {
    if (defines["INSTANCES"] || defines["THIN_INSTANCES"]) {
        PushAttributesForInstances(attribs, !!defines["PREPASS_VELOCITY"] || !!defines["PREPASS_VELOCITY_LINEAR"]);
    }

    if (defines.INSTANCESCOLOR) {
        attribs.push(Constants.ColorInstanceKind);
    }
}

/**
 * @internal
 * Adds fallbacks that drop the shadow of every shadowed light, alone at the given rank, before a mesh skinned on the GPU is
 * switched to CPU skinning.
 * HandleFallbacksForShadows only removes a light's shadow when SHADOWS is off, so a receiver whose shadow samplers take it past the
 * fragment texture units would lose its secondary lights, or other features, and never its shadows. Switching to CPU skinning,
 * which otherwise comes first, would change the mesh and leave the fragment samplers as they are.
 * The defines of every lower rank are also removed before the switch to CPU skinning (see EffectFallbacks.addFallbackBeforeCPUSkinning).
 * @param defines The defines of the effect, with its lights prepared
 * @param fallbacks The effect fallbacks to add to
 * @param maxSimultaneousLights The maximum number of lights allowed
 * @param rank The rank of the shadows' fallbacks
 * @returns the rank, or -1 if no light has a shadow and no fallback was added
 */
export function _AddShadowFallbacksBeforeCPUSkinning(defines: any, fallbacks: EffectFallbacks, maxSimultaneousLights: number, rank: number): number {
    if (!defines["SHADOWS"]) {
        return -1;
    }
    let shadowFallbackRank = -1;
    for (let lightIndex = 0; lightIndex < maxSimultaneousLights && defines["LIGHT" + lightIndex]; lightIndex++) {
        if (!defines["SHADOW" + lightIndex]) {
            continue;
        }
        shadowFallbackRank = rank;
        fallbacks.addFallbackBeforeCPUSkinning(rank, "SHADOW" + lightIndex);
        // shadowsVertex writes a cascaded shadow's varyings under SHADOWCSM alone, and they are only declared with SHADOW: drop both.
        if (defines["SHADOWCSM" + lightIndex]) {
            fallbacks.addFallbackBeforeCPUSkinning(rank, "SHADOWCSM" + lightIndex);
        }
        // lightFragment reads the cascade debug color under SHADOWCSMDEBUG alone, and it is only declared with SHADOW.
        if (defines["SHADOWCSMDEBUG" + lightIndex]) {
            fallbacks.addFallbackBeforeCPUSkinning(rank, "SHADOWCSMDEBUG" + lightIndex);
        }
    }
    return shadowFallbackRank;
}

/**
 * This helps decreasing rank by rank the shadow quality (0 being the highest rank and quality)
 * @param defines The defines to update while falling back
 * @param fallbacks The authorized effect fallbacks
 * @param maxSimultaneousLights The maximum number of lights allowed
 * @param rank the current rank of the Effect
 * @returns The newly affected rank
 */
export function HandleFallbacksForShadows(defines: any, fallbacks: EffectFallbacks, maxSimultaneousLights = 4, rank = 0): number {
    let lightFallbackRank = 0;
    for (let lightIndex = 0; lightIndex < maxSimultaneousLights; lightIndex++) {
        if (!defines["LIGHT" + lightIndex]) {
            break;
        }

        if (lightIndex > 0) {
            lightFallbackRank = rank + lightIndex;
            fallbacks.addFallback(lightFallbackRank, "LIGHT" + lightIndex);
        }

        if (!defines["SHADOWS"]) {
            if (defines["SHADOW" + lightIndex]) {
                fallbacks.addFallback(rank, "SHADOW" + lightIndex);
            }

            if (defines["SHADOWPCF" + lightIndex]) {
                fallbacks.addFallback(rank, "SHADOWPCF" + lightIndex);
            }

            if (defines["SHADOWPCSS" + lightIndex]) {
                fallbacks.addFallback(rank, "SHADOWPCSS" + lightIndex);
            }

            if (defines["SHADOWPOISSON" + lightIndex]) {
                fallbacks.addFallback(rank, "SHADOWPOISSON" + lightIndex);
            }

            if (defines["SHADOWESM" + lightIndex]) {
                fallbacks.addFallback(rank, "SHADOWESM" + lightIndex);
            }

            if (defines["SHADOWCLOSEESM" + lightIndex]) {
                fallbacks.addFallback(rank, "SHADOWCLOSEESM" + lightIndex);
            }
        }
    }
    return lightFallbackRank;
}

/**
 * Gets the current status of the fog (should it be enabled?)
 * @param mesh defines the mesh to evaluate for fog support
 * @param scene defines the hosting scene
 * @returns true if fog must be enabled
 */
export function GetFogState(mesh: AbstractMesh, scene: Scene) {
    return scene.fogEnabled && mesh.applyFog && scene.fogMode !== Constants.FOGMODE_NONE;
}

/**
 * Helper used to prepare the list of defines associated with misc. values for shader compilation
 * @param mesh defines the current mesh
 * @param scene defines the current scene
 * @param useLogarithmicDepth defines if logarithmic depth has to be turned on
 * @param pointsCloud defines if point cloud rendering has to be turned on
 * @param fogEnabled defines if fog has to be turned on
 * @param alphaTest defines if alpha testing has to be turned on
 * @param defines defines the current list of defines
 * @param applyDecalAfterDetail Defines if the decal is applied after or before the detail
 * @param useVertexPulling Defines if vertex pulling is used
 * @param renderingMesh The mesh used for rendering
 * @param setVertexOutputInvariant Defines if the vertex output should be invariant
 */
export function PrepareDefinesForMisc(
    mesh: AbstractMesh,
    scene: Scene,
    useLogarithmicDepth: boolean,
    pointsCloud: boolean,
    fogEnabled: boolean,
    alphaTest: boolean,
    defines: any,
    applyDecalAfterDetail: boolean = false,
    useVertexPulling: boolean = false,
    renderingMesh?: AbstractMesh,
    setVertexOutputInvariant?: boolean
): void {
    if (defines._areMiscDirty) {
        defines["LOGARITHMICDEPTH"] = useLogarithmicDepth;
        defines["POINTSIZE"] = pointsCloud;
        defines["FOG"] = fogEnabled && GetFogState(mesh, scene);
        defines["NONUNIFORMSCALING"] = mesh.nonUniformScaling;
        defines["ALPHATEST"] = alphaTest;
        defines["DECAL_AFTER_DETAIL"] = applyDecalAfterDetail;
        defines["USE_VERTEX_PULLING"] = useVertexPulling;
        defines["RIGHT_HANDED"] = scene.useRightHandedSystem;

        const indexBuffer = renderingMesh?.geometry?.getIndexBuffer();
        const isUnIndexed = renderingMesh ? (renderingMesh as any).isUnIndexed : false;

        defines["VERTEX_PULLING_USE_INDEX_BUFFER"] = !!indexBuffer && !isUnIndexed;
        defines["VERTEX_PULLING_INDEX_BUFFER_32BITS"] = indexBuffer && !isUnIndexed ? indexBuffer.is32Bits : false;

        defines["VERTEXOUTPUT_INVARIANT"] = !!setVertexOutputInvariant;
    }
}

/**
 * Checks whether the texture resources used by the lights that will affect the given mesh are ready.
 * This mirrors the light iteration performed by {@link PrepareDefinesForLights} and {@link BindLights}:
 * it only considers lights that can affect the mesh (already filtered into `mesh.lightSources`)
 * and respects the material's `maxSimultaneousLights` cap, the engine's uniform-buffer limit and the `disableLighting` flag.
 * @param scene The scene the mesh belongs to
 * @param mesh The mesh to check
 * @param maxSimultaneousLights The material's max simultaneous lights cap
 * @param disableLighting Whether lighting is disabled for the material
 * @returns true if all affecting lights report their textures are ready
 */
export function AreLightsTexturesReady(scene: Scene, mesh: AbstractMesh, maxSimultaneousLights: number, disableLighting = false): boolean {
    if (!scene.lightsEnabled || disableLighting) {
        return true;
    }
    const lights = mesh.lightSources;
    const count = Math.min(lights.length, GetSupportedSimultaneousLights(scene, maxSimultaneousLights));
    for (let i = 0; i < count; i++) {
        if (!lights[i].areLightTexturesReady()) {
            return false;
        }
    }
    return true;
}

/**
 * Checks whether the lights in the light slots of a material's shader are ready, such as the LTC textures of area
 * lights or the batches of clustered light containers. It considers the same lights as {@link PrepareDefinesForLights}:
 * the lights that can affect the mesh, up to the material's `maxSimultaneousLights` cap as clamped by
 * {@link GetSupportedSimultaneousLights}, so a light the shader leaves out can't keep the material from becoming ready.
 * @param scene The scene the mesh belongs to
 * @param mesh The mesh to check
 * @param maxSimultaneousLights The material's max simultaneous lights cap
 * @param disableLighting Whether lighting is disabled for the material
 * @returns true if all the lights in the light slots are ready
 */
export function AreLightsReady(scene: Scene, mesh: AbstractMesh, maxSimultaneousLights: number, disableLighting = false): boolean {
    if (!scene.lightsEnabled || disableLighting) {
        return true;
    }
    const lights = mesh.lightSources;
    const count = Math.min(lights.length, GetSupportedSimultaneousLights(scene, maxSimultaneousLights));
    for (let i = 0; i < count; i++) {
        if (!lights[i]._isReady()) {
            return false;
        }
    }
    return true;
}

/**
 * @internal
 * Removes a light slot from the defines: the shader then has no code for the slot, and no light is bound in it.
 * @param defines the defines to update
 * @param lightIndex the index of the light slot
 */
export function _ResetLightSlotDefines(defines: any, lightIndex: number): void {
    defines["LIGHT" + lightIndex] = false;
    ResetLightTypeDefines(defines, lightIndex);
    ResetLightShadowDefines(defines, lightIndex);
}

/**
 * Prepares the defines related to the light information passed in parameter
 * @param scene The scene we are intending to draw
 * @param mesh The mesh the effect is compiling for
 * @param defines The defines to update
 * @param specularSupported Specifies whether specular is supported or not (override lights data)
 * @param maxSimultaneousLights Specifies how manuy lights can be added to the effect at max
 * @param disableLighting Specifies whether the lighting is disabled (override scene and light)
 * @param material The material whose sampler demand is used to budget light samplers
 * @returns true if normals will be required for the rest of the effect
 */
export function PrepareDefinesForLights(
    scene: Scene,
    mesh: AbstractMesh,
    defines: any,
    specularSupported: boolean,
    maxSimultaneousLights = 4,
    disableLighting = false,
    material?: Material
): boolean {
    if (!defines._areLightsDirty && !defines._areTexturesDirty && !defines._areImageProcessingDirty) {
        return defines._needNormals;
    }

    // Some engines cannot render as many lights as requested (see GetSupportedSimultaneousLights). Clamp the
    // count so the scene renders with fewer lights, rather than failing pipeline creation and rendering nothing.
    const requestedSimultaneousLights = maxSimultaneousLights;
    maxSimultaneousLights = GetSupportedSimultaneousLights(scene, maxSimultaneousLights);
    const engine = scene.getEngine();
    const maxTexturesImageUnits = engine.getCaps().maxTexturesImageUnits;
    const fragmentSamplerUnitsLimit = typeof maxTexturesImageUnits === "number" ? maxTexturesImageUnits : Number.POSITIVE_INFINITY;
    defines["AREALIGHTUSED"] = false;
    if (defines["CLUSTLIGHT_BATCH"] !== undefined) {
        defines["CLUSTLIGHT_BATCH"] = 0;
        defines["CLUSTLIGHT_SLICES"] = 0;
    }
    const hasCandidateLights = scene.lightsEnabled && !disableLighting && maxSimultaneousLights > 0 && mesh.lightSources.length > 0;
    const fragmentSamplerUnitsAvailable = hasCandidateLights ? fragmentSamplerUnitsLimit - GetSharedSamplerCount(scene, material ?? mesh.material ?? undefined, defines) : 0;

    let lightIndex = 0;
    let lightSamplerUnitsUsed = 0;
    let areaLightsUsed = false;
    let fragmentSamplerUnitsNeeded: number | undefined;
    const state = {
        needNormals: defines._needNormals, // prevents overriding previous reflection or other needs for normals
        needRebuild: false,
        lightmapMode: false,
        shadowEnabled: false,
        specularEnabled: false,
    };
    const candidateState = { ...state };

    if (hasCandidateLights) {
        for (const light of mesh.lightSources) {
            if (lightIndex === maxSimultaneousLights) {
                break;
            }

            Object.assign(candidateState, state);
            const clusteredBatch = defines["CLUSTLIGHT_BATCH"] ?? 0;
            const clusteredSlices = defines["CLUSTLIGHT_SLICES"] ?? 0;
            PrepareDefinesForLight(scene, mesh, light, lightIndex, defines, specularSupported, candidateState);
            const lightSamplerCount =
                GetLightSamplerCount(defines, lightIndex, engine.isWebGPU) +
                (!areaLightsUsed && defines["AREALIGHTUSED"] ? 2 : 0) +
                (!state.specularEnabled && candidateState.specularEnabled && defines["SPECULAR"] ? 1 : 0);
            const candidateSamplerUnits = lightSamplerUnitsUsed + lightSamplerCount;
            // A light without sampler demand cannot make the material's sampler usage worse.
            if (candidateSamplerUnits > 0 && candidateSamplerUnits > fragmentSamplerUnitsAvailable) {
                defines["AREALIGHTUSED"] = areaLightsUsed;
                defines["CLUSTLIGHT_BATCH"] = clusteredBatch;
                defines["CLUSTLIGHT_SLICES"] = clusteredSlices;
                state.needRebuild = candidateState.needRebuild;
                fragmentSamplerUnitsNeeded = candidateSamplerUnits;
                break;
            }
            Object.assign(state, candidateState);
            lightSamplerUnitsUsed = candidateSamplerUnits;
            areaLightsUsed = !!defines["AREALIGHTUSED"];
            lightIndex++;
        }

        const lightsInUse = Math.min(mesh.lightSources.length, requestedSimultaneousLights);
        const uniformBuffersNeeded =
            maxSimultaneousLights < requestedSimultaneousLights && lightsInUse > maxSimultaneousLights ? lightsInUse + GetNonLightVertexUniformBufferCount(engine) : undefined;
        if (lightIndex < lightsInUse) {
            WarnAboutClampedLights(
                engine,
                requestedSimultaneousLights,
                lightIndex,
                lightsInUse,
                uniformBuffersNeeded,
                fragmentSamplerUnitsNeeded,
                Math.max(0, fragmentSamplerUnitsAvailable)
            );
        }
    }

    if (state.shadowEnabled) {
        state.shadowEnabled = BudgetShadowSamplers(engine, defines, lightIndex, fragmentSamplerUnitsAvailable - lightSamplerUnitsUsed);
    }
    defines["SPECULARTERM"] = state.specularEnabled;
    defines["SHADOWS"] = state.shadowEnabled;

    PrepareDefinesForCascadesUniformBuffers(scene, defines, lightIndex);

    // Resetting all other lights if any
    const maxLightCount = Math.max(maxSimultaneousLights, defines["MAXLIGHTCOUNT"] || 0);

    for (let index = lightIndex; index < maxLightCount; index++) {
        if (defines["LIGHT" + index] !== undefined) {
            _ResetLightSlotDefines(defines, index);
        }
    }
    defines["LIGHTCOUNT"] = lightIndex;
    defines["MAXLIGHTCOUNT"] = maxSimultaneousLights;

    const caps = scene.getEngine().getCaps();

    if (defines["SHADOWFLOAT"] === undefined) {
        state.needRebuild = true;
    }

    defines["SHADOWFLOAT"] =
        state.shadowEnabled && ((caps.textureFloatRender && caps.textureFloatLinearFiltering) || (caps.textureHalfFloatRender && caps.textureHalfFloatLinearFiltering));
    defines["LIGHTMAPEXCLUDED"] = state.lightmapMode;
    // Only the materials whose shaders enable EXT_shader_texture_lod with it declare the define
    if ("IESLIGHTTEXTURELOD" in defines) {
        defines["IESLIGHTTEXTURELOD"] = _UsesIESLightTextureLod(scene.getEngine(), defines);
    }

    if (state.needRebuild) {
        defines.rebuild();
    }

    return state.needNormals;
}

/**
 * @internal
 * Whether the shaders read the IES profiles of the lights with texture2DLodEXT from EXT_shader_texture_lod (IESLIGHTTEXTURELOD).
 * WebGL1 otherwise reads a profile at the level of detail its derivatives give, which anisotropic filtering applies to: at a
 * pole, the vertical angle changes fast across the screen, and the filter spreads the lookup into the other pole. WebGL2,
 * WebGPU and Native always read the profiles at an explicit level of detail.
 * @param engine the engine that renders
 * @param defines the defines of the material, with its lights prepared
 * @returns true on WebGL1 with EXT_shader_texture_lod, when a light of the material has an IES profile
 */
export function _UsesIESLightTextureLod(engine: AbstractEngine, defines: any): boolean {
    if (engine.isWebGPU || engine.version > 1 || !engine.getCaps().textureLOD) {
        return false;
    }
    for (const key in defines) {
        const lightIndex = key.startsWith("IESLIGHTTEXTURE") ? key.slice("IESLIGHTTEXTURE".length) : "";
        if (lightIndex !== "" && lightIndex !== "LOD" && defines[key] === true && defines["LIGHT" + lightIndex] === true) {
            return true;
        }
    }
    return false;
}

/**
 * Prepare defines relating to IBL logic.
 * @param scene The scene
 * @param reflectionTexture The texture to use for IBL
 * @param defines The defines to update
 * @param realTimeFiltering Whether realtime filting of IBL texture is being used
 * @param realTimeFilteringQuality The quality of realtime filtering
 * @param forceSHInVertex Whether the SH are handled in the vertex shader
 * @returns true if the defines were updated
 */
export function PrepareDefinesForIBL(
    scene: Scene,
    reflectionTexture: Nullable<BaseTexture>,
    defines: any,
    realTimeFiltering: boolean = false,
    realTimeFilteringQuality: number = Constants.TEXTURE_FILTERING_QUALITY_LOW,
    forceSHInVertex: boolean = false
): boolean {
    if (reflectionTexture && MaterialFlags.ReflectionTextureEnabled) {
        if (!reflectionTexture.isReadyOrNotBlocking()) {
            return false;
        }
        defines._needNormals = true;
        defines.REFLECTION = true;
        defines.GAMMAREFLECTION = reflectionTexture.gammaSpace;
        defines.RGBDREFLECTION = reflectionTexture.isRGBD;
        defines.LODINREFLECTIONALPHA = reflectionTexture.lodLevelInAlpha;
        defines.LINEARSPECULARREFLECTION = reflectionTexture.linearSpecularLOD;
        defines.USEIRRADIANCEMAP = false;
        defines.LODBASEDMICROSFURACE = scene.getEngine().getCaps().textureLOD;

        const engine = scene.getEngine();
        if (realTimeFiltering && realTimeFilteringQuality > 0) {
            defines.NUM_SAMPLES = "" + realTimeFilteringQuality;
            if (engine._features.needTypeSuffixInShaderConstants) {
                defines.NUM_SAMPLES = defines.NUM_SAMPLES + "u";
            }

            defines.REALTIME_FILTERING = true;
            if (scene.iblCdfGenerator) {
                defines.IBL_CDF_FILTERING = true;
            }
        } else {
            defines.REALTIME_FILTERING = false;
        }

        defines.INVERTCUBICMAP = reflectionTexture.coordinatesMode === Constants.TEXTURE_INVCUBIC_MODE;
        defines.REFLECTIONMAP_3D = reflectionTexture.isCube;
        defines.REFLECTIONMAP_OPPOSITEZ = defines.REFLECTIONMAP_3D && scene.useRightHandedSystem ? !reflectionTexture.invertZ : reflectionTexture.invertZ;

        defines.REFLECTIONMAP_CUBIC = false;
        defines.REFLECTIONMAP_EXPLICIT = false;
        defines.REFLECTIONMAP_PLANAR = false;
        defines.REFLECTIONMAP_PROJECTION = false;
        defines.REFLECTIONMAP_SKYBOX = false;
        defines.REFLECTIONMAP_SPHERICAL = false;
        defines.REFLECTIONMAP_EQUIRECTANGULAR = false;
        defines.REFLECTIONMAP_EQUIRECTANGULAR_FIXED = false;
        defines.REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED = false;

        switch (reflectionTexture.coordinatesMode) {
            case Constants.TEXTURE_EXPLICIT_MODE:
                defines.REFLECTIONMAP_EXPLICIT = true;
                break;
            case Constants.TEXTURE_PLANAR_MODE:
                defines.REFLECTIONMAP_PLANAR = true;
                break;
            case Constants.TEXTURE_PROJECTION_MODE:
                defines.REFLECTIONMAP_PROJECTION = true;
                break;
            case Constants.TEXTURE_SKYBOX_MODE:
                defines.REFLECTIONMAP_SKYBOX = true;
                break;
            case Constants.TEXTURE_SPHERICAL_MODE:
                defines.REFLECTIONMAP_SPHERICAL = true;
                break;
            case Constants.TEXTURE_EQUIRECTANGULAR_MODE:
                defines.REFLECTIONMAP_EQUIRECTANGULAR = true;
                break;
            case Constants.TEXTURE_FIXED_EQUIRECTANGULAR_MODE:
                defines.REFLECTIONMAP_EQUIRECTANGULAR_FIXED = true;
                break;
            case Constants.TEXTURE_FIXED_EQUIRECTANGULAR_MIRRORED_MODE:
                defines.REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED = true;
                break;
            case Constants.TEXTURE_CUBIC_MODE:
            case Constants.TEXTURE_INVCUBIC_MODE:
            default:
                defines.REFLECTIONMAP_CUBIC = true;
                defines.USE_LOCAL_REFLECTIONMAP_CUBIC = (<any>reflectionTexture).boundingBoxSize ? true : false;
                break;
        }

        if (reflectionTexture.coordinatesMode !== Constants.TEXTURE_SKYBOX_MODE) {
            if (reflectionTexture.irradianceTexture) {
                defines.USEIRRADIANCEMAP = true;
                defines.USESPHERICALFROMREFLECTIONMAP = false;
                defines.USESPHERICALINVERTEX = false;
                if (reflectionTexture.irradianceTexture._dominantDirection) {
                    defines.USE_IRRADIANCE_DOMINANT_DIRECTION = true;
                } else {
                    defines.USE_IRRADIANCE_DOMINANT_DIRECTION = false;
                }
            }
            // Assume using spherical polynomial if the reflection texture is a cube map
            else if (reflectionTexture.isCube) {
                defines.USESPHERICALFROMREFLECTIONMAP = true;
                defines.USEIRRADIANCEMAP = false;
                defines.USE_IRRADIANCE_DOMINANT_DIRECTION = false;
                defines.USESPHERICALINVERTEX = forceSHInVertex;
            }
        }
    } else {
        defines.REFLECTION = false;
        defines.REFLECTIONMAP_3D = false;
        defines.REFLECTIONMAP_SPHERICAL = false;
        defines.REFLECTIONMAP_PLANAR = false;
        defines.REFLECTIONMAP_CUBIC = false;
        defines.USE_LOCAL_REFLECTIONMAP_CUBIC = false;
        defines.REFLECTIONMAP_PROJECTION = false;
        defines.REFLECTIONMAP_SKYBOX = false;
        defines.REFLECTIONMAP_EXPLICIT = false;
        defines.REFLECTIONMAP_EQUIRECTANGULAR = false;
        defines.REFLECTIONMAP_EQUIRECTANGULAR_FIXED = false;
        defines.REFLECTIONMAP_MIRROREDEQUIRECTANGULAR_FIXED = false;
        defines.INVERTCUBICMAP = false;
        defines.USESPHERICALFROMREFLECTIONMAP = false;
        defines.USEIRRADIANCEMAP = false;
        defines.USE_IRRADIANCE_DOMINANT_DIRECTION = false;
        defines.USESPHERICALINVERTEX = false;
        defines.REFLECTIONMAP_OPPOSITEZ = false;
        defines.LODINREFLECTIONALPHA = false;
        defines.GAMMAREFLECTION = false;
        defines.RGBDREFLECTION = false;
        defines.LINEARSPECULARREFLECTION = false;
    }
    return true;
}

/**
 * Prepares the defines related to the light information passed in parameter
 * @param scene The scene we are intending to draw
 * @param mesh The mesh the effect is compiling for
 * @param light The light the effect is compiling for
 * @param lightIndex The index of the light
 * @param defines The defines to update
 * @param specularSupported Specifies whether specular is supported or not (override lights data)
 * @param state Defines the current state regarding what is needed (normals, etc...)
 * @param state.needNormals
 * @param state.needRebuild
 * @param state.shadowEnabled
 * @param state.specularEnabled
 * @param state.lightmapMode
 */
export function PrepareDefinesForLight(
    scene: Scene,
    mesh: AbstractMesh,
    light: Light,
    lightIndex: number,
    defines: any,
    specularSupported: boolean,
    state: {
        needNormals: boolean;
        needRebuild: boolean;
        shadowEnabled: boolean;
        specularEnabled: boolean;
        lightmapMode: boolean;
    }
) {
    state.needNormals = true;

    if (defines["LIGHT" + lightIndex] === undefined) {
        state.needRebuild = true;
    }

    defines["LIGHT" + lightIndex] = true;

    ResetLightTypeDefines(defines, lightIndex);
    light.prepareLightSpecificDefines(defines, lightIndex);

    // FallOff.
    defines["LIGHT_FALLOFF_PHYSICAL" + lightIndex] = false;
    defines["LIGHT_FALLOFF_GLTF" + lightIndex] = false;
    defines["LIGHT_FALLOFF_STANDARD" + lightIndex] = false;

    switch (light.falloffType) {
        case LightConstants.FALLOFF_GLTF:
            defines["LIGHT_FALLOFF_GLTF" + lightIndex] = true;
            break;
        case LightConstants.FALLOFF_PHYSICAL:
            defines["LIGHT_FALLOFF_PHYSICAL" + lightIndex] = true;
            break;
        case LightConstants.FALLOFF_STANDARD:
            defines["LIGHT_FALLOFF_STANDARD" + lightIndex] = true;
            break;
    }

    // Specular
    if (specularSupported && !light.specular.equalsFloats(0, 0, 0)) {
        state.specularEnabled = true;
    }

    ResetLightShadowDefines(defines, lightIndex);
    if (mesh && mesh.receiveShadows && scene.shadowsEnabled && light.shadowEnabled) {
        const shadowGenerator = light.getShadowGenerator(scene.activeCamera) ?? light.getShadowGenerator();
        if (shadowGenerator) {
            const shadowMap = shadowGenerator.getShadowMap();
            if (shadowMap) {
                if (shadowMap.renderList && shadowMap.renderList.length > 0) {
                    state.shadowEnabled = true;
                    shadowGenerator.prepareDefines(defines, lightIndex);
                }
            }
        }
    }

    if (light.lightmapMode != LightConstants.LIGHTMAP_DEFAULT) {
        state.lightmapMode = true;
        defines["LIGHTMAPEXCLUDED" + lightIndex] = true;
        defines["LIGHTMAPNOSPECULAR" + lightIndex] = light.lightmapMode == LightConstants.LIGHTMAP_SHADOWSONLY;
    } else {
        defines["LIGHTMAPEXCLUDED" + lightIndex] = false;
        defines["LIGHTMAPNOSPECULAR" + lightIndex] = false;
    }
}

function ResetLightTypeDefines(defines: any, lightIndex: number): void {
    defines["SPOTLIGHT" + lightIndex] = false;
    defines["HEMILIGHT" + lightIndex] = false;
    defines["POINTLIGHT" + lightIndex] = false;
    defines["DIRLIGHT" + lightIndex] = false;
    defines["AREALIGHT" + lightIndex] = false;
    defines["CLUSTLIGHT" + lightIndex] = false;
    defines["PROJECTEDLIGHTTEXTURE" + lightIndex] = false;
    defines["IESLIGHTTEXTURE" + lightIndex] = false;
    defines["RECTAREALIGHTEMISSIONTEXTURE" + lightIndex] = false;
}

function ResetLightShadowDefines(defines: any, lightIndex: number): void {
    defines["SHADOW" + lightIndex] = false;
    defines["SHADOWCSM" + lightIndex] = false;
    defines["SHADOWCSMDEBUG" + lightIndex] = false;
    defines["SHADOWCSMNUM_CASCADES" + lightIndex] = false;
    defines["SHADOWCSMUSESHADOWMAXZ" + lightIndex] = false;
    defines["SHADOWCSMNOBLEND" + lightIndex] = false;
    defines["SHADOWCSM_RIGHTHANDED" + lightIndex] = false;
    // Only the multi-light path may enable cascades buffers; individual node light blocks use effect uniforms.
    defines["SHADOWCSMUBO" + lightIndex] = false;
    defines["SHADOWPCF" + lightIndex] = false;
    defines["SHADOWPCSS" + lightIndex] = false;
    defines["SHADOWPOISSON" + lightIndex] = false;
    defines["SHADOWESM" + lightIndex] = false;
    defines["SHADOWCLOSEESM" + lightIndex] = false;
    defines["SHADOWCUBE" + lightIndex] = false;
    defines["SHADOWLOWQUALITY" + lightIndex] = false;
    defines["SHADOWMEDIUMQUALITY" + lightIndex] = false;
}

/**
 * Helper used to prepare the list of defines associated with frame values for shader compilation
 * @param scene defines the current scene
 * @param engine defines the current engine
 * @param material defines the material we are compiling the shader for
 * @param defines specifies the list of active defines
 * @param useInstances defines if instances have to be turned on
 * @param useClipPlane defines if clip plane have to be turned on
 * @param useThinInstances defines if thin instances have to be turned on
 */
export function PrepareDefinesForFrameBoundValues(
    scene: Scene,
    engine: AbstractEngine,
    material: Material,
    defines: any,
    useInstances: boolean,
    useClipPlane: Nullable<boolean> = null,
    useThinInstances: boolean = false
): void {
    let changed = PrepareDefinesForCamera(scene, defines);

    if (useClipPlane !== false) {
        changed = PrepareDefinesForClipPlanes(material, scene, defines);
    }

    if (defines["DEPTHPREPASS"] !== !engine.getColorWrite()) {
        defines["DEPTHPREPASS"] = !defines["DEPTHPREPASS"];
        changed = true;
    }

    if (defines["INSTANCES"] !== useInstances) {
        defines["INSTANCES"] = useInstances;
        changed = true;
    }

    if (defines["THIN_INSTANCES"] !== useThinInstances) {
        defines["THIN_INSTANCES"] = useThinInstances;
        changed = true;
    }

    if (changed) {
        defines.markAsUnprocessed();
    }
}

// Sizing the bone-uniform budget reserves room for the rest of the vertex stage (base uniforms +
// plugins + clip planes), mirroring GetGaussianSplattingMaxPartCount's reserve. Multiview duplicates
// the per-eye view/projection, so it reserves more.
const _BoneUniformBaseReserve = 40;
const _BoneUniformMultiviewReserve = 64;
// PrepareDefinesForBones is on the defines-evaluation hot path, so the budget diagnostic only
// re-evaluates when its inputs change for a skeleton: the WeakMap stores the last-seen signature
// (bone count + multiview bit) and the steady-state cost is one lookup plus an integer compare.
const _BoneUniformBudgetCheckedSignature = new WeakMap<object, number>();
// The diagnostic logs once PER SKELETON: its message varies by skeleton/bone-count/caps/multiview,
// so Logger's per-message limit would not dedupe it. Weak collections let disposed skeletons be GC'd.
const _BoneUniformBudgetWarnedSkeletons = new WeakSet<object>();

/**
 * Prepares the defines for bones
 * @param mesh The mesh containing the geometry data we will draw
 * @param defines The defines to update
 */
export function PrepareDefinesForBones(mesh: AbstractMesh, defines: any) {
    if (mesh.useBones && mesh.computeBonesUsingShaders && mesh.skeleton) {
        defines["NUM_BONE_INFLUENCERS"] = mesh.numBoneInfluencers;

        const materialSupportsBoneTexture = defines["BONETEXTURE"] !== undefined;

        if (mesh.skeleton.isUsingTextureForMatrices && materialSupportsBoneTexture) {
            defines["BONETEXTURE"] = true;
        } else {
            defines["BonesPerMesh"] = mesh.skeleton.bones.length + 1;
            defines["BONETEXTURE"] = materialSupportsBoneTexture ? false : undefined;

            const scene = mesh.getScene();
            const prePassRenderer = scene.prePassRenderer;
            if (prePassRenderer && prePassRenderer.enabled) {
                const nonExcluded = prePassRenderer.excludedSkinnedMesh.indexOf(mesh) === -1;
                defines["BONES_VELOCITY_ENABLED"] = nonExcluded;
            }

            // Bones stored as vertex uniforms cost one mat4 (4 vectors) each, drawn from the same
            // maxVertexUniformVectors budget as the rest of the vertex stage. Some drivers fail SILENTLY
            // when a program exceeds that budget — the skinned mesh just never renders, with no error or
            // warning (see Babylon's "A Mysterious Case of Skinned Mesh Disappearances"). Multiview is the
            // common trigger: it duplicates per-eye matrices and adds driver overhead, shrinking the
            // practical budget below what the device reports.
            //
            // Hot-path note: everything below the signature gate runs only when the inputs change for
            // this skeleton (bone count or MULTIVIEW — already set on the defines by
            // PrepareDefinesForFrameBoundValues, which materials run before the attributes/bones
            // prepare). Steady-state cost: one WeakMap lookup and an integer compare.
            const isMultiview = defines["MULTIVIEW"] === true;
            const signature = defines["BonesPerMesh"] * 2 + (isMultiview ? 1 : 0);
            if (_BoneUniformBudgetCheckedSignature.get(mesh.skeleton) !== signature) {
                _BoneUniformBudgetCheckedSignature.set(mesh.skeleton, signature);
                const maxVertexUniformVectors = scene.getEngine().getCaps().maxVertexUniformVectors;
                if (maxVertexUniformVectors && !_BoneUniformBudgetWarnedSkeletons.has(mesh.skeleton)) {
                    const boneUniformVectors = defines["BonesPerMesh"] * 4;
                    const reservedVertexUniforms = isMultiview ? _BoneUniformMultiviewReserve : _BoneUniformBaseReserve;
                    const available = Math.max(maxVertexUniformVectors - reservedVertexUniforms, 0);
                    // Overflow the budget outright, or — under multiview, where the practical budget is
                    // smaller than reported — merely dominate it (bones alone are a third or more of nominal).
                    if (boneUniformVectors > available || (isMultiview && boneUniformVectors * 3 > maxVertexUniformVectors)) {
                        _BoneUniformBudgetWarnedSkeletons.add(mesh.skeleton);
                        Logger.Warn(
                            `Skeleton "${mesh.skeleton.name}": ${mesh.skeleton.bones.length} bones stored as vertex uniforms use ` +
                                `${boneUniformVectors} of ~${available} usable uniform vectors${isMultiview ? " (multiview)" : ""} on a ` +
                                `device reporting ${maxVertexUniformVectors}. This can exceed the GPU vertex-uniform limit and make the ` +
                                `mesh silently fail to render. Set skeleton.useTextureToStoreBoneMatrices = true to store bone matrices in a texture.`
                        );
                    }
                }
            }
        }
    } else {
        defines["NUM_BONE_INFLUENCERS"] = 0;
        defines["BonesPerMesh"] = 0;
        if (defines["BONETEXTURE"] !== undefined) {
            defines["BONETEXTURE"] = false;
        }
    }
}

/**
 * Prepares the defines for morph targets
 * @param mesh The mesh containing the geometry data we will draw
 * @param defines The defines to update
 */
export function PrepareDefinesForMorphTargets(mesh: AbstractMesh, defines: any) {
    const manager = (<Mesh>mesh).morphTargetManager;
    if (manager) {
        defines["MORPHTARGETS_UV"] = manager.supportsUVs && defines["UV1"];
        defines["MORPHTARGETS_UV2"] = manager.supportsUV2s && defines["UV2"];
        defines["MORPHTARGETS_TANGENT"] = manager.supportsTangents && defines["TANGENT"];
        defines["MORPHTARGETS_NORMAL"] = manager.supportsNormals && defines["NORMAL"];
        defines["MORPHTARGETS_POSITION"] = manager.supportsPositions;
        defines["MORPHTARGETS_COLOR"] = manager.supportsColors;

        defines["MORPHTARGETTEXTURE_HASUVS"] = manager.hasUVs;
        defines["MORPHTARGETTEXTURE_HASUV2S"] = manager.hasUV2s;
        defines["MORPHTARGETTEXTURE_HASTANGENTS"] = manager.hasTangents;
        defines["MORPHTARGETTEXTURE_HASNORMALS"] = manager.hasNormals;
        defines["MORPHTARGETTEXTURE_HASPOSITIONS"] = manager.hasPositions;
        defines["MORPHTARGETTEXTURE_HASCOLORS"] = manager.hasColors;

        defines["NUM_MORPH_INFLUENCERS"] = manager.numMaxInfluencers || manager.numInfluencers;
        defines["MORPHTARGETS"] = defines["NUM_MORPH_INFLUENCERS"] > 0;

        defines["MORPHTARGETS_TEXTURE"] = manager.isUsingTextureForTargets;
    } else {
        defines["MORPHTARGETS_UV"] = false;
        defines["MORPHTARGETS_UV2"] = false;
        defines["MORPHTARGETS_TANGENT"] = false;
        defines["MORPHTARGETS_NORMAL"] = false;
        defines["MORPHTARGETS_POSITION"] = false;
        defines["MORPHTARGETS_COLOR"] = false;

        defines["MORPHTARGETTEXTURE_HASUVS"] = false;
        defines["MORPHTARGETTEXTURE_HASUV2S"] = false;
        defines["MORPHTARGETTEXTURE_HASTANGENTS"] = false;
        defines["MORPHTARGETTEXTURE_HASNORMALS"] = false;
        defines["MORPHTARGETTEXTURE_HASPOSITIONS"] = false;
        defines["MORPHTARGETTEXTURE_HAS_COLORS"] = false;

        defines["MORPHTARGETS"] = false;
        defines["NUM_MORPH_INFLUENCERS"] = 0;
    }
}

/**
 * Prepares the defines for baked vertex animation
 * @param mesh The mesh containing the geometry data we will draw
 * @param defines The defines to update
 */
export function PrepareDefinesForBakedVertexAnimation(mesh: AbstractMesh, defines: any) {
    const manager = (<Mesh>mesh).bakedVertexAnimationManager;
    defines["BAKED_VERTEX_ANIMATION_TEXTURE"] = manager && manager.isEnabled ? true : false;
}

/**
 * Prepares the defines used in the shader depending on the attributes data available in the mesh
 * @param mesh The mesh containing the geometry data we will draw
 * @param defines The defines to update
 * @param useVertexColor Precise whether vertex colors should be used or not (override mesh info)
 * @param useBones Precise whether bones should be used or not (override mesh info)
 * @param useMorphTargets Precise whether morph targets should be used or not (override mesh info)
 * @param useVertexAlpha Precise whether vertex alpha should be used or not (override mesh info)
 * @param useBakedVertexAnimation Precise whether baked vertex animation should be used or not (override mesh info)
 * @returns false if defines are considered not dirty and have not been checked
 */
export function PrepareDefinesForAttributes(
    mesh: AbstractMesh,
    defines: any,
    useVertexColor: boolean,
    useBones: boolean,
    useMorphTargets = false,
    useVertexAlpha = true,
    useBakedVertexAnimation = true
): boolean {
    if (!defines._areAttributesDirty && defines._needNormals === defines._normals && defines._needUVs === defines._uvs) {
        return false;
    }

    defines._normals = defines._needNormals;
    defines._uvs = defines._needUVs;

    defines["NORMAL"] = defines._needNormals && mesh.isVerticesDataPresent(Constants.NormalKind);

    if (defines._needNormals && mesh.isVerticesDataPresent(Constants.TangentKind)) {
        defines["TANGENT"] = true;
    }

    for (let i = 1; i <= Constants.MAX_SUPPORTED_UV_SETS; ++i) {
        defines["UV" + i] = defines._needUVs ? mesh.isVerticesDataPresent(`uv${i === 1 ? "" : i}`) : false;
    }

    if (useVertexColor) {
        const hasVertexColors = mesh.useVertexColors && mesh.isVerticesDataPresent(Constants.ColorKind);
        defines["VERTEXCOLOR"] = hasVertexColors;
        defines["VERTEXALPHA"] = mesh.hasVertexAlpha && hasVertexColors && useVertexAlpha;
    }

    if (mesh.isVerticesDataPresent(Constants.ColorInstanceKind) && (mesh.hasInstances || mesh.hasThinInstances)) {
        defines["INSTANCESCOLOR"] = true;
    }

    if (useBones) {
        PrepareDefinesForBones(mesh, defines);
    }

    if (useMorphTargets) {
        PrepareDefinesForMorphTargets(mesh, defines);
    }

    if (useBakedVertexAnimation) {
        PrepareDefinesForBakedVertexAnimation(mesh, defines);
    }

    return true;
}

/**
 * Prepares the defines related to multiview
 * @param scene The scene we are intending to draw
 * @param defines The defines to update
 */
export function PrepareDefinesForMultiview(scene: Scene, defines: any) {
    if (scene.activeCamera) {
        const previousMultiview = defines.MULTIVIEW;
        defines.MULTIVIEW = scene.activeCamera.outputRenderTarget !== null && scene.activeCamera.outputRenderTarget.getViewCount() > 1;
        if (defines.MULTIVIEW != previousMultiview) {
            defines.markAsUnprocessed();
        }
    }
}

/**
 * Gets the view of each eye that a render target texture rendered for a camera rendering both eyes at once (multiview), one per layer.
 * A texture sampled in screen space (a refraction background) must be sampled per eye from these layers in multiview: the texture holds
 * the view of a single eye otherwise. The texture renders them when its owner asks it to (see RenderTargetTexture._renderEyeLayersInMultiview).
 * @param texture the texture sampled in screen space
 * @param multiview whether the material renders both eyes at once (the MULTIVIEW define)
 * @returns the layers, or null if the texture is not a render target that rendered them the last time it rendered
 */
export function GetMultiviewEyeLayers(texture: Nullable<BaseTexture>, multiview: boolean): Nullable<ThinTexture> {
    if (!multiview || !texture || !texture.isRenderTarget || texture.isCube) {
        return null;
    }
    return (texture as RenderTargetTexture)._eyeLayersTexture ?? null;
}

// For each define, whether the effects were compiled with it
const EffectDefineCaches = /*#__PURE__*/ new Map<string, WeakMap<Effect, boolean>>();

/**
 * @internal
 * Tells whether an effect was compiled with a define. The defines of a material can already select the variant that replaces its
 * effect while it still draws with the previous one (shader hot swapping), so what the material binds must follow the effect.
 * @param effect the effect
 * @param define the name of the define
 * @returns whether the effect was compiled with the define
 */
export function EffectHasDefine(effect: Nullable<Effect>, define: string): boolean {
    if (!effect || typeof effect.defines !== "string") {
        return false;
    }
    let cache = EffectDefineCaches.get(define);
    if (!cache) {
        cache = new WeakMap();
        EffectDefineCaches.set(define, cache);
    }
    let hasDefine = cache.get(effect);
    if (hasDefine === undefined) {
        const needle = `#define ${define}`;
        const defines = effect.defines;
        let index = defines.indexOf(needle);
        hasDefine = false;
        while (index !== -1) {
            const prevChar = index > 0 ? defines.charCodeAt(index - 1) : 10;
            const nextChar = defines.charCodeAt(index + needle.length);
            if ((prevChar === 10 || prevChar === 13) && (Number.isNaN(nextChar) || nextChar === 10 || nextChar === 13)) {
                hasDefine = true;
                break;
            }
            index = defines.indexOf(needle, index + needle.length);
        }
        cache.set(effect, hasDefine);
    }
    return hasDefine;
}

/**
 * @internal
 * Tells whether an effect decodes the normal textures a material binds as their formats need: an effect that samples a normal
 * texture must rebuild its Z if, and only if, the texture is two-channel. While shader hot swapping keeps the previous effect of a
 * material drawing, the material binds its new textures to it, so it keeps that effect only if this holds.
 * @param effect the effect
 * @param normalTextures for each normal texture, the define under which the effect samples it, the define under which it rebuilds
 * its Z, and the texture the material binds
 * @returns whether the effect decodes each normal texture it samples as its format needs
 */
export function _EffectDecodesNormalTextures(effect: Effect, normalTextures: [string, string, Nullable<BaseTexture>][]): boolean {
    for (const [sampleDefine, twoChannelDefine, texture] of normalTextures) {
        if (EffectHasDefine(effect, sampleDefine) && EffectHasDefine(effect, twoChannelDefine) !== IsTwoChannelTexture(texture)) {
            return false;
        }
    }
    return true;
}

// For each effect, its light slots and the defines they were read from: a shader fallback changes the defines of an effect
const EffectLightSlotsCache = /*#__PURE__*/ new WeakMap<Effect, { defines: string; slots: number[] }>();

/**
 * @internal
 * Lists the light slots an effect is compiled with (LIGHT0, LIGHT1...), in increasing order. While shader hot swapping keeps the
 * previous effect of a material drawing, its light slots can differ from those of the defines prepared for its replacement. They
 * aren't always contiguous either: the shader fallbacks of HandleFallbacksForShadows remove LIGHT1 before LIGHT2.
 * @param effect the effect
 * @returns the indices of the light slots of the effect
 */
export function _GetEffectLightSlots(effect: Effect): readonly number[] {
    const defines = effect.defines;
    let cached = EffectLightSlotsCache.get(effect);
    if (!cached || cached.defines !== defines) {
        const slots: number[] = [];
        for (const match of defines.matchAll(/#define LIGHT(\d+)\n/g)) {
            slots.push(Number(match[1]));
        }
        slots.sort((a, b) => a - b);
        cached = { defines, slots };
        EffectLightSlotsCache.set(effect, cached);
    }
    return cached.slots;
}

/**
 * @internal
 * A light slot whose light an effect samples resources of: the LTC textures of an area light (AREALIGHTn), or the batches of a
 * clustered light container (CLUSTLIGHTn, with CLUSTLIGHT_BATCH).
 */
interface IEffectLightResourceSlot {
    /** The index of the light slot */
    slot: number;
    /**
     * The kind of resources the effect samples in the slot, which only a light of the same kind (see Light._getSlotResourceKind)
     * binds: "area" for AREALIGHTn, "clustered" for CLUSTLIGHTn
     */
    kind: "area" | "clustered";
}

// For each effect, the light slots whose light it samples resources of, and the defines they were read from
const EffectLightResourceSlotsCache = /*#__PURE__*/ new WeakMap<Effect, { defines: string; slots: IEffectLightResourceSlot[] }>();

/**
 * @internal
 * Lists the light slots whose light an effect samples resources of (see IEffectLightResourceSlot), in increasing order. While shader
 * hot swapping keeps a previous effect drawing, or after a light is assigned to a node material block without building again, the
 * lights bound in those slots can differ from the ones the effect was built for, or be missing.
 * @param effect the effect
 * @returns the light slots, empty if the effect samples no light resources
 */
export function _GetEffectLightResourceSlots(effect: Effect): readonly IEffectLightResourceSlot[] {
    const defines = effect.defines;
    let cached = EffectLightResourceSlotsCache.get(effect);
    if (!cached || cached.defines !== defines) {
        const slots: IEffectLightResourceSlot[] = [];
        const hasBatches = /#define CLUSTLIGHT_BATCH [1-9]/.test(defines);
        for (const slot of _GetEffectLightSlots(effect)) {
            if (defines.indexOf(`#define AREALIGHT${slot}\n`) !== -1) {
                slots.push({ slot, kind: "area" });
            } else if (hasBatches && defines.indexOf(`#define CLUSTLIGHT${slot}\n`) !== -1) {
                slots.push({ slot, kind: "clustered" });
            }
        }
        cached = { defines, slots };
        EffectLightResourceSlotsCache.set(effect, cached);
    }
    return cached.slots;
}

/**
 * @internal
 * Checks whether a light bound in a light slot whose light an effect samples resources of is ready for it: only a ready light of
 * the kind the slot was built for binds them, whatever its type.
 * @param light the light bound in the slot, if any
 * @param resourceSlot the light slot
 * @returns true if the light is ready for the slot
 */
export function _IsLightReadyForEffectResourceSlot(light: Nullable<Light> | undefined, resourceSlot: IEffectLightResourceSlot): boolean {
    return !!light && light._getSlotResourceKind() === resourceSlot.kind && light._isReady();
}

/**
 * @internal
 * Checks whether an effect can draw with the lights bound in its light slots, as far as their resources go. In a slot the effect was
 * built for an area light (AREALIGHTn), it samples the LTC textures, and in a slot built for a clustered light container
 * (CLUSTLIGHTn) with batches, the batches (see _IsLightReadyForEffectResourceSlot).
 * @param effect the effect, which may have been built for other lights while shader hot swapping keeps it drawing
 * @param lights the lights bound in the light slots, by slot, such as the light sources of a mesh
 * @param samplesAreaLights whether the shader of the effect samples the LTC textures of area lights
 * @param samplesClusteredLights whether the shader of the effect samples the batches of clustered light containers
 * @returns true if the lights in the light slots of the effect are ready for it
 */
export function _AreLightsReadyForEffect(effect: Effect, lights: ArrayLike<Nullable<Light> | undefined>, samplesAreaLights = true, samplesClusteredLights = true): boolean {
    const resourceSlots = _GetEffectLightResourceSlots(effect);
    for (let index = 0; index < resourceSlots.length; index++) {
        const resourceSlot = resourceSlots[index];
        if (!(resourceSlot.kind === "clustered" ? samplesClusteredLights : samplesAreaLights)) {
            continue;
        }
        const light = resourceSlot.slot < lights.length ? lights[resourceSlot.slot] : null;
        if (!_IsLightReadyForEffectResourceSlot(light, resourceSlot)) {
            return false;
        }
    }
    return true;
}

/**
 * Prepares the defines of a 2D reflection texture sampled in projection mode (a mirror) for multiview: when the texture rendered the view
 * of each eye in a layer (see GetMultiviewEyeLayers), the material samples its eye's layer with its eye's view-projection.
 * @param texture the reflection texture
 * @param defines the defines of the material (REFLECTION, REFLECTIONMAP_3D, REFLECTIONMAP_PROJECTION and MULTIVIEW prepared)
 * @param canSampleLayers whether the material's shader can sample the layers in its current configuration
 */
export function PrepareDefinesForReflectionEyeLayers(texture: Nullable<BaseTexture>, defines: any, canSampleLayers = true): void {
    // (prepared for each draw: a single view, its defines off, checks no more)
    if (!defines.MULTIVIEW && !defines.REFLECTIONMAP_EYE_LAYERS) {
        return;
    }
    const eyeLayers =
        canSampleLayers && defines.REFLECTION && !defines.REFLECTIONMAP_3D && defines.REFLECTIONMAP_PROJECTION ? GetMultiviewEyeLayers(texture, defines.MULTIVIEW) : null;
    const highp = EyeLayersNeedHighPrecision(eyeLayers);
    if (defines.REFLECTIONMAP_EYE_LAYERS !== !!eyeLayers || defines.REFLECTIONMAP_EYE_LAYERS_HIGHP !== highp) {
        defines.REFLECTIONMAP_EYE_LAYERS = !!eyeLayers;
        defines.REFLECTIONMAP_EYE_LAYERS_HIGHP = highp;
        defines.markAsUnprocessed();
    }
}

/**
 * Prepares the defines of a 2D texture sampled in projection mode (a refraction, a mirror reflection) for multiview: when the texture rendered
 * the view of each eye in a layer (see GetMultiviewEyeLayers), the material samples its eye's layer with its eye's view-projection.
 * @param texture the texture
 * @param defines the defines of the material (MULTIVIEW prepared)
 * @param define the define of the layers
 * @param highpDefine the define selecting their precision (the define of the layers with "_HIGHP")
 * @param sampledInProjection whether the material samples the texture in projection mode, in a configuration that can sample the layers
 */
export function PrepareDefinesForEyeLayers(texture: Nullable<BaseTexture>, defines: any, define: string, highpDefine: string, sampledInProjection: boolean): void {
    // (prepared for each draw: a single view, its defines off, checks no more)
    if (!defines.MULTIVIEW && !defines[define]) {
        return;
    }
    const eyeLayers = sampledInProjection ? GetMultiviewEyeLayers(texture, defines.MULTIVIEW) : null;
    const highp = EyeLayersNeedHighPrecision(eyeLayers);
    if (defines[define] !== !!eyeLayers || defines[highpDefine] !== highp) {
        defines[define] = !!eyeLayers;
        defines[highpDefine] = highp;
        defines.markAsUnprocessed();
    }
}

/**
 * Gets the texture to bind as the reflection sampler of an effect: the eye layers of the texture when the effect drawing was compiled to
 * sample them (it can be the previous variant while the next one compiles), else the texture itself
 * @param texture the reflection texture
 * @param defines the defines of the material
 * @param effect the effect drawing
 * @returns the texture to bind
 */
export function GetReflectionSamplerTexture(texture: BaseTexture, defines: any, effect: Nullable<Effect>): Nullable<ThinTexture> {
    return GetEyeLayersSamplerTexture(texture, defines, effect, "REFLECTIONMAP_EYE_LAYERS");
}

/**
 * Gets the texture to bind as the sampler of a texture sampled in projection mode (see PrepareDefinesForEyeLayers): its eye layers when the
 * effect drawing was compiled to sample them (it can be the previous variant while the next one compiles), else the texture itself
 * @param texture the texture
 * @param defines the defines of the material
 * @param effect the effect drawing
 * @param define the define of the layers
 * @returns the texture to bind
 */
export function GetEyeLayersSamplerTexture(texture: BaseTexture, defines: any, effect: Nullable<Effect>, define: string): Nullable<ThinTexture> {
    if ((defines.MULTIVIEW || defines[define]) && EffectHasDefine(effect, define)) {
        return (texture as RenderTargetTexture)._eyeLayersTexture;
    }
    return texture;
}

/**
 * @internal
 * Tells whether eye layers (see GetMultiviewEyeLayers) are sampled in high precision: those of a full float capture are, to keep its
 * range. A half float or 8-bit capture is exact in medium precision, which costs less on the GPUs of mobile headsets.
 * @param eyeLayers the eye layers
 * @returns whether to sample them in high precision
 */
export function EyeLayersNeedHighPrecision(eyeLayers: Nullable<ThinTexture>): boolean {
    return eyeLayers?.getInternalTexture()?.type === Constants.TEXTURETYPE_FLOAT;
}

/**
 * Prepares the defines related to order independant transparency
 * @param scene The scene we are intending to draw
 * @param defines The defines to update
 * @param needAlphaBlending Determines if the material needs alpha blending
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export function PrepareDefinesForOIT(scene: Scene, defines: any, needAlphaBlending: boolean) {
    const previousDefine = defines.ORDER_INDEPENDENT_TRANSPARENCY;
    const previousDefine16Bits = defines.ORDER_INDEPENDENT_TRANSPARENCY_16BITS;

    defines.ORDER_INDEPENDENT_TRANSPARENCY = scene.useOrderIndependentTransparency && needAlphaBlending;
    defines.ORDER_INDEPENDENT_TRANSPARENCY_16BITS = !scene.getEngine().getCaps().textureFloatLinearFiltering;

    if (previousDefine !== defines.ORDER_INDEPENDENT_TRANSPARENCY) {
        defines.markAsLightDirty();
    } else if (previousDefine16Bits !== defines.ORDER_INDEPENDENT_TRANSPARENCY_16BITS) {
        defines.markAsUnprocessed();
    }
}

/**
 * Prepares the defines related to the prepass
 * @param scene The scene we are intending to draw
 * @param defines The defines to update
 * @param canRenderToMRT Indicates if this material renders to several textures in the prepass
 */
export function PrepareDefinesForPrePass(scene: Scene, defines: any, canRenderToMRT: boolean) {
    const previousPrePass = defines.PREPASS;

    if (!defines._arePrePassDirty) {
        return;
    }

    const texturesList = [
        {
            type: Constants.PREPASS_POSITION_TEXTURE_TYPE,
            define: "PREPASS_POSITION",
            index: "PREPASS_POSITION_INDEX",
        },
        {
            type: Constants.PREPASS_LOCAL_POSITION_TEXTURE_TYPE,
            define: "PREPASS_LOCAL_POSITION",
            index: "PREPASS_LOCAL_POSITION_INDEX",
        },
        {
            type: Constants.PREPASS_VELOCITY_TEXTURE_TYPE,
            define: "PREPASS_VELOCITY",
            index: "PREPASS_VELOCITY_INDEX",
        },
        {
            type: Constants.PREPASS_VELOCITY_LINEAR_TEXTURE_TYPE,
            define: "PREPASS_VELOCITY_LINEAR",
            index: "PREPASS_VELOCITY_LINEAR_INDEX",
        },
        {
            type: Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE,
            define: "PREPASS_REFLECTIVITY",
            index: "PREPASS_REFLECTIVITY_INDEX",
        },
        {
            type: Constants.PREPASS_IRRADIANCE_LEGACY_TEXTURE_TYPE,
            define: "PREPASS_IRRADIANCE_LEGACY",
            index: "PREPASS_IRRADIANCE_LEGACY_INDEX",
        },
        {
            type: Constants.PREPASS_ALBEDO_SQRT_TEXTURE_TYPE,
            define: "PREPASS_ALBEDO_SQRT",
            index: "PREPASS_ALBEDO_SQRT_INDEX",
        },
        {
            type: Constants.PREPASS_DEPTH_TEXTURE_TYPE,
            define: "PREPASS_DEPTH",
            index: "PREPASS_DEPTH_INDEX",
        },
        {
            type: Constants.PREPASS_SCREENSPACE_DEPTH_TEXTURE_TYPE,
            define: "PREPASS_SCREENSPACE_DEPTH",
            index: "PREPASS_SCREENSPACE_DEPTH_INDEX",
        },
        {
            type: Constants.PREPASS_NORMAL_TEXTURE_TYPE,
            define: "PREPASS_NORMAL",
            index: "PREPASS_NORMAL_INDEX",
        },
        {
            type: Constants.PREPASS_WORLD_NORMAL_TEXTURE_TYPE,
            define: "PREPASS_WORLD_NORMAL",
            index: "PREPASS_WORLD_NORMAL_INDEX",
        },
        {
            type: Constants.PREPASS_IRRADIANCE_TEXTURE_TYPE,
            define: "PREPASS_IRRADIANCE",
            index: "PREPASS_IRRADIANCE_INDEX",
        },
    ];

    if (scene.prePassRenderer && scene.prePassRenderer.enabled && canRenderToMRT) {
        defines.PREPASS = true;
        defines.SCENE_MRT_COUNT = scene.prePassRenderer.mrtCount;
        defines.PREPASS_NORMAL_WORLDSPACE = scene.prePassRenderer.generateNormalsInWorldSpace;
        defines.PREPASS_COLOR = true;
        defines.PREPASS_COLOR_INDEX = 0;

        for (let i = 0; i < texturesList.length; i++) {
            const index = scene.prePassRenderer.getIndex(texturesList[i].type);
            if (index !== -1) {
                defines[texturesList[i].define] = true;
                defines[texturesList[i].index] = index;
            } else {
                defines[texturesList[i].define] = false;
            }
        }
    } else {
        defines.PREPASS = false;
        for (let i = 0; i < texturesList.length; i++) {
            defines[texturesList[i].define] = false;
        }
    }

    if (defines.PREPASS != previousPrePass) {
        defines.markAsUnprocessed();
        defines.markAsImageProcessingDirty();
    }
}

/**
 * Helper used to prepare the defines relative to the active camera
 * @param scene defines the current scene
 * @param defines specifies the list of active defines
 * @returns true if the defines have been updated, else false
 */
export function PrepareDefinesForCamera(scene: Scene, defines: any): boolean {
    let changed = false;

    if (scene.activeCamera) {
        const wasOrtho = defines["CAMERA_ORTHOGRAPHIC"] ? 1 : 0;
        const wasPersp = defines["CAMERA_PERSPECTIVE"] ? 1 : 0;
        const isOrtho = scene.activeCamera.mode === Constants.ORTHOGRAPHIC_CAMERA ? 1 : 0;
        const isPersp = scene.activeCamera.mode === Constants.PERSPECTIVE_CAMERA ? 1 : 0;

        if (wasOrtho ^ isOrtho || wasPersp ^ isPersp) {
            defines["CAMERA_ORTHOGRAPHIC"] = isOrtho === 1;
            defines["CAMERA_PERSPECTIVE"] = isPersp === 1;
            changed = true;
        }
    }

    return changed;
}

/**
 * Prepares the uniforms and samplers list to be used in the effect (for a specific light)
 * @param lightIndex defines the light index
 * @param uniformsList The uniform list
 * @param samplersList The sampler list
 * @param projectedLightTexture defines if projected texture must be used
 * @param uniformBuffersList defines an optional list of uniform buffers
 * @param updateOnlyBuffersList True to only update the uniformBuffersList array
 * @param iesLightTexture defines if IES texture must be used
 * @param clusteredLightTextures defines if the clustered light textures must be used
 * @param rectAreaLightTexture defines if rect area light is using a emission texture.
 * @param clusteredLightStorageBuffer defines if the clustered light tile mask uses a storage buffer instead of a texture
 * @param cascadesUniformBuffer defines if the shader reads the cascades of a CascadedShadowGenerator from its uniform buffer (SHADOWCSMUBO define)
 */
export function PrepareUniformsAndSamplersForLight(
    lightIndex: number,
    uniformsList: string[],
    samplersList: string[],
    projectedLightTexture?: any,
    uniformBuffersList: Nullable<string[]> = null,
    updateOnlyBuffersList = false,
    iesLightTexture = false,
    clusteredLightTextures = false,
    rectAreaLightTexture = false,
    clusteredLightStorageBuffer = false,
    cascadesUniformBuffer = false
) {
    if (uniformBuffersList) {
        uniformBuffersList.push("Light" + lightIndex);
        if (cascadesUniformBuffer) {
            // the cascades of a CascadedShadowGenerator, read from its own buffer by WGSL shaders (SHADOWCSMUBO{X})
            uniformBuffersList.push("cascades" + lightIndex);
        }
    }

    if (updateOnlyBuffersList) {
        return;
    }

    uniformsList.push(
        "vLightData" + lightIndex,
        "vLightDiffuse" + lightIndex,
        "vLightSpecular" + lightIndex,
        "vLightDirection" + lightIndex,
        "vLightWidth" + lightIndex,
        "vLightHeight" + lightIndex,
        "vLightFalloff" + lightIndex,
        "vLightGround" + lightIndex,
        "vSliceData" + lightIndex,
        "vSliceRanges" + lightIndex,
        "lightMatrix" + lightIndex,
        "shadowsInfo" + lightIndex,
        "depthValues" + lightIndex
    );

    samplersList.push("shadowTexture" + lightIndex);
    samplersList.push("depthTexture" + lightIndex);

    uniformsList.push(
        "viewFrustumZ" + lightIndex,
        "cascadeBlendFactor" + lightIndex,
        "lightSizeUVCorrection" + lightIndex,
        "depthCorrection" + lightIndex,
        "penumbraDarkness" + lightIndex,
        "frustumLengths" + lightIndex
    );

    if (projectedLightTexture) {
        samplersList.push("projectionLightTexture" + lightIndex);
        uniformsList.push("textureProjectionMatrix" + lightIndex);
    }
    if (iesLightTexture) {
        samplersList.push("iesLightTexture" + lightIndex);
        uniformsList.push("iesLightMatrix" + lightIndex);
    }
    if (rectAreaLightTexture) {
        samplersList.push("rectAreaLightEmissionTexture" + lightIndex);
    }
    if (clusteredLightTextures) {
        samplersList.push("lightDataTexture" + lightIndex);
        if (!clusteredLightStorageBuffer) {
            samplersList.push("tileMaskTexture" + lightIndex);
        }
    }
}

/**
 * @internal
 * Adds the uniforms and samplers of the light's kind that the lists of a light slot lack: those PrepareUniformsAndSamplersForLight adds
 * after the ones every light of the slot uses. A node material keeps its lists from one effect to the next, so they hold the slot's
 * resources from the light the slot had then, which can be of another kind, and it updates only their buffers (updateOnlyBuffersList).
 * @param lightIndex defines the light index
 * @param uniformsList The uniform list
 * @param samplersList The sampler list
 * @param projectedLightTexture defines if projected texture must be used
 * @param iesLightTexture defines if IES texture must be used
 * @param clusteredLightTextures defines if the clustered light textures must be used
 * @param rectAreaLightTexture defines if rect area light is using a emission texture.
 * @param clusteredLightStorageBuffer defines if the clustered light tile mask uses a storage buffer instead of a texture
 */
export function AddMissingUniformsAndSamplersOfLightKind(
    lightIndex: number,
    uniformsList: string[],
    samplersList: string[],
    projectedLightTexture?: any,
    iesLightTexture = false,
    clusteredLightTextures = false,
    rectAreaLightTexture = false,
    clusteredLightStorageBuffer = false
): void {
    const addIfMissing = (list: string[], name: string) => {
        if (list.indexOf(name) === -1) {
            list.push(name);
        }
    };
    if (projectedLightTexture) {
        addIfMissing(samplersList, "projectionLightTexture" + lightIndex);
        addIfMissing(uniformsList, "textureProjectionMatrix" + lightIndex);
    }
    if (iesLightTexture) {
        addIfMissing(samplersList, "iesLightTexture" + lightIndex);
        addIfMissing(uniformsList, "iesLightMatrix" + lightIndex);
    }
    if (rectAreaLightTexture) {
        addIfMissing(samplersList, "rectAreaLightEmissionTexture" + lightIndex);
    }
    if (clusteredLightTextures) {
        addIfMissing(samplersList, "lightDataTexture" + lightIndex);
        if (!clusteredLightStorageBuffer) {
            addIfMissing(samplersList, "tileMaskTexture" + lightIndex);
        }
    }
}

/**
 * Append uniforms and samplers related to IBL to the provided lists
 * @param uniformsList The list of uniforms to append to
 * @param samplersList The list of samplers to append to
 * @param useSH Whether to include spherical harmonics uniforms
 */
export function PrepareUniformsAndSamplersForIBL(uniformsList: string[], samplersList: string[], useSH: boolean): void {
    const iblUniforms = [
        "vReflectionMicrosurfaceInfos",
        "vReflectionDominantDirection",
        "reflectionMatrix",
        "vReflectionInfos",
        "vReflectionPosition",
        "vReflectionSize",
        "vReflectionColor",
        "vReflectionFilteringInfo",
    ];
    if (useSH) {
        iblUniforms.push(
            "vSphericalX",
            "vSphericalY",
            "vSphericalZ",
            "vSphericalXX_ZZ",
            "vSphericalYY_ZZ",
            "vSphericalZZ",
            "vSphericalXY",
            "vSphericalYZ",
            "vSphericalZX",
            "vSphericalL00",
            "vSphericalL1_1",
            "vSphericalL10",
            "vSphericalL11",
            "vSphericalL2_2",
            "vSphericalL2_1",
            "vSphericalL20",
            "vSphericalL21",
            "vSphericalL22"
        );
    }
    uniformsList.push(...iblUniforms);

    const iblSamplers = ["reflectionSampler", "reflectionSamplerLow", "reflectionSamplerHigh", "irradianceSampler", "icdfSampler"];
    samplersList.push(...iblSamplers);
}

/**
 * Prepares the uniforms and samplers list to be used in the effect
 * @param uniformsListOrOptions The uniform names to prepare or an EffectCreationOptions containing the list and extra information
 * @param samplersList The sampler list
 * @param defines The defines helping in the list generation
 * @param maxSimultaneousLights The maximum number of simultaneous light allowed in the effect
 */
export function PrepareUniformsAndSamplersList(uniformsListOrOptions: string[] | IEffectCreationOptions, samplersList?: string[], defines?: any, maxSimultaneousLights = 4): void {
    let uniformsList: string[];
    let uniformBuffersList: string[] | undefined;
    let shaderLanguage: Nullable<ShaderLanguage> = null;

    if ((<IEffectCreationOptions>uniformsListOrOptions).uniformsNames) {
        const options = <IEffectCreationOptions>uniformsListOrOptions;
        uniformsList = options.uniformsNames;
        uniformBuffersList = options.uniformBuffersNames;
        samplersList = options.samplers;
        defines = options.defines;
        maxSimultaneousLights = options.maxSimultaneousLights || 0;
        shaderLanguage = options.shaderLanguage ?? null;
    } else {
        uniformsList = <string[]>uniformsListOrOptions;
        if (!samplersList) {
            samplersList = [];
        }
    }

    for (let lightIndex = 0; lightIndex < maxSimultaneousLights; lightIndex++) {
        if (!defines["LIGHT" + lightIndex]) {
            break;
        }
        PrepareUniformsAndSamplersForLight(
            lightIndex,
            uniformsList,
            samplersList,
            defines["PROJECTEDLIGHTTEXTURE" + lightIndex],
            uniformBuffersList,
            false,
            defines["IESLIGHTTEXTURE" + lightIndex],
            defines["CLUSTLIGHT" + lightIndex],
            defines["RECTAREALIGHTEMISSIONTEXTURE" + lightIndex],
            shaderLanguage === ShaderLanguage.WGSL,
            !!defines["SHADOWCSMUBO" + lightIndex]
        );
    }

    if (defines["NUM_MORPH_INFLUENCERS"]) {
        uniformsList.push("morphTargetInfluences");
        uniformsList.push("morphTargetCount");
    }

    if (defines["BAKED_VERTEX_ANIMATION_TEXTURE"]) {
        uniformsList.push("bakedVertexAnimationSettings");
        uniformsList.push("bakedVertexAnimationTextureSizeInverted");
        uniformsList.push("bakedVertexAnimationTime");
        samplersList.push("bakedVertexAnimationTexture");
    }
}

/**
 *
 * @param ubo Add uniforms to UBO
 * @param supportTextureInfo Add uniforms for texture info if true
 * @param supportLocalProjection Add uniforms for local projection if true
 * @param usePBR Add uniforms for IBL if true
 * @param supportSH Add uniforms for spherical harmonics if true
 * @param useColor Add uniforms for reflection color if true
 */
export function PrepareUniformLayoutForIBL(
    ubo: UniformBuffer,
    supportTextureInfo: boolean = false,
    supportLocalProjection: boolean = false,
    usePBR: boolean = false,
    supportSH: boolean = false,
    useColor: boolean = false
): void {
    ubo.addUniform("vReflectionInfos", 2);
    ubo.addUniform("reflectionMatrix", 16);
    if (supportTextureInfo) {
        ubo.addUniform("vReflectionMicrosurfaceInfos", 3);
    }

    if (supportLocalProjection) {
        ubo.addUniform("vReflectionPosition", 3);
        ubo.addUniform("vReflectionSize", 3);
    }

    if (usePBR) {
        ubo.addUniform("vReflectionFilteringInfo", 2);
        ubo.addUniform("vReflectionDominantDirection", 3);
    }

    if (useColor) {
        ubo.addUniform("vReflectionColor", 3);
    }

    if (supportSH) {
        ubo.addUniform("vSphericalL00", 3);
        ubo.addUniform("vSphericalL1_1", 3);
        ubo.addUniform("vSphericalL10", 3);
        ubo.addUniform("vSphericalL11", 3);
        ubo.addUniform("vSphericalL2_2", 3);
        ubo.addUniform("vSphericalL2_1", 3);
        ubo.addUniform("vSphericalL20", 3);
        ubo.addUniform("vSphericalL21", 3);
        ubo.addUniform("vSphericalL22", 3);

        ubo.addUniform("vSphericalX", 3);
        ubo.addUniform("vSphericalY", 3);
        ubo.addUniform("vSphericalZ", 3);
        ubo.addUniform("vSphericalXX_ZZ", 3);
        ubo.addUniform("vSphericalYY_ZZ", 3);
        ubo.addUniform("vSphericalZZ", 3);
        ubo.addUniform("vSphericalXY", 3);
        ubo.addUniform("vSphericalYZ", 3);
        ubo.addUniform("vSphericalZX", 3);
    }
}
