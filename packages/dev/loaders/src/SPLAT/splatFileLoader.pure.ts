/* eslint-disable @typescript-eslint/promise-function-async*/
/* eslint-disable @typescript-eslint/naming-convention */
import {
    type ISceneLoaderPluginAsync,
    type ISceneLoaderPluginFactory,
    type ISceneLoaderAsyncResult,
    type ISceneLoaderProgressEvent,
    type SceneLoaderPluginOptions,
    RegisterSceneLoaderPlugin,
} from "core/Loading/sceneLoader";
import { SPLATFileLoaderMetadata } from "./splatFileLoader.metadata";
import { GaussianSplattingMesh } from "core/Meshes/GaussianSplatting/gaussianSplattingMesh.pure";
import { type ISafeOrbitCameraLimits } from "core/Meshes/GaussianSplatting/gaussianSplattingMeshBase.pure";
import { GaussianSplattingStream } from "./gaussianSplattingStream";
import { AssetContainer } from "core/assetContainer";
import { type Scene } from "core/scene";
import { type Nullable } from "core/types";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh.pure";
import { Logger } from "core/Misc/logger";
import { Vector3 } from "core/Maths/math.vector.pure";
import { Color3 } from "core/Maths/math.color.pure";
import { VertexData } from "core/Meshes/mesh.vertexData";
import { StandardMaterial } from "core/Materials/standardMaterial.pure";
import { type SPLATLoadingOptions } from "./splatLoadingOptions";
import { type GaussianSplattingMaterial } from "core/Materials/GaussianSplatting/gaussianSplattingMaterial";
import { ConvertSpzToSplatAsync, DefaultSpzLibraryUrl, GetSpzModule, ParseSpz } from "./spz";
import { Mode, type IParsedSplat } from "./splatDefs";
import { ParseSogMeta, ParseSogMetaAsTextures, type SOGRootData } from "./sog.pure";
import { Cross2D, EarClip, GetSignedArea2D, ProjectPolygonTo2D } from "../polygonTriangulation";
import { Tools } from "core/Misc/tools.pure";
import { type ArcRotateCamera } from "core/Cameras/arcRotateCamera";

// FFlate access
declare const fflate: any;

// Ear clipping takes quadratic time, so a single huge face could block the page. Faces with a uchar length have at most 255 corners.
const MaxEarClippedCorners = 1024;

interface IPlyElement {
    name: string;
    count: number;
    /** Type is the type of the values. Lists also have the type of the value count that precedes them. */
    properties: { name: string; type: string; countType?: string }[];
}

/**
 * Applies antialiased-training settings to a material, ignoring a null or non-Gaussian-splatting one
 * (e.g. a caller-supplied mesh with a custom material).
 * @param material material of the target mesh
 */
function EnableAntialiasing(material: Nullable<object>): void {
    if (material && "kernelSize" in material && "compensation" in material) {
        const gsMaterial = material as GaussianSplattingMaterial;
        gsMaterial.kernelSize = 0.1;
        gsMaterial.compensation = true;
    }
}

/**
 * @experimental
 * SPLAT file type loader.
 * This is a babylon scene loader plugin.
 */
export class SPLATFileLoader implements ISceneLoaderPluginAsync, ISceneLoaderPluginFactory {
    /**
     * Defines the name of the plugin.
     */
    public readonly name = SPLATFileLoaderMetadata.name;

    private _assetContainer: Nullable<AssetContainer> = null;

    private readonly _loadingOptions: Readonly<SPLATLoadingOptions>;
    /**
     * Defines the extensions the splat loader is able to load.
     * force data to come in as an ArrayBuffer
     */
    public readonly extensions = SPLATFileLoaderMetadata.extensions;

    /**
     * Creates loader for gaussian splatting files
     * @param loadingOptions options for loading and parsing splat and PLY files.
     */
    constructor(loadingOptions: Partial<Readonly<SPLATLoadingOptions>> = {}) {
        this._loadingOptions = { ...SPLATFileLoader._DefaultLoadingOptions, ...loadingOptions };
    }

    private static readonly _DefaultLoadingOptions = {
        keepInRam: false,
        flipY: false,
        needsRotationScaleTextures: false,
        spzLibraryUrl: typeof WebAssembly === "object" ? DefaultSpzLibraryUrl : undefined,
    } as const satisfies SPLATLoadingOptions;

