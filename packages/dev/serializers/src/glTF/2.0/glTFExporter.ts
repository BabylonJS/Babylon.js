import {
    type IBufferView,
    type IAccessor,
    type INode,
    type IScene,
    type IMesh,
    type IMaterial,
    type ITexture,
    type IImage,
    type ISampler,
    type IAnimation,
    type IMeshPrimitive,
    type IBuffer,
    type IGLTF,
    type ITextureInfo,
    type ISkin,
    type ICamera,
    type IShape,
    AccessorComponentType,
    AccessorType,
    CameraType,
    MeshPrimitiveMode,
} from "babylonjs-gltf2interface";
import { type FloatArray, type IndicesArray, type Nullable } from "core/types";
import { TmpVectors, Quaternion, type Matrix } from "core/Maths/math.vector";
import { Tools } from "core/Misc/tools";
import { type Buffer, VertexBuffer } from "core/Buffers/buffer";
import { type Node } from "core/node";
import { TransformNode } from "core/Meshes/transformNode";
import { type SubMesh } from "core/Meshes/subMesh";
import { type Mesh } from "core/Meshes/mesh";
import { AbstractMesh } from "core/Meshes/abstractMesh";
import { InstancedMesh } from "core/Meshes/instancedMesh";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { Material } from "core/Materials/material";
import { Engine } from "core/Engines/engine";
import { type Scene } from "core/scene";
import { EngineStore } from "core/Engines/engineStore";

import { type IGLTFExporterExtensionV2 } from "./glTFExporterExtension";
import { GLTFMaterialExporter } from "./glTFMaterialExporter";
import { type IExportOptions, type KhrInteractivityRootCollection } from "./glTFSerializer";
import { GLTFData } from "./glTFData";
import {
    ConvertToRightHandedPosition,
    ConvertToRightHandedRotation,
    DataArrayToUint8Array,
    GetAccessorType,
    GetAttributeType,
    GetMinMax,
    GetPrimitiveMode,
    IsTriangleFillMode,
    IsChildCollapsible,
    FloatsNeed16BitInteger,
    IsStandardVertexAttribute,
    IndicesArrayToTypedSubarray,
    GetVertexBufferInfo,
    CollapseChildIntoParent,
    Rotate180Y,
    DefaultTranslation,
    DefaultScale,
    DefaultRotation,
    ConvertToRightHandedTransformMatrix,
} from "./glTFUtilities";
import { IsNoopNode } from "../../exportUtils";
import { BufferManager } from "./bufferManager";
import { Camera } from "core/Cameras/camera";
import { MultiMaterial } from "core/Materials/multiMaterial";
import { PBRBaseMaterial } from "core/Materials/PBR/pbrBaseMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { Logger } from "core/Misc/logger";
import { EnumerateFloatValues, AreIndices32Bits } from "core/Buffers/bufferUtils";
import { type Bone, type Skeleton } from "core/Bones";
import { _GLTFAnimation } from "./glTFAnimation";
import { type MorphTarget } from "core/Morph";
import { BuildMorphTargetBuffers, type IMorphTargetData } from "./glTFMorphTargetsUtilities";
import { LinesMesh } from "core/Meshes/linesMesh";
import { GreasedLineBaseMesh } from "core/Meshes/GreasedLine/greasedLineBaseMesh";
import { Color3, Color4 } from "core/Maths/math.color";
import { TargetCamera } from "core/Cameras/targetCamera";
import { Epsilon } from "core/Maths/math.constants";
import { DataWriter } from "./dataWriter";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { type AnimationGroup } from "core/Animations/animationGroup";

class ExporterState {
    // Babylon indices array, start, count, offset, flip -> glTF accessor index
    private _indicesAccessorMap = new Map<Nullable<IndicesArray>, Map<number, Map<number, Map<number, Map<boolean, number>>>>>();

    // Babylon buffer -> glTF buffer view
    private _vertexBufferViewMap = new Map<Buffer, IBufferView>();

    // Babylon vertex buffer, start, count -> glTF accessor index
    private _vertexAccessorMap = new Map<VertexBuffer, Map<number, Map<number, number>>>();

    private _remappedBufferView = new Map<Buffer, Map<VertexBuffer, IBufferView>>();

    private _meshMorphTargetMap = new Map<AbstractMesh, IMorphTargetData[]>();

    private _vertexMapColorAlpha = new Map<VertexBuffer, boolean>();

    private _exportedNodes = new Set<Node>();

    // Babylon mesh -> glTF mesh index
    private _meshMap = new Map<AbstractMesh, number>();

    public constructor(convertToRightHanded: boolean, wasAddedByNoopNode: boolean) {
        this.convertToRightHanded = convertToRightHanded;
        this.wasAddedByNoopNode = wasAddedByNoopNode;
    }

    public readonly convertToRightHanded: boolean;

    public readonly wasAddedByNoopNode: boolean;

    // Only used when convertToRightHanded is true.
    public readonly convertedToRightHandedBuffers = new Map<Buffer, Uint8Array>();

    public getIndicesAccessor(indices: Nullable<IndicesArray>, start: number, count: number, offset: number, flip: boolean): number | undefined {
        return this._indicesAccessorMap.get(indices)?.get(start)?.get(count)?.get(offset)?.get(flip);
    }

    public setIndicesAccessor(indices: Nullable<IndicesArray>, start: number, count: number, offset: number, flip: boolean, accessorIndex: number): void {
        let map1 = this._indicesAccessorMap.get(indices);
        if (!map1) {
            map1 = new Map<number, Map<number, Map<number, Map<boolean, number>>>>();
            this._indicesAccessorMap.set(indices, map1);
        }

        let map2 = map1.get(start);
        if (!map2) {
            map2 = new Map<number, Map<number, Map<boolean, number>>>();
            map1.set(start, map2);
        }

        let map3 = map2.get(count);
        if (!map3) {
            map3 = new Map<number, Map<boolean, number>>();
            map2.set(count, map3);
        }

        let map4 = map3.get(offset);
        if (!map4) {
            map4 = new Map<boolean, number>();
            map3.set(offset, map4);
        }

        map4.set(flip, accessorIndex);
    }

    public pushExportedNode(node: Node) {
        if (!this._exportedNodes.has(node)) {
            this._exportedNodes.add(node);
        }
    }

    public getNodesSet(): Set<Node> {
        return this._exportedNodes;
    }

    public getVertexBufferView(buffer: Buffer): IBufferView | undefined {
        return this._vertexBufferViewMap.get(buffer);
    }

    public setVertexBufferView(buffer: Buffer, bufferView: IBufferView): void {
        this._vertexBufferViewMap.set(buffer, bufferView);
    }

    public setRemappedBufferView(buffer: Buffer, vertexBuffer: VertexBuffer, bufferView: IBufferView) {
        this._remappedBufferView.set(buffer, new Map<VertexBuffer, IBufferView>());
        this._remappedBufferView.get(buffer)!.set(vertexBuffer, bufferView);
    }

    public getRemappedBufferView(buffer: Buffer, vertexBuffer: VertexBuffer): IBufferView | undefined {
        return this._remappedBufferView.get(buffer)?.get(vertexBuffer);
    }

    public getVertexAccessor(vertexBuffer: VertexBuffer, start: number, count: number): number | undefined {
        return this._vertexAccessorMap.get(vertexBuffer)?.get(start)?.get(count);
    }

    public setVertexAccessor(vertexBuffer: VertexBuffer, start: number, count: number, accessorIndex: number): void {
        let map1 = this._vertexAccessorMap.get(vertexBuffer);
        if (!map1) {
            map1 = new Map<number, Map<number, number>>();
            this._vertexAccessorMap.set(vertexBuffer, map1);
        }

        let map2 = map1.get(start);
        if (!map2) {
            map2 = new Map<number, number>();
            map1.set(start, map2);
        }

        map2.set(count, accessorIndex);
    }

    public hasVertexColorAlpha(vertexBuffer: VertexBuffer): boolean {
        return this._vertexMapColorAlpha.get(vertexBuffer) || false;
    }

    public setHasVertexColorAlpha(vertexBuffer: VertexBuffer, hasAlpha: boolean) {
        return this._vertexMapColorAlpha.set(vertexBuffer, hasAlpha);
    }

    public getMesh(mesh: AbstractMesh): number | undefined {
        return this._meshMap.get(mesh);
    }

    public setMesh(mesh: AbstractMesh, meshIndex: number): void {
        this._meshMap.set(mesh, meshIndex);
    }

    public bindMorphDataToMesh(mesh: AbstractMesh, morphData: IMorphTargetData) {
        const morphTargets = this._meshMorphTargetMap.get(mesh) || [];
        this._meshMorphTargetMap.set(mesh, morphTargets);
        if (morphTargets.indexOf(morphData) === -1) {
            morphTargets.push(morphData);
        }
    }

    public getMorphTargetsFromMesh(mesh: AbstractMesh): IMorphTargetData[] | undefined {
        return this._meshMorphTargetMap.get(mesh);
    }
}

/** @internal */
export class GLTFExporter {
    public readonly _glTF: IGLTF = {
        asset: { generator: `Babylon.js v${Engine.Version}`, version: "2.0" },
    };

    public readonly _animations: IAnimation[] = [];
    public readonly _accessors: IAccessor[] = [];
    public readonly _bufferViews: IBufferView[] = [];
    public readonly _cameras: ICamera[] = [];
    public readonly _images: IImage[] = [];
    public readonly _materials: IMaterial[] = [];
    public readonly _meshes: IMesh[] = [];
    public readonly _nodes: INode[] = [];
    public readonly _samplers: ISampler[] = [];
    public readonly _scenes: IScene[] = [];
    public readonly _skins: ISkin[] = [];
    public readonly _textures: ITexture[] = [];

    public readonly _babylonScene: Scene;
    public readonly _imageData: { [fileName: string]: Blob } = {};

    /**
     * Baked animation sample rate
     */
    private _animationSampleRate: number;

    private readonly _options: Required<
        Omit<
            IExportOptions,
            | "khrInteractivity"
            | "thumbnail"
            | "nodeVisibility"
            | "nodeBoundingVolume"
            | "uniqueIds"
            | "nodeVisibilityAnimationTarget"
            | "files"
            | "externalAssets"
            | "nodeExternalAsset"
        >
    > &
        Pick<
            IExportOptions,
            | "khrInteractivity"
            | "thumbnail"
            | "nodeVisibility"
            | "nodeBoundingVolume"
            | "uniqueIds"
            | "nodeVisibilityAnimationTarget"
            | "files"
            | "externalAssets"
            | "nodeExternalAsset"
        >;

    public _shouldUseGlb: boolean = false;

    private readonly _additionalGLBChunks: Array<{ type: number; encoding: number; data: Uint8Array<ArrayBuffer> }> = [];
    private readonly _additionalGLBBuffers: IBuffer[] = [];

    public readonly _materialExporter = new GLTFMaterialExporter(this);

    private readonly _extensions: { [name: string]: IGLTFExporterExtensionV2 } = {};

