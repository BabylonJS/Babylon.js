import { type Nullable } from "core/types";
import { Logger } from "core/Misc/logger";
import { Matrix, Quaternion, Vector3 } from "core/Maths/math.vector.pure";
import { type TransformNode } from "core/Meshes/transformNode";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { type AnimationGroup } from "core/Animations/animationGroup";
import { type Scene } from "core/scene";
import { Camera } from "core/Cameras/camera.pure";
import { FreeCamera } from "core/Cameras/freeCamera.pure";
import { type ICamera, type IGLTF, type INode } from "../glTFLoaderInterfaces";

const ASSET_DATA_KEY = "KHR_character_asset_data";

/** The standard visibility roles of KHR_node_visibility_hint and KHR_mesh_primitive_visibility_hint. */
const STANDARD_VISIBILITY_ROLES = ["always", "first_person", "third_person"];

/** The standard roles of KHR_node_camera_hint. */
const STANDARD_CAMERA_ROLES = ["default_view", "detail", "first_person", "framing_view", "full_body", "orbit_view", "portrait", "third_person"];

/**
 * A local transform of a glTF node.
 */
export interface ICharacterNodeTransform {
    /** The translation. */
    position: Vector3;
    /** The rotation. */
    rotationQuaternion: Quaternion;
    /** The scale. */
    scaling: Vector3;
}

/**
 * A node associated with a role of a skeletal vocabulary (KHR_character_skeleton_mapping).
 */
export interface ICharacterSkeletonRole {
    /** The role identifier. */
    role: string;
    /** The glTF node index, which is authoritative. */
    nodeIndex: number;
    /** The Babylon.js node, if the glTF node was loaded. */
    node: Nullable<TransformNode>;
    /** The optional name of the association, independent of the node's name. */
    name?: string;
}

/**
 * Skeletal vocabulary mappings of a character (KHR_character_skeleton_mapping).
 * @experimental
 */
export class CharacterSkeletonMapping {
    /** Role associations, keyed by mapping-set identifier and then by role identifier. */
    public readonly sets = new Map<string, Map<string, ICharacterSkeletonRole>>();

    /**
     * Gets the node associated with a role. Identifiers are compared exactly and case-sensitively.
     * @param setId The mapping-set identifier, such as `vrm1_humanoid`
     * @param role The role identifier, such as `hips`
     * @returns The node, or null if the role is not mapped or its node was not loaded
     */
    public getNode(setId: string, role: string): Nullable<TransformNode> {
        return this.sets.get(setId)?.get(role)?.node ?? null;
    }

    /**
     * Creates a node name map from a source character to a target character for every role both map in the same set.
     * The result can be passed as `mapNodeNames` to `AnimatorAvatar.retargetAnimationGroup`.
     * @param source The mapping of the character the animation was authored for
     * @param target The mapping of the character the animation is retargeted to
     * @param setId The mapping-set identifier both characters use
     * @returns A map from source node names to target node names
     */
    public static CreateNodeNameMap(source: CharacterSkeletonMapping, target: CharacterSkeletonMapping, setId: string): Map<string, string> {
        const result = new Map<string, string>();
        const sourceSet = source.sets.get(setId);
        const targetSet = target.sets.get(setId);
        if (!sourceSet || !targetSet) {
            return result;
        }
        for (const [role, sourceRole] of sourceSet) {
            const targetNode = targetSet.get(role)?.node;
            if (sourceRole.node && targetNode) {
                result.set(sourceRole.node.name, targetNode.name);
            }
        }
        return result;
    }
}

/**
 * A static reference pose of a character (KHR_character_reference_pose).
 * @experimental
 */
export class CharacterReferencePose {
    private readonly _transforms = new Map<TransformNode, ICharacterNodeTransform>();

    /**
     * @internal
     */
    constructor(
        /** The glTF animation index. */
        public readonly animationIndex: number,
        /** The classification label, such as `t_pose`, `a_pose`, `i_pose`, or a custom label. */
        public readonly poseType: string,
        /** The animation group that holds the pose, if it was loaded. Tagging it does not change its playback. */
        public readonly animationGroup: Nullable<AnimationGroup>,
        /** Whether the animation satisfies the extension's requirements. */
        public readonly isValid: boolean
    ) {}

    /** Whether the pose type is one of the standard labels. */
    public get isStandardPoseType(): boolean {
        return this.poseType === "t_pose" || this.poseType === "a_pose" || this.poseType === "i_pose";
    }