    /** @internal */
    createPlugin(options: SceneLoaderPluginOptions): ISceneLoaderPluginAsync {
        return new SPLATFileLoader(options[SPLATFileLoaderMetadata.name]);
    }

    /**
     * Imports  from the loaded gaussian splatting data and adds them to the scene
     * @param meshesNames a string or array of strings of the mesh names that should be loaded from the file
     * @param scene the scene the meshes should be added to
     * @param data the gaussian splatting data to load
     * @param rootUrl root url to load from
     * @param _onProgress callback called while file is loading
     * @param _fileName Defines the name of the file to load
     * @returns a promise containing the loaded meshes, particles, skeletons and animations
     */
    public async importMeshAsync(
        meshesNames: any,
        scene: Scene,
        data: any,
        rootUrl: string,
        _onProgress?: (event: ISceneLoaderProgressEvent) => void,
        _fileName?: string
    ): Promise<ISceneLoaderAsyncResult> {
        const lodStream = this._tryCreateLODStream(scene, data, rootUrl);
        if (lodStream) {
            return {
                meshes: [lodStream],
                particleSystems: [],
                skeletons: [],
                animationGroups: [],
                transformNodes: [],
                geometries: [],
                lights: [],
                spriteManagers: [],
            };
        }

        // eslint-disable-next-line github/no-then
        return await this._parseAsync(meshesNames, scene, data, rootUrl).then((meshes) => {
            return {
                meshes: meshes,
                particleSystems: [],
                skeletons: [],
                animationGroups: [],
                transformNodes: [],
                geometries: [],
                lights: [],
                spriteManagers: [],
            };
        });
    }

    /**
     * Detects a PlayCanvas-style `lod-meta.json` payload and, if found, creates a streaming mesh for it.
     * @param scene hosting scene
     * @param data loaded file data
     * @param rootUrl root url the metadata's relative paths resolve against
     * @returns the streaming mesh, or null when the data is not SOG LOD metadata
     */
    private _tryCreateLODStream(scene: Scene, data: any, rootUrl: string): Nullable<GaussianSplattingStream> {
        if (typeof data !== "string") {
            return null;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(data);
        } catch {
            return null;
        }
        if (!GaussianSplattingStream.IsLODMetadata(parsed)) {
            return null;
        }

        return scene._executeWithBlockedEntityCollection(!!this._assetContainer, () => {
            const stream = new GaussianSplattingStream("GaussianSplattingStream", parsed, rootUrl, scene, {
                deflateURL: this._loadingOptions.deflateURL,
                fflate: this._loadingOptions.fflate,
            });
            stream._parentContainer = this._assetContainer;
            return stream;
        });
    }

    private static _BuildPointCloud(scene: Scene, data: ArrayBuffer, assetContainer: Nullable<AssetContainer>): Nullable<Mesh> {
        if (!data.byteLength) {
            return null;
        }

        return scene._executeWithBlockedEntityCollection(!!assetContainer, () => {
            const uBuffer = new Uint8Array(data);
            const fBuffer = new Float32Array(data);

            // parsed array contains room for position(3floats), normal(3floats), color (4b), quantized quaternion (4b)
            const rowLength = 3 * 4 + 3 * 4 + 4 + 4;
            const vertexCount = uBuffer.length / rowLength;
            const positions = new Float32Array(vertexCount * 3);
            const colors = new Float32Array(vertexCount * 4);

            for (let i = 0; i < vertexCount; i++) {
                positions[i * 3 + 0] = fBuffer[8 * i + 0];
                positions[i * 3 + 1] = fBuffer[8 * i + 1];
                positions[i * 3 + 2] = fBuffer[8 * i + 2];
                colors[i * 4 + 0] = uBuffer[rowLength * i + 24 + 0] / 255;
                colors[i * 4 + 1] = uBuffer[rowLength * i + 24 + 1] / 255;
                colors[i * 4 + 2] = uBuffer[rowLength * i + 24 + 2] / 255;
                colors[i * 4 + 3] = 1;
            }

            const mesh = new Mesh("PointCloud", scene);
            mesh._parentContainer = assetContainer;
            const vertexData = new VertexData();
            vertexData.positions = positions;
            vertexData.colors = colors;
            vertexData.applyToMesh(mesh);
            mesh.geometry!._parentContainer = assetContainer;
            assetContainer?.geometries.push(mesh.geometry!);

            const material = new StandardMaterial("point cloud material", scene);
            material.emissiveColor = Color3.White();
            material.disableLighting = true;
            material.pointsCloud = true;
            material.pointSize = 1;
            material._parentContainer = assetContainer;
            assetContainer?.materials.push(material);
            mesh.material = material;
            return mesh;
        });
    }

