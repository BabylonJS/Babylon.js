/* eslint-disable @typescript-eslint/naming-convention */
import { type Nullable } from "core/types";
import { Tools } from "core/Misc/tools.pure";
import { VertexBuffer } from "core/Buffers/buffer.pure";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { Mesh } from "core/Meshes/mesh.pure";
import { type ISceneLoaderPlugin, RegisterSceneLoaderPlugin } from "core/Loading/sceneLoader";
import { AssetContainer } from "core/assetContainer";
import { type Scene } from "core/scene";
import { STLFileLoaderMetadata } from "./stlFileLoader.metadata";

function IsWhitespace(char: string): boolean {
    return /\s/.test(char);
}

/**
 * Finds the next "solid <name> ... endsolid <name>" block, matching the first "endsolid" after the name.
 * Forward-only scanning keeps parsing linear even when a terminator is missing.
 * @param data The ASCII STL data
 * @param searchFrom The index to start searching from
 * @returns The block, or null if there is none
 */
function FindNextSolid(data: string, searchFrom: number): { name: string; body: string; nameFromEnd: string; end: number } | null {
    const solidStart = data.indexOf("solid ", searchFrom);
    if (solidStart === -1) {
        return null;
    }
    const nameStart = solidStart + 6;
    let nameEnd = nameStart;
    while (nameEnd < data.length && !IsWhitespace(data[nameEnd])) {
        nameEnd++;
    }
    let endSolid = data.indexOf("endsolid", nameEnd);
    if (endSolid === -1) {
        // As with the previous regex, the name is only shortened to end at the last "endsolid" it contains.
        endSolid = data.lastIndexOf("endsolid", nameEnd - 8);
        if (endSolid < nameStart) {
            return null;
        }
        nameEnd = endSolid;
    }
    let end = endSolid + 8;
    while (data[end] === " ") {
        end++;
    }
    const nameFromEndStart = end;
    while (end < data.length && !IsWhitespace(data[end])) {
        end++;
    }
    return {
        name: data.substring(nameStart, nameEnd),
        body: data.substring(nameEnd, endSolid),
        nameFromEnd: data.substring(nameFromEndStart, end),
        end,
    };
}

/**
 * STL file type loader.
 * This is a babylon scene loader plugin.
 */
export class STLFileLoader implements ISceneLoaderPlugin {
    /** @internal Kept for backward compatibility; ASCII parsing uses linear delimiter scans instead. */
    public solidPattern = /solid (\S*)((?:(?!endsolid)[\s\S])*)endsolid[ ]*(\S*)/g;

