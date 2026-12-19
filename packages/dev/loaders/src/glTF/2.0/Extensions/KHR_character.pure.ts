/* eslint-disable @typescript-eslint/naming-convention */
import { type Nullable } from "core/types";
import { Logger } from "core/Misc/logger";
import { Tools } from "core/Misc/tools.pure";
import { Quaternion, Vector2, Vector3 } from "core/Maths/math.vector.pure";
import { type TransformNode } from "core/Meshes/transformNode";
import { type AnimationGroup } from "core/Animations/animationGroup";
import { type Observer } from "core/Misc/observable";
import { type IGLTFLoaderExtension } from "../glTFLoaderExtension";
import { type GLTFLoader, ArrayItem } from "../glTFLoader.pure";
import { type IAccessor, type IAnimation, type INode } from "../glTFLoaderInterfaces";
import { registerGLTFExtension, unregisterGLTFExtension } from "../glTFLoaderExtensionRegistry";
import { GetPathToObjectConverter } from "./objectModelMapping";
import {
    type ICharacterExpressionContribution,
    type ICharacterExpressionMappingEntry,
    type ICharacterExpressionSuppression,
    type ICharacterSamplerData,
    AggregateCharacterExpressionAdditive,
    Clamp01,
    ComposeCharacterExpressionRotation,
    ComputeCharacterExpressionDuration,
    ComputeCharacterExpressionMapping,
    ComputeCharacterExpressionSuppression,
    SampleCharacterSampler,
    ValidateCharacterSamplerInput,
} from "./characterExpressionEvaluator";
import { CharacterAssetData } from "./characterAssetData";

export * from "./characterAssetData";

/** Extensions that carry data only; the loader exposes their JSON in metadata. */
const DATA_EXTENSIONS = [
    "KHR_character",
    "KHR_character_reference_pose",
    "KHR_character_skeleton_mapping",
    "KHR_node_visibility_hint",
    "KHR_mesh_primitive_visibility_hint",
    "KHR_node_camera_hint",
    "KHR_node_lookat_target",
] as const;

/** Derived expression extensions; the expression controller evaluates them. */
const DERIVED_EXTENSIONS = [
    "KHR_character_expression_morphtarget",
    "KHR_character_expression_joint",
    "KHR_character_expression_texture_transform",
    "KHR_character_expression_suppression",
    "KHR_character_expression_mapping",
] as const;

const EXPRESSION = "KHR_character_expression";
const MORPHTARGET = "KHR_character_expression_morphtarget";
const JOINT = "KHR_character_expression_joint";
const TEXTURE_TRANSFORM = "KHR_character_expression_texture_transform";
const SUPPRESSION = "KHR_character_expression_suppression";
const MAPPING = "KHR_character_expression_mapping";

/** How a concrete property composes when several records cover it. */
type CompositionKind = "additive" | "rotation" | "scale";

interface IResolvedProperty {
    /** Concrete JSON pointer of the property, used to detect overlaps. */
    key: string;
    kind: CompositionKind;
    componentCount: number;
    base: number[];
    apply: (value: number[]) => void;
}

interface IResolvedTarget {
    property: IResolvedProperty;
    /** For a single-element target, the component of the property it covers. */
    element?: number;
}

interface IResponseRecord {
    property: IResolvedProperty;
    element?: number;
    sampler: ICharacterSamplerData;
    neutral: number[];
}

interface IExpressionEntry {
    name: string;
    animation: number;
    duration: number;
    records: IResponseRecord[];
}

function _GetGltfMetadata(node: TransformNode): any {
    const metadata = (node._internalMetadata = node._internalMetadata || {});
    return (metadata.gltf = metadata.gltf || {});
}

