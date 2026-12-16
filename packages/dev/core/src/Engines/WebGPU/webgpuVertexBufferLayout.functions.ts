import { type VertexBuffer } from "../../Buffers/buffer.pure";
import { type Nullable } from "../../types";

/**
 * Tells whether a vertex buffer layout can read a vertex buffer at its offset: within the buffer's stride, or within the maximum
 * stride for a buffer without one. Otherwise, the buffer is bound at its offset, with a layout of its own. The result is kept in
 * the vertex buffer.
 * @param vertexBuffer the vertex buffer
 * @param maxVertexBufferArrayStride the device's maximum vertex buffer stride
 * @returns whether a layout can read the buffer at its offset
 * @internal
 */
export function _HasValidVertexBufferOffsetRange(vertexBuffer: VertexBuffer, maxVertexBufferArrayStride: number): boolean {
    if (vertexBuffer._validOffsetRange === undefined) {
        const offset = vertexBuffer.effectiveByteOffset;
        const formatSize = vertexBuffer.getSize(true);
        const byteStride = vertexBuffer.effectiveByteStride;

        vertexBuffer._validOffsetRange = (offset + formatSize <= maxVertexBufferArrayStride && byteStride === 0) || (byteStride !== 0 && offset + formatSize <= byteStride);
    }
    return vertexBuffer._validOffsetRange;
}

/**
 * Tells whether a vertex buffer is read with the layout of the attribute before it, which it is when both come from the same GPU
 * buffer, and the layout can read it at its offset.
 * @param currentGPUBuffer the GPU buffer of the attribute before, if its layout can take more attributes
 * @param buffer the GPU buffer of the vertex buffer
 * @param vertexBuffer the vertex buffer, after _HasValidVertexBufferOffsetRange
 * @returns whether the vertex buffer shares the layout of the attribute before it
 * @internal
 */
export function _CanMergeVertexBuffer(currentGPUBuffer: unknown, buffer: unknown, vertexBuffer: VertexBuffer): boolean {
    return !!currentGPUBuffer && currentGPUBuffer === buffer && vertexBuffer._validOffsetRange;
}

/**
 * Counts the vertex buffers a render pipeline binds for attributes, as it groups them: consecutive attributes read from the same
 * GPU buffer, at offsets within its stride, share one.
 * @param vertexBuffers the vertex buffers of the attributes, in the order of the effect's attributes, or null for an attribute
 * whose vertex buffer isn't known, counted as one of its own
 * @param maxVertexBufferArrayStride the device's maximum vertex buffer stride
 * @returns the number of vertex buffers
 * @internal
 */
export function _GetVertexBufferCount(vertexBuffers: ReadonlyArray<Nullable<VertexBuffer>>, maxVertexBufferArrayStride: number): number {
    let count = 0;
    let currentGPUBuffer: unknown = null;
    for (const vertexBuffer of vertexBuffers) {
        if (!vertexBuffer) {
            count++;
            currentGPUBuffer = null;
            continue;
        }
        const buffer = vertexBuffer.effectiveBuffer?.underlyingResource;
        const validOffsetRange = _HasValidVertexBufferOffsetRange(vertexBuffer, maxVertexBufferArrayStride);
        if (!_CanMergeVertexBuffer(currentGPUBuffer, buffer, vertexBuffer)) {
            count++;
            currentGPUBuffer = validOffsetRange ? buffer : null;
        }
    }
    return count;
}
