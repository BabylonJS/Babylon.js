import { type Observer } from "../Misc/observable";
import { PerfCounter } from "../Misc/perfCounter";
import { type Nullable } from "../types";
import { type IDisposable } from "../scene";
import { type AbstractEngine } from "../Engines/abstractEngine";
import { type IPipelineContext } from "../Engines/IPipelineContext";
import { PrecisionDate } from "../Misc/precisionDate";
/**
 * This class can be used to get instrumentation data from a Babylon engine
 * @see https://doc.babylonjs.com/features/featuresDeepDive/scene/optimize_your_scene#engineinstrumentation
 */
export class EngineInstrumentation implements IDisposable {
    private _captureGPUFrameTime = false;

    private _captureShaderCompilationTime = false;
    private _shaderCompilationTime = new PerfCounter();
    private _shaderCompilationStartTimes = new WeakMap<IPipelineContext, number>();

    // Observers
    private _onBeginFrameObserver: Nullable<Observer<AbstractEngine>> = null;
    private _onEndFrameObserver: Nullable<Observer<AbstractEngine>> = null;
    private _onBeforeShaderCompilationObserver: Nullable<Observer<AbstractEngine>> = null;
    private _onAfterShaderCompilationObserver: Nullable<Observer<AbstractEngine>> = null;

    private _disposed = false;

    // Properties
    /**
     * Gets the perf counter used for GPU frame time.
     * With WebGPU, a sample is the GPU time elapsed between the stamps recorded when the frame begins and ends, idle time between
     * its submissions included: it is not GPU busy time. A frame whose sample cannot be taken or read back leaves the last sample unchanged.
     */
    public get gpuFrameTimeCounter(): PerfCounter {
        return this.engine.getGPUFrameTimeCounter();
    }

    /**
     * Gets the GPU frame time capture status
     */
    public get captureGPUFrameTime(): boolean {
        return this._captureGPUFrameTime;
    }

    /**
     * Enable or disable the GPU frame time capture
     */
    public set captureGPUFrameTime(value: boolean) {
        if (value === this._captureGPUFrameTime) {
            return;
        }

        this._captureGPUFrameTime = value;
        this.engine.captureGPUFrameTime(value);
    }

    /**
     * Gets the perf counter used for shader compilation time
     */
    public get shaderCompilationTimeCounter(): PerfCounter {
        return this._shaderCompilationTime;
    }

    /**
     * Gets the shader compilation time capture status
     */
    public get captureShaderCompilationTime(): boolean {
        return this._captureShaderCompilationTime;
    }

    /**
     * Enable or disable the shader compilation time capture
     */
    public set captureShaderCompilationTime(value: boolean) {
        if (value === this._captureShaderCompilationTime) {
            return;
        }

        this._captureShaderCompilationTime = value;

        if (value) {
            this._onBeforeShaderCompilationObserver = this.engine.onBeforeShaderCompilationObservable.add((_engine, state) => {
                if (state.target) {
                    this._shaderCompilationStartTimes.set(state.target, PrecisionDate.Now);
                } else {
                    this._shaderCompilationTime.fetchNewFrame();
                    this._shaderCompilationTime.beginMonitoring();
                }
            });

            this._onAfterShaderCompilationObserver = this.engine.onAfterShaderCompilationObservable.add((_engine, state) => {
                if (state.target) {
                    const startTime = this._shaderCompilationStartTimes.get(state.target);
                    if (startTime !== undefined) {
                        this._shaderCompilationStartTimes.delete(state.target);
                        this._shaderCompilationTime.fetchNewFrame();
                        this._shaderCompilationTime.addCount(PrecisionDate.Now - startTime, true);
                    }
                } else {
                    this._shaderCompilationTime.endMonitoring(false);
                    this._shaderCompilationTime.endFrame();
                }
            });
        } else {
            this.engine.onBeforeShaderCompilationObservable.remove(this._onBeforeShaderCompilationObserver);
            this._onBeforeShaderCompilationObserver = null;
            this.engine.onAfterShaderCompilationObservable.remove(this._onAfterShaderCompilationObserver);
            this._onAfterShaderCompilationObserver = null;
            this._shaderCompilationStartTimes = new WeakMap();
        }
    }

    /**
     * Instantiates a new engine instrumentation.
     * This class can be used to get instrumentation data from a Babylon engine
     * @see https://doc.babylonjs.com/features/featuresDeepDive/scene/optimize_your_scene#engineinstrumentation
     * @param engine Defines the engine to instrument
     */
    public constructor(
        /**
         * Define the instrumented engine.
         */
        public engine: AbstractEngine
    ) {}

    /**
     * Dispose and release associated resources.
     */
    public dispose() {
        if (this._disposed) {
            return;
        }

        this.engine.onBeginFrameObservable.remove(this._onBeginFrameObserver);
        this._onBeginFrameObserver = null;

        this.engine.onEndFrameObservable.remove(this._onEndFrameObserver);
        this._onEndFrameObserver = null;

        this.engine.onBeforeShaderCompilationObservable.remove(this._onBeforeShaderCompilationObserver);
        this._onBeforeShaderCompilationObserver = null;

        this.engine.onAfterShaderCompilationObservable.remove(this._onAfterShaderCompilationObserver);
        this._onAfterShaderCompilationObserver = null;
        this._shaderCompilationStartTimes = new WeakMap();

        (<any>this.engine) = null;
        this._disposed = true;
    }
}