    public readonly _bufferManager = new BufferManager();

    private readonly _shouldExportNodeMap = new Map<Node, boolean>();
    private readonly _skinnedNodeOwners = new Map<Node, Node>();
    private readonly _skinnedNodeChildren = new Map<Node, Node[]>();
    private readonly _shapeMap = new Map<IShape, number>();

    // Babylon node -> glTF node index
    private readonly _nodeMap = new Map<Node, number>();
    private readonly _animationGroupMap = new Map<AnimationGroup, number>();

    // Babylon material -> glTF material index
    public readonly _materialMap = new Map<Material, number>();
    private readonly _camerasMap = new Map<Camera, ICamera>();
    private readonly _nodesCameraMap = new Map<ICamera, INode[]>();
    private readonly _skinMap = new Map<Skeleton, ISkin>();
    private readonly _nodesSkinMap = new Map<ISkin, INode[]>();

    // A material in this set requires UVs
    public readonly _materialNeedsUVsSet = new Set<Material>();

    private static readonly _ExtensionNames = new Array<string>();
    private static readonly _ExtensionFactories: { [name: string]: (exporter: GLTFExporter) => IGLTFExporterExtensionV2 } = {};
    private static readonly _ExtensionOrders: { [name: string]: number } = {};

    // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/promise-function-async
    private _ApplyExtension<T>(
        node: T,
        extensions: IGLTFExporterExtensionV2[],
        index: number,
        actionAsync: (extension: IGLTFExporterExtensionV2, node: T) => Promise<Nullable<T>> | undefined
    ): Promise<Nullable<T>> {
        if (index >= extensions.length) {
            return Promise.resolve(node);
        }

        const currentPromise = actionAsync(extensions[index], node);

        if (!currentPromise) {
            return this._ApplyExtension(node, extensions, index + 1, actionAsync);
        }

        // eslint-disable-next-line github/no-then
        return currentPromise.then(async (newNode) => (newNode ? await this._ApplyExtension(newNode, extensions, index + 1, actionAsync) : null));
    }

    // eslint-disable-next-line @typescript-eslint/naming-convention, @typescript-eslint/promise-function-async
    private _ApplyExtensions<T>(node: T, actionAsync: (extension: IGLTFExporterExtensionV2, node: T) => Promise<Nullable<T>> | undefined): Promise<Nullable<T>> {
        const extensions: IGLTFExporterExtensionV2[] = [];
        for (const name of GLTFExporter._ExtensionNames) {
            extensions.push(this._extensions[name]);
        }

        return this._ApplyExtension(node, extensions, 0, actionAsync);
    }

    // eslint-disable-next-line no-restricted-syntax, @typescript-eslint/promise-function-async
    public _extensionsPostExportNodeAsync(context: string, node: INode, babylonNode: Node, nodeMap: Map<Node, number>, convertToRightHanded: boolean): Promise<Nullable<INode>> {
        return this._ApplyExtensions(
            node,
            // eslint-disable-next-line @typescript-eslint/promise-function-async
            (extension, node) => extension.postExportNodeAsync && extension.postExportNodeAsync(context, node, babylonNode, nodeMap, convertToRightHanded, this._bufferManager)
        );
    }

    // eslint-disable-next-line no-restricted-syntax, @typescript-eslint/promise-function-async
    public _extensionsPostExportMaterialAsync(context: string, material: IMaterial, babylonMaterial: Material): Promise<Nullable<IMaterial>> {
        // eslint-disable-next-line @typescript-eslint/promise-function-async
        return this._ApplyExtensions(material, (extension, node) => extension.postExportMaterialAsync && extension.postExportMaterialAsync(context, node, babylonMaterial));
    }

    /**
     * Returns whether a glTF exporter extension is both registered and enabled.
     * @param name The extension name (e.g. "KHR_materials_transmission")
     * @returns true if the extension is registered and its `enabled` flag is set
     */
    public isExtensionEnabled(name: string): boolean {
        const extension = this._extensions[name];
        return !!extension && extension.enabled;
    }

    /**
     * Get additional textures for a material
     * @param context The context when loading the asset
     * @param material The glTF material
     * @param babylonMaterial The Babylon.js material
     * @returns List of additional textures
     */
    public async _extensionsPostExportMaterialAdditionalTexturesAsync(context: string, material: IMaterial, babylonMaterial: Material): Promise<BaseTexture[]> {
        const output: BaseTexture[] = [];

        await Promise.all(
            GLTFExporter._ExtensionNames.map(async (name) => {
                const extension = this._extensions[name];

                if (extension.postExportMaterialAdditionalTexturesAsync) {
                    const textures = await extension.postExportMaterialAdditionalTexturesAsync(context, material, babylonMaterial);
                    output.push(...textures);
                }
            })
        );

        return output;
    }

    public _extensionsPostExportTextures(context: string, textureInfo: ITextureInfo, babylonTexture: BaseTexture): void {
        for (const name of GLTFExporter._ExtensionNames) {
            const extension = this._extensions[name];

            if (extension.postExportTexture) {
                extension.postExportTexture(context, textureInfo, babylonTexture);
            }
        }
    }

    public _extensionsPostExportMeshPrimitive(primitive: IMeshPrimitive): void {
        for (const name of GLTFExporter._ExtensionNames) {
            const extension = this._extensions[name];

            if (extension.postExportMeshPrimitive) {
                extension.postExportMeshPrimitive(primitive, this._bufferManager, this._accessors);
            }
        }
    }

    public async _extensionsPreGenerateBinaryAsync(): Promise<void> {
        for (const name of GLTFExporter._ExtensionNames) {
            const extension = this._extensions[name];

            if (extension.preGenerateBinaryAsync) {
                // eslint-disable-next-line no-await-in-loop
                await extension.preGenerateBinaryAsync(this._bufferManager);
            }
        }
    }

    private _forEachExtensions(action: (extension: IGLTFExporterExtensionV2) => void): void {
        for (const name of GLTFExporter._ExtensionNames) {
            const extension = this._extensions[name];
            if (extension.enabled) {
                action(extension);
            }
        }
    }

    private _extensionsOnExporting(): void {
        this._forEachExtensions((extension) => {
            if (extension.wasUsed) {
                this._glTF.extensionsUsed ||= [];
                if (this._glTF.extensionsUsed.indexOf(extension.name) === -1) {
                    this._glTF.extensionsUsed.push(extension.name);
                }

                if (extension.required) {
                    this._glTF.extensionsRequired ||= [];
                    if (this._glTF.extensionsRequired.indexOf(extension.name) === -1) {
                        this._glTF.extensionsRequired.push(extension.name);
                    }
                }

                this._glTF.extensions ||= {};
                if (extension.onExporting) {
                    extension.onExporting();
                }
            }
        });
    }

    private _loadExtensions(): void {
        for (const name of GLTFExporter._ExtensionNames) {
            const extension = GLTFExporter._ExtensionFactories[name](this);
            this._extensions[name] = extension;
        }
    }

    public constructor(babylonScene: Nullable<Scene> = EngineStore.LastCreatedScene, options?: IExportOptions) {
        if (!babylonScene) {
            throw new Error("No scene available to export");
        }

        this._babylonScene = babylonScene;

        this._options = {
            shouldExportNode: () => true,
            shouldExportAnimation: () => true,
            metadataSelector: (metadata) => metadata?.gltf?.extras,
            animationSampleRate: 1 / 60,
            exportWithoutWaitingForScene: false,
            exportUnusedUVs: false,
            removeNoopRootNodes: true,
            includeCoordinateSystemConversionNodes: false,
            meshCompressionMethod: "None",
            preserveNodeUniqueIds: false,
            khrInteractivity: undefined,
            ...options,
            gltfVersion: options?.gltfVersion === undefined ? "2.0" : options.gltfVersion,
            glbVersion: options?.glbVersion === undefined ? 2 : options.glbVersion,
        };

        if (this._options.gltfVersion !== "2.0" && this._options.gltfVersion !== "2.1") {
            throw new Error(`Unsupported glTF export version: ${this._options.gltfVersion}`);
        }
        if (this._options.glbVersion !== 2 && this._options.glbVersion !== 3) {
            throw new Error(`Unsupported binary glTF container version: ${this._options.glbVersion}`);
        }
        if (this._options.nodeVisibility && this._options.gltfVersion !== "2.1") {
            throw new Error("Exporting node visibility requires glTF 2.1.");
        }
        if (this._options.nodeVisibilityAnimationTarget && !this._options.nodeVisibility) {
            throw new Error("Exporting visibility animation requires nodeVisibility.");
        }
        if (this._options.nodeBoundingVolume && this._options.gltfVersion !== "2.1") {
            throw new Error("Exporting a bounding volume requires glTF 2.1.");
        }
        if ((this._options.uniqueIds || this._options.preserveNodeUniqueIds) && this._options.gltfVersion !== "2.1") {
            throw new Error("Exporting unique IDs requires glTF 2.1.");
        }
        if ((this._options.files?.length || this._options.externalAssets?.length || this._options.nodeExternalAsset) && this._options.gltfVersion !== "2.1") {
            throw new Error("Exporting external assets requires glTF 2.1.");
        }
        if (this._options.thumbnail) {
            if (this._options.gltfVersion !== "2.1") {
                throw new Error("Exporting a thumbnail requires glTF 2.1.");
            }
            if (!["image/png", "image/jpeg", "image/webp"].includes(this._options.thumbnail.type)) {
                throw new Error(`Unsupported thumbnail image type: ${this._options.thumbnail.type}`);
            }
        }
        if (this._options.gltfVersion === "2.1") {
            this._glTF.asset.version = "2.1";
            this._glTF.asset.minVersion = "2.1";
        }

        this._loadExtensions();
    }

    public dispose() {
        for (const key in this._extensions) {
            const extension = this._extensions[key];
            extension.dispose();
        }
    }

    public get options() {
        return this._options;
    }

    public static RegisterExtension(name: string, factory: (exporter: GLTFExporter) => IGLTFExporterExtensionV2, order: number = 100): void {
        if (GLTFExporter.UnregisterExtension(name)) {
            Tools.Warn(`Extension with the name ${name} already exists`);
        }

        GLTFExporter._ExtensionFactories[name] = factory;
        const extensionOrder = order ?? 0; // Use provided order or default to 0
        GLTFExporter._ExtensionOrders[name] = extensionOrder;

        // Find the correct position to insert the extension based on order
        let insertIndex = GLTFExporter._ExtensionNames.length;
        for (let i = 0; i < GLTFExporter._ExtensionNames.length; i++) {
            const existingName = GLTFExporter._ExtensionNames[i];
            const existingOrder = GLTFExporter._ExtensionOrders[existingName];

            // If the order is less, insert before.
            if (extensionOrder < existingOrder) {
                insertIndex = i;
                break;
            }
        }

        GLTFExporter._ExtensionNames.splice(insertIndex, 0, name);
    }