    /** The nodes the pose defines, which is every loaded node of the asset. */
    public get nodes(): IterableIterator<TransformNode> {
        return this._transforms.keys();
    }

    /**
     * Gets the local transform of a node in this pose. Properties the animation does not target take the node's authored values.
     * @param node The node
     * @returns The local transform, or null if the node is not part of the asset
     */
    public getLocalTransform(node: TransformNode): Nullable<ICharacterNodeTransform> {
        return this._transforms.get(node) ?? null;
    }

    /**
     * Sets every node of the asset to this pose.
     */
    public apply(): void {
        for (const [node, transform] of this._transforms) {
            node.position.copyFrom(transform.position);
            if (node.rotationQuaternion) {
                node.rotationQuaternion.copyFrom(transform.rotationQuaternion);
            } else {
                node.rotationQuaternion = transform.rotationQuaternion.clone();
            }
            node.scaling.copyFrom(transform.scaling);
        }
    }

    /** @internal */
    public _setTransform(node: TransformNode, transform: ICharacterNodeTransform): void {
        this._transforms.set(node, transform);
    }
}

/**
 * The visibility hint roles of a mesh (KHR_node_visibility_hint and KHR_mesh_primitive_visibility_hint).
 */
interface IMeshVisibilityHints {
    /** Role lists of the containing node and its glTF ancestors. */
    nodeHints: string[][];
    /** Role list of the primitive, if it has one. */
    primitiveHint?: string[];
}

/**
 * Evaluates visibility hints of a character (KHR_node_visibility_hint and KHR_mesh_primitive_visibility_hint).
 * Hints follow the glTF node hierarchy, which can differ from the Babylon.js hierarchy for skinned meshes.
 * @experimental
 */
export class CharacterVisibility {
    private readonly _meshes = new Map<AbstractMesh, IMeshVisibilityHints>();
    private _layerMaskBit = 0;
    private readonly _originalLayerMasks = new Map<AbstractMesh, number>();

    /** The meshes of the asset's mesh primitives. */
    public get meshes(): IterableIterator<AbstractMesh> {
        return this._meshes.keys();
    }

    /**
     * Gets whether a mesh is visible in a view.
     * @param mesh The mesh
     * @param applicableRoles The roles that apply in the view, such as `["first_person"]`
     * @param handledRoles The roles the application has logic for. Standard roles that are not handled apply in every view, and custom roles that are not handled are ignored.
     * @returns Whether the hints allow the mesh in the view. Meshes without hints, or not loaded from the asset, are visible.
     */
    public isVisible(mesh: AbstractMesh, applicableRoles: Iterable<string>, handledRoles: Iterable<string> = ["first_person", "third_person"]): boolean {
        const hints = this._meshes.get(mesh);
        if (!hints) {
            return true;
        }
        const applicable = new Set(applicableRoles);
        const handled = new Set(handledRoles);
        const allows = (roles: string[]): boolean => {
            let recognized = false;
            for (const role of roles) {
                const isStandard = STANDARD_VISIBILITY_ROLES.includes(role);
                if (role === "always" || (isStandard && !handled.has(role))) {
                    return true;
                }
                if (isStandard || handled.has(role)) {
                    recognized = true;
                    if (applicable.has(role)) {
                        return true;
                    }
                }
            }
            return !recognized;
        };
        return hints.nodeHints.every(allows) && (!hints.primitiveHint || allows(hints.primitiveHint));
    }

    /**
     * Sets layer masks so that a camera passed to {@link setFirstPersonCamera} renders the first-person view
     * and cameras with the default layer mask render the third-person view.
     * @param bit The layer mask bit reserved for the first-person view
     */
    public applyFirstPersonLayerMask(bit = 0x10000000): void {
        this.reset();
        this._layerMaskBit = bit;
        for (const mesh of this._meshes.keys()) {
            const original = mesh.layerMask;
            this._originalLayerMasks.set(mesh, original);
            const firstPerson = this.isVisible(mesh, ["first_person"]);
            const thirdPerson = this.isVisible(mesh, ["third_person"]);
            mesh.layerMask = (thirdPerson ? original & ~bit : 0) | (firstPerson ? bit : 0);
        }
    }

