import { type VertexBuffer } from "../../Buffers/buffer";
import { type DataBuffer } from "../../Buffers/dataBuffer";
import { type WebGPUDataBuffer } from "../../Meshes/WebGPU/webgpuDataBuffer";
import { type Nullable } from "../../types";
import { type IDrawContext } from "../IDrawContext";
import { type WebGPUBufferManager } from "./webgpuBufferManager";
import { type WebGPUPipelineContext } from "./webgpuPipelineContext";
import { type UniformBuffer } from "../../Materials/uniformBuffer";
import * as WebGPUConstants from "./webgpuConstants";

/**
 * WebGPU implementation of the IDrawContext interface.
 * This class manages the draw context for WebGPU, including buffers and indirect draw data.
 */
/** @internal The commands of a draw encoded while a snapshot recorded, to encode it again in a later recording without binding its mesh */
export interface IWebGPURecordedDraw {
    /** whether these are the commands of the last full draw */
    kept: boolean;
    /** the engine's generation of recorded commands they belong to (see WebGPUEngine.snapshotRenderingReset) */
    generation: number;
    renderTarget: Nullable<object>;
    sampleCount: number;
    /** the formats of the color attachments, which a render target can change under the same wrapper (setInternalTexture of a multi render target) */
    colorFormats: (GPUTextureFormat | null)[];
    /** the format of the depth attachment */
    depthFormat: GPUTextureFormat | undefined;
    pipeline: GPURenderPipeline;
    /** the pipeline context of the effect the draw was recorded with, which a fallback can replace under the same effect */
    pipelineContext: WebGPUPipelineContext;
    bindGroups: GPUBindGroup[];
    indexBuffer: Nullable<GPUBuffer>;
    indexFormat: GPUIndexFormat;
    vertexBuffers: Nullable<GPUBuffer>[];
    vertexOffsets: number[];
    indirectBuffer: Nullable<GPUBuffer>;
    indirectByteOffset: number;
    indexed: boolean;
    count: number;
    instances: number;
    start: number;
}

export class WebGPUDrawContext implements IDrawContext {
    private static _Counter = 0;

    /**
     * Bundle used in fast mode (when compatibilityMode==false)
     */
    public fastBundle?: GPURenderBundle;
    /** Pipeline recorded in the color-writing fast bundle. @internal */
    public _fastBundlePipeline?: GPURenderPipeline;
    /** Fast bundle recorded with color writes disabled. @internal */
    public _fastBundleWithoutColorWrite?: GPURenderBundle;
    /** Pipeline recorded in the depth-only fast bundle. @internal */
    public _fastBundleWithoutColorWritePipeline?: GPURenderPipeline;

    /** Previous color-writing fast bundle, for draws that alternate pipelines. @internal */
    public _previousFastBundle?: GPURenderBundle;
    /** Pipeline recorded in the previous color-writing fast bundle. @internal */
    public _previousFastBundlePipeline?: GPURenderPipeline;
    /** Previous fast bundle recorded with color writes disabled. @internal */
    public _previousFastBundleWithoutColorWrite?: GPURenderBundle;
    /** Pipeline recorded in the previous depth-only fast bundle. @internal */
    public _previousFastBundleWithoutColorWritePipeline?: GPURenderPipeline;

    /** Geometry and draw command shared by all cached pipeline variants. @internal */
    public _fastBundleDraw?: Pick<
        IWebGPURecordedDraw,
        "indexBuffer" | "indexFormat" | "vertexBuffers" | "vertexOffsets" | "indirectBuffer" | "indirectByteOffset" | "indexed" | "count" | "instances" | "start"
    >;

    /** Drops all fast bundles and their pipeline references. @internal */
    public _invalidateFastBundles(): void {
        this.fastBundle = undefined;
        this._fastBundlePipeline = undefined;
        this._fastBundleWithoutColorWrite = undefined;
        this._fastBundleWithoutColorWritePipeline = undefined;
        this._previousFastBundle = undefined;
        this._previousFastBundlePipeline = undefined;
        this._previousFastBundleWithoutColorWrite = undefined;
        this._previousFastBundleWithoutColorWritePipeline = undefined;
        this._fastBundleDraw = undefined;
    }

    /**
     * Cache of the bind groups. Will be reused for the next draw if isDirty==false (and materialContext.isDirty==false)
     */
    public bindGroups?: GPUBindGroup[];

    /**
     * @internal The pipeline context the bind groups were created for: an effect can replace its pipeline context (a fallback compiled
     * after a compilation error), whose bindings can differ, without its draw contexts being reset
     */
    public _bindGroupsPipelineContext: Nullable<WebGPUPipelineContext> = null;

    /** @internal */
    public _recordedDraw?: IWebGPURecordedDraw;

    public uniqueId: number;

    /**
     * @internal
     * By default, indirect draws are enabled in NON compatibility mode only
     * To enable indirect draws in compatibility mode (done by the end user), enableIndirectDraw must be set to true
     */
    public _enableIndirectDrawInCompatMode = false;

