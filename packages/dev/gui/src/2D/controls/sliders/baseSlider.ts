import { Observable } from "core/Misc/observable";
import { type Vector2 } from "core/Maths/math.vector";

import { Control } from "../control.pure";
import { ValueAndUnit } from "../../valueAndUnit";
import { type PointerInfoBase } from "core/Events/pointerEvents";
import { serialize } from "core/Misc/decorators";
import { Logger } from "core/Misc/logger";

/**
 * Class used to create slider controls
 */
export class BaseSlider extends Control {
    protected _thumbWidth = new ValueAndUnit(20, ValueAndUnit.UNITMODE_PIXEL, false);
    private _minimum = 0;
    private _maximum = 100;
    private _value = 50;
    private _isVertical = false;
    protected _barOffset = new ValueAndUnit(5, ValueAndUnit.UNITMODE_PIXEL, false);
    private _isThumbClamped = false;
    protected _displayThumb = true;
    private _step = 0;
    // Powers of ten that make the step grid exact integers (0 when there is none), cached until minimum, maximum or step change
    private _snapScales: { range: number; value: number } | undefined = undefined;

    private _lastPointerDownId = -1;

    // Shared rendering info
    protected _effectiveBarOffset = 0;
    protected _renderLeft: number;
    protected _renderTop: number;
    protected _renderWidth: number;
    protected _renderHeight: number;
    protected _backgroundBoxLength: number;
    protected _backgroundBoxThickness: number;
    protected _effectiveThumbThickness: number;

    /** Observable raised when the slider value changes */
    public onValueChangedObservable = new Observable<number>();

    /** Gets or sets a boolean indicating if the thumb must be rendered */
    @serialize()
    public get displayThumb(): boolean {
        return this._displayThumb;
    }

    public set displayThumb(value: boolean) {
        if (this._displayThumb === value) {
            return;
        }

        this._displayThumb = value;
        this._markAsDirty();
    }

    /** Gets or sets a step to apply to values (0 by default) */
    @serialize()
    public get step(): number {
        return this._step;
    }

    public set step(value: number) {
        if (this._step === value) {
            return;
        }

        this._step = value;
        this._snapScales = undefined;
        this._markAsDirty();
    }

    /** Gets or sets main bar offset (ie. the margin applied to the value bar) */
    @serialize()
    public get barOffset(): string | number {
        return this._barOffset.toString(this._host);
    }

    /** Gets main bar offset in pixels*/
    public get barOffsetInPixels(): number {
        return this._getValueInPixel(this._barOffset, this._cachedParentMeasure.width);
    }

    public set barOffset(value: string | number) {
        if (this._barOffset.toString(this._host) === value) {
            return;
        }

        if (this._barOffset.fromString(value)) {
            this._markAsDirty();
        }
    }

    /** Gets or sets thumb width */
    @serialize()
    public get thumbWidth(): string | number {
        return this._thumbWidth.toString(this._host);
    }

    /** Gets thumb width in pixels */
    public get thumbWidthInPixels(): number {
        return this._getValueInPixel(this._thumbWidth, this._cachedParentMeasure.width);
    }

    public set thumbWidth(value: string | number) {
        if (this._thumbWidth.toString(this._host) === value) {
            return;
        }

        if (this._thumbWidth.fromString(value)) {
            this._markAsDirty();
        }
    }

    /** Gets or sets minimum value */
    @serialize()
    public get minimum(): number {
        return this._minimum;
    }

    public set minimum(value: number) {
        if (this._minimum === value) {
            return;
        }

        this._minimum = value;
        this._snapScales = undefined;
        this._markAsDirty();

        this.value = Math.max(Math.min(this.value, this._maximum), this._minimum);
    }

    /** Gets or sets maximum value */
    @serialize()
    public get maximum(): number {
        return this._maximum;
    }

    public set maximum(value: number) {
        if (this._maximum === value) {
            return;
        }

        this._maximum = value;
        this._snapScales = undefined;
        this._markAsDirty();

        this.value = Math.max(Math.min(this.value, this._maximum), this._minimum);
    }

    /** Gets or sets current value */
    @serialize()
    public get value(): number {
        return this._value;
    }

    public set value(value: number) {
        value = Math.max(Math.min(value, this._maximum), this._minimum);

        if (this._value === value) {
            return;
        }

        this._value = value;
        this._markAsDirty();
        this.onValueChangedObservable.notifyObservers(this._value, undefined, this, this);
    }

    /**Gets or sets a boolean indicating if the slider should be vertical or horizontal */
    @serialize()
    public get isVertical(): boolean {
        return this._isVertical;
    }

    public set isVertical(value: boolean) {
        if (this._isVertical === value) {
            return;
        }

        this._isVertical = value;
        this._markAsDirty();
    }

