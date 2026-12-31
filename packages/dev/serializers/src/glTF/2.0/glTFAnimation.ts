import {
    type IAnimation,
    type INode,
    type IBufferView,
    type IAccessor,
    type IAnimationSampler,
    type IAnimationChannel,
    AnimationSamplerInterpolation,
    AnimationChannelTargetPath,
    AccessorType,
    AccessorComponentType,
} from "babylonjs-gltf2interface";
import { type Node } from "core/node";
import { type Nullable } from "core/types";
import { Vector3, Quaternion } from "core/Maths/math.vector";
import { Tools } from "core/Misc/tools";
import { Animation } from "core/Animations/animation";
import { type AnimationGroup } from "core/Animations/animationGroup";
import { TransformNode } from "core/Meshes/transformNode";
import { type Scene } from "core/scene";
import { MorphTarget } from "core/Morph/morphTarget";
import { Mesh } from "core/Meshes/mesh";

import { type IAnimationKey, AnimationKeyInterpolation } from "core/Animations/animationKey";

import { Camera } from "core/Cameras/camera";
import { Light } from "core/Lights/light";
import { type BufferManager } from "./bufferManager";
import { GetAccessorElementCount, ConvertToRightHandedPosition, Rotate180Y, ConvertToRightHandedRotation } from "./glTFUtilities";

/**
 * @internal
 * Interface to store animation data.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface _IAnimationData {
    /**
     * Keyframe data.
     */
    inputs: number[];
    /**
     * Value data.
     */
    outputs: number[][];
    /**
     * Animation interpolation data.
     */
    samplerInterpolation: AnimationSamplerInterpolation;
    /**
     * Minimum keyframe value.
     */
    inputsMin: number;
    /**
     * Maximum keyframe value.
     */
    inputsMax: number;
}

/** @internal */
export interface IAnimationBakeContext {
    /** Interval in seconds between samples. */
    readonly sampleInterval: number;
    /** Maximum remaining candidate samples across this export. */
    remainingSamples: number;
}

/**
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
export interface _IAnimationInfo {
    /**
     * The target channel for the animation
     */
    animationChannelTargetPath: AnimationChannelTargetPath;
    /**
     * The glTF accessor type for the data.
     */
    dataAccessorType: AccessorType.VEC3 | AccessorType.VEC4 | AccessorType.SCALAR;
    /**
     * Specifies if quaternions should be used.
     */
    useQuaternion: boolean;
}

/**
 * @internal
 * Enum for handling in tangent and out tangent.
 */
// eslint-disable-next-line @typescript-eslint/naming-convention
enum _TangentType {
    /**
     * Specifies that input tangents are used.
     */
    INTANGENT,
    /**
     * Specifies that output tangents are used.
     */
    OUTTANGENT,
}

/**
 * @internal
 * Utility class for generating glTF animation data from BabylonJS.
 */
export class _GLTFAnimation {
    /**
     * Determine if a node is transformable - ie has properties it should be part of animation of transformation.
     * @param babylonNode the node to test
     * @returns true if can be animated, false otherwise. False if the parameter is null or undefined.
     */
    private static _IsTransformable(babylonNode: Node): boolean {
        return babylonNode && (babylonNode instanceof TransformNode || babylonNode instanceof Camera || babylonNode instanceof Light);
    }

    /**
     * @ignore
     *
     * Creates glTF channel animation from BabylonJS animation.
     * @param babylonTransformNode - BabylonJS mesh.
     * @param animation - animation.
     * @param animationChannelTargetPath - The target animation channel.
     * @param useQuaternion - Specifies if quaternions are used.
     * @param bakeContext - The sampling interval and remaining sample budget for this export.
     * @param convertToRightHanded - Whether rotations will be converted before packing.
     * @param morphAnimationChannels - The number of morph targets packed into each weight row.
     * @returns nullable IAnimationData
     */
    public static _CreateNodeAnimation(
        babylonTransformNode: Node,
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        useQuaternion: boolean,
        bakeContext: IAnimationBakeContext,
        convertToRightHanded: boolean,
        morphAnimationChannels = 1
    ): Nullable<_IAnimationData> {
        if (this._IsTransformable(babylonTransformNode)) {
            const inputs: number[] = [];
            const outputs: number[][] = [];
            const keyFrames = animation.getKeys();
            // The keys are undefined until they are set.
            if (!keyFrames?.length) {
                return null;
            }
            const isTransformTrack = animationChannelTargetPath !== AnimationChannelTargetPath.WEIGHTS;
            const easingFunction = animation.getEasingFunction();
            const bakeEasing =
                isTransformTrack &&
                keyFrames.some((key, index) => index + 1 < keyFrames.length && key.interpolation !== AnimationKeyInterpolation.STEP && (key.easingFunction ?? easingFunction));
            const { interpolationType, shouldBakeAnimation } = bakeEasing
                ? { interpolationType: AnimationSamplerInterpolation.LINEAR, shouldBakeAnimation: true }
                : _GLTFAnimation._DeduceInterpolation(animation, animationChannelTargetPath, useQuaternion, morphAnimationChannels);
            // Interleaved morph keys are packed weight rows, not an interpolable scalar curve.
            const bakeAnimation = shouldBakeAnimation && morphAnimationChannels <= 1;

            if (bakeAnimation) {
                _GLTFAnimation._CreateBakedAnimation(
                    babylonTransformNode,
                    animation,
                    animationChannelTargetPath,
                    bakeContext,
                    inputs,
                    outputs,
                    useQuaternion,
                    convertToRightHanded
                );
            } else if (interpolationType === AnimationSamplerInterpolation.CUBICSPLINE) {
                _GLTFAnimation._CreateCubicSplineAnimation(babylonTransformNode, animation, animationChannelTargetPath, inputs, outputs, useQuaternion, morphAnimationChannels);
            } else {
                _GLTFAnimation._CreateLinearOrStepAnimation(babylonTransformNode, animation, animationChannelTargetPath, inputs, outputs, useQuaternion);
            }

            if (inputs.length && outputs.length) {
                const { min, max } = bakeAnimation ? { min: inputs[0], max: inputs[inputs.length - 1] } : _GLTFAnimation._CalculateMinMaxKeyFrames(keyFrames);
                return {
                    inputs,
                    outputs,
                    samplerInterpolation: interpolationType,
                    inputsMin: bakeAnimation ? min : Tools.FloatRound(min / animation.framePerSecond),
                    inputsMax: bakeAnimation ? max : Tools.FloatRound(max / animation.framePerSecond),
                };
            }
        }

        return null;
    }

    private static _DeduceAnimationInfo(animation: Animation): Nullable<_IAnimationInfo> {
        let animationChannelTargetPath: Nullable<AnimationChannelTargetPath> = null;
        let dataAccessorType = AccessorType.VEC3;
        let useQuaternion: boolean = false;
        const property = animation.targetProperty.split(".");
        switch (property[0]) {
            case "scaling": {
                animationChannelTargetPath = AnimationChannelTargetPath.SCALE;
                break;
            }
            case "position": {
                animationChannelTargetPath = AnimationChannelTargetPath.TRANSLATION;
                break;
            }
            case "rotation": {
                dataAccessorType = AccessorType.VEC4;
                animationChannelTargetPath = AnimationChannelTargetPath.ROTATION;
                break;
            }
            case "rotationQuaternion": {
                dataAccessorType = AccessorType.VEC4;
                useQuaternion = true;
                animationChannelTargetPath = AnimationChannelTargetPath.ROTATION;
                break;
            }
            case "influence": {
                dataAccessorType = AccessorType.SCALAR;
                animationChannelTargetPath = AnimationChannelTargetPath.WEIGHTS;
                break;
            }
            default: {
                Tools.Error(`Unsupported animatable property ${property[0]}`);
            }
        }
        if (animationChannelTargetPath) {
            return { animationChannelTargetPath: animationChannelTargetPath, dataAccessorType: dataAccessorType, useQuaternion: useQuaternion };
        } else {
            Tools.Error("animation channel target path and data accessor type could be deduced");
        }
        return null;
    }