    /**
     * Replaces the camera's layer mask with the first-person bit set up by {@link applyFirstPersonLayerMask}.
     * @param camera The camera
     */
    public setFirstPersonCamera(camera: Camera): void {
        if (!this._layerMaskBit) {
            throw new Error("applyFirstPersonLayerMask must be called first");
        }
        camera.layerMask = this._layerMaskBit;
    }

    /**
     * Restores the layer masks changed by {@link applyFirstPersonLayerMask}.
     */
    public reset(): void {
        for (const [mesh, mask] of this._originalLayerMasks) {
            mesh.layerMask = mask;
        }
        this._originalLayerMasks.clear();
        this._layerMaskBit = 0;
    }

    /** @internal */
    public _setHints(mesh: AbstractMesh, hints: IMeshVisibilityHints): void {
        this._meshes.set(mesh, hints);
    }
}

/**
 * A camera hint of a character (KHR_node_camera_hint).
 * @experimental
 */
export class CharacterCameraHint {
    /**
     * @internal
     */
    constructor(
        /** The glTF node index of the hint node. */
        public readonly nodeIndex: number,
        /** The hint node, whose global transform is the initial camera pose. */
        public readonly node: TransformNode,
        /** The semantic role. */
        public readonly role: string,
        /** The optional human-readable label. */
        public readonly label: string | undefined,
        /** The node that supplies the subject point, if the target is usable. */
        public readonly targetNode: Nullable<TransformNode>,
        private readonly _camera: Nullable<ICamera>,
        private readonly _nodeName: string | undefined
    ) {}

    /** Whether the role is one of the standard roles. */
    public get isStandardRole(): boolean {
        return STANDARD_CAMERA_ROLES.includes(this.role);
    }

    /** The text to show when presenting the hint: the label, otherwise the glTF node name, otherwise the role. */
    public get displayName(): string {
        return this.label || this._nodeName || this.role;
    }

    /** Whether the hint carries projection data. */
    public get hasProjection(): boolean {
        return !!this._camera;
    }

    /**
     * Gets the subject point in world space.
     * @returns The global translation of the target node, or null if the hint has no subject point
     */
    public getSubjectPoint(): Nullable<Vector3> {
        return this.targetNode ? this.targetNode.getAbsolutePosition().clone() : null;
    }

    /**
     * Creates a camera at the initial camera pose, using the hint's projection data when it has any.
     * The camera is parented to the hint node, so it follows the node.
     * @param scene The scene to create the camera in
     * @returns The camera
     */
    public createCamera(scene: Scene): FreeCamera {
        const camera = new FreeCamera(this.displayName, Vector3.Zero(), scene, false);
        // Match a core glTF camera's local -Z view before applying the hint node's transform.
        camera.setTarget(new Vector3(0, 0, -1));
        camera.parent = this.node;
        const definition = this._camera;
        if (definition?.type === "perspective" && definition.perspective) {
            camera.fov = definition.perspective.yfov;
            camera.minZ = definition.perspective.znear;
            camera.maxZ = definition.perspective.zfar || 0;
        } else if (definition?.type === "orthographic" && definition.orthographic) {
            const ortho = definition.orthographic;
            camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
            camera.orthoLeft = -ortho.xmag;
            camera.orthoRight = ortho.xmag;
            camera.orthoBottom = -ortho.ymag;
            camera.orthoTop = ortho.ymag;
            camera.minZ = ortho.znear;
            camera.maxZ = ortho.zfar;
        }
        return camera;
    }
}

/**
 * A look-at target marker (KHR_node_lookat_target).
 * @experimental
 */
export class CharacterLookAtTarget {
    /**
     * @internal
     */
    constructor(
        /** The glTF node index of the marker. */
        public readonly nodeIndex: number,
        /** The marker node. */
        public readonly node: TransformNode,
        /** The optional advisory label. */
        public readonly hint: string | undefined
    ) {}

    /**
     * Gets the target point in world space.
     * @returns The global translation of the marker node
     */
    public getTargetPoint(): Vector3 {
        return this.node.getAbsolutePosition().clone();
    }
}

/**
 * The data that the Khronos avatar extensions attach to a loaded glTF asset.
 * Get it with {@link CharacterAssetData.Get} on the root node the loader returns.
 * @experimental
 */
export class CharacterAssetData {
    /** Whether the asset declares itself a character with KHR_character. */
    public isCharacter = false;

    /** The skeletal vocabulary mappings (KHR_character_skeleton_mapping). */
    public skeletonMapping: Nullable<CharacterSkeletonMapping> = null;

