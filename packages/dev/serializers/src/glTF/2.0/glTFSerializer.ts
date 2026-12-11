import { type Node } from "core/node";
import { type Scene } from "core/scene";
import { type Animation } from "core/Animations/animation";
import { type AnimationGroup } from "core/Animations/animationGroup";
import { type Camera } from "core/Cameras/camera";
import { type Material } from "core/Materials/material";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type IKHRInteractivity } from "babylonjs-gltf2interface";
import { type GLTFData } from "./glTFData";
import { GLTFExporter } from "./glTFExporter";

/**
 * Indexed glTF root collections that KHR_interactivity references can target.
 */
export type KhrInteractivityRootCollection = "nodes" | "animations" | "cameras" | "materials" | "meshes" | "textures" | "images" | "samplers" | "skins" | "scenes";

/**
 * Mesh compression methods.
 */
export type MeshCompressionMethod = "None" | "Draco";

/**
 * Final entity remapping context exposed to a KHR_interactivity export provider.
 */
export interface IKHRInteractivityExportContext {
    /**
     * Gets the final number of glTF nodes.
     * @returns final glTF node count
     */
    getNodeCount(): number;
    /**
     * Gets the final glTF node index for a Babylon node.
     * @param node Babylon node to resolve
     * @returns final glTF node index, or undefined when the node was not exported
     */
    getNodeIndex(node: Node): number | undefined;
    /**
     * Gets the final glTF animation index for a Babylon animation group.
     * @param animation Babylon animation group to resolve
     * @returns final glTF animation index, or undefined when the animation was not exported
     */
    getAnimationIndex(animation: AnimationGroup): number | undefined;
    /**
     * Gets the final glTF camera index for a Babylon camera.
     * @param camera Babylon camera to resolve
     * @returns final glTF camera index, or undefined when the camera was not exported
     */
    getCameraIndex(camera: Camera): number | undefined;
    /**
     * Gets the final glTF material index for a Babylon material.
     * @param material Babylon material to resolve
     * @returns final glTF material index, or undefined when the material was not exported
     */
    getMaterialIndex(material: Material): number | undefined;
    /**
     * Gets the final glTF index for an imported Babylon entity in a root collection.
     * A texture exported both as stored and as sRGB color data, such as a linear KHR_materials_specular color texture,
     * resolves to its export as stored.
     * @param collection target glTF root collection
     * @param entity imported Babylon entity associated with the source entry
     * @returns final glTF index, or undefined when the entity was not exported uniquely, apart from such a texture
     */
    getRootIndex?(collection: KhrInteractivityRootCollection, entity: object): number | undefined;
    /**
     * Writes a companion extension on an already-exported glTF node.
     * @param nodeIndex final glTF node index
     * @param extensionName companion extension name
     * @param value companion extension payload
     */
    setNodeExtension(nodeIndex: number, extensionName: string, value: unknown): void;
}

/**
 * Supplies a detached canonical KHR_interactivity document to the glTF serializer.
 */
export interface IKHRInteractivityExportProvider {
    /** Whether KHR_interactivity must be listed in extensionsRequired. */
    readonly required: boolean;
    /** Additional operation or companion extensions referenced by the graph. */
    readonly additionalExtensionsUsed: readonly string[];
    /** Additional extensions that must be listed in extensionsRequired. */
    readonly additionalExtensionsRequired: readonly string[];
    /**
     * Builds the extension after final glTF entity indices are available.
     * @param context final serializer remapping context
     * @returns canonical KHR_interactivity extension payload
     */
    build(context: IKHRInteractivityExportContext): IKHRInteractivity;
    /**
     * Gets the materials the graphs reference, before the export. Each of them is exported as one glTF material that
     * every primitive using it shares, so that the graph reaches all of them: an OpenPBR specular map that only some of
     * them can sample, as the others lack its UV set, is exported but not bound to the material, with a warning. Any
     * other material with such a map is exported as a glTF material for the primitives that can sample it and a copy
     * without it for the others, and has no single glTF material to reference. When the provider cannot tell which
     * materials the graphs reference, it returns undefined, or does not implement this, and every material counts as
     * referenced.
     * @returns the referenced Babylon materials, or undefined when the provider cannot tell
     */
    getReferencedMaterials?(): readonly Material[] | undefined;
    /**
     * Gets the textures the graphs reference, as textures, images or samplers, before the export. An OpenPBR specular
     * map that is exported as a baked copy is also exported as it is when the graphs may reference it, so that they
     * resolve the map itself. When the provider cannot tell which textures the graphs reference, it returns undefined,
     * or does not implement this, and every texture counts as referenced.
     * @returns the referenced Babylon textures, or undefined when the provider cannot tell
     */
    getReferencedTextures?(): readonly BaseTexture[] | undefined;
}

/**
 * Holds a collection of exporter options and parameters
 */