/**
 * Loader extension for glTF extensions of the Khronos avatar (KHR_character) family that carry data only.
 * The data is exposed through {@link CharacterAssetData.Get} on the root node. The authored JSON is also exposed in `_internalMetadata.gltf[name]` on the Babylon.js object that corresponds
 * to the glTF object it is attached to: the root node for top-level objects, the transform node for nodes,
 * the primitive mesh for mesh primitives, and the animation group for animations.
 * [Specification](https://github.com/KhronosGroup/glTF/pull/2512)
 * @experimental
 */
export class KHR_character_data implements IGLTFLoaderExtension {
    /** Defines whether this extension is enabled. */
    public enabled: boolean;

    /** Defines a number that determines the order the extensions are applied. */
    public order = 200;

    private _loader: GLTFLoader;

    /**
     * @internal
     */
    constructor(
        loader: GLTFLoader,
        /** The name of this extension. */
        public readonly name: string
    ) {
        this._loader = loader;
        this.enabled = loader.isExtensionUsed(name);
    }

    /** @internal */
    public dispose(): void {
        (this._loader as any) = null;
    }

    /** @internal */
    public onReady(): void {
        const gltf = this._loader.gltf;
        const root = this._loader.rootBabylonMesh;
        const topLevel = gltf.extensions?.[this.name];
        if (topLevel !== undefined && root) {
            _GetGltfMetadata(root)[this.name] = topLevel;
        }
        if (root) {
            CharacterAssetData._GetOrCreate(root)._load(this.name, gltf);
        }
        for (const node of gltf.nodes ?? []) {
            const data = node.extensions?.[this.name];
            if (data !== undefined && node._babylonTransformNode) {
                _GetGltfMetadata(node._babylonTransformNode)[this.name] = data;
            }
            if (node.mesh !== undefined && node._primitiveBabylonMeshes) {
                const mesh = gltf.meshes?.[node.mesh];
                mesh?.primitives.forEach((primitive, index) => {
                    const primitiveData = primitive.extensions?.[this.name];
                    const babylonMesh = node._primitiveBabylonMeshes![index];
                    if (primitiveData !== undefined && babylonMesh) {
                        _GetGltfMetadata(babylonMesh)[this.name] = primitiveData;
                    }
                });
            }
        }
        for (const animation of gltf.animations ?? []) {
            const data = animation.extensions?.[this.name];
            const group = animation._babylonAnimationGroup;
            if (data !== undefined && group) {
                const metadata = ((group as any)._internalMetadata = (group as any)._internalMetadata || {});
                (metadata.gltf = metadata.gltf || {})[this.name] = data;
            }
        }
    }
}

/**
 * Evaluates KHR_character_expression and its derived extensions on a loaded asset.
 * Hosts set drivers (directly or through a mapping set), then call {@link update}.
 * @experimental
 */
export class CharacterExpressionController {
    private readonly _drivers: number[];
    private _applied = new Set<IResolvedProperty>();

    /** @internal */
    constructor(
        private readonly _entries: IExpressionEntry[],
        private readonly _suppressions: Nullable<ICharacterExpressionSuppression[]>,
        private readonly _mappingSets: Nullable<{ [setId: string]: { [inputKey: string]: ICharacterExpressionMappingEntry[] } }>
    ) {
        this._drivers = new Array<number>(_entries.length).fill(0);
    }

    /** Names of the expression entries, in index order. */
    public get expressionNames(): string[] {
        return this._entries.map((entry) => entry.name);
    }

    /** Durations T of the expression entries, in index order. */
    public get durations(): number[] {
        return this._entries.map((entry) => entry.duration);
    }

    /** Identifiers of the mapping sets authored with KHR_character_expression_mapping. */
    public get mappingSetIds(): string[] {
        return this._mappingSets ? Object.keys(this._mappingSets) : [];
    }

    /** The current native driver vector u. */
    public get drivers(): readonly number[] {
        return this._drivers;
    }