    /** The reference poses (KHR_character_reference_pose), in animation order. */
    public readonly referencePoses: CharacterReferencePose[] = [];

    /** The visibility hints (KHR_node_visibility_hint and KHR_mesh_primitive_visibility_hint). */
    public visibility: Nullable<CharacterVisibility> = null;

    /** The camera hints (KHR_node_camera_hint), in node order. */
    public readonly cameraHints: CharacterCameraHint[] = [];

    /** The look-at targets (KHR_node_lookat_target), in node order. */
    public readonly lookAtTargets: CharacterLookAtTarget[] = [];

    /**
     * Gets the data attached to a loaded asset.
     * @param rootNode The root node returned by the loader
     * @returns The data, or null if the asset uses none of the extensions
     */
    public static Get(rootNode: TransformNode): Nullable<CharacterAssetData> {
        return rootNode._internalMetadata?.gltf?.[ASSET_DATA_KEY] ?? null;
    }

    /**
     * Gets the first reference pose with a pose type.
     * @param poseType The pose type, such as `t_pose`
     * @returns The pose, or null if there is none
     */
    public getReferencePose(poseType: string): Nullable<CharacterReferencePose> {
        return this.referencePoses.find((pose) => pose.poseType === poseType) ?? null;
    }

    /**
     * Gets the default view: among hints with role `default_view`, the one on the node with the lowest index.
     * @returns The hint, or null if there is none
     */
    public getDefaultView(): Nullable<CharacterCameraHint> {
        return this.cameraHints.find((hint) => hint.role === "default_view") ?? null;
    }

    /** @internal */
    public static _GetOrCreate(rootNode: TransformNode): CharacterAssetData {
        const metadata = (rootNode._internalMetadata = rootNode._internalMetadata || {});
        const gltf = (metadata.gltf = metadata.gltf || {});
        return (gltf[ASSET_DATA_KEY] = gltf[ASSET_DATA_KEY] || new CharacterAssetData());
    }

    /** @internal */
    public _load(name: string, gltf: IGLTF): void {
        switch (name) {
            case "KHR_character": {
                this.isCharacter = gltf.extensionsUsed?.includes(name) ?? false;
                break;
            }
            case "KHR_character_skeleton_mapping": {
                this._loadSkeletonMapping(gltf);
                break;
            }
            case "KHR_character_reference_pose": {
                this._loadReferencePoses(gltf);
                break;
            }
            case "KHR_node_visibility_hint":
            case "KHR_mesh_primitive_visibility_hint": {
                this._loadVisibility(gltf);
                break;
            }
            case "KHR_node_camera_hint": {
                this._loadCameraHints(gltf);
                break;
            }
            case "KHR_node_lookat_target": {
                this._loadLookAtTargets(gltf);
                break;
            }
        }
    }

    private _loadSkeletonMapping(gltf: IGLTF): void {
        const extension = gltf.extensions?.["KHR_character_skeleton_mapping"];
        if (!extension?.skeletalRigMappings) {
            return;
        }
        const mapping = new CharacterSkeletonMapping();
        for (const setId of Object.keys(extension.skeletalRigMappings)) {
            const roles = new Map<string, ICharacterSkeletonRole>();
            const authored = extension.skeletalRigMappings[setId];
            for (const role of Object.keys(authored)) {
                const association = authored[role];
                const node = gltf.nodes?.[association.node];
                if (!node) {
                    Logger.Warn(`/extensions/KHR_character_skeleton_mapping/skeletalRigMappings/${setId}/${role}/node: Invalid index (${association.node})`);
                    continue;
                }
                roles.set(role, { role, nodeIndex: association.node, node: node._babylonTransformNode ?? null, name: association.name });
            }
            mapping.sets.set(setId, roles);
        }
        this.skeletonMapping = mapping;
    }