    /** Gets or sets a value indicating if the thumb can go over main bar extends */
    @serialize()
    public get isThumbClamped(): boolean {
        return this._isThumbClamped;
    }

    public set isThumbClamped(value: boolean) {
        if (this._isThumbClamped === value) {
            return;
        }

        this._isThumbClamped = value;
        this._markAsDirty();
    }

    /**
     * Creates a new BaseSlider
     * @param name defines the control name
     */
    constructor(public override name?: string) {
        super(name);

        this.isPointerBlocker = true;
    }

    protected override _getTypeName(): string {
        return "BaseSlider";
    }

    protected _getThumbPosition() {
        if (this.isVertical) {
            return ((this.maximum - this.value) / (this.maximum - this.minimum)) * this._backgroundBoxLength;
        }

        return ((this.value - this.minimum) / (this.maximum - this.minimum)) * this._backgroundBoxLength;
    }

    protected _getThumbThickness(type: string): number {
        let thumbThickness = 0;
        switch (type) {
            case "circle":
                if (!this._thumbWidth.isPercentage) {
                    thumbThickness = Math.max(this._getValueInPixel(this._thumbWidth, 1), this._backgroundBoxThickness);
                } else {
                    thumbThickness = this._backgroundBoxThickness * this._getValueInPixel(this._thumbWidth, 1);
                }
                break;
            case "rectangle":
                if (!this._thumbWidth.isPercentage) {
                    thumbThickness = Math.min(this._getValueInPixel(this._thumbWidth, 1), this._backgroundBoxThickness);
                } else {
                    thumbThickness = this._backgroundBoxThickness * this._getValueInPixel(this._thumbWidth, 1);
                }
        }
        return thumbThickness;
    }

    protected _prepareRenderingData(type: string) {
        // Main bar
        this._effectiveBarOffset = 0;
        this._renderLeft = this._currentMeasure.left;
        this._renderTop = this._currentMeasure.top;
        this._renderWidth = this._currentMeasure.width;
        this._renderHeight = this._currentMeasure.height;

        this._backgroundBoxLength = Math.max(this._currentMeasure.width, this._currentMeasure.height);
        this._backgroundBoxThickness = Math.min(this._currentMeasure.width, this._currentMeasure.height);
        this._effectiveThumbThickness = this._getThumbThickness(type);

        if (this.displayThumb) {
            this._backgroundBoxLength -= this._effectiveThumbThickness;
        }
        //throw error when height is less than width for vertical slider
        if (this.isVertical && this._currentMeasure.height < this._currentMeasure.width) {
            Logger.Error("Height should be greater than width");
            return;
        }
        if (!this._barOffset.isPercentage) {
            this._effectiveBarOffset = Math.min(this._getValueInPixel(this._barOffset, 1), this._backgroundBoxThickness);
        } else {
            this._effectiveBarOffset = this._backgroundBoxThickness * this._getValueInPixel(this._barOffset, 1);
        }

        this._backgroundBoxThickness -= this._effectiveBarOffset * 2;

        if (this.isVertical) {
            this._renderLeft += this._effectiveBarOffset;
            if (!this.isThumbClamped && this.displayThumb) {
                this._renderTop += this._effectiveThumbThickness / 2;
            }

            this._renderHeight = this._backgroundBoxLength;
            this._renderWidth = this._backgroundBoxThickness;
        } else {
            this._renderTop += this._effectiveBarOffset;
            if (!this.isThumbClamped && this.displayThumb) {
                this._renderLeft += this._effectiveThumbThickness / 2;
            }
            this._renderHeight = this._backgroundBoxThickness;
            this._renderWidth = this._backgroundBoxLength;
        }
    }

    // Events
    private _pointerIsDown = false;

    /**
     * @internal
     */
    protected _updateValueFromPointer(x: number, y: number): void {
        this._invertTransformMatrix.transformCoordinates(x, y, this._transformedPosition);
        x = this._transformedPosition.x;
        y = this._transformedPosition.y;

        // Distance of the pointer from the minimum end of the track, and the track length
        let position: number;
        let length: number;
        if (this._isVertical) {
            position = this._currentMeasure.top + this._currentMeasure.height - y;
            length = this._currentMeasure.height;
        } else {
            position = x - this._currentMeasure.left;
            length = this._currentMeasure.width;
        }

        // The two ends of the track select minimum and maximum exactly
        if (position <= 0) {
            this.value = this._minimum;
            return;
        }
        if (position >= length) {
            this.value = this._maximum;
            return;
        }

        if (!this._step) {
            this.value = this._minimum + (position / length) * (this._maximum - this._minimum);
            return;
        }
        this.value = this._snapToStep(position, length);
    }