    /**
     * Sets the native driver of one expression entry.
     * @param nameOrIndex the entry's name or index; a name selects the first entry with that name
     * @param value the driver value; it must be finite and is clamped to [0, 1] when evaluated
     */
    public setDriver(nameOrIndex: string | number, value: number): void {
        const index = typeof nameOrIndex === "number" ? nameOrIndex : this._entries.findIndex((entry) => entry.name === nameOrIndex);
        if (index < 0 || index >= this._entries.length) {
            throw new Error(`Unknown expression ${nameOrIndex}`);
        }
        if (!Number.isFinite(value)) {
            throw new Error(`Driver for expression ${nameOrIndex} must be finite`);
        }
        this._drivers[index] = value;
    }

    /**
     * Replaces the native driver vector with the drivers mapped from one mapping set.
     * @param setId the mapping-set identifier, compared exactly
     * @param inputs input values keyed by input key; missing keys are 0
     * @returns the mapped drivers
     */
    public setMappingInputs(setId: string, inputs: { [inputKey: string]: number }): number[] {
        const mappingSet = this._mappingSets?.[setId];
        if (!mappingSet) {
            throw new Error(`Unknown mapping set ${setId}`);
        }
        const mapped = ComputeCharacterExpressionMapping(mappingSet, inputs, this._entries.length);
        mapped.forEach((value, index) => (this._drivers[index] = value));
        return mapped;
    }

    /**
     * Computes the effective driver vector v from the current drivers.
     * @returns v
     */
    public computeEffectiveDrivers(): number[] {
        return this._suppressions ? ComputeCharacterExpressionSuppression(this._drivers, this._suppressions) : this._drivers.map(Clamp01);
    }

    /**
     * Evaluates every expression entry and applies the aggregate responses to the scene.
     * Properties that no entry drives any more are restored to their authored initial values.
     */
    public update(): void {
        const effective = this.computeEffectiveDrivers();
        const contributions = new Map<IResolvedProperty, ICharacterExpressionContribution[]>();
        this._entries.forEach((entry, index) => {
            const v = effective[index];
            if (!(v > 0)) {
                return;
            }
            const t = v * entry.duration;
            for (const record of entry.records) {
                const property = record.property;
                let list = contributions.get(property);
                if (!list) {
                    list = [];
                    contributions.set(property, list);
                }
                if (record.element === undefined) {
                    list.push({ sample: SampleCharacterSampler(record.sampler, property.componentCount, t, property.kind === "rotation"), neutral: record.neutral });
                } else {
                    // An element record contributes only to its own component of the canonical property.
                    const sample = new Array<number>(property.componentCount).fill(0);
                    const neutral = new Array<number>(property.componentCount).fill(0);
                    sample[record.element] = SampleCharacterSampler(record.sampler, 1, t, false)[0];
                    neutral[record.element] = record.neutral[0];
                    list.push({ sample, neutral });
                }
            }
        });

        for (const property of this._applied) {
            if (!contributions.has(property)) {
                property.apply(property.base);
            }
        }
        this._applied = new Set(contributions.keys());

        for (const [property, list] of contributions) {
            const value = property.kind === "rotation" ? ComposeCharacterExpressionRotation(property.base, list) : AggregateCharacterExpressionAdditive(property.base, list);
            property.apply(value);
        }
    }
}

/**
 * Loader extension for KHR_character_expression. It builds a {@link CharacterExpressionController}
 * that evaluates the morph-target, joint, and texture-transform derived expression extensions,
 * applying suppression and mapping when present.
 * [Specification](https://github.com/KhronosGroup/glTF/pull/2512)
 * @experimental
 */
export class KHR_character_expression implements IGLTFLoaderExtension {
    /** The name of this extension. */
    public readonly name = EXPRESSION;

    /** Defines whether this extension is enabled. */
    public enabled: boolean;

    /** Defines a number that determines the order the extensions are applied. */
    public order = 200;

    private _loader: GLTFLoader;

    /**
     * @internal
     */
    constructor(loader: GLTFLoader) {
        this._loader = loader;
        this.enabled = loader.isExtensionUsed(EXPRESSION);
    }

    /** @internal */
    public dispose(): void {
        (this._loader as any) = null;
    }