    /**
     * Merges the animations of single components of a property, like "position.x" and "position.y", into one animation of the property,
     * as a glTF animation can have only one channel for each property of a node.
     * @param targetedAnimations The animations that go into one glTF animation, with their targets
     * @returns The animations to export, with their targets
     */
    private static _MergeComponentAnimations(targetedAnimations: { target: any; animation: Animation }[]): { target: any; animation: Animation }[] {
        const componentAnimations = new Map<any, { [property: string]: Animation[] }>();
        const result: { targetedAnimation: { target: any; animation: Animation }; node?: Node; animations?: Animation[] }[] = [];
        for (const targetedAnimation of targetedAnimations) {
            const { target, animation } = targetedAnimation;
            const [property, component] = animation.targetProperty.split(".");
            if (!component || !["position", "rotation", "rotationQuaternion", "scaling"].includes(property) || animation.getKeys().length === 0) {
                result.push({ targetedAnimation });
                continue;
            }
            const node = target.length === 1 ? target[0] : target;
            let animationsByProperty = componentAnimations.get(node);
            if (!animationsByProperty) {
                animationsByProperty = {};
                componentAnimations.set(node, animationsByProperty);
            }
            const animations = (animationsByProperty[property] ??= []);
            if (animations.length === 0) {
                result.push({ targetedAnimation, node, animations });
            }
            animations.push(animation);
        }
        return result.map(({ targetedAnimation, node, animations }) =>
            node && animations && animations.length > 1 ? { target: node, animation: _GLTFAnimation._CreateMergedAnimation(node, animations) } : targetedAnimation
        );
    }

    private static _CreateMergedAnimation(node: Node, animations: Animation[]): Animation {
        const { name, framePerSecond, loopMode, targetProperty } = animations[0];
        const property = targetProperty.split(".")[0];
        const { animationChannelTargetPath, useQuaternion } = _GLTFAnimation._DeduceAnimationInfo(animations[0])!;
        const frames = new Set<number>();
        const holdFrames: number[] = [];
        // Linear components of a quaternion don't turn it at a constant speed, as the linear interpolation of glTF does.
        let isLinear = !useQuaternion;
        let isStep = true;
        const tracks = animations.map((animation) => {
            const keys = animation.getKeys();
            // The frames of the keys by the frame in the merged animation, as the animations can have different frame rates.
            const keyFrames = new Map<number, number>();
            let previousTime = Infinity;
            keys.forEach((key, index) => {
                // Two keys are at the same frame when their times are the same in the file.
                const time = Math.fround(key.frame / animation.framePerSecond);
                const frame = time * framePerSecond;
                frames.add(frame);
                keyFrames.set(frame, key.frame);
                if (time > previousTime && keys[index - 1].interpolation === AnimationKeyInterpolation.STEP) {
                    holdFrames.push(_GLTFAnimation._PreviousFloat32(time) * framePerSecond);
                }
                previousTime = time;
                if (index + 1 < keys.length) {
                    const isStepKey = key.interpolation === AnimationKeyInterpolation.STEP;
                    const hasTangents = key.outTangent !== undefined && keys[index + 1].inTangent !== undefined;
                    isStep &&= isStepKey;
                    isLinear &&= !isStepKey && !hasTangents && !(key.easingFunction ?? animation.getEasingFunction());
                }
            });
            isLinear &&= animation.floatInterpolateFunction === Animation.prototype.floatInterpolateFunction;
            const state = { key: 0, repeatCount: 0, loopMode: animation.loopMode, useIndependentKeyLookup: true };
            return {
                component: animation.targetProperty.split(".")[1] as "x" | "y" | "z" | "w",
                getValue: (frame: number): number => animation._interpolate(keyFrames.get(frame) ?? (frame * animation.framePerSecond) / framePerSecond, state),
            };
        });

        const baseValue = _GLTFAnimation._GetBasePositionRotationOrScale(node, animationChannelTargetPath, useQuaternion);
        const dataType = useQuaternion ? Animation.ANIMATIONTYPE_QUATERNION : Animation.ANIMATIONTYPE_VECTOR3;
        const mergedAnimation = new Animation(name, property, framePerSecond, dataType, loopMode);
        mergedAnimation._interpolate = (frame) => {
            const value = useQuaternion ? Quaternion.FromArray(baseValue) : Vector3.FromArray(baseValue);
            for (const { component, getValue } of tracks) {
                (value as Quaternion)[component] = getValue(frame);
            }
            return value;
        };
        if (!isStep) {
            // A value that is held until the next key is repeated right before it.
            holdFrames.forEach((frame) => frames.add(frame));
        }
        // The easing function only makes the exporter sample the curve between the keys, _interpolate does not use it.
        const easingFunction = isLinear || isStep ? undefined : { ease: (gradient: number) => gradient };
        const interpolation = isStep && !isLinear ? AnimationKeyInterpolation.STEP : undefined;
        mergedAnimation.setKeys(
            Array.from(frames)
                .sort((a, b) => a - b)
                .map((frame) => ({ frame, value: mergedAnimation._interpolate(frame, undefined!), interpolation, easingFunction })),
            true
        );
        return mergedAnimation;
    }

    /**
     * @ignore
     * Create node animations from the transform node animations
     * @param babylonNode
     * @param runtimeGLTFAnimation
     * @param idleGLTFAnimations
     * @param nodeMap
     * @param nodes
     * @param bufferManager
     * @param bufferViews
     * @param accessors
     * @param bakeContext
     * @param useRightHanded
     * @param shouldExportAnimation
     */
    public static _CreateNodeAnimationFromNodeAnimations(
        babylonNode: Node,
        runtimeGLTFAnimation: IAnimation,
        idleGLTFAnimations: IAnimation[],
        nodeMap: Map<Node, number>,
        nodes: INode[],
        bufferManager: BufferManager,
        bufferViews: IBufferView[],
        accessors: IAccessor[],
        bakeContext: IAnimationBakeContext,
        useRightHanded: boolean,
        shouldExportAnimation?: (animation: Animation) => boolean
    ) {
        let glTFAnimation: IAnimation;
        if (_GLTFAnimation._IsTransformable(babylonNode)) {
            if (babylonNode.animations) {
                const animations = babylonNode.animations.filter((animation) => !shouldExportAnimation || shouldExportAnimation(animation));
                // The running animations share one glTF animation, each of the others gets its own.
                const runningAnimations = _GLTFAnimation
                    ._MergeComponentAnimations(animations.filter((animation) => animation.hasRunningRuntimeAnimations).map((animation) => ({ target: babylonNode, animation })))
                    .map(({ animation }) => animation);
                const idleAnimations = animations.filter((animation) => !animation.hasRunningRuntimeAnimations);
                for (const animation of [...runningAnimations, ...idleAnimations]) {
                    const animationInfo = _GLTFAnimation._DeduceAnimationInfo(animation);
                    if (animationInfo) {
                        glTFAnimation = {
                            name: animation.name,
                            samplers: [],
                            channels: [],
                        };
                        _GLTFAnimation._AddAnimation(
                            `${animation.name}`,
                            runningAnimations.includes(animation) ? runtimeGLTFAnimation : glTFAnimation,
                            babylonNode,
                            animation,
                            animationInfo.dataAccessorType,
                            animationInfo.animationChannelTargetPath,
                            nodeMap,
                            bufferManager,
                            bufferViews,
                            accessors,
                            animationInfo.useQuaternion,
                            bakeContext,
                            useRightHanded
                        );
                        if (glTFAnimation.samplers.length && glTFAnimation.channels.length) {
                            idleGLTFAnimations.push(glTFAnimation);
                        }
                    }
                }
            }
        }
    }

