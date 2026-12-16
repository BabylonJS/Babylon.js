import { DataBuffer } from "../../Buffers/dataBuffer";
import { type Nullable } from "../../types";

/** @internal */
export class WebGPUDataBuffer extends DataBuffer {
    private _buffer: Nullable<GPUBuffer> = null;

    // Used to make sure the buffer is not recreated twice after a context loss/restoration
    /** @internal */
    public engineId = -1;

    /** @internal */
    public set buffer(buffer: Nullable<GPUBuffer>) {
        this._buffer = buffer;
    }

    /** @internal */
    public constructor(resource?: GPUBuffer, capacity = 0) {
        super();
        this.capacity = capacity;
        this._buffer = resource ?? null;
    }

    /** @internal */
    public override get underlyingResource(): any {
        return this._buffer;
    }
}