    /** @internal Kept for backward compatibility; ASCII parsing uses linear delimiter scans instead. */
    public facetsPattern = /facet((?:(?!endfacet)[\s\S])*)endfacet/g;
    /** @internal */
    public normalPattern =
        /normal[\s]+([-+]?[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)/g;
    /** @internal */
    public vertexPattern =
        /vertex[\s]+([-+]?[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)/g;

    /**
     * Defines the name of the plugin.
     */
    public readonly name = STLFileLoaderMetadata.name;

    /**
     * Defines the extensions the stl loader is able to load.
     * force data to come in as an ArrayBuffer
     * we'll convert to string if it looks like it's an ASCII .stl
     */
    public readonly extensions = STLFileLoaderMetadata.extensions;

    /**
     * Defines if Y and Z axes are swapped or not when loading an STL file.
     * The default is false to maintain backward compatibility. When set to
     * true, coordinates from the STL file are used without change.
     */
    public static DO_NOT_ALTER_FILE_COORDINATES = false;

    /**
     * Import meshes into a scene.
     * @param meshesNames An array of mesh names, a single mesh name, or empty string for all meshes that filter what meshes are imported
     * @param scene The scene to import into
     * @param data The data to import
     * @param rootUrl The root url for scene and resources
     * @param meshes The meshes array to import into
     * @returns True if successful or false otherwise
     */
    public importMesh(meshesNames: any, scene: Scene, data: any, rootUrl: string, meshes: Nullable<AbstractMesh[]>): boolean {
        let matches;

        if (typeof data !== "string") {
            if (this._isBinary(data)) {
                // binary .stl
                if (!this._isMeshRequested(meshesNames, "stlmesh")) {
                    return true;
                }
                const babylonMesh = this._parseBinary(scene, data);
                if (meshes) {
                    meshes.push(babylonMesh);
                }
                return true;
            }

            // ASCII .stl

            // convert to string
            data = new TextDecoder().decode(new Uint8Array(data));
        }

        //if arrived here, data is a string, containing the STLA data.

        let searchFrom = 0;
        while ((matches = FindNextSolid(data, searchFrom))) {
            searchFrom = matches.end;
            let meshName = matches.name;
            const meshNameFromEnd = matches.nameFromEnd;
            if (meshNameFromEnd && meshName != meshNameFromEnd) {
                Tools.Error("Error in STL, solid name != endsolid name");
                return false;
            }

            // stl mesh name can be empty as well
            meshName = meshName || "stlmesh";

            if (!this._isMeshRequested(meshesNames, meshName)) {
                continue;
            }

            const babylonMesh = new Mesh(meshName, scene);
            this._parseASCII(babylonMesh, matches.body);
            if (meshes) {
                meshes.push(babylonMesh);
            }
        }

        return true;
    }

    /**
     * Load into a scene.
     * @param scene The scene to load into
     * @param data The data to import
     * @param rootUrl The root url for scene and resources
     * @returns true if successful or false otherwise
     */
    public load(scene: Scene, data: any, rootUrl: string): boolean {
        const result = this.importMesh(null, scene, data, rootUrl, null);
        return result;
    }

    /**
     * Load into an asset container.
     * @param scene The scene to load into
     * @param data The data to import
     * @param rootUrl The root url for scene and resources
     * @returns The loaded asset container
     */
    public loadAssetContainer(scene: Scene, data: string, rootUrl: string): AssetContainer {
        const container = new AssetContainer(scene);
        scene._executeWithBlockedEntityCollection(true, () => {
            this.importMesh(null, scene, data, rootUrl, container.meshes);
        });
        return container;
    }

    private _isMeshRequested(meshesNames: any, meshName: string): boolean {
        if (!meshesNames) {
            return true;
        }
        if (meshesNames instanceof Array) {
            return meshesNames.indexOf(meshName) !== -1;
        }
        return meshesNames === meshName;
    }

    private _isBinary(data: any) {
        // check if file size is correct for binary stl
        const reader = new DataView(data);

        // A Binary STL header is 80 bytes, if the data size is not great than
        // that then it's not a binary STL.
        if (reader.byteLength <= 80) {
            return false;
        }

        const faceSize = (32 / 8) * 3 + (32 / 8) * 3 * 3 + 16 / 8;
        const nFaces = reader.getUint32(80, true);

        if (80 + 32 / 8 + nFaces * faceSize === reader.byteLength) {
            return true;
        }

        // US-ASCII begin with 's', 'o', 'l', 'i', 'd'
        const ascii = [115, 111, 108, 105, 100];
        for (let off = 0; off < 5; off++) {
            if (reader.getUint8(off) !== ascii[off]) {
                return true;
            }
        }

        return false;
    }

    private _parseBinary(scene: Scene, data: ArrayBuffer): Mesh {
        const reader = new DataView(data);
        const faces = reader.getUint32(80, true);

        const dataOffset = 84;
        const faceLength = 12 * 4 + 2;
        const availableFaces = Math.floor((reader.byteLength - dataOffset) / faceLength);
        if (faces > availableFaces) {
            throw new Error(`STL face count is ${faces}, but only ${availableFaces} fit in the data.`);
        }

        let offset = 0;

        const positions = new Float32Array(faces * 3 * 3);
        const normals = new Float32Array(faces * 3 * 3);
        const indices = new Uint32Array(faces * 3);
        let indicesCount = 0;

        for (let face = 0; face < faces; face++) {
            const start = dataOffset + face * faceLength;
            const normalX = reader.getFloat32(start, true);
            const normalY = reader.getFloat32(start + 4, true);
            const normalZ = reader.getFloat32(start + 8, true);

            for (let i = 1; i <= 3; i++) {
                const vertexstart = start + i * 12;

                // ordering is intentional to match ascii import
                positions[offset] = reader.getFloat32(vertexstart, true);
                normals[offset] = normalX;

                if (!STLFileLoader.DO_NOT_ALTER_FILE_COORDINATES) {
                    positions[offset + 2] = reader.getFloat32(vertexstart + 4, true);
                    positions[offset + 1] = reader.getFloat32(vertexstart + 8, true);

                    normals[offset + 2] = normalY;
                    normals[offset + 1] = normalZ;
                } else {
                    positions[offset + 1] = reader.getFloat32(vertexstart + 4, true);
                    positions[offset + 2] = reader.getFloat32(vertexstart + 8, true);

                    normals[offset + 1] = normalY;
                    normals[offset + 2] = normalZ;
                }

                offset += 3;
            }

            if (STLFileLoader.DO_NOT_ALTER_FILE_COORDINATES) {
                indices[indicesCount] = indicesCount;
                indices[indicesCount + 1] = indicesCount + 2;
                indices[indicesCount + 2] = indicesCount + 1;
                indicesCount += 3;
            } else {
                indices[indicesCount] = indicesCount++;
                indices[indicesCount] = indicesCount++;
                indices[indicesCount] = indicesCount++;
            }
        }

        const mesh = new Mesh("stlmesh", scene);
        mesh.setVerticesData(VertexBuffer.PositionKind, positions);
        mesh.setVerticesData(VertexBuffer.NormalKind, normals);
        mesh.setIndices(indices);
        mesh.computeWorldMatrix(true);
        return mesh;
    }

    private _parseASCII(mesh: Mesh, solidData: string) {
        const positions = [];
        const normals = [];
        const indices = [];
        let indicesCount = 0;

        //load facets, ignoring loop as the standard doesn't define it can contain more than vertices
        let facetStart = solidData.indexOf("facet");
        while (facetStart !== -1) {
            const facetEnd = solidData.indexOf("endfacet", facetStart + 5);
            if (facetEnd === -1) {
                break;
            }
            const facet = solidData.substring(facetStart + 5, facetEnd);
            facetStart = solidData.indexOf("facet", facetEnd + 8);
            //one normal per face
            const normalMatches = this.normalPattern.exec(facet);
            this.normalPattern.lastIndex = 0;
            if (!normalMatches) {
                continue;
            }
            const normal = [Number(normalMatches[1]), Number(normalMatches[3]), Number(normalMatches[2])];

            let vertexMatch;
            while ((vertexMatch = this.vertexPattern.exec(facet))) {
                if (!STLFileLoader.DO_NOT_ALTER_FILE_COORDINATES) {
                    positions.push(Number(vertexMatch[1]), Number(vertexMatch[3]), Number(vertexMatch[2]));
                    normals.push(normal[0], normal[1], normal[2]);
                } else {
                    positions.push(Number(vertexMatch[1]), Number(vertexMatch[2]), Number(vertexMatch[3]));

                    // Flipping the second and third component because inverted
                    // when normal was declared.
                    normals.push(normal[0], normal[2], normal[1]);
                }
            }
            if (STLFileLoader.DO_NOT_ALTER_FILE_COORDINATES) {
                indices.push(indicesCount, indicesCount + 2, indicesCount + 1);
                indicesCount += 3;
            } else {
                indices.push(indicesCount++, indicesCount++, indicesCount++);
            }
            this.vertexPattern.lastIndex = 0;
        }

        mesh.setVerticesData(VertexBuffer.PositionKind, positions);
        mesh.setVerticesData(VertexBuffer.NormalKind, normals);
        mesh.setIndices(indices);
        mesh.computeWorldMatrix(true);
    }
}

let _Registered = false;
/**
 * Registers the STLFileLoader scene loader plugin.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterSTLFileLoader(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    RegisterSceneLoaderPlugin(new STLFileLoader());
}