    /**
     * Creates the key of a morph target that is not animated, next to the key of an animated one.
     * Its segments have the same interpolation, as the weights of all the targets share one glTF sampler.
     * @param key The key of the animated target
     * @param value The weight of the target
     * @returns The key
     */
    private static _CreateConstantMorphKey(key: IAnimationKey, value: number): IAnimationKey {
        return {
            frame: key.frame,
            value,
            inTangent: key.inTangent === undefined ? undefined : 0,
            outTangent: key.outTangent === undefined ? undefined : 0,
            interpolation: key.interpolation,
        };
    }

    /**
     * @ignore
     * Create individual morph animations from the mesh's morph target animation tracks
     * @param babylonNode
     * @param runtimeGLTFAnimation
     * @param idleGLTFAnimations
     * @param nodeMap
     * @param nodes
     * @param bufferManager
     * @param bufferViews
     * @param accessors
     * @param bakeContext
     * @param useRightHanded
     * @param shouldExportAnimation
     */
    public static _CreateMorphTargetAnimationFromMorphTargetAnimations(
        babylonNode: Node,
        runtimeGLTFAnimation: IAnimation,
        idleGLTFAnimations: IAnimation[],
        nodeMap: Map<Node, number>,
        nodes: INode[],
        bufferManager: BufferManager,
        bufferViews: IBufferView[],
        accessors: IAccessor[],
        bakeContext: IAnimationBakeContext,
        useRightHanded: boolean,
        shouldExportAnimation?: (animation: Animation) => boolean
    ) {
        let glTFAnimation: IAnimation;
        if (babylonNode instanceof Mesh) {
            const morphTargetManager = babylonNode.morphTargetManager;
            if (morphTargetManager) {
                for (let i = 0; i < morphTargetManager.numTargets; ++i) {
                    const morphTarget = morphTargetManager.getTarget(i);
                    for (const animation of morphTarget.animations) {
                        if (shouldExportAnimation && !shouldExportAnimation(animation)) {
                            continue;
                        }
                        let exportAnimation = animation;
                        if (morphTargetManager.numTargets > 1) {
                            const combinedAnimationKeys: IAnimationKey[] = [];
                            for (const animationKey of _GLTFAnimation._AlignMorphKeys([animation], animation.framePerSecond, bakeContext).get(animation)!) {
                                for (let k = 0; k < morphTargetManager.numTargets; ++k) {
                                    combinedAnimationKeys.push(k === i ? animationKey : _GLTFAnimation._CreateConstantMorphKey(animationKey, 0));
                                }
                            }
                            exportAnimation = new Animation(
                                animation.name,
                                "influence",
                                animation.framePerSecond,
                                animation.dataType,
                                animation.loopMode,
                                animation.enableBlending
                            );
                            exportAnimation.setKeys(combinedAnimationKeys, true);
                        }
                        glTFAnimation = {
                            name: animation.name,
                            samplers: [],
                            channels: [],
                        };
                        _GLTFAnimation._AddAnimation(
                            animation.name,
                            animation.hasRunningRuntimeAnimations ? runtimeGLTFAnimation : glTFAnimation,
                            babylonNode,
                            exportAnimation,
                            AccessorType.SCALAR,
                            AnimationChannelTargetPath.WEIGHTS,
                            nodeMap,
                            bufferManager,
                            bufferViews,
                            accessors,
                            false,
                            bakeContext,
                            useRightHanded,
                            morphTargetManager.numTargets
                        );
                        if (glTFAnimation.samplers.length && glTFAnimation.channels.length) {
                            idleGLTFAnimations.push(glTFAnimation);
                        }
                    }
                }
            }
        }
    }