    /**
     * Buffers (uniform / storage) used for the draw call
     */
    public buffers: { [name: string]: Nullable<WebGPUDataBuffer> };

    public indirectDrawBuffer?: GPUBuffer;

    /**
     * @internal The application's buffer the draw reads its arguments from, filled on the GPU (SubMesh.setIndirectDrawBuffer): it goes
     * before indirectDrawBuffer, in every mode, and the draw context never writes into it nor releases it
     */
    public _externalIndirectDrawBuffer: Nullable<DataBuffer> = null;
    /** @internal The offset of the arguments in _externalIndirectDrawBuffer, in bytes */
    public _externalIndirectDrawByteOffset = 0;

    private _materialContextUpdateId: number;
    private _bufferManager: WebGPUBufferManager;
    private _useInstancing: boolean;
    private _indirectDrawData?: Uint32Array;
    private _currentInstanceCount: number;
    private _isDirty: boolean;
    private _enableIndirectDraw: boolean;
    private _vertexPullingEnabled: boolean;

    /**
     * Uniform buffers in which this context owns a slot. Filled by the buffers themselves.
     * @internal
     */
    public _uniformBuffersWithOwnedSlot?: UniformBuffer[];

    /**
     * Checks if the draw context is dirty.
     * @param materialContextUpdateId The update ID of the material context associated with the draw context.
     * @returns True if the draw or material context is dirty, false otherwise.
     */
    public isDirty(materialContextUpdateId: number): boolean {
        return this._isDirty || this._materialContextUpdateId !== materialContextUpdateId;
    }

    /**
     * Resets the dirty state of the draw context.
     * @param materialContextUpdateId The update ID of the material context associated with the draw context.
     */
    public resetIsDirty(materialContextUpdateId: number): void {
        this._isDirty = false;
        this._materialContextUpdateId = materialContextUpdateId;
    }

    public get enableIndirectDraw() {
        return this._enableIndirectDraw;
    }

    public set enableIndirectDraw(enable: boolean) {
        this._enableIndirectDrawInCompatMode = true;

        if (this._enableIndirectDraw === enable) {
            return;
        }

        this._enableIndirectDraw = enable;
        // a recorded draw references the indirect buffer it drew with, or none: the buffer is released or created below
        this._recordedDraw = undefined;

        if (!enable && !this._useInstancing && this.indirectDrawBuffer) {
            this._bufferManager.releaseBuffer(this.indirectDrawBuffer);
            this.indirectDrawBuffer = undefined;
            this._indirectDrawData = undefined;
        } else if (enable && !this.indirectDrawBuffer) {
            this.indirectDrawBuffer = this._bufferManager.createRawBuffer(
                20,
                WebGPUConstants.BufferUsage.CopyDst | WebGPUConstants.BufferUsage.Indirect | WebGPUConstants.BufferUsage.Storage,
                undefined,
                "IndirectDrawBuffer"
            );
            this._indirectDrawData = new Uint32Array(5);
            this._indirectDrawData[3] = 0;
            this._indirectDrawData[4] = 0;
        }
    }

    public get useInstancing() {
        return this._useInstancing;
    }

    public set useInstancing(use: boolean) {
        if (this._useInstancing === use) {
            return;
        }

        this._useInstancing = use;
        this._currentInstanceCount = -1;

        const enableIndirectDrawInCompatMode = this._enableIndirectDrawInCompatMode;

        this.enableIndirectDraw = use;

        this._enableIndirectDrawInCompatMode = enableIndirectDrawInCompatMode;
    }

    /**
     * Creates a new WebGPUDrawContext.
     * @param bufferManager The buffer manager used to manage WebGPU buffers.
     * @param _dummyIndexBuffer A dummy index buffer to be bound as the "indices"
     * storage buffer when no index buffer is provided.
     */
    constructor(
        bufferManager: WebGPUBufferManager,
        private _dummyIndexBuffer: WebGPUDataBuffer
    ) {
        this._bufferManager = bufferManager;
        this.uniqueId = WebGPUDrawContext._Counter++;
        this._useInstancing = false;
        this._currentInstanceCount = 0;
        this._enableIndirectDraw = false;
        this._vertexPullingEnabled = false;
        this.reset();
    }

    /**
     * @internal Binds the application's buffer of GPU-written arguments, or clears the binding with null. A new buffer or offset
     * records the draw's bundle again; new contents written into the same buffer do not, the bundle reading them at each execution.
     * A reset keeps the binding, which belongs to the sub mesh's pass and not to the effect.
     */
    public _setExternalIndirectDraw(buffer: Nullable<DataBuffer>, byteOffset: number): void {
        const offset = buffer ? byteOffset : 0;
        if (buffer === this._externalIndirectDrawBuffer && offset === this._externalIndirectDrawByteOffset) {
            return;
        }
        this._externalIndirectDrawBuffer = buffer;
        this._externalIndirectDrawByteOffset = offset;
        this._isDirty = true;
        this._invalidateFastBundles();
    }