    private static _BuildMesh(scene: Scene, parsedPLY: IParsedSplat): Mesh {
        const mesh = new Mesh("PLYMesh", scene);

        const uBuffer = new Uint8Array(parsedPLY.data);
        const fBuffer = new Float32Array(parsedPLY.data);

        const rowLength = 3 * 4 + 3 * 4 + 4 + 4;
        const vertexCount = uBuffer.length / rowLength;

        const positions = [];

        const vertexData = new VertexData();
        for (let i = 0; i < vertexCount; i++) {
            const x = fBuffer[8 * i + 0];
            const y = fBuffer[8 * i + 1];
            const z = fBuffer[8 * i + 2];
            positions.push(x, y, z);
        }

        if (parsedPLY.hasVertexColors) {
            const colors = new Float32Array(vertexCount * 4);
            for (let i = 0; i < vertexCount; i++) {
                const r = uBuffer[rowLength * i + 24 + 0] / 255;
                const g = uBuffer[rowLength * i + 24 + 1] / 255;
                const b = uBuffer[rowLength * i + 24 + 2] / 255;
                colors[i * 4 + 0] = r;
                colors[i * 4 + 1] = g;
                colors[i * 4 + 2] = b;
                colors[i * 4 + 3] = 1;
            }
            vertexData.colors = colors;
        }

        vertexData.positions = positions;
        vertexData.indices = parsedPLY.faces!;

        vertexData.applyToMesh(mesh);
        return mesh;
    }