    /**
     * @internal
     * Create node and morph animations from the animation groups
     * @param babylonScene
     * @param glTFAnimations
     * @param nodeMap
     * @param nodes
     * @param bufferManager
     * @param bufferViews
     * @param accessors
     * @param bakeContext
     * @param leftHandedNodes nodes that require right-handed conversion
     * @param shouldExportAnimation optional animation filter
     * @param animationGroupMap final glTF animation index for each exported Babylon animation group
     */
    public static _CreateNodeAndMorphAnimationFromAnimationGroups(
        babylonScene: Scene,
        glTFAnimations: IAnimation[],
        nodeMap: Map<Node, number>,
        bufferManager: BufferManager,
        bufferViews: IBufferView[],
        accessors: IAccessor[],
        bakeContext: IAnimationBakeContext,
        leftHandedNodes: Set<Node>,
        shouldExportAnimation?: (animation: Animation) => boolean,
        animationGroupMap?: Map<AnimationGroup, number>
    ) {
        let glTFAnimation: IAnimation;
        if (babylonScene.animationGroups) {
            const animationGroups = babylonScene.animationGroups;
            for (const animationGroup of animationGroups) {
                const morphAnimations: Map<Mesh, Map<MorphTarget, Animation>> = new Map();
                const sampleAnimations: Map<Mesh, Animation> = new Map();
                const morphAnimationMeshes: Set<Mesh> = new Set();
                glTFAnimation = {
                    name: animationGroup.name,
                    channels: [],
                    samplers: [],
                };
                const targetedAnimations = _GLTFAnimation._MergeComponentAnimations(
                    animationGroup.targetedAnimations.filter(({ animation }) => !shouldExportAnimation || shouldExportAnimation(animation))
                );
                for (const targetAnimation of targetedAnimations) {
                    const target = targetAnimation.target;
                    const animation = targetAnimation.animation;

                    const convertToRightHanded = leftHandedNodes.has(target);

                    if (this._IsTransformable(target) || (target.length === 1 && this._IsTransformable(target[0]))) {
                        const animationInfo = _GLTFAnimation._DeduceAnimationInfo(targetAnimation.animation);
                        if (animationInfo) {
                            const babylonTransformNode = this._IsTransformable(target) ? target : this._IsTransformable(target[0]) ? target[0] : null;
                            if (babylonTransformNode) {
                                _GLTFAnimation._AddAnimation(
                                    `${animation.name}`,
                                    glTFAnimation,
                                    babylonTransformNode,
                                    animation,
                                    animationInfo.dataAccessorType,
                                    animationInfo.animationChannelTargetPath,
                                    nodeMap,
                                    bufferManager,
                                    bufferViews,
                                    accessors,
                                    animationInfo.useQuaternion,
                                    bakeContext,
                                    convertToRightHanded
                                );
                            }
                        }
                    } else if (target instanceof MorphTarget || (target.length === 1 && target[0] instanceof MorphTarget)) {
                        const animationInfo = _GLTFAnimation._DeduceAnimationInfo(targetAnimation.animation);
                        if (animationInfo) {
                            const babylonMorphTarget = target instanceof MorphTarget ? target : (target[0] as MorphTarget);
                            if (babylonMorphTarget) {
                                const babylonMorphTargetManager = babylonScene.morphTargetManagers.find((morphTargetManager) => {
                                    for (let j = 0; j < morphTargetManager.numTargets; ++j) {
                                        if (morphTargetManager.getTarget(j) === babylonMorphTarget) {
                                            return true;
                                        }
                                    }
                                    return false;
                                });
                                if (babylonMorphTargetManager) {
                                    const babylonMesh = babylonScene.meshes.find((mesh) => {
                                        return (mesh as Mesh).morphTargetManager === babylonMorphTargetManager;
                                    }) as Mesh;
                                    if (babylonMesh) {
                                        if (!morphAnimations.has(babylonMesh)) {
                                            morphAnimations.set(babylonMesh, new Map());
                                        }
                                        morphAnimations.get(babylonMesh)?.set(babylonMorphTarget, animation);
                                        morphAnimationMeshes.add(babylonMesh);
                                        sampleAnimations.set(babylonMesh, animation);
                                    }
                                }
                            }
                        }
                    } else {
                        // this is the place for the KHR_animation_pointer.
                    }
                }
                morphAnimationMeshes.forEach((mesh) => {
                    const morphTargetManager = mesh.morphTargetManager!;
                    const name = `${animationGroup.name}_${mesh.name}_MorphWeightAnimation`;
                    let exportAnimation = sampleAnimations.get(mesh)!;
                    if (morphTargetManager.numTargets > 1) {
                        const animationsByMorphTarget = morphAnimations.get(mesh)!;
                        const keysByAnimation = _GLTFAnimation._AlignMorphKeys(Array.from(animationsByMorphTarget.values()), exportAnimation.framePerSecond, bakeContext);
                        const sampleAnimationKeys = keysByAnimation.get(exportAnimation)!;
                        const numAnimationKeys = sampleAnimationKeys.length;
                        let combinedAnimation: Nullable<Animation> = null;
                        const animationKeys: IAnimationKey[] = [];
                        // glTF packs each keyframe's weights in morph target order. Reuse the key structure for spline tangents.
                        for (let i = 0; i < numAnimationKeys; ++i) {
                            for (let j = 0; j < morphTargetManager.numTargets; ++j) {
                                const morphTarget = morphTargetManager.getTarget(j);
                                const morphTargetAnimation = animationsByMorphTarget.get(morphTarget);
                                if (morphTargetAnimation) {
                                    combinedAnimation ??= new Animation(
                                        name,
                                        "influence",
                                        exportAnimation.framePerSecond,
                                        Animation.ANIMATIONTYPE_FLOAT,
                                        morphTargetAnimation.loopMode,
                                        morphTargetAnimation.enableBlending
                                    );
                                    animationKeys.push(keysByAnimation.get(morphTargetAnimation)![i]);
                                } else {
                                    animationKeys.push(_GLTFAnimation._CreateConstantMorphKey(sampleAnimationKeys[i], morphTarget.influence));
                                }
                            }
                        }
                        if (!combinedAnimation) {
                            return;
                        }
                        combinedAnimation.setKeys(animationKeys, true);
                        exportAnimation = combinedAnimation;
                    }
                    _GLTFAnimation._AddAnimation(
                        name,
                        glTFAnimation,
                        mesh,
                        exportAnimation,
                        AccessorType.SCALAR,
                        AnimationChannelTargetPath.WEIGHTS,
                        nodeMap,
                        bufferManager,
                        bufferViews,
                        accessors,
                        false,
                        bakeContext,
                        false,
                        morphTargetManager.numTargets
                    );
                });
                if (glTFAnimation.channels.length && glTFAnimation.samplers.length) {
                    animationGroupMap?.set(animationGroup, glTFAnimations.length);
                    glTFAnimations.push(glTFAnimation);
                }
            }
        }
    }

    /**
     * Gets the keys of the animations of the morph targets of a mesh, all at the same frames, as glTF writes the weights
     * of every target at each keyframe, with one interpolation for all of them.
     * When the interpolation is not the same everywhere it is linear: a stepped value is repeated right before the next key, and a spline is sampled.
     * @param animations The animations
     * @param framePerSecond The frame rate of the returned keys
     * @param bakeContext The sampling interval and remaining sample budget for this export
     * @returns The keys of each animation
     */
    private static _AlignMorphKeys(animations: Animation[], framePerSecond: number, bakeContext: IAnimationBakeContext): Map<Animation, IAnimationKey[]> {
        const firstKeys = animations[0].getKeys();
        const areAligned = animations.every((animation) => {
            const keys = animation.getKeys();
            return animation.framePerSecond === framePerSecond && keys.length === firstKeys.length && keys.every((key, index) => key.frame === firstKeys[index].frame);
        });
        const interpolations = new Set(
            animations.flatMap((animation) => {
                const keys = animation.getKeys();
                return keys.slice(1).map((key, index) => _GLTFAnimation._GetSegmentInterpolation(keys[index], key));
            })
        );
        if (areAligned && interpolations.size <= 1) {
            return new Map(animations.map((animation) => [animation, animation.getKeys()]));
        }

        // Take the times of the keys of all the animations, as they are written, and the value each animation has there
        const isStep = !interpolations.has(AnimationSamplerInterpolation.LINEAR) && !interpolations.has(AnimationSamplerInterpolation.CUBICSPLINE);
        const times = new Set<number>();
        const keyFrames = animations.map((animation) => {
            const framesByTime = new Map<number, number>();
            const frameStep = bakeContext.sampleInterval * animation.framePerSecond;
            let previousKey: IAnimationKey | undefined;
            let previousTime = 0;
            for (const key of animation.getKeys()) {
                const time = Math.fround(key.frame / animation.framePerSecond);
                times.add(time);
                framesByTime.set(time, key.frame);
                if (!isStep && previousKey && time > previousTime) {
                    const interpolation = _GLTFAnimation._GetSegmentInterpolation(previousKey, key);
                    if (interpolation === AnimationSamplerInterpolation.STEP) {
                        times.add(_GLTFAnimation._PreviousFloat32(time));
                    } else if (interpolation === AnimationSamplerInterpolation.CUBICSPLINE) {
                        const sampleCount = Math.ceil((key.frame - previousKey.frame) / frameStep);
                        _GLTFAnimation._ReserveSamples(bakeContext, sampleCount);
                        for (let i = 1; i < sampleCount; ++i) {
                            times.add(Math.fround((previousKey.frame + i * frameStep) / animation.framePerSecond));
                        }
                    }
                }
                previousKey = key;
                previousTime = time;
            }
            return framesByTime;
        });
        const sortedTimes = Array.from(times).sort((a, b) => a - b);
        const interpolation = isStep ? AnimationKeyInterpolation.STEP : undefined;

        return new Map(
            animations.map((animation, index) => {
                const state = { key: 0, repeatCount: 0, loopMode: animation.loopMode, useIndependentKeyLookup: true };
                const getValue = (time: number): number => animation._interpolate(keyFrames[index].get(time) ?? time * animation.framePerSecond, state);
                return [animation, sortedTimes.map((time) => ({ frame: time * framePerSecond, value: getValue(time), interpolation }))];
            })
        );
    }

