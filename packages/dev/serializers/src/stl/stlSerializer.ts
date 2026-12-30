import { Mesh } from "core/Meshes/mesh";
import { InstancedMesh } from "core/Meshes/instancedMesh";
import { VertexBuffer } from "core/Buffers/buffer";
import { Vector3 } from "core/Maths/math.vector";
import { Material } from "core/Materials/material";
import { type SubMesh } from "core/Meshes/subMesh";
import { type IndicesArray, type Nullable } from "core/types";

const FacetNormalPattern =
    /normal[\s]+([-+]?[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)/;
const FacetVertexPattern =
    /vertex[\s]+([-+]?[0-9]+(?:\.[0-9]*)?(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)[\s]+([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?)/;

function GetSafeSolidName(rawName: string): string {
    if (!rawName) {
        return "";
    }
    if (rawName.indexOf("\n") !== -1 || rawName.indexOf("\r") !== -1) {
        let tokenEnd = 0;
        while (tokenEnd < rawName.length && !/\s/.test(rawName[tokenEnd])) {
            tokenEnd++;
        }
        return rawName.substring(0, tokenEnd);
    }
    if (/\s/.test(rawName[0])) {
        return "";
    }
    let firstSpace = -1;
    for (let i = 0; i < rawName.length; i++) {
        if (/\s/.test(rawName[i])) {
            firstSpace = i;
            break;
        }
    }
    if (firstSpace === -1) {
        return rawName;
    }
    const suffix = rawName.substring(firstSpace);
    const facetIndex = suffix.indexOf("facet");
    const facetSuffix = facetIndex !== -1 ? suffix.substring(facetIndex + 5) : "";
    const hasFacetData = facetIndex !== -1 && (FacetNormalPattern.test(facetSuffix) || FacetVertexPattern.test(facetSuffix));
    if (suffix.indexOf("solid ") !== -1 || suffix.indexOf("endsolid") !== -1 || hasFacetData) {
        return rawName.substring(0, firstSpace);
    }
    return rawName;
}

/**
 * Class for generating STL data from a Babylon scene.
 */
export class STLExport {
    /**
     * Exports the geometry of a Mesh array in .STL file format (ASCII)
     * @param meshes list defines the mesh to serialize
     * @param download triggers the automatic download of the file.
     * @param fileName changes the downloads fileName.
     * @param binary changes the STL to a binary type.
     * @param isLittleEndian toggle for binary type exporter.
     * @param doNotBakeTransform toggle if meshes transforms should be baked or not. The transforms of meshes that have a parent, children or instances, that share their geometry, or that are mirrored and have no index buffer are only applied to the exported vertices.
     * @param supportInstancedMeshes toggle to export instanced Meshes. Enabling support for instanced meshes will override doNoBakeTransform as true
     * @param exportIndividualMeshes toggle to export each mesh as an independent mesh. By default, all the meshes are combined into one mesh. This property has no effect when exporting in binary format
     * @returns the STL as UTF8 string
     */
    public static CreateSTL(
        meshes: (Mesh | InstancedMesh)[],
        download: boolean = true,
        fileName: string = "stlmesh",
        binary: boolean = false,
        isLittleEndian: boolean = true,
        doNotBakeTransform: boolean = false,
        supportInstancedMeshes: boolean = false,
        exportIndividualMeshes: boolean = false
    ): any {
        //Binary support adapted from https://gist.github.com/paulkaplan/6d5f0ab2c7e8fdc68a61

        const getFaceData = function (indices: any, vertices: any, i: number, isReversed: boolean) {
            const [offset1, offset2] = isReversed ? [2, 1] : [1, 2];
            const id = [indices[i] * 3, indices[i + offset1] * 3, indices[i + offset2] * 3];
            const v = [
                new Vector3(vertices[id[0]], vertices[id[0] + 2], vertices[id[0] + 1]),
                new Vector3(vertices[id[1]], vertices[id[1] + 2], vertices[id[1] + 1]),
                new Vector3(vertices[id[2]], vertices[id[2] + 2], vertices[id[2] + 1]),
            ];
            const p1p2 = v[0].subtract(v[1]);
            const p3p2 = v[2].subtract(v[1]);
            const n = Vector3.Cross(p3p2, p1p2).normalize();

            return { v, n };
        };

        const writeVector = function (dataview: any, offset: number, vector: Vector3, isLittleEndian: boolean) {
            offset = writeFloat(dataview, offset, vector.x, isLittleEndian);
            offset = writeFloat(dataview, offset, vector.y, isLittleEndian);
            return writeFloat(dataview, offset, vector.z, isLittleEndian);
        };

        const writeFloat = function (dataview: any, offset: number, value: number, isLittleEndian: boolean) {
            dataview.setFloat32(offset, value, isLittleEndian);
            return offset + 4;
        };

        // Baking the transform of a mesh changes its vertices and resets its local matrix. That moves the clones and instances of the mesh,
        // and the mesh itself if it has a parent. Such meshes are exported from a transformed copy of their vertices instead.
        const canBakeTransform = function (mesh: InstancedMesh | Mesh): mesh is Mesh {
            return (
                !doNotBakeTransform &&
                mesh instanceof Mesh &&
                mesh.geometry?.meshes.length === 1 &&
                !mesh.hasInstances &&
                !mesh.hasThinInstances &&
                !mesh.parent &&
                mesh.getChildren().length === 0 &&
                // The baking of a mirrored transform reverses the facets in the index buffer
                !(mesh.isUnIndexed && mesh.computeWorldMatrix(true).determinant() < 0)
            );
        };

        const getVerticesData = function (mesh: InstancedMesh | Mesh, useWorldMatrix: boolean) {
            if (useWorldMatrix) {
                let sourceMesh = mesh;
                if (mesh instanceof InstancedMesh) {
                    sourceMesh = mesh.sourceMesh;
                }
                const data = sourceMesh.getVerticesData(VertexBuffer.PositionKind, true, true);
                if (!data) {
                    return [];
                }
                const temp = Vector3.Zero();
                const worldMatrix = mesh.computeWorldMatrix(true);
                let index;
                for (index = 0; index < data.length; index += 3) {
                    Vector3.TransformCoordinatesFromFloatsToRef(data[index], data[index + 1], data[index + 2], worldMatrix, temp).toArray(data, index);
                }
                return data;
            } else {
                return mesh.getVerticesData(VertexBuffer.PositionKind) || [];
            }
        };

        // The indices of the triangles that a sub mesh draws without an index buffer
        const getUnIndexedTriangles = function (subMesh: SubMesh): number[] {
            const start = subMesh.verticesStart;
            const end = start + subMesh.verticesCount - 2;
            const triangles: number[] = [];
            switch (subMesh.getRenderingMesh().overrideRenderingFillMode ?? subMesh.getMaterial()?.fillMode ?? Material.TriangleFillMode) {
                case Material.TriangleFillMode:
                case Material.WireFrameFillMode:
                case Material.PointFillMode:
                    for (let i = start; i < end; i += 3) {
                        triangles.push(i, i + 1, i + 2);
                    }
                    break;
                case Material.TriangleStripDrawMode:
                    for (let i = start; i < end; i++) {
                        // Every other triangle of a strip has the opposite winding
                        const isOdd = (i - start) % 2;
                        triangles.push(i + isOdd, i + 1 - isOdd, i + 2);
                    }
                    break;
                case Material.TriangleFanDrawMode:
                    for (let i = start; i < end; i++) {
                        triangles.push(start, i + 1, i + 2);
                    }
                    break;
            }
            return triangles;
        };

        const getIndices = function (mesh: InstancedMesh | Mesh): IndicesArray {
            const sourceMesh = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh;
            return sourceMesh.isUnIndexed ? (sourceMesh.subMeshes ?? []).flatMap(getUnIndexedTriangles) : mesh.getIndices() || [];
        };

        const isWindingReversed = function (sourceMesh: Mesh, material: Nullable<Material>) {
            // The glTF, FBX and USD loaders keep the winding of the file and set the side orientation of the mesh instead.
            // The hint compares that orientation with the handedness of the scene when it was set, which may have changed since.
            const isMeshReversed = sourceMesh._internalAbstractMeshDataInfo._sideOrientationHint;
            const isMaterialReversed = !!material && material._getEffectiveOrientation(sourceMesh) !== sourceMesh.sideOrientation;
            return isMeshReversed !== isMaterialReversed;
        };

        const getReversedFacets = function (mesh: InstancedMesh | Mesh, facetCount: number, useWorldMatrix: boolean) {
            const sourceMesh = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh;
            // getVerticesData applies the world matrix without flipping the faces, unlike the baking
            const isMirrored = useWorldMatrix && mesh.getWorldMatrix().determinant() < 0;
            const reversedFacets: boolean[] = new Array(Math.ceil(facetCount)).fill(isWindingReversed(sourceMesh, null) !== isMirrored);
            let unIndexedStart = 0;
            for (const subMesh of sourceMesh.subMeshes ?? []) {
                const isReversed = isWindingReversed(sourceMesh, subMesh.getMaterial()) !== isMirrored;
                const start = sourceMesh.isUnIndexed ? unIndexedStart : subMesh.indexStart;
                const end = start + (sourceMesh.isUnIndexed ? getUnIndexedTriangles(subMesh).length : subMesh.indexCount);
                reversedFacets.fill(isReversed, start / 3, end / 3);
                unIndexedStart = end;
            }
            return reversedFacets;
        };

        if (supportInstancedMeshes) {
            doNotBakeTransform = true;
        }

        let data: DataView<ArrayBuffer> | string = "";

        let faceCount = 0;
        let offset = 0;

        if (binary) {
            for (let i = 0; i < meshes.length; i++) {
                const mesh = meshes[i];
                faceCount += getIndices(mesh).length / 3;
            }

            const bufferSize = 84 + 50 * faceCount;
            const buffer = new ArrayBuffer(bufferSize);
            data = new DataView(buffer);

            offset += 80;
            data.setUint32(offset, faceCount, isLittleEndian);
            offset += 4;
        } else {
            if (!exportIndividualMeshes) {
                data = "solid stlmesh\r\n";
            }
        }

        for (let i = 0; i < meshes.length; i++) {
            const mesh = meshes[i];
            let solidName = "";
            if (!binary && exportIndividualMeshes) {
                solidName = GetSafeSolidName(mesh.name || "");
                data += "solid " + solidName + "\r\n";
            }
            let useWorldMatrix = supportInstancedMeshes || !doNotBakeTransform;
            if (canBakeTransform(mesh)) {
                mesh.bakeCurrentTransformIntoVertices();
                useWorldMatrix = false;
            }
            const vertices = getVerticesData(mesh, useWorldMatrix);
            const indices = getIndices(mesh);
            const reversedFacets = getReversedFacets(mesh, indices.length / 3, useWorldMatrix);

            for (let i = 0; i < indices.length; i += 3) {
                const fd = getFaceData(indices, vertices, i, reversedFacets[i / 3]);

                if (binary) {
                    offset = writeVector(data, offset, fd.n, isLittleEndian);
                    offset = writeVector(data, offset, fd.v[0], isLittleEndian);
                    offset = writeVector(data, offset, fd.v[1], isLittleEndian);
                    offset = writeVector(data, offset, fd.v[2], isLittleEndian);
                    offset += 2;
                } else {
                    data += "\tfacet normal " + fd.n.x + " " + fd.n.y + " " + fd.n.z + "\r\n";
                    data += "\t\touter loop\r\n";
                    data += "\t\t\tvertex " + fd.v[0].x + " " + fd.v[0].y + " " + fd.v[0].z + "\r\n";
                    data += "\t\t\tvertex " + fd.v[1].x + " " + fd.v[1].y + " " + fd.v[1].z + "\r\n";
                    data += "\t\t\tvertex " + fd.v[2].x + " " + fd.v[2].y + " " + fd.v[2].z + "\r\n";
                    data += "\t\tendloop\r\n";
                    data += "\tendfacet\r\n";
                }
            }
            if (!binary && exportIndividualMeshes) {
                data += "endsolid " + solidName + "\r\n";
            }
        }

        if (!binary && !exportIndividualMeshes) {
            data += "endsolid stlmesh";
        }

        if (download) {
            const a = document.createElement("a");
            const blob = new Blob([data], { type: "application/octet-stream" });
            a.href = window.URL.createObjectURL(blob);
            a.download = fileName + ".stl";
            a.click();
        }

        return data;
    }
}