    // eslint-disable-next-line @typescript-eslint/promise-function-async, no-restricted-syntax, @typescript-eslint/naming-convention
    private async _unzipWithFFlateAsync(data: Uint8Array): Promise<Map<string, Uint8Array>> {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        let fflate = this._loadingOptions.fflate as typeof import("fflate");
        // ensure fflate is loaded
        if (!fflate) {
            if (typeof (window as any).fflate === "undefined") {
                await Tools.LoadScriptAsync(this._loadingOptions.deflateURL ?? "https://unpkg.com/fflate/umd/index.js");
            }
            fflate = (window as any).fflate as typeof fflate;
        }

        const { unzipSync } = fflate;

        const unzipped = unzipSync(data) as Record<string, Uint8Array>; // { [filename: string]: Uint8Array }

        const files = new Map<string, Uint8Array>();
        for (const [name, content] of Object.entries(unzipped)) {
            files.set(name, content);
        }
        return files;
    }
    private async _parseAsync(meshesNames: any, scene: Scene, data: any, rootUrl: string): Promise<Array<AbstractMesh>> {
        const babylonMeshesArray: Array<Mesh> = []; //The mesh for babylon

        const makeGSFromParsedSOG = (parsedSOG: IParsedSplat) => {
            scene._executeWithBlockedEntityCollection(!!this._assetContainer, () => {
                const gaussianSplatting =
                    this._loadingOptions.gaussianSplattingMesh ??
                    new GaussianSplattingMesh("GaussianSplatting", null, scene, this._loadingOptions.keepInRam, this._loadingOptions.needsRotationScaleTextures);
                gaussianSplatting._parentContainer = this._assetContainer;
                babylonMeshesArray.push(gaussianSplatting);
                if (parsedSOG.trainedWithAntialiasing) {
                    EnableAntialiasing(gaussianSplatting.material);
                }
                if (parsedSOG.sogTextures) {
                    gaussianSplatting.setSogTextureData(parsedSOG.sogTextures);
                } else {
                    gaussianSplatting.updateData(parsedSOG.data, parsedSOG.sh, { flipY: false, opacityScale: parsedSOG.opacityScale }, undefined, parsedSOG.shDegree);
                }
                gaussianSplatting.opacityScale = parsedSOG.opacityScale ?? 1;
                gaussianSplatting.scaling.y *= -1;
                gaussianSplatting.computeWorldMatrix(true);
                // Expose any parsed safe-orbit limits (SOG does not auto-apply them to the camera).
                gaussianSplatting.safeOrbitCameraLimits = SPLATFileLoader._ExtractSafeOrbitLimits(parsedSOG);
            });
        };

        const engine = scene.getEngine();
        let useSogTextures = this._loadingOptions.useSogTextures;
        if (useSogTextures && !engine.isWebGPU && engine.version < 2) {
            Logger.Warn("SPLATFileLoader: useSogTextures requires WebGL2 or WebGPU. Falling back to CPU path.");
            useSogTextures = false;
        }
        const sogParser = useSogTextures ? ParseSogMetaAsTextures : ParseSogMeta;

        // check if data is json string
        if (typeof data === "string") {
            const dataSOG = JSON.parse(data) as SOGRootData;
            if (dataSOG && dataSOG.means && dataSOG.scales && dataSOG.quats && dataSOG.sh0) {
                return await new Promise((resolve, reject) => {
                    sogParser(dataSOG, rootUrl, scene)
                        // eslint-disable-next-line github/no-then
                        .then((parsedSOG) => {
                            makeGSFromParsedSOG(parsedSOG);
                            resolve(babylonMeshesArray);
                        })
                        // eslint-disable-next-line github/no-then
                        .catch((e) => {
                            reject(new Error(`Failed to parse SOG data: ${e instanceof Error ? e.message : String(e)}`, { cause: e }));
                        });
                });
            }
        }

        const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
        // ZIP signature check for SOG
        if (u8[0] === 0x50 && u8[1] === 0x4b) {
            return await new Promise((resolve, reject) => {
                // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
                this._unzipWithFFlateAsync(u8).then((files) => {
                    sogParser(files, rootUrl, scene)
                        // eslint-disable-next-line github/no-then
                        .then((parsedSOG) => {
                            makeGSFromParsedSOG(parsedSOG);
                            resolve(babylonMeshesArray);
                        }) // eslint-disable-next-line github/no-then
                        .catch((e) => {
                            reject(new Error(`Failed to parse SOG zip data: ${e instanceof Error ? e.message : String(e)}`, { cause: e }));
                        });
                });
            });
        }

        const handlePLY = () =>
            // eslint-disable-next-line github/no-then
            SPLATFileLoader._ConvertPLYToSplat(data as ArrayBuffer).then((parsedPLY) => {
                switch (parsedPLY.mode) {
                    case Mode.Splat:
                        scene._executeWithBlockedEntityCollection(!!this._assetContainer, () => {
                            const gaussianSplatting =
                                this._loadingOptions.gaussianSplattingMesh ??
                                new GaussianSplattingMesh("GaussianSplatting", null, scene, this._loadingOptions.keepInRam, this._loadingOptions.needsRotationScaleTextures);
                            gaussianSplatting._parentContainer = this._assetContainer;
                            babylonMeshesArray.push(gaussianSplatting);
                            gaussianSplatting.updateData(parsedPLY.data, parsedPLY.sh, { flipY: false }, undefined, parsedPLY.shDegree);
                            gaussianSplatting.scaling.y *= -1.0;

                            if (parsedPLY.chirality === "RightHanded") {
                                gaussianSplatting.scaling.y *= -1.0;
                            }

                            switch (parsedPLY.upAxis) {
                                case "X":
                                    gaussianSplatting.rotation = new Vector3(0, 0, Math.PI / 2);
                                    break;
                                case "Y":
                                    gaussianSplatting.rotation = new Vector3(0, 0, Math.PI);
                                    break;
                                case "Z":
                                    gaussianSplatting.rotation = new Vector3(-Math.PI / 2, Math.PI, 0);
                                    break;
                            }
                            gaussianSplatting.computeWorldMatrix(true);
                            gaussianSplatting.safeOrbitCameraLimits = SPLATFileLoader._ExtractSafeOrbitLimits(parsedPLY);
                        });
                        break;
                    case Mode.PointCloud: {
                        const pointCloud = SPLATFileLoader._BuildPointCloud(scene, parsedPLY.data, this._assetContainer);
                        if (pointCloud) {
                            babylonMeshesArray.push(pointCloud);
                        }
                        break;
                    }
                    case Mode.Mesh:
                        scene._executeWithBlockedEntityCollection(!!this._assetContainer, () => {
                            if (parsedPLY.faces) {
                                babylonMeshesArray.push(SPLATFileLoader._BuildMesh(scene, parsedPLY));
                            } else {
                                throw new Error("PLY mesh doesn't contain face informations.");
                            }
                        });
                        break;
                    default:
                        throw new Error("Unsupported Splat mode");
                }
                this.applyAutoCameraLimits(SPLATFileLoader._ExtractSafeOrbitLimits(parsedPLY), scene);
                return babylonMeshesArray;
            });

        // Check for gzip (before SPZ V4) and NGSP (SPZ V4+) magic bytes to detect SPZ format
        const isGZipped = u8[0] === 0x1f && u8[1] === 0x8b;
        const isNGSP = u8[0] === 0x4e && u8[1] === 0x47 && u8[2] === 0x53 && u8[3] === 0x50;
        if (!isGZipped && !isNGSP) {
            return await handlePLY();
        }

        const applyParsedSPZ = (parsedSPZ: IParsedSplat) => {
            scene._executeWithBlockedEntityCollection(!!this._assetContainer, () => {
                const gaussianSplatting =
                    this._loadingOptions.gaussianSplattingMesh ??
                    new GaussianSplattingMesh("GaussianSplatting", null, scene, this._loadingOptions.keepInRam, this._loadingOptions.needsRotationScaleTextures);
                if (parsedSPZ.trainedWithAntialiasing) {
                    EnableAntialiasing(gaussianSplatting.material);
                }
                gaussianSplatting._parentContainer = this._assetContainer;
                babylonMeshesArray.push(gaussianSplatting);
                gaussianSplatting.updateData(parsedSPZ.data, parsedSPZ.sh, { flipY: false }, undefined, parsedSPZ.shDegree);
                if (!this._loadingOptions.flipY) {
                    gaussianSplatting.scaling.y *= -1.0;
                    gaussianSplatting.computeWorldMatrix(true);
                }
                const safeOrbitLimits = SPLATFileLoader._ExtractSafeOrbitLimits(parsedSPZ);
                gaussianSplatting.safeOrbitCameraLimits = safeOrbitLimits;
                this.applyAutoCameraLimits(safeOrbitLimits, scene);
            });
            return babylonMeshesArray;
        };

        if (this._loadingOptions.spzLibraryUrl) {
            // WASM path: load spz module from URL, pass raw gzip data directly
            const spz = await GetSpzModule(this._loadingOptions.spzLibraryUrl);
            const cloud = spz.loadSpzFromBuffer(new Uint8Array(data), { to: spz.CoordinateSystem.RUB });
            return applyParsedSPZ(await ConvertSpzToSplatAsync(cloud, scene));
        }

        // NGSP (SPZ V4+) requires WASM — the native fallback only handles legacy gzip formats
        if (isNGSP) {
            throw new Error(
                "SPZ V4+ files (NGSP format) are not supported by the native fallback loader. " +
                    "Please provide a valid 'spzLibraryUrl' in the loading options to use the WASM-based SPZ library, " +
                    "or ensure WebAssembly is available in your environment."
            );
        }

        // Manual path: decompress gzip, then parse with the built-in SPZ parser
        const readableStream = new ReadableStream({
            start(controller) {
                controller.enqueue(new Uint8Array(data));
                controller.close();
            },
        });
        const decompressionStream = new DecompressionStream("gzip");
        const decompressedStream = readableStream.pipeThrough(decompressionStream);

        let buffer: ArrayBuffer;
        try {
            buffer = await new Response(decompressedStream).arrayBuffer();
        } catch {
            return await handlePLY();
        }
        return applyParsedSPZ(await ParseSpz(buffer, scene, this._loadingOptions));
    }