    public reset(): void {
        this._releaseUniformBufferSlots();
        this.buffers = {};
        this._isDirty = true;
        this._materialContextUpdateId = 0;
        this._invalidateFastBundles();
        this._recordedDraw = undefined;
        this.bindGroups = undefined;
        this._bindGroupsPipelineContext = null;
        this._vertexPullingEnabled = false;
    }

    /** Invalidates cached vertex bindings without releasing draw resources. @internal */
    public _invalidateVertexBuffers(): void {
        this._invalidateFastBundles();
        // Refresh storage-buffer bindings on the next vertex-pulling draw.
        this._vertexPullingEnabled = false;
    }

    /**
     * Associates a buffer to the draw context.
     * @param name The name of the buffer.
     * @param buffer The buffer to set.
     */
    public setBuffer(name: string, buffer: Nullable<WebGPUDataBuffer>): void {
        this._isDirty ||= buffer?.uniqueId !== this.buffers[name]?.uniqueId;

        this.buffers[name] = buffer;
    }

    public setIndirectData(indexOrVertexCount: number, instanceCount: number, firstIndexOrVertex: number, forceUpdate = false): void {
        const data = this._indirectDrawData;
        if (!this.indirectDrawBuffer || !data) {
            return;
        }
        if (!forceUpdate && instanceCount === this._currentInstanceCount && indexOrVertexCount === data[0] && firstIndexOrVertex === data[2]) {
            // The current buffer is already up to date so do nothing
            // (the index or vertex range is checked too: a sub mesh can move its range and keep its instance count)
            return;
        }
        this._currentInstanceCount = instanceCount;

        data[0] = indexOrVertexCount;
        data[1] = instanceCount;
        data[2] = firstIndexOrVertex;

        this._bufferManager.setRawData(this.indirectDrawBuffer, 0, data, 0, 20);
    }

    /**
     * Setup or disable vertex pulling as needed.
     * @param useVertexPulling Use vertex pulling or not
     * @param webgpuPipelineContext The WebGPU pipeline context
     * @param vertexBuffers The current vertex buffers
     * @param indexBuffer The current index buffer
     * @param overrideVertexBuffers The vertex buffers to override
     */
    public setVertexPulling(
        useVertexPulling: boolean,
        webgpuPipelineContext: WebGPUPipelineContext,
        vertexBuffers: { [key: string]: Nullable<VertexBuffer> },
        indexBuffer: Nullable<DataBuffer>,
        overrideVertexBuffers: Nullable<{ [kind: string]: Nullable<VertexBuffer> }>
    ): void {
        if (this._vertexPullingEnabled === useVertexPulling) {
            return;
        }

        this._vertexPullingEnabled = useVertexPulling;
        this._isDirty = true;

        const bufferNames = webgpuPipelineContext.shaderProcessingContext.bufferNames;

        if (overrideVertexBuffers) {
            for (const attributeName in overrideVertexBuffers) {
                const vertexBuffer = overrideVertexBuffers[attributeName];
                if (!vertexBuffer || bufferNames.indexOf(attributeName) === -1) {
                    continue;
                }

                const buffer = vertexBuffer.effectiveBuffer as Nullable<WebGPUDataBuffer>;

                this.setBuffer(attributeName, useVertexPulling ? buffer : null);
            }
        }

        for (const attributeName in vertexBuffers) {
            if (overrideVertexBuffers && attributeName in overrideVertexBuffers) {
                continue;
            }

            const vertexBuffer = vertexBuffers[attributeName];
            if (!vertexBuffer || bufferNames.indexOf(attributeName) === -1) {
                continue;
            }

            const buffer = vertexBuffer.effectiveBuffer as Nullable<WebGPUDataBuffer>;

            this.setBuffer(attributeName, useVertexPulling ? buffer : null);
        }

        if (bufferNames.indexOf("indices") !== -1) {
            this.setBuffer("indices", !useVertexPulling ? null : ((indexBuffer as WebGPUDataBuffer) ?? this._dummyIndexBuffer));
        }
    }

    public dispose(): void {
        this._releaseUniformBufferSlots();
        if (this.indirectDrawBuffer) {
            this._bufferManager.releaseBuffer(this.indirectDrawBuffer);
            this.indirectDrawBuffer = undefined;
            this._indirectDrawData = undefined;
        }
        this._invalidateFastBundles();
        this._recordedDraw = undefined;
        this.bindGroups = undefined;
        this._bindGroupsPipelineContext = null;
        this.buffers = undefined as any;
        this._enableIndirectDraw = false;
    }

    /** @internal */
    public _releaseUniformBufferSlots(): void {
        const buffers = this._uniformBuffersWithOwnedSlot;
        if (!buffers) {
            return;
        }
        // _releaseOwnerSlot removes its reciprocal entry; pop first to avoid skipping
        // entries when several buffers were registered on this context.
        while (buffers.length) {
            buffers.pop()!._releaseOwnerSlot(this);
        }
        this._uniformBuffersWithOwnedSlot = undefined;
    }
}
