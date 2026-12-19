/* eslint-disable babylonjs/available */
/* eslint-disable @typescript-eslint/naming-convention */
import { type WebGPUEngine } from "../webgpuEngine";
import { type WebGPUBufferManager } from "./webgpuBufferManager";
import * as WebGPUConstants from "./webgpuConstants";
import { type QueryType } from "./webgpuConstants";

const Uint32Range = 0x1_0000_0000;

/**
 * Reads one 64-bit query result as a number, which may round values above Number.MAX_SAFE_INTEGER.
 * @param values query results
 * @param index index of the result in values
 * @returns the result
 * @internal
 */
export function ReadQueryValue(values: DataView, index: number): number {
    const offset = index * 8;
    return values.getUint32(offset + 4, true) * Uint32Range + values.getUint32(offset, true);
}

/** @internal */
export class WebGPUQuerySet {
    private _engine: WebGPUEngine;
    private _device: GPUDevice;
    private _bufferManager: WebGPUBufferManager;

    private _count: number;
    private _canUseMultipleBuffers: boolean;
    private _querySet: GPUQuerySet;
    private _queryBuffer: GPUBuffer;
    private _dstBuffers: GPUBuffer[] = [];
    private _disposed = false;

    public get querySet(): GPUQuerySet {
        return this._querySet;
    }

    constructor(engine: WebGPUEngine, count: number, type: QueryType, device: GPUDevice, bufferManager: WebGPUBufferManager, canUseMultipleBuffers = true, label?: string) {
        this._engine = engine;
        this._device = device;
        this._bufferManager = bufferManager;
        this._count = count;
        this._canUseMultipleBuffers = canUseMultipleBuffers;

        this._querySet = device.createQuerySet({
            label: label ?? "QuerySet",
            type,
            count,
        });

        this._queryBuffer = bufferManager.createRawBuffer(8 * count, WebGPUConstants.BufferUsage.QueryResolve | WebGPUConstants.BufferUsage.CopySrc, undefined, "QueryBuffer");

        if (!canUseMultipleBuffers) {
            this._dstBuffers.push(
                this._bufferManager.createRawBuffer(
                    8 * this._count,
                    WebGPUConstants.BufferUsage.MapRead | WebGPUConstants.BufferUsage.CopyDst,
                    undefined,
                    "QueryBufferNoMultipleBuffers"
                )
            );
        }
    }

    private _getBuffer(firstQuery: number, queryCount: number, encoder?: GPUCommandEncoder): GPUBuffer | null {
        if (!this._canUseMultipleBuffers && this._dstBuffers.length === 0) {
            return null;
        }

        const encoderResult = encoder ?? this._device.createCommandEncoder();

        let buffer: GPUBuffer;
        if (this._dstBuffers.length === 0) {
            buffer = this._bufferManager.createRawBuffer(
                8 * this._count,
                WebGPUConstants.BufferUsage.MapRead | WebGPUConstants.BufferUsage.CopyDst,
                undefined,
                "QueryBufferAdditionalBuffer"
            );
        } else {
            buffer = this._dstBuffers[this._dstBuffers.length - 1];
            this._dstBuffers.length--;
        }

        encoderResult.resolveQuerySet(this._querySet, firstQuery, queryCount, this._queryBuffer, 0);
        encoderResult.copyBufferToBuffer(this._queryBuffer, 0, buffer, 0, 8 * queryCount);

        if (!encoder) {
            this._device.queue.submit([encoderResult.finish()]);
        }

        return buffer;
    }

    /**
     * Reads the query results as numbers, which may round values above Number.MAX_SAFE_INTEGER.
     * @param firstQuery index of the first query to resolve
     * @param queryCount number of queries to resolve
     * @param encoder command encoder to resolve into, if one is already recording
     * @returns copied results, or null if no buffer or sample is available
     */
    public async readValues(firstQuery = 0, queryCount = 1, encoder?: GPUCommandEncoder): Promise<Float64Array | null> {
        const raw = await this.readRawValues(firstQuery, queryCount, encoder);
        if (raw === null) {
            return null;
        }
        const values = new Float64Array(raw.byteLength / 8);
        for (let i = 0; i < values.length; i++) {
            values[i] = ReadQueryValue(raw, i);
        }
        return values;
    }