    /**
     * Snaps a track position to the nearest point of the step grid that starts at minimum (minimum, minimum + step, ...).
     * A position exactly halfway between two points goes to the upper one for a positive step and to the lower one
     * for a negative step, like Math.round(value / step) * step. Points beyond maximum are clamped to it.
     * @param position defines the distance of the pointer from the minimum end of the track
     * @param length defines the length of the track
     * @returns the snapped value
     */
    private _snapToStep(position: number, length: number): number {
        if (this._snapScales === undefined) {
            this._snapScales = {
                range: BaseSlider._DecimalScale(this._minimum, this._maximum, this._step),
                value: BaseSlider._DecimalScale(this._minimum, this._step),
            };
        }
        const scales = this._snapScales;
        const minimum = this._minimum;
        const step = Math.abs(this._step);

        // Position in steps from minimum, computed from the track position so that an exact tie stays exact
        let steps: number;
        if (scales.range) {
            const scaledRange = Math.round(this._maximum * scales.range) - Math.round(minimum * scales.range);
            steps = (position * scaledRange) / (length * Math.round(step * scales.range));
        } else {
            const numerator = position * (this._maximum - minimum);
            const denominator = length * step;
            if (isFinite(numerator) && isFinite(denominator) && denominator >= BaseSlider._MinNormal) {
                // One rounding per product keeps exact ties exact
                steps = numerator / denominator;
            } else {
                // The products overflow or lose precision near the exponent limits, so divide first
                steps = (position / length) * ((this._maximum - minimum) / step);
            }
        }
        const index = this._step > 0 ? Math.round(steps) : -Math.round(-steps);

        let value: number;
        const scaledValue = scales.value ? Math.round(minimum * scales.value) + index * Math.round(step * scales.value) : NaN;
        if (Number.isSafeInteger(scaledValue)) {
            // The double nearest to the decimal grid point, without floating-point noise
            value = scaledValue / scales.value;
        } else {
            value = minimum + index * step;
        }
        return Math.min(value, this._maximum);
    }

    // Smallest positive normal double (2^-1022); a smaller product has lost significant bits
    private static readonly _MinNormal = Math.pow(2, -1022);

    /**
     * Returns the smallest power of ten that turns every given value into a safe integer, so that sums and
     * products of the scaled values are exact.
     * @param values defines the values to scale
     * @returns the power of ten, or 0 when the power of ten would exceed 10^22 (no longer an exact double) or a scaled value does not fit in a safe integer
     */
    private static _DecimalScale(...values: number[]): number {
        let scale = 1;
        for (const value of values) {
            if (!isFinite(value)) {
                return 0;
            }
            while (Math.round(value * scale) / scale !== value) {
                scale *= 10;
                // Powers of ten above 10^22 are not exact doubles, so dividing by them would add rounding
                if (scale > 1e22 || Math.abs(value * scale) > Math.pow(2, 53)) {
                    return 0;
                }
            }
        }
        for (const value of values) {
            // Leave headroom for the sums and products of scaled values
            if (Math.abs(Math.round(value * scale)) > Math.pow(2, 40)) {
                return 0;
            }
        }
        return scale;
    }

    public override _onPointerDown(target: Control, coordinates: Vector2, pointerId: number, buttonIndex: number, pi: PointerInfoBase): boolean {
        if (!super._onPointerDown(target, coordinates, pointerId, buttonIndex, pi)) {
            return false;
        }

        if (this.isReadOnly) {
            return true;
        }

        this._pointerIsDown = true;

        this._updateValueFromPointer(coordinates.x, coordinates.y);
        this._host._capturingControl[pointerId] = this;
        this._lastPointerDownId = pointerId;
        return true;
    }

    public override _onPointerMove(target: Control, coordinates: Vector2, pointerId: number, pi: PointerInfoBase): void {
        // Only listen to pointer move events coming from the last pointer to click on the element (To support dual vr controller interaction)
        if (pointerId != this._lastPointerDownId) {
            return;
        }

        if (this._pointerIsDown && !this.isReadOnly) {
            this._updateValueFromPointer(coordinates.x, coordinates.y);
        }
        super._onPointerMove(target, coordinates, pointerId, pi);
    }

    public override _onPointerUp(target: Control, coordinates: Vector2, pointerId: number, buttonIndex: number, notifyClick: boolean): void {
        this._pointerIsDown = false;

        delete this._host._capturingControl[pointerId];
        super._onPointerUp(target, coordinates, pointerId, buttonIndex, notifyClick);
    }

    public override _onCanvasBlur(): void {
        this._forcePointerUp();
        super._onCanvasBlur();
    }
}
