/**
 * Class used to store gfx data (like WebGLBuffer)
 */
export class DataBuffer {
    private static _Counter = 0;

    /**
     * Gets or sets the number of objects referencing this buffer
     */
    public references: number = 0;
    /** Gets or sets the size of the underlying buffer */
    public capacity: number = 0;
    /**
     * Gets or sets a boolean indicating if the buffer contains 32bits indices
     */
    public is32Bits: boolean = false;

    /**
     * Gets the underlying buffer
     */
    public get underlyingResource(): any {
        return null;
    }

    /**
     * Gets the unique id of this buffer
     */
    public readonly uniqueId: number;

    /**
     * @internal
     * Monotonic counter incremented on every dynamic vertex buffer upload.
     */
    public _updateVersion = 0;
    /** @internal Optional mirror for consumers that need the uploaded values, not the mutable source array. */
    public _dynamicUploadMirror?: { data: Float32Array; dirty: boolean };
    /** @internal */
    public _dirtyOwnerId = 0;
    /** @internal */
    public _dirtyBaseVersion = 0;
    /** @internal */
    public _dirtyByteStart = 0;
    /** @internal */
    public _dirtyByteEnd = 0x7fffffff;

    /**
     * Constructs the buffer
     */
    constructor() {
        this.uniqueId = DataBuffer._Counter++;
    }
}

/**
 * Records a dynamic vertex buffer update generation and accumulated dirty byte range.
 * @param vertexBuffer the updated data buffer
 * @param data the uploaded data payload
 * @param byteOffset optional byte offset into the destination buffer
 * @param byteLength optional byte length uploaded
 * @internal
 */
export function RecordDataBufferDynamicUpdate(
    vertexBuffer: DataBuffer | null | undefined,
    data: ArrayLike<number> | ArrayBufferLike | ArrayBufferView,
    byteOffset?: number,
    byteLength?: number
): void {
    if (!vertexBuffer) {
        return;
    }
    const offset = byteOffset ?? 0;
    const length = byteLength ?? (ArrayBuffer.isView(data) ? data.byteLength : "byteLength" in data ? data.byteLength : data.length * 4);
    vertexBuffer._updateVersion++;
    if (offset < vertexBuffer._dirtyByteStart) {
        vertexBuffer._dirtyByteStart = offset;
    }
    const end = offset + length;
    if (end > vertexBuffer._dirtyByteEnd) {
        vertexBuffer._dirtyByteEnd = end;
    }

    const mirror = vertexBuffer._dynamicUploadMirror;
    if (!mirror || offset < 0 || length <= 0 || end > mirror.data.byteLength) {
        return;
    }
    // Avoid allocating byte views for ordinary matrix uploads.
    if (data instanceof Float32Array && offset % 4 === 0 && length % 4 === 0) {
        mirror.data.set(length === data.byteLength ? data : data.subarray(0, length / 4), offset / 4);
    } else {
        const source = "byteLength" in data ? data : new Float32Array(data);
        const size = Math.min(length, source.byteLength);
        const bytes = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, size) : new Uint8Array(source, 0, size);
        new Uint8Array(mirror.data.buffer, mirror.data.byteOffset, mirror.data.byteLength).set(bytes, offset);
    }
    mirror.dirty = true;
}