    private static _AddAnimation(
        name: string,
        glTFAnimation: IAnimation,
        babylonTransformNode: Node,
        animation: Animation,
        dataAccessorType: AccessorType,
        animationChannelTargetPath: AnimationChannelTargetPath,
        nodeMap: Map<Node, number>,
        bufferManager: BufferManager,
        bufferViews: IBufferView[],
        accessors: IAccessor[],
        useQuaternion: boolean,
        bakeContext: IAnimationBakeContext,
        convertToRightHanded: boolean,
        morphAnimationChannels = 1
    ) {
        const animationData = _GLTFAnimation._CreateNodeAnimation(
            babylonTransformNode,
            animation,
            animationChannelTargetPath,
            useQuaternion,
            bakeContext,
            convertToRightHanded,
            morphAnimationChannels
        );
        let bufferView: IBufferView;
        let accessor: IAccessor;
        let keyframeAccessorIndex: number;
        let dataAccessorIndex: number;
        let animationSampler: IAnimationSampler;
        let animationChannel: IAnimationChannel;

        if (animationData) {
            const nodeIndex = nodeMap.get(babylonTransformNode);

            // Create buffer view and accessor for key frames.
            let inputData: Float32Array<ArrayBuffer>;
            if (morphAnimationChannels > 1) {
                // Every packed row repeats the same timestamp for each target.
                inputData = new Float32Array(Math.ceil(animationData.inputs.length / morphAnimationChannels));
                for (let i = 0; i < inputData.length; ++i) {
                    inputData[i] = animationData.inputs[i * morphAnimationChannels];
                }
            } else {
                inputData = new Float32Array(animationData.inputs);
            }
            bufferView = bufferManager.createBufferView(inputData);
            accessor = bufferManager.createAccessor(bufferView, AccessorType.SCALAR, AccessorComponentType.FLOAT, inputData.length, undefined, {
                min: [animationData.inputsMin],
                max: [animationData.inputsMax],
            });
            accessors.push(accessor);
            keyframeAccessorIndex = accessors.length - 1;

            // Perform conversions on keyed values while also building their buffer.
            const rotationQuaternion = new Quaternion();
            const eulerVec3 = new Vector3();
            const position = new Vector3();
            const isCamera = babylonTransformNode instanceof Camera;

            const elementCount = GetAccessorElementCount(dataAccessorType);
            const outputData = new Float32Array(animationData.outputs.length * elementCount);
            animationData.outputs.forEach(function (output: number[], index: number) {
                let outputToWrite: number[] = output;
                switch (animationChannelTargetPath) {
                    case AnimationChannelTargetPath.TRANSLATION:
                        if (convertToRightHanded) {
                            Vector3.FromArrayToRef(output, 0, position);
                            ConvertToRightHandedPosition(position);
                            position.toArray(outputToWrite);
                        }
                        break;
                    case AnimationChannelTargetPath.ROTATION:
                        if (output.length === 4) {
                            Quaternion.FromArrayToRef(output, 0, rotationQuaternion);
                        } else {
                            outputToWrite = new Array(4); // Will need 4, not 3, for a quaternion
                            Vector3.FromArrayToRef(output, 0, eulerVec3);
                            Quaternion.FromEulerVectorToRef(eulerVec3, rotationQuaternion);
                        }

                        if (convertToRightHanded) {
                            if (animationData.samplerInterpolation === AnimationSamplerInterpolation.CUBICSPLINE) {
                                // ConvertToRightHandedRotation may negate a quaternion, but a spline needs its values and tangents to keep their signs.
                                rotationQuaternion.y *= -1;
                                rotationQuaternion.z *= -1;
                            } else {
                                ConvertToRightHandedRotation(rotationQuaternion);
                            }
                            if (isCamera) {
                                Rotate180Y(rotationQuaternion);
                            }
                        }

                        rotationQuaternion.toArray(outputToWrite);
                        break;
                }
                outputData.set(outputToWrite, index * elementCount);
            });

            // Create buffer view and accessor for keyed values.
            bufferView = bufferManager.createBufferView(outputData);
            accessor = bufferManager.createAccessor(bufferView, dataAccessorType, AccessorComponentType.FLOAT, animationData.outputs.length);
            accessors.push(accessor);
            dataAccessorIndex = accessors.length - 1;

            // create sampler
            animationSampler = {
                interpolation: animationData.samplerInterpolation,
                input: keyframeAccessorIndex,
                output: dataAccessorIndex,
            };
            glTFAnimation.samplers.push(animationSampler);

            // create channel
            animationChannel = {
                sampler: glTFAnimation.samplers.length - 1,
                target: {
                    node: nodeIndex,
                    path: animationChannelTargetPath,
                },
            };
            glTFAnimation.channels.push(animationChannel);
        }
    }

