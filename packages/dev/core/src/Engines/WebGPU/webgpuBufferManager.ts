/* eslint-disable babylonjs/available */
import { type DataBuffer } from "../../Buffers/dataBuffer";
import { WebGPUDataBuffer } from "../../Meshes/WebGPU/webgpuDataBuffer";
import { FromHalfFloat } from "../../Misc/textureTools";
import { type Nullable, type TypedArray } from "../../types";
import { allocateAndCopyTypedBuffer } from "../abstractEngine.functions";
import { Constants } from "../constants";
import { type WebGPUEngine } from "../webgpuEngine";
// eslint-disable-next-line @typescript-eslint/naming-convention
import * as WebGPUConstants from "./webgpuConstants";

// Float16Array (ES2025) where the browser has it: it is not in the TypeScript libraries the engine builds with
type Float16ArrayConstructor = new (buffer: ArrayBufferLike, byteOffset?: number, length?: number) => ArrayLike<number>;

type NumericTypedArray = Exclude<TypedArray, BigInt64Array | BigUint64Array>;

/** @internal */
export class WebGPUBufferManager {
    private _engine: WebGPUEngine;
    private _device: GPUDevice;
    private _deferredReleaseBuffers: Array<GPUBuffer> = [];

    private static _IsGPUBuffer(buffer: DataBuffer | GPUBuffer): buffer is GPUBuffer {
        return (buffer as DataBuffer).underlyingResource === undefined;
    }

    private static _FlagsToString(flags: GPUBufferUsageFlags, suffix = "") {
        let result = suffix;

        for (let i = 0; i <= 9; ++i) {
            if (flags & (1 << i)) {
                if (result) {
                    result += "_";
                }
                result += WebGPUConstants.BufferUsage[1 << i];
            }
        }

        return result;
    }

    constructor(engine: WebGPUEngine, device: GPUDevice) {
        this._engine = engine;
        this._device = device;
    }

    public createRawBuffer(viewOrSize: ArrayBufferView | number, flags: GPUBufferUsageFlags, mappedAtCreation = false, label?: string): GPUBuffer {
        const alignedLength = (viewOrSize as ArrayBufferView).byteLength !== undefined ? ((viewOrSize as ArrayBufferView).byteLength + 3) & ~3 : ((viewOrSize as number) + 3) & ~3; // 4 bytes alignments (because of the upload which requires this)
        const verticesBufferDescriptor = {
            label: "BabylonWebGPUDevice" + this._engine.uniqueId + "_" + WebGPUBufferManager._FlagsToString(flags, label ?? "Buffer") + "_size" + alignedLength,
            mappedAtCreation,
            size: alignedLength,
            usage: flags,
        };

        return this._device.createBuffer(verticesBufferDescriptor);
    }

    public createBuffer(viewOrSize: ArrayBufferView | number, flags: GPUBufferUsageFlags, label?: string): WebGPUDataBuffer {
        const isView = (viewOrSize as ArrayBufferView).byteLength !== undefined;
        const dataBuffer = new WebGPUDataBuffer();
        const labelId = "DataBufferUniqueId=" + dataBuffer.uniqueId;
        dataBuffer.buffer = this.createRawBuffer(viewOrSize, flags, undefined, label ? labelId + "-" + label : labelId);
        dataBuffer.references = 1;
        // Next line should work, because the "size" property of GPUBuffer is required by the spec, but it seems that it fails in the CI / in playwright tests. So, we will recalculate the aligned size ourselves.
        //dataBuffer.capacity = dataBuffer.buffer.size;
        dataBuffer.capacity = (viewOrSize as ArrayBufferView).byteLength !== undefined ? ((viewOrSize as ArrayBufferView).byteLength + 3) & ~3 : ((viewOrSize as number) + 3) & ~3; // 4 bytes alignments (because of the upload which requires this)
        dataBuffer.engineId = this._engine.uniqueId;

        if (isView) {
            this.setSubData(dataBuffer, 0, viewOrSize as ArrayBufferView);
        }

        return dataBuffer;
    }

    // This calls GPUBuffer.writeBuffer() with no alignment corrections
    // dstByteOffset and byteLength must both be aligned to 4 bytes and bytes moved must be within src and dst arrays
    public setRawData(buffer: GPUBuffer, dstByteOffset: number, src: ArrayBufferView, srcByteOffset: number, byteLength: number): void {
        srcByteOffset += src.byteOffset;

        this._device.queue.writeBuffer(buffer, dstByteOffset, src.buffer, srcByteOffset, byteLength);
    }

    // This calls GPUBuffer.writeBuffer() with alignment corrections (dstByteOffset and byteLength will be aligned to 4 byte boundaries)
    // If alignment is needed, src must be a full copy of dataBuffer, or at least should be large enough to cope with the additional bytes copied because of alignment!
    public setSubData(dataBuffer: WebGPUDataBuffer, dstByteOffset: number, src: ArrayBufferView, srcByteOffset = 0, byteLength = 0): void {
        const buffer = dataBuffer.underlyingResource as GPUBuffer;

        byteLength = byteLength || src.byteLength - srcByteOffset;

        // Make sure the dst offset is aligned to 4 bytes
        const startPre = dstByteOffset & 3;

        srcByteOffset -= startPre;
        dstByteOffset -= startPre;

        // Make sure the byte length is aligned to 4 bytes
        const originalByteLength = byteLength;

        byteLength = (byteLength + startPre + 3) & ~3;

        // Check if the backing buffer of src is large enough to cope with the additional bytes copied because of alignment
        const backingBufferSize = src.buffer.byteLength - src.byteOffset;

        if (backingBufferSize < byteLength) {
            // Not enough place in the backing buffer for the aligned copy.
            // Creates a new buffer and copy the source data to it.
            // The buffer will have byteLength - originalByteLength zeros at the end.
            const tmpBuffer = new Uint8Array(byteLength);
            tmpBuffer.set(new Uint8Array(src.buffer, src.byteOffset + srcByteOffset, originalByteLength));
            src = tmpBuffer;
            srcByteOffset = 0;
        }

        this.setRawData(buffer, dstByteOffset, src, srcByteOffset, byteLength);
    }