    /**
     * Reads the query results without decoding them; decode one with ReadQueryValue.
     * @param firstQuery index of the first query to resolve
     * @param queryCount number of queries to resolve
     * @param encoder command encoder to resolve into, if one is already recording
     * @returns a view over a copy of the 64-bit results, or null if no buffer or sample is available
     */
    public async readRawValues(firstQuery = 0, queryCount = 1, encoder?: GPUCommandEncoder): Promise<DataView | null> {
        const buffer = this._getBuffer(firstQuery, queryCount, encoder);
        if (buffer === null) {
            return null;
        }
        const engineId = this._engine.uniqueId;

        try {
            if (encoder) {
                // resolved in that encoder after its queries: mapped once the engine submits it, a wait its readbacks share
                await this._engine._whenSubmittedAsync();
            }
            await buffer.mapAsync(WebGPUConstants.MapMode.Read);
            const values = new DataView(buffer.getMappedRange().slice(0));

            buffer.unmap();

            this._recycleBuffer(buffer);

            return values;
        } catch (err) {
            if (this._readbackWasAborted(err, engineId)) {
                // Engine disposed or context loss/restoration
                return null;
            }
            throw err;
        }
    }

    public async readValue(firstQuery = 0, encoder?: GPUCommandEncoder): Promise<number | null> {
        const buffer = this._getBuffer(firstQuery, 1, encoder);
        if (buffer === null) {
            return null;
        }
        const engineId = this._engine.uniqueId;

        try {
            if (encoder) {
                // resolved in that encoder after its queries: mapped once the engine submits it, a wait its readbacks share
                await this._engine._whenSubmittedAsync();
            }
            await buffer.mapAsync(WebGPUConstants.MapMode.Read);
            const value = ReadQueryValue(new DataView(buffer.getMappedRange()), 0);

            buffer.unmap();

            this._recycleBuffer(buffer);

            return value;
        } catch (err) {
            if (this._readbackWasAborted(err, engineId)) {
                // Engine disposed or context loss/restoration: no sample, so that a cancelled readback is not recorded as a 0 ns duration
                return null;
            }
            throw err;
        }
    }

    public async readTwoValuesAndSubtract(firstQuery = 0, encoder?: GPUCommandEncoder, onZeroValues?: () => void): Promise<number | null> {
        const buffer = this._getBuffer(firstQuery, 2, encoder);
        if (buffer === null) {
            return null;
        }
        const engineId = this._engine.uniqueId;

        try {
            if (encoder) {
                // resolved in that encoder after its queries: mapped once the engine submits it, a wait its readbacks share
                await this._engine._whenSubmittedAsync();
            }
            await buffer.mapAsync(WebGPUConstants.MapMode.Read);
            const raw = new DataView(buffer.getMappedRange());
            const firstLow = raw.getUint32(0, true);
            const firstHigh = raw.getUint32(4, true);
            // Subtract the words before combining them so nearby timestamps above MAX_SAFE_INTEGER retain their difference.
            const value = (raw.getUint32(12, true) - firstHigh) * Uint32Range + (raw.getUint32(8, true) - firstLow);

            buffer.unmap();

            this._recycleBuffer(buffer);

            if (value === 0 && firstLow === 0 && firstHigh === 0) {
                onZeroValues?.();
            }

            return value;
        } catch (err) {
            if (this._readbackWasAborted(err, engineId)) {
                // Engine disposed or context loss/restoration: no sample, so that a cancelled readback is not recorded as a 0 ns duration
                return null;
            }
            throw err;
        }
    }

    // The device can be lost before the engine is restored with a new uniqueId: the pending mapAsync then rejects right away with an
    // AbortError (the buffer was unmapped or destroyed before the mapping resolved), while the engine still has the old uniqueId
    private _readbackWasAborted(err: unknown, engineId: number): boolean {
        return this._engine.isDisposed || this._engine.uniqueId !== engineId || (err as { name?: unknown } | null)?.name === "AbortError";
    }

    // A buffer whose readback is done goes back to the pool. If the query set was disposed meanwhile, however it was, the buffer is
    // destroyed: its copy was submitted and it is unmapped, so nothing uses it, and no frame may come to destroy it later.
    private _recycleBuffer(buffer: GPUBuffer): void {
        if (!this._disposed) {
            this._dstBuffers[this._dstBuffers.length] = buffer;
        } else {
            buffer.destroy();
        }
    }

    /**
     * Destroys the query set and releases its buffers
     * @param destroyBuffersNow destroys the buffers now rather than at the end of the next frame; only when no command that is not
     * submitted yet uses them
     */
    public dispose(destroyBuffersNow = false) {
        this._disposed = true;
        this._querySet.destroy();
        const buffers = [this._queryBuffer, ...this._dstBuffers];
        this._dstBuffers.length = 0;
        for (const buffer of buffers) {
            if (destroyBuffersNow) {
                buffer.destroy();
            } else {
                this._bufferManager.releaseBuffer(buffer);
            }
        }
    }
}