    /**
     * Gets the expression controller created for a loaded asset.
     * @param rootNode the glTF root node
     * @returns the controller, or null when the asset has no evaluable expressions
     */
    public static GetController(rootNode: Nullable<TransformNode>): Nullable<CharacterExpressionController> {
        return rootNode?._internalMetadata?.gltf?.[EXPRESSION]?.controller ?? null;
    }

    /** @internal */
    public async onReady(): Promise<void> {
        const gltf = this._loader.gltf;
        const root = this._loader.rootBabylonMesh;
        const extension = gltf.extensions?.[EXPRESSION] as { expressions?: Array<{ name: string; animation: number; extensions?: any }> } | undefined;
        if (!root || !extension?.expressions) {
            return;
        }

        const converter = GetPathToObjectConverter(gltf);
        const resolved = new Map<string, IResolvedProperty>();
        const entryPromises: Array<Promise<Nullable<IExpressionEntry>>> = [];
        const suppressions: ICharacterExpressionSuppression[] = [];
        let hasSuppression = false;
        const referencedGroups = new Set<AnimationGroup>();

        for (let index = 0; index < extension.expressions.length; index++) {
            const expression = extension.expressions[index];
            const context = `/extensions/${EXPRESSION}/expressions/${index}`;
            const animation = ArrayItem.Get(`${context}/animation`, gltf.animations, expression.animation);
            if (animation._babylonAnimationGroup) {
                referencedGroups.add(animation._babylonAnimationGroup);
            }

            const suppressionExtension = this._loader.isExtensionUsed(SUPPRESSION) ? expression.extensions?.[SUPPRESSION] : undefined;
            if (suppressionExtension) {
                hasSuppression = true;
                for (const suppression of suppressionExtension.suppressions as ICharacterExpressionSuppression[]) {
                    suppressions.push({ ...suppression, source: index });
                }
            }

            entryPromises.push(this._loadEntryAsync(context, expression, animation, converter, resolved));
        }
        const loadedEntries = await Promise.all(entryPromises);
        const entries = loadedEntries.map(
            (entry, index) => entry ?? { name: extension.expressions![index].name, animation: extension.expressions![index].animation, duration: 0, records: [] }
        );

        const mapping = this._loader.isExtensionUsed(MAPPING) ? gltf.extensions?.[MAPPING] : undefined;
        const controller = new CharacterExpressionController(entries, hasSuppression ? suppressions : null, mapping?.expressionSetMappings ?? null);
        _GetGltfMetadata(root)[EXPRESSION] = { expressions: extension.expressions, controller };

        this._preventAutoPlay(referencedGroups);

        const options = this._loader.parent.extensionOptions[EXPRESSION] as { onLoaded?: (controller: CharacterExpressionController) => void } | undefined;
        options?.onLoaded?.(controller);
    }

    /**
     * The loader starts animations right after onReady. An animation that only defines an expression
     * response would play as an ordinary clip, so stop the expression animations from auto-starting.
     * The specification permits but does not require this.
     * @param groups the animation groups referenced by expression entries
     */
    private _preventAutoPlay(groups: Set<AnimationGroup>): void {
        const observers: Array<{ group: AnimationGroup; observer: Nullable<Observer<AnimationGroup>> }> = [];
        for (const group of groups) {
            observers.push({ group, observer: group.onAnimationGroupPlayObservable.add(() => group.stop()) });
        }
        Tools.SetImmediate(() => {
            for (const { group, observer } of observers) {
                group.onAnimationGroupPlayObservable.remove(observer);
            }
        });
    }