    /**
     * Extracts the safe-orbit camera limits from parsed splat metadata, or null when the file
     * carries none. Exposed on the loaded mesh (GaussianSplattingMeshBase.safeOrbitCameraLimits)
     * so consumers can apply/track them regardless of the active camera type.
     * @param meta parsed splat meta data
     * @returns the parsed safe-orbit limits, or null
     */
    private static _ExtractSafeOrbitLimits(meta: IParsedSplat): Nullable<ISafeOrbitCameraLimits> {
        if (meta.safeOrbitCameraRadiusMin === undefined && meta.safeOrbitCameraElevationMinMax === undefined) {
            return null;
        }
        return {
            radiusMin: meta.safeOrbitCameraRadiusMin,
            elevationMinMax: meta.safeOrbitCameraElevationMinMax,
        };
    }

    /**
     * Applies safe-orbit camera limits parsed from the file metadata to the scene's active
     * ArcRotateCamera. No-op when no limits are present, `disableAutoCameraLimits` is set, or the
     * active camera is not an ArcRotateCamera — in which case consumers can still read the limits
     * from the loaded mesh's `safeOrbitCameraLimits` and apply them themselves.
     * @param limits parsed safe-orbit limits (see _ExtractSafeOrbitLimits)
     * @param scene
     */
    private applyAutoCameraLimits(limits: Nullable<ISafeOrbitCameraLimits>, scene: Scene): void {
        if (this._loadingOptions.disableAutoCameraLimits || !limits) {
            return;
        }
        if (scene.activeCamera?.getClassName() === "ArcRotateCamera") {
            const arcCam = scene.activeCamera as ArcRotateCamera;
            if (limits.elevationMinMax) {
                arcCam.lowerBetaLimit = Math.PI * 0.5 - limits.elevationMinMax[1];
                arcCam.upperBetaLimit = Math.PI * 0.5 - limits.elevationMinMax[0];
            }

            if (limits.radiusMin) {
                arcCam.lowerRadiusLimit = limits.radiusMin;
            }
        }
    }

