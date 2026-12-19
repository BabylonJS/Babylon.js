/* eslint-disable babylonjs/available */
/* eslint-disable @typescript-eslint/naming-convention */

import { type WebGPUBufferManager } from "./webgpuBufferManager";
import * as WebGPUConstants from "./webgpuConstants";
import { PerfCounter } from "../../Misc/perfCounter";
import { WebGPUQuerySet } from "./webgpuQuerySet";
import { type WebGPUEngine } from "../webgpuEngine";
import { type WebGPUPerfCounter } from "./webgpuPerfCounter";
import { Logger } from "core/Misc/logger";

/** @internal */
export class WebGPUTimestampQuery {
    private _engine: WebGPUEngine;
    private _device: GPUDevice;
    private _bufferManager: WebGPUBufferManager;

    private _enabled = false;
    private _gpuFrameTimeCounter: PerfCounter = new PerfCounter();
    private _measureDuration: WebGPUDurationMeasure;
    private _measureDurationState = 0;

    /**
     * Set while the engine records a frame of its own, as the depth clear of a resize does: that frame is not measured,
     * and it neither starts nor ends the sample of a frame it is recorded in.
     */
    public framesSuspended = false;

    public get gpuFrameTimeCounter() {
        return this._gpuFrameTimeCounter;
    }

    constructor(
        engine: WebGPUEngine,
        device: GPUDevice,
        bufferManager: WebGPUBufferManager,
        private readonly _measurePasses = true
    ) {
        this._engine = engine;
        this._device = device;
        this._bufferManager = bufferManager;
    }

    public get enable(): boolean {
        return this._enabled;
    }

    public get passTimingEnabled(): boolean {
        return this._enabled && this._measurePasses;
    }

    public set enable(value: boolean) {
        if (this._enabled === value) {
            return;
        }

        this._enabled = value;
        this._measureDurationState = 0;
        if (value) {
            try {
                this._measureDuration = new WebGPUDurationMeasure(this._engine, this._device, this._bufferManager, this._measurePasses ? 2000 : 2, "QuerySet_TimestampQuery");
            } catch (e) {
                this._enabled = false;
                Logger.Error("Could not create a WebGPUDurationMeasure!\nError: " + e.message + "\nMake sure timestamp query is supported and enabled in your browser.");
                return;
            }
        } else {
            // Capture stops now, but commands recorded and not submitted yet can reference the query set (the start stamp of the frame,
            // pass stamps, a resolve): destroying it before they are submitted would invalidate the whole submission. A capture that
            // none of them references is released now, so that toggling it on an engine that does not render keeps nothing alive
            const measureDuration = this._measureDuration;
            if (measureDuration.isReferencedByUnsubmittedCommands) {
                // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
                this._engine._whenSubmittedAsync().then(() => measureDuration.dispose());
            } else {
                measureDuration.dispose();
            }
        }
    }

    public startFrame(commandEncoder: GPUCommandEncoder): void {
        if (this._enabled && this._measureDurationState === 0 && !this.framesSuspended) {
            this._measureDuration.start(commandEncoder);
            this._measureDurationState = 1;
        }
    }

    public endFrame(commandEncoder: GPUCommandEncoder): void {
        if (this._measureDurationState === 1 && !this.framesSuspended) {
            this._measureDurationState = 2;
            const measureDuration = this._measureDuration;
            // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
            measureDuration.stop(commandEncoder).then((duration) => {
                // A readback of a capture disabled since then: no sample, and the state belongs to the capture enabled after it, if any
                if (measureDuration !== this._measureDuration || !this._enabled) {
                    return;
                }
                if (duration !== null && duration >= 0) {
                    this._gpuFrameTimeCounter.fetchNewFrame();
                    this._gpuFrameTimeCounter.addCount(duration, true);
                }
                this._measureDurationState = 0;
            });
        }
    }

    public startPass(descriptor: GPURenderPassDescriptor | GPUComputePassDescriptor, index: number): void {
        if (this._enabled && this._measurePasses) {
            this._measureDuration.startPass(descriptor, index);
        } else {
            descriptor.timestampWrites = undefined;
        }
    }