    private async _loadEntryAsync(
        context: string,
        expression: { name: string; animation: number; extensions?: any },
        animation: IAnimation,
        converter: ReturnType<typeof GetPathToObjectConverter>,
        resolved: Map<string, IResolvedProperty>
    ): Promise<Nullable<IExpressionEntry>> {
        const gltf = this._loader.gltf;

        // Load every channel's sampler: all channels contribute to T, listed or not.
        const samplerIndices = Array.from(new Set(animation.channels.map((channel) => channel.sampler)));
        const loadedSamplers = await Promise.all(
            samplerIndices.map(async (samplerIndex) => {
                const sampler = ArrayItem.Get(`/animations/${animation.index}/samplers`, animation.samplers, samplerIndex);
                const inputAccessor = ArrayItem.Get(`/animations/${animation.index}/samplers/${samplerIndex}/input`, gltf.accessors, sampler.input) as IAccessor;
                const outputAccessor = ArrayItem.Get(`/animations/${animation.index}/samplers/${samplerIndex}/output`, gltf.accessors, sampler.output) as IAccessor;
                const [input, output] = await Promise.all([
                    this._loader._loadFloatAccessorAsync(`/accessors/${inputAccessor.index}`, inputAccessor),
                    this._loader._loadFloatAccessorAsync(`/accessors/${outputAccessor.index}`, outputAccessor),
                ]);
                return { samplerIndex, data: { input, output, interpolation: (sampler.interpolation ?? "LINEAR") as ICharacterSamplerData["interpolation"] } };
            })
        );
        const samplerData = new Map<number, ICharacterSamplerData>();
        for (const { samplerIndex, data } of loadedSamplers) {
            const error = ValidateCharacterSamplerInput(data.input);
            if (error) {
                Logger.Warn(`${context}: animation ${animation.index} sampler ${samplerIndex}: ${error}; the expression is skipped`);
                return null;
            }
            samplerData.set(samplerIndex, data);
        }
        const duration = ComputeCharacterExpressionDuration(Array.from(samplerData.values()).map((data) => data.input));

        // Collect the channels each supported derived extension lists.
        const listed = new Map<number, string>();
        for (const derived of [MORPHTARGET, JOINT, TEXTURE_TRANSFORM]) {
            const derivedExtension = this._loader.isExtensionUsed(derived) ? expression.extensions?.[derived] : undefined;
            for (const channelIndex of (derivedExtension?.channels as number[] | undefined) ?? []) {
                const previous = listed.get(channelIndex);
                if (previous !== undefined) {
                    Logger.Warn(`${context}: channel ${channelIndex} is listed by both ${previous} and ${derived}; the second listing is ignored`);
                    continue;
                }
                listed.set(channelIndex, derived);
            }
        }

        const records: IResponseRecord[] = [];
        const targetsInAnimation = new Set<string>();
        for (const [channelIndex, derived] of listed) {
            const channel = animation.channels[channelIndex];
            if (!channel) {
                Logger.Warn(`${context}/extensions/${derived}: channel ${channelIndex} does not exist`);
                continue;
            }
            const pointer = this._getChannelPointer(channel);
            if (!pointer) {
                continue;
            }
            const target = this._resolveProperty(`${context}/extensions/${derived}`, derived, pointer, converter, resolved);
            if (!target) {
                continue;
            }
            const { property, element } = target;
            // A whole-property target overlaps every element target of the same property.
            const overlaps =
                element === undefined
                    ? Array.from(targetsInAnimation).some((key) => key === property.key || key.startsWith(`${property.key}/`))
                    : targetsInAnimation.has(property.key) || targetsInAnimation.has(`${property.key}/${element}`);
            if (overlaps) {
                Logger.Warn(`${context}: channel ${channelIndex} overlaps another target of ${property.key} in animation ${animation.index}`);
                continue;
            }
            targetsInAnimation.add(element === undefined ? property.key : `${property.key}/${element}`);
            const componentCount = element === undefined ? property.componentCount : 1;
            const sampler = samplerData.get(channel.sampler)!;
            const expected = sampler.input.length * componentCount * (sampler.interpolation === "CUBICSPLINE" ? 3 : 1);
            if (sampler.output.length !== expected) {
                Logger.Warn(`${context}: channel ${channelIndex} output has ${sampler.output.length} values; ${expected} expected for ${pointer}`);
                continue;
            }
            records.push({ property, element, sampler, neutral: SampleCharacterSampler(sampler, componentCount, 0, property.kind === "rotation") });
        }

        return { name: expression.name, animation: expression.animation, duration, records };
    }