    public static UnregisterExtension(name: string): boolean {
        if (!GLTFExporter._ExtensionFactories[name]) {
            return false;
        }
        delete GLTFExporter._ExtensionFactories[name];
        delete GLTFExporter._ExtensionOrders[name];

        const index = GLTFExporter._ExtensionNames.indexOf(name);
        if (index !== -1) {
            GLTFExporter._ExtensionNames.splice(index, 1);
        }

        return true;
    }

    private _generateJSON(bufferByteLength: number, fileName?: string, prettyPrint?: boolean): string {
        const buffer: IBuffer = { byteLength: bufferByteLength };

        if (buffer.byteLength || this._additionalGLBBuffers.length) {
            if (this._shouldUseGlb && this._options.glbVersion === 3 && this._options.gltfVersion === "2.1") {
                buffer.chunk = 1;
            }
            this._glTF.buffers = [buffer, ...this._additionalGLBBuffers];
        }
        if (this._nodes && this._nodes.length) {
            this._glTF.nodes = this._nodes;
        }
        if (this._meshes && this._meshes.length) {
            this._glTF.meshes = this._meshes;
        }
        if (this._scenes && this._scenes.length) {
            this._glTF.scenes = this._scenes;
            this._glTF.scene = 0;
        }
        if (this._cameras && this._cameras.length) {
            this._glTF.cameras = this._cameras;
        }
        if (this._bufferViews && this._bufferViews.length) {
            this._glTF.bufferViews = this._bufferViews;
        }
        if (this._accessors && this._accessors.length) {
            this._glTF.accessors = this._accessors;
        }
        if (this._animations && this._animations.length) {
            this._glTF.animations = this._animations;
        }
        if (this._materials && this._materials.length) {
            this._glTF.materials = this._materials;
        }
        if (this._textures && this._textures.length) {
            this._glTF.textures = this._textures;
        }
        if (this._samplers && this._samplers.length) {
            this._glTF.samplers = this._samplers;
        }
        if (this._skins && this._skins.length) {
            this._glTF.skins = this._skins;
        }
        if (this._images && this._images.length) {
            this._glTF.images = this._images;
        }

        if (this._options.files?.length) {
            this._glTF.files = this._options.files.map((file) => ({ ...file, aliases: file.aliases?.map((alias) => ({ ...alias })) }));
        }
        if (this._options.externalAssets?.length) {
            this._glTF.externalAssets = this._options.externalAssets.map((asset) => ({ ...asset }));
        }

        this._validateExternalAssetReferences();

        if (this._glTF.shapes?.length) {
            if (this._options.gltfVersion !== "2.1") {
                throw new Error("Exporting shapes requires glTF 2.1.");
            }
            this._validateShapeMeshReferences();
        }

        if (!this._shouldUseGlb) {
            buffer.uri = fileName + ".bin";
        }

        if (this._options.uniqueIds || this._options.preserveNodeUniqueIds) {
            const gltf: IGLTF = JSON.parse(JSON.stringify(this._glTF));
            const ids: Record<string, string> = Object.create(null);
            if (this._options.preserveNodeUniqueIds) {
                for (const [node, nodeIndex] of this._nodeMap) {
                    const importedIds: Record<string, string> | undefined = node._internalMetadata?.gltf?.uniqueIds;
                    for (const [id, pointerSuffix] of Object.entries(importedIds ?? {})) {
                        if (Object.prototype.hasOwnProperty.call(ids, id)) {
                            throw new Error(`Duplicate glTF unique ID '${id}'`);
                        }
                        ids[id] = `/nodes/${nodeIndex}${pointerSuffix}`;
                    }
                }
            }

            if (this._options.uniqueIds) {
                const customIds = this._options.uniqueIds({ gltf: JSON.parse(JSON.stringify(gltf)), getNodeIndex: (node) => this._getNodeIndex(node) });
                if (!customIds || typeof customIds !== "object" || Array.isArray(customIds)) {
                    throw new Error("Invalid glTF unique IDs");
                }
                for (const [id, pointer] of Object.entries(customIds)) {
                    if (Object.prototype.hasOwnProperty.call(ids, id)) {
                        throw new Error(`Duplicate glTF unique ID '${id}'`);
                    }
                    ids[id] = pointer;
                }
            }

            const result: NonNullable<IGLTF["uniqueIds"]> = Object.create(null);
            for (const [id, pointer] of Object.entries(ids)) {
                if (!id || /["#*,.:|?@<>{}\[\]\/\\%\p{Cc}]/u.test(id)) {
                    throw new Error(`Invalid glTF unique ID '${id}'`);
                }
                if (typeof pointer !== "string" || !pointer.startsWith("/") || pointer === "/uniqueIds" || pointer.startsWith("/uniqueIds/") || /~(?![01])/.test(pointer)) {
                    throw new Error(`Invalid pointer for glTF unique ID '${id}'`);
                }
                let value: unknown = gltf;
                for (const rawSegment of pointer.substring(1).split("/")) {
                    const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
                    if (
                        value === null ||
                        typeof value !== "object" ||
                        (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(segment)) ||
                        !Object.prototype.hasOwnProperty.call(value, segment)
                    ) {
                        throw new Error(`glTF unique ID '${id}' points to a missing value`);
                    }
                    value = (value as Record<string, unknown>)[segment];
                }
                result[id] = { pointer };
            }
            if (Object.keys(result).length) {
                this._glTF.uniqueIds = result;
            }
        }

        return prettyPrint ? JSON.stringify(this._glTF, null, 2) : JSON.stringify(this._glTF);
    }

    public async generateGLTFAsync(glTFPrefix: string): Promise<GLTFData> {
        if (this._additionalGLBChunks.length) {
            throw new Error("Additional chunks require a GLB version 3 container.");
        }
        const binaryBuffer = await this._generateBinaryAsync();
        this._extensionsOnExporting();
        const jsonText = this._generateJSON(binaryBuffer.byteLength, glTFPrefix, true);

        const bin = new Blob([binaryBuffer], { type: "application/octet-stream" });

        const glTFFileName = glTFPrefix + ".gltf";
        const glTFBinFile = glTFPrefix + ".bin";

        const container = new GLTFData();

        container.files[glTFFileName] = jsonText;
        container.files[glTFBinFile] = bin;

        if (this._imageData) {
            for (const image in this._imageData) {
                container.files[image] = this._imageData[image];
            }
        }

        return container;
    }

    private async _generateBinaryAsync(): Promise<Uint8Array<ArrayBuffer>> {
        await this._exportSceneAsync();
        if (this._options.thumbnail) {
            this._glTF.asset.thumbnail = await this._materialExporter._exportImageAsync("thumbnail", this._options.thumbnail);
        }
        await this._extensionsPreGenerateBinaryAsync();
        return this._bufferManager.generateBinary(this._bufferViews);
    }

    /**
     * Pads the number to a multiple of the alignment
     * @param num number to pad
     * @param alignment required alignment
     * @returns padded number
     */
    private _getPadding(num: number, alignment = 4): number {
        const remainder = num % alignment;
        const padding = remainder === 0 ? remainder : alignment - remainder;

        return padding;
    }

    /**
     * Adds a chunk to the GLB version 3 output.
     * @param data Chunk payload
     * @param type Four-byte chunk type
     * @param encoding Chunk encoding
     * @returns Chunk index, including the JSON and primary binary chunks
     */
    public addGLBChunk(data: Uint8Array, type: number, encoding = 0): number {
        if (this._options.glbVersion !== 3) {
            throw new Error("Additional chunks require a GLB version 3 container.");
        }
        if (!(data instanceof Uint8Array) || !Number.isInteger(type) || type < 0 || type > 0xffffffff || !Number.isInteger(encoding) || encoding < 0 || encoding > 0xffffffff) {
            throw new Error("Invalid GLB version 3 chunk");
        }

        const index = this._additionalGLBChunks.length + 2;
        this._additionalGLBChunks.push({ type, encoding, data: new Uint8Array(data) });
        return index;
    }

    /**
     * Adds a glTF 2.1 buffer backed by an additional GLB version 3 chunk.
     * @param data Buffer payload
     * @param type Four-byte chunk type
     * @returns Buffer index
     */
    public addGLBBufferChunk(data: Uint8Array, type = 0x004e4942): number {
        if (this._options.gltfVersion !== "2.1") {
            throw new Error("Buffers in GLB version 3 chunks require glTF 2.1.");
        }

        const chunk = this.addGLBChunk(data, type);
        const index = this._additionalGLBBuffers.length + 1;
        this._additionalGLBBuffers.push({ byteLength: data.byteLength, chunk });
        return index;
    }

    /**
     * Adds a glTF shape definition to the document.
     * @param shape Shape definition
     * @returns Shape index
     */
    public addShape(shape: IShape): number {
        if (this._options.gltfVersion !== "2.1") {
            throw new Error("Exporting shapes requires glTF 2.1.");
        }
        if (!shape || typeof shape.type !== "string" || !shape.type) {
            throw new Error("Invalid glTF shape");
        }

        const shapeProperties = ["box", "sphere", "capsule", "cylinder", "plane", "mesh", "convexMesh"];
        const shapeProperty = shape.type === "convexMesh" ? "convexMesh" : shape.type;
        if (shapeProperties.includes(shape.type) && shapeProperties.some((property) => property !== shapeProperty && shape[property as keyof IShape] !== undefined)) {
            throw new Error(`Shape type '${shape.type}' cannot define a different shape property`);
        }
        switch (shape.type) {
            case "box": {
                const size = shape.box?.size ?? [1, 1, 1];
                if (!Array.isArray(size) || size.length !== 3 || size.some((value) => !Number.isFinite(value) || value <= 0)) {
                    throw new Error("Box shapes require three positive finite size values");
                }
                break;
            }
            case "sphere":
                if (!Number.isFinite(shape.sphere?.radius ?? 0.5) || (shape.sphere?.radius ?? 0.5) <= 0) {
                    throw new Error("Sphere shapes require a positive finite radius");
                }
                break;
            case "capsule":
            case "cylinder": {
                const parameters = shape[shape.type];
                const height = parameters?.height ?? (shape.type === "capsule" ? 1 : 2);
                const radiusTop = parameters?.radiusTop ?? 0.5;
                const radiusBottom = parameters?.radiusBottom ?? 0.5;
                if (
                    !Number.isFinite(height) ||
                    height <= 0 ||
                    !Number.isFinite(radiusTop) ||
                    radiusTop < 0 ||
                    !Number.isFinite(radiusBottom) ||
                    radiusBottom < 0 ||
                    (radiusTop === 0 && radiusBottom === 0)
                ) {
                    throw new Error(`${shape.type} shapes require a positive height and at least one positive finite radius`);
                }
                break;
            }
            case "plane": {
                const sizeX = shape.plane?.sizeX;
                const sizeZ = shape.plane?.sizeZ;
                if ((sizeX !== undefined && (!Number.isFinite(sizeX) || sizeX <= 0)) || (sizeZ !== undefined && (!Number.isFinite(sizeZ) || sizeZ <= 0))) {
                    throw new Error("Plane shape extents must be positive finite values");
                }
                break;
            }
            case "mesh":
            case "convexMesh":
                if (!shape[shape.type] || !Number.isInteger(shape[shape.type]?.mesh) || shape[shape.type]!.mesh < 0) {
                    throw new Error(`Shape type '${shape.type}' requires a valid mesh index`);
                }
                break;
        }

        let shapeIndex = this._shapeMap.get(shape);
        if (shapeIndex === undefined) {
            const shapes = (this._glTF.shapes ??= []);
            shapeIndex = shapes.length;
            shapes.push({
                type: shape.type,
                name: shape.name,
                extensions: shape.extensions,
                extras: shape.extras,
                box: shape.box,
                sphere: shape.sphere,
                capsule: shape.capsule,
                cylinder: shape.cylinder,
                plane: shape.plane,
                mesh: shape.mesh,
                convexMesh: shape.convexMesh,
            });
            this._shapeMap.set(shape, shapeIndex);
        }
        return shapeIndex;
    }

    private _validateExternalAssetReferences(): void {
        const files = this._glTF.files ?? [];
        const externalAssets = this._glTF.externalAssets ?? [];
        for (const [fileIndex, file] of files.entries()) {
            const hasUri = typeof file.uri === "string" && file.uri.length > 0;
            const hasBufferView = file.bufferView !== undefined;
            if (!file.mimeType || hasUri === hasBufferView) {
                throw new Error(`Invalid glTF file reference at index ${fileIndex}`);
            }
            if (hasBufferView && (!Number.isInteger(file.bufferView) || file.bufferView! < 0 || file.bufferView! >= (this._glTF.bufferViews?.length ?? 0))) {
                throw new Error(`File reference at index ${fileIndex} points to a missing buffer view`);
            }
            for (const alias of file.aliases ?? []) {
                if (!alias.alias || !Number.isInteger(alias.file) || alias.file < 0 || alias.file >= files.length) {
                    throw new Error(`File reference at index ${fileIndex} has an invalid alias`);
                }
            }
        }
        for (const [assetIndex, asset] of externalAssets.entries()) {
            const file = files[asset.file];
            if (!Number.isInteger(asset.file) || asset.file < 0 || !file) {
                throw new Error(`External asset at index ${assetIndex} references a missing file`);
            }
            if (file.mimeType !== "model/gltf+json" && file.mimeType !== "model/gltf-binary") {
                throw new Error(`External asset at index ${assetIndex} must reference a glTF file`);
            }
        }
    }

    private _validateShapeMeshReferences(): void {
        for (const shape of this._glTF.shapes ?? []) {
            if (shape.type !== "mesh" && shape.type !== "convexMesh") {
                continue;
            }
            const meshIndex = shape[shape.type]?.mesh;
            const mesh = meshIndex === undefined ? undefined : this._glTF.meshes?.[meshIndex];
            if (!mesh) {
                throw new Error(`Shape type '${shape.type}' references a missing mesh`);
            }
            if (mesh.primitives.length !== 1) {
                throw new Error(`Shape type '${shape.type}' requires a mesh with exactly one primitive`);
            }
            const primitive = mesh.primitives[0];
            const mode = primitive.mode ?? MeshPrimitiveMode.TRIANGLES;
            if (![MeshPrimitiveMode.TRIANGLES, MeshPrimitiveMode.TRIANGLE_STRIP, MeshPrimitiveMode.TRIANGLE_FAN].includes(mode)) {
                throw new Error(`Shape type '${shape.type}' requires a triangle-based mesh`);
            }
            if (primitive.attributes?.POSITION === undefined) {
                throw new Error(`Shape type '${shape.type}' requires a mesh with POSITION data`);
            }
        }
    }

    public async generateGLBAsync(glTFPrefix: string): Promise<GLTFData> {
        this._shouldUseGlb = true;
        const binaryBuffer = await this._generateBinaryAsync();
        this._extensionsOnExporting();
        const jsonText = this._generateJSON(binaryBuffer.byteLength);

        const glbFileName = glTFPrefix + ".glb";
        const glb3 = this._options.glbVersion === 3;
        const headerLength = glb3 ? 16 : 12;
        const chunkLengthPrefix = glb3 ? 16 : 8;
        let jsonLength = jsonText.length;
        let encodedJsonText;
        // Make use of TextEncoder when available
        if (typeof TextEncoder !== "undefined") {
            const encoder = new TextEncoder();
            encodedJsonText = encoder.encode(jsonText);
            jsonLength = encodedJsonText.length;
        }
        const jsonPadding = this._getPadding(jsonLength, glb3 ? 8 : 4);
        const binPadding = glb3 ? (this._additionalGLBChunks.length ? this._getPadding(binaryBuffer.byteLength, 8) : 0) : this._getPadding(binaryBuffer.byteLength);

        const additionalChunksByteLength = this._additionalGLBChunks.reduce(
            (total, chunk, index) =>
                total + chunkLengthPrefix + chunk.data.byteLength + (index + 1 < this._additionalGLBChunks.length ? this._getPadding(chunk.data.byteLength, 8) : 0),
            0
        );
        const byteLength = headerLength + 2 * chunkLengthPrefix + jsonLength + jsonPadding + binaryBuffer.byteLength + binPadding + additionalChunksByteLength;

        const dataWriter = new DataWriter(byteLength);

        // Header
        dataWriter.writeUInt32(0x46546c67); // "glTF"
        dataWriter.writeUInt32(this._options.glbVersion); // Version
        if (glb3) {
            dataWriter.writeUInt64(byteLength);
        } else {
            dataWriter.writeUInt32(byteLength);
        }

        if (glb3) {
            dataWriter.writeUInt32(0x4e4f534a); // "JSON"
            dataWriter.writeUInt32(0); // Plain encoding
            dataWriter.writeUInt64(jsonLength);
        } else {
            dataWriter.writeUInt32(jsonLength + jsonPadding);
            dataWriter.writeUInt32(0x4e4f534a); // "JSON"
        }

        // JSON chunk bytes
        if (encodedJsonText) {
            // If TextEncoder was available, we can simply copy the encoded array
            dataWriter.writeTypedArray(encodedJsonText);
        } else {
            const blankCharCode = "_".charCodeAt(0);
            for (let i = 0; i < jsonLength; ++i) {
                const charCode = jsonText.charCodeAt(i);
                // If the character doesn't fit into a single UTF-16 code unit, just put a blank character
                if (charCode != jsonText.codePointAt(i)) {
                    dataWriter.writeUInt8(blankCharCode);
                } else {
                    dataWriter.writeUInt8(charCode);
                }
            }
        }

        // JSON padding
        for (let i = 0; i < jsonPadding; ++i) {
            dataWriter.writeUInt8(glb3 ? 0 : 0x20);
        }

        if (glb3) {
            dataWriter.writeUInt32(0x004e4942); // "BIN"
            dataWriter.writeUInt32(0); // Plain encoding
            dataWriter.writeUInt64(binaryBuffer.byteLength);
        } else {
            dataWriter.writeUInt32(binaryBuffer.byteLength + binPadding);
            dataWriter.writeUInt32(0x004e4942); // "BIN"
        }

        // Binary chunk bytes
        dataWriter.writeTypedArray(binaryBuffer);

        // Binary padding
        for (let i = 0; i < binPadding; ++i) {
            dataWriter.writeUInt8(0);
        }

        for (let index = 0; index < this._additionalGLBChunks.length; index++) {
            const chunk = this._additionalGLBChunks[index];
            dataWriter.writeUInt32(chunk.type);
            dataWriter.writeUInt32(chunk.encoding);
            dataWriter.writeUInt64(chunk.data.byteLength);
            dataWriter.writeTypedArray(chunk.data);
            if (index + 1 < this._additionalGLBChunks.length) {
                const padding = this._getPadding(chunk.data.byteLength, 8);
                for (let i = 0; i < padding; i++) {
                    dataWriter.writeUInt8(0);
                }
            }
        }

        const container = new GLTFData();
        container.files[glbFileName] = new Blob([dataWriter.getOutputData()], { type: "application/octet-stream" });

        return container;
    }

    private _setNodeTransformation(node: INode, babylonTransformNode: TransformNode, convertToRightHanded: boolean): void {
        if (!babylonTransformNode.getPivotPoint().equalsWithEpsilon(DefaultTranslation, Epsilon)) {
            Tools.Warn("Pivot points are not supported in the glTF serializer");
        }

        if (!babylonTransformNode.position.equalsWithEpsilon(DefaultTranslation, Epsilon)) {
            const translation = TmpVectors.Vector3[0].copyFrom(babylonTransformNode.position);
            if (convertToRightHanded) {
                ConvertToRightHandedPosition(translation);
            }

            node.translation = translation.asArray();
        }

        if (!babylonTransformNode.scaling.equalsWithEpsilon(DefaultScale, Epsilon)) {
            node.scale = babylonTransformNode.scaling.asArray();
        }

        const rotationQuaternion =
            babylonTransformNode.rotationQuaternion?.clone() ||
            Quaternion.FromEulerAngles(babylonTransformNode.rotation.x, babylonTransformNode.rotation.y, babylonTransformNode.rotation.z);

        if (!rotationQuaternion.equalsWithEpsilon(DefaultRotation, Epsilon)) {
            if (convertToRightHanded) {
                ConvertToRightHandedRotation(rotationQuaternion);
            }

            node.rotation = rotationQuaternion.normalize().asArray();
        }
    }

    private _setCameraTransformation(node: INode, babylonCamera: TargetCamera, convertToRightHanded: boolean): void {
        // Camera types store rotation differently (e.g., ArcRotateCamera uses alpha/beta, others use rotationQuaternion).
        // Extract the transform from the world matrix instead of handling each case separately.
        const translation = TmpVectors.Vector3[0];
        const rotationQuaternion = TmpVectors.Quaternion[0];
        const cameraWorldMatrix = babylonCamera.getWorldMatrix();

        if (babylonCamera.parent) {
            // Camera.getWorldMatrix returns global coordinates. GLTF node must use local coordinates. If camera has parent we need to use local translation/rotation.
            const parentInvWorldMatrix = babylonCamera.parent.getWorldMatrix().invertToRef(TmpVectors.Matrix[0]);
            const cameraLocal = cameraWorldMatrix.multiplyToRef(parentInvWorldMatrix, TmpVectors.Matrix[1]);
            cameraLocal.decompose(undefined, rotationQuaternion, translation);
        } else {
            cameraWorldMatrix.decompose(undefined, rotationQuaternion, translation);
        }

        if (!translation.equalsWithEpsilon(DefaultTranslation, Epsilon)) {
            if (convertToRightHanded) {
                ConvertToRightHandedPosition(translation);
            }
            node.translation = translation.asArray();
        }

        if (convertToRightHanded) {
            ConvertToRightHandedRotation(rotationQuaternion);
        }

        // Left-handed scenes have cameras that always face Z+ (opposite of glTF's Z-).
        // Use scene coordinate system rather than convertToRightHanded, since some
        // cameras may not need convertToRightHanded but still need correction to face Z-.
        if (!this._babylonScene.useRightHandedSystem) {
            Rotate180Y(rotationQuaternion);
        }

        if (!rotationQuaternion.equalsWithEpsilon(DefaultRotation, Epsilon)) {
            node.rotation = rotationQuaternion.asArray();
        }
    }

    // Export babylon cameras to glTF cameras
    private _listAvailableCameras(): void {
        for (const camera of this._babylonScene.cameras) {
            const glTFCamera: ICamera = {
                type: camera.mode === Camera.PERSPECTIVE_CAMERA ? CameraType.PERSPECTIVE : CameraType.ORTHOGRAPHIC,
            };

            if (camera.name) {
                glTFCamera.name = camera.name;
            }

            if (glTFCamera.type === CameraType.PERSPECTIVE) {
                glTFCamera.perspective = {
                    aspectRatio: camera.getEngine().getAspectRatio(camera),
                    yfov: camera.fovMode === Camera.FOVMODE_VERTICAL_FIXED ? camera.fov : camera.fov * camera.getEngine().getAspectRatio(camera),
                    znear: camera.minZ,
                    zfar: camera.maxZ,
                };
            } else if (glTFCamera.type === CameraType.ORTHOGRAPHIC) {
                const halfWidth = camera.orthoLeft && camera.orthoRight ? 0.5 * (camera.orthoRight - camera.orthoLeft) : camera.getEngine().getRenderWidth() * 0.5;
                const halfHeight = camera.orthoBottom && camera.orthoTop ? 0.5 * (camera.orthoTop - camera.orthoBottom) : camera.getEngine().getRenderHeight() * 0.5;
                glTFCamera.orthographic = {
                    xmag: halfWidth,
                    ymag: halfHeight,
                    znear: camera.minZ,
                    zfar: camera.maxZ,
                };
            }
            this._camerasMap.set(camera, glTFCamera);
        }
    }

    // Cleanup unused cameras and assign index to nodes.
    private _exportAndAssignCameras(): void {
        const gltfCameras = Array.from(this._camerasMap.values());
        for (const gltfCamera of gltfCameras) {
            const usedNodes = this._nodesCameraMap.get(gltfCamera);
            if (usedNodes !== undefined) {
                this._cameras.push(gltfCamera);
                for (const node of usedNodes) {
                    node.camera = this._cameras.length - 1;
                }
            }
        }
    }

    // Collects all skins in a skins map so nodes can reference it during node parsing.
    private _listAvailableSkeletons(): void {
        for (const skeleton of this._babylonScene.skeletons) {
            if (skeleton.bones.length <= 0) {
                continue;
            }

            const skin: ISkin = { joints: [] };
            this._skinMap.set(skeleton, skin);
        }
    }

    private _exportAndAssignSkeletons(leftHandNodes: Set<Node>): void {
        const nodeParents = new Map<number, number>();
        const nodeIndices = new Map<INode, number>();
        if (this._options.gltfVersion === "2.1" && this._nodesSkinMap.size) {
            for (const [index, node] of this._nodes.entries()) {
                nodeIndices.set(node, index);
                for (const child of node.children ?? []) {
                    nodeParents.set(child, index);
                }
            }
        }

        for (const skeleton of this._babylonScene.skeletons) {
            if (skeleton.bones.length <= 0) {
                continue;
            }

            const skin = this._skinMap.get(skeleton);
            if (skin == undefined) {
                continue;
            }

            // The bones (joints) of a skeleton (skin) must be exported in the same order as they appear in vertex attributes,
            // which is indicated by getIndex and may not match a bone's index in skeleton.bones
            const boneIndexMap: { [index: number]: Bone } = {};
            let maxBoneIndex = -1;
            for (let i = 0; i < skeleton.bones.length; ++i) {
                const bone = skeleton.bones[i];
                const boneIndex = bone.getIndex() ?? i;
                if (boneIndex !== -1) {
                    boneIndexMap[boneIndex] = bone;
                    if (boneIndex > maxBoneIndex) {
                        maxBoneIndex = boneIndex;
                    }
                }
            }

            // Set joints indices to scene nodes.
            const inverseBindMatrices: Matrix[] = [];
            for (let boneIndex = 0; boneIndex <= maxBoneIndex; ++boneIndex) {
                const bone = boneIndexMap[boneIndex]; // Assumes no gaps in bone indices
                const transformNode = bone.getTransformNode();
                const nodeIndex = transformNode ? this._nodeMap.get(transformNode) : undefined;
                if (nodeIndex === undefined) {
                    Tools.Warn("Exporting a bone without a linked transform node is currently unsupported.");
                    continue; // The indices may be out-of-sync after this and break the skinning.
                }
                skin.joints.push(nodeIndex);

                const boneMatrix = bone.getAbsoluteInverseBindMatrix().clone();
                if (leftHandNodes.has(transformNode!)) {
                    ConvertToRightHandedTransformMatrix(boneMatrix);
                }
                inverseBindMatrices.push(boneMatrix);
            }

            // Nodes that use this skin.
            const skinnedNodes = this._nodesSkinMap.get(skin);

            // Only export the skin if it has at least one joint and is used by a mesh.
            if (skin.joints.length > 0 && skinnedNodes !== undefined) {
                if (nodeIndices.size) {
                    const jointAncestors = [...skin.joints.slice(1), ...skinnedNodes.map((node) => nodeParents.get(nodeIndices.get(node)!))];
                    let root: number | undefined = skin.joints[0];
                    for (const index of jointAncestors) {
                        const ancestors = new Set<number>();
                        for (let ancestor = index; ancestor !== undefined; ancestor = nodeParents.get(ancestor)) {
                            ancestors.add(ancestor);
                        }
                        while (root !== undefined && !ancestors.has(root)) {
                            root = nodeParents.get(root);
                        }
                        if (root === undefined) {
                            break;
                        }
                    }
                    skin.skeleton = root;
                }
                const inverseBindMatricesData = new Float32Array(inverseBindMatrices.length * 16); // Always a 4 x 4 matrix of 32 bit float
                inverseBindMatrices.forEach((mat: Matrix, index: number) => {
                    inverseBindMatricesData.set(mat.m, index * 16);
                });

                const bufferView = this._bufferManager.createBufferView(inverseBindMatricesData);
                this._accessors.push(this._bufferManager.createAccessor(bufferView, AccessorType.MAT4, AccessorComponentType.FLOAT, inverseBindMatrices.length));
                skin.inverseBindMatrices = this._accessors.length - 1;

                this._skins.push(skin);
                const skinIndex = this._skins.length - 1;
                for (const skinnedNode of skinnedNodes) {
                    skinnedNode.skin = skinIndex;
                }
            }
        }
    }

    private async _exportSceneAsync(): Promise<void> {
        const scene: IScene = { nodes: [] };

        // Scene metadata
        if (this._babylonScene.metadata) {
            const extras = this._options.metadataSelector(this._babylonScene.metadata);
            if (extras) {
                scene.extras = extras;
            }
        }

        //  TODO:
        //  deal with this from the loader:
        //  babylonMaterial.invertNormalMapX = !this._babylonScene.useRightHandedSystem;
        //  babylonMaterial.invertNormalMapY = this._babylonScene.useRightHandedSystem;

        const rootNodesRH = new Array<Node>();
        const rootNodesLH = new Array<Node>();
        const rootNoopNodesRH = new Array<Node>();
        const removeNoopRootNodes =
            this._options.removeNoopRootNodes &&
            !this._options.khrInteractivity &&
            !this._options.nodeVisibility &&
            !this._options.nodeBoundingVolume &&
            !this._options.uniqueIds &&
            !this._options.preserveNodeUniqueIds &&
            !this._options.nodeExternalAsset;

        if (this._options.nodeVisibility || this._options.nodeBoundingVolume) {
            const sceneNodes = this._babylonScene.getNodes();
            const nodeSet = new Set(sceneNodes);
            for (const babylonNode of sceneNodes) {
                const source: { node: Node; parent: Nullable<Node> } | undefined = babylonNode._internalMetadata?.gltf?.skinSource;
                if (!source) {
                    continue;
                }
                if (!nodeSet.has(source.node)) {
                    throw new Error(`Cannot export authored properties for skinned node ${babylonNode.name}: its authored node is missing.`);
                }
                if (babylonNode.parent !== source.parent || source.node === babylonNode || source.node.isDescendantOf(babylonNode)) {
                    throw new Error(`Cannot export authored properties for skinned node ${babylonNode.name}: its hierarchy has changed since loading.`);
                }
                this._skinnedNodeOwners.set(babylonNode, source.node);
                const children = this._skinnedNodeChildren.get(source.node) ?? [];
                children.push(babylonNode);
                this._skinnedNodeChildren.set(source.node, children);
            }
        }

        // Collect root nodes targeted by animation groups so we preserve them during noop removal.
        let animGroupTargets: Set<Node> | undefined;
        if (removeNoopRootNodes && !this._options.includeCoordinateSystemConversionNodes) {
            for (const animationGroup of this._babylonScene.animationGroups) {
                for (const targetedAnimation of animationGroup.targetedAnimations) {
                    const target = targetedAnimation.target;
                    if (target instanceof TransformNode && !target.parent) {
                        (animGroupTargets ??= new Set()).add(target);
                    }
                }
            }
        }

        for (const rootNode of this._babylonScene.rootNodes) {
            const animations = rootNode.animations;
            const hasAnimations = (!!animations && animations.length > 0) || animGroupTargets?.has(rootNode);
            if (removeNoopRootNodes && !this._options.includeCoordinateSystemConversionNodes && IsNoopNode(rootNode, this._babylonScene.useRightHandedSystem) && !hasAnimations) {
                rootNoopNodesRH.push(...rootNode.getChildren());
            } else if (this._babylonScene.useRightHandedSystem) {
                rootNodesRH.push(rootNode);
            } else {
                rootNodesLH.push(rootNode);
            }
        }

        this._listAvailableCameras();
        this._listAvailableSkeletons();

        const stateLH = new ExporterState(true, false);
        scene.nodes.push(...(await this._exportNodesAsync(rootNodesLH, stateLH)));
        const stateRH = new ExporterState(false, false);
        scene.nodes.push(...(await this._exportNodesAsync(rootNodesRH, stateRH)));
        const noopRH = new ExporterState(false, true);
        scene.nodes.push(...(await this._exportNodesAsync(rootNoopNodesRH, noopRH)));

        if (scene.nodes.length) {
            this._scenes.push(scene);
        }

        this._exportAndAssignCameras();
        this._exportAndAssignSkeletons(stateLH.getNodesSet());

        if (this._babylonScene.animationGroups.length) {
            _GLTFAnimation._CreateNodeAndMorphAnimationFromAnimationGroups(
                this._babylonScene,
                this._animations,
                this._nodeMap,
                this._bufferManager,
                this._bufferViews,
                this._accessors,
                this._animationSampleRate,
                stateLH.getNodesSet(),
                this._options.shouldExportAnimation,
                this._animationGroupMap,
                this._options.nodeVisibilityAnimationTarget,
                (nodeIndex) => {
                    this._nodes[nodeIndex].visible ??= true;
                }
            );
        }
    }

    /** @internal */
    public _getNodeIndex(node: Node): number | undefined {
        return this._nodeMap.get(node);
    }

    /** @internal */
    public _getAnimationIndex(animationGroup: AnimationGroup): number | undefined {
        return this._animationGroupMap.get(animationGroup);
    }

    /** @internal */
    public _getCameraIndex(camera: Camera): number | undefined {
        const glTFCamera = this._camerasMap.get(camera);
        if (!glTFCamera) {
            return undefined;
        }
        const index = this._cameras.indexOf(glTFCamera);
        return index >= 0 ? index : undefined;
    }

    /** @internal */
    public _getMaterialIndex(material: Material): number | undefined {
        return this._materialMap.get(material);
    }

    /** @internal */
    public _getRootIndex(collection: KhrInteractivityRootCollection, entity: object): number | undefined {
        switch (collection) {
            case "nodes":
                return this._getNodeIndex(entity as Node);
            case "animations":
                return this._getAnimationIndex(entity as AnimationGroup);
            case "cameras":
                return this._getCameraIndex(entity as Camera);
            case "materials":
                return this._getMaterialIndex(entity as Material);
            case "meshes": {
                const nodeIndex = this._getNodeIndex(entity as Node);
                return nodeIndex === undefined ? undefined : this._nodes[nodeIndex]?.mesh;
            }
            case "textures":
                return this._materialExporter.getTextureInfo(entity as BaseTexture)?.index;
            case "images": {
                const textureIndex = this._materialExporter.getTextureInfo(entity as BaseTexture)?.index;
                if (textureIndex === undefined) {
                    return undefined;
                }
                const texture = this._textures[textureIndex];
                for (const extensionName of ["KHR_texture_basisu", "EXT_texture_webp", "EXT_texture_avif"]) {
                    const source = (texture?.extensions?.[extensionName] as { source?: unknown } | undefined)?.source;
                    if (typeof source === "number") {
                        return source;
                    }
                }
                return texture?.source;
            }
            case "samplers": {
                const textureIndex = this._materialExporter.getTextureInfo(entity as BaseTexture)?.index;
                return textureIndex === undefined ? undefined : this._textures[textureIndex]?.sampler;
            }
            case "skins": {
                const skin = this._skinMap.get(entity as Skeleton);
                const index = skin ? this._skins.indexOf(skin) : -1;
                return index >= 0 ? index : undefined;
            }
            case "scenes":
                return entity === this._babylonScene && this._scenes.length > 0 ? 0 : undefined;
        }
    }

    /** @internal */
    public _setNodeExtension(nodeIndex: number, extensionName: string, value: unknown): void {
        const node = this._nodes[nodeIndex];
        if (!node) {
            throw new Error(`Cannot write ${extensionName}: glTF node ${nodeIndex} does not exist.`);
        }
        node.extensions ||= {};
        node.extensions[extensionName] = value;
    }

    private _shouldExportNode(babylonNode: Node): boolean {
        let result = this._shouldExportNodeMap.get(babylonNode);

        if (result === undefined) {
            result = this._options.shouldExportNode(babylonNode);
            this._shouldExportNodeMap.set(babylonNode, result);
        }

        return result;
    }

    private async _exportNodesAsync(babylonRootNodes: Node[], state: ExporterState): Promise<number[]> {
        const nodes = new Array<number>();

        this._exportBuffers(babylonRootNodes, state);

        for (const babylonNode of babylonRootNodes) {
            // eslint-disable-next-line no-await-in-loop
            await this._exportNodeAsync(babylonNode, nodes, state);
        }

        return nodes;
    }

    private _collectBuffers(
        babylonNode: Node,
        bufferToVertexBuffersMap: Map<Buffer, VertexBuffer[]>,
        vertexBufferToMeshesMap: Map<VertexBuffer, AbstractMesh[]>,
        morphTargetsToMeshesMap: Map<MorphTarget, AbstractMesh[]>,
        state: ExporterState
    ): void {
        if (this._shouldExportNode(babylonNode) && babylonNode instanceof AbstractMesh && babylonNode.geometry) {
            const vertexBuffers = babylonNode.geometry.getVertexBuffers();
            if (vertexBuffers) {
                for (const kind in vertexBuffers) {
                    if (!IsStandardVertexAttribute(kind)) {
                        continue;
                    }
                    const vertexBuffer = vertexBuffers[kind];
                    state.setHasVertexColorAlpha(vertexBuffer, babylonNode.hasVertexAlpha);
                    const buffer = vertexBuffer._buffer;
                    const vertexBufferArray = bufferToVertexBuffersMap.get(buffer) || [];
                    bufferToVertexBuffersMap.set(buffer, vertexBufferArray);
                    if (vertexBufferArray.indexOf(vertexBuffer) === -1) {
                        vertexBufferArray.push(vertexBuffer);
                    }

                    const meshes = vertexBufferToMeshesMap.get(vertexBuffer) || [];
                    vertexBufferToMeshesMap.set(vertexBuffer, meshes);
                    if (meshes.indexOf(babylonNode) === -1) {
                        meshes.push(babylonNode);
                    }
                }
            }

            const morphTargetManager = babylonNode.morphTargetManager;

            if (morphTargetManager) {
                for (let morphIndex = 0; morphIndex < morphTargetManager.numTargets; morphIndex++) {
                    const morphTarget = morphTargetManager.getTarget(morphIndex);

                    const meshes = morphTargetsToMeshesMap.get(morphTarget) || [];
                    morphTargetsToMeshesMap.set(morphTarget, meshes);
                    if (meshes.indexOf(babylonNode) === -1) {
                        meshes.push(babylonNode);
                    }
                }
            }
        }

        for (const babylonChildNode of babylonNode.getChildren()) {
            this._collectBuffers(babylonChildNode, bufferToVertexBuffersMap, vertexBufferToMeshesMap, morphTargetsToMeshesMap, state);
        }
    }

    private _exportBuffers(babylonRootNodes: Node[], state: ExporterState): void {
        const bufferToVertexBuffersMap = new Map<Buffer, VertexBuffer[]>();
        const vertexBufferToMeshesMap = new Map<VertexBuffer, AbstractMesh[]>();
        const morphTargetsMeshesMap = new Map<MorphTarget, AbstractMesh[]>();

        for (const babylonNode of babylonRootNodes) {
            this._collectBuffers(babylonNode, bufferToVertexBuffersMap, vertexBufferToMeshesMap, morphTargetsMeshesMap, state);
        }

        const buffers = Array.from(bufferToVertexBuffersMap.keys());

        for (const buffer of buffers) {
            const data = buffer.getData();
            if (!data) {
                throw new Error("Buffer data is not available");
            }

            const vertexBuffers = bufferToVertexBuffersMap.get(buffer);

            if (!vertexBuffers) {
                continue;
            }

            const byteStride = vertexBuffers[0].byteStride;
            if (vertexBuffers.some((vertexBuffer) => vertexBuffer.byteStride !== byteStride)) {
                throw new Error("Vertex buffers pointing to the same buffer must have the same byte stride");
            }

            const bytes = DataArrayToUint8Array(data).slice();

            // Apply normalizations and color corrections to buffer data in-place.
            for (const vertexBuffer of vertexBuffers) {
                const meshes = vertexBufferToMeshesMap.get(vertexBuffer)!;
                const { byteOffset, byteStride, componentCount, type, count, normalized, kind } = GetVertexBufferInfo(vertexBuffer, meshes);

                switch (kind) {
                    // Normalize normals and tangents.
                    case VertexBuffer.NormalKind:
                    case VertexBuffer.TangentKind: {
                        EnumerateFloatValues(bytes, byteOffset, byteStride, componentCount, type, count, normalized, (values) => {
                            const length = Math.sqrt(values[0] * values[0] + values[1] * values[1] + values[2] * values[2]);
                            if (length > 0) {
                                const invLength = 1 / length;
                                values[0] *= invLength;
                                values[1] *= invLength;
                                values[2] *= invLength;
                            }
                        });
                        break;
                    }
                    // Convert StandardMaterial vertex colors from gamma to linear space.
                    case VertexBuffer.ColorKind: {
                        const stdMaterialCount = meshes.filter((mesh) => mesh.material instanceof StandardMaterial || mesh.material == null).length;
                        if (stdMaterialCount == 0) {
                            break; // Buffer not used by StandardMaterials, so no conversion needed.
                        }
                        // TODO: Implement this case.
                        if (stdMaterialCount != meshes.length) {
                            Logger.Warn("Not converting vertex color space, as buffer is shared by StandardMaterials and other material types. Results may look incorrect.");
                            break;
                        }
                        if (type == VertexBuffer.UNSIGNED_BYTE) {
                            Logger.Warn("Converting uint8 vertex colors to linear space. Results may look incorrect.");
                        }

                        const vertexData3 = new Color3();
                        const vertexData4 = new Color4();
                        const useExactSrgbConversions = this._babylonScene.getEngine().useExactSrgbConversions;

                        EnumerateFloatValues(bytes, byteOffset, byteStride, componentCount, type, count, normalized, (values) => {
                            // Using separate Color3 and Color4 objects to ensure the right functions are called.
                            if (values.length === 3) {
                                vertexData3.fromArray(values, 0);
                                vertexData3.toLinearSpaceToRef(vertexData3, useExactSrgbConversions);
                                vertexData3.toArray(values, 0);
                            } else {
                                vertexData4.fromArray(values, 0);
                                vertexData4.toLinearSpaceToRef(vertexData4, useExactSrgbConversions);
                                vertexData4.toArray(values, 0);
                            }
                        });
                    }
                }
            }

            // Perform coordinate conversions, if needed, to buffer data in-place (only for positions, normals and tangents).
            if (state.convertToRightHanded) {
                for (const vertexBuffer of vertexBuffers) {
                    const meshes = vertexBufferToMeshesMap.get(vertexBuffer)!;
                    const { byteOffset, byteStride, componentCount, type, count, normalized, kind } = GetVertexBufferInfo(vertexBuffer, meshes);

                    switch (kind) {
                        case VertexBuffer.PositionKind:
                        case VertexBuffer.NormalKind:
                        case VertexBuffer.TangentKind: {
                            EnumerateFloatValues(bytes, byteOffset, byteStride, componentCount, type, count, normalized, (values) => {
                                values[0] = -values[0];
                            });
                        }
                    }
                }

                // Save converted bytes for min/max computation.
                state.convertedToRightHandedBuffers.set(buffer, bytes);
            }

            // Create buffer view, but defer accessor creation for later. Instead, track it via ExporterState.
            const bufferView = this._bufferManager.createBufferView(bytes, byteStride);
            state.setVertexBufferView(buffer, bufferView);

            const floatMatricesIndices = new Map<VertexBuffer, FloatArray>();

            // If buffers are of type MatricesIndicesKind and have float values, we need to create a new buffer instead.
            for (const vertexBuffer of vertexBuffers) {
                const meshes = vertexBufferToMeshesMap.get(vertexBuffer)!;
                const { kind, totalVertices } = GetVertexBufferInfo(vertexBuffer, meshes);
                switch (kind) {
                    case VertexBuffer.MatricesIndicesKind:
                    case VertexBuffer.MatricesIndicesExtraKind: {
                        if (vertexBuffer.type == VertexBuffer.FLOAT) {
                            const floatData = vertexBuffer.getFloatData(totalVertices);
                            if (floatData !== null) {
                                floatMatricesIndices.set(vertexBuffer, floatData);
                            }
                        }
                    }
                }
            }

            if (floatMatricesIndices.size !== 0) {
                Logger.Warn(
                    `Joint indices conversion needed: some joint indices are stored as floats in Babylon but GLTF requires UNSIGNED BYTES. We will perform the conversion but this might lead to unused data in the buffer.`
                );
            }

            const floatArrayVertexBuffers = Array.from(floatMatricesIndices.keys());

            for (const vertexBuffer of floatArrayVertexBuffers) {
                const array = floatMatricesIndices.get(vertexBuffer);

                if (!array) {
                    continue;
                }

                const is16Bit = FloatsNeed16BitInteger(array);
                const newArray = new (is16Bit ? Uint16Array : Uint8Array)(array.length);
                for (let index = 0; index < array.length; index++) {
                    newArray[index] = array[index];
                }
                const bufferView = this._bufferManager.createBufferView(newArray, 4 * (is16Bit ? 2 : 1));
                state.setRemappedBufferView(buffer, vertexBuffer, bufferView);
            }
        }

        // Build morph targets buffers
        const morphTargets = Array.from(morphTargetsMeshesMap.keys());

        for (const morphTarget of morphTargets) {
            const meshes = morphTargetsMeshesMap.get(morphTarget);

            if (!meshes) {
                continue;
            }

            const glTFMorphTarget = BuildMorphTargetBuffers(morphTarget, meshes[0], this._bufferManager, this._bufferViews, this._accessors, state.convertToRightHanded);

            for (const mesh of meshes) {
                state.bindMorphDataToMesh(mesh, glTFMorphTarget);
            }
        }
    }

    /**
     * Processes a node to be exported to the glTF file
     * @returns A promise that resolves once the node has been exported
     * @internal
     */
    private async _exportNodeAsync(babylonNode: Node, parentNodeChildren: Array<number>, state: ExporterState, fromSkinOwner = false): Promise<void> {
        if (!fromSkinOwner && this._skinnedNodeOwners.has(babylonNode)) {
            return;
        }
        let nodeIndex = this._nodeMap.get(babylonNode);
        if (nodeIndex !== undefined) {
            if (!parentNodeChildren.includes(nodeIndex)) {
                parentNodeChildren.push(nodeIndex);
            }
            return;
        }

        const node = await this._createNodeAsync(babylonNode, state);

        if (node) {
            nodeIndex = this._nodes.length;
            this._nodes.push(node);
            this._nodeMap.set(babylonNode, nodeIndex);
            state.pushExportedNode(babylonNode);
            parentNodeChildren.push(nodeIndex);

            // Process node's animations once the node has been added to nodeMap (TODO: This should be refactored)
            const runtimeGLTFAnimation: IAnimation = {
                name: "runtime animations",
                channels: [],
                samplers: [],
            };
            const idleGLTFAnimations: IAnimation[] = [];

            if (!this._babylonScene.animationGroups.length) {
                _GLTFAnimation._CreateMorphTargetAnimationFromMorphTargetAnimations(
                    babylonNode,
                    runtimeGLTFAnimation,
                    idleGLTFAnimations,
                    this._nodeMap,
                    this._nodes,
                    this._bufferManager,
                    this._bufferViews,
                    this._accessors,
                    this._animationSampleRate,
                    state.convertToRightHanded,
                    this._options.shouldExportAnimation
                );
                if (babylonNode.animations.length) {
                    _GLTFAnimation._CreateNodeAnimationFromNodeAnimations(
                        babylonNode,
                        runtimeGLTFAnimation,
                        idleGLTFAnimations,
                        this._nodeMap,
                        this._nodes,
                        this._bufferManager,
                        this._bufferViews,
                        this._accessors,
                        this._animationSampleRate,
                        state.convertToRightHanded,
                        this._options.shouldExportAnimation
                    );
                }
            }

            if (runtimeGLTFAnimation.channels.length && runtimeGLTFAnimation.samplers.length) {
                this._animations.push(runtimeGLTFAnimation);
            }
            idleGLTFAnimations.forEach((idleGLTFAnimation) => {
                if (idleGLTFAnimation.channels.length && idleGLTFAnimation.samplers.length) {
                    this._animations.push(idleGLTFAnimation);
                }
            });
        }

        // Begin processing child nodes once parent has been added to the node list
        const children = node ? [] : parentNodeChildren;
        for (const babylonChildNode of babylonNode.getChildren()) {
            // eslint-disable-next-line no-await-in-loop
            await this._exportNodeAsync(babylonChildNode, children, state);
        }
        for (const skinnedNode of this._skinnedNodeChildren.get(babylonNode) ?? []) {
            // eslint-disable-next-line no-await-in-loop
            await this._exportNodeAsync(skinnedNode, children, state, true);
        }

        if (node && children.length) {
            node.children = children;
        }
    }

    /**
     * Creates a glTF node from a Babylon.js node. If skipped, returns null.
     * @internal
     */
    private async _createNodeAsync(babylonNode: Node, state: ExporterState): Promise<Nullable<INode>> {
        if (!this._shouldExportNode(babylonNode)) {
            return null;
        }

        const node: INode = {};

        if (this._options.nodeVisibility) {
            const visible = this._options.nodeVisibility(babylonNode);
            if (visible !== undefined && typeof visible !== "boolean") {
                throw new Error(`Invalid visibility for node ${babylonNode.name}`);
            }
            node.visible = visible;
        }

        const externalAsset = this._options.nodeExternalAsset?.(babylonNode);
        if (externalAsset !== undefined) {
            if (!Number.isInteger(externalAsset) || externalAsset < 0 || externalAsset >= (this._options.externalAssets?.length ?? 0)) {
                throw new Error(`Invalid external asset index for node ${babylonNode.name}`);
            }
            node.externalAsset = externalAsset;
        }

        const boundingVolume = this._options.nodeBoundingVolume?.(babylonNode);
        if (boundingVolume !== undefined) {
            if (!boundingVolume?.shape) {
                throw new Error(`Invalid bounding volume for node ${babylonNode.name}`);
            }
            const shape = boundingVolume.shape;
            const values = shape.type === "box" ? (shape.box?.size ?? [1, 1, 1]) : shape.type === "sphere" ? [shape.sphere?.radius ?? 0.5] : [];
            if (
                (shape.type !== "box" && shape.type !== "sphere") ||
                !Array.isArray(values) ||
                (shape.type === "box" && values.length !== 3) ||
                values.some((value) => !Number.isFinite(value) || value <= 0) ||
                (shape.type === "box" ? !!shape.sphere : !!shape.box) ||
                !!shape.capsule ||
                !!shape.cylinder ||
                !!shape.plane ||
                !!shape.mesh ||
                !!shape.convexMesh ||
                !!shape.extensions ||
                !!shape.box?.extensions ||
                !!shape.sphere?.extensions
            ) {
                throw new Error(`Invalid bounding volume shape for node ${babylonNode.name}`);
            }
            const translation = boundingVolume.translation?.clone();
            const rotation = boundingVolume.rotation?.clone();
            const scale = boundingVolume.scale?.clone();
            if (
                [translation?.asArray(), rotation?.asArray(), scale?.asArray()].some((components) => components?.some((value) => !Number.isFinite(value))) ||
                (rotation && rotation.lengthSquared() === 0)
            ) {
                throw new Error(`Invalid bounding volume transform for node ${babylonNode.name}`);
            }
            if (state.convertToRightHanded) {
                if (translation) {
                    ConvertToRightHandedPosition(translation);
                }
                if (rotation) {
                    ConvertToRightHandedRotation(rotation);
                }
            }
            const shapeIndex = this.addShape(shape);
            node.boundingVolume = {
                shape: shapeIndex,
                translation: translation?.asArray(),
                rotation: rotation?.normalize().asArray(),
                scale: scale?.asArray(),
            };
        }

        if (babylonNode.name) {
            node.name = babylonNode.name;
        }

        // Node metadata
        if (babylonNode.metadata) {
            const extras = this._options.metadataSelector(babylonNode.metadata);
            if (extras) {
                node.extras = extras;
            }
        }

        if (babylonNode instanceof TransformNode) {
            this._setNodeTransformation(node, babylonNode, state.convertToRightHanded);

            if (babylonNode instanceof AbstractMesh) {
                const babylonMesh = babylonNode instanceof InstancedMesh ? babylonNode.sourceMesh : (babylonNode as Mesh);
                if (babylonMesh.subMeshes && babylonMesh.subMeshes.length > 0) {
                    node.mesh = await this._exportMeshAsync(babylonMesh, state);
                }

                if (babylonNode.skeleton) {
                    const skin = this._skinMap.get(babylonNode.skeleton);

                    if (skin !== undefined) {
                        if (this._nodesSkinMap.get(skin) === undefined) {
                            this._nodesSkinMap.set(skin, []);
                        }

                        this._nodesSkinMap.get(skin)?.push(node);
                    }
                }
            }
        }

        if (babylonNode instanceof TargetCamera) {
            const gltfCamera = this._camerasMap.get(babylonNode);

            if (gltfCamera) {
                if (this._nodesCameraMap.get(gltfCamera) === undefined) {
                    this._nodesCameraMap.set(gltfCamera, []);
                }

                this._setCameraTransformation(node, babylonNode, state.convertToRightHanded);

                // If a parent node exists and can be collapsed, merge their transformations and mark the parent as the camera-containing node.
                const parentBabylonNode = babylonNode.parent;
                if (
                    !this._options.nodeVisibility &&
                    !this._options.nodeBoundingVolume &&
                    !this._options.uniqueIds &&
                    !this._options.preserveNodeUniqueIds &&
                    !this._options.nodeExternalAsset &&
                    parentBabylonNode !== null &&
                    IsChildCollapsible(babylonNode, parentBabylonNode)
                ) {
                    const parentNodeIndex = this._nodeMap.get(parentBabylonNode);
                    if (parentNodeIndex !== undefined) {
                        const parentNode = this._nodes[parentNodeIndex];
                        CollapseChildIntoParent(node, parentNode);
                        this._nodesCameraMap.get(gltfCamera)?.push(parentNode);
                        return null; // Skip exporting the original child node
                    }
                }

                this._nodesCameraMap.get(gltfCamera)?.push(node);
            }
        }

        // Apply extensions to the node. If this resolves to null, it means we should skip exporting this node
        const processedNode = await this._extensionsPostExportNodeAsync("exportNodeAsync", node, babylonNode, this._nodeMap, state.convertToRightHanded);
        if (!processedNode) {
            Logger.Warn(`Not exporting node ${babylonNode.name}`);
            return null;
        }

        return node;
    }

    private _exportIndices(
        indices: Nullable<IndicesArray>,
        is32Bits: boolean,
        start: number,
        count: number,
        offset: number,
        fillMode: number,
        sideOrientation: number,
        state: ExporterState,
        primitive: IMeshPrimitive
    ): void {
        let indicesToExport = null;

        primitive.mode = GetPrimitiveMode(fillMode);

        // Flip indices if triangle winding order is not CCW, as glTF is always CCW.
        const flip = sideOrientation !== Material.CounterClockWiseSideOrientation && IsTriangleFillMode(fillMode);
        if (flip) {
            if (fillMode === Material.TriangleStripDrawMode || fillMode === Material.TriangleFanDrawMode) {
                throw new Error("Triangle strip/fan fill mode is not implemented");
            }

            const newIndices = is32Bits ? new Uint32Array(count) : new Uint16Array(count);

            if (indices) {
                for (let i = 0; i + 2 < count; i += 3) {
                    newIndices[i] = indices[start + i] + offset;
                    newIndices[i + 1] = indices[start + i + 2] + offset;
                    newIndices[i + 2] = indices[start + i + 1] + offset;
                }
            } else {
                for (let i = 0; i + 2 < count; i += 3) {
                    newIndices[i] = i;
                    newIndices[i + 1] = i + 2;
                    newIndices[i + 2] = i + 1;
                }
            }

            indicesToExport = newIndices;
        } else if (indices && offset !== 0) {
            const newIndices = is32Bits ? new Uint32Array(count) : new Uint16Array(count);
            for (let i = 0; i < count; i++) {
                newIndices[i] = indices[start + i] + offset;
            }

            indicesToExport = newIndices;
        } else if (indices) {
            indicesToExport = IndicesArrayToTypedSubarray(indices, start, count, is32Bits);
        }

        if (indicesToExport) {
            let accessorIndex = state.getIndicesAccessor(indices, start, count, offset, flip);
            if (accessorIndex === undefined) {
                const bufferView = this._bufferManager.createBufferView(indicesToExport);
                const componentType = is32Bits ? AccessorComponentType.UNSIGNED_INT : AccessorComponentType.UNSIGNED_SHORT;
                this._accessors.push(this._bufferManager.createAccessor(bufferView, AccessorType.SCALAR, componentType, count, 0));
                accessorIndex = this._accessors.length - 1;
                state.setIndicesAccessor(indices, start, count, offset, flip, accessorIndex);
            }

            primitive.indices = accessorIndex;
        }
    }

    private _exportVertexBuffer(vertexBuffer: VertexBuffer, babylonMaterial: Material, start: number, count: number, state: ExporterState, primitive: IMeshPrimitive): void {
        const kind = vertexBuffer.getKind();

        if (!IsStandardVertexAttribute(kind)) {
            return;
        }

        if (kind.startsWith("uv") && !this._options.exportUnusedUVs) {
            if (!babylonMaterial || !this._materialNeedsUVsSet.has(babylonMaterial)) {
                return;
            }
        }

        let accessorIndex = state.getVertexAccessor(vertexBuffer, start, count);

        if (accessorIndex === undefined) {
            // Get min/max from converted or original data.
            const data = state.convertedToRightHandedBuffers.get(vertexBuffer._buffer) || vertexBuffer._buffer.getData()!;
            const minMax = kind === VertexBuffer.PositionKind ? GetMinMax(data, vertexBuffer, start, count) : undefined;

            // For the remapped buffer views we created for float matrices indices, make sure to use their updated information.
            const isFloatMatricesIndices =
                (kind === VertexBuffer.MatricesIndicesKind || kind === VertexBuffer.MatricesIndicesExtraKind) && vertexBuffer.type === VertexBuffer.FLOAT;

            const vertexBufferType = isFloatMatricesIndices ? VertexBuffer.UNSIGNED_BYTE : vertexBuffer.type;
            const vertexBufferNormalized = isFloatMatricesIndices ? undefined : vertexBuffer.normalized;
            const bufferView = isFloatMatricesIndices ? state.getRemappedBufferView(vertexBuffer._buffer, vertexBuffer)! : state.getVertexBufferView(vertexBuffer._buffer)!;

            const byteOffset = vertexBuffer.byteOffset + start * vertexBuffer.byteStride;
            this._accessors.push(
                this._bufferManager.createAccessor(
                    bufferView,
                    GetAccessorType(kind, state.hasVertexColorAlpha(vertexBuffer)),
                    vertexBufferType,
                    count,
                    byteOffset,
                    minMax,
                    vertexBufferNormalized // TODO: Find other places where this is needed.
                )
            );
            accessorIndex = this._accessors.length - 1;
            state.setVertexAccessor(vertexBuffer, start, count, accessorIndex);
        }

        primitive.attributes[GetAttributeType(kind)] = accessorIndex;
    }

    private async _exportMaterialAsync(babylonMaterial: Material, vertexBuffers: { [kind: string]: VertexBuffer }, subMesh: SubMesh, primitive: IMeshPrimitive): Promise<void> {
        let materialIndex = this._materialMap.get(babylonMaterial);
        if (materialIndex === undefined) {
            const hasUVs = vertexBuffers && Object.keys(vertexBuffers).some((kind) => kind.startsWith("uv"));
            babylonMaterial = babylonMaterial instanceof MultiMaterial ? babylonMaterial.subMaterials[subMesh.materialIndex]! : babylonMaterial;
            if (babylonMaterial instanceof PBRBaseMaterial) {
                materialIndex = await this._materialExporter.exportPBRMaterialAsync(babylonMaterial, hasUVs);
            } else if (babylonMaterial instanceof StandardMaterial) {
                materialIndex = await this._materialExporter.exportStandardMaterialAsync(babylonMaterial, hasUVs);
            } else if (babylonMaterial instanceof OpenPBRMaterial) {
                materialIndex = await this._materialExporter.exportOpenPBRMaterialAsync(babylonMaterial, hasUVs);
            } else {
                Logger.Warn(`Unsupported material '${babylonMaterial.name}' with type ${babylonMaterial.getClassName()}`);
                return;
            }

            this._materialMap.set(babylonMaterial, materialIndex);
        }

        primitive.material = materialIndex;
    }

    private async _exportMeshAsync(babylonMesh: Mesh, state: ExporterState): Promise<number> {
        let meshIndex = state.getMesh(babylonMesh);
        if (meshIndex !== undefined) {
            return meshIndex;
        }

        const mesh: IMesh = { primitives: [] };
        meshIndex = this._meshes.length;
        this._meshes.push(mesh);
        state.setMesh(babylonMesh, meshIndex);

        const indices = babylonMesh.isUnIndexed ? null : babylonMesh.getIndices();
        const vertexBuffers = babylonMesh.geometry?.getVertexBuffers();
        const morphTargets = state.getMorphTargetsFromMesh(babylonMesh);

        const isLinesMesh = babylonMesh instanceof LinesMesh;
        const isGreasedLineMesh = babylonMesh instanceof GreasedLineBaseMesh;

        const subMeshes = babylonMesh.subMeshes;
        if (vertexBuffers && subMeshes && subMeshes.length > 0) {
            for (const subMesh of subMeshes) {
                const primitive: IMeshPrimitive = { attributes: {} };

                const babylonMaterial = subMesh.getMaterial() || this._babylonScene.defaultMaterial;

                if (isGreasedLineMesh) {
                    const material: IMaterial = {
                        name: babylonMaterial.name,
                    };

                    const babylonLinesMesh = babylonMesh;

                    const colorWhite = Color3.White();
                    const alpha = babylonLinesMesh.material?.alpha ?? 1;
                    const color = babylonLinesMesh.greasedLineMaterial?.color ?? colorWhite;
                    if (!color.equalsWithEpsilon(colorWhite, Epsilon) || alpha < 1) {
                        material.pbrMetallicRoughness = {
                            baseColorFactor: [...color.asArray(), alpha],
                        };
                    }

                    this._materials.push(material);
                    primitive.material = this._materials.length - 1;
                } else if (isLinesMesh) {
                    // Special case for LinesMesh
                    const material: IMaterial = {
                        name: babylonMaterial.name,
                    };

                    const babylonLinesMesh = babylonMesh;

                    if (!babylonLinesMesh.color.equalsWithEpsilon(Color3.White(), Epsilon) || babylonLinesMesh.alpha < 1) {
                        material.pbrMetallicRoughness = {
                            baseColorFactor: [...babylonLinesMesh.color.asArray(), babylonLinesMesh.alpha],
                        };
                    }

                    this._materials.push(material);
                    primitive.material = this._materials.length - 1;
                } else {
                    // Material
                    // eslint-disable-next-line no-await-in-loop
                    await this._exportMaterialAsync(babylonMaterial, vertexBuffers, subMesh, primitive);
                }

                // Index buffer
                const fillMode = isLinesMesh || isGreasedLineMesh ? Material.LineListDrawMode : (babylonMesh.overrideRenderingFillMode ?? babylonMaterial.fillMode);

                let sideOrientation = babylonMaterial._getEffectiveOrientation(babylonMesh);
                if (state.wasAddedByNoopNode && !babylonMesh.getScene().useRightHandedSystem) {
                    // To properly remove a conversion node, we must also cancel out the implicit flip in its children's side orientations.
                    sideOrientation = sideOrientation === Material.ClockWiseSideOrientation ? Material.CounterClockWiseSideOrientation : Material.ClockWiseSideOrientation;
                }

                this._exportIndices(
                    indices,
                    indices ? AreIndices32Bits(indices, subMesh.indexCount, subMesh.indexStart, subMesh.verticesStart) : subMesh.verticesCount > 65535,
                    indices ? subMesh.indexStart : subMesh.verticesStart,
                    indices ? subMesh.indexCount : subMesh.verticesCount,
                    -subMesh.verticesStart,
                    fillMode,
                    sideOrientation,
                    state,
                    primitive
                );

                // Vertex buffers
                for (const vertexBuffer of Object.values(vertexBuffers)) {
                    this._exportVertexBuffer(vertexBuffer, babylonMaterial, subMesh.verticesStart, subMesh.verticesCount, state, primitive);
                }

                if (morphTargets) {
                    primitive.targets = [];
                    for (const gltfMorphTarget of morphTargets) {
                        primitive.targets.push(gltfMorphTarget.attributes);
                    }
                }

                mesh.primitives.push(primitive);
                this._extensionsPostExportMeshPrimitive(primitive);
            }
        }

        if (morphTargets) {
            mesh.weights = [];

            if (!mesh.extras) {
                mesh.extras = {};
            }
            mesh.extras.targetNames = [];

            for (const gltfMorphTarget of morphTargets) {
                mesh.weights.push(gltfMorphTarget.influence);
                mesh.extras.targetNames.push(gltfMorphTarget.name);
            }
        }

        return meshIndex;
    }
}