    /**
     * Load into an asset container.
     * @param scene The scene to load into
     * @param data The data to import
     * @param rootUrl The root url for scene and resources
     * @returns The loaded asset container
     */
    // eslint-disable-next-line no-restricted-syntax
    public loadAssetContainerAsync(scene: Scene, data: string, rootUrl: string): Promise<AssetContainer> {
        const container = new AssetContainer(scene);
        this._assetContainer = container;

        return (
            this.importMeshAsync(null, scene, data, rootUrl)
                // eslint-disable-next-line github/no-then
                .then((result) => {
                    for (const mesh of result.meshes) {
                        container.meshes.push(mesh);
                    }
                    // mesh material will be null before 1st rendered frame.
                    this._assetContainer = null;
                    return container;
                })
                // eslint-disable-next-line github/no-then
                .catch((ex) => {
                    this._assetContainer = null;
                    throw ex;
                })
        );
    }

    /**
     * Imports all objects from the loaded OBJ data and adds them to the scene
     * @param scene the scene the objects should be added to
     * @param data the OBJ data to load
     * @param rootUrl root url to load from
     * @returns a promise which completes when objects have been loaded to the scene
     */
    // eslint-disable-next-line @typescript-eslint/promise-function-async, no-restricted-syntax
    public loadAsync(scene: Scene, data: string, rootUrl: string): Promise<void> {
        //Get the 3D model
        // eslint-disable-next-line github/no-then
        return this.importMeshAsync(null, scene, data, rootUrl).then(() => {
            // return void
        });
    }

    /**
     * Lists the elements of a PLY header. Their data follows the header in the same order.
     * @param header the text of the header
     * @returns the elements with their properties
     */
    private static _ParsePlyElements(header: string): IPlyElement[] {
        const sizes = GaussianSplattingMesh._PlyTypeSizes;
        const elements: IPlyElement[] = [];
        for (const line of header.split("\n")) {
            const words = line.split(" ");
            if (words[0] === "element") {
                const count = parseInt(words[2]);
                if (!(count >= 0)) {
                    throw new Error(`Invalid count in the PLY header: ${line}`);
                }
                elements.push({ name: words[1], count, properties: [] });
            } else if (words[0] === "property") {
                // "property <type> <name>" or "property list <count type> <type> <name>"
                const [name, type, countType] = words[1] === "list" ? [words[4], words[3], words[2]] : [words[2], words[1]];
                if (!sizes[type] || !sizes[countType ?? type]) {
                    throw new Error(`Unsupported type in the PLY header: ${line}`);
                }
                elements[elements.length - 1]?.properties.push({ name, type, countType });
            }
        }
        return elements;
    }

    private static _ReadPlyValue(view: DataView, type: string, offset: number): number {
        switch (type) {
            case "char":
            case "int8":
                return view.getInt8(offset);
            case "uchar":
            case "uint8":
                return view.getUint8(offset);
            case "short":
            case "int16":
                return view.getInt16(offset, true);
            case "ushort":
            case "uint16":
                return view.getUint16(offset, true);
            case "int":
            case "int32":
                return view.getInt32(offset, true);
            case "uint":
            case "uint32":
                return view.getUint32(offset, true);
            case "double":
            case "float64":
                return view.getFloat64(offset, true);
            default:
                return view.getFloat32(offset, true);
        }
    }