export interface IExportOptions {
    /**
     * Function which indicates whether a babylon node should be exported or not
     * @param node source Babylon node. It is used to check whether it should be exported to glTF or not
     * @returns boolean, which indicates whether the node should be exported (true) or not (false)
     */
    shouldExportNode?(node: Node): boolean;

    /**
     * Function which indicates whether an animation on the scene should be exported or not
     * @param animation source animation
     * @returns boolean, which indicates whether the animation should be exported (true) or not (false)
     */
    shouldExportAnimation?(animation: Animation): boolean;

    /**
     * Function to extract the part of the scene or node's `metadata` that will populate the corresponding
     * glTF object's `extras` field. If not defined, `node.metadata.gltf.extras` will be used.
     * @param metadata source metadata to read from
     * @returns the data to store into the glTF extras field
     */
    metadataSelector?(metadata: any): any;

    /**
     * The interval in seconds between samples when baking animation curves. Defaults to 1 / 60.
     * If baking exceeds one million candidate samples across the export, the export rejects. Increase the interval
     * or use {@link shouldExportAnimation} to export fewer tracks.
     */
    animationSampleRate?: number;

    /**
     * Begin serialization without waiting for the scene to be ready. Defaults to false.
     *
     * A blocking texture that failed to load with a load error (loadingError) does not keep its material from being
     * ready. A video texture whose video fails to load reports no load error, so while a material uses it as a blocking
     * texture, the scene is never ready and an export that waits for it never starts. Make such a texture nonblocking
     * (`isBlocking = false`) for the export to start, and fail for an OpenPBR specular map whose video fails to load
     * (KHR_materials_specular).
     */
    exportWithoutWaitingForScene?: boolean;

    /**
     * Indicates if unused vertex uv attributes should be included in export. Defaults to false.
     */
    exportUnusedUVs?: boolean;

    /**
     * Remove no-op root nodes when possible. Defaults to true. No-op roots are preserved when
     * {@link khrInteractivity} is provided because the graph may reference them.
     */
    removeNoopRootNodes?: boolean;

    /**
     * Indicates if coordinate system swapping root nodes should be included in export. Defaults to false.
     * @deprecated Please use removeNoopRootNodes instead
     */
    includeCoordinateSystemConversionNodes?: boolean;

    /**
     * Indicates what compression method to apply to mesh data.
     */
    meshCompressionMethod?: MeshCompressionMethod;

    /**
     * Canonical KHR_interactivity export provider. The provider is evaluated only after scene
     * nodes and animations have their final glTF indices.
     */
    khrInteractivity?: IKHRInteractivityExportProvider;
}

/**
 * Generates an export, then disposes the exporter, which releases what the extensions made for it, also when the
 * export fails. A failure to dispose is logged, with the name of the extension, and a log callback that throws is
 * ignored. When the export fails, its error is kept; when it succeeds, the first failure to dispose fails it with what
 * the extension threw, once every extension is disposed.
 * @param exporter The exporter
 * @param generateAsync Generates the export
 * @returns The exported data
 */
async function GenerateAndDisposeAsync(exporter: GLTFExporter, generateAsync: () => Promise<GLTFData>): Promise<GLTFData> {
    let data: GLTFData;
    try {
        data = await generateAsync();
    } catch (error) {
        exporter.dispose();
        throw error;
    }
    const failures = exporter._disposeExtensions();
    if (failures.length) {
        // Reject with what the extension threw, as the logged message names the extension.
        throw failures[0].error;
    }
    return data;
}

/**
 * Class for generating glTF data from a Babylon scene.
 */
export class GLTF2Export {
    /**
     * Exports the scene to .gltf file format
     * @param scene Babylon scene
     * @param fileName Name to use for the .gltf file
     * @param options Exporter options
     * @returns Returns the exported data
     */
    public static async GLTFAsync(scene: Scene, fileName: string, options?: IExportOptions): Promise<GLTFData> {
        if (!options || !options.exportWithoutWaitingForScene) {
            await scene.whenReadyAsync();
        }

        const exporter = new GLTFExporter(scene, options);
        return await GenerateAndDisposeAsync(exporter, async () => await exporter.generateGLTFAsync(fileName.replace(/\.[^/.]+$/, "")));
    }

    /**
     * Exports the scene to .glb file format
     * @param scene Babylon scene
     * @param fileName Name to use for the .glb file
     * @param options Exporter options
     * @returns Returns the exported data
     */
    public static async GLBAsync(scene: Scene, fileName: string, options?: IExportOptions): Promise<GLTFData> {
        if (!options || !options.exportWithoutWaitingForScene) {
            await scene.whenReadyAsync();
        }

        const exporter = new GLTFExporter(scene, options);
        return await GenerateAndDisposeAsync(exporter, async () => await exporter.generateGLBAsync(fileName.replace(/\.[^/.]+$/, "")));
    }
}