    /**
     * Create a baked animation
     * @param babylonTransformNode BabylonJS mesh
     * @param animation BabylonJS animation corresponding to the BabylonJS mesh
     * @param animationChannelTargetPath animation target channel
     * @param bakeContext the sampling interval and remaining sample budget for this export
     * @param inputs input key frames of the animation
     * @param outputs output key frame data of the animation
     * @param useQuaternion specifies if quaternions should be used
     * @param convertToRightHanded whether rotations will be converted before packing
     */
    private static _CreateBakedAnimation(
        babylonTransformNode: Node,
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        bakeContext: IAnimationBakeContext,
        inputs: number[],
        outputs: number[][],
        useQuaternion: boolean,
        convertToRightHanded: boolean
    ) {
        const fps = animation.framePerSecond;
        const frameStep = bakeContext.sampleInterval * fps;
        const keyFrames = animation.getKeys();
        const easingFunction = animation.getEasingFunction();
        const isVectorTrack = animationChannelTargetPath === AnimationChannelTargetPath.TRANSLATION || animationChannelTargetPath === AnimationChannelTargetPath.SCALE;
        const hasLinearInterpolation =
            animation.dataType === Animation.ANIMATIONTYPE_FLOAT
                ? animation.floatInterpolateFunction === Animation.prototype.floatInterpolateFunction
                : animation.dataType === Animation.ANIMATIONTYPE_VECTOR3 && animation.vector3InterpolateFunction === Animation.prototype.vector3InterpolateFunction;
        const hasSphericalInterpolation =
            animationChannelTargetPath === AnimationChannelTargetPath.ROTATION &&
            useQuaternion &&
            animation.dataType === Animation.ANIMATIONTYPE_QUATERNION &&
            animation.quaternionInterpolateFunction === Animation.prototype.quaternionInterpolateFunction;
        const isUnitQuaternion = (value: unknown): value is Quaternion => value instanceof Quaternion && Math.abs(value.lengthSquared() - 1) <= 1e-6;
        const isCamera = babylonTransformNode instanceof Camera;
        const getInteriorTime = (startTime: number, endTime: number) => {
            const time = Math.fround(startTime + (endTime - startTime) / 2);
            return time > startTime && time < endTime ? time : undefined;
        };
        const hasEasing = (index: number) =>
            index + 1 < keyFrames.length && keyFrames[index].interpolation !== AnimationKeyInterpolation.STEP && !!(keyFrames[index].easingFunction ?? easingFunction);
        const sharesPackedTime = (index: number, neighbor: number) =>
            keyFrames[neighbor] !== undefined && Math.fround(keyFrames[index].frame / fps) === Math.fround(keyFrames[neighbor].frame / fps);
        const needsStepHold = (index: number) => index + 1 < keyFrames.length && keyFrames[index].interpolation === AnimationKeyInterpolation.STEP;
        const getSparseSpan = (index: number): "endpoints" | "midpoint" | "checkEasedEnd" | undefined => {
            const startKey = keyFrames[index];
            const endKey = keyFrames[index + 1];
            if (
                !endKey ||
                startKey.interpolation === AnimationKeyInterpolation.STEP ||
                hasEasing(index) ||
                (startKey.outTangent !== undefined && endKey.inTangent !== undefined) ||
                typeof startKey.value === "function" ||
                typeof endKey.value === "function"
            ) {
                return undefined;
            }
            if (isVectorTrack && hasLinearInterpolation) {
                return "endpoints";
            }
            if (hasSphericalInterpolation && isUnitQuaternion(startKey.value) && isUnitQuaternion(endKey.value)) {
                const dot = Quaternion.Dot(startKey.value, endKey.value);
                // Near a half-turn, rounding or substituting an adjacent key can change the shortest arc.
                if (Math.abs(dot) <= 1e-6 && getInteriorTime(Math.fround(startKey.frame / fps), Math.fround(endKey.frame / fps)) !== undefined) {
                    if (sharesPackedTime(index, index - 1) || sharesPackedTime(index + 1, index + 2)) {
                        return "midpoint";
                    }
                    if (hasEasing(index + 1)) {
                        return "checkEasedEnd";
                    }
                    if (_GLTFAnimation._PackedQuaternionChangesArc(startKey.value, endKey.value, dot < 0, convertToRightHanded, isCamera)) {
                        return "midpoint";
                    }
                }
                return "endpoints";
            }
            return undefined;
        };
        const mayStartWithJump = (index: number) => index > 0 && hasEasing(index) && !needsStepHold(index - 1);
        const getSampleCount = (index: number, sparseSpan: ReturnType<typeof getSparseSpan>) => {
            if (sparseSpan !== undefined || needsStepHold(index)) {
                return sparseSpan === "midpoint" ? 2 : 1;
            }
            const startFrame = keyFrames[index].frame;
            return Math.max(1, Math.ceil(((keyFrames[index + 1]?.frame ?? startFrame) - startFrame) / frameStep));
        };

        // Check the known budget before evaluating any samples, including user-supplied easing.
        for (let i = 0; i < keyFrames.length; ++i) {
            _GLTFAnimation._ReserveSamples(bakeContext, getSampleCount(i, getSparseSpan(i)) + (needsStepHold(i) || mayStartWithJump(i) ? 1 : 0));
        }

        const quaternionCache = Quaternion.Identity();
        const state = { key: 0, repeatCount: 0, loopMode: animation.loopMode, useIndependentKeyLookup: true };
        const getPreJumpFrame = (index: number, value: number | Vector3 | Quaternion, previousTime: number): number | undefined => {
            const frame = keyFrames[index].frame;
            // Linear spans have a known endpoint. For other spans, probe just before the boundary.
            const exactLinearEndpoint = isVectorTrack && getSparseSpan(index - 1) === "endpoints";
            const leftFrame = frame - Math.max(Number.MIN_VALUE, Math.abs(frame) * Number.EPSILON);
            const leftValue: number | Vector3 | Quaternion = exactLinearEndpoint ? keyFrames[index].value : animation._interpolate(leftFrame, state);
            let startsWithJump = false;
            if (typeof value === "number" && typeof leftValue === "number") {
                startsWithJump = exactLinearEndpoint
                    ? Math.fround(value) !== Math.fround(leftValue)
                    : Math.abs(value - leftValue) > 1e-7 * Math.max(1, Math.abs(value), Math.abs(leftValue));
            } else if (value instanceof Quaternion && leftValue instanceof Quaternion) {
                startsWithJump = !value.isApprox(leftValue, 1e-7);
            } else if (value instanceof Vector3 && leftValue instanceof Vector3) {
                startsWithJump = exactLinearEndpoint
                    ? Math.fround(value.x) !== Math.fround(leftValue.x) || Math.fround(value.y) !== Math.fround(leftValue.y) || Math.fround(value.z) !== Math.fround(leftValue.z)
                    : !value.equalsWithEpsilon(leftValue, 1e-7);
            }
            return startsWithJump ? Math.min(previousTime * fps, leftFrame) : undefined;
        };
        const writeSample = (value: number | Vector3 | Quaternion, time: number) => {
            _GLTFAnimation._SetInterpolatedValue(babylonTransformNode, value, time, animation, animationChannelTargetPath, quaternionCache, inputs, outputs, useQuaternion);
        };

        let nextBoundary: Quaternion | undefined;
        for (let i = 0; i < keyFrames.length; ++i) {
            const startFrame = keyFrames[i].frame;
            const endFrame = keyFrames[i + 1]?.frame ?? startFrame;
            const startTime = Math.fround(startFrame / fps);
            const endTime = Math.fround(endFrame / fps);
            const boundary = nextBoundary;
            nextBoundary = undefined;
            let sparseSpan = getSparseSpan(i);
            let interiorTime = sparseSpan === "midpoint" ? getInteriorTime(startTime, endTime) : undefined;
            let preJump: { time: number; value: Quaternion } | undefined;
            if (sparseSpan === "checkEasedEnd") {
                const start: Quaternion = keyFrames[i].value;
                const end: Quaternion = keyFrames[i + 1].value;
                const emittedEnd: Quaternion = animation._interpolate(endFrame, state);
                // Reuse the evaluated boundary when writing the next span, even if a callback reuses its result.
                nextBoundary = emittedEnd.clone();
                const preJumpTime = _GLTFAnimation._PreviousFloat32(endTime);
                if (preJumpTime > startTime) {
                    const preJumpFrame = getPreJumpFrame(i + 1, nextBoundary, preJumpTime);
                    if (preJumpFrame !== undefined) {
                        const value: Quaternion = animation._interpolate(preJumpFrame, state);
                        preJump = { time: preJumpTime, value: value.clone() };
                    }
                }
                const incomingEnd = preJump?.value ?? nextBoundary;
                // Align the emitted endpoint with the authored endpoint before comparing arc signs.
                const sourceFlip = Quaternion.Dot(start, end) < 0;
                const endNegated = Quaternion.Dot(end, incomingEnd) < 0;
                if (_GLTFAnimation._PackedQuaternionChangesArc(start, incomingEnd, sourceFlip !== endNegated, convertToRightHanded, isCamera)) {
                    interiorTime = getInteriorTime(startTime, preJump?.time ?? endTime);
                    if (interiorTime !== undefined) {
                        _GLTFAnimation._ReserveSamples(bakeContext, 1);
                        sparseSpan = "midpoint";
                    }
                }
            }
            const sampleCount = getSampleCount(i, sparseSpan);
            for (let sample = 0; sample < sampleCount; ++sample) {
                const frame = sample === 0 ? startFrame : interiorTime !== undefined ? interiorTime * fps : startFrame + sample * frameStep;
                const time = sample > 0 && interiorTime !== undefined ? interiorTime : Tools.FloatRound(frame / fps);
                // Sample the exact end frame as the start of the next segment.
                if (sample > 0 && time >= endTime) {
                    break;
                }
                if (inputs.length && time <= inputs[inputs.length - 1]) {
                    continue;
                }
                let value: number | Vector3 | Quaternion = (sample === 0 ? boundary : undefined) ?? animation._interpolate(frame, state);
                if (sample === 0 && !boundary && mayStartWithJump(i)) {
                    const previousTime = _GLTFAnimation._PreviousFloat32(time);
                    if (previousTime > inputs[inputs.length - 1]) {
                        // Custom interpolators may reuse their result object.
                        if (typeof value !== "number") {
                            value = value.clone();
                        }
                        const preJumpFrame = getPreJumpFrame(i, value, previousTime);
                        if (preJumpFrame !== undefined) {
                            writeSample(animation._interpolate(preJumpFrame, state), previousTime);
                        }
                    }
                }
                writeSample(value, time);
            }
            if (preJump) {
                writeSample(preJump.value, preJump.time);
            }
            if (needsStepHold(i)) {
                // Hold until the last representable time before the jump in the LINEAR sampler.
                const holdTime = _GLTFAnimation._PreviousFloat32(endTime);
                if (holdTime > inputs[inputs.length - 1]) {
                    writeSample(animation._interpolate(startFrame, state), holdTime);
                }
            }
        }
    }