    /**
     * Splits a polygon into triangles and adds them to the faces.
     * @param corners the vertex index of each corner
     * @param positions the converted vertices, whose rows of 8 values start with the position
     * @param faces the vertex indices of the triangles
     */
    private static _AddPolygon(corners: number[], positions: Float32Array, faces: number[]): void {
        // The projected corners are in counterclockwise order. A fan is wrong for a concave polygon if it has a clockwise triangle.
        const points = ProjectPolygonTo2D(corners, positions, 8);
        const area = points ? GetSignedArea2D(points) : 0;
        if (points?.some((point, i) => i > 1 && Cross2D(points[0], points[i - 1], point) < -1e-9 * area)) {
            if (corners.length > MaxEarClippedCorners) {
                throw new Error(`A concave PLY face has ${corners.length} corners, but at most ${MaxEarClippedCorners} are supported.`);
            }
            const triangles = EarClip(points, true, area);
            if (triangles) {
                for (const [a, b, c] of triangles) {
                    faces.push(corners[c], corners[b], corners[a]); // change face winding
                }
                return;
            }
        }
        for (let i = 2; i < corners.length; i++) {
            faces.push(corners[i], corners[i - 1], corners[0]); // change face winding
        }
    }

    /**
     * Reads the faces of a PLY mesh, and the camera limits and orientation that some tools store after the splats.
     * @param view the data after the header
     * @param elements the elements of the header
     * @param positions the converted vertices, whose rows of 8 values start with the position
     * @returns the vertex indices of the triangles, and the metadata
     */
    private static _ReadPlyFacesAndMetadata(view: DataView, elements: IPlyElement[], positions: Float32Array): { faces: number[]; metaData: Partial<IParsedSplat> } {
        const sizes = GaussianSplattingMesh._PlyTypeSizes;
        const vertexCount = positions.length / 8;
        const faces: number[] = [];
        const metaData: Partial<IParsedSplat> = {};
        let offset = 0;

        for (const { name, count, properties } of elements) {
            if (!count) {
                continue;
            }
            // A list takes at least the size of its length
            const rowLength = properties.reduce((length, { type, countType }) => length + sizes[countType ?? type], 0);
            const available = view.byteLength - offset;
            if (!(count * rowLength <= available)) {
                throw new Error(`PLY ${name} count is ${count}, but only ${Math.floor(available / rowLength) || 0} fit in the data.`);
            }

            // Lists have to be read one by one to know their length
            if (properties.some(({ countType }) => countType)) {
                const corners = name === "face" && properties.find((property) => property.name === "vertex_indices" || property.name === "vertex_index");
                for (let row = 0; row < count; row++) {
                    for (const property of properties) {
                        const { type, countType } = property;
                        let valueCount = 1;
                        if (countType) {
                            valueCount = SPLATFileLoader._ReadPlyValue(view, countType, offset);
                            offset += sizes[countType];
                            if (!(valueCount >= 0 && valueCount * sizes[type] <= view.byteLength - offset)) {
                                throw new Error(`PLY ${name} ${row} has a list of ${valueCount} values, which does not fit in the data.`);
                            }
                        }
                        if (property === corners) {
                            const readCorner = (corner: number) => {
                                const vertex = SPLATFileLoader._ReadPlyValue(view, type, offset + corner * sizes[type]);
                                if (!(vertex >= 0 && vertex < vertexCount)) {
                                    throw new Error(`PLY face ${row} uses vertex ${vertex}, but there are only ${vertexCount} vertices.`);
                                }
                                return vertex;
                            };
                            if (valueCount === 3) {
                                faces.push(readCorner(2), readCorner(1), readCorner(0)); // change face winding
                            } else {
                                const polygon: number[] = [];
                                for (let corner = 0; corner < valueCount; corner++) {
                                    polygon.push(readCorner(corner));
                                }
                                SPLATFileLoader._AddPolygon(polygon, positions, faces);
                            }
                        }
                        offset += valueCount * sizes[type];
                    }
                }
                continue;
            }

            if (properties.length) {
                const { type } = properties[0];
                const readValue = (index = 0) => SPLATFileLoader._ReadPlyValue(view, type, offset + index * sizes[type]);
                if (name === "safe_orbit_camera_elevation_min_max_radians" && count * rowLength >= 2 * sizes[type]) {
                    metaData.safeOrbitCameraElevationMinMax = [readValue(0), readValue(1)];
                } else if (name === "safe_orbit_camera_radius_min") {
                    metaData.safeOrbitCameraRadiusMin = readValue();
                } else if (name === "up_axis") {
                    metaData.upAxis = readValue() === 0 ? "X" : readValue() === 1 ? "Y" : "Z";
                } else if (name === "chirality") {
                    metaData.chirality = readValue() === 0 ? "LeftHanded" : "RightHanded";
                }
            }
            offset += count * rowLength;
        }

        return { faces, metaData };
    }

