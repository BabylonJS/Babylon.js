import { type Nullable } from "../../types";
import { type PerfCounter } from "../../Misc/perfCounter";
declare module "../../Engines/abstractEngine.pure" {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    export interface AbstractEngine {
        /** @internal */
        _gpuFrameTime: Nullable<PerfCounter>;
        /**
         * Get the performance counter associated with the frame time computation.
         * With WebGPU, a sample is the GPU time elapsed between a stamp recorded when the frame begins and one recorded when it ends.
         * This is not GPU busy time: GPU idle time between the submissions of the frame is included, and a submission made outside
         * of the engine's command encoders (a snapshot video update, for example) may not be between the two stamps.
         * A frame whose sample cannot be taken or read back adds no sample: the counter keeps its last value.
         * @returns the perf counter
         */
        getGPUFrameTimeCounter(): PerfCounter;
        /**
         * Enable or disable the GPU frame time capture
         * @param value True to enable, false to disable
         */
        captureGPUFrameTime(value: boolean): void;
    }
}
