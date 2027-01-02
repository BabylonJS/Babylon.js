import { IsNavigatorAvailable } from "../../../Misc/domManagement";
import { Logger } from "../../../Misc/logger";
import { type Nullable } from "../../../types";
import { type IAudioParameterRampOptions, AudioParameterRampShape } from "../../audioParameter";
import { _GetAudioParamCurveValues } from "../../audioUtils";
import { type _WebAudioEngine } from "../webAudioEngine";

/**
 * Minimum duration in seconds for a ramp to be considered valid.
 *
 * If the duration is less than this value, the value will be set immediately instead of being ramped smoothly since
 * there is no perceptual difference for such short durations, so a ramp is not needed.
 */
const MinRampDuration = 0.000001;

/**
 * Chromium drops ramps that end while nothing is playing through the node, so the final value needs its own event there.
 * Other browsers keep the final value, and Firefox can round the time of an extra event into the ramp.
 */
const IsChromium = IsNavigatorAvailable() && !!navigator.userAgent && navigator.userAgent.indexOf("Chrome") !== -1;

let Warn = true;

/** @internal */
export class _WebAudioParameterComponent {
    private _rampEndTime: number = 0;
    private _engine: _WebAudioEngine;
    private _param: AudioParam;
    private _targetValue: number;

    /** @internal */
    constructor(engine: _WebAudioEngine, param: AudioParam) {
        this._engine = engine;
        this._param = param;
        this._targetValue = param.value;
    }

    /** @internal */
    public get isRamping(): boolean {
        return this._engine.currentTime < this._rampEndTime;
    }

    /** @internal */
    public get targetValue(): number {
        return this._targetValue;
    }

    public set targetValue(value: number) {
        this.setTargetValue(value);
    }

    /** @internal */
    public get value(): number {
        return this._param.value;
    }

    /** @internal */
    public dispose(): void {
        this._param = null!;
        this._engine = null!;
    }

    /**
     * Sets the target value of the audio parameter with an optional ramping duration and shape.
     *
     * @internal
     */
    public setTargetValue(value: number, options: Nullable<Partial<IAudioParameterRampOptions>> = null): void {
        if (!Number.isFinite(value)) {
            Logger.Warn(`Attempted to set audio parameter to non-finite value: ${value}`);
            return;
        }

        this._param.cancelScheduledValues(0);

        const shape = typeof options?.shape === "string" ? options.shape : AudioParameterRampShape.Linear;
        const startTime = this._engine.currentTime;

        if (shape === AudioParameterRampShape.None) {
            this._param.value = this._targetValue = value;
            this._rampEndTime = startTime;
            return;
        }

        let duration = typeof options?.duration === "number" ? Math.max(options.duration, this._engine.parameterRampDuration) : this._engine.parameterRampDuration;

        this._targetValue = value;

        if ((duration = Math.max(this._engine.parameterRampDuration, duration)) < MinRampDuration) {
            this._param.setValueAtTime(value, startTime);
            return;
        }

        try {
            this._param.setValueCurveAtTime(_GetAudioParamCurveValues(shape, Number.isFinite(this._param.value) ? this._param.value : 0, value), startTime, duration);
            this._rampEndTime = startTime + duration;
            if (IsChromium) {
                try {
                    this._param.setValueAtTime(value, startTime + duration);
                } catch {
                    // The curve started later than `startTime`, and events are not allowed before it ends. Only the ramp is scheduled then,
                    // because setting the value at a later time could replace a value that was set without using this component.
                }
            }
        } catch (e) {
            if (Warn) {
                Logger.Warn(`Audio parameter ramping failed: ${(e as Error).message}`);
                Warn = false;
            }
        }
    }
}