    /**
     * Code from https://github.com/dylanebert/gsplat.js/blob/main/src/loaders/PLYLoader.ts Under MIT license
     * Converts a .ply data array buffer to splat
     * if data array buffer is not ply, returns the original buffer
     * @param data the .ply data to load
     * @returns the loaded splat buffer
     */
    private static _ConvertPLYToSplat(data: ArrayBuffer): Promise<IParsedSplat> {
        const plyHeader = GaussianSplattingMesh._DecodePlyHeader(data);
        if (!plyHeader) {
            // standard splat
            return new Promise((resolve) => {
                resolve({ mode: Mode.Splat, data: data, rawSplat: true });
            });
        }
        const { header, dataOffset } = plyHeader;
        if (/^format (ascii|binary_big_endian) /m.test(header)) {
            throw new Error("Only binary little endian PLY files are supported.");
        }

        const elements = SPLATFileLoader._ParsePlyElements(header);

        // The core converter validates the chunk and vertex counts before either reader processes the records.
        // eslint-disable-next-line github/no-then
        return (GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(data) as any).then(async (splatsData: any) => {
            const { faces, metaData } = SPLATFileLoader._ReadPlyFacesAndMetadata(new DataView(data, dataOffset), elements, new Float32Array(splatsData.buffer));
            const vertexProperties = elements.find((element) => element.name === "vertex")!.properties;

            // early exit for chunked/quantized ply
            if (elements.some((element) => element.name === "chunk" && element.count)) {
                return await new Promise((resolve) => {
                    resolve({
                        ...metaData,
                        mode: Mode.Splat,
                        data: splatsData.buffer,
                        sh: splatsData.sh,
                        shDegree: splatsData.shDegree,
                        faces: faces,
                        hasVertexColors: false,
                        compressed: true,
                        rawSplat: false,
                    });
                });
            }
            // count available properties. if all necessary are present then it's a splat. Otherwise, it's a point cloud
            // if faces are found, then it's a standard mesh
            let propertyCount = 0;
            let propertyColorCount = 0;
            const splatProperties = ["x", "y", "z", "scale_0", "scale_1", "scale_2", "opacity", "rot_0", "rot_1", "rot_2", "rot_3"];
            const splatColorProperties = ["red", "green", "blue", "f_dc_0", "f_dc_1", "f_dc_2"];
            for (let propertyIndex = 0; propertyIndex < vertexProperties.length; propertyIndex++) {
                const property = vertexProperties[propertyIndex];
                if (splatProperties.includes(property.name)) {
                    propertyCount++;
                }
                if (splatColorProperties.includes(property.name)) {
                    propertyColorCount++;
                }
            }
            const hasMandatoryProperties = propertyCount == splatProperties.length && propertyColorCount >= 3;
            const currentMode = elements.some((element) => element.name === "face" && element.count) ? Mode.Mesh : hasMandatoryProperties ? Mode.Splat : Mode.PointCloud;
            // parsed ready ready to be used as a splat
            return await new Promise((resolve) => {
                resolve({
                    ...metaData,
                    mode: currentMode,
                    data: splatsData.buffer,
                    sh: splatsData.sh,
                    shDegree: splatsData.shDegree,
                    faces: faces,
                    hasVertexColors: !!propertyColorCount,
                    compressed: false,
                    rawSplat: false,
                });
            });
        });
    }
}

// Add this loader into the register plugin

let _Registered = false;
/**
 * Registers the SPLATFileLoader scene loader plugin.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterSPLATFileLoader(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    RegisterSceneLoaderPlugin(new SPLATFileLoader());
}