    private _loadReferencePoses(gltf: IGLTF): void {
        const nodes = gltf.nodes ?? [];
        (gltf.animations ?? []).forEach((animation, animationIndex) => {
            const extension = animation.extensions?.["KHR_character_reference_pose"];
            if (!extension) {
                return;
            }
            const context = `/animations/${animationIndex}`;
            let isValid = true;
            for (const channel of animation.channels) {
                const sampler = animation.samplers[channel.sampler];
                const path = channel.target.path;
                const count = gltf.accessors?.[sampler?.input]?.count;
                const interpolation = sampler?.interpolation ?? "LINEAR";
                if (path !== "translation" && path !== "rotation" && path !== "scale") {
                    Logger.Warn(`${context}: A reference pose must only target node translation, rotation, or scale, not ${path}`);
                    isValid = false;
                } else if (count !== 1 || (interpolation !== "LINEAR" && interpolation !== "STEP")) {
                    Logger.Warn(`${context}: A reference pose must use one-key LINEAR or STEP samplers`);
                    isValid = false;
                }
            }

            const group = animation._babylonAnimationGroup ?? null;
            const pose = new CharacterReferencePose(animationIndex, extension.poseType, group, isValid);
            for (const node of nodes) {
                if (node._babylonTransformNode) {
                    pose._setTransform(node._babylonTransformNode, _GetAuthoredTransform(node));
                }
            }
            for (const targeted of group?.targetedAnimations ?? []) {
                const target = targeted.target as TransformNode;
                const transform = pose.getLocalTransform(target);
                const value = targeted.animation.getKeys()[0]?.value;
                if (!transform || !value) {
                    continue;
                }
                switch (targeted.animation.targetProperty) {
                    case "position":
                        transform.position = (value as Vector3).clone();
                        break;
                    case "rotationQuaternion":
                        transform.rotationQuaternion = (value as Quaternion).clone();
                        break;
                    case "scaling":
                        transform.scaling = (value as Vector3).clone();
                        break;
                }
            }
            this.referencePoses.push(pose);
        });
    }

    private _loadVisibility(gltf: IGLTF): void {
        if (this.visibility) {
            // Both visibility extensions share one evaluation; the first to load builds it.
            return;
        }
        const visibility = new CharacterVisibility();
        let any = false;
        for (const node of gltf.nodes ?? []) {
            if (node.mesh === undefined || !node._primitiveBabylonMeshes) {
                continue;
            }
            const nodeHints: string[][] = [];
            for (let current: INode | undefined = node; current; current = current.parent) {
                const roles = current.extensions?.["KHR_node_visibility_hint"]?.roles;
                if (roles) {
                    nodeHints.push(roles);
                }
            }
            const primitives = gltf.meshes?.[node.mesh]?.primitives ?? [];
            node._primitiveBabylonMeshes.forEach((mesh, index) => {
                const primitiveHint = primitives[index]?.extensions?.["KHR_mesh_primitive_visibility_hint"]?.roles;
                visibility._setHints(mesh, { nodeHints, primitiveHint });
                any ||= nodeHints.length > 0 || !!primitiveHint;
            });
        }
        if (any) {
            this.visibility = visibility;
        }
    }

    private _loadCameraHints(gltf: IGLTF): void {
        const nodes = gltf.nodes ?? [];
        nodes.forEach((node, nodeIndex) => {
            const extension = node.extensions?.["KHR_node_camera_hint"];
            if (!extension || !node._babylonTransformNode) {
                return;
            }
            const target = extension.targetNode !== undefined && extension.targetNode !== nodeIndex ? nodes[extension.targetNode] : undefined;
            const camera = extension.camera !== undefined ? (gltf.cameras?.[extension.camera] ?? null) : null;
            this.cameraHints.push(
                new CharacterCameraHint(nodeIndex, node._babylonTransformNode, extension.role, extension.label, target?._babylonTransformNode ?? null, camera, node.name)
            );
        });
    }

    private _loadLookAtTargets(gltf: IGLTF): void {
        (gltf.nodes ?? []).forEach((node, nodeIndex) => {
            const extension = node.extensions?.["KHR_node_lookat_target"];
            if (extension && node._babylonTransformNode) {
                this.lookAtTargets.push(new CharacterLookAtTarget(nodeIndex, node._babylonTransformNode, extension.hint));
            }
        });
    }
}

function _GetAuthoredTransform(node: INode): ICharacterNodeTransform {
    if (node.matrix) {
        const position = new Vector3();
        const rotationQuaternion = new Quaternion();
        const scaling = new Vector3();
        Matrix.FromArray(node.matrix).decompose(scaling, rotationQuaternion, position);
        return { position, rotationQuaternion, scaling };
    }
    return {
        position: node.translation ? Vector3.FromArray(node.translation) : Vector3.Zero(),
        rotationQuaternion: node.rotation ? Quaternion.FromArray(node.rotation) : Quaternion.Identity(),
        scaling: node.scale ? Vector3.FromArray(node.scale) : Vector3.One(),
    };
}