    private _copyHalfFloats(mapped: ArrayBuffer, rowSize: number, stride: number, packedSize: number, destination: NumericTypedArray): ArrayBufferView {
        const count = Math.min(packedSize / 2, destination.length);
        // eslint-disable-next-line @typescript-eslint/naming-convention -- the name of the global
        const float16Array = (globalThis as { Float16Array?: Float16ArrayConstructor }).Float16Array;
        const writeRow = float16Array
            ? (sourceOffset: number, destOffset: number, length: number) => destination.set(new float16Array(mapped, sourceOffset, length), destOffset)
            : (sourceOffset: number, destOffset: number, length: number) => {
                  const bits = new Uint16Array(mapped, sourceOffset, length);
                  for (let i = 0; i < length; ++i) {
                      destination[destOffset + i] = FromHalfFloat(bits[i]);
                  }
              };
        const rowLength = rowSize / 2;
        for (let written = 0, sourceOffset = 0; written < count; written += rowLength, sourceOffset += stride) {
            writeRow(sourceOffset, written, Math.min(rowLength, count - written));
        }
        return count === destination.length ? destination : destination.subarray(0, count);
    }

    // eslint-disable-next-line @typescript-eslint/naming-convention -- keep the existing method name
    public async readDataFromBuffer(
        gpuBuffer: GPUBuffer,
        size: number,
        width: number,
        height: number,
        bytesPerRow: number,
        bytesPerRowAligned: number,
        type = Constants.TEXTURETYPE_UNSIGNED_BYTE,
        offset = 0,
        buffer: Nullable<ArrayBufferView> = null,
        destroyBuffer = true,
        noDataConversion = false
    ): Promise<ArrayBufferView> {
        const engineId = this._engine.uniqueId;
        try {
            await gpuBuffer.mapAsync(WebGPUConstants.MapMode.Read, offset, size);
        } catch (reason) {
            if (this._engine.isDisposed || this._engine.uniqueId !== engineId) {
                return new Uint8Array();
            }
            throw reason;
        }

        try {
            const mapped = gpuBuffer.getMappedRange(offset, size);
            const packedSize = height * bytesPerRow;
            const convertHalfFloats = !noDataConversion && type === Constants.TEXTURETYPE_HALF_FLOAT;
            const convertedType = convertHalfFloats || type === Constants.TEXTURETYPE_FLOAT ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE;
            const destination = buffer ?? allocateAndCopyTypedBuffer(noDataConversion ? type : convertedType, convertHalfFloats ? packedSize * 2 : packedSize, true);
            // Copy contiguous pixels together. For padded rows, skip the staging padding before writing into the caller's view.
            const rowSize = bytesPerRow === bytesPerRowAligned ? packedSize : bytesPerRow;
            if (convertHalfFloats) {
                return this._copyHalfFloats(mapped, rowSize, bytesPerRowAligned, packedSize, destination as NumericTypedArray);
            }

            const source = new Uint8Array(mapped);
            const target = new Uint8Array(destination.buffer, destination.byteOffset, destination.byteLength);
            const copySize = Math.min(packedSize, destination.byteLength);
            for (let written = 0, sourceOffset = 0; written < copySize; written += rowSize, sourceOffset += bytesPerRowAligned) {
                target.set(source.subarray(sourceOffset, sourceOffset + Math.min(rowSize, copySize - written)), written);
            }
            if (copySize === destination.byteLength) {
                return destination;
            }
            const typed = destination as TypedArray;
            if (typed.BYTES_PER_ELEMENT && copySize % typed.BYTES_PER_ELEMENT === 0) {
                return typed.subarray(0, copySize / typed.BYTES_PER_ELEMENT);
            }
            return target.subarray(0, copySize);
        } finally {
            gpuBuffer.unmap();
            if (destroyBuffer) {
                this.releaseBuffer(gpuBuffer);
            }
        }
    }

    public releaseBuffer(buffer: DataBuffer | GPUBuffer): boolean {
        if (WebGPUBufferManager._IsGPUBuffer(buffer)) {
            this._deferredReleaseBuffers.push(buffer);
            return true;
        }

        buffer.references--;

        if (buffer.references === 0) {
            this._deferredReleaseBuffers.push(buffer.underlyingResource as GPUBuffer);
            return true;
        }

        return false;
    }

    public destroyDeferredBuffers(): void {
        for (let i = 0; i < this._deferredReleaseBuffers.length; ++i) {
            this._deferredReleaseBuffers[i].destroy();
        }

        this._deferredReleaseBuffers.length = 0;
    }
}