    private _getChannelPointer(channel: IAnimation["channels"][number]): Nullable<string> {
        const target = channel.target as any;
        if (target.path === "pointer") {
            return target.extensions?.KHR_animation_pointer?.pointer ?? null;
        }
        if (target.node === undefined) {
            return null;
        }
        return `/nodes/${target.node}/${target.path}`;
    }

    private _resolveProperty(
        context: string,
        derived: string,
        pointer: string,
        converter: ReturnType<typeof GetPathToObjectConverter>,
        resolved: Map<string, IResolvedProperty>
    ): Nullable<IResolvedTarget> {
        const gltf = this._loader.gltf;
        let property: Nullable<IResolvedProperty>;

        const nodeMatch = /^\/nodes\/(\d+)\/(translation|rotation|scale|weights)(?:\/(\d+))?$/.exec(pointer);
        const textureMatch = /^(.*)\/extensions\/KHR_texture_transform\/(offset|scale|rotation)$/.exec(pointer);

        if (nodeMatch && derived !== TEXTURE_TRANSFORM) {
            const node = ArrayItem.TryGet(gltf.nodes, +nodeMatch[1]) as Nullable<INode>;
            const path = nodeMatch[2];
            if (!node) {
                Logger.Warn(`${context}: ${pointer} does not resolve`);
                return null;
            }
            if (path === "weights") {
                if (derived !== MORPHTARGET) {
                    Logger.Warn(`${context}: ${pointer} is not a node transform`);
                    return null;
                }
                // Whole-array and element targets share one canonical N-element property.
                const key = `/nodes/${node.index}/weights`;
                property = resolved.get(key) ?? this._resolveWeights(context, key, node, converter);
                if (!property) {
                    return null;
                }
                resolved.set(key, property);
                if (nodeMatch[3] === undefined) {
                    return { property };
                }
                const element = +nodeMatch[3];
                if (element >= property.componentCount) {
                    Logger.Warn(`${context}: ${pointer} is out of range`);
                    return null;
                }
                return { property, element };
            }
            if (nodeMatch[3] !== undefined || derived !== JOINT) {
                Logger.Warn(`${context}: ${pointer} is not a valid ${derived} target`);
                return null;
            }
            if (node.matrix) {
                Logger.Warn(`${context}: node ${node.index} defines matrix and cannot be a joint expression target`);
                return null;
            }
            property = resolved.get(pointer) ?? this._resolveTransform(pointer, node, path as "translation" | "rotation" | "scale", converter);
        } else if (textureMatch && derived === TEXTURE_TRANSFORM) {
            property = resolved.get(pointer) ?? this._resolveTextureTransform(context, pointer, textureMatch[1], textureMatch[2] as "offset" | "scale" | "rotation", converter);
        } else {
            Logger.Warn(`${context}: ${pointer} is not a valid ${derived} target`);
            return null;
        }

        if (!property) {
            return null;
        }
        resolved.set(pointer, property);
        return { property };
    }

    private _resolveTransform(
        pointer: string,
        node: INode,
        path: "translation" | "rotation" | "scale",
        converter: ReturnType<typeof GetPathToObjectConverter>
    ): Nullable<IResolvedProperty> {
        const { object, info } = converter.convert(pointer);
        if (path === "rotation") {
            return {
                key: pointer,
                kind: "rotation",
                componentCount: 4,
                base: node.rotation ? [...node.rotation] : [0, 0, 0, 1],
                apply: (value) => info.set!(Quaternion.FromArray(value), object),
            };
        }
        const base = path === "translation" ? (node.translation ?? [0, 0, 0]) : (node.scale ?? [1, 1, 1]);
        return {
            key: pointer,
            kind: path === "scale" ? "scale" : "additive",
            componentCount: 3,
            base: [...base],
            apply: (value) => info.set!(Vector3.FromArray(value), object),
        };
    }