    public endPass(index: number, gpuPerfCounter?: WebGPUPerfCounter): void {
        if (!this._enabled || !this._measurePasses || !gpuPerfCounter) {
            return;
        }

        const currentFrameId = this._engine.frameId;

        // eslint-disable-next-line @typescript-eslint/no-floating-promises, github/no-then
        this._measureDuration.stopPass(index, this._engine._renderEncoder).then((duration_) => {
            if (duration_ !== null) {
                gpuPerfCounter._addDuration(currentFrameId, duration_ > 0 ? duration_ : 0);
            }
        });
    }

    public dispose() {
        // A disabled capture has already given its query set to the next submission, which the engine disposal releases
        if (this._enabled) {
            this._measureDuration.dispose();
        }
    }
}

/** @internal */
export class WebGPUDurationMeasure {
    // Some backends (notably Apple Metal) elide empty compute passes and never write their timestampWrites, leaving both
    // start and end slots at 0. Cache a single 1x1x1 no-op compute pipeline per GPUDevice on demand (only after async
    // creation succeeds) so backends that support empty-pass timestamps (Vulkan, D3D12) pay zero overhead.
    private static _NoopTimestampPipelines = new WeakMap<GPUDevice, GPUComputePipeline | null>();
    private static _PendingNoopTimestampPipelines = new WeakSet<GPUDevice>();

    private _engine: WebGPUEngine;
    private _device: GPUDevice;
    private _querySet: WebGPUQuerySet;
    private _count: number;
    private _startDescriptor: GPUComputePassDescriptor;
    private _stopDescriptor: GPUComputePassDescriptor;
    private _fallbackStartDescriptor: GPUComputePassDescriptor;
    private _fallbackStopDescriptor: GPUComputePassDescriptor;
    // The engine submission the commands last recorded with the query set go in (see WebGPUEngine._submissionCount)
    private _lastRecordingSubmission = -1;
    // Keeps start() and stop() paired so a mid-frame fallback activation never subtracts a 0 start from a real end timestamp
    private _useNoopDispatchForCurrentMeasure = false;
    // Tracks pending [0, 0] raw timestamp readbacks so stop() can reuse an instance-owned callback without allocating a closure per frame
    private _zeroTimestampPairCount = 0;
    private readonly _onRawTimestampValues = (first: bigint, second: bigint): void => {
        const zero = BigInt(0);
        if (first === zero && second === zero) {
            this._zeroTimestampPairCount++;
        }
    };

    /**
     * Whether commands of the engine's encoders that are not submitted yet reference the query set: it must not be destroyed before they are
     */
    public get isReferencedByUnsubmittedCommands(): boolean {
        return this._lastRecordingSubmission === this._engine._submissionCount;
    }

    private static _RequestNoopTimestampPipeline(device: GPUDevice): void {
        if (WebGPUDurationMeasure._NoopTimestampPipelines.has(device) || WebGPUDurationMeasure._PendingNoopTimestampPipelines.has(device)) {
            return;
        }
        if (typeof device.createShaderModule !== "function" || typeof device.createComputePipelineAsync !== "function") {
            WebGPUDurationMeasure._NoopTimestampPipelines.set(device, null);
            Logger.Warn("WebGPU: could not create the no-op compute pipeline for frame timestamp queries because compute pipeline creation is unavailable.");
            return;
        }
        WebGPUDurationMeasure._PendingNoopTimestampPipelines.add(device);
        void WebGPUDurationMeasure._CreateNoopTimestampPipelineAsync(device);
    }

    private static async _CreateNoopTimestampPipelineAsync(device: GPUDevice): Promise<void> {
        try {
            const module = device.createShaderModule({
                label: "BabylonWebGPUTimestampNoopShader",
                code: "@compute @workgroup_size(1) fn main() {}",
            });
            const pipeline = await device.createComputePipelineAsync({
                label: "BabylonWebGPUTimestampNoopPipeline",
                layout: "auto",
                compute: {
                    module,
                    entryPoint: "main",
                },
            });
            WebGPUDurationMeasure._NoopTimestampPipelines.set(device, pipeline);
        } catch (e) {
            WebGPUDurationMeasure._NoopTimestampPipelines.set(device, null);
            Logger.Warn(`WebGPU: could not create the no-op compute pipeline for frame timestamp queries: ${(e as { message?: string } | null)?.message || e}`);
        } finally {
            WebGPUDurationMeasure._PendingNoopTimestampPipelines.delete(device);
        }
    }