    private static _PackedQuaternionChangesArc(start: Quaternion, end: Quaternion, flip: boolean, convertToRightHanded: boolean, isCamera: boolean): boolean {
        const packedStart = Quaternion.Normalize(start);
        const packedEnd = Quaternion.Normalize(end);
        if (convertToRightHanded) {
            const convert = (source: Quaternion, packed: Quaternion) => {
                ConvertToRightHandedRotation(packed);
                // Handedness conversion may negate the reflected quaternion to choose a canonical sign.
                const negated = source.x * packed.x - source.y * packed.y - source.z * packed.z + source.w * packed.w < 0;
                if (isCamera) {
                    Rotate180Y(packed);
                }
                return negated;
            };
            const startNegated = convert(start, packedStart);
            const endNegated = convert(end, packedEnd);
            if (startNegated !== endNegated) {
                flip = !flip;
            }
        }
        const packedDot =
            Math.fround(packedStart.x) * Math.fround(packedEnd.x) +
            Math.fround(packedStart.y) * Math.fround(packedEnd.y) +
            Math.fround(packedStart.z) * Math.fround(packedEnd.z) +
            Math.fround(packedStart.w) * Math.fround(packedEnd.w);
        return flip !== packedDot < 0;
    }

    private static _ReserveSamples(bakeContext: IAnimationBakeContext, count: number): void {
        bakeContext.remainingSamples -= count;
        if (!(bakeContext.remainingSamples >= 0)) {
            throw new RangeError("glTF animation baking exceeded the export sample budget. Increase animationSampleRate or use shouldExportAnimation to export fewer tracks.");
        }
    }

    private static _PreviousFloat32(value: number): number {
        const float = new Float32Array([value]);
        const bits = new Uint32Array(float.buffer);
        bits[0] = value === 0 ? 0x80000001 : bits[0] + (value > 0 ? -1 : 1);
        return float[0];
    }

    private static _ConvertFactorToVector3OrQuaternion(
        factor: number,
        babylonTransformNode: Node,
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        useQuaternion: boolean
    ): Vector3 | Quaternion {
        const basePositionRotationOrScale = _GLTFAnimation._GetBasePositionRotationOrScale(babylonTransformNode, animationChannelTargetPath, useQuaternion);
        // handles single component x, y, z or w component animation by using a base property and animating over a component.
        const property = animation.targetProperty.split(".");
        const componentName = property ? property[1] : ""; // x, y, z, or w component
        const value = useQuaternion ? Quaternion.FromArray(basePositionRotationOrScale) : Vector3.FromArray(basePositionRotationOrScale);

        switch (componentName) {
            case "x":
            case "y":
            case "z": {
                value[componentName] = factor;
                break;
            }
            case "w": {
                (value as Quaternion).w = factor;
                break;
            }
            default: {
                Tools.Error(`glTFAnimation: Unsupported component name "${componentName}"!`);
            }
        }

        return value;
    }

    private static _SetInterpolatedValue(
        babylonTransformNode: Node,
        value: number | Vector3 | Quaternion,
        time: number,
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        quaternionCache: Quaternion,
        inputs: number[],
        outputs: number[][],
        useQuaternion: boolean
    ) {
        let cacheValue: Vector3 | Quaternion | number;
        inputs.push(time);

        if (animationChannelTargetPath === AnimationChannelTargetPath.WEIGHTS) {
            outputs.push([value as number]);
            return;
        }

        if (animation.dataType === Animation.ANIMATIONTYPE_FLOAT) {
            value = this._ConvertFactorToVector3OrQuaternion(value as number, babylonTransformNode, animation, animationChannelTargetPath, useQuaternion);
        }

        if (animationChannelTargetPath === AnimationChannelTargetPath.ROTATION) {
            if (useQuaternion) {
                quaternionCache.copyFrom(value as Quaternion).normalize();
            } else {
                cacheValue = value as Vector3;
                Quaternion.RotationYawPitchRollToRef(cacheValue.y, cacheValue.x, cacheValue.z, quaternionCache);
            }
            outputs.push(quaternionCache.asArray());
        } else {
            // scaling and position animation
            cacheValue = value as Vector3;
            outputs.push(cacheValue.asArray());
        }
    }

    /**
     * Creates linear animation from the animation key frames
     * @param babylonTransformNode BabylonJS mesh
     * @param animation BabylonJS animation
     * @param animationChannelTargetPath The target animation channel
     * @param inputs Array to store the key frame times
     * @param outputs Array to store the key frame data
     * @param useQuaternion Specifies if quaternions are used in the animation
     */
    private static _CreateLinearOrStepAnimation(
        babylonTransformNode: Node,
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        inputs: number[],
        outputs: number[][],
        useQuaternion: boolean
    ) {
        for (const keyFrame of animation.getKeys()) {
            inputs.push(keyFrame.frame / animation.framePerSecond); // keyframes in seconds.
            _GLTFAnimation._AddKeyframeValue(keyFrame, animation, outputs, animationChannelTargetPath, babylonTransformNode, useQuaternion);
        }
    }

    /**
     * Creates cubic spline animation from the animation key frames
     * @param babylonTransformNode BabylonJS mesh
     * @param animation BabylonJS animation
     * @param animationChannelTargetPath The target animation channel
     * @param inputs Array to store the key frame times
     * @param outputs Array to store the key frame data
     * @param useQuaternion Specifies if quaternions are used in the animation
     * @param morphAnimationChannels The number of consecutive keys that hold the weights of one keyframe
     */
    private static _CreateCubicSplineAnimation(
        babylonTransformNode: Node,
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        inputs: number[],
        outputs: number[][],
        useQuaternion: boolean,
        morphAnimationChannels: number
    ) {
        const keyFrames = animation.getKeys();
        for (let i = 0; i < keyFrames.length; i += morphAnimationChannels) {
            // glTF stores the in-tangents of all the weights of a keyframe, then their values, then their out-tangents.
            const keyframe = keyFrames.slice(i, i + morphAnimationChannels);
            for (const key of keyframe) {
                inputs.push(key.frame / animation.framePerSecond); // keyframes in seconds.
                _GLTFAnimation._AddSplineTangent(_TangentType.INTANGENT, animation, outputs, animationChannelTargetPath, key);
            }
            for (const key of keyframe) {
                _GLTFAnimation._AddKeyframeValue(key, animation, outputs, animationChannelTargetPath, babylonTransformNode, useQuaternion);
            }
            for (const key of keyframe) {
                _GLTFAnimation._AddSplineTangent(_TangentType.OUTTANGENT, animation, outputs, animationChannelTargetPath, key);
            }
        }
    }

