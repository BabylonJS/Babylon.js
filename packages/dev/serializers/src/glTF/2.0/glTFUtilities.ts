/* eslint-disable jsdoc/require-jsdoc */
import { type INode, type ITexture, AccessorType, MeshPrimitiveMode } from "babylonjs-gltf2interface";
import { type FloatArray, type DataArray, type IndicesArray, type DeepImmutable, type Nullable } from "core/types";
import { type Vector4, Quaternion, TmpVectors, Matrix, Vector3 } from "core/Maths/math.vector";
import { VertexBuffer } from "core/Buffers/buffer";
import { Material } from "core/Materials/material";
import { TransformNode } from "core/Meshes/transformNode";
import { type AbstractMesh } from "core/Meshes/abstractMesh";
import { EnumerateFloatValues } from "core/Buffers/bufferUtils";
import { type Node } from "core/node";
import { Logger } from "core/Misc/logger";
import { TargetCamera } from "core/Cameras/targetCamera";
import { type ShadowLight } from "core/Lights/shadowLight";
import { Epsilon } from "core/Maths/math.constants";
import { Constants } from "core/Engines/constants";
import { ConvertHandednessMatrix } from "../../exportUtils";
import { type AreaLight } from "core/Lights/areaLight";
import { type BaseTexture } from "core/Materials/Textures/baseTexture";
import { type Texture } from "core/Materials/Textures/texture";
import { type OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial.pure";

// Default values for comparison.
export const DefaultTranslation = Vector3.ZeroReadOnly;
export const DefaultRotation = Quaternion.Identity() as DeepImmutable<Quaternion>;
export const DefaultScale = Vector3.OneReadOnly;
const DefaultLoaderCameraParentScaleLh = new Vector3(-1, 1, 1) as DeepImmutable<Vector3>;

/**
 * Get the information necessary for enumerating a vertex buffer.
 * @param vertexBuffer the vertex buffer to enumerate
 * @param meshes the meshes that use the vertex buffer
 * @returns the information necessary to enumerate the vertex buffer
 */
export function GetVertexBufferInfo(vertexBuffer: VertexBuffer, meshes: AbstractMesh[]) {
    const { byteOffset, byteStride, type, normalized } = vertexBuffer;
    const componentCount = vertexBuffer.getSize();
    const totalVertices = meshes.reduce((max, current) => {
        return current.getTotalVertices() > max ? current.getTotalVertices() : max;
    }, -Number.MAX_VALUE); // Get the max total vertices count, to ensure we capture the full range of vertex data used by the meshes.
    const count = totalVertices * componentCount;
    const kind = vertexBuffer.getKind();

    return { byteOffset, byteStride, componentCount, type, count, normalized, totalVertices, kind };
}

export function GetAccessorElementCount(accessorType: AccessorType): number {
    switch (accessorType) {
        case AccessorType.MAT2:
            return 4;
        case AccessorType.MAT3:
            return 9;
        case AccessorType.MAT4:
            return 16;
        case AccessorType.SCALAR:
            return 1;
        case AccessorType.VEC2:
            return 2;
        case AccessorType.VEC3:
            return 3;
        case AccessorType.VEC4:
            return 4;
    }
}

export function FloatsNeed16BitInteger(floatArray: FloatArray): boolean {
    return floatArray.some((value) => value >= 256);
}

export function IsStandardVertexAttribute(type: string): boolean {
    switch (type) {
        case VertexBuffer.PositionKind:
        case VertexBuffer.NormalKind:
        case VertexBuffer.TangentKind:
        case VertexBuffer.ColorKind:
        case VertexBuffer.MatricesIndicesKind:
        case VertexBuffer.MatricesIndicesExtraKind:
        case VertexBuffer.MatricesWeightsKind:
        case VertexBuffer.MatricesWeightsExtraKind:
        case VertexBuffer.UVKind:
        case VertexBuffer.UV2Kind:
        case VertexBuffer.UV3Kind:
        case VertexBuffer.UV4Kind:
        case VertexBuffer.UV5Kind:
        case VertexBuffer.UV6Kind:
            return true;
    }
    return false;
}

/**
 * Checks if glTF only allows the format of a vertex buffer with KHR_mesh_quantization.
 * @param kind the kind of the vertex buffer
 * @param type the type of the components
 * @param normalized whether integer components are normalized
 * @returns true if the extension is needed
 */
export function NeedsMeshQuantization(kind: string, type: number, normalized: boolean): boolean {
    if (type === VertexBuffer.FLOAT) {
        return false;
    }
    if (kind === VertexBuffer.PositionKind || kind === VertexBuffer.NormalKind || kind === VertexBuffer.TangentKind) {
        return true;
    }
    return kind.startsWith("uv") && !(normalized && (type === VertexBuffer.UNSIGNED_BYTE || type === VertexBuffer.UNSIGNED_SHORT));
}

export function GetAccessorType(kind: string, hasVertexColorAlpha: boolean): AccessorType {
    if (kind == VertexBuffer.ColorKind) {
        return hasVertexColorAlpha ? AccessorType.VEC4 : AccessorType.VEC3;
    }

    switch (kind) {
        case VertexBuffer.PositionKind:
        case VertexBuffer.NormalKind:
            return AccessorType.VEC3;
        case VertexBuffer.TangentKind:
        case VertexBuffer.MatricesIndicesKind:
        case VertexBuffer.MatricesIndicesExtraKind:
        case VertexBuffer.MatricesWeightsKind:
        case VertexBuffer.MatricesWeightsExtraKind:
            return AccessorType.VEC4;
        case VertexBuffer.UVKind:
        case VertexBuffer.UV2Kind:
        case VertexBuffer.UV3Kind:
        case VertexBuffer.UV4Kind:
        case VertexBuffer.UV5Kind:
        case VertexBuffer.UV6Kind:
            return AccessorType.VEC2;
    }

    throw new Error(`Unknown kind ${kind}`);
}

export function GetAttributeType(kind: string): string {
    switch (kind) {
        case VertexBuffer.PositionKind:
            return "POSITION";
        case VertexBuffer.NormalKind:
            return "NORMAL";
        case VertexBuffer.TangentKind:
            return "TANGENT";
        case VertexBuffer.ColorKind:
            return "COLOR_0";
        case VertexBuffer.UVKind:
            return "TEXCOORD_0";
        case VertexBuffer.UV2Kind:
            return "TEXCOORD_1";
        case VertexBuffer.UV3Kind:
            return "TEXCOORD_2";
        case VertexBuffer.UV4Kind:
            return "TEXCOORD_3";
        case VertexBuffer.UV5Kind:
            return "TEXCOORD_4";
        case VertexBuffer.UV6Kind:
            return "TEXCOORD_5";
        case VertexBuffer.MatricesIndicesKind:
            return "JOINTS_0";
        case VertexBuffer.MatricesIndicesExtraKind:
            return "JOINTS_1";
        case VertexBuffer.MatricesWeightsKind:
            return "WEIGHTS_0";
        case VertexBuffer.MatricesWeightsExtraKind:
            return "WEIGHTS_1";
    }

    throw new Error(`Unknown kind: ${kind}`);
}

export function GetPrimitiveMode(fillMode: number): MeshPrimitiveMode {
    switch (fillMode) {
        case Material.TriangleFillMode:
            return MeshPrimitiveMode.TRIANGLES;
        case Material.TriangleStripDrawMode:
            return MeshPrimitiveMode.TRIANGLE_STRIP;
        case Material.TriangleFanDrawMode:
            return MeshPrimitiveMode.TRIANGLE_FAN;
        case Material.PointListDrawMode:
        case Material.PointFillMode:
            return MeshPrimitiveMode.POINTS;
        case Material.LineLoopDrawMode:
            return MeshPrimitiveMode.LINE_LOOP;
        case Material.LineListDrawMode:
            return MeshPrimitiveMode.LINES;
        case Material.LineStripDrawMode:
            return MeshPrimitiveMode.LINE_STRIP;
    }

    throw new Error(`Unknown fill mode: ${fillMode}`);
}

export function IsTriangleFillMode(fillMode: number): boolean {
    switch (fillMode) {
        case Material.TriangleFillMode:
        case Material.TriangleStripDrawMode:
        case Material.TriangleFanDrawMode:
            return true;
    }

    return false;
}

export function NormalizeTangent(tangent: Vector4 | Vector3) {
    const length = Math.sqrt(tangent.x * tangent.x + tangent.y * tangent.y + tangent.z * tangent.z);
    if (length > 0) {
        tangent.x /= length;
        tangent.y /= length;
        tangent.z /= length;
    }
}

export function ConvertToRightHandedPosition(value: Vector3): Vector3 {
    value.x *= -1;
    return value;
}

/** @internal */
export function ConvertToRightHandedTransformMatrix(matrix: Matrix): Matrix {
    ConvertHandednessMatrix.invertToRef(TmpVectors.Matrix[0]).multiplyToRef(matrix, matrix).multiplyToRef(ConvertHandednessMatrix, matrix);
    return matrix;
}

/**
 * Converts, in-place, a left-handed quaternion to a right-handed quaternion via a change of basis.
 * @param value the unit quaternion to convert
 * @returns the converted quaternion
 */
export function ConvertToRightHandedRotation(value: Quaternion): Quaternion {
    /**
     * This is the simplified version of the following equation:
     *    q' = to_quaternion(M * to_matrix(q) * M^-1)
     * where M is the conversion matrix `convertHandednessMatrix`,
     * q is the input quaternion, and q' is the converted quaternion.
     * Reference: https://d3cw3dd2w32x2b.cloudfront.net/wp-content/uploads/2015/01/matrix-to-quat.pdf
     */
    if (value.x * value.x + value.y * value.y > 0.5) {
        const absX = Math.abs(value.x);
        const absY = Math.abs(value.y);
        if (absX > absY) {
            const sign = Math.sign(value.x);
            value.x = absX;
            value.y *= -sign;
            value.z *= -sign;
            value.w *= sign;
        } else {
            const sign = Math.sign(value.y);
            value.x *= -sign;
            value.y = absY;
            value.z *= sign;
            value.w *= -sign;
        }
    } else {
        const absZ = Math.abs(value.z);
        const absW = Math.abs(value.w);
        if (absZ > absW) {
            const sign = Math.sign(value.z);
            value.x *= -sign;
            value.y *= sign;
            value.z = absZ;
            value.w *= -sign;
        } else {
            const sign = Math.sign(value.w);
            value.x *= sign;
            value.y *= -sign;
            value.z *= -sign;
            value.w = absW;
        }
    }

    return value;
}

/**
 * Pre-multiplies a 180-degree Y rotation to the quaternion, in order to match glTF's flipped forward direction for cameras.
 * @param rotation Target camera rotation.
 */
export function Rotate180Y(rotation: Quaternion): void {
    // Simplified from: rotation * (0, 1, 0, 0).
    rotation.copyFromFloats(-rotation.z, rotation.w, rotation.x, -rotation.y);
}

/**
 * Collapses GLTF parent and node into a single node, ignoring scaling.
 * This is useful for removing nodes that were added by the GLTF importer.
 * @param node Original GLTF node (Light or Camera).
 * @param parentNode Target parent node.
 */
export function CollapseChildIntoParent(node: INode, parentNode: INode): void {
    const parentTranslation = Vector3.FromArrayToRef(parentNode.translation || [0, 0, 0], 0, TmpVectors.Vector3[0]);
    const parentRotation = Quaternion.FromArrayToRef(parentNode.rotation || [0, 0, 0, 1], 0, TmpVectors.Quaternion[0]);
    const parentMatrix = Matrix.ComposeToRef(DefaultScale, parentRotation, parentTranslation, TmpVectors.Matrix[0]);

    const translation = Vector3.FromArrayToRef(node.translation || [0, 0, 0], 0, TmpVectors.Vector3[2]);
    const rotation = Quaternion.FromArrayToRef(node.rotation || [0, 0, 0, 1], 0, TmpVectors.Quaternion[1]);
    const matrix = Matrix.ComposeToRef(DefaultScale, rotation, translation, TmpVectors.Matrix[1]);

    parentMatrix.multiplyToRef(matrix, matrix);
    matrix.decompose(undefined, parentRotation, parentTranslation);

    if (parentTranslation.equalsWithEpsilon(DefaultTranslation, Epsilon)) {
        delete parentNode.translation;
    } else {
        parentNode.translation = parentTranslation.asArray();
    }

    if (parentRotation.equalsWithEpsilon(DefaultRotation, Epsilon)) {
        delete parentNode.rotation;
    } else {
        parentNode.rotation = parentRotation.asArray();
    }

    if (parentNode.scale) {
        delete parentNode.scale;
    }
}

/**
 * Checks whether a camera or light node is candidate for collapsing with its parent node.
 * This is useful for roundtrips, as the glTF Importer parents a new node to
 * lights and cameras to store their original transformation information.
 * @param babylonNode Babylon light or camera node.
 * @param parentBabylonNode Target Babylon parent node.
 * @returns True if the two nodes can be merged, false otherwise.
 */
export function IsChildCollapsible(babylonNode: ShadowLight | TargetCamera | AreaLight, parentBabylonNode: Node): boolean {
    if (!(parentBabylonNode instanceof TransformNode)) {
        return false;
    }

    // Verify child is the only descendant
    const isOnlyDescendant = parentBabylonNode.getChildren().length === 1 && babylonNode.getChildren().length === 0 && babylonNode.parent === parentBabylonNode;
    if (!isOnlyDescendant) {
        return false;
    }

    // Verify parent has the expected scaling, determined by the node type and scene's coordinate system.
    const scene = babylonNode.getScene();
    const expectedScale = babylonNode instanceof TargetCamera && !scene.useRightHandedSystem ? DefaultLoaderCameraParentScaleLh : DefaultScale;

    if (!parentBabylonNode.scaling.equalsWithEpsilon(expectedScale, Epsilon)) {
        Logger.Warn(`Cannot collapse node ${babylonNode.name} into parent node ${parentBabylonNode.name} with modified scaling.`);
        return false;
    }

    return true;
}

/**
 * Converts an IndicesArray into either a Uint32Array or Uint16Array.
 * If the `start` and `count` parameters specify a subset of the array, a new view is created.
 * If the input is a number[] or another type of typed array, such as the Uint8Array of a loaded glTF with 8-bit indices, the data is copied into a new buffer.
 * @param indices input array to be converted
 * @param start starting index
 * @param count number of indices
 * @param is32Bits whether the output should be Uint32Array (true) or Uint16Array (false) when the data is copied
 * @returns a Uint32Array or Uint16Array
 * @internal
 */
export function IndicesArrayToTypedSubarray(indices: IndicesArray, start: number, count: number, is32Bits: boolean): Uint32Array | Uint16Array {
    let processedIndices = indices;
    if (start !== 0 || count !== indices.length) {
        processedIndices = Array.isArray(indices) ? indices.slice(start, start + count) : indices.subarray(start, start + count);
    }

    // If Int32Array, cast the indices (which should all be positive) to Uint32Array
    if (processedIndices instanceof Int32Array) {
        return new Uint32Array(processedIndices.buffer, processedIndices.byteOffset, processedIndices.length);
    }

    if (processedIndices instanceof Uint16Array || processedIndices instanceof Uint32Array) {
        return processedIndices;
    }

    return is32Bits ? new Uint32Array(processedIndices) : new Uint16Array(processedIndices);
}

export function DataArrayToUint8Array(data: DataArray): Uint8Array {
    if (data instanceof Array) {
        const floatData = new Float32Array(data);
        return new Uint8Array(floatData.buffer, floatData.byteOffset, floatData.byteLength);
    }

    return ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
}

export function GetMinMax(data: DataArray, byteOffset: number, byteStride: number, size: number, type: number, count: number): { min: number[]; max: number[] } {
    const min = new Array<number>(size).fill(Infinity);
    const max = new Array<number>(size).fill(-Infinity);
    // The bounds of a glTF accessor are the values in the buffer, even if the accessor is normalized.
    EnumerateFloatValues(data, byteOffset, byteStride, size, type, count * size, false, (values) => {
        for (let i = 0; i < size; i++) {
            min[i] = Math.min(min[i], values[i]);
            max[i] = Math.max(max[i], values[i]);
        }
    });

    return { min, max };
}

/**
 * Removes, in-place, object properties which have the same value as the default value.
 * Useful for avoiding unnecessary properties in the glTF JSON.
 * @param object the object to omit default values from
 * @param defaultValues a partial object with default values
 * @returns object with default values omitted
 */
export function OmitDefaultValues<T extends object>(object: T, defaultValues: Partial<T>): T {
    for (const [key, value] of Object.entries(object)) {
        const defaultValue = defaultValues[key as keyof T];
        if ((Array.isArray(value) && Array.isArray(defaultValue) && AreArraysEqual(value, defaultValue)) || value === defaultValue) {
            delete object[key as keyof T];
        }
    }
    return object;
}

/**
 * Copies the sampling parameters (UV set, wrap modes and UV transform) used to reference a texture in glTF.
 * @param from The texture to copy the sampling parameters from
 * @param to The texture to copy the sampling parameters to
 */
export function CopyTextureSampling(from: BaseTexture, to: Texture): void {
    const source = from as Texture;
    to.coordinatesIndex = from.coordinatesIndex;
    to.wrapU = from.wrapU;
    to.wrapV = from.wrapV;
    to.uOffset = source.uOffset ?? 0;
    to.vOffset = source.vOffset ?? 0;
    to.uScale = source.uScale ?? 1;
    to.vScale = source.vScale ?? 1;
    to.uAng = source.uAng ?? 0;
    to.vAng = source.vAng ?? 0;
    to.wAng = source.wAng ?? 0;
    to.uRotationCenter = source.uRotationCenter ?? 0.5;
    to.vRotationCenter = source.vRotationCenter ?? 0.5;
    to.wRotationCenter = source.wRotationCenter ?? 0.5;
    to.homogeneousRotationInUVTransform = source.homogeneousRotationInUVTransform ?? false;
}

// The extensions that hold the image of a glTF texture instead of its source, for an image of their type.
const TextureImageSourceExtensions = ["KHR_texture_basisu", "EXT_texture_webp", "EXT_texture_avif"];

/**
 * Gets the image a glTF texture samples: its source, or the source of the extension that holds it instead, as
 * KHR_texture_basisu, EXT_texture_webp and EXT_texture_avif do for an image of their type.
 * @param texture The glTF texture
 * @returns The index of the image, or undefined when the texture has none
 */
export function GetTextureImageSource(texture: ITexture | undefined): number | undefined {
    if (!texture) {
        return undefined;
    }
    // The exporter compares the image of every glTF texture this way when it exports a texture, so return the source
    // of a texture without extensions, the common case, right away.
    const extensions = texture.extensions;
    if (!extensions) {
        return texture.source;
    }
    for (const extensionName of TextureImageSourceExtensions) {
        const source = (extensions[extensionName] as { source?: unknown } | undefined)?.source;
        if (typeof source === "number") {
            return source;
        }
    }
    return texture.source;
}

/** The sampling modes with a mipmap filter, and the mode a texture without mipmaps is sampled with instead. */
const SamplingModesWithoutMipmaps: { [samplingMode: number]: number } = {
    [Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST]: Constants.TEXTURE_NEAREST_NEAREST,
    [Constants.TEXTURE_NEAREST_NEAREST_MIPLINEAR]: Constants.TEXTURE_NEAREST_NEAREST,
    [Constants.TEXTURE_NEAREST_LINEAR_MIPNEAREST]: Constants.TEXTURE_NEAREST_LINEAR,
    [Constants.TEXTURE_NEAREST_LINEAR_MIPLINEAR]: Constants.TEXTURE_NEAREST_LINEAR,
    [Constants.TEXTURE_LINEAR_NEAREST_MIPNEAREST]: Constants.TEXTURE_LINEAR_NEAREST,
    [Constants.TEXTURE_LINEAR_NEAREST_MIPLINEAR]: Constants.TEXTURE_LINEAR_NEAREST,
    [Constants.TEXTURE_LINEAR_LINEAR_MIPNEAREST]: Constants.TEXTURE_LINEAR_LINEAR,
    [Constants.TEXTURE_LINEAR_LINEAR_MIPLINEAR]: Constants.TEXTURE_LINEAR_LINEAR,
};

/**
 * Gets the sampling mode a texture is sampled with, which a texture baked from it is exported with: the engine
 * ignores the mipmap filter of the sampling mode of a texture without mipmaps.
 * @param texture The texture
 * @returns The sampling mode
 */
export function GetEffectiveSamplingMode(texture: BaseTexture): number {
    const samplingMode = texture.samplingMode;
    return texture.getInternalTexture()?.useMipMaps ? samplingMode : (SamplingModesWithoutMipmaps[samplingMode] ?? samplingMode);
}

/**
 * Generate a key identifying a texture's image data together with its sampling state (UV set, wrap modes and
 * UV transform). A merge with shared sampling copies or bakes this state, so its result can only be reused for
 * inputs that are sampled identically.
 * @param texture The texture to generate a key for
 * @param missing The key to use when there is no texture
 * @returns A key for the texture and its sampling state
 */
export function GetSampledTextureKey(texture: Nullable<BaseTexture>, missing: string): string {
    const internalTexture = texture?.getInternalTexture();
    if (!texture || !internalTexture) {
        return missing;
    }
    return `${internalTexture.uniqueId}:${texture.coordinatesIndex}:${texture.wrapU}:${texture.wrapV}:${texture.getTextureMatrix().asArray().join(",")}`;
}

/**
 * Lower bound on transmission color channels before taking -log(), matching the renderer's `Epsilon`
 * (openpbrVolumeFunctions) and the glTF loader, so a zero channel maps to a finite extinction.
 */
export const MinTransmissionColor = 1e-7;

/**
 * Computes the KHR_materials_volume attenuation exported for a volumetric OpenPBR material, blending the
 * transmission and subsurface slabs. The transmission extinction is the renderer's: absorption is shifted to be
 * non-negative using the (untextured) transmission scatter factor, since glTF attenuation can't be textured.
 * @param material The OpenPBR material
 * @param transmissionVolume Whether the transmission slab contributes a volume
 * @param subsurfaceVolume Whether the subsurface slab contributes a volume
 * @returns The exported attenuation color and distance
 */
export function GetOpenPBRVolumeAttenuation(
    material: OpenPBRMaterial,
    transmissionVolume: boolean,
    subsurfaceVolume: boolean
): { attenuationColor: number[]; attenuationDistance: number } {
    let transmissionAttenuationDistance;
    const transmissionAttenuationColor = [1, 1, 1];
    if (transmissionVolume && material.transmissionDepth > 0) {
        const invDepth = 1.0 / material.transmissionDepth;
        let transmissionExtinctionCoefficient = new Vector3(
            -Math.log(Math.max(material.transmissionColor.r, MinTransmissionColor)) * invDepth,
            -Math.log(Math.max(material.transmissionColor.g, MinTransmissionColor)) * invDepth,
            -Math.log(Math.max(material.transmissionColor.b, MinTransmissionColor)) * invDepth
        );
        const transmissionScatteringCoefficient = new Vector3(
            material.transmissionScatter.r * invDepth,
            material.transmissionScatter.g * invDepth,
            material.transmissionScatter.b * invDepth
        );
        const transmissionAbsorptionCoefficient = transmissionExtinctionCoefficient.subtract(transmissionScatteringCoefficient);
        const minCoeff = Math.min(transmissionAbsorptionCoefficient.x, transmissionAbsorptionCoefficient.y, transmissionAbsorptionCoefficient.z);
        if (minCoeff < 0) {
            transmissionAbsorptionCoefficient.x = transmissionAbsorptionCoefficient.x - minCoeff;
            transmissionAbsorptionCoefficient.y = transmissionAbsorptionCoefficient.y - minCoeff;
            transmissionAbsorptionCoefficient.z = transmissionAbsorptionCoefficient.z - minCoeff;
        }
        transmissionExtinctionCoefficient = transmissionAbsorptionCoefficient.add(transmissionScatteringCoefficient);
        const maxCoeff = Math.max(transmissionExtinctionCoefficient.x, transmissionExtinctionCoefficient.y, transmissionExtinctionCoefficient.z);
        transmissionAttenuationDistance = 1.0 / maxCoeff;
        transmissionAttenuationColor[0] = Math.exp(-transmissionExtinctionCoefficient.x * transmissionAttenuationDistance);
        transmissionAttenuationColor[1] = Math.exp(-transmissionExtinctionCoefficient.y * transmissionAttenuationDistance);
        transmissionAttenuationColor[2] = Math.exp(-transmissionExtinctionCoefficient.z * transmissionAttenuationDistance);
    } else {
        // transmissionDepth == 0
        transmissionAttenuationDistance = Number.MAX_VALUE;
    }
    let subsurfaceAttenuationDistance = 1;
    const subsurfaceAttenuationColor = [1, 1, 1];
    if (subsurfaceVolume) {
        const r = material.subsurfaceRadius;
        const radiusScale = material.subsurfaceRadiusScale;
        const mfp = new Vector3(radiusScale.r, radiusScale.g, radiusScale.b).multiplyByFloats(r, r, r);
        const extinctionCoeff = new Vector3(1.0 / Math.max(mfp.x, 1e-6), 1.0 / Math.max(mfp.y, 1e-6), 1.0 / Math.max(mfp.z, 1e-6));
        const maxCoeff = Math.max(extinctionCoeff.x, extinctionCoeff.y, extinctionCoeff.z);
        subsurfaceAttenuationDistance = 1.0 / maxCoeff;
        subsurfaceAttenuationColor[0] = Math.exp(-extinctionCoeff.x * subsurfaceAttenuationDistance);
        subsurfaceAttenuationColor[1] = Math.exp(-extinctionCoeff.y * subsurfaceAttenuationDistance);
        subsurfaceAttenuationColor[2] = Math.exp(-extinctionCoeff.z * subsurfaceAttenuationDistance);
    }

    const subsurfaceFractionOfDielectric = (1.0 - material.transmissionWeight) * material.subsurfaceWeight;
    const subsurfaceAndTransmissionFractionOfDielectric = subsurfaceFractionOfDielectric + material.transmissionWeight;
    const reciprocalOfSubsurfaceAndTransmissionFractionOfDielectric = 1.0 / Math.max(subsurfaceAndTransmissionFractionOfDielectric, 1e-6);
    const transWeight = material.transmissionWeight * reciprocalOfSubsurfaceAndTransmissionFractionOfDielectric;
    const subsurfWeight = subsurfaceFractionOfDielectric * reciprocalOfSubsurfaceAndTransmissionFractionOfDielectric;

    return {
        attenuationColor: transmissionAttenuationColor.map((c, i) => c * transWeight + subsurfaceAttenuationColor[i] * subsurfWeight),
        attenuationDistance: transmissionAttenuationDistance * transWeight + subsurfaceAttenuationDistance * subsurfWeight,
    };
}

function AreArraysEqual(array1: unknown[], array2: unknown[]): boolean {
    return array1.length === array2.length && array1.every((val, i) => val === array2[i]);
}