    private _recordStampPass(encoder: GPUCommandEncoder, descriptor: GPUComputePassDescriptor, pipeline: GPUComputePipeline | null | undefined): void {
        const pass = encoder.beginComputePass(descriptor);
        if (pipeline && typeof pass.setPipeline === "function" && typeof pass.dispatchWorkgroups === "function") {
            pass.setPipeline(pipeline);
            pass.dispatchWorkgroups(1);
        }
        pass.end();
    }

    constructor(engine: WebGPUEngine, device: GPUDevice, bufferManager: WebGPUBufferManager, count = 2, querySetLabel?: string) {
        this._engine = engine;
        this._device = device;
        this._count = count;
        this._querySet = new WebGPUQuerySet(engine, count, WebGPUConstants.QueryType.Timestamp, device, bufferManager, true, querySetLabel);
        // timestamps are written by passes: a compute pass stamps the start of the commands, another one their end
        this._startDescriptor = { timestampWrites: { querySet: this._querySet.querySet, beginningOfPassWriteIndex: 0 } };
        this._stopDescriptor = { timestampWrites: { querySet: this._querySet.querySet, endOfPassWriteIndex: 1 } };
        // On the fallback path, write index 0 at the end of the start pass and index 1 at the beginning of the stop pass so the no-op dispatches fall outside the measured interval
        this._fallbackStartDescriptor = { timestampWrites: { querySet: this._querySet.querySet, endOfPassWriteIndex: 0 } };
        this._fallbackStopDescriptor = { timestampWrites: { querySet: this._querySet.querySet, beginningOfPassWriteIndex: 1 } };
    }

    public start(encoder: GPUCommandEncoder): void {
        this._lastRecordingSubmission = this._engine._submissionCount;
        const pipeline = WebGPUDurationMeasure._NoopTimestampPipelines.get(this._device);
        const useNoopDispatch = pipeline !== undefined && pipeline !== null;
        this._useNoopDispatchForCurrentMeasure = useNoopDispatch;
        this._recordStampPass(encoder, useNoopDispatch ? this._fallbackStartDescriptor : this._startDescriptor, useNoopDispatch ? pipeline : undefined);
    }

    public async stop(encoder: GPUCommandEncoder): Promise<number | null> {
        this._lastRecordingSubmission = this._engine._submissionCount;
        const usedNoopDispatch = this._useNoopDispatchForCurrentMeasure;
        const pipeline = usedNoopDispatch ? WebGPUDurationMeasure._NoopTimestampPipelines.get(this._device) : undefined;
        this._recordStampPass(encoder, usedNoopDispatch ? this._fallbackStopDescriptor : this._stopDescriptor, pipeline);

        const duration = await this._querySet.readTwoValuesAndSubtract(0, encoder, usedNoopDispatch ? undefined : this._onRawTimestampValues);
        if (!usedNoopDispatch && duration === 0 && this._zeroTimestampPairCount > 0) {
            this._zeroTimestampPairCount--;
            WebGPUDurationMeasure._RequestNoopTimestampPipeline(this._device);
            return null;
        }
        return duration;
    }

    public startPass(descriptor: GPURenderPassDescriptor | GPUComputePassDescriptor, index: number): void {
        if (index + 3 > this._count) {
            throw new Error("WebGPUDurationMeasure: index out of range (" + index + ")");
        }

        this._lastRecordingSubmission = this._engine._submissionCount;
        descriptor.timestampWrites = {
            querySet: this._querySet.querySet,
            beginningOfPassWriteIndex: index + 2,
            endOfPassWriteIndex: index + 3,
        };
    }

    public async stopPass(index: number, encoder?: GPUCommandEncoder): Promise<number | null> {
        if (encoder) {
            this._lastRecordingSubmission = this._engine._submissionCount;
        }
        return await this._querySet.readTwoValuesAndSubtract(index + 2, encoder);
    }

    /**
     * Destroys the query set and its buffers now: commands not submitted yet must not reference it (see isReferencedByUnsubmittedCommands)
     */
    public dispose() {
        this._querySet.dispose(true);
    }
}