    private static _GetBasePositionRotationOrScale(babylonTransformNode: Node, animationChannelTargetPath: AnimationChannelTargetPath, useQuaternion: boolean) {
        let basePositionRotationOrScale: number[];
        if (animationChannelTargetPath === AnimationChannelTargetPath.ROTATION) {
            if (useQuaternion) {
                const q = (babylonTransformNode as TransformNode).rotationQuaternion;
                basePositionRotationOrScale = (q ?? Quaternion.Identity()).asArray();
            } else {
                const r: Vector3 = (babylonTransformNode as TransformNode).rotation;
                basePositionRotationOrScale = (r ?? Vector3.Zero()).asArray();
            }
        } else if (animationChannelTargetPath === AnimationChannelTargetPath.TRANSLATION) {
            const p: Vector3 = (babylonTransformNode as TransformNode).position;
            basePositionRotationOrScale = (p ?? Vector3.Zero()).asArray();
        } else {
            // scale
            const s: Vector3 = (babylonTransformNode as TransformNode).scaling;
            basePositionRotationOrScale = (s ?? Vector3.One()).asArray();
        }
        return basePositionRotationOrScale;
    }

    /**
     * Adds a key frame value
     * @param keyFrame
     * @param animation
     * @param outputs
     * @param animationChannelTargetPath
     * @param babylonTransformNode
     * @param useQuaternion
     */
    private static _AddKeyframeValue(
        keyFrame: IAnimationKey,
        animation: Animation,
        outputs: number[][],
        animationChannelTargetPath: AnimationChannelTargetPath,
        babylonTransformNode: Node,
        useQuaternion: boolean
    ) {
        let newPositionRotationOrScale: Nullable<Vector3 | Quaternion | number>;
        const animationType = animation.dataType;
        if (animationType === Animation.ANIMATIONTYPE_VECTOR3) {
            let value = keyFrame.value.asArray();
            if (animationChannelTargetPath === AnimationChannelTargetPath.ROTATION) {
                const array = Vector3.FromArray(value);
                const rotationQuaternion = Quaternion.RotationYawPitchRoll(array.y, array.x, array.z);
                value = rotationQuaternion.asArray();
            }
            outputs.push(value); // scale  vector.
        } else if (animationType === Animation.ANIMATIONTYPE_FLOAT) {
            if (animationChannelTargetPath === AnimationChannelTargetPath.WEIGHTS) {
                outputs.push([keyFrame.value]);
            } else {
                // handles single component x, y, z or w component animation by using a base property and animating over a component.
                newPositionRotationOrScale = this._ConvertFactorToVector3OrQuaternion(
                    keyFrame.value as number,
                    babylonTransformNode,
                    animation,
                    animationChannelTargetPath,
                    useQuaternion
                );
                outputs.push(newPositionRotationOrScale.asArray());
            }
        } else if (animationType === Animation.ANIMATIONTYPE_QUATERNION) {
            outputs.push((keyFrame.value as Quaternion).normalize().asArray());
        } else {
            Tools.Error("glTFAnimation: Unsupported key frame values for animation!");
        }
    }

    /**
     * Gets the interpolation between a key and the next one, with the same rules as when the animation is played
     * @param startKey The key
     * @param endKey The next key
     * @returns The interpolation
     */
    private static _GetSegmentInterpolation(startKey: IAnimationKey, endKey: IAnimationKey): AnimationSamplerInterpolation {
        if (startKey.interpolation === AnimationKeyInterpolation.STEP) {
            return AnimationSamplerInterpolation.STEP;
        }
        return startKey.outTangent !== undefined && endKey.inTangent !== undefined ? AnimationSamplerInterpolation.CUBICSPLINE : AnimationSamplerInterpolation.LINEAR;
    }

    /**
     * @internal
     * Determine the interpolation based on the key frames
     * @param animation
     * @param animationChannelTargetPath
     * @param useQuaternion
     * @param morphAnimationChannels The number of consecutive keys that hold the weights of one keyframe
     */
    private static _DeduceInterpolation(
        animation: Animation,
        animationChannelTargetPath: AnimationChannelTargetPath,
        useQuaternion: boolean,
        morphAnimationChannels: number
    ): { interpolationType: AnimationSamplerInterpolation; shouldBakeAnimation: boolean } {
        // glTF only interpolates between whole quaternions, not between Euler angles or single components of a quaternion.
        if (animationChannelTargetPath === AnimationChannelTargetPath.ROTATION && (!useQuaternion || animation.dataType === Animation.ANIMATIONTYPE_FLOAT)) {
            return { interpolationType: AnimationSamplerInterpolation.LINEAR, shouldBakeAnimation: true };
        }

        const keyFrames = animation.getKeys();
        let interpolationType: AnimationSamplerInterpolation | undefined;
        for (let i = morphAnimationChannels; i < keyFrames.length; ++i) {
            const segmentInterpolation = _GLTFAnimation._GetSegmentInterpolation(keyFrames[i - morphAnimationChannels], keyFrames[i]);
            interpolationType ??= segmentInterpolation;
            if (interpolationType !== segmentInterpolation) {
                return { interpolationType: AnimationSamplerInterpolation.LINEAR, shouldBakeAnimation: true };
            }
        }
        return { interpolationType: interpolationType ?? AnimationSamplerInterpolation.LINEAR, shouldBakeAnimation: false };
    }

    /**
     * Adds an input tangent or output tangent to the output data
     * If an input tangent or output tangent is missing, it uses the zero vector or zero quaternion
     * @param tangentType Specifies which type of tangent to handle (inTangent or outTangent)
     * @param animation The animation the key frame belongs to
     * @param outputs The animation data by keyframe
     * @param animationChannelTargetPath The target animation channel
     * @param keyFrame The key frame with the animation data
     */
    private static _AddSplineTangent(
        tangentType: _TangentType,
        animation: Animation,
        outputs: number[][],
        animationChannelTargetPath: AnimationChannelTargetPath,
        keyFrame: IAnimationKey
    ) {
        const tangentValue: Vector3 | Quaternion | number | undefined = tangentType === _TangentType.INTANGENT ? keyFrame.inTangent : keyFrame.outTangent;
        let tangent: number[];
        if (animationChannelTargetPath === AnimationChannelTargetPath.WEIGHTS) {
            tangent = [(tangentValue as number | undefined) ?? 0];
        } else if (tangentValue === undefined || typeof tangentValue === "number") {
            // The animation of a single component keeps the other components constant.
            const component = animation.targetProperty.split(".")[1];
            const components = animationChannelTargetPath === AnimationChannelTargetPath.ROTATION ? ["x", "y", "z", "w"] : ["x", "y", "z"];
            tangent = components.map((name) => (name === component ? (tangentValue ?? 0) : 0));
        } else {
            tangent = tangentValue.asArray();
        }

        // Babylon tangents are per frame, glTF tangents are per second.
        outputs.push(tangent.map((value) => value * animation.framePerSecond));
    }

    /**
     * Get the minimum and maximum key frames' frame values
     * @param keyFrames animation key frames
     * @returns the minimum and maximum key frame value
     */
    private static _CalculateMinMaxKeyFrames(keyFrames: IAnimationKey[]): { min: number; max: number } {
        let min: number = Infinity;
        let max: number = -Infinity;
        keyFrames.forEach(function (keyFrame) {
            min = Math.min(min, keyFrame.frame);
            max = Math.max(max, keyFrame.frame);
        });

        return { min: min, max: max };
    }
}