    private _resolveWeights(context: string, key: string, node: INode, converter: ReturnType<typeof GetPathToObjectConverter>): Nullable<IResolvedProperty> {
        const gltf = this._loader.gltf;
        const mesh = node.mesh !== undefined ? ArrayItem.TryGet(gltf.meshes, node.mesh) : null;
        const targetCount = mesh?.primitives[0]?.targets?.length ?? 0;
        if (!mesh || targetCount === 0) {
            Logger.Warn(`${context}: node ${node.index} has no morph targets`);
            return null;
        }
        const instantiated = node.weights ?? mesh.weights ?? new Array<number>(targetCount).fill(0);
        const setters: Array<(value: number) => void> = [];
        for (let i = 0; i < targetCount; i++) {
            const { object, info } = converter.convert(`/nodes/${node.index}/weights/${i}`);
            setters.push((value) => info.set!(value, object));
        }

        return {
            key,
            kind: "additive",
            componentCount: targetCount,
            base: [...instantiated],
            apply: (value) => value.forEach((weight, i) => setters[i](weight)),
        };
    }

    private _resolveTextureTransform(
        context: string,
        pointer: string,
        textureInfoPointer: string,
        path: "offset" | "scale" | "rotation",
        converter: ReturnType<typeof GetPathToObjectConverter>
    ): Nullable<IResolvedProperty> {
        // The KHR_texture_transform object must actually be authored.
        let textureInfo: any = this._loader.gltf;
        for (const part of textureInfoPointer.split("/").slice(1)) {
            textureInfo = textureInfo?.[part];
        }
        const transform = textureInfo?.extensions?.KHR_texture_transform;
        if (!transform) {
            Logger.Warn(`${context}: ${pointer} targets a KHR_texture_transform object that is not authored`);
            return null;
        }
        let object: any;
        let info: any;
        try {
            ({ object, info } = converter.convert(pointer));
        } catch {
            Logger.Warn(`${context}: ${pointer} is not supported by this loader`);
            return null;
        }
        if (path === "rotation") {
            return { key: pointer, kind: "additive", componentCount: 1, base: [transform.rotation ?? 0], apply: (value) => info.set(value[0], object) };
        }
        const base = path === "offset" ? (transform.offset ?? [0, 0]) : (transform.scale ?? [1, 1]);
        return {
            key: pointer,
            kind: path === "scale" ? "scale" : "additive",
            componentCount: 2,
            base: [...base],
            apply: (value) => info.set(Vector2.FromArray(value), object),
        };
    }
}

/**
 * Loader extension for a derived expression extension. The {@link KHR_character_expression} loader
 * extension evaluates it; this class marks it as supported so assets can require it.
 * @experimental
 */
export class KHR_character_expression_derived implements IGLTFLoaderExtension {
    /** Defines whether this extension is enabled. */
    public enabled: boolean;

    /**
     * @internal
     */
    constructor(
        loader: GLTFLoader,
        /** The name of this extension. */
        public readonly name: string
    ) {
        this.enabled = loader.isExtensionUsed(name);
    }

    /** @internal */
    public dispose(): void {}
}

/**
 * Registers the Khronos avatar (KHR_character) family of glTF loader extensions.
 */
export function RegisterKHR_character(): void {
    for (const name of DATA_EXTENSIONS) {
        unregisterGLTFExtension(name);
        registerGLTFExtension(name, true, (loader) => new KHR_character_data(loader, name));
    }
    unregisterGLTFExtension(EXPRESSION);
    registerGLTFExtension(EXPRESSION, true, (loader) => new KHR_character_expression(loader));
    for (const name of DERIVED_EXTENSIONS) {
        unregisterGLTFExtension(name);
        registerGLTFExtension(name, true, (loader) => new KHR_character_expression_derived(loader, name));
    }
}
